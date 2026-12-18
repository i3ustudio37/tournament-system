/**
 * Organizer v2 S09 A: reads and writes behind Stage Plan autosave.
 *
 * Contract: docs/organizer-setup-impl-plan.md §5h「A. 資料庫與儲存」. Server only.
 * Every read is scoped by `tournament_id` (and `division_id` where it applies)
 * on top of RLS; every write goes through a SECURITY DEFINER RPC that repeats
 * the owner check. Responses are parsed against closed shapes: anything
 * unexpected is `unavailable`, never success.
 */

import 'server-only';

import type { StageConfig } from '@/lib/engine';
import { createClient } from '@/lib/supabase/server';
import type { Json } from '@/lib/supabase/database.types';

import { readStageConfig } from './config';
import {
  buildStagePlanWritePayload,
  listStagesForDivision,
  readScheduleRevision,
} from './repository';
import type { StagePlanDraft } from './stage-plan';

export type PlanWriteFailure =
  | 'not_found'
  | 'published'
  | 'event_started'
  | 'invalid'
  | 'stale'
  | 'has_scores'
  | 'graph_locked'
  | 'unavailable';

export type PlanWriteFailed = { ok: false; failure: PlanWriteFailure; code: string };

export type ClearAndReplaceResult =
  | { ok: true; revision: number; stageCount: number; clearedMatchCount: number; clearedDrawStageIds: string[] }
  | PlanWriteFailed;

export type ReplacePlanResult =
  | { ok: true; revision: number; stageCount: number; clearedDrawStageIds?: string[] }
  | PlanWriteFailed;

export type UpdateStageResult = { ok: true; revision: number } | PlanWriteFailed;

export interface PlanSnapshotStage {
  id: string;
  order: number;
  name: string;
  format: StageConfig['format'];
  /** `stages.config` exactly as stored (SR17: the name-only path sends this back). */
  rawConfig: Json;
  /** `readStageConfig(rawConfig, format)`, the shape the editor works on. */
  config: StageConfig;
}

export interface PlanDivisionSnapshot {
  published: boolean;
  /** Event-wide: playing, done or scored matches (same rule as RPC step 7). */
  startedCount: number;
  stages: PlanSnapshotStage[];
  matchCount: number;
  currentDraws: { stageId: string; version: number }[];
  rosterCount: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isCanonicalUuidList(value: unknown): value is string[] {
  return Array.isArray(value)
    && value.every((item) => typeof item === 'string' && UUID.test(item))
    && new Set(value).size === value.length;
}

function fail(failure: PlanWriteFailure, code: string): PlanWriteFailed {
  return { ok: false, failure, code };
}

/** PostgREST errors (SR18: 55000 is split by message). */
export function planFailureFromDatabaseError(
  error: { code?: string; message?: string },
): PlanWriteFailed {
  const code = error.code ?? 'unknown';
  if (code === '55000') {
    if (error.message === 'stage_has_scores') return fail('has_scores', error.message);
    return error.message === 'tournament_published'
      ? fail('published', 'tournament_published')
      : fail('graph_locked', `55000:${error.message ?? ''}`);
  }
  if (code === '22023') return fail('invalid', '22023');
  if (code === '40001') return fail('stale', '40001');
  return fail('unavailable', code);
}

/** `clear_and_replace_division_stage_plan_v1` (migration 20261129090000). */
export function readClearAndReplaceResponse(
  raw: unknown,
  expectedRevision: number,
  expectedStageCount: number,
): ClearAndReplaceResult {
  if (!isRecord(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean') {
    return fail('unavailable', 'malformed');
  }
  if (raw.ok) {
    if (
      !hasExactKeys(raw, [
        'version', 'ok', 'code', 'revision', 'stage_count', 'clearedMatchCount', 'clearedDrawStageIds',
      ])
      || raw.code !== 'applied'
      || raw.revision !== expectedRevision + 1
      || raw.stage_count !== expectedStageCount
      || !isCount(raw.clearedMatchCount)
      || !isCanonicalUuidList(raw.clearedDrawStageIds)
    ) return fail('unavailable', 'malformed');
    return {
      ok: true,
      revision: raw.revision as number,
      stageCount: raw.stage_count as number,
      clearedMatchCount: raw.clearedMatchCount,
      clearedDrawStageIds: [...raw.clearedDrawStageIds],
    };
  }
  const code = typeof raw.code === 'string' ? raw.code : 'malformed';
  if (code === 'event_started') {
    return hasExactKeys(raw, ['version', 'ok', 'code', 'startedCount']) && isCount(raw.startedCount)
      ? fail('event_started', code)
      : fail('unavailable', 'malformed');
  }
  if (!hasExactKeys(raw, ['version', 'ok', 'code'])) return fail('unavailable', 'malformed');
  switch (code) {
    case 'not_found':
      return fail('not_found', code);
    case 'tournament_published':
      return fail('published', code);
    case 'invalid_payload':
      return fail('invalid', code);
    case 'stale_revision':
      return fail('stale', code);
    default:
      return fail('unavailable', code);
  }
}

/** Existing `replace_division_stage_plan_v1` (latest: 20261110090000_draws_extra_ends.sql). */
export function readReplacePlanResponse(
  raw: unknown,
  expectedRevision: number,
  expectedStageCount: number,
): ReplacePlanResult {
  if (!isRecord(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean') {
    return fail('unavailable', 'malformed');
  }
  if (raw.ok) {
    const hasCleared = Object.prototype.hasOwnProperty.call(raw, 'clearedDrawStageIds');
    if (
      !hasExactKeys(raw, [
        'version', 'ok', 'code', 'revision', 'stage_count', ...(hasCleared ? ['clearedDrawStageIds'] : []),
      ])
      || raw.code !== 'applied'
      || raw.revision !== expectedRevision + 1
      || raw.stage_count !== expectedStageCount
      || (hasCleared && (!isCanonicalUuidList(raw.clearedDrawStageIds)
        || (raw.clearedDrawStageIds as string[]).length === 0))
    ) return fail('unavailable', 'malformed');
    return {
      ok: true,
      revision: raw.revision as number,
      stageCount: raw.stage_count as number,
      ...(hasCleared ? { clearedDrawStageIds: [...(raw.clearedDrawStageIds as string[])] } : {}),
    };
  }
  if (!hasExactKeys(raw, ['version', 'ok', 'code']) || typeof raw.code !== 'string') {
    return fail('unavailable', 'malformed');
  }
  switch (raw.code) {
    case 'not_owner':
    case 'wrong_division':
      return fail('not_found', raw.code);
    case 'tournament_published':
      return fail('published', raw.code);
    case 'invalid_payload':
      return fail('invalid', raw.code);
    // Matches appeared after the snapshot: the state moved, like a stale token.
    case 'stale_revision':
    case 'existing_matches':
      return fail('stale', raw.code);
    default:
      return fail('unavailable', raw.code);
  }
}

/** Existing `update_stage_v1` (20261102090000_concurrent_write_guards.sql). */
export function readUpdateStageResponse(raw: unknown, expectedRevision: number): UpdateStageResult {
  if (!isRecord(raw) || typeof raw.ok !== 'boolean') return fail('unavailable', 'malformed');
  if (raw.ok) {
    return hasExactKeys(raw, ['ok', 'revision']) && raw.revision === expectedRevision + 1
      ? { ok: true, revision: raw.revision as number }
      : fail('unavailable', 'malformed');
  }
  if (!hasExactKeys(raw, ['ok', 'code']) || typeof raw.code !== 'string') {
    return fail('unavailable', 'malformed');
  }
  switch (raw.code) {
    case 'not_owner':
    case 'wrong_division':
    case 'not_found':
      return fail('not_found', raw.code);
    case 'event_started':
      return fail('event_started', raw.code);
    case 'tournament_published':
      return fail('published', raw.code);
    case 'invalid_payload':
      return fail('invalid', raw.code);
    case 'stale_revision':
      return fail('stale', raw.code);
    default:
      return fail('unavailable', raw.code);
  }
}

/** The schedule CAS token (SR15 reads it before and after the snapshot). */
export async function readPlanRevision(tournamentId: string): Promise<number> {
  return readScheduleRevision(tournamentId);
}

/**
 * One division's state for the autosave decision. Throws on any read error or
 * inconsistent row: a partial picture must never decide a write.
 */
export async function readPlanDivisionSnapshot(
  tournamentId: string,
  divisionId: string,
): Promise<PlanDivisionSnapshot> {
  const supabase = await createClient();
  const [tournament, stages, matches, started, draws, teams] = await Promise.all([
    supabase
      .from('tournaments')
      .select('id, is_public, published_at')
      .eq('id', tournamentId)
      .maybeSingle(),
    supabase
      .from('stages')
      .select('id, division_id, stage_order, name, format, config')
      .eq('tournament_id', tournamentId)
      .eq('division_id', divisionId)
      .order('stage_order', { ascending: true }),
    supabase
      .from('matches')
      .select('id', { count: 'exact', head: true })
      .eq('tournament_id', tournamentId)
      .eq('division_id', divisionId),
    supabase
      .from('matches')
      .select('id', { count: 'exact', head: true })
      .eq('tournament_id', tournamentId)
      .or('status.in.(playing,done),score_a.not.is.null,score_b.not.is.null,end_scores.not.is.null'),
    supabase
      .from('stage_draws')
      .select('stage_id, version')
      .eq('tournament_id', tournamentId)
      .eq('division_id', divisionId)
      .eq('is_current', true),
    supabase
      .from('teams')
      .select('id', { count: 'exact', head: true })
      .eq('tournament_id', tournamentId)
      .eq('division_id', divisionId),
  ]);

  for (const result of [tournament, stages, matches, started, draws, teams]) {
    if (result.error) {
      console.error('[stage-plan-autosave] read failed:', result.error.code, result.error.message);
      throw new Error('無法載入階段規劃。');
    }
  }
  if (tournament.data === null || tournament.data.id !== tournamentId) {
    throw new Error('無法載入階段規劃。');
  }
  if (!isCount(matches.count) || !isCount(started.count) || !isCount(teams.count)) {
    throw new Error('無法載入階段規劃。');
  }

  const stageRows = stages.data ?? [];
  const snapshotStages: PlanSnapshotStage[] = stageRows.map((row) => {
    if (row.division_id !== divisionId || !UUID.test(row.id) || !Number.isSafeInteger(row.stage_order)) {
      throw new Error('階段資料不一致。');
    }
    return {
      id: row.id,
      order: row.stage_order,
      name: row.name,
      format: row.format,
      rawConfig: row.config,
      config: readStageConfig(row.config, row.format),
    };
  });
  const stageIds = new Set(snapshotStages.map((stage) => stage.id));
  const currentDraws = (draws.data ?? []).map((row) => {
    if (!stageIds.has(row.stage_id) || !Number.isSafeInteger(row.version) || row.version < 1) {
      throw new Error('抽籤資料不一致。');
    }
    return { stageId: row.stage_id, version: row.version };
  });
  if (new Set(currentDraws.map((draw) => draw.stageId)).size !== currentDraws.length) {
    throw new Error('抽籤資料不一致。');
  }

  return {
    published: tournament.data.is_public || tournament.data.published_at !== null,
    startedCount: started.count,
    stages: snapshotStages,
    matchCount: matches.count,
    currentDraws,
    rosterCount: teams.count,
  };
}

/** Cross-apply source (SR9): read with the tournament id the action authorised. */
export async function readSourceDivisionStages(
  tournamentId: string,
  sourceDivisionId: string,
): Promise<{ name: string; config: StageConfig }[]> {
  const stages = await listStagesForDivision(tournamentId, sourceDivisionId);
  return stages
    .filter((stage) => stage.divisionId === sourceDivisionId)
    .map((stage) => ({ name: stage.name, config: stage.config }));
}

/**
 * The new RPC is not in the hand-kept `database.types.ts` (outside this
 * slice's files), so this one call goes through a structural view of `rpc`.
 */
type UntypedRpc = {
  rpc: (
    fn: 'clear_and_replace_division_stage_plan_v1',
    args: { p_tournament_id: string; p_division_id: string; p_expected_revision: number; p_payload: Json },
  ) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;
};

export async function clearAndReplaceStagePlan(
  tournamentId: string,
  divisionId: string,
  expectedRevision: number,
  draft: StagePlanDraft,
): Promise<ClearAndReplaceResult> {
  const supabase = (await createClient()) as unknown as UntypedRpc;
  const { data, error } = await supabase.rpc('clear_and_replace_division_stage_plan_v1', {
    p_tournament_id: tournamentId,
    p_division_id: divisionId,
    p_expected_revision: expectedRevision,
    p_payload: buildStagePlanWritePayload(draft) as unknown as Json,
  });
  if (error) {
    console.error('[stage-plan-autosave] clear and replace failed:', error.code, error.message);
    return planFailureFromDatabaseError(error);
  }
  return readClearAndReplaceResponse(data, expectedRevision, draft.stages.length);
}

export async function replaceStagePlan(
  tournamentId: string,
  divisionId: string,
  expectedRevision: number,
  draft: StagePlanDraft,
): Promise<ReplacePlanResult> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('replace_division_stage_plan_v1', {
    p_tournament_id: tournamentId,
    p_division_id: divisionId,
    p_expected_revision: expectedRevision,
    p_payload: buildStagePlanWritePayload(draft) as unknown as Json,
  });
  if (error) {
    console.error('[stage-plan-autosave] plan replace failed:', error.code, error.message);
    return planFailureFromDatabaseError(error);
  }
  return readReplacePlanResponse(data, expectedRevision, draft.stages.length);
}

/** `update_stage_v1` with the format and config given verbatim (no normalization here). */
export async function updateStageRaw(
  tournamentId: string,
  divisionId: string,
  stageId: string,
  expectedRevision: number,
  name: string,
  format: string,
  config: Json,
): Promise<UpdateStageResult> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('update_stage_v1', {
    p_tournament_id: tournamentId,
    p_division_id: divisionId,
    p_stage_id: stageId,
    p_expected_revision: expectedRevision,
    p_name: name,
    p_format: format,
    p_config: config,
  });
  if (error) {
    console.error('[stage-plan-autosave] stage update failed:', error.code, error.message);
    return planFailureFromDatabaseError(error);
  }
  return readUpdateStageResponse(data, expectedRevision);
}
