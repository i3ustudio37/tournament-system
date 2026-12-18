/**
 * #19 B1 regression: `computeStandings` without options must stay byte-for-byte
 * the ranking it was before tiebreak rules existed, and `diff-v1` with options
 * must rank exactly like it. The baseline below is a frozen copy of
 * `standings.ts` at `bc47da9`; do not edit it.
 */

import { describe, expect, it } from 'vitest';

import { computeStandings } from './standings';
import { BYE_TEAM_ID, type MatchResult, type Standing, type Team } from './types';

// ---- frozen baseline (standings.ts @ bc47da9) -------------------------------
interface Accumulator extends Omit<Standing, 'rank' | 'group'> {
  teamId: string;
}

function blank(teamId: string): Accumulator {
  return {
    teamId,
    played: 0,
    won: 0,
    lost: 0,
    pointsFor: 0,
    pointsAgainst: 0,
    pointsDiff: 0,
  };
}

/** Key for the unordered pair {x, y}. */
function pairKey(x: string, y: string): string {
  return x < y ? `${x}|${y}` : `${y}|${x}`;
}

function baselineComputeStandings(
  teams: Team[],
  results: MatchResult[],
  groupAssignments?: Record<string, number>,
): Standing[] {
  const table = new Map<string, Accumulator>();
  for (const t of teams) table.set(t.id, blank(t.id));

  /** winner id per head-to-head pair; `null` once a pair is split or drawn. */
  const headToHead = new Map<string, string | null>();

  for (const r of results) {
    // A bye is a free win: it counts as played and won, but its scores are
    // discarded so a walkover cannot inflate point difference.
    const aBye = r.teamAId === BYE_TEAM_ID;
    const bBye = r.teamBId === BYE_TEAM_ID;
    if (aBye || bBye) {
      const winner = table.get(aBye ? r.teamBId : r.teamAId);
      if (!winner) continue;
      winner.played += 1;
      winner.won += 1;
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
      b.lost += 1;
      winnerId = a.teamId;
    } else if (r.scoreB > r.scoreA) {
      b.won += 1;
      a.lost += 1;
      winnerId = b.teamId;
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
    if (x.won !== y.won) return y.won - x.won;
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

  const rankBucket = (members: Accumulator[]): Standing[] => {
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
    for (const s of rankBucket(members)) out.push({ ...s, group });
  }
  return out;
}
// ---- end of frozen baseline -------------------------------------------------

/** Small deterministic PRNG (mulberry32) so failures reproduce. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomCase(seed: number): {
  teams: Team[];
  results: MatchResult[];
  groups: Record<string, number> | undefined;
} {
  const rand = prng(seed);
  const pick = (k: number) => Math.floor(rand() * k);
  const size = 2 + pick(7);
  // Names collide on purpose sometimes so the id fallback is exercised.
  const teams: Team[] = Array.from({ length: size }, (_, i) => ({
    id: `t${i}`,
    name: pick(4) === 0 ? 'SAME' : `T${pick(size)}`,
    seed: null,
  }));
  const grouped = pick(3) === 0;
  const groups = grouped
    ? Object.fromEntries(teams.map((t) => [t.id, 1 + pick(2)]))
    : undefined;
  // Some tables use one fixed score for every match, which makes whole lines
  // equal — and so real shared ranks — common.
  const uniform = pick(3) === 0;
  const results: MatchResult[] = [];
  let k = 0;
  for (let i = 0; i < size; i += 1) {
    for (let j = i + 1; j < size; j += 1) {
      const meetings = pick(5) === 0 ? 0 : pick(6) === 0 ? 2 : 1;
      for (let m = 0; m < meetings; m += 1) {
        // Low scores make equal lines (and so real ties) common.
        const winnerScore = uniform ? 13 : pick(5) === 0 ? 13 : 1 + pick(2);
        const loserScore = uniform ? 7 : pick(Math.min(winnerScore, 2));
        const draw = pick(40) === 0;
        const aWins = pick(2) === 0;
        results.push({
          key: `m${(k += 1)}`,
          teamAId: teams[i].id,
          teamBId: teams[j].id,
          scoreA: draw ? winnerScore : aWins ? winnerScore : loserScore,
          scoreB: draw ? winnerScore : aWins ? loserScore : winnerScore,
        });
      }
    }
    if (pick(5) === 0) {
      results.push({ key: `bye${(k += 1)}`, teamAId: teams[i].id, teamBId: BYE_TEAM_ID, scoreA: 13, scoreB: 0 });
    }
  }
  // Results from outside the field must be ignored.
  results.push({ key: 'outside', teamAId: 'zz', teamBId: teams[0].id, scoreA: 13, scoreB: 0 });
  return { teams, results, groups };
}

function core(s: Standing) {
  const { pointsRatio, decidedBy, tieResolution, ...rest } = s;
  void pointsRatio;
  void decidedBy;
  void tieResolution;
  return rest;
}

describe('computeStandings — legacy regression (#19 B1)', () => {
  it('without options is identical to the frozen baseline on 200 random tables', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const { teams, results, groups } = randomCase(seed);
      expect(computeStandings(teams, results, groups), `seed ${seed}`).toStrictEqual(
        baselineComputeStandings(teams, results, groups),
      );
    }
  });

  it('diff-v1 with options ranks exactly like the baseline on the same tables', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const { teams, results, groups } = randomCase(seed);
      const ranked = computeStandings(teams, results, groups, { rule: 'diff-v1' });
      expect(ranked.map(core), `seed ${seed}`).toStrictEqual(
        baselineComputeStandings(teams, results, groups),
      );
    }
  });

  it('the random tables actually contain shared ranks and head-to-head splits', () => {
    let shared = 0;
    let pairs = 0;
    for (let seed = 1; seed <= 200; seed += 1) {
      const { teams, results, groups } = randomCase(seed);
      const ranked = computeStandings(teams, results, groups, { rule: 'diff-v1' });
      const ranks = ranked.map((s) => `${s.group ?? 0}:${s.rank}`);
      if (new Set(ranks).size < ranks.length) shared += 1;
      if (ranked.some((s) => s.decidedBy === 'headToHead')) pairs += 1;
    }
    expect(shared).toBeGreaterThan(10);
    expect(pairs).toBeGreaterThan(3);
  });
});
