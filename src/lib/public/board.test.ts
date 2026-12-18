import { describe, expect, it } from 'vitest';

import type { Team } from '@/lib/engine';
import type { EventSchedule } from '@/lib/divisions/types';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { StageEntryRecord } from '@/lib/stages/repository';
import { matchRef } from '@/lib/stages/schedule';
import type { TeamRecord } from '@/lib/teams/repository';

import {
  boardProgress,
  canonicalPublicBoardHref,
  findChampion,
  isPublicSlug,
  parsePublicBoardSelection,
  parsePublicBoardView,
  PUBLIC_BOARD_VIEWS,
  scopePublicDivision,
} from './board';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

const TEAMS: Team[] = [
  { id: 't1', name: '甲隊', org: null, seed: 1 },
  { id: 't2', name: '乙隊', org: null, seed: 2 },
  { id: 't3', name: '丙隊', org: null, seed: 3 },
  { id: 't4', name: '丁隊', org: null, seed: 4 },
];

function stage(overrides: Partial<StageRecord> & { id: string }): StageRecord {
  const format = overrides.format ?? 'round_robin';

  return {
    stageOrder: 1,
    name: '預賽',
    format,
    config: {
      format,
      pointsToWin: 13,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
      advanceCount: null,
    },
    divisionId: 'div-1',
    status: 'active',
    ...overrides,
  };
}

function match(overrides: Partial<MatchRecord> & { matchKey: string; stageId: string }): MatchRecord {
  return {
    id: `${overrides.stageId}-${overrides.matchKey}`,
    roundNo: 1,
    groupNo: null,
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    matchNo: null,
    courtNo: 1,
    scheduledAt: '2026-08-01T09:00:00+08:00',
    exactTime: true,
    conditional: false,
    status: 'pending',
    ...overrides,
  };
}

/** A played, finished match. */
function played(
  overrides: Partial<MatchRecord> & { matchKey: string; stageId: string },
): MatchRecord {
  return match({ status: 'done', ...overrides });
}

const PUBLIC_SCHEDULE: Pick<EventSchedule, 'days' | 'divisions'> = {
  days: [
    {
      id: 'day-1',
      date: '2026-08-01',
      dayOrder: 1,
      startMinute: 540,
      endMinute: 1440,
      breaks: [],
    },
    {
      id: 'day-2',
      date: '2026-08-02',
      dayOrder: 2,
      startMinute: 540,
      endMinute: 1440,
      breaks: [],
    },
  ],
  divisions: [
    { id: 'division-b', divisionOrder: 2, name: '女子組', courtNos: [], dayIndexes: [], dayWindows: [] },
    { id: 'division-a', divisionOrder: 1, name: '男子組', courtNos: [], dayIndexes: [], dayWindows: [] },
  ],
};

// ---------------------------------------------------------------------------

describe('isPublicSlug', () => {
  it('accepts what the database accepts', () => {
    expect(isPublicSlug('summer-cup-a3k9xz')).toBe(true);
    expect(isPublicSlug('abcdef')).toBe(true);
  });

  it('rejects anything the check constraint would', () => {
    expect(isPublicSlug('short')).toBe(false);
    expect(isPublicSlug('Has-Capitals')).toBe(false);
    expect(isPublicSlug('has space')).toBe(false);
    expect(isPublicSlug('../../etc/passwd')).toBe(false);
    expect(isPublicSlug('a'.repeat(65))).toBe(false);
    expect(isPublicSlug('')).toBe(false);
  });
});

describe('public board URL selection', () => {
  it('distinguishes a valid explicit division from the default first division', () => {
    for (const view of ['bracket', 'standings']) {
      expect(parsePublicBoardSelection({ view }, PUBLIC_SCHEDULE)).toMatchObject({
        divisionOrder: 1, divisionId: 'division-a', hasUrlDivision: false,
      });
      expect(parsePublicBoardSelection({ view, d: '99' }, PUBLIC_SCHEDULE)).toMatchObject({
        divisionOrder: 1, divisionId: 'division-a', hasUrlDivision: false,
      });
      expect(parsePublicBoardSelection({ view, d: '1' }, PUBLIC_SCHEDULE)).toMatchObject({
        divisionOrder: 1, divisionId: 'division-a', hasUrlDivision: true,
      });
    }
  });

  it('resolves only exact scalar canonical orders', () => {
    expect(parsePublicBoardSelection({}, PUBLIC_SCHEDULE)).toMatchObject({
      view: 'now',
      divisionOrder: null,
      divisionId: null,
      dayIndex: 0,
      dayOrder: 1,
    });
    expect(
      parsePublicBoardSelection({ view: 'bracket', d: '2', day: '2' }, PUBLIC_SCHEDULE),
    ).toMatchObject({ view: 'bracket', divisionOrder: 2, divisionId: 'division-b', dayIndex: 1 });
    expect(
      parsePublicBoardSelection({ view: ['standings'], d: ['2'], day: ['2'] }, PUBLIC_SCHEDULE),
    ).toMatchObject({ view: 'now', divisionOrder: null, divisionId: null, dayIndex: 0 });
    expect(
      parsePublicBoardSelection({ view: 'standings', d: '02', day: '0' }, PUBLIC_SCHEDULE),
    ).toMatchObject({ view: 'standings', divisionOrder: 1, divisionId: 'division-a', dayIndex: 0 });
    expect(
      parsePublicBoardSelection({ view: 'schedule', d: '99', day: '99' }, PUBLIC_SCHEDULE),
    ).toMatchObject({ view: 'schedule', divisionOrder: null, divisionId: null, dayIndex: 0 });
    expect(
      parsePublicBoardSelection({ view: 'results', d: '2' }, PUBLIC_SCHEDULE),
    ).toMatchObject({ view: 'standings', divisionOrder: 2, divisionId: 'division-b' });
  });

  it('parses the five views and keeps old results links on standings', () => {
    expect(PUBLIC_BOARD_VIEWS).toEqual(['now', 'schedule', 'bracket', 'standings', 'info']);
    for (const view of PUBLIC_BOARD_VIEWS) expect(parsePublicBoardView(view)).toBe(view);
    expect(parsePublicBoardView('results')).toBe('standings');
    for (const unknown of ['RESULTS', 'results ', 'constructor', '__proto__', 'toString', 'finder', '', undefined, null, 3, ['info']]) {
      expect(parsePublicBoardView(unknown)).toBe('now');
    }
  });

  it('keeps d, day and their fallbacks per view', () => {
    // Bracket and standings need one division and fall back to the first.
    expect(parsePublicBoardSelection({ view: 'results' }, PUBLIC_SCHEDULE)).toMatchObject({
      view: 'standings', divisionOrder: 1, divisionId: 'division-a', dayOrder: 1,
    });
    // Info, like now and schedule, treats no division as all of them.
    expect(parsePublicBoardSelection({ view: 'info' }, PUBLIC_SCHEDULE)).toMatchObject({
      view: 'info', divisionOrder: null, divisionId: null, dayIndex: 0,
    });
    expect(parsePublicBoardSelection({ view: 'info', d: '2', day: '2' }, PUBLIC_SCHEDULE)).toMatchObject({
      view: 'info', divisionOrder: 2, divisionId: 'division-b', dayIndex: 1, dayOrder: 2,
    });
    expect(parsePublicBoardSelection({ view: 'nonsense', d: '2', day: '2' }, PUBLIC_SCHEDULE)).toMatchObject({
      view: 'now', divisionOrder: 2, dayOrder: 2,
    });
  });

  it('writes canonical links for the new views and never writes results', () => {
    expect(
      canonicalPublicBoardHref('/p/summer-cup', { view: 'info', divisionOrder: 2, dayOrder: null }, PUBLIC_SCHEDULE),
    ).toBe('/p/summer-cup?view=info&d=2');
    const legacy = parsePublicBoardSelection({ view: 'results', d: '2', day: '2' }, PUBLIC_SCHEDULE);
    expect(canonicalPublicBoardHref('/p/summer-cup', legacy, PUBLIC_SCHEDULE)).toBe(
      '/p/summer-cup?view=standings&d=2&day=2',
    );
  });

  it('serializes trusted view and orders without leaking ids or raw query values', () => {
    expect(
      canonicalPublicBoardHref('/p/summer-cup', {
        view: 'now', divisionOrder: null, dayOrder: null,
      }, PUBLIC_SCHEDULE),
    ).toBe('/p/summer-cup');
    expect(
      canonicalPublicBoardHref('/p/summer-cup?raw=ignored', {
        view: 'standings',
        divisionOrder: 2,
        dayOrder: 2,
      }, PUBLIC_SCHEDULE),
    ).toBe('/p/summer-cup?view=standings&d=2&day=2');
    expect(
      canonicalPublicBoardHref('/p/summer-cup', {
        view: 'schedule',
        divisionOrder: 1,
        dayOrder: 2,
      }, PUBLIC_SCHEDULE),
    ).toBe('/p/summer-cup?view=schedule&d=1&day=2');
    expect(
      canonicalPublicBoardHref('/p/summer-cup', {
        view: 'schedule',
        divisionOrder: 99,
        dayOrder: 99,
      }, PUBLIC_SCHEDULE),
    ).toBe('/p/summer-cup?view=schedule');
  });
});

describe('scopePublicDivision', () => {
  const divisionStages = [
    stage({ id: 'a-stage', divisionId: 'a', stageOrder: 1, format: 'single_elim' }),
    stage({ id: 'b-stage', divisionId: 'b', stageOrder: 1, format: 'single_elim' }),
  ];
  const divisionTeams: TeamRecord[] = [
    { id: 'a1', divisionId: 'a', name: '甲冠軍', org: null, seed: 1, teamNo: 1, ...EMPTY_TEAM_STAFF },
    { id: 'a2', divisionId: 'a', name: '甲亞軍', org: null, seed: 2, teamNo: 2, ...EMPTY_TEAM_STAFF },
    { id: 'b1', divisionId: 'b', name: '乙冠軍', org: null, seed: 1, teamNo: 1, ...EMPTY_TEAM_STAFF },
    { id: 'b2', divisionId: 'b', name: '乙亞軍', org: null, seed: 2, teamNo: 2, ...EMPTY_TEAM_STAFF },
  ];
  const divisionMatches = [
    played({
      stageId: 'a-stage',
      matchKey: 'se:r1:m1',
      teamAId: 'a1',
      teamBId: 'a2',
      scoreA: 13,
      scoreB: 5,
    }),
    played({
      stageId: 'b-stage',
      matchKey: 'se:r1:m1',
      teamAId: 'b1',
      teamBId: 'b2',
      scoreA: 13,
      scoreB: 4,
    }),
    // A match whose stage is not in either trusted division.
    played({
      stageId: 'orphan-stage',
      matchKey: 'se:r1:m1',
      teamAId: 'a1',
      teamBId: 'b1',
      scoreA: 13,
      scoreB: 0,
    }),
  ];
  const divisionEntries: StageEntryRecord[] = [
    { stageId: 'a-stage', teamId: 'a1', groupNo: null, seedInStage: 1 },
    { stageId: 'b-stage', teamId: 'b1', groupNo: null, seedInStage: 1 },
    { stageId: 'orphan-stage', teamId: 'a1', groupNo: null, seedInStage: 1 },
  ];

  it('filters stages, matches, entries and teams by exact division scope', () => {
    const scoped = scopePublicDivision({
      divisionId: 'a',
      stages: divisionStages,
      matches: divisionMatches,
      teams: divisionTeams,
      entries: divisionEntries,
    });

    expect(scoped.stages.map((entry) => entry.id)).toEqual(['a-stage']);
    expect(scoped.matches.map((entry) => entry.stageId)).toEqual(['a-stage']);
    expect(scoped.entries.map((entry) => entry.stageId)).toEqual(['a-stage']);
    expect(scoped.teams.map((entry) => entry.id)).toEqual(['a1', 'a2']);
  });

  it('keeps same-order, same-key champions independent', () => {
    const a = scopePublicDivision({
      divisionId: 'a',
      stages: divisionStages,
      matches: divisionMatches,
      teams: divisionTeams,
      entries: divisionEntries,
    });
    const b = scopePublicDivision({
      divisionId: 'b',
      stages: divisionStages,
      matches: divisionMatches,
      teams: divisionTeams,
      entries: divisionEntries,
    });

    expect(findChampion(a)).toEqual({ stageName: '預賽', teamName: '甲冠軍' });
    expect(findChampion(b)).toEqual({ stageName: '預賽', teamName: '乙冠軍' });
  });
});

// ---------------------------------------------------------------------------

describe('findChampion — elimination finals', () => {
  const bracket = stage({ id: 'ko', stageOrder: 2, name: '決賽', format: 'single_elim' });

  const semis = [
    played({
      stageId: 'ko',
      matchKey: 'se:r1:m1',
      teamAId: 't1',
      teamBId: 't2',
      scoreA: 13,
      scoreB: 7,
    }),
    played({
      stageId: 'ko',
      matchKey: 'se:r1:m2',
      teamAId: 't3',
      teamBId: 't4',
      scoreA: 6,
      scoreB: 13,
    }),
  ];

  it('names the winner of the final once it has been played', () => {
    const champion = findChampion({
      stages: [bracket],
      matches: [
        ...semis,
        played({
          stageId: 'ko',
          matchKey: 'se:r2:m1',
          roundNo: 2,
          teamAId: 't1',
          teamBId: 't4',
          scoreA: 13,
          scoreB: 9,
        }),
      ],
      teams: TEAMS,
      entries: [],
    });

    expect(champion).toEqual({ stageName: '決賽', teamName: '甲隊' });
  });

  it('names nobody while the final is unplayed', () => {
    const champion = findChampion({
      stages: [bracket],
      matches: [
        ...semis,
        match({ stageId: 'ko', matchKey: 'se:r2:m1', roundNo: 2, teamAId: 't1', teamBId: 't4' }),
      ],
      teams: TEAMS,
      entries: [],
    });

    expect(champion).toBeNull();
  });

  it('reads the champion off the last stage that has matches, not the last stage', () => {
    const qualifying = stage({ id: 'rr', stageOrder: 1, name: '預賽' });
    const unplayedFinal = stage({
      id: 'later',
      stageOrder: 3,
      name: '總決賽',
      format: 'single_elim',
    });

    const champion = findChampion({
      stages: [qualifying, bracket, unplayedFinal],
      matches: [
        played({
          stageId: 'rr',
          matchKey: 'rr:g1:r1:m1',
          teamAId: 't1',
          teamBId: 't2',
          scoreA: 13,
          scoreB: 3,
        }),
        ...semis,
        played({
          stageId: 'ko',
          matchKey: 'se:r2:m1',
          roundNo: 2,
          teamAId: 't1',
          teamBId: 't4',
          scoreA: 13,
          scoreB: 9,
        }),
      ],
      teams: TEAMS,
      entries: [],
    });

    expect(champion).toEqual({ stageName: '決賽', teamName: '甲隊' });
  });

  it('says nothing at all when no stage has been drawn', () => {
    expect(
      findChampion({ stages: [bracket], matches: [], teams: TEAMS, entries: [] }),
    ).toBeNull();
  });
});

describe('findChampion — table finals', () => {
  const final = stage({ id: 'rr', stageOrder: 1, name: '循環賽', format: 'round_robin' });

  const fixture = (
    key: string,
    a: string,
    b: string,
    scoreA: number | null,
    scoreB: number | null,
  ): MatchRecord =>
    match({
      stageId: 'rr',
      matchKey: key,
      teamAId: a,
      teamBId: b,
      scoreA,
      scoreB,
      status: scoreA === null ? 'pending' : 'done',
    });

  it('crowns the top of a finished single table', () => {
    const champion = findChampion({
      stages: [final],
      matches: [
        fixture('rr:g1:r1:m1', 't1', 't2', 13, 4),
        fixture('rr:g1:r2:m1', 't1', 't3', 13, 6),
        fixture('rr:g1:r3:m1', 't2', 't3', 13, 11),
      ],
      teams: TEAMS.slice(0, 3),
      entries: [],
    });

    expect(champion).toEqual({ stageName: '循環賽', teamName: '甲隊' });
  });

  it('refuses to crown anyone while a match is outstanding', () => {
    const champion = findChampion({
      stages: [final],
      matches: [
        fixture('rr:g1:r1:m1', 't1', 't2', 13, 4),
        fixture('rr:g1:r2:m1', 't1', 't3', 13, 6),
        fixture('rr:g1:r3:m1', 't2', 't3', null, null),
      ],
      teams: TEAMS.slice(0, 3),
      entries: [],
    });

    expect(champion).toBeNull();
  });

  it('refuses to pick one of two teams that every tiebreaker leaves level', () => {
    /*
     * 甲 and 丙 each win once, by the same margin, scoring the same, and they
     * never meet — so 勝場數, 小分差, 得分 and 對戰成績 all come out equal and
     * `computeStandings` gives them the same rank. Naming one of them would be
     * inventing a result the tournament did not produce.
     */
    const champion = findChampion({
      stages: [final],
      matches: [
        fixture('rr:g1:r1:m1', 't1', 't2', 13, 7),
        fixture('rr:g1:r1:m2', 't3', 't4', 13, 7),
      ],
      teams: TEAMS,
      entries: [],
    });

    expect(champion).toBeNull();
  });

  it('crowns nobody in a grouped final: each group has its own first place', () => {
    const grouped = stage({
      id: 'rr',
      stageOrder: 1,
      name: '分組賽',
      format: 'round_robin',
      config: {
        format: 'round_robin',
        pointsToWin: 13,
        time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
        groupCount: 2,
        advanceCount: null,
      },
    });

    const champion = findChampion({
      stages: [grouped],
      matches: [
        match({
          stageId: 'rr',
          matchKey: 'rr:g1:r1:m1',
          groupNo: 1,
          teamAId: 't1',
          teamBId: 't2',
          scoreA: 13,
          scoreB: 4,
          status: 'done',
        }),
        match({
          stageId: 'rr',
          matchKey: 'rr:g2:r1:m1',
          groupNo: 2,
          teamAId: 't3',
          teamBId: 't4',
          scoreA: 13,
          scoreB: 4,
          status: 'done',
        }),
      ],
      teams: TEAMS,
      entries: [
        { stageId: 'rr', teamId: 't1', groupNo: 1 },
        { stageId: 'rr', teamId: 't2', groupNo: 1 },
        { stageId: 'rr', teamId: 't3', groupNo: 2 },
        { stageId: 'rr', teamId: 't4', groupNo: 2 },
      ],
    });

    expect(champion).toBeNull();
  });
});

// ---------------------------------------------------------------------------

describe('boardProgress', () => {
  it('keeps counts but waits for provisional standings, preserving the optional default', () => {
    const matches = [played({ stageId: 's', matchKey: 'a', scoreA: 13, scoreB: 5 })];
    expect(boardProgress(matches)).toEqual({ playable: 1, finished: 1, complete: true });
    expect(boardProgress(matches, new Set(), [{ provisional: false }]).complete).toBe(true);
    expect(boardProgress(matches, new Set(), [{ provisional: false }, { provisional: true }]))
      .toEqual({ playable: 1, finished: 1, complete: false });
  });
  it('counts only the matches somebody plays', () => {
    const progress = boardProgress([
      played({ stageId: 's', matchKey: 'a', scoreA: 13, scoreB: 5 }),
      match({ stageId: 's', matchKey: 'b' }),
      // A walkover: no court, no time, nobody plays it.
      match({ stageId: 's', matchKey: 'c', courtNo: null, scheduledAt: null, teamAId: 't1' }),
    ]);

    expect(progress).toEqual({ playable: 2, finished: 1, complete: false });
  });

  it('is complete when every playable match has a result', () => {
    const progress = boardProgress([
      played({ stageId: 's', matchKey: 'a', scoreA: 13, scoreB: 5 }),
      played({ stageId: 's', matchKey: 'b', scoreA: 7, scoreB: 13 }),
      match({ stageId: 's', matchKey: 'c', courtNo: null, scheduledAt: null }),
    ]);

    expect(progress).toEqual({ playable: 2, finished: 2, complete: true });
  });

  it('stays incomplete while a later Swiss round has an unpaired reservation', () => {
    const progress = boardProgress([
      played({
        stageId: 'swiss',
        matchKey: 'swiss:r1:m1',
        matchNo: 1,
        scoreA: 13,
        scoreB: 5,
      }),
      match({
        stageId: 'swiss',
        matchKey: 'swiss:r2:m1',
        roundNo: 2,
        matchNo: 2,
      }),
    ]);

    expect(progress).toEqual({ playable: 1, finished: 1, complete: false });
  });

  it('excludes unpaired Swiss reservation slots but counts a filled reservation', () => {
    const progress = boardProgress([
      match({
        stageId: 'swiss',
        matchKey: 'swiss:r2:m1',
        roundNo: 2,
        matchNo: 10,
      }),
      match({
        stageId: 'swiss',
        matchKey: 'swiss:r2:m2',
        roundNo: 2,
        matchNo: 11,
        teamAId: 't1',
        teamBId: 't2',
      }),
    ]);

    expect(progress).toEqual({ playable: 1, finished: 0, complete: false });
  });

  it('excludes a runtime-voided reset final from public progress', () => {
    const progress = boardProgress(
      [
        played({ stageId: 'de', matchKey: 'de:gf:1', scoreA: 13, scoreB: 7 }),
        match({ stageId: 'de', matchKey: 'de:gf:2' }),
      ],
      new Set([matchRef('de', 'de:gf:2')]),
    );

    expect(progress).toEqual({ playable: 1, finished: 1, complete: true });
  });

  it('is not complete before anything has been drawn', () => {
    expect(boardProgress([])).toEqual({ playable: 0, finished: 0, complete: false });
  });
});

describe('schedule division selection', () => {
  const divisions = [
    { id: 'division-c', divisionOrder: 3 },
    ...PUBLIC_SCHEDULE.divisions,
  ];
  const single = { days: [], divisions: [divisions[2]] };

  it.each([
    ['all', '1', []],
    ['all', undefined, []],
    ['3,1,3', '2', ['division-a', 'division-c']],
    ['2', '1', ['division-b']],
    ['2', undefined, ['division-b']],
    ['2,,01,-1,division-a,99', '1', ['division-b']],
    ['', '1', []],
    ['0,01,99', '1', []],
    ['division-a', '2', []],
    [['1'], '2', ['division-b']],
    [['1', '2'], undefined, []],
    [undefined, undefined, []],
    [undefined, '1', ['division-a']],
  ] as const)('resolves sd=%j with d=%s', (sd, d, expected) => {
    const selection = parsePublicBoardSelection({ view: 'schedule', sd, d }, { days: [], divisions });
    expect(selection.scheduleDivisionIds).toEqual(expected);
    expect(selection.divisionOrder).toBe(d ? Number(d) : null);
    expect(selection.hasUrlDivision).toBe(d !== undefined);
  });

  it('normalizes explicit full sets but preserves a single legacy d', () => {
    const view = 'schedule';
    expect(parsePublicBoardSelection({ view, sd: '1,2' }, PUBLIC_SCHEDULE).scheduleDivisionIds).toEqual([]);
    expect(parsePublicBoardSelection({ view, sd: '1' }, single).scheduleDivisionIds).toEqual([]);
    expect(parsePublicBoardSelection({ view }, single).scheduleDivisionIds).toEqual([]);
    expect(parsePublicBoardSelection({ view, d: '1' }, single).scheduleDivisionIds).toEqual(['division-a']);
  });

  it.each(['now', 'info', 'bracket', 'standings'])('ignores sd on %s', (view) => {
    expect(parsePublicBoardSelection({ view, sd: '2' }, PUBLIC_SCHEDULE).scheduleDivisionIds).toEqual([]);
    expect(parsePublicBoardSelection({ view, d: '1', sd: '2' }, PUBLIC_SCHEDULE).scheduleDivisionIds)
      .toEqual(['division-a']);
  });
});
