import { describe, expect, it } from 'vitest';

import { defaultStageConfig } from './config';
import { describeFirstRoundAdvancementSlots } from './advancement-slots';
import type { StageRecord } from './types';

function stage(
  id: string,
  format: StageRecord['format'],
  config: StageRecord['config'],
): StageRecord {
  return { id, divisionId: 'division-1', stageOrder: id === 'source' ? 1 : 2, name: id, format, config, status: 'draft' };
}

describe('describeFirstRoundAdvancementSlots', () => {
  it('returns fixed group and rank labels in bracket order for crossover-v1', () => {
    const source = stage('source', 'round_robin', {
      ...defaultStageConfig('round_robin'), groupCount: 4, advanceCount: 8,
    });
    const target = stage('target', 'single_elim', {
      ...defaultStageConfig('single_elim'), pairingRule: 'crossover-v1',
    });

    expect(describeFirstRoundAdvancementSlots(source, target)).toEqual([
      { kind: 'group-rank', group: 1, rank: 1 }, { kind: 'group-rank', group: 3, rank: 2 },
      { kind: 'group-rank', group: 4, rank: 1 }, { kind: 'group-rank', group: 2, rank: 2 },
      { kind: 'group-rank', group: 2, rank: 1 }, { kind: 'group-rank', group: 4, rank: 2 },
      { kind: 'group-rank', group: 3, rank: 1 }, { kind: 'group-rank', group: 1, rank: 2 },
    ]);
  });

  it('describes pre-draw ranks and structural bye sides', () => {
    const source = stage('source', 'group_double_elim', {
      ...defaultStageConfig('group_double_elim'), groupCount: 3, advanceCount: 6,
    });
    const target = stage('target', 'double_elim', {
      ...defaultStageConfig('double_elim'), pairingRule: 'draw-v1', byeRule: 'draw',
    });
    const slots = describeFirstRoundAdvancementSlots(source, target);

    expect(slots).toHaveLength(8);
    expect(slots?.filter((slot) => slot?.kind === 'pending-draw')).toHaveLength(6);
    expect(slots?.filter((slot) => slot === null)).toHaveLength(2);
    expect(slots?.filter((slot) => slot?.kind === 'pending-draw').map((slot) => slot?.rank)).toEqual([
      1, 2, 2, 1, 1, 2,
    ]);
  });

  it('labels filler seeds by next rank and ordinal', () => {
    const source = stage('source', 'round_robin', {
      ...defaultStageConfig('round_robin'), groupCount: 3, advanceCount: 6,
    });
    const target = stage('target', 'single_elim', {
      ...defaultStageConfig('single_elim'), pairingRule: 'draw-v1', byeRule: 'fill-best-next',
    });
    const slots = describeFirstRoundAdvancementSlots(source, target);

    expect(slots?.filter((slot) => slot?.kind === 'best-next')).toEqual([
      { kind: 'best-next', rank: 3, order: 2 },
      { kind: 'best-next', rank: 3, order: 1 },
    ]);
    expect(slots).toHaveLength(8);
  });

  it('leaves legacy and inapplicable stage pairs to their existing labels', () => {
    const source = stage('source', 'swiss', { ...defaultStageConfig('swiss'), advanceCount: 4 });
    const target = stage('target', 'single_elim', {
      ...defaultStageConfig('single_elim'), pairingRule: 'draw-v1', byeRule: 'draw',
    });
    expect(describeFirstRoundAdvancementSlots(source, target)).toBeNull();
    expect(describeFirstRoundAdvancementSlots(
      { ...source, format: 'round_robin', config: { ...source.config, format: 'round_robin', groupCount: 1 } },
      target,
    )).toBeNull();
  });
});
