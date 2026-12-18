import { describe, expect, it } from 'vitest';

import { expandCaseValue } from '../../../scripts/pgtap-cases-sql.mjs';

import cases from './public-text.cases.json';
import {
  MAX_PERSON_NAME_LENGTH,
  codePointLength,
  isValidPublicText,
  normalizePublicText,
  trimPublicText,
} from './public-text';

describe('isValidPublicText — shared case table (same JSON as pgTAP)', () => {
  it.each(cases.cases.map((testCase) => [testCase.label, testCase] as const))('%s', (_label, testCase) => {
    const text = expandCaseValue(testCase.text) as string;
    expect(isValidPublicText(text, testCase.max)).toBe(testCase.valid);
  });

  it('covers U+0000 on the TS side only', () => {
    expect(cases.cases.some((testCase) => 'tsOnly' in testCase && testCase.tsOnly)).toBe(true);
  });
});

describe('codePointLength', () => {
  it('counts code points, not UTF-16 units', () => {
    expect('\u{20000}'.length).toBe(2);
    expect(codePointLength('\u{20000}')).toBe(1);
    expect(codePointLength('風松君')).toBe(3);
  });
});

describe('trimPublicText / normalizePublicText', () => {
  it('strips exactly the shared blank set from both ends, keeping the middle', () => {
    expect(trimPublicText('\u3000\u00A0\uFEFF\u200B \t\n\r\f\v王 小明\u3000\u200B')).toBe('王 小明');
    // U+200C is not in the set, so it is not trimmed (and stays valid).
    expect(trimPublicText('\u200C王')).toBe('\u200C王');
  });

  it('turns blank, whitespace-only and non-string input into null', () => {
    expect(normalizePublicText('', 40)).toEqual({ ok: true, value: null });
    expect(normalizePublicText('\u3000 \u200B', 40)).toEqual({ ok: true, value: null });
    expect(normalizePublicText(undefined, 40)).toEqual({ ok: true, value: null });
    expect(normalizePublicText(null, 40)).toEqual({ ok: true, value: null });
  });

  it('accepts a trimmed value that then passes the stored-value rule', () => {
    const result = normalizePublicText(' 風松君\u3000', 40);
    expect(result).toEqual({ ok: true, value: '風松君' });
    expect(isValidPublicText('風松君', 40)).toBe(true);
  });

  it('rejects inner control and bidi characters', () => {
    expect(normalizePublicText('王\t小明', 40)).toEqual({ ok: false, reason: 'forbidden' });
    expect(normalizePublicText('王\u202E小明', 40)).toEqual({ ok: false, reason: 'forbidden' });
    expect(normalizePublicText('王\u0000小明', 40)).toEqual({ ok: false, reason: 'forbidden' });
  });

  it('measures the limit in code points after trimming', () => {
    const forty = '\u{20000}'.repeat(MAX_PERSON_NAME_LENGTH);
    expect(normalizePublicText(` ${forty} `, MAX_PERSON_NAME_LENGTH)).toEqual({ ok: true, value: forty });
    expect(normalizePublicText(`${forty}a`, MAX_PERSON_NAME_LENGTH)).toEqual({ ok: false, reason: 'tooLong' });
  });
});
