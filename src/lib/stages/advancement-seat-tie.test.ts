import { describe, expect, it } from 'vitest';

import { generateSingleElimination, type StageConfig } from '@/lib/engine';

import {
  drawSeatTieReason,
  drawsAdvancementSeats,
  planAdvancement,
  planNextStageDraw,
  resolveAdvancement,
} from './advance';
import { defaultStageConfig } from './config';
import { buildStageStandings } from './results';
import { placeholderEntrants, type MatchRecord, type StageRecord } from './types';

// #296: an unresolved tie inside one group gave two qualifiers the same
// 「組別:名次」 draw seat; apply_advancement_v1 rejected the snapshot as
// `invalid_payload` and the director only saw the generic save error.

function source(): StageRecord {
  const config: StageConfig = {
    format: 'round_robin',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
    groupCount: 2,
    advanceCount: 4,
  };
  return { id: 'stage-1', stageOrder: 1, name: '預賽', format: 'round_robin', config, divisionId: 'div-1', status: 'active' };
}

function target(): StageRecord {
  return {
    id: 'stage-2', stageOrder: 2, name: '決賽', format: 'single_elim', divisionId: 'div-1', status: 'draft',
    config: { ...defaultStageConfig('single_elim'), pairingRule: 'draw-v1' },
  };
}

function targetMatches(stage: StageRecord, count: number): MatchRecord[] {
  return generateSingleElimination(placeholderEntrants(count), stage.config).matches.map((match, index) => ({
    id: `f${index + 1}`, stageId: stage.id, matchKey: match.key, roundNo: match.round, groupNo: null,
    teamAId: null, teamBId: null, scoreA: null, scoreB: null, status: 'pending',
    matchNo: index + 1, courtNo: 1, scheduledAt: null, exactTime: false, conditional: false,
  }));
}

/** Group 1: A, B, C beat each other in a circle with identical scores — tied on every tiebreaker. */
function tiedPlan() {
  const stage = source();
  const field = [...'ABCDEFGH'].map((id, index) => ({ id, name: id, org: null, seed: index + 1 }));
  const pairs = [
    ['A', 'B'], ['B', 'C'], ['C', 'A'], ['A', 'D'], ['B', 'D'], ['C', 'D'],
    ['E', 'F'], ['E', 'G'], ['E', 'H'], ['F', 'G'], ['F', 'H'], ['G', 'H'],
  ] as const;
  const matches: MatchRecord[] = pairs.map(([a, b], index) => ({
    id: `${a}-${b}`, stageId: stage.id,
    matchKey: `rr:g${index < 6 ? 1 : 2}:r${index % 6 + 1}:m1`,
    roundNo: index % 6 + 1, groupNo: index < 6 ? 1 : 2,
    teamAId: a, teamBId: b, scoreA: 13, scoreB: 7, status: 'done',
    matchNo: index + 1, courtNo: 1, scheduledAt: null, exactTime: false, conditional: false,
  }));
  const standings = buildStageStandings({ manualRankings: [],
    stage, matches, teams: field,
    entries: matches.flatMap((match) => [match.teamAId, match.teamBId]
      .flatMap((teamId) => teamId === null ? [] : [{ teamId, groupNo: match.groupNo }])),
  });
  return { stage, plan: planAdvancement(standings), names: new Map(field.map((team) => [team.id, team.name])) };
}

describe('issue 296: draw-v1 advancement with an unresolved tie', () => {
  it('explains the tie instead of building a snapshot with a shared seat', () => {
    const { stage, plan, names } = tiedPlan();
    expect(plan.blockedReason).toBeNull();
    expect(plan.contenders.filter((row) => row.group === 1).map((row) => [row.teamId, row.rank]))
      .toEqual([['A', 1], ['B', 1], ['C', 1]]);

    const resolved = resolveAdvancement(plan, ['A', 'B']);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    const next = target();
    expect(drawsAdvancementSeats(stage, next)).toBe(true);
    const result = planNextStageDraw({
      tournamentId: 'tour-1', stage: next, matches: targetMatches(next, 4),
      order: resolved.order, qualifiers: resolved.qualifiers, sourceGroupCount: 2,
      rng: () => 0.5, teamNames: names,
    });

    expect(result).toEqual({ ok: false, error: 'A 組第 1 名還有並列未分出，請先記錄加賽結果。' });
  });

  it('still draws once the tied places are split', () => {
    const { plan, names } = tiedPlan();
    const resolved = resolveAdvancement(plan, ['A', 'B']);
    if (!resolved.ok) throw new Error(resolved.error);
    const split = resolved.qualifiers.map((row) => row.teamId === 'B' ? { ...row, rank: 2 } : row);
    const next = target();
    const result = planNextStageDraw({
      tournamentId: 'tour-1', stage: next, matches: targetMatches(next, 4),
      order: resolved.order, qualifiers: split, sourceGroupCount: 2, rng: () => 0.5, teamNames: names,
    });

    expect(result.ok).toBe(true);
  });
});

describe('issue 330: crossover-v1 advancement with an unresolved tie', () => {
  const crossover = (): StageRecord => ({ ...target(), config: { ...target().config, pairingRule: 'crossover-v1' } });

  it('names the shared seat instead of the generic incomplete-places error', () => {
    const { stage, plan, names } = tiedPlan();
    const resolved = resolveAdvancement(plan, ['A', 'B']);
    if (!resolved.ok) throw new Error(resolved.error);
    const next = crossover();
    expect(drawsAdvancementSeats(stage, next)).toBe(true);
    const result = planNextStageDraw({
      tournamentId: 'tour-1', stage: next, matches: targetMatches(next, 4),
      order: resolved.order, qualifiers: resolved.qualifiers, sourceGroupCount: 2, teamNames: names,
    });

    expect(result).toEqual({ ok: false, error: 'A 組第 1 名還有並列未分出，請先記錄加賽結果。' });
  });

  it('still pairs once the tied places are split', () => {
    const { plan, names } = tiedPlan();
    const resolved = resolveAdvancement(plan, ['A', 'B']);
    if (!resolved.ok) throw new Error(resolved.error);
    const split = resolved.qualifiers.map((row) => row.teamId === 'B' ? { ...row, rank: 2 } : row);
    const next = crossover();
    const result = planNextStageDraw({
      tournamentId: 'tour-1', stage: next, matches: targetMatches(next, 4),
      order: resolved.order, qualifiers: split, sourceGroupCount: 2, teamNames: names,
    });

    expect(result.ok).toBe(true);
  });
});

describe('drawSeatTieReason', () => {
  it('names the first shared seat with the page group label', () => {
    expect(drawSeatTieReason([
      { teamId: 'a', group: 2, rank: 1 }, { teamId: 'b', group: 2, rank: 2 },
      { teamId: 'c', group: 2, rank: 2 }, { teamId: 'd', group: 1, rank: 1 },
    ], (group) => `第${group}`)).toBe('第2 組第 2 名還有並列未分出，請先記錄加賽結果。');
  });

  it('accepts unique seats and ungrouped qualifiers', () => {
    expect(drawSeatTieReason([
      { teamId: 'a', group: 1, rank: 1 }, { teamId: 'b', group: 2, rank: 1 },
      { teamId: 'c', group: null, rank: 1 }, { teamId: 'd', group: null, rank: 1 },
    ])).toBeNull();
  });
});

describe('drawsAdvancementSeats', () => {
  it('applies only to grouped sources feeding a draw-v1 or crossover-v1 bracket', () => {
    const next = target();
    expect(drawsAdvancementSeats(source(), next)).toBe(true);
    expect(drawsAdvancementSeats({ ...source(), config: { ...source().config, groupCount: 1 } }, next)).toBe(false);
    expect(drawsAdvancementSeats(source(), { ...next, config: { ...next.config, pairingRule: 'crossover-v1' } }))
      .toBe(true);
    expect(drawsAdvancementSeats(source(), { ...next, config: { ...next.config, pairingRule: 'avoid-v1' } }))
      .toBe(false);
  });
});
