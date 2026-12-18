/** #67 B4: Swiss standings table, play-off prompt and summary text (plan §6). */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { StandingsBlock, swissValueText } from '@/app/(app)/t/[id]/standings/StandingsBlock';
import type { Team } from '@/lib/engine';

import { planAdvancement } from './advance';
import { deriveOverallPlacements } from './overall';
import { tiebreakWords } from './ranking-text';
import { buildStageStandings } from './results';
import { buildStageSummary } from './summary';
import { swissStageComplete } from './swiss';
import { unresolvedTies } from './tie-prompt';
import type { MatchRecord, StageRecord } from './types';

const STAGE_ID = 'stage-s';
const OPPONENT_WINS = 'swiss-v1:ow.pd.pf.h2h;self=zero;opp=full';

function row(overrides: Partial<MatchRecord> & { matchKey: string }): MatchRecord {
  return {
    id: overrides.matchKey,
    stageId: STAGE_ID,
    roundNo: Number(/r(\d+)/.exec(overrides.matchKey)?.[1] ?? 1),
    groupNo: null,
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    matchNo: null,
    courtNo: 1,
    scheduledAt: '2026-10-11T09:00:00+08:00',
    exactTime: true,
    conditional: false,
    status: 'pending',
    ...overrides,
  };
}
const done = (key: string, a: string, sa: number, sb: number, b: string) =>
  row({ matchKey: key, teamAId: a, teamBId: b, scoreA: sa, scoreB: sb, status: 'done' });
const bye = (key: string, a: string) => row({ matchKey: key, teamAId: a, courtNo: null, scheduledAt: null });
const reserved = (key: string) => row({ matchKey: key });

function swissStage(tiebreakRule?: string, roundCount = 3): StageRecord {
  return {
    id: STAGE_ID,
    stageOrder: 1,
    name: '瑞士制',
    format: 'swiss',
    config: {
      format: 'swiss',
      pointsToWin: 13,
      time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
      roundCount,
      advanceCount: null,
      ...(tiebreakRule === undefined ? {} : { tiebreakRule: tiebreakRule as never }),
    },
    divisionId: 'div-1',
    status: 'active',
  };
}

const FIVE: Team[] = ['甲', '乙', '丙', '丁', '戊'].map((name, i) => ({ id: `t${i + 1}`, name: `${name}隊`, org: null, seed: i + 1 }));
const ROUND_1 = [done('swiss:r1:m1', 't1', 13, 5, 't2'), done('swiss:r1:m2', 't3', 13, 7, 't4'), bye('swiss:r1:m3', 't5')];
const ROUND_2 = [done('swiss:r2:m1', 't1', 13, 10, 't3'), done('swiss:r2:m2', 't5', 13, 9, 't2'), bye('swiss:r2:m3', 't4')];
const ROUND_3 = [done('swiss:r3:m1', 't1', 13, 6, 't4'), done('swiss:r3:m2', 't3', 13, 12, 't5'), bye('swiss:r3:m3', 't2')];
const ALL = [...ROUND_1, ...ROUND_2, ...ROUND_3];

describe('swissStageComplete (mirrors record_tie_resolution_v1)', () => {
  it('is true once every round is drawn and every non-bye row is done', () => {
    expect(swissStageComplete(swissStage(), ALL)).toBe(true);
  });

  it('is false between rounds and while later rounds are only reserved', () => {
    expect(swissStageComplete(swissStage(), [...ROUND_1, ...ROUND_2])).toBe(false);
    expect(swissStageComplete(swissStage(), [...ROUND_1, ...ROUND_2, reserved('swiss:r3:m1'), reserved('swiss:r3:m2')])).toBe(false);
  });

  it('is false while a match of the last round is still pending', () => {
    const pending = [...ROUND_1, ...ROUND_2, row({ matchKey: 'swiss:r3:m1', teamAId: 't1', teamBId: 't4' }), ...ROUND_3.slice(1)];
    expect(swissStageComplete(swissStage(), pending)).toBe(false);
  });

  it('ignores other stages and refuses an unreadable roundCount or another format', () => {
    expect(swissStageComplete(swissStage(), [...ALL, row({ matchKey: 'se:r1:m1', stageId: 'other' })])).toBe(true);
    expect(swissStageComplete(swissStage(undefined, 0), ALL)).toBe(false);
    expect(swissStageComplete({ ...swissStage(), format: 'round_robin' }, ALL)).toBe(false);
  });
});

describe('Swiss tie prompt', () => {
  it('asks only once the stage is finished', () => {
    // Three teams, a 3-way cycle: everyone shares rank 1 on the last stage.
    const cycle = [
      done('swiss:r1:m1', 't1', 13, 10, 't2'),
      done('swiss:r2:m1', 't2', 13, 10, 't3'),
      done('swiss:r3:m1', 't3', 13, 10, 't1'),
    ];
    const table = buildStageStandings({ manualRankings: [], stage: swissStage(OPPONENT_WINS), matches: cycle, teams: FIVE.slice(0, 3), entries: [] }).tables[0];
    expect(unresolvedTies(table, true).map((tie) => tie.teamIds.length)).toEqual([3]);
    expect(unresolvedTies(table, true, false)).toEqual([]);
  });
});

describe('Swiss standings table', () => {
  const html = (tiebreakRule?: string) => {
    const standings = buildStageStandings({ manualRankings: [], stage: swissStage(tiebreakRule), matches: ALL, teams: FIVE, entries: [] });
    return renderToStaticMarkup(createElement(StandingsBlock, {
      table: standings.tables[0],
      teamNames: new Map(FIVE.map((team) => [team.id, team.name])),
      stageName: '瑞士制',
      nextStageName: null,
      tiebreakRule: standings.tiebreakRule,
    }));
  };

  it('adds one column per picked criterion and 比序, never the ratio column', () => {
    const markup = html(OPPONENT_WINS);
    const head = /<thead>([\s\S]*?)<\/thead>/.exec(markup)?.[1] ?? '';
    const headers = [...head.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
    // 分差 and 得分 already have their own columns: not repeated.
    expect(headers).toEqual(['名次', '隊伍', '出賽', '勝', '對手勝場', '敗', '得分', '失分', '分差', '比序', '晉級狀態']);
    expect(markup).not.toContain('商率（全組，參考）');
    expect(markup).not.toContain('>兩隊對戰<');
  });

  it('a keyless Swiss stage shows the table as before', () => {
    const markup = html();
    expect(markup).not.toContain('>對手勝場<');
    expect(markup).not.toContain('>比序<');
  });

  it('formats half wins, signed differences and ratios', () => {
    expect(swissValueText('ow', 4.5)).toBe('4.5');
    expect(swissValueText('pd', -3)).toBe('−3');
    expect(swissValueText('pd', 4)).toBe('+4');
    expect(swissValueText('pr', 2.1666)).toBe('2.17');
    expect(swissValueText('pr', null)).toBe('—');
  });
});

describe('Swiss stage summary', () => {
  it('states the ranking once the stage carries a key', () => {
    const summary = buildStageSummary(swissStage(OPPONENT_WINS));
    expect(tiebreakWords(OPPONENT_WINS)[1]).toBe('對手勝場（所有對手的勝場加總；自己輪空那輪算 0，對手的輪空勝算 1）');
    expect(summary.tiebreakers?.[1]).toBe('BHN');
    expect(summary.tiebreakNote).toContain('加賽或抽籤');
  });

  it('stays silent without a key, and for diff-v1 lists the legacy steps', () => {
    expect(buildStageSummary(swissStage()).tiebreakers).toBeNull();
    expect(tiebreakWords('diff-v1', false, 'swiss')).toEqual(['勝場數', '得失分差（得分減失分）', '得分', '兩隊對戰成績']);
    expect(buildStageSummary(swissStage('diff-v1')).tiebreakers).toEqual(['勝場', '分差', '得分', '兩隊對戰']);
  });
});

describe('public standings phone table — #67', () => {
  it('adds the first picked Swiss criterion after 勝', async () => {
    const { PublicStandings } = await import('@/app/p/[slug]/PublicStandings');
    const { fixtureSwissBoard } = await import('@/lib/public/contract-fixture-swiss');
    const board = fixtureSwissBoard();
    const markup = renderToStaticMarkup(createElement(PublicStandings as never, {
      stages: board.stages,
      matches: board.matches,
      entries: board.entries,
      teams: board.teams,
      tieResolutions: [],
    }));
    expect(markup).toContain('<th scope="col">勝</th><th scope="col">對手勝場</th><th scope="col">分差</th>');
    expect(markup).toContain('<th scope="col">勝</th><th scope="col">對手勝場（去最低）</th><th scope="col">分差</th>');
  });
});


describe('Swiss completion without reserved rows', () => {
  const source = swissStage();
  const matches = [...ROUND_1, ...ROUND_2];
  it('keeps standings provisional before the configured final round', () => {
    expect(buildStageStandings({ manualRankings: [], stage: source, matches, teams: FIVE, entries: [] }).provisional).toBe(true);
  });
  it('blocks advancement even when every currently drawn match is done', () => {
    const standings = buildStageStandings({ manualRankings: [], stage: { ...source, config: { ...source.config, advanceCount: 1 } }, matches, teams: FIVE, entries: [] });
    expect(planAdvancement(standings).blockedReason).not.toBeNull();
  });

  it('keeps overall placements pending until the configured rounds finish', () => {
    const final = { ...source, config: { ...source.config, finalRankingRule: 'bands-v1' as const } };
    const input = { stages: [final], matches, teams: FIVE.map((team, i) => ({ ...team, teamNo: i + 1 })), entries: [] };
    expect(deriveOverallPlacements(input)).toMatchObject({ complete: false, places: [] });
    expect(deriveOverallPlacements({ ...input, matches: ALL })?.complete).toBe(true);
  });

});
