import type { ManualRankingRecord } from '@/lib/stages/manual-ranking-records';
import { advancementSubmitted, confirmationGroups, confirmationReminder, isLastStage, type GroupConfirmationRecord } from '@/lib/stages/group-confirmation';
import { advancementSeatMismatch, advancementSeatMismatchNote } from '@/lib/stages/advancement-seat-mismatch';
import { tiebreakTraits } from '@/lib/engine/tiebreak-order';
import { buildLookup, LEGACY_SWISS_RANK_CRITERIA, type SwissRankCriterion, type SwissRankValues } from '@participant/model/view';
import { buildRankDivisions, type RankGroup } from '@participant/model/rankView';
import { buildCharts, type StageChart } from '@participant/model/bracket';
import { roundRobinCycles, type RoundRobinCycles } from '@participant/model/roundRobinCycles';
import { toBoardPublicSnapshot } from './public-shape';
import type { TournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import type { StageEntryRecord } from '@/lib/stages/repository';
import type { AdvancementDrawSnapshot, AdvancementOverride } from '@/lib/stages/advance';
import type { TieResolutionRecord } from '@/lib/stages/tie-resolution-records';
import type { DivisionAwardSetting } from '@/lib/divisions/award-places';
import type { PublicAnnouncementV1 } from '@/lib/public/contract/v1';
import type { StageRecord } from '@/lib/stages/types';
import { buildStageStandings, classifyMatch, countOutstanding } from '@/lib/stages/results';
import { placementSeedsForStageData, planPropagation, resolveStagePlacements } from '@/lib/stages/propagate';
import { isUnplayed, matchRef } from '@/lib/stages/schedule';
import { isSwissReservation, latestNonReservedSwissRound, swissNextRoundPrompts, swissPairingChanged, swissRoundHasStarted, swissRoundOf, swissRoundWithdrawalCode, swissStageComplete, swissStageField, swissWithdrawMessage, type SwissWithdrawalData } from '@/lib/stages/swiss';
import { unresolvedTies, usedResolutionKeys } from '@/lib/stages/tie-prompt';
import { sourceAdvancement } from '@/app/(app)/t/[id]/standings/source-advancement';
import { redrawAvailability } from '@/app/(app)/t/[id]/standings/redraw-model';
import { reverseOverrides, receivingStageStarted } from '@/app/(app)/t/[id]/standings/override-model';
import { buildOverrideView } from '@/app/(app)/t/[id]/standings/override-view';
import { withdrawalHasStarted, WITHDRAW_UNSUPPORTED } from '@/lib/stages/withdrawal-availability';
import { groupLetter } from '@/lib/stages/labels';
import { taipeiDay } from './model';
import type { OperationLogData } from './operation-log';

export interface OpsData {
  manualRankings?: ManualRankingRecord[];
  groupConfirmations?: GroupConfirmationRecord[];
  readAt: string;
  entries: StageEntryRecord[];
  overrides: AdvancementOverride[];
  tieResolutions: TieResolutionRecord[];
  awardSettings: DivisionAwardSetting[];
  draws: Record<string, AdvancementDrawSnapshot | null | undefined>;
  announcements?: PublicAnnouncementV1[];
}
export interface StageListRow {
  divisionId: string; stageId: string; divisionName: string; stageName: string;
  divisionOrder?: number; stageOrder?: number;
  format: StageRecord['format']; played: number; total: number;
  state: 'idle' | 'playing' | 'done'; pending: boolean; submitted: boolean;
  nextStageId: string | null; nextRound: number | null; finishedRound: number | null;
  awaitingFinalConfirmation?: boolean;
}
type ConfirmationGroups = ReturnType<typeof confirmationGroups>;
export interface StageList { stages: StageListRow[]; today: { played: number; total: number } }
export interface StandingsRow { teamId: string; name: string; rank: number; tied: boolean; won: number; lost: number; drawn: number; points: number; pointsDiff: number; pointsFor?: number; pointsAgainst?: number; swissValues?: SwissRankValues }
export interface StandingsView { tieEnd?: 'playoff' | 'lot' | null; swissCriteria?: readonly SwissRankCriterion[]; showPoints?: boolean; kind?: 'placements'; tables: { manual?: { groupNo: number; applied: boolean; complete: boolean; submitted: boolean }; confirmation?: ReturnType<typeof confirmationGroups>[number]; usedTieKeys?: string[]; group: string | null; rows: StandingsRow[]; advanceCount: number | null; notes: string[] }[]; allowDraws: boolean }
export interface SwissRoundWithdrawal { round: number; reason: string | null; pairingChanged: boolean }
export function needsSwissRedraw(withdrawal: SwissRoundWithdrawal | null | undefined): withdrawal is SwissRoundWithdrawal & { reason: null; pairingChanged: true } {
  return withdrawal?.reason === null && withdrawal.pairingChanged;
}
export interface SwissWithdrawalReads {
  withdrawalData: SwissWithdrawalData | null;
  withdrawnTeamIds: ReadonlySet<string> | null;
  operationLog?: OperationLogData;
}
export type BoardStageChart = StageChart & { cycles?: RoundRobinCycles };

export interface OpsView { announcements?: PublicAnnouncementV1[]; charts?: BoardStageChart[]; rankGroups?: Record<string, RankGroup[]>; bronzeIds?: Record<string, string>; list: StageList; standings: Record<string, StandingsView>; advancement?: Record<string, ReturnType<typeof advancementStep>>; rounds?: Record<string, ReturnType<typeof swissRounds>>; swissWithdrawals?: Record<string, SwissRoundWithdrawal | null> }

type LiveNotice = {
  key: string;
  tone: 'warning' | 'info';
  text: string;
  stageId: string;
  view: 'draw' | 'rank';
};

export function buildLiveNotices(ops: Pick<OpsView, 'list' | 'swissWithdrawals'> | undefined, loadFailed: boolean): LiveNotice[] {
  if (!ops) return [];
  const stages = [...ops.list.stages].sort((a, b) => (a.divisionOrder ?? 0) - (b.divisionOrder ?? 0)
    || (a.stageOrder ?? 0) - (b.stageOrder ?? 0) || a.stageId.localeCompare(b.stageId));
  const redraws = stages.flatMap<LiveNotice>((stage) => {
    const withdrawal = ops.swissWithdrawals?.[stage.stageId];
    if (!needsSwissRedraw(withdrawal)) return [];
    return [{ key: `redraw:${stage.stageId}`, tone: 'warning', stageId: stage.stageId, view: 'draw',
      text: `「${stage.divisionName} ${stage.stageName}」前輪比分已更正，第 ${withdrawal.round} 輪對戰與新成績不符。請撤回第 ${withdrawal.round} 輪後重新抽籤。` }];
  });
  if (loadFailed) return redraws;

  const draws = stages.filter((stage) => stage.format === 'swiss' && stage.nextRound != null);
  const drawNotices = draws.map<LiveNotice>((stage) => {
    const label = draws.some((other) => other !== stage && other.divisionId === stage.divisionId)
      ? `${stage.divisionName} ${stage.stageName}` : stage.divisionName;
    return { key: `draw:${stage.stageId}:${stage.nextRound}`, tone: 'info', stageId: stage.stageId, view: 'draw',
      text: `${label}第 ${stage.nextRound} 輪可以抽排` };
  });
  const rankNotices = stages.filter((stage) => stage.nextStageId === null && stage.awaitingFinalConfirmation)
    .map<LiveNotice>((stage) => ({ key: `rank:${stage.stageId}`, tone: 'info', stageId: stage.stageId, view: 'rank',
      text: `${stage.divisionName}已打完，頒獎前請到「賽務 › 排名」確認名次` }));
  return [...redraws, ...drawNotices, ...rankNotices];
}

function stageContext(snapshot: TournamentRenderSnapshot, ops: OpsData, stageId: string) {
  const stage = snapshot.stages.find((stage) => stage.id === stageId)!;
  const stages = snapshot.stages.filter((entry) => entry.divisionId === stage.divisionId).sort((a, b) => a.stageOrder - b.stageOrder);
  const next = stages.find((entry) => entry.stageOrder > stage.stageOrder) ?? null;
  const teams = snapshot.teams.filter((team) => team.divisionId === stage.divisionId);
  const seeds = placementSeedsForStageData(ops.entries, teams);
  const voided = new Set(planPropagation(stages, snapshot.matches, seeds).voided);
  const matches = snapshot.matches.filter((match) => match.stageId === stage.id);
  return { stage, stages, next, teams, seeds, voided, matches };
}

function swissMatchAwaitingTeams(match: TournamentRenderSnapshot['matches'][number]) {
  return match.teamAId === null && match.teamBId === null && !swissRoundHasStarted(match);
}

function isEmptySwissSeat(match: TournamentRenderSnapshot['matches'][number]) {
  return isUnplayed(match) && swissMatchAwaitingTeams(match);
}

export function buildStageList(snapshot: TournamentRenderSnapshot, ops: OpsData, day?: string,
  finalConfirmations?: ReadonlyMap<string, ConfirmationGroups>): StageList {
  const prompts = swissNextRoundPrompts(snapshot.stages, snapshot.matches);
  const seeds = placementSeedsForStageData(ops.entries, snapshot.teams);
  const voided = new Set(planPropagation(snapshot.stages, snapshot.matches, seeds).voided);
  const swissStages = new Set(snapshot.stages.filter((stage) => stage.format === 'swiss').map((stage) => stage.id));
  // Byes, the empty Swiss odd seat and void conditional finals take no court time.
  const playable = snapshot.matches.filter((match) => !voided.has(matchRef(match.stageId, match.matchKey))
    && classifyMatch(match).kind !== 'bye'
    && !(swissStages.has(match.stageId) && isEmptySwissSeat(match)));
  const stages = [...snapshot.schedule.divisions].sort((a, b) => a.divisionOrder - b.divisionOrder).flatMap((division) => snapshot.stages.filter((stage) => stage.divisionId === division.id).sort((a, b) => a.stageOrder - b.stageOrder).map((stage, index, ordered): StageListRow => {
    const matches = playable.filter((match) => match.stageId === stage.id);
    const played = matches.length - countOutstanding(matches, voided);
    const next = ordered[index + 1] ?? null;
    const submitted = next !== null && ops.entries.some((entry) => entry.stageId === next.id);
    const prompt = prompts.find((prompt) => prompt.stageId === stage.id);
    const done = matches.length > 0 && played === matches.length && (stage.format !== 'swiss' || swissStageComplete(stage, snapshot.matches));
    const groups = next === null ? finalConfirmations?.get(stage.id) ?? confirmationGroups(stage, { ...snapshot, ...ops }) : [];
    const awaitingFinalConfirmation = groups.every((group) => group.complete && group.ranking.length > 0)
      && groups.some((group) => !group.confirmed);
    return { divisionId: division.id, stageId: stage.id, divisionName: division.name, stageName: stage.name,
      divisionOrder: division.divisionOrder, stageOrder: stage.stageOrder, format: stage.format, played, total: matches.length,
      state: done ? 'done' : played > 0 || matches.some((match) => match.status === 'playing') ? 'playing' : 'idle',
      pending: Boolean(prompt) || (done && next !== null && !submitted) || awaitingFinalConfirmation,
      awaitingFinalConfirmation, submitted, nextStageId: next?.id ?? null, nextRound: prompt?.nextRound ?? null, finishedRound: prompt?.finishedRound ?? null };
  })).sort((a, b) => Number(a.submitted) - Number(b.submitted));
  const today = playable.filter((match) => day === undefined || match.scheduledAt === null || taipeiDay(match.scheduledAt) === day);
  return { stages, today: { played: today.length - countOutstanding(today, voided), total: today.length } };
}

export function buildStandingsView(snapshot: TournamentRenderSnapshot, ops: OpsData, stageId: string, groups?: ConfirmationGroups): StandingsView {
  const { stage, stages, matches, next, teams, seeds, voided } = stageContext(snapshot, ops, stageId);
  const confirmations = groups ?? confirmationGroups(stage, { ...snapshot, ...ops });
  const names = new Map(teams.map((team) => [team.id, team.name]));
  // The same source derivation owns both elimination and round-robin advancement.
  const { plan } = sourceAdvancement(stage, snapshot.matches, ops.entries, teams, ops.tieResolutions, ops.manualRankings ?? []);
  if (stage.format !== 'round_robin' && stage.format !== 'swiss') {
    const placements = resolveStagePlacements(stage, matches, seeds.get(stage.id));
    const places = placements?.placements ?? [];
    const groups = [...new Set(places.map((place) => place.group ?? null))];
    return { kind: 'placements', allowDraws: false, tieEnd: null, tables: groups.map((group) => {
      const local = places.filter((place) => (place.group ?? null) === group);
      return { confirmation: confirmations.find(g => g.groupNo === (group ?? 0)), group: group === null ? null : groupLetter(stages, stageId, group), advanceCount: next ? group === null ? plan.advanceCount : stage.config.groupAdvanceCounts?.[group - 1] ?? Math.floor((plan.advanceCount ?? 0) / (stage.config.groupCount ?? 1)) : null, notes: [], rows: local.map((place) => ({
        teamId: place.teamId ?? `pending-${group ?? 0}-${place.rank}`, name: names.get(place.teamId ?? '') ?? '待定', rank: place.rank,
        tied: place.teamId !== null && local.filter((other) => other.rank === place.rank).length > 1,
        won: 0, lost: 0, drawn: 0, points: 0, pointsDiff: 0,
      })) };
    }) };
  }
  const standings = buildStageStandings({ stage, matches, teams, entries: ops.entries.filter((entry) => entry.stageId === stageId), voided, manualRankings: ops.manualRankings ?? [], tieResolutions: ops.tieResolutions });
  const { end: tieEnd, swissCriteria: ruleCriteria } = tiebreakTraits(standings.tiebreakRule);
  const swissCriteria = stage.format === 'swiss'
    ? ruleCriteria ?? LEGACY_SWISS_RANK_CRITERIA
    : undefined;
  return { tieEnd, ...(swissCriteria ? { swissCriteria } : {}), showPoints: stage.format === 'round_robin' && stage.config.allowDraws === true, allowDraws: standings.allowDraws === true, tables: standings.tables.map((table) => {
    const ranks = table.standings.map((row) => row.rank);
    const ties = [...new Set(ranks)].map((rank) => table.standings.filter((row) => row.rank === rank)).filter((rows) => rows.length > 1 && rows.some((row) => row.played > 0));
    const confirmation = confirmations.find(g => g.groupNo === (table.group ?? 0));
    return { manual: { groupNo: table.group ?? 0, applied: table.standings.some(row => row.manual === true), complete: confirmation?.complete === true, submitted: confirmation?.submitted === true }, confirmation, usedTieKeys: [...usedResolutionKeys([table])], group: table.group === null ? null : groupLetter(stages, stageId, table.group), advanceCount: next === null ? null : table.slots?.guaranteed ?? null,
      rows: table.standings.map((row) => ({ teamId: row.teamId, name: names.get(row.teamId) ?? '', rank: row.rank, tied: ties.some((tie) => tie.includes(row)), won: row.won, lost: row.lost, drawn: row.drawn ?? 0, points: row.points ?? 0, pointsDiff: row.pointsDiff,
        ...(swissCriteria ? {
          pointsFor: row.pointsFor, pointsAgainst: row.pointsAgainst,
          swissValues: Object.fromEntries((row.tiebreakValues ?? []).map(({ code, value }) => [code, value])),
        } : {}),
      })),
      notes: ties.map((rows) => `${rows.map((row) => names.get(row.teamId) ?? '').join('、')}比序相同`) };
  }) };
}

export { WITHDRAW_UNSUPPORTED } from '@/lib/stages/withdrawal-availability';

export function advancementStep(snapshot: TournamentRenderSnapshot, ops: OpsData, stageId: string, withdrawnTeamIds?: ReadonlySet<string> | null) {
  const { stage, stages, next, teams, matches, voided } = stageContext(snapshot, ops, stageId);
  const { plan, sourceStandings } = sourceAdvancement(stage, snapshot.matches, ops.entries, teams, ops.tieResolutions, ops.manualRankings ?? []);
  const advancedTeamIds = ops.entries.filter((entry) => entry.stageId === next?.id).map((entry) => entry.teamId);
  const names = new Map(teams.map((team) => [team.id, team.name]));
  const records = ops.overrides.filter((record) => record.stageId === stageId);
  const baseIds = reverseOverrides(advancedTeamIds, records, [...plan.qualified, ...plan.contenders].map((candidate) => candidate.teamId));
  const heldPicks = plan.contenders.filter((candidate) => baseIds.includes(candidate.teamId));
  const submittedPlan = advancedTeamIds.length > 0 ? { ...plan, qualified: [...plan.qualified, ...heldPicks], openPlaces: 0 } : plan;
  const overrideView = next === null ? null : buildOverrideView({ source: stage, target: next, plan: submittedPlan, records, audits: [], teamNames: names, groupLabel: (group) => groupLetter(stages, stageId, group), sourceStandings, fillerTeamIds: ops.draws[next.id]?.fillers.map((filler) => filler.teamId) ?? [], advancedTeamIds, receivingStageStarted: receivingStageStarted(snapshot.matches, next.id) });
  const shown = overrideView?.plan ?? plan;
  const redraw = redrawAvailability({ publishedAt: snapshot.tournament.publishedAt, source: stage, target: next, advancement: shown, entries: ops.entries, matches: snapshot.matches, snapshot: next === null ? null : ops.draws[next.id] });
  const standings = stage.format === 'round_robin' || stage.format === 'swiss' ? buildStageStandings({ stage, matches, teams, entries: ops.entries.filter((entry) => entry.stageId === stageId), voided, manualRankings: ops.manualRankings ?? [], tieResolutions: ops.tieResolutions }) : null;
  const ties = standings?.tables.flatMap((table) => unresolvedTies(table, next === null, stage.format !== 'swiss' || swissStageComplete(stage, snapshot.matches), { seedingTies: next !== null && !advancementSubmitted(stage, { ...snapshot, ...ops }) }).map((tie) => ({ ...tie, groupNo: table.group }))) ?? [];
  const confirmationError = confirmationReminder(stage, { ...snapshot, ...ops });
  const done = advancedTeamIds.length > 0;
  const step = done ? 'done' : countOutstanding(matches, voided) > 0 || matches.length === 0 ? 'rank' : ties.length > 0 ? 'tie' : shown.blockedReason !== null || next === null ? 'rank' : 'submit';
  const seatMismatch = advancementSeatMismatch({ source: stage, target: next, matches: snapshot.matches, entries: ops.entries, teams, manualRankings: ops.manualRankings ?? [], tieResolutions: ops.tieResolutions, overrides: records });
  const seatMismatchNote = advancementSeatMismatchNote(seatMismatch === 'mismatch', next !== null && withdrawalHasStarted(stages, snapshot.matches, next));
  const withdrawalReason = next === null ? '沒有下一階段' : withdrawalHasStarted(stages, snapshot.matches, next) ? '接收階段已有比賽開打，無法撤回。'
    : (next.format !== 'single_elim' && next.format !== 'double_elim') ? WITHDRAW_UNSUPPORTED : null;
  const submittedCandidates = advancedTeamIds.map((teamId) => shown.qualified.find((candidate) => candidate.teamId === teamId) ?? sourceStandings.find((candidate) => candidate.teamId === teamId)).filter((candidate) => candidate !== undefined);
  const withdrawals: { withdrawnTeamIds?: string[]; withdrawalsUnknown?: boolean } = {
    withdrawnTeamIds: [...shown.qualified, ...shown.contenders]
      .filter(({ teamId }) => withdrawnTeamIds?.has(teamId))
      .map(({ teamId }) => teamId),
    withdrawalsUnknown: withdrawnTeamIds === null,
  };
  return { ...withdrawals, confirmationError, step, seatMismatch, seatMismatchNote, submittedCandidates, nextStageName: next?.name ?? null, overrideView, records: ops.tieResolutions.filter((record) => record.stageId === stageId), names: Object.fromEntries(names), reason: shown.blockedReason, ties, plan: shown, withdraw: { enabled: done && withdrawalReason === null, reason: withdrawalReason }, redraw: { enabled: done && redraw.visible && redraw.reason === null, ...redraw }, adjust: { enabled: done && !confirmationError && next !== null && overrideView?.adjustDisabledReason === null, reason: confirmationError ?? overrideView?.adjustDisabledReason ?? null } };
}

export function swissRounds(snapshot: TournamentRenderSnapshot, stageId: string) {
  const stage = snapshot.stages.find((stage) => stage.id === stageId);
  if (!stage || stage.format !== 'swiss') return [];
  const matches = snapshot.matches.filter((match) => match.stageId === stageId);
  const next = swissNextRoundPrompts([stage], matches)[0]?.nextRound;
  const count = stage.config.roundCount ?? Math.max(0, ...matches.map((match) => swissRoundOf(match.matchKey) ?? 0));
  return Array.from({ length: count }, (_, index) => {
    const round = index + 1;
    const fixtures = matches.filter((match) => swissRoundOf(match.matchKey) === round && !isSwissReservation(match));
    const undrawn = fixtures.every(swissMatchAwaitingTeams);
    const playable = undrawn ? [] : fixtures.filter((match) => classifyMatch(match).kind !== 'bye' && !isEmptySwissSeat(match));
    const total = playable.length;
    const played = total - countOutstanding(playable);
    return { round, state: undrawn ? 'undrawn' as const : played === total ? 'done' as const : 'playing' as const, played, total, canDraw: next === round };
  });
}

export function buildSwissRoundWithdrawal(snapshot: TournamentRenderSnapshot, stage: StageRecord,
  entries: readonly StageEntryRecord[], reads: SwissWithdrawalReads, comparePairing = false): SwissRoundWithdrawal | null {
  if (stage.format !== 'swiss') return null;
  const matches = snapshot.matches.filter((match) => match.stageId === stage.id);
  const round = latestNonReservedSwissRound(matches);
  if (round < 2) return null;

  const { withdrawalData, withdrawnTeamIds, operationLog } = reads;
  if (withdrawalData === null || withdrawnTeamIds === null) {
    return { round, reason: swissWithdrawMessage('read_failed'), pairingChanged: false };
  }
  const teams = swissStageField(stage.id, entries, matches, snapshot.teams.filter((team) => team.divisionId === stage.divisionId));
  const later = new Set(snapshot.stages.filter((other) => other.divisionId === stage.divisionId && other.stageOrder > stage.stageOrder)
    .map((other) => other.id));
  const advancementSubmitted = entries.some((entry) => later.has(entry.stageId))
    || withdrawalData.advancementStageIds.some((id) => later.has(id))
    || snapshot.matches.some((match) => later.has(match.stageId) && swissRoundHasStarted(match));
  const roundSnapshot = withdrawalData.snapshots.find((entry) => entry.stageId === stage.id
    && entry.divisionId === stage.divisionId && entry.round === round);
  const code = swissRoundWithdrawalCode({ stage, published: snapshot.tournament.publishedAt !== null, round,
    matches, entrantCount: teams.length, advancementSubmitted, snapshot: roundSnapshot });
  return { round, reason: code === null ? null : swissWithdrawMessage(code), pairingChanged: comparePairing && code === null
    && swissPairingChanged({ stage, round, matches, teams, withdrawnTeamIds, snapshot: roundSnapshot, operationLog }) };
}

export function stageFinishedPrompt(prev: StageList, next: StageList) {
  return next.stages.flatMap<{ stageId: string; title: string; view: 'draw' | 'adv'; round: number | null }>((row) => {
    const old = prev.stages.find((entry) => entry.stageId === row.stageId);
    if (!old || row.submitted) return [];
    if (row.nextRound !== null && row.nextRound !== old.nextRound) return [{ stageId: row.stageId, title: `${row.divisionName} 第 ${row.finishedRound} 輪打完`, view: 'draw' as const, round: row.finishedRound }];
    if (old.state !== 'done' && row.state === 'done' && row.nextStageId !== null) return [{ stageId: row.stageId, title: `${row.divisionName} ${row.stageName}打完`, view: 'adv' as const, round: null }];
    return [];
  });
}

export type FinishedPrompt = ReturnType<typeof stageFinishedPrompt>[number];
export function finishedPromptKey(prompt: FinishedPrompt) { return `${prompt.stageId}:${prompt.round ?? 'stage'}`; }

export function buildOpsView(snapshot: TournamentRenderSnapshot, ops: OpsData, day?: string,
  publicSnapshot = toBoardPublicSnapshot(snapshot, ops), swissReads?: SwissWithdrawalReads): OpsView {
  const finalConfirmations = new Map(snapshot.stages.filter((stage) => isLastStage(stage, snapshot.stages))
    .map((stage) => [stage.id, confirmationGroups(stage, { ...snapshot, ...ops })]));
  const list = buildStageList(snapshot, ops, day, finalConfirmations);
  const swissWithdrawals = swissReads && Object.fromEntries(snapshot.stages.filter((stage) => stage.format === 'swiss')
    .map((stage) => [stage.id, buildSwissRoundWithdrawal(snapshot, stage, ops.entries, swissReads, true)]));
  for (const row of list.stages) {
    if (needsSwissRedraw(swissWithdrawals?.[row.stageId])) row.pending = true;
  }
  const lookup = buildLookup(publicSnapshot);
  const charts = buildCharts(publicSnapshot, lookup).map(chart => {
    const cycles = roundRobinCycles(publicSnapshot, lookup, chart);
    return cycles ? { ...chart, cycles } : chart;
  });
  return { list, announcements: ops.announcements, advancement: Object.fromEntries(list.stages.map((row) => [row.stageId, advancementStep(snapshot, ops, row.stageId, swissReads?.withdrawnTeamIds)])), rounds: Object.fromEntries(list.stages.map((row) => [row.stageId, swissRounds(snapshot, row.stageId)])), charts, rankGroups: Object.fromEntries(buildRankDivisions(publicSnapshot).flatMap((division) => division.stages).map((stage) => [stage.id, stage.groups])), bronzeIds: Object.fromEntries(snapshot.matches.filter((match) => match.matchKey === 'pl:p3-4').map((match) => [match.stageId, match.id])), standings: Object.fromEntries(list.stages.map((row) => [row.stageId, buildStandingsView(snapshot, ops, row.stageId, finalConfirmations.get(row.stageId))])),
    ...(swissWithdrawals && { swissWithdrawals }),
  };
}
