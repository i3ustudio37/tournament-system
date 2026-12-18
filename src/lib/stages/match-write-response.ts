import { publicationErrorForCode } from '@/lib/tournaments/publication-errors';
import { parseTournamentId } from '@/lib/tournaments/validate';
import type { ActiveCourtOverlap, ManualMatchRef } from './schedule';

export type MatchWriteFailureCode =
  | 'not_owner'
  | 'not_found'
  | 'invalid_payload'
  | 'stale_revision'
  | 'stale_target'
  | 'blocked_dependency'
  | 'invalid_transaction_state'
  | 'tournament_published'
  | 'not_published'
  /** Never a JSON code: adjustMatchAtomically maps SQLSTATE ZC001 (M33). */
  | 'court_disabled'
  | 'unknown';

export type MatchWriteResponse =
  | { ok: true; revision: number }
  | { ok: false; code: MatchWriteFailureCode };

export type AdjustMatchWriteResponse = MatchWriteResponse
  | { ok: false; code: 'court_busy' }
  | { ok: false; code: 'court_overlap_active'; activeOverlap: ActiveCourtOverlap };

const FAILURE_CODES: readonly MatchWriteFailureCode[] = [
  'not_owner', 'not_found', 'invalid_payload', 'stale_revision', 'stale_target',
  'blocked_dependency', 'invalid_transaction_state', 'tournament_published',
  'not_published',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function manualMatchRef(value: unknown): ManualMatchRef | null {
  if (!isRecord(value)) return null;
  const hasId = Object.hasOwn(value, 'match_id');
  if (!hasExactKeys(value, ['stage_id', 'match_key', ...(hasId ? ['match_id'] : [])])) return null;
  const stageId = parseTournamentId(value.stage_id);
  const matchId = hasId ? parseTournamentId(value.match_id) : undefined;
  const matchKey = value.match_key;
  return stageId === null || matchId === null || typeof matchKey !== 'string'
    || matchKey.length < 1 || matchKey.length > 128 || matchKey.includes('\0')
    ? null : { stageId, matchKey, matchId };
}

export function parseActiveCourtOverlap(raw: unknown, versioned = false): ActiveCourtOverlap | null {
  if (!isRecord(raw) || raw.ok !== false || raw.code !== 'court_overlap_active'
    || (versioned && raw.version !== 1)
    || !hasExactKeys(raw, ['ok', 'code', 'match', 'other_match', 'blocked_matches', ...(versioned ? ['version'] : [])])) return null;
  const match = manualMatchRef(raw.match);
  const other = manualMatchRef(raw.other_match);
  if (!match || !other || (match.stageId === other.stageId && match.matchKey === other.matchKey)
    || !Array.isArray(raw.blocked_matches) || raw.blocked_matches.length < 1 || raw.blocked_matches.length > 2) return null;
  const blocked: ActiveCourtOverlap['blocked'] = [];
  for (const row of raw.blocked_matches) {
    if (!isRecord(row) || !hasExactKeys(row, ['match_id', 'called', 'started'])
      || typeof row.called !== 'boolean' || typeof row.started !== 'boolean' || !(row.called || row.started)) return null;
    const matchId = parseTournamentId(row.match_id);
    if (!matchId || (matchId !== match.matchId && matchId !== other.matchId) || blocked.some((entry) => entry.matchId === matchId)) return null;
    blocked.push({ matchId, called: row.called, started: row.started });
  }
  return { match, other, blocked };
}

export function readAdjustMatchWriteResponse(raw: unknown, expectedRevision: number): AdjustMatchWriteResponse {
  if (Number.isSafeInteger(expectedRevision) && expectedRevision >= 0 && expectedRevision < Number.MAX_SAFE_INTEGER) {
    const activeOverlap = parseActiveCourtOverlap(raw, true);
    if (activeOverlap) return { ok: false, code: 'court_overlap_active', activeOverlap };
    if (isRecord(raw) && raw.version === 1 && raw.ok === false && raw.code === 'court_busy'
      && hasExactKeys(raw, ['version', 'ok', 'code'])) return { ok: false, code: 'court_busy' };
  }
  return readMatchWriteResponse(raw, expectedRevision);
}

/** Shared closed response shape for adjust_match_v1 and apply_advancement_v1. */
export function readMatchWriteResponse(raw: unknown, expectedRevision: number): MatchWriteResponse {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0
    || expectedRevision >= Number.MAX_SAFE_INTEGER
    || !isRecord(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean') {
    return { ok: false, code: 'unknown' };
  }

  if (raw.ok) {
    return hasExactKeys(raw, ['version', 'ok', 'revision'])
      && Number.isSafeInteger(raw.revision)
      && raw.revision === expectedRevision + 1
      ? { ok: true, revision: raw.revision as number }
      : { ok: false, code: 'unknown' };
  }

  return hasExactKeys(raw, ['version', 'ok', 'code'])
    && typeof raw.code === 'string'
    && FAILURE_CODES.includes(raw.code as MatchWriteFailureCode)
    ? { ok: false, code: raw.code as MatchWriteFailureCode }
    : { ok: false, code: 'unknown' };
}

export function matchWriteError(code: MatchWriteFailureCode, kind: 'adjust' | 'advance'): string {
  const publicationError = publicationErrorForCode(code);
  if (publicationError !== null) return publicationError;
  if (code === 'stale_revision' || code === 'stale_target') {
    return kind === 'adjust'
      ? '這場比賽剛剛被其他分頁更新，請重新整理後再試一次。'
      : '賽程已變更，請重新整理後再排定出賽隊伍。';
  }
  if (code === 'blocked_dependency') {
    return '後續比賽已有紀錄，無法安全更換出賽隊伍。請重新整理後確認比分。';
  }
  return '儲存失敗，請稍後再試一次。';
}
