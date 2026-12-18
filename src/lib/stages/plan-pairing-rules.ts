import type { PairingRule, StageConfig, StageFormat } from '@/lib/engine';

import {
  acceptsNewPairing,
  carryPairingRules,
  isPowerOfTwo,
  keepUnsetLegacySwissRule,
  type StageContext,
} from './config';
import type { StagePlanDraft, StagePlanItem } from './stage-plan';

type StoredPairingStage = { id: string; config: StageConfig };

export function planStageContext(stages: readonly StagePlanItem[], index: number, rosterCount: number | null): StageContext {
  const countAt = (i: number) => i === 0 ? rosterCount : stages[i - 1]?.config.advanceCount ?? null;
  return {
    entrantCount: countAt(index),
    isLastStage: index === stages.length - 1,
    sourceConfig: stages[index - 1]?.config,
    sourceEntrantCount: index > 0 ? countAt(index - 1) : null,
  };
}

export function effectivePlanPairingRule(config: StageConfig, stored?: StageConfig): PairingRule | undefined {
  if (stored === undefined) return config.pairingRule;
  if (stored.pairingRule === undefined) return undefined;
  return config.pairingRule ?? carryPairingRules(stored, config.format).pairingRule;
}

export function planByeRuleMode(format: StageFormat, context: StageContext, rule?: PairingRule) {
  const count = context.entrantCount;
  if (count === null || !acceptsNewPairing(format, context)) return 'preserve';
  if ((rule === 'draw-v1' || rule === 'crossover-v1') && isPowerOfTwo(count)) return 'clear';
  return rule === 'draw-v1' ? 'choose' : 'preserve';
}

function withoutByeRule(config: StageConfig): StageConfig {
  if (config.byeRule === undefined) return config;
  const next = { ...config };
  delete next.byeRule;
  return next;
}

/** Merge an existing stage's draft with normalized stored rules. */
export function keepOmittedPlanPairingRules(stored: StageConfig, config: StageConfig, context?: StageContext): StageConfig {
  const next = { ...config };
  const pairingRule = effectivePlanPairingRule(config, stored);
  if (pairingRule === undefined) delete next.pairingRule;
  else next.pairingRule = pairingRule;

  const carriedBye = carryPairingRules(stored, config.format).byeRule;
  const mode = context === undefined ? 'preserve' : planByeRuleMode(config.format, context, pairingRule);
  if (mode === 'clear' || (mode === 'preserve' && stored.byeRule === undefined)) {
    delete next.byeRule;
  } else if (config.byeRule === undefined) {
    if (carriedBye === undefined) delete next.byeRule;
    else next.byeRule = carriedBye;
  }
  return keepUnsetLegacySwissRule(stored, next);
}

/** Clear only the raw choice so an unsaved return can use the latest stored value. */
export function clearFullBracketByeRules(
  stages: readonly StagePlanItem[],
  current: readonly StoredPairingStage[],
  rosterCount: number | null,
): StagePlanItem[] {
  const byId = new Map(current.map((stage) => [stage.id, stage.config]));
  return stages.map((item, index) => {
    if (item.config.byeRule === undefined) return item;
    const stored = item.existingStageId === null ? undefined : byId.get(item.existingStageId);
    const context = planStageContext(stages, index, rosterCount);
    const mode = planByeRuleMode(item.config.format, context, effectivePlanPairingRule(item.config, stored));
    return mode === 'clear' ? { ...item, config: withoutByeRule(item.config) } : item;
  });
}

export function applyPlanPairingRules(
  draft: StagePlanDraft,
  current: readonly StoredPairingStage[],
  rosterCount: number | null = null,
): StagePlanDraft {
  const byId = new Map(current.map((stage) => [stage.id, stage.config]));
  return {
    ...draft,
    stages: draft.stages.map((item, index) => {
      const context = planStageContext(draft.stages, index, rosterCount);
      if (item.existingStageId !== null) {
        const stored = byId.get(item.existingStageId);
        if (stored === undefined) return item;
        return { ...item, config: keepOmittedPlanPairingRules(stored, item.config, context) };
      }
      const mode = planByeRuleMode(item.config.format, context, item.config.pairingRule);
      if (mode !== 'clear' || item.config.byeRule === undefined) return item;
      return { ...item, config: withoutByeRule(item.config) };
    }),
  };
}
