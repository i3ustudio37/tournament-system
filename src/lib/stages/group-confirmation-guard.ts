import { listManualRankings } from '@/lib/stages/manual-rankings';
import 'server-only';
import { listGroupConfirmations } from './group-confirmations';
import { listTieResolutions } from './tie-resolutions';
import { listStages, listScoredMatches, listStageEntries, previewScoreAdvancement, readScheduleRevision, type AtomicScoreExpected } from './repository';
import { getTournamentDetail, listTeams } from '@/lib/teams/repository';
import { advancementSubmitted, changedConfirmedGroups, confirmable, groupRankingChangeGuard, type ConfirmationContext } from './group-confirmation';
import type { MatchRecord, StageRecord } from './types';
import type { NextScore } from './repository';
import { ADVANCEMENT_INCOMPLETE_ERROR, MOVED_ERROR, NO_SCORE_CHANGE_ERROR, SCORE_GRAPH_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { NOT_PUBLISHED_ERROR } from '@/lib/tournaments/publication-errors';
import { sourceAdvancement } from '@/app/(app)/t/[id]/standings/source-advancement';
import { propagationBlockMessage } from './propagate';
import { describeMatchKey } from './labels';
import { fullUnwindMessage, orderRankBlocked, rankBlockedMessage, receivingUnwindable, type RankBlockedItem, type RankBlockedList, type RankConfirm } from '@/lib/board/rank-confirm';

const GENERIC_ERROR = '儲存失敗，請稍後再試一次。';

export type ScoreGuardVerdict = null | { kind: 'error'; message: string; blocked?: RankBlockedList } | ({ kind: 'confirm' } & RankConfirm);

const refuse = (message: string) => ({ kind: 'error' as const, message });

function receivingStage(stage: StageRecord, stages: readonly StageRecord[]): StageRecord | undefined {
  return stages.find(s => s.divisionId === stage.divisionId && s.stageOrder === stage.stageOrder + 1);
}

/**
 * U2 (M48): a correction of a finished source-stage match after advancement
 * was submitted. The database decides who takes whose seat
 * (preview_score_advancement_v1, the caller's own client, the same payload the
 * save will send, bound to `revision`); this turns that answer into a refusal,
 * a confirmation request, or `null` (save as usual). No writes.
 */
export async function scoreConfirmationGuard(
  tournamentId: string,
  revision: number,
  matchId: string,
  prospective: readonly MatchRecord[],
  ctx: ConfirmationContext,
  blocked: Parameters<typeof propagationBlockMessage>[0] = [],
  write: { expected: AtomicScoreExpected & { actualStartedAt: string | null }; next: NextScore },
): Promise<ScoreGuardVerdict> {
  const match = ctx.matches.find(m => m.id === matchId);
  const stage = ctx.stages.find(s => s.id === match?.stageId);
  if (!match || match.status !== 'done' || !stage || stage.config.advanceCount == null || !advancementSubmitted(stage, ctx)) return null;
  const [groupConfirmations, tieResolutions, manualRankings] = await Promise.all([listGroupConfirmations(tournamentId), listTieResolutions(tournamentId), listManualRankings(tournamentId)]);
  if (await readScheduleRevision(tournamentId) !== revision) return refuse(MOVED_ERROR);
  const groups = changedConfirmedGroups(stage, { ...ctx, groupConfirmations, tieResolutions, manualRankings }, prospective);
  // Same-stage blockers: the database refuses with blocked_dependency anyway.
  if (blocked.length) return groups.length ? refuse(propagationBlockMessage(blocked)) : null;

  const preview = await previewScoreAdvancement(tournamentId, revision, write.expected, write.next);
  const receiving = receivingStage(stage, ctx.stages);
  if (!preview.ok) {
    if (preview.code === 'stale_revision' || preview.code === 'stale_target') return refuse(MOVED_ERROR);
    if (preview.code === 'advancement_tie') return refuse(fullUnwindMessage(preview.receivingFormat ?? receiving?.format ?? null));
    if (preview.code === 'advancement_incomplete') return refuse(ADVANCEMENT_INCOMPLETE_ERROR);
    // Same sentences commit uses for these codes; nothing is saved either way.
    if (preview.code === 'no_change') return refuse(NO_SCORE_CHANGE_ERROR);
    if (preview.code === 'not_published') return refuse(NOT_PUBLISHED_ERROR);
    if (preview.code === 'unsupported_graph') return refuse(SCORE_GRAPH_ERROR);
    return refuse(GENERIC_ERROR);
  }
  if (preview.revision !== revision) return refuse(MOVED_ERROR);

  const receivingBlocked = receiving ? preview.blocked.filter(b => b.stageId === receiving.id) : [];
  if (receivingBlocked.length) {
    if (!receivingUnwindable(preview.receivingFormat ?? receiving!.format)) return refuse(fullUnwindMessage(preview.receivingFormat ?? receiving!.format));
    // Number and teams from the matches this request read; the dry run only identifies them.
    const names = new Map(ctx.teams.map(t => [t.id, t.name]));
    const items: (RankBlockedItem & { id: string })[] = [];
    for (const b of receivingBlocked) {
      const blockedStage = ctx.stages.find(s => s.id === b.stageId);
      if (blockedStage?.name === undefined) return refuse(GENERIC_ERROR);
      const found = ctx.matches.find(x => x.id === b.matchId && x.stageId === b.stageId);
      items.push({ id: b.matchId, stageName: blockedStage.name, stageFormat: blockedStage.format, matchKey: b.matchKey, matchNo: found ? found.matchNo ?? null : b.matchNo,
        teamA: found?.teamAId ? names.get(found.teamAId) ?? null : null, teamB: found?.teamBId ? names.get(found.teamBId) ?? null : null });
    }
    // One ordering for both the sentence and the board's rows.
    const ordered = orderRankBlocked(items);
    const truncated = preview.truncated || receivingBlocked.length < preview.blocked.length;
    return { kind: 'error', message: rankBlockedMessage(ordered, truncated),
      blocked: { matches: ordered.map(item => ({ id: item.id, matchNo: item.matchNo })), truncated } };
  }

  if (!preview.swaps.length && !preview.relabeled && !groups.length) return null;
  const names = new Map(ctx.teams.map(t => [t.id, t.name]));
  const swaps: RankConfirm['swaps'] = [];
  for (const swap of preview.swaps) {
    const outTeam = names.get(swap.outTeamId), inTeam = names.get(swap.inTeamId);
    // Never show an id: an unnamed team is a general failure.
    if (!outTeam || !inTeam) return refuse(GENERIC_ERROR);
    swaps.push({ outTeam, inTeam });
  }
  return { kind: 'confirm', revision: preview.revision, groups, swaps, relabeled: preview.relabeled };
}

/**
 * The pre-U2 ranking guard, kept for the rollback path: rollback refuses with
 * blocked_next_stage whenever the next stage has a roster, so it can never
 * reseat in place. Only the two "withdraw advancement" sentences changed.
 */
async function rollbackRankingGuard(tournamentId: string, revision: number, matchId: string, prospective: readonly MatchRecord[], ctx: ConfirmationContext, blocked: Parameters<typeof propagationBlockMessage>[0] = [], preview = false): Promise<string | null> {
  const match = ctx.matches.find(m => m.id === matchId);
  const stage = ctx.stages.find(s => s.id === match?.stageId);
  if (!match || match.status !== 'done' || !stage || !confirmable(stage) || !advancementSubmitted(stage, ctx)) return null;
  const [groupConfirmations, tieResolutions, manualRankings] = await Promise.all([listGroupConfirmations(tournamentId), listTieResolutions(tournamentId), listManualRankings(tournamentId)]);
  const currentRevision = await readScheduleRevision(tournamentId);
  if (revision < currentRevision) return preview ? MOVED_ERROR : null;
  if (revision > currentRevision) return MOVED_ERROR;
  if (!groupConfirmations.some(r => r.stageId === stage.id && !r.legacy)) return null;
  const error = groupRankingChangeGuard(stage, { ...ctx, groupConfirmations, tieResolutions, manualRankings }, prospective);
  if (!error) return null;
  if (blocked.length) return propagationBlockMessage(blocked);
  const later = ctx.stages.filter(s => s.divisionId === stage.divisionId && s.stageOrder > stage.stageOrder);
  const started = ctx.matches.filter(m => later.some(s => s.id === m.stageId)
    && (m.status !== 'pending' || m.scoreA !== null || m.scoreB !== null || m.actualStartedAt != null));
  if (started.length) {
    const named = started.slice(0, 8).map(m => {
      const receiving = later.find(s => s.id === m.stageId)!;
      return `${receiving.name} · ${describeMatchKey(m.matchKey, undefined, receiving.format)}`;
    }).join('、');
    const more = started.length > 8 ? `，另有 ${started.length - 8} 場` : '';
    return `這次沒有存檔：改成這個比分，這組的名次會改變，但下一階段已有比賽開始或輸入比分，名次不能再改——${named}${more}。下一階段的出賽隊伍不受影響。請保留紙本比分與目前畫面，聯絡賽事負責人核對；不要刪除階段或比賽來繞過阻擋。`;
  }
  const unwind = fullUnwindMessage(receivingStage(stage, ctx.stages)?.format ?? null);
  const { plan } = sourceAdvancement(stage, prospective, [...ctx.entries], [...ctx.teams], tieResolutions, manualRankings);
  if (plan.openPlaces > 0) return unwind;
  return unwind;
}

export async function rollbackConfirmationGuard(tournamentId: string, userId: string, matchId: string, next: NextScore, revision: number, preview = false) {
  if (!await getTournamentDetail(tournamentId, userId)) return '儲存失敗，請稍後再試一次。';
  // A stale rollback must reach the RPC so it can return the refreshed cascade.
  let currentRevision = await readScheduleRevision(tournamentId);
  if (revision < currentRevision) return preview ? MOVED_ERROR : null;
  if (revision > currentRevision) return MOVED_ERROR;
  const [stages, matches, entries, teams] = await Promise.all([listStages(tournamentId), listScoredMatches(tournamentId), listStageEntries(tournamentId), listTeams(tournamentId)]);
  currentRevision = await readScheduleRevision(tournamentId);
  if (revision < currentRevision) return preview ? MOVED_ERROR : null;
  if (revision > currentRevision) return MOVED_ERROR;
  const prospective = matches.map(m => m.id === matchId ? { ...m, ...next } : m);
  return rollbackRankingGuard(tournamentId, revision, matchId, prospective, { stages, matches, entries, teams }, [], preview);
}
