import { describe, expect, it } from 'vitest';

import { computeStandings } from './standings';
import { BYE_TEAM_ID, type MatchResult, type Team } from './types';

function team(id: string, seed?: number | null): Team {
  return { id, name: id.toUpperCase(), seed: seed ?? null };
}

function result(
  key: string,
  teamAId: string,
  scoreA: number,
  scoreB: number,
  teamBId: string,
): MatchResult {
  return { key, teamAId, teamBId, scoreA, scoreB };
}

describe('computeStandings', () => {
  it('accumulates played/won/lost and points, ordered by wins then diff', () => {
    const teams = [team('a'), team('b'), team('c')];
    const results = [
      result('m1', 'a', 13, 5, 'b'),
      result('m2', 'a', 13, 9, 'c'),
      result('m3', 'b', 13, 7, 'c'),
    ];

    const standings = computeStandings(teams, results);

    expect(standings.map((s) => s.teamId)).toEqual(['a', 'b', 'c']);

    const a = standings[0];
    expect(a).toMatchObject({
      played: 2,
      won: 2,
      lost: 0,
      pointsFor: 26,
      pointsAgainst: 14,
      pointsDiff: 12,
      rank: 1,
    });

    const c = standings[2];
    expect(c).toMatchObject({
      played: 2,
      won: 0,
      lost: 2,
      pointsFor: 16,
      pointsAgainst: 26,
      pointsDiff: -10,
      rank: 3,
    });
  });

  it('breaks a pointsDiff tie with pointsFor', () => {
    const teams = [team('a'), team('b'), team('c'), team('d')];
    // a and b both finish +2 overall; a scored more points on the way there.
    const results = [
      result('m1', 'a', 13, 11, 'c'),
      result('m2', 'b', 9, 7, 'd'),
    ];

    const standings = computeStandings(teams, results);

    expect(standings[0].teamId).toBe('a');
    expect(standings[0].pointsDiff).toBe(2);
    expect(standings[1].teamId).toBe('b');
    expect(standings[1].pointsDiff).toBe(2);
    expect(standings[0].rank).toBe(1);
    expect(standings[1].rank).toBe(2);
  });

  it('breaks a tie on head-to-head when exactly two teams are level', () => {
    const teams = [team('a'), team('b'), team('c'), team('d')];
    const results = [
      result('m1', 'a', 13, 7, 'b'),
      result('m2', 'c', 13, 7, 'a'),
      result('m3', 'b', 13, 7, 'd'),
    ];

    const standings = computeStandings(teams, results);

    // a and b are level on wins (1), diff (0) and pointsFor (20); a beat b.
    expect(standings.map((s) => s.teamId)).toEqual(['c', 'a', 'b', 'd']);
    expect(standings.map((s) => s.rank)).toEqual([1, 2, 3, 4]);
  });

  it('shares a rank when a tie survives every tiebreaker, and skips the next rank', () => {
    const teams = [team('a'), team('b'), team('c'), team('d')];
    const results = [
      result('m1', 'a', 13, 5, 'c'),
      result('m2', 'b', 13, 5, 'd'),
    ];

    const standings = computeStandings(teams, results);

    expect(standings.map((s) => s.rank)).toEqual([1, 1, 3, 3]);
    expect(standings.slice(0, 2).map((s) => s.teamId).sort()).toEqual(['a', 'b']);
    expect(standings.slice(2).map((s) => s.teamId).sort()).toEqual(['c', 'd']);
  });

  it('ranks within each group when groupAssignments is given', () => {
    const teams = [team('a'), team('b'), team('c'), team('d')];
    const groups = { a: 1, b: 1, c: 2, d: 2 };
    const results = [
      result('m1', 'a', 13, 2, 'b'),
      result('m2', 'd', 13, 2, 'c'),
    ];

    const standings = computeStandings(teams, results, groups);

    const byId = new Map(standings.map((s) => [s.teamId, s]));
    expect(byId.get('a')).toMatchObject({ group: 1, rank: 1 });
    expect(byId.get('b')).toMatchObject({ group: 1, rank: 2 });
    expect(byId.get('d')).toMatchObject({ group: 2, rank: 1 });
    expect(byId.get('c')).toMatchObject({ group: 2, rank: 2 });
  });

  it('counts a bye as a played match and a win, with no points', () => {
    const teams = [team('a'), team('b')];
    const results = [
      // Only the sentinel marks a bye. The scores on that row are meaningless
      // and must be discarded — a walkover must not inflate point difference.
      result('swiss:r1:m1', 'a', 13, 0, BYE_TEAM_ID),
      // An unrecognised opponent is NOT a bye; it is a match from some other
      // group or stage, and this table simply does not count it.
      result('swiss:r1:m2', 'b', 13, 4, 'zzz-not-a-team'),
    ];

    const standings = computeStandings(teams, results);
    const byId = new Map(standings.map((s) => [s.teamId, s]));

    expect(byId.get('a')).toMatchObject({
      played: 1,
      won: 1,
      lost: 0,
      pointsFor: 0,
      pointsAgainst: 0,
      pointsDiff: 0,
    });
    expect(byId.get('b')).toMatchObject({ played: 0, won: 0, lost: 0 });
  });

  it('places teams with no matches last, with all zeros', () => {
    const teams = [team('a'), team('b'), team('idle')];
    const results = [result('m1', 'b', 13, 0, 'a')];

    const standings = computeStandings(teams, results);

    const last = standings[standings.length - 1];
    expect(last.teamId).toBe('idle');
    expect(last).toMatchObject({
      played: 0,
      won: 0,
      lost: 0,
      pointsFor: 0,
      pointsAgainst: 0,
      pointsDiff: 0,
      rank: 3,
    });
    // Even though 'a' has a negative diff it still outranks a team that has
    // not played at all.
    expect(standings[1].teamId).toBe('a');
  });

  it('ignores results for teams outside the passed field instead of scoring them as byes', () => {
    // A grouped tournament recomputing one group's table is handed that group's
    // teams but the whole tournament's results. Cross-group matches must simply
    // not count. Detecting a bye by "opponent id I don't recognise" would score
    // every one of them as a free win for whichever side happens to be local.
    const groupA: Team[] = [
      { id: 'a1', name: 'A1', seed: 1 },
      { id: 'a2', name: 'A2', seed: 2 },
    ];
    const allResults: MatchResult[] = [
      result('rr:g1:r1:m1', 'a1', 13, 7, 'a2'),
      // Group B's match. Neither team is in `groupA`.
      result('rr:g2:r1:m1', 'b1', 13, 5, 'b2'),
      // A cross-group friendly involving exactly one local team.
      result('x:r1:m1', 'a2', 4, 13, 'b1'),
    ];

    const standings = computeStandings(groupA, allResults);

    expect(standings).toHaveLength(2);
    // One match each — the intra-group one. The cross-group result is not ours.
    expect(standings.map((s) => s.played)).toEqual([1, 1]);
    expect(standings.find((s) => s.teamId === 'a2')).toMatchObject({
      played: 1,
      won: 0,
      lost: 1,
      pointsFor: 7,
    });
  });

});
