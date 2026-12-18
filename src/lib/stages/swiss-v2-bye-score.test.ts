import { describe, expect, it, vi } from 'vitest';

import { SWISS_TEMPLATE_IDS, templateOf } from '@/lib/engine';
import manualCases from '@/lib/engine/manual-ranking.cases.json';
import swissCases from '@/lib/engine/swiss-rule.cases.json';
import { swissTemplateRule } from '@/lib/engine/swiss-ranking';
import { FIXTURE_MATCHES, FIXTURE_STAGES } from '@/lib/public/contract-fixture';
import { swissRankColumns } from '@participant/model/rankColumns';

import { defaultStageConfig, keepUnsetLegacySwissRule } from './config';
import { buildCrossApplyDraft } from './plan-autosave';
import { buildStagePlanWritePayload } from './repository';
import { buildStageStandings } from './results';
import { parseStagePlanDraft } from './stage-plan';
import type { MatchRecord, StageRecord } from './types';

vi.mock('server-only', () => ({}));

const stageId = FIXTURE_STAGES[0].id;
const DIVISION_ID = 'f6730000-0000-4000-8000-000000000003';
const DEFAULT = 'swiss-v2:ow.oow.pd;self=virtual;opp=full';

function stage(rule: string | undefined, pointsToWin: number, advanceCount: number | null = null): StageRecord {
  return {
    ...FIXTURE_STAGES[0],
    format: 'swiss',
    config: {
      format: 'swiss', roundCount: 3, pointsToWin, advanceCount,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
      tiebreakRule: rule as StageRecord['config']['tiebreakRule'],
    },
  };
}

function matches(rows: (Pick<MatchRecord, 'roundNo' | 'teamAId' | 'teamBId'> & Partial<MatchRecord>)[]): MatchRecord[] {
  return rows.map((row, i) => ({
    ...FIXTURE_MATCHES[0],
    groupNo: null, scoreA: null, scoreB: null, courtNo: null, scheduledAt: null,
    matchKey: `swiss:r${row.roundNo}:m${i + 1}`,
    ...row,
    id: `match-${i}`,
    stageId,
    status: row.scoreA == null ? 'pending' : 'done',
  }));
}

function standings(
  config: StageRecord, teams: { id: string; name: string }[], rows: MatchRecord[],
  tieResolutions: Parameters<typeof buildStageStandings>[0]['tieResolutions'] = [],
) {
  return buildStageStandings({
    stage: config, teams: teams.map(team => ({ ...team, seed: null })),
    entries: teams.map(team => ({ teamId: team.id, groupNo: 1 })),
    matches: rows, manualRankings: [], tieResolutions,
  }).tables[0];
}

describe('W1 shared Swiss bye scoring', () => {
  it.each(swissCases.byeCases)('$label', ({ rule, pointsToWin, teams, matches: rows, expected }) => {
    const [winner] = standings(stage(rule, pointsToWin), teams.map(id => ({ id, name: id })), matches(rows)).standings;
    expect(winner).toMatchObject({
      won: expected.won, pointsFor: expected.pf, pointsAgainst: expected.pa, pointsDiff: expected.pd,
      pointsRatio: expected.ratio[0] / expected.ratio[1],
      tiebreakValues: expect.arrayContaining([
        expect.objectContaining({ code: 'ow', value: expected.ow }),
        expect.objectContaining({ code: 'oow', value: expected.oow }),
      ]),
    });
  });

  it.each(manualCases.swissByeRankingCases)('$label', (c) => {
    const table = standings(
      stage(c.stage.config.tiebreakRule, c.stage.config.pointsToWin, c.stage.config.advanceCount),
      c.teams, matches(c.matches),
    );
    expect(table.standings.map(({ teamId, rank }) => ({ teamId, rank }))).toEqual(c.expected);
    expect(table.standings.filter(row => table.advancement.get(row.teamId) === 'qualified').map(row => row.teamId))
      .toEqual(c.expected.slice(0, 4).map(row => row.teamId));
    const corrected = c.matches.map(row => row.matchKey === c.correction.matchKey
      ? { ...row, scoreA: c.correction.scoreA, scoreB: c.correction.scoreB } : row);
    const after = standings(
      stage(c.stage.config.tiebreakRule, c.stage.config.pointsToWin, c.stage.config.advanceCount),
      c.teams, matches(corrected),
    );
    expect(after.standings.map(row => c.teams.find(team => team.id === row.teamId)?.name))
      .toEqual(c.correction.rankedTeamNames);
    expect(after.standings.filter(row => after.advancement.get(row.teamId) === 'qualified')
      .map(row => c.teams.find(team => team.id === row.teamId)?.name))
      .toEqual(c.correction.rankedTeamNames.slice(0, 4));
  });
});

const field = (...ids: string[]) => ids.map(id => ({ id, name: id }));

function game(roundNo: number, teamAId: string, scoreA: number, teamBId: string, scoreB: number) {
  return { roundNo, teamAId, teamBId, scoreA, scoreB, courtNo: 1 };
}

describe('W1 standing edge cases', () => {
  it.each([[11, 6], [1, 1], [2, 2]])('credits the A-side with one win at %i:%i', (goal, against) => {
    const [row] = standings(stage(DEFAULT, goal), field('A'), matches([
      { roundNo: 1, teamAId: 'A', teamBId: null },
      { roundNo: 2, teamAId: null, teamBId: null, courtNo: 1 },
      { roundNo: 2, teamAId: 'A', teamBId: null, courtNo: 1 },
    ])).standings;
    expect(row).toMatchObject({ won: 1, played: 1, pointsFor: goal, pointsAgainst: against });
  });

  it.each([undefined, 'diff-v1', 'swiss-v1:ow.oow.pd;self=virtual;opp=full'])('keeps legacy bye scores for %s', (rule) => {
    const [row] = standings(stage(rule, 13), field('A'), matches([{ roundNo: 1, teamAId: null, teamBId: 'A' }])).standings;
    expect(row).toMatchObject({ won: 1, played: 1, pointsFor: 0, pointsAgainst: 0, pointsDiff: 0 });
  });

  it.each(['pf', 'pr'])('counts bye scores for the %s tiebreak', (criterion) => {
    const rows = matches([
      { roundNo: 1, teamAId: 'A', teamBId: null },
      game(1, 'B', 13, 'C', 3),
      game(2, 'B', 13, 'A', 5),
      game(2, 'C', 13, 'D', 8),
    ]);
    const ranks = (version: number) => standings(
      stage(`swiss-v${version}:${criterion};self=virtual;opp=full`, 13), field('A', 'B', 'C', 'D'), rows,
    ).standings.map(row => row.teamId);
    expect(ranks(1)).toEqual(['B', 'C', 'A', 'D']);
    expect(ranks(2)).toEqual(['B', 'A', 'C', 'D']);
  });

  it('ties equal ratios, puts a shutout first and keeps unplayed teams below losses', () => {
    const rows = matches([game(1, 'A', 12, 'D', 6), game(1, 'B', 10, 'E', 5), game(1, 'C', 13, 'F', 0)]);
    const table = standings(stage('swiss-v2:pr;self=virtual;opp=full', 13), field('A', 'B', 'C', 'D', 'E', 'F', 'G'), rows);
    expect(table.standings.map(row => [row.teamId, row.rank, row.pointsRatio])).toEqual([
      ['C', 1, null], ['A', 2, 2], ['B', 2, 2], ['D', 4, 0.5], ['E', 4, 0.5], ['F', 6, 0], ['G', 7, null],
    ]);
  });

  it('uses real head-to-head and a recorded lot when the default criteria leave a tie', () => {
    const h2h = standings(stage('swiss-v2:h2h;self=virtual;opp=full', 13), field('A', 'B', 'C'),
      matches([game(1, 'B', 13, 'A', 7), game(2, 'A', 13, 'C', 7)]));
    expect(h2h.standings.map(row => [row.teamId, row.rank])).toEqual([['B', 1], ['A', 2], ['C', 3]]);

    const teams = field('A', 'B', 'C', 'D');
    const evenRound = matches([game(1, 'A', 13, 'C', 7), game(1, 'B', 13, 'D', 7)]);
    const config = stage(DEFAULT, 13);
    const tied = standings(config, teams, evenRound);
    expect(tied.standings.slice(0, 2).map(row => [row.teamId, row.rank])).toEqual([['A', 1], ['B', 1]]);
    const lot = standings(config, teams, evenRound, [
      { id: 'lot', stageId, scope: 'group', groupNo: null, teamIds: ['B', 'A'], method: 'lot', note: null, createdAt: '' },
    ]);
    expect(lot.standings.slice(0, 2).map(row => [row.teamId, row.rank])).toEqual([['B', 1], ['A', 2]]);
  });
});

it('ranks one championship fixture by BHN, fBHN, then differential and projects those values in rank order', () => {
  const teams = field(...'ABCDEFGHIJKL');
  const games = matches([
    game(1, 'B', 13, 'F', 11), game(1, 'G', 13, 'D', 6), game(1, 'I', 13, 'J', 10),
    game(1, 'H', 13, 'C', 11), game(1, 'E', 13, 'A', 1), game(1, 'K', 13, 'L', 0),
    game(2, 'L', 13, 'G', 5), game(2, 'C', 13, 'F', 2), game(2, 'J', 13, 'E', 12),
    game(2, 'B', 13, 'D', 0), game(2, 'H', 13, 'K', 3), game(2, 'I', 13, 'A', 1),
    game(3, 'F', 13, 'G', 11), game(3, 'H', 13, 'I', 7), game(3, 'E', 13, 'D', 2),
    game(3, 'C', 13, 'J', 7), game(3, 'K', 13, 'A', 4), game(3, 'B', 13, 'L', 2),
  ]);
  const result = buildStageStandings({
    stage: stage(DEFAULT, 13), matches: games, manualRankings: [],
    teams: teams.map((team) => ({ ...team, seed: null })),
    entries: teams.map(({ id }) => ({ teamId: id, groupNo: 1 })),
  });
  expect(result.tiebreakRule).toBe(DEFAULT);
  const rows = result.tables[0].standings.map((row) => ({
    ...row,
    swissValues: Object.fromEntries((row.tiebreakValues ?? []).map(({ code, value }) => [code, value])),
  }));
  const { columns, order } = swissRankColumns(rows, ['ow', 'oow', 'pd']);
  expect(order).toEqual(['勝場', 'BHN', 'fBHN', '分差']);
  expect(columns.map(({ label }) => label)).toEqual(['勝', '敗', 'BHN', 'fBHN', '分差']);
  expect(rows.map((row) => [row.teamId, row.rank, ...columns.map(({ value }) => value(row))])).toEqual([
    ['H', 1, '3', '0', '6', '13', '+18'], ['B', 2, '3', '0', '2', '18', '+26'],
    ['C', 3, '2', '1', '5', '18', '+15'], ['K', 4, '2', '1', '4', '18', '+12'],
    ['I', 5, '2', '1', '4', '18', '+9'], ['E', 6, '2', '1', '1', '18', '+22'],
    ['J', 7, '1', '2', '6', '10', '-8'], ['F', 8, '1', '2', '6', '9', '-11'],
    ['L', 9, '1', '2', '6', '8', '-16'], ['G', 10, '1', '2', '2', '18', '-3'],
    ['A', 11, '0', '3', '6', '9', '-33'], ['D', 12, '0', '3', '6', '5', '-31'],
  ]);
});

describe('W1 editing', () => {
  it.each(SWISS_TEMPLATE_IDS)('round-trips the %s template in both scoring versions', (id) => {
    const v1 = swissTemplateRule(id, undefined);
    const v2 = swissTemplateRule(id, 2);
    expect(templateOf(v1)).toBe(id);
    expect(templateOf(v2)).toBe(id);
    expect(v2).toMatch(/^swiss-v2:/);
    if (id === 'chess') expect(v2).toContain('opp=half');
  });

  it.each([undefined, 'diff-v1', 'swiss-v1:ow;self=zero;opp=half', DEFAULT] as const)(
    'retains a stage’s %s rule when the edit omits it',
    rule => {
      const stored = stage(rule, 13).config;
      expect(keepUnsetLegacySwissRule(stored, stage(undefined, 11).config).tiebreakRule).toBe(rule);
    },
  );
});

describe('W1 stage creation and copying', () => {
  it('defaults both new stage config and the serialized new draft to V3', () => {
    expect(defaultStageConfig('swiss').tiebreakRule).toBe('swiss-v3:ow.oow.pd;end=playoff');
    const parsed = parseStagePlanDraft(JSON.stringify({
      divisionId: DIVISION_ID, expectedRevision: 5,
      stages: [{ clientKey: 'new', existingStageId: null, name: 'Swiss', config: { ...stage(DEFAULT, 13).config, tiebreakRule: undefined } }],
    }));
    expect(parsed.ok && buildStagePlanWritePayload(parsed.value).stages[0].config)
      .toMatchObject({ tiebreakRule: 'swiss-v3:ow.oow.pd;end=playoff' });
  });

  it.each([
    [undefined, 'swiss-v2:pd.pf.h2h;self=virtual;opp=full'],
    ['diff-v1', 'swiss-v2:pd.pf.h2h;self=virtual;opp=full'],
    ['swiss-v1:owc1.ow.bow.h2h;self=virtual;opp=half', 'swiss-v2:owc1.ow.bow.h2h;self=virtual;opp=half'],
    ['swiss-v1:ow.pd;self=zero;opp=none', 'swiss-v2:ow.pd;self=zero;opp=none'],
    [DEFAULT, DEFAULT],
  ] as const)('copies %s into a new stage as %s', (rule, expected) => {
    const source = { ...stage(DEFAULT, 13), config: { ...stage(DEFAULT, 13).config, tiebreakRule: rule } };
    const draft = buildCrossApplyDraft([source], DIVISION_ID, 5, 7);
    expect(draft.stages[0]).toMatchObject({ existingStageId: null, config: { tiebreakRule: expected } });
    expect(source.config.tiebreakRule).toBe(rule);
  });
});
