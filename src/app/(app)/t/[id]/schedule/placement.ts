/** Pure placement arithmetic shared by the schedule action and focused tests. */

import { calendarDateFromTimestamp, eventTimestamp } from '@/lib/stages/mapping';
import { formatClock } from '@/lib/stages/config';
import { eventMinute } from '@/lib/stages/schedule';
import type { MatchRecord } from '@/lib/stages/types';

export function hasPublishedAdjustmentStatus(
  match: Pick<MatchRecord, 'status' | 'actualStartedAt' | 'scoreA' | 'scoreB'>,
  called: boolean,
): boolean {
  return !called && match.status === 'pending' && match.actualStartedAt == null
    && match.scoreA === null && match.scoreB === null;
}

export interface TrustedDayPlacement {
  dayIndex: number;
  scheduledAt: string;
}

/**
 * The exact values returned after a conflicting submit.
 *
 * These stay as strings because they cross the Server Action boundary and are
 * also the native form controls' values.  The action validates them again
 * before using them for a write.
 */
export interface PendingPlacement {
  courtNo: string;
  startTime: string;
}

/** Convert validated numeric input into the canonical form values we return. */
export function pendingPlacementOf(courtNo: number, startMinute: number): PendingPlacement {
  return {
    courtNo: String(courtNo),
    startTime: formatClock(startMinute),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Read a pending placement supplied through a previous action state.
 *
 * The state is serialized at the client boundary, so its TypeScript type is
 * not runtime validation.  Exact keys and canonical control strings keep a
 * malformed confirmation from falling back to the mutable form values.
 */
export function readPendingPlacement(raw: unknown): PendingPlacement | null {
  if (!isRecord(raw)) return null;

  const keys = Object.keys(raw).sort();

  if (keys.length !== 2 || keys[0] !== 'courtNo' || keys[1] !== 'startTime') return null;

  const courtNo = raw.courtNo;
  const startTime = raw.startTime;

  if (typeof courtNo !== 'string' || typeof startTime !== 'string') return null;

  // `pendingPlacementOf` always emits these forms.  Do not accept trimmed or
  // alternate spellings here: confirmation must use exactly what the server
  // returned in the warning state.
  if (!/^[1-9]\d*$/.test(courtNo)) return null;
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime)) return null;

  return { courtNo, startTime };
}

/**
 * Choose the values a submission is allowed to use.
 *
 * A normal submit supplies the freshly canonicalized form values.  A
 * confirmation deliberately ignores the current form and only accepts the
 * pending values from the previous server result.
 */
export function selectPendingPlacement(
  confirmed: boolean,
  formPlacement: PendingPlacement | null,
  previousPlacement: unknown,
): PendingPlacement | null {
  return confirmed ? readPendingPlacement(previousPlacement) : formPlacement;
}

/** Validate against the configured court numbers, which need not be contiguous. */
export function isConfiguredCourt(
  courts: readonly { courtNo: number }[],
  requestedCourtNo: number,
): boolean {
  return courts.some((court) => court.courtNo === requestedCourtNo);
}

/**
 * Keep a manually adjusted match on the day trusted from its current database
 * timestamp. The browser sends only a clock value; it never chooses a day.
 */
export function placementOnTrustedDay(
  days: readonly { date: string }[],
  trustedScheduledAt: string,
  requestedStartMinute: number,
): TrustedDayPlacement | null;
/** @deprecated Use trusted event-day rows so the current date is verified. */
export function placementOnTrustedDay(
  eventDate: string,
  trustedScheduledAt: string,
  requestedStartMinute: number,
): TrustedDayPlacement;
export function placementOnTrustedDay(
  daysOrDate: readonly { date: string }[] | string,
  trustedScheduledAt: string,
  requestedStartMinute: number,
): TrustedDayPlacement | null {
  if (typeof daysOrDate === 'string') {
    const currentMinute = eventMinute(trustedScheduledAt, daysOrDate);
    const dayIndex = Math.floor(currentMinute / 1440);

    return {
      dayIndex,
      scheduledAt: eventTimestamp(daysOrDate, dayIndex * 1440 + requestedStartMinute),
    };
  }

  const localDate = calendarDateFromTimestamp(trustedScheduledAt);
  const dayIndex = daysOrDate.findIndex((day) => day.date === localDate);

  if (dayIndex === -1) return null;

  return {
    dayIndex,
    scheduledAt: eventTimestamp(daysOrDate[dayIndex].date, requestedStartMinute),
  };
}
