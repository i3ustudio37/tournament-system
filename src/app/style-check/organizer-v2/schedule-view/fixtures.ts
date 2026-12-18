import { organizerFixture } from '@/lib/board/ops-fixture';
import { buildOpsView } from '@/lib/board/ops-model';
import { fixtureCourts } from '@/lib/divisions/fixtures';
import { generateGroupDoubleElimination, generateRoundRobin, generateSingleElimination } from '@/lib/engine';
import { fixtureBracketBoard } from '@/lib/public/contract-fixture-bracket';
import { fixtureSwissBoard } from '@/lib/public/contract-fixture-swiss';
import { eventTimestamp } from '@/lib/stages/mapping';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';
import { specimen, specimenDays } from '../schedule-step/fixtures';

export const states = [
  ['table', '483 全部組別表格'], ['table-division', '511 單組表格'],
  ['list', '503 全部組別列表'], ['list-division', '504 單組衝突列表'],
  ['bracket', '491 單敗'], ['bracket-arrows', '491 對戰圖換輪'], ['bracket-groups', '501 分組雙敗'], ['bracket-rr', '502 分組循環'],
  ['bracket-rr-popover', '502 循環賽泡泡'], ['collapsed', '505 手動收起'],
  ['narrow', '492 窄版表格'], ['all', '453 全部組別摘要'], ['partial', '506 部分已產生'],
  ['all-original', '453 S10 摘要'], ['partial-original', '506 S10 摘要'], ['swiss', '瑞士制'],
] as const;

export function sampleQuery(state: string, query: { view?: string; d?: string; stage?: string; day?: string }) {
  const isSummary = state.startsWith('all') || state.startsWith('partial');
  const isChart = state.startsWith('bracket') || state === 'swiss';
  return {
    view: query.view ?? (isSummary ? undefined : isChart ? 'bracket' : state.startsWith('list') ? 'list' : 'table'),
    d: query.d ?? (state.startsWith('bracket-rr') ? '3' : state.endsWith('division') || isChart ? '1' : undefined),
    stage: query.stage ?? (state === 'bracket' || state === 'bracket-arrows' ? '2' : undefined),
    day: query.day,
  };
}

type StagePlan = {
  id: string; divisionId: string; name: string; stageOrder: number;
  format: StageRecord['format']; size: number; groups?: number;
};

const plans: StagePlan[] = [
  { id: '1-1', divisionId: '1', name: '預賽', stageOrder: 1, format: 'group_double_elim', size: 32, groups: 8 },
  { id: '1-2', divisionId: '1', name: '決賽', stageOrder: 2, format: 'single_elim', size: 16 },
  { id: '2-1', divisionId: '2', name: '預賽', stageOrder: 1, format: 'group_double_elim', size: 32, groups: 8 },
  { id: '2-2', divisionId: '2', name: '決賽', stageOrder: 2, format: 'single_elim', size: 16 },
  { id: '3-1', divisionId: '3', name: '循環賽', stageOrder: 1, format: 'round_robin', size: 12, groups: 4 },
  { id: '3-2', divisionId: '3', name: '決賽', stageOrder: 2, format: 'single_elim', size: 4 },
];
const prefixes: Record<string, string> = { '1': '公開', '2': '全齡', '3': 'U13-' };

export function sampleData(state: string) {
  const summary = state.startsWith('partial') ? 'partial' : state.startsWith('all') ? 'all' : 'one';
  const { snapshot: rail, overview } = specimen(summary);
  rail.tournamentId = 'schedule-view';
  if (state === 'swiss') {
    const { snapshot, ops } = organizerFixture(fixtureSwissBoard());
    return { rail, overview, snapshot, ops: buildOpsView(snapshot, ops) };
  }

  const { snapshot, ops } = organizerFixture(fixtureBracketBoard());
  snapshot.tournament.name = '2026 星芽盃';
  snapshot.schedule = {
    days: specimenDays,
    courts: fixtureCourts(8),
    divisions: overview.divisions.map(division => ({
      id: division.id, name: division.name, divisionOrder: division.divisionOrder,
      courtNos: [1, 2, 3, 4, 5, 6, 7, 8], dayIndexes: [0, 1], dayWindows: [],
    })),
  };
  snapshot.teams = plans.filter(plan => plan.stageOrder === 1).flatMap(({ divisionId, size }) =>
    Array.from({ length: size }, (_, index) => ({
      id: `${divisionId}-team-${index + 1}`, divisionId,
      name: `${prefixes[divisionId]}${String(index + 1).padStart(2, '0')}`,
      org: null, seed: index + 1, teamNo: index + 1, ...EMPTY_TEAM_STAFF,
    })));
  snapshot.stages = plans.map(({ id, divisionId, name, stageOrder, format, groups }): StageRecord => ({
    id, divisionId, name, stageOrder, format, status: 'draft',
    config: {
      format, groupCount: groups, groupMethod: 'seed', pointsToWin: 13, sameUnit: 'allow',
      placementScope: format === 'single_elim' ? 4 : undefined, advanceCount: null,
      time: { mode: 'timed', minutes: 25, bufferMinutes: 5 },
    },
  }));
  ops.entries = [];
  let matchNo = 0;
  const bookedCourts = [new Map<number, number[]>(), new Map<number, number[]>()];
  const bookedTeams = [new Map<string, number[]>(), new Map<string, number[]>()];
  function allocate(day: number, teamIds: string[], start: number) {
    const courts = bookedCourts[day], teams = bookedTeams[day];
    for (let at = start; ; at += 30) {
      if (at >= 720 && at < 780) continue;
      const isFree = (times: number[]) => times.every(time => Math.abs(time - at) >= 30);
      if (teamIds.some(id => !isFree(teams.get(id) ?? []))) continue;
      const courtNo = snapshot.schedule.courts.find(court => isFree(courts.get(court.courtNo) ?? []))?.courtNo;
      if (courtNo === undefined) continue;
      courts.set(courtNo, [...(courts.get(courtNo) ?? []), at]);
      teamIds.forEach(id => teams.set(id, [...(teams.get(id) ?? []), at]));
      return { at, courtNo };
    }
  }
  snapshot.matches = snapshot.stages.flatMap((stage, index) => {
    const teams = snapshot.teams.filter(team => team.divisionId === stage.divisionId).slice(0, plans[index].size);
    const generate = stage.format === 'group_double_elim' ? generateGroupDoubleElimination
      : stage.format === 'round_robin' ? generateRoundRobin : generateSingleElimination;
    const bracket = generate(teams, stage.config);
    if (stage.stageOrder === 2) ops.entries.push(...teams.map((team, i) => ({
      stageId: stage.id, teamId: team.id, groupNo: null, seedInStage: i + 1,
    })));
    return bracket.matches.map((draw, i): MatchRecord & { endScores: null } => {
      const teamAId = draw.a.kind === 'team' ? draw.a.teamId : null;
      const teamBId = draw.b.kind === 'team' ? draw.b.teamId : null;
      const day = stage.stageOrder - 1;
      const { at, courtNo } = allocate(day, [teamAId, teamBId].filter((id): id is string => id !== null),
        480 + ((draw.round - 1) * 30));
      const playing = stage.id === '1-1' && i === 7;
      const done = stage.id === '1-1' && i === 0;
      return {
        id: `${stage.id}:${draw.key}`, stageId: stage.id, matchKey: draw.key, groupNo: draw.group ?? null, roundNo: draw.round,
        teamAId, teamBId,
        scoreA: done ? 13 : playing ? 7 : null, scoreB: done ? 5 : playing ? 4 : null,
        courtNo, matchNo: ++matchNo, conditional: false, exactTime: true, endScores: null,
        scheduledAt: eventTimestamp(specimenDays[stage.stageOrder - 1].date, at),
        status: done ? 'done' : playing ? 'playing' : 'pending',
      };
    });
  });
  if (state === 'list-division') {
    const first = snapshot.matches.find(match => match.stageId === '1-1' && match.matchNo === 10);
    const second = snapshot.matches.find(match => match.stageId === '1-1' && match.matchNo === 18);
    if (first && second) {
      second.scheduledAt = first.scheduledAt;
      second.courtNo = first.courtNo;
    }
  }
  return { rail, overview, snapshot, ops: state.startsWith('bracket') ? buildOpsView(snapshot, ops) : undefined };
}
