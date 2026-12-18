import type { ScheduleConflictDetail } from './schedule';

export function scheduleConflictDisplay(
  conflicts: readonly ScheduleConflictDetail[],
  matchDays: readonly { dayOrder: number | null; matches: readonly { ref: string; id: string }[] }[],
) {
  const first = conflicts[0];
  const refs = new Set(first?.refs);
  for (const { dayOrder, matches } of matchDays) {
    const match = matches.find(({ ref }) => refs.has(ref));
    if (match) return { count: conflicts.length, first, target: { id: match.id, dayOrder } };
  }
  return { count: conflicts.length, first, target: null };
}
