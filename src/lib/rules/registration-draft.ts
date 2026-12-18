/**
 * 賽事設定「報名與頒獎」表單的草稿（#14 計畫 §4.4）。
 *
 * 純函式：表單元件用它組送出的值與即時預覽，server action 仍會用
 * `validateRegistrationInput`／`validateAwardRule` 再驗一次。
 */

import { describeAwardRule, type AwardTier } from './awards';
import { isValidRegistrationUrl, validateAwardRule, type RegistrationInput, type RegistrationPeriod } from './validate';

export interface ContactDraft {
  name: string;
  phone: string;
  email: string;
}

export interface AwardRowDraft {
  minTeams: string;
  places: string;
}

export interface RegistrationDraft {
  deadline: string;
  url: string;
  contacts: ContactDraft[];
  entryFee: string;
  awardRows: AwardRowDraft[];
}

/** What the form submits to `saveRegistration`. */
export interface RegistrationValues {
  deadline: string;
  url: string;
  contacts: ContactDraft[];
  entryFee: string;
  /** Whole numbers become numbers; anything else stays text so the server names the problem. */
  awardRule: { minTeams: number | string; places: number | string }[];
}

export interface RegistrationPeriodDraft {
  opensDate: string;
  opensTime: string;
  opensImmediately: boolean;
  closesDate: string;
  closesTime: string;
}

export function initialRegistrationPeriodDraft(registration: RegistrationInput | null): RegistrationPeriodDraft {
  const period = registration?.period;
  return {
    opensDate: period?.opensAt?.slice(0, 10) ?? '',
    opensTime: period?.opensAt?.slice(11) ?? '00:00',
    opensImmediately: period?.opensImmediately ?? false,
    closesDate: period ? period.closesAt?.slice(0, 10) ?? '' : registration?.deadline ?? '',
    closesTime: period?.closesAt?.slice(11) ?? '23:59',
  };
}

export function registrationPeriodValues(draft: RegistrationPeriodDraft): RegistrationPeriod {
  return {
    opensAt: draft.opensDate === '' ? null : `${draft.opensDate}T${draft.opensTime}`,
    opensImmediately: draft.opensImmediately,
    closesAt: draft.closesDate === '' ? null : `${draft.closesDate}T${draft.closesTime}`,
  };
}

export function initialRegistrationDraft(
  registration: RegistrationInput | null,
  awardRule: readonly AwardTier[] | null,
): RegistrationDraft {
  return {
    deadline: registration?.deadline ?? '',
    url: registration?.url ?? '',
    contacts: (registration?.contacts ?? []).map((contact) => ({
      name: contact.name,
      phone: contact.phone ?? '',
      email: contact.email ?? '',
    })),
    entryFee: registration?.entryFee ?? '',
    awardRows: (awardRule ?? []).map((tier) => ({ minTeams: String(tier.minTeams), places: String(tier.places) })),
  };
}

function wholeNumber(value: string): number | string {
  const trimmed = value.trim();

  return /^\d{1,6}$/u.test(trimmed) ? Number(trimmed) : trimmed;
}

export function registrationValues(draft: RegistrationDraft): RegistrationValues {
  return {
    deadline: draft.deadline,
    url: draft.url,
    contacts: draft.contacts.map((contact) => ({ ...contact })),
    entryFee: draft.entryFee,
    awardRule: draft.awardRows.map((row) => ({ minTeams: wholeNumber(row.minTeams), places: wholeNumber(row.places) })),
  };
}

export type AwardPreview = { ok: true; text: string } | { ok: false; field: string; message: string };

/** The live line under the award table: 「3–5 隊取 1 名；6 隊以上取 2 名」. */
export function awardRulePreview(rows: readonly AwardRowDraft[]): AwardPreview {
  const result = validateAwardRule(rows.map((row) => ({ minTeams: wholeNumber(row.minTeams), places: wholeNumber(row.places) })));

  if (!result.ok) return { ok: false, field: result.field, message: result.message };

  return { ok: true, text: result.value === null ? '未設定（規程不顯示頒獎名額）' : describeAwardRule(result.value) };
}

/**
 * A link target for a registration URL, or `null` when it must be shown as
 * plain text. Only `https:` URLs that pass the same check as the database are
 * linked, and the `href` is the URL parser's serialisation, never the raw text.
 */
export function safeRegistrationHref(url: string | null | undefined): string | null {
  if (typeof url !== 'string' || !isValidRegistrationUrl(url)) return null;

  try {
    const parsed = new URL(url);

    return parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * A short prefix that says which row a validator `field` points at:
 * `contacts.1.phone` → 「第 2 位聯絡人：」, `awardRule.0.places` → 「頒獎名額第 1 級：」.
 */
export function registrationFieldPrefix(field: string): string {
  const contact = /^contacts\.(\d+)\./u.exec(field);

  if (contact !== null) return `第 ${Number(contact[1]) + 1} 位聯絡人：`;

  const award = /^awardRule\.(\d+)\./u.exec(field);

  if (award !== null) return `頒獎名額第 ${Number(award[1]) + 1} 級：`;

  return '';
}
