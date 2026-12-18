import { describe, expect, it } from 'vitest';

import {
  allocationChanged,
  divisionAfterDelete,
  divisionDaysSummary,
  divisionIncompleteReason,
  divisionRailSummary,
  divisionsStepHref,
  draftWindowErrors,
  dropTargetOrder,
  initialDivisionDraft,
  isDivisionSetupComplete,
  isPlaceholderDivisionName,
  nextPlaceholderDivisionName,
  resolveSelectedDivisionId,
  shortDateWithWeekday,
} from './board';
import type { Division, EventDay } from './types';

const day = (id: string, dayOrder: number, date: string): EventDay => ({
  id, dayOrder, date, startMinute: 480, endMinute: 1080, breaks: [],
});
const DAYS = [day('d1', 1, '2026-10-10'), day('d2', 2, '2026-10-11'), day('d3', 3, '2026-10-12')];
const COURTS = [{ id: 'c1', courtNo: 1 }, { id: 'c2', courtNo: 2 }];
const division = (overrides: Partial<Division> = {}): Division => ({
  id: 'x', divisionOrder: 1, name: '男子雙人', courtNos: [1, 2], dayIndexes: [0, 1],
  dayWindows: [{ eventDayId: 'd1', startMinute: null, endMinute: null }, { eventDayId: 'd2', startMinute: null, endMinute: null }],
  ...overrides,
});

describe('divisionDaysSummary', () => {
  it('lists gaps between adjacent day orders and collapses adjacent calendar dates', () => {
    expect(divisionDaysSummary(division(), [day('d1', 1, '2026-12-12'), day('d2', 2, '2026-12-20')]))
      .toBe('12/12、12/20');
    expect(divisionDaysSummary(division(), [day('d1', 1, '2026-12-12'), day('d2', 2, '2026-12-13')]))
      .toBe('12/12–12/13（2 天）');
  });

  it('collapses consecutive whole days into a range', () => {
    expect(divisionDaysSummary(division(), DAYS)).toBe('10/10–10/11（2 天）');
  });

  it('shows a division window on its day', () => {
    expect(divisionDaysSummary(division({
      dayIndexes: [0],
      dayWindows: [{ eventDayId: 'd1', startMinute: 480, endMinute: 600 }],
    }), DAYS)).toBe('10/10 08:00–10:00');
  });

  it('lists non-consecutive days and says when none is assigned', () => {
    expect(divisionDaysSummary(division({ dayIndexes: [0, 2] }), DAYS)).toBe('10/10、10/12');
    expect(divisionDaysSummary(division({ dayIndexes: [] }), DAYS)).toBe('尚未分配');
  });

  it('fills a one-sided window from the venue hours', () => {
    expect(divisionDaysSummary(division({
      dayIndexes: [0],
      dayWindows: [{ eventDayId: 'd1', startMinute: 600, endMinute: null }],
    }), DAYS)).toBe('10/10 10:00–18:00');
  });

  it('lists every window of a day and says 整天 for the others', () => {
    expect(divisionDaysSummary(division({
      dayIndexes: [0, 1],
      dayWindows: [
        { eventDayId: 'd1', startMinute: 780, endMinute: 900 },
        { eventDayId: 'd1', startMinute: 480, endMinute: 600 },
        { eventDayId: 'd2', startMinute: null, endMinute: null },
      ],
    }), DAYS)).toBe('10/10 08:00–10:00、13:00–15:00；10/11 整天');
  });
});

describe('shortDateWithWeekday', () => {
  it('names the weekday without depending on the viewer zone', () => {
    expect(shortDateWithWeekday('2026-10-10')).toBe('10/10（六）');
  });
});

describe('division drafts', () => {
  it('starts a new division with every day and court selected', () => {
    expect(initialDivisionDraft(null, COURTS, DAYS)).toMatchObject({ name: '', courtIds: ['c1', 'c2'], dayIds: ['d1', 'd2', 'd3'] });
  });

  it('treats a renamed division as unchanged allocation', () => {
    const before = initialDivisionDraft(division(), COURTS, DAYS);
    expect(allocationChanged(before, { ...before, name: '新名' })).toBe(false);
  });

  it('starts a whole-day division with no windows and shows a one-sided row as one filled window', () => {
    expect(initialDivisionDraft(division(), COURTS, DAYS).windows).toMatchObject({ d1: [], d2: [] });
    const draft = initialDivisionDraft(division({
      dayWindows: [{ eventDayId: 'd1', startMinute: 600, endMinute: null }, { eventDayId: 'd2', startMinute: null, endMinute: null }],
    }), COURTS, DAYS);
    expect(draft.windows.d1).toEqual([{ start: '10:00', end: '18:00' }]);
    expect(draft.windows.d2).toEqual([]);
  });

  it('reads several windows of a day in time order', () => {
    const draft = initialDivisionDraft(division({
      dayIndexes: [0],
      dayWindows: [
        { eventDayId: 'd1', startMinute: 780, endMinute: 900 },
        { eventDayId: 'd1', startMinute: 480, endMinute: 600 },
      ],
    }), COURTS, DAYS);
    expect(draft.windows.d1).toEqual([{ start: '08:00', end: '10:00' }, { start: '13:00', end: '15:00' }]);
  });

  it('treats 0800 and 08:00 as the same window but notices real changes', () => {
    const before = initialDivisionDraft(division({
      dayWindows: [{ eventDayId: 'd1', startMinute: 480, endMinute: null }],
    }), COURTS, DAYS);
    // A one-sided row is shown filled; leaving it alone is not a change.
    expect(allocationChanged(before, before)).toBe(false);
    expect(allocationChanged(before, { ...before, windows: { ...before.windows, d1: [{ start: '0800', end: '1800' }] } })).toBe(false);
    expect(allocationChanged(before, { ...before, windows: { ...before.windows, d1: [{ start: '0900', end: '18:00' }] } })).toBe(true);
    expect(allocationChanged(before, { ...before, courtIds: ['c1'] })).toBe(true);
  });

  it('notices windows added, removed or turned back into 整天', () => {
    const before = initialDivisionDraft(division(), COURTS, DAYS);
    const added = { ...before, windows: { ...before.windows, d1: [{ start: '08:00', end: '10:00' }] } };
    expect(allocationChanged(before, added)).toBe(true);
    expect(allocationChanged(added, { ...added, windows: { ...added.windows, d1: [] } })).toBe(true);
    expect(allocationChanged(added, { ...added, windows: { ...added.windows, d1: [...added.windows.d1, { start: '13:00', end: '15:00' }] } })).toBe(true);
  });
});

describe('draftWindowErrors', () => {
  const base = initialDivisionDraft(division(), COURTS, DAYS);
  const withWindows = (windows: { start: string; end: string }[]) => ({ ...base, windows: { ...base.windows, d1: windows } });

  it('is clean for whole days and well-formed windows', () => {
    expect(draftWindowErrors(base, DAYS)).toEqual({});
    expect(draftWindowErrors(withWindows([{ start: '08:00', end: '10:00' }, { start: '13:00', end: '15:00' }]), DAYS)).toEqual({});
  });

  it('reports touching windows next to that day', () => {
    expect(draftWindowErrors(withWindows([{ start: '08:00', end: '10:00' }, { start: '10:00', end: '12:00' }]), DAYS))
      .toEqual({ d1: '時段 1、2 相接，請合併成一段。' });
  });

  it('reports a blank edge, bad text and windows outside the venue hours', () => {
    expect(draftWindowErrors(withWindows([{ start: '08:00', end: '10:00' }, { start: '', end: '' }]), DAYS).d1).toMatch(/整天/);
    expect(draftWindowErrors(withWindows([{ start: 'abc', end: '10:00' }]), DAYS).d1).toMatch(/HH:MM/);
    expect(draftWindowErrors(withWindows([{ start: '07:00', end: '10:00' }]), DAYS).d1).toMatch(/開放時間/);
  });

  it('ignores days that are not selected', () => {
    expect(draftWindowErrors({ ...withWindows([{ start: 'x', end: 'y' }]), dayIds: ['d2'] }, DAYS)).toEqual({});
  });
});

describe('dropTargetOrder', () => {
  it('returns the 1-based order of the card dropped on', () => {
    expect(dropTargetOrder(2, 0, 3)).toBe(1);
    expect(dropTargetOrder(0, 2, 3)).toBe(3);
    expect(dropTargetOrder(1, 1, 3)).toBeNull();
    expect(dropTargetOrder(0, 3, 3)).toBeNull();
  });
});

describe('placeholder names & DIV3 completion (S06)', () => {
  it('recognises 未命名組別 and 未命名組別 N as placeholders', () => {
    expect(isPlaceholderDivisionName('未命名組別')).toBe(true);
    expect(isPlaceholderDivisionName('未命名組別 1')).toBe(true);
    expect(isPlaceholderDivisionName('未命名組別 2')).toBe(true);
    expect(isPlaceholderDivisionName('  未命名組別 12  ')).toBe(true);

    expect(isPlaceholderDivisionName('公開組')).toBe(false);
    expect(isPlaceholderDivisionName('未命名組別 0')).toBe(false);
    expect(isPlaceholderDivisionName('未命名組別 甲')).toBe(false);
    expect(isPlaceholderDivisionName('未命名組別複本')).toBe(false);
  });

  it('picks the first unused placeholder name sequence', () => {
    expect(nextPlaceholderDivisionName([])).toBe('未命名組別');
    expect(nextPlaceholderDivisionName(['公開組'])).toBe('未命名組別');
    expect(nextPlaceholderDivisionName(['未命名組別'])).toBe('未命名組別 2');
    expect(nextPlaceholderDivisionName(['未命名組別', '未命名組別 2'])).toBe('未命名組別 3');
    expect(nextPlaceholderDivisionName(['未命名組別', '未命名組別 3'])).toBe('未命名組別 2');
  });

  it('requires non-placeholder name, >=1 day, and >=1 court for DIV3', () => {
    expect(isDivisionSetupComplete(division(), COURTS, DAYS)).toBe(true);
    expect(isDivisionSetupComplete(division({ name: '未命名組別' }), COURTS, DAYS)).toBe(false);
    expect(isDivisionSetupComplete(division({ name: '未命名組別 2' }), COURTS, DAYS)).toBe(false);
    expect(isDivisionSetupComplete(division({ dayIndexes: [] }), COURTS, DAYS)).toBe(false);
    expect(isDivisionSetupComplete(division({ courtNos: [] }), COURTS, DAYS)).toBe(false);

    expect(divisionIncompleteReason(division({ name: '未命名組別 3' }), COURTS, DAYS)).toBe('尚未命名');
    expect(divisionIncompleteReason(division({ dayIndexes: [] }), COURTS, DAYS)).toBe('尚未選比賽日');
    expect(divisionIncompleteReason(division({ courtNos: [] }), COURTS, DAYS)).toBe('尚未選場地');
    expect(divisionIncompleteReason(division({ dayIndexes: [], courtNos: [] }), COURTS, DAYS)).toBe('尚未選比賽日與場地');
  });

  it('formats rail summaries matching board 468 and 469', () => {
    expect(divisionRailSummary(division({ courtNos: [1, 2], dayIndexes: [0, 1] }), DAYS, COURTS)).toEqual({
      complete: true,
      summary: '10/10、10/11 · 2 面',
    });

    const eightCourts = Array.from({ length: 8 }, (_, idx) => ({ id: `c${idx + 1}`, courtNo: idx + 1 }));
    expect(divisionRailSummary(division({ courtNos: [1, 2, 3, 4], dayIndexes: [0] }), DAYS, eightCourts)).toEqual({
      complete: true,
      summary: '10/10 · 場地 1–4',
    });

    expect(divisionRailSummary(division({ name: '未命名組別 2' }), DAYS, eightCourts)).toEqual({
      complete: false,
      summary: '尚未命名',
    });
  });

  it('resolves ?d= order and post-delete selection', () => {
    const list = [
      { id: 'd1', divisionOrder: 1 },
      { id: 'd3', divisionOrder: 3 },
      { id: 'd5', divisionOrder: 5 },
    ];
    expect(resolveSelectedDivisionId(list, '3')).toBe('d3');
    expect(resolveSelectedDivisionId(list, '99')).toBe('d1');
    expect(resolveSelectedDivisionId([], '1')).toBeNull();

    expect(divisionAfterDelete(list, 'd3')?.id).toBe('d5');
    expect(divisionAfterDelete(list, 'd5')?.id).toBe('d3');
    expect(divisionAfterDelete([{ id: 'd1', divisionOrder: 1 }], 'd1')).toBeNull();

    expect(divisionsStepHref('t1', 3)).toBe('/t/t1?step=divisions&d=3');
    expect(divisionsStepHref('t1', null)).toBe('/t/t1?step=divisions');
  });
});
