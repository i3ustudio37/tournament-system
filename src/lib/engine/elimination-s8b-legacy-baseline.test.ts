import { expect, it } from 'vitest';

import { generateDoubleElimination, resolveEliminationPlacements } from './elimination';
import type { GeneratedBracket, GeneratedMatch, MatchResult, StageConfig, Team } from './types';

function teams(count: number): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `t${index + 1}`,
    name: `Team ${index + 1}`,
    seed: index + 1,
  }));
}

function snapshot(bracket: GeneratedBracket, config: StageConfig) {
  const outcomes = new Map<string, { winner: string; loser: string | null }>();
  const results: MatchResult[] = [];
  const byKey = new Map(bracket.matches.map((match) => [match.key, match]));

  const teamIn = (slot: GeneratedMatch['a']): string | null => {
    if (slot.kind === 'team') return slot.teamId;
    if (slot.kind === 'bye') return null;
    if (slot.kind === 'band') throw new Error('legacy snapshot unexpectedly received a band feed');
    if (slot.kind !== 'winner_of' && slot.kind !== 'loser_of') throw new Error('Unexpected legacy feed');
    const source = outcomes.get(slot.matchKey);
    if (source === undefined) throw new Error(`unresolved snapshot source ${slot.matchKey}`);
    return slot.kind === 'winner_of' ? source.winner : source.loser;
  };

  for (const match of [...bracket.matches].sort(
    (left, right) => left.round - right.round || left.key.localeCompare(right.key),
  )) {
    const a = teamIn(match.a);
    const b = teamIn(match.b);
    if (a === null && b === null) throw new Error(`empty snapshot match ${match.key}`);
    if (a === null || b === null) {
      const winner = a ?? b;
      if (winner === null) throw new Error(`unresolved snapshot winner ${match.key}`);
      outcomes.set(match.key, { winner, loser: null });
      continue;
    }
    results.push({ key: match.key, teamAId: a, teamBId: b, scoreA: 13, scoreB: 7 });
    outcomes.set(match.key, { winner: a, loser: b });
  }

  const placements = resolveEliminationPlacements(bracket, results, config.placementScope);
  return {
    matches: [...byKey.values()].map(({ key, round, side, a, b, conditional }) => ({
      key, round, side, a, b, conditional,
    })),
    placements: placements.placements,
  };
}

it('freezes legacy double-elimination generation and placements before S8b', () => {
  const actual = Object.fromEntries(
    [4, 5, 6, 8, 16].flatMap((teamCount) =>
      ([2, 4, 8] as const).flatMap((placementScope) =>
        (['none', 'single', 'reset'] as const).map((grandFinal) => {
          const config: StageConfig = {
            format: 'double_elim',
            pointsToWin: 13,
            time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
            grandFinal,
            placementScope,
          };
          const bracket = generateDoubleElimination(teams(teamCount), config);
          return [`${teamCount} teams / scope ${placementScope} / ${grandFinal}`, snapshot(bracket, config)];
        }),
      ),
    ),
  );

  expect(actual).toMatchSnapshot();
});
