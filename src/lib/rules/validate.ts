/**
 * 報名資訊與頒獎規則的驗證（#14）。
 *
 * 表單與 server action 共用；規則與 SQL 的 `private.rules_url_valid_v1`、
 * `rules_contacts_valid_v1`、`rules_award_rule_valid_v1` 相同，那邊是第二道保護。
 * 輸入一律當作 `unknown`：先檢查自己的屬性集合，`__proto__` 之類的鍵不在白名單內就拒絕。
 */

import { isCalendarDate, isEventDayDate } from '@/lib/divisions/validate';
import { normalizePublicText } from '@/lib/text/public-text';

import type { AwardTier } from './awards';

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; field: string; message: string };

export const REGISTRATION_LIMITS = {
  maxContacts: 3,
  maxContactName: 40,
  maxEmail: 120,
  maxUrl: 500,
  maxFee: 200,
} as const;

export const AWARD_LIMITS = {
  maxTiers: 8,
  maxTeams: 512,
  maxPlaces: 16,
} as const;

export interface RegistrationContact {
  name: string;
  phone: string | null;
  email: string | null;
}

export interface RegistrationInput {
  deadline: string | null;
  period?: RegistrationPeriod;
  url: string | null;
  contacts: RegistrationContact[];
  entryFee: string | null;
}

/** Form and copy values are Taipei calendar minutes, without a time-zone suffix. */
export interface RegistrationPeriod {
  opensAt: string | null;
  opensImmediately: boolean;
  closesAt: string | null;
}

export const REGISTRATION_PERIOD_KEYS = ['opensAt', 'opensImmediately', 'closesAt'] as const;
export const REGISTRATION_ORDER_ERROR = '報名開始不能晚於報名期限';
export const REGISTRATION_EXCLUSIVE_ERROR = '勾選即日起時，請清空報名開始時間。';
const TAIPEI_MINUTE = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d$/u;

export function validateRegistrationPeriod(raw: unknown): ValidationResult<RegistrationPeriod> {
  if (!isPlainObject(raw) || hasExtraKeys(raw, REGISTRATION_PERIOD_KEYS)
      || REGISTRATION_PERIOD_KEYS.some((key) => !Object.hasOwn(raw, key))) {
    return { ok: false, field: 'registration', message: '報名時間格式不正確。' };
  }

  const { opensAt, opensImmediately, closesAt } = raw;
  if (!isRegistrationMinute(opensAt)) return { ok: false, field: 'opensAt', message: '請輸入有效的報名開始日期與時間。' };
  if (!isRegistrationMinute(closesAt)) return { ok: false, field: 'closesAt', message: '請輸入有效的報名期限日期與時間。' };
  if (typeof opensImmediately !== 'boolean') return { ok: false, field: 'opensImmediately', message: '即日起格式不正確。' };
  if (opensImmediately && opensAt !== null) return { ok: false, field: 'opensAt', message: REGISTRATION_EXCLUSIVE_ERROR };
  if (opensAt !== null && closesAt !== null && opensAt > closesAt) {
    return { ok: false, field: 'opensAt', message: REGISTRATION_ORDER_ERROR };
  }

  return { ok: true, value: { opensAt, opensImmediately, closesAt } };
}

function isRegistrationMinute(value: unknown): value is string | null {
  if (value === null) return true;
  if (typeof value !== 'string' || value.length !== 16) return false;
  const match = TAIPEI_MINUTE.exec(value);
  return match !== null && isEventDayDate(match[1]);
}

export function registrationInstant(value: string | null): string | null {
  return value === null ? null : `${value}:00+08:00`;
}

const taipeiMinute = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function registrationLocalMinute(value: string | null): string | null {
  if (value === null || !Number.isFinite(Date.parse(value))) return null;
  const parts = Object.fromEntries(taipeiMinute.formatToParts(new Date(value)).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

const PHONE_PATTERN = /^[0-9+()#\- ]{6,30}$/;
const EMAIL_PATTERN = /^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
// Backslash is also refused: browsers read it as `/`, which would hide userinfo from a naive check.
// Bidi, zero-width and format characters are refused so a link cannot look like another one.
// Same set as private.rules_url_valid_v1 (M8); both pinned by registration-url.cases.json.
const URL_FORBIDDEN = /[\s\u0000-\u001F\u007F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF<>"'`\\]/u;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Own keys of `value` that are not in `allowed` (`__proto__` from JSON.parse is an own key). */
function hasExtraKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).some((key) => !allowed.includes(key));
}

function read(value: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(value, key) ? value[key] : undefined;
}

function textOrNull(raw: unknown): string | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

/** A contact email the form would accept (no `?`, `&`, `%`…), so `mailto:` cannot carry extra headers. */
export function isValidContactEmail(value: string): boolean {
  return value.length <= REGISTRATION_LIMITS.maxEmail && EMAIL_PATTERN.test(value);
}

/** `https://` only, no userinfo, no characters that could break out of an attribute. */
export function isValidRegistrationUrl(value: string): boolean {
  if (value.length > REGISTRATION_LIMITS.maxUrl) return false;
  if (!value.startsWith('https://')) return false;
  if (URL_FORBIDDEN.test(value)) return false;

  // `@` anywhere in the authority (up to the first / ? #) means userinfo.
  const authority = value.slice('https://'.length).split(/[/?#]/u, 1)[0];

  if (authority === '' || authority.includes('@')) return false;

  try {
    const url = new URL(value);

    return url.protocol === 'https:' && url.username === '' && url.password === '' && url.hostname !== '';
  } catch {
    return false;
  }
}

export function validateRegistrationUrl(raw: unknown): ValidationResult<string | null> {
  const value = textOrNull(raw);

  if (value === undefined) return { ok: false, field: 'url', message: '報名連結必須是文字。' };
  if (value === null) return { ok: true, value: null };

  return isValidRegistrationUrl(value)
    ? { ok: true, value }
    : { ok: false, field: 'url', message: '報名連結必須是 https:// 開頭的網址，不可含空白、帳號或特殊符號。' };
}

function validateContacts(raw: unknown): ValidationResult<RegistrationContact[]> {
  if (raw === null || raw === undefined) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return { ok: false, field: 'contacts', message: '聯絡人格式不正確。' };

  const contacts: RegistrationContact[] = [];

  for (const [index, item] of raw.entries()) {
    const field = `contacts.${index}`;

    if (!isPlainObject(item) || hasExtraKeys(item, ['name', 'phone', 'email'])) {
      return { ok: false, field, message: '聯絡人格式不正確。' };
    }

    const phone = textOrNull(read(item, 'phone'));
    const email = textOrNull(read(item, 'email'));
    const rawName = read(item, 'name');

    if (phone === undefined) return { ok: false, field: `${field}.phone`, message: '電話必須是文字。' };
    if (email === undefined) return { ok: false, field: `${field}.email`, message: 'Email 必須是文字。' };
    if (rawName !== null && rawName !== undefined && typeof rawName !== 'string') {
      return { ok: false, field: `${field}.name`, message: '聯絡人姓名必須是文字。' };
    }

    const name = normalizePublicText(rawName, REGISTRATION_LIMITS.maxContactName);

    if (!name.ok) {
      return {
        ok: false,
        field: `${field}.name`,
        message: name.reason === 'tooLong' ? `聯絡人姓名最多 ${REGISTRATION_LIMITS.maxContactName} 字。` : '聯絡人姓名含有不允許的字元。',
      };
    }

    // A wholly blank row (an unused form line) is skipped, not an error.
    if (name.value === null && phone === null && email === null) continue;

    if (name.value === null) {
      return { ok: false, field: `${field}.name`, message: '聯絡人需要姓名。' };
    }

    if (phone !== null && !PHONE_PATTERN.test(phone)) {
      return { ok: false, field: `${field}.phone`, message: '電話只能有數字與 + ( ) # - 空白，長度 6 到 30。' };
    }

    if (email !== null && !isValidContactEmail(email)) {
      return { ok: false, field: `${field}.email`, message: 'Email 格式不正確。' };
    }

    contacts.push({ name: name.value, phone, email });
  }

  if (contacts.length > REGISTRATION_LIMITS.maxContacts) {
    return { ok: false, field: 'contacts', message: `聯絡人最多 ${REGISTRATION_LIMITS.maxContacts} 位。` };
  }

  return { ok: true, value: contacts };
}

/** The four registration fields of `tournament_rules`, from a form or a copied draft. */
export function validateRegistrationInput(raw: unknown): ValidationResult<RegistrationInput> {
  if (!isPlainObject(raw) || hasExtraKeys(raw, ['deadline', 'url', 'contacts', 'entryFee'])) {
    return { ok: false, field: 'registration', message: '報名資訊格式不正確。' };
  }

  const deadline = textOrNull(read(raw, 'deadline'));

  if (deadline === undefined || (deadline !== null && !isCalendarDate(deadline))) {
    return { ok: false, field: 'deadline', message: '報名期限必須是有效日期（YYYY-MM-DD）。' };
  }

  const url = validateRegistrationUrl(read(raw, 'url'));

  if (!url.ok) return url;

  const contacts = validateContacts(read(raw, 'contacts'));

  if (!contacts.ok) return contacts;

  const rawFee = read(raw, 'entryFee');

  if (rawFee !== null && rawFee !== undefined && typeof rawFee !== 'string') {
    return { ok: false, field: 'entryFee', message: '費用必須是文字。' };
  }

  const fee = normalizePublicText(rawFee, REGISTRATION_LIMITS.maxFee);

  if (!fee.ok) {
    return {
      ok: false,
      field: 'entryFee',
      message: fee.reason === 'tooLong' ? `費用最多 ${REGISTRATION_LIMITS.maxFee} 字。` : '費用只能是一行文字，不可含控制字元。',
    };
  }

  return {
    ok: true,
    value: { deadline, url: url.value, contacts: contacts.value, entryFee: fee.value },
  };
}

/** `null` (no award rule) or 1–8 strictly increasing tiers. An empty list is `null`. */
export function validateAwardRule(raw: unknown): ValidationResult<AwardTier[] | null> {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (!Array.isArray(raw)) return { ok: false, field: 'awardRule', message: '頒獎名額規則格式不正確。' };
  if (raw.length === 0) return { ok: true, value: null };

  if (raw.length > AWARD_LIMITS.maxTiers) {
    return { ok: false, field: 'awardRule', message: `頒獎名額規則最多 ${AWARD_LIMITS.maxTiers} 級。` };
  }

  const tiers: AwardTier[] = [];

  for (const [index, item] of raw.entries()) {
    const field = `awardRule.${index}`;

    if (!isPlainObject(item) || hasExtraKeys(item, ['minTeams', 'places'])) {
      return { ok: false, field, message: '頒獎名額規則格式不正確。' };
    }

    const minTeams = read(item, 'minTeams');
    const places = read(item, 'places');

    if (!Number.isInteger(minTeams) || (minTeams as number) < 1 || (minTeams as number) > AWARD_LIMITS.maxTeams) {
      return { ok: false, field: `${field}.minTeams`, message: `隊數必須是 1 到 ${AWARD_LIMITS.maxTeams} 的整數。` };
    }

    if (!Number.isInteger(places) || (places as number) < 1 || (places as number) > AWARD_LIMITS.maxPlaces) {
      return { ok: false, field: `${field}.places`, message: `名額必須是 1 到 ${AWARD_LIMITS.maxPlaces} 的整數。` };
    }

    const previous = tiers[tiers.length - 1];

    if (previous !== undefined) {
      if ((minTeams as number) <= previous.minTeams) {
        return { ok: false, field: `${field}.minTeams`, message: '隊數必須一級比一級多。' };
      }

      if ((places as number) < previous.places) {
        return { ok: false, field: `${field}.places`, message: '名額不可以比前一級少。' };
      }
    }

    tiers.push({ minTeams: minTeams as number, places: places as number });
  }

  return { ok: true, value: tiers };
}
