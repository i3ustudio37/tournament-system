import { describe, expect, it } from 'vitest';
import { computeStandings } from './standings';
import { compareAcrossGroups, rankTable, type TableRow } from './tiebreak';
import type { MatchResult } from './types';
import { crossGroupComparator, stageTeamLines } from '@/lib/stages/cross-group';
import { buildStageStandings } from '@/lib/stages/results';
import { planAdvancement } from '@/lib/stages/advance';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';

const teams = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id.toUpperCase() }));
const results: MatchResult[] = [
  ['a', 'b', 2, 2], ['a', 'c', 2, 2], ['a', 'd', 2, 2],
  ['b', 'c', 0, 13], ['b', 'd', 0, 13], ['c', 'd', 13, 0],
].map(([teamAId, teamBId, scoreA, scoreB], i) => ({ key: `rr:g1:r${i + 1}:m1`, teamAId, teamBId, scoreA, scoreB }) as MatchResult);
const stage: StageRecord = { id: 'rr', divisionId: 'div', stageOrder: 1, name: '循環賽', status: 'active', format: 'round_robin',
  config: { format: 'round_robin', pointsToWin: 13, groupCount: 1, allowDraws: true, advanceCount: null,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 5 } } };
const records: MatchRecord[] = results.map((r, i) => ({ id: r.key, stageId: 'rr', matchKey: r.key, roundNo: i + 1, groupNo: 1,
  teamAId: r.teamAId, teamBId: r.teamBId, scoreA: r.scoreA, scoreB: r.scoreB, matchNo: i + 1,
  courtNo: 1, scheduledAt: null, exactTime: true, conditional: false, status: 'done' }));

describe('SQL draws_test.sql (4) ranking parity', () => {
  it.each(['diff-v1', 'h2h-diff-v1', 'h2h-ratio-v1'] as const)('real RR C=7 D=4 A=3 B=1: %s', (rule) => {
    const rows = computeStandings(teams, results, undefined, { rule, allowDraws: true });
    expect(rows.map(({ teamId, won, drawn, points }) => [teamId, won, drawn, points])).toEqual([
      ['c', 2, 1, 7], ['d', 1, 1, 4], ['a', 0, 3, 3], ['b', 0, 1, 1],
    ]);
  });

  it('whole-table points precede wins: four 1:1 draws outrank one 13:0 win', () => {
    const matches = [
      ...Array.from({ length: 4 }, (_, i) => ({ key: `draw${i}`, teamAId: 'a', teamBId: 'c', scoreA: 1, scoreB: 1 })),
      { key: 'win', teamAId: 'b', teamBId: 'd', scoreA: 13, scoreB: 0 },
    ];
    const rows = computeStandings(teams, matches, undefined, { rule: 'h2h-diff-v1', allowDraws: true });
    expect(rows.find((s) => s.teamId === 'a')!.rank).toBeLessThan(rows.find((s) => s.teamId === 'b')!.rank);
    expect(computeStandings(teams, matches, undefined, { rule: 'h2h-diff-v1' })[0].teamId).toBe('b');
  });

  it.each(['diff-v1', 'h2h-diff-v1', 'h2h-ratio-v1'] as const)('drawn 2:2 direct encounter awards neither win: %s', (rule) => {
    const rows = computeStandings(teams.slice(0, 2), results.slice(0, 1), undefined, { rule, allowDraws: true });
    expect(rows.map(({ rank, won, drawn, points }) => [rank, won, drawn, points])).toEqual([[1, 0, 1, 1], [1, 0, 1, 1]]);
  });

  it('H2H mini-table: four 1:1 draws and B winning 13:0 gives A=4 B=7', () => {
    // Equal whole-table lines isolate the recursive mini-table, as SQL step=1 does.
    const rows: TableRow[] = ['a', 'b'].map((teamId) => ({ teamId, played: 6, won: 1, lost: 1,
      drawn: 4, points: 7, pointsFor: 17, pointsAgainst: 17, pointsDiff: 0 }));
    const matches = [
      ...Array.from({ length: 4 }, (_, i) => ({ key: `d${i}`, teamAId: 'a', teamBId: 'b', scoreA: 1, scoreB: 1 })),
      { key: 'win', teamAId: 'b', teamBId: 'a', scoreA: 13, scoreB: 0 },
    ];
    expect(rankTable(rows, matches, { rule: 'h2h-diff-v1', allowDraws: true }, new Map()).map((r) => r.teamId)).toEqual(['b', 'a']);
  });

  it.each([
    ['average points precede win rate and difference', 4, 4, 3, 4, 'a'],
    ['average points rather than total points', 4, 4, 3, 2, 'b'],
    ['equal average points retain win-rate tiebreak', 4, 4, 3, 3, 'b'],
  ] as const)('cross-group: %s', (_label, ap, an, bp, bn, winner) => {
    const a = { points: ap, played: an, won: 0, pointsFor: 1, pointsAgainst: 99, pointsDiff: -98 };
    const b = { points: bp, played: bn, won: 1, pointsFor: 99, pointsAgainst: 1, pointsDiff: 98 };
    const compare = crossGroupComparator({ ...stage, config: { ...stage.config, crossGroupRule: 'stats-v1' } })!;
    expect(compare({ ranking: a }, { ranking: b }) < 0 ? 'a' : 'b').toBe(winner);
    expect(compareAcrossGroups('diff-v1', a, b, true) < 0 ? 'a' : 'b').toBe(winner);
  });

  it('organizer standings and advancement carry points without a tiebreakRule key', () => {
    const standings = buildStageStandings({ manualRankings: [], stage, teams, entries: [], matches: records });
    expect(standings.tables[0].standings.map((r) => [r.teamId, r.points])).toEqual([['c', 7], ['d', 4], ['a', 3], ['b', 1]]);
    expect(stageTeamLines(records, true).get('a')).toMatchObject({ points: 3, won: 0 });
    const candidate = (teamId: string, points: number, won: number) => ({ teamId, rank: 2, played: 4, won, points,
      lost: 0, drawn: 0, pointsDiff: teamId === 'a' ? -98 : 98, pointsFor: teamId === 'a' ? 1 : 99, pointsAgainst: teamId === 'a' ? 99 : 1 });
    const plan = planAdvancement({ ...standings, advanceCount: 1, crossGroupRule: 'stats-v1',
      tables: ['a', 'b'].map((id, i) => ({ group: i + 1, standings: [candidate(id, id === 'a' ? 4 : 3, id === 'a' ? 0 : 1)],
        advancement: new Map([[id, 'contending' as const]]), slots: null, outstanding: 0, drawnOutstanding: 0 })) });
    expect(plan.qualified.map((c) => c.teamId)).toEqual(['a']);
  });
});

// R10c: preserve the earlier regression assertions and exercise the SQL source too.
import drawCases from './draws.cases.json';
import type { TieResolution, TiebreakRule } from './tiebreak';

function sharedOptions(testCase: { rule: string; allowDraws?: boolean; resolutions?: { teamIds: string[]; method: string }[] }) {
  return { rule: testCase.rule as TiebreakRule, allowDraws: testCase.allowDraws ?? true,
    resolutions: testCase.resolutions as TieResolution[] | undefined };
}

describe('shared JSON draw cases', () => {
  it.each(drawCases.ranking)('ranking: $label', (testCase) => {
    const rows = computeStandings(testCase.teams.map((id) => ({ id, name: id })),
      testCase.matches.map((m, i) => ({ ...m, key: `rr:${i}` })), undefined,
      sharedOptions(testCase));
    expect(rows.map(({ teamId, rank, won, drawn, points }) => ({ teamId, rank, won, ...(sharedOptions(testCase).allowDraws ? { drawn, points } : {}) }))).toEqual(testCase.expected);
  });
  it.each(drawCases.rankBlock)('rank block: $label', (testCase) => {
    const matches = testCase.results.map((m, i) => ({ key: `rr:${i}`, teamAId: m.a, teamBId: m.b, scoreA: m.sa, scoreB: m.sb }));
    const allIds = [...new Set(matches.flatMap((m) => [m.teamAId, m.teamBId]))];
    const lines: TableRow[] = testCase.wholeRows ?? computeStandings(allIds.map((id) => ({ id, name: id })), matches, undefined, { allowDraws: sharedOptions(testCase).allowDraws });
    const rows = rankTable(lines.filter((r) => testCase.ids.includes(r.teamId)), matches,
      sharedOptions(testCase), new Map());
    const blocks = [...new Set(rows.map((row) => row.rank))].map((rank) => rows.filter((row) => row.rank === rank).map((row) => row.teamId));
    expect(blocks).toEqual(testCase.expected);
  });
  it.each(drawCases.crossGroup)('cross group: $label', (testCase) => {
    let remaining = testCase.rows.map((r) => ({ teamId: r.team_id, group: r.group, rank: r.rank,
      won: r.won, played: r.played, lost: r.played - r.won, points: r.points,
      pointsFor: r.pf, pointsAgainst: r.pa, pointsDiff: r.pf - r.pa }));
    const ordered: string[] = [];
    while (remaining.length > 0) {
      const plan = planAdvancement({
        stageId: 'rr', stageName: 'RR', format: 'round_robin',
        ...sharedOptions(testCase), tiebreakRule: testCase.rule as TiebreakRule,
        crossGroupRule: 'stats-v1', crossGroupResolutions: sharedOptions(testCase).resolutions ?? [],
        advanceCount: 1, provisional: false,
        tables: remaining.map((row) => ({ group: row.group, standings: [row],
          advancement: new Map([[row.teamId, 'contending' as const]]), slots: null,
          outstanding: 0, drawnOutstanding: 0 })),
      });
      expect(plan.qualified).toHaveLength(1);
      const id = plan.qualified[0].teamId;
      ordered.push(id);
      remaining = remaining.filter((row) => row.teamId !== id);
    }
    expect(ordered.slice(0, testCase.expected.length)).toEqual(testCase.expected);
  });
});
