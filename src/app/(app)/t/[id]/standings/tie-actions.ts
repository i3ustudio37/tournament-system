'use server';

/**
 * Recording and deleting tie resolutions (#19 B4, plan §5).
 *
 * Same discipline as the advancement action: `requireUser()`, the tournament
 * re-read for this owner, the division re-checked against it. Group records
 * use the stage's configured method when available. The RPC validates the
 * teams and enforces the schedule revision and advancement locks.
 */

import { revalidatePath } from 'next/cache';

import { parseDivisionId } from '@/lib/divisions/routing';
import { tiebreakTraits } from '@/lib/engine/tiebreak-order';
import { parseStageId, readStageConfig } from '@/lib/stages/config';
import {
  TIE_RESOLUTION_ERRORS,
  TIE_RESOLUTION_MAX_TEAMS,
  TIE_RESOLUTION_MIN_TEAMS,
  TIE_RESOLUTION_NOTE_MAX_LENGTH,
} from '@/lib/stages/tie-resolution-records';
import {
  deleteTieResolutionAtomically,
  recordTieResolutionAtomically,
} from '@/lib/stages/tie-resolutions';
import { requireUser } from '@/lib/supabase/auth';
import { createClient } from '@/lib/supabase/server';
import { getTournamentDetail, listDivisionTargets } from '@/lib/teams/repository';
import { parseTournamentId } from '@/lib/tournaments/validate';

export interface TieResolutionState {
  error: string | null;
  savedAt: number | null;
  code?: keyof typeof TIE_RESOLUTION_ERRORS;
  revision?: number;
}

const NOT_FOUND_ERROR = '找不到這場賽事，或賽事已刪除。';

function fail(error: string): TieResolutionState {
  return { error, savedAt: null };
}

function refuse(code: keyof typeof TIE_RESOLUTION_ERRORS): TieResolutionState {
  return { error: TIE_RESOLUTION_ERRORS[code], savedAt: null, code };
}

function formRevision(formData: FormData): number | null {
  const tokens = formData.getAll('schedule_revision');
  const [token] = tokens;
  if (tokens.length !== 1 || typeof token !== 'string' || !/^[0-9]+$/.test(token)) return null;
  const value = Number(token);
  return value < Number.MAX_SAFE_INTEGER ? value : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function ownedDivision(formData: FormData) {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  const divisionId = parseDivisionId(formData.get('divisionId'));
  if (tournamentId === null || divisionId === null) return null;
  const detail = await getTournamentDetail(tournamentId, user.id);
  if (detail === null) return null;
  const divisions = await listDivisionTargets(detail.id);
  const division = divisions.find((entry) => entry.id === divisionId);
  return division === undefined ? null : { tournamentId: detail.id, divisionId: division.id };
}

function revalidate(tournamentId: string, divisionId: string) {
  for (const path of ['standings', 'bracket']) {
    revalidatePath(`/t/${tournamentId}/d/${divisionId}/${path}`);
    revalidatePath(`/t/${tournamentId}/${path}`);
  }
}

/** Record the finishing order of a tie (`order` = team ids, first place first). */
export async function recordTieResolution(
  _previous: TieResolutionState,
  formData: FormData,
): Promise<TieResolutionState> {
  const scope = await ownedDivision(formData);
  if (scope === null) return fail(NOT_FOUND_ERROR);

  const stageId = parseStageId(formData.get('stageId'));
  const rawGroup = formData.get('groupNo');
  const groupNo = rawGroup === null || rawGroup === '' ? null : Number(rawGroup);
  const recordScope = formData.get('scope') === 'cross_group' ? 'cross_group' : 'group';
  const rawMethod = formData.get('method');
  const order = formData.getAll('order').map(String);
  const rawNote = formData.get('note');
  const note = typeof rawNote === 'string' ? rawNote.trim() : '';

  if (stageId === null) return refuse('wrong_stage');
  if (groupNo !== null && !(Number.isSafeInteger(groupNo) && groupNo > 0)) {
    return refuse('invalid_input');
  }

  let configuredMethod: 'playoff' | 'lot' | null = null;
  if (recordScope === 'group') {
    const supabase = await createClient();
    const { data, error } = await supabase.from('stages')
      .select('format, config')
      .eq('id', stageId)
      .eq('division_id', scope.divisionId)
      .eq('tournament_id', scope.tournamentId)
      .maybeSingle();
    if (error !== null) return refuse('unknown');
    if (data === null) return refuse('wrong_stage');
    configuredMethod = tiebreakTraits(readStageConfig(data.config, data.format).tiebreakRule).end;
  }

  const method = configuredMethod ?? (rawMethod === null || rawMethod === '' ? 'playoff' : rawMethod);
  if (method !== 'playoff' && method !== 'lot') return fail('請選擇「加賽」或「抽籤」。');
  if (
    order.length < TIE_RESOLUTION_MIN_TEAMS ||
    order.length > TIE_RESOLUTION_MAX_TEAMS ||
    !order.every((id) => UUID.test(id)) ||
    new Set(order).size !== order.length
  ) {
    return fail('每個名次請選一支不同的隊伍。');
  }
  if (note.length > TIE_RESOLUTION_NOTE_MAX_LENGTH) return refuse('note_too_long');

  const revision = formRevision(formData);
  if (revision === null) return refuse('stale_revision');

  const result = await recordTieResolutionAtomically(scope.tournamentId, revision, {
    stageId,
    scope: recordScope,
    groupNo,
    teamIds: order,
    method,
    note: note === '' ? null : note,
  });
  if (!result.ok) return refuse(result.code);

  revalidate(scope.tournamentId, scope.divisionId);
  return { error: null, savedAt: Date.now(), revision: result.revision };
}

export async function deleteTieResolution(
  _previous: TieResolutionState,
  formData: FormData,
): Promise<TieResolutionState> {
  const scope = await ownedDivision(formData);
  if (scope === null) return fail(NOT_FOUND_ERROR);
  const resolutionId = String(formData.get('resolutionId') ?? '');
  if (!UUID.test(resolutionId)) return refuse('not_found');

  const revision = formRevision(formData);
  if (revision === null) return refuse('stale_revision');

  const result = await deleteTieResolutionAtomically(scope.tournamentId, revision, resolutionId);
  if (!result.ok) return refuse(result.code);

  revalidate(scope.tournamentId, scope.divisionId);
  return { error: null, savedAt: Date.now(), revision: result.revision };
}
