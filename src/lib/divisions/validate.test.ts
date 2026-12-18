import { describe, expect, it } from 'vitest';

import {
  BREAK_LABEL_MAX_LENGTH,
  COURT_NAME_MAX_LENGTH,
  DIVISION_NAME_MAX_LENGTH,
  END_OF_DAY_MINUTE,
  parseDivisionReorderDirection,
  parseScheduleRevision,
  parseResourceId,
  validateCourtName,
  validateCourtBatchInput,
  validateExpectedCourtName,
  batchCourtName,
  validateDivisionDeleteConfirmation,
  validateDivisionName,
  validateEventDayInput,
  validateExistingEventDayInput,
  validateEventDaySequence,
  validateDivisionResourceSelection,
  dayWindowSetError,
  collectDayWindowFields,
  divisionDayWindowsError,
  MAX_DIVISION_WINDOWS_PER_DAY,
  validateDivisionRulesDetails,
} from './validate';
import type { EventSchedule } from './types';
import { LIMITS } from '@/lib/stages/config';

describe('batch court and compare-and-set labels', () => {
  it('accepts bounded integer counts and keeps optional names optional', () => {
    expect(validateCourtBatchInput({ count: '2', name: ' 中央 ' })).toEqual({
      ok: true, value: { count: 2, name: '中央' },
    });
    expect(validateCourtBatchInput({ count: '1', name: '' })).toEqual({
      ok: true, value: { count: 1, name: null },
    });
    for (const count of ['0', '1.5', String(LIMITS.courts.max + 1)]) {
      expect(validateCourtBatchInput({ count, name: '' }).ok).toBe(false);
    }
  });

  it('validates each numbered label without requiring unique label text', () => {
    expect(batchCourtName('中央', 12)).toEqual({ ok: true, value: '中央 12' });
    expect(batchCourtName(null, 12)).toEqual({ ok: true, value: '球場 12' });
    expect(batchCourtName('x'.repeat(COURT_NAME_MAX_LENGTH), 12).ok).toBe(false);
  });

  it('preserves the exact expected old label for CAS', () => {
    expect(validateExpectedCourtName(' 舊名 ')).toEqual({ ok: true, value: ' 舊名 ' });
    expect(validateExpectedCourtName('')).toEqual({ ok: true, value: null });
    expect(validateExpectedCourtName({}).ok).toBe(false);
  });
});

const BASE_DAY = {
  start: '09:00',
  end: '18:00',
  breakEnabled: 'off',
  breakStart: '',
  breakMinutes: '',
  breakLabel: '',
};

function day(overrides: Partial<typeof BASE_DAY> & { date?: unknown } = {}) {
  return validateEventDayInput({ ...BASE_DAY, ...overrides });
}

describe('validateEventDayInput', () => {
  it('strictly validates the first-day calendar date when supplied', () => {
    expect(day({ date: '2028-02-29' })).toEqual({
      ok: true,
      value: { date: '2028-02-29', startMinute: 540, endMinute: 1080, breaks: [] },
    });
    expect(day({ date: '2027-02-29' }).ok).toBe(false);
    expect(day({ date: '2026-02-30' }).ok).toBe(false);
    expect(validateEventDayInput(BASE_DAY, { requireDate: true }).ok).toBe(false);
  });
  it.each([
    ['midnight opening', { start: '00:00', end: '00:01' }, { startMinute: 0, endMinute: 1 }],
    ['last minute opening', { start: '23:59', end: '24:00' }, { startMinute: 1439, endMinute: END_OF_DAY_MINUTE }],
    ['explicit end of day', { start: '09:00', end: '24:00' }, { startMinute: 540, endMinute: END_OF_DAY_MINUTE }],
    ['one-digit hour', { start: '9:00', end: '18:00' }, { startMinute: 540, endMinute: 1080 }],
    ['typed without a colon', { start: '0800', end: '2400' }, { startMinute: 480, endMinute: END_OF_DAY_MINUTE }],
    ['short typed hours', { start: '8', end: '1730' }, { startMinute: 480, endMinute: 1050 }],
  ])('%s', (_label, input, expected) => {
    const result = day(input);

    expect(result).toEqual({ ok: true, value: { ...expected, breaks: [] } });
  });

  it.each([
    ['missing start', { start: '' }],
    ['start at 24:00', { start: '24:00' }],
    ['start typed as 2400', { start: '2400' }],
    ['impossible typed time', { start: '2560' }],
    ['invalid start minute', { start: '12:60' }],
    ['missing end', { end: '' }],
    ['invalid end minute', { end: '18:60' }],
    ['end past midnight', { end: '24:01' }],
  ])('rejects %s', (_label, input) => {
    expect(day(input).ok).toBe(false);
  });

  it.each([
    ['equal', { start: '09:00', end: '09:00' }],
    ['before', { start: '09:01', end: '09:00' }],
    ['end before start at midnight', { start: '23:59', end: '00:00' }],
  ])('rejects an end that is %s the start', (_label, input) => {
    const result = day(input);

    expect(result).toEqual({ ok: false, error: expect.stringContaining('結束時間') });
  });

  it('accepts a break at both day boundaries when it fits', () => {
    expect(
      day({
        start: '09:00',
        end: '13:00',
        breakEnabled: 'on',
        breakStart: '09:00',
        breakMinutes: String(LIMITS.breakMinutes.min),
      }),
    ).toEqual({
      ok: true,
      value: {
        startMinute: 540,
        endMinute: 780,
        breaks: [{ startMinute: 540, durationMinutes: LIMITS.breakMinutes.min, label: '休息' }],
      },
    });

    expect(
      day({
        start: '09:00',
        end: '13:00',
        breakEnabled: 'true',
        breakStart: '09:00',
        breakMinutes: '240',
        breakLabel: ' 午休 ',
      }),
    ).toEqual({
      ok: true,
      value: {
        startMinute: 540,
        endMinute: 780,
        breaks: [{ startMinute: 540, durationMinutes: 240, label: '午休' }],
      },
    });
  });

  it.each([
    ['missing start', { breakStart: '' }],
    ['malformed start', { breakStart: '12:60' }],
    ['before day', { breakStart: '08:59' }],
    ['duration below bound', { breakStart: '12:00', breakMinutes: '4' }],
    ['duration above bound', { breakStart: '12:00', breakMinutes: '241' }],
    ['non-integer duration', { breakStart: '12:00', breakMinutes: '60.5' }],
    ['missing duration', { breakStart: '12:00', breakMinutes: '' }],
    ['past day end', { breakStart: '17:00', breakMinutes: '61' }],
    ['label too long', { breakStart: '12:00', breakMinutes: '60', breakLabel: 'x'.repeat(BREAK_LABEL_MAX_LENGTH + 1) }],
  ])('rejects a %s break', (_label, input) => {
    expect(day({ ...input, breakEnabled: 'on' }).ok).toBe(false);
  });

  it('does not create a partial break when the optional switch is off', () => {
    expect(day({ breakStart: '12:00', breakMinutes: '60', breakLabel: '午休' })).toEqual({
      ok: true,
      value: { startMinute: 540, endMinute: 1080, breaks: [] },
    });
  });
});

describe('validateCourtName', () => {
  it('trims a name and turns blank input into null', () => {
    expect(validateCourtName('  中央球場  ')).toEqual({ ok: true, value: '中央球場' });
    expect(validateCourtName('   ')).toEqual({ ok: true, value: null });
  });

  it('accepts and rejects the exact length boundary', () => {
    expect(validateCourtName('x'.repeat(COURT_NAME_MAX_LENGTH))).toEqual({
      ok: true,
      value: 'x'.repeat(COURT_NAME_MAX_LENGTH),
    });
    expect(validateCourtName('x'.repeat(COURT_NAME_MAX_LENGTH + 1)).ok).toBe(false);
  });

  it.each([null, undefined, 42, new File([], 'name.txt')])('rejects non-text input %p', (value) => {
    expect(validateCourtName(value).ok).toBe(false);
  });
});

describe('validateExistingEventDayInput', () => {
  const existing = (overrides: Partial<Parameters<typeof validateExistingEventDayInput>[0]> = {}) =>
    validateExistingEventDayInput({
      start: '09:00',
      end: '18:00',
      breakStarts: [],
      breakMinutes: [],
      breakLabels: [],
      ...overrides,
    });

  it('accepts no breaks and accepts 24:00 only as the day end', () => {
    expect(existing()).toEqual({
      ok: true,
      value: { startMinute: 540, endMinute: 1080, breaks: [] },
    });
    expect(existing({ end: '24:00' })).toMatchObject({
      ok: true,
      value: { endMinute: END_OF_DAY_MINUTE },
    });
    expect(existing({ start: '24:00', end: '24:00' }).ok).toBe(false);
  });

  it('sorts breaks, trims labels, defaults blanks, and permits touching boundaries', () => {
    expect(
      existing({
        start: '09:00',
        end: '13:00',
        breakStarts: ['12:00', '09:00', '10:00'],
        breakMinutes: ['60', '60', '120'],
        breakLabels: ['  午休  ', '', ' 上午休息 '],
      }),
    ).toEqual({
      ok: true,
      value: {
        startMinute: 540,
        endMinute: 780,
        breaks: [
          { startMinute: 540, durationMinutes: 60, label: '休息' },
          { startMinute: 600, durationMinutes: 120, label: '上午休息' },
          { startMinute: 720, durationMinutes: 60, label: '午休' },
        ],
      },
    });
  });

  it('accepts exactly 16 breaks and rejects a seventeenth', () => {
    const starts = Array.from({ length: 16 }, (_, index) => {
      const minute = 9 * 60 + index * 5;
      return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    });
    expect(
      existing({
        breakStarts: starts,
        breakMinutes: Array(16).fill('5'),
        breakLabels: Array(16).fill(''),
      }).ok,
    ).toBe(true);
    expect(
      existing({
        breakStarts: [...starts, '10:20'],
        breakMinutes: Array(17).fill('5'),
        breakLabels: Array(17).fill(''),
      }).ok,
    ).toBe(false);
  });

  it.each([
    [{ breakStarts: ['12:00'], breakMinutes: [], breakLabels: ['午休'] }, 'unequal arrays'],
    [{ breakStarts: ['12:00'], breakMinutes: ['60'], breakLabels: [] }, 'missing label entry'],
    [{ breakStarts: [new File([], 'x')], breakMinutes: ['60'], breakLabels: ['午休'] }, 'non-text start'],
    [{ breakStarts: ['12:00'], breakMinutes: [60], breakLabels: ['午休'] }, 'non-text duration'],
    [{ breakStarts: ['12:00'], breakMinutes: ['60'], breakLabels: [new File([], 'x')] }, 'non-text label'],
  ])('rejects %s', (...entry) => {
    expect(existing(entry[0]).ok).toBe(false);
  });

  it.each([
    [{ breakStarts: ['960'], breakMinutes: ['60'], breakLabels: [''] }, 'malformed start'],
    [{ breakStarts: ['12:60'], breakMinutes: ['60'], breakLabels: [''] }, 'invalid start'],
    [{ breakStarts: ['12:00'], breakMinutes: ['4'], breakLabels: [''] }, 'short duration'],
    [{ breakStarts: ['12:00'], breakMinutes: ['241'], breakLabels: [''] }, 'long duration'],
    [{ breakStarts: ['12:00'], breakMinutes: ['5.5'], breakLabels: [''] }, 'fractional duration'],
    [{ breakStarts: ['08:55'], breakMinutes: ['5'], breakLabels: [''] }, 'before opening'],
    [{ breakStarts: ['17:00'], breakMinutes: ['61'], breakLabels: [''] }, 'after closing'],
    [{ breakStarts: ['12:00'], breakMinutes: ['60'], breakLabels: ['x'.repeat(BREAK_LABEL_MAX_LENGTH + 1)] }, 'long label'],
    [{ breakStarts: ['12:00', '12:30'], breakMinutes: ['60', '30'], breakLabels: ['', ''] }, 'overlap'],
  ])('rejects a %s break', (overrides) => {
    expect(existing(overrides).ok).toBe(false);
  });
});

describe('validateDivisionName', () => {
  it('trims a required name', () => {
    expect(validateDivisionName('  公開組  ')).toEqual({ ok: true, value: '公開組' });
  });

  it.each(['', '   ', '\t\n'])('rejects blank input %p', (value) => {
    expect(validateDivisionName(value).ok).toBe(false);
  });

  it.each([null, undefined, 42, new File([], 'name.txt')])('rejects non-text input %p', (value) => {
    expect(validateDivisionName(value).ok).toBe(false);
  });

  it('accepts and rejects the exact database length boundary', () => {
    expect(validateDivisionName('x'.repeat(DIVISION_NAME_MAX_LENGTH))).toEqual({
      ok: true,
      value: 'x'.repeat(DIVISION_NAME_MAX_LENGTH),
    });
    expect(validateDivisionName('x'.repeat(DIVISION_NAME_MAX_LENGTH + 1)).ok).toBe(false);
  });
});

describe('parseResourceId', () => {
  const id = '3f0d5f4c-9c9a-4a1e-8f2b-0d1c2e3a4b5c';

  it('accepts a UUID in either case', () => {
    expect(parseResourceId(id)).toBe(id);
    expect(parseResourceId(id.toUpperCase())).toBe(id.toUpperCase());
  });

  it.each(['', ' ', 'abc', '3f0d5f4c-9c9a-4a1e-8f2b', "' or 1=1 --", null, 42])(
    'rejects malformed id %p',
    (value) => expect(parseResourceId(value)).toBeNull(),
  );
});

describe('validateDivisionResourceSelection', () => {
  const schedule: EventSchedule = {
    courts: [{ id: 'court-1', courtNo: 1, name: null }],
    days: [{ id: 'day-1', date: '2026-08-15', dayOrder: 1, startMinute: 540, endMinute: 1080, breaks: [] }],
    divisions: [{ id: 'division-1', divisionOrder: 1, name: '公開組', courtNos: [], dayIndexes: [], dayWindows: [] }],
  };

  const request = {
    revision: '3',
    courtIds: ['court-1'],
    dayIds: ['day-1'],
    dayOverrides: { 'day-1': { start: '', end: '' } },
  };

  it('normalises blank overrides to null and accepts in-day overrides', () => {
    expect(validateDivisionResourceSelection(request, schedule, 'division-1')).toEqual({
      ok: true,
      value: {
        revision: 3,
        courtIds: ['court-1'],
        dayWindows: [{ eventDayId: 'day-1', startMinute: null, endMinute: null }],
      },
    });
    expect(
      validateDivisionResourceSelection(
        { ...request, dayOverrides: { 'day-1': { start: '10:00', end: '17:00' } } },
        schedule,
        'division-1',
      ),
    ).toMatchObject({ ok: true, value: { dayWindows: [{ startMinute: 600, endMinute: 1020 }] } });
  });

  it.each([
    [{ ...request, courtIds: ['court-1', 'court-1'] }, 'duplicate court'],
    [{ ...request, dayIds: ['day-1', 'day-1'] }, 'duplicate day'],
    [{ ...request, courtIds: ['court-other'] }, 'unknown court'],
    [{ ...request, dayIds: ['day-other'] }, 'unknown day'],
  ])('rejects %s ids', (input) => {
    expect(validateDivisionResourceSelection(input, schedule, 'division-1').ok).toBe(false);
  });

  it('rejects an effective inverted mixed override', () => {
    expect(
      validateDivisionResourceSelection(
        { ...request, dayOverrides: { 'day-1': { start: '19:00', end: '' } } },
        schedule,
        'division-1',
      ).ok,
    ).toBe(false);
  });

  it.each([
    [{ start: '08:59', end: '' }, 'start before venue opening'],
    [{ start: '', end: '18:01' }, 'end after venue closing'],
    [{ start: '08:59', end: '24:00' }, 'both bounds exceeded'],
  ])('rejects an override with %s', (override) => {
    expect(
      validateDivisionResourceSelection(
        { ...request, dayOverrides: { 'day-1': override } },
        schedule,
        'division-1',
      ).ok,
    ).toBe(false);
  });
});

describe('validateDivisionResourceSelection with several windows per day', () => {
  // 場館 09:00–18:00。
  const schedule: EventSchedule = {
    courts: [{ id: 'court-1', courtNo: 1, name: null }],
    days: [
      { id: 'day-1', date: '2026-08-15', dayOrder: 1, startMinute: 540, endMinute: 1080, breaks: [] },
      { id: 'day-2', date: '2026-08-16', dayOrder: 2, startMinute: 540, endMinute: 1080, breaks: [] },
    ],
    divisions: [{ id: 'division-1', divisionOrder: 1, name: '公開組', courtNos: [], dayIndexes: [], dayWindows: [] }],
  };
  const request = (overrides: Record<string, unknown>) => ({
    revision: '3',
    courtIds: ['court-1'],
    dayIds: ['day-1', 'day-2'],
    dayOverrides: overrides as never,
  });

  it('accepts two and four windows on a day, next to a whole day', () => {
    expect(
      validateDivisionResourceSelection(
        request({
          'day-1': [{ start: '13:00', end: '15:00' }, { start: '09:00', end: '11:00' }],
          'day-2': [],
        }),
        schedule,
        'division-1',
      ),
    ).toEqual({
      ok: true,
      value: {
        revision: 3,
        courtIds: ['court-1'],
        dayWindows: [
          { eventDayId: 'day-1', startMinute: 780, endMinute: 900 },
          { eventDayId: 'day-1', startMinute: 540, endMinute: 660 },
          { eventDayId: 'day-2', startMinute: null, endMinute: null },
        ],
      },
    });

    const four = validateDivisionResourceSelection(
      request({
        'day-1': [
          { start: '09:00', end: '10:00' },
          { start: '11:00', end: '12:00' },
          { start: '13:00', end: '14:00' },
          { start: '15:00', end: '16:00' },
        ],
        'day-2': { start: '', end: '' },
      }),
      schedule,
      'division-1',
    );
    expect(four.ok && four.value.dayWindows).toHaveLength(5);
  });

  it('still accepts the single-object form, including only one side set', () => {
    expect(
      validateDivisionResourceSelection(
        request({ 'day-1': { start: '10:00', end: '' }, 'day-2': { start: '', end: '17:00' } }),
        schedule,
        'division-1',
      ),
    ).toMatchObject({
      ok: true,
      value: {
        dayWindows: [
          { eventDayId: 'day-1', startMinute: 600, endMinute: null },
          { eventDayId: 'day-2', startMinute: null, endMinute: 1020 },
        ],
      },
    });
    // 一段的陣列與單一物件同義，只填一邊仍然合法。
    expect(
      validateDivisionResourceSelection(request({ 'day-1': [{ start: '10:00', end: '' }] }), schedule, 'division-1'),
    ).toMatchObject({
      ok: true,
      value: {
        dayWindows: [
          { eventDayId: 'day-1', startMinute: 600, endMinute: null },
          { eventDayId: 'day-2', startMinute: null, endMinute: null },
        ],
      },
    });
  });

  it.each([
    [
      'overlapping windows',
      [{ start: '09:00', end: '11:00' }, { start: '10:30', end: '12:00' }],
      '時段 1、2 重疊，請調整時間。',
    ],
    [
      'touching windows',
      [{ start: '12:00', end: '14:00' }, { start: '10:00', end: '12:00' }],
      '時段 1、2 相接，請合併成一段。',
    ],
    [
      'touching windows numbered by input order',
      [{ start: '09:00', end: '10:00' }, { start: '15:00', end: '16:00' }, { start: '10:00', end: '11:00' }],
      '時段 1、3 相接，請合併成一段。',
    ],
    [
      'more than four windows',
      [
        { start: '09:00', end: '09:30' },
        { start: '10:00', end: '10:30' },
        { start: '11:00', end: '11:30' },
        { start: '12:00', end: '12:30' },
        { start: '13:00', end: '13:30' },
      ],
      '每個比賽日最多指定 4 段時段。',
    ],
    [
      'a whole day together with a window',
      [{ start: '', end: '' }, { start: '10:00', end: '12:00' }],
      '「整天」與指定時段不得同時使用，請移除空白的時段。',
    ],
    [
      'a blank start among several windows',
      [{ start: '', end: '10:00' }, { start: '13:00', end: '15:00' }],
      '有兩段以上時段時，每一段都要填開始與結束時間。',
    ],
    [
      'a blank end among several windows',
      [{ start: '09:00', end: '10:00' }, { start: '13:00', end: '' }],
      '有兩段以上時段時，每一段都要填開始與結束時間。',
    ],
    [
      'a reversed window among several',
      [{ start: '10:00', end: '09:00' }, { start: '13:00', end: '15:00' }],
      '組別在比賽日的結束時間必須晚於開始時間。',
    ],
    [
      'a window outside the venue hours',
      [{ start: '08:00', end: '10:00' }, { start: '13:00', end: '15:00' }],
      '組別時段必須完整落在比賽日的開放時間內。',
    ],
  ])('rejects %s', (_label, windows, error) => {
    expect(
      validateDivisionResourceSelection(request({ 'day-1': windows }), schedule, 'division-1'),
    ).toEqual({ ok: false, error });
  });

  it('rejects a malformed window entry', () => {
    expect(
      validateDivisionResourceSelection(request({ 'day-1': [null, { start: '10:00', end: '11:00' }] }), schedule, 'division-1').ok,
    ).toBe(false);
  });
});

describe('collectDayWindowFields', () => {
  const form = (entries: [string, string][]) => {
    const data = new FormData();
    for (const [name, value] of entries) data.append(name, value);
    return data;
  };

  it('collects the windows of each day in order and treats no field as 整天', () => {
    const data = form([
      ['dayWindow:d1:1:start', '13:00'], ['dayWindow:d1:1:end', '15:00'],
      ['dayWindow:d1:0:start', '08:00'], ['dayWindow:d1:0:end', '10:00'],
      ['dayWindow:d3:0:start', '09:00'],
    ]);
    expect(collectDayWindowFields(['d1', 'd2', 'd3'], data)).toEqual({
      d1: [{ start: '08:00', end: '10:00' }, { start: '13:00', end: '15:00' }],
      d2: [],
      d3: [{ start: '09:00', end: null }],
    });
  });

  it('keeps a fifth window so validation can refuse it', () => {
    const data = form([0, 1, 2, 3, 4].flatMap((n) => [
      [`dayWindow:d1:${n}:start`, `0${n}:00`], [`dayWindow:d1:${n}:end`, `0${n}:30`],
    ] as [string, string][]));
    expect(collectDayWindowFields(['d1'], data).d1).toHaveLength(5);
  });

  it('feeds validateDivisionResourceSelection: two windows, touching windows and the old field names', () => {
    const schedule = {
      days: [{ id: 'day-1', date: '2026-10-01', dayOrder: 1, startMinute: 480, endMinute: 1080, breaks: [] }],
      courts: [{ id: 'court-1', courtNo: 1, name: null }],
      divisions: [{ id: 'div-1', divisionOrder: 1, name: 'A', courtNos: [], dayIndexes: [], dayWindows: [] }],
    } as EventSchedule;
    const run = (entries: [string, string][]) => validateDivisionResourceSelection({
      revision: '3', courtIds: ['court-1'], dayIds: ['day-1'],
      dayOverrides: collectDayWindowFields(['day-1'], form(entries)),
    }, schedule, 'div-1');

    expect(run([
      ['dayWindow:day-1:0:start', '08:00'], ['dayWindow:day-1:0:end', '10:00'],
      ['dayWindow:day-1:1:start', '13:00'], ['dayWindow:day-1:1:end', '15:00'],
    ])).toMatchObject({ ok: true, value: { dayWindows: [
      { eventDayId: 'day-1', startMinute: 480, endMinute: 600 },
      { eventDayId: 'day-1', startMinute: 780, endMinute: 900 },
    ] } });
    expect(run([])).toMatchObject({ ok: true, value: { dayWindows: [{ eventDayId: 'day-1', startMinute: null, endMinute: null }] } });
    expect(run([
      ['dayWindow:day-1:0:start', '08:00'], ['dayWindow:day-1:0:end', '10:00'],
      ['dayWindow:day-1:1:start', '10:00'], ['dayWindow:day-1:1:end', '12:00'],
    ])).toEqual({ ok: false, error: '時段 1、2 相接，請合併成一段。' });
    // The pre-B3 names are no longer read: nothing submitted means 整天.
    expect(run([['dayStart:day-1', '09:00'], ['dayEnd:day-1', '10:00']]))
      .toMatchObject({ ok: true, value: { dayWindows: [{ startMinute: null, endMinute: null }] } });
  });
});

describe('dayWindowSetError and divisionDayWindowsError', () => {
  it('leaves zero or one window to the single-window rules', () => {
    expect(dayWindowSetError([])).toBeNull();
    expect(dayWindowSetError([{ startMinute: null, endMinute: null }])).toBeNull();
    expect(dayWindowSetError([{ startMinute: 600, endMinute: null }])).toBeNull();
    expect(dayWindowSetError([{ startMinute: null, endMinute: 900 }])).toBeNull();
  });

  it('accepts up to four separated windows', () => {
    expect(MAX_DIVISION_WINDOWS_PER_DAY).toBe(4);
    expect(
      dayWindowSetError([
        { startMinute: 540, endMinute: 600 },
        { startMinute: 601, endMinute: 660 },
        { startMinute: 720, endMinute: 780 },
        { startMinute: 840, endMinute: 900 },
      ]),
    ).toBeNull();
  });

  it('groups by day before checking', () => {
    expect(
      divisionDayWindowsError([
        { eventDayId: 'day-1', startMinute: 540, endMinute: 600 },
        { eventDayId: 'day-2', startMinute: 540, endMinute: 600 },
        { eventDayId: 'day-1', startMinute: 720, endMinute: 780 },
      ]),
    ).toBeNull();
    expect(
      divisionDayWindowsError([
        { eventDayId: 'day-1', startMinute: 540, endMinute: 600 },
        { eventDayId: 'day-2', startMinute: null, endMinute: null },
        { eventDayId: 'day-1', startMinute: 600, endMinute: 780 },
      ]),
    ).toBe('時段 1、2 相接，請合併成一段。');
  });
});

describe('destructive resource parsers', () => {
  it.each([['up', 'up'], ['down', 'down']])('accepts reorder direction %s', (raw, expected) => {
    expect(parseDivisionReorderDirection(raw)).toBe(expected);
  });

  it.each(['UP', 'left', '', ' up ', null, new File([], 'up')])(
    'rejects reorder direction %p',
    (raw) => expect(parseDivisionReorderDirection(raw)).toBeNull(),
  );

  it('requires the untrimmed confirmation to exactly equal the trusted name', () => {
    expect(validateDivisionDeleteConfirmation('公開組', '公開組')).toEqual({
      ok: true,
      value: '公開組',
    });
    expect(validateDivisionDeleteConfirmation(' 公開組', '公開組').ok).toBe(false);
    expect(validateDivisionDeleteConfirmation('公開組 ', '公開組').ok).toBe(false);
    expect(validateDivisionDeleteConfirmation(new File([], '公開組'), '公開組').ok).toBe(false);
  });
});

describe('parseScheduleRevision', () => {
  it.each([['0', 0], ['42', 42]])('accepts %s', (raw, expected) => {
    expect(parseScheduleRevision(raw)).toBe(expected);
  });
  it.each(['', '-1', '1.5', ' 1', String(Number.MAX_SAFE_INTEGER + 1), null, 3])(
    'rejects stale-token input %p',
    (raw) => expect(parseScheduleRevision(raw)).toBeNull(),
  );
});

describe('validateEventDaySequence', () => {
  it('anchors a new sequence to its own trusted first row', () => {
    expect(
      validateEventDaySequence([
        { date: '2026-08-20', dayOrder: 1 },
        { date: '2026-08-21', dayOrder: 2 },
      ]),
    ).toEqual({ nextDate: '2026-08-22', nextOrder: 3, ok: true });
  });

  it('rejects a sequence whose first row is not day one', () => {
    expect(validateEventDaySequence([{ date: '2026-08-20', dayOrder: 2 }]).ok).toBe(false);
  });
  it('allows gaps, handles leap dates and suggests no day after the last supported date', () => {
    expect(validateEventDaySequence([
      { dayOrder: 1, date: '2028-02-27' },
      { dayOrder: 2, date: '2028-02-29' },
    ])).toEqual({ ok: true, nextOrder: 3, nextDate: '2028-03-01' });
    expect(validateEventDaySequence([{ dayOrder: 1, date: '2100-12-31' }]))
      .toEqual({ ok: true, nextOrder: 2, nextDate: null });
  });

  it('accepts an empty existing sequence', () => {
    expect(validateEventDaySequence([])).toEqual({ ok: true, nextOrder: 1, nextDate: null });
  });

  it.each([
    ['wrong first order', [{ dayOrder: 2, date: '2026-08-15' }]],
    ['order gap', [{ dayOrder: 1, date: '2026-08-15' }, { dayOrder: 3, date: '2026-08-17' }]],
    ['reverse dates', [{ dayOrder: 1, date: '2026-08-16' }, { dayOrder: 2, date: '2026-08-15' }]],
    ['duplicate dates', [{ dayOrder: 1, date: '2026-08-16' }, { dayOrder: 2, date: '2026-08-16' }]],
  ])('refuses %s', (_label, days) => {
    expect(validateEventDaySequence(days).ok).toBe(false);
  });
});

describe('validateDivisionRulesDetails', () => {
  const none = { teamCap: null, playFormat: null, playFormatCustom: null, targetDistanceMin: null, targetDistanceMax: null };
  const check = (extra: object) => validateDivisionRulesDetails({ ...none, ...extra });

  it('accepts everything unset, and blank strings from a form as unset', () => {
    expect(validateDivisionRulesDetails(none)).toEqual({ ok: true, value: none });
    expect(
      validateDivisionRulesDetails({ teamCap: '', playFormat: '', playFormatCustom: '', targetDistanceMin: '', targetDistanceMax: '' }),
    ).toEqual({ ok: true, value: none });
    expect(validateDivisionRulesDetails({})).toEqual({ ok: true, value: none });
  });

  it('bounds the team cap to 2..512 integers, accepting numeric strings', () => {
    expect(check({ teamCap: 2 }).ok).toBe(true);
    expect(check({ teamCap: 512 }).ok).toBe(true);
    expect(check({ teamCap: '32' })).toMatchObject({ ok: true, value: { teamCap: 32 } });
    expect(check({ teamCap: 1 }).ok).toBe(false);
    expect(check({ teamCap: 513 }).ok).toBe(false);
    expect(check({ teamCap: 8.5 }).ok).toBe(false);
    expect(check({ teamCap: 'abc' })).toMatchObject({ ok: false, field: 'teamCap' });
  });

  it('accepts doubles and triples without custom text and rejects other formats', () => {
    expect(check({ playFormat: 'doubles' }).ok).toBe(true);
    expect(check({ playFormat: 'triples' }).ok).toBe(true);
    expect(check({ playFormat: 'singles' })).toMatchObject({ ok: false, field: 'playFormat' });
  });

  it('requires custom text for custom, and forbids it otherwise (including a null format)', () => {
    expect(check({ playFormat: 'custom', playFormatCustom: '混合 3 對 3' })).toMatchObject({
      ok: true,
      value: { playFormat: 'custom', playFormatCustom: '混合 3 對 3' },
    });
    expect(check({ playFormat: 'custom' })).toMatchObject({ ok: false, field: 'playFormatCustom' });
    expect(check({ playFormat: 'custom', playFormatCustom: '   ' }).ok).toBe(false);
    expect(check({ playFormat: 'doubles', playFormatCustom: '混合' })).toMatchObject({ ok: false, field: 'playFormatCustom' });
    expect(check({ playFormat: null, playFormatCustom: '混合' })).toMatchObject({ ok: false, field: 'playFormatCustom' });
  });

  it('limits the custom text to 20 characters with no control or bidi characters', () => {
    expect(check({ playFormat: 'custom', playFormatCustom: '字'.repeat(20) }).ok).toBe(true);
    expect(check({ playFormat: 'custom', playFormatCustom: '字'.repeat(21) }).ok).toBe(false);
    expect(check({ playFormat: 'custom', playFormatCustom: 'a‮b' }).ok).toBe(false);
    expect(check({ playFormat: 'custom', playFormatCustom: 'a\nb' }).ok).toBe(false);
    // Leading/trailing blanks are trimmed before storing.
    expect(check({ playFormat: 'custom', playFormatCustom: ' 混合 ' })).toMatchObject({
      ok: true,
      value: { playFormatCustom: '混合' },
    });
  });

  it('requires both distances or neither, 1..20, min <= max', () => {
    expect(check({ targetDistanceMin: 6, targetDistanceMax: 10 }).ok).toBe(true);
    expect(check({ targetDistanceMin: 8, targetDistanceMax: 8 }).ok).toBe(true);
    expect(check({ targetDistanceMin: 6 }).ok).toBe(false);
    expect(check({ targetDistanceMax: 6 }).ok).toBe(false);
    expect(check({ targetDistanceMin: 10, targetDistanceMax: 6 }).ok).toBe(false);
    expect(check({ targetDistanceMin: 0, targetDistanceMax: 6 }).ok).toBe(false);
    expect(check({ targetDistanceMin: 6, targetDistanceMax: 21 }).ok).toBe(false);
    expect(check({ targetDistanceMin: 1, targetDistanceMax: 20 }).ok).toBe(true);
    expect(check({ targetDistanceMin: 6.5, targetDistanceMax: 10 }).ok).toBe(false);
  });

  it('rejects extra and prototype keys and non-objects', () => {
    expect(check({ extra: 1 }).ok).toBe(false);
    expect(validateDivisionRulesDetails(JSON.parse('{"__proto__":{"teamCap":5}}')).ok).toBe(false);
    expect(validateDivisionRulesDetails(null).ok).toBe(false);
    expect(validateDivisionRulesDetails([]).ok).toBe(false);
  });
});
