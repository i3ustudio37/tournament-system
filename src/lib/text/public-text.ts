/**
 * 公開顯示文字的共用規則：隊職員姓名（#4）與賽事單位（#13）。
 *
 * 這些字串會出現在任何人不用登入都看得到的公開頁，所以規則和資料庫的
 * `private.public_text_valid_v1`（`20261007090000_roster_and_units.sql`）逐字相
 * 同，並由同一份案例表 `public-text.cases.json` 同時驗證 vitest 與 pgTAP：
 *
 * - 長度以 Unicode 碼點計算（`[...s].length`，和 PostgreSQL 的 `length` 一致），
 *   不用 `.length`——一個 4 位元組的字在 `.length` 是 2。
 * - 「空白」是一組明確的字元，不是 `\s`：TS 的 `\s` 與 `.trim()` 認得的字比資料
 *   庫多，兩邊會不一致。存檔前去掉頭尾的這些字；資料庫拒絕頭尾還有它們的值。
 * - 禁止控制字元與雙向文字控制字元，避免在公開頁造成顯示偽裝（例如用 U+202E
 *   把隊名倒過來顯示）。
 */

/** 頭尾要去掉的空白：ASCII 空白類、NBSP、全形空白、BOM、零寬空白。 */
const BLANK_CLASS = '[ \\t\\n\\r\\f\\v\\u00A0\\u3000\\uFEFF\\u200B]';
const LEADING_BLANKS = new RegExp(`^${BLANK_CLASS}+`, 'u');
const TRAILING_BLANKS = new RegExp(`${BLANK_CLASS}+$`, 'u');
const LEADING_BLANK = new RegExp(`^${BLANK_CLASS}`, 'u');
const TRAILING_BLANK = new RegExp(`${BLANK_CLASS}$`, 'u');

/** 控制字元（U+0000–U+001F、U+007F）與雙向文字控制字元。 */
const FORBIDDEN = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/u;

/** 隊職員姓名的上限（碼點）。 */
export const MAX_PERSON_NAME_LENGTH = 40;
/** 一個賽事單位名稱的上限（碼點）。 */
export const MAX_UNIT_NAME_LENGTH = 100;

/** 以 Unicode 碼點計算的長度，和 PostgreSQL `length(text)` 相同。 */
export function codePointLength(value: string): number {
  return [...value].length;
}

/** 去掉頭尾的規則空白。中間的空白保留。 */
export function trimPublicText(value: string): string {
  return value.replace(LEADING_BLANKS, '').replace(TRAILING_BLANKS, '');
}

/**
 * 一個「已經要存進資料庫」的值是否合法，與 `private.public_text_valid_v1`
 * 完全相同：1～max 個碼點、沒有禁用字元、頭尾沒有規則空白。
 */
export function isValidPublicText(value: string, max: number): boolean {
  const length = codePointLength(value);
  return (
    length >= 1 &&
    length <= max &&
    !FORBIDDEN.test(value) &&
    !LEADING_BLANK.test(value) &&
    !TRAILING_BLANK.test(value)
  );
}

export type PublicTextResult =
  | { ok: true; value: string | null }
  | { ok: false; reason: 'tooLong' | 'forbidden' };

/**
 * 把使用者輸入整理成要存的值：去頭尾空白；去完是空字串就是「未填」（`null`）；
 * 否則必須通過 `isValidPublicText`。
 *
 * 不是字串的輸入（`FormData` 的 `File`、`undefined`）一律視為未填。
 */
export function normalizePublicText(raw: unknown, max: number): PublicTextResult {
  const value = trimPublicText(typeof raw === 'string' ? raw : '');
  if (value === '') return { ok: true, value: null };
  if (FORBIDDEN.test(value)) return { ok: false, reason: 'forbidden' };
  if (codePointLength(value) > max) return { ok: false, reason: 'tooLong' };
  return { ok: true, value };
}
