/**
 * Pure display and draft helpers for the division card board (#2).
 *
 * Calendar dates are split, never parsed into a `Date` in the viewer's zone
 * (see `@/lib/tournaments/format`); the weekday comes from a UTC date built
 * from those parts, so it is the same for every viewer.
 */

import { areAdjacentEventDates } from '@participant/model/event-day-title';
import { formatClockMinute, parseClockText } from '@/lib/clock-text';
import {
  PLACEHOLDER_DIVISION_NAME,
  divisionIncompleteReason,
  isDivisionSetupComplete,
  isPlaceholderDivisionName,
  nextPlaceholderDivisionName,
} from './placeholder';
import type { Court, Division, EventDay } from './types';
import { ALLOCATION_ERRORS, dayWindowSetError } from './validate';

export {
  PLACEHOLDER_DIVISION_NAME,
  divisionIncompleteReason,
  isDivisionSetupComplete,
  isPlaceholderDivisionName,
  nextPlaceholderDivisionName,
};

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

/** `2026-10-10` → `10/10`. Unrecognised input is returned as-is. */
export function shortDate(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return match ? `${Number(match[2])}/${Number(match[3])}` : date;
}

/** `2026-10-10` → `10/10（六）`. */
export function shortDateWithWeekday(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  const weekday = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay();
  return `${shortDate(date)}（${WEEKDAYS[weekday]}）`;
}

type DayRow = Division['dayWindows'][number];

const isWholeDayRow = (row: DayRow) => row.startMinute === null && row.endMinute === null;

/**
 * The windows a division uses on one day, in time order, with a one-sided row
 * filled from the venue hours (same as SQL `coalesce`). Empty means 整天: no
 * row, or only the both-null row.
 */
function dayWindowsOf(division: Pick<Division, 'dayWindows'>, day: EventDay): { start: number; end: number }[] {
  const rows = division.dayWindows.filter((entry) => entry.eventDayId === day.id);
  if (rows.every(isWholeDayRow)) return [];
  return rows
    .map((row) => ({ start: row.startMinute ?? day.startMinute, end: row.endMinute ?? day.endMinute }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * One line for a card's 比賽日 row: `10/10–10/11（2 天）` for whole days in a
 * row; otherwise day by day, with each day's windows listed
 * (`10/10 08:00–10:00、13:00–15:00；10/11 整天`); `尚未分配` when no day is
 * selected.
 */
export function divisionDaysSummary(division: Pick<Division, 'dayIndexes' | 'dayWindows'>, days: readonly EventDay[]): string {
  const selected = division.dayIndexes
    .map((index) => days[index])
    .filter((day): day is EventDay => day !== undefined)
    .sort((a, b) => a.dayOrder - b.dayOrder);
  if (selected.length === 0) return '尚未分配';

  const perDay = selected.map((day) => ({ day, windows: dayWindowsOf(division, day) }));
  const anyCustom = perDay.some((entry) => entry.windows.length > 0);

  const consecutive = selected.every((day, index) =>
    index === 0 || areAdjacentEventDates(selected[index - 1].date, day.date),
  );
  if (!anyCustom) {
    if (selected.length > 1 && consecutive) {
      return `${shortDate(selected[0].date)}–${shortDate(selected[selected.length - 1].date)}（${selected.length} 天）`;
    }
    return perDay.map((entry) => shortDate(entry.day.date)).join('、');
  }
  return perDay.map(({ day, windows }) => windows.length === 0
    ? `${shortDate(day.date)} 整天`
    : `${shortDate(day.date)} ${windows.map((w) => `${formatClockMinute(w.start)}–${formatClockMinute(w.end)}`).join('、')}`).join('；');
}

export interface DraftWindow { start: string; end: string }

export interface DivisionDraft {
  name: string;
  courtIds: string[];
  dayIds: string[];
  /** Typed windows per day id; an empty list means 整天 (the venue's opening hours). */
  windows: Record<string, DraftWindow[]>;
}

/** The dialog's starting draft: the division as stored, or everything for a new one. */
export function initialDivisionDraft(
  division: Division | null,
  courts: readonly { id: string; courtNo: number }[],
  days: readonly EventDay[],
): DivisionDraft {
  if (division === null) {
    return {
      name: '',
      courtIds: courts.map((court) => court.id),
      dayIds: days.map((day) => day.id),
      windows: Object.fromEntries(days.map((day) => [day.id, []])),
    };
  }
  return {
    name: division.name,
    courtIds: courts.filter((court) => division.courtNos.includes(court.courtNo)).map((court) => court.id),
    dayIds: division.dayIndexes.flatMap((index) => days[index]?.id ?? []),
    windows: Object.fromEntries(days.map((day) => [day.id, dayWindowsOf(division, day).map((window) => ({
      start: formatClockMinute(window.start),
      end: formatClockMinute(window.end),
    }))])),
  };
}

function windowKey(text: string, allowEndOfDay: boolean): string {
  if (text.trim() === '') return '';
  const minute = parseClockText(text, { allowEndOfDay });
  return minute === null ? `?${text.trim()}` : String(minute);
}

/** Whether saving would change days, courts or windows (not just the name). */
export function allocationChanged(before: DivisionDraft, after: DivisionDraft): boolean {
  const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));
  if (!sameSet(before.courtIds, after.courtIds) || !sameSet(before.dayIds, after.dayIds)) return true;
  return after.dayIds.some((id) => {
    const a = before.windows[id] ?? [];
    const b = after.windows[id] ?? [];
    return a.length !== b.length
      || a.some((window, index) => windowKey(window.start, false) !== windowKey(b[index].start, false)
        || windowKey(window.end, true) !== windowKey(b[index].end, true));
  });
}

/**
 * Per-day message for the draft as typed, shown next to that day's windows.
 * Same rules as the server (`validateDivisionResourceSelection`), so a problem
 * is caught before the request; the server still re-checks.
 */
export function draftWindowErrors(draft: DivisionDraft, days: readonly EventDay[]): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const day of days) {
    if (!draft.dayIds.includes(day.id)) continue;
    const windows = draft.windows[day.id] ?? [];
    const parsed: { startMinute: number | null; endMinute: number | null }[] = [];
    let message: string | null = null;
    for (const window of windows) {
      const startMinute = window.start.trim() === '' ? null : parseClockText(window.start, { allowEndOfDay: false });
      const endMinute = window.end.trim() === '' ? null : parseClockText(window.end, { allowEndOfDay: true });
      if (window.start.trim() !== '' && startMinute === null) { message = ALLOCATION_ERRORS.start; break; }
      if (window.end.trim() !== '' && endMinute === null) { message = ALLOCATION_ERRORS.end; break; }
      parsed.push({ startMinute, endMinute });
    }
    message ??= dayWindowSetError(parsed);
    if (message === null) {
      for (const { startMinute, endMinute } of parsed) {
        const start = startMinute ?? day.startMinute;
        const end = endMinute ?? day.endMinute;
        if (start < day.startMinute || end > day.endMinute) { message = ALLOCATION_ERRORS.bounds; break; }
        if (end <= start) { message = ALLOCATION_ERRORS.order; break; }
      }
    }
    if (message !== null) errors[day.id] = message;
  }
  return errors;
}

/** Where a dragged card lands, as a 1-based order, or `null` for no move. */
export function dropTargetOrder(fromIndex: number, overIndex: number, count: number): number | null {
  if (fromIndex < 0 || overIndex < 0 || fromIndex >= count || overIndex >= count || fromIndex === overIndex) return null;
  return overIndex + 1;
}

/** Compact court summary for the left division list (e.g.「8 面」,「場地 1–4」,「場地 1、3」). */
export function divisionCourtsCompactSummary(
  division: Pick<Division, 'courtNos'>,
  courts: readonly Pick<Court, 'courtNo'>[],
): string {
  const validNos = new Set(courts.map((court) => court.courtNo));
  const selected = [...new Set(division.courtNos.filter((no) => validNos.has(no)))].sort((a, b) => a - b);
  if (selected.length === 0) return '尚未選場地';
  if (courts.length > 0 && selected.length === courts.length) {
    return `${selected.length} 面`;
  }
  const consecutive = selected.length >= 2
    && selected.every((no, index) => index === 0 || no === selected[index - 1] + 1);
  if (consecutive) {
    return `場地 ${selected[0]}–${selected[selected.length - 1]}`;
  }
  return `場地 ${selected.join('、')}`;
}

/** Left division rail status and single-line summary aligned with board 468 / 469. */
export function divisionRailSummary(
  division: Pick<Division, 'name' | 'courtNos' | 'dayIndexes'>,
  days: readonly EventDay[],
  courts: readonly Pick<Court, 'courtNo'>[],
): { complete: boolean; summary: string } {
  const reason = divisionIncompleteReason(division, courts, days);
  if (reason !== null) {
    return { complete: false, summary: reason };
  }
  const selectedDays = division.dayIndexes
    .map((index) => days[index])
    .filter((day): day is EventDay => day !== undefined)
    .sort((a, b) => a.dayOrder - b.dayOrder);
  const daysText = selectedDays.map((day) => shortDate(day.date)).join('、');
  const courtsText = divisionCourtsCompactSummary(division, courts);
  return { complete: true, summary: `${daysText} · ${courtsText}` };
}

/** Resolve `?d=<divisionOrder>` to a trusted division ID, defaulting to the first ordered division. */
export function resolveSelectedDivisionId(
  divisions: readonly Pick<Division, 'id' | 'divisionOrder'>[],
  queryDivisionOrder: string | string[] | null | undefined,
): string | null {
  const ordered = [...divisions].sort((a, b) => a.divisionOrder - b.divisionOrder);
  const raw = Array.isArray(queryDivisionOrder) ? queryDivisionOrder[0] : queryDivisionOrder;
  if (typeof raw === 'string' && /^[1-9]\d*$/.test(raw)) {
    const order = Number(raw);
    if (Number.isSafeInteger(order)) {
      const matched = ordered.find((division) => division.divisionOrder === order);
      if (matched) return matched.id;
    }
  }
  return ordered[0]?.id ?? null;
}

/** Next division to select after deleting `deletedId` (next neighbor, else previous, else null). */
export function divisionAfterDelete<T extends Pick<Division, 'id' | 'divisionOrder'>>(
  divisions: readonly T[],
  deletedId: string,
): T | null {
  const ordered = [...divisions].sort((a, b) => a.divisionOrder - b.divisionOrder);
  const index = ordered.findIndex((division) => division.id === deletedId);
  if (index === -1) return ordered[0] ?? null;
  const remaining = ordered.filter((division) => division.id !== deletedId);
  if (remaining.length === 0) return null;
  return remaining[Math.min(index, remaining.length - 1)] ?? null;
}

/** Build the URL for `?step=divisions` pointing to a division order (or root step when null). */
export function divisionsStepHref(tournamentId: string, divisionOrder: number | null): string {
  return divisionOrder === null
    ? `/t/${tournamentId}?step=divisions`
    : `/t/${tournamentId}?step=divisions&d=${divisionOrder}`;
}

/** Convert backend `已清除 N 場...` resource notice into the Organizer v2 bottom-bar text. */
export function extractClearedMatchesNotice(notice: string | null | undefined): string | null {
  if (!notice) return null;
  const match = /已清除\s+(\d+)\s+場/.exec(notice);
  return match ? `已清除 ${match[1]} 場尚未開始的賽程` : null;
}
