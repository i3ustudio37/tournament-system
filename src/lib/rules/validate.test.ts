import { describe, expect, it } from 'vitest';

import { expandUrlCase } from '../../../scripts/pgtap-cases-sql.mjs';

import urlCases from './registration-url.cases.json';
import { isValidRegistrationUrl, validateAwardRule, validateRegistrationInput, validateRegistrationUrl } from './validate';

describe('isValidRegistrationUrl — shared case table (same JSON as pgTAP rules_url_valid_v1)', () => {
  it.each(urlCases.cases.map((testCase) => [testCase.label, testCase] as const))('%s', (_label, testCase) => {
    expect(isValidRegistrationUrl(expandUrlCase(testCase.url))).toBe(testCase.valid);
  });
});

const base = { deadline: null, url: null, contacts: [], entryFee: null };

describe('validateRegistrationInput — url', () => {
  it.each([
    ['https://example.com/register?id=1#top', true],
    ['  https://example.com  ', true],
    ['http://example.com', false],
    ['javascript:alert(1)', false],
    ['HTTPS://example.com', false],
    ['https://user:pw@example.com', false],
    ['https://user@example.com', false],
    ['https://example.com\\@evil.com', false],
    ['https://example.com/<script>', false],
    ['https://example.com/"x', false],
    ["https://example.com/'x", false],
    ['https://example.com/`x', false],
    ['https://exa mple.com', false],
    ['https://', false],
    [`https://example.com/${'a'.repeat(500)}`, false],
  ])('%s -> %s', (url, ok) => {
    expect(validateRegistrationInput({ ...base, url }).ok).toBe(ok);
  });

  it('blank url is null and a non-string is rejected', () => {
    expect(validateRegistrationUrl('  ')).toEqual({ ok: true, value: null });
    expect(validateRegistrationUrl(5).ok).toBe(false);
  });
});

describe('validateRegistrationInput — other fields', () => {
  it('accepts a full valid input and trims', () => {
    const result = validateRegistrationInput({
      deadline: '2026-11-20',
      url: 'https://example.com',
      contacts: [{ name: ' 風松君 ', phone: '0912-345-678', email: 'ming@example.com' }],
      entryFee: ' 每隊 1,800 元 ',
    });
    expect(result).toEqual({
      ok: true,
      value: {
        deadline: '2026-11-20',
        url: 'https://example.com',
        contacts: [{ name: '風松君', phone: '0912-345-678', email: 'ming@example.com' }],
        entryFee: '每隊 1,800 元',
      },
    });
  });

  it('validates the deadline as a real calendar date', () => {
    expect(validateRegistrationInput({ ...base, deadline: '2026-02-30' }).ok).toBe(false);
    expect(validateRegistrationInput({ ...base, deadline: '2026/11/20' }).ok).toBe(false);
    expect(validateRegistrationInput({ ...base, deadline: '' })).toMatchObject({ ok: true, value: { deadline: null } });
  });

  it('validates phone and email', () => {
    const contact = (extra: object) => validateRegistrationInput({ ...base, contacts: [{ name: 'A', ...extra }] });
    expect(contact({ phone: '02-2345 6789#12' }).ok).toBe(true);
    expect(contact({ phone: '12345' }).ok).toBe(false);
    expect(contact({ phone: 'abc-defg' }).ok).toBe(false);
    expect(contact({ phone: '1'.repeat(31) }).ok).toBe(false);
    expect(contact({ email: 'a.b+c@example.co' }).ok).toBe(true);
    expect(contact({ email: 'a@b' }).ok).toBe(false);
    expect(contact({ email: 'a?x=1@example.com' }).ok).toBe(false);
    expect(contact({ email: `${'a'.repeat(110)}@example.com` }).ok).toBe(false);
  });

  it('validates the contact name and extra properties', () => {
    expect(validateRegistrationInput({ ...base, contacts: [{ phone: '0912345678' }] })).toMatchObject({
      ok: false,
      field: 'contacts.0.name',
    });
    expect(validateRegistrationInput({ ...base, contacts: [{ name: 'a'.repeat(41) }] }).ok).toBe(false);
    expect(validateRegistrationInput({ ...base, contacts: [{ name: 'A\u202EB' }] }).ok).toBe(false);
    expect(validateRegistrationInput({ ...base, contacts: [{ name: 'A', role: 'x' }] }).ok).toBe(false);
  });

  it('allows 0 to 3 contacts and skips blank rows', () => {
    const named = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `聯絡人${i}` }));
    expect(validateRegistrationInput({ ...base, contacts: named(3) }).ok).toBe(true);
    expect(validateRegistrationInput({ ...base, contacts: named(4) })).toMatchObject({ ok: false, field: 'contacts' });
    expect(
      validateRegistrationInput({ ...base, contacts: [...named(3), { name: '', phone: '', email: '' }] }).ok,
    ).toBe(true);
  });

  it('validates the entry fee as one public-text line of at most 200 characters', () => {
    expect(validateRegistrationInput({ ...base, entryFee: 'a'.repeat(200) }).ok).toBe(true);
    expect(validateRegistrationInput({ ...base, entryFee: 'a'.repeat(201) }).ok).toBe(false);
    expect(validateRegistrationInput({ ...base, entryFee: 'a\nb' }).ok).toBe(false);
    expect(validateRegistrationInput({ ...base, entryFee: 12 }).ok).toBe(false);
  });

  it('rejects extra and prototype keys at every level', () => {
    expect(validateRegistrationInput({ ...base, extra: 1 }).ok).toBe(false);
    expect(validateRegistrationInput(JSON.parse('{"__proto__":{"a":1}}')).ok).toBe(false);
    expect(validateRegistrationInput({ ...base, contacts: [JSON.parse('{"name":"A","__proto__":{}}')] }).ok).toBe(false);
    expect(validateRegistrationInput({ ...base, constructor: 1 }).ok).toBe(false);
    expect(validateRegistrationInput(null).ok).toBe(false);
    expect(validateRegistrationInput([]).ok).toBe(false);
  });
});

describe('validateAwardRule', () => {
  const tier = (minTeams: number, places: number) => ({ minTeams, places });

  it('accepts null, empty (as null) and a valid ladder', () => {
    expect(validateAwardRule(null)).toEqual({ ok: true, value: null });
    expect(validateAwardRule([])).toEqual({ ok: true, value: null });
    expect(validateAwardRule([tier(3, 1), tier(6, 2), tier(10, 3), tier(15, 4)]).ok).toBe(true);
    expect(validateAwardRule([tier(3, 2), tier(6, 2)]).ok).toBe(true);
  });

  it('requires strictly increasing teams and non-decreasing places', () => {
    expect(validateAwardRule([tier(3, 1), tier(3, 2)]).ok).toBe(false);
    expect(validateAwardRule([tier(6, 1), tier(3, 2)]).ok).toBe(false);
    expect(validateAwardRule([tier(3, 2), tier(6, 1)]).ok).toBe(false);
  });

  it('bounds tiers, teams and places, and requires integers', () => {
    expect(validateAwardRule(Array.from({ length: 8 }, (_, i) => tier(i + 1, 1))).ok).toBe(true);
    expect(validateAwardRule(Array.from({ length: 9 }, (_, i) => tier(i + 1, 1))).ok).toBe(false);
    expect(validateAwardRule([tier(0, 1)]).ok).toBe(false);
    expect(validateAwardRule([tier(513, 1)]).ok).toBe(false);
    expect(validateAwardRule([tier(512, 16)]).ok).toBe(true);
    expect(validateAwardRule([tier(3, 0)]).ok).toBe(false);
    expect(validateAwardRule([tier(3, 17)]).ok).toBe(false);
    expect(validateAwardRule([tier(3.5, 1)]).ok).toBe(false);
    expect(validateAwardRule([{ minTeams: '3', places: 1 }]).ok).toBe(false);
  });

  it('rejects extra properties, prototype keys and non-arrays', () => {
    expect(validateAwardRule([{ minTeams: 3, places: 1, note: 'x' }]).ok).toBe(false);
    expect(validateAwardRule([JSON.parse('{"minTeams":3,"places":1,"__proto__":{}}')]).ok).toBe(false);
    expect(validateAwardRule({}).ok).toBe(false);
    expect(validateAwardRule('x').ok).toBe(false);
  });
});
