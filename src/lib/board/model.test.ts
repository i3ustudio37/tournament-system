import { courtTiles, emptyCallMode, callModeReducer } from './call-mode';
import { initialPadScores, shortMatchNo, nextTeamMatch, findTeams, matchesOnDay } from './model';
import { describe, expect, it } from 'vitest';
import { boardFixture, fixtureNow } from '@/app/style-check/board/fixture';
import { boardCourts, buildBoardData, courtLayout, courtRowHeight, defaultBoardDay, elapsedMinutes, moveCourtOptions, scheduleGroups, taipeiDay } from './model';
import type { TournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { defaultStageConfig } from '@/lib/stages/config';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';
import type { MatchCall } from '@/lib/calls/types';

const data = boardFixture(16);
const pending = data.matches.find((match) => match.boardStatus === 'no')!;
function snapshot(): TournamentRenderSnapshot {
  const match = data.matches.find((match) => match.boardStatus === 'wt')!;
  return {
    tournament: { id: 'event', name: '星芽盃', venue: null, publicSlug: 'demo', isPublic: true, publishedAt: '2026-11-01T00:00:00Z', createdAt: '2026-11-01T00:00:00Z', units: {}, teamCount: 2, stageCount: 1 },
    revision: 7,
    schedule: { days: [{ id: 'day', date: '2026-11-12', dayOrder: 1, startMinute: 540, endMinute: 1080, breaks: [] }], courts: [{ id: 'court', courtNo: 3, name: null }], divisions: [{ id: match.divisionId!, name: '公開組', divisionOrder: 1, courtNos: [3], dayIndexes: [0], dayWindows: [] }] },
    stages: [{ id: match.stageId, divisionId: match.divisionId!, stageOrder: 1, name: '預賽', format: 'swiss', config: defaultStageConfig('swiss'), status: 'active' }],
    teams: [match.teamAId!, match.teamBId!].map((id, index) => ({ ...EMPTY_TEAM_STAFF, id, name: ['赤焰隊', '白浪隊'][index], divisionId: match.divisionId!, org: null, seed: null, teamNo: index + 1 })),
    matches: [{ id: match.id, stageId: match.stageId, matchKey: 'swiss:r1:m1', roundNo: 1, groupNo: null, teamAId: match.teamAId, teamBId: match.teamBId, scoreA: null, scoreB: null, matchNo: 1, courtNo: 3, scheduledAt: match.scheduledAt, actualStartedAt: null, endScores: null, exactTime: true, conditional: false, status: 'pending' }],
  };
}

describe('O5 board titles', () => {
  it('shows the Swiss stage and round', () => {
    const input = snapshot();
    Object.assign(input.matches[0], { matchKey: 'swiss:r2:m1', roundNo: 2 });
    expect(buildBoardData(input, [], fixtureNow).matches[0]).toMatchObject({
      roundLabel: '預賽 · 第 2 輪', startRoundLabel: '第 2 輪',
    });
  });

  it.each([
    [1, 1, '預賽', '預賽'],
    [2, 1, '預賽 · 第 2 循環', '第 2 循環'],
    [1, 2, '預賽 · A 組', '預賽 · A 組'],
    [2, 2, '預賽 · A 組 · 第 2 循環', '第 2 循環'],
  ])('formats round robin with %i cycles and %i groups', (cycleCount, groupCount, roundLabel, startRoundLabel) => {
    const input = snapshot();
    const stage = input.stages[0];
    stage.format = 'round_robin';
    stage.config = { ...defaultStageConfig('round_robin'), cycleCount, groupCount };
    Object.assign(input.matches[0], { matchKey: 'rr:g1:r2:m1', roundNo: 2, groupNo: 1 });
    expect(buildBoardData(input, [], fixtureNow).matches[0]).toMatchObject({ roundLabel, startRoundLabel });
  });

  it('labels all knockout rounds and placement matches from bracket positions', () => {
    const input = snapshot();
    const stage = input.stages[0];
    stage.format = 'single_elim';
    stage.name = '淘汰賽';
    stage.config = defaultStageConfig('single_elim');
    const sample = input.matches[0];
    const fixtures = [
      ['se:r1:m1', 1, '16 強'], ['se:r2:m1', 2, '8 強'], ['se:r3:m1', 3, '4 強'],
      ['se:r4:m1', 4, '冠軍賽'], ['pl:p3-4', 4, '季軍賽'], ['pl:p5-6', 4, '5–6名賽'],
    ] as const;
    input.matches = fixtures.map(([matchKey, roundNo]) => ({ ...sample, id: matchKey, matchKey, roundNo }));
    const board = buildBoardData(input, [], fixtureNow);
    expect(board.matches.map(({ roundLabel }) => roundLabel)).toEqual(fixtures.map(([, , label]) => `淘汰賽 · ${label}`));

    // The deepest winner's round still counts when its fixture is a filtered-out bye.
    const final = input.matches.find(({ matchKey }) => matchKey === 'se:r4:m1')!;
    Object.assign(final, { teamBId: null, matchNo: null, courtNo: null, scheduledAt: null });
    const visible = buildBoardData(input, [], fixtureNow).matches;
    expect(visible.map(({ id }) => id)).not.toContain(final.id);
    expect(visible.find(({ id }) => id === 'se:r3:m1')?.roundLabel).toBe('淘汰賽 · 4 強');
  });

  it.each([
    { format: 'single_elim', rounds: [4, 4], keys: ['se:r4:m1', 'pl:p3-4'], selected: [0, 1] },
    { format: 'round_robin', rounds: [4, 5], keys: ['rr:g1:r4:m1', 'rr:g1:r5:m1'], selected: [0] },
  ] as const)('preserves the legacy select-all membership for $format', ({ format, rounds, keys, selected }) => {
    const input = snapshot();
    const stage = input.stages[0];
    stage.format = format;
    stage.config = defaultStageConfig(format);
    if (format === 'round_robin') stage.config.cycleCount = 2;
    const sample = input.matches[0];
    input.teams.push(...input.teams.map((team) => ({ ...team, id: `${team.id}-other`, teamNo: team.teamNo! + 2 })));
    input.matches = keys.map((matchKey, index) => ({
      ...sample, id: matchKey, matchKey, roundNo: rounds[index], courtNo: index + 3,
      teamAId: input.teams[index * 2].id, teamBId: input.teams[index * 2 + 1].id,
    }));
    input.schedule.courts.push({ id: 'court-4', courtNo: 4, name: null });
    input.schedule.divisions[0].courtNos.push(4);
    const data = buildBoardData(input, [], fixtureNow);
    const [time] = scheduleGroups(data.matches);
    const legacyKey = (index: number) => `${stage.divisionId}-${stage.name} R${rounds[index]}`;
    const candidates = time.matches.filter(({ callGroupKey }) => callGroupKey === time.matches[0].callGroupKey);
    const baseline = time.matches.filter(({ id }) => legacyKey(keys.findIndex((key) => key === id)) === legacyKey(0));
    expect(candidates.map(({ id }) => id)).toEqual(baseline.map(({ id }) => id));
    const state = callModeReducer(emptyCallMode, { type: 'enter', source: 'batch', day: '2026-11-12' }, data);
    const selection = callModeReducer(state, { type: 'toggle-round', matchIds: candidates.map(({ id }) => id) }, data);
    expect(selection.entries.map(({ matchId }) => matchId)).toEqual(selected.map((index) => keys[index]));
    expect(data.matches[0].roundLabel === data.matches[1].roundLabel).toBe(format === 'round_robin');
  });
});

describe('move court options', () => {
  const start = '2026-11-12T10:00:00+08:00';
  function setup() {
    const input = snapshot();
    input.schedule.courts = [1, 2, 3, 4].map((courtNo) => ({ id: String(courtNo), courtNo, name: null }));
    input.schedule.divisions[0].courtNos = [1, 2, 3];
    const first = input.matches[0];
    Object.assign(first, { courtNo: 2, scheduledAt: start, status: 'playing', actualStartedAt: start });
    input.stages[0].config.time = { mode: 'timed', minutes: 40, bufferMinutes: 10 };
    const neighbor = { ...first, id: 'target-court', matchKey: 'swiss:r1:m2', courtNo: 1, matchNo: 2,
      status: 'pending' as const, actualStartedAt: null, scoreA: null, scoreB: null };
    input.matches.push(neighbor);
    const options = (calls: MatchCall[] = [], disabled = new Set<number>()) => {
      const board = buildBoardData(input, calls, fixtureNow, disabled);
      return moveCourtOptions(board, board.matches.find(({ id }) => id === first.id)!);
    };
    const call = (matchId: string, courtNo: number, tournamentId = input.tournament.id): MatchCall => ({
      matchId, courtNo, tournamentId, divisionId: input.stages[0].divisionId, originalCourtNo: null,
      batchId: 'batch', calledAt: start, calledBy: 'owner',
    });
    return { input, first, neighbor, options, call };
  }

  it('allows a finished neighbor and forbids overlap with an uncalled pending neighbor', () => {
    const { input, neighbor, options } = setup();
    expect(options()).toEqual([3]);
    input.matches[1] = { ...neighbor, status: 'done', scoreA: 13, scoreB: 7 };
    expect(options()).toEqual([1, 3]);
    expect(options([], new Set([1]))).toEqual([3]);
  });

  it('allows play intervals that touch even when the court buffer needs confirmation', () => {
    const { neighbor, options } = setup();
    neighbor.scheduledAt = '2026-11-12T10:40:00+08:00';
    expect(options()).toEqual([1, 3]);
  });

  it('treats placements that are absent from the visible list as occupying their planned interval', () => {
    const { input, neighbor, first, options } = setup();
    const stageId = first.stageId + '-elimination';
    input.stages.push({ ...input.stages[0], id: stageId, format: 'double_elim',
      config: { ...defaultStageConfig('double_elim'), grandFinal: 'reset' } });
    const bracket = { ...neighbor, stageId, status: 'done' as const, scoreA: 13, scoreB: 7, courtNo: 3, scheduledAt: null };
    input.matches.splice(1, 1,
      { ...bracket, id: 'wb', matchKey: 'de:wb:r1:m1' },
      { ...bracket, id: 'final', matchKey: 'de:gf:1' },
      { ...neighbor, stageId, id: 'reset', matchKey: 'de:gf:2', conditional: true, teamAId: null, teamBId: null });
    expect(buildBoardData(input, [], fixtureNow).matches.map(({ id }) => id)).not.toContain('reset');
    expect(options()).toEqual([3]);
  });

  it.each(['lv', 'wt'] as const)('checks physical occupancy without schedule coordinates on the %s path', (path) => {
    const { input, first, neighbor, options, call } = setup();
    const movingCalls = path === 'wt' ? [call(first.id, 2)] : [];
    if (path === 'wt') Object.assign(first, { status: 'pending', actualStartedAt: null });
    input.matches[1] = { ...neighbor, status: 'done', scoreA: 13, scoreB: 7, scheduledAt: null, courtNo: 3 };
    expect(options([...movingCalls, call(neighbor.id, 1)])).toEqual([3]);
    expect(options([...movingCalls, call(neighbor.id, 1, 'other tournament')])).toEqual([1, 3]);
    input.matches[1] = { ...neighbor, status: 'playing', scheduledAt: null };
    expect(options(movingCalls)).toEqual([3]);
  });

  it('keeps called moves available when only an uncalled schedule row overlaps', () => {
    const { first, options, call } = setup();
    Object.assign(first, { status: 'pending', actualStartedAt: null });
    expect(options([call(first.id, 2)])).toEqual([1, 3]);
  });
});
describe('board model', () => {
  it.each([[6, 1, 6], [8, 1, 8], [9, 2, 5], [16, 2, 8], [20, 2, 10], [24, 2, 12]])('%i courts → %i columns × %i rows', (courts, columns, rowsPerColumn) => {
    expect(courtLayout(courts)).toEqual({ columns, rowsPerColumn });
  });
  it.each([[6, 152], [8, 114], [9, 182.4], [16, 114], [20, 91.2], [24, 76]])('reserves both bars before allocating rows for %i courts', (courts, height) => {
    expect(courtRowHeight(1024, courts)).toBeCloseTo(height);
  });
  it('pads fewer than six courts and sizes 11-inch rows from rows per column', () => {
    expect(courtLayout(3)).toEqual({ columns: 1, rowsPerColumn: 6 });
    expect(courtRowHeight(834, 16)).toBe(90.25);
    expect(boardCourts(data, '2026-11-12').slice(0, 8).map((court) => court.courtNo)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
  it('derives called, playing and empty courts without previous results', () => {
    expect(boardCourts(data, '2026-11-12').slice(0, 5).map((court) => court.status)).toEqual(['lv', 'lv', 'wt', 'gy', 'lv']);
    expect(boardCourts(data, '2026-11-12')[6].match).toBeNull();
    expect(boardCourts(data, '2026-11-13').every((court) => court.status === 'gy')).toBe(true);
  });
  it('builds server data from the snapshot and the separate call records', () => {
    const input = snapshot();
    const call = { matchId: input.matches[0].id, tournamentId: 'event', divisionId: input.stages[0].divisionId, courtNo: 3, originalCourtNo: null, batchId: 'batch', calledAt: '2026-11-12T10:00:00+08:00', calledBy: 'owner' };
    expect(buildBoardData(input, [], fixtureNow).matches[0].boardStatus).toBe('no');
    const called = buildBoardData(input, [call], fixtureNow);
    expect(called.matches[0]).toMatchObject({ boardStatus: 'wt', allowedCourts: [3], pointsToWin: 13, allowDraws: false });
    input.matches[0].status = 'playing';
    input.matches[0].actualStartedAt = '2026-11-12T10:08:00+08:00';
    expect(buildBoardData(input, [call], fixtureNow).matches[0].boardStatus).toBe('lv');
    input.matches[0].status = 'done'; input.matches[0].scoreA = 13; input.matches[0].scoreB = 5;
    expect(buildBoardData(input, [call], fixtureNow).matches[0].boardStatus).toBe('dn');
  });
  it('groups equal instants and collapses only fully finished groups', () => {
    const groups = scheduleGroups(data.matches);
    expect(groups[0]).toMatchObject({ time: '09:00', collapsed: true });
    expect(groups.find((group) => group.time === '10:00')?.collapsed).toBe(false);
    const match = { ...pending, scheduledAt: '2026-11-12T02:00:00Z' };
    expect(scheduleGroups([data.matches.find((entry) => entry.boardStatus === 'lv')!, match])).toHaveLength(1);
  });
  it('filters before grouping, recounting finished matches and removing other divisions', () => {
    const groups = scheduleGroups(data.matches, 'division-1');
    expect(groups.every((group) => group.matches.every((match) => match.divisionId === 'division-1'))).toBe(true);
    expect(groups.filter((group) => group.collapsed).map((group) => [group.time, group.matches.length])).toEqual([['09:00', 4], ['09:30', 3]]);
    expect(groups.some((group) => group.time === '10:20')).toBe(false);
    expect(scheduleGroups(data.matches, 'missing')).toEqual([]);
    expect(groups.find((group) => group.time === '10:50')?.matches.map((match) => match.matchNo)).toEqual([25, 26, 27, 28, 29]);
  });
  it('keeps production courts enabled and preserves preview disabled state', () => {
    expect(buildBoardData(snapshot(), [], fixtureNow).courts).toEqual([{ courtNo: 3, disabled: false }]);
    const disabled = { ...data, courts: data.courts.map((court) => ({ ...court, disabled: court.courtNo === 11 })) };
    expect(boardCourts(disabled, '2026-11-12')[10]).toMatchObject({ courtNo: 11, disabled: true, match: null });
  });
  it('defaults to Taipei today, otherwise the nearest day (ties choose earlier)', () => {
    expect(taipeiDay('2026-11-11T17:00:00Z')).toBe('2026-11-12');
    expect(defaultBoardDay(['2026-11-13', '2026-11-12'], fixtureNow)).toBe('2026-11-12');
    expect(defaultBoardDay(['2026-11-14', '2026-11-10'], fixtureNow)).toBe('2026-11-10');
    expect(defaultBoardDay([], fixtureNow)).toBe('2026-11-12');
    expect(elapsedMinutes('2026-11-12T10:08:00+08:00', fixtureNow)).toBe(34);
  });
  it('offers moves only to allocated, physically empty courts across all days', () => {
    const match = { ...data.matches.find((entry) => entry.boardStatus === 'lv')!, allowedCourts: [1, 2, 3, 4, 6] };
    expect(moveCourtOptions(data, match)).toEqual([4, 6]);
  });
});

describe('score pads and match numbers', () => {
  it('does not preselect 0:0 for a playing match', () => {
    expect(initialPadScores({ boardStatus: 'lv', scoreA: 0, scoreB: 0 })).toEqual({ a: null, b: null });
    expect(initialPadScores({ boardStatus: 'wt', scoreA: null, scoreB: null })).toEqual({ a: null, b: null });
  });
  it('preselects the stored score when correcting', () => {
    expect(initialPadScores({ boardStatus: 'dn', scoreA: 13, scoreB: 7 })).toEqual({ a: 13, b: 7 });
  });
  it('shortens the match number', () => {
    expect(shortMatchNo({ matchNo: 10, matchNoLabel: '場次 10' })).toBe('#10');
    expect(shortMatchNo({ matchNo: null, matchNoLabel: '場次 —' })).toBe('場次 —');
  });
});

describe('team search and next fixture', () => {
  it('selects the earliest remaining fixture rather than a completed result or array order', () => {
    const later = { ...pending, id: 'later', scheduledAt: '2026-11-12T03:00:00Z' };
    const early = { ...pending, id: 'early', scheduledAt: '2026-11-12T02:50:00Z' };
    const completed = { ...early, boardStatus: 'dn' as const };
    expect(nextTeamMatch([later, completed, early], pending.teamAId!)?.id).toBe('early');
    expect(nextTeamMatch([later, early], pending.teamBId!)?.id).toBe('early');
  });
  it('uses a delayed unplayed fixture, with unscheduled last and no next match when finished', () => {
    const unscheduled = { ...pending, id: 'unscheduled', scheduledAt: null };
    expect(nextTeamMatch([unscheduled, pending], pending.teamAId!)).toBe(pending);
    expect(nextTeamMatch([unscheduled], pending.teamAId!)).toBe(unscheduled);
    expect(nextTeamMatch([{ ...pending, boardStatus: 'dn' }], pending.teamAId!)).toBeNull();
    expect(nextTeamMatch([pending], 'unknown')).toBeNull();
  });
  it('deduplicates by team ID, prefers its current court, and retains a separate next fixture', () => {
    const current = { ...pending, id: 'current', boardStatus: 'lv' as const, court: 5 };
    const sameName = { ...pending, id: 'other', teamAId: 'another-team' };
    const found = findTeams([pending, sameName, current], pending.teamA);
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({ id: pending.teamAId, current, next: pending });
    expect(findTeams([{ ...pending, teamAId: null }], pending.teamA)).toEqual([]);
    expect(findTeams([pending], '  ')).toEqual([]);
  });
  it('uses only the selected day and keeps planned court distinct from current court', () => {
    const matches = matchesOnDay(data, '2026-11-13');
    expect(nextTeamMatch(matches, pending.teamAId!)).toBeNull();
    const found = findTeams([pending], pending.teamA)[0];
    expect(found.current).toBeNull();
    expect(found.next?.court).toBe(pending.court);
  });
});

 it('propagates server disables to rows, call tiles, move choices and strip input', () => {
    const result = buildBoardData(snapshot(), [], fixtureNow, new Set([3]));
    expect(result.courts[0].disabled).toBe(true);
    expect(boardCourts(result, '2026-11-12')[0].disabled).toBe(true);
    expect(courtTiles(result, emptyCallMode)[0]).toMatchObject({ disabled: true, pickable: false });
    expect(moveCourtOptions(result, { ...result.matches[0], court: 1 })).not.toContain(3);
    const state = callModeReducer(emptyCallMode, { type: 'enter', source: 'match', matchId: result.matches[0].id, day: '2026-11-12' }, result);
    expect(state.entries[0].courtNo).toBeNull();
  });
