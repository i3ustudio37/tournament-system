import { describe, expect, it } from 'vitest';

import { nextTeamNo, toRestoreInserts, toTeamInsert, toTeamInserts } from './rows';
import { EMPTY_TEAM_STAFF } from './staff';
import type { ValidTeamRow } from './types';

const TOURNAMENT = '11111111-2222-3333-4444-555555555555';
const DIVISION = '66666666-7777-8888-9999-aaaaaaaaaaaa';

/** 隊伍歸屬的地方：賽事 + 組別。兩個欄位都是 NOT NULL。 */
const OWNER = { tournamentId: TOURNAMENT, divisionId: DIVISION };

function row(name: string, seed: number | null = null, rowNumber = 2): ValidTeamRow {
  return { rowNumber, divisionName: '公開組', name, org: null, seed, ...EMPTY_TEAM_STAFF };
}

describe('nextTeamNo', () => {
  it('starts at 1 for an empty tournament', () => {
    expect(nextTeamNo([])).toBe(1);
  });

  it('continues past the highest number in use', () => {
    expect(nextTeamNo([1, 2, 3])).toBe(4);
  });

  it('does not care what order the numbers arrive in', () => {
    expect(nextTeamNo([7, 2, 5])).toBe(8);
  });

  it('leaves gaps alone rather than reusing a deleted number', () => {
    // Teams 2 and 3 were deleted. Reusing 2 would put a number back on the
    // schedule that already belonged to somebody this morning.
    expect(nextTeamNo([1, 4, 5])).toBe(6);
  });

  it('ignores values the column could not hold', () => {
    // `check (team_no > 0)` makes these impossible in practice; treating one as
    // the maximum would push every future number out with it.
    expect(nextTeamNo([1, 2, Number.NaN])).toBe(3);
    expect(nextTeamNo([3, -100])).toBe(4);
    expect(nextTeamNo([2.5, 1])).toBe(2);
  });
});

describe('toTeamInserts', () => {
  it('numbers a fresh roster from 1, in file order', () => {
    const inserts = toTeamInserts(OWNER, [row('甲'), row('乙'), row('丙')]);

    expect(inserts.map((insert) => insert.team_no)).toEqual([1, 2, 3]);
    expect(inserts.map((insert) => insert.name)).toEqual(['甲', '乙', '丙']);
  });

  it('continues the existing numbering on an append', () => {
    const inserts = toTeamInserts(OWNER, [row('丁'), row('戊')], [1, 2, 3]);

    expect(inserts.map((insert) => insert.team_no)).toEqual([4, 5]);
  });

  it('keeps appending past a gap without filling it', () => {
    const inserts = toTeamInserts(OWNER, [row('丁')], [1, 4]);

    expect(inserts[0].team_no).toBe(5);
  });

  it('carries the tournament and division ids, org, seed and staff names through unchanged', () => {
    const inserts = toTeamInserts(OWNER, [
      {
        rowNumber: 2, divisionName: '公開組', name: '台北磐石', org: '雲光市滾球運動協會', seed: 3,
        ...EMPTY_TEAM_STAFF, leader: '風杏君', member1: '甲', member2: '乙',
      },
    ]);

    expect(inserts).toEqual([
      {
        tournament_id: TOURNAMENT,
        division_id: DIVISION,
        name: '台北磐石',
        org: '雲光市滾球運動協會',
        seed: 3,
        team_no: 1,
        leader: '風杏君',
        manager: null,
        coach: null,
        member_1: '甲',
        member_2: '乙',
        member_3: null,
        member_4: null,
      },
    ]);
  });

  it('preserves a null org and a null seed rather than inventing values', () => {
    const [insert] = toTeamInserts(OWNER, [row('甲')]);

    expect(insert.org).toBeNull();
    expect(insert.seed).toBeNull();
  });

  it('produces nothing for an empty roster', () => {
    expect(toTeamInserts(OWNER, [])).toEqual([]);
  });

  it('never issues a duplicate number within one import', () => {
    const inserts = toTeamInserts(
      OWNER,
      Array.from({ length: 50 }, (_, index) => row(`隊 ${index}`)),
      [9],
    );
    const numbers = inserts.map((insert) => insert.team_no);

    expect(new Set(numbers).size).toBe(numbers.length);
    expect(numbers[0]).toBe(10);
    expect(numbers.at(-1)).toBe(59);
  });

  it('ignores the row numbers from the spreadsheet', () => {
    // Row 9 of the file is still the first team in the tournament.
    const inserts = toTeamInserts(OWNER, [row('甲', null, 9), row('乙', null, 40)]);

    expect(inserts.map((insert) => insert.team_no)).toEqual([1, 2]);
  });
});

describe('toTeamInsert', () => {
  it('numbers a manually added team after the existing ones', () => {
    const insert = toTeamInsert(OWNER, { name: '甲', org: null, seed: null, ...EMPTY_TEAM_STAFF, coach: '風藍君' }, [1, 2]);

    expect(insert).toEqual({
      tournament_id: TOURNAMENT,
      division_id: DIVISION,
      name: '甲',
      org: null,
      seed: null,
      team_no: 3,
      leader: null,
      manager: null,
      coach: '風藍君',
      member_1: null,
      member_2: null,
      member_3: null,
      member_4: null,
    });
  });

  it('numbers the first team 1', () => {
    expect(toTeamInsert(OWNER, { name: '甲', org: null, seed: null, ...EMPTY_TEAM_STAFF }).team_no).toBe(1);
  });
});

describe('toRestoreInserts', () => {
  it('puts every column back as it was, staff names and stored gaps included', () => {
    const inserts = toRestoreInserts(TOURNAMENT, [
      {
        id: 'aaaaaaaa-0000-4000-8000-000000000001',
        divisionId: DIVISION,
        name: '台北磐石',
        org: '協會',
        seed: 2,
        teamNo: 7,
        leader: '風杏君',
        manager: '風星君',
        coach: '風藍君',
        member1: '甲',
        member2: null,
        member3: '丙',
        member4: '丁',
      },
    ]);

    expect(inserts).toEqual([
      {
        id: 'aaaaaaaa-0000-4000-8000-000000000001',
        tournament_id: TOURNAMENT,
        division_id: DIVISION,
        name: '台北磐石',
        org: '協會',
        seed: 2,
        team_no: 7,
        leader: '風杏君',
        manager: '風星君',
        coach: '風藍君',
        member_1: '甲',
        member_2: null,
        member_3: '丙',
        member_4: '丁',
      },
    ]);
  });

  it('restores nothing for an empty snapshot', () => {
    expect(toRestoreInserts(TOURNAMENT, [])).toEqual([]);
  });
});
