import { crossoverSlots, seedOrder } from '@/lib/engine';

import { bracketFieldSizeForAdvancement } from './config';
import { hasUnequalGroupAdvanceCounts } from './group-advance-counts';
import type { StageRecord } from './types';

export type AdvancementSlotDescription =
  | { kind: 'group-rank'; group: number; rank: number }
  | { kind: 'pending-draw'; rank: number }
  | { kind: 'best-next'; rank: number; order: number };

function sourceGroupCount(source: StageRecord): number | null {
  if (source.format === 'round_robin' && (source.config.groupCount ?? 1) >= 2) {
    return source.config.groupCount ?? null;
  }
  if (source.format === 'group_double_elim' && (source.config.groupCount ?? 0) >= 2) {
    return source.config.groupCount ?? null;
  }
  return null;
}

function isEliminationReceiver(target: StageRecord): boolean {
  return target.format === 'single_elim' || target.format === 'double_elim';
}

/**
 * Describe first-round slots before advancement is applied. `null` represents
 * a structural bye side with no entrant placeholder.
 */
export function describeFirstRoundAdvancementSlots(
  source: StageRecord,
  target: StageRecord,
): Array<AdvancementSlotDescription | null> | null {
  const groupCount = sourceGroupCount(source);
  const advanceCount = source.config.advanceCount;
  if (
    groupCount === null ||
    advanceCount == null ||
    // Unequal per-group counts seed by finishing order; there are no group slots.
    hasUnequalGroupAdvanceCounts(source.config) ||
    !isEliminationReceiver(target) ||
    (target.config.pairingRule !== 'crossover-v1' && target.config.pairingRule !== 'draw-v1')
  ) return null;

  if (
    target.config.pairingRule === 'crossover-v1' &&
    target.config.byeRule === undefined &&
    advanceCount % groupCount === 0 &&
    Number.isInteger(Math.log2(advanceCount))
  ) {
    return crossoverSlots(groupCount, advanceCount / groupCount).flatMap(({ a, b }) => [
      { kind: 'group-rank' as const, group: a.group, rank: a.rank },
      { kind: 'group-rank' as const, group: b.group, rank: b.rank },
    ]);
  }

  const fieldSize = bracketFieldSizeForAdvancement(advanceCount, target.config.byeRule);
  let bracketSize = 1;
  while (bracketSize < fieldSize) bracketSize *= 2;
  const slots = seedOrder(bracketSize);
  const perGroup = Math.floor(advanceCount / groupCount);
  const nextRank = perGroup + 1;

  return slots.map((seed) => {
    if (seed > fieldSize) return null;
    if (target.config.byeRule === 'fill-best-next' && seed > advanceCount) {
      return { kind: 'best-next', rank: nextRank, order: seed - advanceCount };
    }
    return { kind: 'pending-draw', rank: Math.floor((seed - 1) / groupCount) + 1 };
  });
}
