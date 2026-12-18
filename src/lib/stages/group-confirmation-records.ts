import type { GroupConfirmationRecord, GroupRank } from './group-confirmation';
import { matchWriteError } from './match-write-response';
import { CONFIRMATION_SUBMITTED } from './group-confirmation';

export function readGroupConfirmation(raw: unknown): GroupConfirmationRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.stage_id !== 'string' || !Number.isSafeInteger(r.group_no) || (r.group_no as number) < 0
    || typeof r.legacy !== 'boolean' || typeof r.confirmed_at !== 'string') return null;
  if (r.legacy ? r.ranking !== null : !Array.isArray(r.ranking) || r.ranking.length === 0 || !r.ranking.every(v =>
    v && typeof v === 'object' && typeof v.teamId === 'string' && Number.isSafeInteger(v.rank) && v.rank > 0)) return null;
  return { stageId: r.stage_id, groupNo: r.group_no as number, ranking: r.ranking as GroupRank[] | null, legacy: r.legacy, confirmedAt: r.confirmed_at };
}
export type ConfirmationStatus = 'ok' | 'not_found' | 'stale_revision' | 'invalid_transaction_state' | 'not_published' | 'invalid_format' | 'invalid_group' | 'invalid_ranking' | 'advancement_submitted' | 'unknown';
export function readConfirmationResult(raw: unknown, expected: number): { status: ConfirmationStatus; revision?: number } {
  if (!raw || typeof raw !== 'object') return { status: 'unknown' };
  const r = raw as Record<string, unknown>;
  if (r.status === 'ok') return r.revision === expected + 1 ? { status: 'ok', revision: r.revision as number } : { status: 'unknown' };
  return ['not_found', 'stale_revision', 'invalid_transaction_state', 'not_published', 'invalid_format', 'invalid_group', 'invalid_ranking', 'advancement_submitted'].includes(String(r.status))
    ? { status: r.status as ConfirmationStatus } : { status: 'unknown' };
}
export function confirmationError(status: ConfirmationStatus): string | null {
  if (status === 'ok') return null;
  if (status === 'advancement_submitted') return CONFIRMATION_SUBMITTED;
  if (status === 'stale_revision') return matchWriteError('stale_revision', 'advance');
  return '儲存失敗，請稍後再試一次。';
}
