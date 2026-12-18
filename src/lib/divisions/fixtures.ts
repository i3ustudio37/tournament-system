/**
 * 測試用的組別／比賽日／場地素材。
 *
 * 只有測試會匯入它。它是一個獨立的模組而不是某一個 `.test.ts` 裡的區域函式，因
 * 為排程、產生賽程、瑞士制與衝突偵測四份測試需要的是**同一場賽事**：四邊各自組
 * 一份，就會出現「這一份的第 1 天從 9 點開始、那一份從 8 點開始」這種只有在其中
 * 一個測試壞掉時才會發現的分歧。
 *
 * 純資料，沒有 Supabase、沒有 `server-only`，所以它不會把任何東西拖進正式產物。
 */

import type { Break } from '@/lib/engine';

import type { Court, Division, EventDay, EventSchedule } from './types';

export const FIXTURE_DIVISION_ID = 'div-1';
export const FIXTURE_DAY_ID = 'day-1';

/** 素材賽事的第一天；由呼叫端以受信任的 `event_days` 日期對齊。 */
export const FIXTURE_EVENT_DATE = '2026-08-15';

export interface FixtureOptions {
  /** 場地池的大小，號碼從 1 連號。 */
  courtCount?: number;
  /** 第一天的開賽時間，當天午夜起算的分鐘數。 */
  dayStartMinute?: number;
  /** 第一天的收場時間。預設 1440，也就是遷移檔回填的值。 */
  dayEndMinute?: number;
  breaks?: Break[];
  /** 第二天起的日子。多天的測試用得到。 */
  extraDays?: Omit<EventDay, 'id'>[];
}

export function fixtureCourts(count: number): Court[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `court-${index + 1}`,
    courtNo: index + 1,
    name: null,
  }));
}

export function fixtureDays(options: FixtureOptions = {}): EventDay[] {
  const first: EventDay = {
    id: FIXTURE_DAY_ID,
    date: FIXTURE_EVENT_DATE,
    dayOrder: 1,
    startMinute: options.dayStartMinute ?? 9 * 60,
    endMinute: options.dayEndMinute ?? 1440,
    breaks: options.breaks ?? [],
  };

  return [
    first,
    ...(options.extraDays ?? []).map((day, index) => ({ id: `day-${index + 2}`, ...day })),
  ];
}

/**
 * 一個拿到全部場地與全部日子、沒有任何時間覆寫的組別。
 *
 * 也就是 `0003_divisions.sql` step 5 幫每一場既有賽事建出來的那一個，所以拿它跑
 * 出來的賽程，就是加入組別維度之前的賽程。
 */
export function fixtureDivision(days: readonly EventDay[], courts: readonly Court[]): Division {
  return {
    id: FIXTURE_DIVISION_ID,
    divisionOrder: 1,
    name: '預設組別',
    courtNos: courts.map((court) => court.courtNo),
    dayIndexes: days.map((_unused, index) => index),
    dayWindows: days.map((day) => ({
      eventDayId: day.id,
      startMinute: null,
      endMinute: null,
    })),
  };
}

/**
 * 同一場賽事裡的另一個組別。
 *
 * `courtNos` 一定要自己指定，因為多組別測試要問的正是「兩個組別共用同一批場地
 * 時會怎樣」——預設成全部或預設成互斥，都會讓那個問題消失。`dayIndexes` 省略就
 * 是每一天都打。
 */
export function fixtureDivisionWith(
  days: readonly EventDay[],
  input: {
    id: string;
    name: string;
    divisionOrder: number;
    courtNos: number[];
    dayIndexes?: number[];
  },
): Division {
  const dayIndexes = input.dayIndexes ?? days.map((_unused, index) => index);

  return {
    id: input.id,
    divisionOrder: input.divisionOrder,
    name: input.name,
    courtNos: [...input.courtNos].sort((x, y) => x - y),
    dayIndexes: [...dayIndexes].sort((x, y) => x - y),
    // 只列出這個組別真的要打的那幾天，而且不覆寫時間——`division_days` 沒有那一
    // 列就代表這個組別不打那一天。
    dayWindows: dayIndexes.map((index) => ({
      eventDayId: days[index].id,
      startMinute: null,
      endMinute: null,
    })),
  };
}

/** 一整份 `EventSchedule`：日子、場地，以及吃下全部的那一個組別。 */
export function fixtureSchedule(options: FixtureOptions = {}): EventSchedule {
  const days = fixtureDays(options);
  const courts = fixtureCourts(options.courtCount ?? 3);

  return { days, courts, divisions: [fixtureDivision(days, courts)] };
}
