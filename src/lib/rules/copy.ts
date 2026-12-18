/**
 * 「從上一場複製」（#14 計畫 §4.3）：勾選清單、來源可用性與合併進草稿。
 *
 * Pure。合併只改編輯頁的草稿，不寫入；草稿之後仍要經 `saveRules` 的完整驗證。
 *
 * 安全規則：
 * - 勾選項目只認固定 `Set` 裡的 7 個 key（`__proto__`、`constructor` 等字串不在其中）。
 * - `copiedFields` 只認 5 個 key，用 `Object.hasOwn` 判斷，物件一律逐一指名欄位組出，
 *   不展開來源或呼叫端的物件。
 * - 公開狀態不在清單裡，也不在任何回傳物件裡：永遠不複製。
 */

import type { AwardTier } from './awards';
import {
  DEFAULT_SECTION_TITLES,
  isBuiltinKey,
  isCustomKey,
  newCustomSectionKey,
  readStoredRulesDocument,
  type RulesDocument,
  type RulesSection,
} from './model';
import { COPIED_RULES_FIELD_KEYS, type CopiedRulesFields } from './records';
import type { RegistrationContact, RegistrationInput, RegistrationPeriod } from './validate';

export const COPY_ITEM_KEYS = [
  'sectionsContent',
  'sectionsLayout',
  'awardRule',
  'entryFee',
  'contacts',
  'registrationDeadline',
  'registrationUrl',
] as const;

export type CopyItem = (typeof COPY_ITEM_KEYS)[number];

const COPY_ITEM_SET: ReadonlySet<string> = new Set(COPY_ITEM_KEYS);

/** The five registration/award items; one-to-one with `saveRules`' `copiedFields` keys. */
export const COPIED_FIELD_ITEMS = ['awardRule', 'entryFee', 'contacts', 'registrationDeadline', 'registrationUrl'] as const;

export type CopiedFieldItem = (typeof COPIED_FIELD_ITEMS)[number];

const COPIED_FIELD_SET: ReadonlySet<string> = new Set(COPIED_FIELD_ITEMS);

/** Checked by default: the chapters plus award rule, fee and contacts; deadline and link differ every time. */
export const DEFAULT_COPY_ITEMS: readonly CopyItem[] = ['sectionsContent', 'sectionsLayout', 'awardRule', 'entryFee', 'contacts'];

export const COPY_ITEM_LABELS: Record<CopyItem, string> = {
  sectionsContent: '章節內容（內建章節的文字與改過的標題、全部自訂章節）',
  sectionsLayout: '章節順序與隱藏設定',
  awardRule: '頒獎名額規則',
  entryFee: '費用',
  contacts: '聯絡人',
  registrationDeadline: '報名期限',
  registrationUrl: '報名連結',
};

export function isCopyItem(value: unknown): value is CopyItem {
  return typeof value === 'string' && COPY_ITEM_SET.has(value);
}

export function isCopiedFieldKey(value: string): value is CopiedFieldItem {
  return COPIED_FIELD_SET.has(value);
}

/**
 * The checked items from the browser, or `null` when the list is not an array
 * of known item keys (one unknown key refuses the whole request). Duplicates
 * collapse; the result keeps the canonical order.
 */
export function parseCopyItems(raw: unknown): CopyItem[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > COPY_ITEM_KEYS.length) return null;
  if (!raw.every(isCopyItem)) return null;

  return COPY_ITEM_KEYS.filter((key) => raw.includes(key));
}

/** What the copy reads from the source row (never its public state). */
export interface CopySourceRules {
  document: RulesDocument;
  registration: RegistrationInput;
  awardRule: AwardTier[] | null;
}

export type CopyAvailability = Record<CopyItem, { available: boolean; reason: string | null }>;

export const NO_SOURCE_RULES_REASON = '來源沒有規程';
export const SOURCE_EMPTY_REASON = '來源沒有填';

/** A chapter text, a renamed built-in title or any custom chapter. */
export function hasSectionContent(document: RulesDocument): boolean {
  return document.sections.some(
    (section) =>
      section.body !== '' ||
      isCustomKey(section.key) ||
      (isBuiltinKey(section.key) && section.title !== undefined && section.title !== DEFAULT_SECTION_TITLES[section.key]),
  );
}

function fieldAvailable(source: CopySourceRules, item: CopiedFieldItem): boolean {
  switch (item) {
    case 'awardRule':
      return source.awardRule !== null && source.awardRule.length > 0;
    case 'entryFee':
      return source.registration.entryFee !== null;
    case 'contacts':
      return source.registration.contacts.length > 0;
    case 'registrationDeadline':
      return hasRegistrationPeriod(copyablePeriod(source.registration));
    case 'registrationUrl':
      return source.registration.url !== null;
  }
}

/**
 * Which items can be copied. No source row disables all seven; an item the
 * source never filled is disabled so copying cannot silently clear the draft.
 */
export function copyItemAvailability(source: CopySourceRules | null): CopyAvailability {
  const entry = (available: boolean, reason: string) => ({ available, reason: available ? null : reason });

  if (source === null) {
    return Object.fromEntries(COPY_ITEM_KEYS.map((key) => [key, entry(false, NO_SOURCE_RULES_REASON)])) as CopyAvailability;
  }

  return {
    sectionsContent: entry(hasSectionContent(source.document), SOURCE_EMPTY_REASON),
    sectionsLayout: entry(true, SOURCE_EMPTY_REASON),
    awardRule: entry(fieldAvailable(source, 'awardRule'), SOURCE_EMPTY_REASON),
    entryFee: entry(fieldAvailable(source, 'entryFee'), SOURCE_EMPTY_REASON),
    contacts: entry(fieldAvailable(source, 'contacts'), SOURCE_EMPTY_REASON),
    registrationDeadline: entry(fieldAvailable(source, 'registrationDeadline'), SOURCE_EMPTY_REASON),
    registrationUrl: entry(fieldAvailable(source, 'registrationUrl'), SOURCE_EMPTY_REASON),
  };
}

/** The checked items the browser receives from `loadCopySource`; unchecked items are absent. */
export interface CopyPayload {
  /** Present when `sectionsContent` or `sectionsLayout` is checked. Layout only: built-in keys and `hidden`, no text. */
  sections?: RulesSection[];
  awardRule?: AwardTier[] | null;
  entryFee?: string | null;
  contacts?: RegistrationContact[];
  registrationPeriod?: RegistrationPeriod;
  registrationUrl?: string | null;
}

function copyablePeriod(registration: RegistrationInput): RegistrationPeriod {
  return registration.period ?? {
    opensAt: null,
    opensImmediately: false,
    closesAt: registration.deadline === null ? null : `${registration.deadline}T23:59`,
  };
}

function hasRegistrationPeriod(period: RegistrationPeriod): boolean {
  return period.opensAt !== null || period.opensImmediately || period.closesAt !== null;
}

function cloneSection(section: RulesSection): RulesSection {
  return {
    key: section.key,
    hidden: section.hidden,
    ...(section.title === undefined ? {} : { title: section.title }),
    body: section.body,
  };
}

function cloneContacts(contacts: readonly RegistrationContact[]): RegistrationContact[] {
  return contacts.map((contact) => ({ name: contact.name, phone: contact.phone, email: contact.email }));
}

function cloneAwardRule(rule: readonly AwardTier[] | null): AwardTier[] | null {
  return rule === null ? null : rule.map((tier) => ({ minTeams: tier.minTeams, places: tier.places }));
}

/** Only the checked items of the source, each named; nothing else of the row leaves the server. */
export function projectCopySource(source: CopySourceRules, items: readonly CopyItem[]): CopyPayload {
  const payload: CopyPayload = {};
  const content = items.includes('sectionsContent');
  const layout = items.includes('sectionsLayout');

  if (content) {
    payload.sections = source.document.sections.map(cloneSection);
  } else if (layout) {
    payload.sections = source.document.sections
      .filter((section) => isBuiltinKey(section.key))
      .map((section) => ({ key: section.key, hidden: section.hidden, body: '' }));
  }

  if (items.includes('awardRule')) payload.awardRule = cloneAwardRule(source.awardRule);
  if (items.includes('entryFee')) payload.entryFee = source.registration.entryFee;
  if (items.includes('contacts')) payload.contacts = cloneContacts(source.registration.contacts);
  if (items.includes('registrationDeadline')) payload.registrationPeriod = { ...copyablePeriod(source.registration) };
  if (items.includes('registrationUrl')) payload.registrationUrl = source.registration.url;

  return payload;
}

/** The editor's draft: chapters plus registration/award values copied but not saved yet. */
export interface CopyDraft {
  document: RulesDocument;
  copiedFields: CopiedRulesFields;
}

/** Copied values, key by key from own properties only. */
export function cloneCopiedFields(fields: CopiedRulesFields): CopiedRulesFields {
  const result: CopiedRulesFields = {};

  if (Object.hasOwn(fields, 'awardRule')) result.awardRule = cloneAwardRule(fields.awardRule ?? null);
  if (Object.hasOwn(fields, 'entryFee')) result.entryFee = fields.entryFee ?? null;
  if (Object.hasOwn(fields, 'contacts')) result.contacts = cloneContacts(fields.contacts ?? []);
  if (Object.hasOwn(fields, 'registrationPeriod') && fields.registrationPeriod !== undefined) {
    result.registrationPeriod = { ...fields.registrationPeriod };
  }
  if (Object.hasOwn(fields, 'registrationUrl')) result.registrationUrl = fields.registrationUrl ?? null;

  return result;
}

/** A successful save consumes only the copied values that it actually applied. */
export function remainingCopiedFields(latest: CopiedRulesFields, submitted: CopiedRulesFields): CopiedRulesFields {
  const remaining = cloneCopiedFields(latest);
  for (const key of COPIED_RULES_FIELD_KEYS) {
    if (Object.hasOwn(submitted, key) && JSON.stringify(remaining[key]) === JSON.stringify(submitted[key])) {
      delete remaining[key];
    }
  }
  return remaining;
}

function uniqueCustomKey(taken: Set<string>, newKey: () => string): string {
  for (;;) {
    const key = newKey();

    if (!taken.has(key)) {
      taken.add(key);
      return key;
    }
  }
}

/** The source's sections with every missing built-in chapter at its default place, visible and empty. */
function fullSource(sections: readonly RulesSection[]): RulesSection[] {
  return readStoredRulesDocument({ version: 1, sections: sections.map(cloneSection) })?.sections ?? [];
}

function mergeSections(
  draft: RulesDocument,
  sourceSections: readonly RulesSection[],
  content: boolean,
  layout: boolean,
  newKey: () => string,
): RulesDocument {
  const source = fullSource(sourceSections);
  const taken = new Set<string>();
  const renewCustom = (section: RulesSection): RulesSection => ({
    key: uniqueCustomKey(taken, newKey),
    hidden: section.hidden,
    title: section.title ?? '',
    body: section.body,
  });

  if (content && layout) {
    // The whole chapter list as the source has it; custom chapters get new keys.
    return {
      version: 1,
      sections: source.map((section) => (isBuiltinKey(section.key) ? cloneSection(section) : renewCustom(section))),
    };
  }

  if (content) {
    const byKey = new Map(source.map((section) => [section.key, section]));
    const builtins = draft.sections
      .filter((section) => isBuiltinKey(section.key))
      .map((section) => {
        const from = byKey.get(section.key);

        // Text and title exactly as the source has them; no title there = default title.
        return {
          key: section.key,
          hidden: section.hidden,
          ...(from?.title === undefined ? {} : { title: from.title }),
          body: from?.body ?? '',
        };
      });
    const customs = source.filter((section) => isCustomKey(section.key)).map(renewCustom);

    return { version: 1, sections: [...builtins, ...customs] };
  }

  // Layout only: built-in order and visibility from the source, text untouched;
  // the draft's own custom chapters follow in their current order.
  const draftByKey = new Map(draft.sections.map((section) => [section.key, section]));
  const builtins = source
    .filter((section) => isBuiltinKey(section.key))
    .map((section) => {
      const current = draftByKey.get(section.key);

      return {
        key: section.key,
        hidden: section.hidden,
        ...(current?.title === undefined ? {} : { title: current.title }),
        body: current?.body ?? '',
      };
    });
  const customs = draft.sections.filter((section) => isCustomKey(section.key)).map(cloneSection);

  return { version: 1, sections: [...builtins, ...customs] };
}

/**
 * Merges the checked items of a copy source into the draft. Unchecked items
 * keep the draft as it is (including values copied earlier and not saved).
 * The public state is not an item and is never touched.
 */
export function mergeCopiedRules(
  draft: CopyDraft,
  source: CopyPayload,
  items: readonly CopyItem[],
  newKey: () => string = newCustomSectionKey,
): CopyDraft {
  const content = items.includes('sectionsContent');
  const layout = items.includes('sectionsLayout');
  const document =
    (content || layout) && Array.isArray(source.sections)
      ? mergeSections(draft.document, source.sections, content, layout, newKey)
      : { version: 1 as const, sections: draft.document.sections.map(cloneSection) };

  const copiedFields = cloneCopiedFields(draft.copiedFields);

  if (items.includes('awardRule') && Object.hasOwn(source, 'awardRule')) copiedFields.awardRule = cloneAwardRule(source.awardRule ?? null);
  if (items.includes('entryFee') && Object.hasOwn(source, 'entryFee')) copiedFields.entryFee = source.entryFee ?? null;
  if (items.includes('contacts') && Object.hasOwn(source, 'contacts')) copiedFields.contacts = cloneContacts(source.contacts ?? []);
  if (items.includes('registrationDeadline') && Object.hasOwn(source, 'registrationPeriod') && source.registrationPeriod) {
    copiedFields.registrationPeriod = { ...source.registrationPeriod };
  }
  if (items.includes('registrationUrl') && Object.hasOwn(source, 'registrationUrl')) {
    copiedFields.registrationUrl = source.registrationUrl ?? null;
  }

  return { document, copiedFields };
}

/** The registration and award values the editor shows: saved values with copied ones on top. */
export function applyCopiedFields(
  registration: RegistrationInput,
  awardRule: AwardTier[] | null,
  copied: CopiedRulesFields,
): { registration: RegistrationInput; awardRule: AwardTier[] | null } {
  return {
    registration: {
      deadline: copied.registrationPeriod ? copied.registrationPeriod.closesAt?.slice(0, 10) ?? null : registration.deadline,
      ...((copied.registrationPeriod ?? registration.period) && { period: copied.registrationPeriod ?? registration.period }),
      url: Object.hasOwn(copied, 'registrationUrl') ? copied.registrationUrl ?? null : registration.url,
      contacts: cloneContacts(Object.hasOwn(copied, 'contacts') ? copied.contacts ?? [] : registration.contacts),
      entryFee: Object.hasOwn(copied, 'entryFee') ? copied.entryFee ?? null : registration.entryFee,
    },
    awardRule: cloneAwardRule(Object.hasOwn(copied, 'awardRule') ? copied.awardRule ?? null : awardRule),
  };
}

/** Today's date in Taiwan (`YYYY-MM-DD`), the calendar the organizers use. */
export function taipeiToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** Whether a `YYYY-MM-DD` date is before `today`. */
export function isPastDate(date: string | null, today: string): boolean {
  return date !== null && date < today;
}
