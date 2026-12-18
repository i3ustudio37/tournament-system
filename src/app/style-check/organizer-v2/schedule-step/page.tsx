import { ScheduleSpecimen } from './ScheduleSpecimen';
import { states } from './fixtures';

export default async function ScheduleStepSpecimenPage({ searchParams }: {
  searchParams: Promise<{ state?: string; width?: string }>;
}) {
  const { state, width } = await searchParams;
  const active = states.find(([value]) => value === state)?.[0] ?? 'all';
  return <ScheduleSpecimen key={`${active}:${width}`} state={active} width={width === '1440' || width === '1024' ? width : undefined} />;
}
