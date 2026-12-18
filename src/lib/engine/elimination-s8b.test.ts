import { describe, expect, it } from 'vitest';

import {
  generateDoubleElimination,
  generateSingleElimination,
  resolveEliminationPlacements,
  teamAtPlacementSeed,
} from './elimination';
import type {
  GeneratedBracket,
  GeneratedMatch,
  GrandFinalMode,
  MatchResult,
  PlacementBand,
  PlacementSeed,
  StageConfig,
  Team,
} from './types';

const GRAND_FINALS: readonly GrandFinalMode[] = ['none', 'single', 'reset'];
const COUNTS = [4, 5, 6, 8, 16] as const;
const BASE_MATCHES: Record<(typeof COUNTS)[number], number> = {
  4: 5,
  5: 12,
  6: 13,
  8: 13,
  16: 29,
};
const BAND_FIXTURES: Record<(typeof COUNTS)[number], readonly PlacementBand[]> = {
  4: [
    { startRank: 3, endRank: 3, sources: ['de:lb:r2:m1'] },
    { startRank: 4, endRank: 4, sources: ['de:lb:r1:m1'] },
  ],
  5: [
    { startRank: 3, endRank: 3, sources: ['de:lb:r4:m1'] },
    { startRank: 4, endRank: 4, sources: ['de:lb:r3:m1'] },
    { startRank: 5, endRank: 5, sources: ['de:lb:r2:m1'] },
  ],
  6: [
    { startRank: 3, endRank: 3, sources: ['de:lb:r4:m1'] },
    { startRank: 4, endRank: 4, sources: ['de:lb:r3:m1'] },
    { startRank: 5, endRank: 6, sources: ['de:lb:r2:m1', 'de:lb:r2:m2'] },
  ],
  8: [
    { startRank: 3, endRank: 3, sources: ['de:lb:r4:m1'] },
    { startRank: 4, endRank: 4, sources: ['de:lb:r3:m1'] },
    { startRank: 5, endRank: 6, sources: ['de:lb:r2:m1', 'de:lb:r2:m2'] },
    { startRank: 7, endRank: 8, sources: ['de:lb:r1:m1', 'de:lb:r1:m2'] },
  ],
  16: [
    { startRank: 3, endRank: 3, sources: ['de:lb:r6:m1'] },
    { startRank: 4, endRank: 4, sources: ['de:lb:r5:m1'] },
    { startRank: 5, endRank: 6, sources: ['de:lb:r4:m1', 'de:lb:r4:m2'] },
    { startRank: 7, endRank: 8, sources: ['de:lb:r3:m1', 'de:lb:r3:m2'] },
    {
      startRank: 9,
      endRank: 12,
      sources: ['de:lb:r2:m1', 'de:lb:r2:m2', 'de:lb:r2:m3', 'de:lb:r2:m4'],
    },
    {
      startRank: 13,
      endRank: 16,
      sources: ['de:lb:r1:m1', 'de:lb:r1:m2', 'de:lb:r1:m3', 'de:lb:r1:m4'],
    },
  ],
};

function teams(count: number): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `t${index + 1}`,
    name: `隊伍 ${index + 1}`,
    seed: index + 1,
    teamNo: index + 1,
  }));
}

function doubleConfig(
  grandFinal: GrandFinalMode,
  placementScope: number,
  tieMode: 'playoff' | 'tie',
): StageConfig {
  return {
    format: 'double_elim',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
    grandFinal,
    placementRule: 'band',
    tieMode,
    placementScope: placementScope as StageConfig['placementScope'],
  };
}

function teamIn(
  slot: GeneratedMatch['a'],
  outcomes: ReadonlyMap<string, { winner: string; loser: string | null }>,
  seeds: readonly PlacementSeed[],
): string | null {
  if (slot.kind === 'team') return slot.teamId;
  if (slot.kind === 'bye') return null;
  if (slot.kind === 'band') {
    const losers = slot.sources.flatMap((source) => {
      const outcome = outcomes.get(source);
      return outcome?.loser === null || outcome === undefined ? [] : [outcome.loser];
    });
    return losers.length === slot.sources.length
      ? teamAtPlacementSeed(losers, slot.seedRank, seeds)
      : null;
  }
  const source = outcomes.get(slot.matchKey);
  if (source === undefined) throw new Error(`${slot.matchKey} has not been simulated`);
  return slot.kind === 'winner_of' ? source.winner : source.loser;
}

function simulate(
  bracket: GeneratedBracket,
  suppliedSeeds: readonly PlacementSeed[] = bracket.placementSeeds ?? [],
) {
  const outcomes = new Map<string, { winner: string; loser: string | null }>();
  const results: MatchResult[] = [];
  const participants = new Map<string, [string | null, string | null]>();
  const winnerFinal = [...bracket.matches]
    .filter((match) => match.side === 'winners')
    .sort((a, b) => b.round - a.round || a.key.localeCompare(b.key))[0];

  for (const match of [...bracket.matches].sort(
    (left, right) => left.round - right.round || left.key.localeCompare(right.key),
  )) {
    const a = teamIn(match.a, outcomes, suppliedSeeds);
    const b = teamIn(match.b, outcomes, suppliedSeeds);
    participants.set(match.key, [a, b]);
    if (a === null && b === null) throw new Error(`${match.key} has two empty slots`);

    if (match.key === 'de:gf:2') {
      const game1 = outcomes.get('de:gf:1');
      const wb = winnerFinal === undefined ? undefined : outcomes.get(winnerFinal.key);
      if (game1 !== undefined && wb !== undefined && game1.winner === wb.winner) continue;
    }

    if (a === null || b === null) {
      const winner = a ?? b;
      if (winner === null) throw new Error(`${match.key} has no winner`);
      outcomes.set(match.key, { winner, loser: null });
      continue;
    }

    results.push({ key: match.key, teamAId: a, teamBId: b, scoreA: 13, scoreB: 7 });
    outcomes.set(match.key, { winner: a, loser: b });
  }

  return { outcomes, participants, results };
}

function playoffKeys(bands: readonly PlacementBand[], scope: number): string[] {
  return bands.flatMap((band) => {
    if (band.startRank > scope || band.sources.length === 1) return [];
    const prefix = `pl:de:p${band.startRank}-${band.endRank}`;
    if (band.sources.length === 2) return [prefix];
    if (band.sources.length === 3) return [`${prefix}:s1`, `${prefix}:f`];
    if (band.sources.length === 4) {
      return [`${prefix}:s1`, `${prefix}:s2`, `${prefix}:f`, `${prefix}:t`];
    }
    throw new Error(`unsupported band of ${band.sources.length} teams`);
  });
}

function expectedRanks(
  bands: readonly PlacementBand[],
  scope: number,
  tieMode: 'playoff' | 'tie',
): number[] {
  if (scope === 1) return [1];
  return [1, 2, ...bands.flatMap((band) => {
    if (band.startRank > scope) return [];
    return tieMode === 'tie'
      ? Array.from({ length: band.sources.length }, () => band.startRank)
      : Array.from({ length: band.sources.length }, (_unused, index) => band.startRank + index);
  })];
}

describe('S8b double-elimination band matrix', () => {
  it('matches band sources, match keys, rounds, match counts, and resolved ranks', () => {
    for (const teamCount of COUNTS) {
      for (let scope = 1; scope <= 8; scope += 1) {
        for (const grandFinal of GRAND_FINALS) {
          for (const tieMode of ['playoff', 'tie'] as const) {
            const config = doubleConfig(grandFinal, scope, tieMode);
            const bracket = generateDoubleElimination(teams(teamCount), config);
            const context = `${teamCount} teams / s${scope} / ${grandFinal} / ${tieMode}`;
            const expectedBands = BAND_FIXTURES[teamCount];
            const generatedKeys = bracket.matches
              .filter((match) => match.key.startsWith('pl:de:'))
              .map((match) => match.key)
              .sort();
            const expectedKeys = tieMode === 'tie' ? [] : playoffKeys(expectedBands, scope).sort();
            const extraMatches = expectedKeys.length;
            const finalMatches = grandFinal === 'none' ? 0 : grandFinal === 'single' ? 1 : 2;

            expect(bracket.placementBands, context).toEqual(expectedBands);
            expect(generatedKeys, context).toEqual(expectedKeys);
            expect(bracket.matches, context).toHaveLength(BASE_MATCHES[teamCount] + finalMatches + extraMatches);

            const byKey = new Map(bracket.matches.map((match) => [match.key, match]));
            for (const matchKey of generatedKeys) {
              const match = byKey.get(matchKey);
              expect(match, `${context}: missing ${matchKey}`).toBeDefined();
              if (match === undefined) continue;

              const band = expectedBands.find(
                (candidate) => matchKey === `pl:de:p${candidate.startRank}-${candidate.endRank}` ||
                  matchKey.startsWith(`pl:de:p${candidate.startRank}-${candidate.endRank}:`),
              );
              expect(band, `${context}: no band for ${matchKey}`).toBeDefined();
              if (band === undefined) continue;
              expect(band.sources, `${context}: lexical sources in ${matchKey}`).toEqual(
                [...band.sources].sort(),
              );

              for (const [side, slot] of [['a', match.a], ['b', match.b]] as const) {
                if (slot.kind !== 'band') continue;
                expect(slot.sources, `${context}: ${matchKey} ${side} sources`).toEqual(band.sources);
                expect(slot.seedRank, `${context}: ${matchKey} ${side} seed`).toBe(seedRank(matchKey, side));
                const maxSourceRound = Math.max(
                  ...slot.sources.map((source) => byKey.get(source)?.round ?? 0),
                );
                expect(match.round, `${context}: ${matchKey} scheduled after all sources`).toBeGreaterThan(
                  maxSourceRound,
                );
              }
            }

            const played = simulate(bracket);
            const placements = resolveEliminationPlacements(
              bracket,
              played.results,
              config.placementScope,
            );
            expect(placements.complete, context).toBe(true);
            expect(placements.placements.map((placement) => placement.rank), context).toEqual(
              expectedRanks(expectedBands, scope, tieMode),
            );
            expect(placements.placements.every((placement) => placement.teamId !== null), context).toBe(true);
            expect(new Set(placements.placements.map((placement) => placement.teamId)).size, context)
              .toBe(placements.placements.length);
          }
        }
      }
    }
  });

  it('keeps generated elimination bands at four entrants or fewer for 7 and 12 teams', () => {
    for (const teamCount of [7, 12]) {
      for (const grandFinal of GRAND_FINALS) {
        for (const tieMode of ['playoff', 'tie'] as const) {
          const bracket = generateDoubleElimination(teams(teamCount), doubleConfig(grandFinal, 8, tieMode));
          expect(
            Math.max(...(bracket.placementBands ?? []).map((band) => band.sources.length)),
            `${teamCount} teams / ${grandFinal} / ${tieMode}`,
          ).toBeLessThanOrEqual(4);
        }
      }

      for (const tieMode of ['playoff', 'tie'] as const) {
        const bracket = generateDoubleElimination(teams(teamCount), doubleConfig('reset', 8, tieMode));
        const bands = bracket.placementBands ?? [];
        const generatedKeys = bracket.matches
          .filter((match) => match.key.startsWith('pl:de:'))
          .map((match) => match.key)
          .sort();
        expect(generatedKeys).toEqual(tieMode === 'tie' ? [] : playoffKeys(bands, 8).sort());
        const played = simulate(bracket);
        const placements = resolveEliminationPlacements(bracket, played.results, 8);

        expect(placements.complete, `${teamCount} teams / ${tieMode}`).toBe(true);
        expect(placements.placements.map((placement) => placement.rank)).toEqual(
          expectedRanks(bands, 8, tieMode),
        );
      }
    }
  });

  it('orders tied teams by stage seed, then puts unseeded teams by team number', () => {
    const bracket = generateDoubleElimination(teams(8), doubleConfig('none', 8, 'tie'));
    const played = simulate(bracket);
    const tiedBand = bracket.placementBands?.find((band) => band.startRank === 5);
    expect(tiedBand).toBeDefined();
    if (tiedBand === undefined) return;

    const losingTeams = tiedBand.sources.map((key) => played.outcomes.get(key)?.loser);
    expect(losingTeams.every((teamId) => teamId !== undefined && teamId !== null)).toBe(true);
    const ids = losingTeams.filter((teamId): teamId is string => teamId !== undefined && teamId !== null);
    const seeds: PlacementSeed[] = ids.map((teamId, index) => ({
      teamId,
      seedInStage: null,
      teamNo: index === 0 ? 8 : 2,
    }));
    const ordered = [...ids].sort((left, right) => {
      const leftSeed = seeds.find((seed) => seed.teamId === left)!;
      const rightSeed = seeds.find((seed) => seed.teamId === right)!;
      const leftRank = leftSeed.seedInStage ?? Number.POSITIVE_INFINITY;
      const rightRank = rightSeed.seedInStage ?? Number.POSITIVE_INFINITY;
      return leftRank - rightRank || (leftSeed.teamNo ?? Infinity) - (rightSeed.teamNo ?? Infinity);
    });
    const placements = resolveEliminationPlacements(bracket, played.results, 8, seeds);

    expect(placements.placements.filter((placement) => placement.rank === 5).map((placement) => placement.teamId)
      .slice(0, 2)).toEqual(ordered);
  });

  it('orders a seeded team first, then missing seeds by team number', () => {
    const result = teamAtPlacementSeed(
      ['unseeded-8', 'seeded-3', 'unseeded-2'],
      2,
      [
        { teamId: 'unseeded-8', seedInStage: null, teamNo: 8 },
        { teamId: 'seeded-3', seedInStage: 3, teamNo: 99 },
        { teamId: 'unseeded-2', seedInStage: null, teamNo: 2 },
      ],
    );

    expect(result).toBe('unseeded-2');
  });
});

function seedRank(key: string, side: 'a' | 'b'): number | null {
  const match = /p(\d+)-(\d+)(?::(s1|s2|f|t))?$/.exec(key);
  if (match === null) return null;
  const size = Number(match[2]) - Number(match[1]) + 1;
  if (match[3] === 's1') return size === 3 ? (side === 'a' ? 2 : 3) : side === 'a' ? 1 : 4;
  if (match[3] === 's2') return side === 'a' ? 2 : 3;
  if (match[3] === 'f' && size === 3) return side === 'a' ? 1 : null;
  if (match[3] !== undefined) return null;
  return side === 'a' ? 1 : 2;
}

describe('S8b single-elimination ties', () => {
  it.each([
    [4, [1, 2, 3, 3]],
    [8, [1, 2, 3, 3, 5, 5, 5, 5]],
  ] as const)('ties the eliminated bands for %i teams without placement games', (teamCount, ranks) => {
    const config: StageConfig = {
      format: 'single_elim',
      pointsToWin: 13,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
      placementScope: 8,
      tieMode: 'tie',
    };
    const bracket = generateSingleElimination(teams(teamCount), config);

    expect(bracket.matches.some((match) => match.key.startsWith('pl:'))).toBe(false);
    const played = simulate(bracket);
    const placements = resolveEliminationPlacements(bracket, played.results, 8);

    expect(placements.complete).toBe(true);
    expect(placements.placements.map((placement) => placement.rank)).toEqual(ranks);
    expect(new Set(placements.placements.map((placement) => placement.teamId)).size).toBe(teamCount);
  });
});
