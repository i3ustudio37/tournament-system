/**
 * `saveRules` 的輸入檢查（#14 計畫 §4.3）：從上一場複製來的報名／頒獎欄位。
 *
 * Pure，放在 `'use server'` 檔之外（那裡只能匯出 server action）。
 */

import { COPIED_RULES_FIELD_KEYS, type CopiedRulesFields } from './records';
import { validateAwardRule, validateRegistrationInput, validateRegistrationPeriod } from './validate';

export const RULES_SAVE_CONFLICT_ERROR = '競賽規程已在其他分頁或裝置修改。';
export const RULES_SHAPE_ERROR = '規程格式不正確，請重新整理後再試。';

/** Far above the 3 contacts / 8 tiers allowed; only stops a huge payload before the validators walk it. */
const MAX_LIST_INPUT = 20;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export type CopiedFieldsResult = { ok: true; value: CopiedRulesFields } | { ok: false; error: string; field: string };

/**
 * The copied registration/award values. Only the five known keys (own
 * properties, so `__proto__` from JSON is seen and refused); one unknown key
 * refuses the whole draft. Each value goes through the same validator as the
 * 「報名與頒獎」 form; `null` clears. The result is built key by key, never by
 * spreading the input.
 */
export function parseCopiedFields(raw: unknown): CopiedFieldsResult {
  if (raw === undefined) return { ok: true, value: {} };
  if (!isPlainObject(raw)) return { ok: false, error: RULES_SHAPE_ERROR, field: 'copiedFields' };

  for (const key of Object.keys(raw)) {
    if (!(COPIED_RULES_FIELD_KEYS as readonly string[]).includes(key)) {
      return { ok: false, error: RULES_SHAPE_ERROR, field: 'copiedFields' };
    }
  }

  const value: CopiedRulesFields = {};

  if (Object.hasOwn(raw, 'registrationPeriod')) {
    const result = validateRegistrationPeriod(raw.registrationPeriod);

    if (!result.ok) return { ok: false, error: result.message, field: result.field };
    value.registrationPeriod = result.value;
  }

  if (Object.hasOwn(raw, 'registrationUrl')) {
    const result = validateRegistrationInput({ url: raw.registrationUrl });

    if (!result.ok) return { ok: false, error: result.message, field: result.field };
    value.registrationUrl = result.value.url;
  }

  if (Object.hasOwn(raw, 'contacts')) {
    const contacts = raw.contacts;

    if (Array.isArray(contacts) && contacts.length > MAX_LIST_INPUT) {
      return { ok: false, error: RULES_SHAPE_ERROR, field: 'contacts' };
    }

    const result = validateRegistrationInput({ contacts });

    if (!result.ok) return { ok: false, error: result.message, field: result.field };
    value.contacts = result.value.contacts;
  }

  if (Object.hasOwn(raw, 'entryFee')) {
    const result = validateRegistrationInput({ entryFee: raw.entryFee });

    if (!result.ok) return { ok: false, error: result.message, field: result.field };
    value.entryFee = result.value.entryFee;
  }

  if (Object.hasOwn(raw, 'awardRule')) {
    const awardRule = raw.awardRule;

    if (Array.isArray(awardRule) && awardRule.length > MAX_LIST_INPUT) {
      return { ok: false, error: RULES_SHAPE_ERROR, field: 'awardRule' };
    }

    const result = validateAwardRule(awardRule);

    if (!result.ok) return { ok: false, error: result.message, field: result.field };
    value.awardRule = result.value;
  }

  return { ok: true, value };
}
