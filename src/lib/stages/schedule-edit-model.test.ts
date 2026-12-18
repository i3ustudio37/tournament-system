import { describe, expect, it } from 'vitest';
import { eventTimestamp } from './mapping';
import { matchRef } from './schedule';
import { fixtureCourts } from '@/lib/divisions/fixtures';
import type { EventSchedule } from '@/lib/divisions/types';
import type { MatchRecord, StageRecord } from './types';
import {
  buildScheduleEditModel, bulkScheduleLockIds, canMoveScheduleMatch, canSwapScheduleMatches, editListSlots,
  isScheduleAdjusted, scheduleConflictCounts, scheduleEditCounts, scheduleEditForm, scheduleUnplacedRows,
} from './schedule-edit-model';

const days = ['2026-12-12', '2026-12-13'].map((date, index) => ({
  id: `d${index + 1}`, date, dayOrder: index + 1, startMinute: 480, endMinute: 720, breaks: [],
}));
const resources: EventSchedule = {
  days, courts: fixtureCourts(3), divisions: [
    { id: 'open', name: '公開組', divisionOrder: 1, courtNos: [1, 2], dayIndexes: [0, 1], dayWindows: [] },
    { id: 'u13', name: 'U13', divisionOrder: 2, courtNos: [2, 3], dayIndexes: [0], dayWindows: [] },
  ],
};
const stages = [
  { id: 's1', divisionId: 'open', stageOrder: 1 },
  { id: 's2', divisionId: 'u13', stageOrder: 1 },
] as StageRecord[];
const timestamp = (minute: number, day = 0) => eventTimestamp(days[day].date, minute);
function row(id: string, matchNo: number, minute: number, overrides: Partial<MatchRecord> = {}) {
  return {
    id, matchKey: id, matchNo, scheduledAt: timestamp(minute), stageId: 's1', courtNo: 2,
    scoreA: null, scoreB: null, teamAId: null, teamBId: null, groupNo: null,
    roundNo: 1, status: 'pending', conditional: false, exactTime: true, ...overrides,
  } satisfies MatchRecord;
}
const rows = [
  row('locked', 2, 490),
  row('moved', 8, 500),
  row('later', 5, 560, { stageId: 's2' }),
  row('playing', 1, 580, { status: 'playing' }),
  row('tomorrow', 10, 540, { scheduledAt: timestamp(540, 1) }),
];
const fields = [
  { id: 'locked', schedule_locked: true, generated_court_no: 1, generated_scheduled_at: timestamp(490) },
  { id: 'moved', schedule_locked: false, generated_court_no: 2, generated_scheduled_at: timestamp(520) },
];
const model = buildScheduleEditModel(resources, stages, rows, fields);
const matches = Object.values(model.byId);

describe('schedule editor models', () => {
  it('uses actual generated position and normalizes equivalent timestamps', () => {
    expect(isScheduleAdjusted(rows[0])).toBe(false);
    expect(isScheduleAdjusted(rows[0], fields[0])).toBe(true);
    expect(isScheduleAdjusted(rows[1], fields[1])).toBe(true);
    expect(isScheduleAdjusted(rows[0], {
      ...fields[0], generated_court_no: 2, generated_scheduled_at: new Date(timestamp(490)).toISOString(),
    })).toBe(false);
    expect(isScheduleAdjusted(rows[0], { ...fields[0], generated_scheduled_at: null })).toBe(false);
  });

  it('counts adjusted and locked matches independently, with regeneration counting only unlocked adjustments', () => {
    expect(scheduleEditCounts(matches)).toEqual({ lockedMatchCount: 1, adjustedMatchCount: 2, adjustedUnlockedCount: 1 });
    expect(scheduleEditCounts(matches, 'u13')).toEqual({ lockedMatchCount: 0, adjustedMatchCount: 0, adjustedUnlockedCount: 0 });
  });

  it('locks one day when all divisions are selected and the whole division otherwise', () => {
    expect(bulkScheduleLockIds(matches, null, 'd1', true)).toEqual(['moved', 'later', 'playing']);
    expect(bulkScheduleLockIds(matches, 'open', 'd1', true)).toEqual(['moved', 'playing', 'tomorrow']);
    expect(bulkScheduleLockIds(matches, null, 'd2', false)).toEqual([]);
    expect(bulkScheduleLockIds(matches, 'open', 'd2', false)).toEqual(['locked']);
  });

  it('excludes locked and started rows and skips their assigned numbers when previewing renumber', () => {
    expect(model.numbering).toEqual({ total: 3, changed: ['moved', 'later', 'tomorrow'], unordered: 1, unorderedIds: ['later'] });
    expect(model.byId.locked.movable).toBe(false);
    expect(model.byId.playing.movable).toBe(false);
  });

  it('uses stage order, ASCII match key and stage id for tied positions', () => {
    const tied = buildScheduleEditModel(resources, stages, [
      row('a', 3, 500, { matchKey: 'a' }),
      row('z', 2, 500, { matchKey: 'Z', stageId: 's2' }),
      row('first', 1, 500, { matchKey: 'Z' }),
    ], []);
    expect(tied.numbering).toEqual({ total: 3, changed: [], unordered: 0, unorderedIds: [] });
  });

  it('checks both allocations for swapping and can move to the same local time on another day', () => {
    const from = model.byId.moved.position!;
    expect(canSwapScheduleMatches(model, model.byId.moved, model.byId.later)).toBe(true);
    expect(canSwapScheduleMatches(model, model.byId.moved, model.byId.locked)).toBe(false);
    expect(canSwapScheduleMatches(model, model.byId.tomorrow, model.byId.later)).toBe(false);
    expect(canMoveScheduleMatch(model, model.byId.moved, { ...from, dayId: 'd2' })).toBe(true);
    expect(canMoveScheduleMatch(model, model.byId.moved, from)).toBe(false);
    expect(canMoveScheduleMatch(model, model.byId.moved, { ...from, minute: 720 })).toBe(false);
    expect(canMoveScheduleMatch(model, model.byId.moved, { ...from, courtNo: 3 })).toBe(false);
  });

  it('shows only allocated list slots and separates occupied and empty courts', () => {
    const match = { id: 'm1', court: 1 } as Parameters<typeof editListSlots>[0][number];
    const context = { resources, divisionId: 'open', dayId: 'd1', minute: 540 };
    expect(editListSlots([match], context, [1, 2])).toEqual([
      { courtNo: 1, match, occupied: true }, { courtNo: 2, match: null, occupied: true },
    ]);
    expect(editListSlots([match], context, [1])).toEqual([
      { courtNo: 1, match, occupied: true }, { courtNo: 2, match: null, occupied: false },
    ]);
    expect(editListSlots([], { ...context, minute: 720 }, [])).toEqual([]);
    expect(editListSlots([], { ...context, divisionId: 'u13', dayId: 'd2' }, [])).toEqual([]);
    expect(editListSlots([], { ...context, divisionId: null, dayId: 'd2' }, []).map(slot => slot.courtNo)).toEqual([1, 2]);
  });

  it('allows a visible same-division match to swap with another visible match', () => {
    expect(canSwapScheduleMatches(model, model.byId.moved, model.byId.tomorrow)).toBe(true);
  });

  it('sends revision, original format of the local time and explicit conflict confirmation', () => {
    const form = scheduleEditForm('competition', 42,
      { kind: 'move', match: model.byId.moved, position: { dayId: 'd2', courtNo: 2, minute: 535 } }, true);
    expect(Object.fromEntries(form)).toEqual({
      tournamentId: 'competition', expectedRevision: '42', confirm: '1',
      matchId: 'moved', dayId: 'd2', courtNo: '2', startTime: '08:55',
    });
  });

  it('projects overflow diagnostics to the five S10a fields', () => {
    const diagnostic = { divisionId: 'open', divisionName: '公開組', unplaced: 2, reasons: [], rounds: [], extra: 123 };
    expect(scheduleUnplacedRows([diagnostic])).toEqual([
      { divisionId: 'open', divisionName: '公開組', unplaced: 2, reasons: [], rounds: [] },
    ]);
  });

  it('counts one conflict against each affected division once', () => {
    const [one, two, three] = rows;
    const ref = (match: MatchRecord) => matchRef(match.stageId, match.matchKey);
    expect(scheduleConflictCounts([
      { kind: 'court_double_booked', refs: [ref(one), ref(two)], message: '兩場重疊' },
      { kind: 'court_double_booked', refs: [ref(two), ref(three)], message: '兩組重疊' },
    ], rows, stages)).toEqual({ total: 2, byDivision: { open: 2, u13: 1 } });
  });
});
