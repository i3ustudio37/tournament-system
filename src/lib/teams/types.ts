/**
 * Team roster import — shared types.
 *
 * Parsing and validation are separated from the spreadsheet reader on purpose:
 * `validateRows` is a pure function over already-extracted cell values, so the
 * rules that decide what a tournament director sees can be tested without
 * building an .xlsx fixture for every case.
 *
 * The import never writes silently. It produces a preview the director confirms,
 * which is why every problem carries the row number they can see in Excel.
 */

import type { TeamStaff } from './staff';

/**
 * 一個**組別**最多幾隊。
 *
 * 這個數字沒有變，變的是它管的範圍：`0003_divisions.sql` 把
 * `unique (tournament_id, name)` 收窄成 `unique (division_id, name)` 之後，隊伍
 * 不跨組別，所以「最多幾隊」問的一直都是一個競賽最多幾隊——男子雙人 200 隊和女
 * 子三人 200 隊之間沒有任何互相排擠的理由。
 */
export const MAX_TEAMS = 200;

/**
 * 一個檔案、一場賽事最多幾隊。
 *
 * 為什麼需要第二個上限：整場賽事一份檔案之後，`MAX_TEAMS` 再也擋不住檔案的總長
 * 度——只要每個組別各 200 隊以內，欄位裡填幾個組別名稱就能生出幾個組別，列數沒有
 * 盡頭。這一條是那個洞的蓋子。
 *
 * 1000 這個數字的由來：實務上規模最大的全國性滾球賽事跑到十個組別已經很少見，而
 * 單一組別破百隊就要打上兩天，所以 1000 相當於「五個滿編組別」，比任何真實賽事都
 * 寬。同時它也還在「預覽表格畫得出來、一次 INSERT 送得完」的範圍內——上限的用處
 * 是讓失敗發生在有列號可講的預覽裡，而不是在一個逾時的寫入裡。
 */
export const MAX_EVENT_TEAMS = 1000;

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

/**
 * Bounds mirroring the database, so a bad cell is caught in the preview with a
 * row number rather than by Postgres with none.
 *
 * These MUST stay in step with the constraints in
 * `supabase/migrations/0001_init.sql`: `teams.seed` is `integer` (int4),
 * `length(name) <= 80`, `length(org) <= 120`. Validating here is not belt and
 * braces — the whole point of the preview is that the director never sees a
 * database error, because a database error cannot tell them which row to fix.
 */
export const MAX_SEED = 2147483647;
export const MAX_NAME_LENGTH = 80;
export const MAX_ORG_LENGTH = 120;
/** `divisions.name` 的 `length(name) <= 80`，見 `0003_divisions.sql`。 */
export const MAX_DIVISION_NAME_LENGTH = 80;

/**
 * Column headers in the downloadable template, in order.
 *
 * 組別排在最前面，而且是刻意的：一份檔案涵蓋整場賽事之後，一列最重要的問題不再是
 * 「這是誰」而是「這是誰、在哪一組」——兩個組別各有一支「一隊」是常態，隊名單獨
 * 看已經不足以指認一列。把它放在第一欄，主辦方從左往右填的順序就和這個事實一致。
 *
 * 之後是 #4 的欄位順序：單位、隊伍名稱、領隊、管理、教練、隊員1～4、種子序。舊範
 * 本的「隊名」仍然讀得懂，別名表在 `./headers.ts`；這裡只列寫出去的標題。
 * `headers.test.ts` 檢查它與 `TEAM_HEADERS` 一致。
 */
export const TEMPLATE_HEADERS = [
  '組別',
  '單位',
  '隊伍名稱',
  '領隊',
  '管理',
  '教練',
  '隊員1',
  '隊員2',
  '隊員3',
  '隊員4',
  '種子序',
] as const;

/** 預覽與錯誤訊息可能指向的欄位。 */
export type TeamColumnHeader = (typeof TEMPLATE_HEADERS)[number];

/** One row as read from the sheet, before validation. Everything is optional
 *  and untrusted — the sheet is user-authored. */
export interface RawTeamRow {
  /** 1-based row number *as shown in Excel*, so an error message can name it. */
  rowNumber: number;
  /** 組別欄的原文。空白（或整欄不存在）交給 `validateRows` 決定意思。 */
  division?: string;
  name?: string;
  org?: string;
  /** Raw cell value; may be a number, a numeric string, or junk. */
  seed?: string | number;
  /** 隊職員姓名的原文（M4）。整欄不存在時就是 `undefined`。 */
  leader?: string;
  manager?: string;
  coach?: string;
  member1?: string;
  member2?: string;
  member3?: string;
  member4?: string;
}

/**
 * `error` blocks the import. `warning` does not: the row is still importable,
 * but something in it will be dropped or altered, and the director should see
 * that before confirming.
 */
export type IssueSeverity = 'error' | 'warning';

export interface RowIssue {
  rowNumber: number;
  /** Which column the problem is in, for highlighting the cell. */
  column: TeamColumnHeader;
  severity: IssueSeverity;
  message: string;
}

/** A row that passed validation, normalised and ready to insert. Staff and
 *  member names are already trimmed, `null` when blank, members contiguous. */
export interface ValidTeamRow extends TeamStaff {
  rowNumber: number;
  /**
   * 這一列要進哪一個組別，已經解析成**一個確定的名字**。
   *
   * 對已經存在的組別，是資料庫裡存的那個寫法（而不是檔案裡的寫法），所以呼叫端
   * 用字串就能對回組別；對這次要一併建立的組別，是檔案裡第一次出現的寫法，也就
   * 是等一下會被寫進 `divisions.name` 的那個字串。兩種情況下，同名的列都拿到同
   * 一個字串——「男子雙人」和「男子 雙人」不會變成兩組。
   */
  divisionName: string;
  name: string;
  org: string | null;
  /** `null` when unseeded, or when a bad seed was dropped under a warning. */
  seed: number | null;
}

export interface ImportPreview {
  rows: ValidTeamRow[];
  issues: RowIssue[];
  /** True when no issue has severity `error`. Errors block; warnings do not. */
  importable: boolean;
  /**
   * 檔案提到、但這場賽事還沒有的組別，依第一次出現的順序。
   *
   * 不論主辦方有沒有勾「一併建立」都會列出來：沒勾的時候它是預覽裡那句「這場賽
   * 事沒有這個組別」的清單版本，讓主辦方一眼看出要打勾還是要改拼字；勾了的時候
   * 它就是確認之後真的會被建立的那幾個組別。
   */
  newDivisions: string[];
}
// The template's greyed-out example rows are dropped by the reader, before
// validation ever sees them, so there is deliberately no count of them here.
// Reporting it would mean threading a number out of the parse layer to tell the
// director that the examples they were told are ignored were in fact ignored.

/**
 * Append leaves existing teams in place; overwrite replaces the roster.
 *
 * Overwrite is refused once a schedule exists, because matches reference team
 * ids — replacing the roster would leave the draw pointing at teams that no
 * longer exist. The director must delete the schedule first, which is a
 * deliberate, visible act rather than a silent cascade.
 *
 * 一份檔案涵蓋整場賽事之後，「覆蓋」到底覆蓋掉什麼變成一個要講清楚的問題，而答案
 * 是：**只覆蓋檔案自己提到的組別**。檔案沒提到的組別原封不動。
 *
 * 理由是預覽。這個匯入唯一的安全機制就是「確認之前先看見會發生什麼事」，而檔案沒
 * 提到的組別，預覽裡沒有任何一列代表它們——把它們一起清空，等於做一件預覽在結構
 * 上不可能顯示的事。主辦方匯出男子雙人、在 Excel 裡改完再覆蓋回去，是這個功能最
 * 常見的用法；那一次操作絕不能順手清掉女子三人。
 *
 * 這也是為什麼 `importBlockReason` 只看檔案提到的組別有沒有賽制階段：會被刪的就
 * 只有那些組別。真的想清空一個組別的名單，路徑是刪掉那個組別（`deleteDivision`
 * 會連它的階段與賽程一起帶走），而不是用一個沒有提到它的檔案。
 */
export type ImportMode = 'append' | 'overwrite';
