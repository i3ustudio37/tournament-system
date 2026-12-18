import type {
  ByeRule,
  CrossGroupRule,
  FinalRankingRule,
  GrandFinalMode,
  PairingRule,
  PlacementScope,
  StageConfig,
  StageFormat,
  TiebreakRule,
  TieMode,
} from '@/lib/engine';
import {
  LEGACY_TIEBREAK_RULE,
  NEW_RR_ORDER_RULE,
  NEW_SWISS_ORDER_RULE,
  NEW_SWISS_TIEBREAK_RULE,
  parseTiebreakOrder,
  TIEBREAK_PRESETS,
  tiebreakPresetOf,
  tiebreakTraits,
} from '@/lib/engine';
import { swissRankSummary } from '@participant/model/rankColumns';
import { LEGACY_SWISS_RANK_CRITERIA } from '@participant/model/view';
import {
  acceptsNewPairing,
  defaultPairingRule,
  defaultStageConfig,
  DOUBLE_ELIM_PLACEMENT_SCOPES,
  NEW_STAGE_RANKING,
  newStageTiebreakRule,
  PLACEMENT_SCOPES,
  type StageContext,
} from '@/lib/stages/config';
import { FORMAT_LABELS, GRAND_FINAL_LABELS } from '@/lib/stages/labels';
import { byeScoreItem } from '@/lib/stages/summary';
import { groupAdvanceCountsState, hasUnequalGroupAdvanceCounts } from '@/lib/stages/group-advance-counts';
import {
  CROSS_GROUP_RULE_OPTIONS,
  finalRankingRuleOf,
  FINAL_RANKING_RULE_OPTIONS,
  renamedTiebreakPresetLabel,
  TIEBREAK_RULE_OPTIONS,
  tiebreakRuleOf,
} from '@/lib/stages/ranking-text';
import {
  buildStagePlanPreview,
  findLegacyTwoTeamDoubleEliminationStageIds,
  type StagePlanDraft,
  type StagePlanItem,
  type StagePlanPreviewStage,
} from '@/lib/stages/stage-plan';
import { buildStageStructureConfirm, type ConfirmSheetSpec } from '@/lib/confirm-impact';
import { canonicalJson, changedConfigKeys, isGroupQualifyingFinal } from '@/lib/stages/plan-autosave';
import { applyPlanPairingRules, clearFullBracketByeRules } from '@/lib/stages/plan-pairing-rules';
import { isStageSetupDrawable, STAGE_DRAW_STALE_MESSAGE, type StageDrawState } from '@/lib/stages/setup-draw';
import type { StageRecord } from '@/lib/stages/types';
import type { CrossApplyPreview, PlanImpact, PlanLockReason } from './plan-actions';
import type { PlanBaseline } from '@/lib/stages/plan-baseline';
import { pairingUi, planPairingUi, planStageContext, reconcileDownstreamPairing } from './stage-pairing-ui';

export type StageEditorTab = 'setup' | 'summary';

export type AutosaveStatus =
  | { kind: 'saved'; savedAt: number | null; clearedDrawCount: number }
  | { kind: 'saving' }
  | { kind: 'dirty'; issueCount: number }
  | { kind: 'error'; message: string; isPartial?: boolean; failedStageId?: string }
  | { kind: 'needs_confirmation'; impact: PlanImpact }
  | { kind: 'conflict'; serverRevision: number }
  | { kind: 'locked'; reason: PlanLockReason };

export function draftOperationPresentation({
  hasPlanOperation,
  hasDraftBlock,
  locked,
  dirty,
  conflict,
  otherOperation,
  planValid,
  debouncing,
  requestInFlight,
  status,
}: {
  hasPlanOperation: boolean;
  hasDraftBlock: boolean;
  locked: boolean;
  dirty: boolean;
  conflict: boolean;
  otherOperation: boolean;
  planValid: boolean;
  debouncing: boolean;
  requestInFlight: boolean;
  status: AutosaveStatus['kind'];
}) {
  const showSaving = !locked && !conflict && !otherOperation && planValid
    && (status === 'saving' || (dirty && status === 'dirty' && (debouncing || requestInFlight)));
  const showWarning = hasPlanOperation && !locked && hasDraftBlock && !showSaving;
  return { showSaving, showWarning, showDiscard: showWarning && dirty && !conflict };
}

export interface SyncedChangeInfo {
  sourceStageKey?: string;
  stageKeys: readonly string[];
  fieldsByStage: Readonly<Record<string, readonly string[]>>;
  message: string;
  previousStages?: StagePlanItem[];
  undo?: StageSyncUndo;
}

interface StageSyncUndo {
  stages: readonly Pick<StagePlanItem, 'clientKey' | 'existingStageId'>[];
  changes: readonly {
    key: keyof StageConfig;
    before: StageConfig[keyof StageConfig];
    after: StageConfig[keyof StageConfig];
  }[][];
}

const SYNC_DEPENDENCIES = ['format', 'groupCount', 'advanceCount', 'groupAdvanceCounts'];

export function makeStageSyncUndo(before: StagePlanItem[], after: StagePlanItem[]): StageSyncUndo {
  return {
    stages: after.map(({ clientKey, existingStageId }) => ({ clientKey, existingStageId })),
    changes: after.map((stage, index) => {
      const previous = before[index]?.config;
      if (!previous) return [];
      const keys = new Set([...changedConfigKeys(previous, stage.config), ...SYNC_DEPENDENCIES]);
      return [...keys].map((entry) => {
        const key = entry as keyof StageConfig;
        return { key, before: previous[key], after: stage.config[key] };
      });
    }),
  };
}

export function reverseStageSync(undo: StageSyncUndo, stages: StagePlanItem[]): StagePlanItem[] | null {
  if (stages.length !== undo.stages.length || stages.some((stage, index) => {
    const { clientKey, existingStageId } = undo.stages[index];
    return stage.clientKey !== clientKey || (existingStageId !== null && stage.existingStageId !== existingStageId)
      || undo.changes[index].some(({ key, after }) => canonicalJson(stage.config[key]) !== canonicalJson(after));
  })) return null;

  return stages.map((stage, index) => {
    const config = { ...stage.config };
    for (const { key, before, after } of undo.changes[index]) {
      if (canonicalJson(before) === canonicalJson(after)) continue;
      if (before === undefined) Reflect.deleteProperty(config, key);
      else Object.assign(config, { [key]: before });
    }
    return { ...stage, config };
  });
}

export function matchesStoredStageConfigs(stages: readonly StagePlanItem[], baseline: PlanBaseline): boolean {
  return stages.length === baseline.stages.length && stages.every((stage, index) => {
    const stored = baseline.stages[index];
    return stage.existingStageId === stored.id && changedConfigKeys(stage.config, stored.config).length === 0;
  });
}

export interface AdvancedSummaryPart {
  text: string;
  nonDefault: boolean;
}

export interface AdvancedSettingsSummary {
  visibleFields: {
    tieMode: boolean;
    finalRankingRule: boolean;
    grandFinal: boolean;
    pairingRule: boolean;
    byeRule: boolean;
    groupMethod: boolean;
    sameUnit: boolean;
    tiebreakRule: boolean;
    crossGroupRule: boolean;
    bufferMinutes: boolean;
    allowDraws: boolean;
    byeScore: boolean;
  };
  nonDefaultCount: number;
  finalRankingRule: FinalRankingRule;
  summaryParts: readonly AdvancedSummaryPart[];
  defaults: {
    tieMode: TieMode;
    finalRankingRule: FinalRankingRule;
    grandFinal: GrandFinalMode;
    pairingRule: PairingRule;
    byeRule: ByeRule;
    groupMethod: 'random' | 'seed';
    sameUnit: 'separate' | 'allow';
    tiebreakRule: TiebreakRule;
    crossGroupRule: CrossGroupRule;
    bufferMinutes: number;
    allowDraws: boolean;
  };
}

export function cloneStages(stages: readonly StagePlanItem[]): StagePlanItem[] {
  return stages.map((stage) => ({
    ...stage,
    config: {
      ...stage.config,
      time: { ...stage.config.time },
      ...(stage.config.groupAdvanceCounts === undefined
        ? {}
        : { groupAdvanceCounts: [...stage.config.groupAdvanceCounts] }),
    },
  }));
}

/** Keep the linear hand-off invariant after any structural edit. */
export function normalizeAdvanceCounts(stages: readonly StagePlanItem[]): StagePlanItem[] {
  return stages.map((stage, index) => {
    const isLast = index === stages.length - 1;
    const config: StageConfig = {
      ...stage.config,
      time: { ...stage.config.time },
      advanceCount: isLast ? null : (stage.config.advanceCount ?? 2),
    };
    if (isLast) delete config.groupAdvanceCounts;
    return { ...stage, config };
  });
}

/** 打過的名次戰分出的名次一律列出（S8 共同語意）。 */
export function decidedPlacesLabel(
  format: StageFormat,
  scope: number,
  entrantCount: number | null = null,
): string {
  const band = format === 'single_elim' ? (scope <= 2 ? scope : scope <= 4 ? 4 : 8) : scope;
  const shown = entrantCount === null ? band : Math.min(band, entrantCount);
  return shown <= 1 ? '決定冠軍' : `決定第 1–${shown} 名`;
}

/** 分組且能整除時以每組名額描述晉級。 */
export function advanceLabel(total: number, groupCount: number): string {
  if (groupCount >= 2 && total % groupCount === 0) {
    return `每組前 ${total / groupCount} 名晉級（共 ${total} 隊）`;
  }
  return `前 ${total.toLocaleString('zh-TW')} 隊晉級`;
}

export function advanceArrowLabel(config: StageConfig): string {
  const count = config.advanceCount;
  if (count === null || count === undefined) return '晉級 — 隊';
  const grouped = config.format === 'round_robin' || config.format === 'group_double_elim';
  const groups = config.groupCount ?? 1;
  if (grouped && hasUnequalGroupAdvanceCounts(config)) {
    return `各組自訂 · ${count} 隊`;
  }
  if (grouped && groups >= 2 && count % groups === 0) {
    return `每組取 ${count / groups} · ${count} 隊`;
  }
  return `取前 ${count} 隊`;
}

export function stageCardStageLabel(
  index: number,
  entrantCount: number | null,
  rosterCountUnknown?: boolean,
): string {
  const prefix = `階段 ${index + 1}`;
  if (entrantCount !== null) return `${prefix} · ${entrantCount.toLocaleString('zh-TW')} 隊`;
  if (index === 0 && rosterCountUnknown) return `${prefix} · 隊數未定`;
  return prefix;
}

export function stageCardDetailText(
  config: StageConfig,
  previewStage: StagePlanPreviewStage | undefined,
): string {
  const format = config.format;
  const entrantCount = previewStage?.entrantCount ?? null;
  if (format === 'round_robin') {
    const groups = config.groupCount ?? 1;
    return `分組循環 · ${groups} 組`;
  }
  if (format === 'group_double_elim') {
    const groups = config.groupCount ?? 2;
    return `分組雙敗 · ${groups} 組`;
  }
  if (format === 'swiss') {
    return `瑞士制 · ${config.roundCount ?? 3} 輪`;
  }
  const base = FORMAT_LABELS[format];
  return entrantCount !== null ? `${base} · ${entrantCount} 強` : base;
}

export function stageCardRuleText(
  stage: StagePlanItem,
  isLastStage: boolean,
  previewStage: StagePlanPreviewStage | undefined,
): string {
  const config = stage.config;
  const format = config.format;
  const entrantCount = previewStage?.entrantCount ?? null;
  if (!isLastStage || format === 'group_double_elim') {
    const count = config.advanceCount;
    if (count === null || count === undefined) return '晉級 — 隊';
    const grouped = format === 'round_robin' || format === 'group_double_elim';
    const groups = config.groupCount ?? 1;
    if (grouped && hasUnequalGroupAdvanceCounts(config)) {
      return `各組自訂 · ${count} 隊`;
    }
    if (grouped && groups >= 2 && count % groups === 0) {
      return `每組取 ${count / groups}`;
    }
    return `取 ${count} 隊`;
  }
  if (format === 'single_elim' || format === 'double_elim') {
    return decidedPlacesLabel(format, config.placementScope ?? 2, entrantCount);
  }
  if (entrantCount !== null && entrantCount > 1) {
    return `決定第 1–${entrantCount} 名`;
  }
  return '最終名次';
}

export function finalStageDestinationLabel(
  stages: readonly StagePlanItem[],
  previewStages: readonly StagePlanPreviewStage[],
): string {
  const lastIndex = stages.length - 1;
  const last = stages[lastIndex];
  if (!last) return '最終名次';
  const config = last.config;
  const entrantCount = previewStages[lastIndex]?.entrantCount ?? null;
  if (config.format === 'single_elim' || config.format === 'double_elim') {
    return decidedPlacesLabel(config.format, config.placementScope ?? 2, entrantCount);
  }
  if (entrantCount !== null && entrantCount > 1) {
    return `決定第 1–${entrantCount} 名`;
  }
  return '最終名次';
}

export function isLegacyPairingLocked(
  stage: StagePlanItem,
  storedStage: StagePlanItem | undefined,
): boolean {
  if (stage.existingStageId === null || storedStage === undefined) return false;
  return storedStage.config.pairingRule === undefined && stage.config.format === storedStage.config.format;
}

export function allowedPlacementScopes(
  format: StageFormat,
  isExistingDoubleElimLegacy: boolean,
  maxGroupEntrants?: number,
): number[] {
  const base: readonly number[] =
    format === 'double_elim' && isExistingDoubleElimLegacy
      ? DOUBLE_ELIM_PLACEMENT_SCOPES
      : PLACEMENT_SCOPES;
  return base.filter((scope) => (
    format !== 'group_double_elim' || maxGroupEntrants === undefined || scope <= maxGroupEntrants
  ));
}

export function convertStageFormat(
  stage: StagePlanItem,
  nextFormat: StageFormat,
  isLastStage: boolean,
  context: StageContext,
): StagePlanItem {
  if (stage.config.format === nextFormat) return stage;
  const fresh = defaultStageConfig(nextFormat);
  const nextTime = { ...stage.config.time };
  const nextConfig: StageConfig = {
    ...fresh,
    pointsToWin: stage.config.pointsToWin,
    ...(stage.config.forfeitWinScore === undefined ? {} : { forfeitWinScore: stage.config.forfeitWinScore }),
    ...(stage.config.forfeitLoseScore === undefined ? {} : { forfeitLoseScore: stage.config.forfeitLoseScore }),
    time: nextTime,
    advanceCount: isLastStage ? null : (stage.config.advanceCount ?? 2),
  };
  if (nextFormat === 'round_robin' && nextTime.mode !== 'open' && stage.config.allowDraws !== undefined) {
    nextConfig.allowDraws = stage.config.allowDraws;
  }
  if (acceptsNewPairing(nextFormat, context)) {
    nextConfig.pairingRule = defaultPairingRule(nextFormat, context);
  }
  return { ...stage, config: nextConfig };
}

export function applyStageConfigSync(params: {
  prevStages: StagePlanItem[];
  rawNextStages: StagePlanItem[];
  editedIndex: number;
  divisionId: string;
  revision: number;
  rosterCount: number | null;
  storedStages: readonly StagePlanItem[];
}): { stages: StagePlanItem[]; syncInfo: SyncedChangeInfo | null } {
  const { prevStages, rawNextStages, editedIndex, divisionId, revision, rosterCount, storedStages } = params;
  const effectiveRoster = rosterCount ?? 0;
  const legacyIds = findLegacyTwoTeamDoubleEliminationStageIds(storedStages, effectiveRoster);
  const current = storedStages.flatMap(({ existingStageId, config }) =>
    existingStageId === null ? [] : [{ id: existingStageId, config }],
  );

  const withAdvanceTotals = normalizeAdvanceCounts(rawNextStages).map((stage, index) => {
    const counts = stage.config.groupAdvanceCounts;
    if (!Array.isArray(counts) || counts === prevStages[index]?.config.groupAdvanceCounts) return stage;
    const config = { ...stage.config, advanceCount: counts.reduce((total, count) => total + count, 0) };
    return groupAdvanceCountsState(config) === 'malformed' ? stage : { ...stage, config };
  });
  const normalized = reconcileDownstreamPairing(withAdvanceTotals).map((item, idx, items) => {
    if (item.existingStageId !== null || item.config.pairingRule !== 'avoid-v1') return item;
    const model = pairingUi(item.config.format, planStageContext(items, idx, effectiveRoster), item.config, false, false);
    return { ...item, config: { ...item.config, pairingRule: model.pairingRule } };
  });

  // Preview after advance changes so we can clamp downstream placementScope when entrants drop.
  const preliminaryDraft = applyPlanPairingRules({ divisionId, expectedRevision: revision, stages: normalized }, current, rosterCount);
  const preliminaryPreview = buildStagePlanPreview(preliminaryDraft, rosterCount, {
    legacyTwoTeamDoubleEliminationStageIds: legacyIds,
  });

  const clamped = normalized.map((stage, idx) => {
    if (idx <= editedIndex) return stage;
    const entrant = preliminaryPreview.stages[idx]?.entrantCount ?? null;
    if (entrant === null || entrant < 1) return stage;
    const { format, placementScope } = stage.config;
    if ((format === 'single_elim' || format === 'double_elim') && placementScope !== undefined && placementScope > entrant) {
      const legacyDe = stage.existingStageId !== null
        && storedStages.find((s) => s.existingStageId === stage.existingStageId)?.config.placementRule === undefined;
      const options = allowedPlacementScopes(format, legacyDe).filter((scope) => scope <= entrant);
      const nextScope = (options[options.length - 1] ?? 2) as PlacementScope;
      if (nextScope !== placementScope) {
        return { ...stage, config: { ...stage.config, placementScope: nextScope } };
      }
    }
    return stage;
  });

  const finalStages = clearFullBracketByeRules(
    reconcileDownstreamPairing(normalizeAdvanceCounts(clamped)), current, rosterCount,
  );

  const prevDraft = applyPlanPairingRules({ divisionId, expectedRevision: revision, stages: prevStages }, current, rosterCount);
  const prevPreview = buildStagePlanPreview(prevDraft, rosterCount, {
    legacyTwoTeamDoubleEliminationStageIds: legacyIds,
  });
  const nextDraft = applyPlanPairingRules({ divisionId, expectedRevision: revision, stages: finalStages }, current, rosterCount);
  const nextPreview = buildStagePlanPreview(nextDraft, rosterCount, {
    legacyTwoTeamDoubleEliminationStageIds: legacyIds,
  });

  const syncedStageKeys: string[] = [];
  const fieldsByStage: Record<string, string[]> = {};
  const details: string[] = [];

  for (let idx = editedIndex + 1; idx < finalStages.length; idx += 1) {
    const prevStage = prevStages[idx];
    const nextStage = finalStages[idx];
    if (!prevStage || !nextStage) continue;

    const prevEntrant = prevPreview.stages[idx]?.entrantCount ?? null;
    const nextEntrant = nextPreview.stages[idx]?.entrantCount ?? null;
    const changedFields: string[] = [];
    if (prevEntrant !== nextEntrant) changedFields.push('entrant');
    if (prevStage.config.placementScope !== nextStage.config.placementScope) changedFields.push('placementScope');
    if (prevStage.config.pairingRule !== nextStage.config.pairingRule) changedFields.push('pairingRule');
    if (prevStage.config.byeRule !== nextStage.config.byeRule) changedFields.push('byeRule');

    if (changedFields.length > 0) {
      syncedStageKeys.push(nextStage.clientKey);
      fieldsByStage[nextStage.clientKey] = changedFields;
      const parts: string[] = [];
      if (prevEntrant !== nextEntrant && nextEntrant !== null) {
        parts.push(`改成 ${nextEntrant} 隊${prevEntrant !== null ? `（原本 ${prevEntrant} 隊）` : ''}`);
      }
      if (prevStage.config.placementScope !== nextStage.config.placementScope && nextStage.config.placementScope) {
        parts.push(`名次範圍改成第 1–${nextStage.config.placementScope} 名`);
      }
      if (prevStage.config.pairingRule !== nextStage.config.pairingRule) {
        parts.push(`配對方式同步調整`);
      }
      if (prevStage.config.byeRule !== nextStage.config.byeRule) {
        parts.push(`輪空處理同步調整`);
      }
      details.push(`階段 ${idx + 1} 已跟著${parts.join('，')}`);
    }
  }

  if (syncedStageKeys.length === 0) {
    return { stages: finalStages, syncInfo: null };
  }

  return {
    stages: finalStages,
    syncInfo: {
      sourceStageKey: finalStages[editedIndex]?.clientKey,
      stageKeys: syncedStageKeys,
      fieldsByStage,
      message: `${details.join('；')}，可一次復原。`,
      undo: makeStageSyncUndo(prevStages, finalStages),
    },
  };
}

export function computeAdvancedSettings(params: {
  stage: StagePlanItem;
  index: number;
  stages: readonly StagePlanItem[];
  rosterCount: number;
  storedStage: StagePlanItem | undefined;
}): AdvancedSettingsSummary {
  const { stage, index, stages, rosterCount, storedStage } = params;
  const config = stage.config;
  const format = config.format;
  const isLastStage = index === stages.length - 1;
  const isOnlyStage = stages.length === 1;
  const groups = config.groupCount ?? (format === 'group_double_elim' ? 2 : 1);
  const context = planStageContext(stages, index, rosterCount);
  const pairing = planPairingUi(stage, storedStage, context, false);
  const legacyDoubleElim =
    format === 'double_elim'
    && stage.existingStageId !== null
    && storedStage?.config.format === 'double_elim'
    && storedStage.config.placementRule === undefined;

  const visibleFields = {
    tieMode: (format === 'single_elim' || format === 'double_elim' || format === 'group_double_elim') && !legacyDoubleElim,
    finalRankingRule: isLastStage && format !== 'group_double_elim' && !(isOnlyStage && format === 'round_robin'),
    grandFinal: format === 'double_elim',
    pairingRule: pairing.visible && !pairing.unequalSource,
    byeRule: pairing.visible && !pairing.unequalSource && pairing.needsByes,
    groupMethod: format === 'round_robin' || format === 'group_double_elim',
    sameUnit: format === 'round_robin' || format === 'group_double_elim',
    tiebreakRule: format === 'round_robin' || format === 'swiss',
    crossGroupRule: (format === 'round_robin' || format === 'group_double_elim') && groups >= 2 && !isLastStage,
    bufferMinutes: true,
    allowDraws: format === 'round_robin' && config.time.mode !== 'open',
    byeScore: format === 'swiss' && parseTiebreakOrder(config.tiebreakRule)?.kind === 'swiss-v3',
  };

  const defaultPairing = defaultPairingRule(format, { ...context, entrantCount: context.sourceConfig?.advanceCount ?? context.entrantCount });
  const legacyDefaultTiebreak = format === 'swiss' ? NEW_SWISS_TIEBREAK_RULE : 'h2h-ratio-v1';
  const defaultTiebreak = stage.existingStageId === null
    ? newStageTiebreakRule(format) ?? 'diff-v1'
    : legacyDefaultTiebreak;
  const defaults = {
    tieMode: 'playoff' as TieMode,
    finalRankingRule: NEW_STAGE_RANKING.finalRankingRule,
    grandFinal: 'none' as GrandFinalMode,
    pairingRule: defaultPairing,
    byeRule: 'draw' as ByeRule,
    groupMethod: 'random' as const,
    sameUnit: 'separate' as const,
    tiebreakRule: defaultTiebreak,
    crossGroupRule: NEW_STAGE_RANKING.crossGroupRule,
    bufferMinutes: 10,
    allowDraws: false,
  };

  const hasCustomForfeitScore = (config.forfeitWinScore ?? config.pointsToWin) !== config.pointsToWin
    || (config.forfeitLoseScore ?? 0) !== 0;
  let nonDefaultCount = hasCustomForfeitScore ? 1 : 0;
  if (visibleFields.byeScore && byeScoreItem(config)) nonDefaultCount += 1;
  const finalRankingRule = stage.existingStageId === null
    ? config.finalRankingRule ?? defaults.finalRankingRule
    : finalRankingRuleOf(config);
  const summaryParts: AdvancedSummaryPart[] = [];

  if (visibleFields.tieMode) {
    const val = config.tieMode ?? 'playoff';
    const diff = val !== defaults.tieMode;
    if (diff) nonDefaultCount += 1;
    summaryParts.push({ text: val === 'tie' ? '同輪淘汰並列' : '同輪淘汰加賽', nonDefault: diff });
  }
  if (visibleFields.grandFinal) {
    const val = config.grandFinal ?? 'none';
    const diff = val !== defaults.grandFinal;
    if (diff) nonDefaultCount += 1;
    summaryParts.push({ text: `冠軍賽：${GRAND_FINAL_LABELS[val]}`, nonDefault: diff });
  }
  if (visibleFields.finalRankingRule) {
    const val = finalRankingRule;
    const diff = val !== defaults.finalRankingRule;
    if (diff) nonDefaultCount += 1;
    const optLabel = FINAL_RANKING_RULE_OPTIONS.find((o) => o.value === val)?.label ?? '分段並列';
    summaryParts.push({ text: `最終名次：${optLabel}`, nonDefault: diff });
  }
  if (visibleFields.pairingRule) {
    if (isLegacyPairingLocked(stage, storedStage)) {
      summaryParts.push({ text: '晉級配對：沿用舊規則', nonDefault: false });
    } else {
      const val = pairing.pairingRule;
      const diff = val !== defaults.pairingRule;
      if (diff) nonDefaultCount += 1;
      summaryParts.push({
        text: val === 'crossover-v1' ? '固定交叉配對' : val === 'draw-v1' ? '隨機抽籤配對' : '避免同組',
        nonDefault: diff,
      });
    }
  }
  if (visibleFields.byeRule) {
    if (isLegacyPairingLocked(stage, storedStage)) {
      summaryParts.push({ text: '輪空：沿用舊規則', nonDefault: false });
    } else if (pairing.byeRule !== undefined) {
      const val = pairing.byeRule;
      const diff = val !== defaults.byeRule;
      if (diff) nonDefaultCount += 1;
      summaryParts.push({
        text: val === 'fill-best-next' ? '輪空：擇優遞補' : '輪空：隨機抽籤',
        nonDefault: diff,
      });
    }
  }
  if (visibleFields.groupMethod) {
    const val = config.groupMethod ?? 'random';
    const diff = val !== defaults.groupMethod;
    if (diff) nonDefaultCount += 1;
    summaryParts.push({ text: val === 'seed' ? '依種子分組' : '隨機分組', nonDefault: diff });
  }
  if (visibleFields.sameUnit) {
    const val = config.sameUnit ?? 'separate';
    const diff = val !== defaults.sameUnit;
    if (diff) nonDefaultCount += 1;
    summaryParts.push({ text: val === 'allow' ? '同單位可同組' : '同單位盡量分開', nonDefault: diff });
  }
  if (visibleFields.tiebreakRule) {
    const val = stage.existingStageId === null && config.tiebreakRule === undefined
      ? defaultTiebreak
      : format === 'swiss' ? tiebreakRuleOf(config) : config.tiebreakRule ?? LEGACY_TIEBREAK_RULE;
    const order = parseTiebreakOrder(val);
    const diff = val !== (order
      ? order.kind === 'swiss-v3' ? NEW_SWISS_ORDER_RULE : NEW_RR_ORDER_RULE
      : legacyDefaultTiebreak);
    if (diff) nonDefaultCount += 1;
    if (order) {
      const preset = tiebreakPresetOf(order);
      const text = order.kind === 'swiss-v3'
        ? preset === 'wc' ? '世錦賽比序' : '瑞士制比序：自訂'
        : `組內比序：${preset === undefined ? '自訂' : TIEBREAK_PRESETS[preset].name}`;
      summaryParts.push({ text, nonDefault: diff });
    } else if (format === 'swiss') {
      const criteria = tiebreakTraits(val).swissCriteria ?? LEGACY_SWISS_RANK_CRITERIA;
      const { order } = swissRankSummary(criteria);
      summaryParts.push({ text: diff ? `組內比序：${order.join(' → ')}` : '世錦賽比序', nonDefault: diff });
    } else {
      const label = (config.tiebreakRule === undefined ? undefined : renamedTiebreakPresetLabel(val))
        ?? TIEBREAK_RULE_OPTIONS.find((o) => o.value === val)?.label
        ?? '規程制（商率優先）';
      summaryParts.push({ text: `組內比序：${label}`, nonDefault: diff });
    }
  }
  if (visibleFields.crossGroupRule) {
    const val = config.crossGroupRule ?? defaults.crossGroupRule;
    const diff = val !== defaults.crossGroupRule;
    if (diff) nonDefaultCount += 1;
    const label = CROSS_GROUP_RULE_OPTIONS.find((o) => o.value === val)?.label ?? '依成績比較';
    summaryParts.push({ text: `跨組比較：${label}`, nonDefault: diff });
  }
  if (visibleFields.bufferMinutes) {
    const val = config.time.bufferMinutes;
    const diff = val !== defaults.bufferMinutes;
    if (diff) nonDefaultCount += 1;
    summaryParts.push({ text: `場間緩衝 ${val} 分鐘`, nonDefault: diff });
  }
  if (visibleFields.allowDraws) {
    const val = config.allowDraws ?? false;
    const diff = val !== defaults.allowDraws;
    if (diff) nonDefaultCount += 1;
    summaryParts.push({ text: val ? '允許平手' : '不允許平手', nonDefault: diff });
  }

  return { visibleFields, nonDefaultCount, summaryParts, defaults, finalRankingRule };
}

export function buildPlanConfirmSheetFromImpact(
  divisionName: string,
  impact: PlanImpact,
  baselineStages: PlanBaseline['stages'],
): ConfirmSheetSpec & { level: 1 | 2 } {
  const stageNameById = new Map(baselineStages.map((s) => [s.id, s.name || `階段 ${s.order}`]));
  const drawStageNames = impact.clearedDrawStageIds.map((id) => stageNameById.get(id) ?? '已抽籤階段');
  const impacts: string[] = [];
  const spec = {
    title: `修改${divisionName}的賽制`,
    impacts,
    confirmLabel: '清除並修改',
    danger: true,
  };

  if (drawStageNames.length > 0) {
    impacts.push(`會清除目前的抽籤（${drawStageNames.join('、')}）`);
  }
  if (impact.clearedMatchCount > 0) {
    impacts.push(`會清除 ${divisionName} 目前的 ${impact.clearedMatchCount.toLocaleString('zh-TW')} 場賽程`);
    impacts.push('修改後要到「產生賽程」重新產生，公開頁會在發布或刷新後更新。');
    // The plan has its own title and impact summary. Only reuse the acknowledgement.
    const { checkLabel } = buildStageStructureConfirm({
      stageOrder: 1,
      stageName: '',
      affectedStages: '',
      clearMatchCount: impact.clearedMatchCount,
      unaffectedStages: '',
      blockedCount: 0,
    });
    return { ...spec, level: 2, checkLabel };
  }
  if (drawStageNames.length > 0) {
    impacts.push('修改後需要重新抽籤。');
    if (impact.clearedMatchCount === 0) {
      return { ...spec, level: 2, checkLabel: '我了解會清除目前的抽籤結果' };
    }
  }

  return { ...spec, level: 1 };
}

export function deriveFallbackBaseline(params: {
  expectedRevision: number;
  initialStages: readonly StagePlanItem[];
  stageMatchCounts?: Readonly<Record<string, number>>;
  currentDrawStageIds?: readonly string[];
  rosterCount: number;
}): PlanBaseline {
  const stages = params.initialStages.flatMap((stage, idx) =>
    stage.existingStageId === null
      ? []
      : [{
          id: stage.existingStageId,
          order: idx + 1,
          name: stage.name,
          format: stage.config.format,
          config: stage.config,
        }],
  );
  const matchCount = Object.values(params.stageMatchCounts ?? {}).reduce((sum, n) => sum + n, 0);
  const validStageIds = new Set(stages.map((s) => s.id));
  const currentDraws = (params.currentDrawStageIds ?? [])
    .filter((stageId) => validStageIds.has(stageId))
    .map((stageId) => ({ stageId, version: 1 }));
  return {
    revision: params.expectedRevision,
    stages,
    matchCount,
    currentDraws,
    rosterCount: params.rosterCount,
  };
}

export function sameStagePlanAsBaseline(
  draft: StagePlanDraft,
  baseline: PlanBaseline,
): boolean {
  if (draft.stages.length !== baseline.stages.length) return false;
  return draft.stages.every((stage, idx) => {
    const base = baseline.stages[idx];
    if (!base) return false;
    return (
      stage.existingStageId === base.id
      && stage.name.trim() === base.name.trim()
      && stage.config.format === base.format
      && changedConfigKeys(base.config, stage.config).length === 0
    );
  });
}

export interface CrossApplyDivisionOption {
  id: string;
  name: string;
  stageSummary: string;
  hasStages: boolean;
}

export function buildCrossApplyConfirmSpec(params: {
  sourceDivisionName: string;
  targetDivisionName: string;
  targetRosterCount: number;
  preview: CrossApplyPreview;
  baselineStages: PlanBaseline['stages'];
}): ConfirmSheetSpec & { level: 1 } {
  const { sourceDivisionName, targetDivisionName, targetRosterCount, preview, baselineStages } = params;
  const stageNameById = new Map(baselineStages.map((s) => [s.id, s.name || `階段 ${s.order}`]));
  const impacts: string[] = [];

  if (preview.replacedStages.length > 0) {
    const oldLabels = preview.replacedStages
      .map((s) => s.name || FORMAT_LABELS[s.format as StageFormat] || s.format)
      .join(' → ');
    impacts.push(`${preview.replacedStages.length} 個${targetDivisionName}現在的階段會被取代（${oldLabels}）`);
  }

  const newLabels = preview.newStages
    .map((s) => {
      const label = s.name || FORMAT_LABELS[s.format as StageFormat] || s.format;
      const fmt = FORMAT_LABELS[s.format as StageFormat];
      if ((s.format === 'round_robin' || s.format === 'group_double_elim') && s.groupCount !== null) {
        return fmt && !label.includes(fmt) ? `${label}${fmt} ${s.groupCount} 組` : `${label} ${s.groupCount} 組`;
      }
      if ((s.format === 'single_elim' || s.format === 'double_elim') && preview.draft.stages.length >= 2) {
        const idx = preview.newStages.indexOf(s);
        const prevAdv = idx > 0 ? preview.newStages[idx - 1]?.advanceCount : null;
        if (prevAdv !== null && prevAdv !== undefined) return `${label} ${prevAdv} 強`;
      }
      return label;
    })
    .join(' → ');
  impacts.push(`${preview.newStages.length} 個套用後的階段：${newLabels}`);

  const drawStageNames = preview.impact.clearedDrawStageIds.map((id) => stageNameById.get(id) ?? '已抽籤階段');
  if (drawStageNames.length > 0) {
    impacts.push(`會清除目前的抽籤（${drawStageNames.join('、')}）`);
  }
  if (preview.impact.clearedMatchCount > 0) {
    impacts.push(`會清除${targetDivisionName}目前的 ${preview.impact.clearedMatchCount.toLocaleString('zh-TW')} 場賽程`);
    impacts.push('修改後要到「產生賽程」重新產生。');
  } else if (drawStageNames.length > 0) {
    impacts.push('修改後需要重新抽籤。');
  }

  const draftSources = preview.draft.stages.map((s) => ({ name: s.name, config: s.config }));
  if (isGroupQualifyingFinal(draftSources)) {
    impacts.push(`分組數、晉級數會依${targetDivisionName}的 ${targetRosterCount.toLocaleString('zh-TW')} 隊重新計算。`);
  }

  return {
    level: 1,
    title: `把${sourceDivisionName}的賽制套用到${targetDivisionName}`,
    impacts,
    confirmLabel: '套用',
    danger: preview.impact.clearedMatchCount > 0 || drawStageNames.length > 0,
  };
}

export type StageDrawRowStatus = 'drawn' | 'undrawn' | 'not_needed';

export interface StageDrawRowVerdict {
  status: StageDrawRowStatus;
  stale: boolean;
  reason: string;
}

export function deriveStageDrawRowVerdict(params: {
  stage: Pick<StageRecord, 'id' | 'format' | 'config' | 'stageOrder'>;
  stageIndex: number;
  prevStage?: Pick<StageRecord, 'name' | 'format' | 'config'>;
  teamCount?: number;
  hasDraw: boolean;
  hasEntries: boolean;
  hasMatches: boolean;
  hasAssignedMatch?: boolean;
  beforeScheduleSetupDrawState?: StageDrawState;
}): StageDrawRowVerdict {
  const {
    stage,
    stageIndex,
    prevStage,
    teamCount,
    hasDraw,
    hasEntries,
    hasMatches,
    hasAssignedMatch = false,
    beforeScheduleSetupDrawState,
  } = params;

  if (beforeScheduleSetupDrawState !== undefined) {
    if (beforeScheduleSetupDrawState === 'current') {
      return { status: 'drawn', stale: false, reason: '已抽籤' };
    }
    if (beforeScheduleSetupDrawState === 'stale') {
      return { status: 'undrawn', stale: true, reason: STAGE_DRAW_STALE_MESSAGE };
    }
    const grouped = stage.format === 'round_robin' || stage.format === 'group_double_elim';
    const groups = stage.config.groupCount ?? 1;
    if (grouped && groups >= 2) {
      const perGroupText = teamCount !== undefined && teamCount > 0
        ? `，每組約 ${Math.ceil(teamCount / groups)} 隊`
        : '';
      return { status: 'undrawn', stale: false, reason: `尚未抽籤 · ${groups} 組${perGroupText}` };
    }
    const teamText = teamCount !== undefined && teamCount > 0 ? ` · ${teamCount} 隊` : '';
    return { status: 'undrawn', stale: false, reason: `尚未抽籤${teamText}` };
  }

  if (hasDraw || hasEntries || (stageIndex === 0 ? hasMatches : hasAssignedMatch)) {
    return { status: 'drawn', stale: false, reason: '已抽籤' };
  }

  if (stageIndex === 0) {
    if (stage.format === 'round_robin' && !isStageSetupDrawable(stage)) {
      return { status: 'not_needed', stale: false, reason: '不用抽籤：單一循環不需分組抽籤' };
    }
    if (stage.format === 'swiss') {
      return {
        status: 'undrawn',
        stale: false,
        reason: `尚未抽籤 · 瑞士制共 ${stage.config.roundCount ?? 3} 輪，產生賽程時配對第 1 輪`,
      };
    }
    return { status: 'undrawn', stale: false, reason: '尚未抽籤 · 到「產生賽程」時會一併抽籤' };
  }

  const prevLabel = prevStage?.name || `階段 ${stageIndex}`;
  if (stage.format === 'single_elim' || stage.format === 'double_elim') {
    if (stage.config.pairingRule === 'draw-v1') {
      return { status: 'undrawn', stale: false, reason: `尚未抽籤：將依${prevLabel}晉級隊伍隨機抽籤` };
    }
    if (stage.config.pairingRule === 'crossover-v1') {
      return { status: 'not_needed', stale: false, reason: `不用抽籤：依${prevLabel}名次固定交叉配對` };
    }
    return { status: 'not_needed', stale: false, reason: `不用抽籤：依${prevLabel}成績順序編排` };
  }

  if (stage.format === 'round_robin' || stage.format === 'group_double_elim') {
    return {
      status: 'undrawn',
      stale: false,
      reason: `尚未抽籤 · ${(stage.config.groupCount ?? 1)} 組，產生賽程時依設定分組`,
    };
  }

  if (stage.format === 'swiss') {
    return {
      status: 'undrawn',
      stale: false,
      reason: `尚未抽籤 · 瑞士制共 ${stage.config.roundCount ?? 3} 輪`,
    };
  }

  return { status: 'not_needed', stale: false, reason: '不用抽籤' };
}
