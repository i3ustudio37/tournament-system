import { describe, expect, it } from 'vitest';

import { computeStandings } from './standings';
import { compareRate, compareRatio, type TiebreakRule } from './tiebreak';
import { BYE_TEAM_ID, type MatchResult, type Team } from './types';

function team(id: string): Team {
  return { id, name: id.toUpperCase(), seed: null };
}

let n = 0;
function r(teamAId: string, scoreA: number, scoreB: number, teamBId: string): MatchResult {
  n += 1;
  return { key: `m${n}`, teamAId, teamBId, scoreA, scoreB };
}

function order(teams: Team[], results: MatchResult[], rule: TiebreakRule, resolutions = []) {
  return computeStandings(teams, results, undefined, { rule, resolutions }).map((s) => s.teamId);
}

/** Plan §2: A, B, C all 2–1; D 0–3. */
const planTeams = ['a', 'b', 'c', 'd'].map(team);
const planResults = [
  r('a', 13, 12, 'b'),
  r('b', 13, 5, 'c'),
  r('c', 13, 11, 'a'),
  r('a', 13, 0, 'd'),
  r('b', 13, 10, 'd'),
  r('c', 13, 8, 'd'),
];

describe('tiebreak rules — plan §2 example', () => {
  it('h2h-ratio-v1 ranks B, A, C by the ratio among the three', () => {
    const standings = computeStandings(planTeams, planResults, undefined, { rule: 'h2h-ratio-v1' });
    expect(standings.map((s) => [s.teamId, s.rank, s.decidedBy])).toEqual([
      ['b', 1, 'pointsRatio'],
      ['a', 2, 'pointsRatio'],
      ['c', 3, 'wins'],
      ['d', 4, null],
    ]);
  });

  it('h2h-diff-v1 ranks B, A, C by the difference among the three', () => {
    const standings = computeStandings(planTeams, planResults, undefined, { rule: 'h2h-diff-v1' });
    expect(standings.map((s) => [s.teamId, s.decidedBy])).toEqual([
      ['b', 'pointsDiff'],
      ['a', 'pointsDiff'],
      ['c', 'wins'],
      ['d', null],
    ]);
  });

  it('diff-v1 ranks A, B, C by whole-table difference', () => {
    const standings = computeStandings(planTeams, planResults, undefined, { rule: 'diff-v1' });
    expect(standings.map((s) => [s.teamId, s.decidedBy])).toEqual([
      ['a', 'pointsDiff'],
      ['b', 'pointsDiff'],
      ['c', 'wins'],
      ['d', null],
    ]);
  });

  it('reports the whole-table ratio for display', () => {
    const standings = computeStandings(planTeams, planResults, undefined, { rule: 'h2h-ratio-v1' });
    const a = standings.find((s) => s.teamId === 'a');
    expect(a?.pointsRatio).toBeCloseTo(37 / 25);
    expect(a?.tieResolution).toBeNull();
  });
});

describe('tiebreak rules — two teams level', () => {
  // A beat B, but B has the much better whole-table difference.
  const teams = ['a', 'b', 'c', 'd'].map(team);
  const results = [
    r('a', 13, 12, 'b'),
    r('c', 13, 0, 'a'),
    r('a', 13, 12, 'd'),
    r('b', 13, 0, 'c'),
    r('b', 13, 0, 'd'),
    r('d', 13, 12, 'c'),
  ];

  it('head-to-head rules read the meeting', () => {
    expect(order(teams, results, 'h2h-ratio-v1').slice(0, 2)).toEqual(['a', 'b']);
    expect(order(teams, results, 'h2h-diff-v1').slice(0, 2)).toEqual(['a', 'b']);
    const top = computeStandings(teams, results, undefined, { rule: 'h2h-ratio-v1' })[0];
    expect(top.decidedBy).toBe('headToHead');
  });

  it('diff-v1 reads whole-table difference first', () => {
    expect(order(teams, results, 'diff-v1').slice(0, 2)).toEqual(['b', 'a']);
  });

  it('two meetings split one each fall through to the ratio between them', () => {
    const t = ['a', 'b'].map(team);
    const res = [r('a', 13, 2, 'b'), r('b', 13, 11, 'a')];
    const standings = computeStandings(t, res, undefined, { rule: 'h2h-ratio-v1' });
    expect(standings.map((s) => [s.teamId, s.rank, s.decidedBy])).toEqual([
      ['a', 1, 'pointsRatio'],
      ['b', 2, null],
    ]);
  });
});

describe('tiebreak rules — remainder restarts among itself', () => {
  // Plan §2.1: six teams, A–D all 3–2. Among the four A won all three; B, C, D
  // form a cycle and are separated by the ratio among those three alone.
  const teams = ['a', 'b', 'c', 'd', 'e', 'f'].map(team);
  const results = [
    r('a', 13, 0, 'b'),
    r('a', 13, 12, 'c'),
    r('a', 13, 12, 'd'),
    r('e', 13, 5, 'a'),
    r('f', 13, 5, 'a'),
    r('b', 13, 0, 'c'),
    r('c', 13, 12, 'd'),
    r('d', 13, 11, 'b'),
    r('b', 13, 5, 'e'),
    r('b', 13, 5, 'f'),
    r('c', 13, 5, 'e'),
    r('c', 13, 5, 'f'),
    r('d', 13, 5, 'e'),
    r('d', 13, 5, 'f'),
    r('e', 13, 5, 'f'),
  ];

  it('B, D, C are ordered by their own three-team ratio, not the four-team one', () => {
    // Among B, C, D only: B 24/13, D 25/24, C 13/25. Counting A as well would
    // put D (37/37) ahead of B (24/26).
    expect(order(teams, results, 'h2h-ratio-v1')).toEqual(['a', 'b', 'd', 'c', 'e', 'f']);
    const standings = computeStandings(teams, results, undefined, { rule: 'h2h-ratio-v1' });
    expect(standings.map((s) => s.decidedBy)).toEqual([
      'headToHead',
      'pointsRatio',
      'pointsRatio',
      'wins',
      'wins',
      null,
    ]);
  });

  // Plan §11.2: X beat Y 13–0, Y beat Z 13–6, Z beat X 13–3.
  const xyz = ['x', 'y', 'z'].map(team);
  const xyzResults = [r('x', 13, 0, 'y'), r('y', 13, 6, 'z'), r('z', 13, 3, 'x')];

  it('ratio first gives X, Z, Y', () => {
    expect(order(xyz, xyzResults, 'h2h-ratio-v1')).toEqual(['x', 'z', 'y']);
  });

  it('difference first drops Y, then the X–Z pair restarts on head-to-head: Z, X, Y', () => {
    expect(order(xyz, xyzResults, 'h2h-diff-v1')).toEqual(['z', 'x', 'y']);
    const standings = computeStandings(xyz, xyzResults, undefined, { rule: 'h2h-diff-v1' });
    expect(standings.map((s) => s.decidedBy)).toEqual(['headToHead', 'pointsDiff', null]);
  });
});

describe('tiebreak rules — ties that outlast every step', () => {
  const teams = ['a', 'b', 'c', 'd'].map(team);
  // A perfect three-way cycle with identical scores.
  const results = [
    r('a', 13, 7, 'b'),
    r('b', 13, 7, 'c'),
    r('c', 13, 7, 'a'),
    r('a', 13, 0, 'd'),
    r('b', 13, 0, 'd'),
    r('c', 13, 0, 'd'),
  ];

  for (const rule of ['h2h-ratio-v1', 'h2h-diff-v1', 'diff-v1'] as const) {
    it(`${rule}: shares the rank without a record`, () => {
      const standings = computeStandings(teams, results, undefined, { rule });
      expect(standings.map((s) => [s.teamId, s.rank, s.decidedBy, s.tieResolution])).toEqual([
        ['a', 1, null, null],
        ['b', 1, null, null],
        ['c', 1, null, null],
        ['d', 4, null, null],
      ]);
    });

    it(`${rule}: a matching play-off record orders the tie`, () => {
      const standings = computeStandings(teams, results, undefined, {
        rule,
        resolutions: [{ teamIds: ['c', 'a', 'b'], method: 'playoff' }],
      });
      expect(standings.map((s) => [s.teamId, s.rank, s.decidedBy, s.tieResolution])).toEqual([
        ['c', 1, 'tieResolution', 'playoff'],
        ['a', 2, 'tieResolution', 'playoff'],
        ['b', 3, 'wins', 'playoff'],
        ['d', 4, null, null],
      ]);
    });
  }

  it('ignores a record whose team set does not match the tie', () => {
    const standings = computeStandings(teams, results, undefined, {
      rule: 'h2h-ratio-v1',
      resolutions: [
        { teamIds: ['a', 'b'], method: 'lot' },
        { teamIds: ['a', 'b', 'c', 'd'], method: 'lot' },
      ],
    });
    expect(standings.map((s) => s.rank)).toEqual([1, 1, 1, 4]);
  });

  it('never lets a record override a real tiebreaker', () => {
    const standings = computeStandings(planTeams, planResults, undefined, {
      rule: 'h2h-ratio-v1',
      resolutions: [{ teamIds: ['c', 'a', 'b'], method: 'playoff' }],
    });
    expect(standings.map((s) => s.teamId)).toEqual(['b', 'a', 'c', 'd']);
  });

  it('applies a record to an unbroken pair under diff-v1', () => {
    const t = ['a', 'b'].map(team);
    const res = [r('a', 13, 11, 'b'), r('b', 13, 11, 'a')];
    const standings = computeStandings(t, res, undefined, {
      rule: 'diff-v1',
      resolutions: [{ teamIds: ['b', 'a'], method: 'lot' }],
    });
    expect(standings.map((s) => [s.teamId, s.rank, s.tieResolution])).toEqual([
      ['b', 1, 'lot'],
      ['a', 2, 'lot'],
    ]);
  });
});

describe('tiebreak rules — edge cases', () => {
  it('compares ratios exactly, without floats', () => {
    expect(compareRatio(1, 3, 2, 6)).toBe(0);
    expect(compareRatio(10, 3, 1, 1)).toBeLessThan(0);
    expect(compareRate(1, 3, 2, 6)).toBe(0);
    expect(compareRate(2, 3, 1, 3)).toBeLessThan(0);
  });

  it('treats nothing conceded as the best ratio; two such teams are level on it', () => {
    expect(compareRatio(5, 0, 100, 1)).toBeLessThan(0);
    expect(compareRatio(100, 1, 5, 0)).toBeGreaterThan(0);
    expect(compareRatio(5, 0, 13, 0)).toBe(0);
  });

  it('reports no display ratio for a team that conceded nothing', () => {
    const t = ['a', 'b'].map(team);
    const standings = computeStandings(t, [r('a', 13, 0, 'b')], undefined, {
      rule: 'h2h-ratio-v1',
    });
    expect(standings.map((s) => [s.teamId, s.pointsRatio])).toEqual([
      ['a', null],
      ['b', 0],
    ]);
  });

  it('counts a bye as a win but not inside head-to-head', () => {
    const t = ['a', 'b', 'c'].map(team);
    const res = [
      r('a', 13, 5, 'b'),
      r('b', 13, 0, BYE_TEAM_ID),
      r('c', 13, 0, BYE_TEAM_ID),
      r('c', 13, 0, 'a'),
    ];
    // a 1–1, b 1–1 (bye), c 2–0. a beat b.
    const standings = computeStandings(t, res, undefined, { rule: 'h2h-ratio-v1' });
    expect(standings.map((s) => [s.teamId, s.won, s.decidedBy])).toEqual([
      ['c', 2, 'wins'],
      ['a', 1, 'headToHead'],
      ['b', 1, null],
    ]);
  });

  it('keeps teams that have not played at the bottom', () => {
    const t = ['a', 'b', 'c', 'd'].map(team);
    const res = [r('a', 3, 13, 'b')];
    for (const rule of ['h2h-ratio-v1', 'h2h-diff-v1', 'diff-v1'] as const) {
      const standings = computeStandings(t, res, undefined, { rule });
      expect(standings.map((s) => [s.teamId, s.rank])).toEqual([
        ['b', 1],
        ['a', 2],
        ['c', 3],
        ['d', 3],
      ]);
      expect(standings[1].decidedBy).toBe('unplayed');
    }
  });

  it('provisional: uneven meetings among the tied compare by win rate', () => {
    // a, b, c each 1 win overall. Among them a 1–0, b 1–1, c 0–1.
    const t = ['a', 'b', 'c', 'd'].map(team);
    const res = [
      r('a', 13, 4, 'b'),
      r('b', 13, 4, 'c'),
      r('c', 13, 4, 'd'),
      r('d', 13, 4, 'a'),
      r('d', 13, 4, 'b'),
    ];
    // a: beat b, lost d → 1 win. b: lost a, beat c, lost d → 1. c: lost b, beat d → 1.
    expect(order(t, res, 'h2h-ratio-v1')).toEqual(['d', 'a', 'b', 'c']);
  });

  it('provisional: a tied team that has not met the others keeps the group level', () => {
    const t = ['a', 'b', 'c'].map(team);
    const res = [r('a', 13, 4, 'c'), r('b', 13, 12, 'c')];
    const standings = computeStandings(t, res, undefined, { rule: 'h2h-ratio-v1' });
    expect(standings.map((s) => [s.teamId, s.rank])).toEqual([
      ['a', 1],
      ['b', 1],
      ['c', 3],
    ]);
  });

  it('provisional: a record never orders a group whose meetings are missing', () => {
    // A beat B; C has met neither. A record must not put B above A.
    const t = ['a', 'b', 'c', 'd'].map(team);
    const res = [r('a', 13, 4, 'b'), r('c', 13, 4, 'd'), r('b', 13, 4, 'd')];
    const standings = computeStandings(t, res, undefined, {
      rule: 'h2h-ratio-v1',
      resolutions: [{ teamIds: ['c', 'b', 'a'], method: 'lot' }],
    });
    expect(standings.map((s) => [s.teamId, s.rank, s.tieResolution])).toEqual([
      ['a', 1, null],
      ['b', 1, null],
      ['c', 1, null],
      ['d', 4, null],
    ]);
  });

  it('an unknown rule value ranks like diff-v1', () => {
    const standings = computeStandings(planTeams, planResults, undefined, {
      rule: 'h2h-future-v9' as TiebreakRule,
    });
    expect(standings.map((s) => s.teamId)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('ranks each group on its own', () => {
    const t = ['a', 'b', 'x', 'y'].map(team);
    const res = [r('a', 13, 12, 'b'), r('y', 13, 0, 'x')];
    const standings = computeStandings(
      t,
      res,
      { a: 1, b: 1, x: 2, y: 2 },
      { rule: 'h2h-ratio-v1' },
    );
    expect(standings.map((s) => [s.teamId, s.group, s.rank])).toEqual([
      ['a', 1, 1],
      ['b', 1, 2],
      ['y', 2, 1],
      ['x', 2, 2],
    ]);
  });
});
