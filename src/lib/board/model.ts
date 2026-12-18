import { buildScoreRows, type ScoreRow } from '@/app/(app)/t/[id]/scoring/model';
import type { MatchCall, CallConflictReason } from '@/lib/calls/types';
import type { Division } from '@/lib/divisions/types';
import type { TournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { stageMatchTitle } from '@/lib/public/match-title-meta';
import { derivePlaceholderLabels, hasMatchStarted, matchRef, releasedCourtPair, scheduledPlayMinutes } from '@/lib/stages/schedule';
import { planPropagation } from '@/lib/stages/propagate';
import { classifyMatch } from '@/lib/stages/results';
import { isSwissReservation, swissRoundOf } from '@/lib/stages/swiss';

export type BoardStatus = 'gy' | 'wt' | 'lv' | 'dn';
export interface BoardMatch extends ScoreRow {
  boardStatus: Exclude<BoardStatus, 'gy'> | 'no';
  roundLabel: string;
  startRoundLabel: string;
  callGroupKey: string;
  allowedCourts: number[];
  allowDraws: boolean;
}
type CourtMatch = Pick<ScoreRow, 'id' | 'court' | 'scheduledAt' | 'status' | 'actualStartedAt'> & { playMinutes: number };
export interface BoardData {
  tournamentId: string;
  name: string;
  published: boolean;
  revision: number;
  renderedAt: number;
  days: string[];
  divisions: Pick<Division, 'id' | 'name' | 'divisionOrder'>[];
  courts: { courtNo: number; disabled: boolean }[];
  matches: BoardMatch[];
  teamStages?: Record<string, { stageId: string; byeRound?: number }>;
  /** Live board snapshots include rows that have no visible match card. */
  courtMove?: { matches: CourtMatch[]; calls: Pick<MatchCall, 'matchId' | 'courtNo' | 'batchId'>[] };
}
export interface CourtRow {
  courtNo: number;
  disabled: boolean;
  status: 'gy' | 'wt' | 'lv';
  match: BoardMatch | null;
}
export interface ScheduleGroup {
  key: string;
  time: string;
  matches: BoardMatch[];
  collapsed: boolean;
}

export function taipeiDay(timestamp: number | string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(timestamp));
}
export function defaultBoardDay(days: readonly string[], now: number): string {
  const today = taipeiDay(now);
  return [...days].sort((a, b) => Math.abs(Date.parse(a) - Date.parse(today)) - Math.abs(Date.parse(b) - Date.parse(today)) || a.localeCompare(b))[0] ?? today;
}
export function courtLayout(count: number): { columns: number; rowsPerColumn: number } {
  return count <= 8 ? { columns: 1, rowsPerColumn: Math.max(6, count) } : { columns: 2, rowsPerColumn: Math.ceil(count / 2) };
}
export function courtRowHeight(height: number, count: number): number {
  return (height - 56 - 56) / courtLayout(count).rowsPerColumn;
}
export function elapsedMinutes(startedAt: string | null, now: number): number {
  return startedAt === null ? 0 : Math.max(0, Math.floor((now - Date.parse(startedAt)) / 60_000));
}

function teamStages(snapshot: TournamentRenderSnapshot, voided: ReadonlySet<string>): NonNullable<BoardData['teamStages']> {
  const stages = new Map(snapshot.stages.map((stage) => [stage.id, stage]));
  const divisions = new Map(snapshot.teams.map((team) => [team.id, team.divisionId]));
  const latestRounds = new Map<string, number>();
  const assignments = new Map<string, { stageId: string; stageOrder: number; byeRound?: number }>();

  for (const match of snapshot.matches) {
    const stage = stages.get(match.stageId);
    if (!stage || voided.has(matchRef(match.stageId, match.matchKey))) continue;
    const a = match.teamAId !== null && divisions.get(match.teamAId) === stage.divisionId ? match.teamAId : null;
    const b = match.teamBId !== null && divisions.get(match.teamBId) === stage.divisionId ? match.teamBId : null;
    if (a === null && b === null) continue;

    const round = stage.format === 'swiss' ? swissRoundOf(match.matchKey) : null;
    if (stage.format === 'swiss') {
      if (round === null || round < 1 || round !== match.roundNo || isSwissReservation(match)) continue;
      latestRounds.set(stage.id, Math.max(round, latestRounds.get(stage.id) ?? 0));
    }
    const bye = classifyMatch(match).kind === 'bye' && (round === null || (
      match.matchNo === null && match.courtNo === null && match.scheduledAt === null
      && match.groupNo === null && !match.conditional && match.status === 'pending'
      && match.actualStartedAt == null && match.scoreA === null && match.scoreB === null && match.endScores === null));
    if ((a === null || b === null) && !bye) continue;
    for (const teamId of [a, b]) {
      if (teamId === null) continue;
      let assignment = assignments.get(teamId);
      if (!assignment || assignment.stageOrder < stage.stageOrder) {
        assignment = { stageId: stage.id, stageOrder: stage.stageOrder };
        assignments.set(teamId, assignment);
      }
      if (assignment.stageId === stage.id && round !== null && bye) {
        assignment.byeRound = Math.max(round, assignment.byeRound ?? 0);
      }
    }
  }
  return Object.fromEntries([...assignments].map(([teamId, { stageId, byeRound }]) => [
    teamId, byeRound !== undefined && byeRound === latestRounds.get(stageId) ? { stageId, byeRound } : { stageId },
  ]));
}

export function buildBoardData(snapshot: TournamentRenderSnapshot, calls: readonly MatchCall[], renderedAt: number, disabledCourts: ReadonlySet<number> = new Set()): BoardData {
  const tournamentCalls = calls.filter(({ tournamentId }) => tournamentId === snapshot.tournament.id);
  const called = new Set(tournamentCalls.map((call) => call.matchId));
  const minutesByStage = new Map(snapshot.stages.map((stage) => [stage.id, scheduledPlayMinutes(stage)]));
  const matchesById = new Map(snapshot.matches.map((match) => [match.id, match]));
  const stagesById = new Map(snapshot.stages.map((stage) => [stage.id, stage]));
  const matchesByStage = Map.groupBy(snapshot.matches, (match) => match.stageId);
  const titlesByStage = new Map(snapshot.stages.map((stage) => [
    stage.id, stageMatchTitle(stage, matchesByStage.get(stage.id) ?? [], snapshot.stages),
  ]));
  const voided = new Set(planPropagation(snapshot.stages, snapshot.matches).voided);
  const rows = buildScoreRows({
    ...snapshot, divisions: snapshot.schedule.divisions,
    eventDate: snapshot.schedule.days[0]?.date ?? null,
    teamNames: new Map(snapshot.teams.map((team) => [team.id, team.name])),
    placeholders: derivePlaceholderLabels(snapshot.stages, snapshot.matches),
    voided,
  });
  return {
    tournamentId: snapshot.tournament.id, name: snapshot.tournament.name,
    published: snapshot.tournament.publishedAt !== null, revision: snapshot.revision, renderedAt,
    days: snapshot.schedule.days.map((day) => day.date),
    divisions: snapshot.schedule.divisions.map(({ id, name, divisionOrder }) => ({ id, name, divisionOrder })),
    courts: snapshot.schedule.courts.map(({ courtNo }) => ({ courtNo, disabled: disabledCourts.has(courtNo) })).sort((a, b) => a.courtNo - b.courtNo),
    teamStages: teamStages(snapshot, voided),
    courtMove: {
      matches: snapshot.matches.filter(({ courtNo }) => courtNo !== null).map((row) => ({
        id: row.id, court: row.courtNo, status: row.status, actualStartedAt: row.actualStartedAt ?? null,
        scheduledAt: row.scheduledAt, playMinutes: minutesByStage.get(row.stageId) ?? 0,
      })),
      calls: tournamentCalls.map(({ matchId, courtNo, batchId }) => ({ matchId, courtNo, batchId })),
    },
    matches: rows.filter((row) => row.availability.kind !== 'bye' && row.availability.kind !== 'void').map((row) => {
      const match = matchesById.get(row.id)!;
      const stage = stagesById.get(row.stageId);
      const legacyRoundLabel = `${stage?.name ?? ''} R${match.roundNo}`.trim();
      const title = titlesByStage.get(row.stageId)?.(match);
      const roundLabel = title?.title || row.matchNoLabel || row.stageName;
      return {
        ...row,
        boardStatus: row.status === 'done' ? 'dn' : row.status === 'playing' ? 'lv' : called.has(row.id) ? 'wt' : 'no',
        roundLabel,
        startRoundLabel: title?.round ?? roundLabel,
        // Keep the schedule round used by batch selection, even when titles coincide or differ.
        callGroupKey: `${row.divisionId}-${legacyRoundLabel}`,
        allowedCourts: snapshot.schedule.divisions.find((division) => division.id === row.divisionId)?.courtNos ?? [],
        allowDraws: stage?.config !== undefined && 'allowDraws' in stage.config && stage.config.allowDraws === true,
      };
    }),
  };
}
export function matchesOnDay(data: BoardData, day: string): BoardMatch[] {
  return data.matches.filter((match) => match.scheduledAt === null || taipeiDay(match.scheduledAt) === day);
}
export function boardCourts(data: BoardData, day: string): CourtRow[] {
  const matches = matchesOnDay(data, day);
  return data.courts.map(({ courtNo, disabled }) => {
    const match = matches.find((match) => match.court === courtNo && match.boardStatus === 'lv')
      ?? matches.find((match) => match.court === courtNo && match.boardStatus === 'wt') ?? null;
    return { courtNo, disabled, match, status: match?.boardStatus === 'lv' ? 'lv' : match ? 'wt' : 'gy' };
  });
}
export function scheduleGroups(matches: readonly BoardMatch[], divisionId = ''): ScheduleGroup[] {
  const groups = new Map<string, BoardMatch[]>();
  for (const match of matches.filter((match) => !divisionId || match.divisionId === divisionId).sort((a, b) => (a.scheduledAt ?? 'z').localeCompare(b.scheduledAt ?? 'z') || (a.divisionOrder ?? 0) - (b.divisionOrder ?? 0) || (a.matchNo ?? 0) - (b.matchNo ?? 0) || (a.court ?? Infinity) - (b.court ?? Infinity))) {
    const key = match.scheduledAt === null ? 'unscheduled' : String(Date.parse(match.scheduledAt));
    groups.set(key, [...(groups.get(key) ?? []), match]);
  }
  return [...groups].map(([key, entries]) => ({ key, time: entries[0].scheduledAt === null ? '未排時間' : new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(entries[0].scheduledAt)), matches: entries, collapsed: entries.every((match) => match.boardStatus === 'dn') }));
}
export const callReasonText: Record<CallConflictReason, string> = {
  not_pending: '這場已開始或已完賽', teams_not_ready: '隊伍尚未確定', not_published: '賽事尚未發布',
  already_called: '這場已叫場', not_called: '這場尚未叫場', court_not_allocated: '場地不屬於這個組別', court_busy: '場地被占用',
  team_busy: '隊伍還在別場', court_unavailable: '場地無法使用',
};
export function moveCourtOptions(data: BoardData, match: BoardMatch): number[] {
  const candidates = data.courts.filter(({ courtNo, disabled }) => !disabled && courtNo !== match.court
    && match.allowedCourts.includes(courtNo)).map(({ courtNo }) => courtNo);
  if (!data.courtMove) {
    return candidates.filter((court) => !data.matches.some((other) =>
      other.id !== match.id && other.court === court && (other.boardStatus === 'lv' || other.boardStatus === 'wt')));
  }

  const scheduled = new Map(data.courtMove.matches.map((row) => [row.id, row]));
  const occupancy = new Map<string, Pick<CourtMatch, 'id' | 'court' | 'status' | 'actualStartedAt'>>(scheduled);
  const calls = new Map(data.courtMove.calls.map(({ matchId, courtNo }) => [matchId, courtNo]));
  // Visible rows can reflect this board's writes while the server snapshot refreshes.
  for (const row of data.matches) {
    const original = scheduled.get(row.id);
    occupancy.set(row.id, row);
    if (row.boardStatus === 'wt' && row.court !== null && (!calls.has(row.id) || row.court !== original?.court)) {
      calls.set(row.id, row.court);
    } else if (row.boardStatus === 'no' || (original && original.status !== row.status)) {
      calls.delete(row.id);
    }
    if (original) scheduled.set(row.id, { ...original, ...row });
  }
  const occupied = new Set([...calls].filter(([id]) => id !== match.id).map(([, court]) => court));
  for (const other of occupancy.values()) {
    if (other.id !== match.id && other.court !== null && hasMatchStarted(other)) occupied.add(other.court);
  }
  const available = candidates.filter((court) => !occupied.has(court));
  const moving = scheduled.get(match.id);
  if (match.boardStatus !== 'lv' || !moving?.scheduledAt) return available;

  const calledIds = new Set(calls.keys());
  const start = Date.parse(moving.scheduledAt);
  const end = start + moving.playMinutes * 60_000;
  return available.filter((court) => ![...scheduled.values()].some((other) => {
    if (other.id === match.id || other.court !== court || !other.scheduledAt) return false;
    const otherStart = Date.parse(other.scheduledAt);
    return start < otherStart + other.playMinutes * 60_000 && otherStart < end
      && !releasedCourtPair(moving, other, calledIds);
  }));
}

/** Score pads preselect only when correcting a finished match (D113: both teams must be chosen). */
export function initialPadScores(match: { boardStatus: string; scoreA: number | null; scoreB: number | null }): { a: number | null; b: number | null } {
  return match.boardStatus === 'dn' ? { a: match.scoreA, b: match.scoreB } : { a: null, b: null };
}

/** Compact match number for the schedule column (canvas shows "#17"). */
export function shortMatchNo(match: { matchNo?: number | null; matchNoLabel: string | null }): string {
  return match.matchNo != null ? `#${match.matchNo}` : (match.matchNoLabel ?? "");
}

export interface TeamResult {
  id: string; name: string; divisionName: string; current: BoardMatch | null; next: BoardMatch | null;
}
type SearchRoster = readonly { divisionName: string; teams: readonly { id: string; name: string }[] }[];
function hasTeamFixture(match: BoardMatch, teamId: string): boolean {
  return match.teamAId !== null && match.teamBId !== null && (match.teamAId === teamId || match.teamBId === teamId);
}
/** Earliest unfinished fixture, including delayed, called and in-progress matches. */
export function nextTeamMatch(matches: readonly BoardMatch[], teamId: string): BoardMatch | null {
  return matches.filter((match) => match.boardStatus !== 'dn' && hasTeamFixture(match, teamId))
    .sort((a, b) => (a.scheduledAt === null ? Infinity : Date.parse(a.scheduledAt)) - (b.scheduledAt === null ? Infinity : Date.parse(b.scheduledAt)) || (a.matchNo ?? Infinity) - (b.matchNo ?? Infinity) || a.id.localeCompare(b.id))[0] ?? null;
}
export function findTeams(matches: readonly BoardMatch[], search: string, roster?: SearchRoster): TeamResult[] {
  const needle = search.trim().toLocaleLowerCase();
  if (!needle) return [];
  const uncalled = matches.filter((match) => match.boardStatus === 'no');
  const teams = new Map<string, TeamResult>();
  // Style previews without a roster can still derive names from their fixtures.
  const groups = roster ?? matches.map((match) => ({
    divisionName: match.divisionName ?? '',
    teams: [{ id: match.teamAId, name: match.teamA }, { id: match.teamBId, name: match.teamB }],
  }));
  for (const { divisionName, teams: group } of groups) {
    for (const { id, name } of group) {
      if (!id || !name.toLocaleLowerCase().includes(needle) || teams.has(id)) continue;
      const current = matches.find((m) => hasTeamFixture(m, id) && m.boardStatus === 'lv')
        ?? matches.find((m) => hasTeamFixture(m, id) && m.boardStatus === 'wt') ?? null;
      teams.set(id, { id, name, divisionName, current, next: nextTeamMatch(uncalled, id) });
    }
  }
  return [...teams.values()].sort((a, b) => Number(Boolean(b.current)) - Number(Boolean(a.current))).slice(0, 8);
}
