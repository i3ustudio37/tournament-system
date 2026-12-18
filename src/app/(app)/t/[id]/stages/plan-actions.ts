'use server';

/**
 * Organizer v2 S09 A: Stage Plan autosave and cross-division apply.
 *
 * Contract: docs/organizer-setup-impl-plan.md §5h「A. 資料庫與儲存」(types and
 * rules) with the security dispositions SR4-SR9, SR14-SR22. B and C call
 * these three actions and do not change this file.
 *
 * A Server Action is a public endpoint: every input is untrusted. Each call
 * re-derives owner, tournament and division from trusted rows, re-reads the
 * division's state itself (never the browser's verdict), and only then decides
 * whether and how to write.
 */

import { parseDivisionId } from '@/lib/divisions/routing';
import { STAGE_NAME_MAX_LENGTH, toStoredConfig, withNewSwissRanking } from '@/lib/stages/config';
import {
  buildCrossApplyDraft,
  classifyStagePlan,
  mergeNonStructuralConfig,
  planImpact,
  sameDivisionState,
  sameImpact,
  type PlanDiff,
} from '@/lib/stages/plan-autosave';
import {
  clearAndReplaceStagePlan,
  readPlanRevision,
  readSourceDivisionStages,
  replaceStagePlan,
  updateStageRaw,
  type PlanDivisionSnapshot,
  type PlanWriteFailed,
} from '@/lib/stages/plan-autosave-repository';
import { parsePlanBaseline, type PlanBaseline } from '@/lib/stages/plan-baseline';
import {
  readSnapshot,
  reloadedBaseline,
  revalidateDivisionStages,
  toBaseline,
  type Snapshot,
} from '@/lib/stages/plan-baseline-server';
import { applyPlanPairingRules } from '@/lib/stages/plan-pairing-rules';
import {
  buildStagePlanPreview,
  findLegacyTwoTeamDoubleEliminationStageIds,
  parseStagePlanDraft,
  type StagePlanDraft,
} from '@/lib/stages/stage-plan';
import type { Json } from '@/lib/supabase/database.types';
import { requireUser } from '@/lib/supabase/auth';
import { getTournamentDetail, listDivisionTargets } from '@/lib/teams/repository';
import { parseTournamentId } from '@/lib/tournaments/validate';

// ---------------------------------------------------------------------------
// Contract types (§5h, verbatim)
// ---------------------------------------------------------------------------

export type PlanImpact = { revision: number; clearedMatchCount: number; clearedDrawStageIds: string[] };
export type PlanLockReason = 'published' | 'event_started';
export type SaveStagePlanResult =
  | { status: 'saved'; baseline: PlanBaseline; clearedMatchCount: number; clearedDrawStageIds: string[] }
  | { status: 'unchanged'; revision: number }
  | { status: 'needs_confirmation'; impact: PlanImpact }
  | { status: 'conflict'; revision: number }                       // 提示載入最新內容
  | { status: 'partial'; baseline: PlanBaseline; failedStageId: string } // 逐階段更新中途失敗
  | { status: 'invalid'; issueCount: number }                      // 驗證不過，未寫入
  | { status: 'locked'; reason: PlanLockReason }
  | { status: 'error'; code: 'not_found' | 'unavailable' | 'has_scores' };

export type CrossApplyPreview = {
  impact: PlanImpact;
  replacedStages: { name: string; format: string }[];
  newStages: { name: string; format: string; groupCount: number | null; advanceCount: number | null }[];
  draft: StagePlanDraft;         // 重算後、existingStageId 全為 null
};

export type PreviewStagePlanFromDivisionResult =
  | { status: 'preview'; preview: CrossApplyPreview }
  | { status: 'conflict'; revision: number } | { status: 'invalid'; issueCount: number }
  | { status: 'locked'; reason: PlanLockReason } | { status: 'error'; code: 'not_found' | 'unavailable' };

// ---------------------------------------------------------------------------
// Input parsing (all of it untrusted)
// ---------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CONFIRM_DRAWS = 64;

const NOT_FOUND = { status: 'error', code: 'not_found' } as const;
const UNAVAILABLE = { status: 'error', code: 'unavailable' } as const;
const INVALID_REQUEST = { status: 'invalid', issueCount: 1 } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** `undefined` → no confirmation; `null` → malformed. */
function parseConfirm(raw: unknown): PlanImpact | undefined | null {
  if (raw === undefined) return undefined;
  if (
    !isRecord(raw) || !isCount(raw.revision) || !isCount(raw.clearedMatchCount)
    || !Array.isArray(raw.clearedDrawStageIds) || raw.clearedDrawStageIds.length > MAX_CONFIRM_DRAWS
    || !raw.clearedDrawStageIds.every((id) => typeof id === 'string' && UUID.test(id))
  ) return null;
  return {
    revision: raw.revision,
    clearedMatchCount: raw.clearedMatchCount,
    clearedDrawStageIds: [...(raw.clearedDrawStageIds as string[])],
  };
}

/** The same parser `applyStagePlan` uses; names trimmed (the database trims too). */
function parseDraft(raw: unknown, divisionId: string): StagePlanDraft | null {
  let text: string | undefined;
  try {
    text = JSON.stringify(raw);
  } catch {
    return null;
  }
  const parsed = parseStagePlanDraft(text);
  if (!parsed.ok || parsed.value.divisionId.toLowerCase() !== divisionId.toLowerCase()) return null;
  return {
    ...parsed.value,
    divisionId,
    stages: parsed.value.stages.map((stage) => ({
      ...stage,
      name: stage.name.trim(),
      config: stage.existingStageId === null ? withNewSwissRanking(stage.config) : stage.config,
    })),
  };
}

// ---------------------------------------------------------------------------
// Authorisation
// ---------------------------------------------------------------------------

type Authorised = { ok: true; tournamentId: string; divisionId: string; sourceDivisionId: string | null };

async function authorise(
  rawTournamentId: unknown,
  rawDivisionId: unknown,
  rawSourceDivisionId?: unknown,
): Promise<Authorised | { ok: false; result: typeof NOT_FOUND | typeof UNAVAILABLE }> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(rawTournamentId);
  const divisionId = parseDivisionId(rawDivisionId);
  if (tournamentId === null || divisionId === null) return { ok: false, result: NOT_FOUND };
  const wantsSource = rawSourceDivisionId !== undefined;
  const sourceId = wantsSource ? parseDivisionId(rawSourceDivisionId) : null;
  if (wantsSource && sourceId === null) return { ok: false, result: NOT_FOUND };

  try {
    const detail = await getTournamentDetail(tournamentId, user.id);
    if (detail === null) return { ok: false, result: NOT_FOUND };
    const divisions = await listDivisionTargets(detail.id);
    const division = divisions.find((entry) => entry.id === divisionId);
    if (division === undefined) return { ok: false, result: NOT_FOUND };
    let sourceDivisionId: string | null = null;
    if (wantsSource) {
      // SR9: the source is a division of this same tournament and not the target.
      const source = divisions.find((entry) => entry.id === sourceId);
      if (source === undefined || source.id === division.id) return { ok: false, result: NOT_FOUND };
      sourceDivisionId = source.id;
    }
    return { ok: true, tournamentId: detail.id, divisionId: division.id, sourceDivisionId };
  } catch {
    return { ok: false, result: UNAVAILABLE };
  }
}

// ---------------------------------------------------------------------------
// Consistent state and the baseline check
// ---------------------------------------------------------------------------

/**
 * SR4/SR5/SR8/SR22 (after authorisation): the effective revision, or a
 * conflict. A moved revision is accepted only when this division is exactly
 * what the browser based its draft on.
 */
function baselineCheck(
  snapshot: Snapshot,
  baseline: PlanBaseline,
  confirm: PlanImpact | undefined,
): { ok: true; revision: number } | { ok: false; result: SaveStagePlanResult } {
  const conflict = { ok: false as const, result: { status: 'conflict' as const, revision: snapshot.revision } };
  if (snapshot.revision !== baseline.revision && !sameDivisionState(toBaseline(snapshot), baseline)) {
    return conflict;
  }
  if (confirm !== undefined && confirm.revision !== snapshot.revision) return conflict;
  return { ok: true, revision: snapshot.revision };
}

function lockReason(state: PlanDivisionSnapshot): PlanLockReason | null {
  if (state.published) return 'published';
  if (state.startedCount > 0) return 'event_started';
  return null;
}

function hasSchedule(state: PlanDivisionSnapshot): boolean {
  return state.matchCount > 0 || state.currentDraws.length > 0;
}

function impactOf(snapshot: Snapshot, revision: number): PlanImpact {
  return planImpact(toBaseline(snapshot), revision);
}

function validationIssues(draft: StagePlanDraft, state: PlanDivisionSnapshot): number {
  const storedPlan = state.stages.map((stage) => ({
    clientKey: stage.id, existingStageId: stage.id, name: stage.name, config: stage.config,
  }));
  const preview = buildStagePlanPreview(draft, state.rosterCount, {
    legacyTwoTeamDoubleEliminationStageIds:
      findLegacyTwoTeamDoubleEliminationStageIds(storedPlan, state.rosterCount),
  });
  return preview.valid ? 0 : Math.max(1, preview.errors.length);
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

type Plan =
  | { kind: 'done'; result: SaveStagePlanResult }
  | { kind: 'replace'; draft: StagePlanDraft; rejectClearedDraws: boolean }
  | { kind: 'clear_replace'; draft: StagePlanDraft; impact: PlanImpact }
  | { kind: 'stage_updates'; updates: StageUpdate[] };

type StageUpdate = { stageId: string; name: string; format: string; config: Json };

/** The decision a stale retry must reproduce exactly before it writes again. */
function decisionKey(plan: Plan): string {
  switch (plan.kind) {
    case 'done':
      return JSON.stringify(['done', plan.result.status]);
    case 'replace':
      return JSON.stringify(['replace', plan.draft.stages]);
    case 'clear_replace':
      return JSON.stringify(['clear_replace', plan.draft.stages,
        plan.impact.clearedMatchCount, [...plan.impact.clearedDrawStageIds].sort()]);
    case 'stage_updates':
      return JSON.stringify(['stage_updates', plan.updates]);
  }
}

type Outcome =
  | { kind: 'result'; result: SaveStagePlanResult }
  | { kind: 'written'; clearedMatchCount: number; clearedDrawStageIds: string[] }
  | { kind: 'partial'; failedStageId: string }
  | { kind: 'failed'; failure: PlanWriteFailed };

async function executePlan(
  tournamentId: string,
  divisionId: string,
  revision: number,
  plan: Exclude<Plan, { kind: 'done' }>,
): Promise<Outcome> {
  if (plan.kind === 'replace') {
    const written = await replaceStagePlan(tournamentId, divisionId, revision, plan.draft);
    if (!written.ok) return { kind: 'failed', failure: written };
    if (plan.rejectClearedDraws && written.clearedDrawStageIds !== undefined) {
      console.error('[stage-plan-autosave] non-structural replace cleared draws');
      return { kind: 'result', result: UNAVAILABLE };
    }
    return { kind: 'written', clearedMatchCount: 0, clearedDrawStageIds: written.clearedDrawStageIds ?? [] };
  }
  if (plan.kind === 'clear_replace') {
    const written = await clearAndReplaceStagePlan(tournamentId, divisionId, revision, plan.draft);
    if (!written.ok) return { kind: 'failed', failure: written };
    return {
      kind: 'written',
      clearedMatchCount: written.clearedMatchCount,
      clearedDrawStageIds: written.clearedDrawStageIds,
    };
  }
  // SR6: in stage order, chained by the returned revision; stop at the first failure.
  let current = revision;
  for (const [index, update] of plan.updates.entries()) {
    const written = await updateStageRaw(
      tournamentId, divisionId, update.stageId, current, update.name, update.format, update.config,
    );
    if (!written.ok) {
      return index === 0 ? { kind: 'failed', failure: written } : { kind: 'partial', failedStageId: update.stageId };
    }
    current = written.revision;
  }
  return { kind: 'written', clearedMatchCount: 0, clearedDrawStageIds: [] };
}

function failureResult(failure: PlanWriteFailed, latestRevision: number): SaveStagePlanResult {
  switch (failure.failure) {
    case 'not_found':
      return NOT_FOUND;
    case 'published':
      return { status: 'locked', reason: 'published' };
    case 'event_started':
      return { status: 'locked', reason: 'event_started' };
    case 'invalid':
      return INVALID_REQUEST;
    case 'stale':
      return { status: 'conflict', revision: latestRevision };
    case 'has_scores':
      return { status: 'error', code: 'has_scores' };
    case 'graph_locked':
      console.error('[stage-plan-autosave] write refused after retry:', failure.code);
      return UNAVAILABLE;
    case 'unavailable':
      console.error('[stage-plan-autosave] write failed:', failure.code);
      return UNAVAILABLE;
  }
}

async function latestRevisionOr(tournamentId: string, fallback: number): Promise<number> {
  try {
    return await readPlanRevision(tournamentId);
  } catch {
    return fallback;
  }
}

/**
 * Snapshot → baseline check → decide → write, with at most one re-run from the
 * baseline check: after a stale write when no confirmation was given (only if
 * the decision repeats exactly), or after a 55000 graph guard refusal.
 */
async function runWithRetry(
  tournamentId: string,
  divisionId: string,
  baseline: PlanBaseline,
  confirm: PlanImpact | undefined,
  decide: (snapshot: Snapshot, revision: number) => Plan,
  prepare?: (snapshot: Snapshot, revision: number) => Promise<void>,
): Promise<SaveStagePlanResult> {
  let previousKey: string | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const read = await readSnapshot(tournamentId, divisionId);
    if (!read.ok) return read.result;
    const checked = baselineCheck(read.snapshot, baseline, confirm);
    if (!checked.ok) return checked.result;

    if (prepare !== undefined) await prepare(read.snapshot, checked.revision);
    const plan = decide(read.snapshot, checked.revision);
    const key = decisionKey(plan);
    if (previousKey !== null && key !== previousKey) {
      return { status: 'conflict', revision: checked.revision };
    }
    if (plan.kind === 'done') return plan.result;

    const outcome = await executePlan(tournamentId, divisionId, checked.revision, plan);
    if (outcome.kind === 'result') return outcome.result;

    if (outcome.kind === 'written' || outcome.kind === 'partial') {
      revalidateDivisionStages(tournamentId, divisionId);
      const fresh = await reloadedBaseline(tournamentId, divisionId);
      if (fresh === null) return UNAVAILABLE;
      return outcome.kind === 'partial'
        ? { status: 'partial', baseline: fresh, failedStageId: outcome.failedStageId }
        : {
            status: 'saved',
            baseline: fresh,
            clearedMatchCount: outcome.clearedMatchCount,
            clearedDrawStageIds: outcome.clearedDrawStageIds,
          };
    }

    const { failure } = outcome;
    const retryable = attempt === 0 && (
      failure.failure === 'graph_locked' || (failure.failure === 'stale' && confirm === undefined)
    );
    if (!retryable) {
      return failureResult(failure, await latestRevisionOr(tournamentId, checked.revision));
    }
    previousKey = key;
  }
  return UNAVAILABLE;
}

// ---------------------------------------------------------------------------
// saveStagePlan
// ---------------------------------------------------------------------------

function decideSave(
  draftInput: StagePlanDraft,
  confirm: PlanImpact | undefined,
): (snapshot: Snapshot, revision: number) => Plan {
  return (snapshot, revision) => {
    const { state } = snapshot;
    const locked = lockReason(state);
    if (locked !== null) {
      const diff = classifyStagePlan(state.stages, draftInput.stages);
      if (diff.kind === 'none') return { kind: 'done', result: { status: 'unchanged', revision } };
      if (diff.kind !== 'non_structural' || !diff.onlyNames) {
        return { kind: 'done', result: { status: 'locked', reason: locked } };
      }
      const invalidNames = draftInput.stages.filter(({ name }) => name.length === 0 || name.length > STAGE_NAME_MAX_LENGTH);
      if (invalidNames.length > 0) return { kind: 'done', result: { status: 'invalid', issueCount: invalidNames.length } };
      // SR17: names only; format and config exactly as read from the database.
      return {
        kind: 'stage_updates',
        updates: diff.stages.map((change) => {
          const stored = state.stages.find((stage) => stage.id === change.stageId)!;
          const item = draftInput.stages.find((stage) => stage.existingStageId === change.stageId)!;
          return { stageId: stored.id, name: item.name, format: stored.format, config: stored.rawConfig };
        }),
      };
    }

    // SR16: unlocked writes still use the normalized pairing rules.
    const draft = applyPlanPairingRules({ ...draftInput, expectedRevision: revision }, state.stages, state.rosterCount);
    const diff: PlanDiff = classifyStagePlan(state.stages, draft.stages);
    if (diff.kind === 'none') return { kind: 'done', result: { status: 'unchanged', revision } };

    const issues = validationIssues(draft, state);
    if (issues > 0) return { kind: 'done', result: { status: 'invalid', issueCount: issues } };

    if (diff.kind === 'non_structural') {
      if (!hasSchedule(state)) return { kind: 'replace', draft, rejectClearedDraws: true };
      const updates: StageUpdate[] = [];
      for (const change of diff.stages) {
        const stored = state.stages.find((stage) => stage.id === change.stageId)!;
        const item = draft.stages.find((stage) => stage.existingStageId === change.stageId)!;
        if (typeof stored.rawConfig !== 'object' || stored.rawConfig === null || Array.isArray(stored.rawConfig)) {
          return { kind: 'done', result: UNAVAILABLE };
        }
        const merged = mergeNonStructuralConfig(
          stored.rawConfig as Record<string, unknown>,
          toStoredConfig(item.config) as Record<string, unknown>,
          change.changedKeys,
        );
        updates.push({ stageId: stored.id, name: item.name, format: stored.format, config: merged as Json });
      }
      return { kind: 'stage_updates', updates };
    }

    // Structural.
    if (!hasSchedule(state)) return { kind: 'replace', draft, rejectClearedDraws: false };
    const impact = impactOf(snapshot, revision);
    if (confirm === undefined || !sameImpact(confirm, impact)) {
      return { kind: 'done', result: { status: 'needs_confirmation', impact } };
    }
    return { kind: 'clear_replace', draft, impact };
  };
}

export async function saveStagePlan(input: {
  tournamentId: string; divisionId: string; draft: StagePlanDraft;
  baseline: PlanBaseline; confirm?: PlanImpact;
}): Promise<SaveStagePlanResult> {
  const record: Record<string, unknown> = isRecord(input) ? input : {};
  const auth = await authorise(record.tournamentId, record.divisionId);
  if (!auth.ok) return auth.result;

  const baseline = parsePlanBaseline(record.baseline);
  const confirm = parseConfirm(record.confirm);
  const draft = parseDraft(record.draft, auth.divisionId);
  if (baseline === null || confirm === null || draft === null) return INVALID_REQUEST;

  try {
    return await runWithRetry(auth.tournamentId, auth.divisionId, baseline, confirm, decideSave(draft, confirm));
  } catch (error) {
    console.error('[stage-plan-autosave] save failed:', error instanceof Error ? error.message : 'unknown');
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// Cross-division apply (D2)
// ---------------------------------------------------------------------------

async function crossApplyDraft(
  tournamentId: string,
  divisionId: string,
  sourceDivisionId: string,
  state: PlanDivisionSnapshot,
  revision: number,
): Promise<StagePlanDraft | null> {
  const source = await readSourceDivisionStages(tournamentId, sourceDivisionId);
  if (source.length === 0) return null;
  const built = buildCrossApplyDraft(source, divisionId, revision, state.rosterCount);
  // New-stage defaults and the closed config shape, exactly as for a browser draft.
  const parsed = parseStagePlanDraft(JSON.stringify(built));
  if (!parsed.ok || parsed.value.stages.some((stage) => stage.existingStageId !== null)) return null;
  return { ...parsed.value, divisionId };
}

function crossApplyPreview(
  snapshot: Snapshot,
  revision: number,
  draft: StagePlanDraft,
): CrossApplyPreview {
  return {
    impact: impactOf(snapshot, revision),
    replacedStages: snapshot.state.stages.map((stage) => ({ name: stage.name, format: stage.format })),
    newStages: draft.stages.map((stage) => ({
      name: stage.name,
      format: stage.config.format,
      groupCount: stage.config.format === 'round_robin' || stage.config.format === 'group_double_elim'
        ? (stage.config.groupCount ?? null)
        : null,
      advanceCount: stage.config.advanceCount ?? null,
    })),
    draft,
  };
}

export async function previewStagePlanFromDivision(input: {
  tournamentId: string; divisionId: string; sourceDivisionId: string; baseline: PlanBaseline;
}): Promise<PreviewStagePlanFromDivisionResult> {
  const record: Record<string, unknown> = isRecord(input) ? input : {};
  const auth = await authorise(record.tournamentId, record.divisionId, record.sourceDivisionId ?? null);
  if (!auth.ok) return auth.result;
  const baseline = parsePlanBaseline(record.baseline);
  if (baseline === null) return INVALID_REQUEST;

  try {
    const read = await readSnapshot(auth.tournamentId, auth.divisionId);
    if (!read.ok) return read.result as PreviewStagePlanFromDivisionResult;
    const checked = baselineCheck(read.snapshot, baseline, undefined);
    if (!checked.ok) return checked.result as PreviewStagePlanFromDivisionResult;
    const locked = lockReason(read.snapshot.state);
    if (locked !== null) return { status: 'locked', reason: locked };

    const draft = await crossApplyDraft(
      auth.tournamentId, auth.divisionId, auth.sourceDivisionId!, read.snapshot.state, checked.revision,
    );
    if (draft === null) return INVALID_REQUEST;
    // Validation problems (e.g. a placement range above the target's roster)
    // are left to the editor's existing validation; apply refuses them.
    return { status: 'preview', preview: crossApplyPreview(read.snapshot, checked.revision, draft) };
  } catch (error) {
    console.error('[stage-plan-autosave] preview failed:', error instanceof Error ? error.message : 'unknown');
    return UNAVAILABLE;
  }
}

export async function applyStagePlanFromDivision(input: {
  tournamentId: string; divisionId: string; sourceDivisionId: string;
  baseline: PlanBaseline; confirm?: PlanImpact;
}): Promise<SaveStagePlanResult> {
  const record: Record<string, unknown> = isRecord(input) ? input : {};
  const auth = await authorise(record.tournamentId, record.divisionId, record.sourceDivisionId ?? null);
  if (!auth.ok) return auth.result;
  const baseline = parsePlanBaseline(record.baseline);
  const confirm = parseConfirm(record.confirm);
  if (baseline === null || confirm === null) return INVALID_REQUEST;

  try {
    // The source plan is re-read on every attempt, after the baseline check.
    let sourceDraft: StagePlanDraft | null = null;
    return await runWithRetry(auth.tournamentId, auth.divisionId, baseline, confirm, (snapshot, revision) => {
      const { state } = snapshot;
      const locked = lockReason(state);
      if (locked !== null) return { kind: 'done', result: { status: 'locked', reason: locked } };
      if (sourceDraft === null) return { kind: 'done', result: INVALID_REQUEST };
      const draft = { ...sourceDraft, expectedRevision: revision };
      const issues = validationIssues(draft, state);
      if (issues > 0) return { kind: 'done', result: { status: 'invalid', issueCount: issues } };

      const emptyTarget = state.stages.length === 0 && !hasSchedule(state);
      if (emptyTarget) return { kind: 'replace', draft, rejectClearedDraws: false };
      const impact = impactOf(snapshot, revision);
      if (confirm === undefined || !sameImpact(confirm, impact)) {
        return { kind: 'done', result: { status: 'needs_confirmation', impact } };
      }
      return hasSchedule(state)
        ? { kind: 'clear_replace', draft, impact }
        : { kind: 'replace', draft, rejectClearedDraws: false };
    }, async (snapshot, revision) => {
      sourceDraft = await crossApplyDraft(
        auth.tournamentId, auth.divisionId, auth.sourceDivisionId!, snapshot.state, revision,
      );
    });
  } catch (error) {
    console.error('[stage-plan-autosave] apply failed:', error instanceof Error ? error.message : 'unknown');
    return UNAVAILABLE;
  }
}
