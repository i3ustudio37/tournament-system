import { calendarDateFromTimestamp, eventTimestamp } from '@/lib/stages/mapping';
import type { MatchStatus } from '@/lib/stages/types';

export type StartTiming = 'early' | 'late' | 'overdue' | null;

export type StartTimingInput = {
  status: MatchStatus;
  scheduledAt: string | null;
  exactTime: boolean;
  actualStartedAt: string | null;
  startable: boolean;
  now: Date | null;
};

export type OverdueWindow = { after: string; before: string };

/** Display-only timing labels; the clock is injected for SSR and tests. */
export function startTiming(input: StartTimingInput, rules = { earlyMinutes: 3, lateMinutes: 5, overdueGraceMinutes: 0 }): StartTiming {
  if (input.scheduledAt === null || !input.exactTime) return null;

  const scheduled = Date.parse(input.scheduledAt);
  if (!Number.isFinite(scheduled)) return null;

  if (input.status === 'playing' || input.status === 'done') {
    if (input.actualStartedAt === null) return null;
    const difference = Date.parse(input.actualStartedAt) - scheduled;
    if (difference <= -rules.earlyMinutes * 60_000) return 'early';
    if (difference >= rules.lateMinutes * 60_000) return 'late';
    return null;
  }

  if (input.status === 'pending' && input.startable && input.now !== null) {
    const now = input.now.getTime();
    if (
      now > scheduled + rules.overdueGraceMinutes * 60_000
      && calendarDateFromTimestamp(input.now.toISOString()) === calendarDateFromTimestamp(input.scheduledAt)
    ) return 'overdue';
  }

  return null;
}

/** The strict overdue interval, ending at midnight on the scheduled Taipei day. */
export function overdueWindow(
  input: StartTimingInput,
  rules = { earlyMinutes: 3, lateMinutes: 5, overdueGraceMinutes: 0 },
): OverdueWindow | null {
  if (input.status !== 'pending' || !input.startable || !input.exactTime || input.scheduledAt === null) return null;
  const scheduled = Date.parse(input.scheduledAt);
  if (!Number.isFinite(scheduled)) return null;
  const date = calendarDateFromTimestamp(input.scheduledAt);
  const after = scheduled + rules.overdueGraceMinutes * 60_000;
  const before = Date.parse(eventTimestamp(date, 1440));
  if (!Number.isFinite(after) || after >= before) return null;
  return { after: new Date(after).toISOString(), before: new Date(before).toISOString() };
}

export function inOverdueWindow(window: OverdueWindow | null, nowMs: number): boolean {
  return window !== null && nowMs > Date.parse(window.after) && nowMs < Date.parse(window.before);
}
