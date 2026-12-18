/**
 * Single and double elimination brackets.
 *
 * Two numbering systems live side by side here and it is worth keeping them
 * apart:
 *
 *  - the *key* round (`de:lb:r3:m1`) is the round within its own bracket side,
 *    which is what referees and printed draw sheets talk about;
 *  - `GeneratedMatch.round` is a *global* ordering across the whole stage,
 *    computed as the longest dependency path to the match. The scheduler relies
 *    on it: a match must never share a round with, or precede, a match whose
 *    result it needs. The two disagree constantly in double elimination — the
 *    winners' final is key round 3 but only global round 3 while the losers'
 *    final is key round 4 and global round 5.
 */

import { sortTeamsForDraw } from './roundRobin';
import {
  applyBracketSnapshot,
  applyGroupDoubleEliminationSnapshot,
  DRAW_SNAPSHOT_VERSION,
  type BracketDrawSnapshot,
  type GroupDoubleElimDrawSnapshot,
} from './draw';
import type {
  GeneratedBracket,
  GeneratedMatch,
  EliminationPlacements,
  MatchResult,
  Placement,
  PlacementBand,
  PlacementRank,
  PlacementSeed,
  PlacementScope,
  Slot,
  StageConfig,
  Team,
} from './types';

/**
 * Standard seeded bracket order. Built by repeatedly mirroring: a bracket of
 * `2n` places each seed `s` from the `n`-bracket opposite `2n + 1 - s`. The
 * result puts seed 1 against the weakest entrant, seed 2 in the far half, and
 * — because the padding byes take the highest seed numbers — drops the byes on
 * the strongest teams.
 */
export function seedOrder(size: number): number[] {
  let order = [1];
  while (order.length < size) {
    const n = order.length * 2;
    const next: number[] = [];
    for (const seed of order) next.push(seed, n + 1 - seed);
    order = next;
  }
  return order;
}

export function comparePlacementSeeds(
  left: PlacementSeed,
  right: PlacementSeed,
): number {
  const leftSeed = left.seedInStage ?? Number.POSITIVE_INFINITY;
  const rightSeed = right.seedInStage ?? Number.POSITIVE_INFINITY;
  if (leftSeed !== rightSeed) return leftSeed - rightSeed;

  const leftTeamNo = left.teamNo ?? Number.POSITIVE_INFINITY;
  const rightTeamNo = right.teamNo ?? Number.POSITIVE_INFINITY;
  if (leftTeamNo !== rightTeamNo) return leftTeamNo - rightTeamNo;
  return left.teamId < right.teamId ? -1 : left.teamId > right.teamId ? 1 : 0;
}

export function orderTeamsByPlacementSeed(
  teamIds: readonly string[],
  placementSeeds: readonly PlacementSeed[],
): string[] {
  const seedByTeam = new Map(placementSeeds.map((seed) => [seed.teamId, seed]));
  return [...teamIds].sort((left, right) => {
    const leftSeed = seedByTeam.get(left) ?? { teamId: left, seedInStage: null, teamNo: null };
    const rightSeed = seedByTeam.get(right) ?? { teamId: right, seedInStage: null, teamNo: null };
    return comparePlacementSeeds(leftSeed, rightSeed);
  });
}

export function teamAtPlacementSeed(
  teamIds: readonly string[],
  seedRank: number,
  placementSeeds: readonly PlacementSeed[],
): string | null {
  if (!Number.isSafeInteger(seedRank) || seedRank < 1) return null;
  return orderTeamsByPlacementSeed(teamIds, placementSeeds)[seedRank - 1] ?? null;
}

function placementSeedsOf(teams: readonly Team[]): PlacementSeed[] {
  return teams.map((team, index) => ({
    teamId: team.id,
    seedInStage: index + 1,
    teamNo: team.teamNo ?? null,
  }));
}

function nextPowerOfTwo(n: number): number {
  let size = 1;
  while (size < n) size *= 2;
  return size;
}

/** Builds a full winners-side bracket under the given key prefix. */
function buildBracketRounds(
  teams: Team[],
  keyPrefix: string,
  snapshot?: BracketDrawSnapshot,
): { matches: GeneratedMatch[]; rounds: number } {
  const ordered = snapshot ? applyBracketSnapshot(snapshot, teams) : sortTeamsForDraw(teams);
  if (ordered.length < 2) return { matches: [], rounds: 0 };

  const size = nextPowerOfTwo(ordered.length);
  const positions: Slot[] = seedOrder(size).map((seed) => {
    const team = ordered[seed - 1];
    return team ? { kind: 'team', teamId: team.id } : { kind: 'bye' };
  });

  const rounds = Math.log2(size);
  const matches: GeneratedMatch[] = [];

  for (let i = 0; i < size / 2; i += 1) {
    matches.push({
      key: `${keyPrefix}:r1:m${i + 1}`,
      round: 1,
      a: positions[i * 2],
      b: positions[i * 2 + 1],
    });
  }

  for (let round = 2; round <= rounds; round += 1) {
    const count = size / 2 ** round;
    for (let i = 0; i < count; i += 1) {
      matches.push({
        key: `${keyPrefix}:r${round}:m${i + 1}`,
        round,
        a: { kind: 'winner_of', matchKey: `${keyPrefix}:r${round - 1}:m${i * 2 + 1}` },
        b: { kind: 'winner_of', matchKey: `${keyPrefix}:r${round - 1}:m${i * 2 + 2}` },
      });
    }
  }

  return { matches, rounds };
}

/**
 * Drops matches nobody can play, and rewires the feeds that pointed at them.
 *
 * A slot is *empty* when no team can ever arrive in it: an explicit bye, the
 * `winner_of` a match that was itself dropped, or — the case that bites — the
 * `loser_of` a walkover. A walkover has a winner but no loser, so a losers'
 * bracket match built from two adjacent winners'-bracket byes has nobody on
 * either side. That happens at 5 and 11 teams, and the scheduler used to book a
 * court and half an hour for it.
 *
 * Both slots empty means the match cannot exist, so it is dropped. Otherwise
 * every empty slot is rewritten to `{ kind: 'bye' }`, which is exactly what it
 * means: the other side walks over. That keeps the invariant that every
 * `winner_of` / `loser_of` names a match that is still in the bracket — a
 * dropped match is never left as a dangling reference.
 */
function pruneUnplayable(matches: GeneratedMatch[]): GeneratedMatch[] {
  const byKey = new Map(matches.map((m) => [m.key, m]));
  const winners = new Map<string, boolean>();
  const losers = new Map<string, boolean>();

  // A match produces a winner if anyone turns up, and a loser only if both
  // sides do. The feed graph is acyclic, so plain memoised recursion is enough.
  const producesWinner = (m: GeneratedMatch): boolean => {
    const cached = winners.get(m.key);
    if (cached !== undefined) return cached;
    winners.set(m.key, true); // guards against a malformed cyclic feed
    const value = !isEmpty(m.a) || !isEmpty(m.b);
    winners.set(m.key, value);
    return value;
  };

  const producesLoser = (m: GeneratedMatch): boolean => {
    const cached = losers.get(m.key);
    if (cached !== undefined) return cached;
    losers.set(m.key, false);
    const value = !isEmpty(m.a) && !isEmpty(m.b);
    losers.set(m.key, value);
    return value;
  };

  function isEmpty(slot: Slot): boolean {
    switch (slot.kind) {
      case 'team':
        return false;
      case 'bye':
        return true;
      case 'winner_of': {
        const source = byKey.get(slot.matchKey);
        return !source || !producesWinner(source);
      }
      case 'loser_of': {
        const source = byKey.get(slot.matchKey);
        return !source || !producesLoser(source);
      }
      case 'band':
        return (
          slot.sources.length === 0 ||
          slot.sources.some((sourceKey) => {
            const source = byKey.get(sourceKey);
            return !source || !producesLoser(source);
          })
        );
    }
  }

  const bye: Slot = { kind: 'bye' };
  return matches
    .filter((m) => !isEmpty(m.a) || !isEmpty(m.b))
    .map((m) => ({
      ...m,
      a: isEmpty(m.a) ? bye : m.a,
      b: isEmpty(m.b) ? bye : m.b,
    }));
}

/**
 * Rewrites every `round` to the length of the longest dependency chain ending
 * at that match. Matches with no unresolved feeds sit in round 1; anything else
 * lands strictly after every match it consumes.
 */
function applyGlobalRounds(matches: GeneratedMatch[]): GeneratedMatch[] {
  const byKey = new Map(matches.map((m) => [m.key, m]));
  const depth = new Map<string, number>();

  const resolve = (match: GeneratedMatch, seen: Set<string>): number => {
    const cached = depth.get(match.key);
    if (cached !== undefined) return cached;
    if (seen.has(match.key)) {
      throw new Error(`cyclic bracket dependency at ${match.key}`);
    }
    seen.add(match.key);

    let round = 1;
    for (const slot of [match.a, match.b]) {
      const sourceKeys =
        slot.kind === 'winner_of' || slot.kind === 'loser_of'
          ? [slot.matchKey]
          : slot.kind === 'band'
            ? slot.sources
            : [];
      for (const sourceKey of sourceKeys) {
        const source = byKey.get(sourceKey);
        if (!source) throw new Error(`${match.key} references unknown match ${sourceKey}`);
        round = Math.max(round, resolve(source, seen) + 1);
      }
    }

    seen.delete(match.key);
    depth.set(match.key, round);
    return round;
  };

  return matches.map((m) => ({ ...m, round: resolve(m, new Set()) }));
}

/**
 * Builds the optional placement path from already-pruned championship matches.
 * The caller owns which matches form the elimination frontier; this helper owns
 * only the stable keys and pairings promised by the Stage Plan contract.
 */
function buildPlacementPath(
  frontier: GeneratedMatch[],
  scope: PlacementScope,
): GeneratedMatch[] {
  const requiredSources = scope === 8 ? 6 : scope === 4 ? 2 : 0;
  if (requiredSources === 0 || frontier.length < requiredSources) return [];

  const loserOf = (match: GeneratedMatch): Slot => ({
    kind: 'loser_of',
    matchKey: match.key,
  });
  const matches: GeneratedMatch[] = [
    {
      key: 'pl:p3-4',
      round: 1,
      side: 'placement',
      a: loserOf(frontier[0]),
      b: loserOf(frontier[1]),
    },
  ];

  if (scope !== 8) return matches;

  matches.push(
    {
      key: 'pl:p5-8:s1',
      round: 1,
      side: 'placement',
      a: loserOf(frontier[2]),
      b: loserOf(frontier[5]),
    },
    {
      key: 'pl:p5-8:s2',
      round: 1,
      side: 'placement',
      a: loserOf(frontier[3]),
      b: loserOf(frontier[4]),
    },
    {
      key: 'pl:p5-6',
      round: 1,
      side: 'placement',
      a: { kind: 'winner_of', matchKey: 'pl:p5-8:s1' },
      b: { kind: 'winner_of', matchKey: 'pl:p5-8:s2' },
    },
    {
      key: 'pl:p7-8',
      round: 1,
      side: 'placement',
      a: { kind: 'loser_of', matchKey: 'pl:p5-8:s1' },
      b: { kind: 'loser_of', matchKey: 'pl:p5-8:s2' },
    },
  );

  return matches;
}

function buildBandPlacementPath(
  bands: readonly PlacementBand[],
  scope: PlacementScope,
): GeneratedMatch[] {
  const matches: GeneratedMatch[] = [];
  const bandSlot = (band: PlacementBand, seedRank: number): Slot => ({
    kind: 'band',
    sources: [...band.sources],
    seedRank,
  });
  const winnerOf = (matchKey: string): Slot => ({ kind: 'winner_of', matchKey });
  const loserOf = (matchKey: string): Slot => ({ kind: 'loser_of', matchKey });

  for (const band of bands) {
    if (band.startRank > scope) continue;
    const size = band.sources.length;
    if (size === 1) continue;

    const prefix = `pl:de:p${band.startRank}-${band.endRank}`;
    if (size === 2) {
      matches.push({
        key: prefix,
        round: 1,
        side: 'placement',
        a: bandSlot(band, 1),
        b: bandSlot(band, 2),
      });
      continue;
    }

    if (size === 3) {
      matches.push(
        {
          key: `${prefix}:s1`,
          round: 1,
          side: 'placement',
          a: bandSlot(band, 2),
          b: bandSlot(band, 3),
        },
        {
          key: `${prefix}:f`,
          round: 1,
          side: 'placement',
          a: bandSlot(band, 1),
          b: winnerOf(`${prefix}:s1`),
        },
      );
      continue;
    }

    if (size === 4) {
      matches.push(
        {
          key: `${prefix}:s1`,
          round: 1,
          side: 'placement',
          a: bandSlot(band, 1),
          b: bandSlot(band, 4),
        },
        {
          key: `${prefix}:s2`,
          round: 1,
          side: 'placement',
          a: bandSlot(band, 2),
          b: bandSlot(band, 3),
        },
        {
          key: `${prefix}:f`,
          round: 1,
          side: 'placement',
          a: winnerOf(`${prefix}:s1`),
          b: winnerOf(`${prefix}:s2`),
        },
        {
          key: `${prefix}:t`,
          round: 1,
          side: 'placement',
          a: loserOf(`${prefix}:s1`),
          b: loserOf(`${prefix}:s2`),
        },
      );
    }
  }

  return matches;
}

/** Builds the single-elimination placement path for the configured field size. */
function buildSingleEliminationPlacementPath(
  frontier: GeneratedMatch[],
  scope: PlacementScope,
): GeneratedMatch[] {
  if (scope < 3 || frontier.length < 2) return [];

  // Scope 8 was previously a no-op unless six elimination matches fed the
  // placement path. Keep that legacy behavior for invalid undersized configs;
  // validateStageInput rejects them before a schedule can be generated.
  if (scope === 8 && frontier.length < 6) return [];

  const loserOf = (match: GeneratedMatch): Slot => ({
    kind: 'loser_of',
    matchKey: match.key,
  });
  const matches: GeneratedMatch[] = [
    {
      key: 'pl:p3-4',
      round: 1,
      side: 'placement',
      a: loserOf(frontier[0]),
      b: loserOf(frontier[1]),
    },
  ];

  if (scope < 5) return matches;

  const classification = frontier.slice(2, 6);
  if (classification.length === 2) {
    matches.push({
      key: 'pl:p5-6',
      round: 1,
      side: 'placement',
      a: loserOf(classification[0]),
      b: loserOf(classification[1]),
    });
    return matches;
  }

  if (classification.length === 3) {
    matches.push(
      {
        key: 'pl:p5-8:s1',
        round: 1,
        side: 'placement',
        a: loserOf(classification[1]),
        b: loserOf(classification[2]),
      },
      {
        key: 'pl:p5-8:s2',
        round: 1,
        side: 'placement',
        a: loserOf(classification[0]),
        b: { kind: 'bye' },
      },
      {
        key: 'pl:p5-6',
        round: 1,
        side: 'placement',
        a: { kind: 'winner_of', matchKey: 'pl:p5-8:s1' },
        b: { kind: 'winner_of', matchKey: 'pl:p5-8:s2' },
      },
    );
    return matches;
  }

  if (classification.length >= 4) {
    matches.push(
      {
        key: 'pl:p5-8:s1',
        round: 1,
        side: 'placement',
        a: loserOf(classification[0]),
        b: loserOf(classification[3]),
      },
      {
        key: 'pl:p5-8:s2',
        round: 1,
        side: 'placement',
        a: loserOf(classification[1]),
        b: loserOf(classification[2]),
      },
      {
        key: 'pl:p5-6',
        round: 1,
        side: 'placement',
        a: { kind: 'winner_of', matchKey: 'pl:p5-8:s1' },
        b: { kind: 'winner_of', matchKey: 'pl:p5-8:s2' },
      },
      {
        key: 'pl:p7-8',
        round: 1,
        side: 'placement',
        a: { kind: 'loser_of', matchKey: 'pl:p5-8:s1' },
        b: { kind: 'loser_of', matchKey: 'pl:p5-8:s2' },
      },
    );
  }

  return matches;
}

function deterministicFrontier(
  matches: GeneratedMatch[],
  belongsToFrontier: (match: GeneratedMatch) => boolean,
): GeneratedMatch[] {
  return matches
    .filter(
      (match) =>
        belongsToFrontier(match) && match.a.kind !== 'bye' && match.b.kind !== 'bye',
    )
    .sort((left, right) => {
      const byRound = right.round - left.round;
      if (byRound !== 0) return byRound;
      return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
    });
}

function buildPlacementBands(
  matches: readonly GeneratedMatch[],
  format: 'single_elim' | 'double_elim',
): PlacementBand[] {
  const byRound = new Map<number, string[]>();
  const keyPattern = format === 'single_elim' ? /^se:r(\d+):m\d+$/ : /^de:lb:r(\d+):m\d+$/;
  const singleFinalRound =
    format === 'single_elim'
      ? Math.max(0, ...matches.filter((match) => match.key.startsWith('se:')).map((match) => match.round))
      : 0;

  for (const match of matches) {
    if (
      (format === 'single_elim' && !match.key.startsWith('se:')) ||
      (format === 'double_elim' && match.side !== 'losers') ||
      match.a.kind === 'bye' ||
      match.b.kind === 'bye'
    ) {
      continue;
    }
    if (format === 'single_elim' && match.round >= singleFinalRound) continue;

    const parsed = keyPattern.exec(match.key);
    if (!parsed) continue;
    const round = Number(parsed[1]);
    const sources = byRound.get(round) ?? [];
    sources.push(match.key);
    byRound.set(round, sources);
  }

  let startRank = 3;
  return [...byRound.entries()]
    .sort(([left], [right]) => right - left)
    .flatMap(([, sources]) => {
      sources.sort();
      const band: PlacementBand = {
        startRank,
        endRank: startRank + sources.length - 1,
        sources,
      };
      startRank = band.endRank + 1;
      return [band];
    });
}

export function generateSingleElimination(
  teams: Team[],
  config: StageConfig,
  snapshot?: BracketDrawSnapshot,
): GeneratedBracket {
  const { matches } = buildBracketRounds(teams, 'se', snapshot);
  const championship = applyGlobalRounds(pruneUnplayable(matches));
  const finalRound = championship.reduce((max, match) => Math.max(max, match.round), 0);
  const frontier = deterministicFrontier(
    championship,
    (match) => match.round < finalRound,
  );
  const placementBands = buildPlacementBands(championship, 'single_elim');
  const withRounds = applyGlobalRounds(
    pruneUnplayable([
      ...championship,
      ...(config.tieMode === 'tie'
        ? []
        : buildSingleEliminationPlacementPath(frontier, config.placementScope ?? 2)),
    ]),
  );
  return {
    matches: withRounds,
    groupAssignments: {},
    placementSeeds: placementSeedsOf(teams),
    placementBands,
    ...(config.tieMode === undefined ? {} : { tieMode: config.tieMode }),
    totalRounds: withRounds.reduce((max, m) => Math.max(max, m.round), 0),
  };
}

export function generateDoubleElimination(
  teams: Team[],
  config: StageConfig,
  snapshot?: BracketDrawSnapshot,
): GeneratedBracket {
  const { matches: winners, rounds: wbRounds } = buildBracketRounds(teams, 'de:wb', snapshot);
  if (winners.length === 0) {
    return {
      matches: [],
      groupAssignments: {},
      placementSeeds: [],
      placementBands: [],
      ...(config.placementRule === undefined ? {} : { placementRule: config.placementRule }),
      ...(config.tieMode === undefined ? {} : { tieMode: config.tieMode }),
      totalRounds: 0,
    };
  }

  const size = 2 ** wbRounds;
  const losers: GeneratedMatch[] = [];

  const wbKey = (round: number, index: number) => `de:wb:r${round}:m${index}`;
  const lbKey = (round: number, index: number) => `de:lb:r${round}:m${index}`;

  if (wbRounds >= 2) {
    // Losers' round 1 is the only one made purely of fresh winners'-bracket
    // losers: everyone knocked out in winners' round 1 meets here.
    const firstCount = size / 4;
    for (let i = 1; i <= firstCount; i += 1) {
      losers.push({
        key: lbKey(1, i),
        round: 1,
        side: 'losers',
        a: { kind: 'loser_of', matchKey: wbKey(1, i * 2 - 1) },
        b: { kind: 'loser_of', matchKey: wbKey(1, i * 2) },
      });
    }

    // From here the losers' bracket alternates:
    //   minor round 2i   — survivors meet the losers dropping out of winners'
    //                      round i+1, so the two brackets stay in step;
    //   major round 2i+1 — those survivors halve among themselves.
    // Minor rounds cross the drop-ins against the survivors in reverse order,
    // the usual device for delaying a rematch of a winners'-bracket pairing.
    for (let i = 1; i <= wbRounds - 1; i += 1) {
      const minorRound = 2 * i;
      const count = size / 2 ** (i + 1);
      for (let j = 1; j <= count; j += 1) {
        losers.push({
          key: lbKey(minorRound, j),
          round: 1,
          side: 'losers',
          a: { kind: 'winner_of', matchKey: lbKey(minorRound - 1, j) },
          b: { kind: 'loser_of', matchKey: wbKey(i + 1, count + 1 - j) },
        });
      }

      if (i > wbRounds - 2) continue;
      const majorRound = minorRound + 1;
      const majorCount = count / 2;
      for (let j = 1; j <= majorCount; j += 1) {
        losers.push({
          key: lbKey(majorRound, j),
          round: 1,
          side: 'losers',
          a: { kind: 'winner_of', matchKey: lbKey(minorRound, j * 2 - 1) },
          b: { kind: 'winner_of', matchKey: lbKey(minorRound, j * 2) },
        });
      }
    }
  }

  const lbFinalRound = wbRounds >= 2 ? 2 * (wbRounds - 1) : 0;
  const grandFinals: GeneratedMatch[] = [];
  const mode = config.grandFinal ?? 'none';

  if (mode !== 'none' && lbFinalRound > 0) {
    grandFinals.push({
      key: 'de:gf:1',
      round: 1,
      side: 'grand_final',
      a: { kind: 'winner_of', matchKey: wbKey(wbRounds, 1) },
      b: { kind: 'winner_of', matchKey: lbKey(lbFinalRound, 1) },
    });
    if (mode === 'reset') {
      grandFinals.push({
        key: 'de:gf:2',
        round: 1,
        side: 'grand_final',
        conditional: true,
        a: { kind: 'winner_of', matchKey: 'de:gf:1' },
        b: { kind: 'loser_of', matchKey: 'de:gf:1' },
      });
    }
  }

  const championship = applyGlobalRounds(pruneUnplayable([
    ...winners.map((m): GeneratedMatch => ({ ...m, side: 'winners' })),
    ...losers,
    ...grandFinals,
  ]));
  const frontier = deterministicFrontier(
    championship,
    (match) => match.side === 'losers',
  );
  const placementBands = buildPlacementBands(championship, 'double_elim');
  const placementPath =
    config.placementRule === 'band'
      ? config.tieMode === 'tie'
        ? []
        : buildBandPlacementPath(placementBands, config.placementScope ?? 2)
      : buildPlacementPath(frontier, config.placementScope ?? 2);
  const withRounds = applyGlobalRounds(
    pruneUnplayable([
      ...championship,
      ...placementPath,
    ]),
  );

  return {
    matches: withRounds,
    groupAssignments: {},
    placementSeeds: placementSeedsOf(teams),
    placementBands,
    ...(config.placementRule === undefined ? {} : { placementRule: config.placementRule }),
    ...(config.tieMode === undefined ? {} : { tieMode: config.tieMode }),
    totalRounds: withRounds.reduce((max, m) => Math.max(max, m.round), 0),
  };
}

function groupEliminationKey(key: string, group: number): string {
  if (key.startsWith('de:wb:')) return `gde:g${group}:wb:${key.slice('de:wb:'.length)}`;
  if (key.startsWith('de:lb:')) return `gde:g${group}:lb:${key.slice('de:lb:'.length)}`;
  if (key.startsWith('pl:de:')) return `gde:g${group}:pl:${key.slice('pl:de:'.length)}`;
  throw new Error(`unexpected match key in group double elimination: ${key}`);
}

function rewriteGroupSlot(slot: Slot, group: number): Slot {
  if (slot.kind === 'band') {
    return { ...slot, sources: slot.sources.map((key) => groupEliminationKey(key, group)) };
  }
  if (slot.kind === 'winner_of' || slot.kind === 'loser_of') {
    return { ...slot, matchKey: groupEliminationKey(slot.matchKey, group) };
  }
  return slot;
}

function defaultGroups(teams: readonly Team[], groupCount: number): Team[][] {
  const ordered = sortTeamsForDraw([...teams]);
  const groups = Array.from({ length: groupCount }, () => [] as Team[]);
  ordered.forEach((team, index) => {
    const row = Math.floor(index / groupCount);
    const position = index % groupCount;
    const group = row % 2 === 0 ? position : groupCount - position - 1;
    groups[group].push(team);
  });
  return groups;
}

/**
 * Generates independent double-elimination graphs with a shared, closed key
 * namespace. A supplied draw snapshot controls both group membership and each
 * group's bracket order; without one, the stable snake assignment is used for
 * previews and legacy pure callers.
 */
export function generateGroupDoubleElimination(
  teams: Team[],
  config: StageConfig,
  snapshot?: GroupDoubleElimDrawSnapshot,
): GeneratedBracket {
  const groupCount = config.groupCount ?? 2;
  const drawnGroups = snapshot
    ? applyGroupDoubleEliminationSnapshot(snapshot, teams)
    : defaultGroups(teams, groupCount).map((group, index) => ({
        group: index + 1,
        teams: group,
        bracketOrder: group,
      }));
  if (drawnGroups.length !== groupCount) throw new Error('group draw count does not match stage config');

  const matches: GeneratedMatch[] = [];
  const groupAssignments: Record<string, number> = {};
  const placementSeeds: PlacementSeed[] = [];
  const placementBands: PlacementBand[] = [];
  const groupBrackets: { group: number; bracket: GeneratedBracket }[] = [];

  for (const draw of drawnGroups) {
    for (const team of draw.teams) groupAssignments[team.id] = draw.group;

    const groupConfig: StageConfig = {
      ...config,
      format: 'double_elim',
      grandFinal: 'none',
      placementRule: 'band',
    };
    // bracketOrder is the group's seed list (snapshot contract, mirrored by the
    // DB graph): pass it as an explicit order, or the generator would re-sort
    // the teams and ignore the draw.
    const bracket = generateDoubleElimination(draw.bracketOrder, groupConfig, {
      version: DRAW_SNAPSHOT_VERSION,
      kind: 'bracket',
      inputTeamIds: draw.bracketOrder.map((team) => team.id).sort(),
      order: draw.bracketOrder.map((team) => team.id),
    });
    groupBrackets.push({ group: draw.group, bracket });
    placementSeeds.push(...(bracket.placementSeeds ?? []).map((seed) => ({ ...seed, group: draw.group })));
    placementBands.push(...(bracket.placementBands ?? []).map((band) => ({
      ...band,
      group: draw.group,
      sources: band.sources.map((key) => groupEliminationKey(key, draw.group)),
    })));
    matches.push(...bracket.matches.map((match): GeneratedMatch => ({
      ...match,
      key: groupEliminationKey(match.key, draw.group),
      group: draw.group,
      a: rewriteGroupSlot(match.a, draw.group),
      b: rewriteGroupSlot(match.b, draw.group),
    })));
  }

  return {
    matches,
    groupAssignments,
    placementSeeds,
    placementBands,
    placementRule: 'band',
    ...(config.tieMode === undefined ? {} : { tieMode: config.tieMode }),
    groupBrackets,
    entryOrder: drawnGroups.flatMap((draw) => draw.bracketOrder.map((team) => team.id)),
    totalRounds: matches.reduce((max, match) => Math.max(max, match.round), 0),
  };
}

function finalOf(bracket: GeneratedBracket, side: 'winners' | 'losers'): GeneratedMatch | undefined {
  let best: GeneratedMatch | undefined;
  for (const m of bracket.matches) {
    if (m.side !== side) continue;
    if (!best || m.round > best.round) best = m;
  }
  return best;
}

function outcome(
  results: MatchResult[],
  key: string | undefined,
): { winner: string; loser: string } | undefined {
  if (!key) return undefined;
  const r = results.find((x) => x.key === key);
  if (!r || r.scoreA === r.scoreB) return undefined;
  return r.scoreA > r.scoreB
    ? { winner: r.teamAId, loser: r.teamBId }
    : { winner: r.teamBId, loser: r.teamAId };
}

/**
 * Keep only results whose recorded participants agree with every winner/loser
 * source that can be resolved from the supplied result set. Fixed first-round
 * entrants are intentionally not compared here: stage consumers regenerate a
 * full bracket with placeholder teams and `resolveStage` already validates the
 * stored fixed slots. Missing historical source results remain compatible, but
 * malformed graph references and known pairing drift fail closed.
 */
function pairingSafeResults(
  bracket: GeneratedBracket,
  results: MatchResult[],
  placementSeeds: readonly PlacementSeed[],
): MatchResult[] {
  type SafeOutcome =
    | { kind: 'missing' }
    | { kind: 'invalid' }
    | { kind: 'valid'; winner: string; loser: string };

  const matches = new Map<string, GeneratedMatch>();
  const duplicateMatchKeys = new Set<string>();
  for (const match of bracket.matches) {
    if (matches.has(match.key)) duplicateMatchKeys.add(match.key);
    matches.set(match.key, match);
  }

  const resultGroups = new Map<string, MatchResult[]>();
  for (const result of results) {
    const group = resultGroups.get(result.key) ?? [];
    group.push(result);
    resultGroups.set(result.key, group);
  }

  const dependenciesOf = (slot: Slot): readonly string[] =>
    slot.kind === 'winner_of' || slot.kind === 'loser_of'
      ? [slot.matchKey]
      : slot.kind === 'band'
        ? slot.sources
        : [];

  const graphValidity = new Map<string, boolean>();
  const graphIsValid = (key: string, visiting: Set<string>): boolean => {
    const cached = graphValidity.get(key);
    if (cached !== undefined) return cached;
    if (visiting.has(key) || duplicateMatchKeys.has(key)) return false;

    const match = matches.get(key);
    if (match === undefined) return false;

    const next = new Set(visiting).add(key);
    const valid = [match.a, match.b].every((slot) =>
      dependenciesOf(slot).every((sourceKey) => graphIsValid(sourceKey, next)),
    );
    graphValidity.set(key, valid);
    return valid;
  };

  const resolved = new Map<string, SafeOutcome>();
  const resolving = new Set<string>();
  const safeOutcome = (key: string): SafeOutcome => {
    const cached = resolved.get(key);
    if (cached !== undefined) return cached;
    if (resolving.has(key) || !graphIsValid(key, new Set())) {
      return { kind: 'invalid' };
    }

    const match = matches.get(key);
    const group = resultGroups.get(key);
    if (match === undefined) return { kind: 'invalid' };
    if (group === undefined) {
      resolving.add(key);
      const invalidAncestor = [match.a, match.b].some(
        (slot) => dependenciesOf(slot).some((sourceKey) => safeOutcome(sourceKey).kind === 'invalid'),
      );
      resolving.delete(key);

      const unresolved: SafeOutcome = invalidAncestor
        ? { kind: 'invalid' }
        : { kind: 'missing' };
      resolved.set(key, unresolved);
      return unresolved;
    }
    if (group.length !== 1) {
      const invalid: SafeOutcome = { kind: 'invalid' };
      resolved.set(key, invalid);
      return invalid;
    }

    const result = group[0];
    if (result.scoreA === result.scoreB || result.teamAId === result.teamBId) {
      const invalid: SafeOutcome = { kind: 'invalid' };
      resolved.set(key, invalid);
      return invalid;
    }

    resolving.add(key);
    const expectedTeam = (
      slot: GeneratedMatch['a'],
    ): { kind: 'unknown' | 'invalid' } | { kind: 'known'; teamId: string } => {
      if (slot.kind === 'team' || slot.kind === 'bye') return { kind: 'unknown' };
      if (slot.kind === 'band') {
        const sourceOutcomes = slot.sources.map(safeOutcome);
        if (sourceOutcomes.some((source) => source.kind === 'invalid')) return { kind: 'invalid' };
        if (sourceOutcomes.some((source) => source.kind === 'missing')) return { kind: 'unknown' };
        const losers = sourceOutcomes.flatMap((source) =>
          source.kind === 'valid' ? [source.loser] : [],
        );
        if (losers.length !== slot.sources.length || new Set(losers).size !== losers.length) {
          return { kind: 'invalid' };
        }
        const teamId = teamAtPlacementSeed(losers, slot.seedRank, placementSeeds);
        return teamId === null ? { kind: 'invalid' } : { kind: 'known', teamId };
      }
      const source = safeOutcome(slot.matchKey);
      if (source.kind === 'invalid') return source;
      if (source.kind === 'missing') return { kind: 'unknown' };
      return {
        kind: 'known',
        teamId: slot.kind === 'winner_of' ? source.winner : source.loser,
      };
    };
    const expectedA = expectedTeam(match.a);
    const expectedB = expectedTeam(match.b);
    resolving.delete(key);

    if (
      expectedA.kind === 'invalid' ||
      expectedB.kind === 'invalid' ||
      (expectedA.kind === 'known' && expectedA.teamId !== result.teamAId) ||
      (expectedB.kind === 'known' && expectedB.teamId !== result.teamBId)
    ) {
      const invalid: SafeOutcome = { kind: 'invalid' };
      resolved.set(key, invalid);
      return invalid;
    }

    const resultOutcome: SafeOutcome =
      result.scoreA > result.scoreB
        ? { kind: 'valid', winner: result.teamAId, loser: result.teamBId }
        : { kind: 'valid', winner: result.teamBId, loser: result.teamAId };
    resolved.set(key, resultOutcome);
    return resultOutcome;
  };

  return results.filter((result) => safeOutcome(result.key).kind === 'valid');
}

function placementScopeOf(bracket: GeneratedBracket): PlacementScope {
  const keys = new Set(bracket.matches.map((match) => match.key));
  if (keys.has('pl:p5-6') && keys.has('pl:p7-8')) return 8;
  if (keys.has('pl:p3-4')) return 4;
  return 2;
}

function singleEliminationFinal(bracket: GeneratedBracket): GeneratedMatch | undefined {
  let final: GeneratedMatch | undefined;
  for (const match of bracket.matches) {
    if (match.side === 'placement') continue;
    if (!final || match.round > final.round) final = match;
  }
  return final;
}

function pendingPlacement(rank: PlacementRank): Placement {
  return { rank, teamId: null, decidedBy: null };
}

function decidedPair(
  firstRank: PlacementRank,
  secondRank: PlacementRank,
  result: { winner: string; loser: string } | undefined,
  decidedBy: string,
): [Placement, Placement] {
  if (!result) return [pendingPlacement(firstRank), pendingPlacement(secondRank)];
  return [
    { rank: firstRank, teamId: result.winner, decidedBy },
    { rank: secondRank, teamId: result.loser, decidedBy },
  ];
}

function resolveChampionshipPlacements(
  bracket: GeneratedBracket,
  results: MatchResult[],
): [Placement, Placement] {
  const keys = new Set(bracket.matches.map((match) => match.key));

  if (keys.has('de:gf:1')) {
    const game1 = outcome(results, 'de:gf:1');
    if (!game1) return [pendingPlacement(1), pendingPlacement(2)];

    if (!keys.has('de:gf:2')) return decidedPair(1, 2, game1, 'de:gf:1');

    const wbChampion = outcome(results, finalOf(bracket, 'winners')?.key)?.winner;
    if (wbChampion !== undefined && game1.winner === wbChampion) {
      return decidedPair(1, 2, game1, 'de:gf:1');
    }

    return decidedPair(1, 2, outcome(results, 'de:gf:2'), 'de:gf:2');
  }

  const winnersFinal = finalOf(bracket, 'winners');
  if (winnersFinal) {
    const winnersOutcome = outcome(results, winnersFinal.key);
    const losersFinal = finalOf(bracket, 'losers');

    // The accepted legacy contract for a two-team double-elimination stage:
    // there is no losers bracket or grand final, so this sole match decides
    // both places under every historical grand-final mode.
    if (!losersFinal) return decidedPair(1, 2, winnersOutcome, winnersFinal.key);

    const losersOutcome = outcome(results, losersFinal.key);
    return [
      winnersOutcome
        ? { rank: 1, teamId: winnersOutcome.winner, decidedBy: winnersFinal.key }
        : pendingPlacement(1),
      losersOutcome
        ? { rank: 2, teamId: losersOutcome.winner, decidedBy: losersFinal.key }
        : pendingPlacement(2),
    ];
  }

  const final = singleEliminationFinal(bracket);
  return decidedPair(1, 2, outcome(results, final?.key), final?.key ?? '');
}

function tiedBandPlacements(
  band: PlacementBand,
  results: MatchResult[],
  placementSeeds: readonly PlacementSeed[],
): Placement[] {
  const rows = band.sources.map((sourceKey) => ({
    sourceKey,
    teamId: outcome(results, sourceKey)?.loser ?? null,
  }));
  const orderedTeams = orderTeamsByPlacementSeed(
    rows.flatMap((row) => (row.teamId === null ? [] : [row.teamId])),
    placementSeeds,
  );
  const sourceByTeam = new Map(rows.flatMap((row) =>
    row.teamId === null ? [] : [[row.teamId, row.sourceKey] as const],
  ));
  const decided = orderedTeams.map((teamId): Placement => ({
    rank: band.startRank as PlacementRank,
    teamId,
    decidedBy: sourceByTeam.get(teamId) ?? null,
  }));
  const pending = rows
    .filter((row) => row.teamId === null)
    .sort((left, right) => left.sourceKey.localeCompare(right.sourceKey))
    .map(() => pendingPlacement(band.startRank as PlacementRank));
  return [...decided, ...pending];
}

type PlacementDecision =
  | { kind: 'tie'; band: PlacementBand }
  | { kind: 'pair'; first: PlacementRank; second: PlacementRank; key: string }
  | { kind: 'loss'; rank: PlacementRank; key: string };

function playoffBandDecisions(band: PlacementBand): PlacementDecision[] {
  const first = band.startRank as PlacementRank;
  const last = band.endRank as PlacementRank;
  const prefix = `pl:de:p${band.startRank}-${band.endRank}`;

  switch (band.sources.length) {
    case 1:
      return [{ kind: 'loss', rank: first, key: band.sources[0] }];
    case 2:
      return [{ kind: 'pair', first, second: last, key: prefix }];
    case 3:
      return [
        { kind: 'pair', first, second: (first + 1) as PlacementRank, key: `${prefix}:f` },
        { kind: 'loss', rank: last, key: `${prefix}:s1` },
      ];
    case 4:
      return [
        { kind: 'pair', first, second: (first + 1) as PlacementRank, key: `${prefix}:f` },
        { kind: 'pair', first: (first + 2) as PlacementRank, second: (first + 3) as PlacementRank, key: `${prefix}:t` },
      ];
    default:
      return [];
  }
}

/** The match decisions that supply official places, independent of their results. */
function eliminationPlacementPlan(bracket: GeneratedBracket, scope: PlacementScope) {
  const keys = new Set(bracket.matches.map((match) => match.key));
  const single = bracket.matches.some((match) => match.key.startsWith('se:'));
  const topTwo = scope !== 1 || !(single || bracket.placementRule === 'band');
  const usesBands = single ? bracket.tieMode === 'tie' : bracket.placementRule === 'band';
  const decisions: PlacementDecision[] = [];

  if (usesBands) {
    for (const band of bracket.placementBands ?? []) {
      if (band.startRank > scope) continue;
      decisions.push(...(single || bracket.tieMode === 'tie'
        ? [{ kind: 'tie', band } as const]
        : playoffBandDecisions(band)));
    }
  } else {
    const needsFrontier = single && (
      (scope >= 3 && !keys.has('pl:p3-4')) || (scope >= 5 && !keys.has('pl:p5-6'))
    );
    const finalRound = needsFrontier ? singleEliminationFinal(bracket)?.round ?? 0 : 0;
    const frontier = needsFrontier
      ? deterministicFrontier(bracket.matches, (match) => match.side !== 'placement' && match.round < finalRound)
      : [];
    if (scope >= 3 && keys.has('pl:p3-4')) {
      decisions.push({ kind: 'pair', first: 3, second: 4, key: 'pl:p3-4' });
    } else if (scope >= 3 && frontier.length === 1) {
      decisions.push({ kind: 'loss', rank: 3, key: frontier[0].key });
    }

    if (scope >= 5 && keys.has('pl:p5-6')) {
      decisions.push({ kind: 'pair', first: 5, second: 6, key: 'pl:p5-6' });
    } else if (scope >= 5 && frontier.length === 3) {
      decisions.push({ kind: 'loss', rank: 5, key: frontier[2].key });
    }
  }

  if (!usesBands && scope >= 5 && keys.has('pl:p7-8')) {
    decisions.push({ kind: 'pair', first: 7, second: 8, key: 'pl:p7-8' });
  } else if (single && keys.has('pl:p5-8:s1') && keys.has('pl:p5-8:s2')) {
    decisions.push({ kind: 'loss', rank: 7, key: 'pl:p5-8:s1' });
  }
  return { topTwo, decisions };
}

function decidePlacement(
  decision: PlacementDecision,
  results: MatchResult[],
  seeds: readonly PlacementSeed[],
): Placement[] {
  if (decision.kind === 'tie') return tiedBandPlacements(decision.band, results, seeds);
  const result = outcome(results, decision.key);
  if (decision.kind === 'pair') {
    return decidedPair(decision.first, decision.second, result, decision.key);
  }
  return [result
    ? { rank: decision.rank, teamId: result.loser, decidedBy: decision.key }
    : pendingPlacement(decision.rank)];
}

export function resolveEliminationPlacements(
  bracket: GeneratedBracket,
  results: MatchResult[],
  configuredScope?: PlacementScope,
  suppliedPlacementSeeds?: readonly PlacementSeed[],
): EliminationPlacements {
  if (bracket.groupBrackets !== undefined) {
    const scope = configuredScope ?? placementScopeOf(bracket.groupBrackets[0]?.bracket ?? bracket);
    const placements = bracket.groupBrackets.flatMap(({ group, bracket: groupBracket }) => {
      const prefix = `gde:g${group}:`;
      const localResults = results.flatMap((result) => {
        if (!result.key.startsWith(prefix)) return [];
        const localKey = result.key.slice(prefix.length);
        const key = localKey.startsWith('pl:')
          ? `pl:de:${localKey.slice('pl:'.length)}`
          : `de:${localKey}`;
        return [{ ...result, key }];
      });
      const matchingSeeds = suppliedPlacementSeeds?.filter((seed) => seed.group === group) ?? [];
      const localSeeds = matchingSeeds.length > 0
        ? matchingSeeds.map((seed) => ({
            teamId: seed.teamId,
            seedInStage: seed.seedInStage,
            teamNo: seed.teamNo,
          }))
        : undefined;
      const resolved = resolveEliminationPlacements(
        groupBracket,
        localResults,
        configuredScope,
        localSeeds,
      );
      return resolved.placements.map((placement): Placement => ({
        ...placement,
        group,
        decidedBy: placement.decidedBy === null
          ? null
          : groupEliminationKey(placement.decidedBy, group),
      }));
    });
    return {
      scope,
      placements,
      complete: placements.every((placement) => placement.teamId !== null),
    };
  }

  const placementSeeds = suppliedPlacementSeeds ?? bracket.placementSeeds ?? [];
  const safeResults = pairingSafeResults(bracket, results, placementSeeds);
  const scope = configuredScope ?? placementScopeOf(bracket);
  const championship = resolveChampionshipPlacements(bracket, safeResults);
  const { topTwo, decisions } = eliminationPlacementPlan(bracket, scope);
  const placements = [
    ...championship.slice(0, topTwo ? 2 : 1),
    ...decisions.flatMap((decision) => decidePlacement(decision, safeResults, placementSeeds)),
  ];

  const counts = new Map<string, number>();
  for (const placement of placements) {
    if (placement.teamId === null) continue;
    counts.set(placement.teamId, (counts.get(placement.teamId) ?? 0) + 1);
  }

  const uniquePlacements = placements.map((placement): Placement =>
    placement.teamId !== null && (counts.get(placement.teamId) ?? 0) > 1
      ? pendingPlacement(placement.rank)
      : placement,
  );

  return {
    scope,
    placements: uniquePlacements,
    complete: uniquePlacements.every((placement) => placement.teamId !== null),
  };
}

export function resolveEliminationPlaces(
  bracket: GeneratedBracket,
  results: MatchResult[],
  configuredScope?: PlacementScope,
): { first?: string; second?: string } {
  const placements = resolveEliminationPlacements(bracket, results, configuredScope).placements;
  const first = placements.find((placement) => placement.rank === 1)?.teamId;
  const second = placements.find((placement) => placement.rank === 2)?.teamId;
  return {
    ...(first ? { first } : {}),
    ...(second ? { second } : {}),
  };
}

/**
 * One entrant of an elimination stage in advancement order.
 *
 * `order` is unique across the stage, 1..N. `placementRank` is set only for a
 * team that sits inside the stage's placement scope; everybody else has only an
 * order, derived from how long they lasted and the pre-stage seed.
 */
export interface RankedEntrant {
  teamId: string;
  order: number;
  /** Key round in which the team was knocked out; `null` inside the placement scope. */
  eliminatedRound: number | null;
  /** The official placement, or `null` outside the placement scope. */
  placementRank: number | null;
  /** Grouped stages only. */
  group?: number;
  /** Grouped stages only: the order inside the team's own group. */
  groupOrder?: number;
}

function eliminationRoundOf(key: string): number {
  const parsed = /^(?:se:r|de:lb:r)(\d+):/.exec(key);
  return parsed === null ? 0 : Number(parsed[1]);
}

export interface EliminationPlacementPreview {
  group: number | null;
  officialRanks: number[];
  /** The teams competing for these ranks share the same classification path. */
  decisions: { ranks: number[]; rounds: number[]; teams: number; playoff: boolean }[];
  outside: { round: number | null; teams: number }[];
}

/** The places and their sources implied by a generated bracket, before any scores. */
export function previewEliminationPlacements(
  bracket: GeneratedBracket,
  scope: PlacementScope,
): EliminationPlacementPreview[] {
  const groups = bracket.groupBrackets ?? [{ group: null, bracket }];
  return groups.map(({ group, bracket: local }) => {
    const { topTwo, decisions } = eliminationPlacementPlan(local, scope);
    const matches = new Map(local.matches.map((match) => [match.key, match]));
    const playoffSources = (key: string): string[] => {
      const match = matches.get(key);
      if (!match || match.side !== 'placement') return [key];
      return [match.a, match.b].flatMap((slot) => {
        if (slot.kind === 'band') return [...slot.sources];
        if (slot.kind === 'winner_of' || slot.kind === 'loser_of') return playoffSources(slot.matchKey);
        return [];
      });
    };

    const classification: { ranks: number[]; sources: Set<string>; playoff: boolean }[] = [];
    for (const decision of decisions) {
      if (decision.kind === 'tie') {
        classification.push({
          ranks: decision.band.sources.map(() => decision.band.startRank),
          sources: new Set(decision.band.sources),
          playoff: false,
        });
        continue;
      }
      const sources = playoffSources(decision.key);
      const ranks = decision.kind === 'pair' ? [decision.first, decision.second] : [decision.rank];
      const existing = classification.find((entry) => sources.some((key) => entry.sources.has(key)));
      if (existing) {
        existing.ranks.push(...ranks);
        sources.forEach((key) => existing.sources.add(key));
      } else {
        classification.push({ ranks, sources: new Set(sources), playoff: matches.get(decision.key)?.side === 'placement' });
      }
    }

    const placedSources = new Set(classification.flatMap(({ sources }) => [...sources]));
    const outside: EliminationPlacementPreview['outside'] = topTwo ? [] : [{ round: null, teams: 1 }];
    for (const band of local.placementBands ?? []) {
      const sources = band.sources.filter((key) => !placedSources.has(key));
      if (sources.length > 0) outside.push({ round: eliminationRoundOf(sources[0]), teams: sources.length });
    }

    return {
      group,
      officialRanks: [1, ...(topTwo ? [2] : []), ...classification.flatMap(({ ranks }) => ranks)],
      decisions: classification.map(({ ranks, sources, playoff }) => ({
        ranks,
        rounds: [...new Set([...sources].map(eliminationRoundOf))],
        teams: sources.size,
        playoff,
      })),
      outside,
    };
  });
}

function rankAllInBracket(
  bracket: GeneratedBracket,
  results: MatchResult[],
  scope: PlacementScope | undefined,
  suppliedPlacementSeeds: readonly PlacementSeed[] | undefined,
): RankedEntrant[] {
  const placementSeeds = suppliedPlacementSeeds ?? bracket.placementSeeds ?? [];
  const safeResults = pairingSafeResults(bracket, results, placementSeeds);
  const sortBySeed = (teamIds: readonly string[]) =>
    orderTeamsByPlacementSeed(teamIds, placementSeeds);

  // A bracket rebuilt from stored match keys carries placeholder slots; when
  // the stage's seeds are known they are the only real entrants.
  const entrants = new Set(placementSeeds.map((seed) => seed.teamId));
  if (entrants.size === 0) {
    for (const match of bracket.matches) {
      for (const slot of [match.a, match.b]) if (slot.kind === 'team') entrants.add(slot.teamId);
    }
  }

  const ranked: RankedEntrant[] = [];
  const placed = new Set<string>();

  // Inside the placement scope the official placements decide.
  const byRank = new Map<number, string[]>();
  for (const placement of resolveEliminationPlacements(bracket, results, scope, placementSeeds)
    .placements) {
    if (placement.teamId === null || placed.has(placement.teamId)) continue;
    placed.add(placement.teamId);
    byRank.set(placement.rank, [...(byRank.get(placement.rank) ?? []), placement.teamId]);
  }
  for (const rank of [...byRank.keys()].sort((left, right) => left - right)) {
    for (const teamId of sortBySeed(byRank.get(rank)!)) {
      ranked.push({ teamId, order: ranked.length + 1, eliminatedRound: null, placementRank: rank });
    }
  }

  // Scope 1 hides the runner-up's official placement, but its final loss
  // still precedes every earlier elimination band in the advancement order.
  const runnerUp = resolveChampionshipPlacements(bracket, safeResults)[1];
  if (runnerUp?.teamId != null && !placed.has(runnerUp.teamId)) {
    placed.add(runnerUp.teamId);
    ranked.push({
      teamId: runnerUp.teamId,
      order: ranked.length + 1,
      eliminatedRound: bracket.matches.find((match) => match.key === runnerUp.decidedBy)?.round ?? 0,
      placementRank: null,
    });
  }

  // Outside it: the later a team was knocked out, the earlier it comes. The
  // bands are stored latest-elimination first.
  for (const band of bracket.placementBands ?? []) {
    const roundByTeam = new Map<string, number>();
    for (const sourceKey of band.sources) {
      const loser = outcome(safeResults, sourceKey)?.loser;
      if (loser !== undefined && !placed.has(loser)) {
        roundByTeam.set(loser, eliminationRoundOf(sourceKey));
      }
    }
    for (const teamId of sortBySeed([...roundByTeam.keys()])) {
      placed.add(teamId);
      ranked.push({
        teamId,
        order: ranked.length + 1,
        eliminatedRound: roundByTeam.get(teamId)!,
        placementRank: null,
      });
    }
  }

  // Anyone not yet decided (an unfinished stage) follows, by pre-stage seed.
  for (const teamId of sortBySeed([...entrants].filter((id) => !placed.has(id)))) {
    ranked.push({ teamId, order: ranked.length + 1, eliminatedRound: null, placementRank: null });
  }

  return ranked;
}

/**
 * Every entrant of an elimination stage in one unique 1..N order, for a stage
 * that advances everybody. No match is added: the order reads the results that
 * already exist.
 *
 * Inside the placement scope it is the official placement. Outside, teams are
 * grouped by the round they were knocked out in, later rounds first, and inside
 * a round by the pre-stage seed (`seedInStage`, then team number).
 *
 * A grouped stage is ranked per group and then interleaved by position — every
 * group's first, then every group's second, and so on.
 */
export function rankAllEntrants(
  bracket: GeneratedBracket,
  results: MatchResult[],
  config: Pick<StageConfig, 'placementScope'>,
  suppliedPlacementSeeds?: readonly PlacementSeed[],
): RankedEntrant[] {
  if (bracket.groupBrackets === undefined) {
    return rankAllInBracket(bracket, results, config.placementScope, suppliedPlacementSeeds);
  }

  const perGroup = bracket.groupBrackets.flatMap(({ group, bracket: groupBracket }) => {
    const prefix = `gde:g${group}:`;
    const localResults = results.flatMap((result) => {
      if (!result.key.startsWith(prefix)) return [];
      const localKey = result.key.slice(prefix.length);
      const key = localKey.startsWith('pl:')
        ? `pl:de:${localKey.slice('pl:'.length)}`
        : `de:${localKey}`;
      return [{ ...result, key }];
    });
    const matchingSeeds = suppliedPlacementSeeds?.filter((seed) => seed.group === group) ?? [];
    const localSeeds = matchingSeeds.length > 0
      ? matchingSeeds.map((seed) => ({
          teamId: seed.teamId,
          seedInStage: seed.seedInStage,
          teamNo: seed.teamNo,
        }))
      : undefined;
    return rankAllInBracket(groupBracket, localResults, config.placementScope, localSeeds)
      .map((entry): RankedEntrant => ({ ...entry, group, groupOrder: entry.order }));
  });

  return perGroup
    .sort((left, right) => left.groupOrder! - right.groupOrder! || left.group! - right.group!)
    .map((entry, index) => ({ ...entry, order: index + 1 }));
}
