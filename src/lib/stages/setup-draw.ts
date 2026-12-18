/**
 * Draws made on the stage page before any match exists (#16), and the rules
 * that keep them consistent with the database locks of
 * `supabase/migrations/20261006100000_stage_draw_before_schedule.sql`.
 *
 * Pure functions only. The database stays the authority: every rule here either
 * mirrors a lock it enforces (so the UI never offers a write that is bound to
 * fail) or decides whether to clear a draw *before* a write that would otherwise
 * be refused.
 */

import {
  drawBracketOrder,
  drawGroupDoubleElimination,
  drawGroups,
  drawSwissOrder,
  snapshotMatchesInput,
  type DrawRng,
  type DrawSnapshot,
  type StageConfig,
  type StageFormat,
  type Team,
} from '@/lib/engine';

import { graphAffectingStageConfigChanged, toStoredConfig } from './config';
import { renumberAfterDelete, reorderSteps } from './reorder';
import type { StageRecord } from './types';

/** none: no current draw; current: usable by the schedule; stale: roster/config moved on. */
export type StageDrawState = 'none' | 'current' | 'stale';

export const STAGE_DRAW_STALE_MESSAGE = '隊伍名單已變更，請重新抽籤';
export const STAGE_DRAW_CLEAR_NOTICE = '會清除目前的抽籤';
export const STAGE_DRAW_NON_FIRST_ORDER_ERROR =
  '賽事取消後留下了後段階段的抽籤，請改用「套用階段規劃」調整階段順序或刪除階段（會一併清除這些抽籤）。';

/** TS twin of `private.stage_draw_stage_eligible_v1`. */
export function isStageSetupDrawable(stage: Pick<StageRecord, 'format' | 'config' | 'stageOrder'>): boolean {
  if (stage.format === 'swiss') return stage.stageOrder === 1;
  if (stage.format === 'single_elim' || stage.format === 'double_elim' ||
      stage.format === 'group_double_elim') return true;
  return stage.format === 'round_robin' &&
    (stage.config.groupMethod !== undefined || stage.config.sameUnit !== undefined);
}

/** Whether a stored snapshot still describes this stage's opening field and config. */
export function snapshotMatchesStageInput(
  stage: StageRecord,
  draw: DrawSnapshot,
  teams: readonly { id: string }[],
): boolean {
  if (stage.format === 'swiss') {
    return stage.stageOrder === 1 && draw.kind === 'swiss'
      && snapshotMatchesInput(draw, teams.map(({ id }) => ({ id, name: id })), stage.config);
  }

  const inputIds = teams.map((team) => team.id).sort();
  if (draw.inputTeamIds.length !== inputIds.length
    || draw.inputTeamIds.some((teamId, index) => teamId !== inputIds[index])) return false;

  if (stage.format === 'round_robin') {
    return (stage.config.groupMethod !== undefined || stage.config.sameUnit !== undefined)
      && draw.kind === 'groups'
      && draw.groupCount === (stage.config.groupCount ?? 1)
      && draw.method === (stage.config.groupMethod ?? 'random')
      && draw.sameUnit === (stage.config.sameUnit ?? 'separate');
  }

  if (stage.format === 'group_double_elim') {
    return draw.kind === 'group_double_elim'
      && draw.groupCount === stage.config.groupCount
      && draw.method === (stage.config.groupMethod ?? 'random')
      && draw.sameUnit === (stage.config.sameUnit ?? 'separate');
  }

  return (stage.format === 'single_elim' || stage.format === 'double_elim')
    && draw.kind === 'bracket';
}

/** Team count of each drawn group in group order, or `null` for a draw without groups. */
export function drawnGroupSizes(draw: DrawSnapshot | null | undefined): number[] | null {
  if (draw === null || draw === undefined) return null;
  if (draw.kind !== 'groups' && draw.kind !== 'group_double_elim') return null;
  return draw.groups.map((group) => group.length);
}

/** A current draw is "stale" once the roster (or the stage settings) no longer match it. */
export function deriveStageDrawState(
  stage: StageRecord | undefined,
  draw: DrawSnapshot | undefined,
  teams: readonly { id: string }[],
): StageDrawState {
  if (stage === undefined || draw === undefined) return 'none';
  return snapshotMatchesStageInput(stage, draw, teams) ? 'current' : 'stale';
}

/**
 * Draw a stage's snapshot exactly the way the post-schedule redraw does.
 * `null` means the stage has nothing to draw (a round robin without group
 * settings or a format with no draw); engine errors are thrown to the caller.
 */
export function drawStageSnapshot(
  stage: Pick<StageRecord, 'format' | 'config' | 'stageOrder'>,
  entrants: readonly Team[],
  rng: DrawRng,
): DrawSnapshot | null {
  if (!isStageSetupDrawable(stage)) return null;
  if (stage.format === 'swiss') return drawSwissOrder(entrants, rng);
  if (stage.format === 'round_robin') {
    return drawGroups(entrants, {
      method: stage.config.groupMethod ?? 'random',
      sameUnit: stage.config.sameUnit ?? 'separate',
      groupCount: stage.config.groupCount ?? 1,
    }, rng);
  }
  if (stage.format === 'group_double_elim') {
    return drawGroupDoubleElimination(entrants, {
      method: stage.config.groupMethod ?? 'random',
      sameUnit: stage.config.sameUnit ?? 'separate',
      groupCount: stage.config.groupCount ?? 2,
    }, rng);
  }
  return drawBracketOrder(entrants, rng);
}

// ---------------------------------------------------------------------------
// Draw input signature (TS twin of private.stage_draw_input_signature_v1)
// ---------------------------------------------------------------------------

const GROUP_DOUBLE_ELIM_ONLY_KEYS = ['placementScope', 'placementRule', 'tieMode', 'grandFinal'] as const;
const EVERY_FORMAT_KEYS = ['groupCount', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule'] as const;

/**
 * Every config field the draw validators read, with key presence encoded.
 * Both sides go through `toStoredConfig`, the shape the database actually sees.
 */
export function stageDrawInputSignature(format: StageFormat, config: StageConfig): string {
  const stored = toStoredConfig({ ...config, format }) as unknown as Record<string, unknown>;
  const present = (key: string) => (stored[key] !== undefined ? [true, stored[key]] : [false]);
  return JSON.stringify([
    format,
    ...EVERY_FORMAT_KEYS.map(present),
    ...GROUP_DOUBLE_ELIM_ONLY_KEYS.map((key) =>
      format === 'group_double_elim' ? present(key) : null),
  ]);
}

export function stageDrawInputChanged(
  current: Pick<StageRecord, 'format' | 'config'>,
  next: { format: StageFormat; config: StageConfig },
): boolean {
  return stageDrawInputSignature(current.format, current.config) !==
    stageDrawInputSignature(next.format, next.config);
}

// ---------------------------------------------------------------------------
// editStage
// ---------------------------------------------------------------------------

export type EditStageDrawDecision =
  /** No draw is affected; write directly. */
  | { kind: 'proceed' }
  /** The database would raise stage_graph_locked; refuse without touching anything. */
  | { kind: 'locked' }
  /** Relaxed case: stage 1's draw inputs change before any match exists. */
  | { kind: 'clear_first'; stageId: string };

/**
 * Decide how a single-stage edit interacts with draws, mirroring
 * `private.guard_stage_graph_config_v1`:
 *   - structure change + matches on this/next stage, or a draw on the next
 *     stage: locked (the edit has to go through change_stage_structure);
 *   - draw input change + own current draw: only the first stage of a
 *     match-free division may clear-and-write, anything else is locked.
 */
export function decideEditStageDraw(input: {
  /** The division's stages in order. */
  stages: readonly StageRecord[];
  index: number;
  next: StageConfig;
  /** Stage ids of the division that own at least one match. */
  matchStageIds: ReadonlySet<string>;
  /** Stage ids of the division that own a current draw. */
  drawnStageIds: ReadonlySet<string>;
}): EditStageDrawDecision {
  const { stages, index, next, matchStageIds, drawnStageIds } = input;
  const current = stages[index];
  const successor = stages[index + 1];
  const structureChanged = graphAffectingStageConfigChanged(current.config, next);

  const matchLocked = matchStageIds.has(current.id) ||
    (successor !== undefined && matchStageIds.has(successor.id));
  const successorDrawn = successor !== undefined && drawnStageIds.has(successor.id);
  if (structureChanged && (matchLocked || successorDrawn)) return { kind: 'locked' };

  if (drawnStageIds.has(current.id) && stageDrawInputChanged(current, { format: next.format, config: next })) {
    if (index === 0 && matchStageIds.size === 0) return { kind: 'clear_first', stageId: current.id };
    return { kind: 'locked' };
  }
  return { kind: 'proceed' };
}

/**
 * Whether the stage-page edit form may offer a plain (non-structure) edit.
 * Only the "stage 1 has a draw, no matches" case is released; a draw on the
 * next stage or on a non-first stage still routes through change_stage_structure.
 */
export function stageGraphLocked(input: {
  index: number;
  stageHasMatches: boolean;
  successorHasMatches: boolean;
  stageDrawn: boolean;
  successorDrawn: boolean;
  divisionHasMatches: boolean;
}): boolean {
  return input.stageHasMatches
    || input.successorHasMatches
    || input.successorDrawn
    || (input.stageDrawn && (input.index !== 0 || input.divisionHasMatches));
}

// ---------------------------------------------------------------------------
// moveStage / deleteStage
// ---------------------------------------------------------------------------

export type StageOrderOperation =
  | { kind: 'move'; stageId: string; direction: 'up' | 'down' }
  | { kind: 'delete'; stageId: string };

export type StageOrderDrawPlan =
  | { ok: true; clearStageId: string | null }
  | { ok: false; error: string };

/**
 * Which draw has to be cleared before a move or delete. The deferred database
 * trigger only sees each request's final state, and these operations commit in
 * several requests, so a first-stage draw that would leave order 1 (or its
 * stage) must be cleared first. Draws left on later stages (after a cancelled
 * tournament) cannot be cleared by a reorder; those go through the plan editor.
 */
export function planStageOrderDrawClear(input: {
  stages: readonly StageRecord[];
  divisionId: string;
  divisionHasMatches: boolean;
  drawnStageIds: ReadonlySet<string>;
  operation: StageOrderOperation;
}): StageOrderDrawPlan {
  const { operation } = input;
  const divisionStages = input.stages
    .filter((stage) => stage.divisionId === input.divisionId)
    .sort((a, b) => a.stageOrder - b.stageOrder);
  const first = divisionStages[0];
  const drawn = divisionStages.filter((stage) => input.drawnStageIds.has(stage.id));
  const none: StageOrderDrawPlan = { ok: true, clearStageId: null };
  if (input.divisionHasMatches || first === undefined || drawn.length === 0) return none;

  let touchedIds: string[];
  if (operation.kind === 'move') {
    const steps = reorderSteps(divisionStages, operation.stageId, operation.direction);
    if (steps === null) return none;
    touchedIds = steps.map((step) => step.id);
  } else {
    if (!divisionStages.some((stage) => stage.id === operation.stageId)) return none;
    touchedIds = [
      operation.stageId,
      ...renumberAfterDelete(divisionStages, operation.stageId).map((step) => step.id),
    ];
  }

  const orderChanges = operation.kind === 'move' || touchedIds.length > 1;
  const laterDrawn = drawn.filter((stage) => stage.id !== first.id);
  const deletedLaterDraw = operation.kind === 'delete' &&
    laterDrawn.some((stage) => stage.id === operation.stageId);
  const otherLaterDraw = laterDrawn.some((stage) =>
    operation.kind !== 'delete' || stage.id !== operation.stageId);
  if (deletedLaterDraw || (orderChanges && otherLaterDraw)) {
    return { ok: false, error: STAGE_DRAW_NON_FIRST_ORDER_ERROR };
  }

  const firstDrawn = drawn.some((stage) => stage.id === first.id);
  return { ok: true, clearStageId: firstDrawn && touchedIds.includes(first.id) ? first.id : null };
}

// ---------------------------------------------------------------------------
// Plan editor
// ---------------------------------------------------------------------------

/**
 * Whether applying the plan draft would clear a stored draw
 * (`replace_division_stage_plan_v1` clears moved, deleted, re-signed and
 * non-first draws). Used only for the confirmation text.
 */
export function planApplyClearsDraw(
  stored: readonly { existingStageId: string | null; config: StageConfig }[],
  draft: readonly { existingStageId: string | null; config: StageConfig }[],
  drawnStageIds: readonly string[],
): boolean {
  return drawnStageIds.some((stageId) => {
    const storedIndex = stored.findIndex((item) => item.existingStageId === stageId);
    if (storedIndex < 0) return false;
    if (storedIndex > 0) return true;
    const draftIndex = draft.findIndex((item) => item.existingStageId === stageId);
    if (draftIndex !== storedIndex) return true;
    const before = stored[storedIndex].config;
    const after = draft[draftIndex].config;
    return stageDrawInputSignature(before.format, before) !== stageDrawInputSignature(after.format, after);
  });
}
