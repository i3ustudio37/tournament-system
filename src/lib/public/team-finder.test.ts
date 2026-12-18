import { describe, expect, it } from 'vitest';
import { findPublicTeams, fixturesForPublicTeam, nextPublicTeamFixture } from './team-finder';

describe('public team finder', () => {
  const teams = [
    { id: 'd1-a', name: '天母隊', org: '北區', division: '公開組' },
    { id: 'd2-a', name: '天母隊', org: '南區', division: '女子組' },
    { id: 'd2-b', name: '海風隊', org: '天母協會', division: '女子組' },
  ];

  it('searches name and organisation while preserving same-name division candidates', () => {
    expect(findPublicTeams(teams, ' 天母 ').map((team) => team.id)).toEqual(['d1-a', 'd2-a', 'd2-b']);
    expect(findPublicTeams(teams, '南區').map((team) => team.id)).toEqual(['d2-a']);
    expect(findPublicTeams(teams, '不存在')).toEqual([]);
  });

  it('selects by trusted team id across all days, not by duplicate name', () => {
    const fixtures = [
      { id: 'day-one', teamAId: 'd1-a', teamBId: 'other', day: 1 },
      { id: 'day-two', teamAId: 'other', teamBId: 'd1-a', day: 2 },
      { id: 'same-name-other-division', teamAId: 'd2-a', teamBId: 'other', day: 1 },
    ];
    expect(fixturesForPublicTeam(fixtures, 'd1-a').map((match) => match.id)).toEqual(['day-one', 'day-two']);
  });

  it('leads the my-team card with the match being played, else the first one still to play', () => {
    const fixture = (id: string, statusKey: string, teamAId = 'mine') => ({ id, teamAId, teamBId: 'other', statusKey });
    const inOrder = [
      fixture('done', 'done'),
      fixture('bye', 'bye'),
      fixture('not-mine', 'live', 'someone'),
      fixture('waiting', 'wait'),
      fixture('scheduled', 'sched'),
      fixture('live', 'live'),
    ];

    expect(nextPublicTeamFixture(inOrder, 'mine')?.id).toBe('live');
    expect(nextPublicTeamFixture(inOrder.filter((item) => item.id !== 'live'), 'mine')?.id).toBe('waiting');
    expect(nextPublicTeamFixture([fixture('done', 'done'), fixture('void', 'nop')], 'mine')).toBeNull();
    expect(nextPublicTeamFixture(inOrder, 'nobody')).toBeNull();
  });
});
