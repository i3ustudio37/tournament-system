import { describe, expect, it } from 'vitest';

import {
  detailsDraftChanged,
  detailsDraftFields,
  initialDetailsDraft,
  teamCapWarning,
  validateDetailsDraft,
} from './details-draft';

const blank = initialDetailsDraft(undefined);

describe('initialDetailsDraft', () => {
  it('starts blank for a new division', () => {
    expect(blank).toEqual({ teamCap: '', playFormat: '', playFormatCustom: '', targetDistanceMin: '', targetDistanceMax: '' });
  });

  it('prefills stored details as text', () => {
    expect(initialDetailsDraft({
      teamCap: 16, playFormat: 'custom', playFormatCustom: '混合 3 對 3', targetDistanceMin: 6, targetDistanceMax: 10,
    })).toEqual({ teamCap: '16', playFormat: 'custom', playFormatCustom: '混合 3 對 3', targetDistanceMin: '6', targetDistanceMax: '10' });
  });
});

describe('detailsDraftFields', () => {
  it('drops the custom text unless 自訂 is chosen', () => {
    const draft = { ...blank, playFormat: 'triples' as const, playFormatCustom: '混合' };

    expect(detailsDraftFields(draft).playFormatCustom).toBe('');
    expect(validateDetailsDraft(draft)).toMatchObject({ ok: true, value: { playFormat: 'triples', playFormatCustom: null } });
  });
});

describe('detailsDraftChanged', () => {
  it('ignores whitespace-only differences', () => {
    expect(detailsDraftChanged({ ...blank, teamCap: '16' }, { ...blank, teamCap: ' 16 ' })).toBe(false);
  });

  it('notices a real change', () => {
    expect(detailsDraftChanged(blank, { ...blank, teamCap: '16' })).toBe(true);
    expect(detailsDraftChanged(blank, { ...blank, playFormat: 'doubles' })).toBe(true);
  });

  it('treats an unchanged blank draft as unchanged (no write for a new division)', () => {
    expect(detailsDraftChanged(blank, blank)).toBe(false);
  });

  it('counts an invalid draft as changed so the save reports it', () => {
    expect(detailsDraftChanged(blank, { ...blank, targetDistanceMin: '6' })).toBe(true);
  });
});

describe('teamCapWarning', () => {
  it('warns only above the cap', () => {
    expect(teamCapWarning('公開組', 18, 16)).toBe('公開組已有 18 隊，超過上限 16 隊。');
    expect(teamCapWarning('公開組', 16, 16)).toBeNull();
    expect(teamCapWarning('公開組', 30, null)).toBeNull();
    expect(teamCapWarning('公開組', 30, undefined)).toBeNull();
  });
});
