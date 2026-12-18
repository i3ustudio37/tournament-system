import { parseScheduleSelection, type ScheduleQuery } from '@/app/(app)/t/[id]/schedule/model';
import type { DivisionRouteTarget } from '@/lib/divisions/routing';
import type { Division, EventDay } from '@/lib/divisions/types';
import { generateScheduleHref } from './schedule-step-href';

export function legacyScheduleTarget(
  tournamentId: string,
  query: ScheduleQuery,
  days: readonly Pick<EventDay, 'dayOrder'>[],
  divisions: readonly Pick<Division, 'divisionOrder'>[],
): string {
  const { dayOrder, divisionOrder } = parseScheduleSelection(query, days, divisions);
  // Preserve explicit day selections. The default day is already selected by the new step.
  const day = query.day === String(dayOrder) ? dayOrder : null;
  return generateScheduleHref(tournamentId, divisionOrder, 'table', { day });
}

export function legacyDivisionBracketTarget(
  tournamentId: string,
  divisionId: string,
  divisions: readonly DivisionRouteTarget[],
): string | null {
  const division = divisions.find(entry => entry.id === divisionId);
  return division ? generateScheduleHref(tournamentId, division.divisionOrder, 'bracket') : null;
}
