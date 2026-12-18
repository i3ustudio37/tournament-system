import type { TournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { disqualifiedTeamIdsOf } from '@/lib/public/advancement-adjustments';
import { deriveOverallPlacements } from '@/lib/stages/overall';
import { overallView } from '@/lib/stages/overall-view';
import { groupLetter } from '@/lib/stages/labels';
import { placementSeedsForStageData, planPropagation, resolveStagePlacements } from '@/lib/stages/propagate';
import { countOutstanding } from '@/lib/stages/results';
import { swissStageComplete } from '@/lib/stages/swiss';
import { buildBoardData, type BoardMatch } from './model';
import { buildStandingsView, type OpsData } from './ops-model';
import type { BoardFormatView } from './format-model';

export function buildTeamList(snapshot: TournamentRenderSnapshot, withdrawn: ReadonlySet<string> = new Set()) {
  return [...snapshot.schedule.divisions].sort((a, b) => a.divisionOrder - b.divisionOrder).map((division) => ({
    divisionId: division.id, divisionName: division.name,
    teams: snapshot.teams.filter((team) => team.divisionId === division.id).sort((a, b) => a.teamNo != null && b.teamNo != null ? a.teamNo - b.teamNo || a.name.localeCompare(b.name, 'zh-TW') : a.name.localeCompare(b.name, 'zh-TW')).map(({ id, name }) => ({ id, name, withdrawn: withdrawn.has(id) })),
  }));
}
export const infoStatusText = { no: '未安排', wt: '已叫場', lv: '進行中', dn: '已完賽' };
export function buildTeamPage(teamId: string, snapshot: TournamentRenderSnapshot, ops: OpsData, boardMatches: readonly BoardMatch[], withdrawn: ReadonlySet<string> = new Set()) {
  const team = snapshot.teams.find((team) => team.id === teamId);
  if (!team) return null;
  const stageLabel = (stageId: string) => {
    const stage = snapshot.stages.find((stage) => stage.id === stageId);
    const entry = ops.entries.find((entry) => entry.stageId === stageId && entry.teamId === teamId);
    return `${stage?.name ?? ''}${entry?.groupNo != null && (stage?.config.groupCount ?? 1) > 1 ? ` ${groupLetter(snapshot.stages, stageId, entry.groupNo)} 組` : ''}`;
  };
  const last = snapshot.stages.filter((stage) => ops.entries.some((entry) => entry.stageId === stage.id && entry.teamId === teamId)).sort((a, b) => b.stageOrder - a.stageOrder)[0];
  const matches = boardMatches.filter((match) => match.teamAId === teamId || match.teamBId === teamId).sort((a, b) => (a.matchNo ?? Infinity) - (b.matchNo ?? Infinity)).map((match) => {
    const ownA = match.teamAId === teamId;
    const own = ownA ? match.scoreA : match.scoreB;
    const other = ownA ? match.scoreB : match.scoreA;
    const score = match.boardStatus === 'dn' && own !== null && other !== null ? { own, other } : null;
    return { matchId: match.id, matchNo: match.matchNo, stageLabel: stageLabel(match.stageId), opponentName: (ownA ? match.teamBId : match.teamAId) ? (ownA ? match.teamB : match.teamA) : '待定', state: match.boardStatus, score, result: score ? score.own > score.other ? '勝' as const : score.own < score.other ? '負' as const : '和' as const : null };
  });
  const candidates = boardMatches.filter((match) => match.teamAId === teamId || match.teamBId === teamId);
  const next = candidates.find((match) => match.boardStatus === 'lv') ?? candidates.find((match) => match.boardStatus === 'wt') ?? candidates.filter((match) => match.boardStatus === 'no' && match.teamAId && match.teamBId).sort((a, b) => (a.scheduledAt === null ? Infinity : Date.parse(a.scheduledAt)) - (b.scheduledAt === null ? Infinity : Date.parse(b.scheduledAt)) || (a.matchNo ?? Infinity) - (b.matchNo ?? Infinity))[0];
  return { withdrawn: withdrawn.has(teamId), id: teamId, name: team.name, divisionId: team.divisionId, label: [snapshot.schedule.divisions.find((division) => division.id === team.divisionId)?.name, last ? stageLabel(last.id) : ''].filter(Boolean).join(' '), matches,
    record: { won: matches.filter((match) => match.result === '勝').length, drawn: matches.filter((match) => match.result === '和').length, lost: matches.filter((match) => match.result === '負').length },
    pointsFor: matches.reduce((sum, match) => sum + (match.score?.own ?? 0), 0), pointsAgainst: matches.reduce((sum, match) => sum + (match.score?.other ?? 0), 0), next: next && !withdrawn.has(teamId) ? matches.find((match) => match.matchId === next.id)! : null };
}
export interface AwardCard { divisionId: string; divisionName: string; awardPlaces?: number | null; state: 'done' | 'playing'; rows: { place: number; teamName: string }[] }
export function buildAwards(snapshot: TournamentRenderSnapshot, ops: OpsData): AwardCard[] {
  const seeds = placementSeedsForStageData(ops.entries, snapshot.teams);
  const voided = new Set(planPropagation(snapshot.stages, snapshot.matches, seeds).voided);
  return buildTeamList(snapshot).map(({ divisionId, divisionName }): AwardCard => {
    const stages = snapshot.stages.filter((stage) => stage.divisionId === divisionId).sort((a, b) => a.stageOrder - b.stageOrder);
    const last = stages.at(-1);
    const teams = snapshot.teams.filter((team) => team.divisionId === divisionId);
    const matches = snapshot.matches.filter((match) => stages.some((stage) => stage.id === match.stageId));
    const awardPlaces = ops.awardSettings.find((setting) => setting.divisionId === divisionId)?.awardPlaces ?? null;
    const overall = deriveOverallPlacements({ stages, matches, teams, entries: ops.entries, manualRankings: ops.manualRankings ?? [], tieResolutions: ops.tieResolutions, disqualifiedTeamIds: disqualifiedTeamIdsOf(ops.overrides) });
    const stageMatches = matches.filter((match) => match.stageId === last?.id);
    const complete = overall ? overall.complete : Boolean(last && stageMatches.length > 0 && countOutstanding(stageMatches, voided) === 0 && (last.format !== 'swiss' || swissStageComplete(last, stageMatches)));
    const card: AwardCard = { divisionId, divisionName, awardPlaces, state: complete ? 'done' : 'playing', rows: [] };
    if (!last || (awardPlaces === null && !complete)) return card;
    const names = new Map(teams.map((team) => [team.id, team.name]));
    if (overall) {
      const bands = overallView(overall, awardPlaces).bands.filter((band) => band.awarded);
      const covered = new Set<number>();
      for (const band of bands) {
        band.teamIds.forEach((id) => card.rows.push({ place: band.place, teamName: names.get(id) ?? '—' }));
        for (let i = 0; i < band.teamIds.length; i++) covered.add(band.place + i);
      }
      // Completed DQ results deliberately have no replacement rows.
      if (!complete && awardPlaces !== null) for (let place = 1; place <= awardPlaces; place++) if (!covered.has(place)) card.rows.push({ place, teamName: '—' });
      card.rows.sort((a, b) => a.place - b.place);
    } else if (last.format === 'single_elim' || last.format === 'double_elim') {
      const placements = resolveStagePlacements(last, stageMatches, seeds.get(last.id))?.placements ?? [];
      if (awardPlaces === null) {
        card.rows = placements.flatMap(({ rank, teamId }) => teamId === null ? [] : [{ place: rank, teamName: names.get(teamId) ?? '—' }]);
        return card;
      }
      const limit = Math.min(awardPlaces, last.config.placementScope ?? 2);
      for (let place = 1; place <= limit; place++) {
        const rows = placements.filter((row) => row.rank === place);
        if (rows.length) card.rows.push(...rows.map((row) => ({ place, teamName: names.get(row.teamId ?? '') ?? '—' })));
        else if (!placements.some((row) => row.rank < place && row.rank + placements.filter((other) => other.rank === row.rank).length > place)) card.rows.push({ place, teamName: '—' });
      }
    } else if (last.format !== 'group_double_elim' && (last.config.groupCount ?? 1) <= 1) {
      const rows = buildStandingsView(snapshot, ops, last.id).tables[0]?.rows ?? [];
      card.rows = complete ? rows.filter((row) => awardPlaces === null || row.rank <= awardPlaces).map((row) => ({ place: row.rank, teamName: row.name })) : Array.from({ length: awardPlaces ?? 0 }, (_, index) => ({ place: index + 1, teamName: '—' }));
    }
    return card;
  });
}
export function buildInfoView(snapshot: TournamentRenderSnapshot, ops: OpsData, matches = buildBoardData(snapshot, [], 0).matches, withdrawn: ReadonlySet<string> = new Set()) {
  return { teams: buildTeamList(snapshot, withdrawn), pages: Object.fromEntries(snapshot.teams.map((team) => [team.id, buildTeamPage(team.id, snapshot, ops, matches, withdrawn)])), awards: buildAwards(snapshot, ops) };
}
export type InfoView = ReturnType<typeof buildInfoView> & { format?: BoardFormatView };
