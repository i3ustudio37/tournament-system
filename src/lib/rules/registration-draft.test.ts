import { describe, expect, it } from 'vitest';

import {
  awardRulePreview,
  initialRegistrationDraft,
  registrationFieldPrefix,
  registrationValues,
  safeRegistrationHref,
} from './registration-draft';

describe('initialRegistrationDraft', () => {
  it('starts blank without a rules row', () => {
    expect(initialRegistrationDraft(null, null)).toEqual({
      deadline: '', url: '', contacts: [], entryFee: '', awardRows: [],
    });
  });

  it('prefills the stored values as text', () => {
    expect(initialRegistrationDraft(
      {
        deadline: '2026-11-20',
        url: 'https://forms.example.com',
        contacts: [{ name: '風松君', phone: null, email: 'a@example.com' }],
        entryFee: '600 元',
      },
      [{ minTeams: 3, places: 1 }],
    )).toEqual({
      deadline: '2026-11-20',
      url: 'https://forms.example.com',
      contacts: [{ name: '風松君', phone: '', email: 'a@example.com' }],
      entryFee: '600 元',
      awardRows: [{ minTeams: '3', places: '1' }],
    });
  });
});

describe('registrationValues', () => {
  it('turns whole numbers into numbers and keeps anything else as text', () => {
    const values = registrationValues({
      deadline: '', url: '', contacts: [], entryFee: '',
      awardRows: [{ minTeams: ' 3 ', places: '1' }, { minTeams: '6.5', places: '' }],
    });

    expect(values.awardRule).toEqual([{ minTeams: 3, places: 1 }, { minTeams: '6.5', places: '' }]);
  });
});

describe('awardRulePreview', () => {
  it('describes the tiers on one line', () => {
    expect(awardRulePreview([
      { minTeams: '3', places: '1' },
      { minTeams: '6', places: '2' },
      { minTeams: '10', places: '3' },
      { minTeams: '15', places: '4' },
    ])).toEqual({ ok: true, text: '3–5 隊取 1 名；6–9 隊取 2 名；10–14 隊取 3 名；15 隊以上取 4 名' });
  });

  it('says when there is no rule', () => {
    expect(awardRulePreview([])).toEqual({ ok: true, text: '未設定（規程不顯示頒獎名額）' });
  });

  it('reports the first invalid tier', () => {
    expect(awardRulePreview([{ minTeams: '6', places: '2' }, { minTeams: '6', places: '3' }]))
      .toMatchObject({ ok: false, field: 'awardRule.1.minTeams' });
    expect(awardRulePreview([{ minTeams: '', places: '1' }])).toMatchObject({ ok: false, field: 'awardRule.0.minTeams' });
  });
});

describe('safeRegistrationHref', () => {
  it('links a valid https URL by its parsed form', () => {
    expect(safeRegistrationHref('https://Forms.Example.com/apply?a=1')).toBe('https://forms.example.com/apply?a=1');
  });

  it.each([
    null,
    undefined,
    '',
    'http://forms.example.com',
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'https://user:pass@example.com',
    'https://example.com/"onmouseover="x',
    'https://example.com/‮exe.pdf',
    ' https://example.com',
  ])('shows %o as plain text', (url) => {
    expect(safeRegistrationHref(url)).toBeNull();
  });
});

describe('registrationFieldPrefix', () => {
  it.each([
    ['contacts.1.phone', '第 2 位聯絡人：'],
    ['contacts.0', ''],
    ['awardRule.0.places', '頒獎名額第 1 級：'],
    ['url', ''],
  ])('%s → %s', (field, prefix) => {
    expect(registrationFieldPrefix(field)).toBe(prefix);
  });
});
