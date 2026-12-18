/**
 * Team roster import — the downloadable .xlsx template.
 *
 * The template is the happy path: a director who downloads this, types names
 * into it and uploads it back should never see an error they could have been
 * warned about at entry time. Hence the data validation on 種子序 — Excel
 * refuses "第一" or 0 in the cell, before the file is ever uploaded.
 */

import ExcelJS from 'exceljs';

import { MAX_PERSON_NAME_LENGTH } from '@/lib/text/public-text';

import { TEAM_HEADERS } from './headers';
import { MAX_EVENT_TEAMS, MAX_TEAMS, TEMPLATE_HEADERS } from './types';

export const ROSTER_SHEET_NAME = '隊伍名單';
export const NOTES_SHEET_NAME = '填寫說明';

/**
 * How the reader recognises the template's own example rows.
 *
 * The examples cannot be identified by their content: "台北磐石" is a perfectly
 * legitimate team name and a director may well keep one of the examples and
 * simply edit the rest. Nor can they be identified by position, because rows get
 * inserted above them.
 *
 * So the template writes an explicit marker into a hidden extra column, keyed by
 * its own header like every other column. A row is an example only if that
 * marker cell holds this exact sentinel. For a real entry to be mistaken for an
 * example, a director would have to unhide a column they were never shown and
 * type this string into it.
 *
 * If the marker column is deleted, examples import as ordinary rows — visibly,
 * in the confirmation preview, which is a failure the director can see and
 * correct rather than a silent one.
 */
export const EXAMPLE_MARKER_HEADER = '__範例列__';
export const EXAMPLE_MARKER_VALUE = '__TEMPLATE_EXAMPLE_ROW__';

/** Neutral greys for header and example rows, in ExcelJS ARGB form. */
const HEADER_FILL = 'FF1F3A5F';
const HEADER_FONT = 'FFFFFFFF';
const EXAMPLE_FONT = 'FF9AA0A6';
const BORDER_COLOUR = 'FFB7C0CC';

/**
 * Plausible pétanque entries, so the shape of a filled row is obvious.
 *
 * 三列刻意跨兩個組別，而且第一列和第三列的隊名是同一個。這是範例列在這一版要負責
 * 講的事：一份檔案裝得下整場賽事，而同一個隊名在不同組別裡是完全合法的——多數主辦
 * 方會先假設它不合法，然後手動去改名。給他們看比寫一句說明有效。
 *
 * 隊職員欄刻意有填有空：第二列沒有管理、只有兩位隊員，示範「選填、留空即可」。
 * 每一列依 `TEMPLATE_HEADERS` 的順序排。
 */
const EXAMPLE_ROWS: readonly (readonly (string | number)[])[] = [
  ['男子雙人', '雲光市滾球運動協會', '台北磐石', '風虹君', '風海君', '海藍君', '風松君', '海葉君', '', '', 1],
  ['男子雙人', '海杏晨星體育社', '高雄海風', '風風君', '', '', '海冬君', '海虹君', '', '', 2],
  ['女子三人', '雲光市滾球運動協會', '台北磐石', '風虹君', '風海君', '海藍君', '風泉君', '風冬君', '風杉君', '', 1],
];

/** Widths in `TEMPLATE_HEADERS` order. */
export const COLUMN_WIDTHS = [16, 26, 22, 12, 12, 12, 12, 12, 12, 12, 10] as const;

/**
 * Last row the seed validation covers: the whole plausible working area.
 *
 * 一份檔案裝得下整場賽事之後，這個範圍要跟著長到賽事的上限，否則第 221 列開始的
 * 種子序就沒有人在輸入時擋了。它是一個範圍位址而不是逐格設定（見
 * `addRangeValidation`），所以放大它不會讓檔案多出任何一列。
 */
const VALIDATED_LAST_ROW = MAX_EVENT_TEAMS + 20;

/**
 * ExcelJS applies data validation per cell through `cell.dataValidation`, and
 * reading a cell materialises its row — validating 200 rows up front would leave
 * 200 empty rows in the file and push every appended row past them. The
 * underlying store accepts a range address instead, which is what the writer
 * emits anyway (it squeezes equal per-cell validations back into an `sqref`
 * range). That store is not in ExcelJS's published typings, so it is reached
 * through this narrow shape; the template test asserts the validation survives a
 * write/read round trip, so a change in ExcelJS would fail loudly rather than
 * silently drop the constraint.
 */
interface DataValidationStore {
  dataValidations: { add(address: string, validation: ExcelJS.DataValidation): unknown };
}

function addRangeValidation(
  sheet: ExcelJS.Worksheet,
  address: string,
  validation: ExcelJS.DataValidation,
): void {
  (sheet as unknown as DataValidationStore).dataValidations.add(address, validation);
}

function styleHeaderRow(row: ExcelJS.Row, cellCount: number): void {
  row.height = 22;
  for (let i = 1; i <= cellCount; i += 1) {
    const cell = row.getCell(i);
    cell.font = { bold: true, size: 12, color: { argb: HEADER_FONT } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
    cell.border = {
      bottom: { style: 'thin', color: { argb: BORDER_COLOUR } },
    };
  }
}

export async function buildTeamTemplate(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = '賽事資訊';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(ROSTER_SHEET_NAME, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  const headers = [...TEMPLATE_HEADERS, EXAMPLE_MARKER_HEADER];
  sheet.addRow(headers);
  styleHeaderRow(sheet.getRow(1), TEMPLATE_HEADERS.length);

  TEMPLATE_HEADERS.forEach((_, index) => {
    sheet.getColumn(index + 1).width = COLUMN_WIDTHS[index];
  });

  // The marker column is bookkeeping, not content: hidden, and narrow enough to
  // be unobtrusive if a director ever unhides it.
  const markerColumn = sheet.getColumn(TEMPLATE_HEADERS.length + 1);
  markerColumn.width = 4;
  markerColumn.hidden = true;

  for (const example of EXAMPLE_ROWS) {
    const row = sheet.addRow([...example, EXAMPLE_MARKER_VALUE]);
    for (let i = 1; i <= TEMPLATE_HEADERS.length; i += 1) {
      row.getCell(i).font = { italic: true, color: { argb: EXAMPLE_FONT } };
    }
  }

  // Excel rejects the common seed mistakes at entry time rather than letting
  // them travel all the way to the upload preview.
  const seedColumnLetter = sheet.getColumn(TEMPLATE_HEADERS.indexOf(TEAM_HEADERS.seed) + 1).letter;
  addRangeValidation(sheet, `${seedColumnLetter}2:${seedColumnLetter}${VALIDATED_LAST_ROW}`, {
    type: 'whole',
    operator: 'greaterThanOrEqual',
    formulae: [1],
    allowBlank: true,
    showErrorMessage: true,
    errorStyle: 'error',
    errorTitle: '種子序格式錯誤',
    error: '種子序必須是大於 0 的整數，未排種請留空。',
  });

  buildNotesSheet(workbook);

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function buildNotesSheet(workbook: ExcelJS.Workbook): void {
  const notes = workbook.addWorksheet(NOTES_SHEET_NAME);
  notes.getColumn(1).width = 16;
  notes.getColumn(2).width = 12;
  notes.getColumn(3).width = 62;

  notes.addRow(['欄位', '是否必填', '說明']);
  styleHeaderRow(notes.getRow(1), 3);

  const rows: readonly (readonly [string, string, string])[] = [
    [
      '組別',
      '必填',
      '這一隊參加的組別，例如「男子雙人」「女子三人」。同一份檔案可以涵蓋整場賽事的所有組別。' +
        '若賽事目前只有一個組別，這一欄可以留空。填入尚未建立的組別名稱時，匯入預覽會詢問是否一併建立。',
    ],
    ['單位', '選填', '所屬單位、協會或學校。留空即可，不影響匯入。會顯示在公開頁。'],
    ['隊伍名稱', '必填', '隊伍在賽程與成績表上顯示的名稱。同一個組別內不可重複，大小寫與空白不同仍視為同名；不同組別可以使用相同名稱。舊範本的「隊名」欄也可以直接匯入。'],
    ['領隊、管理、教練', '選填', `各填一位的姓名，最多 ${MAX_PERSON_NAME_LENGTH} 個字。沒有就留空。`],
    ['隊員1～隊員4', '選填', `最多 4 位隊員的姓名，每位最多 ${MAX_PERSON_NAME_LENGTH} 個字。中間留空時，匯入後會自動往前補齊。`],
    ['種子序', '選填', `排種順位，必須是大於 0 的整數（1、2、3…）。未排種請留空。種子序只在同一個組別內比較，同一個數字在一個組別中重複出現時，重複的各列都會改為未排種，以免系統替您決定籤表順序。`],
  ];
  for (const row of rows) {
    const added = notes.addRow(row);
    added.getCell(3).alignment = { wrapText: true, vertical: 'top' };
    added.getCell(1).alignment = { vertical: 'top' };
    added.getCell(2).alignment = { vertical: 'top' };
  }

  notes.addRow([]);
  const tips = [
    '單位、隊伍名稱與所有隊職員姓名都會顯示在公開頁，任何人不用登入都看得到。請先取得當事人同意。',
    `「${ROSTER_SHEET_NAME}」工作表中灰色斜體的 ${EXAMPLE_ROWS.length} 列是範例，匯入時會自動略過，可以直接覆蓋或刪除。`,
    '請保留第一列的欄位標題，欄位順序可以調整，也可以自行插入其他欄位。',
    `一個組別最多 ${MAX_TEAMS} 隊，一場賽事最多 ${MAX_EVENT_TEAMS} 隊。`,
    '「覆蓋」只會重建這個檔案有提到的組別；檔案沒有提到的組別，名單完全不受影響。',
    '匯入前會先顯示預覽，確認後才會真正建立隊伍；有錯誤的檔案不會被匯入。',
  ];
  for (const tip of tips) {
    const added = notes.addRow(['提醒', '', tip]);
    added.getCell(3).alignment = { wrapText: true, vertical: 'top' };
  }
}
