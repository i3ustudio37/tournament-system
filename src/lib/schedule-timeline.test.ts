import { describe, expect, it } from 'vitest';

import type { MatchView } from '@/app/(app)/t/[id]/schedule/model';
import { selectScheduleDay } from '@/app/(app)/t/[id]/schedule/model';
import { timelineGroups, timelineStep } from './schedule-timeline';

function clock(minute: number): string {
  const hours = Math.floor(minute / 60).toString().padStart(2, '0');
  const minutes = (minute % 60).toString().padStart(2, '0');
  return hours + ':' + minutes;
}

function match(
  overrides: Pick<MatchView, 'id' | 'ref' | 'minute'> & Partial<MatchView>,
): MatchView {
  const exactTime = overrides.exactTime ?? true;
  const bareTime = overrides.minute === null ? null : clock(overrides.minute);
  const defaultTimeLabel =
    bareTime === null ? null : exactTime ? bareTime : '約 ' + bareTime;

  return {
    stageId: 'stage-1',
    matchKey: 'rr:g1:r1:m1',
    stageName: '預賽',
    matchNo: 1,
    matchNoLabel: '場次 1',
    divisionOrder: 1,
    divisionName: '公開組',
    divisionLabel: '組別 1 · 公開組',
    roundNo: 1,
    label: 'A 組 · 第 1 輪',
    fullLabel: '預賽 · A 組 · 第 1 輪',
    teamA: '甲隊',
    teamB: '乙隊',
    byeLine: '甲隊輪空，直接晉級',
    status: '未開始',
    statusTone: 'neutral',
    availability: { kind: 'ready' },
    scoreEntry: {
      teamAId: 'team-a',
      teamBId: 'team-b',
      mode: 'open',
      pointsToWin: 13,
      endsLimit: 0,
      scoreA: null,
      scoreB: null,
      endScores: null,
      status: 'pending',
    },
    conditional: false,
    reserved: false,
    conflicted: false,
    walkover: false,
    court: null,
    actualClock: null,
    timing: null,
    overdueWindow: null,
    ...overrides,
    exactTime,
    timeLabel: overrides.timeLabel === undefined ? defaultTimeLabel : overrides.timeLabel,
    startTime: overrides.startTime === undefined ? bareTime : overrides.startTime,
  };
}

describe('timelineGroups', () => {
  it('groups by start minute, sorts matches by court and ref, and marks completion/current groups', () => {
    const groups = timelineGroups([
      match({
        id: 'later-b',
        ref: 'stage:b',
        minute: 600,
        court: 2,
      }),
      match({
        id: 'later-z',
        ref: 'stage:z',
        minute: 600,
        court: 1,
      }),
      match({
        id: 'later-a',
        ref: 'stage:a',
        minute: 600,
        court: 1,
      }),
      match({
        id: 'finished',
        ref: 'stage:finished',
        minute: 540,
        court: 1,
        availability: { kind: 'done' },
      }),
      match({
        id: 'bye',
        ref: 'stage:bye',
        minute: 540,
        court: 2,
        availability: { kind: 'bye', winnerTeamId: 'team-a' },
      }),
      match({
        id: 'void',
        ref: 'stage:void',
        minute: 540,
        court: 3,
        availability: { kind: 'void', reason: '不需要進行第二場冠軍賽' },
      }),
      match({
        id: 'unplaced',
        ref: 'stage:unplaced',
        minute: null,
      }),
    ]);

    expect(groups.map((group) => group.key)).toEqual(['540', '600', 'unplaced']);
    expect(groups[0]).toMatchObject({
      complete: true,
      current: false,
      rows: [{ id: 'finished' }, { id: 'bye' }, { id: 'void' }],
    });
    expect(groups[1]).toMatchObject({
      complete: false,
      current: true,
      rows: [{ id: 'later-a' }, { id: 'later-z' }, { id: 'later-b' }],
    });
    expect(groups[2]).toMatchObject({
      label: '尚未排定時間',
      complete: false,
      current: false,
    });
  });

  it('marks a mixed exact and estimated group while preserving labels for uniform groups', () => {
    const groups = timelineGroups([
      match({
        id: 'estimated-first',
        ref: 'stage:estimate',
        minute: 630,
        court: 1,
        exactTime: false,
      }),
      match({
        id: 'exact-second',
        ref: 'stage:exact',
        minute: 630,
        court: 2,
        exactTime: true,
      }),
      match({
        id: 'estimate-only',
        ref: 'stage:estimate-only',
        minute: 660,
        court: 1,
        exactTime: false,
      }),
      match({
        id: 'exact-only',
        ref: 'stage:exact-only',
        minute: 690,
        court: 1,
        exactTime: true,
      }),
    ]);

    expect(groups.map((group) => group.label)).toEqual([
      '10:30 · 含估算場次',
      '約 11:00',
      '11:30',
    ]);
  });
});

describe('fixed-interval timeline grid (issue 190)', () => {
  const sameStage = new Map([['stage-1', 45]]);

  it('takes the smallest per-match estimate among the stages in view', () => {
    const views = [
      match({ id: 'a', ref: 'stage:a', minute: 540, court: 1, stageId: 'pool' }),
      match({ id: 'b', ref: 'stage:b', minute: 600, court: 1, stageId: 'final' }),
    ];

    // A stage with no view on screen does not set the step, even if it is quicker.
    expect(timelineStep(views, new Map([['pool', 60], ['final', 30], ['hidden', 10]]))).toBe(30);
    expect(timelineStep(views.slice(0, 1), new Map([['pool', 60], ['final', 30], ['hidden', 10]]))).toBe(60);
    expect(timelineStep(views, new Map())).toBeNull();
    expect(timelineStep(views, new Map([['pool', 0]]))).toBeNull();
  });

  it('keeps empty slots so a break shows as blank columns between two runs of matches', () => {
    // 09:00 start, 45-minute slots; the lunch break leaves 10:30 and 11:15 empty.
    const groups = timelineGroups([
      match({ id: 'first', ref: 'stage:1', minute: 540, court: 1 }),
      match({ id: 'second', ref: 'stage:2', minute: 585, court: 1 }),
      match({ id: 'after-break', ref: 'stage:3', minute: 720, court: 1 }),
    ], 45);

    expect(groups.map((group) => group.label)).toEqual([
      '09:00', '09:45', '10:30', '11:15', '12:00',
    ]);
    expect(groups.map((group) => group.rows.length)).toEqual([1, 1, 0, 0, 1]);
    expect(groups[2]).toMatchObject({ complete: true, current: false, rows: [] });
  });

  it('puts an off-grid start in the slot that contains it and keeps its real time', () => {
    const groups = timelineGroups([
      match({ id: 'anchor', ref: 'stage:1', minute: 540, court: 1 }),
      match({ id: 'resumed', ref: 'stage:2', minute: 780, court: 2, timeLabel: '13:00' }),
    ], 45);

    // 09:00 + 45 × 5 = 12:45 to 13:30 holds 13:00.
    expect(groups.map((group) => group.label)).toEqual(['09:00', '09:45', '10:30', '11:15', '12:00', '12:45']);
    expect(groups[5].rows).toEqual([expect.objectContaining({ id: 'resumed', timeLabel: '13:00' })]);
  });

  it('keeps unplaced matches in their own group after the grid', () => {
    const groups = timelineGroups([
      match({ id: 'first', ref: 'stage:1', minute: 540, court: 1 }),
      match({ id: 'unplaced', ref: 'stage:u', minute: null }),
    ], 60);

    expect(groups.map((group) => group.key)).toEqual(['540', 'unplaced']);
    expect(groups[1]).toMatchObject({ label: '尚未排定時間', rows: [{ id: 'unplaced' }] });
  });

  it('spans only the day it is given, so a later day cannot stretch the grid', () => {
    const views = [
      match({ id: 'day-one', ref: 'stage:1', minute: 540, court: 1 }),
      match({ id: 'day-two', ref: 'stage:2', minute: 1440 + 600, court: 1 }),
    ];
    const dayOne = selectScheduleDay(views, '2026-10-10', '2026-10-10');

    expect(timelineGroups(dayOne, 60).map((group) => group.label)).toEqual(['09:00']);
    expect(timelineGroups(selectScheduleDay(views, '2026-10-11', '2026-10-10'), 60).map((group) => group.label)).toEqual(['10:00']);
    expect(timelineStep(dayOne, sameStage)).toBe(45);
  });
});
