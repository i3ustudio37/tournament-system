import { describe, expect, it } from 'vitest';

import { TEAM_HEADER_FIELDS, TEAM_HEADERS, matchTeamHeader } from './headers';
import { TEMPLATE_HEADERS } from './types';

describe('team headers', () => {
  it('writes the template in #4 order', () => {
    expect([...TEMPLATE_HEADERS]).toEqual([
      '組別', '單位', '隊伍名稱', '領隊', '管理', '教練', '隊員1', '隊員2', '隊員3', '隊員4', '種子序',
    ]);
    expect(TEAM_HEADER_FIELDS.map((field) => TEAM_HEADERS[field])).toEqual([...TEMPLATE_HEADERS]);
  });

  it('reads the old template’s 隊名 as 隊伍名稱, and 種子 as 種子序', () => {
    expect(matchTeamHeader('隊名')).toBe('name');
    expect(matchTeamHeader('隊伍名稱')).toBe('name');
    expect(matchTeamHeader('種子')).toBe('seed');
  });

  it('ignores whitespace, full-width digits and case', () => {
    expect(matchTeamHeader(' 隊員 １ ')).toBe('member1');
    expect(matchTeamHeader('隊　伍名稱')).toBe('name');
    expect(matchTeamHeader('隊員4')).toBe('member4');
  });

  it('does not recognise anything else', () => {
    expect(matchTeamHeader('備註')).toBeNull();
    expect(matchTeamHeader('隊員5')).toBeNull();
    expect(matchTeamHeader('')).toBeNull();
  });
});
