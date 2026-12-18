import { describe, expect, it } from 'vitest';

import {
  EMPTY_TEAM_STAFF,
  normalizeTeamStaff,
  staffFromColumns,
  staffToColumns,
  teamMembers,
} from './staff';

describe('normalizeTeamStaff', () => {
  it('treats missing and blank fields as not stated', () => {
    expect(normalizeTeamStaff({})).toEqual({ ok: true, value: EMPTY_TEAM_STAFF });
    expect(normalizeTeamStaff({ leader: '\u3000', coach: '' })).toEqual({ ok: true, value: EMPTY_TEAM_STAFF });
  });

  it('trims names and moves members forward so filled slots are contiguous', () => {
    const result = normalizeTeamStaff({
      leader: ' 風杏君 ',
      member1: '甲',
      member3: '\u200B丙\u3000',
      member4: '丁',
    });
    expect(result).toEqual({
      ok: true,
      value: { ...EMPTY_TEAM_STAFF, leader: '風杏君', member1: '甲', member2: '丙', member3: '丁' },
    });
  });

  it('names the field and reason in the error', () => {
    expect(normalizeTeamStaff({ coach: '王'.repeat(41) })).toEqual({
      ok: false,
      field: 'coach',
      reason: 'tooLong',
      error: '教練的姓名不可超過 40 個字。',
    });
    expect(normalizeTeamStaff({ member2: '甲\u202E乙' })).toMatchObject({
      ok: false,
      field: 'member2',
      reason: 'forbidden',
    });
  });

  it('counts the 40-character limit in code points', () => {
    expect(normalizeTeamStaff({ manager: '\u{20000}'.repeat(40) }).ok).toBe(true);
    expect(normalizeTeamStaff({ manager: '\u{20000}'.repeat(41) }).ok).toBe(false);
  });
});

describe('staff columns', () => {
  it('round-trips the seven columns exactly, gaps included', () => {
    const stored = {
      leader: 'L', manager: null, coach: 'C',
      member_1: null, member_2: 'B', member_3: null, member_4: 'D',
    };
    const staff = staffFromColumns(stored);
    expect(staffToColumns(staff)).toEqual(stored);
    expect(teamMembers(staff)).toEqual(['B', 'D']);
  });
});
