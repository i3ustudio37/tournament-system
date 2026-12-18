import { describe, expect, it } from 'vitest';

import {
  AWARD_PLACES_INVALID_ERROR,
  awardPlacesByDivision,
  awardPlacesExceedTeams,
  awardRuleReference,
  parseAwardPlacesInput,
  readAwardSettingRow,
  readSetAwardPlacesResponse,
} from './award-places';

describe('parseAwardPlacesInput', () => {
  it('empty (or absent) clears', () => {
    for (const raw of ['', '  ', null, undefined]) expect(parseAwardPlacesInput(raw)).toEqual({ ok: true, value: null });
  });

  it('takes whole numbers 1–512', () => {
    expect(parseAwardPlacesInput('1')).toEqual({ ok: true, value: 1 });
    expect(parseAwardPlacesInput(' 8 ')).toEqual({ ok: true, value: 8 });
    expect(parseAwardPlacesInput('512')).toEqual({ ok: true, value: 512 });
  });

  it.each(['0', '513', '-1', '1.5', '1e2', 'abc', '99999', '٣'])('refuses %s', (raw) => {
    expect(parseAwardPlacesInput(raw)).toEqual({ ok: false, error: AWARD_PLACES_INVALID_ERROR });
  });

  it('refuses a file or other non-text value', () => {
    expect(parseAwardPlacesInput(new Blob(['3']))).toEqual({ ok: false, error: AWARD_PLACES_INVALID_ERROR });
  });
});

describe('readSetAwardPlacesResponse', () => {
  it('reads the closed answer of the RPC', () => {
    expect(readSetAwardPlacesResponse({ version: 1, ok: true, code: 'ok' })).toBe('ok');
    expect(readSetAwardPlacesResponse({ version: 1, ok: false, code: 'invalid' })).toBe('invalid');
    expect(readSetAwardPlacesResponse({ version: 1, ok: false, code: 'not_found' })).toBe('not_found');
  });

  it('anything else is unknown', () => {
    for (const raw of [null, 'ok', { ok: true }, { version: 2, ok: true, code: 'ok' }, { version: 1, ok: true, code: 'invalid' },
      { version: 1, ok: false, code: 'stale_revision' }, { version: 1, ok: false }]) {
      expect(readSetAwardPlacesResponse(raw)).toBe('unknown');
    }
  });
});

describe('rows and reference', () => {
  it('reads a row, ignores a malformed one', () => {
    expect(readAwardSettingRow({ division_id: 'd', award_places: 4 })).toEqual({ divisionId: 'd', awardPlaces: 4 });
    for (const raw of [null, {}, { division_id: 'd', award_places: 0 }, { division_id: 'd', award_places: 513 },
      { division_id: 'd', award_places: 2.5 }, { division_id: 1, award_places: 2 }]) {
      expect(readAwardSettingRow(raw)).toBeNull();
    }
  });

  it('maps division id to X', () => {
    const map = awardPlacesByDivision([{ divisionId: 'a', awardPlaces: 3 }]);
    expect(map.get('a')).toBe(3);
    expect(map.get('b')).toBeUndefined();
    expect(awardPlacesByDivision(undefined).size).toBe(0);
  });

  it('soft hint only above the team count', () => {
    expect(awardPlacesExceedTeams(9, 8)).toBe(true);
    expect(awardPlacesExceedTeams(8, 8)).toBe(false);
    expect(awardPlacesExceedTeams(null, 0)).toBe(false);
  });

  const rule = [{ minTeams: 3, places: 1 }, { minTeams: 8, places: 2 }];

  it('shows what the rules say, and whether X differs', () => {
    expect(awardRuleReference(rule, 10, null)).toEqual({ text: '規程獎勵規則：本組 10 隊，取前 2 名', differs: false });
    expect(awardRuleReference(rule, 10, 2)).toEqual({ text: '規程獎勵規則：本組 10 隊，取前 2 名', differs: false });
    expect(awardRuleReference(rule, 10, 3)).toEqual({ text: '規程獎勵規則：本組 10 隊，取前 2 名', differs: true });
    expect(awardRuleReference(rule, 2, 1)).toEqual({ text: '規程獎勵規則：本組 2 隊，不頒獎', differs: true });
  });

  it('nothing to show without an award rule', () => {
    expect(awardRuleReference(null, 10, 3)).toBeNull();
    expect(awardRuleReference([], 10, 3)).toBeNull();
  });
});
