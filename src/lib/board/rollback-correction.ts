import { ADVANCEMENT_INCOMPLETE_ERROR, MOVED_ERROR, NO_SCORE_CHANGE_ERROR, NOT_STARTABLE_ERROR, SCORE_GRAPH_ERROR, UNKNOWN_SCORE_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { NOT_PUBLISHED_ERROR } from '@/lib/tournaments/publication-errors';
import { matchOutcomeSlotLabel } from '@participant/model/slot-label';
import type { BoardMatch } from './model';
import { RANK_CONFIRM_COPY } from './rank-confirm';

export type RollbackSlot = { kind: 'team'; team_id: string } | { kind: 'winner_of' | 'loser_of'; match_no: number };
export interface RollbackVoid {
  match_id: string; match_key: string; match_no: number; team_a_id: string; team_b_id: string;
  score_a: number | null; score_b: number | null; status: 'playing' | 'done' | 'pending'; court_no: number | null;
  depth: number; next_a: RollbackSlot; next_b: RollbackSlot;
}
export interface RollbackPreview { revision: number; voids: RollbackVoid[]; moved: { match_id: string; match_key: string; match_no: number; changed: ('a' | 'b')[] }[] }
export type RollbackResult = ({ ok: true; code: 'preview' } & RollbackPreview)
  | { ok: true; code: 'applied'; revision: number; voidedCount: number; updatedMatchCount: number }
  | { ok: false; code: 'group_confirmation'; error: string }
  | ({ ok: false; code: 'stale_cascade' } & RollbackPreview)
  | { ok: false; code: 'invalid_payload' | 'not_owner' | 'stale_target' | 'invalid_transaction_state' | 'version_exhausted' | 'not_published' | 'no_change' | 'unsupported_graph' | 'unsupported_cascade' | 'blocked_next_stage' | 'advancement_tie' | 'advancement_incomplete' | 'no_cascade' | 'unknown' };
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const integer = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
function slot(v: unknown): v is RollbackSlot {
  return record(v) && (v.kind === 'team' ? uuid(v.team_id) : (v.kind === 'winner_of' || v.kind === 'loser_of') && integer(v.match_no));
}
/** Reject an unknown source rather than guessing a label for the confirmation. */
export function readRollbackResult(raw: unknown): RollbackResult {
  const unknown: RollbackResult = { ok: false, code: 'unknown' };
  if (!record(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean') return unknown;
  if ((raw.ok && raw.code === 'preview') || (!raw.ok && raw.code === 'stale_cascade')) {
    if (!integer(raw.revision) || !Array.isArray(raw.voids) || (raw.code === 'preview' && !raw.voids.length) || !Array.isArray(raw.moved)
      || !raw.voids.every((v) => record(v) && uuid(v.match_id) && typeof v.match_key === 'string'
        && integer(v.match_no) && uuid(v.team_a_id) && uuid(v.team_b_id) && slot(v.next_a) && slot(v.next_b)
        && integer(v.depth) && v.depth > 0 && ['playing', 'done', 'pending'].includes(String(v.status))
        && (v.score_a === null || integer(v.score_a)) && (v.score_b === null || integer(v.score_b))
        && (v.court_no === null || integer(v.court_no)))
      || !raw.moved.every((v) => record(v) && uuid(v.match_id) && typeof v.match_key === 'string'
        && integer(v.match_no) && Array.isArray(v.changed) && v.changed.length > 0 && v.changed.every((s) => s === 'a' || s === 'b'))) return unknown;
    return raw as unknown as RollbackResult;
  }
  if (raw.ok && raw.code === 'applied' && integer(raw.revision) && integer(raw.voided_count) && integer(raw.updated_match_count)) {
    return { ok: true, code: 'applied', revision: raw.revision, voidedCount: raw.voided_count, updatedMatchCount: raw.updated_match_count };
  }
  const codes = ['invalid_payload', 'not_owner', 'stale_target', 'invalid_transaction_state', 'version_exhausted', 'not_published', 'no_change', 'unsupported_graph', 'unsupported_cascade', 'blocked_next_stage', 'advancement_tie', 'advancement_incomplete', 'no_cascade'];
  return !raw.ok && codes.includes(String(raw.code)) ? raw as unknown as RollbackResult : unknown;
}
export function rollbackTeamName(id: string, matches: readonly BoardMatch[]): string | null {
  for (const m of matches) { if (m.teamAId === id) return m.teamA; if (m.teamBId === id) return m.teamB; }
  return null;
}
export function rollbackSlotLabel(source: RollbackSlot, matches: readonly BoardMatch[]): string | null {
  return source.kind === 'team' ? rollbackTeamName(source.team_id, matches)
    : matchOutcomeSlotLabel(source.match_no, source.kind === 'winner_of' ? 'winner' : 'loser');
}
export function rollbackRows(preview: RollbackPreview, matches: readonly BoardMatch[]) {
  const rows = preview.voids.map((v) => {
    const a = rollbackTeamName(v.team_a_id, matches), b = rollbackTeamName(v.team_b_id, matches);
    const nextA = rollbackSlotLabel(v.next_a, matches), nextB = rollbackSlotLabel(v.next_b, matches);
    if (a === null || b === null || nextA === null || nextB === null) return null;
    return { id: v.match_id, matchNo: `#${v.match_no}`, teamA: a, teamB: b, score: v.status === 'playing' ? '進行中' : `${v.score_a}：${v.score_b}`,
      detail: `→ ${v.status === 'playing' ? '中止' : '比分作廢'}，改由 ${nextA}－${nextB} 重打`, cascade: v.depth > 1 };
  });
  return rows.every((r) => r !== null) ? rows : null;
}
export function canApplyRollback(preview: RollbackPreview | null, checked: boolean, busy: boolean): boolean {
  return preview !== null && preview.voids.length > 0 && checked && !busy;
}

/** Reuse existing score-failure copy; no new operator-facing sentences. */
export function rollbackFailureMessage(code: RollbackResult['code']): string {
  if (code === 'unknown') return UNKNOWN_SCORE_ERROR;
  if (code === 'stale_target' || code === 'stale_cascade') return MOVED_ERROR;
  if (code === 'no_change' || code === 'no_cascade') return NO_SCORE_CHANGE_ERROR;
  if (code === 'not_published') return NOT_PUBLISHED_ERROR;
  if (code === 'unsupported_graph' || code === 'unsupported_cascade') return SCORE_GRAPH_ERROR;
  if (code === 'invalid_payload') return NOT_STARTABLE_ERROR;
  // #496 ②: the rollback path cannot reseat in place; the next stage is unwound whole.
  if (code === 'blocked_next_stage' || code === 'advancement_tie') return RANK_CONFIRM_COPY.fullUnwind;
  if (code === 'advancement_incomplete') return ADVANCEMENT_INCOMPLETE_ERROR;
  return '無法儲存，請稍後再試。';
}
