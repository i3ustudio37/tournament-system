import { expect, it } from 'vitest';

import { generateSingleElimination, resolveEliminationPlacements } from './elimination';
import type { GeneratedBracket, GeneratedMatch, MatchResult, PlacementScope, StageConfig, Team } from './types';

function teams(count: number): Team[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `t${index + 1}`,
    name: `Team ${index + 1}`,
    seed: index + 1,
  }));
}

function legacyConfig(placementScope: PlacementScope): StageConfig {
  return {
    format: 'single_elim',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
    placementScope,
  };
}

function snapshot(bracket: GeneratedBracket) {
  const outcomes = new Map<string, { winner: string; loser: string | null }>();
  const results: MatchResult[] = [];

  const teamIn = (slot: GeneratedMatch['a']): string | null => {
    if (slot.kind === 'team') return slot.teamId;
    if (slot.kind === 'bye') return null;
    if (slot.kind === 'band') throw new Error('S8a snapshot unexpectedly received a band feed');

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

  const placements = resolveEliminationPlacements(bracket, results);
  return {
    matchKeys: bracket.matches.map((match) => match.key),
    scope: placements.scope,
    rankings: placements.placements.map(({ rank, teamId, decidedBy }) => ({
      rank,
      teamId,
      decidedBy,
    })),
  };
}

it('matches the pre-S8a single-elimination key and ranking snapshots', () => {
  const actual = Object.fromEntries(
    [4, 5, 6, 8, 16].flatMap((teamCount) =>
      ([2, 4, 8] as const).map((placementScope) => {
        const bracket = generateSingleElimination(teams(teamCount), legacyConfig(placementScope));
        return [`${teamCount} teams / scope ${placementScope}`, snapshot(bracket)];
      }),
    ),
  );

  expect(actual).toMatchSnapshot();
});
