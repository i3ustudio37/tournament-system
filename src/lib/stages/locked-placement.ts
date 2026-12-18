import { divisionDayWindows, type EventSchedule } from '@/lib/divisions/types';
import {
  type DrawSnapshot,
  type Slot,
  occupancyMinutes,
} from '@/lib/engine';
import type { DeadlineSearchOptions, PinnedMatch } from '@/lib/engine/scheduler';

import { hasRecordedPlay, RETAINED_NO_YIELD_NOTE, STALE_DRAW_REDRAWN_WARNING, type BatchPlanInput } from './division-batch';
import {
  drawRequestedSnapshot, generateTournamentSchedule, type GeneratedStage, type GenerationCandidates, type GenerationDiagnostics,
  type GenerationInput, type GenerationResult, type GenerationSuccess,
} from './generate';
import { classifyDivisionStatuses } from './generate-readiness';
import { resolveBatchTargets, resolveSingleDivisionTarget } from './generation-status';
import { findLockedOrderBlockers, type ScheduledRow } from './locked-order';
import { calendarDateFromTimestamp } from './mapping';
import { buildFeedSlots, resolveStage, type ResolvedSlots } from './propagate';
import { toRetainedMatches } from './retained-matches';
import type { ScoredMatchRecord } from './results';
import { eventMinute, findScheduleConflicts, matchRef, playMinutes } from './schedule';
import type { MatchRecord, StageRecord } from './types';
import { eventDayOffsets } from './types';

export interface ScheduleEditMatch extends ScoredMatchRecord {
  scheduleLocked: boolean;
}

export type LockedMatchReason = '衝突' | '比賽先後' | '階段先後' | '排不進';

export interface BlockingLockedMatch {
  matchId: string;
  matchNo: number | null;
  divisionId: string;
  divisionName: string;
  reason: LockedMatchReason;
  // Older style-check fixtures supply only the display fields.
  source?: 'unlockable' | 'retained' | 'recorded';
}

export function lockedMatchSource(match: ScheduleEditMatch, inTarget: boolean): NonNullable<BlockingLockedMatch['source']> {
  return hasRecordedPlay(match) ? 'recorded' : inTarget ? 'unlockable' : 'retained';
}

export const LOCKED_GENERATION_ERROR = '無法產生賽程，請先處理下列阻擋排程的場次。';
export const ORDER_GENERATION_ERROR = '無法產生賽程，請先調整場次的先後順序。';
export const CONFLICT_GENERATION_ERROR = '無法產生賽程，請先處理場次衝突。';
export const NUMBER_GENERATION_ERROR = '無法產生賽程，場次號已達上限。';

type LockedBatchPlan =
  | { ok: true; targetDivisionIds: string[]; generated: GeneratedStage[]; warnings: string[] }
  | { ok: false; error: string; diagnostics?: GenerationDiagnostics; blockedLockedMatches?: BlockingLockedMatch[]; conflictMessages?: string[] };

type LockedBatchInput = Omit<BatchPlanInput, 'matches'> & { matches: readonly ScheduleEditMatch[] };

const MAX_MATCH_NO = 2_147_483_647;
const refOf = (match: Pick<MatchRecord, 'stageId' | 'matchKey'>) => matchRef(match.stageId, match.matchKey);

/** Same allocation and half-open start window as S12a and adjust_match_v1. */
export function isAllowedPlacement(
  schedule: EventSchedule,
  divisionId: string,
  dayIndex: number,
  courtNo: number,
  minute: number,
): boolean {
  const division = schedule.divisions.find(({ id }) => id === divisionId);
  const day = schedule.days[dayIndex];
  return day !== undefined && division !== undefined && division.dayIndexes.includes(dayIndex)
    && schedule.courts.some((court) => court.courtNo === courtNo) && division.courtNos.includes(courtNo)
    && divisionDayWindows(day, division).some(({ startMinute, endMinute }) => minute >= startMinute && minute < endMinute);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function timeKey(timestamp: string | null): number {
  const time = Date.parse(timestamp ?? '');
  return Number.isFinite(time) ? time : Infinity;
}

/** Use the release set and ordering of persist_division_schedules_v2. */
export function assignScheduleV2Numbers(
  generated: readonly GeneratedStage[],
  fixed: readonly Pick<MatchRecord, 'stageId' | 'matchKey' | 'matchNo'>[],
): boolean {
  const byRef = new Map(fixed.map((match) => [refOf(match), match]));
  let next = fixed.reduce((max, match) => Math.max(max, match.matchNo ?? 0), 0) + 1;
  const candidates = generated.flatMap(({ stage, rows }) => rows.flatMap((row) => {
    const old = byRef.get(matchRef(stage.id, row.match_key));
    if (old !== undefined || row.scheduled_at == null || row.court_no == null) {
      row.match_no = old?.matchNo ?? null;
      return [];
    }
    return [{ stage, row, time: Date.parse(row.scheduled_at), court: row.court_no }];
  }));

  if (candidates.length > 0 && next + candidates.length - 1 > MAX_MATCH_NO) return false;

  candidates.sort((a, b) => a.time - b.time || a.court - b.court
    || a.stage.stageOrder - b.stage.stageOrder || compareText(a.row.match_key, b.row.match_key)
    || compareText(a.stage.id, b.stage.id));
  for (const { row } of candidates) row.match_no = next++;
  return true;
}

function sourcesOf(slot: Slot): readonly string[] {
  if (slot.kind === 'winner_of' || slot.kind === 'loser_of') return [slot.matchKey];
  return slot.kind === 'band' ? slot.sources : [];
}

function latest(rows: readonly ScheduledRow[]): ScheduledRow | undefined {
  return rows.reduce<ScheduledRow | undefined>(
    (found, row) => found === undefined || row.end > found.end ? row : found, undefined);
}

function checkOrder(
  stages: readonly StageRecord[],
  played: readonly ScheduledRow[],
  sourcesFor: (stage: StageRecord) => Iterable<readonly [string, readonly string[]]>,
  report: (reason: LockedMatchReason, ...rows: MatchRecord[]) => void,
): void {
  const byStage = new Map<string, ScheduledRow[]>();
  for (const row of played) {
    const rows = byStage.get(row.stage.id) ?? [];
    rows.push(row);
    byStage.set(row.stage.id, rows);
  }

  const precedingByDivision = new Map<string, ScheduledRow>();
  for (const stage of [...stages].sort((a, b) => a.stageOrder - b.stageOrder)) {
    const rows = byStage.get(stage.id) ?? [];
    const preceding = precedingByDivision.get(stage.divisionId);
    if (preceding !== undefined) {
      for (const row of rows) {
        if (row.start < preceding.end) {
          for (const source of byStage.get(preceding.stage.id) ?? []) {
            if (row.start < source.end) report('階段先後', source.match, row.match);
          }
        }
      }
    }
    const last = latest(rows);
    if (last !== undefined) precedingByDivision.set(stage.divisionId, last);

    if (stage.format === 'round_robin' || stage.format === 'swiss') {
      const rounds = new Map<number, ScheduledRow[]>();
      for (const row of rows) {
        const round = rounds.get(row.match.roundNo) ?? [];
        round.push(row);
        rounds.set(row.match.roundNo, round);
      }
      let previous: ScheduledRow[] = [];
      for (const [, round] of [...rounds].sort(([a], [b]) => a - b)) {
        for (const current of round) {
          for (const earlier of previous) {
            if (current.start < earlier.end) report('比賽先後', earlier.match, current.match);
          }
        }
        previous = round;
      }
    } else {
      const byKey = new Map(rows.map((row) => [row.match.matchKey, row]));
      for (const [key, sources] of sourcesFor(stage)) {
        const current = byKey.get(key);
        if (current === undefined) continue;
        for (const sourceKey of sources) {
          const source = byKey.get(sourceKey);
          if (source !== undefined && current.start < source.end) report('比賽先後', source.match, current.match);
        }
      }
    }
  }
}

function checkLockedOrder(
  stages: readonly StageRecord[],
  rows: readonly ScheduledRow<ScheduleEditMatch>[],
  matches: readonly ScheduleEditMatch[],
  report: (reason: LockedMatchReason, ...rows: MatchRecord[]) => void,
): void {
  if (rows.length < 2) return;
  checkOrder(stages, rows, (stage) => {
    if (rows.filter((row) => row.stage.id === stage.id).length < 2) return [];
    const keys = matches.filter((match) => match.stageId === stage.id).map((match) => match.matchKey);
    return Array.from(buildFeedSlots(stage, keys), ([key, { a, b }]) => [
      key, [a, b].flatMap((source) => source === null ? [] : source.kind === 'band' ? source.sources : [source.from]),
    ] as const);
  }, report);
}

const COUNTERFACTUAL_BUDGET_MS = 2_000;

function findCounterfactualBlockers(
  candidates: readonly ScheduleEditMatch[],
  input: GenerationInput & Required<Pick<GenerationInput, 'pinnedMatches' | 'retainedMatches'>>,
  unplaced: number,
  deadline: number,
): ScheduleEditMatch[] {
  const found: ScheduleEditMatch[] = [];
  for (const candidate of candidates) {
    if (performance.now() >= deadline) return [];
    const attempt = generateTournamentSchedule({
      ...input,
      pinnedMatches: input.pinnedMatches.filter((pin) => refOf(pin) !== refOf(candidate)),
      retainedMatches: input.retainedMatches.filter((match) => match.id !== candidate.id),
    });
    // A partial result would depend on how many trials the machine had time to run.
    if (performance.now() >= deadline) return [];
    const diagnostics = 'diagnostics' in attempt ? attempt.diagnostics : undefined;
    const remaining = diagnostics?.unplaced.reduce((sum, division) => sum + division.unplaced, 0);
    if (attempt.ok || (remaining !== undefined && remaining < unplaced && diagnostics?.errorDivisionId === undefined)) {
      found.push(candidate);
    }
  }
  return found;
}

export function isDrawSlotKey(stage: Pick<StageRecord, 'stageOrder' | 'format'>, snapshot: DrawSnapshot | undefined, key: string): boolean {
  return stage.stageOrder === 1 && snapshot !== undefined && (
    (snapshot.kind === 'bracket' && /^(se|de:wb):r1:m[1-9][0-9]*$/.test(key))
    || (snapshot.kind === 'swiss' && /^swiss:r1:m[1-9][0-9]*$/.test(key))
    || (stage.format === 'group_double_elim' && /^gde:g[1-9][0-9]*:wb:r1:m[1-9][0-9]*$/.test(key))
  );
}

type StageKind = Pick<StageRecord, 'stageOrder' | 'format'>;
const FIRST_ELIMINATION_ROUND = /^(se|de:wb|gde:g[1-9][0-9]*:wb):r1:m[1-9][0-9]*$/;

function resolvesOpeningByes(stage: StageKind): boolean {
  return stage.stageOrder === 1
    && (stage.format === 'single_elim' || stage.format === 'double_elim' || stage.format === 'group_double_elim');
}

export function isDerivedSlotKey(stage: StageKind, key: string): boolean {
  return resolvesOpeningByes(stage) && !FIRST_ELIMINATION_ROUND.test(key);
}

export function oldByeTeams(stage: StageRecord, matches: readonly ScheduleEditMatch[]): ReadonlySet<string> {
  const teams = new Set<string>();
  if (!resolvesOpeningByes(stage)) return teams;
  for (const match of matches) {
    if (match.stageId !== stage.id || !FIRST_ELIMINATION_ROUND.test(match.matchKey)
      || match.courtNo !== null || match.scheduledAt !== null || (match.teamAId === null) === (match.teamBId === null)) continue;
    const team = match.teamAId ?? match.teamBId;
    if (team !== null) teams.add(team);
  }
  return teams;
}

function isOldByeSlot(stage: StageKind, old: ScheduleEditMatch, team: string | null, byeTeams: ReadonlySet<string>): boolean {
  return team !== null && isDerivedSlotKey(stage, old.matchKey) && !hasRecordedPlay(old) && byeTeams.has(team);
}

interface ByeProjection {
  oldTeams: ReadonlySet<string>;
  newSlots: ReadonlyMap<string, ResolvedSlots>;
}

type ProjectionEntry = Pick<GeneratedStage, 'stage' | 'drawSnapshot'>;

export function projectStageByes(
  entry: ProjectionEntry & Pick<GeneratedStage, 'rows' | 'entryRows' | 'entrants'>,
  matches: readonly ScheduleEditMatch[],
): ByeProjection | undefined {
  const { stage } = entry;
  if (!resolvesOpeningByes(stage)) return undefined;
  const stored = new Map(matches.filter(({ stageId }) => stageId === stage.id).map((match) => [match.matchKey, match]));
  const teamNos = new Map(entry.entrants.map(({ id, teamNo }) => [id, teamNo]));
  const seeds = entry.entryRows.map(({ team_id, group_no, seed_in_stage }) => ({
    teamId: team_id, group: group_no ?? undefined, seedInStage: seed_in_stage ?? null, teamNo: teamNos.get(team_id) ?? null,
  }));
  const inputs = entry.rows.map((row) => {
    const old = stored.get(row.match_key);
    const next = projectedMatch(entry, row);
    const derived = isDerivedSlotKey(stage, next.matchKey);
    // Retain the stored participants of a scored source so its score only
    // feeds another row when the new draw still resolves to those teams.
    if (old !== undefined && hasRecordedPlay(old)) {
      return { ...next, teamAId: old.teamAId, teamBId: old.teamBId, scoreA: old.scoreA, scoreB: old.scoreB, status: old.status };
    }
    return derived ? { ...next, teamAId: null, teamBId: null } : next;
  });
  return { oldTeams: oldByeTeams(stage, matches), newSlots: resolveStage(stage, inputs, seeds).slots };
}

export function projectedMatch(
  entry: ProjectionEntry,
  row: GeneratedStage['rows'][number],
  old?: ScheduleEditMatch,
  mode: 'manual' | 'v2' = 'manual',
  byes?: ByeProjection,
): MatchRecord {
  const writeDrawSlots = mode === 'v2' && isDrawSlotKey(entry.stage, entry.drawSnapshot, row.match_key)
    && (old === undefined || (!old.scheduleLocked && !hasRecordedPlay(old)));
  const resolveBye = byes !== undefined && isDerivedSlotKey(entry.stage, row.match_key)
    && (old === undefined || !hasRecordedPlay(old));
  const nextSlots = byes?.newSlots.get(row.match_key);
  const projectTeam = (submitted: string | null | undefined, previous: string | null | undefined, resolved: string | null | undefined) => {
    if (submitted != null) return submitted;
    if (resolveBye && (previous == null || byes.oldTeams.has(previous))) return resolved ?? null;
    return writeDrawSlots ? null : previous ?? null;
  };
  return {
    id: old?.id ?? matchRef(entry.stage.id, row.match_key),
    stageId: entry.stage.id,
    matchKey: row.match_key,
    roundNo: row.round_no,
    groupNo: row.group_no ?? null,
    teamAId: projectTeam(row.team_a_id, old?.teamAId, nextSlots?.a),
    teamBId: projectTeam(row.team_b_id, old?.teamBId, nextSlots?.b),
    scoreA: old?.scoreA ?? null,
    scoreB: old?.scoreB ?? null,
    status: old?.status ?? 'pending',
    matchNo: old?.matchNo ?? null,
    courtNo: row.court_no ?? null,
    scheduledAt: row.scheduled_at ?? null,
    exactTime: row.exact_time ?? false,
    conditional: row.conditional ?? false,
  };
}

function sameLockedMatch(
  stage: StageRecord, old: ScheduleEditMatch, row: GeneratedStage['rows'][number], byeTeams: ReadonlySet<string>,
): boolean {
  const sameTeam = (oldTeam: string | null, newTeam: string | null | undefined) =>
    oldTeam === (newTeam ?? null) || (newTeam == null && isOldByeSlot(stage, old, oldTeam, byeTeams));
  return old.courtNo === row.court_no
    && row.scheduled_at != null && old.scheduledAt !== null
    && Date.parse(old.scheduledAt) === Date.parse(row.scheduled_at)
    && old.exactTime === (row.exact_time ?? false)
    && old.roundNo === row.round_no && old.groupNo === (row.group_no ?? null)
    && sameTeam(old.teamAId, row.team_a_id) && sameTeam(old.teamBId, row.team_b_id)
    && old.conditional === (row.conditional ?? false);
}

export function planLockedDivisionBatch(
  input: LockedBatchInput, searchOptions?: DeadlineSearchOptions,
): LockedBatchPlan {
  const deadline = performance.now() + COUNTERFACTUAL_BUDGET_MS;
  const { schedule, teams, stages, matches } = input;
  const { entries, statuses } = classifyDivisionStatuses(input);
  const divisions = entries.map(({ division }) => ({
    id: division.id, name: division.name, generation: statuses.get(division.id)!,
  }));
  const targets = input.onlyDivisionId === undefined
    ? resolveBatchTargets(input.mode, divisions)
    : resolveSingleDivisionTarget(input.onlyDivisionId, divisions);
  if (!targets.ok) return targets;

  const targetIds = new Set(targets.targetDivisionIds);
  const stagesById = new Map(stages.map((stage) => [stage.id, stage]));
  const byeTeamsByStage = new Map(stages.map((stage) => [stage.id, oldByeTeams(stage, matches)]));
  const divisionsById = new Map(schedule.divisions.map((division) => [division.id, division]));
  const inTarget = (match: MatchRecord) => targetIds.has(stagesById.get(match.stageId)?.divisionId ?? '');
  const locked = matches.filter((match) => inTarget(match) && (match.scheduleLocked
    || (hasRecordedPlay(match) && match.courtNo !== null && match.scheduledAt !== null)));
  const lockedByRef = new Map(locked.map((match) => [refOf(match), match]));
  const oldByRef = new Map(matches.map((match) => [refOf(match), match]));
  const oldById = new Map(matches.map((match) => [match.id, match]));
  const compareMatches = (a: ScheduleEditMatch, b: ScheduleEditMatch) =>
    timeKey(a.scheduledAt) - timeKey(b.scheduledAt)
    || (a.courtNo ?? Infinity) - (b.courtNo ?? Infinity)
    || stagesById.get(a.stageId)!.stageOrder - stagesById.get(b.stageId)!.stageOrder
    || compareText(a.matchKey, b.matchKey) || compareText(a.stageId, b.stageId) || compareText(a.id, b.id);
  const blockers = new Map<string, BlockingLockedMatch>();
  const addBlocker = (
    match: ScheduleEditMatch, reason: LockedMatchReason, list = blockers,
  ) => {
    const divisionId = stagesById.get(match.stageId)!.divisionId;
    const divisionName = divisionsById.get(divisionId)!.name;
    const key = `${match.id}:${reason}`;
    list.set(key, { matchId: match.id, matchNo: match.matchNo, divisionId, divisionName, reason,
      source: lockedMatchSource(match, inTarget(match)) });
  };
  const sortedBlockers = (list = blockers): BlockingLockedMatch[] => [...list.values()].sort((a, b) =>
    compareMatches(oldById.get(a.matchId)!, oldById.get(b.matchId)!) || compareText(a.reason, b.reason));
  const courtConflictMessages = (conflicts: ReturnType<typeof findScheduleConflicts>) =>
    conflicts.filter(({ kind }) => kind === 'court_double_booked').map(({ message }) => message);
  const failLocked = (list = blockers, conflicts: ReturnType<typeof findScheduleConflicts> = []): LockedBatchPlan => {
    const conflictMessages = courtConflictMessages(conflicts);
    return {
      ok: false, error: LOCKED_GENERATION_ERROR, blockedLockedMatches: sortedBlockers(list),
      ...(conflictMessages.length > 0 ? { conflictMessages } : {}),
    };
  };
  const eventDate = schedule.days[0]?.date ?? null;
  const dayIndexByDate = new Map(schedule.days.map(({ date }, index) => [date, index]));
  const dayOffsets = eventDayOffsets(schedule.days);
  const pinnedMatches: PinnedMatch[] = [];
  const lockedRows: ScheduledRow<ScheduleEditMatch>[] = [];
  for (const match of locked) {
    if (eventDate === null || match.courtNo === null || match.scheduledAt === null
      || !Number.isFinite(Date.parse(match.scheduledAt))) {
      addBlocker(match, '衝突');
      continue;
    }
    const startMinute = eventMinute(match.scheduledAt, eventDate);
    const dayIndex = dayIndexByDate.get(calendarDateFromTimestamp(match.scheduledAt));
    const stage = stagesById.get(match.stageId)!;
    if (dayIndex === undefined
      || !isAllowedPlacement(schedule, stage.divisionId, dayIndex, match.courtNo, startMinute - dayOffsets[dayIndex])) {
      addBlocker(match, '衝突');
      continue;
    }
    pinnedMatches.push({ stageId: match.stageId, matchKey: match.matchKey, courtNo: match.courtNo, startMinute });
    lockedRows.push({ stage, match, start: startMinute, end: startMinute + playMinutes(stage) });
  }
  if (blockers.size > 0) return failLocked();

  const otherMatches = matches.filter((match) => !inTarget(match));
  const checkConflicts = (rows: readonly MatchRecord[], newMatchRefsForTeamBuffer?: ReadonlySet<string>) => findScheduleConflicts({
    stages, matches: rows, resources: schedule, divisions: schedule.divisions, eventDate,
    teamNames: new Map(teams.map(({ id, name }) => [id, name])),
  }, { includeCourtBuffer: true, newMatchRefsForTeamBuffer });
  const flagConflicts = (conflicts: ReturnType<typeof checkConflicts>, list = blockers) => {
    for (const conflict of conflicts) {
      for (const ref of conflict.refs) {
        const match = lockedByRef.get(ref) ?? oldByRef.get(ref);
        if (match !== undefined && (match.scheduleLocked || lockedByRef.has(ref))) addBlocker(match, '衝突', list);
      }
    }
  };
  if (locked.length > 0) {
    const lockedForPrecheck = locked.map((match) => {
      const stage = stagesById.get(match.stageId)!;
      const byeTeams = byeTeamsByStage.get(match.stageId)!;
      return { ...match,
        teamAId: isOldByeSlot(stage, match, match.teamAId, byeTeams) ? null : match.teamAId,
        teamBId: isOldByeSlot(stage, match, match.teamBId, byeTeams) ? null : match.teamBId,
      };
    });
    const conflicts = checkConflicts([...lockedForPrecheck, ...otherMatches])
      .filter(({ refs }) => refs.some((ref) => lockedByRef.has(ref)));
    flagConflicts(conflicts);
    if (blockers.size > 0) return failLocked(blockers, conflicts);
  }

  // Attribute pairs before scheduling, but keep the existing validation and
  // error precedence. A diagnostic check cannot change the write decision.
  const lockedOrder = new Map<string, BlockingLockedMatch>();
  checkLockedOrder(stages.filter((stage) => targetIds.has(stage.divisionId)), lockedRows, matches, (reason, ...rows) => {
    for (const row of rows) {
      const match = lockedByRef.get(refOf(row));
      if (match !== undefined) addBlocker(match, reason, lockedOrder);
    }
  });

  const retainedMatches = toRetainedMatches(matches, stages, eventDate, targetIds);
  const fixed = matches.filter((match) => !inTarget(match) || match.scheduleLocked || hasRecordedPlay(match));
  const generationInput = {
    tournamentId: input.tournamentId, resources: schedule, divisions: entries, targetDivisionIds: targets.targetDivisionIds,
    retainedMatches, existingMatches: matches,
    scoredMatches: fixed.filter((match) => inTarget(match) && hasRecordedPlay(match)), pinnedMatches,
  };
  let drawSnapshots = input.drawSnapshots;
  const prepare = () => {
    let candidates: GenerationCandidates | undefined;
    const result = generateTournamentSchedule({ ...generationInput, drawSnapshots },
      pinnedMatches.length === 0 ? undefined : (prepared) => { candidates = prepared; });
    return { result, candidates };
  };
  let { result, candidates } = prepare();
  let redrew = false;
  if (!result.ok && 'needsDraw' in result) {
    const snapshots: Record<string, DrawSnapshot> = { ...input.drawSnapshots };
    for (const request of result.needsDraw) {
      if (snapshots[request.stageId] !== undefined) redrew = true;
      const rng = input.rng();
      snapshots[request.stageId] = drawRequestedSnapshot(request, rng);
    }
    drawSnapshots = snapshots;
    ({ result, candidates } = prepare());
  }

  const rowsByRef = (generated: GeneratedStage[]) => new Map(generated.flatMap(({ stage, rows }) =>
    rows.map((row) => [matchRef(stage.id, row.match_key), row] as const)));
  const changedLocks = (rows: ReturnType<typeof rowsByRef>) => locked.filter((match) => {
    const row = rows.get(refOf(match));
    if (row === undefined) return true;
    // A result freezes the stored time flag even when its stage has legacy mode drift.
    if (hasRecordedPlay(match)) {
      row.exact_time = match.exactTime;
      if (!match.scheduleLocked) {
        return row.court_no !== match.courtNo || row.scheduled_at == null || match.scheduledAt == null
          || Date.parse(row.scheduled_at) !== Date.parse(match.scheduledAt);
      }
    }
    return !sameLockedMatch(stagesById.get(match.stageId)!, match, row, byeTeamsByStage.get(match.stageId)!);
  });

  const validate = (result: GenerationSuccess): LockedBatchPlan => {
    const newByRef = rowsByRef(result.stages);
    const rejected = new Map<string, BlockingLockedMatch>();
    for (const match of changedLocks(newByRef)) addBlocker(match, '衝突', rejected);
    if (rejected.size > 0) return failLocked(rejected);

    const projected = result.stages.flatMap((entry) => {
      const byes = projectStageByes(entry, matches);
      return entry.rows.map((row) => projectedMatch(entry, row, oldByRef.get(matchRef(entry.stage.id, row.match_key)), 'v2', byes));
    });
    const newRefs = new Set(projected.filter((match) => !lockedByRef.has(refOf(match))).map(refOf));
    const conflicts = checkConflicts([...projected, ...otherMatches], newRefs)
      .filter(({ refs }) => refs.some((ref) => newByRef.has(ref)));
    flagConflicts(conflicts, rejected);

    let invalidOrder = false;
    const placed = projected.flatMap((match): ScheduledRow[] => {
      const stage = stagesById.get(match.stageId)!;
      if (eventDate === null || match.scheduledAt === null || match.courtNo === null) return [];
      const start = eventMinute(match.scheduledAt, eventDate);
      return [{ stage, match, start, end: start + playMinutes(stage) }];
    });
    const bracketsByStage = new Map(result.stages.map(({ stage, bracket }) => [stage.id, bracket]));
    const confirmedLockedOrder = new Map<string, BlockingLockedMatch>();
    checkOrder(
      result.stages.map(({ stage }) => stage), placed,
      (stage) => bracketsByStage.get(stage.id)!.matches.map(
        ({ key, a, b }) => [key, [...sourcesOf(a), ...sourcesOf(b)]] as const),
      (reason, ...rows) => {
        invalidOrder = true;
        const locks = rows.flatMap((row) => lockedByRef.get(refOf(row)) ?? []);
        for (const match of locks) {
          addBlocker(match, reason, rejected);
          if (locks.length === rows.length) addBlocker(match, reason, confirmedLockedOrder);
        }
      },
    );

    if (rejected.size > 0) {
      return failLocked(conflicts.length === 0 && confirmedLockedOrder.size > 0 ? confirmedLockedOrder : rejected, conflicts);
    }
    if (conflicts.length > 0) return { ok: false, error: CONFLICT_GENERATION_ERROR,
      conflictMessages: courtConflictMessages(conflicts) };
    if (invalidOrder) return { ok: false, error: ORDER_GENERATION_ERROR };
    if (!assignScheduleV2Numbers(result.stages, fixed)) return { ok: false, error: NUMBER_GENERATION_ERROR };
    return {
      ok: true,
      targetDivisionIds: targets.targetDivisionIds,
      generated: result.stages,
      warnings: [...result.warnings, ...(redrew ? [STALE_DRAW_REDRAWN_WARNING] : [])],
    };
  };

  const tryDeadlineSearch = (firstStages?: GeneratedStage[]): LockedBatchPlan | undefined => {
    if (candidates === undefined || lockedOrder.size > 0) return undefined;
    const firstRows = firstStages ?? candidates.buildStages(candidates.primary.placed);
    if (changedLocks(rowsByRef(firstRows)).length > 0) return undefined;
    const deadlineSearch = candidates.prepareDeadlineSearch();
    if (deadlineSearch === undefined) return undefined;

    const checkCandidate = (outcome: GenerationResult) => {
      if (!outcome.ok) return undefined;
      const plan = validate(outcome);
      return plan.ok ? plan : undefined;
    };
    for (const ordinary of [candidates.batched, candidates.filled]) {
      if (ordinary === undefined || ordinary === candidates.primary || ordinary.unplaced.length > 0) continue;
      const plan = checkCandidate(candidates.render(ordinary));
      if (plan !== undefined) return plan;
    }

    let found: LockedBatchPlan | undefined;
    const { render } = candidates;
    const status = deadlineSearch.search((outcome) => {
      found = checkCandidate(render(outcome));
      return found !== undefined;
    }, searchOptions);
    if (status === 'budget_exhausted') return { ok: false, error: status, blockedLockedMatches: [] };
    return found;
  };

  if (result.ok) {
    const firstPlan = validate(result);
    return firstPlan.ok ? firstPlan : tryDeadlineSearch(result.stages) ?? firstPlan;
  }
  const recovered = tryDeadlineSearch();
  if (recovered !== undefined) return recovered;

  const diagnostics = 'diagnostics' in result ? result.diagnostics : undefined;
  const unplaced = (diagnostics?.unplaced.length ?? 0) > 0;
  const reason = unplaced ? '排不進' : (diagnostics?.conflictCount ?? 0) > 0 ? '衝突' : null;
  const affected = new Set(diagnostics?.unplaced.map(({ divisionId }) => divisionId));
  const affectedDivisions = schedule.divisions.filter(({ id }) => affected.has(id));
  const sharesCourtWith = (divisionId: string, ids: ReadonlySet<string>) =>
    divisionsById.get(divisionId)?.courtNos.some((court) => schedule.divisions.some(
      (candidate) => ids.has(candidate.id) && candidate.courtNos.includes(court)));
  const windowOverlaps = (match: ScheduleEditMatch, stage: StageRecord) => {
    const { courtNo } = match;
    if (courtNo === null || match.scheduledAt === null || eventDate === null) return false;
    const start = eventMinute(match.scheduledAt, eventDate);
    const end = start + occupancyMinutes(stage.config.time);
    return affectedDivisions.some(division => division.courtNos.includes(courtNo)
      && division.dayIndexes.some(index => {
        const day = schedule.days[index];
        return day && divisionDayWindows(day, division).some(({ startMinute, endMinute }) =>
          start < dayOffsets[index] + endMinute && dayOffsets[index] + startMinute < end);
      }));
  };
  if (reason !== null) {
    for (const match of matches) {
      if ((!match.scheduleLocked && !lockedByRef.has(refOf(match))) || (!inTarget(match) && reason !== '排不進')) continue;
      const stage = stagesById.get(match.stageId);
      if (stage === undefined) continue;
      if (reason === '衝突' || windowOverlaps(match, stage)) {
        addBlocker(match, reason);
      }
    }
  }

  let attributed = blockers;
  if (unplaced && diagnostics !== undefined) {
    const precise = new Map([...lockedOrder].filter(([, blocker]) => affected.has(blocker.divisionId)));
    if (precise.size === 0) {
      for (const { match, reason } of findLockedOrderBlockers(schedule, diagnostics, lockedRows, stagesById)) {
        addBlocker(match, reason, precise);
      }
    }
    if (precise.size === 0) {
      const candidates = matches.filter((match) => {
        const stage = stagesById.get(match.stageId);
        return match.scheduleLocked && stage !== undefined
          && (targetIds.has(stage.divisionId) || sharesCourtWith(stage.divisionId, targetIds) || windowOverlaps(match, stage));
      }).sort(compareMatches);
      const count = diagnostics.unplaced.reduce((sum, division) => sum + division.unplaced, 0);
      const counterfactualInput = { ...generationInput, drawSnapshots };
      let found = findCounterfactualBlockers(candidates, counterfactualInput, count, deadline);
      if (found.length === 0) {
        // An unlocked match outside the target still occupies its court. Only
        // report it if removing that occupancy improves the same trial.
        const unlockedOccupants = retainedMatches.map(({ id }) => oldById.get(id)!).filter(match =>
          !match.scheduleLocked && windowOverlaps(match, stagesById.get(match.stageId)!)).sort(compareMatches);
        found = findCounterfactualBlockers(unlockedOccupants, counterfactualInput, count, deadline);
      }
      for (const match of found) {
        addBlocker(match, '排不進', precise);
      }
    }
    if (precise.size > 0) attributed = precise;
  }
  const error = attributed.size > 0 ? LOCKED_GENERATION_ERROR
    : unplaced && retainedMatches.length > 0 ? result.error + RETAINED_NO_YIELD_NOTE : result.error;
  return {
    ok: false,
    error,
    diagnostics,
    blockedLockedMatches: sortedBlockers(attributed),
  };
}
