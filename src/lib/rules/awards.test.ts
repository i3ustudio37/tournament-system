import { describe, expect, it } from 'vitest';

import { describeAwardRule, describeAwardRuleLines, describeDivisionAward, placesForTeamCount } from './awards';

const RULE = [
  { minTeams: 3, places: 1 },
  { minTeams: 6, places: 2 },
  { minTeams: 10, places: 3 },
  { minTeams: 15, places: 4 },
];

describe('placesForTeamCount', () => {
  it.each([
    [2, 0],
    [3, 1],
    [5, 1],
    [6, 2],
    [9, 2],
    [10, 3],
    [15, 4],
    [100, 4],
  ])('%i teams -> %i places', (teams, places) => {
    expect(placesForTeamCount(RULE, teams)).toBe(places);
  });

  it('is 0 without a rule', () => {
    expect(placesForTeamCount(null, 20)).toBe(0);
  });
});

describe('describeAwardRule', () => {
  it('writes the example rule', () => {
    expect(describeAwardRule(RULE)).toBe('3–5 隊取 1 名；6–9 隊取 2 名；10–14 隊取 3 名；15 隊以上取 4 名');
    expect(describeAwardRuleLines(RULE)).toEqual([
      '3–5 隊取 1 名',
      '6–9 隊取 2 名',
      '10–14 隊取 3 名',
      '15 隊以上取 4 名',
    ]);
  });

  it('writes a single-team range without a dash and handles one tier', () => {
    expect(describeAwardRuleLines([{ minTeams: 4, places: 1 }, { minTeams: 5, places: 2 }])).toEqual([
      '4 隊取 1 名',
      '5 隊以上取 2 名',
    ]);
    expect(describeAwardRuleLines([{ minTeams: 2, places: 1 }])).toEqual(['2 隊以上取 1 名']);
    expect(describeAwardRule(null)).toBe('');
  });
});

describe('describeDivisionAward', () => {
  it('says how many places this division takes', () => {
    expect(describeDivisionAward(RULE, 8)).toBe('本組 8 隊，取前 2 名');
    expect(describeDivisionAward(RULE, 2)).toBe('本組 2 隊，不頒獎');
  });
});
