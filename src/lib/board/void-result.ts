import { MOVED_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { writeEndScores, type EndScore } from '@/lib/stages/results';
import type { MatchStatus } from '@/lib/stages/types';
import { shortMatchNo, type BoardMatch } from './model';
import { rollbackFailureMessage } from './rollback-correction';

/** M47 「取消賽果」 copy. Every operator-facing string lives here. */
export const VOID_COPY = {
  action: '取消賽果',
  title: '取消賽果？',
  check: '我確定這場賽果作廢',
  confirm: '取消賽果',
  back: '返回',
  blocked: (list: string) => `後面的比賽已有賽果，請先取消：${list}`,
  blockedLead: '後面的比賽已有賽果，請先取消：',
  advancementSubmitted: '這個階段的晉級已送出，請先到「晉級處理」撤回。',
  teamWithdrawn: '這場有隊伍已退賽，請先恢復參賽。',
  unsupportedFormat: '循環賽與瑞士制無法取消賽果，請用「更正比分」。',
  notDone: '這場尚無賽果。',
} as const;

export interface VoidExpected {
  id: string; tournamentId: string; divisionId: string; stageId: string; matchKey: string;
  teamAId: string | null; teamBId: string | null; scoreA: number | null; scoreB: number | null;
  endScores: readonly EndScore[] | null; status: MatchStatus; actualStartedAt: string | null;
}
export interface VoidBlockedMatch { match_id: string; match_no: number | null; stage_id: string }
export type VoidRefusalCode = 'stale_revision' | 'stale_target' | 'not_done' | 'unsupported_format' | 'team_withdrawn'
  | 'advancement_submitted' | 'not_owner' | 'not_published' | 'invalid_payload' | 'invalid_transaction_state'
  | 'version_exhausted' | 'unsupported_graph' | 'unknown';
export type VoidResult =
  | { ok: true; code: 'applied'; revision: number; clearedCount: number }
  | { ok: false; code: 'blocked_dependency'; blocked: VoidBlockedMatch[]; truncated: boolean }
  | { ok: false; code: VoidRefusalCode };

/** The wire shape of public.void_match_result_v1's p_expected (closed key set). */
export function voidExpectedPayload(e: VoidExpected) {
  return {
    id: e.id, tournament_id: e.tournamentId, division_id: e.divisionId, stage_id: e.stageId, match_key: e.matchKey,
    team_a_id: e.teamAId, team_b_id: e.teamBId, score_a: e.scoreA, score_b: e.scoreB,
    end_scores: e.endScores === null ? null : writeEndScores(e.endScores), status: e.status,
    actual_started_at: e.actualStartedAt,
  };
}
export function voidExpectedFromMatch(match: BoardMatch, tournamentId: string): VoidExpected | null {
  if (match.divisionId === null) return null;
  return { id: match.id, tournamentId, divisionId: match.divisionId, stageId: match.stageId, matchKey: match.matchKey,
    teamAId: match.teamAId, teamBId: match.teamBId, scoreA: match.scoreA, scoreB: match.scoreB,
    endScores: match.endScores, status: match.status, actualStartedAt: match.actualStartedAt ?? null };
}

const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const integer = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const REFUSALS: readonly string[] = ['stale_revision', 'stale_target', 'not_done', 'unsupported_format', 'team_withdrawn',
  'advancement_submitted', 'not_owner', 'not_published', 'invalid_payload', 'invalid_transaction_state',
  'version_exhausted', 'unsupported_graph'];

/** Anything not exactly in the RPC's contract is `unknown`, never guessed. */
export function readVoidResult(raw: unknown): VoidResult {
  if (!record(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean') return { ok: false, code: 'unknown' };
  if (raw.ok) {
    return raw.code === 'applied' && integer(raw.revision) && integer(raw.cleared_count)
      ? { ok: true, code: 'applied', revision: raw.revision, clearedCount: raw.cleared_count } : { ok: false, code: 'unknown' };
  }
  if (raw.code === 'blocked_dependency') {
    const blocked = raw.blocked;
    if (!Array.isArray(blocked) || blocked.length === 0 || blocked.length > 8 || typeof raw.truncated !== 'boolean'
      || !blocked.every((b) => record(b) && uuid(b.match_id) && uuid(b.stage_id) && (b.match_no === null || integer(b.match_no)))) {
      return { ok: false, code: 'unknown' };
    }
    return { ok: false, code: 'blocked_dependency', truncated: raw.truncated,
      blocked: blocked.map((b) => ({ match_id: b.match_id, match_no: b.match_no, stage_id: b.stage_id }) as VoidBlockedMatch) };
  }
  return REFUSALS.includes(String(raw.code)) ? { ok: false, code: raw.code as VoidRefusalCode } : { ok: false, code: 'unknown' };
}

/** Structural view of the user-scoped Supabase client; the server action passes its own client. */
export interface VoidRpcClient {
  rpc(fn: 'void_match_result_v1', args: { p_tournament_id: string; p_match_id: string; p_expected: ReturnType<typeof voidExpectedPayload>; p_revision: number }):
    PromiseLike<{ data: unknown; error: unknown }>;
}
export async function callVoidMatchResult(client: VoidRpcClient, tournamentId: string, expected: VoidExpected, revision: number): Promise<VoidResult> {
  try {
    const { data, error } = await client.rpc('void_match_result_v1', {
      p_tournament_id: tournamentId, p_match_id: expected.id, p_expected: voidExpectedPayload(expected), p_revision: revision,
    });
    return error ? { ok: false, code: 'unknown' } : readVoidResult(data);
  } catch { return { ok: false, code: 'unknown' }; }
}

/** Names come from the board the operator is looking at, never from the RPC. */
export function voidBlockedLabels(blocked: readonly VoidBlockedMatch[], matches: readonly BoardMatch[]): string[] {
  return blocked.map((b) => {
    const m = matches.find((x) => x.id === b.match_id);
    return m ? `${m.stageName} ${shortMatchNo(m)} ${m.teamA}－${m.teamB}`.replace(/\s+/g, ' ').trim()
      : b.match_no === null ? '—' : `#${b.match_no}`;
  });
}
/** The in-dialog notice for a refusal the operator resolves elsewhere; null for other results. */
export interface VoidBlockedRow { id: string; matchNo: string; match: BoardMatch | null }
/** Blocking matches as schedule rows, latest match first: that is the order to cancel them in. */
export function voidBlockedRows(result: VoidResult, matches: readonly BoardMatch[]): VoidBlockedRow[] | null {
  if (result.ok || result.code !== 'blocked_dependency') return null;
  return [...result.blocked].sort((x, y) => (y.match_no ?? -1) - (x.match_no ?? -1)).map((b) => {
    const match = matches.find((x) => x.id === b.match_id) ?? null;
    return { id: b.match_id, match, matchNo: match ? shortMatchNo(match) : b.match_no === null ? '—' : `#${b.match_no}` };
  });
}
export function voidBlockedMessage(result: VoidResult, matches: readonly BoardMatch[]): string | null {
  if (result.ok) return null;
  if (result.code === 'blocked_dependency') {
    return VOID_COPY.blocked(voidBlockedLabels(result.blocked, matches).join('、') + (result.truncated ? '…' : ''));
  }
  if (result.code === 'advancement_submitted') return VOID_COPY.advancementSubmitted;
  if (result.code === 'team_withdrawn') return VOID_COPY.teamWithdrawn;
  if (result.code === 'unsupported_format') return VOID_COPY.unsupportedFormat;
  if (result.code === 'not_done') return VOID_COPY.notDone;
  return null;
}
/** Reuses the rollback path's sentences for every non-notice failure. */
export function voidFailureMessage(code: VoidRefusalCode | 'blocked_dependency'): string {
  if (code === 'stale_revision' || code === 'stale_target') return MOVED_ERROR;
  if (code === 'not_owner' || code === 'not_published' || code === 'invalid_payload' || code === 'invalid_transaction_state'
    || code === 'version_exhausted' || code === 'unsupported_graph' || code === 'unknown') return rollbackFailureMessage(code);
  return rollbackFailureMessage('unknown');
}
export function canConfirmVoid(checked: boolean, blocked: boolean, busy: boolean): boolean {
  return checked && !blocked && !busy;
}
