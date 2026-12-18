import { describe, expect, it } from 'vitest';

import { generateSingleElimination } from './elimination';
import { generateRoundRobin } from './roundRobin';
import {
  findConflicts,
  fitInWindow,
  isWalkover,
  occupancyMinutes,
  prepareDeadlineSearch,
  scheduleMatches as scheduleMatchesPlain,
  wholeEventDivision,
} from './scheduler';
import type {
  Break,
  CourtSharing,
  DivisionSchedule,
  ExistingOccupancy,
  GeneratedMatch,
  ScheduleConflict,
  ScheduleOptions,
  ScheduleOutcome,
  ScheduledMatch,
  StageConfig,
  StageSchedule,
  Team,
} from './types';
import { MINUTES_PER_DAY } from './types';

const TIMED: StageConfig = {
  format: 'round_robin',
  pointsToWin: 13,
  groupCount: 3,
  time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
};

const ENDS: StageConfig = {
  format: 'round_robin',
  pointsToWin: 13,
  time: { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 },
};

const DAY_START = 540;

/**
 * 這個檔案的每一個既有案例都經過這個包裝：沒有既有場地佔用時，補空檔模式
 * （`courtGaps: true`）的輸出必須與現行模式逐位元相同（plan §4.2 的回歸保證）。
 *
 * 共用場地排法（#44 plan §2.5）：沒給 `courtSharing` 的案例，明確給 `sequential`
 * （不論 `fillIdleCourts`）也必須逐位元相同；只有一個組別時，輪流的兩種設定也一
 * 樣——沒有別的組別可以比輪序，也沒有共用場地可以套整批下限。
 */
function scheduleMatches(
  divisions: DivisionSchedule[],
  options: ScheduleOptions,
  existing?: ExistingOccupancy,
): ScheduleOutcome {
  const plain = scheduleMatchesPlain(divisions, options, existing);

  if (options.courtSharing === undefined) {
    const modes: CourtSharing[] = [
      { mode: 'sequential', fillIdleCourts: true },
      { mode: 'sequential', fillIdleCourts: false },
    ];

    if (divisions.length === 1) {
      modes.push({ mode: 'alternate', fillIdleCourts: true }, { mode: 'alternate', fillIdleCourts: false });
    }

    for (const courtSharing of modes) {
      expect(scheduleMatchesPlain(divisions, { ...options, courtSharing }, existing)).toEqual(plain);
    }
  }

  if ((existing?.courts.length ?? 0) === 0) {
    const gaps = scheduleMatchesPlain(divisions, options, {
      courts: [],
      teams: existing?.teams ?? [],
      courtGaps: true,
    });

    expect(gaps).toEqual(plain);
  }

  return plain;
}

function teams(count: number): Team[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `t${i + 1}`,
    name: `Team ${i + 1}`,
    seed: i + 1,
  }));
}

/**
 * One day of play running to midnight — the shape every pre-multi-day test was
 * written against, so behaviour under it must be unchanged.
 */
function oneDay(courtCount: number, dayStart: number, breaks?: Break[]): ScheduleOptions {
  return { courtCount, days: [{ startMinute: dayStart, endMinute: MINUTES_PER_DAY, breaks }] };
}

/** A one-stage schedule input — the common case. */
function oneStage(matches: GeneratedMatch[], config: StageConfig): StageSchedule[] {
  return [{ stageOrder: 1, config, matches }];
}

/**
 * The division id every single-division test runs under.
 *
 * 取一個名字而不是讓它匿名，是因為 `unplaced` 現在會回報是哪一個組別排不下，而
 * 一個寫死在測試裡的字面值日後會在組別預設值改名時安靜地失效。
 */
const SOLO = 'solo';

/**
 * `scheduleMatches` with the whole event as one division.
 *
 * 加入組別維度之前的每一個測試都是這個形狀：一個組別、全部場地、全部日子。行為
 * 必須和以前一模一樣，所以它們原樣保留，只是多繞過這個包裝。
 */
function schedule(
  stages: StageSchedule[],
  options: ScheduleOptions,
  existing?: ExistingOccupancy,
): ScheduleOutcome {
  return scheduleMatches([wholeEventDivision(stages, options, SOLO)], options, existing);
}

/** `findConflicts` for a schedule that belongs to a single whole-event division. */
function conflictsOf(
  scheduled: ScheduledMatch[],
  matches: GeneratedMatch[],
  options: ScheduleOptions,
  divisions: DivisionSchedule[] = [wholeEventDivision([], options, SOLO)],
): ScheduleConflict[] {
  return findConflicts(scheduled, matches, teamsOf, options, divisions);
}

function teamsOf(m: GeneratedMatch): string[] {
  const out: string[] = [];
  for (const slot of [m.a, m.b]) if (slot.kind === 'team') out.push(slot.teamId);
  return out;
}

function overlaps(x: ScheduledMatch, y: ScheduledMatch): boolean {
  return (
    x.startMinute < y.startMinute + y.durationMinutes &&
    y.startMinute < x.startMinute + x.durationMinutes
  );
}

function q24Match(key: string, teamId: string, round = 1): GeneratedMatch {
  return { key, round, a: { kind: 'team', teamId }, b: { kind: 'team', teamId: `${key}-opponent` } };
}

describe('Q24 team turnaround', () => {
  const stages = [
    { stageOrder: 1, config: TIMED, matches: [q24Match('first', 'shared')] },
    { stageOrder: 2, config: { ...TIMED, time: { mode: 'timed', minutes: 30, bufferMinutes: 0 } } as const,
      matches: [q24Match('second', 'shared')] },
  ];

  it.each([[1, 1], [2, 2]])('gives the team the first stage’s buffer with %i courts', (courtCount, nextCourt) => {
    expect(schedule(stages, oneDay(courtCount, 540)).placed.map(({ court, startMinute }) => [court, startMinute]))
      .toEqual([[1, 540], [nextCourt, 580]]);
  });

  it.each([
    ['zero buffer', { mode: 'timed', minutes: 30, bufferMinutes: 0 }, [], 570],
    ['short break', TIMED.time, [{ startMinute: 570, durationMinutes: 9, label: 'short' }], 580],
    ['long break', TIMED.time, [{ startMinute: 570, durationMinutes: 20, label: 'long' }], 590],
    ['ends estimate', ENDS.time, [], 590],
    ['untimed estimate', { mode: 'open', minutes: 30, bufferMinutes: 10 }, [], 580],
  ] as const)('respects %s', (_label, time, breaks, expected) => {
    const outcome = schedule([{ ...stages[0], config: { ...TIMED, time } }, stages[1]], oneDay(2, 540, [...breaks]));
    expect(outcome.placed.map(({ startMinute }) => startMinute)).toEqual([540, expected]);
  });

  it('carries only the remaining buffer across midnight, ignoring a bye', () => {
    const bye: GeneratedMatch = { ...q24Match('bye', 'shared'), b: { kind: 'bye' } };
    const outcome = schedule([{ ...stages[0], matches: [bye, ...stages[0].matches] }, stages[1]], {
      courtCount: 2, days: [{ startMinute: 1408, endMinute: 1440 }, { startMinute: 0, endMinute: 90 }],
    });
    expect(outcome.placed.map(({ key, startMinute }) => [key, startMinute]))
      .toEqual([['first', 1408], ['second', 1448]]);
  });

  it.each([
    [1440, 4, 1445], [1440, 5, 1445], [8 * 1440, 0, 8 * 1440],
  ])('uses elapsed rest across event-day offset %i and morning opening %i', (offset, opens, expected) => {
    const outcome = schedule(stages, {
      courtCount: 2, dayOffsets: [0, offset],
      days: [{ startMinute: 1405, endMinute: 1440 }, { startMinute: opens, endMinute: 90 }],
    });
    expect(outcome.placed.map(({ dayIndex, startMinute }) => [dayIndex, startMinute]))
      .toEqual([[0, 1405], [1, expected]]);
  });

  it.each([580, 579])('tests both sides of the boundary before a future pin at %i', (pinStart) => {
    const options = oneDay(2, 540);
    const division = wholeEventDivision([], options);
    const outcome = scheduleMatchesPlain([{ ...division, stages: [{
      ...stages[0], stageId: 'first-stage', matches: [q24Match('candidate', 'shared'), q24Match('fixed', 'shared')],
    }] }], options, undefined, [{ stageId: 'first-stage', matchKey: 'fixed', courtNo: 2, startMinute: pinStart }]);
    expect(outcome.placed.find(({ key }) => key === 'candidate')?.startMinute).toBe(pinStart === 580 ? 540 : 619);
  });

  it('observes retained team and court intervals independently when filling gaps', () => {
    const outcome = schedule(oneStage([q24Match('a', 'unrelated'), q24Match('b', 'shared')], TIMED), oneDay(2, 540), {
      courts: [{ court: 1, start: 540, end: 580 }], teams: [{ teamId: 'shared', start: 540, end: 580 }], courtGaps: true,
    });
    expect(outcome.placed.map(({ key, court, startMinute }) => [key, court, startMinute]))
      .toEqual([['a', 2, 540], ['b', 1, 580]]);
  });

  it('waits for both semifinals before the winner slots can use a third court', () => {
    const config: StageConfig = { ...TIMED, format: 'single_elim' };
    const bracket = generateSingleElimination(teams(4), config);
    expect(schedule(oneStage(bracket.matches, config), oneDay(3, 540)).placed.map(({ court, startMinute }) => [court, startMinute]))
      .toEqual([[1, 540], [2, 540], [3, 580]]);
  });

  it.each([
    { kind: 'loser_of', matchKey: 'first' },
    { kind: 'band', sources: ['first', 'other'], seedRank: 1 },
  ] as const)('waits for a $kind feed', (slot) => {
    const matches = [q24Match('first', 'shared'), q24Match('other', 'another'),
      { ...q24Match('next', 'fresh', 2), a: slot }];
    expect(schedule(oneStage(matches, TIMED), oneDay(3, 540)).placed.at(-1)?.startMinute).toBe(580);
  });

  it('waits for the latest possible adv:* source in the prior stage', () => {
    const outcome = schedule([stages[0], { ...stages[1], matches: [q24Match('next', 'adv:1')] }], oneDay(2, 540));
    expect(outcome.placed.map(({ startMinute }) => startMinute)).toEqual([540, 580]);
  });

  it('leaves the default conflict check at play time for a buffer-only interval', () => {
    const outcome = [540, 570].map((startMinute, i): ScheduledMatch => ({
      key: stages[i].matches[0].key, divisionId: SOLO, court: i + 1, startMinute,
      durationMinutes: 30, dayIndex: 0, exactTime: true,
    }));
    expect(conflictsOf(outcome, stages.flatMap(({ matches }) => matches), oneDay(2, 540))).toEqual([]);
  });

  it.each(['team', 'winner_of'] as const)('schedules after two legacy %s pins without moving either', (kind) => {
    const following = (key: string, previous: string, round: number): GeneratedMatch => ({
      ...q24Match(key, 'shared', round),
      a: kind === 'team' ? { kind, teamId: 'shared' } : { kind, matchKey: previous },
    });
    const options = oneDay(3, 540);
    const divisions = [{ ...wholeEventDivision([], options), stages: [{
      ...stages[0], stageId: 'legacy',
      matches: [q24Match('first', 'shared'), following('second', 'first', 2), following('third', 'second', 3)],
    }] }];
    const outcome = scheduleMatchesPlain(divisions, options, undefined, [
      { stageId: 'legacy', matchKey: 'first', courtNo: 1, startMinute: 540 },
      { stageId: 'legacy', matchKey: 'second', courtNo: 2, startMinute: 570 },
    ]);
    expect(outcome.unplaced).toEqual([]);
    expect(outcome.placed.map(({ court, startMinute }) => [court, startMinute])).toEqual([[1, 540], [2, 570], [3, 610]]);
  });

  it.each(['team', 'winner_of'] as const)('keeps deadline search available with two legacy %s pins', (kind) => {
    const options = oneDay(3, 540);
    const shared = wholeEventDivision([], options);
    const source = q24Match('source', 'incoming');
    const first: GeneratedMatch = { ...q24Match('first-pin', 'legacy', 2),
      b: { kind: 'winner_of', matchKey: source.key } };
    const second: GeneratedMatch = { ...q24Match('second-pin', 'legacy', 3),
      a: kind === 'team' ? { kind, teamId: 'legacy' } : { kind, matchKey: first.key } };
    const divisions = [
      { ...shared, divisionId: 'earlier', courtNos: [1], stages: oneStage([q24Match('competing', 'different')], TIMED) },
      { ...shared, divisionId: 'pinned', order: 2, stages: [{
        ...stages[0], stageId: 'legacy', matches: [source, first, second],
      }] },
    ];
    const pins = [
      { stageId: 'legacy', matchKey: first.key, courtNo: 2, startMinute: 600 },
      { stageId: 'legacy', matchKey: second.key, courtNo: 3, startMinute: 630 },
    ];
    const existing: ExistingOccupancy = {
      courts: [2, 3].map((court) => ({ court, start: 540, end: 570 })),
      teams: [{ teamId: 'legacy', start: 570, playEnd: 600, end: 610 }], courtGaps: true,
    };
    const ordinary = scheduleMatchesPlain(divisions, options, existing, pins);
    expect(ordinary.unplaced.map(({ key }) => key)).toEqual(['source']);
    const search = prepareDeadlineSearch(divisions, options, existing, pins, ordinary);
    expect(search?.search(({ placed }) => {
      expect(placed.find(({ key }) => key === source.key)).toMatchObject({ court: 1, startMinute: 540 });
      for (const pin of pins) {
        expect(placed.find(({ key }) => key === pin.matchKey)).toMatchObject({ court: pin.courtNo, startMinute: pin.startMinute });
      }
      return true;
    })).toBe('found');
  });
});

describe('occupancyMinutes', () => {
  it('adds the buffer to a timed match', () => {
    expect(occupancyMinutes({ mode: 'timed', minutes: 30, bufferMinutes: 10 })).toBe(40);
  });

  it('estimates an ends-based match from the ends limit', () => {
    expect(
      occupancyMinutes({ mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 }),
    ).toBe(50);
  });

  it('uses the planning estimate for an open match', () => {
    expect(occupancyMinutes({ mode: 'open', minutes: 45, bufferMinutes: 10 })).toBe(55);
  });
});

describe('scheduleMatches', () => {
  const field = teams(12);
  const bracket = generateRoundRobin(field, TIMED);
  const options: ScheduleOptions = oneDay(3, DAY_START);

  it('schedules every match exactly once with play time excluding the buffer', () => {
    const scheduled = schedule(oneStage(bracket.matches, TIMED), options).placed;

    expect(scheduled).toHaveLength(bracket.matches.length);
    expect(new Set(scheduled.map((s) => s.key)).size).toBe(bracket.matches.length);
    for (const s of scheduled) {
      expect(s.durationMinutes).toBe(30);
      expect(s.exactTime).toBe(true);
      expect(s.court).toBeGreaterThanOrEqual(1);
      expect(s.court).toBeLessThanOrEqual(3);
      expect(s.startMinute).toBeGreaterThanOrEqual(DAY_START);
    }
  });

  it('marks estimated times as inexact for non-timed stages', () => {
    const scheduled = schedule(oneStage(bracket.matches, ENDS), options).placed;
    expect(scheduled.every((s) => s.exactTime === false)).toBe(true);
    expect(scheduled.every((s) => s.durationMinutes === 40)).toBe(true);
  });

  it('never double books a team or a court', () => {
    const scheduled = schedule(oneStage(bracket.matches, TIMED), options).placed;
    const byKey = new Map(bracket.matches.map((m) => [m.key, m]));

    for (let i = 0; i < scheduled.length; i += 1) {
      for (let j = i + 1; j < scheduled.length; j += 1) {
        if (!overlaps(scheduled[i], scheduled[j])) continue;

        expect(scheduled[i].court).not.toBe(scheduled[j].court);

        const a = teamsOf(byKey.get(scheduled[i].key) as GeneratedMatch);
        const b = teamsOf(byKey.get(scheduled[j].key) as GeneratedMatch);
        expect(a.filter((t) => b.includes(t))).toEqual([]);
      }
    }
  });

  it('holds a round back until every match of the previous round has finished', () => {
    const scheduled = schedule(oneStage(bracket.matches, TIMED), options).placed;
    const roundByKey = new Map(bracket.matches.map((m) => [m.key, m.round]));

    const endOfRound = new Map<number, number>();
    const startOfRound = new Map<number, number>();
    for (const s of scheduled) {
      const round = roundByKey.get(s.key) as number;
      const end = s.startMinute + s.durationMinutes;
      endOfRound.set(round, Math.max(endOfRound.get(round) ?? 0, end));
      startOfRound.set(round, Math.min(startOfRound.get(round) ?? Infinity, s.startMinute));
    }

    for (let round = 2; round <= bracket.totalRounds; round += 1) {
      expect(startOfRound.get(round)).toBeGreaterThanOrEqual(endOfRound.get(round - 1) as number);
    }
  });

  it('spreads matches evenly across the courts', () => {
    const scheduled = schedule(oneStage(bracket.matches, TIMED), options).placed;
    const counts = [1, 2, 3].map((court) => scheduled.filter((s) => s.court === court).length);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(bracket.matches.length);
  });

  it('pushes matches past a break rather than running through it', () => {
    // The break moved from 180 to 720 with no change of meaning: it used to be
    // "180 minutes after the 09:00 start", and it is now the same wall clock
    // written as minutes from midnight, 12:00 = 720. The absolute minutes this
    // test actually asserts on are therefore identical — 720 and 780, exactly
    // what `DAY_START + 180` and `+ 60` came to before.
    const withBreak = oneDay(3, DAY_START, [
      { startMinute: 12 * 60, durationMinutes: 60, label: 'lunch' },
    ]);
    const breakStart = 12 * 60;
    const breakEnd = breakStart + 60;

    const scheduled = schedule(oneStage(bracket.matches, TIMED), withBreak).placed;

    for (const s of scheduled) {
      const end = s.startMinute + s.durationMinutes;
      expect(
        s.startMinute >= breakEnd || end <= breakStart,
        `${s.key} runs from ${s.startMinute} to ${end}, across the break`,
      ).toBe(true);
    }
    // The break is long enough that something had to move.
    expect(scheduled.some((s) => s.startMinute >= breakEnd)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Regression: chained stages must not be interleaved (defect 1)
// ---------------------------------------------------------------------------

describe('scheduleMatches across chained stages', () => {
  const QUALIFYING: StageConfig = {
    format: 'round_robin',
    pointsToWin: 11,
    groupCount: 2,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
    advanceCount: 4,
  };

  const FINALS: StageConfig = {
    format: 'single_elim',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
    advanceCount: null,
  };

  const field = teams(8);
  const qualifying = generateRoundRobin(field, QUALIFYING);
  // The top 4 carry into the knockout. Who exactly they are is decided at run
  // time; for scheduling only the size of the field matters.
  const finals = generateSingleElimination(field.slice(0, 4), FINALS);

  const stages: StageSchedule[] = [
    { stageOrder: 1, config: QUALIFYING, matches: qualifying.matches },
    { stageOrder: 2, config: FINALS, matches: finals.matches },
  ];

  // Six courts is the case that used to break: with enough courts the finals
  // fitted alongside qualifying round 1 and were booked at the same minute.
  const options: ScheduleOptions = oneDay(6, DAY_START);

  it('produces a schedule its own conflict checker accepts', () => {
    const scheduled = schedule(stages, options).placed;
    const all = stages.flatMap((s) => s.matches);
    expect(conflictsOf(scheduled, all, options)).toEqual([]);
  });

  it('starts no final until every qualifying match has finished', () => {
    const scheduled = schedule(stages, options).placed;
    const byKey = new Map(scheduled.map((s) => [s.key, s]));

    const qualifyingEnd = Math.max(
      ...qualifying.matches.map((m) => {
        const s = byKey.get(m.key) as ScheduledMatch;
        return s.startMinute + s.durationMinutes;
      }),
    );
    const finalsStart = Math.min(
      ...finals.matches.map((m) => (byKey.get(m.key) as ScheduledMatch).startMinute),
    );

    expect(finalsStart).toBeGreaterThanOrEqual(qualifyingEnd);
    // The exact reproduction: these two used to share minute 540.
    expect(byKey.get('rr:g1:r1:m1')?.startMinute).toBe(DAY_START);
    expect(byKey.get('se:r1:m1')?.startMinute).toBeGreaterThan(DAY_START);
  });

  it('holds the stage barrier at four courts too, where the bug happened to hide', () => {
    const scheduled = schedule(stages, oneDay(4, DAY_START)).placed;
    const all = stages.flatMap((s) => s.matches);
    expect(
      conflictsOf(scheduled, all, oneDay(4, DAY_START)),
    ).toEqual([]);
  });

  it('runs stages in stageOrder regardless of the order they are passed in', () => {
    const forwards = schedule(stages, options).placed;
    const backwards = schedule([stages[1], stages[0]], options).placed;
    const sortByKey = (list: ScheduledMatch[]) =>
      [...list].sort((x, y) => (x.key < y.key ? -1 : 1));
    expect(sortByKey(backwards)).toEqual(sortByKey(forwards));
  });

  it('pushes a match rather than booking a team that is still playing', () => {
    // One court, so the round barrier cannot do the work: both matches of the
    // pair share team t1 and must be separated in time.
    const shared: GeneratedMatch[] = [
      { key: 'x:r1:m1', round: 1, a: { kind: 'team', teamId: 't1' }, b: { kind: 'team', teamId: 't2' } },
      { key: 'x:r1:m2', round: 1, a: { kind: 'team', teamId: 't1' }, b: { kind: 'team', teamId: 't3' } },
    ];
    const wide: ScheduleOptions = oneDay(6, DAY_START);
    const scheduled = schedule(oneStage(shared, TIMED), wide).placed;

    expect(scheduled).toHaveLength(2);
    expect(overlaps(scheduled[0], scheduled[1])).toBe(false);
    expect(conflictsOf(scheduled, shared, wide)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Regression: byes are walkovers, not play (defect 3)
// ---------------------------------------------------------------------------

describe('scheduleMatches and byes', () => {
  const SE: StageConfig = {
    format: 'single_elim',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
  };

  const bracket = generateSingleElimination(teams(6), SE);
  const options: ScheduleOptions = oneDay(2, DAY_START);

  it('gives a bye match no court and no time', () => {
    const scheduled = schedule(oneStage(bracket.matches, SE), options).placed;
    const walkovers = bracket.matches.filter(isWalkover);

    expect(walkovers.length).toBeGreaterThan(0);
    for (const w of walkovers) {
      expect(scheduled.find((s) => s.key === w.key)).toBeUndefined();
    }
    expect(scheduled).toHaveLength(bracket.matches.length - walkovers.length);
  });

  it('lets round 2 start as soon as the played round-1 matches finish', () => {
    const scheduled = schedule(oneStage(bracket.matches, SE), options).placed;
    const roundByKey = new Map(bracket.matches.map((m) => [m.key, m.round]));
    const round2 = scheduled.filter((s) => roundByKey.get(s.key) === 2);

    // Two real round-1 matches take both courts 540-570, and the courts come
    // back after the 10-minute changeover at 580. Round 2 starts there. Before
    // the fix the two walkovers occupied the courts for a further 40 minutes
    // and round 2 could not start until 610.
    expect(Math.min(...round2.map((s) => s.startMinute))).toBe(580);
    expect(Math.max(...scheduled.map((s) => s.startMinute + s.durationMinutes))).toBe(650);
  });

  it('schedules every placement match after each of its source matches', () => {
    const placementConfig: StageConfig = { ...SE, placementScope: 8 };
    const placementBracket = generateSingleElimination(teams(8), placementConfig);
    const scheduled = schedule(
      oneStage(placementBracket.matches, placementConfig),
      oneDay(3, DAY_START),
    ).placed;
    const scheduledByKey = new Map(scheduled.map((match) => [match.key, match]));
    const placementMatches = placementBracket.matches.filter((match) =>
      match.key.startsWith('pl:'),
    );

    expect(placementMatches.map((match) => match.key).sort()).toEqual([
      'pl:p3-4',
      'pl:p5-6',
      'pl:p5-8:s1',
      'pl:p5-8:s2',
      'pl:p7-8',
    ]);

    for (const match of placementMatches) {
      const scheduledMatch = scheduledByKey.get(match.key);
      expect(scheduledMatch, `${match.key} should be scheduled`).toBeDefined();

      for (const slot of [match.a, match.b]) {
        if (slot.kind !== 'winner_of' && slot.kind !== 'loser_of') continue;
        const source = scheduledByKey.get(slot.matchKey);
        expect(source, `${slot.matchKey} should be scheduled`).toBeDefined();
        expect(scheduledMatch?.startMinute).toBeGreaterThanOrEqual(
          (source?.startMinute ?? 0) + (source?.durationMinutes ?? 0),
        );
      }
    }
  });
});

describe('findConflicts', () => {
  const field = teams(4);
  const bracket = generateRoundRobin(field, { ...TIMED, groupCount: 1 });
  const options: ScheduleOptions = oneDay(2, DAY_START);

  it('reports nothing for a schedule the engine produced', () => {
    const scheduled = schedule(oneStage(bracket.matches, TIMED), options).placed;
    expect(conflictsOf(scheduled, bracket.matches, options)).toEqual([]);
  });

  it('detects a hand-edited court double booking', () => {
    const scheduled = schedule(oneStage(bracket.matches, TIMED), options).placed;
    const edited = scheduled.map((s, i) =>
      i === 1 ? { ...s, court: scheduled[0].court, startMinute: scheduled[0].startMinute } : s,
    );

    const conflicts = conflictsOf(edited, bracket.matches, options);
    const courtConflicts = conflicts.filter((c) => c.kind === 'court_double_booked');
    expect(courtConflicts).toHaveLength(1);
    expect(courtConflicts[0].matchKeys.sort()).toEqual(
      [scheduled[0].key, scheduled[1].key].sort(),
    );
    expect(courtConflicts[0].message).toContain('court');
  });

  it('detects a hand-edited team double booking', () => {
    const scheduled = schedule(oneStage(bracket.matches, TIMED), options).placed;
    const byKey = new Map(bracket.matches.map((m) => [m.key, m]));

    // Drag a later match of the same team back onto the opening slot.
    const first = scheduled[0];
    const firstTeams = teamsOf(byKey.get(first.key) as GeneratedMatch);
    const clash = scheduled.find(
      (s) =>
        s.key !== first.key &&
        teamsOf(byKey.get(s.key) as GeneratedMatch).some((t) => firstTeams.includes(t)),
    ) as ScheduledMatch;

    // Only these two are on the sheet, so the clash is unambiguous.
    const edited: ScheduledMatch[] = [
      first,
      { ...clash, startMinute: first.startMinute, court: first.court + 1 },
    ];

    const conflicts = conflictsOf(edited, bracket.matches, options);
    const teamConflicts = conflicts.filter((c) => c.kind === 'team_double_booked');
    expect(teamConflicts).toHaveLength(1);
    expect(teamConflicts[0].matchKeys.sort()).toEqual([first.key, clash.key].sort());
  });

  it('detects a match dragged into a break', () => {
    // Same rewrite as above: 180-past-09:00 and 12:00 are the same minute, 720.
    const withBreak = oneDay(2, DAY_START, [
      { startMinute: 12 * 60, durationMinutes: 60, label: 'lunch' },
    ]);
    const scheduled = schedule(oneStage(bracket.matches, TIMED), withBreak).placed;
    const edited = scheduled.map((s, i) =>
      i === 0 ? { ...s, startMinute: DAY_START + 200 } : s,
    );

    const conflicts = conflictsOf(edited, bracket.matches, withBreak);
    const breakConflicts = conflicts.filter((c) => c.kind === 'inside_break');
    expect(breakConflicts).toHaveLength(1);
    expect(breakConflicts[0].matchKeys).toEqual([scheduled[0].key]);
    expect(breakConflicts[0].message).toContain('lunch');
  });
});

// ---------------------------------------------------------------------------
// Windows: breaks, day ends and the days that are not there
// ---------------------------------------------------------------------------

describe('fitInWindow', () => {
  // 09:00 – 12:00 and 13:00 – 17:00: one day with an hour of lunch cut out.
  const MORNING = { start: 540, end: 720 };
  const AFTERNOON = { start: 780, end: 1020 };
  const DAY = [MORNING, AFTERNOON];

  it('fits a match that ends exactly on the window edge', () => {
    // 540 + 180 = 720, and the window is half-open, so the last minute of play
    // is 719 and the match is inside it. Refusing this would cost every day its
    // last match for a minute nobody plays.
    expect(fitInWindow(540, 180, DAY)).toBe(540);
  });

  it('pushes a match that would straddle a break to the far side of it', () => {
    // From 660 the match would run 660 – 780, straight through lunch. The
    // morning cannot hold it, so the afternoon does, from its own start: 780.
    expect(fitInWindow(660, 120, DAY)).toBe(780);
  });

  it('rolls a match that would straddle the day end into the next day', () => {
    // Day 1 opens at 09:00 the next morning, which on the absolute scale is
    // 1440 + 540 = 1980. Nothing exists between 17:00 and then, so a match that
    // cannot finish by 1020 starts at 1980 — the same rule as the break above,
    // applied to a gap that happens to be fourteen hours long.
    const twoDays = [...DAY, { start: 1980, end: 2160 }];

    expect(fitInWindow(1000, 45, twoDays)).toBe(1980);
  });

  it('returns null when no window is long enough to hold the match', () => {
    // The windows are 180 and 240 minutes; a 300-minute match fits in neither,
    // and no amount of waiting changes that.
    expect(fitInWindow(0, 300, DAY)).toBeNull();
  });

  it('never starts a match earlier than the caller asked for', () => {
    expect(fitInWindow(0, 30, DAY)).toBe(540);
    expect(fitInWindow(900, 30, DAY)).toBe(900);
  });
});

describe('scheduleMatches over bounded days', () => {
  /** Four matches in one round, no team shared, so only time constrains them. */
  const FOUR: GeneratedMatch[] = Array.from({ length: 4 }, (_unused, i) => ({
    key: `x:r1:m${i + 1}`,
    round: 1,
    a: { kind: 'team', teamId: `t${i * 2 + 1}` },
    b: { kind: 'team', teamId: `t${i * 2 + 2}` },
  }));

  /** 45 minutes of play and a 10-minute changeover. */
  const SHORT: StageConfig = {
    format: 'round_robin',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
  };

  /** Two identical days, 09:00 – 11:00. Day 1 opens at 1440 + 540 = 1980. */
  function twoShortDays(courtCount: number): ScheduleOptions {
    const day = { startMinute: 540, endMinute: 660 };

    return { courtCount, days: [day, { ...day }] };
  }

  it('rolls a match that cannot finish today over to the next day', () => {
    const outcome = schedule(oneStage(FOUR, SHORT), twoShortDays(1));

    expect(outcome.unplaced).toEqual([]);

    // Derived by hand. One court, so the matches queue:
    //   m1 09:00 – 09:45, court free again at 09:55  (540 → 585, free 595)
    //   m2 09:55 – 10:40, court free again at 10:50  (595 → 640, free 650)
    //   m3 would be 10:50 – 11:35, past the 11:00 close, so it rolls to the
    //      next day's opening minute, 1440 + 540 = 1980, free again at 2035
    //   m4 2035 – 2080, which is inside day 1's window [1980, 2100)
    expect(outcome.placed.map((s) => s.startMinute)).toEqual([540, 595, 1980, 2035]);
    expect(outcome.placed.map((s) => s.dayIndex)).toEqual([0, 0, 1, 1]);
  });

  it('reports day_full for the matches that ran out of days', () => {
    const oneShortDay: ScheduleOptions = {
      courtCount: 1,
      days: [{ startMinute: 540, endMinute: 660 }],
    };

    const outcome = schedule(oneStage(FOUR, SHORT), oneShortDay);

    // The same arithmetic as above with the second day taken away: two matches
    // fit before 11:00 and the other two have nowhere left to go. They *would*
    // fit in a 120-minute window, so this is day_full, not no_window.
    expect(outcome.placed.map((s) => s.startMinute)).toEqual([540, 595]);
    expect(outcome.unplaced).toEqual([
      { key: 'x:r1:m3', divisionId: SOLO, reason: 'day_full' },
      { key: 'x:r1:m4', divisionId: SOLO, reason: 'day_full' },
    ]);
  });

  it('reports no_window for a match longer than any window', () => {
    const long: StageConfig = {
      format: 'round_robin',
      pointsToWin: 13,
      time: { mode: 'timed', minutes: 180, bufferMinutes: 10 },
    };

    // Every window is 120 minutes and every match needs 180 minutes of play.
    // No day this tournament could add would help — which is what no_window
    // says and day_full does not.
    const outcome = schedule(oneStage(FOUR, long), twoShortDays(2));

    expect(outcome.placed).toEqual([]);
    expect(outcome.unplaced).toEqual([
      { key: 'x:r1:m1', divisionId: SOLO, reason: 'no_window' },
      { key: 'x:r1:m2', divisionId: SOLO, reason: 'no_window' },
      { key: 'x:r1:m3', divisionId: SOLO, reason: 'no_window' },
      { key: 'x:r1:m4', divisionId: SOLO, reason: 'no_window' },
    ]);
  });

  it('places no match across a window boundary', () => {
    // Two short days: play from 09:00, close at 12:30, and lunch at 12:00 that
    // outlasts the close. Each day therefore yields exactly one window —
    //   day 0: [540, 720)
    //   day 1: [1980, 2160)   — exactly 1440 later
    // — which is deliberately too little for one day to hold the whole stage,
    // so the schedule has to cross both a break and a day end to complete.
    const lunch = [{ startMinute: 12 * 60, durationMinutes: 60, label: 'lunch' }];
    const day = { startMinute: 540, endMinute: 12 * 60 + 30, breaks: lunch };
    const twoDays: ScheduleOptions = { courtCount: 3, days: [day, { ...day }] };

    const windows = [
      { start: 540, end: 720, dayIndex: 0 },
      { start: 1980, end: 2160, dayIndex: 1 },
    ];

    const bracket = generateRoundRobin(teams(12), TIMED);
    const outcome = schedule(oneStage(bracket.matches, TIMED), twoDays);

    expect(outcome.unplaced).toEqual([]);
    expect(outcome.placed).toHaveLength(bracket.matches.length);
    // The point of the fixture: it really did have to use the second day.
    expect(outcome.placed.some((s) => s.dayIndex === 1)).toBe(true);

    for (const s of outcome.placed) {
      const end = s.startMinute + s.durationMinutes;
      const home = windows.find((w) => w.start <= s.startMinute && end <= w.end);

      expect(home, `${s.key} runs ${s.startMinute} – ${end}, inside no window`).toBeDefined();
      expect(home?.dayIndex).toBe(s.dayIndex);
    }
  });

  it('re-fits into the windows after a push past a busy team', () => {
    // The two constraints interact, and a push that is not re-fitted lands
    // inside the break. Six courts, so the court is never what binds.
    const shared: GeneratedMatch[] = [
      { key: 'x:r1:m1', round: 1, a: { kind: 'team', teamId: 't1' }, b: { kind: 'team', teamId: 't2' } },
      { key: 'x:r1:m2', round: 1, a: { kind: 'team', teamId: 't1' }, b: { kind: 'team', teamId: 't3' } },
    ];

    const options: ScheduleOptions = {
      courtCount: 6,
      days: [
        {
          startMinute: 540,
          endMinute: 17 * 60,
          breaks: [{ startMinute: 600, durationMinutes: 60, label: 'break' }],
        },
      ],
    };

    const outcome = schedule(oneStage(shared, SHORT), options);

    // Derived by hand. Windows are [540, 600) and [660, 1020).
    //   m1 takes a free court at 540 and plays to 585.
    //   m2 would also start at 540, but t1 is busy until 585, so it is pushed
    //      there — and 585 – 630 runs straight through the 600 break. Re-fitting
    //      that push moves it to the next window, 660. Without the re-fit it
    //      would sit at 585, inside the break.
    expect(outcome.unplaced).toEqual([]);
    expect(outcome.placed.map((s) => s.startMinute)).toEqual([540, 660]);
  });

  it('treats a day swallowed by its own break as no day at all', () => {
    // The break covers the whole of day 0, so day 0 contributes no window and
    // the match lands on day 1 — the same code path as a day that is not there.
    const swallowed: ScheduleOptions = {
      courtCount: 1,
      days: [
        {
          startMinute: 540,
          endMinute: 660,
          breaks: [{ startMinute: 540, durationMinutes: 120 }],
        },
        { startMinute: 540, endMinute: 660 },
      ],
    };

    const outcome = schedule(oneStage(FOUR.slice(0, 1), SHORT), swallowed);

    expect(outcome.unplaced).toEqual([]);
    expect(outcome.placed[0].startMinute).toBe(1980);
    expect(outcome.placed[0].dayIndex).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Divisions: a shared court pool, separate stage chains
// ---------------------------------------------------------------------------

describe('scheduleMatches across divisions', () => {
  function division(
    divisionId: string,
    order: number,
    courtNos: number[],
    dayIndexes: number[],
    stages: StageSchedule[],
  ): DivisionSchedule {
    return { divisionId, order, courtNos, dayIndexes, stages };
  }

  /**
   * `count` matches of one round, every team distinct.
   *
   * 隊伍全部不重複，所以綁住排程的只有場地與時間——這正是要測的東西。key 帶前綴，
   * 因為 `findConflicts` 用 key 查對戰，兩個組別的 key 撞在一起會讓它把 A 組的
   * 比賽當成 B 組的。
   */
  function pairs(prefix: string, count: number, round = 1): GeneratedMatch[] {
    return Array.from({ length: count }, (_unused, i) => ({
      key: `${prefix}:r${round}:m${i + 1}`,
      round,
      a: { kind: 'team', teamId: `${prefix}${round}_${i * 2 + 1}` },
      b: { kind: 'team', teamId: `${prefix}${round}_${i * 2 + 2}` },
    }));
  }

  const wholeDay = (courtCount: number): ScheduleOptions => oneDay(courtCount, DAY_START);

  it('runs two divisions on disjoint courts genuinely in parallel', () => {
    const options = wholeDay(4);
    const divisions = [
      division('a', 1, [1, 2], [0], oneStage(pairs('a', 2), TIMED)),
      division('b', 2, [3, 4], [0], oneStage(pairs('b', 2), TIMED)),
    ];

    const outcome = scheduleMatches(divisions, options);

    expect(outcome.unplaced).toEqual([]);

    // 四面場地都是空的、兩個組別互不重疊，所以四場一起在開賽第一分鐘開打。這是
    // 「真的平行」的定義：不是排得比較早，是同一分鐘。
    expect(outcome.placed.map((s) => s.startMinute)).toEqual([540, 540, 540, 540]);
    expect(outcome.placed.map((s) => s.court).sort()).toEqual([1, 2, 3, 4]);
    expect(outcome.placed.filter((s) => s.divisionId === 'a')).toHaveLength(2);
    expect(outcome.placed.filter((s) => s.divisionId === 'b')).toHaveLength(2);
  });

  it('never lets two divisions sharing a court pool collide', () => {
    const options = wholeDay(2);
    const stagesA = oneStage(pairs('a', 6), TIMED);
    const stagesB = oneStage(pairs('b', 6), TIMED);
    const divisions = [
      division('a', 1, [1, 2], [0], stagesA),
      division('b', 2, [1, 2], [0], stagesB),
    ];

    const outcome = scheduleMatches(divisions, options);
    const all = [...stagesA[0].matches, ...stagesB[0].matches];

    expect(outcome.unplaced).toEqual([]);
    expect(outcome.placed).toHaveLength(12);
    // 由排程器自己的衝突檢查來判。`court_double_booked` 本來就不看階段也不看組
    // 別，所以「跨組別搶場地」不需要新程式碼就會被抓到——這裡確認的正是這件事。
    expect(conflictsOf(outcome.placed, all, options, divisions)).toEqual([]);
  });

  it('holds the stage barrier inside a division and not across divisions', () => {
    const options = wholeDay(2);

    // A 組：一面場地，第一階段 3 場、第二階段 1 場。B 組：另一面場地，4 場。
    const first = pairs('a', 3);
    const second: StageSchedule[] = [
      { stageOrder: 1, config: TIMED, matches: first },
      {
        stageOrder: 2,
        config: TIMED,
        matches: [
          {
            key: 'a:s2:m1',
            round: 1,
            a: { kind: 'team', teamId: 'a1_1' },
            b: { kind: 'team', teamId: 'a1_3' },
          },
        ],
      },
    ];
    const stagesB = oneStage(pairs('b', 4), TIMED);

    const divisions = [
      division('a', 1, [1], [0], second),
      division('b', 2, [2], [0], stagesB),
    ];

    const outcome = scheduleMatches(divisions, options);
    const byKey = new Map(outcome.placed.map((s) => [s.key, s]));

    expect(outcome.unplaced).toEqual([]);

    // Derived by hand. A 組只有 1 號場，所以三場排隊：540–570、580–610、620–650，
    // 階段障礙 = 650，決賽從場地空出來的 660 開始。
    const firstEnd = Math.max(
      ...first.map((m) => {
        const s = byKey.get(m.key) as ScheduledMatch;
        return s.startMinute + s.durationMinutes;
      }),
    );
    const finalStart = (byKey.get('a:s2:m1') as ScheduledMatch).startMinute;

    expect(firstEnd).toBe(650);
    expect(finalStart).toBe(660);
    expect(finalStart).toBeGreaterThanOrEqual(firstEnd);

    // 而 B 組的第 4 場也在 660 開打。跨組別**不該**有階段障礙：B 組的預賽在 A 組
    // 的決賽期間進行是正常賽程，不是衝突。把障礙做成全域的，會讓多組別賽事的總
    // 長度變成各組別長度的總和。
    const clash = byKey.get('b:r1:m4') as ScheduledMatch;

    expect(clash.startMinute).toBe(660);
    expect(overlaps(clash, byKey.get('a:s2:m1') as ScheduledMatch)).toBe(true);
  });

  it('breaks a tie on start time by giving the court that has done least', () => {
    // 場地排序鍵是 `(start, freeAt, court)`。中間那個欄位是「最閒的場地優先」，
    // 也就是舊版唯一的規則；把它拿掉、只留 `(start, court)`，所有比賽會往編號小
    // 的場地擠。要看見這件事必須讓三面場地的**開賽時間打平而忙碌程度不同**，而
    // 休息時間正好會製造這種局面：三面場地在午休前都塞不下一場，於是全部要等到
    // 午休結束的同一分鐘。
    const options: ScheduleOptions = {
      courtCount: 3,
      days: [
        {
          startMinute: 540,
          endMinute: 1440,
          breaks: [{ startMinute: 600, durationMinutes: 180, label: 'lunch' }],
        },
      ],
    };
    const LONG: StageConfig = {
      format: 'round_robin',
      pointsToWin: 13,
      time: { mode: 'timed', minutes: 70, bufferMinutes: 10 },
    };

    // 1 號場最忙（用到 590），2 號場次之（570），3 號場整個早上沒開張（540）。
    const existing: ExistingOccupancy = {
      courts: [
        { court: 1, start: 540, end: 590 },
        { court: 2, start: 540, end: 570 },
      ],
      teams: [],
    };

    const divisions = [division('a', 1, [1, 2, 3], [0], oneStage(pairs('a', 3), LONG))];
    const outcome = scheduleMatches(divisions, options, existing);

    // Derived by hand. 時段是 [540, 600) 和 [780, 1440)，每場要 70 分鐘的比賽時
    // 間，所以三面場地誰都塞不進午休前——540、570、590 起算分別要打到 610、640、
    // 660，全部越過 600 的午休界線。
    // 三面場地因此一律從 780 開始，時間完全打平，於是由忙碌程度決定：先 3 號場
    // （540），再 2 號場（570），最後 1 號場（590）。
    //
    // 只用 `(start, court)` 的話，這裡會變成 1、2、3 號場——把球優先丟給今天已經
    // 打最多的那一面。
    expect(outcome.unplaced).toEqual([]);
    expect(outcome.placed.map((s) => s.startMinute)).toEqual([780, 780, 780]);
    expect(outcome.placed.map((s) => s.court)).toEqual([3, 2, 1]);
  });

  it('does not make one division’s stage barrier wait for another’s', () => {
    const options = wholeDay(2);

    // A 組一場超長的比賽（09:00–14:00）獨佔 1 號場。
    const MARATHON: StageConfig = {
      format: 'round_robin',
      pointsToWin: 13,
      time: { mode: 'timed', minutes: 300, bufferMinutes: 10 },
    };
    // B 組在 2 號場跑兩個階段，每場 30 分鐘。
    const stagesB: StageSchedule[] = [
      { stageOrder: 1, config: TIMED, matches: pairs('b', 1) },
      { stageOrder: 2, config: TIMED, matches: pairs('bf', 1) },
    ];

    const divisions = [
      division('a', 1, [1], [0], oneStage(pairs('a', 1), MARATHON)),
      division('b', 2, [2], [0], stagesB),
    ];

    const outcome = scheduleMatches(divisions, options);
    const byKey = new Map(outcome.placed.map((s) => [s.key, s]));

    // Derived by hand. A 組 540–840；B 組第一階段 540–570，2 號場換場後 580 空出
    // 來，第二階段的障礙是 B 組自己的 570，所以 580 就能開打。
    //
    // 階段障礙若是全域的，B 組的第二階段會被 A 組那場馬拉松的 840 擋住——B 組明
    // 明有自己的場地、自己的名單，卻要等一個跟它毫無關係的組別打完。多組別賽事
    // 的總長度會因此變成各組別的總和，這正是這條線必須畫在組別內部的原因。
    expect(outcome.unplaced).toEqual([]);
    expect((byKey.get('a:r1:m1') as ScheduledMatch).startMinute).toBe(540);
    expect((byKey.get('b:r1:m1') as ScheduledMatch).startMinute).toBe(540);
    expect((byKey.get('bf:r1:m1') as ScheduledMatch).startMinute).toBe(580);
    // B 組的第二階段確實在 A 組還在打的時候進行。
    expect(overlaps(byKey.get('bf:r1:m1') as ScheduledMatch, byKey.get('a:r1:m1') as ScheduledMatch)).toBe(
      true,
    );
  });

  it('lets a division take the courts another division’s barrier leaves idle', () => {
    const options = wholeDay(2);

    // A 組每一輪只有一場，所以它的輪次障礙會讓兩面場地輪流空著；B 組要能把那些
    // 空檔撿走。
    const stagesA: StageSchedule[] = [
      {
        stageOrder: 1,
        config: TIMED,
        matches: [...pairs('a', 1, 1), ...pairs('a', 1, 2), ...pairs('a', 1, 3)],
      },
    ];
    const divisions = [
      division('a', 1, [1, 2], [0], stagesA),
      division('b', 2, [1, 2], [0], oneStage(pairs('b', 4), TIMED)),
    ];

    const outcome = scheduleMatches(divisions, options);
    const startsOf = (id: string) =>
      outcome.placed.filter((s) => s.divisionId === id).map((s) => s.startMinute);

    // Derived by hand。選擇是全域的：每一步問的是「現在所有組別的隊首裡哪一場能
    // 最早開打」，而不是「先把 A 組排完」。
    //   540 A 拿 1 號場（時間平手，order 小的先）；B 拿 2 號場。
    //   A 的第 2 輪要等第 1 輪打完（570），1 號場換場後 580 才空，所以 A 排 580；
    //   B 的第 2 場在 2 號場 580 也剛好空出來——兩者平手，A 先，B 隨即跟上。
    //   第 3 輪同理落在 620，B 的第 4 場只好等到 660。
    expect(outcome.unplaced).toEqual([]);
    expect(startsOf('a')).toEqual([540, 580, 620]);
    expect(startsOf('b')).toEqual([540, 580, 620, 660]);

    // 關鍵的一項：B 組在開賽第一分鐘就上場了。一個組別一個組別地排，B 組要等 A
    // 組整條佇列跑完才開始，那些被輪次障礙空出來的場地會白白閒置。
    expect(Math.min(...startsOf('b'))).toBe(540);
  });

  it('does not make one division’s round barrier wait for another’s', () => {
    const options = wholeDay(2);

    // A 組在 1 號場跑兩輪的短賽；B 組在 2 號場打一場橫跨整個下午的長賽。
    const MARATHON: StageConfig = {
      format: 'round_robin',
      pointsToWin: 13,
      time: { mode: 'timed', minutes: 300, bufferMinutes: 10 },
    };
    const stagesA: StageSchedule[] = [
      { stageOrder: 1, config: TIMED, matches: [...pairs('a', 2, 1), ...pairs('a', 1, 2)] },
    ];
    const divisions = [
      division('a', 1, [1], [0], stagesA),
      division('b', 2, [2], [0], oneStage(pairs('b', 1), MARATHON)),
    ];

    const outcome = scheduleMatches(divisions, options);
    const byKey = new Map(outcome.placed.map((s) => [s.key, s]));

    // Derived by hand。A 組在 1 號場排隊：540–570、580–610，第 1 輪最晚結束在
    // 610，所以第 2 輪從場地換場後的 620 開始。B 組的 540–840 完全不參與這個計
    // 算——輪次障礙問的是「這個組別的上一輪打完了沒有」，別組打多久都與它無關。
    //
    // 障礙若是全域的，A 組的第 2 輪會被 B 組那場長賽推到 840，而 A 組的場地整整
    // 空等三個半小時。
    expect(outcome.unplaced).toEqual([]);
    expect((byKey.get('a:r1:m1') as ScheduledMatch).startMinute).toBe(540);
    expect((byKey.get('a:r1:m2') as ScheduledMatch).startMinute).toBe(580);
    expect((byKey.get('a:r2:m1') as ScheduledMatch).startMinute).toBe(620);
    expect((byKey.get('b:r1:m1') as ScheduledMatch).startMinute).toBe(540);
    expect(
      overlaps(byKey.get('a:r2:m1') as ScheduledMatch, byKey.get('b:r1:m1') as ScheduledMatch),
    ).toBe(true);
  });

  it('produces byte-identical output however the divisions are ordered', () => {
    const options = wholeDay(3);
    const build = (): DivisionSchedule[] => [
      division('a', 1, [1, 2], [0], oneStage(pairs('a', 5), TIMED)),
      division('b', 2, [2, 3], [0], oneStage(pairs('b', 5), TIMED)),
      division('c', 3, [1, 3], [0], oneStage(pairs('c', 5), TIMED)),
    ];

    const [a, b, c] = build();
    const forwards = scheduleMatches([a, b, c], options);
    const shuffled = scheduleMatches([c, a, b], options);
    const backwards = scheduleMatches([c, b, a], options);

    // 決定性是引擎的契約。傳進來的陣列順序是呼叫端的實作細節，不能洩漏到賽程上。
    expect(JSON.stringify(shuffled)).toBe(JSON.stringify(forwards));
    expect(JSON.stringify(backwards)).toBe(JSON.stringify(forwards));
  });

  it('starves a one-court division that shares its court with a wider one', () => {
    const options = wholeDay(3);
    const divisions = [
      division('big', 1, [1, 2, 3], [0], oneStage(pairs('big', 4), TIMED)),
      division('small', 2, [1], [0], oneStage(pairs('small', 3), TIMED)),
    ];

    const outcome = scheduleMatches(divisions, options);

    expect(outcome.unplaced).toEqual([]);

    // Derived by hand, and this is **expected behaviour, not a bug**.
    //
    // 兩個組別都能用 1 號場，時間平手時由 `order` 決定，而 big 的 order 較小，
    // 所以每一次平手都是 big 拿走。big 的四場分別落在 1、2、3 號場的 540 和 1 號
    // 場的 580（三面場地在 580 都空出來，最閒的並列，取編號最小的）；1 號場因此
    // 到 620 才真正空出來，small 的第一場只能從 620 開始，之後在同一面場地排隊：
    // 620、660、700。
    //
    // 這不是排程器排壞了，是「只給一個組別一面場地，而那面場地還跟別人共用」的
    // 直接後果。要救它只能改設定——多給一面場地，或把場地分開——排程器不會替主辦
    // 方偷偷把別人的場地讓出來。
    expect(
      outcome.placed.map((s) => [s.divisionId, s.key, s.court, s.startMinute]),
    ).toEqual([
      ['big', 'big:r1:m1', 1, 540],
      ['big', 'big:r1:m2', 2, 540],
      ['big', 'big:r1:m3', 3, 540],
      ['big', 'big:r1:m4', 1, 580],
      ['small', 'small:r1:m1', 1, 620],
      ['small', 'small:r1:m2', 1, 660],
      ['small', 'small:r1:m3', 1, 700],
    ]);
  });

  it('reports no_courts for a division with no courts to play on', () => {
    const options = wholeDay(3);
    const divisions = [
      division('a', 1, [1, 2, 3], [0], oneStage(pairs('a', 1), TIMED)),
      division('none', 2, [], [0], oneStage(pairs('none', 2), TIMED)),
    ];

    const outcome = scheduleMatches(divisions, options);

    expect(outcome.placed.map((s) => s.key)).toEqual(['a:r1:m1']);
    expect(outcome.unplaced).toEqual([
      { key: 'none:r1:m1', divisionId: 'none', reason: 'no_courts' },
      { key: 'none:r1:m2', divisionId: 'none', reason: 'no_courts' },
    ]);
  });

  it('reports no_courts when a division’s days yield no windows', () => {
    // 第 1 天整天被自己的休息時間吃掉，所以只勾了第 1 天的組別完全沒有時段可用。
    // 這和「排不下」是兩回事：加場地、加天數都沒有用，要回去把日子重勾。
    const options: ScheduleOptions = {
      courtCount: 2,
      days: [
        { startMinute: 540, endMinute: 660 },
        { startMinute: 540, endMinute: 660, breaks: [{ startMinute: 540, durationMinutes: 120 }] },
      ],
    };

    const divisions = [division('late', 1, [1, 2], [1], oneStage(pairs('late', 1), TIMED))];
    const outcome = scheduleMatches(divisions, options);

    expect(outcome.placed).toEqual([]);
    expect(outcome.unplaced).toEqual([
      { key: 'late:r1:m1', divisionId: 'late', reason: 'no_courts' },
    ]);
  });

  it('keeps a restricted division on its own days, at their absolute minutes', () => {
    // 只用第 2、3 天的組別。索引不重新編號，所以它的比賽落在 1440 和 2880 之後，
    // 而不是被壓回第 1 天——後者會讓整個組別整整早一天，而且時間看起來完全正常。
    const day = { startMinute: 540, endMinute: 660 };
    const options: ScheduleOptions = { courtCount: 1, days: [day, { ...day }, { ...day }] };

    const divisions = [division('late', 1, [1], [1, 2], oneStage(pairs('late', 4), TIMED))];
    const outcome = scheduleMatches(divisions, options);

    // Derived by hand. 第 2 天的時段是 [1440 + 540, 1440 + 660) = [1980, 2100)，
    // 一面場地依序排：
    //   1980–2010（換場後 2020 空出）
    //   2020–2050（2060 空出）
    //   2060–2090（2100 空出）
    //   第四場從 2100 起算已經超過當天收場，滾到第 3 天的 2 * 1440 + 540 = 3420。
    // 三個時段都座落在絕對分鐘上；若把 dayIndexes 壓回 0 起算，這裡會是 540。
    expect(outcome.unplaced).toEqual([]);
    expect(outcome.placed.map((s) => s.startMinute)).toEqual([1980, 2020, 2060, 3420]);
    expect(outcome.placed.map((s) => s.dayIndex)).toEqual([1, 1, 1, 2]);
  });
});

describe('findConflicts across divisions', () => {
  function division(
    divisionId: string,
    order: number,
    courtNos: number[],
    dayIndexes: number[],
    stages: StageSchedule[],
  ): DivisionSchedule {
    return { divisionId, order, courtNos, dayIndexes, stages };
  }

  function pairs(prefix: string, count: number): GeneratedMatch[] {
    return Array.from({ length: count }, (_unused, i) => ({
      key: `${prefix}:r1:m${i + 1}`,
      round: 1,
      a: { kind: 'team', teamId: `${prefix}_${i * 2 + 1}` },
      b: { kind: 'team', teamId: `${prefix}_${i * 2 + 2}` },
    }));
  }

  const options: ScheduleOptions = {
    courtCount: 4,
    days: [
      { startMinute: 540, endMinute: 1020 },
      { startMinute: 540, endMinute: 1020 },
    ],
  };

  const stagesA = oneStage(pairs('a', 4), TIMED);
  const stagesB = oneStage(pairs('b', 4), TIMED);
  const divisions = [
    division('a', 1, [1, 2], [0], stagesA),
    division('b', 2, [3, 4], [1], stagesB),
  ];
  const all = [...stagesA[0].matches, ...stagesB[0].matches];

  it('reports nothing for a multi-division schedule the engine produced', () => {
    const outcome = scheduleMatches(divisions, options);

    expect(outcome.unplaced).toEqual([]);
    expect(conflictsOf(outcome.placed, all, options, divisions)).toEqual([]);
  });

  it('detects a court double booking between two different divisions', () => {
    const outcome = scheduleMatches(divisions, options);
    const anchor = outcome.placed.find((s) => s.divisionId === 'a') as ScheduledMatch;
    const other = outcome.placed.find((s) => s.divisionId === 'b') as ScheduledMatch;

    // 手動把 B 組的一場拖到 A 組那面場地的同一分鐘。兩個組別的階段鏈毫無關係，
    // 但場地只有一份，所以這必須被抓到。
    const edited = outcome.placed.map((s) =>
      s.key === other.key
        ? { ...s, court: anchor.court, startMinute: anchor.startMinute, dayIndex: anchor.dayIndex }
        : s,
    );

    const courtConflicts = conflictsOf(edited, all, options, divisions).filter(
      (c) => c.kind === 'court_double_booked',
    );

    expect(courtConflicts).toHaveLength(1);
    expect(courtConflicts[0].matchKeys.sort()).toEqual([anchor.key, other.key].sort());
  });

  it('reports outside_playing_hours for a match on a day its division does not use', () => {
    const outcome = scheduleMatches(divisions, options);
    const anchor = outcome.placed.find((s) => s.divisionId === 'a') as ScheduledMatch;

    // A 組只打第 1 天。把它的一場搬到第 2 天的 09:00（絕對分鐘 1440 + 540）——
    // 那一分鐘對 B 組來說是正常比賽時間，對 A 組來說根本不是比賽日。
    const edited = outcome.placed.map((s) =>
      s.key === anchor.key ? { ...s, startMinute: 1980, dayIndex: 1, court: 1 } : s,
    );

    const conflicts = conflictsOf(edited, all, options, divisions);
    const outside = conflicts.filter((c) => c.kind === 'outside_playing_hours');

    expect(outside).toHaveLength(1);
    expect(outside[0].matchKeys).toEqual([anchor.key]);
    // B 組在同一分鐘打球，而且完全合法——時段是各組別各自的。
    expect(edited.some((s) => s.divisionId === 'b' && s.startMinute === 1980)).toBe(true);
  });

  it('still calls a real break a break rather than closed hours', () => {
    // 訊息品質是 `inside_break` 和 `outside_playing_hours` 分家的唯一理由：一個
    // 說得出「排在午休裡面」，另一個只能說「不在比賽時間內」。
    const withLunch: ScheduleOptions = {
      courtCount: 2,
      days: [
        {
          startMinute: 540,
          endMinute: 1020,
          breaks: [{ startMinute: 720, durationMinutes: 60, label: 'lunch' }],
        },
      ],
    };
    const lunchDivisions = [division('a', 1, [1, 2], [0], stagesA)];
    const outcome = scheduleMatches(lunchDivisions, withLunch);
    const first = outcome.placed[0];

    const inLunch = conflictsOf(
      [{ ...first, startMinute: 730 }],
      all,
      withLunch,
      lunchDivisions,
    );
    const afterClose = conflictsOf(
      [{ ...first, startMinute: 1010 }],
      all,
      withLunch,
      lunchDivisions,
    );

    expect(inLunch.map((c) => c.kind)).toEqual(['inside_break']);
    expect(inLunch[0].message).toContain('lunch');
    // 1010 + 30 = 1040，超過 1020 的收場時間，而且不是被休息接住的。
    expect(afterClose.map((c) => c.kind)).toEqual(['outside_playing_hours']);
  });
});

describe('scheduleMatches with several segments in a day', () => {
  /** `count` independent matches (every team distinct), so only time and courts bind. */
  function pairs(prefix: string, count: number): GeneratedMatch[] {
    return Array.from({ length: count }, (_unused, i) => ({
      key: `${prefix}:r1:m${i + 1}`,
      round: 1,
      a: { kind: 'team', teamId: `${prefix}_${i * 2 + 1}` },
      b: { kind: 'team', teamId: `${prefix}_${i * 2 + 2}` },
    }));
  }

  /** 一面場地、一天兩段：09:00–10:30 與 13:00–14:30。 */
  const SEGMENTS = [
    { startMinute: 540, endMinute: 630 },
    { startMinute: 780, endMinute: 870 },
  ];

  function segmented(breaks?: Break[]): ScheduleOptions {
    return { courtCount: 1, days: [{ startMinute: 540, endMinute: 870, segments: SEGMENTS, breaks }] };
  }

  const inSomeSegment = (s: ScheduledMatch) =>
    SEGMENTS.some((seg) => s.startMinute >= seg.startMinute && s.startMinute + s.durationMinutes <= seg.endMinute);

  it('places matches only inside a segment and never in the gap between them', () => {
    const options = segmented();
    const matches = pairs('a', 5);
    const outcome = schedule(oneStage(matches, TIMED), options);

    // 30 分鐘 + 10 分鐘換場：每段排得下 2 場（540、580；780、820），第 5 場沒有地方。
    expect(outcome.placed.map((s) => s.startMinute)).toEqual([540, 580, 780, 820]);
    expect(outcome.placed.every(inSomeSegment)).toBe(true);
    expect(outcome.unplaced.map((u) => u.reason)).toEqual(['day_full']);
    expect(conflictsOf(outcome.placed, matches, options)).toEqual([]);
  });

  it('never straddles the boundary of a segment', () => {
    // 第 2 場原本 580 開打、610 結束，超過 600 的段尾，所以被推到下一段。
    const options: ScheduleOptions = {
      courtCount: 1,
      days: [{
        startMinute: 540,
        endMinute: 900,
        segments: [{ startMinute: 540, endMinute: 600 }, { startMinute: 780, endMinute: 900 }],
      }],
    };
    const outcome = schedule(oneStage(pairs('a', 2), TIMED), options);

    expect(outcome.placed.map((s) => s.startMinute)).toEqual([540, 780]);
  });

  it('applies the venue break to every segment and never plays through it', () => {
    // 休息 10:00–11:00 落在第 1 段中間；第 2 段完全不受影響。
    const breaks: Break[] = [{ startMinute: 600, durationMinutes: 60, label: 'lunch' }];
    const options: ScheduleOptions = {
      courtCount: 1,
      days: [{
        startMinute: 540,
        endMinute: 960,
        segments: [{ startMinute: 540, endMinute: 720 }, { startMinute: 840, endMinute: 960 }],
        breaks,
      }],
    };
    const matches = pairs('a', 8);
    const outcome = schedule(oneStage(matches, TIMED), options);

    for (const s of outcome.placed) {
      const end = s.startMinute + s.durationMinutes;
      expect(end <= 600 || s.startMinute >= 660).toBe(true);
      expect(end <= 720 || s.startMinute >= 840).toBe(true);
      expect(s.startMinute >= 540 && end <= 960).toBe(true);
    }
    expect(outcome.placed.some((s) => s.startMinute >= 660 && s.startMinute < 720)).toBe(true);
    expect(conflictsOf(outcome.placed, matches, options)).toEqual([]);
  });

  it('reports no_window when the match is longer than every segment, day_full otherwise', () => {
    const short: ScheduleOptions = {
      courtCount: 1,
      days: [{
        startMinute: 540,
        endMinute: 780,
        // 兩段各 20 分鐘，加起來 40 分鐘，比一場 30 分鐘長，但沒有任何一段放得下。
        segments: [{ startMinute: 540, endMinute: 560 }, { startMinute: 760, endMinute: 780 }],
      }],
    };

    expect(schedule(oneStage(pairs('a', 1), TIMED), short).unplaced.map((u) => u.reason)).toEqual(['no_window']);
    expect(schedule(oneStage(pairs('a', 5), TIMED), segmented()).unplaced.map((u) => u.reason)).toEqual(['day_full']);
  });

  it('runs a multi-segment division beside a single-window division in the same event', () => {
    const venue: ScheduleOptions = { courtCount: 2, days: [{ startMinute: 540, endMinute: 870 }] };
    const a: DivisionSchedule = {
      divisionId: 'a',
      order: 1,
      courtNos: [1],
      dayIndexes: [0],
      days: [{ startMinute: 540, endMinute: 870, segments: SEGMENTS }],
      stages: oneStage(pairs('a', 4), TIMED),
    };
    const b: DivisionSchedule = {
      divisionId: 'b',
      order: 2,
      courtNos: [2],
      dayIndexes: [0],
      stages: oneStage(pairs('b', 4), TIMED),
    };
    const outcome = scheduleMatches([a, b], venue);

    expect(outcome.unplaced).toEqual([]);
    expect(outcome.placed.filter((s) => s.divisionId === 'a').map((s) => s.startMinute)).toEqual([540, 580, 780, 820]);
    // 場館單段的組別照舊連續排：540、580、620、660。
    expect(outcome.placed.filter((s) => s.divisionId === 'b').map((s) => s.startMinute)).toEqual([540, 580, 620, 660]);

    const all = [...a.stages[0].matches, ...b.stages[0].matches];
    expect(findConflicts(outcome.placed, all, teamsOf, venue, [a, b])).toEqual([]);
  });

  it('finds a match sitting in the gap between two segments', () => {
    const options = segmented();
    const matches = pairs('a', 2);
    const outcome = schedule(oneStage(matches, TIMED), options);
    const first = outcome.placed[0];

    const found = conflictsOf([{ ...first, startMinute: 700 }], matches, options);

    expect(found.map((c) => c.kind)).toEqual(['outside_playing_hours']);
  });

  it('is identical to a plain day when there are no segments', () => {
    const plain: ScheduleOptions = { courtCount: 1, days: [{ startMinute: 540, endMinute: 870 }] };
    const explicit: ScheduleOptions = {
      courtCount: 1,
      days: [{ startMinute: 540, endMinute: 870, segments: [{ startMinute: 540, endMinute: 870 }] }],
    };

    expect(schedule(oneStage(pairs('a', 6), TIMED), explicit)).toEqual(schedule(oneStage(pairs('a', 6), TIMED), plain));
  });
});

describe('scheduleMatches with courtGaps', () => {
  const wholeDay = (courtCount: number): ScheduleOptions => oneDay(courtCount, DAY_START);

  function division(
    divisionId: string,
    order: number,
    courtNos: number[],
    stages: StageSchedule[],
  ): DivisionSchedule {
    return { divisionId, order, courtNos, dayIndexes: [0], stages };
  }

  /** `count` one-round matches, every team distinct and prefixed by `prefix`. */
  function pairs(prefix: string, count: number): GeneratedMatch[] {
    return Array.from({ length: count }, (_unused, i) => ({
      key: `${prefix}:r1:m${i + 1}`,
      round: 1,
      a: { kind: 'team', teamId: `${prefix}_${i * 2 + 1}` },
      b: { kind: 'team', teamId: `${prefix}_${i * 2 + 2}` },
    }));
  }

  const gaps = (
    courts: ExistingOccupancy['courts'],
    teamsBusy: ExistingOccupancy['teams'] = [],
  ): ExistingOccupancy => ({ courts, teams: teamsBusy, courtGaps: true });

  // TIMED：比賽 30 分鐘、佔用 40 分鐘（含緩衝）。

  it('uses the gap between two existing matches on a court', () => {
    const options = wholeDay(1);
    const divisions = [division('b', 1, [1], oneStage(pairs('b', 2), TIMED))];
    // 1 號場：[540,580) 與 [700,740) 已佔用，中間空檔 [580,700)。
    const existing = gaps([
      { court: 1, start: 540, end: 580 },
      { court: 1, start: 700, end: 740 },
    ]);

    const outcome = scheduleMatches(divisions, options, existing);

    expect(outcome.unplaced).toEqual([]);
    // 空檔 120 分鐘放得下兩場（各佔 40 分鐘）：580 與 620。
    expect(outcome.placed.map((s) => s.startMinute)).toEqual([580, 620]);
  });

  it('without courtGaps the same existing matches push everything past the last one', () => {
    const options = wholeDay(1);
    const divisions = [division('b', 1, [1], oneStage(pairs('b', 2), TIMED))];

    const outcome = scheduleMatchesPlain(divisions, options, {
      courts: [
        { court: 1, start: 540, end: 580 },
        { court: 1, start: 700, end: 740 },
      ],
      teams: [],
    });

    expect(outcome.placed.map((s) => s.startMinute)).toEqual([740, 780]);
  });

  it('skips a gap that is too short and takes the next one', () => {
    const options = wholeDay(1);
    const divisions = [division('b', 1, [1], oneStage(pairs('b', 1), TIMED))];
    // 空檔 [580,600) 只有 20 分鐘，放不下佔用 40 分鐘的比賽；[640,...) 之後才放得下。
    const existing = gaps([
      { court: 1, start: 540, end: 580 },
      { court: 1, start: 600, end: 640 },
    ]);

    const outcome = scheduleMatches(divisions, options, existing);

    expect(outcome.placed.map((s) => s.startMinute)).toEqual([640]);
  });

  it('counts the changeover buffer of the new match against the next existing match', () => {
    const options = wholeDay(1);
    const divisions = [division('b', 1, [1], oneStage(pairs('b', 1), TIMED))];
    // 空檔 [580,615) 有 35 分鐘：比賽 30 分鐘放得下，但含緩衝 40 分鐘會壓到 [615,655)。
    const existing = gaps([
      { court: 1, start: 540, end: 580 },
      { court: 1, start: 615, end: 655 },
    ]);

    expect(scheduleMatches(divisions, options, existing).placed.map((s) => s.startMinute)).toEqual([655]);
  });

  it('interacts with a team that is busy inside the gap', () => {
    const options = wholeDay(1);
    const stage = oneStage(pairs('b', 1), TIMED);
    // b_1 在 [580,620) 有別的比賽（其他組別在別面場地），所以空檔 [580,700) 前段不能用：
    // 先被推到 620，仍在空檔內（620+40 <= 700）。
    const existing = gaps(
      [
        { court: 1, start: 540, end: 580 },
        { court: 1, start: 700, end: 740 },
      ],
      [{ teamId: 'b_1', start: 580, end: 620 }],
    );

    const outcome = scheduleMatches([division('b', 1, [1], stage)], options, existing);

    expect(outcome.placed.map((s) => s.startMinute)).toEqual([620]);

    // 隊伍忙到 680：推到 680 後佔用 [680,720) 壓到 [700,740)，再被推到 740。
    const later = gaps(
      [
        { court: 1, start: 540, end: 580 },
        { court: 1, start: 700, end: 740 },
      ],
      [{ teamId: 'b_1', start: 580, end: 680 }],
    );

    expect(scheduleMatches([division('b', 1, [1], stage)], options, later).placed.map((s) => s.startMinute)).toEqual([
      740,
    ]);
  });

  it('breaks start-time ties toward the court that has been free longer', () => {
    const options = wholeDay(2);
    const stage = oneStage(pairs('b', 1), TIMED);
    // 隊伍忙到 600，兩面場地的候選都是 600；2 號場最後一個既有區間結束得較早（560 < 580）。
    const existing = gaps(
      [
        { court: 1, start: 540, end: 580 },
        { court: 2, start: 520, end: 560 },
      ],
      [{ teamId: 'b_1', start: 540, end: 600 }],
    );

    const outcome = scheduleMatches([division('b', 1, [1, 2], stage)], options, existing);

    expect(outcome.placed.map((s) => [s.court, s.startMinute])).toEqual([[2, 600]]);
  });

  it('produces the same result for any ordering of the divisions array', () => {
    const options = wholeDay(2);
    const a = division('a', 1, [1, 2], oneStage(pairs('a', 3), TIMED));
    const b = division('b', 2, [1, 2], oneStage(pairs('b', 3), TIMED));
    const c = division('c', 3, [1, 2], oneStage(pairs('c', 3), TIMED));
    const existing = gaps([
      { court: 1, start: 540, end: 580 },
      { court: 1, start: 700, end: 740 },
      { court: 2, start: 560, end: 640 },
    ]);

    const forwards = scheduleMatchesPlain([a, b, c], options, existing);

    expect(scheduleMatchesPlain([c, a, b], options, existing)).toEqual(forwards);
    expect(scheduleMatchesPlain([c, b, a], options, existing)).toEqual(forwards);
  });

  it('never overlaps the existing matches, checked by findConflicts on the union', () => {
    const options = wholeDay(2);
    const retainedMatches = pairs('a', 4);
    const retained: ScheduledMatch[] = [540, 700, 860, 540].map((startMinute, i) => ({
      key: retainedMatches[i].key,
      divisionId: 'a',
      court: i === 3 ? 2 : 1,
      startMinute,
      dayIndex: 0,
      durationMinutes: 30,
      exactTime: true,
    }));
    const existing = gaps(
      retained.map((s) => ({ court: s.court, start: s.startMinute, end: s.startMinute + 40 })),
      retained.map((s, i) => ({
        teamId: `a_${i * 2 + 1}`,
        start: s.startMinute,
        end: s.startMinute + 30,
      })),
    );
    const newMatches = pairs('b', 12);
    const divisions = [
      division('a', 1, [1, 2], []),
      division('b', 2, [1, 2], oneStage(newMatches, TIMED)),
    ];

    const outcome = scheduleMatches(divisions, options, existing);

    expect(outcome.unplaced).toEqual([]);
    expect(outcome.placed).toHaveLength(12);
    // 後補的場次確實用到了既有場次之間的空檔（早於最後一場既有場次 860）。
    expect(outcome.placed.some((s) => s.startMinute < 860)).toBe(true);
    expect(
      findConflicts(
        [...retained, ...outcome.placed],
        [...retainedMatches, ...newMatches],
        teamsOf,
        options,
        divisions,
      ),
    ).toEqual([]);
  });

  it('matches the plain mode bit for bit on seeded random multi-division events', () => {
    let seed = 20261007;
    const next = (bound: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % bound;
    };

    for (let round = 0; round < 40; round += 1) {
      const courtCount = 1 + next(4);
      const options: ScheduleOptions = {
        courtCount,
        days: [
          {
            startMinute: 540,
            endMinute: 1020,
            breaks: round % 2 === 0 ? [{ startMinute: 720, durationMinutes: 60 }] : undefined,
          },
          { startMinute: 540, endMinute: 900 },
        ],
      };
      const divisions = Array.from({ length: 1 + next(4) }, (_unused, d) => {
        const courts = Array.from({ length: courtCount }, (_u, i) => i + 1).filter(() => next(3) > 0);
        const days = next(4) === 0 ? [1] : next(3) === 0 ? [0] : [0, 1];
        const prefix = `d${d}`;
        const matches: GeneratedMatch[] = [
          ...pairs(prefix, 1 + next(6)),
          ...Array.from({ length: 1 + next(4) }, (_u2, i) => ({
            key: `${prefix}:r2:m${i + 1}`,
            round: 2,
            a: { kind: 'team', teamId: `${prefix}_${i * 2 + 1}` } as const,
            b: { kind: 'team', teamId: `${prefix}_${i * 2 + 2}` } as const,
          })),
        ];

        return {
          divisionId: prefix,
          order: next(3),
          courtNos: courts.length > 0 ? courts : [1],
          dayIndexes: days,
          stages: oneStage(matches, next(2) === 0 ? TIMED : ENDS),
        } satisfies DivisionSchedule;
      });

      const plain = scheduleMatchesPlain(divisions, options);

      expect(scheduleMatchesPlain(divisions, options, { courts: [], teams: [], courtGaps: true })).toEqual(plain);
    }
  });
});

describe('scheduleMatches with courtSharing (#44)', () => {
  const ALTERNATE: CourtSharing = { mode: 'alternate', fillIdleCourts: true };
  const BATCHED: CourtSharing = { mode: 'alternate', fillIdleCourts: false };
  const SEQUENTIAL: CourtSharing = { mode: 'sequential', fillIdleCourts: true };

  /** 每場 50 分＋緩衝 10 分——plan §2.6 的例子。 */
  const HOUR: StageConfig = {
    format: 'swiss',
    pointsToWin: 13,
    roundCount: 3,
    time: { mode: 'timed', minutes: 50, bufferMinutes: 10 },
  };

  function day(courtCount: number, endMinute = 1080, courtSharing?: CourtSharing): ScheduleOptions {
    return { courtCount, days: [{ startMinute: DAY_START, endMinute }], courtSharing };
  }

  function round(prefix: string, roundNo: number, count: number, reserved = false): GeneratedMatch[] {
    return Array.from({ length: count }, (_unused, i) => ({
      key: `${prefix}:r${roundNo}:m${i + 1}`,
      round: roundNo,
      a: reserved ? { kind: 'bye' } : { kind: 'team', teamId: `${prefix}${roundNo}_${i * 2 + 1}` },
      b: reserved ? { kind: 'bye' } : { kind: 'team', teamId: `${prefix}${roundNo}_${i * 2 + 2}` },
      ...(reserved ? { reserved: true } : {}),
    }));
  }

  /** 瑞士制 3 輪：第 1 輪是實際對戰，第 2–3 輪是預留時段（同 `swissReservations`）。 */
  function swiss(prefix: string, teamCount: number): GeneratedMatch[] {
    const perRound = teamCount / 2;

    return [...round(prefix, 1, perRound), ...round(prefix, 2, perRound, true), ...round(prefix, 3, perRound, true)];
  }

  function division(
    divisionId: string,
    order: number,
    matches: GeneratedMatch[],
    courtNos = [1, 2, 3, 4],
    config: StageConfig = HOUR,
    dayIndexes = [0],
  ): DivisionSchedule {
    return { divisionId, order, courtNos, dayIndexes, stages: oneStage(matches, config) };
  }

  /** 男 8 隊、女 6 隊，4 面場地共用，男子組排前面（plan §1.4、§2.6）。 */
  const example1 = (): DivisionSchedule[] => [division('men', 1, swiss('m', 8)), division('women', 2, swiss('w', 6))];

  const hhmm = (minute: number): string =>
    `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

  /** `[division, key, court, start]`，依開打時間、場地排序——手算表的形狀。 */
  function sheet(outcome: ScheduleOutcome): [string, string, number, string][] {
    return [...outcome.placed]
      .sort((x, y) => x.startMinute - y.startMinute || x.court - y.court)
      .map((s) => [s.divisionId, s.key, s.court, hhmm(s.startMinute)]);
  }

  /** 每個時間一列、每面場地一格，格子是 `組別 輪次`——plan §2.6 的表。 */
  function grid(outcome: ScheduleOutcome, courtCount: number): Record<string, string[]> {
    const rows: Record<string, string[]> = {};

    for (const s of outcome.placed) {
      const row = (rows[hhmm(s.startMinute)] ??= Array.from({ length: courtCount }, () => '—'));
      row[s.court - 1] = s.key.replace(/^(\w)\w*?:(r\d+):m\d+$/, '$1 $2').replace(/^m/, '男').replace(/^w/, '女');
    }

    return rows;
  }

  function finish(outcome: ScheduleOutcome, divisionId: string): string {
    return hhmm(
      Math.max(
        ...outcome.placed.filter((s) => s.divisionId === divisionId).map((s) => s.startMinute + s.durationMinutes),
      ),
    );
  }

  const allMatches = (divisions: DivisionSchedule[]): GeneratedMatch[] =>
    divisions.flatMap((d) => d.stages.flatMap((stage) => stage.matches));

  it('§2.6 一組先打完：與省略設定逐位元相同，男 11:50、女 14:50 打完', () => {
    const outcome = scheduleMatches(example1(), day(4));

    expect(scheduleMatchesPlain(example1(), day(4, 1080, SEQUENTIAL))).toEqual(outcome);
    expect(grid(outcome, 4)).toEqual({
      '09:00': ['男 r1', '男 r1', '男 r1', '男 r1'],
      '10:00': ['男 r2', '男 r2', '男 r2', '男 r2'],
      '11:00': ['男 r3', '男 r3', '男 r3', '男 r3'],
      '12:00': ['女 r1', '女 r1', '女 r1', '—'],
      '13:00': ['女 r2', '女 r2', '—', '女 r2'],
      '14:00': ['女 r3', '女 r3', '女 r3', '—'],
    });
    expect([finish(outcome, 'men'), finish(outcome, 'women')]).toEqual(['11:50', '14:50']);
  });

  it('§2.6 輪流＋空場往前補：打比較少輪的先，空場由下一輪補上，總時間不變', () => {
    const outcome = scheduleMatchesPlain(example1(), day(4, 1080, ALTERNATE));

    expect(outcome.unplaced).toEqual([]);
    expect(grid(outcome, 4)).toEqual({
      '09:00': ['男 r1', '男 r1', '男 r1', '男 r1'],
      '10:00': ['女 r1', '女 r1', '女 r1', '男 r2'],
      '11:00': ['男 r2', '男 r2', '男 r2', '女 r2'],
      '12:00': ['女 r2', '女 r2', '男 r3', '男 r3'],
      '13:00': ['男 r3', '男 r3', '女 r3', '女 r3'],
      '14:00': ['女 r3', '—', '—', '—'],
    });
    expect([finish(outcome, 'men'), finish(outcome, 'women')]).toEqual(['13:50', '14:50']);
    expect(conflictsOf(outcome.placed, allMatches(example1()), day(4), example1())).toEqual([]);
  });

  it('§2.6 輪流＋空場往前補＝關：每一輪整批開打，可能留下空場', () => {
    const outcome = scheduleMatchesPlain(example1(), day(4, 1080, BATCHED));

    expect(outcome.unplaced).toEqual([]);
    expect(grid(outcome, 4)).toEqual({
      '09:00': ['男 r1', '男 r1', '男 r1', '男 r1'],
      '10:00': ['女 r1', '女 r1', '女 r1', '—'],
      '11:00': ['男 r2', '男 r2', '男 r2', '男 r2'],
      '12:00': ['女 r2', '女 r2', '女 r2', '—'],
      '13:00': ['男 r3', '男 r3', '男 r3', '男 r3'],
      '14:00': ['女 r3', '女 r3', '女 r3', '—'],
    });
    // 場地 4 最早空出，`betterCourt` 把男 r2、r3 的第 1 場給它（plan §2.6 附註）。
    expect(sheet(outcome).filter(([, key]) => key === 'm:r2:m1' || key === 'm:r3:m1')).toEqual([
      ['men', 'm:r2:m1', 4, '11:00'],
      ['men', 'm:r3:m1', 4, '13:00'],
    ]);
    expect([finish(outcome, 'men'), finish(outcome, 'women')]).toEqual(['13:50', '14:50']);
  });

  it('例子 2（各 4 隊）：三種設定都是 2＋2 面同時打、11:50 結束——輪流不硬讓', () => {
    const divisions = (): DivisionSchedule[] => [division('men', 1, swiss('m', 4)), division('women', 2, swiss('w', 4))];
    const expected: [string, string, number, string][] = [
      ['men', 'm:r1:m1', 1, '09:00'],
      ['men', 'm:r1:m2', 2, '09:00'],
      ['women', 'w:r1:m1', 3, '09:00'],
      ['women', 'w:r1:m2', 4, '09:00'],
      ['men', 'm:r2:m1', 1, '10:00'],
      ['men', 'm:r2:m2', 2, '10:00'],
      ['women', 'w:r2:m1', 3, '10:00'],
      ['women', 'w:r2:m2', 4, '10:00'],
      ['men', 'm:r3:m1', 1, '11:00'],
      ['men', 'm:r3:m2', 2, '11:00'],
      ['women', 'w:r3:m1', 3, '11:00'],
      ['women', 'w:r3:m2', 4, '11:00'],
    ];

    for (const courtSharing of [undefined, SEQUENTIAL, ALTERNATE, BATCHED]) {
      const outcome = scheduleMatchesPlain(divisions(), day(4, 1080, courtSharing));

      expect(sheet(outcome)).toEqual(expected);
      expect([finish(outcome, 'men'), finish(outcome, 'women')]).toEqual(['11:50', '11:50']);
    }
  });

  it('整批下限不影響單一組別：10 隊每輪 5 場、4 面場地，與一組先打完逐位元相同', () => {
    const only = [division('solo', 1, [...round('s', 1, 5), ...round('s', 2, 5), ...round('s', 3, 5)])];

    expect(scheduleMatchesPlain(only, day(4, 1080, BATCHED))).toEqual(scheduleMatchesPlain(only, day(4)));
  });

  it('整批下限不影響和別人場地完全不重疊的組別', () => {
    const divisions = [
      division('a', 1, [...round('a', 1, 3), ...round('a', 2, 3)], [1, 2]),
      division('b', 2, [...round('b', 1, 1), ...round('b', 2, 3)], [3, 4]),
    ];

    expect(scheduleMatchesPlain(divisions, day(4, 1080, BATCHED))).toEqual(
      scheduleMatchesPlain(divisions, day(4, 1080, ALTERNATE)),
    );
  });

  it('兩組共用場地且不補時，同一輪前 need 場開打時間相同、之後的場次照常排', () => {
    // 一輪 6 場、4 面場地：前 4 場同一時間，後 2 場在下一批。
    const divisions = [division('men', 1, swiss('m', 12)), division('women', 2, swiss('w', 6))];
    const outcome = scheduleMatchesPlain(divisions, day(4, 1440, BATCHED));

    expect(outcome.unplaced).toEqual([]);
    expect(conflictsOf(outcome.placed, allMatches(divisions), day(4, 1440), divisions)).toEqual([]);

    for (const [divisionId, prefix, perRound] of [
      ['men', 'm', 6],
      ['women', 'w', 3],
    ] as const) {
      for (const roundNo of [1, 2, 3]) {
        const starts = outcome.placed
          .filter((s) => s.divisionId === divisionId && s.key.startsWith(`${prefix}:r${roundNo}:`))
          .map((s) => s.startMinute)
          .sort((x, y) => x - y);
        const need = Math.min(perRound, 4);

        expect(starts).toHaveLength(perRound);
        expect(new Set(starts.slice(0, need)).size).toBe(1);
        expect(starts.slice(need).every((start) => start > starts[0])).toBe(true);
      }
    }
  });

  it('退回規則：收場改 12:00，「不補」排進的場數不少於「補」', () => {
    const filled = scheduleMatchesPlain(example1(), day(4, 720, ALTERNATE));
    const batched = scheduleMatchesPlain(example1(), day(4, 720, BATCHED));

    // 一輪一輪地等齊會讓男 r2 晚一小時，收場前少排一場（11 對 12）；整場退回改用
    // 「補」的結果，所以兩者逐位元相同。
    expect(filled.placed).toHaveLength(12);
    const { fillFallback, ...rest } = batched;
    expect(fillFallback).toEqual({ extraUnplaced: 1 });
    expect(rest).toEqual(filled);
    expect(filled.fillFallback).toBeUndefined();
    expect(conflictsOf(batched.placed, allMatches(example1()), day(4, 720), example1())).toEqual([]);
  });

  it('退回規則：能開打的場地少於 need 面時不設下限，和「補」相同', () => {
    // 場地 4 整天都有既有場次，每輪 4 場卻只有 3 面能開打。
    const divisions = [
      division('a', 1, [...round('a', 1, 4), ...round('a', 2, 4)]),
      division('b', 2, [...round('b', 1, 4), ...round('b', 2, 4)]),
    ];
    const existing: ExistingOccupancy = {
      courts: [{ court: 4, start: DAY_START, end: 1080 }],
      teams: [],
      courtGaps: true,
    };

    expect(scheduleMatchesPlain(divisions, day(4, 1080, BATCHED), existing)).toEqual(
      scheduleMatchesPlain(divisions, day(4, 1080, ALTERNATE), existing),
    );
  });

  it('退回規則：等齊一批要跨過休息時間時不設下限', () => {
    // 10:00 起場地 1–3 被 a 佔到 11:00、場地 4 空著；b 第 2 輪要 4 面同時空得等到
    // 11:00，但 11:00 起是午休（到 13:00）——等不到，照「補」排。
    const options: ScheduleOptions = {
      courtCount: 4,
      days: [{ startMinute: DAY_START, endMinute: 1080, breaks: [{ startMinute: 660, durationMinutes: 120 }] }],
    };
    const divisions = [
      division('b', 1, [...round('b', 1, 4), ...round('b', 2, 4)]),
      division('a', 2, [...round('a', 1, 3)]),
    ];

    const batched = scheduleMatchesPlain(divisions, { ...options, courtSharing: BATCHED });

    expect(batched).toEqual(scheduleMatchesPlain(divisions, { ...options, courtSharing: ALTERNATE }));
    expect(batched.placed.filter((s) => s.key.startsWith('b:r2:')).map((s) => hhmm(s.startMinute))).toContain('10:00');
  });

  it('組別輪序跨階段累計：第二階段第 1 輪算第 2 輪', () => {
    // a：第一階段 2 場、第二階段 2 場；b：一個階段兩輪各 2 場。2 面場地共用。
    // 10:00 a 的第二階段（輪序 2）和 b 第 1 輪（輪序 1）同時可開打 → b 先。
    const a: DivisionSchedule = {
      divisionId: 'a',
      order: 1,
      courtNos: [1, 2],
      dayIndexes: [0],
      stages: [
        { stageOrder: 1, config: HOUR, matches: round('a', 1, 2) },
        { stageOrder: 2, config: HOUR, matches: round('a2', 1, 2) },
      ],
    };
    const b = division('b', 2, [...round('b', 1, 2), ...round('b', 2, 2)], [1, 2]);
    const outcome = scheduleMatchesPlain([a, b], day(2, 1080, ALTERNATE));
    const startOf = (key: string) => hhmm(outcome.placed.find((s) => s.key === key)!.startMinute);

    expect([startOf('a:r1:m1'), startOf('b:r1:m1'), startOf('a2:r1:m1'), startOf('b:r2:m1')]).toEqual([
      '09:00',
      '10:00',
      '11:00',
      '12:00',
    ]);
  });

  it('組別輪序不計全部輪空的輪次', () => {
    // a 第 1 輪只有一場輪空，第 2 輪才真的開打——它的輪序是 1，和 b 第 1 輪平手，
    // 組別順序 a 先。若把輪空的輪次算進去，b 會先打。
    const bye: GeneratedMatch = { key: 'a:r1:m1', round: 1, a: { kind: 'team', teamId: 'a_x' }, b: { kind: 'bye' } };
    const divisions = [
      division('a', 1, [bye, ...round('a', 2, 2), ...round('a', 3, 2)], [1, 2]),
      division('b', 2, [...round('b', 1, 2)], [1, 2]),
    ];
    const outcome = scheduleMatchesPlain(divisions, day(2, 1080, ALTERNATE));
    const startOf = (key: string) => hhmm(outcome.placed.find((s) => s.key === key)!.startMinute);

    expect([startOf('a:r2:m1'), startOf('b:r1:m1'), startOf('a:r3:m1')]).toEqual(['09:00', '10:00', '11:00']);
  });

  it('某組別不在可用時段時另一組不等（已定案 6）', () => {
    // 女子組只有下午時段：上午男子組照常打，和自己單獨排一樣。
    const women: DivisionSchedule = {
      ...division('women', 1, swiss('w', 6)),
      days: [{ startMinute: 780, endMinute: 1080 }],
    };
    const men = division('men', 2, swiss('m', 8));

    for (const courtSharing of [ALTERNATE, BATCHED]) {
      const together = scheduleMatchesPlain([women, men], day(4, 1080, courtSharing));
      const alone = scheduleMatchesPlain([men], day(4, 1080, courtSharing));
      const morning = (outcome: ScheduleOutcome) =>
        outcome.placed.filter((s) => s.divisionId === 'men' && s.startMinute < 780);

      expect(morning(together)).toEqual(morning(alone));
      expect(morning(together)).toHaveLength(12);
    }
  });

  it('不補時隊伍忙碌會讓個別場次分批，其餘照整批開打、不衝突', () => {
    // a 只用 3 面，場地 4 在 09:00 空著。b 第 1 輪的 b1_7（第 4 場）被既有場次佔到
    // 10:30。「補」：b 第 1 場 09:00 補進場地 4；「不補」：前 3 場等到 10:00 一起開
    // 打，第 4 場因隊伍忙碌落在 10:30。
    const divisions = [division('a', 1, round('a', 1, 3)), division('b', 2, round('b', 1, 4))];
    const existing: ExistingOccupancy = { courts: [], teams: [{ teamId: 'b1_7', start: 540, end: 630 }] };
    const startsOfB = (outcome: ScheduleOutcome) =>
      outcome.placed
        .filter((s) => s.divisionId === 'b')
        .map((s) => [s.key, hhmm(s.startMinute)])
        .sort();
    const batched = scheduleMatchesPlain(divisions, day(4, 1080, BATCHED), existing);

    expect(batched.unplaced).toEqual([]);
    expect(conflictsOf(batched.placed, allMatches(divisions), day(4), divisions)).toEqual([]);
    expect(startsOfB(batched)).toEqual([
      ['b:r1:m1', '10:00'],
      ['b:r1:m2', '10:00'],
      ['b:r1:m3', '10:00'],
      ['b:r1:m4', '10:30'],
    ]);
    expect(startsOfB(scheduleMatchesPlain(divisions, day(4, 1080, ALTERNATE), existing))).toEqual([
      ['b:r1:m1', '09:00'],
      ['b:r1:m2', '10:00'],
      ['b:r1:m3', '10:00'],
      ['b:r1:m4', '10:30'],
    ]);
  });

  it('不補時第 need 小的開打時間會看 courtGaps 的既有區間', () => {
    // 場地 1 在 09:00–10:00 有既有場次：「補」時 3 場 09:00、1 場 10:00；「不補」時
    // 4 場一起 10:00。b 只在第 2 天，讓 a 共用場地但不搶第 1 天。
    const options: ScheduleOptions = {
      courtCount: 4,
      days: [
        { startMinute: DAY_START, endMinute: 1080 },
        { startMinute: DAY_START, endMinute: 1080 },
      ],
    };
    const divisions = [
      division('a', 1, round('a', 1, 4)),
      division('b', 2, round('b', 1, 1), [1, 2, 3, 4], HOUR, [1]),
    ];
    const existing: ExistingOccupancy = { courts: [{ court: 1, start: 540, end: 600 }], teams: [], courtGaps: true };
    const startsOf = (outcome: ScheduleOutcome) =>
      outcome.placed
        .filter((s) => s.divisionId === 'a')
        .map((s) => hhmm(s.startMinute))
        .sort();

    expect(startsOf(scheduleMatchesPlain(divisions, { ...options, courtSharing: ALTERNATE }, existing))).toEqual([
      '09:00',
      '09:00',
      '09:00',
      '10:00',
    ]);
    expect(startsOf(scheduleMatchesPlain(divisions, { ...options, courtSharing: BATCHED }, existing))).toEqual([
      '10:00',
      '10:00',
      '10:00',
      '10:00',
    ]);
  });

  it('新設定下打亂 divisions 順序輸出仍逐位元相同', () => {
    const divisions = [
      division('men', 1, swiss('m', 8)),
      division('women', 2, swiss('w', 6)),
      division('kids', 2, swiss('k', 4), [3, 4]),
    ];

    for (const courtSharing of [ALTERNATE, BATCHED]) {
      const options = day(4, 1080, courtSharing);
      const forward = scheduleMatchesPlain(divisions, options);

      expect(scheduleMatchesPlain([...divisions].reverse(), options)).toEqual(forward);
      expect(scheduleMatchesPlain([divisions[1], divisions[2], divisions[0]], options)).toEqual(forward);
    }
  });

  it('隨機 40 組賽事：三種設定都沒有衝突、決定性，且整場退回後「不補」排進的場數不少於「補」', () => {
    let seed = 20261012;
    const next = (bound: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % bound;
    };

    for (let trial = 0; trial < 40; trial += 1) {
      const courtCount = 1 + next(6);
      const options: ScheduleOptions = {
        courtCount,
        days: [
          {
            startMinute: 540,
            endMinute: 840 + next(4) * 60,
            breaks: trial % 3 === 0 ? [{ startMinute: 720, durationMinutes: 60 }] : undefined,
          },
          ...(trial % 2 === 0 ? [{ startMinute: 540, endMinute: 900 }] : []),
        ],
      };
      const divisions = Array.from({ length: 1 + next(4) }, (_unused, d) => {
        const courts = Array.from({ length: courtCount }, (_u, i) => i + 1).filter(() => next(3) > 0);
        const prefix = `d${d}`;
        const rounds = 1 + next(4);
        const perRound = 1 + next(6);
        const matches = Array.from({ length: rounds }, (_u, r) => round(prefix, r + 1, perRound, r > 0 && next(2) === 0)).flat();

        return division(prefix, next(3), matches, courts.length > 0 ? courts : [1], next(2) === 0 ? HOUR : TIMED, options.days.map((_d, i) => i));
      });

      const placedBy: Record<string, number> = {};

      for (const courtSharing of [SEQUENTIAL, ALTERNATE, BATCHED]) {
        const withMode = { ...options, courtSharing };
        const outcome = scheduleMatchesPlain(divisions, withMode);

        expect(conflictsOf(outcome.placed, allMatches(divisions), options, divisions)).toEqual([]);
        expect(scheduleMatchesPlain([...divisions].reverse(), withMode)).toEqual(outcome);
        expect(outcome.placed.length + outcome.unplaced.length).toBe(allMatches(divisions).length);
        placedBy[courtSharing.mode + String(courtSharing.fillIdleCourts)] = outcome.placed.length;
      }

      expect(placedBy.alternatefalse).toBeGreaterThanOrEqual(placedBy.alternatetrue);
    }
  });
});
