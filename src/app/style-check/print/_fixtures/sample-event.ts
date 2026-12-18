import { fixtureCourts } from '@/lib/divisions/fixtures';
import type { EventSchedule } from '@/lib/divisions/types';
import {
  computeStandings, generateGroupDoubleElimination, generateRoundRobin, generateSingleElimination,
  generateSwissNextRound, generateSwissRound1, isWalkover,
  type GeneratedMatch, type MatchResult,
} from '@/lib/engine';
import { defaultStageConfig } from '@/lib/stages/config';
import { eventTimestamp } from '@/lib/stages/mapping';
import { tiebreakRuleOf } from '@/lib/stages/ranking-text';
import { isPlaceholderTeamId, placeholderEntrants, type MatchRecord, type StageRecord } from '@/lib/stages/types';
import type { TeamRecord } from '@/lib/teams/repository';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

const dates = ['2026-12-07', '2026-12-08'] as const;
const tournament = { name: '星芽盃全國石球錦標賽', venue: null };
const longName = '北海岸跨校社區全民體育嘉年華暨全國石球交流邀請錦標賽冬季大會代表隊';

const time = { mode: 'timed', minutes: 25, bufferMinutes: 5 } as const;
const swiss: StageRecord = {
  id: 'open-swiss', divisionId: 'open', stageOrder: 1, name: '瑞士制', format: 'swiss', status: 'complete',
  config: {
    ...defaultStageConfig('swiss'), time, roundCount: 3, advanceCount: 16,
    tiebreakRule: 'swiss-v1:ow.oow.pd.pf.h2h;self=zero;opp=full',
  },
};
const final: StageRecord = {
  id: 'open-final', divisionId: 'open', stageOrder: 2, name: '決賽', format: 'single_elim', status: 'active',
  config: { ...defaultStageConfig('single_elim'), time, placementScope: 4 },
};
const robin: StageRecord = {
  id: 'u13-rr', divisionId: 'u13', stageOrder: 1, name: '循環賽', format: 'round_robin', status: 'active',
  config: { ...defaultStageConfig('round_robin'), tiebreakRule: 'h2h-ratio-v1', time, groupMethod: 'seed', cycleCount: 2 },
};
const groupPlay: StageRecord = {
  id: 'all-ages-groups', divisionId: 'all-ages', stageOrder: 1, name: '小組雙敗',
  format: 'group_double_elim', status: 'active',
  config: { ...defaultStageConfig('group_double_elim'), time, groupMethod: 'seed', groupCount: 8, advanceCount: 16 },
};
const allAgesFinal: StageRecord = {
  id: 'all-ages-final', divisionId: 'all-ages', stageOrder: 2, name: '決賽', format: 'single_elim', status: 'draft',
  config: { ...defaultStageConfig('single_elim'), time, placementScope: 4, pairingRule: 'crossover-v1' },
};

function roster(divisionId: string, count: number, prefix: string): TeamRecord[] {
  return Array.from({ length: count }, (_, index) => ({
    ...EMPTY_TEAM_STAFF, id: `${divisionId}-${index + 1}`, divisionId,
    name: `${prefix}${String(index + 1).padStart(2, '0')}隊`, org: null,
    seed: index + 1, teamNo: index + 1,
  }));
}

export function starfieldFixture() {
  const courts = fixtureCourts(10);
  const schedule: EventSchedule = {
    courts,
    days: dates.map((date, index) => ({
      id: `day-${index + 1}`, date, dayOrder: index + 1,
      startMinute: 540, endMinute: 930, breaks: [],
    })),
    divisions: [
      { id: 'open', name: '公開組', divisionOrder: 1, courtNos: courts.map(court => court.courtNo), dayIndexes: [0], dayWindows: [] },
      { id: 'u13', name: 'U13', divisionOrder: 2, courtNos: [9, 10], dayIndexes: [1], dayWindows: [] },
      { id: 'all-ages', name: '全齡組', divisionOrder: 3, courtNos: courts.slice(0, 8).map(court => court.courtNo), dayIndexes: [1], dayWindows: [] },
    ],
  };
  const openTeams = roster('open', 40, '溪光');
  const u13Teams = roster('u13', 3, '岩岸');
  const allAgesTeams = roster('all-ages', 28, '月影');
  openTeams[0].name = longName;
  u13Teams[0].name = longName;
  const matches: MatchRecord[] = [];
  let matchNo = 0;

  function addMatch(
    stage: StageRecord, draw: GeneratedMatch, date: string, minute: number, courtNo: number,
    overrides: Partial<MatchRecord> = {},
  ) {
    const row: MatchRecord = {
      id: `${stage.id}:${draw.key}`, stageId: stage.id, matchKey: draw.key, roundNo: draw.round,
      groupNo: draw.group ?? null,
      teamAId: draw.a.kind === 'team' && !isPlaceholderTeamId(draw.a.teamId) ? draw.a.teamId : null,
      teamBId: draw.b.kind === 'team' && !isPlaceholderTeamId(draw.b.teamId) ? draw.b.teamId : null,
      matchNo: ++matchNo, courtNo, scheduledAt: eventTimestamp(date, minute),
      scoreA: null, scoreB: null, status: 'pending', exactTime: true, conditional: draw.conditional ?? false,
      ...overrides,
    };
    matches.push(row);
  }

  const results: MatchResult[] = [];
  let swissDraw = generateSwissRound1(openTeams, swiss.config).matches;
  for (let round = 1; round <= 3; round++) {
    swissDraw.forEach((draw, index) => {
      if (draw.a.kind !== 'team' || draw.b.kind !== 'team') throw new Error('The Swiss fixture has an even field.');
      const aWins = draw.a.teamId === openTeams[0].id || (draw.b.teamId !== openTeams[0].id && index % 3 !== 0);
      const scoreA = aWins ? 13 : 6 + round;
      const scoreB = scoreA === 13 ? 4 + index % 7 : 13;
      results.push({ key: draw.key, teamAId: draw.a.teamId, teamBId: draw.b.teamId, scoreA, scoreB });
      addMatch(swiss, draw, dates[0], 540 + 60 * (round - 1) + 30 * Math.floor(index / 10), index % 10 + 1,
        { scoreA, scoreB, status: 'done' });
    });
    if (round < 3) swissDraw = generateSwissNextRound(openTeams, swiss.config, results);
  }

  const standings = computeStandings(openTeams, results, undefined, {
    rule: tiebreakRuleOf(swiss.config), pointsToWin: swiss.config.pointsToWin,
  });
  const openById = new Map(openTeams.map(team => [team.id, team]));
  const qualifiers = standings.slice(0, 16).map(({ teamId }, index) => ({
    ...openById.get(teamId)!, seed: index + 1,
  }));
  generateSingleElimination(qualifiers, final.config).matches.forEach((draw, index) => {
    // One first-round walkover has no inferred day because another match in
    // that round still needs a start time.
    const overrides: Partial<MatchRecord> = index === 0
      ? { teamBId: null, courtNo: null, scheduledAt: null, matchNo: null }
      : index === 1 ? { scheduledAt: null } : index === 2 ? { status: 'playing' } : {};
    addMatch(final, draw, dates[0], 720 + 30 * (draw.round - 1), index % 10 + 1, overrides);
  });
  generateRoundRobin(u13Teams, robin.config).matches.forEach((draw, index) => {
    const scores: Partial<MatchRecord> = index === 5 ? { status: 'playing' } : {
      scoreA: index < 3 ? 13 : 6 + index, scoreB: index < 3 ? 5 + index : 13, status: 'done',
    };
    addMatch(robin, draw, dates[1], 540 + 30 * index, 9 + index % 2, scores);
  });

  const groupDraw = generateGroupDoubleElimination(allAgesTeams, groupPlay.config);
  let minute = 540;
  for (let round = 1; round <= groupDraw.totalRounds; round++) {
    const roundDraws = groupDraw.matches.filter(draw => draw.round === round);
    const playable = roundDraws.filter(draw => !isWalkover(draw));
    roundDraws.filter(isWalkover).forEach(draw => {
      addMatch(groupPlay, draw, dates[1], minute, 1, { courtNo: null, scheduledAt: null, matchNo: null });
    });
    playable.forEach((draw, index) => {
      const scores: Partial<MatchRecord> = round === 1
        ? index < 8 ? { scoreA: 13, scoreB: 4 + index, status: 'done' } : { status: 'playing' }
        : {};
      addMatch(groupPlay, draw, dates[1], minute + 30 * Math.floor(index / 8), index % 8 + 1, scores);
    });
    minute += 30 * Math.ceil(playable.length / 8);
  }
  generateSingleElimination(placeholderEntrants(16), allAgesFinal.config).matches.forEach((draw, index) => {
    addMatch(allAgesFinal, draw, dates[1], minute + 30 * (draw.round - 1), index % 8 + 1);
  });

  const entries = [
    ...openTeams.map(team => ({ stageId: swiss.id, teamId: team.id, groupNo: null, seedInStage: team.seed })),
    ...qualifiers.map(team => ({ stageId: final.id, teamId: team.id, groupNo: null, seedInStage: team.seed })),
    ...u13Teams.map(team => ({ stageId: robin.id, teamId: team.id, groupNo: 1, seedInStage: team.seed })),
    ...(groupDraw.placementSeeds ?? []).map(seed => ({
      stageId: groupPlay.id, teamId: seed.teamId, groupNo: seed.group ?? null, seedInStage: seed.seedInStage,
    })),
  ];
  return {
    tournament, schedule, teams: [...openTeams, ...u13Teams, ...allAgesTeams],
    stages: [swiss, final, robin, groupPlay, allAgesFinal], matches, entries,
  };
}
