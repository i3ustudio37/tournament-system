/**
 * 競賽規程文件模型（#14）：章節清單的儲存格式、驗證、補章與編號。
 *
 * Pure。這裡的規則會由 B2 的 SQL 驗證函式 `private.rules_sections_valid_v1` 逐條
 * 鏡射，兩邊共用 `sections.cases.json`。常數集中在 `RULES_LIMITS`，改了要一起改 SQL。
 *
 * 系統資料（單位、日期、賽制…）不存在文件裡，顯示時由 `./derive` 即時推導；文件只存
 * 章節順序、是否隱藏、改過的標題與主辦方自己寫的純文字。
 */

import { codePointLength, isValidPublicText } from '@/lib/text/public-text';

/** 14 個內建章節，順序同範本（計畫 §3.1）。 */
export const RULES_SECTION_KEYS = [
  'purpose',
  'organizers',
  'coHosts',
  'dates',
  'times',
  'venue',
  'eligibility',
  'registration',
  'competition',
  'regulations',
  'penalties',
  'appeals',
  'awards',
  'supplementary',
] as const;

export type BuiltinKey = (typeof RULES_SECTION_KEYS)[number];

export const DEFAULT_SECTION_TITLES: Record<BuiltinKey, string> = {
  purpose: '目的',
  organizers: '主辦單位',
  coHosts: '協辦單位',
  dates: '活動日期',
  times: '活動時間',
  venue: '活動地點',
  eligibility: '參賽資格與組隊方式',
  registration: '報名注意事項',
  competition: '競賽辦法',
  regulations: '比賽規定',
  penalties: '罰則',
  appeals: '申訴',
  awards: '獎勵',
  supplementary: '附則',
};

/** 與 SQL 驗證函式共用的上限。 */
export const RULES_LIMITS = {
  version: 1,
  maxSections: 30,
  maxTitleLength: 40,
  maxBodyLength: 5000,
  /** `octet_length` of the stored sections JSON: 256 KiB. */
  maxTotalBytes: 256 * 1024,
  customKeyPattern: /^custom:[0-9a-f]{8}$/,
} as const;

/** 標題以此開頭的章節不編號、列印另起一頁。 */
export const APPENDIX_TITLE_PREFIX = '附件';

export interface RulesSection {
  /** A built-in key or `custom:` + 8 lowercase hex. */
  key: string;
  hidden: boolean;
  /** Required for custom sections; optional for built-in (absent = default title). */
  title?: string;
  body: string;
}

export interface RulesDocument {
  version: 1;
  sections: RulesSection[];
}

export type RulesPointer = {
  /** Index into `sections`, or null when the problem is at document level. */
  index: number | null;
  key: string | null;
  field: 'document' | 'version' | 'sections' | 'key' | 'hidden' | 'title' | 'body';
};

export type RulesDocumentResult =
  | { ok: true; value: RulesDocument }
  | { ok: false; error: string; pointer: RulesPointer };

export function isBuiltinKey(key: string): key is BuiltinKey {
  return (RULES_SECTION_KEYS as readonly string[]).includes(key);
}

export function isCustomKey(key: string): boolean {
  return RULES_LIMITS.customKeyPattern.test(key);
}

/** The title a chapter shows: its own, else the built-in default. */
export function effectiveTitle(section: RulesSection): string {
  if (section.title !== undefined) return section.title;
  return isBuiltinKey(section.key) ? DEFAULT_SECTION_TITLES[section.key] : '';
}

export function isAppendixTitle(title: string): boolean {
  return title.startsWith(APPENDIX_TITLE_PREFIX);
}

/** A fresh 14-chapter document: every built-in chapter visible and empty. */
export function createDefaultRulesDocument(): RulesDocument {
  return {
    version: 1,
    sections: RULES_SECTION_KEYS.map((key) => ({ key, hidden: false, body: '' })),
  };
}

/** `custom:` + 8 random lowercase hex digits. */
export function newCustomSectionKey(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return `custom:${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** Control characters other than `\n`, and bidi overrides/isolates. */
const BODY_FORBIDDEN = /[\u0000-\u0009\u000B-\u001F\u007F\u202A-\u202E\u2066-\u2069]/u;

const SECTION_PROPS = new Set(['key', 'hidden', 'title', 'body']);
const DOCUMENT_PROPS = new Set(['version', 'sections']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(
  error: string,
  field: RulesPointer['field'],
  index: number | null = null,
  key: string | null = null,
): RulesDocumentResult {
  return { ok: false, error, pointer: { index, key, field } };
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * The text PostgreSQL prints for a jsonb value: like `JSON.stringify`, but with
 * a space after every `:` and `,`. The SQL size limit is `octet_length` of that
 * text, so measuring compact JSON would let TS accept what SQL refuses.
 * (Key order differs in jsonb; the length does not.)
 */
export function jsonbText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(jsonbText).join(', ')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, inner]) => inner !== undefined)
      .map(([key, inner]) => `${JSON.stringify(key)}: ${jsonbText(inner)}`)
      .join(', ')}}`;
  }
  return JSON.stringify(value);
}

/** Built-in sections absent from the stored document, put at their default positions. */
function fillBuiltins(sections: RulesSection[]): RulesSection[] {
  const result = [...sections];

  RULES_SECTION_KEYS.forEach((key, position) => {
    if (result.some((section) => section.key === key)) return;

    // Insert after the nearest earlier built-in chapter (already present by now);
    // the first chapter has none and goes to the front.
    const previous = position === 0 ? null : RULES_SECTION_KEYS[position - 1];
    const at = previous === null ? 0 : result.findIndex((section) => section.key === previous) + 1;

    result.splice(at, 0, { key, hidden: false, body: '' });
  });

  return result;
}

/**
 * Validates a stored (or submitted) sections document and returns the full
 * 14+ chapter document. `null`/`undefined` (no row yet) is the default document.
 */
export function normalizeRulesDocument(raw: unknown): RulesDocumentResult {
  if (raw === null || raw === undefined) {
    return { ok: true, value: createDefaultRulesDocument() };
  }

  if (!isPlainObject(raw)) return fail('規程文件格式不正確。', 'document');

  for (const prop of Object.keys(raw)) {
    if (!DOCUMENT_PROPS.has(prop)) return fail('規程文件含有不允許的欄位。', 'document');
  }

  if (!Object.hasOwn(raw, 'version') || raw.version !== RULES_LIMITS.version) {
    return fail('規程文件版本不正確。', 'version');
  }

  if (!Object.hasOwn(raw, 'sections') || !Array.isArray(raw.sections)) {
    return fail('規程章節必須是清單。', 'sections');
  }

  if (raw.sections.length > RULES_LIMITS.maxSections) {
    return fail(`規程章節最多 ${RULES_LIMITS.maxSections} 章。`, 'sections');
  }

  const seen = new Set<string>();
  const sections: RulesSection[] = [];

  for (const [index, item] of raw.sections.entries()) {
    if (!isPlainObject(item)) return fail('章節格式不正確。', 'sections', index);

    for (const prop of Object.keys(item)) {
      if (!SECTION_PROPS.has(prop)) return fail('章節含有不允許的欄位。', 'sections', index);
    }

    const key = Object.hasOwn(item, 'key') ? item.key : undefined;

    if (typeof key !== 'string' || !(isBuiltinKey(key) || isCustomKey(key))) {
      return fail('章節代碼不正確。', 'key', index);
    }

    if (seen.has(key)) return fail('章節代碼重複。', 'key', index, key);
    seen.add(key);

    if (!Object.hasOwn(item, 'hidden') || typeof item.hidden !== 'boolean') {
      return fail('章節的隱藏設定必須是 true 或 false。', 'hidden', index, key);
    }

    let title: string | undefined;

    if (Object.hasOwn(item, 'title') && item.title !== undefined) {
      if (typeof item.title !== 'string' || !isValidPublicText(item.title, RULES_LIMITS.maxTitleLength)) {
        return fail(`章節標題需為 1 到 ${RULES_LIMITS.maxTitleLength} 字，不可有控制字元或頭尾空白。`, 'title', index, key);
      }
      title = item.title;
    } else if (!isBuiltinKey(key)) {
      return fail('自訂章節必須有標題。', 'title', index, key);
    }

    const rawBody = Object.hasOwn(item, 'body') ? item.body : undefined;

    if (typeof rawBody !== 'string') return fail('章節內容必須是文字。', 'body', index, key);

    const body = rawBody.replace(/\r\n/g, '\n');

    if (BODY_FORBIDDEN.test(body)) {
      return fail('章節內容含有不允許的控制字元。', 'body', index, key);
    }

    if (codePointLength(body) > RULES_LIMITS.maxBodyLength) {
      return fail(`章節內容最多 ${RULES_LIMITS.maxBodyLength} 字。`, 'body', index, key);
    }

    sections.push({ key, hidden: item.hidden, ...(title === undefined ? {} : { title }), body });
  }

  const filled = fillBuiltins(sections);

  // Measure exactly what will be stored (the filled document, default titles
  // dropped) the way SQL does: octet_length(sections::text).
  if (utf8Bytes(jsonbText(toStoredRules({ version: 1, sections: filled }))) > RULES_LIMITS.maxTotalBytes) {
    return fail('規程總長已達上限。', 'sections');
  }

  return { ok: true, value: { version: 1, sections: filled } };
}

/**
 * Reading a stored row: the database CHECK is the authority, so this only maps
 * the shape and fills missing built-ins, without the write limits. Use it when
 * `normalizeRulesDocument` refuses a value SQL accepted (for example a document
 * near the size limit), so the editor still opens; saving runs the full check.
 * Null when the value is not even a sections document.
 */
export function readStoredRulesDocument(raw: unknown): RulesDocument | null {
  if (raw === null || raw === undefined) return createDefaultRulesDocument();
  if (!isPlainObject(raw) || !Object.hasOwn(raw, 'sections') || !Array.isArray(raw.sections)) return null;

  const seen = new Set<string>();
  const sections: RulesSection[] = [];

  for (const item of raw.sections) {
    if (!isPlainObject(item)) continue;

    const key = Object.hasOwn(item, 'key') ? item.key : undefined;
    const body = Object.hasOwn(item, 'body') ? item.body : undefined;
    const title = Object.hasOwn(item, 'title') ? item.title : undefined;

    if (typeof key !== 'string' || !(isBuiltinKey(key) || isCustomKey(key)) || seen.has(key)) continue;
    if (typeof body !== 'string') continue;
    if (typeof title !== 'string' && !isBuiltinKey(key)) continue;

    seen.add(key);
    sections.push({
      key,
      // Same rule as the public RPC: only the boolean false is visible.
      hidden: !(Object.hasOwn(item, 'hidden') && item.hidden === false),
      ...(typeof title === 'string' ? { title } : {}),
      body,
    });
  }

  return { version: 1, sections: fillBuiltins(sections) };
}

/** The shape written to `tournament_rules.sections`: built-in titles equal to the default are omitted. */
export function toStoredRules(doc: RulesDocument): {
  version: 1;
  sections: { key: string; hidden: boolean; title?: string; body: string }[];
} {
  return {
    version: 1,
    sections: doc.sections.map((section) => {
      const keepTitle =
        section.title !== undefined &&
        !(isBuiltinKey(section.key) && section.title === DEFAULT_SECTION_TITLES[section.key]);

      return {
        key: section.key,
        hidden: section.hidden,
        ...(keepTitle ? { title: section.title } : {}),
        body: section.body,
      };
    }),
  };
}

const DIGITS = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

/** 1 → 一, 10 → 十, 11 → 十一, 20 → 二十, 21 → 二十一 (1..99). */
export function chineseNumeral(n: number): string {
  if (n < 10) return DIGITS[n];

  const tens = Math.floor(n / 10);

  return `${tens === 1 ? '' : DIGITS[tens]}十${DIGITS[n % 10]}`;
}

export interface NumberedSection {
  section: RulesSection;
  key: string;
  /** Effective title. */
  title: string;
  /** 一、二… over visible chapters only; null for appendix chapters. */
  no: string | null;
  appendix: boolean;
}

/** Visible chapters in order with their Chinese numeral; appendix chapters take no number. */
export function numberSections(
  doc: RulesDocument,
  /** Visible sections that are still left out (e.g. empty built-in chapters); they take no number. */
  omit: (section: RulesSection) => boolean = () => false,
): NumberedSection[] {
  let counter = 0;

  return doc.sections
    .filter((section) => !section.hidden && !omit(section))
    .map((section) => {
      const title = effectiveTitle(section);
      const appendix = isAppendixTitle(title);

      if (appendix) return { section, key: section.key, title, no: null, appendix };

      counter += 1;

      return { section, key: section.key, title, no: chineseNumeral(counter), appendix };
    });
}
