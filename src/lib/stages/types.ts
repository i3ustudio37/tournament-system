/**
 * Stage configuration and scheduling — shared types.
 *
 * The engine owns `StageConfig`, `TimeConfig` and friends (see
 * `src/lib/engine/types.ts`); nothing here redefines them. What this module adds
 * is the layer between that contract and the database: the row shape a stage
 * takes in `stages`, the tournament-wide scheduling settings, and the
 * placeholder entrants a later stage is drawn with before it is known who
 * qualified.
 */

import type {
  CourtSharing,
  DivisionSchedule,
  ScheduleOptions,
  StageConfig,
  StageFormat,
  StageSchedule,
  Team,
} from '@/lib/engine';
import type { Court, Division, EventDay } from '@/lib/divisions/types';
import { courtColumnCount, divisionDayWindows } from '@/lib/divisions/types';

/** 賽事層級的共用資源：比賽日與場地池。兩者都是 `0003_divisions.sql` 的真資料列。 */
export interface EventResources {
  days: readonly EventDay[];
  courts: readonly Court[];
  /**
   * 共用場地排法（#44）。省略＝一組先打完（現行）。自己組 `{ days, courts }` 的地
   * 方要記得帶上它，否則設定會被默默丟掉——`court-sharing-propagation.test.ts` 守著。
   */
  courtSharing?: CourtSharing;
}

export function eventDayOffsets(days: readonly Pick<EventDay, 'date'>[]): number[] {
  const first = Date.parse(`${days[0]?.date}T00:00:00Z`);
  return days.map(({ date }) => (Date.parse(`${date}T00:00:00Z`) - first) / 60_000);
}

/**
 * 賽事的比賽日與場地，換成引擎的 `ScheduleOptions`。
 *
 * 這裡是**唯一**的翻譯點，一直都是。變的是輸入：以前是鏡射在
 * `stages.config.schedule` 裡的一份設定，現在是 `event_days` 與 `courts` 兩張
 * 表。三個呼叫端因此完全不必知道那個鏡射曾經存在。
 *
 * 兩件事值得說清楚：
 *
 *  - `courtCount` 取的是場地池裡**最大的號碼**，不是場地的數量。它在引擎裡的角
 *    色是上限（`courtNos` 會被過濾到 `1..courtCount`），而場地號碼不保證連續
 *    ——場館可能只借到 1、2、5 號場，此時數量是 3、上限必須是 5，用數量會讓
 *    5 號場整個消失。
 *
 *  - 每一天的起訖時間是**這個組別的**，不是場館的：`divisionDayWindows` 負責
 *    「`division_days` 的 NULL 代表沿用當天自己的時間」那條規則。天數與索引仍然
 *    是整場賽事的，一天都不少——索引是絕對的，把沒打的那幾天抽掉會讓組別的時間
 *    整個往前挪。`division` 傳 `null` 表示整場賽事，得到的就是場館自己的時間。
 */
export function toScheduleOptions(
  resources: EventResources,
  division: Division | null,
): ScheduleOptions & { dayOffsets: number[] } {
  return {
    courtCount: courtColumnCount(resources.courts),
    dayOffsets: eventDayOffsets(resources.days),
    ...(resources.courtSharing === undefined ? {} : { courtSharing: resources.courtSharing }),
    days: resources.days.map((day) => {
      // `division = null`（整場賽事）一律是場館當天一段，不帶 `segments`。
      if (division === null) {
        return { startMinute: day.startMinute, endMinute: day.endMinute, breaks: day.breaks };
      }

      // 組別一天可能有多段：`segments` 逐段交給引擎，`startMinute`／`endMinute`
      // 仍是當天最早起、最晚訖。段已依開始時間排序。
      const windows = divisionDayWindows(day, division);

      // 只有一段時不帶 `segments`：就是 `[startMinute, endMinute)`，與沒有這個欄位時
      // 完全相同，輸出形狀也維持舊樣子。
      return {
        startMinute: Math.min(...windows.map((w) => w.startMinute)),
        endMinute: Math.max(...windows.map((w) => w.endMinute)),
        ...(windows.length > 1 ? { segments: windows } : {}),
        breaks: day.breaks,
      };
    }),
  };
}

/**
 * 一個組別的階段鏈，換成引擎的 `DivisionSchedule`。
 *
 * 一次一個組別，但**呼叫端可以做很多份丟進同一次 `scheduleMatches`**，而且整場
 * 賽事一起排的時候必須這樣做：場地是賽事層級的共用池，一個組別一個組別分開排，
 * 第二個組別會排到第一個組別已經佔走的場地上。
 *
 * `days` 是這個組別自己的每日起訖時間。它不能省略成「排程器去讀
 * `ScheduleOptions`」，因為整場賽事一起排的時候 `ScheduleOptions` 只有一份，那
 * 份只能是場館的時間；組別的覆寫沒有別的地方放。`toScheduleOptions(resources,
 * division)` 已經把「`division_days` 的 NULL 代表沿用當天自己的時間」那條規則解
 * 掉了，所以這裡直接拿它的 `days`——同一條規則不寫第二遍。
 */
export function toDivisionSchedule(
  resources: EventResources,
  division: Division,
  stages: StageSchedule[],
): DivisionSchedule {
  return {
    divisionId: division.id,
    order: division.divisionOrder,
    courtNos: [...division.courtNos],
    dayIndexes: [...division.dayIndexes],
    days: toScheduleOptions(resources, division).days,
    stages,
  };
}

export type StageStatus = 'draft' | 'active' | 'complete';

/** `matches.status`. Mirrors the `match_status` enum in the migrations. */
export type MatchStatus = 'pending' | 'playing' | 'done';

/** One row of `stages`, with `config` already narrowed to the engine's shape. */
export interface StageRecord {
  id: string;
  /**
   * `stages.division_id`。
   *
   * 階段屬於組別而不是賽事，而且 `stage_order` 的唯一性也跟著搬到組別裡了：
   * 男子雙人和女子三人各自有自己的第 1 階段。刪除後的重編號與上下移動因此都必
   * 須先分組再動——見 `./reorder.ts`。
   */
  divisionId: string;
  stageOrder: number;
  name: string;
  format: StageFormat;
  config: StageConfig;
  status: StageStatus;
}

/** One row of `matches`, in the shape the stages UI reads. */
export interface MatchRecord {
  id: string;
  stageId: string;
  matchKey: string;
  roundNo: number;
  groupNo: number | null;
  teamAId: string | null;
  teamBId: string | null;
  scoreA: number | null;
  scoreB: number | null;
  matchNo: number | null;
  courtNo: number | null;
  scheduledAt: string | null;
  actualStartedAt?: string | null;
  exactTime: boolean;
  conditional: boolean;
  status: MatchStatus;
}

/**
 * Team id prefix for a slot that is reserved but not yet filled.
 *
 * A stage after the first is drawn before anyone has qualified for it. The draw
 * itself does not depend on *who* qualifies — a six-team double-elimination
 * bracket has the same shape and therefore the same `match_key`s whoever fills
 * it — so the bracket is generated against this many placeholder entrants and
 * persisted with both team columns null. Filling them in when the previous
 * stage completes is a separate task, and it can key off `match_key` because
 * regeneration produced the same keys.
 *
 * The prefix is not a UUID, so a placeholder can never be mistaken for a roster
 * team id, and `isPlaceholderTeamId` is the only thing that decides which
 * column value reaches the database.
 */
export const PLACEHOLDER_TEAM_PREFIX = 'adv:';

export function isPlaceholderTeamId(id: string): boolean {
  return id.startsWith(PLACEHOLDER_TEAM_PREFIX);
}

/** `count` stand-in entrants for a stage whose qualifiers are not known yet. */
export function placeholderEntrants(count: number): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `${PLACEHOLDER_TEAM_PREFIX}${index + 1}`,
    name: `晉級 ${index + 1}`,
    org: null,
    seed: index + 1,
  }));
}
