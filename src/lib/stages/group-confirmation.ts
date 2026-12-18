import type { ManualRankingRecord } from '@/lib/stages/manual-ranking-records';
import type { TeamRecord } from '@/lib/teams/repository';
import type { StageEntryRecord } from './repository';
import type { MatchRecord, StageRecord } from './types';
import type { TieResolutionRecord } from './tie-resolution-records';
import { buildStageStandings, countOutstanding } from './results';
import { placementSeedsForStageData, planPropagation, resolveStagePlacements } from './propagate';
import { UNRESOLVED_TIES_MESSAGE, unresolvedTies } from './tie-prompt';
import { groupLetter } from './labels';

export interface GroupRank { teamId: string; rank: number }
export interface GroupConfirmationRecord {
  stageId: string; groupNo: number; ranking: GroupRank[] | null; legacy: boolean; confirmedAt: string;
}
export interface ConfirmationContext {
  stages: readonly StageRecord[]; matches: readonly MatchRecord[]; teams: readonly TeamRecord[];
  entries: readonly StageEntryRecord[]; tieResolutions?: readonly TieResolutionRecord[];
  manualRankings?: readonly ManualRankingRecord[];
  groupConfirmations?: readonly GroupConfirmationRecord[];
}
export const CONFIRMATION_SUBMITTED = '晉級已送出，要改請先撤回晉級。';
export function confirmable(stage: StageRecord): boolean {
  return ['round_robin', 'swiss', 'group_double_elim'].includes(stage.format);
}
export function isLastStage(stage: StageRecord, stages: readonly StageRecord[]): boolean {
  return !stages.some(s => s.divisionId === stage.divisionId && s.stageOrder > stage.stageOrder);
}
/** G5 is deliberately separate from G2 advancement prerequisites and guards. */
export function finalConfirmable(stage: StageRecord, stages: readonly StageRecord[]): boolean {
  return (stage.format === 'single_elim' || stage.format === 'double_elim') && isLastStage(stage, stages);
}
/** Legacy rows require completion, and either a final stage or submitted advancement. */
export function groupConfirmationValid(record: GroupConfirmationRecord | undefined, ranking: readonly GroupRank[], complete: boolean, submitted = false, last = false): boolean {
  if (!complete || !record) return false;
  if (record.legacy) return last || submitted;
  if (!record.ranking || ranking.length === 0 || ranking.length !== record.ranking.length) return false;
  const ranks = new Map(record.ranking.map(r => [r.teamId, r.rank]));
  return ranks.size === record.ranking.length && new Set(ranking.map(r => r.teamId)).size === ranking.length
    && ranking.every(r => ranks.get(r.teamId) === r.rank);
}
export function advancementSubmitted(stage: StageRecord, ctx: Pick<ConfirmationContext, 'stages' | 'entries' | 'matches'>): boolean {
  const later = new Set(ctx.stages.filter(s => s.divisionId === stage.divisionId && s.stageOrder > stage.stageOrder).map(s => s.id));
  return ctx.entries.some(e => later.has(e.stageId)) || ctx.matches.some(m => later.has(m.stageId)
    && (m.status !== 'pending' || m.scoreA !== null || m.scoreB !== null || m.actualStartedAt != null));
}
export function confirmationGroups(stage: StageRecord, ctx: ConfirmationContext) {
  const final = finalConfirmable(stage, ctx.stages);
  if (!confirmable(stage) && !final) return [];
  const stages = ctx.stages.filter(s => s.divisionId === stage.divisionId);
  const matches = ctx.matches.filter(m => m.stageId === stage.id);
  const seeds = placementSeedsForStageData(ctx.entries, ctx.teams.map(t => ({ id: t.id, teamNo: t.teamNo ?? 0 })));
  const voided = new Set(planPropagation(stages, ctx.matches, seeds).voided);
  const submitted = advancementSubmitted(stage, ctx);
  const last = isLastStage(stage, stages);
  const built = stage.format === 'group_double_elim' || final ? null : buildStageStandings({
    stage, matches, teams: ctx.teams, entries: ctx.entries.filter(e => e.stageId === stage.id), voided, tieResolutions: ctx.tieResolutions, manualRankings: ctx.manualRankings ?? [],
  });
  const resolved = stage.format === 'group_double_elim' || final ? resolveStagePlacements(stage, matches, seeds.get(stage.id)) : null;
  const places = resolved?.placements ?? [];
  const grouped = stage.format === 'group_double_elim' || stage.format === 'round_robin' && (stage.config.groupCount ?? 1) > 1;
  const groups = grouped ? Array.from({ length: stage.config.groupCount ?? 1 }, (_, i) => i + 1) : [0];
  return groups.map(groupNo => {
    const table = built?.tables.find(t => (t.group ?? 0) === groupNo);
    const local = matches.filter(m => groupNo === 0 || m.groupNo === groupNo);
    const ranking: GroupRank[] = table ? table.standings.map(r => ({ teamId: r.teamId, rank: r.rank }))
      : places.filter(p => (final || p.group === groupNo) && p.teamId !== null).map(p => ({ teamId: p.teamId!, rank: p.rank }));
    const complete = local.length > 0 && (table ? table.outstanding === 0 && (stage.format !== 'swiss' || !built!.provisional) : countOutstanding(local, voided) === 0 && (!final || resolved?.complete === true));
    const tied = table ? unresolvedTies(table, last, stage.format !== 'swiss' || !built!.provisional, { seedingTies: !last && !submitted }).length > 0 : false;
    const record = ctx.groupConfirmations?.find(r => r.stageId === stage.id && r.groupNo === groupNo);
    return { groupNo, label: groupNo === 0 ? stage.name : `${groupLetter(stages, stage.id, groupNo)} 組`, ranking, complete, tied, submitted,
      confirmed: groupConfirmationValid(record, ranking, complete, submitted, last), invalid: Boolean(record && !record.legacy && !groupConfirmationValid(record, ranking, complete, submitted, last)) };
  });
}
function missingConfirmationMessage(groups: readonly { label: string }[]): string | null {
  return groups.length ? `還有小組沒確認名次：${groups.map(g => g.label).join('、')}` : null;
}
export function confirmationRequirement(stage: StageRecord, ctx: ConfirmationContext): string | null {
  if (!confirmable(stage)) return null;
  const groups = confirmationGroups(stage, ctx);
  const missing = groups.filter(g => !g.confirmed);
  if (missing.length === 0 && groups.some(g => g.tied && !g.submitted)) return UNRESOLVED_TIES_MESSAGE;
  const completed = missing.filter(g => g.complete);
  return missingConfirmationMessage(completed.length ? completed : missing);
}
export function confirmationReminder(stage: StageRecord, ctx: ConfirmationContext): string | null {
  if (!confirmable(stage)) return null;
  return missingConfirmationMessage(confirmationGroups(stage, ctx).filter(g => g.complete && !g.confirmed));
}
/** Compare the same engine range used by confirmation, including whole placement bands. */
export function groupRankingChangeGuard(stage: StageRecord, ctx: ConfirmationContext, prospective: readonly MatchRecord[]): string | null {
  if (!confirmable(stage) || !advancementSubmitted(stage, ctx)) return null;
  const changed = changedConfirmedGroups(stage, ctx, prospective);
  return changed.length ? `這次沒有存檔：更正後${changed.join('、')}的名次會改變。請先到晉級處理「撤回晉級」，改完比分、重新確認名次後再送出。` : null;
}
/** Labels of groups with a non-legacy confirmation that `prospective` would invalidate. */
export function changedConfirmedGroups(stage: StageRecord, ctx: ConfirmationContext, prospective: readonly MatchRecord[]): string[] {
  return confirmationGroups(stage, { ...ctx, matches: prospective }).filter(g => {
    const record = ctx.groupConfirmations?.find(r => r.stageId === stage.id && r.groupNo === g.groupNo);
    return record && !record.legacy && !g.confirmed;
  }).map(g => g.label);
}
