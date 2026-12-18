import { describe, expect, it } from 'vitest';

import { FIXTURE_MATCHES, FIXTURE_STAGES } from '@/lib/public/contract-fixture';
import { buildStageStandings } from '@/lib/stages/results';
import type { StageRecord } from '@/lib/stages/types';

import cases from './manual-ranking.cases.json';
import { rankTable, type TableRow, type TiebreakCriterion, type TiebreakOptions } from './tiebreak';
import type { MatchResult, Standing } from './types';

type RankedLine = Pick<Standing, 'teamId' | 'rank' | 'decidedBy'>;

function standingsFor(testCase: (typeof cases.cases)[number]) {
  const stage: StageRecord = {
    ...FIXTURE_STAGES[0],
    format: 'round_robin',
    config: testCase.stage.config as StageRecord['config'],
  };
  const { tables } = buildStageStandings({
    stage,
    entries: testCase.entries,
    teams: testCase.teams.map((team) => ({ ...team, org: null, seed: null })),
    matches: testCase.matches.map((match, index) => ({
      ...FIXTURE_MATCHES[0], ...match, id: `match-${index}`, stageId: stage.id, status: 'done',
    })),
    tieResolutions: testCase.tieResolutions.map((record, index) => ({
      ...record, id: `tie-${index}`, stageId: stage.id, scope: 'group', method: 'lot', note: null, createdAt: '',
    })),
    manualRankings: [],
  });
  expect(tables).toHaveLength(1);
  return tables[0].standings;
}

function fixture(id: string) {
  const testCase = cases.cases.find(({ label }) => label.startsWith(`${id} `));
  if (!testCase) throw new Error(`Missing shared case ${id}`);
  return testCase;
}

function rankLines(rows: readonly Standing[]): RankedLine[] {
  return rows.map(({ teamId, rank, decidedBy }) => ({ teamId, rank, decidedBy }));
}

function meets(match: MatchResult, a: string, b: string): boolean {
  return (match.teamAId === a && match.teamBId === b) || (match.teamAId === b && match.teamBId === a);
}

function resultsFor(testCase: ReturnType<typeof fixture>): MatchResult[] {
  return testCase.matches.map(({ matchKey, teamAId, teamBId, scoreA, scoreB }) => {
    if (teamAId === null || teamBId === null || scoreA === null || scoreB === null) {
      throw new Error(`Incomplete match ${matchKey} in ${testCase.label}`);
    }
    return { key: matchKey, teamAId, teamBId, scoreA, scoreB };
  });
}

function accumulate(teamIds: readonly string[], results: readonly MatchResult[]): TableRow[] {
  return teamIds.map((teamId) => {
    const row = { teamId, played: 0, won: 0, lost: 0, drawn: 0, points: 0, pointsFor: 0, pointsAgainst: 0, pointsDiff: 0 };
    for (const { teamAId, teamBId, scoreA, scoreB } of results) {
      if (teamId !== teamAId && teamId !== teamBId) continue;
      const [scored, conceded] = teamId === teamAId ? [scoreA, scoreB] : [scoreB, scoreA];
      row.played += 1;
      row.pointsFor += scored;
      row.pointsAgainst += conceded;
      if (scored > conceded) {
        row.won += 1;
        row.points += 3;
      } else if (scored < conceded) {
        row.lost += 1;
      } else {
        row.drawn += 1;
        row.points += 1;
      }
    }
    row.pointsDiff = row.pointsFor - row.pointsAgainst;
    return row;
  });
}

const specified = [
  { id: 'S1', meetings: [2, 1, 0], cycles: 3, order: 'AB', reason: 'headToHead' },
  { id: 'S2', meetings: [1, 0, 1], cycles: 2, draws: true, order: 'AB', reason: 'headToHead' },
  { id: 'S3', meetings: [3, 1, 0], cycles: 4, order: 'AB', reason: 'headToHead' },
  { id: 'S5', meetings: [1, 1, 0], cycles: 2, order: null },
  { id: 'S6', meetings: [2, 2, 0], cycles: 4, order: null },
  { id: 'S7', meetings: [0, 0, 2], cycles: 2, draws: true, order: null },
  { id: 'S8', meetings: [1, 1, 0], cycles: 2, draws: true, order: null },
  { id: 'S9', meetings: [1, 0, 2], cycles: 3, draws: true, order: 'AB', reason: 'headToHead' },
  { id: 'S10', meetings: [2, 0, 0], cycles: 2, order: 'AB', reason: 'headToHead' },
  { id: 'S11', meetings: [1, 1, 0], cycles: 2, order: 'BA', reason: 'tieResolution' },
  { id: 'S12', meetings: [3, 0, 0], cycles: 3, order: null },
  { id: 'S13', meetings: [0, 0, 0], cycles: 2, order: null },
  { id: 'S14', meetings: [2, 1, 0], cycles: 3, rule: 'h2h-diff-v1', order: 'AB', reason: 'headToHead' },
  { id: 'S15', meetings: [2, 1, 0], cycles: 3, rule: 'ratio-v1', order: null },
];

function wholeTableKey(row: TableRow, allowDraws: boolean) {
  return [row.played === 0, allowDraws ? (row.points ?? 3 * row.won) : row.won, row.pointsDiff, row.pointsFor];
}

describe('specified round-robin ranking cases', () => {
  it.each(specified)('$id satisfies its scoring premises and ranks the tied teams', (spec) => {
    const testCase = fixture(spec.id);
    expect(testCase.stage.format).toBe('round_robin');
    expect(testCase.stage.config.cycleCount).toBe(spec.cycles);
    expect(testCase.stage.config.tiebreakRule).toBe(spec.rule ?? 'diff-v1');
    expect(testCase.stage.config.allowDraws ?? false).toBe(spec.draws ?? false);
    expect(testCase.teams.map(({ name }) => name)).toEqual(['A', 'B', 'C', 'D']);
    const [aId, bId, cId, dId] = testCase.teams.map(({ id }) => id);
    const results = resultsFor(testCase);
    const abResults = results.filter((match) => meets(match, aId, bId));
    const [miniA, miniB] = accumulate([aId, bId], abResults);
    expect([miniA.won, miniB.won, miniA.drawn]).toEqual(spec.meetings);
    expect([miniA.played, miniB.played]).toEqual([abResults.length, abResults.length]);
    if (spec.id === 'S13') expect([miniA.played, miniB.played]).toEqual([0, 0]);
    for (const [index, { id }] of testCase.teams.entries()) {
      for (const other of testCase.teams.slice(index + 1)) {
        const count = results.filter((match) => meets(match, id, other.id)).length;
        expect(count).toBe(spec.id === 'S13' && id === aId && other.id === bId ? 0 : spec.cycles);
      }
    }

    const standings = standingsFor(testCase);
    const [a, b, c, d] = [aId, bId, cId, dId].map((id) => standings.find(({ teamId }) => teamId === id)!);
    const allowDraws = spec.draws ?? false;
    expect(wholeTableKey(a, allowDraws)).toEqual(wholeTableKey(b, allowDraws));
    if (spec.id === 'S12') {
      expect(wholeTableKey(c, allowDraws)).toEqual(wholeTableKey(a, allowDraws));
      expect(c.rank).toBe(a.rank);
      expect(c.decidedBy).toBeNull();
    } else {
      expect(wholeTableKey(c, allowDraws)).not.toEqual(wholeTableKey(a, allowDraws));
      expect([a.rank, b.rank]).not.toContain(c.rank);
    }
    expect(wholeTableKey(d, allowDraws)).not.toEqual(wholeTableKey(a, allowDraws));
    expect([a.rank, b.rank]).not.toContain(d.rank);
    if (spec.id === 'S15') expect(a.pointsFor * b.pointsAgainst).toBe(b.pointsFor * a.pointsAgainst);
    if (spec.id === 'S11') {
      expect(testCase.tieResolutions).toEqual([{ scope: 'group', groupNo: null, teamIds: [bId, aId], method: 'lot' }]);
      expect([a.tieResolution, b.tieResolution]).toEqual(['lot', 'lot']);
    }

    if (spec.order === null) {
      expect(b.rank).toBe(a.rank);
      expect([a.decidedBy, b.decidedBy]).toEqual([null, null]);
    } else {
      const [first, second] = spec.order === 'AB' ? [a, b] : [b, a];
      expect(second.rank).toBe(first.rank + 1);
      expect(first.decidedBy).toBe(spec.reason);
    }
  });
});

// The pairWinner from d5aecb8e. The reference passes only played rows for this table.
function oldPairWinner(played: readonly MatchResult[], x: string, y: string): string | null {
  let winner: string | null | undefined;
  for (const r of played) {
    const meets =
      (r.teamAId === x && r.teamBId === y) || (r.teamAId === y && r.teamBId === x);
    if (!meets) continue;
    const won = r.scoreA > r.scoreB ? r.teamAId : r.scoreB > r.scoreA ? r.teamBId : null;
    if (winner === undefined) winner = won;
    else if (winner !== won) winner = null;
  }
  return winner ?? null;
}

const wholeTableSteps = (allowDraws: boolean): [TiebreakCriterion, (row: TableRow) => number][] => [
  ['unplayed', (row) => Number(row.played > 0)],
  allowDraws ? ['points', (row) => row.points ?? 3 * row.won] : ['wins', (row) => row.won],
  ['pointsDiff', (row) => row.pointsDiff],
  ['pointsFor', (row) => row.pointsFor],
];

function oldTable(
  rows: TableRow[], results: MatchResult[], allowDraws: boolean, names: Map<string, string>,
) {
  const steps = wholeTableSteps(allowDraws);
  const difference = (a: TableRow, b: TableRow) => steps.find(([, value]) => value(a) !== value(b));
  const sorted = [...rows].sort((a, b) => {
    const step = difference(a, b);
    if (step) return step[1](b) - step[1](a);
    const aName = names.get(a.teamId) ?? a.teamId;
    const bName = names.get(b.teamId) ?? b.teamId;
    return aName === bName ? (a.teamId < b.teamId ? -1 : 1) : (aName < bName ? -1 : 1);
  });
  const clusters: TableRow[][] = [];
  for (const row of sorted) {
    const last = clusters.at(-1);
    if (last && !difference(last[0], row)) last.push(row);
    else clusters.push([row]);
  }

  let rank = 1;
  const ranked = clusters.flatMap((cluster, index): RankedLine[] => {
    const position = rank;
    rank += cluster.length;
    const next = clusters[index + 1]?.[0];
    const boundary = next ? difference(cluster[0], next)?.[0] ?? null : null;
    if (cluster.length === 2) {
      const [a, b] = cluster;
      const winner = oldPairWinner(results, a.teamId, b.teamId);
      if (winner) {
        const runnerUp = winner === a.teamId ? b.teamId : a.teamId;
        return [
          { teamId: winner, rank: position, decidedBy: 'headToHead' },
          { teamId: runnerUp, rank: position + 1, decidedBy: boundary },
        ];
      }
    }
    return cluster.map(({ teamId }) => ({
      teamId, rank: position, decidedBy: cluster.length === 1 ? boundary : null,
    }));
  });
  return { ranked, clusters };
}

function checkSingleCycles(tableCount: number, seed: number, format: 'rr' | 'swiss') {
  let state = seed;
  const pick = (count: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * count);
  };
  const scores = [[13, 12], [12, 13], [12, 12]];
  let playedPairs = 0;
  let incompleteTables = 0;
  for (let index = 0; index < tableCount; index += 1) {
    const allowDraws = format === 'rr' && Math.floor(index / 4) % 2 === 1;
    const teams = Array.from({ length: 3 + index % 4 }, (_, i) => String.fromCharCode(65 + i)).reverse();
    const names = new Map(teams.map((id) => [id, id]));
    const swissRounds = teams.length % 2 === 0 ? teams.length - 1 : teams.length;
    const allResults: MatchResult[] = teams.flatMap((a, i) => teams.slice(i + 1).map((b, j) => {
      const [scoreA, scoreB] = scores[pick(allowDraws ? 3 : 2)];
      const key = format === 'swiss' ? `swiss:r${(i + i + j + 1) % swissRounds + 1}:m${i + 1}` : `rr:g1:r${i + 1}:m${j + 1}`;
      return { key, teamAId: a, teamBId: b, scoreA, scoreB };
    }));
    const results = allResults.filter(() => pick(5) !== 0);
    if (results.length < allResults.length) incompleteTables += 1;
    const rows = accumulate(teams, results);
    const expected = oldTable(rows, results, allowDraws, names);
    const options: TiebreakOptions = format === 'swiss' || index % 2 === 0
      ? { rule: 'diff-v1', allowDraws }
      : { allowDraws };
    const actual = rankLines(rankTable(rows, results, options, names));
    const actualRanks = new Map(actual.map(({ teamId, rank }) => [teamId, rank]));
    for (const cluster of expected.clusters) {
      for (const [i, a] of cluster.entries()) {
        for (const b of cluster.slice(i + 1)) {
          const met = results.some((match) => meets(match, a.teamId, b.teamId));
          if (cluster.length === 2 && met) playedPairs += 1;
          const winner = cluster.length === 2 ? oldPairWinner(results, a.teamId, b.teamId) : null;
          const expectedOrder = winner === null ? 0 : winner === a.teamId ? -1 : 1;
          const actualOrder = Math.sign(actualRanks.get(a.teamId)! - actualRanks.get(b.teamId)!);
          expect(actualOrder, `${format} table ${index + 1}: ${a.teamId}/${b.teamId}`).toBe(expectedOrder);
        }
      }
    }
    expect(actual, `${format} table ${index + 1}`).toEqual(expected.ranked);
  }
  expect(incompleteTables).toBeGreaterThan(0);
  return { playedPairs, incompleteTables };
}

it('T2 single-cycle diff-v1 and legacy tables preserve ranks and deciding criteria', () => {
  const tables = 4_000;
  const { playedPairs, incompleteTables } = checkSingleCycles(tables, 20261203, 'rr');
  expect(playedPairs).toBeGreaterThan(200);
  console.info(`T2: ${tables} tables, ${incompleteTables} incomplete, ${playedPairs} played pairs in exact two-team ties`);
});

it('T6 Swiss diff-v1 single meetings preserve ranks and deciding criteria in 200 tables', () => {
  checkSingleCycles(200, 20261231, 'swiss');
});

describe('T6 Swiss swiss-v1 head-to-head requires the same winner in every meeting', () => {
  it.each([
    { name: 'two meetings split 1-1', id: 'S5', meetings: 2, wins: 1, ranks: [1, 1], reasons: [null, null] },
    { name: 'two meetings both won by A', id: 'S10', meetings: 2, wins: 2, ranks: [1, 2], reasons: ['headToHead', 'wins'] },
    { name: 'three meetings split 2-1', id: 'S1', meetings: 3, wins: 2, ranks: [1, 1], reasons: [null, null] },
  ])('$name', ({ id, meetings, wins, ranks, reasons }) => {
    const testCase = fixture(id);
    const teamIds = testCase.teams.map(({ id }) => id);
    const [aId, bId] = teamIds;
    const names = new Map(testCase.teams.map(({ id, name }) => [id, name]));
    const results = resultsFor(testCase).map((result) => ({
      ...result, key: result.key.replace(/^rr:g1:/, 'swiss:'),
    }));
    const [a, b] = accumulate(teamIds, results);
    expect(wholeTableKey(a, false)).toEqual(wholeTableKey(b, false));
    const [miniA, miniB] = accumulate([aId, bId], results.filter((match) => meets(match, aId, bId)));
    expect([miniA.played, miniA.won, miniB.won]).toEqual([meetings, wins, meetings - wins]);

    const rule = 'swiss-v1:pd.pf.h2h;self=zero;opp=full';
    const standings = rankTable(accumulate(teamIds, results), results, { rule }, names);
    expect(rankLines(standings.filter(({ teamId }) => teamId === aId || teamId === bId))).toEqual([
      { teamId: aId, rank: ranks[0], decidedBy: reasons[0] },
      { teamId: bId, rank: ranks[1], decidedBy: reasons[1] },
    ]);
  });
});
