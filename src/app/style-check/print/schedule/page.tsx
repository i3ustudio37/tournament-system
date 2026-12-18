import type { Metadata } from 'next';
import { ScheduleInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { buildScheduleInspection, parseScheduleView } from '@/lib/stages/schedule-view-model';
import { schedulePrintFixture } from './fixture';

export const metadata: Metadata = { title: '賽程表' };

export default function SchedulePrintSample() {
  const { tournament, schedule, stages, matches, teamNames } = schedulePrintFixture();
  const query = parseScheduleView({ view: 'list' }, schedule.divisions, schedule.days, stages);
  const data = buildScheduleInspection({ stages, matches, resources: schedule, teamNames }, query.selection);
  return <ScheduleInspectionPrint schedule={schedule} eventName={tournament.name}
    venue={tournament.venue} query={query} data={data} />;
}
