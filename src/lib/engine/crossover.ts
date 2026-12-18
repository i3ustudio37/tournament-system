import type { DrawRng } from './draw';
import { seedOrder } from './elimination';
export type { DrawRng } from './draw';

/** A source-group place used to describe one fixed bracket position. */
export interface CrossoverSlot {
  group: number;
  rank: number;
}

export interface CrossoverPair {
  a: CrossoverSlot;
  b: CrossoverSlot;
}

/** Minimal advancement facts used by the pure pairing helpers. */
export interface AdvancementQualifier {
  teamId: string;
  group: number | null;
  rank: number;
  ranking?: { won: number; pointsDiff: number; pointsFor: number; played?: number; pointsAgainst?: number };
}

export interface DrawAdvancementConstraints {
  groupCount: number;
  /** Fill candidates that must occupy the lowest-ranked seeds in this order. */
  lowestSeedTeamIds?: readonly string[];
}

export interface AdvancementPairingConflicts {
  sameGroup: number;
  championAgainstChampion: number;
  nonChampionBye: number;
}

export interface DrawAdvancementResult {
  /** Entrants ordered by seed number (index 0 is seed 1). */
  order: AdvancementQualifier[];
  /** First-round positions in match order, including the empty side of a bye. */
  firstRound: Array<{ a: AdvancementQualifier | null; b: AdvancementQualifier | null }>;
  byeTeamIds: string[];
  conflicts: AdvancementPairingConflicts;
}

export interface FilledAdvancementQualifier extends AdvancementQualifier {
  order: number;
}

function isPowerOfTwo(value: number): boolean {
  return value > 0 && Number.isInteger(Math.log2(value));
}

function nextPowerOfTwo(value: number): number {
  let result = 1;
  while (result < value) result *= 2;
  return result;
}

function randomIndex(rng: DrawRng, upperExclusive: number): number {
  const value = rng();
  if (!Number.isFinite(value) || value < 0 || value >= 1) {
    throw new RangeError('draw rng must return a finite number in [0, 1)');
  }
  return Math.floor(value * upperExclusive);
}

function shuffled<T>(values: readonly T[], rng: DrawRng): T[] {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = randomIndex(rng, index + 1);
    [result[index], result[other]] = [result[other]!, result[index]!];
  }
  return result;
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function crossoverCost(
  assigned: ReadonlyMap<number, CrossoverSlot>,
  seed: number,
  group: number,
  bracketOrder: readonly number[],
  positionOfSeed: ReadonlyMap<number, number>,
): readonly [number, number, number, number] {
  const position = positionOfSeed.get(seed)!;
  const conflict = [0, 0, 0, 0];
  const opponentSeed = bracketOrder[position % 2 === 0 ? position + 1 : position - 1];
  if (opponentSeed !== undefined && assigned.get(opponentSeed)?.group === group) conflict[0] = 1;

  let level = 1;
  for (let blockSize = 4; blockSize <= 16; blockSize *= 2, level += 1) {
    const blockStart = Math.floor(position / blockSize) * blockSize;
    const blockEnd = blockStart + blockSize;
    const repeated = bracketOrder.slice(blockStart, blockEnd).some((otherSeed) =>
      assigned.get(otherSeed)?.group === group,
    );
    if (repeated) conflict[level] = 1;
  }
  return conflict as unknown as readonly [number, number, number, number];
}

/**
 * Minimum lexicographic assignment of groups to one rank layer. The encoded
 * edge cost preserves the Python reference's (cost tuple, permutation) order.
 */
function minimumLayerAssignment(
  groupCount: number,
  rank: number,
  assigned: ReadonlyMap<number, CrossoverSlot>,
  bracketOrder: readonly number[],
  positionOfSeed: ReadonlyMap<number, number>,
): number[] {
  const base = BigInt(groupCount + 1);
  const permutationRange = BigInt(groupCount) ** BigInt(groupCount);
  const edgeCosts = Array.from({ length: groupCount }, (_unused, row) =>
    Array.from({ length: groupCount }, (_unusedGroup, column) => {
      const seed = (rank - 1) * groupCount + row + 1;
      const cost = crossoverCost(assigned, seed, column + 1, bracketOrder, positionOfSeed);
      const primary = ((BigInt(cost[0]) * base + BigInt(cost[1])) * base + BigInt(cost[2])) * base + BigInt(cost[3]);
      const lexicographicWeight = BigInt(column) * BigInt(groupCount) ** BigInt(groupCount - row - 1);
      return primary * permutationRange + lexicographicWeight;
    }),
  );

  // Hungarian assignment, using BigInt so the cost tuple and lexicographic
  // permutation tie-break remain exact even for 32 groups.
  const size = groupCount;
  const u = Array<bigint>(size + 1).fill(BigInt(0));
  const v = Array<bigint>(size + 1).fill(BigInt(0));
  const p = Array<number>(size + 1).fill(0);
  const way = Array<number>(size + 1).fill(0);
  const infinity = BigInt(1) << BigInt(512);

  for (let row = 1; row <= size; row += 1) {
    p[0] = row;
    let column0 = 0;
    const minValue = Array<bigint>(size + 1).fill(infinity);
    const used = Array<boolean>(size + 1).fill(false);
    do {
      used[column0] = true;
      const row0 = p[column0]!;
      let delta = infinity;
      let column1 = 0;
      for (let column = 1; column <= size; column += 1) {
        if (used[column]) continue;
        const current = edgeCosts[row0 - 1]![column - 1]! - u[row0]! - v[column]!;
        if (current < minValue[column]!) {
          minValue[column] = current;
          way[column] = column0;
        }
        if (minValue[column]! < delta) {
          delta = minValue[column]!;
          column1 = column;
        }
      }
      for (let column = 0; column <= size; column += 1) {
        if (used[column]) {
          u[p[column]!] = u[p[column]!]! + delta;
          v[column] = v[column]! - delta;
        } else {
          minValue[column] = minValue[column]! - delta;
        }
      }
      column0 = column1;
    } while (p[column0] !== 0);

    do {
      const column1 = way[column0]!;
      p[column0] = p[column1]!;
      column0 = column1;
    } while (column0 !== 0);
  }

  const result = Array<number>(size).fill(-1);
  for (let column = 1; column <= size; column += 1) {
    result[p[column]! - 1] = column - 1;
  }
  return result;
}

/**
 * Return every first-round position for a grouped field whose size is a power
 * of two. The rank-layer optimizer matches the supplied Python reference.
 */
export function crossoverSlots(groupCount: number, perGroup: number): CrossoverPair[] {
  if (!Number.isSafeInteger(groupCount) || groupCount < 2) {
    throw new RangeError('groupCount must be an integer of at least 2');
  }
  if (!Number.isSafeInteger(perGroup) || perGroup < 1) {
    throw new RangeError('perGroup must be a positive integer');
  }
  const size = groupCount * perGroup;
  if (!Number.isSafeInteger(size) || !isPowerOfTwo(size)) {
    throw new RangeError('crossover field size must be a power of two');
  }

  const bracketOrder = seedOrder(size);
  const positionOfSeed = new Map(bracketOrder.map((seed, position) => [seed, position]));
  const assigned = new Map<number, CrossoverSlot>();
  for (let group = 1; group <= groupCount; group += 1) {
    assigned.set(group, { group, rank: 1 });
  }

  for (let rank = 2; rank <= perGroup; rank += 1) {
    const permutation = minimumLayerAssignment(
      groupCount,
      rank,
      assigned,
      bracketOrder,
      positionOfSeed,
    );
    permutation.forEach((groupIndex, index) => {
      assigned.set((rank - 1) * groupCount + index + 1, {
        group: groupIndex + 1,
        rank,
      });
    });
  }

  return Array.from({ length: size / 2 }, (_unused, matchIndex) => {
    const seedA = bracketOrder[matchIndex * 2]!;
    const seedB = bracketOrder[matchIndex * 2 + 1]!;
    return { a: assigned.get(seedA)!, b: assigned.get(seedB)! };
  });
}

function isChampion(candidate: AdvancementQualifier): boolean {
  return candidate.group !== null && candidate.rank === 1;
}

type PairCost = readonly [sameGroup: number, championPair: number];

function pairCost(
  left: AdvancementQualifier,
  right: AdvancementQualifier,
  avoidChampionPairs: boolean,
): PairCost {
  return [
    left.group !== null && left.group === right.group ? 1 : 0,
    avoidChampionPairs && isChampion(left) && isChampion(right) ? 1 : 0,
  ];
}

function comparePairCost(left: PairCost, right: PairCost): number {
  return left[0] - right[0] || left[1] - right[1];
}

function addPairCost(left: PairCost, right: PairCost): PairCost {
  return [left[0] + right[0], left[1] + right[1]];
}

function exactMinimumPairs(
  input: readonly AdvancementQualifier[],
  avoidChampionPairs: boolean,
  lowestSeedTeamIds: ReadonlySet<string>,
  rng: DrawRng,
): { pairs: Array<[AdvancementQualifier, AdvancementQualifier]>; cost: PairCost } {
  const candidates = shuffled(input, rng);
  const fullMask = 2 ** candidates.length - 1;
  const memo = new Map<number, { cost: PairCost; partners: number[] }>();

  const solve = (mask: number): { cost: PairCost; partners: number[] } => {
    if (mask === 0) return { cost: [0, 0], partners: [] };
    const cached = memo.get(mask);
    if (cached) return cached;
    let first = 0;
    while (Math.floor(mask / 2 ** first) % 2 === 0) first += 1;
    const withoutFirst = mask - 2 ** first;
    let bestCost: PairCost | null = null;
    const partners: number[] = [];

    for (let partner = first + 1; partner < candidates.length; partner += 1) {
      if (Math.floor(withoutFirst / 2 ** partner) % 2 === 0) continue;
      if (
        lowestSeedTeamIds.has(candidates[first]!.teamId) &&
        lowestSeedTeamIds.has(candidates[partner]!.teamId)
      ) continue;
      const restMask = withoutFirst - 2 ** partner;
      const rest = solve(restMask);
      if (!Number.isFinite(rest.cost[0])) continue;
      const candidateCost = addPairCost(
        pairCost(candidates[first]!, candidates[partner]!, avoidChampionPairs),
        rest.cost,
      );
      const comparison = bestCost === null ? -1 : comparePairCost(candidateCost, bestCost);
      if (comparison < 0) {
        bestCost = candidateCost;
        partners.length = 0;
        partners.push(partner);
      } else if (comparison === 0) {
        partners.push(partner);
      }
    }

    const result = { cost: bestCost ?? [Infinity, 0] as const, partners };
    memo.set(mask, result);
    return result;
  };

  const best = solve(fullMask);
  if (!Number.isFinite(best.cost[0])) throw new RangeError('No feasible advancement pairing');
  const pairs: Array<[AdvancementQualifier, AdvancementQualifier]> = [];
  let mask = fullMask;
  while (mask !== 0) {
    let first = 0;
    while (Math.floor(mask / 2 ** first) % 2 === 0) first += 1;
    const partners = solve(mask).partners;
    const partner = partners.length === 1 ? partners[0]! : partners[randomIndex(rng, partners.length)]!;
    pairs.push([candidates[first]!, candidates[partner]!]);
    mask -= 2 ** first + 2 ** partner;
  }
  return { pairs, cost: best.cost };
}

function greedyPairs(
  input: readonly AdvancementQualifier[],
  avoidChampionPairs: boolean,
  lowestSeedTeamIds: ReadonlySet<string>,
  rng: DrawRng,
): { pairs: Array<[AdvancementQualifier, AdvancementQualifier]>; cost: PairCost } {
  const remaining = shuffled(input, rng);
  const pairs: Array<[AdvancementQualifier, AdvancementQualifier]> = [];
  let total: PairCost = [0, 0];
  while (remaining.length > 0) {
    const loads = new Map<number, number>();
    for (const candidate of remaining) {
      if (candidate.group !== null) loads.set(candidate.group, (loads.get(candidate.group) ?? 0) + 1);
    }
    const maxLoad = Math.max(0, ...loads.values());
    const firstOptions = remaining.filter((candidate) => candidate.group === null
      ? maxLoad === 0
      : loads.get(candidate.group) === maxLoad);
    const first = firstOptions.length === 1
      ? firstOptions[0]!
      : firstOptions[randomIndex(rng, firstOptions.length)]!;
    remaining.splice(remaining.indexOf(first), 1);
    let bestCost: PairCost | null = null;
    let choices: number[] = [];
    for (let index = 0; index < remaining.length; index += 1) {
      if (
        lowestSeedTeamIds.has(first.teamId) &&
        lowestSeedTeamIds.has(remaining[index]!.teamId)
      ) continue;
      const cost = pairCost(first, remaining[index]!, avoidChampionPairs);
      const comparison = bestCost === null ? -1 : comparePairCost(cost, bestCost);
      if (comparison < 0) {
        bestCost = cost;
        choices = [index];
      } else if (comparison === 0) {
        choices.push(index);
      }
    }
    if (choices.length === 0) return { pairs, cost: [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER] };
    const bestLoad = Math.max(...choices.map((index) => {
      const group = remaining[index]!.group;
      return group === null ? 0 : loads.get(group) ?? 0;
    }));
    const balancedChoices = choices.filter((index) => {
      const group = remaining[index]!.group;
      return (group === null ? 0 : loads.get(group) ?? 0) === bestLoad;
    });
    const selected = balancedChoices.length === 1
      ? balancedChoices[0]!
      : balancedChoices[randomIndex(rng, balancedChoices.length)]!;
    const [second] = remaining.splice(selected, 1);
    const partner = second!;
    const cost = pairCost(first, partner, avoidChampionPairs);
    total = addPairCost(total, cost);
    pairs.push([first, partner]);
  }
  return { pairs, cost: total };
}

function minimumPairs(
  input: readonly AdvancementQualifier[],
  avoidChampionPairs: boolean,
  lowestSeedTeamIds: ReadonlySet<string>,
  rng: DrawRng,
): Array<[AdvancementQualifier, AdvancementQualifier]> {
  if (input.length <= 22) return exactMinimumPairs(input, avoidChampionPairs, lowestSeedTeamIds, rng).pairs;

  let best = greedyPairs(input, avoidChampionPairs, lowestSeedTeamIds, rng);
  for (let attempt = 0; attempt < 127; attempt += 1) {
    const candidate = greedyPairs(input, avoidChampionPairs, lowestSeedTeamIds, rng);
    if (comparePairCost(candidate.cost, best.cost) < 0) best = candidate;
  }
  return best.pairs;
}

function validateQualifiers(qualifiers: readonly AdvancementQualifier[]): void {
  const ids = new Set<string>();
  for (const qualifier of qualifiers) {
    if (typeof qualifier.teamId !== 'string' || qualifier.teamId.length === 0 || ids.has(qualifier.teamId)) {
      throw new Error('advancement qualifiers must have unique team ids');
    }
    if (!Number.isSafeInteger(qualifier.rank) || qualifier.rank < 1) {
      throw new RangeError('advancement qualifier ranks must be positive integers');
    }
    if (qualifier.group !== null && (!Number.isSafeInteger(qualifier.group) || qualifier.group < 1)) {
      throw new RangeError('advancement qualifier groups must be positive integers or null');
    }
    ids.add(qualifier.teamId);
  }
}

/** Draw a grouped advancement bracket, preserving the standard seed positions for byes. */
export function drawAdvancement(
  qualifiers: readonly AdvancementQualifier[],
  constraints: DrawAdvancementConstraints,
  rng: DrawRng,
): DrawAdvancementResult {
  validateQualifiers(qualifiers);
  if (!Number.isSafeInteger(constraints.groupCount) || constraints.groupCount < 2) {
    throw new RangeError('groupCount must be an integer of at least 2');
  }
  if (qualifiers.length < 2) throw new RangeError('at least two advancement qualifiers are required');
  if (qualifiers.some((candidate) => candidate.group === null || candidate.group > constraints.groupCount)) {
    throw new RangeError('grouped advancement qualifiers must have a valid source group');
  }

  const lowestSeedTeamIds = constraints.lowestSeedTeamIds ?? [];
  const lowestSeedSet = new Set(lowestSeedTeamIds);
  if (
    lowestSeedSet.size !== lowestSeedTeamIds.length ||
    lowestSeedTeamIds.some((id) => !qualifiers.some((candidate) => candidate.teamId === id)) ||
    lowestSeedTeamIds.length > Math.floor(qualifiers.length / 2)
  ) {
    throw new RangeError('lowest-seed team ids must be unique entrants and fit the bottom half');
  }

  const size = nextPowerOfTwo(qualifiers.length);
  const byeCount = size - qualifiers.length;
  if (lowestSeedTeamIds.length > 0 && byeCount !== 0) {
    throw new RangeError('lowest-seed entrants require a complete bracket field');
  }
  const champions = qualifiers.filter(isChampion);
  const byes = shuffled(champions, rng).slice(0, Math.min(byeCount, champions.length));
  if (byes.length < byeCount) {
    const nonChampionGroups = new Map<number, AdvancementQualifier[]>();
    for (const candidate of shuffled(qualifiers.filter((team) => !isChampion(team)), rng)) {
      const bucket = nonChampionGroups.get(candidate.group!) ?? [];
      bucket.push(candidate);
      nonChampionGroups.set(candidate.group!, bucket);
    }
    while (byes.length < byeCount) {
      const candidates = [...nonChampionGroups.entries()].filter(([, bucket]) => bucket.length > 0);
      if (candidates.length === 0) break;
      const largest = Math.max(...candidates.map(([, bucket]) => bucket.length));
      const groupsAtLargest = candidates.filter(([, bucket]) => bucket.length === largest);
      const [, bucket] = groupsAtLargest.length === 1
        ? groupsAtLargest[0]!
        : groupsAtLargest[randomIndex(rng, groupsAtLargest.length)]!;
      byes.push(bucket.pop()!);
    }
  }
  const byeIds = new Set(byes.map((candidate) => candidate.teamId));
  const remaining = qualifiers.filter((candidate) => !byeIds.has(candidate.teamId));
  const avoidChampionPairs = champions.length <= qualifiers.length / 2;
  const pairings = minimumPairs(remaining, avoidChampionPairs, lowestSeedSet, rng);

  const positions = seedOrder(size);
  const orderBySeed = Array<AdvancementQualifier | undefined>(qualifiers.length + 1);
  const byeSeeds: number[] = [];
  const bracketPairs: Array<[number, number]> = [];
  for (let index = 0; index < positions.length; index += 2) {
    const seedA = positions[index]!;
    const seedB = positions[index + 1]!;
    bracketPairs.push([seedA, seedB]);
    if (seedA > qualifiers.length || seedB > qualifiers.length) {
      byeSeeds.push(seedA <= qualifiers.length ? seedA : seedB);
    }
  }

  shuffled(byeSeeds, rng).forEach((seed, index) => {
    orderBySeed[seed] = byes[index]!;
  });
  const reservedPairings = new Set<Array<AdvancementQualifier>>();
  lowestSeedTeamIds.forEach((fillerId, index) => {
    const pair = pairings.find(([left, right]) => left.teamId === fillerId || right.teamId === fillerId);
    if (pair === undefined) throw new Error('lowest-seed entrant is missing from its first-round pairing');
    const filler = pair[0].teamId === fillerId ? pair[0] : pair[1];
    const opponent = pair[0].teamId === fillerId ? pair[1] : pair[0];
    const fillerSeed = qualifiers.length - lowestSeedTeamIds.length + index + 1;
    const opponentSeed = qualifiers.length + 1 - fillerSeed;
    orderBySeed[fillerSeed] = filler;
    orderBySeed[opponentSeed] = opponent;
    reservedPairings.add(pair);
  });

  const livePairs = bracketPairs.filter(([seedA, seedB]) =>
    seedA <= qualifiers.length && seedB <= qualifiers.length &&
    orderBySeed[seedA] === undefined && orderBySeed[seedB] === undefined,
  );
  const orderedPairs = shuffled(pairings.filter((pair) => !reservedPairings.has(pair)), rng);
  orderedPairs.forEach(([originalA, originalB], index) => {
    const [seedA, seedB] = livePairs[index]!;
    if (randomIndex(rng, 2) === 0) {
      orderBySeed[seedA] = originalA;
      orderBySeed[seedB] = originalB;
    } else {
      orderBySeed[seedA] = originalB;
      orderBySeed[seedB] = originalA;
    }
  });

  const order = orderBySeed.slice(1).map((candidate) => candidate!);
  const firstRound = Array.from({ length: positions.length / 2 }, (_unused, index) => ({
    a: positions[index * 2]! <= qualifiers.length ? orderBySeed[positions[index * 2]!]! : null,
    b: positions[index * 2 + 1]! <= qualifiers.length ? orderBySeed[positions[index * 2 + 1]!]! : null,
  }));
  const conflicts: AdvancementPairingConflicts = {
    sameGroup: firstRound.filter(({ a, b }) => a !== null && b !== null && a.group === b.group).length,
    championAgainstChampion: firstRound.filter(
      ({ a, b }) => avoidChampionPairs && a !== null && b !== null && isChampion(a) && isChampion(b),
    ).length,
    nonChampionBye: byes.filter((candidate) => !isChampion(candidate)).length,
  };

  return { order, firstRound, byeTeamIds: byes.map((candidate) => candidate.teamId), conflicts };
}

function compareTiebreak(left: AdvancementQualifier, right: AdvancementQualifier): number {
  return (
    (right.ranking?.won ?? 0) - (left.ranking?.won ?? 0) ||
    (right.ranking?.pointsDiff ?? 0) - (left.ranking?.pointsDiff ?? 0) ||
    (right.ranking?.pointsFor ?? 0) - (left.ranking?.pointsFor ?? 0)
  );
}

/**
 * Select the best next-rank teams; RNG is consumed only to resolve true ties.
 *
 * `compare` (#19 `crossGroupRule = stats-v1`) replaces the legacy stats for
 * the cross-group order. Teams sharing a rank inside one group are already
 * level under the stage's own tiebreak rule and recorded play-offs, so with
 * `compare` they are not re-split by whole-table stats: the draw picks.
 */
export function fillBestNext(
  sourceStandings: readonly AdvancementQualifier[],
  perGroup: number,
  fillCount: number,
  rng: DrawRng,
  compare?: (left: AdvancementQualifier, right: AdvancementQualifier) => number,
): FilledAdvancementQualifier[] {
  if (!Number.isSafeInteger(perGroup) || perGroup < 1) {
    throw new RangeError('perGroup must be a positive integer');
  }
  if (!Number.isSafeInteger(fillCount) || fillCount < 1) {
    throw new RangeError('fillCount must be a positive integer');
  }
  validateQualifiers(sourceStandings);
  const nextRank = perGroup + 1;
  const candidates = sourceStandings.filter((candidate) => candidate.rank === nextRank && candidate.group !== null);
  const bestByGroup = new Map<number, AdvancementQualifier[]>();
  for (const candidate of candidates) {
    const bucket = bestByGroup.get(candidate.group!) ?? [];
    bucket.push(candidate);
    bestByGroup.set(candidate.group!, bucket);
  }
  const crossCompare = compare ?? compareTiebreak;
  const onePerGroup = [...bestByGroup.values()].map((groupCandidates) => {
    if (compare !== undefined) {
      const sorted = [...groupCandidates].sort((left, right) => compareIds(left.teamId, right.teamId));
      return sorted.length === 1 ? sorted[0]! : sorted[randomIndex(rng, sorted.length)]!;
    }
    const sorted = [...groupCandidates].sort(compareTiebreak);
    const best = sorted[0]!;
    const tied = sorted.filter((candidate) => compareTiebreak(candidate, best) === 0);
    return tied.length === 1 ? best : tied[randomIndex(rng, tied.length)]!;
  });
  if (fillCount > onePerGroup.length) {
    throw new RangeError(`only ${onePerGroup.length} source groups can supply rank ${nextRank}`);
  }

  const ordered = [...onePerGroup].sort((left, right) =>
    crossCompare(left, right) || (left.group ?? 0) - (right.group ?? 0) || compareIds(left.teamId, right.teamId),
  );
  const selected: AdvancementQualifier[] = [];
  for (let index = 0; index < ordered.length;) {
    let end = index + 1;
    while (end < ordered.length && crossCompare(ordered[index]!, ordered[end]!) === 0) end += 1;
    const tieGroup = shuffled(ordered.slice(index, end), rng);
    selected.push(...tieGroup);
    index = end;
  }

  return selected.slice(0, fillCount).map((candidate, index) => ({ ...candidate, order: index + 1 }));
}

export function compareAdvancementIds(left: AdvancementQualifier, right: AdvancementQualifier): number {
  return left.rank - right.rank || (left.group ?? 0) - (right.group ?? 0) || compareIds(left.teamId, right.teamId);
}
