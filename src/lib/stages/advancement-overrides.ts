/**
 * 主辦方調整 (#168 S1): database reads and the two write RPCs. This module
 * must stay on the server, and must never be imported by the public contract
 * (`src/lib/public/contract`), which takes records as data instead.
 *
 * Both writes re-send the advancement: the RPC checks timing and the list,
 * calls `apply_advancement_v1`, and only records the change once that
 * succeeded, so its response is the same closed shape as a plain advancement.
 */

import 'server-only';

import { createClient } from '@/lib/supabase/server';
import type { Json } from '@/lib/supabase/database.types';

import type { AdvancementDrawSnapshot, AdvancementOverride } from './advance';
import {
  readAdvancementOverrideAuditRow,
  readAdvancementOverrideRow,
  type AdvancementOverrideAudit,
  type AdvancementOverrideKind,
} from './advancement-override-records';
import { readMatchWriteResponse, type MatchWriteResponse } from './match-write-response';
import type { AdvancementEntry, AdvancementFill } from './repository';

/**
 * Exactly the columns the public contract needs. `created_by` stays out even
 * where a role may read it: who adjusted is not public.
 */
const PUBLIC_COLUMNS = 'stage_id, team_id, kind, replacement_team_id, created_at' as const;

const AUDIT_COLUMNS = 'stage_id, team_id, action, reason, created_at' as const;

function readRows(rows: readonly unknown[] | null): AdvancementOverride[] {
  return (rows ?? []).flatMap((row) => {
    const record = readAdvancementOverrideRow(row);
    return record ? [record] : [];
  });
}

/**
 * The tournament's records (of the given source stages, when listed), oldest
 * first. Throws on a read error: deriving the list without records that exist
 * would bring a removed team back.
 */
export async function listAdvancementOverrides(
  tournamentId: string,
  stageIds?: readonly string[],
): Promise<AdvancementOverride[]> {
  if (stageIds !== undefined && stageIds.length === 0) return [];
  const supabase = await createClient();
  let query = supabase
    .from('stage_advancement_overrides')
    .select(PUBLIC_COLUMNS)
    .eq('tournament_id', tournamentId);
  if (stageIds !== undefined) query = query.in('stage_id', [...stageIds]);
  const { data, error } = await query
    .order('created_at', { ascending: true })
    .order('team_id', { ascending: true })
    // #181 R5: (stage_id, team_id) is unique, so this makes the order total —
    // the same ORDER BY as `get_public_board_v1`.
    .order('stage_id', { ascending: true });

  if (error) {
    console.error('[advancement-overrides] read failed:', error.code, error.message);
    throw new Error('advancement overrides could not be read');
  }
  return readRows(data);
}

/** Owner only (RLS): the `record` audits, for the reason shown in the panel. */
export async function listAdvancementOverrideAudits(
  tournamentId: string,
  stageIds: readonly string[],
): Promise<AdvancementOverrideAudit[]> {
  if (stageIds.length === 0) return [];
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('stage_advancement_override_audits')
    .select(AUDIT_COLUMNS)
    .eq('tournament_id', tournamentId)
    .eq('action', 'record')
    .in('stage_id', [...stageIds])
    .order('created_at', { ascending: true });

  if (error) {
    console.error('[advancement-overrides] audit read failed:', error.code, error.message);
    throw new Error('advancement override audits could not be read');
  }
  return (data ?? []).flatMap((row) => {
    const audit = readAdvancementOverrideAuditRow(row);
    return audit ? [audit] : [];
  });
}

export interface AdvancementOverrideWrite {
  tournamentId: string;
  /** The receiving stage; the RPC derives the source stage from it. */
  targetStageId: string;
  expectedRevision: number;
  /** The removed team. */
  teamId: string;
  reason: string;
  entries: readonly AdvancementEntry[];
  fills: readonly AdvancementFill[];
  advancementSnapshot: AdvancementDrawSnapshot | null;
}

function isExpectedRevision(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
}

function rpcEntries(entries: readonly AdvancementEntry[]) {
  return entries.map((entry) => ({
    team_id: entry.team_id,
    group_no: entry.group_no,
    seed_in_stage: entry.seed_in_stage,
  }));
}

function rpcFills(fills: readonly AdvancementFill[]) {
  return fills.map((fill) => ({
    match_id: fill.match_id,
    team_a_id: fill.team_a_id,
    team_b_id: fill.team_b_id,
  }));
}

export async function overrideAdvancementAtomically(
  write: AdvancementOverrideWrite & {
    kind: AdvancementOverrideKind;
    replacementTeamId: string;
  },
): Promise<MatchWriteResponse> {
  if (!isExpectedRevision(write.expectedRevision) || write.entries.length === 0) {
    return { ok: false, code: 'unknown' };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('override_advancement_v1', {
    p_tournament_id: write.tournamentId,
    p_expected_revision: write.expectedRevision,
    p_target_stage_id: write.targetStageId,
    p_team_id: write.teamId,
    p_kind: write.kind,
    p_reason: write.reason,
    p_replacement_team_id: write.replacementTeamId,
    p_entries: rpcEntries(write.entries),
    p_fills: rpcFills(write.fills),
    p_advancement_snapshot: write.advancementSnapshot as unknown as Json,
  });

  if (error) {
    console.error('[advancement-overrides] override failed:', error.code, error.message);
    return { ok: false, code: 'unknown' };
  }
  return readMatchWriteResponse(data, write.expectedRevision);
}

export async function revertAdvancementOverrideAtomically(
  write: AdvancementOverrideWrite,
): Promise<MatchWriteResponse> {
  if (!isExpectedRevision(write.expectedRevision) || write.entries.length === 0) {
    return { ok: false, code: 'unknown' };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('revert_advancement_override_v1', {
    p_tournament_id: write.tournamentId,
    p_expected_revision: write.expectedRevision,
    p_target_stage_id: write.targetStageId,
    p_team_id: write.teamId,
    p_reason: write.reason,
    p_entries: rpcEntries(write.entries),
    p_fills: rpcFills(write.fills),
    p_advancement_snapshot: write.advancementSnapshot as unknown as Json,
  });

  if (error) {
    console.error('[advancement-overrides] revert failed:', error.code, error.message);
    return { ok: false, code: 'unknown' };
  }
  return readMatchWriteResponse(data, write.expectedRevision);
}
