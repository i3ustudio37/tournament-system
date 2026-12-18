/**
 * `tournament_rules` 列與兩支規程 RPC 回應的純轉換（#14，計畫 §2.1、§5.2）。
 *
 * 沒有 I/O；資料庫讀寫在 `./repository`（server-only）。寫入物件一律逐一指名欄位，
 * 不展開呼叫端傳進來的物件，所以多帶的屬性（含 `__proto__`）不會變成欄位。
 */

import type { AwardTier } from './awards';
import { normalizeRulesDocument, readStoredRulesDocument, toStoredRules, type RulesDocument } from './model';
import { registrationInstant, registrationLocalMinute, validateAwardRule, validateRegistrationInput,
  type RegistrationContact, type RegistrationInput, type RegistrationPeriod } from './validate';

/** Columns the owner reads. */
export const RULES_COLUMNS =
  'tournament_id, sections, registration_deadline, registration_opens_at, registration_opens_immediately, registration_closes_at, registration_url, contacts, entry_fee, award_rule, revision, published_at, content_updated_at' as const;

export interface RulesRow {
  tournament_id: string;
  sections: unknown;
  registration_deadline: string | null;
  registration_opens_at?: string | null;
  registration_opens_immediately?: boolean;
  registration_closes_at?: string | null;
  registration_url: string | null;
  contacts: unknown;
  entry_fee: string | null;
  award_rule: unknown;
  revision: number;
  published_at: string | null;
  content_updated_at: string;
}

/** The owner's rules row, normalized (missing built-in chapters filled in). */
export interface RulesRecord {
  tournamentId: string;
  document: RulesDocument;
  registration: RegistrationInput;
  awardRule: AwardTier[] | null;
  /** CAS token for the next save. */
  revision: number;
  /** null = the rules are not public. */
  publishedAt: string | null;
  contentUpdatedAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/**
 * Stored registration fields as they are. The database CHECKs accepted them,
 * so a value the stricter app validator would refuse (say a link with `%` in
 * the host) is still shown; the next save validates it again.
 */
function readStoredRegistration(row: RulesRow): RegistrationInput {
  const period = row.registration_opens_immediately === undefined ? {} : { period: {
    opensAt: registrationLocalMinute(row.registration_opens_at ?? null),
    opensImmediately: row.registration_opens_immediately,
    closesAt: registrationLocalMinute(row.registration_closes_at ?? null),
  } };
  const strict = validateRegistrationInput({
    deadline: row.registration_deadline,
    url: row.registration_url,
    contacts: row.contacts,
    entryFee: row.entry_fee,
  });

  if (strict.ok) return { ...strict.value, ...period };

  return {
    deadline: stringOrNull(row.registration_deadline),
    ...period,
    url: stringOrNull(row.registration_url),
    contacts: (Array.isArray(row.contacts) ? row.contacts : []).flatMap((item: unknown) =>
      isRecord(item) && typeof item.name === 'string'
        ? [{ name: item.name, phone: stringOrNull(item.phone), email: stringOrNull(item.email) }]
        : [],
    ),
    entryFee: stringOrNull(row.entry_fee),
  };
}

function readStoredAwardRule(raw: unknown): AwardTier[] | null {
  const strict = validateAwardRule(raw);

  if (strict.ok) return strict.value;
  if (!Array.isArray(raw)) return null;

  return raw.flatMap((item: unknown) =>
    isRecord(item) && Number.isInteger(item.minTeams) && Number.isInteger(item.places)
      ? [{ minTeams: item.minTeams as number, places: item.places as number }]
      : [],
  );
}

/**
 * The owner's row for the editor. The database is the authority on read: a
 * value SQL accepted never makes this fail, even when the app's write
 * validation is stricter (that runs again on save). Null only for a row that
 * is not even the stored shape.
 */
export function readRulesRow(row: RulesRow): RulesRecord | null {
  const strict = normalizeRulesDocument(row.sections);
  const document = strict.ok ? strict.value : readStoredRulesDocument(row.sections);

  if (document === null) return null;
  if (!Number.isSafeInteger(row.revision) || row.revision < 0) return null;

  return {
    tournamentId: row.tournament_id,
    document,
    registration: readStoredRegistration(row),
    awardRule: readStoredAwardRule(row.award_rule),
    revision: row.revision,
    publishedAt: row.published_at,
    contentUpdatedAt: row.content_updated_at,
  };
}

/**
 * Registration and award fields copied from another tournament ("從上一場複製",
 * plan §4.3). Only present keys are written; `null` clears. Values must already
 * have passed `validateRegistrationInput` / `validateAwardRule`.
 */
export interface CopiedRulesFields {
  registrationPeriod?: RegistrationPeriod;
  registrationUrl?: string | null;
  contacts?: RegistrationContact[];
  entryFee?: string | null;
  awardRule?: AwardTier[] | null;
}

export const COPIED_RULES_FIELD_KEYS = [
  'registrationPeriod',
  'registrationUrl',
  'contacts',
  'entryFee',
  'awardRule',
] as const;

/** The database columns of the registration and award fields. */
type ContactColumn = { name: string; phone: string | null; email: string | null };
type AwardColumn = { minTeams: number; places: number };

export interface RulesFieldColumns {
  registration_opens_at?: string | null;
  registration_opens_immediately?: boolean;
  registration_closes_at?: string | null;
  registration_url?: string | null;
  contacts?: ContactColumn[];
  entry_fee?: string | null;
  award_rule?: AwardColumn[] | null;
}

function contactColumns(contacts: readonly RegistrationContact[]): ContactColumn[] {
  return contacts.map((contact) => ({ name: contact.name, phone: contact.phone, email: contact.email }));
}

function awardColumns(rule: readonly AwardTier[] | null): AwardColumn[] | null {
  return rule === null ? null : rule.map((tier) => ({ minTeams: tier.minTeams, places: tier.places }));
}

function periodColumns(period: RegistrationPeriod) {
  return {
    registration_opens_at: registrationInstant(period.opensAt),
    registration_opens_immediately: period.opensImmediately,
    registration_closes_at: registrationInstant(period.closesAt),
  };
}

/** Only the copied keys that are own properties, each named; nothing else passes. */
export function copiedFieldColumns(copied: CopiedRulesFields): RulesFieldColumns {
  const columns: RulesFieldColumns = {};

  if (copied.registrationPeriod !== undefined) Object.assign(columns, periodColumns(copied.registrationPeriod));
  if (Object.hasOwn(copied, 'registrationUrl')) columns.registration_url = copied.registrationUrl ?? null;
  if (Object.hasOwn(copied, 'contacts')) columns.contacts = contactColumns(copied.contacts ?? []);
  if (Object.hasOwn(copied, 'entryFee')) columns.entry_fee = copied.entryFee ?? null;
  if (Object.hasOwn(copied, 'awardRule')) columns.award_rule = awardColumns(copied.awardRule ?? null);

  return columns;
}

/** The registration and award columns for the 「報名與頒獎」 form. */
export function registrationColumns(registration: RegistrationInput, awardRule: AwardTier[] | null): RulesFieldColumns {
  return {
    ...(registration.period ? periodColumns(registration.period) : {
      registration_closes_at: registrationInstant(registration.deadline === null ? null : `${registration.deadline}T23:59`),
    }),
    registration_url: registration.url,
    contacts: contactColumns(registration.contacts),
    entry_fee: registration.entryFee,
    award_rule: awardColumns(awardRule),
  };
}

/** The stored `sections` value of a normalized document. */
export function sectionsColumn(document: RulesDocument): ReturnType<typeof toStoredRules> {
  return toStoredRules(document);
}

export type SetRulesPublicResult =
  | { ok: true; publishedAt: string | null }
  | { ok: false; code: 'invalid' | 'not_found' | 'no_rules' | 'empty_rules' | 'error' };

const SET_PUBLIC_CODES = new Set(['invalid', 'not_found', 'no_rules', 'empty_rules']);

/** Strict reading of `set_rules_public_v1`; anything unexpected is `error`. */
export function readSetRulesPublicResponse(raw: unknown): SetRulesPublicResult {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, code: 'error' };

  const value = raw as Record<string, unknown>;
  const keys = Object.keys(value).sort().join(',');

  if (value.ok === true && keys === 'ok,publishedAt') {
    const publishedAt = value.publishedAt;

    if (publishedAt === null) return { ok: true, publishedAt: null };
    if (typeof publishedAt === 'string' && !Number.isNaN(Date.parse(publishedAt))) return { ok: true, publishedAt };

    return { ok: false, code: 'error' };
  }

  if (value.ok === false && keys === 'code,ok' && typeof value.code === 'string' && SET_PUBLIC_CODES.has(value.code)) {
    return { ok: false, code: value.code as 'invalid' | 'not_found' | 'no_rules' | 'empty_rules' };
  }

  return { ok: false, code: 'error' };
}
