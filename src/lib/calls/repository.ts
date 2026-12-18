import 'server-only';

import { createClient } from '@/lib/supabase/server';
import { readAllRows } from '@/lib/supabase/read-all-rows';
import type {
  CallConflict, CallConflictReason, CallFailureCode, CallMatchesResult, CourtDisableFailureCode, MatchCall,
  SetCourtDisabledResult,
} from './types';

const REASONS: readonly CallConflictReason[] = [
  'not_called', 'not_pending', 'teams_not_ready', 'not_published', 'already_called',
  'court_not_allocated', 'court_busy', 'team_busy', 'court_unavailable',
];
const FAILURES: readonly CallFailureCode[] = [
  'not_found', 'not_called', 'invalid_payload', 'invalid_transaction_state',
  'stale_revision', 'court_not_allocated', 'court_unavailable', 'court_busy',
];
const unknown = (): CallMatchesResult => ({ ok: false, code: 'unknown' });
const record = (raw: unknown): raw is Record<string, unknown> =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw);
const keys = (raw: Record<string, unknown>, names: string[]) =>
  Object.keys(raw).length === names.length && names.every((name) => Object.prototype.hasOwnProperty.call(raw, name));
const uuid = (raw: unknown): raw is string => typeof raw === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw);
const validRevision = (n: number) => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER;
const court = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 2147483647;

/** Closed v1 parsing follows stages/repository.ts; move and apply may retain revision. */
export function readCallMatchesResponse(
  raw: unknown, expectedRevision: number, allowNoChange = false,
): CallMatchesResult {
  if (!validRevision(expectedRevision) || !record(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean') return unknown();
  if (raw.ok) {
    if (!keys(raw, ['version', 'ok', 'code', 'revision']) || raw.code !== 'applied' ||
      !Number.isSafeInteger(raw.revision) ||
      (raw.revision !== expectedRevision + 1 && !(allowNoChange && raw.revision === expectedRevision))) return unknown();
    return { ok: true, revision: raw.revision as number };
  }
  if (raw.code === 'conflicts') {
    if (!keys(raw, ['version', 'ok', 'code', 'conflicts']) ||
        !Array.isArray(raw.conflicts) || raw.conflicts.length < 1 || raw.conflicts.length > 64) return unknown();
    const conflicts: CallConflict[] = [];
    for (const entry of raw.conflicts) {
      if (!record(entry) || !keys(entry, ['match_id', 'court_no', 'reasons', ...('kind' in entry ? ['kind'] : [])]) ||
        ('kind' in entry && entry.kind !== 'call' && entry.kind !== 'move') || !uuid(entry.match_id) ||
        !court(entry.court_no) || !Array.isArray(entry.reasons) || entry.reasons.length === 0 ||
        !entry.reasons.every((reason) => REASONS.includes(reason)) ||
        new Set(entry.reasons).size !== entry.reasons.length) return unknown();
      conflicts.push({ matchId: entry.match_id, courtNo: entry.court_no, reasons: entry.reasons,
        ...('kind' in entry ? { kind: entry.kind as 'call' | 'move' } : {}) });
    }
    return { ok: false, code: 'conflicts', conflicts };
  }
  if (!keys(raw, ['version', 'ok', 'code']) || !FAILURES.includes(raw.code as CallFailureCode)) return unknown();
  return { ok: false, code: raw.code as CallFailureCode };
}

type CallsRpc = (
  name: 'apply_match_calls_v1' | 'call_matches_v1' | 'cancel_match_call_v1' | 'move_match_call_v1', args: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { code: string; message: string } | null }>;

async function write(
  name: Parameters<CallsRpc>[0], tournamentId: string, expectedRevision: number,
  args: Record<string, unknown>,
): Promise<CallMatchesResult> {
  if (!validRevision(expectedRevision)) return unknown();
  try {
    const client = await createClient();
    // Generated Database types predate M32; same narrow binding as stage draws.
    const rpc = client.rpc.bind(client) as unknown as CallsRpc;
    const { data, error } = await rpc(name, {
      p_tournament_id: tournamentId, p_expected_revision: expectedRevision, ...args,
    });
    if (error) return unknown();
    return readCallMatchesResponse(data, expectedRevision, name === 'move_match_call_v1' || name === 'apply_match_calls_v1');
  } catch {
    return unknown();
  }
}

export async function callMatches(
  tournamentId: string, expectedRevision: number, calls: readonly { matchId: string; courtNo: number }[],
): Promise<CallMatchesResult> {
  return write('call_matches_v1', tournamentId, expectedRevision, {
    p_calls: calls.map((call) => ({ match_id: call.matchId, court_no: call.courtNo })),
  });
}

export async function applyMatchCalls(
  tournamentId: string, expectedRevision: number,
  calls: readonly { matchId: string; courtNo: number }[],
  moves: readonly { matchId: string; courtNo: number }[],
): Promise<CallMatchesResult> {
  return write('apply_match_calls_v1', tournamentId, expectedRevision, {
    p_calls: calls.map((call) => ({ match_id: call.matchId, court_no: call.courtNo })),
    p_moves: moves.map((move) => ({ match_id: move.matchId, court_no: move.courtNo })),
  });
}

export async function cancelMatchCall(
  tournamentId: string, expectedRevision: number, matchId: string,
): Promise<CallMatchesResult> {
  return write('cancel_match_call_v1', tournamentId, expectedRevision, { p_match_id: matchId });
}

export async function moveMatchCall(
  tournamentId: string, expectedRevision: number, matchId: string, courtNo: number,
): Promise<CallMatchesResult> {
  return write('move_match_call_v1', tournamentId, expectedRevision, { p_match_id: matchId, p_court_no: courtNo });
}

const DISABLE_FAILURES: readonly Exclude<CourtDisableFailureCode, 'court_occupied' | 'unknown'>[] = [
  'no_change', 'not_found', 'invalid_payload', 'invalid_transaction_state', 'stale_revision', 'court_not_found',
];
const disableUnknown = (): SetCourtDisabledResult => ({ ok: false, code: 'unknown' });

/** Closed v1 parsing for set_court_disabled_v1; only court_occupied carries match_id. */
export function readSetCourtDisabledResponse(raw: unknown, expectedRevision: number): SetCourtDisabledResult {
  if (!validRevision(expectedRevision) || !record(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean') return disableUnknown();
  if (raw.ok) {
    if (!keys(raw, ['version', 'ok', 'code', 'revision']) || raw.code !== 'ok' ||
      raw.revision !== expectedRevision + 1) return disableUnknown();
    return { ok: true, revision: expectedRevision + 1 };
  }
  if (raw.code === 'court_occupied') {
    if (!keys(raw, ['version', 'ok', 'code', 'match_id']) || !uuid(raw.match_id)) return disableUnknown();
    return { ok: false, code: 'court_occupied', matchId: raw.match_id };
  }
  if (!keys(raw, ['version', 'ok', 'code']) ||
    !DISABLE_FAILURES.includes(raw.code as (typeof DISABLE_FAILURES)[number])) return disableUnknown();
  return { ok: false, code: raw.code as (typeof DISABLE_FAILURES)[number] };
}

type DisableRpc = (
  name: 'set_court_disabled_v1', args: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { code: string; message: string } | null }>;

/** Owner check, lock, revision CAS and occupancy all happen inside the RPC. */
export async function setCourtDisabled(
  tournamentId: string, expectedRevision: number, courtNo: number, disabled: boolean,
): Promise<SetCourtDisabledResult> {
  if (!validRevision(expectedRevision) || !court(courtNo) || typeof disabled !== 'boolean') return disableUnknown();
  try {
    const client = await createClient();
    // Generated Database types predate M33; same narrow binding as the call RPCs.
    const rpc = client.rpc.bind(client) as unknown as DisableRpc;
    const { data, error } = await rpc('set_court_disabled_v1', {
      p_tournament_id: tournamentId, p_expected_revision: expectedRevision,
      p_court_no: courtNo, p_disabled: disabled,
    });
    if (error) return disableUnknown();
    return readSetCourtDisabledResponse(data, expectedRevision);
  } catch {
    return disableUnknown();
  }
}

type DisableRow = { court_no: number };
type DisablesReader = {
  from(name: 'court_disables'): {
    select(columns: 'court_no'): {
      eq(column: 'tournament_id', id: string): {
        order(column: 'court_no'): {
          range(from: number, to: number): PromiseLike<{ data: DisableRow[] | null; error: { message: string } | null }>;
        };
      };
    };
  };
};

/** Disabled court numbers, ascending. RLS returns rows only to the owner. */
export async function listCourtDisables(tournamentId: string): Promise<number[]> {
  const client = await createClient() as unknown as DisablesReader;
  const rows = await readAllRows<DisableRow>(async (from, to) => {
    const { data, error } = await client.from('court_disables').select('court_no')
      .eq('tournament_id', tournamentId).order('court_no').range(from, to);
    if (error) throw new Error('無法讀取場地停用資料。');
    return data ?? [];
  });
  return rows.map((row) => row.court_no);
}

type CallRow = {
  match_id: string; tournament_id: string; division_id: string; court_no: number;
  original_court_no: number | null; batch_id: string; called_at: string; called_by: string;
};
type CallsReader = {
  from(name: 'match_calls'): {
    select(columns: string): {
      eq(column: 'tournament_id', id: string): {
        order(column: 'match_id'): {
          range(from: number, to: number): PromiseLike<{ data: CallRow[] | null; error: { message: string } | null }>;
        };
      };
    };
  };
};

/** RLS supplies ownership filtering; pagination preserves batches above PostgREST's cap. */
export async function listMatchCalls(tournamentId: string): Promise<MatchCall[]> {
  const client = await createClient() as unknown as CallsReader;
  const data = await readAllRows<CallRow>(async (from, to) => {
    const { data: rows, error } = await client.from('match_calls')
      .select('match_id,tournament_id,division_id,court_no,original_court_no,batch_id,called_at,called_by')
      .eq('tournament_id', tournamentId).order('match_id').range(from, to);
    if (error) throw new Error('無法讀取叫場資料。');
    return rows ?? [];
  });
  return data.map((row) => ({
    matchId: row.match_id, tournamentId: row.tournament_id, divisionId: row.division_id,
    courtNo: row.court_no, originalCourtNo: row.original_court_no, batchId: row.batch_id,
    calledAt: row.called_at, calledBy: row.called_by,
  }));
}
