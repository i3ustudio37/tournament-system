import { ScheduleEditSpecimen } from './ScheduleEditSpecimen';
import { scheduleEditSample, states } from './fixtures';

export default async function ScheduleEditSpecimenPage({ searchParams }: {
  searchParams: Promise<{ state?: string; width?: string; day?: string }>;
}) {
  const query = await searchParams;
  const state = states.find(([value]) => value === query.state)?.[0] ?? 'edit';
  const width = query.width === '1440' || query.width === '1024' ? query.width : undefined;
  return <ScheduleEditSpecimen key={`${state}:${width}:${query.day}`} state={state} width={width}
    sample={scheduleEditSample(state, query.day)} />;
}
