import { describe, expect, it } from 'vitest';
import { legacyBracketTarget } from '@/lib/divisions/routing';
import type { ScheduleQuery } from '@/app/(app)/t/[id]/schedule/model';
import { legacyDivisionBracketTarget, legacyScheduleTarget } from './legacy-schedule-routing';

const divisions = [
  { id: 'division-two', divisionOrder: 2 },
  { id: 'division-one', divisionOrder: 1 },
];
const days = [{ dayOrder: 1 }, { dayOrder: 2 }];
const target = '/t/event?step=generate';

describe('legacy schedule redirects', () => {
  it.each<[ScheduleQuery, string]>([
    [{}, '&view=table'],
    [{ day: '1' }, '&view=table&day=1'],
    [{ day: '2' }, '&view=table&day=2'],
    [{ d: '2' }, '&d=2&view=table'],
    [{ day: '2', d: '1' }, '&d=1&view=table&day=2'],
    [{ day: '1', d: '2' }, '&d=2&view=table&day=1'],
    [{ day: '3' }, '&view=table'],
    [{ d: '3' }, '&view=table'],
    [{ day: '2', d: '7' }, '&view=table'],
    [{ day: '7', d: '2' }, '&view=table'],
    [{ day: ['1', '2'], d: '2' }, '&view=table'],
    [{ day: '2', d: ['1', '2'] }, '&view=table'],
    [{ day: ['2'] }, '&view=table'],
    [{ d: ['1'] }, '&view=table'],
    [{ day: '02', d: '2' }, '&view=table'],
    [{ day: '2', d: '01' }, '&view=table'],
    [{ day: '2.0', d: '2' }, '&view=table'],
    [{ day: '2', d: '1e0' }, '&view=table'],
    [{ day: '-1', d: '2' }, '&view=table'],
    [{ d: '0' }, '&view=table'],
    [{ day: '', d: '2' }, '&view=table'],
    [{ day: '2', d: '' }, '&view=table'],
    [{ day: '9007199254740992' }, '&view=table'],
    [{ d: '9007199254740992' }, '&view=table'],
    [{ day: 'https://example.test' }, '&view=table'],
    [{ d: '1&view=bracket' }, '&view=table'],
  ])('maps %j to the canonical table URL', (query, suffix) => {
    expect(legacyScheduleTarget('event', query, days, divisions)).toBe(target + suffix);
  });

  it('works with empty data and default selectors', () => {
    expect(legacyScheduleTarget('event', {}, [], [])).toBe(target + '&view=table');
    expect(legacyScheduleTarget('event', { d: '1' }, [], divisions)).toBe(target + '&d=1&view=table');
    expect(legacyScheduleTarget('event', { day: '2' }, days, [])).toBe(target + '&view=table&day=2');
  });

  it('preserves persisted orders when the numbering has gaps', () => {
    expect(legacyScheduleTarget('event', { d: '8', day: '7' }, [{ dayOrder: 7 }], [{ divisionOrder: 8 }]))
      .toBe(target + '&d=8&view=table&day=7');
  });
});

describe('legacy bracket redirects', () => {
  it('selects the lowest division order on the tournament bracket route', () => {
    expect(legacyBracketTarget('event', divisions)).toBe(target + '&d=1&view=bracket');
  });

  it('opens the schedule table when the tournament has no divisions', () => {
    expect(legacyBracketTarget('event', [])).toBe(target + '&view=table');
  });

  it.each([1, 2])('selects the division from the nested bracket path (order %i)', (order) => {
    expect(legacyDivisionBracketTarget('event', divisions.find(division => division.divisionOrder === order)!.id, divisions))
      .toBe(target + '&d=' + order + '&view=bracket');
  });

  it.each(['missing', ''])('returns no target for an unknown division id (%s)', (id) => {
    expect(legacyDivisionBracketTarget('event', id, divisions)).toBeNull();
  });
});
