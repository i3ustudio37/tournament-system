import { describe, expect, it, vi } from 'vitest';

import {
  generateDoubleElimination,
  generateGroupDoubleElimination,
  generateRoundRobin,
  generateSingleElimination,
  orderTeamsByPlacementSeed,
  rankAllEntrants,
  resolveEliminationPlacements,
  type GeneratedBracket,
  type MatchResult,
  type PlacementScope,
  type Slot,
  type StageConfig,
  type Team,
} from '@/lib/engine';

import {
  describeCandidate,
  planEliminationAdvancement,
  planNextStageDraw,
  resolveAdvancement,
} from './advance';
import { defaultStageConfig, validateStagePlanConfig } from './config';
import type { MatchRecord, StageRecord } from './types';
import { placeholderEntrants } from './types';
import { pairingUi } from '@/app/(app)/t/[id]/stages/stage-pairing-ui';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

function teams(count: number): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `t${index + 1}`,
    name: `隊伍 ${index + 1}`,
    seed: index + 1,
    teamNo: index + 1,
  }));
}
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

function playAll(bracket: GeneratedBracket): MatchResult[] {
  const outcomes = new Map<string, { winner: string; loser: string | null }>();
  const results: MatchResult[] = [];
  for (const match of [...bracket.matches].sort(
    (left, right) => left.round - right.round || left.key.localeCompare(right.key),
  )) {
    const a = teamIn(match.a, outcomes, bracket);
    const b = teamIn(match.b, outcomes, bracket);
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
  return results;
}

function stageConfig(format: StageConfig['format'], overrides: Partial<StageConfig> = {}): StageConfig {
  return {
    format,
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 0 },
    ...(format === 'double_elim' ? { placementRule: 'band' as const, grandFinal: 'none' as const } : {}),
    ...overrides,
  };
}

function fullPlan(
  bracket: GeneratedBracket,
  config: StageConfig,
  entrantCount: number,
  options: { outstanding?: number; grouped?: boolean } = {},
) {
  const results = playAll(bracket);
  return planEliminationAdvancement({
    stageName: '預賽',
    advanceCount: entrantCount,
    placements: resolveEliminationPlacements(bracket, results, config.placementScope),
    outstanding: options.outstanding ?? 0,
    entrantCount,
    ranking: rankAllEntrants(bracket, results, config),
    ...(options.grouped ? { grouped: true, groupCount: config.groupCount } : {}),
  });
}

describe('planEliminationAdvancement: full advancement', () => {
  it('single elimination, 8 teams, top 4: placements first, then an order only', () => {
    const config = stageConfig('single_elim', { placementScope: 4 });
    const bracket = generateSingleElimination(teams(8), config);
    const plan = fullPlan(bracket, config, 8);

    expect(plan.blockedReason).toBeNull();
    expect(plan.openPlaces).toBe(0);
    expect(plan.qualified.map((candidate) => candidate.teamId)).toEqual(
      ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'],
    );
    expect(plan.qualified.map((candidate) => candidate.order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(plan.qualified.map((candidate) => candidate.orderOnly === true)).toEqual(
      [false, false, false, false, true, true, true, true],
    );

    const names = new Map(teams(8).map((team) => [team.id, team.name]));
    expect(describeCandidate(plan.qualified[0], names)).toBe('隊伍 1（第 1 名）');
    expect(describeCandidate(plan.qualified[4], names)).toBe('隊伍 5（晉級順序 5）');
  });

  it('waits for every match of the stage, like a partial advancement', () => {
    const config = stageConfig('single_elim', { placementScope: 4 });
    const bracket = generateSingleElimination(teams(8), config);
    const plan = fullPlan(bracket, config, 8, { outstanding: 2 });
    expect(plan.qualified).toEqual([]);
    expect(plan.blockedReason).toContain('還有 2 場沒有結束');
  });

  it('is blocked when the ranking does not cover every entrant', () => {
    const plan = planEliminationAdvancement({
      stageName: '預賽',
      advanceCount: 8,
      placements: null,
      outstanding: 0,
      entrantCount: 8,
      ranking: [],
    });
    expect(plan.blockedReason).not.toBeNull();
  });

  it('a partial advancement of the same stage is unchanged', () => {
    const config = stageConfig('single_elim', { placementScope: 4 });
    const bracket = generateSingleElimination(teams(8), config);
    const results = playAll(bracket);
    const plan = planEliminationAdvancement({
      stageName: '預賽',
      advanceCount: 4,
      placements: resolveEliminationPlacements(bracket, results, 4),
      outstanding: 0,
      entrantCount: 8,
      ranking: rankAllEntrants(bracket, results, config),
    });
    expect(plan.qualified.map((candidate) => candidate.teamId)).toEqual(['t1', 't2', 't3', 't4']);
    expect(plan.qualified.some((candidate) => candidate.order !== undefined)).toBe(false);
  });

  it('double elimination (band), 6 teams, top 2', () => {
    const config = stageConfig('double_elim', { placementScope: 2, tieMode: 'playoff' });
    const bracket = generateDoubleElimination(teams(6), config);
    const plan = fullPlan(bracket, config, 6);
    expect(plan.blockedReason).toBeNull();
    expect(new Set(plan.qualified.map((candidate) => candidate.teamId)).size).toBe(6);
    expect(plan.qualified.slice(0, 2).map((candidate) => candidate.teamId)).toEqual(['t1', 't2']);
    expect(plan.qualified.slice(2).every((candidate) => candidate.orderOnly === true)).toBe(true);
  });

  function groupStage(sizes: readonly number[], scope: PlacementScope) {
    const entrants = teams(sizes.reduce((sum, size) => sum + size, 0));
    let offset = 0;
    const groups = sizes.map((size) => {
      const slice = entrants.slice(offset, offset + size);
      offset += size;
      return slice;
    });
    const config = stageConfig('group_double_elim', {
      groupCount: sizes.length,
      placementRule: 'band',
      placementScope: scope,
      tieMode: 'playoff',
      advanceCount: entrants.length,
    });
    const bracket = generateGroupDoubleElimination(entrants, config, {
      version: 1,
      kind: 'group_double_elim',
      method: 'seed',
      sameUnit: 'allow',
      groupCount: sizes.length,
      inputTeamIds: entrants.map((team) => team.id).sort(),
      groups: groups.map((group) => group.map((team) => team.id)),
      bracketOrders: groups.map((group) => group.map((team) => team.id)),
    });
    return { entrants, config, bracket };
  }

  it('group double elimination, 8 teams in 2 groups: every group position interleaved', () => {
    const { entrants, config, bracket } = groupStage([4, 4], 2);
    const plan = fullPlan(bracket, config, 8, { grouped: true });
    expect(plan.blockedReason).toBeNull();
    expect(plan.qualified).toHaveLength(8);
    expect(plan.qualified.map((candidate) => candidate.group)).toEqual([1, 2, 1, 2, 1, 2, 1, 2]);
    expect(plan.qualified.map((candidate) => candidate.rank)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    expect(new Set(plan.qualified.map((candidate) => candidate.teamId)))
      .toEqual(new Set(entrants.map((team) => team.id)));
  });

  it('group double elimination, 10 teams in 3 uneven groups (no divisibility needed)', () => {
    const { config, bracket } = groupStage([4, 3, 3], 2);
    const plan = fullPlan(bracket, config, 10, { grouped: true });
    expect(plan.blockedReason).toBeNull();
    expect(plan.qualified).toHaveLength(10);
    expect(plan.qualified.map((candidate) => candidate.order)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    );
    expect(plan.qualified.at(-1)!.group).toBe(1);
    // 10 does not divide into 3 groups, but a partial advancement still must.
    expect(
      planEliminationAdvancement({
        stageName: '預賽',
        advanceCount: 9,
        placements: null,
        outstanding: 0,
        grouped: true,
        groupCount: 3,
        entrantCount: 10,
      }).qualified,
    ).toEqual([]);
  });

  it('seeds the next stage in advancement order (stage_entries.seed_in_stage)', () => {
    const config = stageConfig('single_elim', { placementScope: 4 });
    const bracket = generateSingleElimination(teams(8), config);
    const plan = fullPlan(bracket, config, 8);
    const resolved = resolveAdvancement(plan, []);
    if (!resolved.ok) throw new Error(resolved.error);

    const target: StageRecord = {
      id: 'stage-2',
      stageOrder: 2,
      name: '複賽',
      format: 'round_robin',
      config: { ...stageConfig('round_robin'), groupCount: 2, advanceCount: null },
      divisionId: 'div-1',
      status: 'draft',
    };
    const matches: MatchRecord[] = generateRoundRobin(
      placeholderEntrants(8),
      target.config,
    ).matches.map((match, index) => ({
      id: `m-${index}`,
      stageId: target.id,
      matchKey: match.key,
      roundNo: match.round,
      groupNo: match.group ?? null,
      teamAId: null,
      teamBId: null,
      scoreA: null,
      scoreB: null,
      matchNo: 1,
      courtNo: 1,
      scheduledAt: '2026-08-01T14:00:00+08:00',
      exactTime: true,
      conditional: false,
      status: 'pending',
    }));
    const draw = planNextStageDraw({
      tournamentId: 'tour-1',
      stage: target,
      matches,
      order: resolved.order,
      qualifiers: resolved.qualifiers,
      sourceGroupCount: 1,
      teamNames: new Map(),
    });
    expect(draw.ok).toBe(true);
    if (!draw.ok) return;
    const seedOf = new Map(draw.value.entryRows.map((row) => [row.team_id, row.seed_in_stage]));
    expect(resolved.order.map((teamId) => seedOf.get(teamId))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const groupOf = new Map(draw.value.entryRows.map((row) => [row.team_id, row.group_no]));
    // Snake by seed: 1,4,5,8 and 2,3,6,7.
    expect(resolved.order.map((teamId) => groupOf.get(teamId))).toEqual([1, 2, 2, 1, 1, 2, 2, 1]);
  });
});

describe('pairing after a group double elimination that advances everyone', () => {
  const sourceConfig = {
    ...defaultStageConfig('group_double_elim'),
    groupCount: 2,
    placementScope: 2 as const,
    advanceCount: 8,
  };
  const context = { entrantCount: 8, isLastStage: true, sourceEntrantCount: 8, sourceConfig };

  it('hides the pairing choices for a single-elimination target', () => {
    expect(pairingUi('single_elim', context, {}, false, false).visible).toBe(false);
  });

  it.each(['crossover-v1', 'draw-v1'] as const)('rejects %s', (pairingRule) => {
    const result = validateStagePlanConfig(
      '決賽',
      { ...defaultStageConfig('single_elim'), pairingRule, ...(pairingRule === 'draw-v1' ? { byeRule: 'draw' as const } : {}) },
      context,
    );
    expect(result.ok).toBe(false);
  });

  it('accepts avoid-v1', () => {
    const result = validateStagePlanConfig(
      '決賽',
      { ...defaultStageConfig('single_elim'), pairingRule: 'avoid-v1' },
      context,
    );
    expect(result.ok).toBe(true);
  });
});
