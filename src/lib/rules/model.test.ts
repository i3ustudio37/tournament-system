import { describe, expect, it } from 'vitest';

import { expandCaseValue } from '../../../scripts/pgtap-cases-sql.mjs';

import cases from './sections.cases.json';
import {
  DEFAULT_SECTION_TITLES,
  RULES_SECTION_KEYS,
  chineseNumeral,
  createDefaultRulesDocument,
  newCustomSectionKey,
  normalizeRulesDocument,
  jsonbText,
  numberSections,
  readStoredRulesDocument,
  toStoredRules,
} from './model';

describe('normalizeRulesDocument — shared case table (same JSON as pgTAP)', () => {
  it.each(cases.cases.map((testCase) => [testCase.label, testCase] as const))('%s', (_label, testCase) => {
    expect(normalizeRulesDocument(expandCaseValue(testCase.sections)).ok).toBe(testCase.valid);
  });
});

describe('normalizeRulesDocument', () => {
  it('has the 14 built-in chapters in template order with default titles', () => {
    expect(RULES_SECTION_KEYS).toHaveLength(14);
    expect(Object.keys(DEFAULT_SECTION_TITLES)).toEqual([...RULES_SECTION_KEYS]);

    const doc = createDefaultRulesDocument();
    expect(doc.sections.map((section) => section.key)).toEqual([...RULES_SECTION_KEYS]);
    expect(doc.sections.every((section) => !section.hidden && section.body === '')).toBe(true);
  });

  it('treats no row (null/undefined) as the default document', () => {
    expect(normalizeRulesDocument(null)).toEqual({ ok: true, value: createDefaultRulesDocument() });
    expect(normalizeRulesDocument(undefined)).toEqual({ ok: true, value: createDefaultRulesDocument() });
  });

  it('fills missing built-in chapters at their default positions, visible and empty', () => {
    const result = normalizeRulesDocument({
      version: 1,
      sections: [
        { key: 'venue', hidden: true, body: 'v' },
        { key: 'custom:00000001', hidden: false, title: '附件：同意書', body: '' },
        { key: 'purpose', hidden: false, body: 'p' },
      ],
    });
    if (!result.ok) throw new Error(result.error);

    const keys = result.value.sections.map((section) => section.key);
    expect(keys.filter((key) => key !== 'custom:00000001')).toHaveLength(14);
    // Chapters after `purpose` follow it in default order; the explicit order of what was stored is kept.
    expect(keys.indexOf('organizers')).toBe(keys.indexOf('purpose') + 1);
    expect(keys.indexOf('times')).toBe(keys.indexOf('dates') + 1);
    expect(keys.indexOf('eligibility')).toBe(keys.indexOf('venue') + 1);
    expect(result.value.sections.find((s) => s.key === 'venue')).toMatchObject({ hidden: true, body: 'v' });
    expect(result.value.sections.find((s) => s.key === 'awards')).toEqual({ key: 'awards', hidden: false, body: '' });
  });

  it('orders visible chapters exactly like get_public_rules_v1 (pgTAP "sparse document")', () => {
    // Same stored document and expected keys as supabase/tests/competition_rules_test.sql:
    // the SQL helper private.rules_visible_sections_v1 mirrors this fill rule.
    const result = normalizeRulesDocument({
      version: 1,
      sections: [
        { key: 'custom:0000abcd', hidden: false, title: '附件：同意書', body: 'x' },
        { key: 'times', hidden: true, body: 'hidden times' },
      ],
    });
    if (!result.ok) throw new Error(result.error);

    expect(numberSections(result.value).map((entry) => entry.key)).toEqual([
      'purpose',
      'organizers',
      'coHosts',
      'dates',
      'custom:0000abcd',
      'venue',
      'eligibility',
      'registration',
      'competition',
      'regulations',
      'penalties',
      'appeals',
      'awards',
      'supplementary',
    ]);
  });

  it('puts a missing first chapter at the front', () => {
    const result = normalizeRulesDocument({ version: 1, sections: [{ key: 'organizers', hidden: false, body: '' }] });
    if (!result.ok) throw new Error(result.error);
    expect(result.value.sections[0].key).toBe('purpose');
    expect(result.value.sections[1].key).toBe('organizers');
  });

  it('converts CRLF to LF and rejects a lone CR', () => {
    const ok = normalizeRulesDocument({ version: 1, sections: [{ key: 'purpose', hidden: false, body: 'a\r\nb' }] });
    expect(ok.ok && ok.value.sections[0].body).toBe('a\nb');
    expect(normalizeRulesDocument({ version: 1, sections: [{ key: 'purpose', hidden: false, body: 'a\rb' }] }).ok).toBe(false);
  });

  it('counts body length in code points, not UTF-16 units', () => {
    const body = '\u{20000}'.repeat(5000);
    expect(normalizeRulesDocument({ version: 1, sections: [{ key: 'purpose', hidden: false, body }] }).ok).toBe(true);
  });

  it('points at the offending chapter', () => {
    const result = normalizeRulesDocument({
      version: 1,
      sections: [
        { key: 'purpose', hidden: false, body: '' },
        { key: 'venue', hidden: 'no', body: '' },
      ],
    });
    expect(result).toMatchObject({ ok: false, pointer: { index: 1, key: 'venue', field: 'hidden' } });
  });

  it('rejects __proto__ and constructor properties and non-objects', () => {
    expect(normalizeRulesDocument(JSON.parse('{"version":1,"sections":[],"__proto__":{"x":1}}')).ok).toBe(false);
    expect(
      normalizeRulesDocument(JSON.parse('{"version":1,"sections":[{"key":"purpose","hidden":false,"body":"","constructor":1}]}')).ok,
    ).toBe(false);
    expect(normalizeRulesDocument('x').ok).toBe(false);
    expect(normalizeRulesDocument([]).ok).toBe(false);
    expect(normalizeRulesDocument({ version: 1, sections: [null] }).ok).toBe(false);
  });
});

describe('toStoredRules', () => {
  it('omits built-in titles equal to the default and keeps changed ones and custom ones', () => {
    const stored = toStoredRules({
      version: 1,
      sections: [
        { key: 'purpose', hidden: false, title: '目的', body: 'a' },
        { key: 'organizers', hidden: true, title: '主辦', body: '' },
        { key: 'custom:7f3a9c21', hidden: false, title: '附件', body: '' },
        { key: 'venue', hidden: false, body: '' },
      ],
    });
    expect(stored.sections[0]).toEqual({ key: 'purpose', hidden: false, body: 'a' });
    expect(stored.sections[1]).toEqual({ key: 'organizers', hidden: true, title: '主辦', body: '' });
    expect(stored.sections[2]).toEqual({ key: 'custom:7f3a9c21', hidden: false, title: '附件', body: '' });
    expect(stored.sections[3]).toEqual({ key: 'venue', hidden: false, body: '' });
  });

  it('round-trips through normalizeRulesDocument', () => {
    const doc = createDefaultRulesDocument();
    const again = normalizeRulesDocument(toStoredRules(doc));
    expect(again).toEqual({ ok: true, value: doc });
  });
});

describe('newCustomSectionKey', () => {
  it('is custom: plus 8 lowercase hex digits and valid in a document', () => {
    const key = newCustomSectionKey();
    expect(key).toMatch(/^custom:[0-9a-f]{8}$/);
    expect(newCustomSectionKey()).not.toBe(key);
    expect(normalizeRulesDocument({ version: 1, sections: [{ key, hidden: false, title: 'x', body: '' }] }).ok).toBe(true);
  });
});

describe('chineseNumeral / numberSections', () => {
  it('writes 1 to 30 in Chinese numerals', () => {
    expect([1, 9, 10, 11, 14, 19, 20, 21, 30].map(chineseNumeral)).toEqual([
      '一',
      '九',
      '十',
      '十一',
      '十四',
      '十九',
      '二十',
      '二十一',
      '三十',
    ]);
  });

  it('numbers visible chapters only', () => {
    const doc = createDefaultRulesDocument();
    doc.sections[1].hidden = true;
    const numbered = numberSections(doc);
    expect(numbered).toHaveLength(13);
    expect(numbered.map((item) => item.no).slice(0, 3)).toEqual(['一', '二', '三']);
    expect(numbered[1].key).toBe('coHosts');
  });

  it('gives 附件 chapters no number, no gap, and the appendix flag', () => {
    const doc = createDefaultRulesDocument();
    doc.sections.splice(3, 0, { key: 'custom:00000001', hidden: false, title: '附件：同意書', body: '' });
    const numbered = numberSections(doc);
    expect(numbered[3]).toMatchObject({ no: null, appendix: true, title: '附件：同意書' });
    expect(numbered[4].no).toBe('四');
    expect(numbered.filter((item) => item.appendix)).toHaveLength(1);
  });

  it('treats a renamed built-in chapter whose title starts with 附件 as an appendix', () => {
    const doc = createDefaultRulesDocument();
    doc.sections[13].title = '附件一';
    const numbered = numberSections(doc);
    expect(numbered[13]).toMatchObject({ no: null, appendix: true });
    expect(numbered[12].no).toBe('十三');
  });
});

describe('toStoredRules(normalizeRulesDocument(x)) keeps every built-in chapter', () => {
  // A built-in missing from the stored document counts as visible in SQL
  // (get_public_rules_v1). Dropping a hidden one on save would publish it.
  const inputs: unknown[] = [
    null,
    { version: 1, sections: [] },
    { version: 1, sections: RULES_SECTION_KEYS.map((key) => ({ key, hidden: true, body: 'x' })) },
    {
      version: 1,
      sections: [
        { key: 'registration', hidden: true, title: DEFAULT_SECTION_TITLES.registration, body: '' },
        { key: 'custom:0000abcd', hidden: true, title: '附件', body: '' },
      ],
    },
    ...cases.cases.filter((testCase) => testCase.valid).map((testCase) => expandCaseValue(testCase.sections)),
  ];

  it.each(inputs.map((input, index) => [index, input] as const))('input %i', (_index, input) => {
    const result = normalizeRulesDocument(input);
    if (!result.ok) throw new Error(result.error);

    const stored = toStoredRules(result.value);
    for (const key of RULES_SECTION_KEYS) {
      expect(stored.sections.filter((section) => section.key === key)).toHaveLength(1);
    }
    // Hidden flags survive the round trip.
    for (const section of result.value.sections) {
      expect(stored.sections.find((item) => item.key === section.key)?.hidden).toBe(section.hidden);
    }
  });
});

describe('jsonbText', () => {
  it('prints like PostgreSQL jsonb text: a space after every colon and comma', () => {
    expect(jsonbText({ a: [1, 'x', null], b: { c: true } })).toBe('{"a": [1, "x", null], "b": {"c": true}}');
    expect(jsonbText({ a: 'q"\\\n' })).toBe(`{"a": ${JSON.stringify('q"\\\n')}}`);
    expect(jsonbText([])).toBe('[]');
    expect(jsonbText({})).toBe('{}');
  });
});

describe('readStoredRulesDocument', () => {
  it('maps a stored document without the write limits and fills built-ins', () => {
    const doc = readStoredRulesDocument({
      version: 1,
      sections: [{ key: 'custom:0000abcd', hidden: false, title: '附件', body: '字'.repeat(6000) }],
    });
    expect(doc?.sections).toHaveLength(15);
    expect(doc?.sections.find((section) => section.key === 'custom:0000abcd')?.body).toHaveLength(6000);
  });

  it('treats anything but hidden false as hidden, and refuses a non-document', () => {
    const doc = readStoredRulesDocument({ version: 1, sections: [{ key: 'purpose', hidden: 'false', body: '' }] });
    expect(doc?.sections.find((section) => section.key === 'purpose')?.hidden).toBe(true);
    expect(readStoredRulesDocument('x')).toBeNull();
    expect(readStoredRulesDocument(null)).toEqual(createDefaultRulesDocument());
  });
});
