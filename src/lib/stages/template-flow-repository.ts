import 'server-only';

import { createClient } from '@/lib/supabase/server';
import { isQuickSetupTemplateId } from '@/lib/tournaments/quick-setup';

import { parseStageId } from './config';
import type { StageTemplateId } from './templates';

const PENDING_REFUSALS = ['invalid_payload', 'not_found', 'tournament_published', 'has_stages'] as const;
const CLEAR_REFUSALS = [
  'invalid_payload', 'not_found', 'tournament_published', 'stale_revision',
  'event_started', 'invalid_transaction_state', 'version_exhausted',
] as const;

type DatabaseFailure = 'serialization_failure' | 'locked' | 'tournament_published' | 'unavailable';
type Failure<Code extends string> = { ok: false; code: Code };
type PendingTemplateResult =
  | { ok: true; templateId: StageTemplateId | null }
  | Failure<(typeof PENDING_REFUSALS)[number] | DatabaseFailure>;
type ClearedStagePlanResult =
  | { ok: true; revision: number; clearedMatchCount: number; clearedDrawStageIds: string[]; clearedStageCount: number }
  | Failure<(typeof CLEAR_REFUSALS)[number] | DatabaseFailure>;

type DivisionArgs = { p_tournament_id: string; p_division_id: string };
type RpcResponse = PromiseLike<{ data: unknown; error: unknown }>;

// The generated database types are outside this slice.
type TemplateFlowClient = {
  rpc(name: 'set_division_pending_template_v1', args: DivisionArgs & { p_template_id: StageTemplateId | null }): RpcResponse;
  rpc(name: 'clear_division_stage_plan_v1', args: DivisionArgs & { p_expected_revision: number }): RpcResponse;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function failure<Code extends string>(code: Code): Failure<Code> {
  return { ok: false, code };
}

export function templateFlowDatabaseFailure(error: unknown): Failure<DatabaseFailure> {
  if (isRecord(error)) {
    if (error.code === '40001') return failure('serialization_failure');
    if (error.code === '55000') {
      return failure(error.message === 'tournament_published' ? 'tournament_published' : 'locked');
    }
  }
  return failure('unavailable');
}

function readRefusal<Code extends string>(
  data: unknown,
  codes: readonly Code[],
): Failure<Code | 'unavailable'> {
  if (!isRecord(data) || data.version !== 1 || data.ok !== false) return failure('unavailable');

  const code = codes.find((candidate) => candidate === data.code);
  if (code === undefined) return failure('unavailable');
  const keyCount = Object.keys(data).length;
  if (code === 'event_started') {
    if (keyCount !== 4 || !isCount(data.startedCount)) return failure('unavailable');
  } else if (keyCount !== 3) {
    return failure('unavailable');
  }
  return failure(code);
}

export async function writePendingTemplate(
  tournamentId: string,
  divisionId: string,
  templateId: StageTemplateId | null,
): Promise<PendingTemplateResult> {
  if (templateId !== null && !isQuickSetupTemplateId(templateId)) return failure('invalid_payload');

  try {
    const supabase = (await createClient()) as unknown as TemplateFlowClient;
    const { data, error } = await supabase.rpc('set_division_pending_template_v1', {
      p_tournament_id: tournamentId,
      p_division_id: divisionId,
      p_template_id: templateId,
    });
    if (error) return templateFlowDatabaseFailure(error);
    if (isRecord(data) && data.version === 1 && data.ok === true && data.code === 'saved'
      && Object.keys(data).length === 4 && data.template_id === templateId) {
      return { ok: true, templateId };
    }
    return readRefusal(data, PENDING_REFUSALS);
  } catch (error) {
    return templateFlowDatabaseFailure(error);
  }
}

export async function clearStoredStagePlan(
  tournamentId: string,
  divisionId: string,
  expectedRevision: number,
): Promise<ClearedStagePlanResult> {
  try {
    const supabase = (await createClient()) as unknown as TemplateFlowClient;
    const { data, error } = await supabase.rpc('clear_division_stage_plan_v1', {
      p_tournament_id: tournamentId,
      p_division_id: divisionId,
      p_expected_revision: expectedRevision,
    });
    if (error) return templateFlowDatabaseFailure(error);
    if (!isRecord(data) || data.ok !== true) return readRefusal(data, CLEAR_REFUSALS);

    const { revision, clearedMatchCount, clearedDrawStageIds, clearedStageCount } = data;
    if (data.version !== 1 || data.code !== 'cleared' || Object.keys(data).length !== 7
      || !isCount(revision) || revision !== expectedRevision + 1
      || !isCount(clearedMatchCount) || !isCount(clearedStageCount)
      || !Array.isArray(clearedDrawStageIds)
      || !clearedDrawStageIds.every((id): id is string => typeof id === 'string' && parseStageId(id) === id)
      || new Set(clearedDrawStageIds).size !== clearedDrawStageIds.length) {
      return failure('unavailable');
    }
    return { ok: true, revision, clearedMatchCount, clearedDrawStageIds, clearedStageCount };
  } catch (error) {
    return templateFlowDatabaseFailure(error);
  }
}
