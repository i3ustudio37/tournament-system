import { describe, expect, it } from 'vitest';

import { expandCaseValue } from '../../../scripts/pgtap-cases-sql.mjs';

import cases from './tournament-units.cases.json';
import {
  MAX_UNITS_PER_CATEGORY,
  UNIT_CATEGORIES,
  isValidTournamentUnits,
  normalizeTournamentUnits,
  readTournamentUnits,
} from './units';

describe('isValidTournamentUnits — shared case table (same JSON as pgTAP)', () => {
  it.each(cases.cases.map((testCase) => [testCase.label, testCase] as const))('%s', (_label, testCase) => {
    expect(isValidTournamentUnits(expandCaseValue(testCase.units))).toBe(testCase.valid);
  });
});

describe('normalizeTournamentUnits', () => {
  it('trims, skips blank rows and same-category duplicates, and omits empty categories', () => {
    const result = normalizeTournamentUnits({
      host: [' A 協會 ', '', '\u3000', 'A 協會', 'B 協會'],
      sponsor: ['', ' '],
      coHost: ['A 協會'],
    });
    expect(result).toEqual({ ok: true, value: { host: ['A 協會', 'B 協會'], coHost: ['A 協會'] } });
    if (result.ok) expect(isValidTournamentUnits(result.value)).toBe(true);
  });

  it('returns the empty object when nothing is filled', () => {
    expect(normalizeTournamentUnits({})).toEqual({ ok: true, value: {} });
  });

  it('counts the limit after removing duplicates', () => {
    const ten = Array.from({ length: MAX_UNITS_PER_CATEGORY }, (_, index) => `贊助 ${index + 1}`);
    expect(normalizeTournamentUnits({ sponsor: [...ten, '贊助 1'] }).ok).toBe(true);
    const result = normalizeTournamentUnits({ sponsor: [...ten, '贊助 11'] });
    expect(result).toMatchObject({ ok: false, category: 'sponsor', error: '贊助單位最多 10 個。' });
  });

  it('rejects a name over 100 code points or with forbidden characters', () => {
    expect(normalizeTournamentUnits({ host: ['協'.repeat(101)] })).toMatchObject({ ok: false, category: 'host' });
    expect(normalizeTournamentUnits({ executor: ['A\u202EB'] })).toMatchObject({ ok: false, category: 'executor' });
    expect(normalizeTournamentUnits({ host: ['\u{20000}'.repeat(100)] }).ok).toBe(true);
  });

  it('treats non-string items as blank', () => {
    expect(normalizeTournamentUnits({ host: [null, 3, 'A'] })).toEqual({ ok: true, value: { host: ['A'] } });
  });
});

describe('readTournamentUnits', () => {
  it('orders categories by display order and ignores invalid stored values', () => {
    const read = readTournamentUnits({ sponsor: ['E'], supervisor: ['A'] });
    expect(Object.keys(read)).toEqual(['supervisor', 'sponsor']);
    expect(readTournamentUnits({ organizer: ['A'] })).toEqual({});
    expect(readTournamentUnits(null)).toEqual({});
  });

  it('lists the five categories in the planned display order', () => {
    expect(UNIT_CATEGORIES).toEqual(['supervisor', 'host', 'executor', 'coHost', 'sponsor']);
  });
});
