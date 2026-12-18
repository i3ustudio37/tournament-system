/** Tournament lifecycle RPCs. This module must stay on the server. */

import 'server-only';

import { createClient } from '@/lib/supabase/server';

export type PublishTournamentFailureCode =
  | 'not_found'
  | 'stale_revision'
  | 'already_published'
  | 'no_schedule'
  | 'unplaced_matches'
  | 'court_time_clash'
  | 'invalid_transaction_state'
  | 'unknown';

export type CancelTournamentFailureCode =
  | 'not_found'
  | 'stale_revision'
  | 'not_published'
  | 'confirm_mismatch'
  | 'invalid_transaction_state'
  | 'unknown';

export type PublishTournamentResult =
  | { ok: true; revision: number; publishedAt: string }
  | { ok: false; code: PublishTournamentFailureCode };

export type CancelTournamentResult =
  | {
      ok: true;
      revision: number;
      clearedMatchCount: number;
      scoredMatchCount: number;
    }
  | { ok: false; code: CancelTournamentFailureCode };

const PUBLISH_FAILURE_CODES: readonly PublishTournamentFailureCode[] = [
  'not_found',
  'stale_revision',
  'already_published',
  'no_schedule',
  'unplaced_matches',
  'court_time_clash',
  'invalid_transaction_state',
];

const CANCEL_FAILURE_CODES: readonly CancelTournamentFailureCode[] = [
  'not_found',
  'stale_revision',
  'not_published',
  'confirm_mismatch',
  'invalid_transaction_state',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function isExpectedRevision(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
}

function isNextRevision(value: unknown, expectedRevision: number): value is number {
  return (
    Number.isSafeInteger(value) &&
    value === expectedRevision + 1
  );
}

function isTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;

  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetHour = match[8] === undefined ? 0 : Number(match[8]);
  const offsetMinute = match[9] === undefined ? 0 : Number(match[9]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth[month - 1] &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59 &&
    offsetHour <= 23 &&
    offsetMinute <= 59 &&
    Number.isFinite(Date.parse(value))
  );
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

export function readPublishTournamentResponse(
  raw: unknown,
  expectedRevision: number,
): PublishTournamentResult {
  if (!isExpectedRevision(expectedRevision) || !isRecord(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean') {
    return { ok: false, code: 'unknown' };
  }

  if (raw.ok) {
    if (
      !hasExactKeys(raw, ['version', 'ok', 'revision', 'publishedAt']) ||
      !isNextRevision(raw.revision, expectedRevision) ||
      !isTimestamp(raw.publishedAt)
    ) {
      return { ok: false, code: 'unknown' };
    }

    return { ok: true, revision: raw.revision, publishedAt: raw.publishedAt };
  }

  if (
    !hasExactKeys(raw, ['version', 'ok', 'code']) ||
    typeof raw.code !== 'string' ||
    !PUBLISH_FAILURE_CODES.includes(raw.code as PublishTournamentFailureCode)
  ) {
    return { ok: false, code: 'unknown' };
  }

  return { ok: false, code: raw.code as PublishTournamentFailureCode };
}

export function readCancelTournamentResponse(
  raw: unknown,
  expectedRevision: number,
): CancelTournamentResult {
  if (!isExpectedRevision(expectedRevision) || !isRecord(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean') {
    return { ok: false, code: 'unknown' };
  }

  if (raw.ok) {
    if (
      !hasExactKeys(raw, [
        'version',
        'ok',
        'revision',
        'clearedMatchCount',
        'scoredMatchCount',
      ]) ||
      !isNextRevision(raw.revision, expectedRevision) ||
      !isNonNegativeSafeInteger(raw.clearedMatchCount) ||
      !isNonNegativeSafeInteger(raw.scoredMatchCount) ||
      raw.scoredMatchCount > raw.clearedMatchCount
    ) {
      return { ok: false, code: 'unknown' };
    }

    return {
      ok: true,
      revision: raw.revision,
      clearedMatchCount: raw.clearedMatchCount,
      scoredMatchCount: raw.scoredMatchCount,
    };
  }

  if (
    !hasExactKeys(raw, ['version', 'ok', 'code']) ||
    typeof raw.code !== 'string' ||
    !CANCEL_FAILURE_CODES.includes(raw.code as CancelTournamentFailureCode)
  ) {
    return { ok: false, code: 'unknown' };
  }

  return { ok: false, code: raw.code as CancelTournamentFailureCode };
}

/** Publish the current schedule only if its revision has not changed. */
export async function publishTournamentAtomically(
  tournamentId: string,
  expectedRevision: number,
): Promise<PublishTournamentResult> {
  if (!isExpectedRevision(expectedRevision)) return { ok: false, code: 'unknown' };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('publish_tournament', {
    p_tournament_id: tournamentId,
    p_expected_revision: expectedRevision,
  });

  if (error) {
    console.error('[tournaments] atomic publish failed:', error.code, error.message);
    return { ok: false, code: 'unknown' };
  }

  return readPublishTournamentResponse(data, expectedRevision);
}

/** Clear the schedule and retain an owner-readable audit snapshot atomically. */
export async function cancelTournamentAtomically(
  tournamentId: string,
  expectedRevision: number,
  confirmName: string,
): Promise<CancelTournamentResult> {
  if (!isExpectedRevision(expectedRevision)) return { ok: false, code: 'unknown' };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('cancel_tournament', {
    p_tournament_id: tournamentId,
    p_expected_revision: expectedRevision,
    p_confirm_name: confirmName,
  });

  if (error) {
    console.error('[tournaments] atomic cancellation failed:', error.code, error.message);
    return { ok: false, code: 'unknown' };
  }

  return readCancelTournamentResponse(data, expectedRevision);
}
