import { fixtureCourts } from '@/lib/divisions/fixtures';
import { generateSingleElimination, generateSwissRound1, NEW_SWISS_TIEBREAK_RULE } from '@/lib/engine';
import { defaultStageConfig } from '@/lib/stages/config';
import { eventTimestamp } from '@/lib/stages/mapping';
import { isPlaceholderTeamId, placeholderEntrants, type MatchRecord, type StageRecord } from '@/lib/stages/types';
import { starfieldFixture } from '../_fixtures/sample-event';

export function schedulePrintFixture() {
  const { tournament, schedule, teams, stages, matches } = starfieldFixture();
  const [preliminary, final] = stages;
  stages[0] = { ...preliminary, name: '預賽' };

  // The elimination stage is scheduled before its qualifiers take their seats.
  for (const match of matches) {
    if (match.stageId === final.id && match.courtNo !== null) {
      match.teamAId = null;
      match.teamBId = null;
    }
  }

  let matchNo = Math.max(...matches.map(match => match.matchNo ?? 0));
  const date = schedule.days[1].date;
  const addDraw = (stage: StageRecord, draw: ReturnType<typeof generateSingleElimination>, minute: number) => {
    stages.push(stage);
    draw.matches.forEach((game, index) => {
      matches.push({
        id: `${stage.id}:${game.key}`, stageId: stage.id, matchKey: game.key, roundNo: game.round,
        matchNo: ++matchNo, groupNo: game.group ?? null, courtNo: index + 1,
        scheduledAt: eventTimestamp(date, minute + 30 * (game.round - 1)),
        teamAId: game.a.kind === 'team' && !isPlaceholderTeamId(game.a.teamId) ? game.a.teamId : null,
        teamBId: game.b.kind === 'team' && !isPlaceholderTeamId(game.b.teamId) ? game.b.teamId : null,
        scoreA: null, scoreB: null, conditional: game.conditional ?? false, exactTime: true, status: 'pending',
      } satisfies MatchRecord);
    });
  };

  for (const [index, pairingRule] of (['crossover-v1', 'draw-v1'] as const).entries()) {
    const divisionId = pairingRule;
    schedule.divisions.push({
      id: divisionId, name: index === 0 ? '女子組' : '青少年組', divisionOrder: index + 4,
      courtNos: [1, 2, 3], dayIndexes: [1], dayWindows: [],
    });
    stages.push({
      id: `${divisionId}-groups`, divisionId, stageOrder: 1, name: '分組預賽',
      format: 'round_robin', status: 'active',
      config: { ...defaultStageConfig('round_robin'), tiebreakRule: 'h2h-ratio-v1', groupCount: 2, advanceCount: 4 },
    });
    const stage: StageRecord = {
      id: `${divisionId}-final`, divisionId, stageOrder: 2, name: '決賽',
      format: 'single_elim', status: 'active',
      config: { ...defaultStageConfig('single_elim'), pairingRule },
    };
    addDraw(stage, generateSingleElimination(placeholderEntrants(4), stage.config), 720 + index * 60);
  }

  const oversizedStage: StageRecord = {
    id: 'oversized-slot', divisionId: 'oversized', stageOrder: 1, name: '瑞士制', format: 'swiss',
    status: 'active', config: { ...defaultStageConfig('swiss'), tiebreakRule: NEW_SWISS_TIEBREAK_RULE, roundCount: 1 },
  };
  const oversizedTeams = Array.from({ length: 60 }, (_, index) => ({
    id: `guest-${index + 1}`, name: `交流${index + 1}隊`, org: null, seed: index + 1,
  }));
  schedule.courts = fixtureCourts(30);
  schedule.divisions.push({
    id: oversizedStage.divisionId, name: '交流組', divisionOrder: 6,
    courtNos: schedule.courts.map(court => court.courtNo), dayIndexes: [1], dayWindows: [],
  });
  addDraw(oversizedStage, generateSwissRound1(oversizedTeams, oversizedStage.config), 870);

  return { tournament, schedule, stages, matches, oversizedStageId: oversizedStage.id,
    teamNames: new Map([...teams, ...oversizedTeams].map(team => [team.id, team.name])) };
}
