import { describe, expect, it } from 'vitest';
import type { DrawSnapshot } from '@/lib/engine';
import { defaultStageConfig } from './config';
import {
  isKnownDrawKind,
  isStageAvailableForManualAdjustment,
  lockedAdjustmentMatches,
} from './manual-adjustment';
import type { ScoredMatchRecord } from './results';
import type { StageRecord } from './types';

const stage: StageRecord = {
  id: 'stage-1',
  divisionId: 'division-1',
  stageOrder: 1,
  name: '分組預賽',
  format: 'round_robin',
  config: {
    ...defaultStageConfig('round_robin'),
    groupCount: 1,
    groupMethod: 'random',
    sameUnit: 'allow',
  },
  status: 'active',
};

const draw: DrawSnapshot = {
  version: 1,
  kind: 'groups',
  method: 'random',
  sameUnit: 'allow',
  groupCount: 1,
  inputTeamIds: ['team-1', 'team-2'],
  groups: [['team-1', 'team-2']],
};

function match(overrides: Partial<ScoredMatchRecord> = {}): ScoredMatchRecord {
  return {
    id: 'match-1',
    stageId: stage.id,
    matchKey: 'rr:g1:r1:m1',
    roundNo: 1,
    groupNo: 1,
    teamAId: 'team-1',
    teamBId: 'team-2',
    scoreA: null,
    scoreB: null,
    endScores: null,
    matchNo: 1,
    courtNo: 1,
    scheduledAt: '2026-09-29T01:00:00.000Z',
    exactTime: false,
    conditional: false,
    status: 'pending',
    ...overrides,
  };
}

describe('manual draw adjustment availability', () => {
  it('allows only an unpublished known-team snapshot with no stage result', () => {
    expect(isStageAvailableForManualAdjustment(stage, draw, ['team-1', 'team-2'], [], false)).toBe(true);
    expect(isStageAvailableForManualAdjustment(stage, draw, ['team-1', 'team-2'], [], true)).toBe(false);
    expect(isStageAvailableForManualAdjustment(stage, draw, ['team-1', 'team-3'], [], false)).toBe(false);
    expect(isStageAvailableForManualAdjustment(stage, draw, ['team-1', 'team-2'], [match({ scoreA: 13 })], false)).toBe(false);
    expect(isStageAvailableForManualAdjustment(stage, draw, ['team-1', 'team-2'], [match({ status: 'playing' })], false)).toBe(false);
  });

  it('excludes advancement snapshots and formats without supported known-team draws', () => {
    expect(isKnownDrawKind('single_elim', 'advancement')).toBe(false);
    expect(isKnownDrawKind('swiss', 'bracket')).toBe(false);
    expect(isKnownDrawKind('swiss', 'swiss')).toBe(true);
    expect(isStageAvailableForManualAdjustment(
      { ...stage, stageOrder: 2 },
      draw,
      ['team-1', 'team-2'],
      [],
      false,
    )).toBe(false);
  });
});


it('includes locks in the target and later stages, with round fallback for a match without a number', () => {
  const final = { ...stage, id: 'stage-2', stageOrder: 2, name: '決賽' };
  const other = { ...stage, id: 'other', divisionId: 'division-2' };
  const actual = lockedAdjustmentMatches(stage, [stage, final, other], [
    match(),
    match({ id: 'second', stageId: final.id, roundNo: 2, matchNo: null, teamAId: null, teamBId: null }),
    match({ id: 'outside', stageId: other.id }),
    match({ id: 'unlocked' }),
  ], new Set(['match-1','second','outside']), [{ id: 'team-1', name: '甲隊' }, { id: 'team-2', name: '乙隊' }]);
  expect(actual).toEqual([
    { id: 'match-1', label: '場次 1 · 分組預賽 · 甲隊 vs 乙隊' },
    { id: 'second', label: '決賽 · 第 2 輪' },
  ]);
});
