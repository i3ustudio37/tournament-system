import type { ManualRanking } from '@/lib/engine/manual-ranking';
import { readConfirmationResult, confirmationError } from './group-confirmation-records';

export interface ManualRankingRecord extends ManualRanking { stageId: string }
export function readManualRanking(raw: unknown): ManualRankingRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.stage_id !== 'string' || !Number.isSafeInteger(r.group_no) || (r.group_no as number) < 0
    || !Array.isArray(r.team_ids) || !r.team_ids.length || !r.team_ids.every(id => typeof id === 'string')
    || new Set(r.team_ids).size !== r.team_ids.length || !Array.isArray(r.basis) || !r.basis.length
    || !r.basis.every(block => Array.isArray(block) && block.length > 0 && block.every(id => typeof id === 'string'))) return null;
  return { stageId: r.stage_id, groupNo: r.group_no as number, teamIds: r.team_ids, basis: r.basis };
}
export function readManualRankingResult(raw: unknown, expected: number): { status: ReturnType<typeof readConfirmationResult>['status'] | 'basis_mismatch'; revision?: number } {
  if (raw && typeof raw === 'object' && 'status' in raw && raw.status === 'basis_mismatch') return { status: 'basis_mismatch' as const };
  return readConfirmationResult(raw, expected);
}
export function manualRankingError(status: ReturnType<typeof readManualRankingResult>['status']) {
  return status === 'basis_mismatch' ? confirmationError('stale_revision') : confirmationError(status);
}
