import { formatClockMinute } from '@/lib/clock-text';
import { shortDate, shortDateWithWeekday } from '@/lib/divisions/board';
import type { EventSchedule } from '@/lib/divisions/types';
import type { MatchView } from '@/app/(app)/t/[id]/schedule/model';
import { isAllowedPlacement } from './locked-placement';
import { calendarDateFromTimestamp } from './mapping';
import { isRenumberableMatch, type RetainableMatch } from './retained-matches';
import { eventMinute, matchRef, type ScheduleConflictDetail } from './schedule';
import { describeStageMatchKey } from './labels';
import type { StageRecord } from './types';
import type { GenerationDiagnostics } from './generate';

export type ScheduleEditFields = {
  id: string;
  schedule_locked: boolean;
  generated_court_no: number | null;
  generated_scheduled_at: string | null;
};

export type SchedulePosition = { dayId: string; courtNo: number; minute: number };
export type ScheduleMatchEdit = {
  id: string;
  divisionId: string;
  divisionName: string;
  stageContext?: string;
  matchNo: number | null;
  position: SchedulePosition | null;
  locked: boolean;
  adjusted: boolean;
  movable: boolean;
};
export type ScheduleEditCounts = { lockedMatchCount: number; adjustedMatchCount: number; adjustedUnlockedCount: number };
export type ScheduleEditCommand =
  | { kind: 'move'; match: ScheduleMatchEdit; position: SchedulePosition; undo?: boolean }
  | { kind: 'swap'; match: ScheduleMatchEdit; other: ScheduleMatchEdit }
  | { kind: 'locks'; ids: string[]; locked: boolean; scope?: string }
  | { kind: 'renumber' };
export type ScheduleEditModel = ReturnType<typeof buildScheduleEditModel>;

function hasGeneratedPosition(generated?: ScheduleEditFields): generated is ScheduleEditFields & {
  generated_court_no: number;
  generated_scheduled_at: string;
} {
  return generated?.generated_court_no != null && generated.generated_scheduled_at !== null;
}

export function isScheduleAdjusted(match: Pick<RetainableMatch, 'courtNo' | 'scheduledAt'>, generated?: ScheduleEditFields) {
  if (!hasGeneratedPosition(generated)) return false;
  return match.courtNo !== generated.generated_court_no
    || match.scheduledAt === null || Date.parse(match.scheduledAt) !== Date.parse(generated.generated_scheduled_at);
}

function compareText(a: string, b: string) {
  const left = Array.from(a);
  const right = Array.from(b);
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const difference = left[index].codePointAt(0)! - right[index].codePointAt(0)!;
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

function subMillisecond(timestamp: string): number {
  const fraction = /\.(\d+)/.exec(timestamp)?.[1] ?? '';
  return Number(fraction.padEnd(6, '0').slice(3, 6));
}

type NumberingRow = RetainableMatch & { locked: boolean; stageOrder: number };

export function numberAssignments(rows: readonly NumberingRow[], calledMatchIds?: ReadonlySet<string>) {
  const editable: NumberingRow[] = [];
  const reserved = new Set<number>();
  for (const row of rows) {
    if (!row.locked && !calledMatchIds?.has(row.id) && isRenumberableMatch(row)) editable.push(row);
    else if (row.matchNo !== null) reserved.add(row.matchNo);
  }
  editable.sort((a, b) => Date.parse(a.scheduledAt!) - Date.parse(b.scheduledAt!)
    || subMillisecond(a.scheduledAt!) - subMillisecond(b.scheduledAt!)
    || a.courtNo! - b.courtNo! || a.stageOrder - b.stageOrder || compareText(a.matchKey, b.matchKey)
    || compareText(a.stageId, b.stageId));

  const assignments = new Map<string, number>();
  let next = 1;
  for (const row of editable) {
    while (reserved.has(next)) next++;
    assignments.set(row.id, next++);
  }
  return assignments;
}

function numberPreview(rows: readonly NumberingRow[], calledMatchIds?: ReadonlySet<string>) {
  const assignments = numberAssignments(rows, calledMatchIds);
  const currentNumbers = new Map(rows.map(row => [row.id, row.matchNo]));
  let unordered = 0;
  let previous = 0;
  const changed: string[] = [];
  const unorderedIds: string[] = [];
  for (const [id, number] of assignments) {
    const current = currentNumbers.get(id) ?? null;
    if (number !== current) changed.push(id);
    if (current === null || current < previous) {
      unordered++;
      unorderedIds.push(id);
    }
    previous = Math.max(previous, current ?? 0);
  }
  return { total: assignments.size, changed, unordered, unorderedIds };
}

export function buildScheduleEditModel(resources: EventSchedule, stages: readonly StageRecord[],
  matches: readonly RetainableMatch[], fields: readonly ScheduleEditFields[], calledMatchIds?: ReadonlySet<string>) {
  const generated = new Map(fields.map(row => [row.id, row]));
  const stageById = new Map(stages.map(stage => [stage.id, stage]));
  const divisions = new Map(resources.divisions.map(division => [division.id, division]));
  const days = new Map(resources.days.map(day => [day.date, day.id]));
  const rows = matches.map(match => ({
    ...match, locked: generated.get(match.id)?.schedule_locked === true,
    stageOrder: stageById.get(match.stageId)?.stageOrder ?? 0,
  }));
  const byId = Object.fromEntries(rows.flatMap((match): [string, ScheduleMatchEdit][] => {
    const stage = stageById.get(match.stageId);
    const division = divisions.get(stage?.divisionId ?? '');
    if (!division) return [];
    const date = match.scheduledAt === null ? '' : calendarDateFromTimestamp(match.scheduledAt);
    const dayId = days.get(date);
    const position = dayId && match.courtNo !== null && match.scheduledAt !== null
      ? { dayId, courtNo: match.courtNo, minute: eventMinute(match.scheduledAt, date) } : null;
    const origin = generated.get(match.id);
    return [[match.id, {
      id: match.id, divisionId: division.id, divisionName: division.name, matchNo: match.matchNo, position,
      stageContext: stage && [stage.name, describeStageMatchKey(match.matchKey, stages, stage.id)].filter(Boolean).join(' · '),
      locked: match.locked, adjusted: isScheduleAdjusted(match, origin),
      movable: !match.locked && position !== null && isRenumberableMatch(match) && !calledMatchIds?.has(match.id),
    }]];
  }));
  return { resources, byId, numbering: numberPreview(rows, calledMatchIds) };
}

export function scheduleEditCounts(matches: readonly ScheduleMatchEdit[], divisionId?: string | null): ScheduleEditCounts {
  const scope = divisionId ? matches.filter(match => match.divisionId === divisionId) : matches;
  return {
    lockedMatchCount: scope.filter(match => match.locked).length,
    adjustedMatchCount: scope.filter(match => match.adjusted).length,
    adjustedUnlockedCount: scope.filter(match => match.adjusted && !match.locked).length,
  };
}

export function bulkScheduleLockIds(matches: readonly ScheduleMatchEdit[], divisionId: string | null, dayId: string, locked: boolean) {
  return matches.filter(match => match.position !== null && match.locked !== locked
    && (divisionId === null ? match.position.dayId === dayId : match.divisionId === divisionId)).map(match => match.id);
}

export function sameSchedulePosition(a: SchedulePosition | null, b: SchedulePosition) {
  return a?.dayId === b.dayId && a.courtNo === b.courtNo && a.minute === b.minute;
}

export function canMoveScheduleMatch(model: ScheduleEditModel, match: ScheduleMatchEdit, position: SchedulePosition) {
  const dayIndex = model.resources.days.findIndex(day => day.id === position.dayId);
  return match.movable && !sameSchedulePosition(match.position, position)
    && isAllowedPlacement(model.resources, match.divisionId, dayIndex, position.courtNo, position.minute);
}

export function canSwapScheduleMatches(model: ScheduleEditModel, a: ScheduleMatchEdit, b: ScheduleMatchEdit) {
  return a.id !== b.id && a.position !== null && b.position !== null
    && canMoveScheduleMatch(model, a, b.position) && canMoveScheduleMatch(model, b, a.position);
}

export function scheduleMatchNumber(match: Pick<ScheduleMatchEdit, 'matchNo'>) {
  return match.matchNo === null ? '場次' : `場次 ${match.matchNo}`;
}

export function editListSlots(matches: readonly MatchView[],
  { resources, divisionId, dayId, minute }: { resources: EventSchedule; divisionId: string | null; dayId: string; minute: number },
  occupiedCourts: readonly number[],
) {
  const visibleCourts = new Set(matches.map(match => match.court));
  const dayIndex = resources.days.findIndex(day => day.id === dayId);
  const divisions = divisionId === null ? resources.divisions : resources.divisions.filter(division => division.id === divisionId);
  const candidates = resources.courts.filter(({ courtNo }) => !visibleCourts.has(courtNo)
    && divisions.some(division => isAllowedPlacement(resources, division.id, dayIndex, courtNo, minute)));
  return [...matches.map(match => ({ courtNo: match.court, match, occupied: match.court !== null })),
    ...candidates.map(({ courtNo }) => ({ courtNo, match: null, occupied: occupiedCourts.includes(courtNo) }))]
    .sort((a, b) => (a.courtNo ?? Infinity) - (b.courtNo ?? Infinity));
}

export function schedulePositionText(model: ScheduleEditModel, position: SchedulePosition, includeDate = false) {
  const day = model.resources.days.find(day => day.id === position.dayId);
  const court = model.resources.courts.find(court => court.courtNo === position.courtNo);
  const place = [court?.name || `場地 ${position.courtNo}`, formatClockMinute(position.minute)];
  return (includeDate && day ? [shortDateWithWeekday(day.date), ...place] : place).join(' · ');
}

export function scheduleRestoreDestination(model: ScheduleEditModel, position: SchedulePosition) {
  const day = model.resources.days.find(day => day.id === position.dayId);
  const court = model.resources.courts.find(court => court.courtNo === position.courtNo);
  return [day && shortDate(day.date), formatClockMinute(position.minute), court?.name || `場地 ${position.courtNo}`]
    .filter(Boolean).join(' ');
}

function writeExpectedPosition(form: FormData, prefix: string, match: ScheduleMatchEdit) {
  if (!match.position) return;
  form.set(`${prefix}DayId`, match.position.dayId);
  form.set(`${prefix}CourtNo`, String(match.position.courtNo));
  form.set(`${prefix}StartTime`, formatClockMinute(match.position.minute));
  form.set(`${prefix}Locked`, String(match.locked));
}

export function scheduleEditForm(tournamentId: string, revision: number, command: ScheduleEditCommand, confirmed: boolean,
  mode: 'live' | 'draft' = 'live',
) {
  const form = new FormData();
  form.set('tournamentId', tournamentId);
  form.set(mode === 'draft' ? 'expectedDraftVersion' : 'expectedRevision', String(revision));
  if (confirmed) form.set('confirm', '1');
  switch (command.kind) {
    case 'move':
      form.set('matchId', command.match.id);
      form.set('dayId', command.position.dayId);
      form.set('courtNo', String(command.position.courtNo));
      form.set('startTime', formatClockMinute(command.position.minute));
      if (mode === 'draft') writeExpectedPosition(form, 'expected', command.match);
      break;
    case 'swap':
      form.set('matchA', command.match.id);
      form.set('matchB', command.other.id);
      if (mode === 'draft') {
        writeExpectedPosition(form, 'expectedA', command.match);
        writeExpectedPosition(form, 'expectedB', command.other);
      }
      break;
    case 'locks':
      for (const id of command.ids) form.append('matchIds', id);
      form.set('locked', String(command.locked));
      break;
  }
  return form;
}

export function withLockedMatchImpact(impacts: readonly string[], lockedMatchCount?: number) {
  return lockedMatchCount && lockedMatchCount > 0
    ? [...impacts, `已鎖定 ${lockedMatchCount.toLocaleString('zh-TW')} 場`]
    : [...impacts];
}

export function scheduleUnplacedRows(unplaced: GenerationDiagnostics['unplaced']) {
  return unplaced.map(({ divisionId, divisionName, unplaced, reasons, rounds }) =>
    ({ divisionId, divisionName, unplaced, reasons, rounds }));
}

export function scheduleConflictCounts(conflicts: readonly ScheduleConflictDetail[],
  matches: readonly RetainableMatch[], stages: readonly Pick<StageRecord, 'id' | 'divisionId'>[],
) {
  const divisionByStage = new Map(stages.map(stage => [stage.id, stage.divisionId]));
  const divisionByRef = new Map(matches.map(match => [matchRef(match.stageId, match.matchKey), divisionByStage.get(match.stageId)]));
  const byDivision: Record<string, number> = {};
  for (const conflict of conflicts) {
    for (const division of new Set(conflict.refs.map(ref => divisionByRef.get(ref)))) {
      if (division) byDivision[division] = (byDivision[division] ?? 0) + 1;
    }
  }
  return { total: conflicts.length, byDivision };
}
