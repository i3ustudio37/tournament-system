import { describe, expect, it } from 'vitest';

import { drawSwissOrder } from './draw';
import { adjustmentWarnings, byeHolders, isSnapshotProducedBySwaps, swapInSnapshot } from './draw-adjust';
import { generateSwissFirstRoundFromDraw, generateSwissNextRound, generateSwissRound1 } from './swiss';
import { BYE_TEAM_ID, type GeneratedMatch, type MatchResult, type StageConfig, type Team } from './types';
import { readStageConfig, toStoredConfig } from '@/lib/stages/config';

function teams(count: number): Team[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `t${i + 1}`,
    name: `Team ${i + 1}`,
    seed: i + 1,
  }));
}

function config(roundCount: number): StageConfig {
  return {
    format: 'swiss',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
    roundCount,
  };
}

function pairOf(m: GeneratedMatch): [string, string | null] {
  if (m.a.kind !== 'team') throw new Error(`slot a of ${m.key} must be a team`);
  if (m.b.kind === 'bye') return [m.a.teamId, null];
  if (m.b.kind !== 'team') throw new Error(`slot b of ${m.key} must be a team or a bye`);
  return [m.a.teamId, m.b.teamId];
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

it('B2 pairs different opponents when the stored bye score changes the order by point difference', () => {
  const field = teams(5);
  const results = [
    { key: 'swiss:r1:m1', teamAId: 't1', teamBId: BYE_TEAM_ID, scoreA: 0, scoreB: 0 },
    { key: 'swiss:r1:m2', teamAId: 't2', teamBId: 't3', scoreA: 13, scoreB: 6 },
    { key: 'swiss:r1:m3', teamAId: 't4', teamBId: 't5', scoreA: 13, scoreB: 9 },
  ];
  const base = { ...config(2), tiebreakRule: 'swiss-v3:pd;end=playoff' } as const;
  const draw = (overrides: Partial<StageConfig>) =>
    generateSwissNextRound(field, readStageConfig(toStoredConfig({ ...base, ...overrides }), 'swiss'), results).map(pairOf);
  expect(draw({})).toEqual([['t2', 't4'], ['t1', 't5'], ['t3', null]]);
  expect(draw({ byeLoseScore: 5 })).toEqual([['t1', 't4'], ['t2', 't5'], ['t3', null]]);
});

/**
 * Deterministic stand-in for real scores: slot A wins, by a margin that varies
 * with the match index so the standings actually reorder between rounds.
 */
function synthesiseResults(matches: GeneratedMatch[]): MatchResult[] {
  return matches.map((m, i) => {
    const [a, b] = pairOf(m);
    if (b === null) return { key: m.key, teamAId: a, teamBId: BYE_TEAM_ID, scoreA: 13, scoreB: 0 };
    const aWins = i % 2 === 0;
    return {
      key: m.key,
      teamAId: a,
      teamBId: b,
      scoreA: aWins ? 13 : i % 11,
      scoreB: aWins ? i % 11 : 13,
    };
  });
}

describe('generateSwissRound1', () => {
  it('pairs the top half against the bottom half for 16 teams', () => {
    const bracket = generateSwissRound1(teams(16), config(5));

    expect(bracket.totalRounds).toBe(5);
    expect(bracket.matches).toHaveLength(8);
    expect(bracket.groupAssignments).toEqual({});

    bracket.matches.forEach((m, i) => {
      expect(m.key).toBe(`swiss:r1:m${i + 1}`);
      expect(m.round).toBe(1);
      expect(pairOf(m)).toEqual([`t${i + 1}`, `t${i + 9}`]);
    });
  });

  it('gives the bye to the lowest-ranked team with an odd field', () => {
    const bracket = generateSwissRound1(teams(15), config(5));

    expect(bracket.matches).toHaveLength(8);
    const byes = bracket.matches.filter((m) => m.b.kind === 'bye');
    expect(byes).toHaveLength(1);
    expect(pairOf(byes[0])).toEqual(['t15', null]);
  });
});

describe('opening Swiss draw', () => {
  it.each([
    { size: 7, order: ['t6', 't2', 't3', 't4', 't5', 't7', 't1'], pairs: [['t6', 't4'], ['t2', 't5'], ['t3', 't7'], ['t1', null]] },
    { size: 8, order: ['t6', 't2', 't3', 't4', 't5', 't7', 't8', 't1'], pairs: [['t6', 't5'], ['t2', 't7'], ['t3', 't8'], ['t4', 't1']] },
  ])('draws $size teams with seeds first and folds the playing slots', ({ size, order, pairs }) => {
    const roster = teams(size).map((team) => ({ ...team, seed: team.id === 't6' ? 1 : team.id === 't2' ? 2 : null }));
    const snapshot = drawSwissOrder([...roster].reverse(), () => 0);
    expect(snapshot.order).toEqual(order);
    expect(generateSwissFirstRoundFromDraw(snapshot, config(3)).matches.map(pairOf)).toEqual(pairs);
  });

  it('can move the bye spot to a seed and replay or undo the exchange', () => {
    const roster = teams(5).map((team) => ({ ...team, org: team.id === 't5' || team.id === 't3' ? 'Unit' : null }));
    const original = drawSwissOrder(roster, () => 0);
    const changed = swapInSnapshot(original, 't1', 't5');
    expect(byeHolders(original)).toEqual(['t5']);
    expect(byeHolders(changed)).toEqual(['t1']);
    expect(isSnapshotProducedBySwaps(original, changed)).toBe(true);
    expect(adjustmentWarnings(changed, roster)).toEqual([
      { kind: 'same_unit_first_round', teamIds: ['t5', 't3'], round: 1, match: 1 },
    ]);
    expect(swapInSnapshot(changed, 't1', 't5')).toEqual({ ...original, adjusted: true });
  });
});

describe('generateSwissNextRound', () => {
  it('runs a 16-team, 5-round event with no repeated pairing', () => {
    const field = teams(16);
    const bracket = generateSwissRound1(field, config(5));

    let played: MatchResult[] = synthesiseResults(bracket.matches);
    const seen = new Set(bracket.matches.map((m) => pairKey(...(pairOf(m) as [string, string]))));
    expect(seen.size).toBe(8);

    for (let round = 2; round <= 5; round += 1) {
      const matches = generateSwissNextRound(field, config(5), played);

      expect(matches).toHaveLength(8);
      expect(matches.every((m) => m.round === round)).toBe(true);
      expect(matches.map((m) => m.key)).toEqual(
        Array.from({ length: 8 }, (_, i) => `swiss:r${round}:m${i + 1}`),
      );

      const playing = matches.flatMap((m) => pairOf(m).filter((x): x is string => x !== null));
      expect(new Set(playing).size).toBe(16);

      for (const m of matches) {
        const [a, b] = pairOf(m) as [string, string];
        const key = pairKey(a, b);
        expect(seen.has(key), `round ${round} repeats ${key}`).toBe(false);
        seen.add(key);
      }

      played = [...played, ...synthesiseResults(matches)];
    }

    expect(seen.size).toBe(40);
  });

  it('gives exactly one bye per round and never a second bye to the same team', () => {
    const field = teams(15);
    const bracket = generateSwissRound1(field, config(5));

    let played: MatchResult[] = synthesiseResults(bracket.matches);
    const byeCount = new Map<string, number>();
    const record = (matches: GeneratedMatch[]) => {
      const byes = matches.filter((m) => m.b.kind === 'bye');
      expect(byes).toHaveLength(1);
      const [team] = pairOf(byes[0]);
      byeCount.set(team, (byeCount.get(team) ?? 0) + 1);
    };
    record(bracket.matches);

    for (let round = 2; round <= 5; round += 1) {
      const matches = generateSwissNextRound(field, config(5), played);
      expect(matches).toHaveLength(8);
      const playing = matches.flatMap((m) => pairOf(m).filter((x): x is string => x !== null));
      expect(new Set(playing).size).toBe(15);
      record(matches);
      played = [...played, ...synthesiseResults(matches)];
    }

    expect([...byeCount.values()].every((n) => n === 1)).toBe(true);
    expect(byeCount.size).toBe(5);
  });

  it('backtracks out of a pairing that greedy matching would dead-end on', () => {
    const field = teams(6);
    // Standings after these two rounds order the field t1..t6, and the only
    // complete pairing left requires giving up the obvious t3-t4 pair: taking
    // it strands t5 and t6, who have already met.
    const played: MatchResult[] = [
      { key: 'swiss:r1:m1', teamAId: 't1', teamBId: 't3', scoreA: 13, scoreB: 9 },
      { key: 'swiss:r1:m2', teamAId: 't2', teamBId: 't4', scoreA: 13, scoreB: 1 },
      { key: 'swiss:r1:m3', teamAId: 't5', teamBId: 't6', scoreA: 13, scoreB: 8 },
      { key: 'swiss:r2:m1', teamAId: 't1', teamBId: 't5', scoreA: 13, scoreB: 7 },
      { key: 'swiss:r2:m2', teamAId: 't3', teamBId: 't2', scoreA: 13, scoreB: 6 },
      { key: 'swiss:r2:m3', teamAId: 't4', teamBId: 't6', scoreA: 13, scoreB: 0 },
    ];

    const matches = generateSwissNextRound(field, config(3), played);

    expect(matches).toHaveLength(3);
    expect(matches.every((m) => m.round === 3)).toBe(true);
    const pairs = matches.map((m) => pairKey(...(pairOf(m) as [string, string]))).sort();
    expect(pairs).toEqual(['t1|t2', 't3|t6', 't4|t5']);
  });

  it('keeps pairing inside score groups when it can', () => {
    const field = teams(8);
    const played: MatchResult[] = [
      { key: 'swiss:r1:m1', teamAId: 't1', teamBId: 't5', scoreA: 13, scoreB: 1 },
      { key: 'swiss:r1:m2', teamAId: 't2', teamBId: 't6', scoreA: 13, scoreB: 2 },
      { key: 'swiss:r1:m3', teamAId: 't3', teamBId: 't7', scoreA: 13, scoreB: 3 },
      { key: 'swiss:r1:m4', teamAId: 't4', teamBId: 't8', scoreA: 13, scoreB: 4 },
    ];

    const matches = generateSwissNextRound(field, config(3), played);
    const pairs = matches.map((m) => pairKey(...(pairOf(m) as [string, string]))).sort();

    // The four winners meet each other and the four losers meet each other.
    expect(pairs).toEqual(['t1|t2', 't3|t4', 't5|t6', 't7|t8']);
  });
});

describe('generateSwissNextRound — pairs by the stage ranking (#67)', () => {
  function result(key: string, a: string, scoreA: number, scoreB: number, b: string): MatchResult {
    return { key, teamAId: a, teamBId: b, scoreA, scoreB };
  }
  const pairs = (matches: GeneratedMatch[]) =>
    matches.map((m) => pairOf(m).map(String).sort().join('-')).sort();

  /**
   * After two rounds: t1 2 wins; t2, t3, t4, t5 1 win; t6 none.
   * Opponent wins t4 3, t2 2, t3 2, t5 1; difference t3 +1, t5 −2, t2 −3, t4 −3.
   */
  const field = teams(6);
  const played = [
    result('swiss:r1:m1', 't1', 13, 3, 't4'),
    result('swiss:r1:m2', 't2', 13, 9, 't5'),
    result('swiss:r1:m3', 't3', 13, 3, 't6'),
    result('swiss:r2:m1', 't1', 13, 4, 't3'),
    result('swiss:r2:m2', 't2', 6, 13, 't4'),
    result('swiss:r2:m3', 't5', 13, 11, 't6'),
  ];

  it('opponent wins orders t1, t4, t3, t2, t5, t6 and pairs from that', () => {
    const next = generateSwissNextRound(
      field,
      { ...config(4), tiebreakRule: 'swiss-v1:ow.pd.pf.h2h;self=zero;opp=full' },
      played,
    );
    expect(pairs(next)).toEqual(['t1-t2', 't3-t5', 't4-t6']);
  });

  it('diff-v1 orders t1, t3, t5, t2, t4, t6, as before', () => {
    // Isolate the ranking preference in the final round. This pairing
    // leaves two disjoint triangles, so a fourth round would be impossible.
    expect(pairs(generateSwissNextRound(field, config(3), played))).toEqual(['t1-t5', 't2-t3', 't4-t6']);
  });

  it('no key, diff-v1 and an unparseable string pair identically over 200 random events', () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let trial = 0; trial < 200; trial += 1) {
      const count = 8 + Math.floor(random() * 6);
      const roster = teams(count);
      const base = config(4);
      const results: MatchResult[] = [];
      let matches = generateSwissRound1(roster, base).matches;
      for (let round = 1; round <= 3; round += 1) {
        for (const m of matches) {
          const [a, b] = pairOf(m);
          if (b === null) {
            results.push(result(m.key, a, 0, 0, BYE_TEAM_ID));
            continue;
          }
          const loser = Math.floor(random() * 13);
          results.push(random() < 0.5 ? result(m.key, a, 13, loser, b) : result(m.key, a, loser, 13, b));
        }
        const without = generateSwissNextRound(roster, base, results);
        expect(generateSwissNextRound(roster, { ...base, tiebreakRule: 'diff-v1' }, results)).toEqual(without);
        expect(
          generateSwissNextRound(
            roster,
            { ...base, tiebreakRule: 'swiss-v1:ow.ow;self=zero;opp=full' as never },
            results,
          ),
        ).toEqual(without);
        matches = without;
      }
    }
  });
});
