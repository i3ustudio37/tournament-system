import { describe, expect, it } from 'vitest';

import {
  comparePlacementSeeds,
  drawGroupDoubleElimination,
  generateDoubleElimination,
  generateGroupDoubleElimination,
  isWalkover,
  resolveEliminationPlacements,
  snapshotMatchesInput,
  type GeneratedBracket,
  type MatchResult,
  type PlacementScope,
  type Slot,
  type StageConfig,
  type Team,
} from './index';

function teams(count: number, prefix = 'team'): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `${prefix}-${index + 1}`,
    name: `隊伍 ${index + 1}`,
    org: index % 2 === 0 ? '俱樂部 A' : '俱樂部 B',
    seed: index + 1,
    teamNo: index + 1,
  }));
}

function config(groupCount: number, entrantCount: number, overrides: Partial<StageConfig> = {}): StageConfig {
  return {
    format: 'group_double_elim',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 0 },
    groupCount,
    groupMethod: 'seed',
    sameUnit: 'separate',
    placementRule: 'band',
    placementScope: Math.min(8, Math.floor(entrantCount / groupCount)) as PlacementScope,
    tieMode: 'playoff',
    advanceCount: null,
    ...overrides,
  };
}

function resolveSlot(
  slot: Slot,
  outcomes: ReadonlyMap<string, { winner: string; loser: string | null }>,
  bracket: GeneratedBracket,
): string | null {
  if (slot.kind === 'team') return slot.teamId;
  if (slot.kind === 'bye') return null;
  if (slot.kind === 'winner_of' || slot.kind === 'loser_of') {
    const result = outcomes.get(slot.matchKey);
    return result?.[slot.kind === 'winner_of' ? 'winner' : 'loser'] ?? null;
  }
  const losingTeams = slot.sources.flatMap((key) => {
    const loser = outcomes.get(key)?.loser;
    return loser === undefined || loser === null ? [] : [loser];
  });
  const ordered = [...losingTeams].sort((left, right) => {
    const leftSeed = bracket.placementSeeds?.find((seed) => seed.teamId === left);
    const rightSeed = bracket.placementSeeds?.find((seed) => seed.teamId === right);
    if (!leftSeed || !rightSeed) return left.localeCompare(right);
    return comparePlacementSeeds(leftSeed, rightSeed);
  });
  return ordered[slot.seedRank - 1] ?? null;
}

function decideEveryMatch(bracket: GeneratedBracket): MatchResult[] {
  const outcomes = new Map<string, { winner: string; loser: string | null }>();
  const results: MatchResult[] = [];
  for (const match of [...bracket.matches].sort((left, right) => left.round - right.round || left.key.localeCompare(right.key))) {
    const teamA = resolveSlot(match.a, outcomes, bracket);
    const teamB = resolveSlot(match.b, outcomes, bracket);
    if (teamA === null && teamB === null) continue;
    const winner = (teamA ?? teamB) as string;
    if (teamA === null || teamB === null) {
      outcomes.set(match.key, { winner, loser: null });
      continue;
    }
    outcomes.set(match.key, { winner: teamA, loser: teamB });
    results.push({ key: match.key, teamAId: teamA, teamBId: teamB, scoreA: 13, scoreB: 7 });
  }
  return results;
}

describe('group double elimination', () => {
  it.each([4, 5, 6, 8])('reuses the no-final band double-elimination graph for %i teams per group', (perGroup) => {
    const entrants = teams(perGroup * 2);
    const stageConfig = config(2, entrants.length, { placementScope: perGroup as PlacementScope });
    const groups = [entrants.slice(0, perGroup), entrants.slice(perGroup)];
    const snapshot = {
      version: 1 as const,
      kind: 'group_double_elim' as const,
      method: 'seed' as const,
      sameUnit: 'allow' as const,
      groupCount: 2,
      inputTeamIds: entrants.map((team) => team.id).sort(),
      groups: groups.map((group) => group.map((team) => team.id)),
      bracketOrders: groups.map((group) => group.map((team) => team.id)),
    };
    const generated = generateGroupDoubleElimination(entrants, { ...stageConfig, sameUnit: 'allow' }, snapshot);
    const oneGroup = generateDoubleElimination(groups[0], {
      ...stageConfig,
      format: 'double_elim',
      grandFinal: 'none',
    });

    expect(generated.matches).toHaveLength(oneGroup.matches.length * 2);
    expect(oneGroup.matches).toHaveLength(perGroup === 4 ? 5 : perGroup === 5 ? 12 : perGroup === 6 ? 14 : 15);
    expect(generated.matches.some((match) => match.key.includes(':gf:'))).toBe(false);
    for (const group of [1, 2]) {
      const matches = generated.matches.filter((match) => match.group === group);
      expect(matches).toHaveLength(oneGroup.matches.length);
      expect(matches.every((match) => match.key.startsWith(`gde:g${group}:`))).toBe(true);
      expect(matches.filter(isWalkover)).toHaveLength(oneGroup.matches.filter(isWalkover).length);
      for (const match of matches) {
        for (const slot of [match.a, match.b]) {
          if (slot.kind === 'winner_of' || slot.kind === 'loser_of') {
            expect(slot.matchKey).toMatch(new RegExp(`^gde:g${group}:`));
          }
          if (slot.kind === 'band') {
            expect(slot.sources.every((source) => source.startsWith(`gde:g${group}:`))).toBe(true);
          }
        }
      }
    }
  });

  it('replays a saved group and per-group bracket draw exactly', () => {
    const entrants = teams(12);
    const stageConfig = config(3, entrants.length, { placementScope: 4 });
    let state = 17;
    const rng = () => ((state = (state * 48271) % 2147483647) % 1000) / 1000;
    const snapshot = drawGroupDoubleElimination(entrants, {
      method: 'random',
      sameUnit: 'separate',
      groupCount: 3,
    }, rng);
    const first = generateGroupDoubleElimination(entrants, {
      ...stageConfig,
      groupMethod: 'random',
      sameUnit: 'separate',
    }, snapshot);
    const replay = generateGroupDoubleElimination(entrants, {
      ...stageConfig,
      groupMethod: 'random',
      sameUnit: 'separate',
    }, structuredClone(snapshot));

    expect(snapshot.kind).toBe('group_double_elim');
    expect(snapshot.bracketOrders).toHaveLength(3);
    expect(snapshotMatchesInput(snapshot, entrants, {
      groupCount: 3,
      groupMethod: 'random',
      sameUnit: 'separate',
    })).toBe(true);
    expect(replay.matches).toEqual(first.matches);
    expect(replay.groupAssignments).toEqual(first.groupAssignments);
  });

  it.each([4, 5, 6, 8])('resolves group champions, runners-up and band placements for %i entrants', (perGroup) => {
    const entrants = teams(perGroup * 2);
    const generated = generateGroupDoubleElimination(entrants, config(2, entrants.length, {
      placementScope: perGroup as PlacementScope,
    }));
    const firstGroup = generated.groupBrackets?.[0];
    if (firstGroup !== undefined) {
      const localResults = decideEveryMatch(firstGroup.bracket);
      const localPlacements = resolveEliminationPlacements(firstGroup.bracket, localResults, perGroup as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
      expect(localPlacements.complete, JSON.stringify({ localPlacements, localResults })).toBe(true);
    }
    // The child graphs use local `de:*` keys. Rewrite those results to their
    // namespaced keys exactly as the wrapper generator does.
    const prefixedResults = generated.groupBrackets?.flatMap(({ group, bracket }) =>
      decideEveryMatch(bracket).map((result) => ({
        ...result,
        key: result.key.startsWith('pl:de:')
          ? `gde:g${group}:pl:${result.key.slice('pl:de:'.length)}`
          : `gde:g${group}:${result.key.slice('de:'.length)}`,
      })),
    ) ?? [];
    const resolved = resolveEliminationPlacements(generated, prefixedResults, perGroup as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);

    expect(resolved.complete, JSON.stringify(resolved)).toBe(true);
    for (const { group, bracket } of generated.groupBrackets ?? []) {
      const groupPlacements = resolved.placements.filter((placement) => placement.group === group);
      const winnersFinal = bracket.matches
        .filter((match) => match.side === 'winners')
        .sort((left, right) => right.round - left.round)[0];
      const losersFinal = bracket.matches
        .filter((match) => match.side === 'losers')
        .sort((left, right) => right.round - left.round)[0];
      const resultByKey = new Map(prefixedResults.map((result) => [result.key, result]));
      const winnerOf = (key: string) => {
        const result = resultByKey.get(`gde:g${group}:${key.slice(key.startsWith('pl:') ? 'pl:de:'.length : 'de:'.length)}`);
        return result === undefined ? null : result.scoreA > result.scoreB ? result.teamAId : result.teamBId;
      };
      expect(groupPlacements.find((placement) => placement.rank === 1)?.teamId)
        .toBe(winnerOf(winnersFinal.key));
      expect(groupPlacements.find((placement) => placement.rank === 2)?.teamId)
        .toBe(winnerOf(losersFinal.key));
      expect(groupPlacements.every((placement) => placement.group === group)).toBe(true);
      expect(bracket.matches.some((match) => match.key.startsWith('de:gf:'))).toBe(false);
    }
  });

  it('resolves tie-mode band ranks independently within each group', () => {
    const entrants = teams(16);
    const generated = generateGroupDoubleElimination(
      entrants,
      config(2, entrants.length, { placementScope: 8, tieMode: 'tie' }),
    );
    const results = generated.groupBrackets?.flatMap(({ group, bracket }) =>
      decideEveryMatch(bracket).map((result) => ({
        ...result,
        key: result.key.startsWith('pl:de:')
          ? `gde:g${group}:pl:${result.key.slice('pl:de:'.length)}`
          : `gde:g${group}:${result.key.slice('de:'.length)}`,
      })),
    ) ?? [];
    const resolved = resolveEliminationPlacements(generated, results, 8);

    expect(resolved.complete).toBe(true);
    expect(resolved.placements).toHaveLength(16);
    expect(generated.matches.some((match) => match.side === 'placement')).toBe(false);
    for (const group of [1, 2]) {
      const placements = resolved.placements.filter((placement) => placement.group === group);
      const bracket = generated.groupBrackets?.find((item) => item.group === group)?.bracket;
      const expectedRanks = [
        1,
        2,
        ...(bracket?.placementBands ?? []).flatMap((band) =>
          Array.from({ length: band.sources.length }, () => band.startRank),
        ),
      ].sort((left, right) => left - right);
      const ranks = placements.map((placement) => placement.rank).sort((left, right) => left - right);
      expect(ranks).toEqual(expectedRanks);
      expect(new Set(ranks).size).toBeLessThan(ranks.length);
      expect(placements.every((placement) => placement.teamId !== null)).toBe(true);
    }
  });
});

describe('group double elimination honours the drawn bracket order', () => {
  it('places each group by standard seeding of its saved bracket order, not by team seed', () => {
    const roster = teams(8);
    const byId = new Map(roster.map((team) => [team.id, team]));
    // Deliberately against the teams' own seeds, like a random draw would be.
    const snapshot = {
      version: 1 as const,
      kind: 'group_double_elim' as const,
      method: 'random' as const,
      sameUnit: 'allow' as const,
      groupCount: 2,
      inputTeamIds: roster.map((team) => team.id).sort(),
      groups: [
        ['team-1', 'team-2', 'team-3', 'team-4'],
        ['team-5', 'team-6', 'team-7', 'team-8'],
      ],
      bracketOrders: [
        ['team-3', 'team-4', 'team-1', 'team-2'],
        ['team-8', 'team-6', 'team-7', 'team-5'],
      ],
    };
    const bracket = generateGroupDoubleElimination(roster, config(2, 8), snapshot);
    const firstRound = (group: number) =>
      bracket.matches
        .filter((match) => match.key.startsWith(`gde:g${group}:wb:r1:`))
        .sort((left, right) => left.key.localeCompare(right.key))
        .map((match) => [match.a, match.b].map((slot) => (slot.kind === 'team' ? slot.teamId : null)));

    // seedOrder(4) = [1, 4, 2, 3]: seed 1 v seed 4, seed 2 v seed 3.
    expect(firstRound(1)).toEqual([['team-3', 'team-2'], ['team-4', 'team-1']]);
    expect(firstRound(2)).toEqual([['team-8', 'team-5'], ['team-6', 'team-7']]);
    expect(byId.size).toBe(8);
  });
});
