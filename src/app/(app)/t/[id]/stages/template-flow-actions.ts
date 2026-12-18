'use server';

import { revalidatePath } from 'next/cache';

import { parseDivisionId } from '@/lib/divisions/routing';
import { parseStageId } from '@/lib/stages/config';
import {
  planImpact,
  readConsistently,
  sameDivisionState,
  sameImpact,
  type PlanImpactValue,
} from '@/lib/stages/plan-autosave';
import {
  readPlanDivisionSnapshot,
  readPlanRevision,
  type PlanDivisionSnapshot,
} from '@/lib/stages/plan-autosave-repository';
import {
  clearStoredStagePlan,
  templateFlowDatabaseFailure,
  writePendingTemplate,
} from '@/lib/stages/template-flow-repository';
import type { StageTemplateId } from '@/lib/stages/templates';
import { requireUser } from '@/lib/supabase/auth';
import { getTournamentDetail, listDivisionTargets } from '@/lib/teams/repository';
import { isQuickSetupTemplateId } from '@/lib/tournaments/quick-setup';
import { parseTournamentId } from '@/lib/tournaments/validate';

type DivisionInput = { tournamentId: string; divisionId: string };
type ActionFailure =
  | { status: 'error'; code: 'not_found' | 'unavailable'; message: string }
  | { status: 'invalid'; message: string }
  | { status: 'locked'; reason: 'published' | 'event_started' | 'locked'; message: string }
  | { status: 'conflict'; revision?: number; message: string };
type SetPendingTemplateResult =
  | { status: 'saved'; templateId: StageTemplateId | null }
  | { status: 'has_stages'; message: string }
  | ActionFailure;
type ClearStagePlanResult =
  | { status: 'needs_confirmation'; impact: PlanImpactValue }
  | { status: 'cleared'; revision: number; clearedMatchCount: number; clearedDrawStageIds: string[]; clearedStageCount: number }
  | ActionFailure;

const NOT_FOUND = {
  status: 'error', code: 'not_found', message: '找不到這場賽事，或賽事已刪除。',
} as const;
const INVALID = { status: 'invalid', message: '賽制資料無效。' } as const;
const PUBLISHED = { status: 'locked', reason: 'published', message: '賽事已發布，無法變更賽制。' } as const;
const STARTED = { status: 'locked', reason: 'event_started', message: '賽事已開打，無法清空賽制。' } as const;
const LOCKED = { status: 'locked', reason: 'locked', message: '賽制已鎖定，無法變更。' } as const;
const SAVE_FAILED = { status: 'error', code: 'unavailable', message: '無法儲存待套用範本。' } as const;
const CLEAR_FAILED = { status: 'error', code: 'unavailable', message: '無法清空賽制。' } as const;

function conflict(revision?: number): ActionFailure {
  return { status: 'conflict', revision, message: '賽制已變更，請重新整理後再試。' };
}

function hasFields<Key extends string>(value: unknown, keys: readonly Key[]): value is Record<Key, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function parseConfirmation(value: unknown): PlanImpactValue | null {
  if (!hasFields(value, ['revision', 'clearedMatchCount', 'clearedDrawStageIds'])
    || !isCount(value.revision) || !isCount(value.clearedMatchCount)
    || !Array.isArray(value.clearedDrawStageIds) || value.clearedDrawStageIds.length > 64
    || !value.clearedDrawStageIds.every((id): id is string => typeof id === 'string' && parseStageId(id) === id)
    || new Set(value.clearedDrawStageIds).size !== value.clearedDrawStageIds.length) {
    return null;
  }
  return {
    revision: value.revision,
    clearedMatchCount: value.clearedMatchCount,
    clearedDrawStageIds: [...value.clearedDrawStageIds],
  };
}

async function authorise(input: { tournamentId: unknown; divisionId: unknown }) {
  const user = await requireUser();
  const tournamentId = parseTournamentId(input.tournamentId);
  const divisionId = parseDivisionId(input.divisionId);
  if (tournamentId === null || divisionId === null) return { ok: false, code: 'not_found' } as const;

  try {
    const detail = await getTournamentDetail(tournamentId, user.id);
    if (detail === null) return { ok: false, code: 'not_found' } as const;
    const divisions = await listDivisionTargets(detail.id);
    const division = divisions.find((entry) => entry.id === divisionId);
    if (division === undefined) return { ok: false, code: 'not_found' } as const;
    return { ok: true, tournamentId: detail.id, divisionId: division.id } as const;
  } catch (error) {
    return templateFlowDatabaseFailure(error);
  }
}

function revalidateDivisionStages(id: string, divisionId: string): void {
  revalidatePath(`/t/${id}/d/${divisionId}/stages`);
  revalidatePath(`/t/${id}/stages`);
  revalidatePath(`/t/${id}`);
  revalidatePath('/');
  revalidatePath(`/t/${id}/schedule`);
  revalidatePath(`/t/${id}/bracket`);
  revalidatePath(`/t/${id}/standings`);
  revalidatePath(`/t/${id}/summary`);
}

function writeFailure(
  code: string,
  unavailable: typeof SAVE_FAILED | typeof CLEAR_FAILED,
  revision?: number,
): ActionFailure {
  switch (code) {
    case 'not_found': return NOT_FOUND;
    case 'invalid_payload': return INVALID;
    case 'tournament_published': return PUBLISHED;
    case 'event_started': return STARTED;
    case 'locked': return LOCKED;
    case 'serialization_failure':
    case 'stale_revision': return conflict(revision);
    default: return unavailable;
  }
}

export async function setPendingTemplate(
  input: DivisionInput & { templateId: StageTemplateId | null },
): Promise<SetPendingTemplateResult> {
  if (!hasFields(input, ['tournamentId', 'divisionId', 'templateId'])
    || (input.templateId !== null && !isQuickSetupTemplateId(input.templateId))) {
    return INVALID;
  }
  const { templateId } = input;
  const authorised = await authorise(input);
  if (!authorised.ok) return writeFailure(authorised.code, SAVE_FAILED);

  const { tournamentId, divisionId } = authorised;
  const result = await writePendingTemplate(tournamentId, divisionId, templateId);
  if (!result.ok) {
    if (result.code === 'has_stages') return { status: 'has_stages', message: '此組別已有階段，無法儲存待套用範本。' };
    return writeFailure(result.code, SAVE_FAILED);
  }
  revalidateDivisionStages(tournamentId, divisionId);
  return { status: 'saved', templateId: result.templateId };
}

export async function clearStagePlan(
  input: DivisionInput & { confirm?: PlanImpactValue },
): Promise<ClearStagePlanResult> {
  if (!hasFields(input, ['tournamentId', 'divisionId'])
    && !hasFields(input, ['tournamentId', 'divisionId', 'confirm'])) {
    return INVALID;
  }
  const confirm = input.confirm === undefined ? undefined : parseConfirmation(input.confirm);
  if (confirm === null) return INVALID;

  const authorised = await authorise(input);
  if (!authorised.ok) return writeFailure(authorised.code, CLEAR_FAILED);
  const { tournamentId, divisionId } = authorised;

  let firstState: (PlanDivisionSnapshot & { revision: number }) | undefined;
  let revision: number | undefined;
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const read = await readConsistently(
        () => readPlanRevision(tournamentId),
        () => readPlanDivisionSnapshot(tournamentId, divisionId),
      );
      revision = read.revision;
      if (!read.ok) return conflict(revision);

      const state = { ...read.state, revision };
      const impact = planImpact(state, revision);
      const needsConfirmation = impact.clearedMatchCount > 0 || impact.clearedDrawStageIds.length > 0;
      if (firstState !== undefined && (state.published || state.startedCount > 0 || needsConfirmation
        || !sameDivisionState(firstState, state))) {
        return conflict(revision);
      }
      if (confirm !== undefined && confirm.revision !== revision) return conflict(revision);
      if (state.published) return PUBLISHED;
      if (state.startedCount > 0) return STARTED;
      if (confirm === undefined ? needsConfirmation : !sameImpact(confirm, impact)) {
        return { status: 'needs_confirmation', impact };
      }

      const result = await clearStoredStagePlan(tournamentId, divisionId, impact.revision);
      if (!result.ok) {
        if (result.code === 'stale_revision' && confirm === undefined && attempt === 0) {
          firstState = state;
          continue;
        }
        return writeFailure(result.code, CLEAR_FAILED, revision);
      }

      if (confirm !== undefined && !sameImpact(confirm, { ...result, revision: impact.revision })) {
        console.error('[stage-template-flow] clear impact differs from the confirmed impact');
      }
      revalidateDivisionStages(tournamentId, divisionId);
      const { revision: clearedRevision, clearedMatchCount, clearedDrawStageIds, clearedStageCount } = result;
      return { status: 'cleared', revision: clearedRevision, clearedMatchCount, clearedDrawStageIds, clearedStageCount };
    }
  } catch (error) {
    return writeFailure(templateFlowDatabaseFailure(error).code, CLEAR_FAILED, revision);
  }
  return CLEAR_FAILED;
}
