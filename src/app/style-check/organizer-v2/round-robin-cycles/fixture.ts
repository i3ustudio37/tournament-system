import { organizerFixture } from '@/lib/board/ops-fixture';
import { generateRoundRobin } from '@/lib/engine';
import { cycleOfRound, cycleRounds } from '@/lib/engine/round-robin-cycles';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { defaultStageConfig } from '@/lib/stages/config';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

export const cyclePhases = ['idle', 'first-live', 'first-done', 'second-live', 'all-done'] as const;
type Phase = typeof cyclePhases[number];

export function roundRobinCycleFixture(teamCount: number, cycleCount: number, phase: Phase, groupCount = 1) {
  const base = fixtureBoard();
  const [division] = base.schedule.divisions;
  const stage: StageRecord = {
    id: 'stage-rr',
    divisionId: division.id,
    stageOrder: 1,
    name: '循環賽',
    format: 'round_robin',
    status: phase === 'idle' ? 'draft' : 'active',
    config: {
      ...defaultStageConfig('round_robin'),
      tiebreakRule: 'h2h-ratio-v1',
      groupCount,
      ...(cycleCount > 1 ? { cycleCount } : {}),
      time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
    },
  };
  const teams = Array.from({ length: teamCount }, (_, index) => ({
    id: `specimen-team-${index + 1}`, divisionId: division.id,
    name: `隊伍 ${index + 1}`, org: null, seed: index + 1, teamNo: index + 1, ...EMPTY_TEAM_STAFF,
  }));
  const draw = generateRoundRobin(teams, stage.config);
  const groupSizes = Array.from({ length: groupCount }, (_, index) =>
    teams.filter(team => draw.groupAssignments?.[team.id] === index + 1).length);
  const rounds = cycleRounds(cycleCount, groupSizes);
  const liveRound = phase === 'first-live' ? 1 : phase === 'second-live' ? rounds + 1 : null;
  const liveMatch = draw.matches.find(match => match.round === liveRound);
  const matches = draw.matches.map((match, index): MatchRecord => {
    const cycle = cycleOfRound(match.round, rounds);
    const done = phase === 'all-done' || (phase === 'first-done' || phase === 'second-live') && cycle === 1;
    const playing = match === liveMatch;
    return {
      id: `specimen-match-${index + 1}`, stageId: stage.id, matchKey: match.key, roundNo: match.round,
      groupNo: match.group ?? null, teamAId: match.a.kind === 'team' ? match.a.teamId : null,
      teamBId: match.b.kind === 'team' ? match.b.teamId : null,
      status: done ? 'done' : playing ? 'playing' : 'pending',
      scoreA: done ? 13 : null, scoreB: done ? cycle + 2 : null,
      matchNo: index + 1, courtNo: index % 2 + 1,
      scheduledAt: new Date(Date.parse('2026-08-01T00:00:00Z') + match.round * 40 * 60_000).toISOString(),
      exactTime: true, conditional: false,
    };
  });
  return {
    ...organizerFixture({
      ...base,
      tournament: { ...base.tournament, name: '循環賽示範' },
      teams, stages: [stage], matches, entries: [], manualRankings: [], groupConfirmations: [],
      schedule: { ...base.schedule, divisions: [{ ...division, name: '示範組' }] },
    }),
    stage, rounds,
  };
}
