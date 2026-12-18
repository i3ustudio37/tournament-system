import { describe, expect, it } from 'vitest';

import {
  courtColumnCount,
  divisionDayWindows,
  type Court,
  type Division,
  type EventDay,
} from './types';

const DAY: EventDay = {
  id: 'day-1',
  date: '2026-08-15',
  dayOrder: 1,
  // 場館：09:00 – 21:00。
  startMinute: 9 * 60,
  endMinute: 21 * 60,
  breaks: [{ startMinute: 12 * 60, durationMinutes: 60, label: '午休' }],
};

function division(
  windows: { startMinute: number | null; endMinute: number | null }[],
): Division {
  return {
    id: 'div-1',
    divisionOrder: 1,
    name: '男子雙人',
    courtNos: [1, 2],
    dayIndexes: [0],
    dayWindows: windows.map((window) => ({ eventDayId: DAY.id, ...window })),
  };
}

describe('divisionDayWindows', () => {
  it('is one window of venue hours when the division has no row for the day', () => {
    expect(divisionDayWindows(DAY, division([]))).toEqual([{ startMinute: 9 * 60, endMinute: 21 * 60 }]);
  });

  it('is the venue’s own hours when there is no division at all', () => {
    expect(divisionDayWindows(DAY, null)).toEqual([{ startMinute: 9 * 60, endMinute: 21 * 60 }]);
  });

  it('treats a single row with both sides null as the whole day', () => {
    expect(divisionDayWindows(DAY, division([{ startMinute: null, endMinute: null }]))).toEqual([
      { startMinute: 9 * 60, endMinute: 21 * 60 },
    ]);
  });

  it('fills a single one-sided row from the venue (same as the SQL coalesce)', () => {
    expect(divisionDayWindows(DAY, division([{ startMinute: 11 * 60, endMinute: null }]))).toEqual([
      { startMinute: 11 * 60, endMinute: 21 * 60 },
    ]);
    expect(divisionDayWindows(DAY, division([{ startMinute: null, endMinute: 17 * 60 }]))).toEqual([
      { startMinute: 9 * 60, endMinute: 17 * 60 },
    ]);
  });

  it('returns every window of the day, sorted by start', () => {
    expect(
      divisionDayWindows(
        DAY,
        division([
          { startMinute: 13 * 60, endMinute: 15 * 60 },
          { startMinute: 9 * 60, endMinute: 11 * 60 },
          { startMinute: 17 * 60, endMinute: 18 * 60 },
        ]),
      ),
    ).toEqual([
      { startMinute: 9 * 60, endMinute: 11 * 60 },
      { startMinute: 13 * 60, endMinute: 15 * 60 },
      { startMinute: 17 * 60, endMinute: 18 * 60 },
    ]);
  });

  it('keeps another day’s windows out', () => {
    const other: Division = {
      ...division([{ startMinute: 9 * 60, endMinute: 10 * 60 }]),
      dayWindows: [
        { eventDayId: DAY.id, startMinute: 9 * 60, endMinute: 10 * 60 },
        { eventDayId: 'day-2', startMinute: 6 * 60, endMinute: 8 * 60 },
      ],
    };

    expect(divisionDayWindows(DAY, other)).toEqual([{ startMinute: 9 * 60, endMinute: 10 * 60 }]);
  });

  it('treats midnight as an override rather than as “not set”', () => {
    // 0 是合法的覆寫值。用 `||` 而不是 `??` 會把它當成沒填，於是這個組別會被悄
    // 悄挪到 09:00 開始。
    expect(divisionDayWindows(DAY, division([{ startMinute: 0, endMinute: null }]))).toEqual([
      { startMinute: 0, endMinute: 21 * 60 },
    ]);
  });

  it('passes an inverted combination through rather than repairing it', () => {
    // 一邊覆寫、一邊沿用時資料庫的 CHECK 管不到；排程器會把這一段當成沒有時段。
    expect(divisionDayWindows(DAY, division([{ startMinute: 22 * 60, endMinute: null }]))).toEqual([
      { startMinute: 22 * 60, endMinute: 21 * 60 },
    ]);
  });
});

describe('courtColumnCount', () => {
  it('counts up to the highest number, not the number of courts', () => {
    // 只借到 1、2、5 號場：數量是 3，但賽程表非畫到第 5 欄不可。
    const courts: Court[] = [1, 2, 5].map((courtNo) => ({
      id: `c${courtNo}`,
      courtNo,
      name: null,
    }));

    expect(courtColumnCount(courts)).toBe(5);
  });

  it('is 0 for an empty pool', () => {
    expect(courtColumnCount([])).toBe(0);
  });
});
