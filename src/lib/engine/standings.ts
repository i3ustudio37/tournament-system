/**
 * Standings — accumulate results into a ranked table.
 *
 * Pure and order-independent: the same set of results always produces the same
 * table regardless of the order they are handed in, which is what lets the app
 * recompute standings from scratch after any score edit.
 */

import { applyManualRanking, type ManualRanking } from './manual-ranking';
import { swissByeScore } from './tiebreak-order';
import { rankTable, type TiebreakOptions } from './tiebreak';
import { BYE_TEAM_ID, type MatchResult, type StageConfig, type Standing, type Team } from './types';

interface Accumulator
  extends Omit<Standing, 'rank' | 'group' | 'pointsRatio' | 'decidedBy' | 'tieResolution' | 'tiebreakValues'> {
  teamId: string;
  drawn: number;
  points: number;
}

function blank(teamId: string): Accumulator {
  return {
    teamId,
    played: 0,
    won: 0,
    lost: 0,
    drawn: 0,
    points: 0,
    pointsFor: 0,
    pointsAgainst: 0,
    pointsDiff: 0,
  };
}

/** Key for the unordered pair {x, y}. */
function pairKey(x: string, y: string): string {
  return x < y ? `${x}|${y}` : `${y}|${x}`;
}

/**
 * Without `options` this is the original ranking, unchanged to the byte: wins
 * → points difference → points scored → head-to-head for a pair. With
 * `options` the table is ranked by the named tiebreak rule (see `tiebreak.ts`)
 * and each row also carries `pointsRatio`, `decidedBy` and `tieResolution`.
 * `options.allowDraws` uses 3/1/0 points first and emits `drawn` and `points`.
 */
export function computeStandings(
  teams: readonly Team[],
  results: MatchResult[],
  groupAssignments?: Record<string, number>,
  options?: TiebreakOptions & Partial<Pick<StageConfig, 'pointsToWin' | 'byeWinScore' | 'byeLoseScore'>>
    & { manual?: readonly ManualRanking[] },
): Standing[] {
  const table = new Map<string, Accumulator>();
  for (const t of teams) table.set(t.id, blank(t.id));
  const byeScore = options?.pointsToWin === undefined ? null : swissByeScore(options.rule, options.pointsToWin, options);

  /** winner id per head-to-head pair; `null` once a pair is split or drawn. */
  const headToHead = new Map<string, string | null>();

  for (const r of results) {
    // A bye is a structural win, including when the V2 formula gives equal scores.
    const aBye = r.teamAId === BYE_TEAM_ID;
    const bBye = r.teamBId === BYE_TEAM_ID;
    if (aBye || bBye) {
      const winner = table.get(aBye ? r.teamBId : r.teamAId);
      if (!winner) continue;
      winner.played += 1;
      winner.won += 1;
      winner.points += 3;
      if (byeScore) {
        winner.pointsFor += byeScore.for;
        winner.pointsAgainst += byeScore.against;
      }
      continue;
    }

    // Results involving a team outside the passed field belong to a different
    // table (another group, another stage) and are simply not ours to count.
    const a = table.get(r.teamAId);
    const b = table.get(r.teamBId);
    if (!a || !b) continue;

    a.played += 1;
    b.played += 1;
    a.pointsFor += r.scoreA;
    a.pointsAgainst += r.scoreB;
    b.pointsFor += r.scoreB;
    b.pointsAgainst += r.scoreA;

    let winnerId: string | null = null;
    if (r.scoreA > r.scoreB) {
      a.won += 1;
      a.points += 3;
      b.lost += 1;
      winnerId = a.teamId;
    } else if (r.scoreB > r.scoreA) {
      b.won += 1;
      b.points += 3;
      a.lost += 1;
      winnerId = b.teamId;
    } else {
      a.drawn += 1;
      b.drawn += 1;
      a.points += 1;
      b.points += 1;
    }

    const key = pairKey(a.teamId, b.teamId);
    if (headToHead.has(key)) {
      // They met more than once and the meetings disagree, or a meeting was
      // drawn — either way head-to-head cannot separate them.
      if (headToHead.get(key) !== winnerId) headToHead.set(key, null);
    } else {
      headToHead.set(key, winnerId);
    }
  }

  for (const acc of table.values()) {
    acc.pointsDiff = acc.pointsFor - acc.pointsAgainst;
  }

  const nameById = new Map(teams.map((t) => [t.id, t.name]));

  /** Everything except head-to-head, which only applies to a pair. */
  const compareCore = (x: Accumulator, y: Accumulator): number => {
    // A team that has not played yet has a neutral difference, which would
    // otherwise float it above teams carrying real losses. Standings are read
    // as "who is doing well so far", so unplayed teams sit at the bottom.
    if ((x.played === 0) !== (y.played === 0)) return x.played === 0 ? 1 : -1;
    if (options?.allowDraws && x.points !== y.points) return y.points - x.points;
    if (!options?.allowDraws && x.won !== y.won) return y.won - x.won;
    if (x.pointsDiff !== y.pointsDiff) return y.pointsDiff - x.pointsDiff;
    if (x.pointsFor !== y.pointsFor) return y.pointsFor - x.pointsFor;
    return 0;
  };

  const stable = (x: Accumulator, y: Accumulator): number => {
    const nx = nameById.get(x.teamId) ?? x.teamId;
    const ny = nameById.get(y.teamId) ?? y.teamId;
    if (nx !== ny) return nx < ny ? -1 : 1;
    return x.teamId < y.teamId ? -1 : 1;
  };

  const rankLegacy = (members: Accumulator[]): Standing[] => {
    const sorted = [...members].sort((x, y) => compareCore(x, y) || stable(x, y));

    // Clusters of teams that every stat-based tiebreaker leaves level. Only a
    // cluster of exactly two can be split by head-to-head — with three or more
    // the result is a cycle as often as not, so they share a rank instead.
    const clusters: Accumulator[][] = [];
    for (const acc of sorted) {
      const last = clusters[clusters.length - 1];
      if (last && compareCore(last[0], acc) === 0) last.push(acc);
      else clusters.push([acc]);
    }

    const out: Standing[] = [];
    let position = 1;
    for (const cluster of clusters) {
      if (cluster.length === 2) {
        const winner = headToHead.get(pairKey(cluster[0].teamId, cluster[1].teamId));
        if (winner) {
          const [first, second] =
            cluster[0].teamId === winner ? cluster : [cluster[1], cluster[0]];
          out.push({ ...first, rank: position });
          out.push({ ...second, rank: position + 1 });
          position += 2;
          continue;
        }
      }
      for (const acc of cluster) out.push({ ...acc, rank: position });
      position += cluster.length;
    }
    return out;
  };

  const rankBucket = (members: Accumulator[], groupNo = 0): Standing[] => {
    const ranked = options && (options.manual === undefined || options.rule !== undefined || options.resolutions !== undefined || options.allowDraws !== undefined);
    const rows = ranked ? rankTable(members, results, options, nameById) : rankLegacy(members);
    // Legacy consumers keep their exact row shape until the stage enables draws.
    if (!options?.allowDraws) {
      for (const row of rows) { delete row.drawn; delete row.points; }
    }
    return applyManualRanking(rows, options?.manual?.find(record => record.groupNo === groupNo));
  };

  if (!groupAssignments) {
    return rankBucket([...table.values()]);
  }

  const byGroup = new Map<number, Accumulator[]>();
  for (const acc of table.values()) {
    const group = groupAssignments[acc.teamId] ?? 1;
    const bucket = byGroup.get(group);
    if (bucket) bucket.push(acc);
    else byGroup.set(group, [acc]);
  }

  const out: Standing[] = [];
  for (const group of [...byGroup.keys()].sort((x, y) => x - y)) {
    const members = byGroup.get(group) ?? [];
    for (const s of rankBucket(members, group)) out.push({ ...s, group });
  }
  return out;
}
