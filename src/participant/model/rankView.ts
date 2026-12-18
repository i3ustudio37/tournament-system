/** 排名卡片的選擇與截斷；名次只取公開 results，不從比賽推算。 */
import type { PublicTournamentV1 } from '@contract/v1';
import { buildLookup, buildOverall, buildPlacements, buildStandings, numericRankStatus, type StandingsRow, type SwissRankCriterion } from './view';


export const OVERALL = 'overall';
export interface RankRow {
  key: string;
  teamId: string | null;
  team: string;
  rank: number | null;
  label: string;
  adjustment: string | null;
  standing?: StandingsRow;
  pending?: boolean;
}
export interface RankGroup {
  id: string;
  name: string;
  rows: RankRow[];
  status: string;
  confirmation?: 'reference' | 'confirmed';
  /** 淘汰賽階段名次的確認狀態；不使用小組提示。 */
  finalConfirmation?: 'reference' | 'confirmed';
  numeric: boolean;
  tiebreakers?: readonly string[];
  tiebreakNote?: string;
  swissCriteria?: readonly SwissRankCriterion[];
  tiePlayoff?: boolean;
  /** 從同階段的場次補上尚未有排名的參賽隊伍，只用於預設選擇。 */
  teamIds: string[];
}
export interface RankStage { id: string; name: string; groups: RankGroup[] }
export interface RankDivision {
  id: string;
  name: string;
  stages: RankStage[];
  overall: RankRow[] | null;
  overallComplete: boolean;
  overallConfirmation?: 'reference' | 'confirmed';
  hasPendingTieResolution?: boolean;
  pendingRange: { start: number; end: number } | null;
}
export interface RankSelection { stageId: string; groupId: string }

export function numericRankRow(row: StandingsRow): RankRow {
  return {
    key: row.teamId, teamId: row.teamId, team: row.team, rank: row.rank,
    label: `第 ${row.rank} 名${row.tied ? '，並列' : ''}`, adjustment: row.adjustment, standing: row,
  };
}

export function buildRankDivisions(snapshot: PublicTournamentV1): RankDivision[] {
  const lookup = buildLookup(snapshot);
  const standings = buildStandings(snapshot, lookup);
  const placements = buildPlacements(snapshot, lookup);
  const overall = buildOverall(snapshot, lookup);
  return [...snapshot.schedule.divisions].sort((a, b) => a.divisionOrder - b.divisionOrder).map((division) => {
    const overallIndex = (snapshot.results.overallPlacements ?? []).findIndex((o) => o.divisionId === division.id || (o.divisionId === null && snapshot.schedule.divisions.length === 1));
    const list = overall[overallIndex];
    const entry = snapshot.results.overallPlacements?.[overallIndex];
    const finalRows = list && entry ? list.bands.flatMap((band) => band.teams.map((team): RankRow => ({
      key: team.teamId, teamId: team.teamId, team: team.name,
      rank: entry.places.find((p) => p.teamId === team.teamId)?.place ?? null,
      label: band.place, adjustment: team.adjustment,
    }))).concat(list.disqualified.map((team): RankRow => ({
      key: team.teamId, teamId: team.teamId, team: team.name, rank: null, label: '取消資格', adjustment: '主辦方調整・取消資格',
    }))) : null;
    let pendingRange: RankDivision['pendingRange'] = null;
    if (list && finalRows && !list.complete) {
      const excluded = new Set(finalRows.map((row) => row.teamId));
      const teams = snapshot.teams.filter((team) => team.divisionId === division.id);
      const pending = teams.filter((team) => !excluded.has(team.id)).sort((a, b) => a.teamNo - b.teamNo);
      const occupied = new Set(list.bands.flatMap((band) => band.teams.map((_, i) => band.startPlace + i)));
      const free = Array.from({ length: Math.max(0, teams.length - list.disqualified.length) }, (_, i) => i + 1).filter((place) => !occupied.has(place));
      if (pending.length && free.length) {
        pendingRange = { start: free[0], end: free[free.length - 1] };
        const index = finalRows.findIndex((row) => row.rank === null || row.rank > pendingRange!.start);
        finalRows.splice(index < 0 ? finalRows.length : index, 0, ...pending.map((team): RankRow => ({
          key: team.id, teamId: team.id, team: team.name, rank: null, label: '未定名次', adjustment: null, pending: true,
        })));
      }
    }
    const stages = snapshot.stages.filter((s) => s.divisionId === division.id).sort((a, b) => a.stageOrder - b.stageOrder).map((stage): RankStage => {
      const numeric = stage.format === 'round_robin' || stage.format === 'swiss';
      const rawTables = snapshot.results.standings.filter((t) => t.stageId === stage.id);
      // 單組循環賽的積分表 groupNo 是 null、比賽卻是 groupNo 1；照不分組處理才對得上表。
      const singleTable = rawTables.length === 1 && rawTables[0].groupNo === null;
      const grouped = (stage.format === 'round_robin' || stage.format === 'group_double_elim') && !singleTable;
      const placement = placements.find((p) => p.key === stage.id);
      const rawPlacement = snapshot.results.finalPlacements.find((p) => p.stageId === stage.id);
      const groupNumbers = grouped ? [...new Set([
        ...rawTables.map((t) => t.groupNo),
        ...(rawPlacement?.places ?? []).map((p) => p.groupNo),
        ...snapshot.matches.filter((m) => m.stageId === stage.id).map((m) => m.groupNo),
      ].filter((n): n is number => n !== null))].sort((a, b) => a - b) : [];
      const groups = (groupNumbers.length ? groupNumbers : [null]).map((groupNo): RankGroup => {
        const id = String(groupNo ?? 'all');
        const rawTable = rawTables.find((t) => !grouped || t.groupNo === groupNo);
        const table = rawTable ? standings.find((t) => t.key === `${stage.id}:${rawTable.groupNo ?? 'all'}`) : undefined;
        const rows: RankRow[] = numeric ? (table?.rows ?? []).map(numericRankRow) : (placement?.rows ?? []).filter((_, i) => !grouped || (rawPlacement?.places?.[i]?.groupNo ?? null) === groupNo).map((row, i) => ({
          key: row.key, teamId: row.teamId, team: row.team,
          // buildPlacements 的 key 也保留 places:null 時由 scope 列出的待定名次。
          rank: (rawPlacement?.places ?? []).filter((p) => !grouped || p.groupNo === groupNo)[i]?.place ?? Number(row.key.split(':')[0]),
          label: row.place, adjustment: row.adjustment,
        }));
        const matches = snapshot.matches.filter((m) => m.stageId === stage.id && (!grouped || m.groupNo === groupNo));
        const confirmation = numeric ? table?.confirmation
          : rawPlacement?.groupConfirmations?.find((entry) => entry.groupNo === groupNo)?.confirmation;
        const finalConfirmation = stage.format === 'single_elim' || stage.format === 'double_elim' ? placement?.confirmation : undefined;
        return {
          ...(confirmation === undefined ? {} : { confirmation }),
          ...(finalConfirmation === undefined ? {} : { finalConfirmation }),
          id, name: rawTable?.groupLabel ? `${rawTable.groupLabel} 組` : groupNo === null ? '' : `第 ${groupNo} 組`,
          ...(table?.swissCriteria ? { swissCriteria: table.swissCriteria } : {}),
          ...(table?.tiebreakers ? { tiebreakers: table.tiebreakers } : {}),
          ...(table?.tiebreakNote ? { tiebreakNote: table.tiebreakNote } : {}),
          rows, numeric, tiePlayoff: table?.tiePlayoff ?? false,
          status: numeric ? table ? numericRankStatus(table) : '暫定' : placement?.status ?? '暫定',
          teamIds: [...new Set([...rows.map((r) => r.teamId), ...matches.flatMap((m) => [m.teamAId, m.teamBId])].filter((id): id is string => id !== null))],
        };
      });
      return { id: stage.id, name: stage.name, groups };
    });
    return { id: division.id, name: division.name, stages, overall: finalRows, overallComplete: list?.complete ?? false,
      ...(list?.confirmation === undefined ? {} : { overallConfirmation: list.confirmation }),
      hasPendingTieResolution: entry?.hasPendingTieResolution ?? false, pendingRange };
  });
}

export function rankOptions(division: RankDivision) {
  return [...(division.overall !== null ? [{ id: OVERALL, name: '總名次' }] : []), ...division.stages.map(({ id, name }) => ({ id, name }))];
}
export function defaultRankSelection(division: RankDivision, followed: ReadonlySet<string>): RankSelection {
  // 已完成、已有確定名次，或整個組別只有淘汰賽（階段只會列「待定」）時，總名次最有用。
  if (division.overall !== null && (division.overallComplete || division.overall.some((row) => row.rank !== null) || division.stages.every((s) => s.groups.every((g) => !g.numeric)))) return { stageId: OVERALL, groupId: 'all' };
  for (const stage of [...division.stages].reverse()) {
    const group = stage.groups.find((g) => g.teamIds.some((id) => followed.has(id)));
    if (group) return { stageId: stage.id, groupId: group.id };
  }
  const stage = [...division.stages].reverse().find((s) => s.groups.some((g) => g.rows.some((r) => r.teamId !== null))) ?? division.stages[0];
  return { stageId: stage?.id ?? '', groupId: stage?.groups[0]?.id ?? 'all' };
}
export function resolveRankSelection(division: RankDivision, saved: RankSelection | undefined, followed: ReadonlySet<string>): RankSelection {
  if (!saved || !rankOptions(division).some((s) => s.id === saved.stageId)) return defaultRankSelection(division, followed);
  if (saved.stageId === OVERALL) return { stageId: OVERALL, groupId: 'all' };
  const groups = division.stages.find((s) => s.id === saved.stageId)!.groups;
  return { ...saved, groupId: groups.some((g) => g.id === saved.groupId) ? saved.groupId : groups[0]?.id ?? 'all' };
}
export function rankControls(division: RankDivision, selection: RankSelection) {
  const options = rankOptions(division);
  const groups = division.stages.find((s) => s.id === selection.stageId)?.groups ?? [];
  return { options, groups, showStages: options.length > 1, showGroups: groups.length > 1 };
}
export function podium(division: RankDivision) {
  if (division.overall === null || !division.overallComplete) return [];
  return [3, 1, 2].map((rank) => ({ rank, teams: division.overall!.filter((row) => row.rank === rank) }));
}

/** 高度預算包含省略列；保留所有追蹤隊伍，避免與前段重複。 */
export function truncateRankRows(rows: RankRow[], height: number, rowHeight: number, followed: ReadonlySet<string>) {
  const capacity = Math.max(0, Math.floor(height / rowHeight));
  if (rows.length <= capacity) return { top: rows, extra: [], gap: false, truncated: false };
  let count = capacity;
  while (count > 0) {
    const extra = rows.slice(count).filter((r) => r.teamId !== null && followed.has(r.teamId));
    if (count * rowHeight + extra.length * rowHeight + (extra.length ? 28 : 0) <= height) break;
    count--;
  }
  const top = rows.slice(0, count);
  const extra = rows.slice(count).filter((r) => r.teamId !== null && followed.has(r.teamId));
  return { top, extra, gap: extra.length > 0, truncated: true };
}

export function pendingRankLabel(range: NonNullable<RankDivision['pendingRange']>): string {
  return range.start === range.end ? `爭取第 ${range.start} 名` : `爭取 ${range.start}–${range.end} 名`;
}
