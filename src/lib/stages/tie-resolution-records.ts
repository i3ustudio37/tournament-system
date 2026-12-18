/**
 * Tie resolutions (#19): pure shapes, row parsing and RPC response parsing.
 *
 * Kept free of `@supabase` and `server-only` so the public contract
 * (`src/lib/public/contract`) can take records as data. Database access lives
 * in `./tie-resolutions`.
 */

import {
  TIE_RESOLUTION_METHODS,
  type TieResolution,
  type TieResolutionMethod,
} from '@/lib/engine';

export type TieResolutionScope = 'group' | 'cross_group';

export interface TieResolutionRecord {
  id: string;
  stageId: string;
  /** Null for an ungrouped stage's table or a cross-group comparison. */
  groupNo: number | null;
  scope: TieResolutionScope;
  /** Finishing order, 2–8 teams. */
  teamIds: string[];
  method: TieResolutionMethod;
  /** Owner-only; `null` on public reads. */
  note: string | null;
  createdAt: string;
}

export const TIE_RESOLUTION_NOTE_MAX_LENGTH = 200;
export const TIE_RESOLUTION_MIN_TEAMS = 2;
export const TIE_RESOLUTION_MAX_TEAMS = 8;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A stored row, or `null` when it is not one this build can read. */
export function readTieResolutionRow(raw: unknown): TieResolutionRecord | null {
  if (!isRecord(raw)) return null;
  const { id, stage_id, group_no, scope, team_ids, method, note, created_at } = raw;
  if (
    typeof id !== 'string' ||
    typeof stage_id !== 'string' ||
    !(group_no === null || (Number.isSafeInteger(group_no) && (group_no as number) > 0)) ||
    (scope !== 'group' && scope !== 'cross_group') ||
    !Array.isArray(team_ids) ||
    team_ids.length < TIE_RESOLUTION_MIN_TEAMS ||
    team_ids.length > TIE_RESOLUTION_MAX_TEAMS ||
    !team_ids.every((teamId) => typeof teamId === 'string') ||
    new Set(team_ids).size !== team_ids.length ||
    !TIE_RESOLUTION_METHODS.includes(method as TieResolutionMethod) ||
    !(note === undefined || note === null || typeof note === 'string') ||
    typeof created_at !== 'string'
  ) {
    return null;
  }
  return {
    id,
    stageId: stage_id,
    groupNo: group_no as number | null,
    scope,
    teamIds: [...(team_ids as string[])],
    method: method as TieResolutionMethod,
    note: (note as string | null | undefined) ?? null,
    createdAt: created_at,
  };
}

/**
 * The records that may order one table's ties: same stage, same scope, and
 * the same group (`null` for an ungrouped table).
 */
export function tieResolutionsFor(
  records: readonly TieResolutionRecord[],
  stageId: string,
  scope: TieResolutionScope,
  groupNo: number | null,
): TieResolution[] {
  return records
    .filter((r) => r.stageId === stageId && r.scope === scope && r.groupNo === groupNo)
    .map((r) => ({ teamIds: [...r.teamIds], method: r.method }));
}

// ---------------------------------------------------------------------------
// RPC responses
// ---------------------------------------------------------------------------

export type RecordTieResolutionFailureCode =
  | 'not_owner'
  | 'invalid_transaction_state'
  | 'stale_revision'
  | 'invalid_input'
  | 'note_too_long'
  | 'wrong_stage'
  | 'not_round_robin'
  | 'wrong_group'
  | 'team_not_in_stage'
  | 'stage_incomplete'
  | 'advancement_submitted'
  | 'too_many'
  | 'unknown';

export type DeleteTieResolutionFailureCode =
  | 'not_owner'
  | 'invalid_transaction_state'
  | 'stale_revision'
  | 'not_found'
  | 'advancement_submitted'
  | 'unknown';

const RECORD_CODES: readonly RecordTieResolutionFailureCode[] = [
  'not_owner',
  'invalid_transaction_state',
  'stale_revision',
  'invalid_input',
  'note_too_long',
  'wrong_stage',
  'not_round_robin',
  'wrong_group',
  'team_not_in_stage',
  'stage_incomplete',
  'advancement_submitted',
  'too_many',
];

const DELETE_CODES: readonly DeleteTieResolutionFailureCode[] = [
  'not_owner',
  'invalid_transaction_state',
  'stale_revision',
  'not_found',
  'advancement_submitted',
];

export type RecordTieResolutionResult =
  | { ok: true; revision: number; id: string }
  | { ok: false; code: RecordTieResolutionFailureCode };

export type DeleteTieResolutionResult =
  | { ok: true; revision: number }
  | { ok: false; code: DeleteTieResolutionFailureCode };

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, i) => key === expected[i]);
}

export function isExpectedRevision(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < Number.MAX_SAFE_INTEGER;
}

function failure<C extends string>(
  raw: Record<string, unknown>,
  codes: readonly C[],
): { ok: false; code: C | 'unknown' } {
  return hasExactKeys(raw, ['version', 'ok', 'code']) && codes.includes(raw.code as C)
    ? { ok: false, code: raw.code as C }
    : { ok: false, code: 'unknown' };
}

export function readRecordTieResolutionResponse(
  raw: unknown,
  expectedRevision: number,
): RecordTieResolutionResult {
  if (!isExpectedRevision(expectedRevision) || !isRecord(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean') {
    return { ok: false, code: 'unknown' };
  }
  if (!raw.ok) return failure(raw, RECORD_CODES);
  if (
    !hasExactKeys(raw, ['version', 'ok', 'revision', 'id']) ||
    raw.revision !== expectedRevision + 1 ||
    typeof raw.id !== 'string'
  ) {
    return { ok: false, code: 'unknown' };
  }
  return { ok: true, revision: raw.revision as number, id: raw.id };
}

export function readDeleteTieResolutionResponse(
  raw: unknown,
  expectedRevision: number,
): DeleteTieResolutionResult {
  if (!isExpectedRevision(expectedRevision) || !isRecord(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean') {
    return { ok: false, code: 'unknown' };
  }
  if (!raw.ok) return failure(raw, DELETE_CODES);
  if (!hasExactKeys(raw, ['version', 'ok', 'revision']) || raw.revision !== expectedRevision + 1) {
    return { ok: false, code: 'unknown' };
  }
  return { ok: true, revision: raw.revision as number };
}

/** Organizer-facing text for a refused write. */
export const TIE_RESOLUTION_ERRORS: Record<
  RecordTieResolutionFailureCode | DeleteTieResolutionFailureCode,
  string
> = {
  not_owner: '找不到這個賽事，或你沒有權限。',
  invalid_transaction_state: '儲存失敗，請重新整理後再試一次。',
  stale_revision: '無法儲存加賽結果，賽事資料已更新。請重新整理後確認結果。',
  invalid_input: '加賽結果的內容不正確，請重新選擇隊伍順序。',
  note_too_long: `備註最多 ${TIE_RESOLUTION_NOTE_MAX_LENGTH} 個字。`,
  wrong_stage: '找不到這個階段。',
  not_round_robin: '只有循環賽與瑞士制階段可以記錄加賽結果。',
  wrong_group: '這些隊伍不在同一張積分榜上。',
  team_not_in_stage: '有隊伍不屬於這個階段。',
  stage_incomplete: '這組還有比賽沒打完，打完後才能記錄加賽結果。',
  advancement_submitted: '晉級已送出，加賽結果無法再修改。',
  too_many: '這個階段的加賽結果已達上限，無法再新增。',
  not_found: '這筆加賽結果已被刪除，請重新整理頁面。',
  unknown: '儲存失敗，請稍後再試一次。',
};
