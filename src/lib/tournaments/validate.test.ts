import { describe, expect, it } from 'vitest';

import { expandCaseValue } from '../../../scripts/pgtap-cases-sql.mjs';

import cases from './tournament-units.cases.json';
import { isValidTournamentUnits } from './units';
import {
  NAME_MAX_LENGTH,
  VENUE_MAX_LENGTH,
  parseTournamentId,
  unitFieldName,
  validateEventDateChange,
  validateTournamentInput,
  validateTournamentUnitsForm,
} from './validate';

function input(over: Partial<{ name: unknown; eventDate: unknown; venue: unknown }> = {}) {
  return validateTournamentInput({
    name: '全國法式滾球錦標賽',
    eventDate: '2026-08-15',
    venue: '臺北田徑場',
    ...over,
  });
}

describe('validateTournamentInput', () => {
  it('accepts a complete payload and trims it', () => {
    const result = input({ name: '  春季盃  ', venue: '  中央公園  ' });

    expect(result).toEqual({
      ok: true,
      value: { name: '春季盃', eventDate: '2026-08-15', venue: '中央公園' },
    });
  });

  it('treats blank date and venue as not stated', () => {
    const result = input({ eventDate: '', venue: '   ' });

    expect(result.ok && result.value).toEqual({
      name: '全國法式滾球錦標賽',
      eventDate: null,
      venue: null,
    });
  });

  it('rejects a missing or whitespace-only name', () => {
    expect(input({ name: '' }).ok).toBe(false);
    expect(input({ name: '   ' }).ok).toBe(false);
    expect(input({ name: undefined }).ok).toBe(false);
    expect(input({ name: null }).ok).toBe(false);
  });

  it('rejects non-string fields rather than coercing them', () => {
    expect(input({ name: 42 }).ok).toBe(false);
    expect(input({ name: new File([], 'x.txt') }).ok).toBe(false);
  });

  it('applies the same name ceiling as the database', () => {
    expect(input({ name: 'a'.repeat(NAME_MAX_LENGTH) }).ok).toBe(true);
    expect(input({ name: 'a'.repeat(NAME_MAX_LENGTH + 1) }).ok).toBe(false);
  });

  it('applies the same venue ceiling as the database', () => {
    expect(input({ venue: 'a'.repeat(VENUE_MAX_LENGTH) }).ok).toBe(true);
    expect(input({ venue: 'a'.repeat(VENUE_MAX_LENGTH + 1) }).ok).toBe(false);
  });

  it('rejects malformed dates', () => {
    for (const bad of ['2026/08/15', '15-08-2026', '2026-8-15', '2026-08-15T00:00', 'today']) {
      expect(input({ eventDate: bad }).ok, bad).toBe(false);
    }
  });

  it('rejects a date that looks well-formed but is not a real day', () => {
    expect(input({ eventDate: '2026-02-30' }).ok).toBe(false);
    expect(input({ eventDate: '2026-13-01' }).ok).toBe(false);
    expect(input({ eventDate: '2026-00-10' }).ok).toBe(false);
    expect(input({ eventDate: '2026-08-00' }).ok).toBe(false);
  });

  it('accepts a leap day in a leap year and refuses it otherwise', () => {
    expect(input({ eventDate: '2028-02-29' }).ok).toBe(true);
    expect(input({ eventDate: '2027-02-29' }).ok).toBe(false);
  });

  it('returns a message an operator can act on, never a raw error', () => {
    const result = input({ name: '' });

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toMatch(/賽事名稱/);
  });
});

describe('parseTournamentId', () => {
  it('accepts a UUID in either case', () => {
    const id = '3f0d5f4c-9c9a-4a1e-8f2b-0d1c2e3a4b5c';

    expect(parseTournamentId(id)).toBe(id);
    expect(parseTournamentId(id.toUpperCase())).toBe(id.toUpperCase());
  });

  it('rejects anything that is not a UUID', () => {
    for (const bad of ['', '   ', 'abc', 42, null, undefined, "' or 1=1 --", `${'a'.repeat(36)}`]) {
      expect(parseTournamentId(bad), String(bad)).toBeNull();
    }
  });
});

describe('validateEventDateChange', () => {
  it('allows an unchanged date when days already exist', () => {
    expect(validateEventDateChange('2026-08-15', '2026-08-15', 2)).toEqual({ ok: true });
  });

  it.each([
    ['change', '2026-08-16'],
    ['clear', null],
  ])('allows a %s when no days exist', (_label, requested) => {
    expect(validateEventDateChange('2026-08-15', requested, 0)).toEqual({ ok: true });
  });

  it.each([
    ['change', '2026-08-16'],
    ['clear', null],
  ])('refuses to %s when days already exist', (_label, requested) => {
    const result = validateEventDateChange('2026-08-15', requested, 1);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain('比賽日');
  });

  it('also refuses assigning a date to a legacy row that already has days', () => {
    expect(validateEventDateChange(null, '2026-08-15', 1).ok).toBe(false);
  });
});

describe('validateTournamentUnitsForm (#13)', () => {
  const IDEOGRAPHIC_SPACE = String.fromCodePoint(0x3000);
  const RLO = String.fromCodePoint(0x202e);
  const FOUR_BYTE = String.fromCodePoint(0x20000);

  function formData(fields: ReadonlyArray<readonly [string, string | File]>): FormData {
    const data = new FormData();
    for (const [key, value] of fields) data.append(key, value);
    return data;
  }

  it('reads the repeated fields of a real FormData, ignoring every other field', () => {
    const result = validateTournamentUnitsForm(formData([
      ['id', '3f0d5f4c-9c9a-4a1e-8f2b-0d1c2e3a4b5c'],
      ['name', '春季盃'],
      ['$ACTION_ID_abc', ''],
      [unitFieldName('host'), 'A 協會'],
      [unitFieldName('supervisor'), '雲月運動推廣處'],
      [unitFieldName('host'), 'B 協會'],
    ]));

    expect(result).toEqual({
      ok: true,
      value: { supervisor: ['雲月運動推廣處'], host: ['A 協會', 'B 協會'] },
    });
  });

  it('skips blank rows and same-category duplicates, keeping the order rows were sent', () => {
    const result = validateTournamentUnitsForm(formData([
      [unitFieldName('host'), ' B 協會 '],
      [unitFieldName('host'), ''],
      [unitFieldName('host'), `${IDEOGRAPHIC_SPACE} `],
      [unitFieldName('host'), 'A 協會'],
      [unitFieldName('host'), 'B 協會'],
      [unitFieldName('sponsor'), '   '],
      [unitFieldName('coHost'), 'B 協會'],
    ]));

    expect(result).toEqual({ ok: true, value: { host: ['B 協會', 'A 協會'], coHost: ['B 協會'] } });
  });

  it('stores the empty object when every row is blank or there are none', () => {
    expect(validateTournamentUnitsForm(formData([]))).toEqual({ ok: true, value: {} });
    expect(validateTournamentUnitsForm(formData([[unitFieldName('executor'), '']]))).toEqual({ ok: true, value: {} });
  });

  it('refuses a JSON string sent as `units` instead of parsing it', () => {
    const result = validateTournamentUnitsForm(formData([['units', '{"host":["A"]}']]));

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain('賽事單位');
  });

  it('refuses category names it does not know, including wrong case and prototype keys', () => {
    for (const key of ['units.organizer', 'units.Host', 'units.__proto__', 'units.', 'units.host.extra']) {
      expect(validateTournamentUnitsForm(formData([[key, 'A']])).ok, key).toBe(false);
    }
  });

  it('refuses a file where a name belongs', () => {
    const result = validateTournamentUnitsForm(formData([[unitFieldName('host'), new File(['A'], 'a.txt')]]));

    expect(result.ok).toBe(false);
  });

  it('refuses more than 10 rows in one category, counting blank rows', () => {
    const ten = Array.from({ length: 10 }, (_, index) => [unitFieldName('sponsor'), `贊助 ${index + 1}`] as const);
    expect(validateTournamentUnitsForm(formData(ten)).ok).toBe(true);

    expect(validateTournamentUnitsForm(formData([...ten, [unitFieldName('sponsor'), '']]))).toEqual({
      ok: false,
      error: '贊助單位最多 10 個。',
    });
  });

  it('counts length in code points and refuses forbidden characters', () => {
    expect(validateTournamentUnitsForm(formData([[unitFieldName('host'), FOUR_BYTE.repeat(100)]])).ok).toBe(true);

    const tooLong = validateTournamentUnitsForm(formData([[unitFieldName('host'), '協'.repeat(101)]]));
    expect(tooLong).toEqual({ ok: false, error: '主辦單位的名稱不可超過 100 個字。' });

    const spoofed = validateTournamentUnitsForm(formData([[unitFieldName('executor'), `A${RLO}B`]]));
    expect(spoofed.ok === false && spoofed.error).toContain('承辦單位');
  });

  /*
   * The shared case table (same JSON as vitest's `isValidTournamentUnits` and
   * pgTAP's `private.tournament_units_valid_v1`), sent the only way a form can
   * send it: one `units.<key>` field per string. Cases a form cannot express —
   * a non-object, a category that is not an array, an item that is not a
   * string — are left to those two suites.
   */
  const formCases = cases.cases.flatMap((testCase) => {
    const units = expandCaseValue(testCase.units) as unknown;
    if (units === null || typeof units !== 'object' || Array.isArray(units)) return [];
    const lists = Object.entries(units as Record<string, unknown>);
    if (!lists.every(([, list]) => Array.isArray(list) && list.every((item) => typeof item === 'string'))) return [];
    return [[testCase.label, testCase.valid, lists as Array<[string, string[]]>] as const];
  });

  it('covers both valid and invalid cases from the shared table', () => {
    expect(formCases.some(([, valid]) => valid)).toBe(true);
    expect(formCases.some(([, valid]) => !valid)).toBe(true);
  });

  it.each(formCases)('shared case: %s', (_label, valid, lists) => {
    const result = validateTournamentUnitsForm(
      lists.flatMap(([key, list]) => list.map((item) => [`units.${key}`, item] as const)),
    );

    // Whatever the form lets through is something the database accepts.
    if (result.ok) expect(isValidTournamentUnits(result.value)).toBe(true);

    // Already-valid storage goes through unchanged, minus same-category repeats.
    if (valid) {
      expect(result).toEqual({
        ok: true,
        value: Object.fromEntries(lists.map(([key, list]) => [key, [...new Set(list)]])),
      });
    }
  });
});
