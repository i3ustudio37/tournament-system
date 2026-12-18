import { describe, expect, it } from 'vitest';
import { scheduleConflictDisplay } from './schedule-conflict-display';
import type { ScheduleConflictDetail } from './schedule';

describe('schedule conflict display', () => {
  const clash: ScheduleConflictDetail = { kind: 'team_double_booked', message: '公開07 同時要打兩場', refs: ['a', 'b'] };
  const other: ScheduleConflictDetail = { kind: 'inside_break', message: '場次 1 排在午休裡面', refs: ['c'] };
  const days = [
    { dayOrder: 1, matches: [{ ref: 'c', id: 'earlier' }] },
    { dayOrder: 2, matches: [{ ref: 'b', id: 'visible' }] },
  ];
  it('counts conflicts and locates the first visible match of the first conflict across dates', () => {
    expect(scheduleConflictDisplay([clash, other], days)).toEqual({
      count: 2, first: clash, target: { id: 'visible', dayOrder: 2 },
    });
  });
  it('preserves the summary when there is no visible match and handles empty schedules', () => {
    expect(scheduleConflictDisplay([clash], days.slice(0, 1))).toEqual({ count: 1, first: clash, target: null });
    expect(scheduleConflictDisplay([], days)).toEqual({ count: 0, first: undefined, target: null });
  });
});
