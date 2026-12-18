import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PrintStandingsSheet } from '@/app/(app)/t/[id]/standings/PrintStandingsSheet';
import { StandingsBlock } from '@/app/(app)/t/[id]/standings/StandingsBlock';
import { BYE_TEAM_ID, computeStandings, NEW_SWISS_ORDER_RULE } from '@/lib/engine';
import { buildStageStandings } from '@/lib/stages/results';
import { readStageConfig, toStoredConfig } from '@/lib/stages/config';
import { fixtureSwissBoard } from '../contract-fixture-swiss';
import { toPublicTournamentV1 } from './to-v1';

it.each([[13, 7], [11, 6]])('A13 exports the v3 standings, column names and %i:%i bye', (pointsToWin, against) => {
  const board = structuredClone(fixtureSwissBoard());
  const [stage] = board.stages;
  stage.config = { ...stage.config, pointsToWin, roundCount: 1, tiebreakRule: NEW_SWISS_ORDER_RULE };
  board.stages = [stage];
  const [match, , originalBye] = board.matches;
  match.scoreA = pointsToWin;
  match.scoreB = 5;
  const bye = { ...originalBye, teamAId: null, teamBId: 'team-3' };
  board.matches = [match, bye];
  const teamIds = new Set([match.teamAId, match.teamBId, bye.teamBId]);
  board.entries = board.entries.filter((entry) => entry.stageId === stage.id && teamIds.has(entry.teamId));
  const teams = board.teams.filter(({ id }) => teamIds.has(id));
  const expected = [
    { teamId: 'team-1', pointsFor: pointsToWin, pointsAgainst: 5, values: [0, 1, pointsToWin - 5] },
    { teamId: 'team-3', pointsFor: pointsToWin, pointsAgainst: against, values: [0, 0, pointsToWin - against] },
    { teamId: 'team-2', pointsFor: 5, pointsAgainst: pointsToWin, values: [1, 0, 5 - pointsToWin] },
  ];
  const codes = ['ow', 'oow', 'pd'];
  const labels = ['對手勝場（BHN）', '對手的對手勝場（fBHN）', '分差'];
  const rows = computeStandings(teams, [
    { key: match.matchKey, teamAId: 'team-1', teamBId: 'team-2', scoreA: pointsToWin, scoreB: 5 },
    { key: bye.matchKey, teamAId: BYE_TEAM_ID, teamBId: bye.teamBId, scoreA: 0, scoreB: 0 },
  ], undefined, { rule: NEW_SWISS_ORDER_RULE, pointsToWin });
  expect(rows.map(({ teamId, pointsFor, pointsAgainst, tiebreakValues }) => ({
    teamId, pointsFor, pointsAgainst, values: tiebreakValues,
  }))).toEqual(expected.map(({ values, ...row }) => ({
    ...row, values: values.map((value, index) => ({ code: codes[index], value })),
  })));

  const snapshot = toPublicTournamentV1(board);
  expect(snapshot.matches.find(({ id }) => id === bye.id)?.byeScore).toEqual({ a: against, b: pointsToWin });
  expect(snapshot.results.standings[0].rows.map(({ teamId, decidedBy }) => [teamId, decidedBy])).toEqual([
    ['team-1', '對手的對手勝場（fBHN）'], ['team-3', null], ['team-2', null],
  ]);
  expect(snapshot.results.standings[0].rows.map(({ teamId, pointsFor, pointsAgainst, tiebreakValues }) => ({
    teamId, pointsFor, pointsAgainst, values: tiebreakValues,
  }))).toEqual(expected.map(({ values, ...row }) => ({
    ...row, values: values.map((value, index) => ({ criterion: codes[index], label: labels[index], value })),
  })));

  const { tables: [table] } = buildStageStandings({
    stage, teams, entries: board.entries, matches: board.matches, manualRankings: [],
  });
  const teamNames = new Map(teams.map(({ id, name }) => [id, name]));
  const html = renderToStaticMarkup(createElement(StandingsBlock, {
    table, teamNames, stageName: stage.name, nextStageName: null, tiebreakRule: NEW_SWISS_ORDER_RULE,
  }));
  expect(html).toContain('>對手勝場（BHN）</th>');
  expect(html).toContain('>對手的對手勝場（fBHN）</th>');
  const printed = renderToStaticMarkup(createElement(PrintStandingsSheet, {
    eventName: '瑞士制', divisionName: '公開組', teamNames,
    groups: [{ id: stage.id, title: stage.name, config: stage.config, table, nextStageName: null }],
  }));
  expect(printed).toContain('>BHN</th>');
  expect(printed).toContain('>fBHN</th>');
  expect(printed).toContain('>分差</th>');
});

it.each([
  [NEW_SWISS_ORDER_RULE, {}, 13, 7],
  [NEW_SWISS_ORDER_RULE, { byeLoseScore: 5 }, 13, 5],
  [NEW_SWISS_ORDER_RULE, { byeWinScore: 5 }, 5, 4],
  ['swiss-v2:ow.oow.pd;self=virtual;opp=full', { byeWinScore: 11 }, 13, 7],
  ['swiss-v1:ow.oow.pd;self=virtual;opp=full', { byeWinScore: 11 }, 0, 0],
] as const)('B2 ranks and exports stored rule %s with bye keys %j', (tiebreakRule, scores, pointsFor, pointsAgainst) => {
  const board = structuredClone(fixtureSwissBoard());
  const [stage] = board.stages;
  const config = { ...stage.config, pointsToWin: 13, roundCount: 1, tiebreakRule };
  const stored = tiebreakRule === NEW_SWISS_ORDER_RULE
    ? toStoredConfig({ ...config, ...scores })
    : { ...config, ...scores };
  stage.config = readStageConfig(stored, 'swiss');
  board.stages = [stage];
  const bye = { ...board.matches[2], teamAId: null, teamBId: 'team-3' };
  board.matches = [bye];
  board.entries = board.entries.filter((entry) => entry.stageId === stage.id && entry.teamId === bye.teamBId);

  const { tables: [table] } = buildStageStandings({
    stage, teams: board.teams, entries: board.entries, matches: board.matches, manualRankings: [],
  });
  expect(table.standings.find(({ teamId }) => teamId === bye.teamBId)).toMatchObject({
    won: 1, pointsFor, pointsAgainst,
  });
  const published = toPublicTournamentV1(board);
  expect(published.matches.find(({ id }) => id === bye.id)?.byeScore)
    .toEqual(pointsFor === 0 ? undefined : { a: pointsAgainst, b: pointsFor });
  if (tiebreakRule === NEW_SWISS_ORDER_RULE) {
    expect(published.summary[0].stages[0].tiebreakNote).toContain(`輪空算一勝，記 ${pointsFor}:${pointsAgainst}。`);
  } else {
    const [direct] = computeStandings([{ id: bye.teamBId, name: '輪空隊伍' }], [{
      key: bye.matchKey, teamAId: BYE_TEAM_ID, teamBId: bye.teamBId, scoreA: 0, scoreB: 0,
    }], undefined, { rule: tiebreakRule, pointsToWin: 13, ...scores });
    expect(direct).toMatchObject({ pointsFor, pointsAgainst });
  }
});
