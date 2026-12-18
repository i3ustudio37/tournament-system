import { describe, expect, it } from 'vitest';

import {
  generateDoubleElimination,
  generateGroupDoubleElimination,
  generateSingleElimination,
  orderTeamsByPlacementSeed,
  rankAllEntrants,
  type GeneratedBracket,
  type MatchResult,
  type PlacementScope,
  type Slot,
  type StageConfig,
  type Team,
} from './index';

function teams(count: number): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `t${index + 1}`,
    name: `隊伍 ${index + 1}`,
    seed: index + 1,
    teamNo: index + 1,
  }));
}

const seedNo = (teamId: string) => Number(/(\d+)$/.exec(teamId)![1]);

function config(
  format: StageConfig['format'],
  placementScope: PlacementScope,
  overrides: Partial<StageConfig> = {},
): StageConfig {
  return {
    format,
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 0 },
    placementScope,
    ...(format === 'double_elim' ? { placementRule: 'band' as const, grandFinal: 'none' as const } : {}),
    ...overrides,
  };
}

function teamIn(
  slot: Slot,
  outcomes: ReadonlyMap<string, { winner: string; loser: string | null }>,
  bracket: GeneratedBracket,
): string | null {
  if (slot.kind === 'team') return slot.teamId;
  if (slot.kind === 'bye') return null;
  if (slot.kind === 'winner_of' || slot.kind === 'loser_of') {
    return outcomes.get(slot.matchKey)?.[slot.kind === 'winner_of' ? 'winner' : 'loser'] ?? null;
  }
  const losers = slot.sources.flatMap((key) => {
    const loser = outcomes.get(key)?.loser;
    return loser === undefined || loser === null ? [] : [loser];
  });
  return orderTeamsByPlacementSeed(losers, bracket.placementSeeds ?? [])[slot.seedRank - 1] ?? null;
}

/** Plays every match; the lower team number wins unless `pick` says otherwise. */
function playAll(
  bracket: GeneratedBracket,
  pick: (a: string, b: string) => string = (a, b) => (seedNo(a) < seedNo(b) ? a : b),
  skip: (key: string) => boolean = () => false,
): MatchResult[] {
  const outcomes = new Map<string, { winner: string; loser: string | null }>();
  const results: MatchResult[] = [];
  const ordered = [...bracket.matches].sort(
    (left, right) => left.round - right.round || left.key.localeCompare(right.key),
  );
  for (const match of ordered) {
    const a = teamIn(match.a, outcomes, bracket);
    const b = teamIn(match.b, outcomes, bracket);
    if (a === null && b === null) continue;
    if (a === null || b === null) {
      outcomes.set(match.key, { winner: (a ?? b)!, loser: null });
      continue;
    }
    if (skip(match.key)) continue;
    const winner = pick(a, b);
    outcomes.set(match.key, { winner, loser: winner === a ? b : a });
    results.push({
      key: match.key,
      teamAId: a,
      teamBId: b,
      scoreA: winner === a ? 13 : 7,
      scoreB: winner === a ? 7 : 13,
    });
  }
  return results;
}

function expectCompleteUniqueOrder(
  ranking: ReturnType<typeof rankAllEntrants>,
  expectedTeams: readonly Team[],
) {
  expect(ranking.map((entry) => entry.order)).toEqual(
    Array.from({ length: expectedTeams.length }, (_unused, index) => index + 1),
  );
  expect(new Set(ranking.map((entry) => entry.teamId))).toEqual(
    new Set(expectedTeams.map((team) => team.id)),
  );
}

const SIZES = [3, 5, 6, 7, 8, 12, 16] as const;

describe('rankAllEntrants: single elimination', () => {
  it.each(['single_elim', 'double_elim'] as const)('scope 1 keeps the %s runner-up before earlier eliminations', (format) => {
    const stage = config(format, 1);
    const bracket = format === 'single_elim'
      ? generateSingleElimination(teams(4), stage)
      : generateDoubleElimination(teams(4), stage);
    const ranking = rankAllEntrants(bracket, playAll(bracket), stage);
    expect(ranking.map((entry) => entry.teamId)).toEqual(['t1', 't2', 't3', 't4']);
    expect(ranking[1]).toMatchObject({ placementRank: null });
    expect(ranking[1].eliminatedRound).not.toBeNull();
  });

  it.each(SIZES.flatMap((size) => ([2, 4, 8] as const).filter((scope) => scope <= size)
    .map((scope) => [size, scope] as const)))(
    '%i teams, placement scope %i: chalk results rank every team in seed order',
    (size, scope) => {
      const entrants = teams(size);
      const bracket = generateSingleElimination(entrants, config('single_elim', scope));
      const ranking = rankAllEntrants(bracket, playAll(bracket), config('single_elim', scope));
      expectCompleteUniqueOrder(ranking, entrants);
      expect(ranking.map((entry) => entry.teamId)).toEqual(entrants.map((team) => team.id));
    },
  );

  it('keeps a bye team out of the round it skipped', () => {
    // 5 teams: t4 plays t5 in round 1, while t1..t3 have a bye. Scope 2.
    const entrants = teams(5);
    const bracket = generateSingleElimination(entrants, config('single_elim', 2));
    const ranking = rankAllEntrants(bracket, playAll(bracket), config('single_elim', 2));
    const byTeam = new Map(ranking.map((entry) => [entry.teamId, entry]));
    expect(byTeam.get('t5')!.eliminatedRound).toBe(1);
    expect(byTeam.get('t5')!.order).toBe(5);
    expect(byTeam.get('t4')!.order).toBe(4);
  });

  it('puts a later elimination ahead of a better seed that fell earlier, then breaks ties by seed', () => {
    const entrants = teams(8);
    // The 8-seed upsets the 1-seed in round 1 but is stopped in round 2.
    const upset = (a: string, b: string) =>
      [a, b].includes('t8') && [a, b].includes('t1')
        ? 't8'
        : [a, b].includes('t8')
          ? (a === 't8' ? b : a)
          : seedNo(a) < seedNo(b) ? a : b;
    const bracket = generateSingleElimination(entrants, config('single_elim', 2, { tieMode: 'tie' }));
    const ranking = rankAllEntrants(bracket, playAll(bracket, upset), config('single_elim', 2));
    expectCompleteUniqueOrder(ranking, entrants);
    const orderOf = (id: string) => ranking.find((entry) => entry.teamId === id)!.order;
    // t1 lost in round 1 (with t5,t6,t7... losers of round 1) and t8 lost in round 2.
    expect(orderOf('t8')).toBeLessThan(orderOf('t1'));
    const roundOne = ranking.filter((entry) => entry.eliminatedRound === 1);
    expect(roundOne.map((entry) => seedNo(entry.teamId))).toEqual(
      [...roundOne.map((entry) => seedNo(entry.teamId))].sort((x, y) => x - y),
    );
  });

  it('plan §3.2: top 4 by the placement games, then the round-1 losers by pre-stage seed', () => {
    const entrants = teams(8);
    // Quarter-final winners t1, t4, t2, t6: the losers are t8, t5, t7 and t3.
    const picks = new Set(['t1', 't4', 't2', 't6']);
    const pick = (a: string, b: string) =>
      picks.has(a) ? a : picks.has(b) ? b : seedNo(a) < seedNo(b) ? a : b;
    const bracket = generateSingleElimination(entrants, config('single_elim', 4));
    const ranking = rankAllEntrants(bracket, playAll(bracket, pick), config('single_elim', 4));
    expectCompleteUniqueOrder(ranking, entrants);
    const outside = ranking.filter((entry) => entry.placementRank === null);
    expect(outside.map((entry) => entry.teamId)).toEqual(['t3', 't5', 't7', 't8']);
    expect(outside.map((entry) => entry.order)).toEqual([5, 6, 7, 8]);
    expect(ranking.slice(0, 4).every((entry) => entry.placementRank !== null)).toBe(true);
    expect(ranking.slice(0, 4).map((entry) => entry.placementRank)).toEqual([1, 2, 3, 4]);

    // Seeded as a snake into two groups: positions 1,4,5,8 and 2,3,6,7.
    const ids = ranking.map((entry) => entry.teamId);
    const groupA = [ids[0], ids[3], ids[4], ids[7]];
    const groupB = [ids[1], ids[2], ids[5], ids[6]];
    expect(groupA.slice(2)).toEqual(['t3', 't8']);
    expect(groupB.slice(2)).toEqual(['t5', 't7']);
  });

  it('leaves undecided teams after the decided ones, in seed order', () => {
    const entrants = teams(8);
    const bracket = generateSingleElimination(entrants, config('single_elim', 2));
    const ranking = rankAllEntrants(
      bracket,
      playAll(bracket, undefined, (key) => !key.startsWith('se:r1')),
      config('single_elim', 2),
    );
    expectCompleteUniqueOrder(ranking, entrants);
    expect(ranking.slice(0, 4).map((entry) => entry.eliminatedRound)).toEqual([1, 1, 1, 1]);
  });
});

describe('rankAllEntrants: double elimination (band)', () => {
  it.each(SIZES.flatMap((size) => ([2, 4, 8] as const).filter((scope) => scope <= size)
    .flatMap((scope) => (['playoff', 'tie'] as const).map((tie) => [size, scope, tie] as const))))(
    '%i teams, scope %i, %s: unique order, champion first, later eliminations first',
    (size, scope, tieMode) => {
      const entrants = teams(size);
      const stage = config('double_elim', scope, { tieMode });
      const bracket = generateDoubleElimination(entrants, stage);
      const ranking = rankAllEntrants(bracket, playAll(bracket), stage);
      expectCompleteUniqueOrder(ranking, entrants);
      expect(ranking[0].teamId).toBe('t1');
      const outside = ranking.filter((entry) => entry.placementRank === null);
      const rounds = outside.map((entry) => entry.eliminatedRound!);
      expect(rounds).toEqual([...rounds].sort((left, right) => right - left));
      for (let index = 1; index < outside.length; index += 1) {
        if (outside[index].eliminatedRound === outside[index - 1].eliminatedRound) {
          expect(seedNo(outside[index].teamId)).toBeGreaterThan(seedNo(outside[index - 1].teamId));
        }
      }
    },
  );
});

describe('rankAllEntrants: group double elimination', () => {
  function groupStage(sizes: readonly number[], scope: PlacementScope) {
    const entrants = teams(sizes.reduce((sum, size) => sum + size, 0));
    let offset = 0;
    const groups = sizes.map((size) => {
      const slice = entrants.slice(offset, offset + size);
      offset += size;
      return slice;
    });
    const stage = config('group_double_elim', scope, {
      groupCount: sizes.length,
      tieMode: 'playoff',
      advanceCount: entrants.length,
    });
    const bracket = generateGroupDoubleElimination(entrants, stage, {
      version: 1,
      kind: 'group_double_elim',
      method: 'seed',
      sameUnit: 'allow',
      groupCount: sizes.length,
      inputTeamIds: entrants.map((team) => team.id).sort(),
      groups: groups.map((group) => group.map((team) => team.id)),
      bracketOrders: groups.map((group) => group.map((team) => team.id)),
    });
    return { entrants, groups, stage, bracket };
  }

  it('8 teams in 2 groups, scope 2: interleaves every group position', () => {
    const { entrants, stage, bracket } = groupStage([4, 4], 2);
    const ranking = rankAllEntrants(bracket, playAll(bracket), stage);
    expectCompleteUniqueOrder(ranking, entrants);
    expect(ranking.map((entry) => entry.group)).toEqual([1, 2, 1, 2, 1, 2, 1, 2]);
    expect(ranking.map((entry) => entry.groupOrder)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    expect(ranking.slice(0, 4).map((entry) => entry.placementRank)).toEqual([1, 1, 2, 2]);
    expect(ranking.slice(4).every((entry) => entry.placementRank === null)).toBe(true);
  });

  it('10 teams in 3 uneven groups: everyone ranked, the longer group runs last', () => {
    const { entrants, stage, bracket } = groupStage([4, 3, 3], 2);
    const ranking = rankAllEntrants(bracket, playAll(bracket), stage);
    expectCompleteUniqueOrder(ranking, entrants);
    expect(ranking.map((entry) => entry.group)).toEqual([1, 2, 3, 1, 2, 3, 1, 2, 3, 1]);
    expect(ranking.at(-1)!.groupOrder).toBe(4);
  });
});
