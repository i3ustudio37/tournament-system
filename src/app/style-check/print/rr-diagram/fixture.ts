import { buildBracketPrint } from '@/app/(app)/t/[id]/bracket/print/build-bracket-print';
import { roundRobinCycleFixture } from '../../organizer-v2/round-robin-cycles/fixture';
import { starfieldFixture } from '../_fixtures/sample-event';

export function rrDiagramPrintFixture(sample: 'five' | 'mixed' | 'two-pages') {
  const starfield = starfieldFixture();
  const { snapshot, stage } = roundRobinCycleFixture(
    sample === 'five' ? 20 : sample === 'mixed' ? 14 : 16, 1, 'all-done', sample === 'two-pages' ? 5 : 4,
  );
  const division = { ...snapshot.schedule.divisions[0], name: sample === 'five' ? '女子組' : '青少年組' };
  return buildBracketPrint({
    division, stages: [stage], stageId: stage.id, matches: snapshot.matches,
    teams: snapshot.teams.map((team, index) => ({
      ...team, name: index === 0 ? starfield.teams[0].name : `月影${index + 20}隊`,
    })),
    tournamentName: starfield.tournament.name, venue: null, eventDates: starfield.schedule.days.map(day => day.date),
  });
}
