import type { ByeRule, PairingRule, StageConfig, StageFormat } from '@/lib/engine';
import {
  acceptsNewPairing,
  defaultPairingRule,
  defaultStageConfig,
  validateStagePlanConfig,
  type StageContext,
} from '@/lib/stages/config';
import { hasUnequalGroupAdvanceCounts } from '@/lib/stages/group-advance-counts';
import { effectivePlanPairingRule, planByeRuleMode } from '@/lib/stages/plan-pairing-rules';
import type { StagePlanDraft, StagePlanItem } from '@/lib/stages/stage-plan';

export { planStageContext } from '@/lib/stages/plan-pairing-rules';

export const FORMAT_ICONS: Record<StageFormat, string> = {
  round_robin: 'layout-grid', swiss: 'repeat', single_elim: 'network',
  double_elim: 'git-branch', group_double_elim: 'git-fork',
};
export const FORMAT_DESCRIPTIONS: Record<StageFormat, string> = {
  round_robin: '分成多組，組內每隊交手一次。每組至少 2 隊。',
  swiss: '每輪依戰績配對，避免重複交手。先只排第 1 輪。',
  single_elim: '輸一場即淘汰，可設定名次範圍與名次賽。',
  double_elim: '輸兩場才淘汰，可設定總決賽。至少 3 隊。',
  group_double_elim: '各組內進行雙敗淘汰。無法作為最後一個階段。',
};
export function pairingUi(format: StageFormat, context: StageContext, stored: Pick<StageConfig, 'pairingRule' | 'byeRule'>, existing: boolean, locked: boolean) {
  // The incoming qualifiers determine whether there are empty bracket slots;
  // fill-best-next may make the scheduled entrant count larger.
  const count = context.sourceConfig?.advanceCount ?? context.entrantCount;
  const needsByes = count !== null && (count < 2 || !Number.isInteger(Math.log2(count)));
  const visible = acceptsNewPairing(format, context);
  // The source sends a different number per group: only seeding by finishing
  // order exists, so the pairing options are replaced by one sentence (#18).
  const unequalSource = (format === 'single_elim' || format === 'double_elim')
    && hasUnequalGroupAdvanceCounts(context.sourceConfig);
  return {
    visible, unequalSource, needsByes, crossoverDisabled: needsByes,
    pairingEditable: visible && !locked && (!existing || stored.pairingRule !== undefined),
    byeEditable: visible && !locked && (!existing || stored.byeRule !== undefined),
    pairingRule: existing ? stored.pairingRule ?? 'avoid-v1' : stored.pairingRule === 'avoid-v1' || stored.pairingRule === undefined
      ? defaultPairingRule(format, { ...context, entrantCount: count }) : stored.pairingRule,
    nextRank: Math.floor((context.sourceConfig?.advanceCount ?? 0) / (context.sourceConfig?.groupCount ?? 1)) + 1,
  };
}

export function planPairingUi(stage: StagePlanItem, storedStage: StagePlanItem | undefined, context: StageContext, locked: boolean) {
  const config = stage.config;
  const stored = storedStage?.config;
  const pairingRule = effectivePlanPairingRule(config, stored);
  const model = pairingUi(config.format, context, { ...config, pairingRule }, stage.existingStageId !== null, locked);
  const mode = planByeRuleMode(config.format, context, model.pairingRule);
  return {
    ...model,
    byeEditable: !locked && mode === 'choose',
    byeRule: mode === 'choose' ? config.byeRule ?? stored?.byeRule : undefined,
  };
}
/**
 * Why each bye choice would be rejected, using the same validator the server
 * runs. A choice with no entry here is accepted; the UI disables the others so
 * it never offers an option that cannot be saved (too many empty slots for the
 * number of groups, or a source stage that never decides the next rank).
 */
export function byeChoiceErrors(format: StageFormat, context: StageContext): Partial<Record<ByeRule, string>> {
  const count = context.sourceConfig?.advanceCount ?? context.entrantCount;
  const errors: Partial<Record<ByeRule, string>> = {};
  for (const byeRule of ['draw', 'fill-best-next'] as const) {
    const result = validateStagePlanConfig(
      '晉級配對檢查',
      { ...defaultStageConfig(format), pairingRule: 'draw-v1', byeRule },
      // A last stage needs no advance count, so only the pairing rules can fail here.
      { ...context, entrantCount: count, isLastStage: true },
    );
    if (!result.ok && result.field === 'byeRule') errors[byeRule] = result.error;
  }
  return errors;
}
/** Only fields the single-stage action is allowed to accept are submitted. */
export function pairingFormValues(model: ReturnType<typeof pairingUi>, pairingRule: PairingRule, byeRule?: ByeRule): Record<string, string> {
  if (!model.visible) return {};
  return { ...(model.pairingEditable ? { pairingRule } : {}),
    ...(model.byeEditable ? { byeRule: model.needsByes ? byeRule ?? '' : '' } : {}) };
}
export function readPairingFields(config: StageConfig, formData: FormData, existing: boolean, context?: StageContext): StageConfig {
  const next = { ...config };
  if (formData.has('pairingRule') && (!existing || config.pairingRule !== undefined)) {
    next.pairingRule = String(formData.get('pairingRule')) as PairingRule;
  } else if (!existing && context) next.pairingRule = defaultPairingRule(config.format, context);
  if (formData.has('byeRule') && (!existing || config.byeRule !== undefined)) {
    const value = formData.get('byeRule');
    if (value === 'draw' || value === 'fill-best-next') next.byeRule = value;
    else delete next.byeRule;
  }
  return next;
}
/** Match applyStagePlan's authoritative treatment of existing markers. */
export function planWithStoredPairing(draft: StagePlanDraft, stored: readonly StagePlanItem[]): StagePlanDraft {
  return { ...draft, stages: draft.stages.map((item) => {
    if (item.existingStageId === null) return item;
    const current = stored.find((stage) => stage.existingStageId === item.existingStageId);
    if (!current) return item;
    const config = { ...item.config };
    for (const key of ['pairingRule', 'byeRule'] as const) {
      delete config[key];
    }
    if (current.config.pairingRule !== undefined) config.pairingRule = current.config.pairingRule;
    if (current.config.byeRule !== undefined) config.byeRule = current.config.byeRule;
    return { ...item, config };
  }) };
}

/**
 * A new stage that was set up to cross or draw its qualifiers cannot keep that
 * once the stage before it sends a different number per group (#18): fall back
 * to seeding by finishing order. Stored stages are left alone, so the server
 * names the conflict instead of silently rewriting a saved rule.
 */
export function reconcileDownstreamPairing(stages: readonly StagePlanItem[]): StagePlanItem[] {
  return stages.map((stage, index) => {
    const source = stages[index - 1];
    if (
      stage.existingStageId !== null || source === undefined ||
      !hasUnequalGroupAdvanceCounts(source.config) ||
      (stage.config.pairingRule !== 'crossover-v1' && stage.config.pairingRule !== 'draw-v1' &&
        stage.config.byeRule === undefined)
    ) return stage;
    const config = { ...stage.config, pairingRule: 'avoid-v1' as const };
    delete config.byeRule;
    return { ...stage, config };
  });
}
