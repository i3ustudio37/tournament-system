export type GenerateScheduleView = 'summary' | 'table' | 'list' | 'bracket';

export function generateScheduleHref(tournamentId: string, divisionOrder: number | null, view: GenerateScheduleView = 'summary',
  selector?: { stage?: number | null; day?: number | null },
): string {
  const query = new URLSearchParams({ step: 'generate' });
  if (divisionOrder !== null) query.set('d', String(divisionOrder));
  const target = view === 'bracket' && divisionOrder === null ? 'table' : view;
  if (target !== 'summary') query.set('view', target);
  if (target === 'bracket' && selector?.stage) query.set('stage', String(selector.stage));
  if (target === 'table' && selector?.day) query.set('day', String(selector.day));
  return `/t/${tournamentId}?${query}`;
}
