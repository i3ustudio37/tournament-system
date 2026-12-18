import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { StandingsBlock, type StandingsBlockProps } from '@/app/(app)/t/[id]/standings/StandingsBlock';
import { PublicStandings } from '@/app/p/[slug]/PublicStandings';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';
import { buildStageStandings } from './results';
import { swissDrawnMatchesFinished } from './swiss';
import type { MatchRecord, StageRecord } from './types';

const stage: StageRecord = {
  id: 'swiss', divisionId: 'division', stageOrder: 1, name: '瑞士制',
  format: 'swiss', status: 'active',
  config: {
    format: 'swiss', pointsToWin: 13,
    time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    roundCount: 3, advanceCount: 1,
  },
};
const teams = ['甲隊', '乙隊', '丙隊', '丁隊'].map((name, i) => ({
  id: `t${i + 1}`, name, org: null, seed: i + 1,
}));
const matches: MatchRecord[] = [['t1', 't2'], ['t3', 't4']].map(([teamAId, teamBId], i) => ({
  id: `m${i + 1}`, stageId: stage.id, matchKey: `swiss:r1:m${i + 1}`,
  roundNo: 1, groupNo: null, teamAId, teamBId,
  scoreA: 13, scoreB: i + 1, status: 'done',
  matchNo: null, courtNo: 1, scheduledAt: null, exactTime: false, conditional: false,
}));

function renderRows(
  source: StageRecord,
  overrides: Partial<StandingsBlockProps> = {},
  stageMatches: MatchRecord[] = matches,
) {
  const standings = buildStageStandings({ manualRankings: [], stage: source, matches: stageMatches, teams, entries: [] });
  const markup = renderToStaticMarkup(createElement(StandingsBlock, {
    table: standings.tables[0],
    stageProvisional: standings.provisional,
    stageName: source.name,
    teamNames: new Map(teams.map((team) => [team.id, team.name])),
    nextStageName: '決賽',
    ...overrides,
  }));
  return { standings, markup, body: /<tbody>([\s\S]*?)<\/tbody>/.exec(markup)?.[1] ?? '' };
}

describe('StandingsBlock advancement status', () => {
  it('shows pending rows between Swiss rounds when no later matches are reserved', () => {
    const { standings, body } = renderRows(stage);
    expect(standings.provisional).toBe(true);
    expect(standings.tables[0].outstanding).toBe(0);
    expect(standings.tables[0].advancement.get('t1')).toBe('qualified');
    expect(body.match(/>待定</g) ?? []).toHaveLength(4);
    expect(body).not.toContain('自動晉級');
  });

  it('shows automatic advancement once the configured Swiss rounds are complete', () => {
    const { standings, body } = renderRows({ ...stage, config: { ...stage.config, roundCount: 1 } });
    expect(standings.provisional).toBe(false);
    expect(body).toContain('自動晉級');
    expect(body).not.toContain('待定');
  });

  it('keeps recorded advancement visible while the stage is provisional', () => {
    const { body } = renderRows(stage, { advancedTeamIds: ['t1'] });
    expect(body.match(/>已晉級</g) ?? []).toHaveLength(1);
    expect(body.match(/>待定</g) ?? []).toHaveLength(3);
    expect(body).not.toContain('自動晉級');
  });

  it('keeps final-stage rows labelled as the final stage', () => {
    const { body } = renderRows(stage, { nextStageName: null });
    expect(body.match(/>最後階段</g) ?? []).toHaveLength(4);
    expect(body).not.toContain('待定');
  });
});


const reserved: MatchRecord[] = [2, 3].flatMap((roundNo) => matches.map((match, i) => ({
  ...match,
  id: `r${roundNo}-m${i + 1}`,
  matchKey: `swiss:r${roundNo}:m${i + 1}`,
  roundNo,
  teamAId: null,
  teamBId: null,
  scoreA: null,
  scoreB: null,
  status: 'pending',
})));

describe('drawn outstanding matches', () => {
  it('keeps reserved Swiss slots outstanding without counting them for display', () => {
    const stageMatches = [...matches, ...reserved];
    const standings = buildStageStandings({ manualRankings: [], stage, matches: stageMatches, teams, entries: [] });
    expect(standings.provisional).toBe(true);
    expect(standings.tables[0].outstanding).toBe(4);
    expect(swissDrawnMatchesFinished(stage, stageMatches)).toBe(true);
    expect(standings.tables[0].drawnOutstanding).toBe(0);
  });

  it('counts the two unfinished drawn Swiss matches alongside reserved slots', () => {
    const stageMatches: MatchRecord[] = [
      ...matches.map((match): MatchRecord => ({ ...match, scoreA: null, scoreB: null, status: 'pending' })),
      ...reserved,
    ];
    const standings = buildStageStandings({ manualRankings: [], stage, matches: stageMatches, teams, entries: [] });
    expect(standings.tables[0].outstanding).toBe(6);
    expect(swissDrawnMatchesFinished(stage, stageMatches)).toBe(false);
    expect(standings.tables[0].drawnOutstanding).toBe(2);
  });

  it('keeps round-robin display counts equal to outstanding, including empty slots', () => {
    const roundRobin: StageRecord = { ...stage, format: 'round_robin', config: { ...stage.config, format: 'round_robin' } };
    const stageMatches = [...matches, ...reserved].map((match) => ({
      ...match, matchKey: match.matchKey.replace('swiss:', 'rr:'),
    }));
    const standings = buildStageStandings({ manualRankings: [], stage: roundRobin, matches: stageMatches, teams, entries: [] });
    expect(standings.tables[0].outstanding).toBe(4);
    expect(standings.tables[0].drawnOutstanding).toBe(standings.tables[0].outstanding);
  });

  it('hides unfinished-match counts on private and public standings between Swiss draws', () => {
    const stageMatches = [...matches, ...reserved];
    const { markup, body } = renderRows(stage, {}, stageMatches);
    expect(body.match(/>待定</g) ?? []).toHaveLength(4);
    expect(markup).not.toContain('場沒有打完');

    const publicMarkup = renderToStaticMarkup(createElement(PublicStandings, {
      stages: [stage], matches: stageMatches, entries: [],
      teams: teams.map((team, i) => ({
        ...team, divisionId: stage.divisionId, teamNo: i + 1, ...EMPTY_TEAM_STAFF,
      })),
    }));
    expect(publicMarkup).not.toContain('場未完成');
  });
});
