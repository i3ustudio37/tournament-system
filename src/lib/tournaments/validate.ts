/**
 * Tournament input validation.
 *
 * The boundary, not a convenience. A Server Action is a public HTTP endpoint —
 * whatever the form does in the browser, the action can be called directly with
 * any payload — so everything a page collects is re-checked here before it
 * reaches Supabase.
 *
 * The rules mirror the CHECK constraints in `supabase/migrations/0001_init.sql`
 * deliberately rather than being looser or stricter. The database is still the
 * one enforcing them; matching it here is what turns a raw Postgres error
 * (`23514`, a constraint name, a column) into a sentence an operator can act
 * on. When the migration's bounds change, change these in the same commit.
 *
 * Pure and Supabase-free, so `./validate.test.ts` can exercise it directly.
 */

import {
  MAX_UNITS_PER_CATEGORY,
  UNIT_CATEGORY_LABELS,
  isUnitCategory,
  normalizeTournamentUnits,
  type TournamentUnits,
  type UnitCategory,
} from './units';

/** `check (length(btrim(name)) > 0 and length(name) <= 120)` */
export const NAME_MAX_LENGTH = 120;

/** `check (venue is null or length(venue) <= 200)` */
export const VENUE_MAX_LENGTH = 200;

/** What the action will insert: already trimmed, blanks already collapsed to null. */
export interface TournamentInput {
  name: string;
  /** Legacy compatibility for pure callers; app actions no longer provide it. */
  eventDate?: string | null;
  venue: string | null;
}

export type EventDateChangeResult = { ok: true } | { ok: false; error: string };

export type ValidationResult =
  | { ok: true; value: TournamentInput }
  | { ok: false; error: string };

const MESSAGES = {
  nameMissing: '請輸入賽事名稱。',
  nameTooLong: `賽事名稱不可超過 ${NAME_MAX_LENGTH} 個字元。`,
  dateInvalid: '請以 YYYY-MM-DD 格式輸入日期，例如 2026-08-15。',
  venueTooLong: `場地名稱不得超過 ${VENUE_MAX_LENGTH} 個字元。`,
  dateLocked: '已有比賽日，無法變更或清除賽事日期。',
  unitsMalformed: '賽事單位的資料格式不正確，請重新整理頁面後再試一次。',
} as const;

/** Legacy pure policy retained for callers while runtime ownership moves to event_days. */
export function validateEventDateChange(
  currentEventDate: string | null,
  requestedEventDate: string | null,
  existingDayCount: number,
): EventDateChangeResult {
  if (currentEventDate === requestedEventDate || existingDayCount === 0) return { ok: true };

  return { ok: false, error: MESSAGES.dateLocked };
}

/**
 * Narrow a form payload to something insertable.
 *
 * Every field arrives as `unknown` because `FormData.get` yields
 * `string | File | null` and a hand-rolled request can put anything there.
 */
export function validateTournamentInput(raw: {
  name: unknown;
  eventDate?: unknown;
  venue: unknown;
}): ValidationResult {
  const name = readText(raw.name).trim();

  if (name.length === 0) {
    return { ok: false, error: MESSAGES.nameMissing };
  }

  if (name.length > NAME_MAX_LENGTH) {
    return { ok: false, error: MESSAGES.nameTooLong };
  }

  const venue = readText(raw.venue).trim();

  if (venue.length > VENUE_MAX_LENGTH) {
    return { ok: false, error: MESSAGES.venueTooLong };
  }

  const hasLegacyDate = Object.prototype.hasOwnProperty.call(raw, 'eventDate');
  const rawDate = readText(raw.eventDate).trim();

  if (hasLegacyDate && rawDate.length > 0 && !isCalendarDate(rawDate)) {
    return { ok: false, error: MESSAGES.dateInvalid };
  }

  return {
    ok: true,
    value: {
      name,
      ...(hasLegacyDate ? { eventDate: rawDate.length > 0 ? rawDate : null } : {}),
      venue: venue.length > 0 ? venue : null,
    },
  };
}

/**
 * 賽事單位（#13）的表單欄位：一列一個 `units.<類別>`，同一類重複送出，
 * 順序就是畫面上的順序。
 */
export const UNIT_FIELD_PREFIX = 'units.';

export function unitFieldName(category: UnitCategory): string {
  return `${UNIT_FIELD_PREFIX}${category}`;
}

export type UnitsFormResult =
  | { ok: true; value: TournamentUnits }
  | { ok: false; error: string };

/**
 * 把表單送來的賽事單位整理成要寫入 `tournaments.units` 的物件。
 *
 * 只讀 `units.<類別>` 這種重複欄位，其他欄位（`id`、`name`、`$ACTION_…`）
 * 不看。依序檢查：
 *
 * 1. 類別名稱：`units` 本身或不認得的 `units.xxx` 一律拒絕——客戶端送來的
 *    JSON 字串不會被解析，也不會被默默忽略。
 * 2. 個數：每類原始列數（含空白列）不超過 10，超過就不再往下讀。畫面最多
 *    只給 10 列，超過只會是手工送出的請求。
 * 3. 每個字串：不是文字就拒絕；長度與禁用字元交給公開文字規則。
 *
 * 通過後才組成物件：去頭尾空白、略過空白列與同類重複、空的類別不寫鍵
 * （`normalizeTournamentUnits`）。
 */
export function validateTournamentUnitsForm(
  entries: Iterable<readonly [string, unknown]>,
): UnitsFormResult {
  const lists = new Map<UnitCategory, string[]>();

  for (const [key, raw] of entries) {
    if (key !== 'units' && !key.startsWith(UNIT_FIELD_PREFIX)) continue;

    const category = key.slice(UNIT_FIELD_PREFIX.length);
    if (key === 'units' || !isUnitCategory(category) || typeof raw !== 'string') {
      return { ok: false, error: MESSAGES.unitsMalformed };
    }

    const list = lists.get(category) ?? [];
    if (list.length >= MAX_UNITS_PER_CATEGORY) {
      return {
        ok: false,
        error: `${UNIT_CATEGORY_LABELS[category]}最多 ${MAX_UNITS_PER_CATEGORY} 個。`,
      };
    }
    list.push(raw);
    lists.set(category, list);
  }

  const result = normalizeTournamentUnits(Object.fromEntries(lists));
  return result.ok ? result : { ok: false, error: result.error };
}

/** A real `YYYY-MM-DD` date for legacy pure validation callers. */
function isCalendarDate(value: string): boolean {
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

/**
 * A tournament id, or `null`.
 *
 * Ids come back to the server through hidden form fields, which whoever holds
 * the page can edit. RLS is what stops one operator's id from reaching
 * another's row; this only keeps a malformed value from being sent as a UUID
 * and coming back as a Postgres syntax error rather than a message.
 */
export function parseTournamentId(raw: unknown): string | null {
  const value = readText(raw).trim();

  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

/** `FormData.get` also yields `File`; anything that is not text is not a field. */
function readText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
