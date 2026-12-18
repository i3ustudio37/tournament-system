import type { Metadata } from 'next';
import { buildBracketPrint } from '@/app/(app)/t/[id]/bracket/print/build-bracket-print';
import { BracketInspectionPrint, ScheduleInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { buildScheduleInspection, parseScheduleView } from '@/lib/stages/schedule-view-model';
import { starfieldFixture } from '../_fixtures/sample-event';

type Props = { searchParams: Promise<{ d?: string; stage?: string; view?: string }> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { d, stage, view } = await searchParams;
  const title = view === 'list' ? '賽程表' : d === '2' ? '循環賽' : stage === '2' ? '決賽' : d === '3' ? '小組雙敗' : '瑞士制';
  return { title };
}

export default async function StarfieldPrintSpecimen({ searchParams }: Props) {
  const query = await searchParams;
  const { tournament, schedule, teams, stages, matches, entries } = starfieldFixture();
  const selection = parseScheduleView({
    d: query.view === 'list' ? undefined : '1', view: 'bracket', ...query,
  }, schedule.divisions, schedule.days, stages);

  if (selection.view === 'list') {
    const data = buildScheduleInspection({
      stages, matches, resources: schedule, teamNames: new Map(teams.map(team => [team.id, team.name])),
    }, selection.selection);
    return <ScheduleInspectionPrint schedule={schedule} eventName={tournament.name} venue={tournament.venue} query={selection} data={data} />;
  }

  const division = schedule.divisions.find(entry => entry.id === selection.divisionId);
  if (!division || !selection.stage) return null;
  return <BracketInspectionPrint {...buildBracketPrint({
    division, stageId: selection.stage.id, stages, matches, teams, entries,
    tournamentName: tournament.name, venue: tournament.venue, eventDates: schedule.days.map(day => day.date),
  })} />;
}
