/** #19 B3: rule text, rule-aware stage standings, and the 排名方式 form block. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  applyStagePlan: vi.fn(),
  changeStageStructure: vi.fn(),
  editStage: vi.fn(),
  previewStageStructureChange: vi.fn(),
  removeStage: vi.fn(),
  reorderStage: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

import {
  decidedByLabel,
  standingsIntro,
  tiebreakNote,
  tiebreakRuleOf,
  tiebreakWords,
} from './ranking-text';
import { buildStageStandings } from './results';
import { buildTournamentSummary, TIEBREAK_NOTE, TIEBREAKERS } from './summary';
import { readTieResolutionRow } from './tie-resolution-records';
import type { MatchRecord, StageRecord } from './types';

const TEAMS = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id.toUpperCase(), seed: null }));

let n = 0;
function done(a: string, scoreA: number, scoreB: number, b: string): MatchRecord {
  n += 1;
  return {
    id: `m${n}`, stageId: 's1', matchKey: `rr:g1:r${n}:m1`, roundNo: n, groupNo: 1,
    teamAId: a, teamBId: b, scoreA, scoreB, matchNo: n, courtNo: 1,
    scheduledAt: '2026-10-10T09:00:00+08:00', exactTime: true, conditional: false, status: 'done',
  };
}

// Plan §2: A, B, C 2–1 each; B best among the three, A best whole-table difference.
const PLAN_MATCHES = [
  done('a', 13, 12, 'b'), done('b', 13, 5, 'c'), done('c', 13, 11, 'a'),
  done('a', 13, 0, 'd'), done('b', 13, 10, 'd'), done('c', 13, 8, 'd'),
];

function league(config: Partial<StageRecord['config']> = {}, id = 's1'): StageRecord {
  return {
    id, stageOrder: 1, name: '預賽', format: 'round_robin', divisionId: 'div', status: 'active',
    config: {
      format: 'round_robin', pointsToWin: 13, time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
      groupCount: 1, advanceCount: null, ...config,
    },
  };
}

const order = (stage: StageRecord, extra = {}) =>
  buildStageStandings({ manualRankings: [], stage, matches: PLAN_MATCHES, teams: TEAMS, entries: [], ...extra })
    .tables[0].standings.map((row) => row.teamId);

describe('ranking text', () => {
  it('keeps the legacy words and note byte for byte', () => {
    expect(tiebreakWords('diff-v1')).toEqual(['勝場數', '小分差（得分減失分）', '得分', '兩隊對戰成績']);
    expect(TIEBREAKERS).toEqual(tiebreakWords('diff-v1'));
    expect(TIEBREAK_NOTE).toBe(tiebreakNote('diff-v1'));
    expect(standingsIntro('diff-v1')).toBe(
      '積分榜排名依序比較：勝場數 → 小分差（得分減失分）→ 得分 → 兩隊對戰結果。 ' +
      '全部相同的隊伍並列同一個名次。輪空算一勝，但不計得失分。',
    );
  });

  it('writes the head-to-head chains in application order', () => {
    expect(tiebreakWords('h2h-ratio-v1')).toEqual([
      '積分',
      '相關隊伍積分',
      '相關隊伍商率',
      '相關隊伍分差',
      '相關隊伍得分',
      '加賽',
    ]);
    expect(tiebreakWords('h2h-diff-v1')).not.toContain('相關隊伍商率');
    expect(tiebreakNote('h2h-ratio-v1')).not.toContain('剩下的隊伍只看彼此重新比');
    expect(standingsIntro('h2h-diff-v1')).toContain('比的是相關隊伍之間的成績');
  });

  it('mentions recorded play-offs under diff-v1 only once there are some', () => {
    expect(tiebreakNote('diff-v1', true)).toContain('加賽或抽籤');
    expect(tiebreakNote('diff-v1', false)).not.toContain('加賽或抽籤');
  });

  it('names the deciding step for the reader', () => {
    expect(decidedByLabel('h2h-ratio-v1', 'pointsRatio')).toBe('相關隊伍商率');
    expect(decidedByLabel('diff-v1', 'pointsDiff')).toBe('小分差');
    expect(decidedByLabel('h2h-diff-v1', 'pointsDiff')).toBe('相關隊伍分差');
    expect(decidedByLabel('h2h-ratio-v1', 'wins')).toBeNull();
    expect(decidedByLabel('h2h-ratio-v1', null)).toBeNull();
  });

  it('reads the legacy rule for a stage without a key or outside round robin', () => {
    expect(tiebreakRuleOf({ format: 'round_robin' })).toBe('diff-v1');
    expect(tiebreakRuleOf({ format: 'swiss', tiebreakRule: 'h2h-ratio-v1' })).toBe('diff-v1');
    expect(tiebreakRuleOf({ format: 'round_robin', tiebreakRule: 'h2h-diff-v1' })).toBe('h2h-diff-v1');
  });
});

describe('summary per stage', () => {
  it('each round robin stage carries its own words; the division list follows the first', () => {
    const summary = buildTournamentSummary([
      league({ tiebreakRule: 'h2h-ratio-v1', advanceCount: 2 }),
      { ...league({}, 's2'), stageOrder: 2, format: 'single_elim', config: { ...league().config, format: 'single_elim', placementScope: 2 } },
    ]);
    expect(tiebreakWords('h2h-ratio-v1')).toEqual([
      '積分', '相關隊伍積分',
      '相關隊伍商率', '相關隊伍分差', '相關隊伍得分', '加賽',
    ]);
    const abbreviations = ['積分', '相關積分', '相關商率', '相關分差', '相關得分', '加賽'];
    expect(summary.tiebreakers).toEqual(abbreviations);
    expect(summary.stages[0].tiebreakers).toEqual(abbreviations);
    expect(summary.stages[1].tiebreakers).toBeNull();
    expect(summary.stages[1].tiebreakNote).toBeNull();
  });

  it('a tournament without league stages uses the short wording for the legacy rule', () => {
    const summary = buildTournamentSummary([
      { ...league(), format: 'single_elim', config: { ...league().config, format: 'single_elim', placementScope: 2 } },
    ]);
    expect(TIEBREAKERS).toEqual(['勝場數', '小分差（得分減失分）', '得分', '兩隊對戰成績']);
    expect(summary.tiebreakers).toEqual(['勝場', '分差', '得分', '兩隊對戰']);
    expect(summary.tiebreakNote).toBe(`分差：得分減失分。兩隊對戰：兩隊對戰成績。${TIEBREAK_NOTE}`);
  });

  it('a recorded play-off changes the diff-v1 note of that stage only', () => {
    const summary = buildTournamentSummary([league()], { resolvedStageIds: new Set(['s1']) });
    expect(summary.stages[0].tiebreakNote).toBe(
      '分差：得分減失分。兩隊對戰：兩隊對戰成績。' +
      '四項全部比完仍然相同的隊伍，依大會的加賽或抽籤結果；沒有結果就並列。輪空算一勝，但不計得失分。',
    );
  });
});

describe('buildStageStandings with a rule', () => {
  it('a stage without a key ranks exactly as before (A, B, C) and carries no new fields', () => {
    const standings = buildStageStandings({ manualRankings: [], stage: league(), matches: PLAN_MATCHES, teams: TEAMS, entries: [] });
    expect(standings.tiebreakRule).toBe('diff-v1');
    expect(standings.tables[0].standings.map((row) => row.teamId)).toEqual(['a', 'b', 'c', 'd']);
    expect(standings.tables[0].standings[0]).not.toHaveProperty('decidedBy');
  });

  it('h2h-ratio-v1 ranks B, A, C and explains the order', () => {
    const standings = buildStageStandings({ manualRankings: [],
      stage: league({ tiebreakRule: 'h2h-ratio-v1' }), matches: PLAN_MATCHES, teams: TEAMS, entries: [],
    });
    expect(standings.tiebreakRule).toBe('h2h-ratio-v1');
    expect(standings.tables[0].standings.map((row) => [row.teamId, row.decidedBy])).toEqual([
      ['b', 'pointsRatio'], ['a', 'pointsRatio'], ['c', 'wins'], ['d', null],
    ]);
  });

  it('uses this stage\'s group-scope tie resolutions only', () => {
    const tie = [
      done('a', 13, 7, 'b'), done('b', 13, 7, 'c'), done('c', 13, 7, 'a'),
    ];
    const record = (id: string, stageId: string, scope: string, teamIds: string[]) =>
      readTieResolutionRow({
        id, stage_id: stageId, group_no: null, scope, team_ids: teamIds, method: 'lot',
        created_at: '2026-10-08T00:00:00Z',
      })!;
    const build = (records: ReturnType<typeof record>[]) =>
      buildStageStandings({ manualRankings: [],
        stage: league(), matches: tie, teams: TEAMS.slice(0, 3), entries: [], tieResolutions: records,
      }).tables[0].standings.map((row) => [row.teamId, row.rank]);

    expect(build([])).toEqual([['a', 1], ['b', 1], ['c', 1]]);
    expect(build([record('r1', 's1', 'group', ['c', 'b', 'a'])])).toEqual([['c', 1], ['b', 2], ['a', 3]]);
    expect(build([record('r2', 'other', 'group', ['c', 'b', 'a'])])).toEqual([['a', 1], ['b', 1], ['c', 1]]);
    expect(build([record('r3', 's1', 'cross_group', ['c', 'b', 'a'])])).toEqual([['a', 1], ['b', 1], ['c', 1]]);
  });

  it('switching the rule switches the order (diff-v1 ↔ h2h)', () => {
    expect(order(league({ tiebreakRule: 'diff-v1' }))).toEqual(['a', 'b', 'c', 'd']);
    expect(order(league({ tiebreakRule: 'h2h-diff-v1' }))).toEqual(['b', 'a', 'c', 'd']);
  });
});

describe('planner form reader keeps unshown ranking keys', () => {
  it('existing stage: unshown keys keep their stored value or absence; shown keys follow the form', async () => {
    const { readStageFields } = await import('@/app/(app)/t/[id]/stages/StagePlanEditor');
    const { defaultStageConfig } = await import('./config');
    const form = new FormData();
    form.set('format', 'round_robin');
    form.set('groupCount', '1');
    form.set('tiebreakRule', 'h2h-diff-v1');
    const stored = { ...defaultStageConfig('round_robin'), tiebreakRule: undefined, crossGroupRule: undefined, finalRankingRule: 'scope-only' as const };
    delete stored.tiebreakRule;
    delete stored.crossGroupRule;
    const existing = readStageFields(
      { clientKey: 'k', existingStageId: 'e1', name: '預賽', config: stored },
      form,
      true,
    );
    expect(existing.config.tiebreakRule).toBe('h2h-diff-v1');
    expect(existing.config).not.toHaveProperty('crossGroupRule');
    expect(existing.config.finalRankingRule).toBe('scope-only');

    const fresh = readStageFields(
      { clientKey: 'k', existingStageId: null, name: '預賽', config: defaultStageConfig('round_robin') },
      new FormData(),
      true,
    );
    expect(fresh.config.crossGroupRule).toBe('stats-v1');
    expect(fresh.config.finalRankingRule).toBe('bands-v1');
  });
});

describe('planner form reader — #67 Swiss ranking (plan §3)', () => {
  const OPPONENT_WINS = 'swiss-v1:ow.pd.pf.h2h;self=zero;opp=full';

  async function load() {
    const { readStageFields } = await import('@/app/(app)/t/[id]/stages/StagePlanEditor');
    const { defaultStageConfig } = await import('./config');
    return { readStageFields, defaultStageConfig };
  }

  function swissForm(rule?: string) {
    const form = new FormData();
    form.set('format', 'swiss');
    form.set('roundCount', '3');
    if (rule !== undefined) form.set('tiebreakRule', rule);
    return form;
  }

  it('an existing Swiss stage without the key does not gain diff-v1, even when the form sends it', async () => {
    const { readStageFields, defaultStageConfig } = await load();
    const stored = { ...defaultStageConfig('swiss') };
    delete stored.tiebreakRule;
    for (const form of [swissForm(), swissForm('diff-v1')]) {
      const next = readStageFields({ clientKey: 'k', existingStageId: 'e1', name: '瑞士制', config: stored }, form, true);
      expect(next.config).not.toHaveProperty('tiebreakRule');
    }
    const changed = readStageFields(
      { clientKey: 'k', existingStageId: 'e1', name: '瑞士制', config: stored },
      swissForm(OPPONENT_WINS),
      true,
    );
    expect(changed.config.tiebreakRule).toBe(OPPONENT_WINS);
  });

  it('a new Swiss stage keeps the FIPJP default', async () => {
    const { readStageFields, defaultStageConfig } = await load();
    const fresh = readStageFields(
      { clientKey: 'k', existingStageId: null, name: '瑞士制', config: defaultStageConfig('swiss') },
      swissForm(),
      true,
    );
    expect(fresh.config.tiebreakRule).toBe('swiss-v3:ow.oow.pd;end=playoff');
  });

  it('switching an existing round robin to Swiss never carries a head-to-head rule over', async () => {
    const { readStageFields, defaultStageConfig } = await load();
    const roundRobin = { ...defaultStageConfig('round_robin'), tiebreakRule: 'h2h-ratio-v1' as const };
    const switched = readStageFields(
      { clientKey: 'k', existingStageId: 'e1', name: '預賽', config: roundRobin },
      swissForm(),
      true,
    );
    expect(switched.config.tiebreakRule).toBe('swiss-v3:ow.oow.pd;end=playoff');

    const legacy = { ...defaultStageConfig('round_robin'), tiebreakRule: 'diff-v1' as const };
    const kept = readStageFields(
      { clientKey: 'k', existingStageId: 'e1', name: '預賽', config: legacy },
      swissForm(),
      true,
    );
    expect(kept.config.tiebreakRule).toBe('diff-v1');
  });

  it('switching an existing Swiss stage to round robin never carries a swiss-v1 rule over', async () => {
    const { readStageFields, defaultStageConfig } = await load();
    const swiss = { ...defaultStageConfig('swiss'), tiebreakRule: OPPONENT_WINS as never };
    const form = new FormData();
    form.set('format', 'round_robin');
    form.set('groupCount', '1');
    const switched = readStageFields({ clientKey: 'k', existingStageId: 'e1', name: '瑞士制', config: swiss }, form, true);
    expect(switched.config.tiebreakRule).toBe('rr-v1:rpt.rpr.rpd.rpf;end=playoff');
  });
});
