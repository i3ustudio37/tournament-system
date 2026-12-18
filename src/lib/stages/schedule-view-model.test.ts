import { describe, expect, it } from 'vitest';
import { organizerFixture } from '@/lib/board/ops-fixture';
import { buildOpsView } from '@/lib/board/ops-model';
import { fixtureSchedule, fixtureDivisionWith } from '@/lib/divisions/fixtures';
import { fixtureBracketBoard } from '@/lib/public/contract-fixture-bracket';
import { fixtureSwissBoard } from '@/lib/public/contract-fixture-swiss';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { defaultStageConfig } from './config';
import {
  buildScheduleInspection, parseScheduleView, roundRobinMatchDetail, scheduleCard, scheduleMatchLabel,
} from './schedule-view-model';
import type { MatchRecord, StageRecord } from './types';

const resources = fixtureSchedule({
  courtCount: 3, dayStartMinute: 480,
  breaks: [{ startMinute: 720, durationMinutes: 60, label: '午休' }],
  extraDays: [{ date: '2026-08-17', dayOrder: 2, startMinute: 480, endMinute: 1020, breaks: [] }],
});
resources.divisions[0].name = '公開組';
resources.divisions.push(fixtureDivisionWith(resources.days, {
  id: 'div-2', name: '全齡組', divisionOrder: 2, courtNos: [1, 2, 3],
}));
const stages: StageRecord[] = [
  { id: 'final', divisionId: 'div-1', stageOrder: 2, name: '決賽', format: 'single_elim', status: 'draft', config: defaultStageConfig('single_elim') },
  { id: 'other', divisionId: 'div-2', stageOrder: 1, name: '另一組預賽', format: 'round_robin', status: 'draft', config: defaultStageConfig('round_robin') },
  { id: 'early', divisionId: 'div-1', stageOrder: 1, name: '預賽', format: 'round_robin', status: 'draft', config: defaultStageConfig('round_robin') },
];
const teamNames = new Map([['a', '公開01'], ['b', '公開02'], ['c', '全齡01'], ['d', '全齡02']]);
const select = (query: Parameters<typeof parseScheduleView>[0]) => parseScheduleView(query, resources.divisions, resources.days, stages);
function fixtureMatch(matchNo: number, overrides: Partial<MatchRecord> = {}): MatchRecord {
  return {
    id: String(matchNo), matchNo, stageId: 'early', groupNo: 1, matchKey: `rr:g1:r1:m${matchNo}`, roundNo: 1,
    teamAId: 'a', teamBId: 'b', scoreA: null, scoreB: null, courtNo: 1,
    scheduledAt: '2026-08-15T08:00:00+08:00', exactTime: true, conditional: false,
    status: 'pending', ...overrides,
  };
}
const matches = [
  fixtureMatch(1), fixtureMatch(2, { stageId: 'other', teamAId: 'c', teamBId: 'd', courtNo: 2 }),
  fixtureMatch(3, { scheduledAt: '2026-08-17T08:00:00+08:00' }),
  fixtureMatch(4, { teamBId: null, courtNo: null, matchNo: null, scheduledAt: null }),
  fixtureMatch(5, { stageId: 'other', teamAId: 'c', teamBId: 'd', courtNo: 2, scheduledAt: '2026-08-15T09:30:00+08:00' }),
  fixtureMatch(6, { courtNo: null, scheduledAt: '2026-08-15T10:30:00+08:00' }),
];
const inspect = (query: Parameters<typeof select>[0], given = matches) => buildScheduleInspection(
  { stages, matches: given, teamNames, resources }, select(query).selection,
);

describe('schedule inspection URL', () => {
  it('keeps list and table valid across divisions and only allows a division to open bracket', () => {
    expect(select({ view: 'list', day: '2', d: '2' })).toMatchObject({
      view: 'list', divisionId: 'div-2', selection: { divisionOrder: 2, dayOrder: 1 },
    });
    expect(select({ view: 'table', day: '2' }).selection).toEqual({ dayIndex: 1, dayOrder: 2, divisionOrder: null });
    expect(select({ view: 'bracket' }).view).toBe('summary');
  });

  it('uses safe URL fallbacks for invalid selectors', () => {
    expect(select({ view: 'timeline' }).view).toBe('summary');
    expect(select({ view: ['table', 'list'], d: 'not-an-order' })).toMatchObject({ view: 'summary', divisionId: null });
    expect(select({ view: 'table', day: '02', d: '99999' })).toMatchObject({
      view: 'table', divisionId: null, selection: { dayIndex: 0 },
    });
    expect(select({ view: 'table', day: ['2'] }).selection.dayOrder).toBe(1);
  });

  it('selects stages within the division in order and defaults to the first', () => {
    expect(select({ view: 'bracket', d: '1' }).stageOptions.map(stage => stage.id)).toEqual(['early', 'final']);
    expect(select({ view: 'bracket', d: '1', stage: '2' }).stage?.id).toBe('final');
    expect(select({ view: 'bracket', d: '2', stage: '2' }).stage?.id).toBe('other');
    expect(select({ view: 'bracket', d: '1', stage: ['2'] }).stage?.id).toBe('early');
  });
});

describe('schedule inspection rows', () => {
  it('positions simultaneous matches by court and separates days even with a gap in dates', () => {
    const data = inspect({ view: 'table' });
    expect(data.tableByDay.map(day => day.slots.map(slot => slot.cells.map(cell => cell.map(row => row.id))))).toEqual([
      [[['1'], ['2'], []], [[], ['5'], []]], [[['3'], [], []]],
    ]);
    expect(data.byes.map(row => row.id)).toEqual(['4']);
    expect(data.tableByDay[0].unplaced.map(row => row.id)).toEqual(['6']);
  });

  it('leaves cells used by another division blank and lists only the selected division byes', () => {
    const data = inspect({ view: 'table', d: '1' });
    expect(data.tableByDay[0].slots.map(slot => [slot.clock, slot.cells.map(cell => cell.map(row => row.id))])).toEqual([
      ['08:00', [['1'], [], []]], ['09:30', [[], [], []]],
    ]);
    expect(inspect({ view: 'table', d: '2' }).byes).toEqual([]);
  });

  it('builds four card lines and filters scores and status for pending matches', () => {
    const data = inspect({ view: 'table' }, [fixtureMatch(1, { scoreA: 7, scoreB: 4 })]);
    const card = data.tableByDay[0].slots[0].cells[0][0];
    expect(scheduleCard(card, true)).toMatchObject({
      title: '#1 公開組', round: '預賽 A 組 第 1 輪', teamA: '公開01', teamB: '公開02',
      state: null, scoreA: null, scoreB: null, conflicted: false,
    });
    expect(scheduleCard(card, false).title).toBe('#1');
    const active = { ...card, scoreEntry: { ...card.scoreEntry, status: 'playing' as const } };
    expect(scheduleCard(active, false)).toMatchObject({ state: '進行中', scoreA: 7, scoreB: 4 });
    expect(scheduleCard({ ...active, scoreEntry: { ...active.scoreEntry, status: 'done' } }, false).state).toBe('已完賽');
  });

  it('uses knockout round size, rather than match ordinal, for the card title', () => {
    const rounds = [1, 2, 3, 4].map(roundNo => fixtureMatch(roundNo, {
      stageId: 'final', matchKey: `se:r${roundNo}:m1`, roundNo, groupNo: null,
    }));
    const cards = inspect({ view: 'table' }, rounds).tableByDay[0].slots[0].cells[0].map(view => scheduleCard(view, true));
    expect(cards.map(card => card.round)).toEqual(['決賽 · 16 強', '決賽 · 8 強', '決賽 · 4 強', '決賽 · 決賽']);
  });

  it('formats winner and loser sources for both schedule layouts without changing print labels', () => {
    const { snapshot } = organizerFixture(fixtureBracketBoard());
    const { stages, matches, schedule, teams } = snapshot;
    const data = buildScheduleInspection({ stages, matches, resources: schedule,
      teamNames: new Map(teams.map(team => [team.id, team.name])) }, { divisionOrder: null, dayOrder: 1, dayIndex: 0 });
    for (const rows of [data.tableByDay[0].slots.flatMap(slot => slot.cells.flat()),
      data.list.flatMap(day => day.groups.flatMap(group => group.kind === 'matches' ? group.matches : []))]) {
      const row = (id: string) => rows.find(match => match.id === id)!;
      const bronze = row('m-stage-se-pl:p3-4');
      expect(scheduleCard(bronze, true)).toMatchObject({ round: '單敗淘汰 · 季軍賽', teamA: '#1敗隊' });
      expect(bronze.printSources?.a).toBe('#1敗隊');
      expect(scheduleCard(row('m-stage-se-se:r2:m1'), true)).toMatchObject({ round: '單敗淘汰 · 決賽', teamA: '#1勝隊' });
      expect(scheduleCard(row('m-stage-de-de:wb:r2:m1'), true).round).toBe('雙敗淘汰 · 勝部 · 第 2 輪');
      expect(scheduleCard(row('m-stage-de-de:lb:r1:m1'), true)).toMatchObject({ round: '雙敗淘汰 · 敗部 · 第 1 輪', teamA: '#5敗隊' });
      expect(scheduleCard(row('m-stage-de-de:gf:1'), true).round).toBe('雙敗淘汰 · 冠軍賽');
    }
  });

  it('preserves rank sources and keeps a later unpaired Swiss round pending', () => {
    const { snapshot } = organizerFixture(fixtureBoard());
    const { stages, matches, schedule, teams } = snapshot;
    const data = buildScheduleInspection({ stages, matches, resources: schedule,
      teamNames: new Map(teams.map(team => [team.id, team.name])) }, { divisionOrder: null, dayOrder: 1, dayIndex: 0 });
    const qualifier = data.tableByDay[0].slots.flatMap(slot => slot.cells.flat()).find(match => match.stageId === 'stage-ko')!;
    expect(scheduleCard(qualifier, true)).toMatchObject({ teamA: '「預賽」第 1 名', teamB: '「預賽」第 2 名' });

    const grouped = [
      { ...stages[0], config: { ...stages[0].config, groupCount: 2 } },
      { ...stages[1], config: { ...stages[1].config, pairingRule: 'draw-v1' as const } },
    ];
    const pendingDraw = buildScheduleInspection({ stages: grouped, matches, resources: schedule, teamNames },
      { divisionOrder: null, dayOrder: 1, dayIndex: 0 });
    const drawCard = pendingDraw.tableByDay[0].slots.flatMap(slot => slot.cells.flat()).find(match => match.stageId === 'stage-ko')!;
    expect(scheduleCard(drawCard, true)).toMatchObject({ teamA: '籤位 1', teamB: '籤位 2' });

    const swissStage: StageRecord = { ...stages[0], format: 'swiss', config: defaultStageConfig('swiss') };
    const reserved = fixtureMatch(32, { stageId: swissStage.id, matchKey: 'swiss:r2:m1', roundNo: 2,
      scheduledAt: `${schedule.days[0].date}T09:00:00+08:00`, teamAId: null, teamBId: null });
    const swiss = buildScheduleInspection({ stages: [swissStage], matches: [reserved], resources: schedule, teamNames },
      { divisionOrder: null, dayOrder: 1, dayIndex: 0 });
    const swissCard = swiss.tableByDay[0].slots.flatMap(slot => slot.cells.flat())[0];
    expect(swissCard.reserved).toBe(true);
    expect(scheduleCard(swissCard, true)).toMatchObject({ teamA: '待定', teamB: '待定' });
  });

  it('groups chronological matches and lunch beneath separate sticky date headings', () => {
    const data = inspect({ view: 'list', d: '1' }, [...matches,
      fixtureMatch(8, { scheduledAt: '2026-08-15T13:00:00+08:00' })]);
    expect(data.list.map(day => [day.label, day.groups.map(group => group.clock)])).toEqual([
      ['8/15（六）', ['08:00', '10:30', '12:00–13:00', '13:00']], ['8/17（一）', ['08:00']],
    ]);
    expect(data.list[0].groups[2]).toMatchObject({ kind: 'break', label: '午休' });
  });

  it('marks conflicts involving matches of another division and keeps both cards in an overlapping court cell', () => {
    const conflict = fixtureMatch(7, { stageId: 'other', teamAId: 'c', teamBId: 'd' });
    const all = inspect({ view: 'table' }, [matches[0], conflict]);
    expect(all.conflicts.map(entry => entry.kind)).toEqual(['court_double_booked']);
    const cell = all.tableByDay[0].slots[0].cells[0];
    expect(cell.map(row => [row.id, row.conflicted])).toEqual([['1', true], ['7', true]]);
    const selected = inspect({ view: 'list', d: '1' }, [matches[0], conflict]);
    expect(selected.conflicts).toHaveLength(1);
    expect(selected.list[0].groups[0]).toMatchObject({ matches: [{ id: '1', conflicted: true }] });
  });

  it('projects hidden court occupancy until the scheduled end, excluding adjacent matches', () => {
    const data = inspect({ view: 'table', d: '1' }, [
      fixtureMatch(1, { scheduledAt: '2026-08-15T09:00:00+08:00' }),
      fixtureMatch(2, { stageId: 'other', teamAId: 'c', teamBId: 'd', courtNo: 2,
        scheduledAt: '2026-08-15T08:50:00+08:00', status: 'playing' }),
      fixtureMatch(3, { scheduledAt: '2026-08-15T08:50:00+08:00' }),
      fixtureMatch(4, { scheduledAt: '2026-08-15T09:35:00+08:00' }),
    ]);
    expect(data.tableByDay[0].slots.map(slot => [slot.clock, slot.occupiedCourts])).toEqual([
      ['08:50', [1, 2]], ['09:00', [1, 2]], ['09:35', [1]],
    ]);
    expect(data.list[0].groups.find(group => group.clock === '09:00')).toMatchObject({ occupiedCourts: [1, 2] });
  });

  it.each(['2026-08-16', '2026-08-17'])('prints timed rows only on their Taipei date (%s)', date => {
    const schedule = { ...resources, days: [resources.days[0], { ...resources.days[1], date }] };
    const data = buildScheduleInspection({
      stages, resources: schedule, teamNames, matches: [
        fixtureMatch(10, { scheduledAt: `${date}T09:30:00+08:00`, courtNo: null }),
        fixtureMatch(11, { scheduledAt: '2026-08-18T09:00:00+08:00', courtNo: null }),
        fixtureMatch(12, { scheduledAt: '2026-08-18T10:00:00+08:00' }),
      ],
    }, select({ view: 'list' }).selection);
    expect(data.tableByDay.map(day => day.printRows.map(row => row.id))).toEqual([[], ['10']]);
    expect(data.unplaced.map(row => row.id)).toEqual(['11', '12']);
    expect(data.conflicts).toContainEqual(expect.objectContaining({ kind: 'outside_playing_hours' }));
  });

  it('prints byes once using round and pool evidence or the sole assigned day', () => {
    const bye = { teamBId: null, scheduledAt: null, courtNo: null, matchNo: null };
    const day2 = '2026-08-17T09:00:00+08:00';
    const data = buildScheduleInspection({
      stages, teamNames, resources: { ...resources, divisions: [
        resources.divisions[0], { ...resources.divisions[1], dayIndexes: [1] },
      ] },
      matches: [
        fixtureMatch(1, { scheduledAt: day2 }),
        fixtureMatch(2, { groupNo: 2 }),
        fixtureMatch(3, bye),
        fixtureMatch(4, { ...bye, stageId: 'other' }),
        fixtureMatch(5, { roundNo: 2 }),
        fixtureMatch(6, { roundNo: 2, scheduledAt: day2 }),
        fixtureMatch(7, { ...bye, roundNo: 2 }),
        fixtureMatch(8, { ...bye, roundNo: 3 }),
      ],
    }, select({ view: 'list' }).selection);
    expect(data.tableByDay.map(day => day.printRows.filter(row => row.walkover).map(row => row.id))).toEqual([[], ['3', '4']]);
    expect(data.undatedPrintByes.map(row => row.id)).toEqual(['7', '8']);
  });

  it('D3 keeps a bye undated when its same-pool game has a date outside the event', () => {
    const data = buildScheduleInspection({
      stages, teamNames, resources: { ...resources, divisions: [
        resources.divisions[0], { ...resources.divisions[1], dayIndexes: [1] },
      ] },
      matches: [
        fixtureMatch(1, { stageId: 'other', scheduledAt: '2026-08-16T09:00:00+08:00' }),
        fixtureMatch(2, { stageId: 'other', teamBId: null, courtNo: null, matchNo: null, scheduledAt: null }),
      ],
    }, select({ view: 'list' }).selection);
    expect(data.unplaced.map(row => row.id)).toEqual(['1']);
    expect(data.tableByDay.map(day => day.printRows.filter(row => row.walkover).map(row => row.id))).toEqual([[], []]);
    expect(data.undatedPrintByes.map(row => row.id)).toEqual(['2']);
  });

  it.each([
    [{}, [true, true]],
    [{ d: '1' }, [false, true]],
    [{ d: '2' }, [true, false]],
  ] as const)('labels only estimated or mixed visible rows (%j)', (scope, expected) => {
    const data = inspect({ view: 'list', ...scope }, [
      fixtureMatch(1),
      fixtureMatch(2, { stageId: 'other', courtNo: 2, exactTime: false }),
      fixtureMatch(3, { scheduledAt: '2026-08-15T09:00:00+08:00', exactTime: false }),
    ]);
    expect(data.tableByDay[0].slots.map(slot => slot.estimated)).toEqual(expected);
    expect(data.list[0].groups.flatMap(group => group.kind === 'matches' ? [group.estimated] : [])).toEqual(
      'd' in scope && scope.d === '2' ? [true] : expected,
    );
  });
});

describe('read-only bracket details', () => {
  it('formats a round-robin popover with named court, time, teams and live or final score', () => {
    const row = {
      matchNo: '場次 42', a: { teamId: 'a', name: '甲隊', hint: null, winner: false },
      b: { teamId: 'b', name: '乙隊', hint: null, winner: false },
      courtName: '中央球場', time: '約 10:30', badge: 'playing' as const, score: '7 : 4',
    };
    expect(roundRobinMatchDetail(row)).toEqual({
      title: '#42', court: '中央球場', time: '約 10:30', teamA: '甲隊', teamB: '乙隊', score: '7 : 4',
    });
    expect(roundRobinMatchDetail({ ...row, badge: 'done' }).score).toBe('7 : 4');
    expect(roundRobinMatchDetail({ ...row, badge: 'pending', time: '時間待定' })).toMatchObject({
      score: null, time: '尚未排定時間',
    });
    expect(roundRobinMatchDetail({ ...row, matchNo: null, badge: 'bye' })).toMatchObject({
      title: '輪空', court: '不佔用場地', time: '不佔用時間', score: null,
    });
    expect(scheduleMatchLabel(8)).toBe('#8');
  });

  it('keeps match numbers and teams for unpublished knockout, grouped double elimination and round robin', () => {
    for (const board of [fixtureBracketBoard(), fixtureBoard()]) {
      const { snapshot, ops } = organizerFixture(board);
      expect(snapshot.tournament.isPublic).toBe(false);
      const result = buildOpsView(snapshot, ops);
      const charts = result.charts ?? [];
      expect(charts.length).toBeGreaterThan(0);
      for (const chart of charts.filter(chart => chart.key !== 'stage-ko')) {
        const rows = chart.kind === 'elimination' ? chart.sections.flatMap(section =>
          section.rounds.flatMap(round => round.matches.map(match => match.row)))
          : chart.kind === 'round_robin' ? chart.groups.flatMap(group => group.cells.flat().flatMap(cell => cell ? [cell.row] : [])) : [];
        expect(rows.some(row => row.a.teamId !== null)).toBe(true);
        expect(rows.some(row => scheduleMatchLabel(row.matchNo)?.match(/^#\d+$/))).toBe(true);
      }
      if (charts.some(chart => chart.key === 'stage-se')) {
        expect(result.bronzeIds?.['stage-se']).toBe('m-stage-se-pl:p3-4');
      }
    }
  });

  it('keeps the Swiss standings available to the unpublished chart', () => {
    const { snapshot, ops } = organizerFixture(fixtureSwissBoard());
    const result = buildOpsView(snapshot, ops);
    expect(result.charts?.some(chart => chart.kind === 'swiss')).toBe(true);
    expect(result.standings['stage-sw1'].tables[0].rows).toHaveLength(5);
  });
});
