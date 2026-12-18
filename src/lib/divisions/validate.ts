/**
 * Validation for the event-day and court resource forms.
 *
 * The page is a Server Component, but its forms are public Server Action
 * endpoints.  Everything collected by the browser is therefore parsed here
 * again before it reaches the repository.  This module stays pure so the
 * boundary can be exercised without a Supabase client.
 */

import { LIMITS } from '@/lib/stages/config';
import { parseClockText } from '@/lib/clock-text';
import { normalizePublicText } from '@/lib/text/public-text';
import type { EventSchedule } from './types';

/** The database's optional court/break label ceiling. */
export const RESOURCE_LABEL_MAX_LENGTH = 40;
export const COURT_NAME_MAX_LENGTH = RESOURCE_LABEL_MAX_LENGTH;
export const BREAK_LABEL_MAX_LENGTH = RESOURCE_LABEL_MAX_LENGTH;
/** `divisions.name` mirrors `check (length(name) <= 80)` in the database. */
export const DIVISION_NAME_MAX_LENGTH = 80;

/** The largest minute that can be represented as the end of a day. */
export const END_OF_DAY_MINUTE = 24 * 60;

export interface EventDayInput {
  /** Present when a date is submitted with the venue hours. */
  date?: string | null;
  startMinute: number;
  endMinute: number;
  breaks: Array<{
    startMinute: number;
    durationMinutes: number;
    label: string;
  }>;
}

export type EventDayValidationResult =
  | { ok: true; value: EventDayInput }
  | { ok: false; error: string };

export type CourtNameValidationResult =
  | { ok: true; value: string | null }
  | { ok: false; error: string };

const DAY_ERRORS = {
  date: '請以 YYYY-MM-DD 格式輸入真實日期，例如 2026-08-15。',
  start: '請以 HH:MM 格式輸入比賽日開始時間，例如 09:00。',
  end: '請以 HH:MM 格式輸入比賽日結束時間，或使用 24:00。',
  order: '比賽日結束時間必須晚於開始時間。',
  breakStart: '請以 HH:MM 格式輸入休息開始時間，例如 12:00。',
  breakDuration: `休息長度必須是 ${LIMITS.breakMinutes.min} 到 ${LIMITS.breakMinutes.max} 分鐘的整數。`,
  breakOrder: '休息時段必須完整落在比賽日的開放時間內。',
  breakShape: '休息時段資料格式不正確，請重新整理後再試。',
  breakCount: '一個比賽日最多只能設定 16 段休息。',
  breakOverlap: '休息時段不得互相重疊。',
  breakLabel: `休息名稱不得超過 ${BREAK_LABEL_MAX_LENGTH} 個字元。`,
} as const;

const COURT_ERRORS = {
  name: `場地名稱不得超過 ${COURT_NAME_MAX_LENGTH} 個字元。`,
} as const;

const DIVISION_ERRORS = {
  missing: '請輸入組別名稱。',
  notText: '組別名稱格式不正確。',
  tooLong: `組別名稱不得超過 ${DIVISION_NAME_MAX_LENGTH} 個字元。`,
} as const;

function readText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Parse a strict whole number from a form field. */
function readInteger(value: unknown): number | null {
  const text = readText(value).trim();

  if (!/^-?\d+$/.test(text)) return null;

  const number = Number(text);

  return Number.isSafeInteger(number) ? number : null;
}

/** Typed clock text (`0800`, `800`, `08:00`…); `24:00` is not a start time. */
function parseClock(value: unknown): number | null {
  return parseClockText(readText(value));
}

/** Typed clock text, with `24:00` accepted only for a day end. */
function parseEndClock(value: unknown): number | null {
  return parseClockText(readText(value), { allowEndOfDay: true });
}

/**
 * Parse one event-day form.
 *
 * `breakEnabled` is deliberately explicit.  A crafted request that supplies a
 * partial break without opting into the optional break is treated as the
 * no-break form; an opted-in partial break is rejected with a useful message.
 */
export function validateEventDayInput(raw: {
  date?: unknown;
  start: unknown;
  end: unknown;
  breakEnabled?: unknown;
  breakStart?: unknown;
  breakMinutes?: unknown;
  breakDuration?: unknown;
  breakLabel?: unknown;
}, options: { requireDate?: boolean } = {}): EventDayValidationResult {
  const rawDate = readText(raw.date).trim();

  if (options.requireDate === true && rawDate.length === 0) {
    return { ok: false, error: DAY_ERRORS.date };
  }

  if (rawDate.length > 0 && !isEventDayDate(rawDate)) {
    return { ok: false, error: DAY_ERRORS.date };
  }

  const startMinute = parseClock(raw.start);

  if (startMinute === null) return { ok: false, error: DAY_ERRORS.start };

  const endMinute = parseEndClock(raw.end);

  if (endMinute === null) return { ok: false, error: DAY_ERRORS.end };

  if (endMinute <= startMinute) return { ok: false, error: DAY_ERRORS.order };

  const breakEnabled =
    raw.breakEnabled === true || raw.breakEnabled === 'on' || raw.breakEnabled === 'true';

  if (!breakEnabled) {
    return {
      ok: true,
      value: {
        ...(rawDate.length > 0 ? { date: rawDate } : {}),
        startMinute,
        endMinute,
        breaks: [],
      },
    };
  }

  const breakStartMinute = parseClock(raw.breakStart);

  if (breakStartMinute === null) return { ok: false, error: DAY_ERRORS.breakStart };

  const duration = readInteger(raw.breakMinutes ?? raw.breakDuration);

  if (
    duration === null ||
    duration < LIMITS.breakMinutes.min ||
    duration > LIMITS.breakMinutes.max
  ) {
    return { ok: false, error: DAY_ERRORS.breakDuration };
  }

  const label = readText(raw.breakLabel).trim();

  if (label.length > BREAK_LABEL_MAX_LENGTH) {
    return { ok: false, error: DAY_ERRORS.breakLabel };
  }

  if (breakStartMinute < startMinute || breakStartMinute + duration > endMinute) {
    return { ok: false, error: DAY_ERRORS.breakOrder };
  }

  return {
    ok: true,
    value: {
      ...(rawDate.length > 0 ? { date: rawDate } : {}),
      startMinute,
      endMinute,
      breaks: [
        {
          startMinute: breakStartMinute,
          durationMinutes: duration,
          label: label.length > 0 ? label : '休息',
        },
      ],
    },
  };
}

/** Alias used by action callers that refer to the resource as a day. */
export const validateDayInput = validateEventDayInput;

/**
 * Parse an existing day's complete break list.
 *
 * Editing differs deliberately from creation: the creation form has one
 * optional break, while an existing day submits three parallel repeated
 * fields for its complete 0..16 break list.  The arrays are kept parallel
 * until every entry has been validated, then sorted into the canonical order
 * expected by the atomic RPC.
 */
export function validateExistingEventDayInput(raw: {
  start: unknown;
  end: unknown;
  breakStarts: readonly unknown[];
  breakMinutes: readonly unknown[];
  breakLabels: readonly unknown[];
}): EventDayValidationResult {
  const startMinute = parseClock(raw.start);

  if (startMinute === null) return { ok: false, error: DAY_ERRORS.start };

  const endMinute = parseEndClock(raw.end);

  if (endMinute === null) return { ok: false, error: DAY_ERRORS.end };
  if (endMinute <= startMinute) return { ok: false, error: DAY_ERRORS.order };

  if (
    !Array.isArray(raw.breakStarts) ||
    !Array.isArray(raw.breakMinutes) ||
    !Array.isArray(raw.breakLabels) ||
    raw.breakStarts.length !== raw.breakMinutes.length ||
    raw.breakStarts.length !== raw.breakLabels.length ||
    raw.breakStarts.some((value) => typeof value !== 'string') ||
    raw.breakMinutes.some((value) => typeof value !== 'string') ||
    raw.breakLabels.some((value) => typeof value !== 'string')
  ) {
    return { ok: false, error: DAY_ERRORS.breakShape };
  }

  if (raw.breakStarts.length > 16) {
    return { ok: false, error: DAY_ERRORS.breakCount };
  }

  const breaks: EventDayInput['breaks'] = [];

  for (let index = 0; index < raw.breakStarts.length; index += 1) {
    const breakStartMinute = parseClock(raw.breakStarts[index]);
    if (breakStartMinute === null) return { ok: false, error: DAY_ERRORS.breakStart };

    const durationMinutes = readInteger(raw.breakMinutes[index]);
    if (
      durationMinutes === null ||
      durationMinutes < LIMITS.breakMinutes.min ||
      durationMinutes > LIMITS.breakMinutes.max
    ) {
      return { ok: false, error: DAY_ERRORS.breakDuration };
    }

    const label = raw.breakLabels[index].trim();
    if (label.length > BREAK_LABEL_MAX_LENGTH) {
      return { ok: false, error: DAY_ERRORS.breakLabel };
    }

    if (breakStartMinute < startMinute || breakStartMinute + durationMinutes > endMinute) {
      return { ok: false, error: DAY_ERRORS.breakOrder };
    }

    breaks.push({
      startMinute: breakStartMinute,
      durationMinutes,
      label: label.length > 0 ? label : '休息',
    });
  }

  breaks.sort((left, right) => left.startMinute - right.startMinute);

  for (let index = 1; index < breaks.length; index += 1) {
    const previous = breaks[index - 1];
    const current = breaks[index];

    if (current.startMinute < previous.startMinute + previous.durationMinutes) {
      return { ok: false, error: DAY_ERRORS.breakOverlap };
    }
  }

  return { ok: true, value: { startMinute, endMinute, breaks } };
}

/**
 * Optional court label.  Blank text is the same fact as no label and is
 * normalised to `null`; non-text values are rejected rather than coerced.
 */
export function validateCourtName(raw: unknown): CourtNameValidationResult {
  if (typeof raw !== 'string') {
    return { ok: false, error: COURT_ERRORS.name };
  }

  const value = raw.trim();

  if (value.length > COURT_NAME_MAX_LENGTH) {
    return { ok: false, error: COURT_ERRORS.name };
  }

  return { ok: true, value: value.length > 0 ? value : null };
}

/** A CAS comparison must preserve the stored label byte-for-byte. */
export function validateExpectedCourtName(raw: unknown): CourtNameValidationResult {
  if (typeof raw !== 'string' || raw.length > COURT_NAME_MAX_LENGTH) {
    return { ok: false, error: COURT_ERRORS.name };
  }
  return { ok: true, value: raw.length > 0 ? raw : null };
}

/** A batch uses the same optional label rule as a single court. */
export function validateCourtBatchInput(raw: {
  count: unknown;
  name: unknown;
}):
  | { ok: true; value: { count: number; name: string | null } }
  | { ok: false; error: string } {
  const count = readInteger(raw.count);
  if (count === null || count < LIMITS.courts.min || count > LIMITS.courts.max) {
    return {
      ok: false,
      error: `一次可新增 ${LIMITS.courts.min} 到 ${LIMITS.courts.max} 面場地。`,
    };
  }

  const name = validateCourtName(raw.name);
  if (!name.ok) return name;
  return { ok: true, value: { count, name: name.value } };
}

/** Prefix used for new courts when the director leaves the name blank. */
export const DEFAULT_COURT_NAME_PREFIX = '球場';

/** A batch prefix, or the default one, is distinguished by the assigned court number. */
export function batchCourtName(prefix: string | null, courtNo: number): CourtNameValidationResult {
  return validateCourtName(`${prefix ?? DEFAULT_COURT_NAME_PREFIX} ${courtNo}`);
}

export type DivisionNameValidationResult =
  | { ok: true; value: string }
  | { ok: false; error: string };

/**
 * Required division label.  The action receives `unknown` form data, so this
 * rejects non-text values instead of coercing them into a name.  Trimming here
 * keeps the stored value aligned with what the operator sees in the overview;
 * the length bound is the same 80-character bound enforced by Postgres.
 */
export function validateDivisionName(raw: unknown): DivisionNameValidationResult {
  if (typeof raw !== 'string') {
    return { ok: false, error: DIVISION_ERRORS.notText };
  }

  const value = raw.trim();

  if (value.length === 0) {
    return { ok: false, error: DIVISION_ERRORS.missing };
  }

  if (value.length > DIVISION_NAME_MAX_LENGTH) {
    return { ok: false, error: DIVISION_ERRORS.tooLong };
  }

  return { ok: true, value };
}

/**
 * UUID parser shared by resource row actions.  Ownership checks still happen
 * in the action and repository; this only keeps malformed ids away from the
 * database so they cannot turn into raw Postgres syntax errors.
 */
export function parseUuid(raw: unknown): string | null {
  const value = readText(raw).trim();

  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

/** Descriptive aliases for callers dealing with a resource row id. */
export const parseResourceId = parseUuid;
export const parseRowId = parseUuid;

export const ALLOCATION_ERRORS = {
  revision: '頁面版本不正確，請重新整理後再試。',
  selection: '場地或比賽日選擇不正確，請重新整理後再試。',
  start: '組別開始時間必須是 HH:MM，例如 09:00。',
  end: '組別結束時間必須是 HH:MM，或使用 24:00。',
  order: '組別在比賽日的結束時間必須晚於開始時間。',
  bounds: '組別時段必須完整落在比賽日的開放時間內。',
  tooMany: '每個比賽日最多指定 4 段時段。',
  wholeDayMixed: '「整天」與指定時段不得同時使用，請移除空白的時段。',
  blankEdge: '有兩段以上時段時，每一段都要填開始與結束時間。',
} as const;

/** 每個組別每個比賽日最多幾段時段（與 `division_days.window_no` 的 1..4 相同）。 */
export const MAX_DIVISION_WINDOWS_PER_DAY = 4;

type DayWindowValue = { startMinute: number | null; endMinute: number | null };

/**
 * 同一天的時段清單（已解析成分鐘）合不合規則；回傳中文錯誤訊息或 `null`。
 *
 * 規則與資料庫的 `replace_division_resources`／延遲 trigger
 * `division_days_windows_valid` 相同：
 *  - 0 或 1 段：沿用現行規則，兩邊都可以是 `null`（含只填一邊）。這裡不檢查
 *    起訖與場館時間——那需要場館當天時間，由呼叫端另外檢查。
 *  - 2 段以上：最多 4 段；每段兩邊都有值（兩邊都空＝「整天」不能與時段並存）；
 *    起 < 訖；依開始時間排序後不重疊、不相接。
 *
 * 訊息裡的「時段 N」是輸入順序（1 起算），和畫面上的時段編號一致。
 */
export function dayWindowSetError(windows: readonly DayWindowValue[]): string | null {
  if (windows.length <= 1) return null;
  if (windows.length > MAX_DIVISION_WINDOWS_PER_DAY) return ALLOCATION_ERRORS.tooMany;

  if (windows.some((window) => window.startMinute === null && window.endMinute === null)) {
    return ALLOCATION_ERRORS.wholeDayMixed;
  }
  if (windows.some((window) => window.startMinute === null || window.endMinute === null)) {
    return ALLOCATION_ERRORS.blankEdge;
  }

  const numbered = windows.map((window, index) => ({
    start: window.startMinute as number,
    end: window.endMinute as number,
    no: index + 1,
  }));
  if (numbered.some((window) => window.end <= window.start)) return ALLOCATION_ERRORS.order;

  numbered.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let index = 1; index < numbered.length; index += 1) {
    const previous = numbered[index - 1];
    const current = numbered[index];
    const [low, high] = [previous.no, current.no].sort((a, b) => a - b);
    if (previous.end > current.start) return `時段 ${low}、${high} 重疊，請調整時間。`;
    if (previous.end === current.start) return `時段 ${low}、${high} 相接，請合併成一段。`;
  }

  return null;
}

/**
 * 一整份 `{eventDayId, startMinute, endMinute}` 清單（可能一天多筆）依天分組後
 * 檢查 `dayWindowSetError`。給已經解析好的寫入邊界（例如
 * `replaceDivisionResourcesAtomically`）在送進資料庫前先擋下、給出中文訊息。
 */
export function divisionDayWindowsError(
  windows: readonly (DayWindowValue & { eventDayId: string })[],
): string | null {
  const byDay = new Map<string, DayWindowValue[]>();
  for (const window of windows) {
    const list = byDay.get(window.eventDayId) ?? [];
    list.push(window);
    byDay.set(window.eventDayId, list);
  }
  for (const list of byDay.values()) {
    const error = dayWindowSetError(list);
    if (error !== null) return error;
  }
  return null;
}

export function parseScheduleRevision(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;

  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * 表單欄位 `dayWindow:<dayId>:<n>:start|end`（n 從 0 起）依序收成每天的時段
 * 清單，給 `validateDivisionResourceSelection` 的 `dayOverrides`。沒有任何欄位
 * ＝空陣列＝整天。最多讀到第 MAX 個（多一個，驗證才報「最多 4 段」）。
 */
export function collectDayWindowFields(
  dayIds: Iterable<string>,
  formData: Pick<FormData, 'get' | 'has'>,
): Record<string, { start: FormDataEntryValue | null; end: FormDataEntryValue | null }[]> {
  const result: Record<string, { start: FormDataEntryValue | null; end: FormDataEntryValue | null }[]> = {};
  for (const dayId of dayIds) {
    const entries = [];
    for (let n = 0; n <= MAX_DIVISION_WINDOWS_PER_DAY; n += 1) {
      const startName = `dayWindow:${dayId}:${n}:start`;
      const endName = `dayWindow:${dayId}:${n}:end`;
      if (!formData.has(startName) && !formData.has(endName)) continue;
      entries.push({ start: formData.get(startName), end: formData.get(endName) });
    }
    result[dayId] = entries;
  }
  return result;
}

export type DivisionResourceValidationResult =
  | {
      ok: true;
      value: {
        revision: number;
        courtIds: string[];
        dayWindows: Array<{
          eventDayId: string;
          startMinute: number | null;
          endMinute: number | null;
        }>;
      };
    }
  | { ok: false; error: string };

function optionalClock(raw: unknown, end: boolean): number | null | 'invalid' {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') return 'invalid';

  const text = raw.trim();
  if (text === '') return null;

  const value = end ? parseEndClock(text) : parseClock(text);
  return value === null ? 'invalid' : value;
}

/**
 * Close an untrusted allocation request over one trusted schedule snapshot.
 * Only ids present in that snapshot survive, and time fields are addressed by
 * trusted day ids supplied by the caller rather than arbitrary form keys.
 */
export function validateDivisionResourceSelection(
  raw: {
    revision: unknown;
    courtIds: readonly unknown[];
    dayIds: readonly unknown[];
    /**
     * 每個比賽日的時段。單一物件＝現行的一天一段（空白＝沿用場館時間）；陣列
     * ＝一天多段（空陣列＝整天）。B3 之前表單只送單一物件。
     */
    dayOverrides: Readonly<
      Record<string, { start: unknown; end: unknown } | readonly { start: unknown; end: unknown }[]>
    >;
  },
  schedule: EventSchedule,
  divisionId: string,
): DivisionResourceValidationResult {
  const revision = parseScheduleRevision(raw.revision);
  if (revision === null) return { ok: false, error: ALLOCATION_ERRORS.revision };

  if (
    !schedule.divisions.some((division) => division.id === divisionId) ||
    raw.courtIds.some((id) => typeof id !== 'string') ||
    raw.dayIds.some((id) => typeof id !== 'string')
  ) {
    return { ok: false, error: ALLOCATION_ERRORS.selection };
  }

  const courtIds = raw.courtIds as readonly string[];
  const dayIds = raw.dayIds as readonly string[];
  if (new Set(courtIds).size !== courtIds.length || new Set(dayIds).size !== dayIds.length) {
    return { ok: false, error: ALLOCATION_ERRORS.selection };
  }

  const trustedCourts = new Set(schedule.courts.map((court) => court.id));
  const trustedDays = new Map(schedule.days.map((day) => [day.id, day]));
  if (
    courtIds.some((id) => !trustedCourts.has(id)) ||
    dayIds.some((id) => !trustedDays.has(id))
  ) {
    return { ok: false, error: ALLOCATION_ERRORS.selection };
  }

  const dayWindows = [];
  for (const eventDayId of dayIds) {
    const day = trustedDays.get(eventDayId);
    if (day === undefined) return { ok: false, error: ALLOCATION_ERRORS.selection };

    const override = raw.dayOverrides[eventDayId] ?? { start: null, end: null };
    const entries = Array.isArray(override) ? override : [override];
    if (entries.length === 0) {
      // 一天多段的寫法裡，空陣列＝整天（沿用場館時間）。
      dayWindows.push({ eventDayId, startMinute: null, endMinute: null });
      continue;
    }
    if (entries.length > MAX_DIVISION_WINDOWS_PER_DAY) {
      return { ok: false, error: ALLOCATION_ERRORS.tooMany };
    }

    const parsed: DayWindowValue[] = [];
    for (const entry of entries) {
      if (typeof entry !== 'object' || entry === null) {
        return { ok: false, error: ALLOCATION_ERRORS.selection };
      }
      const startMinute = optionalClock(entry.start, false);
      const endMinute = optionalClock(entry.end, true);

      if (startMinute === 'invalid') return { ok: false, error: ALLOCATION_ERRORS.start };
      if (endMinute === 'invalid') return { ok: false, error: ALLOCATION_ERRORS.end };
      parsed.push({ startMinute, endMinute });
    }

    const setError = dayWindowSetError(parsed);
    if (setError !== null) return { ok: false, error: setError };

    for (const { startMinute, endMinute } of parsed) {
      const effectiveStart = startMinute ?? day.startMinute;
      const effectiveEnd = endMinute ?? day.endMinute;
      if (effectiveStart < day.startMinute || effectiveEnd > day.endMinute) {
        return { ok: false, error: ALLOCATION_ERRORS.bounds };
      }
      if (effectiveEnd <= effectiveStart) {
        return { ok: false, error: ALLOCATION_ERRORS.order };
      }

      dayWindows.push({ eventDayId, startMinute, endMinute });
    }
  }

  return { ok: true, value: { revision, courtIds: [...courtIds], dayWindows } };
}

export type DivisionReorderDirection = 'up' | 'down';

/** Only the two values implemented by the atomic reorder RPC cross the boundary. */
export function parseDivisionReorderDirection(raw: unknown): DivisionReorderDirection | null {
  return raw === 'up' || raw === 'down' ? raw : null;
}

export type DivisionDeleteConfirmationResult =
  | { ok: true; value: string }
  | { ok: false; error: string };

/**
 * Match the submitted confirmation byte-for-byte with the trusted current
 * division name.  In particular, do not trim: leading or trailing whitespace
 * means the operator did not enter the exact destructive confirmation.
 */
export function validateDivisionDeleteConfirmation(
  raw: unknown,
  trustedDivisionName: string,
): DivisionDeleteConfirmationResult {
  if (typeof raw !== 'string' || raw !== trustedDivisionName) {
    return { ok: false, error: '確認名稱與目前的組別名稱不一致。' };
  }

  return { ok: true, value: raw };
}

export const FIRST_EVENT_DAY_DATE = '2000-01-01';
export const LAST_EVENT_DAY_DATE = '2100-12-31';
export const MAX_EVENT_DAYS = 14;
export const MAX_EVENT_DAY_SPAN = 366;
export const EVENT_DAY_ORDER_ERROR = '既有比賽日的順序與日期不一致，請重新整理後檢查設定。';
export const DUPLICATE_EVENT_DAY_ERROR = '比賽日日期不得重複。';
export const EVENT_DAY_NEIGHBOR_ERROR = '日期必須維持在前一個與下一個比賽日之間。';
export const EVENT_DAY_COUNT_ERROR = '最多可設定 14 個比賽日。';

export function validateEventDaySequence(
  days: readonly { date: string; dayOrder: number }[],
): { ok: true; nextDate: string | null; nextOrder: number } | { ok: false; error: string } {
  if (days.some((day, index) => day.dayOrder !== index + 1 || !isEventDayDate(day.date)
    || (index > 0 && day.date <= days[index - 1].date))) {
    return { ok: false, error: EVENT_DAY_ORDER_ERROR };
  }
  const last = days.at(-1);
  const nextDate = last === undefined ? null : addCalendarDays(last.date, 1);
  return { ok: true, nextDate, nextOrder: days.length + 1 };
}

export function eventDayDatesWithinSpan(first: string, last: string): boolean {
  return Date.parse(last) - Date.parse(first) <= MAX_EVENT_DAY_SPAN * 86_400_000;
}

/** Validate one new date against the dates shown in the same snapshot. */
export function eventDayDateError(
  date: unknown,
  days: readonly Pick<EventSchedule['days'][number], 'id' | 'date'>[],
  editedId?: string,
): string | null {
  if (typeof date !== 'string' || !isEventDayDate(date)) return DAY_ERRORS.date;
  const others = days.filter((day) => day.id !== editedId);
  if (others.some((day) => day.date === date)) return DUPLICATE_EVENT_DAY_ERROR;
  if (editedId !== undefined) {
    const index = days.findIndex((day) => day.id === editedId);
    const previous = days[index - 1]?.date;
    const next = days[index + 1]?.date;
    if ((previous !== undefined && date <= previous) || (next !== undefined && date >= next)) {
      return EVENT_DAY_NEIGHBOR_ERROR;
    }
  } else if (days.length >= MAX_EVENT_DAYS) return EVENT_DAY_COUNT_ERROR;

  const ordered = [...others.map((day) => day.date), date].sort();
  return eventDayDatesWithinSpan(ordered[0], ordered[ordered.length - 1])
    ? null : '第一天與最後一天須相隔 366 天以內。';
}

/** A real `YYYY-MM-DD` calendar day, without timezone rollover. */
export function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);

  if (match === null) return false;

  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** The bounds of the event_days database constraint. */
export function isEventDayDate(value: string): boolean {
  return value >= FIRST_EVENT_DAY_DATE && value <= LAST_EVENT_DAY_DATE && isCalendarDate(value);
}

/** Add whole calendar days within the supported event-days range. */
export function addCalendarDays(value: string, days: number): string | null {
  if (!isEventDayDate(value)) return null;
  const date = new Date(value + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  const result = date.toISOString().slice(0, 10);
  return isEventDayDate(result) ? result : null;
}

/** Limits for the competition-rules fields on `divisions` (#14). */
export const DIVISION_RULES_LIMITS = {
  minTeamCap: 2,
  maxTeamCap: 512,
  maxCustomFormatLength: 20,
  minDistance: 1,
  maxDistance: 20,
} as const;

export type DivisionPlayFormat = 'doubles' | 'triples' | 'custom';

export interface DivisionRulesDetails {
  teamCap: number | null;
  playFormat: DivisionPlayFormat | null;
  /** Public text, only when `playFormat` is `custom`. */
  playFormatCustom: string | null;
  targetDistanceMin: number | null;
  targetDistanceMax: number | null;
}

export type DivisionRulesDetailsResult =
  | { ok: true; value: DivisionRulesDetails }
  | { ok: false; field: keyof DivisionRulesDetails; message: string };

const DIVISION_RULES_KEYS = [
  'teamCap',
  'playFormat',
  'playFormatCustom',
  'targetDistanceMin',
  'targetDistanceMax',
] as const;

/** Blank → null; a number or a whole-number string → the number; anything else → NaN. */
function readOptionalInteger(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return raw;
  if (typeof raw !== 'string') return Number.NaN;

  const text = raw.trim();

  if (text === '') return null;

  return /^\d{1,6}$/.test(text) ? Number(text) : Number.NaN;
}

/**
 * Team cap, play format (with the custom text), and target distance.  Mirrors
 * the `divisions` CHECK constraints: cap 2..512; format doubles|triples|custom;
 * custom text 1..20 public-text characters, present only for `custom`; distance
 * both-or-none, 1..20, min ≤ max.
 */
export function validateDivisionRulesDetails(raw: unknown): DivisionRulesDetailsResult {
  if (
    raw === null ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).some((key) => !(DIVISION_RULES_KEYS as readonly string[]).includes(key))
  ) {
    return { ok: false, field: 'teamCap', message: '組別資訊格式不正確。' };
  }

  const input = raw as Record<string, unknown>;
  const get = (key: (typeof DIVISION_RULES_KEYS)[number]): unknown =>
    Object.hasOwn(input, key) ? input[key] : undefined;

  const teamCap = readOptionalInteger(get('teamCap'));

  if (
    teamCap !== null &&
    (!Number.isInteger(teamCap) ||
      teamCap < DIVISION_RULES_LIMITS.minTeamCap ||
      teamCap > DIVISION_RULES_LIMITS.maxTeamCap)
  ) {
    return {
      ok: false,
      field: 'teamCap',
      message: `隊數上限必須是 ${DIVISION_RULES_LIMITS.minTeamCap} 到 ${DIVISION_RULES_LIMITS.maxTeamCap} 的整數。`,
    };
  }

  const rawFormat = get('playFormat');
  let formatText: DivisionPlayFormat | null = null;

  if (rawFormat === 'doubles' || rawFormat === 'triples' || rawFormat === 'custom') {
    formatText = rawFormat;
  } else if (rawFormat !== null && rawFormat !== undefined && rawFormat !== '') {
    return { ok: false, field: 'playFormat', message: '比賽型式只能是 2 對 2、3 對 3 或自訂。' };
  }

  const customText = normalizePublicText(get('playFormatCustom'), DIVISION_RULES_LIMITS.maxCustomFormatLength);

  if (!customText.ok) {
    return {
      ok: false,
      field: 'playFormatCustom',
      message:
        customText.reason === 'tooLong'
          ? `自訂比賽型式最多 ${DIVISION_RULES_LIMITS.maxCustomFormatLength} 字。`
          : '自訂比賽型式含有不允許的字元。',
    };
  }

  if (formatText === 'custom' && customText.value === null) {
    return { ok: false, field: 'playFormatCustom', message: '選擇自訂時請填寫比賽型式。' };
  }

  if (formatText !== 'custom' && customText.value !== null) {
    return { ok: false, field: 'playFormatCustom', message: '只有比賽型式選「自訂」時才能填寫自訂文字。' };
  }

  const min = readOptionalInteger(get('targetDistanceMin'));
  const max = readOptionalInteger(get('targetDistanceMax'));

  if ((min === null) !== (max === null)) {
    return { ok: false, field: 'targetDistanceMax', message: '目標球距離的最小值與最大值要一起填寫。' };
  }

  if (min !== null && max !== null) {
    for (const [field, value] of [
      ['targetDistanceMin', min],
      ['targetDistanceMax', max],
    ] as const) {
      if (
        !Number.isInteger(value) ||
        value < DIVISION_RULES_LIMITS.minDistance ||
        value > DIVISION_RULES_LIMITS.maxDistance
      ) {
        return {
          ok: false,
          field,
          message: `目標球距離必須是 ${DIVISION_RULES_LIMITS.minDistance} 到 ${DIVISION_RULES_LIMITS.maxDistance} 公尺的整數。`,
        };
      }
    }

    if (min > max) {
      return { ok: false, field: 'targetDistanceMax', message: '目標球距離的最小值不得大於最大值。' };
    }
  }

  return {
    ok: true,
    value: {
      teamCap,
      playFormat: formatText,
      playFormatCustom: customText.value,
      targetDistanceMin: min,
      targetDistanceMax: max,
    },
  };
}
