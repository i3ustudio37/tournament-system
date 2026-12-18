// Frozen next-round pairing from 9823140b for differential tests.
import { computeStandings } from '../standings';
import { LEGACY_TIEBREAK_RULE, normalizeTiebreakRule } from '../tiebreak';
import {
  BYE_TEAM_ID,
  type GeneratedMatch,
  type MatchResult,
  type StageConfig,
  type Team,
} from '../types';

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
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
): [string, string][] | null {
  const failed = new Set<string>();

  const search = (remaining: string[]): [string, string][] | null => {
    if (remaining.length === 0) return [];

    const stateKey = remaining.join(',');
    if (failed.has(stateKey)) return null;

    const [head, ...rest] = remaining;
    for (let i = 0; i < rest.length; i += 1) {
      const candidate = rest[i];
      if (alreadyMet.has(pairKey(head, candidate))) continue;

      const next = [...rest.slice(0, i), ...rest.slice(i + 1)];
      const tail = search(next);
      if (tail) return [[head, candidate], ...tail];
    }

    failed.add(stateKey);
    return null;
  };

  return search(order);
}

export function generateSwissNextRound(
  teams: readonly Team[],
  config: StageConfig,
  playedResults: MatchResult[],
  withdrawnTeamIds?: ReadonlySet<string>,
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
      : computeStandings(teams, playedResults, undefined, { rule, pointsToWin: config.pointsToWin })
  ).map((s) => s.teamId).filter((id) => !withdrawnTeamIds?.has(id));

  if (order.length % 2 === 0) {
    const pairs = findPairing(order, alreadyMet);
    if (!pairs) {
      throw new Error(`no repeat-free Swiss pairing exists for round ${round}`);
    }
    return buildMatches(round, pairs, null);
  }

  // Odd field: someone sits out. Only teams on the current minimum bye count
  // are eligible, so nobody gets a second bye while anyone has none; among
  // those, the lowest-ranked team benefits most from the free win.
  const minByes = Math.min(...order.map((id) => byeCount.get(id) ?? 0));
  const candidates = [...order]
    .reverse()
    .filter((id) => (byeCount.get(id) ?? 0) === minByes);

  for (const byeTeamId of candidates) {
    const pairs = findPairing(
      order.filter((id) => id !== byeTeamId),
      alreadyMet,
    );
    if (pairs) return buildMatches(round, pairs, byeTeamId);
  }

  throw new Error(`no repeat-free Swiss pairing exists for round ${round}`);
}
