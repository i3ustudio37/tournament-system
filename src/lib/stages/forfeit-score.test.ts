/**
 * #168 S2b regression -- a forfeit is an ordinary score (the opponent wins
 * pointsToWin:0), so the stage completes with today's code and no structural change.
 *
 * Shows (a) the stage and the overall ranking complete, (b) how many matches a removed
 * team forfeits, (c) that the forfeiter keeps turning up in later matches (consolation /
 * losers' bracket), (d) where the forfeiter ends up in the final ranking.
 * Decision record: docs/advancement-vacant-slot-decision.md.
 *
 * Forfeit convention in every fixture: the opponent wins 13:0 (a real game is never
 * 13:0 in these fixtures, so a forfeit is easy to count).
 *
 *   npx vitest run src/lib/stages/forfeit-score.test.ts
 */
import { describe, expect, it } from 'vitest';

import { deriveOverallPlacements } from './overall';
import {
  placementSeedsForStageData,
  planStagePropagation,
  resolveStagePlacements,
  resolveStageRanking,
} from './propagate';
import { countOutstanding } from './results';
import {
  buildFixture,
  normaliseVacancy,
  playGroups,
  playStage,
  score,
  seatFirstRound,
  teamId,
  type FixtureOptions,
} from './forfeit-score-fixture';
import type { MatchRecord } from './types';

const FORFEIT_WIN = 13;

/** `removed` loses every match 13:0; everything else is the usual 13:5 (lower team number wins). */
function forfeitPick(removed: string) {
  return (match: MatchRecord): MatchRecord => {
    if (match.teamAId !== removed && match.teamBId !== removed) return score(match);
    const aWins = match.teamBId === removed;
    return { ...match, scoreA: aWins ? FORFEIT_WIN : 0, scoreB: aWins ? 0 : FORFEIT_WIN, status: 'done' };
  };
}

function scenarioB(opts: FixtureOptions, removedSeed: number | null) {
  const fx = buildFixture(opts);
  const { rr, entries: rrEntries } = playGroups(fx);
  const seated = seatFirstRound(fx); // B: every seat stays filled, the structure is untouched
  const removed = removedSeed === null ? null : teamId(removedSeed);
  const seeds = placementSeedsForStageData(seated.entries, fx.teams).get(fx.final.id) ?? [];
  const played = playStage(fx.final, seated.rows, removed === null ? score : forfeitPick(removed));
  const voided = new Set(planStagePropagation(fx.final, played, seeds).voided);
  const forfeits = played.filter((m) => m.status === 'done'
    && (m.teamAId === removed || m.teamBId === removed)
    && (m.scoreA === 0 || m.scoreB === 0)).map((m) => m.matchKey);
  const overall = deriveOverallPlacements({
    stages: [fx.groups, fx.final], matches: [...rr, ...played],
    entries: [...rrEntries, ...seated.entries], teams: fx.teams,
  });
  return {
    fx, played, seeds, forfeits, removed, overall,
    outstanding: countOutstanding(played, voided),
    placements: resolveStagePlacements(fx.final, played, seeds),
    ranking: resolveStageRanking(fx.final, played, seeds),
    placeOf: (n: number) => overall?.places.find((p) => p.teamId === teamId(n))?.place,
  };
}

describe('S2b forfeit Q1/Q2: single elimination, the removed team forfeits (8 teams)', () => {
  for (const scope of [2, 4]) {
    for (const seed of [1, 5, 8]) {
      it(`placementScope ${scope}, seed ${seed}: exactly ONE forfeit, stage + overall complete, no structure change`, () => {
        const s = scenarioB({ format: 'single_elim', placementScope: scope }, seed);
        expect(s.forfeits).toHaveLength(1);
        expect(s.outstanding).toBe(0);
        expect(s.ranking).toHaveLength(8);
        expect(s.placements?.complete).toBe(true);
        expect(s.overall?.complete).toBe(true);
        expect(s.overall?.places).toHaveLength(16);
        // the forfeit row is an ordinary, booked, 13:0 match -- nothing marks it as a forfeit
        const row = s.played.find((m) => m.matchKey === s.forfeits[0])!;
        expect(row.status).toBe('done');
        expect([row.scoreA, row.scoreB].sort()).toEqual([0, FORFEIT_WIN]);
        expect(row.courtNo).not.toBeNull();
      });
    }
  }

  it('placementScope 8: the forfeiter turns up again in the consolation path (more forfeits needed)', () => {
    const s = scenarioB({ format: 'single_elim', placementScope: 8 }, 1);
    // seed 1 forfeits R1 (loser band 5-8) and then must forfeit again inside the 5-8 placement matches
    expect(s.forfeits.length).toBeGreaterThanOrEqual(2);
    expect(s.forfeits).toContain('se:r1:m1');
    expect(s.forfeits.some((k) => k.startsWith('pl:'))).toBe(true);
    expect(s.outstanding).toBe(0);
    expect(s.overall?.complete).toBe(true);
    // the forfeiter finishes LAST of the bracket's 8 (8th)
    expect(s.placeOf(1)).toBe(8);
  });

  it('placement of the forfeiter vs option A (scope 2): B puts it INSIDE the 5-8 band; A puts it after the bracket', () => {
    const s = scenarioB({ format: 'single_elim', placementScope: 2 }, 1);
    const place = s.placeOf(1)!;
    expect(place).toBeGreaterThanOrEqual(5);
    expect(place).toBeLessThanOrEqual(8);
    // the opponent (seed 8) beats nobody else, but it did advance a round: B credits it as a round-2 team
    expect(s.overall?.places.find((p) => p.teamId === teamId(8))?.place).toBeLessThanOrEqual(8);
  });

  it('control (nobody forfeits) is unaffected by the fixture harness', () => {
    const s = scenarioB({ format: 'single_elim', placementScope: 2 }, null);
    expect(s.forfeits).toEqual([]);
    expect(s.overall?.complete).toBe(true);
  });
});

describe('S2b forfeit Q2: double elimination, the removed team forfeits (8 teams)', () => {
  for (const seed of [1, 5, 8]) {
    it(`seed ${seed}: forfeits in the winners' R1 AND again in the losers' bracket, then is eliminated`, () => {
      const s = scenarioB({ format: 'double_elim', placementScope: 2 }, seed);
      expect(s.forfeits.length).toBeGreaterThanOrEqual(2);
      expect(s.forfeits.some((k) => k.startsWith('de:wb:r1'))).toBe(true);
      expect(s.forfeits.some((k) => k.startsWith('de:lb'))).toBe(true);
      expect(s.outstanding).toBe(0);
      expect(s.overall?.complete).toBe(true);
    });
  }
});

describe('S2b forfeit Q2: odd fields -- B never needs the structure to change', () => {
  const six: FixtureOptions = { format: 'single_elim', placementScope: 2, groupCount: 3, teamCount: 12, advanceCount: 6 };
  it('6 -> 8 bracket (two structural byes): the removed team forfeits where it sits; no null/null row appears', () => {
    // seat 3 is a real-vs-real first-round match in the 8-bracket (seeds 4v5 and 3v6 play, 1/2 have byes)
    const s = scenarioB(six, 3);
    expect(s.forfeits.length).toBe(1);
    expect(s.outstanding).toBe(0);
    expect(s.overall?.complete).toBe(true);
  });
  it('6 -> 8 bracket: removing a team that holds a BYE (seed 1) forfeits its round-2 match instead', () => {
    const s = scenarioB(six, 1);
    expect(s.forfeits).toHaveLength(1);
    expect(s.forfeits[0]).toMatch(/^se:r2:/);
    expect(s.outstanding).toBe(0);
    expect(s.overall?.complete).toBe(true);
  });
  it('the shape never changes: B leaves every stored row as the scheduler wrote it (nothing to normalise)', () => {
    const fx = buildFixture({ format: 'single_elim', placementScope: 8 });
    const seated = seatFirstRound(fx);
    const norm = normaliseVacancy(fx.final, seated.rows);
    expect(norm.walkovers).toEqual([]);
    expect(norm.empty).toEqual([]);
  });
});
