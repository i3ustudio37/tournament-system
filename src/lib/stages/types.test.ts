import { describe, expect, it } from 'vitest';

import type { Court, Division, EventDay } from '@/lib/divisions/types';

import { toDivisionSchedule, toScheduleOptions } from './types';

/** 兩天的賽事，場地池是 1、2、5 號場——號碼刻意不連號。 */
const DAYS: EventDay[] = [
  {
    id: 'day-1',
    date: '2026-08-15',
    dayOrder: 1,
    startMinute: 9 * 60,
    endMinute: 21 * 60,
    breaks: [{ startMinute: 12 * 60, durationMinutes: 60, label: '午休' }],
  },
  {
    id: 'day-2',
    date: '2026-08-16',
    dayOrder: 2,
    startMinute: 8 * 60,
    endMinute: 18 * 60,
    breaks: [],
  },
];

const COURTS: Court[] = [1, 2, 5].map((courtNo) => ({
  id: `court-${courtNo}`,
  courtNo,
  name: null,
}));

const RESOURCES = { days: DAYS, courts: COURTS };

const DIVISION: Division = {
  id: 'div-1',
  divisionOrder: 2,
  name: '女子三人',
  courtNos: [2, 5],
  // 只打第 2 天。索引是絕對的，所以是 [1]，不是 [0]。
  dayIndexes: [1],
  dayWindows: [{ eventDayId: 'day-2', startMinute: 10 * 60, endMinute: null }],
};

describe('toScheduleOptions', () => {
  it('hands a multi-window day to the engine as segments, with the earliest start and latest end', () => {
    const division: Division = {
      ...DIVISION,
      dayWindows: [
        { eventDayId: 'day-2', startMinute: 13 * 60, endMinute: 15 * 60 },
        { eventDayId: 'day-2', startMinute: 8 * 60, endMinute: 10 * 60 },
      ],
    };

    expect(toScheduleOptions(RESOURCES, division).days[1]).toEqual({
      startMinute: 8 * 60,
      endMinute: 15 * 60,
      segments: [
        { startMinute: 8 * 60, endMinute: 10 * 60 },
        { startMinute: 13 * 60, endMinute: 15 * 60 },
      ],
      breaks: [],
    });
    expect(toScheduleOptions(RESOURCES, null).days[1]).not.toHaveProperty('segments');
  });

  it('builds the engine’s options straight out of the day and court rows', () => {
    expect(toScheduleOptions(RESOURCES, null)).toEqual({
      // 最大的號碼，不是場地的數量：5 號場不能因為號碼跳號就消失。
      courtCount: 5,
      dayOffsets: [0, 1440],
      days: [
        {
          startMinute: 9 * 60,
          endMinute: 21 * 60,
          breaks: [{ startMinute: 12 * 60, durationMinutes: 60, label: '午休' }],
        },
        { startMinute: 8 * 60, endMinute: 18 * 60, breaks: [] },
      ],
    });
  });

  it('includes the actual offset when a division uses only a day after a gap', () => {
    const days = [DAYS[0], { ...DAYS[1], date: '2026-08-23' }];
    expect(toScheduleOptions({ days, courts: COURTS }, DIVISION).dayOffsets).toEqual([0, 11_520]);
  });

  it('resolves each day against the division, inheriting what it did not override', () => {
    const options = toScheduleOptions(RESOURCES, DIVISION);

    // 第 2 天：開始被覆寫成 10:00，收場沿用當天的 18:00。
    expect(options.days[1]).toEqual({ startMinute: 10 * 60, endMinute: 18 * 60, breaks: [] });
  });

  it('keeps every day in the list even when the division does not play it', () => {
    const options = toScheduleOptions(RESOURCES, DIVISION);

    // 這個組別只打第 2 天，但第 1 天仍然在陣列裡。`dayIndexes` 的索引是對著這個
    // 陣列數的，抽掉沒打的日子會讓整個組別的時間往前挪一整天。
    expect(options.days).toHaveLength(2);
    expect(options.days[0].startMinute).toBe(9 * 60);
  });

  it('carries the day’s breaks through unchanged', () => {
    // `event_days.breaks` 已經是「當天午夜起算」的絕對時間，和引擎同一套約定，
    // 所以這裡不做任何換算。舊版在這裡加過一次 `dayStartMinute`；再加一次就是
    // 把午休往後推一個上午。
    expect(toScheduleOptions(RESOURCES, null).days[0].breaks).toEqual(DAYS[0].breaks);
  });

  it('yields no days and no courts for a tournament that has neither', () => {
    expect(toScheduleOptions({ days: [], courts: [] }, null)).toEqual({
      courtCount: 0,
      dayOffsets: [],
      days: [],
    });
  });
});

describe('toDivisionSchedule', () => {
  it('carries the division’s own courts, days and order', () => {
    const schedule = toDivisionSchedule(RESOURCES, DIVISION, []);

    expect(schedule.divisionId).toBe('div-1');
    expect(schedule.order).toBe(2);
    expect(schedule.courtNos).toEqual([2, 5]);
    expect(schedule.dayIndexes).toEqual([1]);
    expect(schedule.stages).toEqual([]);
  });

  it('carries the division’s own hours, because the shared options cannot', () => {
    // 整場賽事一次排的時候 `ScheduleOptions` 只有一份，那份是場館的；組別的時間
    // 覆寫只有這裡放得下。索引和 `options.days` 對齊，一天都不能少。
    expect(toDivisionSchedule(RESOURCES, DIVISION, []).days).toEqual(
      toScheduleOptions(RESOURCES, DIVISION).days,
    );
  });
});
