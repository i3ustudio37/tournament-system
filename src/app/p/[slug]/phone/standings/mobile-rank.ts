import type { PublicTournamentV1 } from '@contract/v1';
import { buildRankDivisions, OVERALL, rankOptions, resolveRankSelection, type RankDivision, type RankRow, type RankSelection } from '@participant/model/rankView';
import { buildOverall } from '@participant/model/view';

export interface MobileRankRow extends RankRow { pending?: boolean }
export interface MobileRankDivision extends RankDivision {
  overall: MobileRankRow[] | null;
  overallComplete: boolean;
  pendingRange: { start: number; end: number } | null;
}

/** 同 App 最終版：兩種寬度共用公開總名次與本組隊伍，不從比賽重算名次。 */
export function buildMobileRanks(snapshot: PublicTournamentV1): MobileRankDivision[] {
  const overall = buildOverall(snapshot);
  return buildRankDivisions(snapshot).map((division) => {
    const index = snapshot.results.overallPlacements?.findIndex((entry) => entry.divisionId === division.id || entry.divisionId === null && snapshot.schedule.divisions.length === 1) ?? -1;
    const list = overall[index], entry = snapshot.results.overallPlacements?.[index];
    const rows: MobileRankRow[] | null = list && entry ? list.bands.flatMap((band) => band.teams.map((team) => ({
      key: team.teamId, teamId: team.teamId, team: team.name, rank: entry.places.find((place) => place.teamId === team.teamId)?.place ?? null,
      label: band.place, adjustment: team.adjustment,
    }))).concat(list.disqualified.map((team) => ({ key: team.teamId, teamId: team.teamId, team: team.name, rank: null,
      label: '取消資格', adjustment: '主辦方調整・取消資格' }))) : null;
    let pendingRange: MobileRankDivision['pendingRange'] = null;
    if (list && rows && !list.complete) {
      const excluded = new Set(rows.map((row) => row.teamId));
      const teams = snapshot.teams.filter((team) => team.divisionId === division.id);
      const pending = teams.filter((team) => !excluded.has(team.id)).sort((a, b) => a.teamNo - b.teamNo);
      const occupied = new Set(list.bands.flatMap((band) => band.teams.map((_, i) => band.startPlace + i)));
      const free = Array.from({ length: Math.max(0, teams.length - list.disqualified.length) }, (_, i) => i + 1).filter((place) => !occupied.has(place));
      if (pending.length && free.length) {
        pendingRange = { start: free[0], end: free[free.length - 1] };
        const index = rows.findIndex((row) => row.rank === null || row.rank > pendingRange!.start);
        rows.splice(index < 0 ? rows.length : index, 0, ...pending.map((team) => ({ key: team.id, teamId: team.id, team: team.name,
          rank: null, label: '未定名次', adjustment: null, pending: true })));
      }
    }
    return { ...division, overall: rows, overallComplete: list?.complete ?? false, pendingRange };
  });
}

export function mobileRankSelection(division: MobileRankDivision, saved: RankSelection | undefined, followed: ReadonlySet<string>): RankSelection {
  const valid = saved && rankOptions(division).some((option) => option.id === saved.stageId) ? saved : undefined;
  if (!valid && division.overall !== null && (division.overallComplete || division.overall.some((row) => row.rank !== null)
    || division.stages.every((stage) => stage.groups.every((group) => !group.numeric)))) return { stageId: OVERALL, groupId: 'all' };
  // 原 resolve 會把任何 overall 都視為完成，暫時沒有已定名次的循環賽需走原階段預設。
  return resolveRankSelection(valid ? division : { ...division, overall: null }, valid, followed);
}

export const pendingRankLabel = (range: NonNullable<MobileRankDivision['pendingRange']>) =>
  range.start === range.end ? `爭取第 ${range.start} 名` : `爭取 ${range.start}–${range.end} 名`;
