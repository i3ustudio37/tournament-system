/**
 * 組別、比賽日與場地 — 共用型別。
 *
 * 這一層對應 `supabase/migrations/0003_divisions.sql` 建立的五張表：
 *
 *     tournaments ─┬─ divisions ─── division_courts ─── courts
 *                  │            └── division_days   ─── event_days
 *                  ├─ event_days
 *                  └─ courts
 *
 * 在這之前，「幾面場地、幾點開賽、什麼時候午休」是一個叫 `ScheduleSettings` 的
 * 物件，鏡射進每一個階段的 `stages.config` jsonb 裡。那個做法之所以存在，純粹是
 * 因為當時沒有欄位可以放它；它的代價是同一份設定有 N 份副本，而讀取要靠「拿階段
 * 順序最小、且讀得出來的那一份」這種規則把副本收斂回一份。
 *
 * 現在場地與比賽日是真正的資料列，所以那個鏡射整個退休了。**存下來的
 * `config.schedule` 一律忽略，不是沿用**——舊格式的 `breaks[].startMinute` 是
 * 「開賽後幾分鐘」，新的是「當天午夜起算幾分鐘」，沿用會安靜地把午休搬到傍晚。
 * 遷移檔已經把 `event_days.breaks` 換算成絕對時間了，階段裡那份是死資料。
 *
 * 純型別與純函式，沒有資料庫也沒有 React；I/O 在 `./repository.ts`。
 */

import type { Break, CourtSharing } from '@/lib/engine';

import type { DivisionRulesDetails } from './validate';

/**
 * 一個比賽日。
 *
 * `startMinute` / `endMinute` 是**當天**午夜起算的分鐘數，所以永遠落在
 * `[0, 1440]`；這一天在賽事中的位置由它在 `EventDay[]` 裡的索引決定，不由數字
 * 決定。這和引擎的 `ScheduleDay` 是同一套約定，翻譯只發生在
 * `toScheduleOptions`（`src/lib/stages/types.ts`）一個地方。
 */
export interface EventDay {
  id: string;
  /** `event_days.day_date`，ISO `YYYY-MM-DD`。 */
  date: string;
  /** `event_days.day_order`，1 起算。 */
  dayOrder: number;
  /** 場館開放的第一分鐘。09:00 = 540。 */
  startMinute: number;
  /** 半開區間的右端：比賽必須在這之前打完。整天 = 1440。 */
  endMinute: number;
  /**
   * 午休之類不能排比賽的時段。
   *
   * `startMinute` 是**當天午夜起算**的絕對時間，和引擎的 `Break` 完全一致，
   * 所以這裡不做任何換算——換算過一次的東西再換算一次就是錯的。
   */
  breaks: Break[];
}

/**
 * 一場賽事在還沒有人替它命名任何組別時，那個唯一的組別叫什麼。
 *
 * 出現在三個地方，而且必須是同一個字串：`0003_divisions.sql` step 2 幫每一場既有
 * 賽事回填的那一列、`ensureDefaultDivision` 替新賽事補的那一列，以及隊伍匯入在
 * 「這場賽事還沒有任何組別、檔案也沒有組別欄」時替主辦方填上的那個名字。三邊如果
 * 各寫各的，同一場賽事就會長出兩個意思一樣、名字不一樣的組別。
 */
export const DEFAULT_DIVISION_NAME = '預設組別';

/** 賽事層級場地池裡的一面場地。 */
export interface Court {
  id: string;
  /** 印在賽程表上的場地號碼，1 起算。 */
  courtNo: number;
  /** 選填的場地名稱，例如「中央球場」。號碼才是印出來的東西。 */
  name: string | null;
}

/**
 * 一個組別在某一天的時間覆寫（一列＝一段時段，`division_days` 的一列）。
 *
 * `null` 代表**沿用當天自己的時間**，而不是「和當天一樣」。這個分別是刻意的：
 * 複製一份當天的數字之後，就再也分不出「沒有覆寫」和「剛好覆寫成一樣」，於是
 * 場館把開放時間往前挪的時候，每個組別都還抱著舊的那個數字。
 *
 * 一天最多 4 段（`window_no` 1..4）。只有一段時兩邊都可以是 `null`（含只填一
 * 邊）；兩段以上時每段兩邊都有值、依開始時間排序、互不重疊也不相接——資料庫的
 * 延遲 trigger `division_days_windows_valid` 守住這條規則。
 */
export interface DivisionDayWindow {
  eventDayId: string;
  startMinute: number | null;
  endMinute: number | null;
}

/**
 * 一個組別（組別）。
 *
 * `courtNos` 與 `dayIndexes` 都是**子集**而不是獨佔：兩個組別可以列出同一面場
 * 地，排程器負責讓它們不撞在一起。`dayIndexes` 的索引是絕對的——只打第 2、3 天
 * 的組別寫 `[1, 2]`，重新從 0 編號會讓它的每一場比賽整整早一天。
 */
export interface Division {
  id: string;
  /** `divisions.division_order`，1 起算。組別之間的決定性 tie-break。 */
  divisionOrder: number;
  name: string;
  /** 這個組別可以使用的場地號碼，由小到大。 */
  courtNos: number[];
  /** 這個組別使用的比賽日，是 `EventSchedule.days` 的 0 起算索引，由小到大。 */
  dayIndexes: number[];
  /** 每一天的時間覆寫。沒有列在這裡的天，就是這個組別不打的天。 */
  dayWindows: DivisionDayWindow[];
  /**
   * 規程資訊（#14）：隊數上限、比賽型式、目標球距離。從資料庫讀出來的組別一定有
   * （`divisionFromRow`）；選填只是讓不碰規程的測試與 fixture 不必帶。
   */
  details?: DivisionRulesDetails;
}

/** 一場賽事的組別、比賽日與場地，一次讀齊。 */
export interface EventSchedule {
  days: EventDay[];
  courts: Court[];
  divisions: Division[];
  /**
   * 共用場地排法（#44）。`readEventSchedule` 不讀它（公開頁用 anon 呼叫，讀不到
   * 這兩欄）；主辦方端由 `readSchedulePolicy` 在同一個 revision 夾讀裡補上。省略＝
   * 一組先打完（現行）。
   */
  courtSharing?: CourtSharing;
}

/** 一段可以打球的時間，當天午夜起算的分鐘數。 */
export interface DayWindow {
  startMinute: number;
  endMinute: number;
}

/**
 * 某一天對某個組別實際開放的時段，可能有多段，依開始時間排序。
 *
 * 這就是「`null` 代表沿用」那條規則唯一的實作。`??` 而不是 `||`：覆寫成 0（也
 * 就是午夜開打）是合法的，用 `||` 會把它當成沒填。
 *
 * - `division` 傳 `null` 表示「整場賽事」——還沒有組別概念的呼叫端用的，見
 *   `toScheduleOptions`。此時得到的就是這一天自己的時間（一段）。
 * - 這一天沒有任何覆寫列：一段，場館當天起訖。
 * - 只有一列：一段，空的那一邊用場館當天時間補（與 SQL 的 `coalesce` 相同；
 *   只填一邊是現行合法資料）。
 * - 兩列以上：每列一段（資料庫保證兩邊都有值；萬一沒有，同樣用場館時間補）。
 *
 * 起訖顛倒的組合（一邊覆寫、一邊沿用）不在這裡擋下來，因為資料庫也擋不住它：
 * `division_days` 的 CHECK 只在兩個值都有覆寫時才成立。這裡照實回傳，排程器看
 * 到 `endMinute <= startMinute` 的一段就當它沒有任何時段——一個排不出東西的組
 * 別，比一個被悄悄挪到別的時間的組別好。
 */
export function divisionDayWindows(day: EventDay, division: Division | null): DayWindow[] {
  if (division === null) {
    return [{ startMinute: day.startMinute, endMinute: day.endMinute }];
  }

  const overrides = division.dayWindows.filter((window) => window.eventDayId === day.id);
  if (overrides.length === 0) {
    return [{ startMinute: day.startMinute, endMinute: day.endMinute }];
  }

  return overrides
    .map((override) => ({
      startMinute: override.startMinute ?? day.startMinute,
      endMinute: override.endMinute ?? day.endMinute,
    }))
    .sort((a, b) => a.startMinute - b.startMinute || a.endMinute - b.endMinute);
}

/**
 * 賽程表要畫出幾欄場地。
 *
 * 場地池裡**最大的號碼**，不是場地的數量。場館可能只借到 1、2、5 號場：數量是
 * 3，但賽程表非畫到第 5 欄不可，否則 5 號場的比賽整個消失。空的池子回傳 0，此
 * 時本來就沒有比賽可以畫。
 */
export function courtColumnCount(courts: readonly Court[]): number {
  return courts.reduce((max, court) => Math.max(max, court.courtNo), 0);
}
