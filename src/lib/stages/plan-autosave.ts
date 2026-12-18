/**
 * Organizer v2 S09 A: pure decisions behind Stage Plan autosave.
 *
 * Contract: docs/organizer-setup-impl-plan.md §5h「主協調的決定」and「A.
 * 資料庫與儲存」. Nothing here reads the database or trusts the browser; the
 * Server Actions in `src/app/(app)/t/[id]/stages/plan-actions.ts` feed it a
 * state they re-read themselves.
 *
 * Classification compares the stored (normalized) config with the processed
 * draft key by key. A key that appears or disappears counts as a change, the
 * same way the database graph guard records "present / absent" markers
 * (guard_stage_graph_config_v1), so a non-structural verdict never hides a
 * change the guard would see.
 */

import type { StageConfig } from '@/lib/engine';
import { swissRuleWithV2Scoring } from '@/lib/engine/swiss-ranking';
import { parseTiebreakOrder } from '@/lib/engine/tiebreak-order';

import type { StagePlanDraft, StagePlanItem } from './stage-plan';
import { resolveStageTemplateLayout } from './templates';

/**
 * The contract's only non-structural list (§5h). Every other key, including a
 * key this list has never heard of, is structural.
 */
export const NON_STRUCTURAL_CONFIG_KEYS = [
  'time',
  'pointsToWin',
  'forfeitWinScore',
  'forfeitLoseScore',
  'byeWinScore',
  'byeLoseScore',
  'allowDraws',
  'tiebreakRule',
  'crossGroupRule',
  'finalRankingRule',
] as const;

/** The contract's structural keys, listed for tests; unknown keys join them. */
export const STRUCTURAL_CONFIG_KEYS = [
  'format',
  'groupCount',
  'cycleCount',
  'groupMethod',
  'sameUnit',
  'pairingRule',
  'byeRule',
  'roundCount',
  'advanceCount',
  'groupAdvanceCounts',
  'placementScope',
  'placementRule',
  'tieMode',
  'grandFinal',
] as const;

export type ConfigKeyCategory = 'structural' | 'non_structural';

const NON_STRUCTURAL = new Set<string>(NON_STRUCTURAL_CONFIG_KEYS);

export function configKeyCategory(key: string): ConfigKeyCategory {
  return NON_STRUCTURAL.has(key) ? 'non_structural' : 'structural';
}

/** Order-insensitive JSON for objects; `undefined` members are dropped. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item as Record<string, unknown>)
            .sort()
            .map((key) => [key, (item as Record<string, unknown>)[key]]),
        )
      : item,
  ) ?? 'undefined';
}

/** Keys whose value is not `undefined` (an `undefined` member is an absent key). */
function presentKeys(config: object): string[] {
  return Object.entries(config)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
}

/** Every key whose presence or value differs between the two configs. */
export function changedConfigKeys(current: object, next: object): string[] {
  const keys = new Set([...presentKeys(current), ...presentKeys(next)]);
  const currentRecord = current as Record<string, unknown>;
  const nextRecord = next as Record<string, unknown>;
  return [...keys]
    .filter((key) => {
      const before = currentRecord[key];
      const after = nextRecord[key];
      if ((before === undefined) !== (after === undefined)) return true;
      return canonicalJson(before) !== canonicalJson(after);
    })
    .sort();
}

export interface PlanCurrentStage {
  id: string;
  name: string;
  config: StageConfig;
}

export interface PlanStageChange {
  stageId: string;
  nameChanged: boolean;
  /** Changed keys; all non-structural when the verdict is not structural. */
  changedKeys: string[];
}

export type PlanDiff =
  | { kind: 'none' }
  | { kind: 'non_structural'; onlyNames: boolean; stages: PlanStageChange[] }
  | { kind: 'structural' };

/**
 * Compare the database's stages with the processed draft (names already
 * trimmed, pairing rules already applied). Adding, removing or reordering a
 * stage, or a draft stage that is not the stored stage at that position, is
 * structural.
 */
export function classifyStagePlan(
  current: readonly PlanCurrentStage[],
  draft: readonly Pick<StagePlanItem, 'existingStageId' | 'name' | 'config'>[],
): PlanDiff {
  if (current.length !== draft.length) return { kind: 'structural' };

  const stages: PlanStageChange[] = [];
  for (const [index, stored] of current.entries()) {
    const item = draft[index];
    if (item.existingStageId !== stored.id) return { kind: 'structural' };
    const changedKeys = changedConfigKeys(stored.config, item.config);
    if (changedKeys.some((key) => configKeyCategory(key) === 'structural')) {
      return { kind: 'structural' };
    }
    const nameChanged = item.name !== stored.name;
    if (nameChanged || changedKeys.length > 0) {
      stages.push({ stageId: stored.id, nameChanged, changedKeys });
    }
  }

  if (stages.length === 0) return { kind: 'none' };
  return {
    kind: 'non_structural',
    onlyNames: stages.every((stage) => stage.changedKeys.length === 0),
    stages,
  };
}

/**
 * The config `update_stage_v1` receives on the non-structural path: the stored
 * row as it is, plus the changed non-structural keys from the draft's stored
 * form. A key the draft dropped is removed. Structural keys never move.
 */
export function mergeNonStructuralConfig(
  storedRaw: Readonly<Record<string, unknown>>,
  draftStored: Readonly<Record<string, unknown>>,
  changedKeys: readonly string[],
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...storedRaw };
  for (const key of changedKeys) {
    if (configKeyCategory(key) !== 'non_structural') {
      throw new Error(`structural key ${key} on the non-structural path`);
    }
    if (Object.prototype.hasOwnProperty.call(draftStored, key) && draftStored[key] !== undefined) {
      next[key] = draftStored[key];
    } else {
      delete next[key];
    }
  }
  return next;
}

export interface PlanStateStage {
  id: string;
  order: number;
  name: string;
  format: string;
  config: StageConfig;
}

/** Structurally the contract's `PlanBaseline`. */
export interface PlanDivisionState {
  revision: number;
  stages: readonly PlanStateStage[];
  matchCount: number;
  currentDraws: readonly { stageId: string; version: number }[];
  rosterCount: number;
}

export interface PlanImpactValue {
  revision: number;
  clearedMatchCount: number;
  clearedDrawStageIds: string[];
}

/** What a confirmed clear removes: every match and every current draw of the division. */
export function planImpact(state: PlanDivisionState, revision: number): PlanImpactValue {
  const order = new Map(state.stages.map((stage) => [stage.id, stage.order]));
  const clearedDrawStageIds = [...state.currentDraws]
    .map((draw) => draw.stageId)
    .sort((a, b) =>
      (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER)
      || (a < b ? -1 : a > b ? 1 : 0));
  return { revision, clearedMatchCount: state.matchCount, clearedDrawStageIds };
}

/** All three impact items equal (draw ids compared as sets). */
export function sameImpact(a: PlanImpactValue, b: PlanImpactValue): boolean {
  const ids = (value: PlanImpactValue) => [...value.clearedDrawStageIds].sort();
  return a.revision === b.revision
    && a.clearedMatchCount === b.clearedMatchCount
    && canonicalJson(ids(a)) === canonicalJson(ids(b));
}

/**
 * Baseline check (SR4/SR5): the division's state without the revision —
 * stage ids, order, names, formats, normalized configs, match count, current
 * draw stages and versions, roster count.
 */
export function sameDivisionState(a: PlanDivisionState, b: PlanDivisionState): boolean {
  const shape = (state: PlanDivisionState) => ({
    stages: state.stages.map((stage) => [stage.id, stage.order, stage.name, stage.format, stage.config]),
    matchCount: state.matchCount,
    currentDraws: [...state.currentDraws]
      .map((draw) => [draw.stageId, draw.version] as const)
      .sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] - y[1])),
    rosterCount: state.rosterCount,
  });
  return canonicalJson(shape(a)) === canonicalJson(shape(b));
}

export type ConsistentRead<T> =
  | { ok: true; revision: number; state: T }
  | { ok: false; revision: number };

/**
 * SR15: read the revision before and after the state; when they differ, read
 * everything once more; still different → not consistent.
 */
export async function readConsistently<T>(
  readRevision: () => Promise<number>,
  readState: () => Promise<T>,
): Promise<ConsistentRead<T>> {
  let latest = -1;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const before = await readRevision();
    const state = await readState();
    const after = await readRevision();
    latest = after;
    if (before === after) return { ok: true, revision: after, state };
  }
  return { ok: false, revision: latest };
}

export interface CrossApplySourceStage {
  name: string;
  config: StageConfig;
}

/**
 * D2: the source plan as all-new stages for the target. A two-stage
 * "group qualifying → single elimination" plan is resized for the target's
 * roster with the S08 rule (`resolveStageTemplateLayout`); any other shape is
 * copied for validation. New Swiss orders pass through, and older Swiss
 * rules retain their criteria with V2 scoring.
 */
export function buildCrossApplyDraft(
  source: readonly CrossApplySourceStage[],
  targetDivisionId: string,
  expectedRevision: number,
  targetRosterCount: number,
): StagePlanDraft {
  const copy = (config: StageConfig): StageConfig => {
    const copied = JSON.parse(JSON.stringify(config)) as StageConfig;
    if (copied.format === 'swiss' && parseTiebreakOrder(copied.tiebreakRule)?.kind !== 'swiss-v3') {
      copied.tiebreakRule = swissRuleWithV2Scoring(copied.tiebreakRule);
    }
    return copied;
  };
  const stages: StagePlanItem[] = source.map((stage, index) => ({
    clientKey: `cross-apply-${index + 1}`,
    existingStageId: null,
    name: stage.name,
    config: copy(stage.config),
  }));

  if (isGroupQualifyingFinal(source)) {
    const layout = resolveStageTemplateLayout(targetRosterCount);
    const first = stages[0].config;
    first.groupCount = layout.groupCount;
    first.advanceCount = layout.knockoutSize;
    if (first.groupAdvanceCounts !== undefined) {
      first.groupAdvanceCounts = Array.from({ length: layout.groupCount }, () => layout.advancePerGroup);
    }
  }

  return { divisionId: targetDivisionId, expectedRevision, stages };
}

export function isGroupQualifyingFinal(source: readonly CrossApplySourceStage[]): boolean {
  if (source.length !== 2 || source[1].config.format !== 'single_elim') return false;
  const first = source[0].config;
  return first.format === 'group_double_elim'
    || (first.format === 'round_robin' && (first.groupCount ?? 1) >= 2);
}
