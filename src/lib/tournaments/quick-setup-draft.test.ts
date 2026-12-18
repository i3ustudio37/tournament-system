import { describe, expect, it } from 'vitest';
import { formatClockMinute } from '@/lib/clock-text';
import {
  addQuickDay, canSkipQuickSetup, canSubmitQuickSetup, checkQuickSetup, INITIAL_FIELDS, changeQuickDayDate, newQuickDivision,
  quickDates, quickSetupDates, removeQuickDay, toggleQuickDivisionDay,
} from './quick-setup-draft';
import {
  addQuickSlot, canSetQuickBreak, DEFAULT_DAY_SLOTS, quickSlotIssue, removeQuickSlot, setQuickSlotKind,
  SLOT_ORDER_ERROR, updateQuickSlotTime, type QuickSlot,
} from './quick-setup-slots';

describe('quick setup date and time transitions', () => {
  const first = { ...INITIAL_FIELDS, name: '星芽盃', firstDate: '2026-12-31' };

  it('automatically adds the next calendar day across a month or year boundary', () => {
    const fields = addQuickDay(first);
    expect(quickSetupDates(fields)).toEqual(['2026-12-31', '2027-01-01']);
    expect(quickDates('2028-02-28', 3)).toEqual(['2028-02-28', '2028-02-29', '2028-03-01']);
  });

  it('can delete any day and keeps at least one', () => {
    const fields = addQuickDay(addQuickDay(first));
    expect(quickSetupDates(removeQuickDay(fields, 1))).toEqual(['2026-12-31', '2027-01-02']);
    expect(removeQuickDay(fields, 2).daySlots).toHaveLength(2);
    expect(removeQuickDay(first, 0)).toBe(first);
  });

  it('moves only the edited date along with its slots', () => {
    const twoDays = addQuickDay(first);
    const second = updateQuickSlotTime(twoDays.daySlots[1], 2, 'end', '15:00');
    const fields = { ...twoDays, daySlots: [twoDays.daySlots[0], second] };
    const moved = changeQuickDayDate(fields, 1, '2026-12-20');
    expect(quickSetupDates(moved)).toEqual(['2026-12-20', '2026-12-31']);
    expect(moved.daySlots).toEqual([second, fields.daySlots[0]]);
    expect(checkQuickSetup(changeQuickDayDate(fields, 1, '2026-12-31'), 'days')).toMatchObject({ ok: false, step: 'days' });
  });

  it('copies the previous day and keeps independent changes through payload conversion', () => {
    const twoDays = addQuickDay(first);
    const second = setQuickSlotKind(updateQuickSlotTime(twoDays.daySlots[1], 2, 'end', '15:00'), 1, 'game');
    const fields = { ...twoDays, daySlots: [twoDays.daySlots[0], second] };
    const third = addQuickDay(fields);
    expect(third.daySlots[2]).toEqual(second);
    expect(third.daySlots[2]).not.toBe(second);
    expect(third.daySlots[2][0]).not.toBe(second[0]);
    const checked = checkQuickSetup(third, 'days');
    expect(checked.ok && checked.value.days).toEqual([
      { date: '2026-12-31', startMinute: 480, endMinute: 1020, breaks: [{ startMinute: 720, durationMinutes: 60 }] },
      { date: '2027-01-01', startMinute: 480, endMinute: 900, breaks: [] },
      { date: '2027-01-02', startMinute: 480, endMinute: 900, breaks: [] },
    ]);
  });

  it('enforces the maximum day count and leaves an invalid schedule on its input step', () => {
    let fields = first;
    for (let index = 0; index < 15; index++) fields = addQuickDay(fields);
    expect(fields.daySlots).toHaveLength(14);
    const invalid = updateQuickSlotTime(fields.daySlots[0], 2, 'end', '09:00');
    expect(checkQuickSetup({ ...fields, daySlots: [invalid, ...fields.daySlots.slice(1)] }, 'days').ok).toBe(false);
  });

  it('appends the next slot and synchronizes the shared boundary in both directions', () => {
    const slots = addQuickSlot(DEFAULT_DAY_SLOTS);
    expect(slots.at(-1)).toEqual({ kind: 'game', start: '17:00', end: '18:00' });
    expect(updateQuickSlotTime(slots, 0, 'end', '11:00')[1].start).toBe('11:00');
    expect(updateQuickSlotTime(slots, 1, 'start', '11:30')[0].end).toBe('11:30');
    const throughMidnight = updateQuickSlotTime(slots, 3, 'end', '24:00');
    expect(addQuickSlot(throughMidnight)).toBe(throughMidnight);
  });

  it('keeps game at both edges and fills the space when a middle row is deleted', () => {
    expect(setQuickSlotKind(DEFAULT_DAY_SLOTS, 0, 'break')).toBe(DEFAULT_DAY_SLOTS);
    expect(setQuickSlotKind(DEFAULT_DAY_SLOTS, 2, 'break')).toBe(DEFAULT_DAY_SLOTS);
    expect(removeQuickSlot(DEFAULT_DAY_SLOTS, 0)[0].kind).toBe('game');
    expect(removeQuickSlot(DEFAULT_DAY_SLOTS, 2).at(-1)?.kind).toBe('game');
    const noBreak = removeQuickSlot(DEFAULT_DAY_SLOTS, 1);
    expect(noBreak).toEqual([
      { kind: 'game', start: '08:00', end: '12:00' }, { kind: 'game', start: '12:00', end: '17:00' },
    ]);
  });

  it('extends the adjacent game instead of the rest when deleting a game', () => {
    const slots: QuickSlot[] = [
      { kind: 'game', start: '08:00', end: '09:00' },
      { kind: 'game', start: '09:00', end: '13:00' },
      { kind: 'break', start: '13:00', end: '13:30' },
      { kind: 'game', start: '13:30', end: '17:00' },
    ];
    const next = removeQuickSlot(slots, 1);
    expect(next).toEqual([{ ...slots[0], end: '13:00' }, slots[2], slots[3]]);
    expect(checkQuickSetup({ ...first, daySlots: [next] }, 'days').ok).toBe(true);
  });

  it('preserves the slot between two rests until a neighboring slot is changed', () => {
    const slots: QuickSlot[] = [
      { kind: 'game', start: '08:00', end: '09:00' },
      { kind: 'break', start: '09:00', end: '09:30' },
      { kind: 'game', start: '09:30', end: '12:00' },
      { kind: 'break', start: '12:00', end: '13:00' },
      { kind: 'game', start: '13:00', end: '17:00' },
    ];
    expect(removeQuickSlot(slots, 2)).toBe(slots);
  });

  it.each([
    ['12:04', false], ['12:05', true], ['16:00', true], ['16:01', false],
    ['12:00', false], ['11:59', false],
  ])('accepts a break ending at %s only within the duration bounds', (end, valid) => {
    const slots = updateQuickSlotTime(DEFAULT_DAY_SLOTS, 1, 'end', end);
    expect(checkQuickSetup({ ...first, daySlots: [slots] }, 'days').ok).toBe(valid);
    if (end <= '12:00') expect(quickSlotIssue(slots[1])?.message).toBe(SLOT_ORDER_ERROR);
  });

  it('blocks the seventeenth break and sends each adjacent break separately', () => {
    const slots: QuickSlot[] = Array.from({ length: 19 }, (_, index) => ({
      kind: index > 0 && index <= 16 ? 'break' : 'game',
      start: formatClockMinute(480 + index * 5),
      end: formatClockMinute(485 + index * 5),
    }));
    expect(canSetQuickBreak(slots, 17)).toBe(false);
    expect(setQuickSlotKind(slots, 17, 'break')).toBe(slots);
    const checked = checkQuickSetup({ ...first, daySlots: [slots] }, 'days');
    expect(checked.ok && checked.value.days).toEqual([{
      date: first.firstDate, startMinute: 480, endMinute: 575,
      breaks: Array.from({ length: 16 }, (_, index) => ({ startMinute: 485 + 5 * index, durationMinutes: 5 })),
    }]);
    expect(checkQuickSetup({
      ...first, daySlots: [slots.map((slot, index) => index === 17 ? { ...slot, kind: 'break' } : slot)],
    }, 'days').ok).toBe(false);
  });

  it('rejects a gap, an overlap or a range outside the day', () => {
    for (const slots of [
      [{ ...DEFAULT_DAY_SLOTS[0], end: '11:00' }, ...DEFAULT_DAY_SLOTS.slice(1)],
      [{ ...DEFAULT_DAY_SLOTS[0], end: '13:00' }, ...DEFAULT_DAY_SLOTS.slice(1)],
      updateQuickSlotTime(DEFAULT_DAY_SLOTS, 2, 'end', '24:01'),
    ]) expect(checkQuickSetup({ ...first, daySlots: [slots] }, 'days').ok).toBe(false);
  });
});

describe('quick setup submission', () => {
  it('requires a visible name and sends only basic fields when skipping', () => {
    for (const name of ['', ' ', '　', '\u200b']) {
      expect(canSkipQuickSetup({ ...INITIAL_FIELDS, name })).toBe(false);
    }
    const fields = { ...INITIAL_FIELDS, name: ' 星芽盃 ', venue: ' 公園 ', courtCount: 8 };
    expect(canSkipQuickSetup(fields)).toBe(true);
    expect(checkQuickSetup(fields, 'name')).toEqual({
      ok: true, value: { name: '星芽盃', venue: '公園', courtCount: 0, days: [], divisions: [] },
    });
  });

  it('omits skipped questions and keeps a division estimate with no template', () => {
    const fields = {
      ...INITIAL_FIELDS, name: '星芽盃', skipped: ['days', 'courts'] as const,
      divisions: [{ ...newQuickDivision(1), name: '公開組', teamCount: '12' }],
    };
    expect(checkQuickSetup({ ...fields, skipped: [...fields.skipped] }, 'estimate')).toEqual({
      ok: true, value: {
        name: '星芽盃', venue: null, courtCount: 0, days: [],
        divisions: [{ name: '公開組', estimatedTeamCount: 12, templateId: null, dayNos: [] }],
      },
    });
    expect(checkQuickSetup({ ...fields, skipped: ['days', 'courts', 'divisions'] }, 'estimate'))
      .toMatchObject({ ok: true, value: { divisions: [] } });
  });

  const withDivisions = {
    ...INITIAL_FIELDS,
    name: '星芽盃',
    firstDate: '2028-02-29',
    daySlots: [DEFAULT_DAY_SLOTS, DEFAULT_DAY_SLOTS, DEFAULT_DAY_SLOTS],
    divisions: [
      { ...newQuickDivision(3), name: '公開組', teamCount: '12' },
      { ...newQuickDivision(3), name: '青年組' },
    ],
  };

  it('validates the divisions step before including any days in its payload', () => {
    const checked = checkQuickSetup(withDivisions, 'divisions');
    expect(checked.ok && checked.value.divisions.map(({ dayNos }) => dayNos)).toEqual([[], []]);
  });

  it('uses empty day numbers for every division when days were skipped', () => {
    const checked = checkQuickSetup({ ...withDivisions, skipped: ['days'] }, 'estimate');
    expect(checked.ok && checked.value.divisions.map(({ dayNos }) => dayNos)).toEqual([[], []]);
  });

  it('defaults to all payload days in order for each division in the complete flow', () => {
    const checked = checkQuickSetup({ ...withDivisions, answered: ['days', 'courts', 'divisions'] }, 'estimate');
    expect(checked.ok && checked.value.divisions.map(({ dayNos }) => dayNos)).toEqual([[1, 2, 3], [1, 2, 3]]);
  });

  it('keeps each division selection through date moves and updates it when days are added or removed', () => {
    const fields = {
      ...withDivisions,
      divisions: [
        { ...withDivisions.divisions[0], dayNos: [1, 3] },
        { ...withDivisions.divisions[1], dayNos: [3] },
      ],
    };
    const moved = changeQuickDayDate(fields, 0, '2028-03-03');
    expect(moved.divisions.map(({ dayNos }) => dayNos)).toEqual([[2, 3], [2]]);
    const added = addQuickDay(moved);
    expect(added.divisions.map(({ dayNos }) => dayNos)).toEqual([[2, 3, 4], [2, 4]]);
    const removed = removeQuickDay(removeQuickDay(added, 3), 2);
    expect(removed.divisions.map(({ dayNos }) => dayNos)).toEqual([[2], [2]]);
  });

  it('reorders the remaining cards after deleting a duplicate and keeps the original selected date', () => {
    const secondDaySlots = updateQuickSlotTime(DEFAULT_DAY_SLOTS, 2, 'end', '15:00');
    const fields = {
      ...withDivisions,
      firstDate: '2026-12-12',
      dayDates: ['2026-12-12', '2026-12-16', '2026-12-20'],
      daySlots: [DEFAULT_DAY_SLOTS, secondDaySlots, DEFAULT_DAY_SLOTS],
      divisions: [{ ...withDivisions.divisions[0], dayNos: [2] }],
    };

    const repeated = changeQuickDayDate(fields, 0, '2026-12-20');
    expect(repeated.dayDates).toEqual(['2026-12-20', '2026-12-16', '2026-12-20']);
    expect(repeated.divisions[0].dayNos).toEqual([2]);

    const remaining = removeQuickDay(repeated, 2);
    expect(remaining.dayDates).toEqual(['2026-12-16', '2026-12-20']);
    expect(remaining.daySlots).toEqual([secondDaySlots, DEFAULT_DAY_SLOTS]);
    expect(remaining.divisions[0].dayNos).toEqual([1]);
    expect(checkQuickSetup(remaining, 'estimate')).toMatchObject({
      ok: true, value: { days: [{ date: '2026-12-16', endMinute: 900 }, { date: '2026-12-20' }],
        divisions: [{ name: '公開組', dayNos: [1] }] },
    });
  });

  it('sends independent selections, leaves the last day selected, and sends [1] for one day', () => {
    const selected = toggleQuickDivisionDay(toggleQuickDivisionDay(withDivisions, 0, 1), 0, 3);
    expect(toggleQuickDivisionDay(selected, 0, 2)).toBe(selected);
    const checked = checkQuickSetup(selected, 'estimate');
    expect(checked.ok && checked.value.divisions.map(({ dayNos }) => dayNos)).toEqual([[2], [1, 2, 3]]);
    const oneDay = checkQuickSetup(removeQuickDay(removeQuickDay(selected, 2), 1), 'estimate');
    expect(oneDay.ok && oneDay.value.divisions.map(({ dayNos }) => dayNos)).toEqual([[1], [1]]);
  });

  it('disables submission while pending or invalid', () => {
    expect(canSubmitQuickSetup(true, true)).toBe(false);
    expect(canSubmitQuickSetup(false, false)).toBe(false);
    expect(canSubmitQuickSetup(false, true)).toBe(true);
  });
});
