import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GET } from '@/app/api/public/v1/tournaments/[code]/route';
import { generateRoundRobin } from '@/lib/engine/roundRobin';
import { readStageConfig } from '@/lib/stages/config';
import type { MatchRecord, MatchStatus, StageRecord } from '@/lib/stages/types';
import { buildCharts, type RoundRobinGroup } from '@participant/model/bracket';
import { buildRankDivisions } from '@participant/model/rankView';
import { buildTeamRecord } from '@participant/model/teamRecord';
import { buildSchedule, buildStandings } from '@participant/model/view';

import { fixtureBoard } from '../contract-fixture';
import { readPublicPage } from '../page-data';
import { buildCharts as legacyCharts } from './__fixtures__/app-v1.20.0/bracket';
import { buildRankDivisions as legacyRanks } from './__fixtures__/app-v1.20.0/rankView';
import { buildTeamRecord as legacyTeamRecord } from './__fixtures__/app-v1.20.0/teamRecord';
import { buildSchedule as legacySchedule, buildStandings as legacyStandings } from './__fixtures__/app-v1.20.0/view';
import { toPublicTournamentV1, type PublicBoardSnapshot } from './to-v1';
import type { PublicMatchV1, PublicTournamentV1 } from './v1';

vi.mock('server-only', () => ({}));
vi.mock('../page-data', () => ({ readPublicPage: vi.fn() }));
vi.mock('../intro-read', () => ({ readPublicBoardIntroPath: vi.fn().mockResolvedValue(null) }));

const flag = vi.hoisted(() => ({ enabled: true }));
vi.mock('@/lib/engine/round-robin-cycles', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/engine/round-robin-cycles')>(),
  get ROUND_ROBIN_CYCLES_ENABLED() { return flag.enabled; },
}));

beforeEach(() => { flag.enabled = true; });

it.each([
  [1, undefined, '每隊和其他隊各打一場，依成績排名。'],
  [1, 1, '每隊和其他隊各打一場，依成績排名。'],
  [2, 1, '分成 2 組，同組每隊互打一場，依成績排名。'],
  [1, 2, '每隊和其他隊各打 2 場，依成績排名。'],
  [1, 4, '每隊和其他隊各打 4 場，依成績排名。'],
  [2, 3, '分成 2 組，同組每隊互打 3 場，依成績排名。'],
])('describes %i round-robin groups with %s configured cycles', (groupCount, cycleCount, expected) => {
  const board = fixtureBoard();
  const [stage] = board.stages;
  const config = readStageConfig({ ...stage.config, groupCount, cycleCount }, stage.format);
  const [summary] = toPublicTournamentV1({ ...board, stages: [{ ...stage, config }] }).summary;

  expect(summary.stages[0].formatLine).toBe(expected);
});

const models = [
  { version: 'current', charts: buildCharts, ranks: buildRankDivisions, team: buildTeamRecord, schedule: buildSchedule, standings: buildStandings },
  { version: '1.20.0', charts: legacyCharts, ranks: legacyRanks, team: legacyTeamRecord, schedule: legacySchedule, standings: legacyStandings },
];

const phases = ['first-playing', 'first-done', 'second-playing', 'all-done'] as const;
type Phase = typeof phases[number];

function cycleBoard(sizes: number[], cycles: number, roundsPerCycle: number, phase: Phase, laterStage = false): PublicBoardSnapshot {
  const board = fixtureBoard();
  const [template] = board.stages;
  const [teamTemplate] = board.teams;
  const teamCount = sizes.reduce((sum, count) => sum + count, 0);
  const teams = Array.from({ length: teamCount }, (_, index) => ({
    ...teamTemplate, id: `team-${index + 1}`, name: `Team ${index + 1}`, teamNo: index + 1, seed: null,
  }));
  const groups = sizes.flatMap((size, index) => Array<number>(size).fill(index + 1));
  const assignments = new Map(teams.map((team, index) => [team.id, groups[index]]));
  const stages: StageRecord[] = [{
    ...template,
    config: { ...template.config, groupCount: sizes.length, cycleCount: laterStage ? 1 : cycles, advanceCount: null },
  }];
  if (laterStage) {
    stages.push({ ...stages[0], id: 'stage-rr-later', stageOrder: 2, config: { ...stages[0].config, cycleCount: cycles } });
  }

  const matches = stages.flatMap((stage) =>
    generateRoundRobin(teams, stage.config, undefined, assignments).matches.map((match, index): MatchRecord => {
      const done = phase === 'all-done' || (phase !== 'first-playing' && match.round <= roundsPerCycle);
      const playing = (phase === 'first-playing' && match.round === 1) || (phase === 'second-playing' && match.round === roundsPerCycle + 1);
      const status: MatchStatus = done ? 'done' : playing ? 'playing' : 'pending';
      const start = new Date(Date.parse('2026-08-01T01:00:00Z') + (stage.stageOrder * 100 + match.round) * 60_000).toISOString();
      return {
        id: `${stage.id}:${match.key}`, stageId: stage.id, matchKey: match.key, roundNo: match.round,
        groupNo: match.group ?? null, matchNo: index + 1, courtNo: (index % 2) + 1,
        teamAId: match.a.kind === 'team' ? match.a.teamId : null,
        teamBId: match.b.kind === 'team' ? match.b.teamId : null,
        status, scoreA: done ? 13 : null, scoreB: done ? index % 10 : null,
        scheduledAt: start, actualStartedAt: status === 'pending' ? null : start, conditional: false, exactTime: true,
      };
    }),
  );

  return { ...board, teams, stages, matches, entries: stages.flatMap((stage) => teams.map((team, index) => ({
    stageId: stage.id, teamId: team.id, groupNo: groups[index], seedInStage: index + 1,
  }))) };
}

function call(board: PublicBoardSnapshot | null, query = '') {
  vi.mocked(readPublicPage).mockResolvedValue({ board, rules: null });
  const code = board?.tournament.publicSlug ?? 'missing-event';
  return GET(new Request(`http://localhost/api/public/v1/tournaments/${code}${query}`), { params: Promise.resolve({ code }) });
}

async function readShape(board: PublicBoardSnapshot, query = ''): Promise<PublicTournamentV1> {
  const response = await call(board, query);
  expect(response.status).toBe(200);
  return response.json();
}

const stageMatches = (snapshot: PublicTournamentV1, stageId: string) => snapshot.matches.filter((match) => match.stageId === stageId);
const stageTables = (snapshot: PublicTournamentV1, stageId: string) => snapshot.results.standings.filter((table) => table.stageId === stageId);

function knownGames(matches: PublicMatchV1[]) {
  return matches.filter((match) => !match.bye && match.teamAId !== null && match.teamBId !== null);
}

function expectUniquePairings(matches: PublicMatchV1[]) {
  const keys = knownGames(matches).map(({ groupNo, teamAId, teamBId }) => JSON.stringify([groupNo, [teamAId, teamBId].sort()]));
  expect(new Set(keys).size, 'at most one game per group and unordered team pair').toBe(keys.length);
}

function withoutCycles(snapshot: PublicTournamentV1): PublicTournamentV1 {
  const result = structuredClone(snapshot);
  for (const stage of result.stages) delete stage.cycles;
  for (const match of result.matches) delete match.cycleNo;
  return result;
}

function expectAppModels(
  native: PublicTournamentV1, compatible: PublicTournamentV1, stageId: string, letters: string[], cycles: number,
) {
  const matches = stageMatches(compatible, stageId);
  const groupCount = letters.length;
  const expectedNames = Array.from({ length: cycles }, (_, index) =>
    letters.map((letter) => index === 0 ? `${letter} 組` : `第 ${index + 1} 循環 ${letter} 組`),
  ).flat();

  for (const model of models) {
    const { version } = model;
    const nativeRanks = model.ranks(native)[0].stages.find((stage) => stage.id === stageId)!.groups;
    const ranks = model.ranks(compatible)[0].stages.find((stage) => stage.id === stageId)!.groups;
    const tables = model.standings(compatible);
    expect(ranks.map((group) => group.name), version).toEqual(expectedNames);
    for (const [index, group] of ranks.entries()) {
      if (index < groupCount) {
        expect(group.rows, version).toEqual(nativeRanks[index].rows);
        if (groupCount > 1) expect(group.name, version).toBe(nativeRanks[index].name);
        else expect(group.rows, version).toHaveLength(native.teams.length);
        continue;
      }
      expect(group.rows, version).toHaveLength(0);
      const outstanding = matches.filter((match) => match.groupNo === index + 1 && match.status !== 'done').length;
      expect(group.status, version).toBe(outstanding > 0 ? `暫定 · 尚有 ${outstanding} 場未完成` : '已完成');
      const table = tables.find(({ key }) => key === `${stageId}:${index + 1}`)!;
      expect(table.note, version).toBe(outstanding > 0 ? `尚有 ${outstanding} 場未完成，名次暫定` : null);
      expect(table.note ?? '', version).not.toContain('晉級');
    }

    const chart = model.charts(compatible).find((entry) => entry.key === stageId);
    if (chart?.kind !== 'round_robin') throw new Error(`${version}: missing round robin chart`);
    expect(chart.groups.map((group) => group.title), version).toEqual(expectedNames);
    for (const match of knownGames(matches)) {
      const group: RoundRobinGroup = chart.groups.find((entry) => entry.groupNo === match.groupNo)!;
      const a = group.teams.findIndex((team) => team.teamId === match.teamAId);
      const b = group.teams.findIndex((team) => team.teamId === match.teamBId);
      expect(group.cells[a]?.[b]?.matchId, version).toBe(match.id);
      expect(group.cells[b]?.[a]?.matchId, version).toBe(match.id);
    }

    const schedule = model.schedule(compatible);
    expect([...schedule.days.flatMap((day) => day.matches), ...schedule.byes].map(({ id }) => id).sort(), version)
      .toEqual(compatible.matches.map(({ id }) => id).sort());
    for (const { id } of compatible.teams) {
      const record = model.team(compatible, id).flatMap((stage) => stage.matches.map((row) => row.match.id));
      const expected = compatible.matches.filter((match) => !match.bye && (match.teamAId === id || match.teamBId === id));
      expect(record.sort(), version).toEqual(expected.map((match) => match.id).sort());
    }
  }
}

const scenarios = [
  { sizes: [3], cycles: 2, rounds: 3, later: false, letters: ['A'] },
  { sizes: [4, 5], cycles: 2, rounds: 5, later: false, letters: ['A', 'B'] },
  { sizes: [2, 2], cycles: 3, rounds: 1, later: false, letters: ['A', 'B'] },
  { sizes: [3, 3], cycles: 2, rounds: 3, later: true, letters: ['C', 'D'] },
];

describe.each(scenarios)('D3/D4 $sizes teams × $cycles cycles, later stage $later', ({ sizes, cycles, rounds, later, letters }) => {
  it.each(phases)('%s projects the HTTP shapes and both App models', async (phase) => {
    const board = cycleBoard(sizes, cycles, rounds, phase, later);
    const stageId = board.stages.at(-1)!.id;
    const native = await readShape(board, '?shape=cycles');
    const compatible = await readShape(board);
    const nativeMatches = stageMatches(native, stageId);
    const groupCount = sizes.length;

    expectUniquePairings(stageMatches(compatible, stageId));
    expect(native).toStrictEqual(toPublicTournamentV1(board));
    expect(native.stages.find(({ id }) => id === stageId)).toHaveProperty('cycles', cycles);
    expect(nativeMatches).not.toHaveLength(0);
    for (const match of nativeMatches) {
      const cycleNo = Math.floor((match.roundNo - 1) / rounds) + 1;
      expect(match.cycleNo).toBe(cycleNo);
      expect(match.groupNo).toBe(board.matches.find(({ id }) => id === match.id)!.groupNo);
    }
    if (sizes[0] === 4) {
      expect(nativeMatches.filter((match) => match.groupNo === 1 && match.cycleNo === 2).map(({ roundNo }) => roundNo))
        .toEqual([6, 6, 7, 7, 8, 8]);
    }

    flag.enabled = false;
    const baseline = toPublicTournamentV1(board);
    const closedShape = withoutCycles(native);
    for (const division of closedShape.summary) {
      for (const stage of division.stages) {
        if (stage.stageId === stageId) stage.formatLine = stage.formatLine.replace(`打 ${cycles} 場`, '打一場');
      }
    }
    expect(JSON.stringify(closedShape)).toBe(JSON.stringify(baseline));

    const expected = withoutCycles(native);
    expected.matches = expected.matches.map((match, index) => {
      const cycleNo = native.matches[index].cycleNo ?? 1;
      return cycleNo === 1 ? match : { ...match, groupNo: (cycleNo - 1) * groupCount + match.groupNo! };
    });
    const virtualTables = Array.from({ length: cycles - 1 }, (_, index) => index + 2).flatMap((cycleNo) =>
      letters.map((letter, index) => ({
        stageId,
        groupNo: (cycleNo - 1) * groupCount + index + 1,
        groupLabel: `第 ${cycleNo} 循環 ${letter}`,
        rows: [],
        outstanding: nativeMatches.filter((match) => match.cycleNo === cycleNo && match.groupNo === index + 1 && match.status !== 'done').length,
        guaranteedPlaces: null,
        tiebreakers: [],
      })),
    );
    const originals = stageTables(expected, stageId);
    expected.results.standings = expected.results.standings.flatMap((table) => {
      if (table !== originals.at(-1)) return [table];
      return [groupCount === 1 ? { ...table, groupNo: 1, groupLabel: 'A' } : table, ...virtualTables];
    });
    expect(compatible).toStrictEqual(expected);
    expectAppModels(native, compatible, stageId, letters, cycles);
  });
});

it.each([null, 'adv:1'])('D3 later-stage slot %s keeps its cycle group while known matches keep their chart cells', async (placeholder) => {
  const board = cycleBoard([3, 3], 2, 3, 'second-playing', true);
  const stageId = board.stages.at(-1)!.id;
  const usePlaceholder = (id: string | null) => id === 'team-3' ? placeholder : id;
  board.matches = board.matches.map((match) => match.stageId === stageId
    ? { ...match, teamAId: usePlaceholder(match.teamAId), teamBId: usePlaceholder(match.teamBId) }
    : match);
  board.entries = board.entries.filter((entry) => entry.stageId !== stageId || entry.teamId !== 'team-3');

  const native = await readShape(board, '?shape=cycles');
  const compatible = await readShape(board);
  const matches = stageMatches(compatible, stageId);
  const secondCycleSlots = matches.filter((match) => match.roundNo > 3 && (match.teamAId === null || match.teamBId === null));
  expect(secondCycleSlots).toHaveLength(2);
  expect(secondCycleSlots.map((match) => match.groupNo)).toEqual([3, 3]);
  expectUniquePairings(matches);
  expectAppModels(native, compatible, stageId, ['C', 'D'], 2);
});

it('D4 uses the first-stage entries and later-stage distinct slots when the latest round alone is insufficient', async () => {
  const board = cycleBoard([5, 2], 2, 5, 'second-playing', true);
  const [first, second] = board.stages;
  first.config.cycleCount = 2;
  const slot = (id: string | null) => id === 'team-5' ? 'adv:1' : id;
  board.matches = board.matches.flatMap((match) => {
    if (match.stageId === first.id) {
      return match.teamAId === 'team-5' || match.teamBId === 'team-5' ? [] : [match];
    }
    if (match.roundNo > 6) return [];
    return [{ ...match, teamAId: slot(match.teamAId), teamBId: slot(match.teamBId) }];
  });
  board.entries = board.entries.filter((entry) => entry.stageId === first.id);

  const native = await readShape(board, '?shape=cycles');
  for (const stage of [first, second]) {
    const lastFirstCycleRound = stageMatches(native, stage.id).filter(({ roundNo }) => roundNo === 5);
    expect(lastFirstCycleRound.length).toBeGreaterThan(0);
    expect(lastFirstCycleRound.every(({ cycleNo }) => cycleNo === 1)).toBe(true);
  }
  expect(stageMatches(native, second.id).filter(({ roundNo }) => roundNo === 6).map(({ cycleNo }) => cycleNo))
    .toEqual([2, 2, 2]);
});

describe('D5 exact URL selection', () => {
  it.each([
    ['?shape=cycles', true], ['?shape=cycles&x=1', true], ['?x=1&shape=cycles', true],
    ['', false], ['?x=1', false], ['?shape=Cycles', false], ['?shape=cycle', false], ['?shape=', false],
    ['?shape=cycles&shape=cycles', false], ['?shape=cycles&shape=x', false], ['?SHAPE=cycles', false],
  ] as const)('%s selects native shape = %s', async (query, isNative) => {
    const board = cycleBoard([3], 2, 3, 'second-playing');
    const native = toPublicTournamentV1(board);
    const response = await call(board, query);
    expect(response.status).toBe(200);
    expect(response.headers.get('vary')).toBeNull();
    expect(response.headers.get('vercel-cdn-cache-control')).toBe('max-age=5');
    const body = await response.text();
    if (isNative) expect(body).toBe(JSON.stringify(native));
    else expect(JSON.parse(body).results.standings.map(({ groupNo }: { groupNo: number }) => groupNo)).toEqual([1, 2]);
    expect(body).not.toContain('"shape"');

    const missing = await call(null, query);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe('{"error":"not_found"}');
    expect(missing.headers.get('vary')).toBeNull();
  });
});

describe('D6 incomplete or inconsistent data', () => {
  it('keeps the single table as-is when cycle two has no fixtures', async () => {
    const board = cycleBoard([3], 2, 3, 'first-done');
    board.matches = board.matches.filter(({ roundNo }) => roundNo <= 3);
    const native = await readShape(board, '?shape=cycles');
    const compatible = await readShape(board);
    expect(native.stages[0].cycles).toBe(2);
    expect(compatible).toStrictEqual(withoutCycles(native));
    expect(compatible.results.standings).toHaveLength(1);
    expect(compatible.results.standings[0].groupNo).toBeNull();
    expect(compatible.results.standings[0].groupLabel).toBeNull();
  });

  it('uses the maximum original group number with groups 1 and 3', async () => {
    const board = cycleBoard([2, 0, 2], 2, 1, 'all-done');
    const native = await readShape(board, '?shape=cycles');
    const compatible = await readShape(board);
    expectUniquePairings(compatible.matches);
    expect(native.matches.map(({ groupNo }) => groupNo)).toEqual([1, 3, 1, 3]);
    expect(compatible.matches.map(({ groupNo }) => groupNo)).toEqual([1, 3, 4, 6]);
    expect(compatible.results.standings.map(({ groupNo, groupLabel }) => [groupNo, groupLabel]))
      .toEqual([[1, 'A'], [3, 'C'], [4, '第 2 循環 A'], [6, '第 2 循環 C']]);
  });

  it.each(['missing round', 'invalid round', 'missing original table', 'repeated pairing', 'fixture count mismatch', 'invalid stored cycle count'])
  ('keeps a valid second stage when the first has %s', async (problem) => {
    const board = cycleBoard([3, 3], 2, 3, 'all-done', true);
    const [first, second] = board.stages;
    first.config = readStageConfig({ ...first.config, cycleCount: problem === 'invalid stored cycle count' ? 5 : 2 }, first.format);
    const [match] = board.matches;
    if (problem === 'missing round') board.matches[0] = { ...match, roundNo: undefined as unknown as number };
    if (problem === 'invalid round') board.matches[0] = { ...match, roundNo: Number.MAX_SAFE_INTEGER + 1 };
    if (problem === 'missing original table') board.matches[0] = { ...match, groupNo: 5, roundNo: 5 };
    if (problem === 'repeated pairing') board.matches.push({ ...match, id: 'duplicate-pair', matchKey: 'rr:g1:r2:m99', roundNo: 2, teamAId: match.teamBId, teamBId: match.teamAId });
    if (problem === 'fixture count mismatch') {
      board.matches.push(
        { ...match, id: 'second-cycle', matchKey: 'rr:g1:r4:m1', roundNo: 4 },
        { ...match, id: 'third-cycle', matchKey: 'rr:g1:r7:m1', roundNo: 7 },
      );
    }

    const native = withoutCycles(await readShape(board, '?shape=cycles'));
    const compatible = await readShape(board);
    expect(stageMatches(compatible, first.id)).toStrictEqual(stageMatches(native, first.id));
    expect(stageTables(compatible, first.id)).toStrictEqual(stageTables(native, first.id));
    expect(stageTables(compatible, second.id).map(({ groupLabel }) => groupLabel))
      .toEqual(['C', 'D', '第 2 循環 C', '第 2 循環 D']);
    expectUniquePairings(stageMatches(compatible, second.id));
  });
});
