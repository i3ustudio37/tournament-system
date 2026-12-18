import { describe, expect, it } from 'vitest';

import {
  COPY_ITEM_KEYS,
  DEFAULT_COPY_ITEMS,
  applyCopiedFields,
  copyItemAvailability,
  hasSectionContent,
  isPastDate,
  mergeCopiedRules,
  parseCopyItems,
  projectCopySource,
  taipeiToday,
  type CopyDraft,
  type CopyItem,
  type CopySourceRules,
} from './copy';
import { RULES_SECTION_KEYS, createDefaultRulesDocument, normalizeRulesDocument, type RulesDocument } from './model';
import { parseCopiedFields } from './save-input';

function keyFactory(): () => string {
  let n = 0;
  return () => `custom:${(0xa0000000 + n++).toString(16)}`;
}

function doc(sections: RulesDocument['sections']): RulesDocument {
  const result = normalizeRulesDocument({ version: 1, sections });
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

/** Draft: purpose renamed and written, regulations hidden, one custom chapter in the middle. */
function draftDocument(): RulesDocument {
  return doc([
    { key: 'purpose', hidden: false, title: '宗旨', body: '草稿目的' },
    { key: 'custom:11111111', hidden: true, title: '草稿附則', body: '草稿自訂' },
    { key: 'regulations', hidden: true, body: '草稿規定' },
  ]);
}

/** Source: awards moved first, venue hidden, purpose text (default title), two custom chapters. */
function sourceDocument(): RulesDocument {
  return doc([
    { key: 'awards', hidden: false, body: '來源獎勵' },
    { key: 'purpose', hidden: false, body: '來源目的' },
    { key: 'custom:22222222', hidden: false, title: '附件：同意書', body: '同意書內容' },
    { key: 'venue', hidden: true, title: '比賽場地', body: '' },
    { key: 'custom:33333333', hidden: true, title: '來源附則', body: '附則' },
  ]);
}

const source: CopySourceRules = {
  document: sourceDocument(),
  registration: {
    deadline: '2020-01-01',
    url: 'https://forms.example.com/a',
    contacts: [{ name: '風松君', phone: '0912-345-678', email: null }],
    entryFee: '每隊 600 元',
  },
  awardRule: [{ minTeams: 3, places: 1 }],
};

function draft(): CopyDraft {
  return { document: draftDocument(), copiedFields: {} };
}

function merge(items: CopyItem[], base: CopyDraft = draft()) {
  return mergeCopiedRules(base, projectCopySource(source, items), items, keyFactory());
}

const keys = (document: RulesDocument) => document.sections.map((section) => section.key);

describe('parseCopyItems', () => {
  it('accepts known items and returns them in canonical order', () => {
    expect(parseCopyItems(['contacts', 'sectionsContent', 'contacts'])).toEqual(['sectionsContent', 'contacts']);
  });

  it.each([
    ['unknown key', ['sectionsContent', 'published']],
    ['__proto__', ['__proto__']],
    ['constructor', ['constructor']],
    ['toString', ['toString']],
    ['hasOwnProperty', ['hasOwnProperty']],
    ['public state', ['publishedAt']],
    ['a non-string', [1]],
    ['an empty list', []],
    ['an object', { sectionsContent: true }],
    ['too many', [...COPY_ITEM_KEYS, 'sectionsContent']],
    ['null', null],
  ])('rejects %s', (_label, raw) => {
    expect(parseCopyItems(raw)).toBeNull();
  });
});

describe('copyItemAvailability', () => {
  it('disables every item when the source has no rules row', () => {
    const availability = copyItemAvailability(null);
    for (const key of COPY_ITEM_KEYS) expect(availability[key]).toEqual({ available: false, reason: '來源沒有規程' });
  });

  it('disables empty items so copying cannot clear the draft', () => {
    const availability = copyItemAvailability({
      document: createDefaultRulesDocument(),
      registration: { deadline: null, url: null, contacts: [], entryFee: null },
      awardRule: null,
    });

    expect(availability.sectionsContent.available).toBe(false);
    expect(availability.sectionsContent.reason).toBe('來源沒有填');
    expect(availability.sectionsLayout.available).toBe(true);
    for (const key of ['awardRule', 'entryFee', 'contacts', 'registrationDeadline', 'registrationUrl'] as const) {
      expect(availability[key]).toEqual({ available: false, reason: '來源沒有填' });
    }
  });

  it('enables filled items', () => {
    const availability = copyItemAvailability(source);
    for (const key of COPY_ITEM_KEYS) expect(availability[key].available).toBe(true);
  });

  it('counts a custom chapter or a renamed built-in title as content', () => {
    expect(hasSectionContent(createDefaultRulesDocument())).toBe(false);
    expect(hasSectionContent(doc([{ key: 'custom:abcdef01', hidden: false, title: '附件', body: '' }]))).toBe(true);
    expect(hasSectionContent(doc([{ key: 'purpose', hidden: false, title: '宗旨', body: '' }]))).toBe(true);
  });

  it('never offers the public state', () => {
    expect(Object.keys(copyItemAvailability(source))).toEqual([...COPY_ITEM_KEYS]);
    expect(COPY_ITEM_KEYS).not.toContain('publishedAt' as CopyItem);
  });
});

describe('projectCopySource', () => {
  it('returns only the checked items', () => {
    expect(Object.keys(projectCopySource(source, ['entryFee', 'contacts'])).sort()).toEqual(['contacts', 'entryFee']);
  });

  it('sends no chapter text when only the layout is checked', () => {
    const payload = projectCopySource(source, ['sectionsLayout']);
    expect(payload.sections?.every((section) => section.body === '' && section.title === undefined)).toBe(true);
    expect(payload.sections?.some((section) => section.key.startsWith('custom:'))).toBe(false);
  });

  it('never carries the public state or other row fields', () => {
    const payload = projectCopySource(
      { ...source, ...({ publishedAt: '2026-01-01T00:00:00Z', revision: 9 } as object) } as CopySourceRules,
      [...COPY_ITEM_KEYS],
    );
    expect(Object.keys(payload).sort()).toEqual(
      ['awardRule', 'contacts', 'entryFee', 'registrationPeriod', 'registrationUrl', 'sections'].sort(),
    );
  });
});

describe('mergeCopiedRules', () => {
  it('only sectionsContent: built-in text and titles from source as-is, draft order and hidden kept, customs replaced at the end', () => {
    const result = merge(['sectionsContent']).document;
    const purpose = result.sections.find((section) => section.key === 'purpose');
    const regulations = result.sections.find((section) => section.key === 'regulations');
    const venue = result.sections.find((section) => section.key === 'venue');

    // Source purpose has no custom title: back to the default title.
    expect(purpose).toEqual({ key: 'purpose', hidden: false, body: '來源目的' });
    // Source has no regulations entry with text: empty text; draft's hidden kept.
    expect(regulations).toEqual({ key: 'regulations', hidden: true, body: '' });
    // Renamed title copied; draft visibility (visible) kept although the source hid it.
    expect(venue).toEqual({ key: 'venue', hidden: false, title: '比賽場地', body: '' });
    // Built-in order is the draft's (default order).
    expect(keys(result).slice(0, 14)).toEqual([...RULES_SECTION_KEYS]);
    // Draft custom removed; source customs appended in source order, hidden from source, new keys.
    expect(result.sections.slice(14)).toEqual([
      { key: 'custom:a0000000', hidden: false, title: '附件：同意書', body: '同意書內容' },
      { key: 'custom:a0000001', hidden: true, title: '來源附則', body: '附則' },
    ]);
  });

  it('only sectionsLayout: built-in order and hidden from source, text untouched, draft customs at the end', () => {
    const result = merge(['sectionsLayout']).document;

    // Exactly the source's built-in order (its normalized document).
    expect(keys(result).slice(0, 14)).toEqual(keys(sourceDocument()).filter((key) => !key.startsWith('custom:')));
    expect(result.sections[0].key).toBe('awards');
    const purpose = result.sections.find((section) => section.key === 'purpose');
    const venue = result.sections.find((section) => section.key === 'venue');
    const regulations = result.sections.find((section) => section.key === 'regulations');

    expect(purpose).toEqual({ key: 'purpose', hidden: false, title: '宗旨', body: '草稿目的' });
    expect(venue?.hidden).toBe(true);
    // Source has regulations at its default place and visible.
    expect(regulations).toEqual({ key: 'regulations', hidden: false, body: '草稿規定' });
    expect(result.sections.at(-1)).toEqual({ key: 'custom:11111111', hidden: true, title: '草稿附則', body: '草稿自訂' });
    expect(result.sections).toHaveLength(15);
  });

  it('only sectionsLayout: built-ins missing from the source go to their default place, visible', () => {
    const sparse: CopySourceRules = { ...source, document: { version: 1, sections: [{ key: 'awards', hidden: true, body: '' }] } };
    const result = mergeCopiedRules(draft(), projectCopySource(sparse, ['sectionsLayout']), ['sectionsLayout'], keyFactory()).document;

    expect(keys(result).slice(0, 14)).toEqual(['purpose', ...RULES_SECTION_KEYS.filter((key) => key !== 'purpose')]);
    expect(result.sections.find((section) => section.key === 'awards')?.hidden).toBe(true);
    expect(result.sections.find((section) => section.key === 'regulations')?.hidden).toBe(false);
  });

  it('both: the whole chapter list as the source has it, customs in source positions with new keys', () => {
    const result = merge(['sectionsContent', 'sectionsLayout']).document;
    const expected = sourceDocument().sections.map((section) =>
      section.key === 'custom:22222222' ? { ...section, key: 'custom:a0000000' }
        : section.key === 'custom:33333333' ? { ...section, key: 'custom:a0000001' } : section);

    expect(result.sections).toEqual(expected);
    expect(normalizeRulesDocument(result).ok).toBe(true);
  });

  it('no chapter item: the document stays as the draft', () => {
    const base = draft();
    const result = merge(['entryFee'], base);

    expect(result.document).toEqual(base.document);
    expect(result.document).not.toBe(base.document);
  });

  it('copies checked registration and award fields into copiedFields only', () => {
    const result = merge(['awardRule', 'entryFee', 'contacts']);

    expect(result.copiedFields).toEqual({
      awardRule: [{ minTeams: 3, places: 1 }],
      entryFee: '每隊 600 元',
      contacts: [{ name: '風松君', phone: '0912-345-678', email: null }],
    });
  });

  it('copies deadline and link only when checked', () => {
    expect(merge(['registrationDeadline']).copiedFields).toEqual({
      registrationPeriod: { opensAt: null, opensImmediately: false, closesAt: '2020-01-01T23:59' },
    });
    expect(merge(['registrationUrl']).copiedFields).toEqual({ registrationUrl: 'https://forms.example.com/a' });
  });

  it('keeps earlier copied values for unchecked items', () => {
    const base: CopyDraft = { document: draftDocument(), copiedFields: { entryFee: '舊費用' } };

    expect(merge(['contacts'], base).copiedFields).toEqual({
      entryFee: '舊費用',
      contacts: [{ name: '風松君', phone: '0912-345-678', email: null }],
    });
  });

  it('the default items copy the chapters plus award rule, fee and contacts', () => {
    const result = merge([...DEFAULT_COPY_ITEMS]);

    expect(Object.keys(result.copiedFields).sort()).toEqual(['awardRule', 'contacts', 'entryFee']);
    expect(result.document.sections[0].key).toBe('awards');
  });

  it('never copies the public state, whatever the payload carries', () => {
    const payload = { ...projectCopySource(source, [...COPY_ITEM_KEYS]), publishedAt: '2026-01-01T00:00:00Z' };
    const result = mergeCopiedRules(draft(), payload, [...COPY_ITEM_KEYS], keyFactory());

    expect(Object.keys(result)).toEqual(['document', 'copiedFields']);
    expect(Object.keys(result.copiedFields)).not.toContain('publishedAt');
  });

  it('ignores __proto__ keys in the payload', () => {
    const payload = JSON.parse('{"entryFee":"費用","__proto__":{"polluted":true}}') as object;
    const result = mergeCopiedRules(draft(), payload, ['entryFee'], keyFactory());

    expect(result.copiedFields).toEqual({ entryFee: '費用' });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('applyCopiedFields', () => {
  it('puts copied values over the saved ones; null clears', () => {
    const result = applyCopiedFields(
      { deadline: '2026-11-20', url: null, contacts: [{ name: '甲', phone: null, email: null }], entryFee: '舊' },
      [{ minTeams: 2, places: 1 }],
      { entryFee: null, awardRule: [{ minTeams: 3, places: 1 }] },
    );

    expect(result).toEqual({
      registration: { deadline: '2026-11-20', url: null, contacts: [{ name: '甲', phone: null, email: null }], entryFee: null },
      awardRule: [{ minTeams: 3, places: 1 }],
    });
  });
});

describe('past deadline', () => {
  it('uses the Taiwan calendar', () => {
    expect(taipeiToday(new Date('2026-10-07T16:30:00Z'))).toBe('2026-10-08');
    expect(taipeiToday(new Date('2026-10-07T15:30:00Z'))).toBe('2026-10-07');
  });

  it('flags dates before today only', () => {
    expect(isPastDate('2026-10-07', '2026-10-08')).toBe(true);
    expect(isPastDate('2026-10-08', '2026-10-08')).toBe(false);
    expect(isPastDate(null, '2026-10-08')).toBe(false);
  });
});

describe('parseCopiedFields (saveRules copiedFields)', () => {
  it('accepts the five keys, validated, and null clears', () => {
    expect(parseCopiedFields({
      awardRule: null,
      entryFee: null,
      contacts: null,
      registrationPeriod: { opensAt: null, opensImmediately: false, closesAt: null },
      registrationUrl: null,
    })).toEqual({
      ok: true,
      value: { awardRule: null, entryFee: null, contacts: [], registrationPeriod: { opensAt: null, opensImmediately: false, closesAt: null }, registrationUrl: null },
    });
  });

  it('builds the result key by key', () => {
    const result = parseCopiedFields({ entryFee: '每隊 600 元' });
    expect(result).toEqual({ ok: true, value: { entryFee: '每隊 600 元' } });
  });

  it.each([
    ['an unknown key', { entryFee: '費用', publishedAt: '2026-01-01' }],
    ['__proto__', JSON.parse('{"entryFee":"費用","__proto__":{"x":1}}')],
    ['constructor', { constructor: 'x' }],
    ['a javascript: link', { registrationUrl: 'javascript:alert(1)' }],
    ['an http link', { registrationUrl: 'http://example.com' }],
    ['four contacts', { contacts: [{ name: '甲' }, { name: '乙' }, { name: '丙' }, { name: '丁' }] }],
    ['a legacy deadline value key', { registrationDeadline: '2026-02-28' }],
    ['a bad date', { registrationPeriod: { opensAt: null, opensImmediately: true, closesAt: '2026-02-30T18:30' } }],
    ['a multi-line fee', { entryFee: '一\n二' }],
    ['a bad award rule', { awardRule: [{ minTeams: 6, places: 2 }, { minTeams: 3, places: 1 }] }],
    ['an array', []],
    ['a string', 'x'],
  ])('rejects %s', (_label, raw) => {
    expect(parseCopiedFields(raw).ok).toBe(false);
  });
});
