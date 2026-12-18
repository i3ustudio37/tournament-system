/**
 * Tie resolutions (#19): database reads and the two write RPCs. This module
 * must stay on the server, and must never be imported by the public contract
 * (`src/lib/public/contract`), which takes records as data instead.
 */

import 'server-only';

import { createClient } from '@/lib/supabase/server';

import {
  isExpectedRevision,
  readDeleteTieResolutionResponse,
  readRecordTieResolutionResponse,
  readTieResolutionRow,
  type DeleteTieResolutionResult,
  type RecordTieResolutionResult,
  type TieResolutionRecord,
  type TieResolutionScope,
} from './tie-resolution-records';

/** Owner reads: every column the owner may see. */
const OWNER_COLUMNS = 'id, stage_id, group_no, scope, team_ids, method, note, created_at' as const;

/**
 * The tournament's records (of the given stages, when listed), oldest first.
 * Throws on a read error: ranking without records that exist would show a
 * different order, so callers must not silently fall back to none.
 */
export async function listTieResolutions(
  tournamentId: string,
  stageIds?: readonly string[],
): Promise<TieResolutionRecord[]> {
  if (stageIds !== undefined && stageIds.length === 0) return [];
  const supabase = await createClient();
  let query = supabase
    .from('stage_tie_resolutions')
    .select(OWNER_COLUMNS)
    .eq('tournament_id', tournamentId);
  if (stageIds !== undefined) query = query.in('stage_id', [...stageIds]);
  const { data, error } = await query
    .order('created_at', { ascending: true })
    .order('id', { ascending: true });

  if (error) {
    console.error('[tie-resolutions] read failed:', error.code, error.message);
    throw new Error('tie resolutions could not be read');
  }
  return (data ?? []).flatMap((row) => {
    const record = readTieResolutionRow(row);
    return record ? [record] : [];
  });
}

export interface RecordTieResolutionInput {
  stageId: string;
  scope: TieResolutionScope;
  groupNo: number | null;
  /** Finishing order. */
  teamIds: readonly string[];
  method: 'playoff' | 'lot';
  note: string | null;
}

export async function recordTieResolutionAtomically(
  tournamentId: string,
  expectedRevision: number,
  input: RecordTieResolutionInput,
): Promise<RecordTieResolutionResult> {
  if (!isExpectedRevision(expectedRevision)) return { ok: false, code: 'unknown' };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('record_tie_resolution_v1', {
    p_tournament_id: tournamentId,
    p_expected_revision: expectedRevision,
    p_stage_id: input.stageId,
    p_scope: input.scope,
    p_group_no: input.groupNo,
    p_team_ids: [...input.teamIds],
    p_method: input.method,
    p_note: input.note,
  });

  if (error) {
    console.error('[tie-resolutions] record failed:', error.code, error.message);
    return { ok: false, code: 'unknown' };
  }
  return readRecordTieResolutionResponse(data, expectedRevision);
}

export async function deleteTieResolutionAtomically(
  tournamentId: string,
  expectedRevision: number,
  resolutionId: string,
): Promise<DeleteTieResolutionResult> {
  if (!isExpectedRevision(expectedRevision)) return { ok: false, code: 'unknown' };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('delete_tie_resolution_v1', {
    p_tournament_id: tournamentId,
    p_expected_revision: expectedRevision,
    p_resolution_id: resolutionId,
  });

  if (error) {
    console.error('[tie-resolutions] delete failed:', error.code, error.message);
    return { ok: false, code: 'unknown' };
  }
  return readDeleteTieResolutionResponse(data, expectedRevision);
}
