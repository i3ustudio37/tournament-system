/**
 * Swiss pairing.
 *
 * Round 1 is a seeded fold; every later round pairs by current standing under
 * the hard constraint that no two teams meet twice. That constraint is what
 * makes naive greedy pairing wrong: walking the standings and taking the first
 * legal opponent can consume the only partner a lower team had left and strand
 * the tail of the field. The pairing below therefore backtracks — it commits to
 * a pair only tentatively and unwinds if the rest of the field cannot be
 * completed. With a configured round limit, it prefers the first pairing
 * that also leaves a repeat-free schedule for the remaining rounds.
 */

import { sortTeamsForDraw } from './roundRobin';
import type { SwissDrawSnapshot } from './draw';
import { computeStandings } from './standings';
import { SwissLookahead, type SwissLookaheadStats } from './swiss-lookahead';
import { LEGACY_TIEBREAK_RULE, normalizeTiebreakRule } from './tiebreak';
import {
  BYE_TEAM_ID,
  type GeneratedBracket,
  type GeneratedMatch,
  type MatchResult,
  type StageConfig,
  type Team,
} from './types';

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function defaultRoundCount(teamCount: number): number {
  return Math.max(1, Math.ceil(Math.log2(Math.max(2, teamCount))));
}

function buildMatches(
  round: number,
  pairs: [string, string][],
  byeTeamId: string | null,
): GeneratedMatch[] {
  const matches: GeneratedMatch[] = pairs.map(([a, b], i) => ({
    key: `swiss:r${round}:m${i + 1}`,
    round,
    a: { kind: 'team', teamId: a },
    b: { kind: 'team', teamId: b },
  }));

  if (byeTeamId !== null) {
    matches.push({
      key: `swiss:r${round}:m${matches.length + 1}`,
      round,
      a: { kind: 'team', teamId: byeTeamId },
      b: { kind: 'bye' },
    });
  }

  return matches;
}

interface SwissSourceBucket {
  key: string;
  groupNo: number | null;
  firstIndex: number;
  members: Team[];
}

function minimumSameGroupPairs(buckets: readonly SwissSourceBucket[], pairCount: number): number {
  const largest = buckets.reduce((max, bucket) => Math.max(max, bucket.members.length), 0);
  return Math.max(0, largest - pairCount);
}

/** Deterministic minimum-conflict matching, with stable seed order as the tie-break. */
function pairAvoidingSourceGroups(
  teams: readonly Team[],
  sourceGroups: ReadonlyMap<string, number | null>,
): { pairs: [string, string][]; byeTeamId: string | null } {
  const indexByTeam = new Map(teams.map((team, index) => [team.id, index]));
  const makeBuckets = (byeTeamId: string | null): SwissSourceBucket[] => {
    const buckets = new Map<string, SwissSourceBucket>();
    teams.forEach((team, index) => {
      if (team.id === byeTeamId) return;
      const groupNo = sourceGroups.get(team.id) ?? null;
      const key = groupNo === null ? `team:${team.id}` : `group:${groupNo}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.members.push(team);
      else buckets.set(key, { key, groupNo, firstIndex: index, members: [team] });
    });
    return [...buckets.values()];
  };

  let byeTeamId: string | null = null;
  if (teams.length % 2 === 1) {
    let bestConflicts = Number.POSITIVE_INFINITY;
    // Iterate from the lowest seed upward. Equal solutions keep the usual
    // Swiss bye preference: the last team in the seeded order sits out.
    for (const candidate of [...teams].reverse()) {
      const buckets = makeBuckets(candidate.id);
      const conflicts = minimumSameGroupPairs(buckets, (teams.length - 1) / 2);
      if (conflicts < bestConflicts) {
        bestConflicts = conflicts;
        byeTeamId = candidate.id;
      }
    }
  }

  const buckets = makeBuckets(byeTeamId);
  const pairs: [string, string][] = [];
  while (buckets.reduce((count, bucket) => count + bucket.members.length, 0) >= 2) {
    const active = buckets.filter((bucket) => bucket.members.length > 0).sort(
      (left, right) =>
        right.members.length - left.members.length ||
        left.firstIndex - right.firstIndex ||
        (left.groupNo ?? Number.POSITIVE_INFINITY) - (right.groupNo ?? Number.POSITIVE_INFINITY) ||
        (left.key < right.key ? -1 : left.key > right.key ? 1 : 0),
    );
    const first = active[0];
    const second = active[1] ?? first;
    if (first === undefined || second === undefined) break;

    const a = first.members.shift();
    const b = second.members.shift();
    if (a === undefined || b === undefined) break;
    const aIndex = indexByTeam.get(a.id) ?? Number.POSITIVE_INFINITY;
    const bIndex = indexByTeam.get(b.id) ?? Number.POSITIVE_INFINITY;
    pairs.push(aIndex <= bIndex ? [a.id, b.id] : [b.id, a.id]);
  }

  pairs.sort((left, right) => {
    const leftIndex = Math.min(indexByTeam.get(left[0]) ?? Infinity, indexByTeam.get(left[1]) ?? Infinity);
    const rightIndex = Math.min(indexByTeam.get(right[0]) ?? Infinity, indexByTeam.get(right[1]) ?? Infinity);
    return leftIndex - rightIndex;
  });
  return { pairs, byeTeamId };
}

export function generateSwissRound1(
  teams: Team[],
  config: StageConfig,
  sourceGroups?: ReadonlyMap<string, number | null>,
): GeneratedBracket {
  const ordered = sortTeamsForDraw(teams).map((t) => t.id);

  if (sourceGroups !== undefined) {
    const byId = new Map(teams.map((team) => [team.id, team]));
    const rankedTeams = ordered.flatMap((id) => {
      const team = byId.get(id);
      return team === undefined ? [] : [team];
    });
    const { pairs, byeTeamId } = pairAvoidingSourceGroups(rankedTeams, sourceGroups);
    return {
      matches: buildMatches(1, pairs, byeTeamId),
      groupAssignments: {},
      totalRounds: config.roundCount ?? defaultRoundCount(teams.length),
    };
  }

  return {
    matches: pairSwissFirstRound(ordered),
    groupAssignments: {},
    totalRounds: config.roundCount ?? defaultRoundCount(teams.length),
  };
}

/** Fold the playing slots and seat the last slot as the odd-field bye. */
export function pairSwissFirstRound(order: readonly string[]): GeneratedMatch[] {
  const byeTeamId = order.length % 2 === 1 ? order[order.length - 1] : null;
  const half = Math.floor(order.length / 2);
  const pairs: [string, string][] = [];
  for (let i = 0; i < half; i += 1) pairs.push([order[i], order[i + half]]);
  return buildMatches(1, pairs, byeTeamId);
}

export function generateSwissFirstRoundFromDraw(
  snapshot: SwissDrawSnapshot,
  config: StageConfig,
): GeneratedBracket {
  return {
    matches: pairSwissFirstRound(snapshot.order),
    groupAssignments: {},
    totalRounds: config.roundCount ?? defaultRoundCount(snapshot.order.length),
    entryOrder: snapshot.order,
  };
}

/**
 * Depth-first perfect matching over `order` (already sorted by standing).
 *
 * Always extending the *first* unpaired team keeps the search honest — it can
 * never skip a team into a corner — while trying its opponents in standings
 * order means the first solution found is also the one that stays closest to
 * pairing inside score groups.
 */
function findPairing(
  order: string[],
  alreadyMet: Set<string>,
  byeTeamId: string | null,
  lookahead?: SwissLookahead,
): [string, string][] | null {
  const failed = new Set<string>();
  const pairs: [string, string][] = [];

  const search = (remaining: string[]): boolean => {
    if (lookahead && !lookahead.visitNode()) return false;
    if (remaining.length === 0) return lookahead?.accept(pairs, byeTeamId) ?? true;

    const stateKey = remaining.join(',');
    if (failed.has(stateKey)) return false;

    const completions = lookahead?.completions;
    const [head, ...rest] = remaining;
    for (let i = 0; i < rest.length; i += 1) {
      const candidate = rest[i];
      if (alreadyMet.has(pairKey(head, candidate))) continue;

      const next = [...rest.slice(0, i), ...rest.slice(i + 1)];
      pairs.push([head, candidate]);
      if (search(next)) return true;
      pairs.pop();
      if (lookahead?.exhausted) return false;
    }

    // Only memoize failure to complete this round. A full round rejected by
    // lookahead depends on which pairs were selected before this state.
    if (completions === lookahead?.completions) failed.add(stateKey);
    return false;
  };

  return search(byeTeamId === null ? order : order.filter((id) => id !== byeTeamId)) ? pairs : null;
}

export function generateSwissNextRound(
  teams: readonly Team[],
  config: StageConfig,
  playedResults: MatchResult[],
  withdrawnTeamIds?: ReadonlySet<string>,
  /** @internal Observe the pairing search in tests. */
  observeSearch?: (stats: SwissLookaheadStats) => void,
): GeneratedMatch[] {
  const known = new Set(teams.map((t) => t.id));
  const alreadyMet = new Set<string>();
  const byeCount = new Map<string, number>();
  for (const t of teams) byeCount.set(t.id, 0);

  let lastRound = 0;
  for (const r of playedResults) {
    const parsed = /^swiss:r(\d+):/.exec(r.key);
    if (parsed) lastRound = Math.max(lastRound, Number(parsed[1]));

    const aBye = r.teamAId === BYE_TEAM_ID;
    const bBye = r.teamBId === BYE_TEAM_ID;
    if (aBye || bBye) {
      const teamId = aBye ? r.teamBId : r.teamAId;
      if (known.has(teamId)) {
        byeCount.set(teamId, (byeCount.get(teamId) ?? 0) + 1);
      }
    } else if (known.has(r.teamAId) && known.has(r.teamBId)) {
      alreadyMet.add(pairKey(r.teamAId, r.teamBId));
    }
  }

  const round = lastRound + 1;
  // Pair by the stage's own ranking (#67), without recorded play-offs: those
  // only exist once every round is played. No key or `diff-v1` is the original
  // ranking, unchanged to the byte.
  const rule = normalizeTiebreakRule('swiss', config.tiebreakRule);
  const order = (
    rule === LEGACY_TIEBREAK_RULE
      ? computeStandings(teams, playedResults)
      : computeStandings(teams, playedResults, undefined, {
          rule,
          pointsToWin: config.pointsToWin,
          byeWinScore: config.byeWinScore,
          byeLoseScore: config.byeLoseScore,
        })
  ).map((s) => s.teamId).filter((id) => !withdrawnTeamIds?.has(id));

  // Odd field: someone sits out. Only teams on the current minimum bye count
  // are eligible, so nobody gets a second bye while anyone has none; among
  // those, the lowest-ranked team benefits most from the free win.
  const minByes = Math.min(...order.map((id) => byeCount.get(id) ?? 0));
  const candidates = order.length % 2 === 0
    ? [null]
    : [...order].reverse().filter((id) => (byeCount.get(id) ?? 0) === minByes);

  function draw(lookahead?: SwissLookahead): GeneratedMatch[] | null {
    for (const byeTeamId of candidates) {
      const pairs = findPairing(order, alreadyMet, byeTeamId, lookahead);
      if (pairs) return buildMatches(round, pairs, byeTeamId);
      if (lookahead?.exhausted) break;
    }
    return null;
  }

  const total = config.roundCount;
  if (total !== undefined && Number.isInteger(total) && total <= 32 && total > round) {
    const lookahead = new SwissLookahead(order, byeCount, (a, b) => alreadyMet.has(pairKey(a, b)), total - round);
    const matches = draw(lookahead);
    observeSearch?.({ usedNodes: lookahead.usedNodes, exhausted: lookahead.exhausted });
    if (matches !== null) return matches;
    if (lookahead.first !== undefined) return buildMatches(round, lookahead.first.pairs, lookahead.first.byeTeamId);
    // If the cap was reached before finding a complete current round, finish
    // the original single-round search to preserve its output or exception.
    if (lookahead.exhausted) {
      const legacy = draw();
      if (legacy !== null) return legacy;
    }
  } else {
    observeSearch?.({ usedNodes: 0, exhausted: false });
    const legacy = draw();
    if (legacy !== null) return legacy;
  }
  throw new Error(`no repeat-free Swiss pairing exists for round ${round}`);
}
