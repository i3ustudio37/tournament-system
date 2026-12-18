/**
 * Team roster import — the spreadsheet reader.
 *
 * Extraction only: this module decides what the cells *say*, never whether the
 * roster is acceptable. That job belongs to `validateRows`, which stays pure and
 * testable without building an .xlsx for every rule.
 *
 * Everything here assumes the workbook was assembled by hand under time
 * pressure: the sheet may have been renamed, columns may have been reordered or
 * inserted, and the header row may not be the first one.
 */

import ExcelJS from 'exceljs';

import { TEAM_HEADERS, headerKey, matchTeamHeader, type TeamHeaderField } from './headers';
import { TEAM_STAFF_FIELDS } from './staff';
import { EXAMPLE_MARKER_HEADER, EXAMPLE_MARKER_VALUE, ROSTER_SHEET_NAME } from './template';
import type { RawTeamRow } from './types';

/** How far down we look for the header row before giving up. */
const HEADER_SEARCH_ROWS = 20;

/**
 * 依名字取欄，不依位置；名字怎麼比對（含舊範本的「隊名」）由 `./headers.ts`
 * 決定，貼上名單也用同一份。
 */
export const NO_HEADER_ERROR =
  `找不到欄位標題列。請確認檔案中有一列包含「${TEAM_HEADERS.division}」「${TEAM_HEADERS.name}」` +
  `（或「隊名」）「${TEAM_HEADERS.org}」「${TEAM_HEADERS.seed}」等欄位名稱，或重新下載範本後再填寫。`;

export const UNREADABLE_WORKBOOK_ERROR =
  '無法讀取這個檔案，它可能不是有效的 .xlsx 檔案，或已損毀。請重新下載範本後再填寫。';

/**
 * ExcelJS hands back whatever the cell happens to be: a string, a number, a
 * date, a rich-text object, a formula wrapper, a hyperlink. Reduce all of it to
 * the text a human sees in the cell.
 *
 * A formula cell loaded from a real .xlsx that has no cached result (the file
 * was saved by a tool that never recalculated it, or the cache was stripped)
 * arrives as `{ formula: "..." }` with no `result` key — none of the shapes
 * below match it. Every other unrecognised object shape falls through the
 * same way. `String(value)` on a plain object always produces the literal
 * text `[object Object]`, which is worse than useless in a name column, so
 * the fallback for any value that reaches here is empty text, never a
 * stringified object.
 */
function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('').trim();
    }
    if ('text' in value && typeof value.text === 'string') return value.text.trim();
    if ('result' in value) return cellText(value.result as ExcelJS.CellValue);
    if ('error' in value) return String(value.error);
    return '';
  }
  return String(value).trim();
}

/** The seed keeps its numeric identity when the cell really is a number, so
 *  that a downstream integer check does not have to re-parse a string first. */
function cellSeed(value: ExcelJS.CellValue): string | number | undefined {
  if (typeof value === 'number') return value;
  const text = cellText(value);
  return text === '' ? undefined : text;
}

/** Convert either accepted input into the plain ArrayBuffer ExcelJS reads. */
function toArrayBuffer(data: ArrayBuffer | Buffer): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  const copy = new ArrayBuffer(data.byteLength);
  new Uint8Array(copy).set(data);
  return copy;
}

interface HeaderLayout {
  headerRowNumber: number;
  /** Column index (1-based) for each roster column that was found. The first
   *  cell naming a column wins; a later duplicate is ignored. */
  columns: Map<TeamHeaderField, number>;
  markerColumn: number | null;
}

function findHeader(sheet: ExcelJS.Worksheet): HeaderLayout | null {
  const lastRow = Math.min(sheet.rowCount, HEADER_SEARCH_ROWS);
  for (let rowNumber = 1; rowNumber <= lastRow; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    const columns = new Map<TeamHeaderField, number>();
    let markerColumn: number | null = null;

    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const text = cellText(cell.value);
      if (headerKey(text) === '') return;
      if (headerKey(text) === headerKey(EXAMPLE_MARKER_HEADER)) {
        markerColumn ??= colNumber;
        return;
      }
      const field = matchTeamHeader(text);
      if (field !== null && !columns.has(field)) columns.set(field, colNumber);
    });

    // 隊伍名稱 is the only column a roster cannot do without; a sheet that has
    // it (or the old template's 隊名) is a roster, even if the director dropped
    // every other column.
    //
    // 組別也不在必要之列，而且不是疏漏：單一組別的賽事（也就是絕大多數）填一份三
    // 欄的舊檔案仍然要能匯入，那時候「哪一組」只有一個可能的答案。決定空白組別是
    // 什麼意思的是 `validateRows`，不是這裡——這裡只負責說出格子裡有什麼。
    if (columns.has('name')) {
      return { headerRowNumber: rowNumber, columns, markerColumn };
    }
  }
  return null;
}

export async function parseTeamWorkbook(data: ArrayBuffer | Buffer): Promise<RawTeamRow[]> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(toArrayBuffer(data));
  } catch (cause) {
    // A CSV or a truncated file renamed to .xlsx makes ExcelJS throw a raw
    // JSZip error in English ("Can't find end of central directory..."). The
    // director never sees that text directly; wrap it the same way as
    // NO_HEADER_ERROR and keep the original as `cause` for diagnostics.
    throw new Error(UNREADABLE_WORKBOOK_ERROR, { cause });
  }

  // Prefer the sheet the template ships, but a director may have renamed the
  // tab, reordered sheets, or left an empty leftover sheet in front of the
  // roster. Try the named sheet first, then search every worksheet in the
  // workbook, in order, for one with a recognisable header row — never give
  // up just because sheet one lacks one.
  const namedSheet = workbook.getWorksheet(ROSTER_SHEET_NAME);
  const searchOrder = namedSheet
    ? [namedSheet, ...workbook.worksheets.filter((candidate) => candidate !== namedSheet)]
    : workbook.worksheets;

  let sheet: ExcelJS.Worksheet | null = null;
  let layout: HeaderLayout | null = null;
  for (const candidate of searchOrder) {
    const found = findHeader(candidate);
    if (found) {
      sheet = candidate;
      layout = found;
      break;
    }
  }
  if (!sheet || !layout) throw new Error(NO_HEADER_ERROR);

  const columns = layout.columns;
  /** The cell's text, or `undefined` when the sheet has no such column — a
   *  missing staff column (an old template) is "not stated", not blank. */
  const read = (row: ExcelJS.Row, field: TeamHeaderField): string | undefined => {
    const column = columns.get(field);
    return column === undefined ? undefined : cellText(row.getCell(column).value);
  };

  const rows: RawTeamRow[] = [];

  sheet.eachRow({ includeEmpty: false }, (row) => {
    if (row.number <= layout.headerRowNumber) return;

    if (layout.markerColumn !== null) {
      const marker = cellText(row.getCell(layout.markerColumn).value);
      if (marker === EXAMPLE_MARKER_VALUE) return;
    }

    const division = read(row, 'division') ?? '';
    const name = read(row, 'name') ?? '';
    const org = read(row, 'org') ?? '';
    const seedColumn = columns.get('seed');
    const seed = seedColumn === undefined ? undefined : cellSeed(row.getCell(seedColumn).value);
    const staff = Object.fromEntries(
      TEAM_STAFF_FIELDS.map((field) => [field, read(row, field)]),
    ) as Pick<RawTeamRow, (typeof TEAM_STAFF_FIELDS)[number]>;

    // A row with nothing in any column carries no entry at all; trailing
    // empties are the normal state of a spreadsheet.
    //
    // 組別要算進來。一列只填了組別、其他都空白，是主辦方先把組別往下拉了一整段
    // 再回頭填隊名時的中間狀態——它是一列打算填的資料，讓它在預覽裡以「隊名不可
    // 空白」現身，比整列消失、主辦方數不出來為什麼少了幾隊要好。隊職員同理。
    if (
      division === '' && name === '' && org === '' && seed === undefined &&
      TEAM_STAFF_FIELDS.every((field) => !staff[field])
    ) return;

    rows.push({
      rowNumber: row.number,
      division,
      name,
      org,
      seed,
      ...staff,
    });
  });

  return rows;
}
