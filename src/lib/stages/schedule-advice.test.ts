import { describe, expect, it } from 'vitest';

import type { StageConfig, StageFormat, Team } from '@/lib/engine';
import { fixtureCourts, fixtureDays, fixtureDivisionWith } from '@/lib/divisions/fixtures';
import type { Division, EventDay } from '@/lib/divisions/types';

import {
  MAX_FEASIBLE,
  MAX_TRIALS,
  adviseScheduleFit,
  describeAvailability,
  readTrial,
  withDayEnds,
  type AdviceInput,
  type AdviceKind,
} from './schedule-advice';
import type { DivisionGenerationInput } from './generate';
import type { RetainedMatch } from './retained-matches';
import { trialSchedule } from './trial';
import type { EventResources, StageRecord } from './types';

function roster(count: number, prefix = 0): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `${prefix}000000${index}-0000-4000-8000-000000000000`.slice(0, 36),
    name: `隊伍 ${prefix}-${index + 1}`,
    org: null,
    seed: index + 1,
  }));
}

function stage(
  id: string,
  stageOrder: number,
  name: string,
  format: StageFormat,
  config: Omit<StageConfig, 'format'>,
  divisionId: string,
): StageRecord {
  return { id, stageOrder, name, format, config: { format, ...config }, divisionId, status: 'draft' };
}

const TIMED_50 = { mode: 'timed', minutes: 40, bufferMinutes: 10 } as const;

function robin(divisionId: string, time: StageConfig['time'] = TIMED_50) {
  return stage(`${divisionId}-rr`, 1, '循環賽', 'round_robin', {
    pointsToWin: 11, groupCount: 1, advanceCount: null, time,
  }, divisionId);
}

interface Setup {
  days?: EventDay[];
  courtCount?: number;
  division?: Partial<Pick<Division, 'courtNos' | 'dayIndexes'>>;
  stages?: StageRecord[];
  teams?: number;
}

/** One division "A", trialled with a temporary draw when it needs one. */
function build(setup: Setup): AdviceInput {
  const days = setup.days ?? fixtureDays({ dayStartMinute: 8 * 60, dayEndMinute: 12 * 60 });
  const courts = fixtureCourts(setup.courtCount ?? 2);
  const division = fixtureDivisionWith(days, {
    id: 'A',
    name: '公開組',
    divisionOrder: 1,
    courtNos: setup.division?.courtNos ?? courts.map((court) => court.courtNo),
    ...(setup.division?.dayIndexes ? { dayIndexes: setup.division.dayIndexes } : {}),
  });
  const entry: DivisionGenerationInput = {
    division,
    stages: setup.stages ?? [robin('A')],
    roster: roster(setup.teams ?? 6),
  };
  const resources: EventResources = { days, courts };
  return { resources, divisions: [entry], divisionId: 'A' };
}

const kinds = (items: { kind: AdviceKind; feasible: boolean }[]) => items.map((item) => item.kind);

function baselineFails(input: AdviceInput): void {
  const { result } = trialSchedule({ tournamentId: 't', resources: input.resources, divisions: input.divisions });
  expect(result.ok).toBe(false);
}

describe('adviseScheduleFit with retained matches', () => {
  /** 另一個組別已排好的場次：從 08:00 起每 50 分鐘一場，把 1、2 號場排到 11:20。 */
  function packed(courtNos: number[]): RetainedMatch[] {
    return courtNos.flatMap((court) => Array.from({ length: 5 }, (_unused, index): RetainedMatch => ({
      id: `kept-${court}-${index}`,
      divisionId: 'other',
      stageId: 'other-rr',
      stageOrder: 1,
      matchKey: `m${court}-${index}`,
      matchNo: null,
      courtNo: court,
      scheduledAt: null,
      startMinute: 8 * 60 + index * 50,
      occupancyMinutes: 50,
      playMinutes: 40,
      teamIds: [],
      renumberable: false,
    })));
  }

  it('trials against the matches that are already on the courts', () => {
    const input = build({ courtCount: 2, teams: 4 });
    const free = adviseScheduleFit(input);
    const crowded = adviseScheduleFit({ ...input, retainedMatches: packed([1, 2]) });

    // 4 隊 6 場在兩面空場地上 4 小時內排得完；兩面場地被先排的組別佔到 12:10（超過關門時間）就排不下。
    expect(free.unplaced).toBe(0);
    expect(crowded.unplaced).toBeGreaterThan(0);
  });
});

describe('adviseScheduleFit', () => {
  it('suggests an unused day the event already has, and re-trials the whole event', () => {
    // 6 teams = 15 matches x 50 min on 2 courts needs ~6h15; one 4h day is too short.
    const days = fixtureDays({ dayStartMinute: 8 * 60, dayEndMinute: 12 * 60, extraDays: [
      { date: '2026-08-16', dayOrder: 2, startMinute: 8 * 60, endMinute: 12 * 60, breaks: [] },
    ] });
    const input = build({ days, division: { dayIndexes: [0] } });
    baselineFails(input);

    const analysis = adviseScheduleFit(input);
    const day = analysis.advice.find((item) => item.kind === 'use_days');
    expect(day).toMatchObject({ feasible: true, link: 'division-allocation' });
    expect(day?.title).toContain('第 2 天');
    expect(day?.predictedEnd?.dayIndex).toBe(1);
    expect(analysis.unplaced).toBeGreaterThan(0);
  });

  it('suggests an unused court the event already has', () => {
    const days = fixtureDays({ dayStartMinute: 8 * 60, dayEndMinute: 12 * 60 });
    const input = build({ days, courtCount: 4, division: { courtNos: [1] }, teams: 4 });
    baselineFails(input);

    const analysis = adviseScheduleFit(input);
    const courts = analysis.advice.find((item) => item.kind === 'use_courts');
    expect(courts?.feasible).toBe(true);
    expect(courts?.title).toMatch(/場地 2/);
  });

  it('extends the closing time in 30-minute steps from the diagnosis', () => {
    const input = build({
      days: fixtureDays({ dayStartMinute: 8 * 60, dayEndMinute: 11 * 60 }),
      teams: 6,
    });
    baselineFails(input);

    const analysis = adviseScheduleFit(input);
    expect(analysis.diagnosis.fitsBy2400).toBe(true);
    expect(analysis.diagnosis.neededEnd?.minute).toBeGreaterThan(11 * 60);
    const extend = analysis.advice.find((item) => item.kind === 'extend_end');
    expect(extend?.feasible).toBe(true);
    expect(extend?.link).toBe('resources');
    expect((extend?.predictedEnd?.minute ?? 0) % 5).toBe(0);
    // 30-minute steps: the title names a time on the half hour.
    expect(extend?.title).toMatch(/\d{2}:(00|30)/);
    expect(extend?.predictedEnd?.minute).toBeLessThanOrEqual(24 * 60);
  });

  it('shortens a timed stage in 5-minute steps, to the longest value that fits', () => {
    const input = build({
      days: fixtureDays({ dayStartMinute: 8 * 60, dayEndMinute: 14 * 60 }),
      teams: 6,
      stages: [robin('A', { mode: 'timed', minutes: 60, bufferMinutes: 0 })],
    });
    baselineFails(input);

    const analysis = adviseScheduleFit(input);
    const shorten = analysis.advice.find((item) => item.kind === 'shorten_time');
    expect(shorten?.feasible).toBe(true);
    const minutes = Number(/(\d+) 分鐘/.exec(shorten?.title ?? '')?.[1]);
    expect(minutes % 5).toBe(0);
    expect(minutes).toBeLessThan(60);

    // The longest value that fits: one step longer must not fit.
    const longer = trialSchedule({
      tournamentId: 't', resources: input.resources,
      divisions: [{ ...input.divisions[0],
        stages: [robin('A', { mode: 'timed', minutes: minutes + 5, bufferMinutes: 0 })] }],
    });
    expect(longer.result.ok).toBe(false);
    const fits = trialSchedule({
      tournamentId: 't', resources: input.resources,
      divisions: [{ ...input.divisions[0],
        stages: [robin('A', { mode: 'timed', minutes, bufferMinutes: 0 })] }],
    });
    expect(fits.result.ok).toBe(true);
  });

  it('never shortens an untimed estimate: it advises switching to timed', () => {
    const input = build({
      days: fixtureDays({ dayStartMinute: 8 * 60, dayEndMinute: 14 * 60 }),
      teams: 6,
      stages: [robin('A', { mode: 'open', minutes: 60, bufferMinutes: 0 })],
    });
    baselineFails(input);

    const analysis = adviseScheduleFit(input);
    expect(kinds(analysis.advice)).not.toContain('shorten_time');
    const switchTimed = analysis.advice.find((item) => item.kind === 'switch_timed');
    expect(switchTimed?.feasible).toBe(true);
    expect(switchTimed?.title).toContain('改成限時');
    expect(switchTimed?.why).toContain('目前不限時');
    expect(switchTimed?.why).toContain('降低目標分數');
  });

  it('shortens the changeover buffer when that is what makes it fit', () => {
    const input = build({
      days: fixtureDays({ dayStartMinute: 8 * 60, dayEndMinute: 13 * 60 }),
      teams: 6,
      courtCount: 2,
      stages: [robin('A', { mode: 'timed', minutes: 30, bufferMinutes: 20 })],
    });
    baselineFails(input);

    const analysis = adviseScheduleFit(input);
    expect(kinds(analysis.advice)).toContain('shorten_buffer');
  });

  it('narrows the placement scope 8 -> 4 -> 2 for a stage with placement matches', () => {
    const final = stage('A-se', 1, '決賽', 'single_elim', {
      pointsToWin: 13, advanceCount: null, placementScope: 8, tieMode: 'playoff',
      time: { mode: 'timed', minutes: 40, bufferMinutes: 10 },
    }, 'A');
    const input = build({
      days: fixtureDays({ dayStartMinute: 8 * 60, dayEndMinute: 12 * 60 }),
      courtCount: 2, teams: 8, stages: [final],
    });
    baselineFails(input);

    const analysis = adviseScheduleFit(input);
    const narrow = analysis.advice.find((item) => item.kind === 'narrow_scope');
    expect(narrow?.feasible).toBe(true);
    expect(narrow?.title).toMatch(/前 8 名.*前 [42] 名/);
    expect(narrow?.stageId).toBe('A-se');
  });

  it('suggests adding a day, copying the previous day\'s hours', () => {
    // 4 teams = 6 matches in 3 rounds of 2; a 2-hour day holds two rounds.
    const input = build({
      days: fixtureDays({ dayStartMinute: 8 * 60, dayEndMinute: 10 * 60 }),
      teams: 4,
      stages: [robin('A', { mode: 'timed', minutes: 45, bufferMinutes: 0 })],
    });
    baselineFails(input);

    const analysis = adviseScheduleFit(input);
    const added = analysis.advice.find((item) => item.kind === 'add_day');
    expect(added?.feasible).toBe(true);
    expect(added?.title).toContain('08:00–10:00');
    expect(added?.predictedEnd).toMatchObject({ dayIndex: 1, date: '2026-08-16' });
    expect(added?.link).toBe('resources');
  });

  it('adds courts from +1 and finds the fewest that fit', () => {
    // One court, a 15-hour day (09:00-24:00): 4 teams = 6 matches x 120 min = 12h on one court,
    // so a day cannot be lost to time; courts are the lever. Make it fail first.
    const input = build({
      days: fixtureDays({ dayStartMinute: 9 * 60, dayEndMinute: 24 * 60 }),
      courtCount: 1,
      teams: 6,
      stages: [robin('A', { mode: 'timed', minutes: 110, bufferMinutes: 10 })],
    });
    baselineFails(input);

    const analysis = adviseScheduleFit(input);
    const courts = analysis.advice.find((item) => item.kind === 'add_courts');
    expect(courts?.feasible).toBe(true);
    expect(courts?.title).toMatch(/增加 \d+ 面場地（共 \d+ 面）/);
    const count = Number(/增加 (\d+) 面/.exec(courts?.title ?? '')?.[1]);
    expect(count).toBeGreaterThanOrEqual(1);
    expect(count).toBeLessThanOrEqual(8);
  });

  it('lists an ineffective 「增加場地」 greyed out, with the reason', () => {
    // A 4-team knockout: two semi-finals then the final; extra courts cannot play the
    // final before the semi-finals are over.
    const knockout = stage('A-se', 1, '決賽', 'single_elim', {
      pointsToWin: 13, advanceCount: null, placementScope: 2, tieMode: 'playoff',
      time: { mode: 'timed', minutes: 40, bufferMinutes: 0 },
    }, 'A');
    const input = build({
      days: fixtureDays({ dayStartMinute: 8 * 60, dayEndMinute: 9 * 60 + 10 }),
      courtCount: 2, teams: 4, stages: [knockout],
    });
    baselineFails(input);

    const analysis = adviseScheduleFit(input);
    const grey = analysis.advice.find((item) => !item.feasible);
    expect(grey).toMatchObject({ kind: 'add_courts', feasible: false, predictedEnd: null });
    expect(grey?.ineffectiveReason).toContain('每一輪最多');
    expect(grey?.stillUnplaced).toBeGreaterThan(0);
    // The greyed item comes after every feasible one.
    expect(analysis.advice[analysis.advice.length - 1]).toBe(grey);
  });

  it('keeps at most four feasible items, in candidate order', () => {
    const days = fixtureDays({ dayStartMinute: 8 * 60, dayEndMinute: 12 * 60, extraDays: [
      { date: '2026-08-16', dayOrder: 2, startMinute: 8 * 60, endMinute: 12 * 60, breaks: [] },
    ] });
    const input = build({
      days, courtCount: 4, division: { courtNos: [1, 2], dayIndexes: [0] }, teams: 6,
      stages: [robin('A', { mode: 'timed', minutes: 40, bufferMinutes: 10 })],
    });
    baselineFails(input);

    const analysis = adviseScheduleFit(input);
    const feasible = analysis.advice.filter((item) => item.feasible);
    expect(feasible.length).toBeLessThanOrEqual(MAX_FEASIBLE);
    expect(feasible.length).toBe(MAX_FEASIBLE);

    const order: AdviceKind[] = [
      'use_days', 'use_courts', 'extend_end', 'shorten_time', 'switch_timed',
      'shorten_buffer', 'narrow_scope', 'add_day', 'add_courts',
    ];
    const positions = feasible.map((item) => order.indexOf(item.kind));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    // Days and courts the event already has come first.
    expect(feasible[0].kind).toBe('use_days');
    expect(feasible[1].kind).toBe('use_courts');
  });

  it('stops at the trial cap and reports what it found so far', () => {
    const input = build({ days: fixtureDays({ dayStartMinute: 8 * 60, dayEndMinute: 11 * 60 }), teams: 6 });
    const capped = adviseScheduleFit({ ...input, maxTrials: 3 });
    expect(capped.trialsUsed).toBeLessThanOrEqual(3);
    expect(capped.capped).toBe(true);

    const full = adviseScheduleFit(input);
    expect(full.trialsUsed).toBeLessThanOrEqual(MAX_TRIALS);
    expect(full.trialsUsed).toBeGreaterThan(3);
    expect(MAX_TRIALS).toBe(60);
  });

  it('says one day is not enough when even 24:00 does not fit', () => {
    // 2 courts x 40+10 minutes: 15 matches need ~6h15; a 09:00-12:00 day stretched to 24:00 fits,
    // so shrink the available days instead: a single 00:00-01:00 day cannot ever hold it.
    const input = build({
      days: fixtureDays({ dayStartMinute: 22 * 60, dayEndMinute: 22 * 60 + 30 }),
      teams: 6,
    });
    const analysis = adviseScheduleFit(input);
    expect(analysis.diagnosis.fitsBy2400).toBe(false);
    expect(analysis.diagnosis.neededEnd).toBeNull();
    expect(analysis.advice.map((item) => item.kind)).not.toContain('extend_end');
  });
});

describe('readTrial', () => {
  const failure = (unplaced: { divisionId: string; unplaced: number }[], extra: { conflictCount?: number; errorDivisionId?: string } = {}) => ({
    ok: false as const,
    error: 'x',
    diagnostics: {
      unplaced: unplaced.map((entry) => ({ ...entry, divisionName: entry.divisionId, reasons: ['day_full' as const], rounds: [] })),
      conflictCount: extra.conflictCount ?? 0,
      ...(extra.errorDivisionId ? { errorDivisionId: extra.errorDivisionId } : {}),
      divisionSummaries: [],
    },
  });

  it('accepts a result where the target fits even if another division still does not', () => {
    const baseline = new Map([['B', 3]]);
    expect(readTrial(failure([{ divisionId: 'B', unplaced: 3 }]), 'A', baseline).fits).toBe(true);
    expect(readTrial(failure([{ divisionId: 'B', unplaced: 2 }]), 'A', baseline).fits).toBe(true);
  });

  it('rejects a fix that pushes another division out', () => {
    const baseline = new Map([['B', 3]]);
    expect(readTrial(failure([{ divisionId: 'B', unplaced: 4 }]), 'A', baseline).fits).toBe(false);
    expect(readTrial(failure([{ divisionId: 'C', unplaced: 1 }]), 'A', baseline).fits).toBe(false);
  });

  it('rejects a result that still leaves the target unplaced, in conflict or rejected', () => {
    const baseline = new Map<string, number>();
    expect(readTrial(failure([{ divisionId: 'A', unplaced: 1 }]), 'A', baseline).fits).toBe(false);
    expect(readTrial(failure([], { conflictCount: 1 }), 'A', baseline).fits).toBe(false);
    expect(readTrial(failure([], { errorDivisionId: 'A' }), 'A', baseline).fits).toBe(false);
    expect(readTrial({ ok: false, error: 'y' }, 'A', baseline).fits).toBe(false);
  });
});

describe('multi-window divisions', () => {
  const TWO_WINDOWS = [
    { startMinute: 8 * 60, endMinute: 10 * 60 },
    { startMinute: 13 * 60, endMinute: 15 * 60 },
  ];

  /** The standard setup, with the division restricted to `windows` on day 0. */
  function withWindows(
    venueEnd: number,
    windows: { startMinute: number; endMinute: number }[],
    breaks: EventDay['breaks'] = [],
  ): AdviceInput {
    const base = build({
      days: fixtureDays({ dayStartMinute: 8 * 60, dayEndMinute: venueEnd }).map((day) => ({ ...day, breaks })),
      teams: 6,
    });
    const entry = base.divisions[0];
    const day = base.resources.days[0];
    return {
      ...base,
      divisions: [{
        ...entry,
        division: {
          ...entry.division,
          dayWindows: windows.map((window) => ({ eventDayId: day.id, ...window })),
        },
      }],
    };
  }

  it('counts only the segments, not the gap between them, and subtracts breaks per segment', () => {
    const input = withWindows(18 * 60, TWO_WINDOWS, [{ startMinute: 14 * 60, durationMinutes: 30, label: '午休' }]);
    const { days, availableMinutes } = describeAvailability(input.resources, input.divisions[0].division);

    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ windows: TWO_WINDOWS, startMinute: 8 * 60, endMinute: 15 * 60, breakMinutes: 30 });
    // 120 + 120 - 30，不是 08:00 到 15:00 的 420 分鐘。
    expect(availableMinutes).toBe(210);
  });

  it('extends only the last segment, keeping the segments sorted and apart', () => {
    const input = withWindows(18 * 60, TWO_WINDOWS);
    const day = input.resources.days[0];
    const edited = withDayEnds(input.divisions[0].division, new Map([[0, 17 * 60]]), input.resources.days);

    expect(edited.dayWindows).toEqual([
      { eventDayId: day.id, startMinute: 8 * 60, endMinute: 10 * 60 },
      { eventDayId: day.id, startMinute: 13 * 60, endMinute: 17 * 60 },
    ]);
  });

  it('only writes both ends or neither: a whole day gets the venue start, a one-sided row is completed', () => {
    const days = fixtureDays({ dayStartMinute: 8 * 60, dayEndMinute: 12 * 60 });
    const whole = fixtureDivisionWith(days, { id: 'A', name: '公開組', divisionOrder: 1, courtNos: [1, 2] });
    const wholeEdited = withDayEnds({ ...whole, dayWindows: [] }, new Map([[0, 14 * 60]]), days);
    expect(wholeEdited.dayWindows).toEqual([{ eventDayId: days[0].id, startMinute: 8 * 60, endMinute: 14 * 60 }]);

    const nullRow = withDayEnds(
      { ...whole, dayWindows: [{ eventDayId: days[0].id, startMinute: null, endMinute: null }] },
      new Map([[0, 14 * 60]]),
      days,
    );
    expect(nullRow.dayWindows).toEqual([{ eventDayId: days[0].id, startMinute: 8 * 60, endMinute: 14 * 60 }]);

    const oneSided = withDayEnds(
      { ...whole, dayWindows: [{ eventDayId: days[0].id, startMinute: 9 * 60, endMinute: null }] },
      new Map([[0, 14 * 60]]),
      days,
    );
    expect(oneSided.dayWindows).toEqual([{ eventDayId: days[0].id, startMinute: 9 * 60, endMinute: 14 * 60 }]);
  });

  it('stretches only the last segment to 24:00 in the diagnosis', () => {
    const input = withWindows(18 * 60, TWO_WINDOWS);
    baselineFails(input);

    const analysis = adviseScheduleFit(input);
    expect(analysis.diagnosis.fitsBy2400).toBe(true);
    expect(analysis.diagnosis.days[0].windows).toEqual(TWO_WINDOWS);
  });

  it('advises extending the last segment within venue hours via the division allocation', () => {
    const input = withWindows(20 * 60, TWO_WINDOWS);
    baselineFails(input);

    const extend = adviseScheduleFit(input).advice.find((item) => item.kind === 'extend_end');
    expect(extend).toMatchObject({ feasible: true, link: 'division-allocation' });
    expect(extend?.predictedEnd?.minute).toBeLessThanOrEqual(20 * 60);
    expect(extend?.title).toMatch(/結束時間延到 \d{2}:(00|30)/);
  });

  it('advises extending the venue hours when the last segment must go past them', () => {
    const input = withWindows(16 * 60, TWO_WINDOWS);
    baselineFails(input);

    const extend = adviseScheduleFit(input).advice.find((item) => item.kind === 'extend_end');
    expect(extend).toMatchObject({ feasible: true, link: 'resources' });
    expect(extend?.title).toMatch(/^延長場館時間，並把最後一段延到 \d{2}:(00|30)$/);
    expect(extend?.predictedEnd?.minute).toBeGreaterThan(16 * 60);
  });

  it('keeps the whole-day wording and the resources link for a division without custom windows', () => {
    const input = withWindows(11 * 60, []);
    baselineFails(input);

    const extend = adviseScheduleFit(input).advice.find((item) => item.kind === 'extend_end');
    expect(extend).toMatchObject({ feasible: true, link: 'resources' });
    expect(extend?.title).toMatch(/^結束時間延到 \d{2}:(00|30)$/);
  });
});
