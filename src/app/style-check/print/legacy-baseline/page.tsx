import type { Metadata } from 'next';
import { buildStageSections } from '@/app/(app)/t/[id]/bracket/model';
import { BracketInspectionPrint, ScheduleInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { buildScheduleInspection, parseScheduleView } from '@/lib/stages/schedule-view-model';
import { baselineSample, baselineSamples, legacyBaselineFixture } from './fixture';

type Props = { searchParams: Promise<{ sample?: string }> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  return { title: baselineSamples[baselineSample((await searchParams).sample)] };
}

export default async function LegacyBaselinePage({ searchParams }: Props) {
  const sample = baselineSample((await searchParams).sample);
  const { division, schedule, stages, matches, teams, eventName } = legacyBaselineFixture(sample);
  const teamNames = new Map(teams.map(team => [team.id, team.name]));

  if (sample === 'schedule') {
    const query = parseScheduleView({ view: 'table' }, schedule.divisions, schedule.days, stages);
    const data = buildScheduleInspection({ stages, matches, resources: schedule, teamNames }, query.selection);
    return <ScheduleInspectionPrint schedule={schedule} eventName={eventName} venue={null} query={query} data={data} />;
  }

  const sections = buildStageSections({ stages, matches, teamNames, teamOrder: teams.map(team => team.id) });
  return <BracketInspectionPrint sections={sections} matches={matches} teams={teams} tournamentName={eventName}
    divisionName={division.name} venue={null} eventDates={schedule.days.map(day => day.date)} />;
}
