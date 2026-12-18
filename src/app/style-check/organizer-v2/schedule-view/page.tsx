import { buildBracketPrint } from '@/app/(app)/t/[id]/bracket/print/build-bracket-print';
import { BracketInspectionPrint, ScheduleInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { buildScheduleInspection, parseScheduleView } from '@/lib/stages/schedule-view-model';
import { ScheduleViewSpecimen } from './ScheduleViewSpecimen';
import { sampleData, sampleQuery, states } from './fixtures';

export default async function ScheduleViewSpecimenPage({ searchParams }: {
  searchParams: Promise<{ state?: string; width?: string; view?: string; d?: string; stage?: string; day?: string }>;
}) {
  const query = await searchParams;
  const state = states.find(([value]) => value === query.state)?.[0] ?? 'table';
  const width = query.width === '1440' || query.width === '1024' ? query.width : undefined;
  const { rail, overview, snapshot, ops } = sampleData(state);
  const { schedule, stages, matches, teams, tournament } = snapshot;
  const selection = parseScheduleView(sampleQuery(state, query), schedule.divisions, schedule.days, stages);
  const inspection = selection.view === 'list' || selection.view === 'table' ? buildScheduleInspection({
    stages, matches, resources: schedule, teamNames: new Map(teams.map(team => [team.id, team.name])),
  }, selection.selection) : undefined;
  const division = schedule.divisions.find(division => division.id === selection.divisionId);
  const print = inspection ? <ScheduleInspectionPrint schedule={schedule} eventName={tournament.name}
    venue={tournament.venue} query={selection} data={inspection} />
    : selection.view === 'bracket' && division && selection.stage && <BracketInspectionPrint {...buildBracketPrint({
      division, stageId: selection.stage.id, stages, matches, teams,
      tournamentName: tournament.name, venue: tournament.venue, eventDates: schedule.days.map(day => day.date),
    })} />;
  return <ScheduleViewSpecimen key={`${state}:${width}`} state={state} width={width} schedule={schedule}
    selection={selection} rail={rail} overview={overview} ops={ops} inspection={inspection} print={print} />;
}
