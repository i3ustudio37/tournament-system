/** M30 CAND-03: compare unequal-size groups by local finishing bands. */
import { describe, expect, it } from 'vitest';
import {
  generateGroupDoubleElimination, orderTeamsByPlacementSeed,
  rankAllEntrants, resolveEliminationPlacements,
  type GeneratedBracket, type MatchResult, type Slot, type StageConfig, type Team,
} from '@/lib/engine';
import { planEliminationAdvancement } from './advance';
import { crossGroupComparator, stageTeamLines } from './cross-group';
import { deriveOverallPlacements } from './overall';
import { countOutstanding } from './results';
import { placementSeedsForStageData, planStagePropagation, resolveStageRanking } from './propagate';
import type { MatchRecord, StageRecord } from './types';

const seedNo = (teamId: string) => Number(/(\d+)$/.exec(teamId)![1]);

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

function playAll(bracket: GeneratedBracket): { results: MatchResult[]; rows: MatchRecord[] } {
  const rows: MatchRecord[] = [];
  const outcomes = new Map<string, { winner: string; loser: string | null }>();
  const results: MatchResult[] = [];
  for (const match of [...bracket.matches].sort(
    (left, right) => left.round - right.round || left.key.localeCompare(right.key),
  )) {
    const a = teamIn(match.a, outcomes, bracket);
    const b = teamIn(match.b, outcomes, bracket);
    const aWins = b === null || (a !== null && seedNo(a) < seedNo(b));
    rows.push({
      id: match.key, stageId: 'source', matchKey: match.key, roundNo: match.round,
      groupNo: null, teamAId: a, teamBId: b,
      scoreA: a !== null && b !== null ? (aWins ? 13 : 7) : null,
      scoreB: a !== null && b !== null ? (aWins ? 7 : 13) : null,
      status: a !== null && b !== null ? 'done' : 'pending',
      matchNo: null, courtNo: a !== null && b !== null ? 1 : null,
      scheduledAt: null, exactTime: false, conditional: match.conditional ?? false,
    });
    if (a === null && b === null) continue;
    if (a === null || b === null) {
      outcomes.set(match.key, { winner: (a ?? b)!, loser: null });
      continue;
    }
    const winner = seedNo(a) < seedNo(b) ? a : b;
    outcomes.set(match.key, { winner, loser: winner === a ? b : a });
    results.push({
      key: match.key,
      teamAId: a,
      teamBId: b,
      scoreA: winner === a ? 13 : 7,
      scoreB: winner === a ? 7 : 13,
    });
  }
  return { results, rows };
}


function fixture(sizes: readonly number[]) {
  const entrants = Array.from({ length: sizes.reduce((a, b) => a + b, 0) }, (_, i): Team & { teamNo: number } => ({
    id: `t${i + 1}`, name: `Team ${String(i + 1).padStart(2, '0')}`, seed: i + 1, teamNo: i + 1,
  }));
  let offset = 0;
  const groups = sizes.map((size) => {
    const group = entrants.slice(offset, offset + size);
    offset += size;
    return group;
  });
  const config: StageConfig = {
    format: 'group_double_elim', pointsToWin: 13,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 0 },
    groupCount: sizes.length, groupMethod: 'seed', sameUnit: 'allow',
    placementRule: 'band', placementScope: 2, tieMode: 'playoff',
    advanceCount: entrants.length, crossGroupRule: 'stats-v1', finalRankingRule: 'bands-v1',
  };
  const bracket = generateGroupDoubleElimination(entrants, config, {
    version: 1, kind: 'group_double_elim', method: 'seed', sameUnit: 'allow', groupCount: sizes.length,
    inputTeamIds: entrants.map((t) => t.id).sort(),
    groups: groups.map((g) => g.map((t) => t.id)), bracketOrders: groups.map((g) => g.map((t) => t.id)),
  });
  const results: MatchResult[] = [];
  const rows: MatchRecord[] = [];
  for (const { group, bracket: local } of bracket.groupBrackets!) {
    const played = playAll(local);
    const key = (key: string) => key.startsWith('pl:de:')
      ? `gde:g${group}:pl:${key.slice('pl:de:'.length)}` : `gde:g${group}:${key.slice('de:'.length)}`;
    results.push(...played.results.map((r) => ({ ...r, key: key(r.key) })));
    rows.push(...played.rows.map((r) => ({ ...r, id: key(r.matchKey), matchKey: key(r.matchKey), groupNo: group })));
  }
  const entries = groups.flatMap((g, i) => g.map((t) => ({
    stageId: 'source', teamId: t.id, groupNo: i + 1, seedInStage: t.seed!,
  })));
  const stage: StageRecord = {
    id: 'source', divisionId: 'division', stageOrder: 1, name: 'Groups',
    format: 'group_double_elim', config, status: 'complete',
  };
  return { entrants, groups, config, bracket, results, rows, entries, stage };
}

// Derive an independent local rank interval by walking each group's own
// ranking. Equal official places or local elimination rounds share an interval.
// No raw round number is compared between differently sized groups.
function localBands(ranking: ReturnType<typeof rankAllEntrants>) {
  const bands = new Map<string, { group: number; start: number; end: number }>();
  for (const group of new Set(ranking.map((r) => r.group!))) {
    const local = ranking.filter((r) => r.group === group).sort((a, b) => a.groupOrder! - b.groupOrder!);
    for (let i = 0; i < local.length;) {
      const first = local[i];
      const same = (r: typeof first) => first.placementRank !== null
        ? r.placementRank === first.placementRank
        : r.placementRank === null && r.eliminatedRound === first.eliminatedRound;
      let end = i + 1;
      while (end < local.length && same(local[end])) end += 1;
      for (const row of local.slice(i, end)) bands.set(row.teamId, { group, start: i + 1, end });
      i = end;
    }
  }
  return bands;
}

describe('M30 CAND-03 unequal group double-elimination', () => {
  it.each([[5, 4], [6, 4], [7, 5]])('groups %i/%i preserve local order and corresponding bands', (large, small) => {
    const f = fixture([large, small]);
    const ranking = rankAllEntrants(f.bracket, f.results, f.config);
    expect(ranking).toHaveLength(large + small);
    const seeds = placementSeedsForStageData(f.entries, f.entrants).get(f.stage.id)!;
    const voided = new Set(planStagePropagation(f.stage, f.rows, seeds).voided);
    expect(countOutstanding(f.rows, voided)).toBe(0);
    expect(resolveStageRanking(f.stage, f.rows, seeds)).toEqual(ranking);
    const overall = deriveOverallPlacements({ stages: [f.stage], matches: f.rows, entries: f.entries, teams: f.entrants })!;
    expect(overall.complete).toBe(true);
    const advance = planEliminationAdvancement({
      stageName: f.stage.name, advanceCount: f.entrants.length, entrantCount: f.entrants.length,
      grouped: true, groupCount: 2, outstanding: 0, ranking,
      placements: resolveEliminationPlacements(f.bracket, f.results, 2),
      sameRankCompare: crossGroupComparator(f.stage)!, teamLines: stageTeamLines(f.rows),
    });
    expect(advance.blockedReason).toBeNull();
    const bands = localBands(ranking);
    const overallById = new Map(overall.places.map((r) => [r.teamId, r]));
    const advanceIndex = new Map(advance.qualified.map((r, i) => [r.teamId, i]));
    expect(overallById.size).toBe(f.entrants.length);
    expect(advanceIndex.size).toBe(f.entrants.length);
    for (const [aId, a] of bands) for (const [bId, b] of bands) {
      if (a.group === b.group && a.end < b.start) {
        expect.soft(overallById.get(aId)!.place, `overall ${aId} local ${a.start}-${a.end} precedes ${bId} ${b.start}-${b.end}`)
          .toBeLessThan(overallById.get(bId)!.place);
        expect.soft(advanceIndex.get(aId)!, `advancement ${aId} must precede same-group ${bId}`)
          .toBeLessThan(advanceIndex.get(bId)!);
      }
      if (a.group !== b.group && a.start === b.start && a.end === b.end) {
        expect.soft(overallById.get(aId)!.place, `same local interval ${a.start}-${a.end}: ${aId}/${bId}`)
          .toBe(overallById.get(bId)!.place);
        expect.soft(overallById.get(aId)!.bandEnd, `same overall band end ${aId}/${bId}`)
          .toBe(overallById.get(bId)!.bandEnd);
        const low = Math.min(advanceIndex.get(aId)!, advanceIndex.get(bId)!);
        const high = Math.max(advanceIndex.get(aId)!, advanceIndex.get(bId)!);
        expect.soft(advance.qualified.slice(low, high + 1).every((r) => {
          const band = bands.get(r.teamId)!;
          return band.start === a.start && band.end === a.end;
        }), `advancement same interval ${aId}/${bId} must be contiguous`).toBe(true);
      }
    }
  });
  it.each([[5, 4], [6, 4]])('groups %i/%i match SQL membership and group/rank', (large, small) => {
    const f = fixture([large, small]);
    const ranking = rankAllEntrants(f.bracket, f.results, f.config);
    const seed = new Map(f.entries.map((entry) => [entry.teamId, entry.seedInStage]));
    for (const counts of [[1, 1], [2, 2], [large, small], [large, 2]]) {
      // SQL: row_number partitioned by group; place, later elimination, seed.
      const expected = f.groups.flatMap((_group, index) => ranking
        .filter((row) => row.group === index + 1)
        .sort((a, b) => (a.placementRank ?? Infinity) - (b.placementRank ?? Infinity) ||
          (b.eliminatedRound ?? 0) - (a.eliminatedRound ?? 0) ||
          seed.get(a.teamId)! - seed.get(b.teamId)!)
        .slice(0, counts[index])
        .map((row, rank) => ({ teamId: row.teamId, group: index + 1, rank: rank + 1 })));
      const advance = planEliminationAdvancement({
        stageName: f.stage.name, advanceCount: counts[0] + counts[1], entrantCount: large + small,
        grouped: true, groupCount: 2, outstanding: 0, ranking,
        ...(counts[0] === counts[1] ? {} : { groupAdvanceCounts: counts }),
        placements: resolveEliminationPlacements(f.bracket, f.results, 2),
        sameRankCompare: crossGroupComparator(f.stage)!, teamLines: stageTeamLines(f.rows),
      });
      expect(advance.blockedReason).toBeNull();
      const labels = advance.qualified.map(({ teamId, group, rank }) => ({ teamId, group, rank }));
      const byId = (a: { teamId: string }, b: { teamId: string }) => a.teamId.localeCompare(b.teamId);
      expect(labels.sort(byId)).toEqual(expected.sort(byId));
    }
  });
});
