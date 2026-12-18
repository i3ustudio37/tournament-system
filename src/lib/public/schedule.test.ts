import { describe, expect, it } from 'vitest';

import { buildMatchViews } from '@/app/(app)/t/[id]/schedule/model';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';

import {
  gridRowsForTeam,
  publicScheduleScrollTarget,
  publicScheduleSlots,
  slotsForTeam,
} from './schedule';

const TEAM = {
  a: '11111111-1111-4111-8111-111111111111',
  b: '22222222-2222-4222-8222-222222222222',
  c: '33333333-3333-4333-8333-333333333333',
  d: '44444444-4444-4444-8444-444444444444',
};

const stage: StageRecord = {
  id: 'stage-b6',
  divisionId: 'division-b6',
  stageOrder: 1,
  name: '預賽',
  format: 'round_robin',
  config: {
    format: 'round_robin',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
    advanceCount: null,
  },
  status: 'active',
};

function match(
  no: number,
  court: number | null,
  clock: string | null,
  teamAId: string,
  teamBId: string,
  overrides: Partial<MatchRecord> = {},
): MatchRecord {
  return {
    id: `match-${no}`,
    stageId: stage.id,
    matchKey: `rr:r1:m${no}`,
    roundNo: 1,
    groupNo: null,
    teamAId,
    teamBId,
    scoreA: null,
    scoreB: null,
    matchNo: no,
    courtNo: court,
    scheduledAt: clock === null ? null : `2026-10-10T${clock}:00+08:00`,
    exactTime: true,
    conditional: false,
    status: 'pending',
    ...overrides,
  };
}

/** Out of order on purpose: courts and times are shuffled. */
const MATCHES: MatchRecord[] = [
  match(6, 2, '10:50', TEAM.b, TEAM.c),
  match(3, 2, '09:55', TEAM.a, TEAM.c, { status: 'playing', scoreA: 4, scoreB: 2 }),
  match(1, 2, '09:00', TEAM.a, TEAM.b, { status: 'done', scoreA: 13, scoreB: 7 }),
  match(5, 1, '10:50', TEAM.a, TEAM.d, { exactTime: false }),
  match(2, 1, '09:00', TEAM.c, TEAM.d, { status: 'done', scoreA: 11, scoreB: 13 }),
  match(4, 1, '09:55', TEAM.b, TEAM.d),
  // A walkover: no court and no time.
  match(7, null, null, TEAM.c, TEAM.b),
];

function views(matches: readonly MatchRecord[] = MATCHES) {
  return buildMatchViews({
    stages: [stage],
    matches,
    teamNames: new Map(Object.entries(TEAM).map(([key, id]) => [id, `${key.toUpperCase()} 隊`])),
    eventDate: '2026-10-10',
    conflictRefs: new Set(),
  }, new Date('2026-10-10T10:00:00+08:00'));
}

describe('public schedule slots', () => {
  it('splits the day by start time, earliest first, and orders each slot by court', () => {
    const slots = publicScheduleSlots(views());

    expect(slots.map((slot) => slot.key)).toEqual(['540', '595', '650']);
    expect(slots.map((slot) => slot.label)).toEqual(['09:00', '09:55', '10:50 · 含估算場次']);
    expect(slots.map((slot) => slot.rows.map((row) => `${row.court}:${row.matchNo}`))).toEqual([
      ['1:2', '2:1'],
      ['1:4', '2:3'],
      ['1:5', '2:6'],
    ]);
  });

  it('leaves walkovers out of the slots', () => {
    const slots = publicScheduleSlots(views());

    expect(slots.flatMap((slot) => slot.rows).some((row) => row.matchNo === 7)).toBe(false);
  });

  it('marks the first slot that is not entirely over as current', () => {
    const slots = publicScheduleSlots(views());

    expect(slots.map((slot) => [slot.complete, slot.current])).toEqual([
      [true, false],
      [false, true],
      [false, false],
    ]);
  });
});

describe('public schedule scroll target', () => {
  const slots = publicScheduleSlots(views());
  const onDay = (iso: string, selectedDate = '2026-10-10') =>
    publicScheduleScrollTarget(slots, { now: new Date(iso), selectedDate });

  it('opens on the current slot when the read time is on the selected match day', () => {
    expect(onDay('2026-10-10T10:00:00+08:00')).toBe('595');
    // Early morning and late evening are still the match day in Taipei.
    expect(onDay('2026-10-10T00:05:00+08:00')).toBe('595');
    expect(onDay('2026-10-10T23:55:00+08:00')).toBe('595');
    // The same instant written in UTC.
    expect(onDay('2026-10-10T02:00:00Z')).toBe('595');
  });

  it('stays on the first slot on any other day', () => {
    expect(onDay('2026-10-09T23:59:00+08:00')).toBeNull();
    expect(onDay('2026-10-11T00:00:00+08:00')).toBeNull();
    expect(onDay('2026-10-06T10:00:00+08:00')).toBeNull();
    // Today is day 1, but the filter shows day 2.
    expect(onDay('2026-10-10T10:00:00+08:00', '2026-10-11')).toBeNull();
  });

  it('stays on the first slot when it is the current one, or when every slot is over', () => {
    const fresh = publicScheduleSlots(views(MATCHES.map((entry) => ({ ...entry, status: 'pending', scoreA: null, scoreB: null }))));
    expect(publicScheduleScrollTarget(fresh, { now: new Date('2026-10-10T09:10:00+08:00'), selectedDate: '2026-10-10' })).toBeNull();

    const over = publicScheduleSlots(views(MATCHES.map((entry) => ({ ...entry, status: 'done', scoreA: 13, scoreB: 5 }))));
    expect(over.some((slot) => slot.current)).toBe(false);
    expect(publicScheduleScrollTarget(over, { now: new Date('2026-10-10T18:00:00+08:00'), selectedDate: '2026-10-10' })).toBeNull();
  });

  it('stays on the first slot without a usable clock, selected date', () => {
    expect(publicScheduleScrollTarget(slots, { now: null, selectedDate: '2026-10-10' })).toBeNull();
    expect(publicScheduleScrollTarget(slots, { now: new Date('nonsense'), selectedDate: '2026-10-10' })).toBeNull();
    expect(publicScheduleScrollTarget(slots, { now: new Date('2026-10-10T10:00:00+08:00'), selectedDate: null })).toBeNull();
  });

  it('selects a later event day and stays at the top on a date in the gap', () => {
    const dayTwo = [{ key: String(8 * 1440 + 540), current: false }, { key: String(8 * 1440 + 595), current: true }];

    expect(publicScheduleScrollTarget(dayTwo, { now: new Date('2026-10-18T10:00:00+08:00'), selectedDate: '2026-10-18' })).toBe('12115');
    expect(publicScheduleScrollTarget(dayTwo, { now: new Date('2026-10-11T10:00:00+08:00'), selectedDate: '2026-10-18' })).toBeNull();
  });
});

describe('只看我的隊伍', () => {
  const slots = publicScheduleSlots(views()).map((slot) => ({
    key: slot.key,
    rows: slot.rows.map((row) => ({ id: row.id, teamIds: [row.scoreEntry.teamAId, row.scoreEntry.teamBId] })),
  }));

  it('keeps only the chosen team\'s rows and drops slots left empty', () => {
    const mine = slotsForTeam(slots, TEAM.d);

    expect(mine.map((slot) => [slot.key, slot.rows.map((row) => row.id)])).toEqual([
      ['540', ['match-2']],
      ['595', ['match-4']],
      ['650', ['match-5']],
    ]);
    expect(slotsForTeam(slots, TEAM.c).map((slot) => slot.key)).toEqual(['540', '595', '650']);
    expect(slotsForTeam(slots, TEAM.b).flatMap((slot) => slot.rows.map((row) => row.id))).toEqual(['match-1', 'match-4', 'match-6']);
  });

  it('shows everything without a team, and nothing for a team with no matches', () => {
    expect(slotsForTeam(slots, null)).toEqual(slots);
    expect(slotsForTeam(slots, '55555555-5555-4555-8555-555555555555')).toEqual([]);
    // The input is not changed.
    expect(slots[0].rows).toHaveLength(2);
  });

  it('keeps only the grid rows where the team plays, with the other courts in them', () => {
    const rows = [
      { minute: 540, cells: [[{ teamAId: TEAM.c, teamBId: TEAM.d }], [{ teamAId: TEAM.a, teamBId: TEAM.b }]] },
      { minute: 595, cells: [[{ teamAId: TEAM.b, teamBId: TEAM.d }], [{ teamAId: TEAM.a, teamBId: TEAM.c }]] },
      { minute: 650, cells: [[], [{ teamAId: null, teamBId: null }]] },
    ];

    expect(gridRowsForTeam(rows, TEAM.a).map((row) => row.minute)).toEqual([540, 595]);
    expect(gridRowsForTeam(rows, TEAM.a)[0].cells[0]).toEqual([{ teamAId: TEAM.c, teamBId: TEAM.d }]);
    expect(gridRowsForTeam(rows, TEAM.d).map((row) => row.minute)).toEqual([540, 595]);
    expect(gridRowsForTeam(rows, null)).toEqual(rows);
    expect(gridRowsForTeam(rows, '55555555-5555-4555-8555-555555555555')).toEqual([]);
  });
});
