import { describe, expect, it } from 'vitest';

import { fixtureSchedule } from '@/lib/divisions/fixtures';
import { BYE_TEAM_ID, generateSingleElimination, type Team } from '@/lib/engine';

import { planAdvancement } from './advance';
import { generateTournamentSchedule } from './generate';
import { planStagePropagation } from './propagate';
import { matchRef } from './schedule';
import {
  buildStageStandings,
  classifyMatch,
  countOutstanding,
  endTotals,
  markAdvancement,
  readEndScores,
  splitAdvancement,
  statusFor,
  toMatchResults,
  writeEndScores,
} from './results';
import type { MatchRecord, StageRecord } from './types';

const STAGE_ID = 'stage-1';

function match(overrides: Partial<MatchRecord> & { matchKey: string }): MatchRecord {
  return {
    id: `id-${overrides.matchKey}`,
    stageId: STAGE_ID,
    roundNo: 1,
    groupNo: null,
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    matchNo: null,
    // A placed match: the scheduler gave it a court and a time.
    courtNo: 1,
    scheduledAt: '2026-08-01T09:00:00+08:00',
    exactTime: true,
    conditional: false,
    status: 'pending',
    ...overrides,
  };
}

/** The shape `toMatchRows` writes for a walkover: no court, no time. */
function walkover(overrides: Partial<MatchRecord> & { matchKey: string }): MatchRecord {
  return match({ ...overrides, courtNo: null, scheduledAt: null });
}

function stage(overrides: Partial<StageRecord> = {}): StageRecord {
  return {
    id: STAGE_ID,
    stageOrder: 1,
    name: '預賽',
    format: 'round_robin',
    config: {
      format: 'round_robin',
      pointsToWin: 13,
      time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
      groupCount: 1,
      advanceCount: null,
    },
    divisionId: 'div-1',
    status: 'active',
    ...overrides,
  };
}

const TEAMS: Team[] = [
  { id: 't1', name: '甲隊', org: null, seed: 1 },
  { id: 't2', name: '乙隊', org: null, seed: 2 },
  { id: 't3', name: '丙隊', org: null, seed: 3 },
  { id: 't4', name: '丁隊', org: null, seed: 4 },
];

// ---------------------------------------------------------------------------
// The seam: a NULL team column means two different things
// ---------------------------------------------------------------------------

describe('classifyMatch — bye vs unresolved', () => {
  it('reads a null side with no court and no time as a bye', () => {
    expect(classifyMatch(walkover({ matchKey: 'se:r1:m1', teamAId: 't1' }))).toEqual({
      kind: 'bye',
      winnerTeamId: 't1',
    });
  });

  it('reads it as a bye whichever side the team is on', () => {
    expect(classifyMatch(walkover({ matchKey: 'se:r1:m1', teamBId: 't2' }))).toEqual({
      kind: 'bye',
      winnerTeamId: 't2',
    });
  });

  it('reads a null side on a placed match as an unresolved slot', () => {
    expect(classifyMatch(match({ matchKey: 'se:r2:m1', teamAId: 't1' }))).toEqual({
      kind: 'awaiting',
    });
  });

  it('reads a placed match with both sides null as unresolved, not as a bye', () => {
    expect(classifyMatch(match({ matchKey: 'se:r2:m1' }))).toEqual({ kind: 'awaiting' });
  });

  it('refuses to call a walkover a bye when nobody is standing on it', () => {
    // A bye inside a stage drawn against placeholder qualifiers: real, but the
    // free pass belongs to a team the previous stage has not produced yet.
    expect(classifyMatch(walkover({ matchKey: 'se:r1:m1' }))).toEqual({ kind: 'awaiting' });
  });

  it('never reads a round-robin row as a bye, whatever its placement', () => {
    // `generateRoundRobin` emits no row at all for the bye seat, so a null
    // column on an `rr:` key can only be a stage waiting on qualifiers.
    expect(classifyMatch(walkover({ matchKey: 'rr:g1:r1:m1', teamAId: 't1' }))).toEqual({
      kind: 'awaiting',
    });
  });

  it('reads both sides present as playable', () => {
    expect(classifyMatch(match({ matchKey: 'rr:g1:r1:m1', teamAId: 't1', teamBId: 't2' }))).toEqual(
      { kind: 'playable', teamAId: 't1', teamBId: 't2' },
    );
  });
});

describe('toMatchResults', () => {
  it('emits a bye as a BYE_TEAM_ID result straight away', () => {
    const results = toMatchResults([walkover({ matchKey: 'se:r1:m1', teamAId: 't1' })]);

    expect(results).toHaveLength(1);
    expect(results[0].teamAId).toBe('t1');
    expect(results[0].teamBId).toBe(BYE_TEAM_ID);
  });

  it('emits nothing for an unresolved slot', () => {
    expect(toMatchResults([match({ matchKey: 'se:r2:m1', teamAId: 't1' })])).toEqual([]);
  });

  it('emits nothing for a playable match that is not done yet', () => {
    expect(
      toMatchResults([
        match({ matchKey: 'rr:g1:r1:m1', teamAId: 't1', teamBId: 't2', scoreA: 6, scoreB: 4, status: 'playing' }),
      ]),
    ).toEqual([]);
  });

  it('emits a finished match with its scores', () => {
    const results = toMatchResults([
      match({
        matchKey: 'rr:g1:r1:m1',
        teamAId: 't1',
        teamBId: 't2',
        scoreA: 13,
        scoreB: 7,
        status: 'done',
      }),
    ]);

    expect(results).toEqual([
      { key: expect.any(String), teamAId: 't1', teamBId: 't2', scoreA: 13, scoreB: 7 },
    ]);
  });

  it('keys results per stage, so two stages cannot collide on rr:g1:r1:m1', () => {
    const results = toMatchResults([
      match({ matchKey: 'rr:g1:r1:m1', teamAId: 't1', teamBId: 't2', scoreA: 13, scoreB: 7, status: 'done' }),
      match({
        matchKey: 'rr:g1:r1:m1',
        stageId: 'stage-2',
        teamAId: 't3',
        teamBId: 't4',
        scoreA: 13,
        scoreB: 2,
        status: 'done',
      }),
    ]);

    expect(new Set(results.map((result) => result.key)).size).toBe(2);
  });

  it('gives a bye a win with no points, so it cannot inflate point difference', () => {
    const standings = buildStageStandings({ manualRankings: [],
      stage: stage({ format: 'single_elim', config: { ...stage().config, format: 'single_elim' } }),
      matches: [walkover({ matchKey: 'se:r1:m1', teamAId: 't1' })],
      teams: TEAMS,
      entries: [],
    });

    const row = standings.tables[0].standings.find((entry) => entry.teamId === 't1');

    expect(row).toMatchObject({ played: 1, won: 1, pointsFor: 0, pointsAgainst: 0, pointsDiff: 0 });
  });

  it('does not award a free win for an unresolved bracket slot', () => {
    const standings = buildStageStandings({ manualRankings: [],
      stage: stage({ format: 'single_elim', config: { ...stage().config, format: 'single_elim' } }),
      // Same shape as the bye above, except the scheduler placed it — so a real
      // team is still coming and nobody has won anything.
      matches: [match({ matchKey: 'se:r2:m1', teamAId: 't1' })],
      teams: TEAMS,
      entries: [],
    });

    const row = standings.tables[0].standings.find((entry) => entry.teamId === 't1');

    expect(row).toMatchObject({ played: 0, won: 0 });
  });

  it('matches the generator: a five-team single elimination has three real byes', () => {
    // The engine's own draw, so the fixture cannot drift from what is generated.
    const bracket = generateSingleElimination(
      [...TEAMS, { id: 't5', name: '戊隊', org: null, seed: 5 }],
      { format: 'single_elim', pointsToWin: 13, time: { mode: 'open', minutes: 45, bufferMinutes: 10 } },
    );

    const byes = bracket.matches.filter((entry) => entry.a.kind === 'bye' || entry.b.kind === 'bye');

    expect(byes.length).toBeGreaterThan(0);

    const rows = bracket.matches.map((entry) =>
      entry.a.kind === 'bye' || entry.b.kind === 'bye'
        ? walkover({
            matchKey: entry.key,
            teamAId: entry.a.kind === 'team' ? entry.a.teamId : null,
            teamBId: entry.b.kind === 'team' ? entry.b.teamId : null,
          })
        : match({
            matchKey: entry.key,
            teamAId: entry.a.kind === 'team' ? entry.a.teamId : null,
            teamBId: entry.b.kind === 'team' ? entry.b.teamId : null,
          }),
    );

    const byeResults = toMatchResults(rows).filter((result) => result.teamBId === BYE_TEAM_ID);

    expect(byeResults).toHaveLength(byes.length);
  });
});

describe('group double-elimination standings', () => {
  it('keeps separate tables for the recorded groups', () => {
    const config = { ...stage().config, format: 'group_double_elim' as const, groupCount: 2 };
    const standings = buildStageStandings({ manualRankings: [],
      stage: stage({ format: 'group_double_elim', config }),
      matches: [],
      teams: TEAMS,
      entries: [
        { teamId: 't1', groupNo: 1 },
        { teamId: 't2', groupNo: 1 },
        { teamId: 't3', groupNo: 2 },
        { teamId: 't4', groupNo: 2 },
      ],
    });

    expect(standings.tables.map((table) => table.group)).toEqual([1, 2]);
    expect(standings.tables.map((table) => table.standings.map((row) => row.teamId).sort()))
      .toEqual([['t1', 't2'], ['t3', 't4']]);
  });
});

describe('countOutstanding', () => {
  it('counts unresolved and unfinished matches, but not byes', () => {
    expect(
      countOutstanding([
        walkover({ matchKey: 'se:r1:m1', teamAId: 't1' }),
        match({ matchKey: 'se:r1:m2', teamAId: 't2', teamBId: 't3' }),
        match({ matchKey: 'se:r2:m1' }),
        match({
          matchKey: 'se:r1:m3',
          teamAId: 't4',
          teamBId: 't1',
          scoreA: 13,
          scoreB: 5,
          status: 'done',
        }),
      ]),
    ).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Ends
// ---------------------------------------------------------------------------

describe('per-end scores', () => {
  it('derives the totals from the ends', () => {
    expect(endTotals([{ a: 3, b: 0 }, { a: 0, b: 2 }, { a: 1, b: 0 }])).toEqual({ a: 4, b: 2 });
  });

  it('totals an empty match at nil-nil', () => {
    expect(endTotals([])).toEqual({ a: 0, b: 0 });
  });

  it('round-trips through the stored `[[a, b], ...]` shape', () => {
    const ends = [{ a: 3, b: 0 }, { a: 0, b: 6 }];

    expect(readEndScores(writeEndScores(ends))).toEqual(ends);
  });

  it('refuses a malformed blob rather than inventing ends', () => {
    expect(readEndScores(null)).toBeNull();
    expect(readEndScores({ a: 1 } as never)).toBeNull();
    expect(readEndScores([[1]] as never)).toBeNull();
    expect(readEndScores([['3', '0']] as never)).toBeNull();
    expect(readEndScores([[-1, 0]] as never)).toBeNull();
  });
});

describe('statusFor', () => {
  it('finishes a match only when the scores differ', () => {
    expect(statusFor(13, 7, true)).toBe('done');
    expect(statusFor(7, 7, true)).toBe('playing');
    expect(statusFor(13, 7, false)).toBe('playing');
  });
});

// ---------------------------------------------------------------------------
// The advancement line
// ---------------------------------------------------------------------------

describe('splitAdvancement', () => {
  it('gives an ungrouped stage every place outright', () => {
    expect(splitAdvancement(4, 1)).toEqual({ guaranteed: 4, contested: 0 });
  });

  it('divides evenly between groups when it can', () => {
    expect(splitAdvancement(4, 2)).toEqual({ guaranteed: 2, contested: 0 });
    expect(splitAdvancement(8, 4)).toEqual({ guaranteed: 2, contested: 0 });
  });

  it('reports the remainder as contested rather than awarding it', () => {
    expect(splitAdvancement(5, 2)).toEqual({ guaranteed: 2, contested: 1 });
    expect(splitAdvancement(2, 3)).toEqual({ guaranteed: 0, contested: 2 });
  });

  it('treats a zero group count as one table', () => {
    expect(splitAdvancement(4, 0)).toEqual({ guaranteed: 4, contested: 0 });
  });
});

describe('markAdvancement', () => {
  const rank = (teamId: string, rank: number) => ({
    teamId,
    played: 3,
    won: 2,
    lost: 1,
    pointsFor: 30,
    pointsAgainst: 20,
    pointsDiff: 10,
    rank,
  });

  it('puts the top N through when nothing is tied', () => {
    const states = markAdvancement(
      [rank('t1', 1), rank('t2', 2), rank('t3', 3), rank('t4', 4)],
      { guaranteed: 2, contested: 0 },
    );

    expect([...states.values()]).toEqual(['qualified', 'qualified', 'out', 'out']);
  });

  it('does not put a tie through when the tie straddles the line', () => {
    // Two teams share rank 2, so positions 2 and 3 are both theirs and only one
    // place is left. Neither has qualified.
    const states = markAdvancement([rank('t1', 1), rank('t2', 2), rank('t3', 2)], {
      guaranteed: 2,
      contested: 0,
    });

    expect(states.get('t1')).toBe('qualified');
    expect(states.get('t2')).toBe('contending');
    expect(states.get('t3')).toBe('contending');
  });

  it('puts a tie through when the whole cluster fits', () => {
    const states = markAdvancement([rank('t1', 1), rank('t2', 1), rank('t3', 3)], {
      guaranteed: 2,
      contested: 0,
    });

    expect(states.get('t1')).toBe('qualified');
    expect(states.get('t2')).toBe('qualified');
    expect(states.get('t3')).toBe('out');
  });

  it('marks the team in reach of a contested place as contending', () => {
    const states = markAdvancement([rank('t1', 1), rank('t2', 2), rank('t3', 3)], {
      guaranteed: 1,
      contested: 1,
    });

    expect([...states.values()]).toEqual(['qualified', 'contending', 'out']);
  });

  it('marks everyone as contending when no place is decided inside the group', () => {
    const states = markAdvancement([rank('t1', 1), rank('t2', 2), rank('t3', 3)], {
      guaranteed: 0,
      contested: 2,
    });

    expect([...states.values()]).toEqual(['contending', 'contending', 'out']);
  });
});

// ---------------------------------------------------------------------------
// Whole tables
// ---------------------------------------------------------------------------

describe('buildStageStandings', () => {
  const grouped = stage({
    config: {
      format: 'round_robin',
      pointsToWin: 13,
      time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
      groupCount: 2,
      advanceCount: 2,
    },
  });

  const groupedMatches: MatchRecord[] = [
    match({
      matchKey: 'rr:g1:r1:m1',
      groupNo: 1,
      teamAId: 't1',
      teamBId: 't2',
      scoreA: 13,
      scoreB: 4,
      status: 'done',
    }),
    match({
      matchKey: 'rr:g2:r1:m1',
      groupNo: 2,
      teamAId: 't3',
      teamBId: 't4',
      scoreA: 9,
      scoreB: 13,
      status: 'done',
    }),
  ];

  it('produces one table per group', () => {
    const built = buildStageStandings({ manualRankings: [],
      stage: grouped,
      matches: groupedMatches,
      teams: TEAMS,
      entries: [
        { teamId: 't1', groupNo: 1 },
        { teamId: 't2', groupNo: 1 },
        { teamId: 't3', groupNo: 2 },
        { teamId: 't4', groupNo: 2 },
      ],
    });

    expect(built.tables.map((table) => table.group)).toEqual([1, 2]);
    expect(built.tables[0].standings.map((row) => row.teamId)).toEqual(['t1', 't2']);
    expect(built.tables[1].standings.map((row) => row.teamId)).toEqual(['t4', 't3']);
  });

  it('splits the advancement places across the groups', () => {
    const built = buildStageStandings({ manualRankings: [],
      stage: grouped,
      matches: groupedMatches,
      teams: TEAMS,
      entries: [],
    });

    expect(built.tables[0].slots).toEqual({ guaranteed: 1, contested: 0 });
    expect(built.tables[0].advancement.get('t1')).toBe('qualified');
    expect(built.tables[0].advancement.get('t2')).toBe('out');
  });

  it('produces one table when the stage is not grouped', () => {
    const built = buildStageStandings({ manualRankings: [],
      stage: stage(),
      matches: [
        match({
          matchKey: 'rr:g1:r1:m1',
          groupNo: 1,
          teamAId: 't1',
          teamBId: 't2',
          scoreA: 13,
          scoreB: 4,
          status: 'done',
        }),
      ],
      teams: TEAMS,
      entries: [],
    });

    expect(built.tables).toHaveLength(1);
    expect(built.tables[0].group).toBeNull();
  });

  it('is provisional while any match is undecided', () => {
    const built = buildStageStandings({ manualRankings: [],
      stage: stage(),
      matches: [
        ...groupedMatches,
        match({ matchKey: 'rr:g1:r2:m1', groupNo: 1, teamAId: 't1', teamBId: 't2' }),
      ],
      teams: TEAMS,
      entries: [],
    });

    expect(built.provisional).toBe(true);
  });

  it('is not provisional once every match is decided, byes included', () => {
    const built = buildStageStandings({ manualRankings: [],
      stage: stage(),
      matches: [...groupedMatches, walkover({ matchKey: 'se:r1:m1', teamAId: 't1' })],
      teams: TEAMS,
      entries: [],
    });

    expect(built.provisional).toBe(false);
  });

  it('includes a team that has only ever been given a bye', () => {
    const built = buildStageStandings({ manualRankings: [],
      stage: stage({ format: 'swiss', config: { ...stage().config, format: 'swiss' } }),
      matches: [walkover({ matchKey: 'swiss:r1:m3', teamAId: 't4' })],
      teams: TEAMS,
      entries: [{ teamId: 't4', groupNo: null }],
    });

    expect(built.tables[0].standings.map((row) => row.teamId)).toEqual(['t4']);
    expect(built.tables[0].standings[0]).toMatchObject({ played: 1, won: 1 });
  });
});

// ---------------------------------------------------------------------------
// A voided reset grand final
// ---------------------------------------------------------------------------

/**
 * The one match the stage never plays, against the real generators.
 *
 * Under `grandFinal: 'reset'` the winners'-bracket champion needs a single win,
 * so `de:gf:1` going their way ends the stage and `de:gf:2` is never played —
 * yet the stored row keeps the court and time it was drawn with, so nothing that
 * reads placement alone can tell it is over.
 */
function playedDoubleElimination(teamCount: number): {
  stage: StageRecord;
  matches: MatchRecord[];
  teams: Team[];
  voided: Set<string>;
} {
  const teams: Team[] = Array.from({ length: teamCount }, (_unused, index) => ({
    id: `${index + 1}0000000-0000-4000-8000-000000000000`,
    name: `隊伍 ${index + 1}`,
    org: null,
    seed: index + 1,
  }));

  const qualifying: StageRecord = {
    id: 'stage-de',
    stageOrder: 1,
    name: '複賽',
    format: 'double_elim',
    config: {
      format: 'double_elim',
      pointsToWin: 13,
      grandFinal: 'reset',
      placementScope: 4,
      // As many as the field allows, up to the four of the reproduction: the
      // generator refuses a stage that advances everybody.
      advanceCount: Math.min(4, teamCount - 1),
      time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
    },
    divisionId: 'div-1',
    status: 'active',
  };

  const final: StageRecord = {
    ...qualifying,
    id: 'stage-se',
    stageOrder: 2,
    name: '決賽',
    format: 'single_elim',
    config: {
      format: 'single_elim',
      pointsToWin: 13,
      advanceCount: null,
      time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
    },
  };

  // Six courts, not two. This fixture is about advancement, not about time,
  // but the schedule now has to fit inside the day: at 16 teams a reset
  // double elimination is 18 waves of play on two courts, which is 16.5 hours
  // from 09:00 and no longer schedulable. The court count is the one lever
  // that adds capacity without changing which matches exist.
  const schedule = fixtureSchedule({ courtCount: 6 });

  const generated = generateTournamentSchedule({
    tournamentId: 'tournament-1',
    resources: schedule,
    divisions: [{ division: schedule.divisions[0], stages: [qualifying, final], roster: teams }],
  });

  if (!generated.ok) throw new Error(generated.error);

  let matches: MatchRecord[] = generated.stages[0].rows.map((row) => ({
    id: `id-${row.match_key}`,
    stageId: qualifying.id,
    matchKey: row.match_key,
    roundNo: row.round_no,
    groupNo: row.group_no ?? null,
    teamAId: row.team_a_id ?? null,
    teamBId: row.team_b_id ?? null,
    scoreA: null,
    scoreB: null,
    matchNo: row.match_no ?? null,
    courtNo: row.court_no ?? null,
    scheduledAt: row.scheduled_at ?? null,
    exactTime: row.exact_time ?? false,
    conditional: row.conditional ?? false,
    status: 'pending',
  }));

  // Play the stage the way a director would: propagate, score whatever that
  // made playable, repeat. Side A wins every match, so the winners'-bracket
  // champion — side A of `de:gf:1`, fed by the winners' final — takes game one.
  for (let pass = 0; pass < 40; pass += 1) {
    const plan = planStagePropagation(qualifying, matches);
    const voided = new Set(plan.voided);
    const updates = new Map(plan.updates.map((update) => [update.matchId, update]));

    matches = matches.map((entry) => {
      const update = updates.get(entry.id);

      return update === undefined
        ? entry
        : { ...entry, teamAId: update.teamAId, teamBId: update.teamBId };
    });

    const next = matches.find(
      (entry) =>
        !voided.has(matchRef(entry.stageId, entry.matchKey)) &&
        classifyMatch(entry).kind === 'playable' &&
        entry.status !== 'done',
    );

    if (next === undefined) {
      return { stage: qualifying, matches, teams, voided };
    }

    matches = matches.map((entry) =>
      entry.id === next.id
        ? { ...entry, scoreA: 13, scoreB: 7, status: 'done' as const }
        : entry,
    );
  }

  throw new Error('the stage never finished');
}

describe('a reset grand final the winners’ champion made unnecessary', () => {
  const played = playedDoubleElimination(8);

  it('is voided by the propagation plan', () => {
    expect(played.voided).toContain(matchRef(played.stage.id, 'de:gf:2'));
  });

  it('is not counted as an outstanding match', () => {
    // Without the voided set it is: the row still carries a court and a time,
    // so `classifyMatch` reads its two empty columns as `awaiting`.
    expect(countOutstanding(played.matches)).toBe(1);
    expect(countOutstanding(played.matches, played.voided)).toBe(0);
  });

  it('leaves the standings final rather than provisional', () => {
    const built = buildStageStandings({ manualRankings: [],
      stage: played.stage,
      matches: played.matches,
      teams: played.teams,
      entries: played.teams.map((team) => ({ teamId: team.id, groupNo: null })),
      voided: played.voided,
    });

    expect(built.provisional).toBe(false);
    expect(built.tables[0].outstanding).toBe(0);
  });

  it('lets advancement run', () => {
    const built = buildStageStandings({ manualRankings: [],
      stage: played.stage,
      matches: played.matches,
      teams: played.teams,
      entries: played.teams.map((team) => ({ teamId: team.id, groupNo: null })),
      voided: played.voided,
    });

    expect(planAdvancement(built).blockedReason).toBeNull();
    expect(planAdvancement(built).outstanding).toBe(0);
  });
});

describe.each([4, 5, 6, 11, 16])('the same at %i teams', (teamCount) => {
  it('does not leave the stage blocked', () => {
    const played = playedDoubleElimination(teamCount);

    expect(played.voided).toContain(matchRef(played.stage.id, 'de:gf:2'));
    expect(countOutstanding(played.matches, played.voided)).toBe(0);
    expect(
      buildStageStandings({ manualRankings: [],
        stage: played.stage,
        matches: played.matches,
        teams: played.teams,
        entries: played.teams.map((team) => ({ teamId: team.id, groupNo: null })),
        voided: played.voided,
      }).provisional,
    ).toBe(false);
  });
});

describe('buildStageStandings — #67 Swiss ranking', () => {
  // Five teams, three rounds, one bye a round (t5, t4, t2) — the engine test's
  // five-team example with A..E = t1..t5.
  const FIVE: Team[] = ['甲', '乙', '丙', '丁', '戊'].map((name, i) => ({
    id: `t${i + 1}`, name: `${name}隊`, org: null, seed: i + 1,
  }));
  const done = (key: string, a: string, sa: number, sb: number, b: string) =>
    match({ matchKey: key, teamAId: a, teamBId: b, scoreA: sa, scoreB: sb, status: 'done' });
  const matches = [
    done('swiss:r1:m1', 't1', 13, 5, 't2'),
    done('swiss:r1:m2', 't3', 13, 7, 't4'),
    walkover({ matchKey: 'swiss:r1:m3', teamAId: 't5' }),
    done('swiss:r2:m1', 't1', 13, 10, 't3'),
    done('swiss:r2:m2', 't5', 13, 9, 't2'),
    walkover({ matchKey: 'swiss:r2:m3', teamAId: 't4' }),
    done('swiss:r3:m1', 't1', 13, 6, 't4'),
    done('swiss:r3:m2', 't3', 13, 12, 't5'),
    walkover({ matchKey: 'swiss:r3:m3', teamAId: 't2' }),
  ];
  const swissStage = (tiebreakRule?: string) =>
    stage({
      format: 'swiss',
      config: {
        format: 'swiss',
        pointsToWin: 13,
        time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
        roundCount: 3,
        advanceCount: null,
        ...(tiebreakRule === undefined ? {} : { tiebreakRule: tiebreakRule as never }),
      },
    });
  const build = (tiebreakRule?: string) =>
    buildStageStandings({ manualRankings: [], stage: swissStage(tiebreakRule), matches, teams: FIVE, entries: [] }).tables[0];

  it('ranks by the opponent-wins template with values and decidedBy', () => {
    const table = build('swiss-v1:ow.pd.pf.h2h;self=zero;opp=full');
    expect(table.standings.map((s) => [s.teamId, s.rank, s.decidedBy])).toEqual([
      ['t1', 1, 'wins'],
      ['t3', 2, 'opponentWins'],
      ['t5', 3, 'wins'],
      ['t2', 4, 'pointsDiff'],
      ['t4', 5, null],
    ]);
    expect(table.standings[1].tiebreakValues).toEqual([
      { code: 'ow', value: 6 },
      { code: 'pd', value: 4 },
      { code: 'pf', value: 36 },
    ]);
  });

  it('reads rounds from the composite keys for the progressive score', () => {
    const table = build('swiss-v1:prog;self=zero;opp=full');
    expect(Object.fromEntries(table.standings.map((s) => [s.teamId, s.tiebreakValues?.[0]?.value]))).toEqual({
      t1: 6, t2: 1, t3: 4, t4: 2, t5: 5,
    });
  });

  it('a Swiss stage without the key, or with an invalid one, takes the untouched legacy path', () => {
    for (const rule of [undefined, 'swiss-v1:ow.ow;self=zero;opp=full']) {
      const table = build(rule);
      expect(table.standings[0].decidedBy).toBeUndefined();
      expect(table.standings[0].tiebreakValues).toBeUndefined();
    }
  });

  it('diff-v1 ranks like the legacy path, now with decidedBy', () => {
    const legacy = build();
    const keyed = build('diff-v1');
    expect(keyed.standings.map((s) => [s.teamId, s.rank])).toEqual(legacy.standings.map((s) => [s.teamId, s.rank]));
    expect(keyed.standings[0].decidedBy).toBe('wins');
  });
});
