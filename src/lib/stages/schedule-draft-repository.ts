import 'server-only';

import { readAllRows } from '@/lib/supabase/read-all-rows';
import { createClient } from '@/lib/supabase/server';
import { parseTournamentId } from '@/lib/tournaments/validate';
import { parseActiveCourtOverlap } from './match-write-response';
import type { ActiveCourtOverlap } from './schedule';
import type { ScheduleDraftConflict, ScheduleDraftRow } from './schedule-draft-model';

type ReadError = { error: unknown };
type DraftReader = {
  from(table: 'schedule_drafts' | 'schedule_draft_matches'): {
    select(columns: string): {
      eq(column: 'tournament_id', id: string): {
        abortSignal(signal: AbortSignal): {
          maybeSingle(): PromiseLike<ReadError & { data: { version: number } | null }>;
          order(column: 'match_id'): {
            range(from: number, to: number): PromiseLike<ReadError & { data: ScheduleDraftRow[] | null }>;
          };
        };
      };
    };
  };
};

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export async function readScheduleDraftVersion(tournamentId: string): Promise<number> {
  const client = await createClient() as unknown as DraftReader;
  const { data, error } = await client.from('schedule_drafts').select('version')
    .eq('tournament_id', tournamentId).abortSignal(new AbortController().signal).maybeSingle();
  if (error || (data !== null && !isCount(data.version))) throw new Error('無法載入賽程草稿。');
  return data?.version ?? 0;
}

export async function listScheduleDraftRows(tournamentId: string): Promise<ScheduleDraftRow[]> {
  const client = await createClient() as unknown as DraftReader;
  return readAllRows(async (from, to) => {
    const { data, error } = await client.from('schedule_draft_matches')
      .select('match_id,court_no,scheduled_at,schedule_locked,match_no,source_court_no,source_scheduled_at,source_schedule_locked,source_match_no')
      .eq('tournament_id', tournamentId).abortSignal(new AbortController().signal).order('match_id').range(from, to);
    if (error) throw new Error('無法載入賽程草稿。');
    return data ?? [];
  });
}

export async function readScheduleDraft(tournamentId: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const version = await readScheduleDraftVersion(tournamentId);
    const rows = await listScheduleDraftRows(tournamentId);
    if (version === await readScheduleDraftVersion(tournamentId)) return { version, rows };
  }
  throw new Error('無法載入賽程草稿。');
}

export type ScheduleDraftChange = {
  match_id: string;
  court_no: number;
  scheduled_at: string;
  schedule_locked: boolean;
  expected_court_no: number;
  expected_scheduled_at: string;
  expected_schedule_locked: boolean;
};

type CommonArgs = { p_tournament_id: string; p_expected_version: number };
type DraftRpcArgs = {
  save_schedule_draft_v1: CommonArgs & { p_changes: ScheduleDraftChange[] };
  remove_schedule_draft_matches_v1: CommonArgs & { p_match_ids: string[] };
  discard_schedule_draft_v1: CommonArgs;
  apply_schedule_draft_v1: CommonArgs & { p_expected_revision: number };
  renumber_schedule_draft_v1: CommonArgs;
};

const COMMON_FAILURES = ['invalid_payload', 'invalid_transaction_state', 'not_found', 'stale_draft'] as const;
const FAILURES = {
  save_schedule_draft_v1: [...COMMON_FAILURES, 'tournament_not_published'],
  remove_schedule_draft_matches_v1: COMMON_FAILURES,
  discard_schedule_draft_v1: COMMON_FAILURES,
  apply_schedule_draft_v1: [...COMMON_FAILURES, 'tournament_not_published', 'stale_revision', 'empty_draft'],
  renumber_schedule_draft_v1: [...COMMON_FAILURES, 'tournament_not_published'],
} as const;

type DraftRpcName = keyof DraftRpcArgs;
type DraftSuccess = {
  save_schedule_draft_v1: { ok: true; version: number; count: number };
  remove_schedule_draft_matches_v1: { ok: true; version: number; count: number };
  discard_schedule_draft_v1: { ok: true; version: number };
  apply_schedule_draft_v1: { ok: true; version: number; revision: number; applied: number };
  renumber_schedule_draft_v1: { ok: true; version: number; count: number; changed: number };
};
export type DraftFailure =
  | { ok: false; code: typeof FAILURES[DraftRpcName][number] | 'unknown' }
  | { ok: false; code: 'stale_match' | 'schedule_locked'; matchIds: string[] }
  | { ok: false; code: 'court_overlap_active'; activeOverlap: ActiveCourtOverlap }
  | { ok: false; code: 'draft_conflicts'; conflicts: ScheduleDraftConflict[] };

const unknown: DraftFailure = { ok: false, code: 'unknown' };
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

function parseFailure(name: DraftRpcName, data: Record<string, unknown>): DraftFailure {
  if (data.ok !== false) return unknown;
  const code = FAILURES[name].find((code) => code === data.code);
  if (code !== undefined && exactKeys(data, ['ok', 'code'])) return { ok: false, code };
  if (name === 'save_schedule_draft_v1' && (data.code === 'stale_match' || data.code === 'schedule_locked')
    && exactKeys(data, ['ok', 'code', 'match_ids']) && Array.isArray(data.match_ids) && data.match_ids.length > 0) {
    const ids = data.match_ids.map(parseTournamentId);
    if (ids.every((id) => id !== null)) return { ok: false, code: data.code, matchIds: ids };
  }
  if (name === 'apply_schedule_draft_v1') {
    const activeOverlap = parseActiveCourtOverlap(data, true);
    if (activeOverlap) return { ok: false, code: 'court_overlap_active', activeOverlap };
    if (data.code === 'draft_conflicts' && exactKeys(data, ['ok', 'code', 'conflicts'])
      && Array.isArray(data.conflicts) && data.conflicts.length > 0) {
      const conflicts: ScheduleDraftConflict[] = [];
      for (const row of data.conflicts) {
        if (!record(row) || !exactKeys(row, ['match_id', 'reason'])) return unknown;
        const matchId = parseTournamentId(row.match_id);
        const { reason } = row;
        if (matchId === null || (reason !== 'source_changed' && reason !== 'not_movable'
          && reason !== 'invalid_placement' && reason !== 'number_taken')) return unknown;
        conflicts.push({ matchId, reason });
      }
      return { ok: false, code: 'draft_conflicts', conflicts };
    }
  }
  return unknown;
}

type DraftRpcResult = { data: unknown; error: { code: string } | null };

export async function callScheduleDraftRpc<K extends DraftRpcName>(
  name: K, args: DraftRpcArgs[K],
): Promise<DraftSuccess[K] | DraftFailure> {
  const client = await createClient() as unknown as {
    rpc(name: K, args: DraftRpcArgs[K]): PromiseLike<DraftRpcResult>;
  };
  const { data, error } = await client.rpc(name, args);
  if (error) {
    if (name === 'apply_schedule_draft_v1' && error.code === '23505') {
      console.error('[schedule draft] apply failed:', error);
    }
    return error.code === '40001' ? { ok: false, code: 'stale_revision' } : unknown;
  }
  if (!record(data)) return unknown;
  if (data.ok !== true) return parseFailure(name, data);
  if (!isCount(data.version) || data.version !== args.p_expected_version + 1) return unknown;

  const keys = ['ok', 'version'];
  if (name === 'apply_schedule_draft_v1') {
    if (!('p_expected_revision' in args) || !isCount(data.revision) || data.revision !== args.p_expected_revision + 1
      || !isCount(data.applied) || data.applied === 0) return unknown;
    keys.push('revision', 'applied');
  } else if (name !== 'discard_schedule_draft_v1') {
    if (!isCount(data.count)) return unknown;
    keys.push('count');
    if (name === 'renumber_schedule_draft_v1') {
      if (!isCount(data.changed)) return unknown;
      keys.push('changed');
    }
  }
  return exactKeys(data, keys) ? data as DraftSuccess[K] : unknown;
}
