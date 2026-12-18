/**
 * Team roster export.
 *
 * The same column layout as the template, minus the example rows, so a director
 * can export the current roster, fix it in Excel and upload it straight back
 * without transforming anything. That round trip — export → parse → validate
 * with no issues — is the contract this file exists to hold.
 *
 * 組別欄讓那個往返在兩種尺度上都成立。匯出一個組別，得到的檔案每一列的組別欄都寫
 * 著同一個名字，改完再上傳就只影響那一組；匯出整場賽事，得到的是一份和主辦方一開
 * 始上傳的東西形狀完全相同的檔案。兩者的差別只在有幾種組別名稱，不在欄位。
 */

import ExcelJS from 'exceljs';

import type { TeamStaff } from './staff';
import { COLUMN_WIDTHS, ROSTER_SHEET_NAME } from './template';
import { TEMPLATE_HEADERS } from './types';

const HEADER_FILL = 'FF1F3A5F';
const HEADER_FONT = 'FFFFFFFF';

export interface ExportableTeam extends TeamStaff {
  /** 這支隊伍所屬組別的名稱，原樣寫進 `組別` 欄。 */
  divisionName: string;
  name: string;
  org: string | null;
  seed: number | null;
}

export async function buildTeamExport(teams: ExportableTeam[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = '賽事資訊';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(ROSTER_SHEET_NAME, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  const header = sheet.addRow([...TEMPLATE_HEADERS]);
  header.height = 22;
  TEMPLATE_HEADERS.forEach((_, index) => {
    sheet.getColumn(index + 1).width = COLUMN_WIDTHS[index];
    const cell = header.getCell(index + 1);
    cell.font = { bold: true, size: 12, color: { argb: HEADER_FONT } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });

  for (const team of teams) {
    // Empty cells rather than the strings "null"/"undefined": the export is an
    // upload candidate, and a blank cell is what "no value" looks like there.
    sheet.addRow([
      team.divisionName,
      team.org ?? '',
      team.name,
      team.leader ?? '',
      team.manager ?? '',
      team.coach ?? '',
      team.member1 ?? '',
      team.member2 ?? '',
      team.member3 ?? '',
      team.member4 ?? '',
      team.seed ?? '',
    ]);
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
