import { buildBracketPrint } from '@/app/(app)/t/[id]/bracket/print/build-bracket-print';
import { roundRobinCycleFixture } from '../../organizer-v2/round-robin-cycles/fixture';
import { starfieldFixture } from '../_fixtures/sample-event';

export const roundRobinSamples = ['single', 'draws', 'double', 'quadruple'] as const;
export type RoundRobinSample = typeof roundRobinSamples[number];

export function roundRobinPrintFixture(sample: RoundRobinSample) {
  const starfield = starfieldFixture();
  if (sample === 'double') {
    const [stage] = starfield.stages.filter(stage => stage.format === 'round_robin');
    const division = starfield.schedule.divisions.find(division => division.id === stage.divisionId)!;
    return buildBracketPrint({
      division: { ...division, name: 'U13 組' }, stageId: stage.id, stages: [stage],
      matches: starfield.matches, teams: starfield.teams,
      tournamentName: starfield.tournament.name, venue: null, eventDates: starfield.schedule.days.map(day => day.date),
    });
  }

  const fourCycles = sample === 'quadruple';
  const { snapshot, stage } = roundRobinCycleFixture(fourCycles ? 5 : 10, fourCycles ? 4 : 1, 'all-done', fourCycles ? 1 : 2);
  const division = { ...snapshot.schedule.divisions[0], name: '女子組' };
  const allowDraws = sample === 'draws';
  const matches = snapshot.matches.map(match => {
    if (!fourCycles && match.groupNo === 2 && match.roundNo > 1) {
      return { ...match, status: 'pending' as const, scoreA: null, scoreB: null };
    }
    return allowDraws && match.groupNo === 1 && match.roundNo === 1
      ? { ...match, scoreA: 9, scoreB: 9 }
      : match;
  });
  return buildBracketPrint({
    division, stageId: stage.id, stages: [{ ...stage, config: { ...stage.config, allowDraws, tiebreakRule: 'h2h-diff-v1' } }],
    matches, teams: snapshot.teams.map((team, index) => ({
      ...team, name: index === 0 ? starfield.teams[0].name : `月影${index + 20}隊`,
    })),
    tournamentName: starfield.tournament.name, venue: null, eventDates: starfield.schedule.days.map(day => day.date),
  });
}
