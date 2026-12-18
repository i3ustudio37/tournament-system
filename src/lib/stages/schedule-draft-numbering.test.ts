import { expect, it } from 'vitest';
import type { EventSchedule } from '@/lib/divisions/types';
import { defaultStageConfig } from './config';
import { effectiveScheduleMatch, type ScheduleDraftRow } from './schedule-draft-model';
import { buildScheduleEditModel, numberAssignments } from './schedule-edit-model';
import type { StageRecord } from './types';

// Fixed fixture F. The timestamps are PostgreSQL's JSON output in UTC.
const stages: StageRecord[] = [
  {
    id: '18520000-0000-4000-8000-000000000301', divisionId: '18520000-0000-4000-8000-000000000201',
    stageOrder: 1, name: '301', format: 'round_robin', config: defaultStageConfig('round_robin'), status: 'active',
  },
  {
    id: '18520000-0000-4000-8000-000000000302', divisionId: '18520000-0000-4000-8000-000000000202',
    stageOrder: 1, name: '302', format: 'round_robin', config: defaultStageConfig('round_robin'), status: 'active',
  },
];
type Placement = readonly [court: number, time: string, locked: boolean, number: number | null];
const fixture = [
  ['18520000-0000-4000-8000-000000000101', stages[0], 'first', [1, '2026-12-12T01:00:00+00:00', false, 20], 'pending', null, null, false, null],
  ['18520000-0000-4000-8000-000000000102', stages[0], 'micro-a', [2, '2026-12-12T02:00:00.000001+00:00', false, 21], 'pending', null, null, false, null],
  ['18520000-0000-4000-8000-000000000103', stages[1], 'micro-b', [1, '2026-12-12T02:00:00.000002+00:00', false, 22], 'pending', null, null, false, null],
  ['18520000-0000-4000-8000-000000000104', stages[0], '𝐀', [1, '2026-12-12T03:00:00+00:00', false, 23], 'pending', null, null, false, null],
  ['18520000-0000-4000-8000-000000000105', stages[1], 'ｚ', [1, '2026-12-12T03:00:00+00:00', false, 24], 'pending', null, null, false, null],
  ['18520000-0000-4000-8000-000000000106', stages[0], 'unlocked', [2, '2026-12-12T04:00:00+00:00', true, 25], 'pending', null, null, false, [2, '2026-12-12T04:00:00+00:00', false, 25]],
  ['18520000-0000-4000-8000-000000000107', stages[1], 'no-number', [1, '2026-12-12T05:00:00+00:00', false, null], 'pending', null, null, false, null],
  ['18520000-0000-4000-8000-000000000108', stages[0], 'cross-day', [2, '2026-12-12T00:30:00+00:00', false, 26], 'pending', null, null, false, [1, '2026-12-13T01:00:00+00:00', false, 26]],
  ['18520000-0000-4000-8000-000000000109', stages[0], 'called', [1, '2026-12-12T06:00:00+00:00', false, 2], 'pending', null, null, true, null],
  ['18520000-0000-4000-8000-000000000110', stages[1], 'playing', [1, '2026-12-12T07:00:00+00:00', false, 4], 'playing', null, null, false, null],
  ['18520000-0000-4000-8000-000000000111', stages[0], 'done', [1, '2026-12-12T08:00:00+00:00', false, 6], 'done', 13, 2, false, null],
  ['18520000-0000-4000-8000-000000000112', stages[1], 'scored', [1, '2026-12-12T09:00:00+00:00', false, 8], 'pending', 1, null, false, null],
  ['18520000-0000-4000-8000-000000000113', stages[0], 'fixed', [2, '2026-12-12T09:30:00+00:00', true, 10], 'pending', null, null, false, null],
  ['18520000-0000-4000-8000-000000000114', stages[1], 'new-fixed', [2, '2026-12-12T08:30:00+00:00', false, 12], 'pending', null, null, false, [2, '2026-12-12T08:30:00+00:00', true, 12]],
] as const satisfies readonly (readonly [
  id: string, stage: StageRecord, key: string, live: Placement, status: 'pending' | 'playing' | 'done',
  scoreA: number | null, scoreB: number | null, called: boolean, draft: Placement | null,
])[];

const expected = [
  ['18520000-0000-4000-8000-000000000101', 1, true],
  ['18520000-0000-4000-8000-000000000102', 3, true],
  ['18520000-0000-4000-8000-000000000103', 5, true],
  ['18520000-0000-4000-8000-000000000104', 9, true],
  ['18520000-0000-4000-8000-000000000105', 7, true],
  ['18520000-0000-4000-8000-000000000106', 11, true],
  ['18520000-0000-4000-8000-000000000107', 13, true],
  ['18520000-0000-4000-8000-000000000108', 14, true],
  ['18520000-0000-4000-8000-000000000109', 2, false],
  ['18520000-0000-4000-8000-000000000110', 4, false],
  ['18520000-0000-4000-8000-000000000111', 6, false],
  ['18520000-0000-4000-8000-000000000112', 8, false],
  ['18520000-0000-4000-8000-000000000113', 10, false],
  ['18520000-0000-4000-8000-000000000114', 12, false],
] as const;

const resources: EventSchedule = {
  courts: [1, 2].map(courtNo => ({ id: String(courtNo), courtNo, name: null })),
  days: ['2026-12-12', '2026-12-13'].map((date, index) => ({
    id: date, date, dayOrder: index + 1, startMinute: 480, endMinute: 1080, breaks: [],
  })),
  divisions: stages.map(({ divisionId }, index) => ({
    id: divisionId, name: divisionId, divisionOrder: index + 1, courtNos: [1, 2], dayIndexes: [0, 1], dayWindows: [],
  })),
};
const called = new Set<string>(fixture.filter(row => row[7]).map(row => row[0]));
const effective = fixture.map(([id, stage, matchKey, live, status, scoreA, scoreB, isCalled, target]) => {
  const [courtNo, scheduledAt, scheduleLocked, matchNo] = live;
  const match = {
    id, stageId: stage.id, matchKey, courtNo, scheduledAt, scheduleLocked, matchNo, status, scoreA, scoreB,
    roundNo: 1, groupNo: 1, exactTime: true, actualStartedAt: null, endScores: null,
    teamAId: null, teamBId: null, conditional: false,
  };
  const draft: ScheduleDraftRow | undefined = target === null ? undefined : {
    match_id: id, court_no: target[0], scheduled_at: target[1], schedule_locked: target[2], match_no: target[3],
    source_court_no: courtNo, source_scheduled_at: scheduledAt, source_schedule_locked: scheduleLocked, source_match_no: matchNo,
  };
  return effectiveScheduleMatch(match, draft, isCalled);
});

it('C-4 assigns the same numbers and changes as PostgreSQL for F', () => {
  const fields = effective.map(({ id, scheduleLocked }) => ({
    id, schedule_locked: scheduleLocked, generated_court_no: null, generated_scheduled_at: null,
  }));
  const rows = effective.map(row => ({ ...row, locked: row.scheduleLocked, stageOrder: 1 }));
  const assignments = numberAssignments(rows, called);
  expect(Object.fromEntries(assignments)).toEqual(Object.fromEntries(
    expected.filter(([, , candidate]) => candidate).map(([id, number]) => [id, number]),
  ));
  expect(effective.map(match => [match.id, assignments.get(match.id) ?? match.matchNo]))
    .toEqual(expected.map(([id, number]) => [id, number]));

  const numbering = buildScheduleEditModel(resources, stages, effective, fields, called).numbering;
  expect(numbering.total).toBe(8);
  expect([...numbering.changed].sort()).toEqual(expected.filter(([, , candidate]) => candidate).map(([id]) => id));
  const renumbered = effective.map(match => ({ ...match, matchNo: assignments.get(match.id) ?? match.matchNo }));
  expect(buildScheduleEditModel(resources, stages, renumbered, fields, called).numbering.changed).toEqual([]);
});

it('C-4 uses live numbers for a called match and for a fixed draft whose live number has changed', () => {
  const live = effective[0];
  const target: ScheduleDraftRow = {
    match_id: live.id, court_no: live.courtNo, scheduled_at: live.scheduledAt, schedule_locked: false, match_no: 1,
    source_court_no: live.courtNo, source_scheduled_at: live.scheduledAt, source_schedule_locked: false, source_match_no: 20,
  };
  expect(effectiveScheduleMatch(live, target, false).matchNo).toBe(1);
  expect(effectiveScheduleMatch(live, target, true).matchNo).toBe(20);
  expect(effectiveScheduleMatch({ ...live, endScores: [] }, target, false).matchNo).toBe(20);
  expect(effectiveScheduleMatch({ ...live, matchNo: 30 }, {
    ...target, schedule_locked: true, match_no: target.source_match_no,
  }, false).matchNo).toBe(30);
});
