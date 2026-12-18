import { describe, expect, it } from 'vitest';

import {
  buildMatchViews,
  dayLocalMinute,
  parseScheduleSelection,
  scheduleHref,
  selectScheduleDay,
  type MatchView,
} from '@/app/(app)/t/[id]/schedule/model';
import type { StageRecord } from './types';
import {
  isConfiguredCourt,
  pendingPlacementOf,
  placementOnTrustedDay,
  readPendingPlacement,
  selectPendingPlacement,
} from '@/app/(app)/t/[id]/schedule/placement';
import { buildScheduleGrid } from './schedule';

const DAYS = [
  { dayOrder: 1 },
  { dayOrder: 2 },
];
const DIVISIONS = [
  { divisionOrder: 1 },
  { divisionOrder: 3 },
];

describe('parseScheduleSelection', () => {
  it('accepts strict scalar day and division orders', () => {
    expect(parseScheduleSelection({ day: '2', d: '3' }, DAYS, DIVISIONS)).toEqual({
      dayIndex: 1,
      dayOrder: 2,
      divisionOrder: 3,
    });
  });

  it('falls back to the first day and all divisions for arrays or unknown values', () => {
    expect(parseScheduleSelection({ day: ['2', '1'], d: ['3', '1'] }, DAYS, DIVISIONS)).toEqual({
      dayIndex: 0,
      dayOrder: 1,
      divisionOrder: null,
    });
    expect(parseScheduleSelection({ day: '9', d: '9' }, DAYS, DIVISIONS)).toEqual({
      dayIndex: 0,
      dayOrder: 1,
      divisionOrder: null,
    });
    expect(parseScheduleSelection({ day: '2', d: ['3'] }, DAYS, DIVISIONS)).toEqual({
      dayIndex: 0,
      dayOrder: 1,
      divisionOrder: null,
    });
  });

  it('uses no selected day when the schedule has no configured days', () => {
    expect(parseScheduleSelection({ day: '1', d: '1' }, [], DIVISIONS)).toEqual({
      dayIndex: null,
      dayOrder: null,
      divisionOrder: null,
    });
  });
});

describe('day-local schedule selection', () => {
  const view = (
    id: string,
    minute: number | null,
    court: number | null = 1,
  ): Pick<MatchView, 'id' | 'court' | 'minute'> => ({
    id,
    minute,
    court,
  });

  it('filters by absolute day while retaining unplaced rows', () => {
    const visible = selectScheduleDay(
      [view('day-1', 600), view('gap', 1440 + 600), view('day-2', 8 * 1440 + 600), view('unplaced', null), view('partial', 1440 + 900, null)],
      '2026-12-20', '2026-12-12',
    );

    expect(visible.map((entry) => entry.id)).toEqual(['day-2', 'unplaced', 'partial']);
  });

  it('converts day-two 10:00 and 11:00 to distinct local grid minutes', () => {
    const ten = dayLocalMinute(1440 + 10 * 60);
    const eleven = dayLocalMinute(1440 + 11 * 60);

    expect(ten).toBe(10 * 60);
    expect(eleven).toBe(11 * 60);
    expect(
      buildScheduleGrid(
        [
          { court: 1, minute: ten, exact: true },
          { court: 1, minute: eleven, exact: true },
        ],
        1,
      ).slots.map((slot) => slot.minute),
    ).toEqual([10 * 60, 11 * 60]);
  });
});

describe('scheduleHref', () => {
  it('preserves the opposite selector in each link', () => {
    expect(scheduleHref('/t/tournament/schedule', { dayOrder: 2, divisionOrder: 3 })).toBe(
      '/t/tournament/schedule?day=2&d=3',
    );
    expect(scheduleHref('/t/tournament/schedule', { dayOrder: 2, divisionOrder: null })).toBe(
      '/t/tournament/schedule?day=2',
    );
  });
});

describe('schedule match availability', () => {
  const stage: StageRecord = {
    id: 'stage-1',
    divisionId: 'division-1',
    stageOrder: 1,
    name: '決賽',
    format: 'single_elim',
    config: {
      format: 'single_elim',
      pointsToWin: 13,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
      advanceCount: null,
    },
    status: 'active',
  };
  const match = (matchKey: string, teamAId: string | null, teamBId: string | null) => ({
    id: matchKey,
    stageId: stage.id,
    matchKey,
    roundNo: matchKey.includes(':r2:') ? 2 : 1,
    groupNo: null,
    teamAId,
    teamBId,
    scoreA: null,
    scoreB: null,
    matchNo: null,
    courtNo: 1,
    scheduledAt: '2026-08-15T09:00:00+08:00',
    exactTime: true,
    conditional: false,
    status: 'pending' as const,
  });

  it('marks only the dependent fixture as waiting and exposes its direct prerequisites', () => {
    const views = buildMatchViews({
      stages: [stage],
      matches: [
        match('se:r1:m1', 'team-1', 'team-2'),
        match('se:r1:m2', 'team-3', 'team-4'),
        match('se:r2:m1', null, null),
      ],
      teamNames: new Map([
        ['team-1', 'A'], ['team-2', 'B'], ['team-3', 'C'], ['team-4', 'D'],
      ]),
      eventDate: '2026-08-15',
      conflictRefs: new Set(),
    });

    expect(views.slice(0, 2).map((view) => view.availability.kind)).toEqual(['ready', 'ready']);
    expect(views[0].scoreEntry).toEqual({
      teamAId: 'team-1',
      teamBId: 'team-2',
      mode: 'timed',
      pointsToWin: 13,
      endsLimit: 0,
      scoreA: null,
      scoreB: null,
      endScores: null,
      status: 'pending',
      actualStartedAt: null,
    });
    expect(views[2].status).toBe('等待結果');
    expect(views[2].availability).toMatchObject({
      kind: 'waiting',
      dependencies: [
        { stageId: stage.id, matchKey: 'se:r1:m1', label: '第 1 輪 第 1 場 勝隊' },
        { stageId: stage.id, matchKey: 'se:r1:m2', label: '第 1 輪 第 2 場 勝隊' },
      ],
    });
  });

  it('lists unfinished matches from the preceding stage for qualifier slots', () => {
    const qualifying: StageRecord = {
      ...stage,
      id: 'qualifying',
      name: '預賽',
      format: 'round_robin',
      config: {
        format: 'round_robin',
        pointsToWin: 13,
        time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
        groupCount: 1,
        advanceCount: 2,
      },
    };
    const final: StageRecord = { ...stage, id: 'final', stageOrder: 2 };
    const priorMatch = {
      ...match('rr:g1:r1:m1', 'team-1', 'team-2'),
      id: 'qualifying-match',
      stageId: qualifying.id,
      groupNo: 1,
    };
    const finalMatch = {
      ...match('se:r1:m1', null, null),
      id: 'final-match',
      stageId: final.id,
    };
    const views = buildMatchViews({
      stages: [qualifying, final],
      matches: [priorMatch, finalMatch],
      teamNames: new Map([['team-1', 'A'], ['team-2', 'B']]),
      eventDate: '2026-08-15',
      conflictRefs: new Set(),
    });

    expect(views.find((view) => view.id === 'final-match')?.availability).toMatchObject({
      kind: 'waiting',
      dependencies: [
        {
          stageId: qualifying.id,
          matchKey: 'rr:g1:r1:m1',
          label: '預賽 · A 組 · 第 1 輪 第 1 場',
        },
      ],
    });
  });
});

describe('placementOnTrustedDay', () => {
  it('accepts sparse configured courts and rejects the gap', () => {
    expect(isConfiguredCourt([{ courtNo: 1 }, { courtNo: 3 }], 1)).toBe(true);
    expect(isConfiguredCourt([{ courtNo: 1 }, { courtNo: 3 }], 2)).toBe(false);
  });

  it('keeps a day-two match on day two when its clock changes', () => {
    const placement = placementOnTrustedDay(
      [{ date: '2026-08-15' }, { date: '2026-08-16' }],
      '2026-08-16T10:00:00+08:00',
      11 * 60,
    );

    expect(placement).toEqual({
      dayIndex: 1,
      scheduledAt: '2026-08-16T11:00:00+08:00',
    });
  });

  it('rejects a timestamp whose local date is not a trusted event day', () => {
    expect(
      placementOnTrustedDay(
        [{ date: '2026-08-15' }, { date: '2026-08-17' }],
        '2026-08-16T10:00:00+08:00',
        11 * 60,
      ),
    ).toBeNull();
  });
});

describe('pending placement confirmation', () => {
  it('canonicalizes a normal submission for the warning state', () => {
    const formPlacement = pendingPlacementOf(3, 9 * 60 + 5);

    expect(selectPendingPlacement(false, formPlacement, null)).toEqual({
      courtNo: '3',
      startTime: '09:05',
    });
  });

  it('uses the server pending values when confirmation form values change', () => {
    const pending = { courtNo: '3', startTime: '09:05' };

    expect(
      selectPendingPlacement(true, { courtNo: '1', startTime: '12:30' }, pending),
    ).toEqual(pending);
  });

  it('fails closed for absent or malformed pending values', () => {
    expect(selectPendingPlacement(true, { courtNo: '1', startTime: '12:30' }, null)).toBeNull();
    expect(
      selectPendingPlacement(true, { courtNo: '1', startTime: '12:30' }, { courtNo: 3 }),
    ).toBeNull();
    expect(readPendingPlacement({ courtNo: '03', startTime: '9:05' })).toBeNull();
  });

  it('accepts only canonical pending control strings', () => {
    expect(readPendingPlacement({ courtNo: '64', startTime: '23:59' })).toEqual({
      courtNo: '64',
      startTime: '23:59',
    });
    expect(readPendingPlacement({ courtNo: '3', startTime: '09:05', extra: true })).toBeNull();
  });
});
