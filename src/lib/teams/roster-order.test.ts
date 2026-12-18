import { describe, expect, it } from 'vitest';
import { moveTeam, needsRenumber, sortTeamsByOrg } from './roster-order';

function team(teamNo: number, org: string | null = null, name = '甲隊') {
  return { id: String(teamNo), teamNo, name, org };
}

describe('sortTeamsByOrg', () => {
  it('sorts unit names by traditional Chinese stroke order', () => {
    const expected = ['一心', '乙', '丁', '二林', '大同', '台中', '高雄市', '新北市', '嘉義', '臺北市'];
    const teams = [...expected].reverse().map((org, index) => team(index + 1, org));

    expect(sortTeamsByOrg(teams).map(({ org }) => org)).toEqual(expected);
    expect(teams[0].org).toBe('臺北市');
  });

  it('puts null and whitespace-only units last, ordered by team name', () => {
    const teams = [team(1, null, '丁隊'), team(2, '  ', '乙隊'), team(3, '大同')];
    expect(sortTeamsByOrg(teams).map(({ teamNo }) => teamNo)).toEqual([3, 2, 1]);
  });

  it('trims units, compares team names numerically, and breaks name ties by original number', () => {
    const teams = [team(4, '大同 ', '10 隊'), team(3, '大同', '2 隊'), team(1, ' 大同', '2 隊')];
    expect(sortTeamsByOrg(teams).map(({ teamNo }) => teamNo)).toEqual([1, 3, 4]);
  });
});

describe('moveTeam', () => {
  it('moves one team in either direction without changing the input', () => {
    const order = ['a', 'b', 'c'];
    expect(moveTeam(order, 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveTeam(order, 2, 0)).toEqual(['c', 'a', 'b']);
    expect(order).toEqual(['a', 'b', 'c']);
  });
});

describe('needsRenumber', () => {
  it('skips an unchanged contiguous order', () => {
    const teams = [team(1), team(2)];
    expect(needsRenumber(teams, teams)).toBe(false);
    expect(needsRenumber(teams, [...teams].reverse())).toBe(true);
  });

  it('repairs gaps even without any moves', () => {
    const teams = [team(1), team(2), team(5)];
    expect(needsRenumber(teams, teams)).toBe(true);
  });

  it('detects a stale draft when the roster was refreshed', () => {
    expect(needsRenumber([team(1), { ...team(2), id: 'replacement' }], [team(1), team(2)])).toBe(true);
  });
});
