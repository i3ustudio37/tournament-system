/**
 * Team roster import — validation.
 *
 * Pure: no ExcelJS, no I/O. Takes the cell values the reader extracted and
 * decides what the tournament director sees before anything is written.
 *
 * Two principles shape the rules below:
 *
 *   1. A problem with the *identity* of a team (its name) is an `error`, because
 *      importing it would create a roster the director did not intend.
 *   2. A problem with the *seed* is a `warning`: the seed is dropped and the row
 *      still imports. Blocking a 60-team upload over one mistyped seed would
 *      push the director back to retyping names by hand, which is the failure
 *      mode this whole feature exists to remove.
 *
 * 組別加進來之後多了第三條，而它其實是第一條的延伸：**每一條關於重複的規則都是組
 * 別內的規則**。隊伍不跨組別（`0003_divisions.sql` 把三個唯一鍵都收窄到
 * `division_id` 上了），所以「這個隊名重複了嗎」這個問題，在沒有指定組別之前根本
 * 沒有答案。男子雙人和女子三人各報一支「台北磐石」是完全正常的一份名單，把它擋下
 * 來是這一層自己發明的限制，資料庫從來沒有這樣要求過。
 */

import { DEFAULT_DIVISION_NAME } from '@/lib/divisions/types';

import {
  EMPTY_TEAM_STAFF,
  TEAM_STAFF_FIELDS,
  TEAM_STAFF_HEADERS,
  normalizeTeamStaff,
  teamStaffMessage,
  type TeamStaff,
} from './staff';
import {
  MAX_DIVISION_NAME_LENGTH,
  MAX_EVENT_TEAMS,
  MAX_NAME_LENGTH,
  MAX_ORG_LENGTH,
  MAX_SEED,
  MAX_TEAMS,
  TEMPLATE_HEADERS,
  type ImportPreview,
  type RawTeamRow,
  type RowIssue,
  type TeamColumnHeader,
  type ValidTeamRow,
} from './types';
import { TEAM_HEADERS } from './headers';

const {
  division: COLUMN_DIVISION,
  name: COLUMN_NAME,
  org: COLUMN_ORG,
  seed: COLUMN_SEED,
} = TEAM_HEADERS;

/** Zero-width characters that render as nothing in Excel but are not
 *  whitespace to `.trim()` and are not stripped by Postgres `btrim`: ZWSP,
 *  ZWNJ, ZWJ and the UTF-8 BOM (U+FEFF). A name made only of these looks
 *  blank in the spreadsheet and must be treated as blank here too. */
const ZERO_WIDTH_PATTERN = /[​‌‍﻿]/gu;

function stripZeroWidth(value: string): string {
  return value.replace(ZERO_WIDTH_PATTERN, '');
}

/** Column order, used to break ties when sorting issues within one row:
 *  the template's own order. */
const COLUMN_ORDER = new Map<TeamColumnHeader, number>(
  TEMPLATE_HEADERS.map((header, index) => [header, index]),
);

/**
 * Key used to decide whether two names are "the same team".
 *
 * Names arrive pasted from Word and from a dozen different mail clients, so the
 * comparison is deliberately forgiving: case is ignored, every run of
 * whitespace — including the ideographic space U+3000 that Chinese IMEs emit and
 * the non-breaking spaces Word leaves behind — collapses to a single ASCII
 * space, zero-width characters are dropped, and the string is Unicode-normalised
 * to NFC so a macOS paste (which decomposes accents into NFD) matches the same
 * name typed elsewhere. The *stored* name keeps whatever the director typed;
 * only the comparison is normalised.
 */
function nameKey(value: string): string {
  return stripZeroWidth(value)
    .normalize('NFC')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLowerCase();
}

/**
 * 組別名稱的比對鍵，用的是和隊名同一套寬容規則。
 *
 * 同一套，而且必須是同一套。組別名稱和隊名來自同一個格子、同一次貼上、同一個輸入
 * 法；如果「男子雙人」和「男子　雙人」在隊名欄算同一個、在組別欄算兩個，主辦方會
 * 得到一份看起來完全正確、卻被切成兩組的名單——而且要一直到排賽程時才會發現。
 */
function divisionKey(value: string): string {
  return nameKey(value);
}

function text(value: string | number | undefined): string {
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

/**
 * A seed is usable only if it is a positive whole number within Postgres's
 * int4 range (`teams.seed` is `integer`). Anything else — text, zero,
 * negative, decimal, out of range — is a mistake we can recover from by
 * dropping it.
 *
 * String input is accepted only when every character is a digit, with at most
 * one decimal point whose fractional part is also digits — "3", "07", "1.0".
 * `Number()` alone is not enough: it also parses hex ("0x10"), exponential
 * notation ("1e3") and an explicit sign ("+2") as numbers, and none of those
 * are what a director meant to type into a seed column. A trailing ".0" is
 * still accepted because a spreadsheet stores a whole number typed into a
 * float-typed cell exactly that way; `Number.isInteger` below is what rejects
 * a genuine fraction like "2.5".
 */
function parseSeed(value: string | number | undefined): number | null {
  if (value === undefined || value === null) return null;

  let raw: number;
  if (typeof value === 'number') {
    raw = value;
  } else {
    const trimmed = value.trim();
    if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
    raw = Number(trimmed);
  }

  if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw < 1 || raw > MAX_SEED) return null;
  return raw;
}

/** Blank rows are normal at the bottom of a spreadsheet; they are not an error. */
function isBlankRow(row: RawTeamRow): boolean {
  return (
    text(row.division) === '' &&
    text(row.name) === '' &&
    text(row.org) === '' &&
    text(row.seed) === '' &&
    TEAM_STAFF_FIELDS.every((field) => text(row[field]) === '')
  );
}

/**
 * 一個**已經存在**的組別，以及它現在的名單。
 *
 * `existingNames` 是這個組別目前的隊名，用來擋附加匯入的撞名。覆寫的時候呼叫端傳
 * 空陣列——那些隊伍即將被刪掉，和一支要刪的隊伍撞名不算撞名。
 */
export interface DivisionRoster {
  /** 資料庫裡存的組別名稱。預覽與錯誤訊息引用的就是這個寫法。 */
  name: string;
  existingNames: readonly string[];
}

export interface ValidationContext {
  /** 這場賽事目前的組別，依 `division_order`。 */
  divisions: readonly DivisionRoster[];
  /**
   * 檔案裡沒見過的組別要不要當成「連同這次匯入一起建立」。
   *
   * 預設 `false`：認不出來的組別是一個**錯誤**，而且是帶著 Excel 列號的錯誤，因
   * 為它九成九是拼錯或多打了一個空格，而不是主辦方真的想在匯入名單的同時開一個
   * 新競賽。要開新組別是一個明確的決定，所以它由畫面上一個明確的勾選帶進來。
   */
  createMissingDivisions?: boolean;
}

/** 一列解析出來的歸屬。`known` 為 false 代表這個組別還不存在。 */
interface DivisionTarget {
  /** 正規化之後的名字：已存在的組別用資料庫的寫法，新的用檔案裡第一次的寫法。 */
  name: string;
  key: string;
  known: boolean;
  /**
   * 這個組別是系統替主辦方填上的，不是他們寫的。
   *
   * 只有一種情況：這場賽事一個組別都還沒有，檔案也沒有組別欄。那時候「哪一組」
   * 只有一個可能的答案，而 `ensureDefaultDivision` 本來就會在寫入前補上同名的那
   * 一列，所以這裡不該逼主辦方去勾一個「建立新組別」——那個組別對他們而言根本不
   * 是新的，是這個系統的實作細節。
   */
  implicit: boolean;
}

/** 一列連不上任何組別：這場賽事有好幾組，而這一列沒說是哪一組。 */
type Resolution = DivisionTarget | { ambiguous: true };

function isAmbiguous(resolution: Resolution): resolution is { ambiguous: true } {
  return 'ambiguous' in resolution;
}

export function validateRows(
  rows: RawTeamRow[],
  { divisions, createMissingDivisions = false }: ValidationContext,
): ImportPreview {
  const issues: RowIssue[] = [];
  const candidates = rows.filter((row) => !isBlankRow(row));

  const knownByKey = new Map(divisions.map((division) => [divisionKey(division.name), division]));

  /**
   * 檔案帶進來的新組別，鍵 → 第一次出現的寫法。
   *
   * 「第一次出現的寫法勝出」是這裡唯一的規則，而且是先跑完一遍才開始判斷的：否則
   * 第 5 列的「男子雙人」和第 40 列的「男子 雙人」會不會合併，要看哪一列先被處
   * 理，而那不是主辦方能預期的事。
   */
  const pendingByKey = new Map<string, string>();

  for (const row of candidates) {
    const raw = text(row.division);
    if (raw === '') continue;

    const key = divisionKey(raw);
    if (key === '' || knownByKey.has(key) || pendingByKey.has(key)) continue;

    pendingByKey.set(key, raw);
  }

  function resolve(row: RawTeamRow): Resolution {
    const raw = text(row.division);

    if (raw === '' || divisionKey(raw) === '') {
      // 剛好一組：沒有第二個答案，不必逼主辦方把同一個組名抄 60 次。
      if (divisions.length === 1) {
        return { name: divisions[0].name, key: divisionKey(divisions[0].name), known: true, implicit: false };
      }

      // 一組都還沒有：見 `DivisionTarget.implicit`。
      if (divisions.length === 0) {
        return {
          name: DEFAULT_DIVISION_NAME,
          key: divisionKey(DEFAULT_DIVISION_NAME),
          known: false,
          implicit: true,
        };
      }

      return { ambiguous: true };
    }

    const key = divisionKey(raw);
    const known = knownByKey.get(key);

    if (known !== undefined) {
      return { name: known.name, key, known: true, implicit: false };
    }

    return { name: pendingByKey.get(key) ?? raw, key, known: false, implicit: false };
  }

  const targets = new Map<number, Resolution>(
    candidates.map((row) => [row.rowNumber, resolve(row)]),
  );

  /**
   * 每一個組別各自的隊名與種子序計數。
   *
   * 這就是「per division」全部的實作。原本這兩個 Map 的鍵是隊名／種子序本身，一
   * 份計數管整場賽事；現在鍵前面多了組別，於是同一個名字在兩個組別裡各數各的。
   */
  const nameCounts = new Map<string, Map<string, number>>();
  const seedCounts = new Map<string, Map<number, number>>();
  /** 依組別分組的列，用來套用「一個組別最多 MAX_TEAMS 隊」。 */
  const byDivision = new Map<string, RawTeamRow[]>();

  function bucket<K>(store: Map<string, Map<K, number>>, divisionKeyValue: string): Map<K, number> {
    const found = store.get(divisionKeyValue);
    if (found) return found;

    const created = new Map<K, number>();
    store.set(divisionKeyValue, created);

    return created;
  }

  for (const row of candidates) {
    const target = targets.get(row.rowNumber)!;
    // 連不上組別的列不參與任何組別內的計數。把它算進某一組，等於讓一列自己都還
    // 不知道要去哪裡的資料，去指控另一列重複。
    if (isAmbiguous(target)) continue;

    const group = byDivision.get(target.key);
    if (group) group.push(row);
    else byDivision.set(target.key, [row]);

    // Names duplicated inside the uploaded file are reported on *every* row of
    // the set. Flagging only the second occurrence makes the director hunt for
    // the first one, which is exactly the manual work they are trying to avoid.
    const key = nameKey(text(row.name));
    if (key !== '') {
      const counts = bucket<string>(nameCounts, target.key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }

    // Same treatment for seeds, except that all members of a duplicate set lose
    // their seed. Keeping one of them would silently decide the draw order for
    // the director, and they would have no way to see which one won.
    const seed = parseSeed(row.seed);
    if (seed !== null) {
      const counts = bucket<number>(seedCounts, target.key);
      counts.set(seed, (counts.get(seed) ?? 0) + 1);
    }
  }

  /** 每一個組別自己的既有隊名，同樣依組別分開比對。 */
  const existingByKey = new Map<string, Set<string>>(
    divisions.map((division) => [
      divisionKey(division.name),
      new Set(division.existingNames.map((name) => nameKey(name)).filter((key) => key !== '')),
    ]),
  );

  const valid: ValidTeamRow[] = [];

  for (const row of candidates) {
    const target = targets.get(row.rowNumber)!;
    const name = text(row.name);
    const org = text(row.org);
    const rawSeed = text(row.seed);
    const rawDivision = text(row.division);

    let rowOk = true;

    if (isAmbiguous(target)) {
      rowOk = false;
      issues.push({
        rowNumber: row.rowNumber,
        column: COLUMN_DIVISION,
        severity: 'error',
        message:
          `這場賽事有 ${divisions.length} 個組別，請在「${COLUMN_DIVISION}」欄填寫這一列屬於哪一組` +
          `（${divisions.map((division) => division.name).join('、')}）。`,
      });
    } else if (!target.known && !target.implicit) {
      // 認不出來的組別。可以修，而且兩條路都在訊息裡：改拼字，或勾起來一併建立。
      if (rawDivision.length > MAX_DIVISION_NAME_LENGTH) {
        rowOk = false;
        issues.push({
          rowNumber: row.rowNumber,
          column: COLUMN_DIVISION,
          severity: 'error',
          message: `組別名稱長度不可超過 ${MAX_DIVISION_NAME_LENGTH} 字，目前為 ${rawDivision.length} 字。`,
        });
      } else if (!createMissingDivisions) {
        rowOk = false;
        issues.push({
          rowNumber: row.rowNumber,
          column: COLUMN_DIVISION,
          severity: 'error',
          message:
            `這場賽事沒有名為「${target.name}」的組別。` +
            '請改成現有的組別名稱，或勾選「一併建立檔案中的新組別」。',
        });
      }
    }

    if (stripZeroWidth(name) === '') {
      rowOk = false;
      issues.push({
        rowNumber: row.rowNumber,
        column: COLUMN_NAME,
        severity: 'error',
        message: '隊名不可空白。',
      });
    } else if (name.length > MAX_NAME_LENGTH) {
      rowOk = false;
      issues.push({
        rowNumber: row.rowNumber,
        column: COLUMN_NAME,
        severity: 'error',
        message: `隊名長度不可超過 ${MAX_NAME_LENGTH} 字，目前為 ${name.length} 字。`,
      });
    } else if (!isAmbiguous(target)) {
      const key = nameKey(name);

      if ((nameCounts.get(target.key)?.get(key) ?? 0) > 1) {
        rowOk = false;
        issues.push({
          rowNumber: row.rowNumber,
          column: COLUMN_NAME,
          severity: 'error',
          message: `「${target.name}」中有多列使用隊名「${name}」，請改成不同名稱。`,
        });
      }

      if (existingByKey.get(target.key)?.has(key) === true) {
        rowOk = false;
        issues.push({
          rowNumber: row.rowNumber,
          column: COLUMN_NAME,
          severity: 'error',
          message: `隊名「${name}」已存在於「${target.name}」，請改成不同名稱。`,
        });
      }
    }

    let seed = parseSeed(row.seed);

    if (seed === null && rawSeed !== '') {
      issues.push({
        rowNumber: row.rowNumber,
        column: COLUMN_SEED,
        severity: 'warning',
        message: `種子序「${rawSeed}」不是介於 1 到 ${MAX_SEED} 之間的整數，這一列將以未排種匯入。`,
      });
    } else if (
      seed !== null &&
      !isAmbiguous(target) &&
      (seedCounts.get(target.key)?.get(seed) ?? 0) > 1
    ) {
      issues.push({
        rowNumber: row.rowNumber,
        column: COLUMN_SEED,
        severity: 'warning',
        message: `種子序 ${seed} 在「${target.name}」中重複，重複的各列都將以未排種匯入。`,
      });
      seed = null;
    }

    let orgValue: string | null = org === '' ? null : org;
    if (org.length > MAX_ORG_LENGTH) {
      issues.push({
        rowNumber: row.rowNumber,
        column: COLUMN_ORG,
        severity: 'warning',
        message: `單位長度不可超過 ${MAX_ORG_LENGTH} 字，目前為 ${org.length} 字，這一列將不匯入單位。`,
      });
      orgValue = null;
    }

    // Staff and member names follow the org rule: a bad one is a warning and
    // that name is dropped, never the team. Each field is checked on its own so
    // one bad cell does not cost the others.
    const staffInput: Partial<Record<keyof TeamStaff, unknown>> = {};
    for (const field of TEAM_STAFF_FIELDS) {
      const single = normalizeTeamStaff({ [field]: row[field] });
      if (single.ok) {
        staffInput[field] = row[field];
      } else {
        issues.push({
          rowNumber: row.rowNumber,
          column: TEAM_STAFF_HEADERS[field],
          severity: 'warning',
          message: `${teamStaffMessage(field, single.reason)}這一列將不匯入這個姓名。`,
        });
      }
    }
    const staff = normalizeTeamStaff(staffInput);

    if (!rowOk || isAmbiguous(target)) continue;

    valid.push({
      rowNumber: row.rowNumber,
      divisionName: target.name,
      name,
      org: orgValue,
      seed,
      ...(staff.ok ? staff.value : EMPTY_TEAM_STAFF),
    });
  }

  // Over the cap, one error is enough: naming the first row past the limit tells
  // the director where to cut, and repeating it for every remaining row would
  // bury the rest of the report.
  //
  // 兩層上限，因為它們是兩個不同的問題。組別上限問的是「這個競賽辦不辦得起來」，
  // 賽事上限問的是「這個檔案是不是已經不是一份報名名單了」。
  for (const group of byDivision.values()) {
    if (group.length <= MAX_TEAMS) continue;

    // 分組的鍵是正規化過的，訊息裡引用的則是主辦方看得懂的那個寫法。
    const target = targets.get(group[0].rowNumber)! as DivisionTarget;

    issues.push({
      rowNumber: group[MAX_TEAMS].rowNumber,
      column: COLUMN_NAME,
      severity: 'error',
      message:
        `一個組別最多 ${MAX_TEAMS} 隊，「${target.name}」在檔案中有 ${group.length} 隊，請刪除多餘的列。`,
    });
  }

  if (candidates.length > MAX_EVENT_TEAMS) {
    issues.push({
      rowNumber: candidates[MAX_EVENT_TEAMS].rowNumber,
      column: COLUMN_NAME,
      severity: 'error',
      message: `一場賽事最多 ${MAX_EVENT_TEAMS} 隊，檔案中有 ${candidates.length} 隊，請刪除多餘的列。`,
    });
  }

  issues.sort((a, b) => {
    if (a.rowNumber !== b.rowNumber) return a.rowNumber - b.rowNumber;
    return (COLUMN_ORDER.get(a.column) ?? 0) - (COLUMN_ORDER.get(b.column) ?? 0);
  });

  // 只列出這個檔案真的用到的新組別，依第一次出現的順序——`pendingByKey` 是照列的
  // 順序建起來的，所以 Map 的插入順序就是列的順序。
  const usedKeys = new Set(
    candidates.flatMap((row) => {
      const target = targets.get(row.rowNumber)!;
      return isAmbiguous(target) ? [] : [target.key];
    }),
  );

  const newDivisions = [
    // 隱含的預設組別排在最前面，因為它在檔案裡沒有任何一列指名它。
    ...(usedKeys.has(divisionKey(DEFAULT_DIVISION_NAME)) &&
    !knownByKey.has(divisionKey(DEFAULT_DIVISION_NAME)) &&
    !pendingByKey.has(divisionKey(DEFAULT_DIVISION_NAME))
      ? [DEFAULT_DIVISION_NAME]
      : []),
    ...[...pendingByKey].flatMap(([key, name]) => (usedKeys.has(key) ? [name] : [])),
  ];

  return {
    rows: valid,
    issues,
    importable: !issues.some((issue) => issue.severity === 'error'),
    newDivisions,
  };
}
