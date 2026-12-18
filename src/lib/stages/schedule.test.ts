import { describe, expect, it } from 'vitest';

import { fixtureSchedule } from '@/lib/divisions/fixtures';
import { generateDoubleElimination, generateGroupDoubleElimination, generateSingleElimination } from '@/lib/engine';
import { defaultStageConfig } from './config';
import { placeholderEntrants } from './types';

import type { MatchRecord, StageRecord } from './types';
import {
  buildScheduleGrid,
  derivePlaceholderLabels,
  describeMatchWithFixture,
  describeScheduleOverlap,
  eventMinute,
  findScheduleConflicts,
  formatScheduledTime,
  isUnplayed,
  matchRef,
  placedMatches,
  playMinutes,
} from './schedule';

const EVENT_DATE = '2026-08-15';

/** `HH:MM` on the event day, in the tournament's own zone. */
function at(clock: string): string {
  return `${EVENT_DATE}T${clock}:00+08:00`;
}

function match(overrides: Partial<MatchRecord> & { id: string }): MatchRecord {
  return {
    stageId: 'stage-1',
    matchKey: 'rr:g1:r1:m1',
    roundNo: 1,
    groupNo: 1,
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    matchNo: null,
    courtNo: 1,
    scheduledAt: at('09:00'),
    exactTime: true,
    conditional: false,
    status: 'pending',
    ...overrides,
  };
}

function stage(overrides: Partial<StageRecord> & { id: string }): StageRecord {
  return {
    stageOrder: 1,
    name: '預賽',
    format: 'round_robin',
    config: {
      format: 'round_robin',
      pointsToWin: 11,
      groupCount: 3,
      advanceCount: 6,
      time: { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 },
    },
    divisionId: 'div-1',
    status: 'draft',
    ...overrides,
  };
}

const SCHEDULE = fixtureSchedule();

/** 場地與比賽日，加上這場賽事的每一個組別——衝突偵測每一次都要這兩個。 */
const EVENT = { resources: SCHEDULE, divisions: SCHEDULE.divisions };

/** 同一場賽事，但當天有午休。 */
const LUNCH_SCHEDULE = fixtureSchedule({
  breaks: [{ startMinute: 12 * 60, durationMinutes: 60, label: '午休' }],
});
const LUNCH_EVENT = { resources: LUNCH_SCHEDULE, divisions: LUNCH_SCHEDULE.divisions };

it.each([
  ['double_elim', '3–4名賽'],
  ['single_elim', '季軍賽'],
] as const)('names a legacy placement match in %s schedule messages', (format, label) => {
  const final = stage({ id: 'final', name: '決賽', format, config: defaultStageConfig(format) });
  const placement = match({ id: 'third', stageId: final.id, matchKey: 'pl:p3-4', groupNo: null });
  expect(describeMatchWithFixture(placement, final.name, new Map(), [final])).toBe(`決賽 · ${label}（待定 vs 待定）`);
});

// ---------------------------------------------------------------------------
// Time formatting — the difference between a court call and a guess
// ---------------------------------------------------------------------------

describe('formatScheduledTime', () => {
  it('prints an exact time as a bare clock', () => {
    expect(formatScheduledTime({ scheduledAt: at('10:30'), exactTime: true })).toBe('10:30');
  });

  it('prefixes 約 when the clock is only a planning estimate', () => {
    expect(formatScheduledTime({ scheduledAt: at('10:30'), exactTime: false })).toBe('約 10:30');
  });

  it('renders midnight as 00:00 rather than 24:00', () => {
    expect(formatScheduledTime({ scheduledAt: at('00:00'), exactTime: true })).toBe('00:00');
  });

  it('reads a UTC timestamp back in the tournament zone', () => {
    // 02:30Z on the same day is 10:30 in Taipei.
    expect(
      formatScheduledTime({ scheduledAt: '2026-08-15T02:30:00Z', exactTime: true }),
    ).toBe('10:30');
  });

  it('has no time to print for a match nobody plays', () => {
    expect(formatScheduledTime({ scheduledAt: null, exactTime: false })).toBeNull();
  });
});

describe('eventMinute', () => {
  it('counts from midnight of the tournament day', () => {
    expect(eventMinute(at('09:00'), EVENT_DATE)).toBe(540);
    expect(eventMinute(at('13:45'), EVENT_DATE)).toBe(825);
  });

  it('keeps counting past midnight instead of wrapping', () => {
    expect(eventMinute(`2026-08-16T01:10:00+08:00`, EVENT_DATE)).toBe(1510);
  });
});

describe('playMinutes', () => {
  it('excludes the changeover buffer from an ends-limited stage', () => {
    // 5 ends × 8 minutes + 10 buffer = 50 occupancy, 40 of it play.
    expect(playMinutes(stage({ id: 's' }))).toBe(40);
  });
});

// ---------------------------------------------------------------------------
// Walkovers
// ---------------------------------------------------------------------------

describe('isUnplayed', () => {
  it('treats a row with neither court nor time as a walkover', () => {
    expect(isUnplayed({ courtNo: null, scheduledAt: null })).toBe(true);
  });

  it('does not treat a placed match as a walkover', () => {
    expect(isUnplayed({ courtNo: 2, scheduledAt: at('09:00') })).toBe(false);
  });
});

describe('placedMatches', () => {
  it('keeps walkovers out entirely', () => {
    const placed = placedMatches(
      [
        match({ id: 'a' }),
        match({ id: 'b', courtNo: null, scheduledAt: null }),
      ],
      EVENT_DATE,
    );

    expect(placed.map((entry) => entry.match.id)).toEqual(['a']);
  });

  it('places nothing when the tournament has no date', () => {
    expect(placedMatches([match({ id: 'a' })], null)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Grid bucketing
// ---------------------------------------------------------------------------

describe('buildScheduleGrid', () => {
  const item = (court: number, minute: number, exact = true) => ({ court, minute, exact });

  it('makes one row per distinct start time, in clock order', () => {
    const grid = buildScheduleGrid([item(1, 600), item(2, 540), item(3, 600)], 3);

    expect(grid.slots.map((slot) => slot.minute)).toEqual([540, 600]);
    expect(grid.slots.map((slot) => slot.label)).toEqual(['09:00', '10:00']);
  });

  it('puts each match in the column of its own court', () => {
    const grid = buildScheduleGrid([item(3, 540), item(1, 540)], 3);

    expect(grid.courts).toEqual([1, 2, 3]);
    expect(grid.slots[0].cells.map((cell) => cell.length)).toEqual([1, 0, 1]);
    expect(grid.slots[0].cells[2][0].court).toBe(3);
  });

  it('always renders a column per configured court, even an unused one', () => {
    const grid = buildScheduleGrid([item(1, 540)], 4);

    expect(grid.courts).toEqual([1, 2, 3, 4]);
    expect(grid.slots[0].cells).toHaveLength(4);
  });

  it('grows a column for a match on a court the tournament no longer has', () => {
    const grid = buildScheduleGrid([item(5, 540)], 3);

    expect(grid.courts).toEqual([1, 2, 3, 4, 5]);
    expect(grid.slots[0].cells[4]).toHaveLength(1);
  });

  it('keeps both matches of a deliberate double-booking in one cell', () => {
    const grid = buildScheduleGrid([item(2, 540), item(2, 540)], 3);

    expect(grid.slots[0].cells[1]).toHaveLength(2);
  });

  it('reads a row as an estimate as soon as any match in it is one', () => {
    const grid = buildScheduleGrid([item(1, 540, true), item(2, 540, false)], 3);

    expect(grid.slots[0].label).toBe('約 09:00');
  });

  it('has no rows at all when nothing is placed', () => {
    expect(buildScheduleGrid([], 3)).toEqual({ courts: [1, 2, 3], slots: [] });
  });
});

// ---------------------------------------------------------------------------
// Placeholder entrants
// ---------------------------------------------------------------------------

describe('derivePlaceholderLabels', () => {
  const qualifying = stage({ id: 'q', stageOrder: 1, name: '預賽' });
  const finals = stage({
    id: 'f',
    stageOrder: 2,
    name: '決賽',
    format: 'double_elim',
    config: {
      format: 'double_elim',
      pointsToWin: 13,
      grandFinal: 'reset',
      advanceCount: null,
      time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    },
  });

  it('names each empty slot after the place that fills it', () => {
    const labels = derivePlaceholderLabels([qualifying, finals]);

    expect(labels.get(matchRef('f', 'de:wb:r1:m1'))).toEqual({
      a: '「預賽」第 1 名',
      b: null,
    });
    expect(labels.get(matchRef('f', 'de:wb:r1:m2'))).toEqual({
      a: '「預賽」第 4 名',
      b: '「預賽」第 5 名',
    });
  });

  it('describes matches whose slots are fed by other matches', () => {
    const labels = derivePlaceholderLabels([qualifying, finals]);

    expect(labels.get(matchRef('f', 'de:wb:r2:m1'))).toEqual({
      a: '勝部 · 第 1 輪 第 1 場 勝隊',
      b: '勝部 · 第 1 輪 第 2 場 勝隊',
    });
  });

  it('says nothing about the first stage, whose entrants are real teams', () => {
    const labels = derivePlaceholderLabels([qualifying, finals]);

    const fromFinals = [...labels.keys()].every((key) => key.startsWith(matchRef('f', '')));

    expect(fromFinals).toBe(true);
    expect(labels.size).toBeGreaterThan(0);
  });

  it('is sorted by stage order, not by the order it is handed the stages', () => {
    expect(derivePlaceholderLabels([finals, qualifying])).toEqual(
      derivePlaceholderLabels([qualifying, finals]),
    );
  });

  it('derives nothing when the previous stage has no advance count', () => {
    const openEnded = stage({
      id: 'q',
      config: { ...qualifying.config, advanceCount: null },
    });

    expect(derivePlaceholderLabels([openEnded, finals]).size).toBe(0);
  });

  it('pairs each later stage with the preceding stage in the same division', () => {
    const aQualifying = stage({
      id: 'a-qualifying',
      divisionId: 'div-a',
      name: 'A 預賽',
    });
    const bQualifying = stage({
      id: 'b-qualifying',
      divisionId: 'div-b',
      name: 'B 預賽',
      config: { ...qualifying.config, advanceCount: null },
    });
    const aFinal = stage({
      ...finals,
      id: 'a-final',
      divisionId: 'div-a',
      stageOrder: 2,
      name: 'A 決賽',
    });

    const labels = derivePlaceholderLabels([aQualifying, bQualifying, aFinal]);
    const finalLabels = [...labels.entries()].filter(([ref]) =>
      ref.startsWith(matchRef(aFinal.id, '')),
    );

    const qualifierLabels = finalLabels
      .flatMap(([, slots]) => [slots.a, slots.b])
      .filter((label): label is string => label !== null && label.includes('預賽'));
    expect(qualifierLabels.length).toBeGreaterThan(0);
    expect(qualifierLabels.every((label) => label.includes('A 預賽') && !label.includes('B 預賽'))).toBe(true);
  });

  it('uses continued group letters in fixed crossover qualifiers', () => {
    const first = stage({
      id: 'first',
      stageOrder: 1,
      config: { ...qualifying.config, groupCount: 4, advanceCount: 4 },
    });
    const source = stage({
      id: 'source',
      stageOrder: 2,
      format: 'group_double_elim',
      config: {
        ...defaultStageConfig('group_double_elim'),
        groupCount: 2,
        advanceCount: 2,
      },
    });
    const target = stage({
      id: 'target',
      stageOrder: 3,
      format: 'single_elim',
      config: { ...defaultStageConfig('single_elim'), pairingRule: 'crossover-v1' },
    });
    const labels = derivePlaceholderLabels([first, source, target]);

    expect(labels.get(matchRef('target', 'se:r1:m1'))).toEqual({
      a: 'E 組冠軍',
      b: 'F 組冠軍',
    });
  });

  it('labels pending draw and best-next positions before the draw', () => {
    const source = stage({
      id: 'groups',
      config: { ...qualifying.config, groupCount: 3, advanceCount: 6 },
    });
    const drawTarget = stage({
      id: 'draw-target',
      stageOrder: 2,
      format: 'single_elim',
      config: {
        ...defaultStageConfig('single_elim'),
        pairingRule: 'draw-v1',
        byeRule: 'draw',
      },
    });
    const fillTarget = stage({
      ...drawTarget,
      id: 'fill-target',
      config: {
        ...defaultStageConfig('single_elim'),
        pairingRule: 'draw-v1',
        byeRule: 'fill-best-next',
      },
    });
    const drawLabels = derivePlaceholderLabels([source, drawTarget]);
    const fillLabels = derivePlaceholderLabels([source, fillTarget]);

    expect(drawLabels.get(matchRef('draw-target', 'se:r1:m2'))).toEqual({
      a: '上一階段分組亞軍',
      b: '上一階段分組亞軍',
    });
    expect(fillLabels.get(matchRef('fill-target', 'se:r1:m1'))).toEqual({
      a: '上一階段分組冠軍',
      b: '最佳第三名（第 2 順位）',
    });
  });

  it('labels a feeder slot with the source match number and outcome', () => {
    const stageWithBracket = stage({
      id: 'bracket',
      format: 'single_elim',
      config: defaultStageConfig('single_elim'),
    });
    const sourceMatch = match({
      id: 'feed',
      stageId: 'bracket',
      matchKey: 'se:r1:m1',
      matchNo: 12,
      teamAId: 'team-a',
      teamBId: 'team-b',
    });
    const targetMatch = match({
      id: 'target',
      stageId: 'bracket',
      matchKey: 'se:r2:m1',
      roundNo: 2,
      groupNo: null,
      teamAId: null,
      teamBId: null,
      matchNo: 19,
    });
    const secondSourceMatch = match({
      id: 'feed-2',
      stageId: 'bracket',
      matchKey: 'se:r1:m2',
      matchNo: 13,
      teamAId: 'team-c',
      teamBId: 'team-d',
    });
    const labels = derivePlaceholderLabels([stageWithBracket], [sourceMatch, secondSourceMatch, targetMatch]);

    expect(labels.get(matchRef('bracket', 'se:r2:m1'))).toEqual({
      a: '#12勝隊',
      b: '#13勝隊',
    });
  });

  it.each([
    ['single_elim', 'se:r2:m1', 'winner_of', 4],
    ['double_elim', 'de:lb:r1:m1', 'loser_of', 4],
    ['group_double_elim', 'gde:g1:lb:r1:m1', 'loser_of', 8],
    ['placement', 'pl:p3-4', 'loser_of', 8],
  ] as const)('labels %s feeders with their match numbers and outcomes', (format, targetKey, expectedKind, entrantCount) => {
    const config = defaultStageConfig(format === 'placement' ? 'single_elim' : format);
    config.placementScope = 4;
    if (format === 'group_double_elim') config.groupCount = 2;
    const generated = format === 'double_elim'
      ? generateDoubleElimination(placeholderEntrants(entrantCount), config)
      : format === 'group_double_elim'
        ? generateGroupDoubleElimination(placeholderEntrants(entrantCount), config)
        : generateSingleElimination(placeholderEntrants(entrantCount), config);
    const target = generated.matches.find((entry) => entry.key === targetKey);
    expect(target).toBeDefined();
    const sideIndex = [target?.a, target?.b].findIndex((slot) => slot?.kind === expectedKind);
    expect(sideIndex).toBeGreaterThanOrEqual(0);
    const sourceKey = [target?.a, target?.b][sideIndex];
    if (sourceKey?.kind !== 'winner_of' && sourceKey?.kind !== 'loser_of') {
      throw new Error('expected a feeder slot');
    }

    const stageWithBracket = stage({
      id: `generated-${format}`,
      format: format === 'placement' ? 'single_elim' : format,
      config,
    });
    const sourceMatchNo = 73;
    const stageMatches = generated.matches.map((entry, index) => match({
      id: `${stageWithBracket.id}-${index}`,
      stageId: stageWithBracket.id,
      matchKey: entry.key,
      roundNo: entry.round,
      groupNo: /^gde:g(\d+):/.exec(entry.key)?.[1] ? Number(/^gde:g(\d+):/.exec(entry.key)?.[1]) : null,
      teamAId: `team-${(index % entrantCount) + 1}`,
      teamBId: `team-${((index + 1) % entrantCount) + 1}`,
      matchNo: entry.key === sourceKey.matchKey ? sourceMatchNo : index + 1,
    }));
    const labels = derivePlaceholderLabels([stageWithBracket], stageMatches);
    const targetLabels = labels.get(matchRef(stageWithBracket.id, targetKey));
    const outputName = sideIndex === 0 ? targetLabels?.a : targetLabels?.b;
    const outcome = sourceKey.kind === 'winner_of' ? '勝隊' : '敗隊';

    expect(outputName).toBe(`#${sourceMatchNo}${outcome}`);
  });
});

// ---------------------------------------------------------------------------
// Conflicts — translated from the engine, never re-implemented
// ---------------------------------------------------------------------------

describe('findScheduleConflicts', () => {
  const only = stage({ id: 'stage-1' });

  it('finds nothing in a schedule the generator produced', () => {
    const conflicts = findScheduleConflicts({
      stages: [only],
      matches: [
        match({ id: 'a', matchKey: 'rr:g1:r1:m1', courtNo: 1, teamAId: 't1', teamBId: 't2' }),
        match({ id: 'b', matchKey: 'rr:g2:r1:m1', courtNo: 2, teamAId: 't3', teamBId: 't4' }),
      ],
      ...EVENT,
      eventDate: EVENT_DATE,
      teamNames: new Map(),
    });

    expect(conflicts).toEqual([]);
  });

  it('names the court when two matches share one', () => {
    const conflicts = findScheduleConflicts({
      stages: [only],
      matches: [
        match({ id: 'a', matchKey: 'rr:g1:r1:m1', courtNo: 2 }),
        match({ id: 'b', matchKey: 'rr:g2:r1:m1', courtNo: 2 }),
      ],
      ...EVENT,
      eventDate: EVENT_DATE,
      teamNames: new Map(),
    });

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].kind).toBe('court_double_booked');
    expect(conflicts[0].message).toContain('場地 2');
    expect(conflicts[0].message).toContain('預賽');
  });

  it('names the fixtures, because two matches of one round read alike', () => {
    const conflicts = findScheduleConflicts({
      stages: [only],
      matches: [
        match({ id: 'a', matchKey: 'rr:g1:r1:m1', courtNo: 1, teamAId: 't1', teamBId: 't2' }),
        match({ id: 'b', matchKey: 'rr:g1:r1:m2', courtNo: 1, teamAId: 't3', teamBId: 't4' }),
      ],
      ...EVENT,
      eventDate: EVENT_DATE,
      teamNames: new Map([
        ['t1', '紅隊'],
        ['t2', '藍隊'],
        ['t3', '黃隊'],
        ['t4', '綠隊'],
      ]),
    });

    // Both are `A 組 · 第 1 輪`; only the teams tell a director which to move.
    expect(conflicts[0].message).toContain('紅隊 vs 藍隊');
    expect(conflicts[0].message).toContain('黃隊 vs 綠隊');
  });

  it('names the team when one is booked twice at once', () => {
    const conflicts = findScheduleConflicts({
      stages: [only],
      matches: [
        match({ id: 'a', matchKey: 'rr:g1:r1:m1', courtNo: 1, teamAId: 't1', teamBId: 't2' }),
        match({ id: 'b', matchKey: 'rr:g2:r1:m1', courtNo: 2, teamAId: 't1', teamBId: 't3' }),
      ],
      ...EVENT,
      eventDate: EVENT_DATE,
      teamNames: new Map([['t1', '紅隊']]),
    });

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].kind).toBe('team_double_booked');
    expect(conflicts[0].message).toContain('紅隊');
  });

  it('does not confuse the same match key in two different stages', () => {
    const finals = stage({ id: 'stage-2', stageOrder: 2, name: '決賽' });

    const conflicts = findScheduleConflicts({
      stages: [only, finals],
      matches: [
        match({ id: 'a', stageId: 'stage-1', courtNo: 1, teamAId: 't1', teamBId: 't2' }),
        match({ id: 'b', stageId: 'stage-2', courtNo: 2, teamAId: 't3', teamBId: 't4' }),
      ],
      ...EVENT,
      eventDate: EVENT_DATE,
      teamNames: new Map(),
    });

    expect(conflicts).toEqual([]);
  });

  it('reports a match parked inside the break', () => {
    const conflicts = findScheduleConflicts({
      stages: [only],
      matches: [match({ id: 'a', scheduledAt: at('12:15') })],
      ...LUNCH_EVENT,
      eventDate: EVENT_DATE,
      teamNames: new Map(),
    });

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].kind).toBe('inside_break');
    expect(conflicts[0].message).toContain('午休');
  });

  it('ignores walkovers, which occupy nothing', () => {
    const conflicts = findScheduleConflicts({
      stages: [only],
      matches: [
        match({ id: 'a', courtNo: null, scheduledAt: null, teamAId: 't1' }),
        match({ id: 'b', courtNo: null, scheduledAt: null, teamAId: 't1' }),
      ],
      ...EVENT,
      eventDate: EVENT_DATE,
      teamNames: new Map(),
    });

    expect(conflicts).toEqual([]);
  });

  it.each([
    ['12:15', '次日午休'],
    ['12:40', '次日午休'],
    ['13:10', '場地保養'],
    ['14:10', null],
    ['14:45', '休息時間'],
    ['15:00', null],
    ['11:55', '次日午休'],
  ])('names the actual second-day break at %s', (clock, label) => {
    const resources = fixtureSchedule({
      breaks: [{ startMinute: 720, durationMinutes: 60, label: '首日午休' }],
      extraDays: [{ date: '2026-08-17', dayOrder: 2, startMinute: 480, endMinute: 1020, breaks: [
        { startMinute: 890, durationMinutes: 10, label: '  ' },
        { startMinute: 790, durationMinutes: 15, label: '場地保養' },
        { startMinute: 720, durationMinutes: 60, label: '次日午休' },
      ] }],
    });
    const conflicts = findScheduleConflicts({
      stages: [only], matches: [match({ id: 'a', scheduledAt: `2026-08-17T${clock}:00+08:00` })],
      resources, divisions: resources.divisions, eventDate: EVENT_DATE, teamNames: new Map(),
    });
    if (label === null) expect(conflicts).toEqual([]);
    else {
      expect(conflicts).toHaveLength(1);
      expect(conflicts[0]).toMatchObject({ kind: 'inside_break', message: expect.stringContaining(`排在${label}裡面`) });
    }
  });
});


describe('named court overlap', () => {
  it.each([
    [null, '場地 1 的佔用時間重疊'],
    ['中央球場  ', '中央球場的佔用時間重疊'],
  ])('formats the court clause for the name %s', (name, courtClause) => {
    const resources = fixtureSchedule({ courtCount: 1 });
    const division = resources.divisions[0];
    const stageRecord = stage({ id: 'stage-1', divisionId: division.id });
    const collision = describeScheduleOverlap('court_overlap',
      match({ id: 'a', matchNo: 1 }), match({ id: 'b', matchNo: 2 }), {
        stages: [stageRecord],
        divisions: [{ ...division, name: '甲組' }],
        teamNames: new Map(),
        resources: { ...resources, courts: [{ ...resources.courts[0], name }] },
      });
    expect(collision).toBe(`場次 1（甲組）與場次 2（甲組）在${courtClause}。`);
  });
});
