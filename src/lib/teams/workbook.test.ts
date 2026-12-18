import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

import { buildTeamExport } from './export';
import { NO_HEADER_ERROR, UNREADABLE_WORKBOOK_ERROR, parseTeamWorkbook } from './parse';
import {
  EXAMPLE_MARKER_HEADER,
  EXAMPLE_MARKER_VALUE,
  NOTES_SHEET_NAME,
  ROSTER_SHEET_NAME,
  buildTeamTemplate,
} from './template';
import { EMPTY_TEAM_STAFF } from './staff';
import { TEMPLATE_HEADERS } from './types';
import { validateRows } from './validate';

const DIVISION = '公開組';

async function open(buffer: Buffer): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  const copy = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(copy).set(buffer);
  await workbook.xlsx.load(copy);
  return workbook;
}

/** Build an .xlsx in memory from plain rows, for the hand-made-sheet cases. */
async function sheetFrom(rows: (string | number | null)[][], sheetName = '工作表1'): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  for (const row of rows) sheet.addRow(row);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

describe('buildTeamTemplate', () => {
  it('ships both worksheets, a frozen header and readable column widths', async () => {
    const workbook = await open(await buildTeamTemplate());

    const roster = workbook.getWorksheet(ROSTER_SHEET_NAME);
    expect(roster).toBeDefined();
    expect(workbook.getWorksheet(NOTES_SHEET_NAME)).toBeDefined();

    const sheet = roster!;
    expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });

    const header = sheet.getRow(1);
    expect(TEMPLATE_HEADERS.map((_, i) => header.getCell(i + 1).value)).toEqual([
      ...TEMPLATE_HEADERS,
    ]);
    expect(header.getCell(1).font?.bold).toBe(true);
    expect(header.getCell(1).fill).toBeDefined();

    TEMPLATE_HEADERS.forEach((_, i) => {
      expect(sheet.getColumn(i + 1).width ?? 0).toBeGreaterThanOrEqual(10);
    });
  });

  it('marks exactly three greyed-out example rows in a hidden marker column', async () => {
    const sheet = (await open(await buildTeamTemplate())).getWorksheet(ROSTER_SHEET_NAME)!;

    const markerColumnIndex = TEMPLATE_HEADERS.length + 1;
    expect(sheet.getRow(1).getCell(markerColumnIndex).value).toBe(EXAMPLE_MARKER_HEADER);
    expect(sheet.getColumn(markerColumnIndex).hidden).toBe(true);

    const marked: number[] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      if (row.number === 1) return;
      if (row.getCell(markerColumnIndex).value === EXAMPLE_MARKER_VALUE) marked.push(row.number);
    });

    expect(marked).toEqual([2, 3, 4]);
    for (const rowNumber of marked) {
      const cell = sheet.getRow(rowNumber).getCell(1);
      expect(cell.value).toBeTruthy();
      expect(cell.font?.italic).toBe(true);
      expect(cell.font?.color?.argb).toBeDefined();
    }
  });

  it('constrains 種子序 to whole numbers of at least 1', async () => {
    const sheet = (await open(await buildTeamTemplate())).getWorksheet(ROSTER_SHEET_NAME)!;
    const seedColumn = TEMPLATE_HEADERS.indexOf('種子序') + 1;

    for (const rowNumber of [2, 5, 100]) {
      expect(sheet.getCell(rowNumber, seedColumn).dataValidation).toMatchObject({
        type: 'whole',
        operator: 'greaterThanOrEqual',
        formulae: [1],
        allowBlank: true,
      });
    }
  });

  it('leaves no empty rows below the examples', async () => {
    const sheet = (await open(await buildTeamTemplate())).getWorksheet(ROSTER_SHEET_NAME)!;

    // The seed validation covers hundreds of rows; if it were applied cell by
    // cell those rows would all exist, and the first row a director's tooling
    // appended would land far below the examples.
    expect(sheet.rowCount).toBe(1 + 3);
  });
});

describe('parseTeamWorkbook', () => {
  it('returns no rows for the untouched template — the examples are skipped', async () => {
    const rows = await parseTeamWorkbook(await buildTeamTemplate());

    expect(rows).toEqual([]);
  });

  it('reads rows a director typed into the template, still skipping the examples', async () => {
    const workbook = await open(await buildTeamTemplate());
    const sheet = workbook.getWorksheet(ROSTER_SHEET_NAME)!;
    sheet.addRow([DIVISION, '雲青市滾球協會', '台南府城', '', '', '', '', '', '', '', 4]);
    sheet.addRow([DIVISION, '', '宜蘭蘭陽']);
    const filled = Buffer.from(await workbook.xlsx.writeBuffer());

    const rows = await parseTeamWorkbook(filled);
    const blankStaff = Object.fromEntries(Object.keys(EMPTY_TEAM_STAFF).map((field) => [field, '']));

    expect(rows).toEqual([
      { rowNumber: 5, division: DIVISION, name: '台南府城', org: '雲青市滾球協會', seed: 4, ...blankStaff },
      { rowNumber: 6, division: DIVISION, name: '宜蘭蘭陽', org: '', seed: undefined, ...blankStaff },
    ]);
  });

  it('imports an example row as a real team once its marker is cleared', async () => {
    const workbook = await open(await buildTeamTemplate());
    const sheet = workbook.getWorksheet(ROSTER_SHEET_NAME)!;
    sheet.getRow(2).getCell(TEMPLATE_HEADERS.length + 1).value = null;
    const edited = Buffer.from(await workbook.xlsx.writeBuffer());

    const rows = await parseTeamWorkbook(edited);

    expect(rows.map((r) => r.rowNumber)).toEqual([2]);
    expect(rows[0].name).toBe('台北磐石');
  });

  it('falls back to the first worksheet when 隊伍名單 is absent', async () => {
    const file = await sheetFrom(
      [
        ['組別', '隊名', '單位', '種子序'],
        [DIVISION, '台北磐石', '雲杏市滾球協會', 1],
      ],
      '我的名單',
    );

    expect(await parseTeamWorkbook(file)).toEqual([
      { rowNumber: 2, division: DIVISION, name: '台北磐石', org: '雲杏市滾球協會', seed: 1 },
    ]);
  });

  it('locates columns by header text, not position', async () => {
    const file = await sheetFrom([
      ['備註', '種子序', '組別', '隊名', '單位'],
      ['隨手寫的', 2, DIVISION, '高雄海風', '雲竹市體育會'],
    ]);

    expect(await parseTeamWorkbook(file)).toEqual([
      { rowNumber: 2, division: DIVISION, name: '高雄海風', org: '雲竹市體育會', seed: 2 },
    ]);
  });

  it('reports Excel row numbers when the header is not the first row', async () => {
    const file = await sheetFrom([
      ['2026 縣長盃 報名名單'],
      [],
      ['組別', '隊名', '單位', '種子序'],
      [DIVISION, '台北磐石', '', 1],
    ]);

    const rows = await parseTeamWorkbook(file);

    expect(rows.map((r) => r.rowNumber)).toEqual([4]);
  });

  it('extracts without judging: blank names and junk seeds come through untouched', async () => {
    const file = await sheetFrom([
      ['組別', '隊名', '單位', '種子序'],
      [DIVISION, '', '無名單位', '第一'],
    ]);

    expect(await parseTeamWorkbook(file)).toEqual([
      { rowNumber: 2, division: DIVISION, name: '', org: '無名單位', seed: '第一' },
    ]);
  });

  it('throws a directly displayable error when no header row exists', async () => {
    const file = await sheetFrom([
      ['姓名', '電話'],
      ['風松君', '0912345678'],
    ]);

    await expect(parseTeamWorkbook(file)).rejects.toThrow(NO_HEADER_ERROR);
  });

  // Defect 6: `getWorksheet(ROSTER_SHEET_NAME) ?? worksheets[0]` never looked
  // past sheet one, so a workbook with an empty leftover first sheet and the
  // renamed roster on a later tab threw NO_HEADER_ERROR even though the
  // roster was right there.
  it('finds the roster on a later, differently-named tab when an earlier sheet has no header', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Sheet1'); // empty leftover sheet, first in the workbook
    const roster = workbook.addWorksheet('報名');
    roster.addRow(['組別', '隊名', '單位', '種子序']);
    roster.addRow([DIVISION, '台北磐石', '雲杏市滾球協會', 1]);
    const file = Buffer.from(await workbook.xlsx.writeBuffer());

    const rows = await parseTeamWorkbook(file);

    expect(rows).toEqual([
      { rowNumber: 2, division: DIVISION, name: '台北磐石', org: '雲杏市滾球協會', seed: 1 },
    ]);
  });

  it('still throws NO_HEADER_ERROR when no sheet in the workbook has a header row', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Sheet1');
    const other = workbook.addWorksheet('備註');
    other.addRow(['姓名', '電話']);
    other.addRow(['風松君', '0912345678']);
    const file = Buffer.from(await workbook.xlsx.writeBuffer());

    await expect(parseTeamWorkbook(file)).rejects.toThrow(NO_HEADER_ERROR);
  });

  // Defect 7: a formula cell reloaded from a real .xlsx with no cached result
  // arrives as `{ formula: "..." }` — no `result` key — which fell through to
  // `String(value)` and produced the literal text "[object Object]".
  it('yields empty text, never "[object Object]", for a formula cell with no cached result', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet(ROSTER_SHEET_NAME);
    sheet.addRow(['組別', '隊名', '單位', '種子序']);
    const dataRow = sheet.addRow([DIVISION, '', '雲竹市體育會', '']);
    dataRow.getCell(2).value = { formula: 'CONCATENATE("台北","隊")' } as ExcelJS.CellValue;
    const file = Buffer.from(await workbook.xlsx.writeBuffer());

    const rows = await parseTeamWorkbook(file);

    expect(rows).toEqual([{ rowNumber: 2, division: DIVISION, name: '', org: '雲竹市體育會', seed: undefined }]);
    expect(rows.some((r) => r.name === '[object Object]')).toBe(false);
  });

  it('drops a row entirely when its only content is an uncached formula cell', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet(ROSTER_SHEET_NAME);
    sheet.addRow(['組別', '隊名', '單位', '種子序']);
    const dataRow = sheet.addRow([]);
    dataRow.getCell(2).value = { formula: 'CONCATENATE("台北","隊")' } as ExcelJS.CellValue;
    const file = Buffer.from(await workbook.xlsx.writeBuffer());

    const rows = await parseTeamWorkbook(file);

    expect(rows).toEqual([]);
  });

  // "Also fix, small": a CSV or truncated file renamed .xlsx must not surface
  // JSZip's raw English error to the director.
  it('wraps an unreadable file in a displayable Chinese error, preserving the original as cause', async () => {
    const notActuallyXlsx = Buffer.from('組別,隊名,單位,種子序\n公開組,台北磐石,,1\n', 'utf8');

    await expect(parseTeamWorkbook(notActuallyXlsx)).rejects.toThrow(UNREADABLE_WORKBOOK_ERROR);

    let caught: unknown;
    try {
      await parseTeamWorkbook(notActuallyXlsx);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe(UNREADABLE_WORKBOOK_ERROR);
    expect((caught as Error).cause).toBeDefined();
  });

  it('accepts an ArrayBuffer as well as a Buffer', async () => {
    const buffer = await buildTeamExport([{ divisionName: DIVISION, name: '台北磐石', org: null, seed: 1, ...EMPTY_TEAM_STAFF }]);
    const arrayBuffer = new ArrayBuffer(buffer.byteLength);
    new Uint8Array(arrayBuffer).set(buffer);

    expect(await parseTeamWorkbook(arrayBuffer)).toHaveLength(1);
  });
});

describe('parseTeamWorkbook — staff columns and old templates (#4)', () => {
  it('reads every staff column a director typed into the new template', async () => {
    const workbook = await open(await buildTeamTemplate());
    const sheet = workbook.getWorksheet(ROSTER_SHEET_NAME)!;
    sheet.addRow([DIVISION, '雲青市滾球協會', '台南府城', '風虹君', '', '海藍君', '風松君', '', '風竹君', '', 4]);
    const filled = Buffer.from(await workbook.xlsx.writeBuffer());

    expect(await parseTeamWorkbook(filled)).toEqual([{
      rowNumber: 5, division: DIVISION, org: '雲青市滾球協會', name: '台南府城', seed: 4,
      leader: '風虹君', manager: '', coach: '海藍君',
      member1: '風松君', member2: '', member3: '風竹君', member4: '',
    }]);
  });

  it('imports the old four-column template: 隊名 is 隊伍名稱 and staff is not stated', async () => {
    const file = await sheetFrom([
      ['組別', '隊名', '單位', '種子序'],
      [DIVISION, '台北磐石', '雲杏市滾球協會', 1],
    ]);

    const rows = await parseTeamWorkbook(file);
    expect(rows).toEqual([
      { rowNumber: 2, division: DIVISION, name: '台北磐石', org: '雲杏市滾球協會', seed: 1 },
    ]);
    expect(rows[0].leader).toBeUndefined();

    const preview = validateRows(rows, { divisions: [{ name: DIVISION, existingNames: [] }] });
    expect(preview.issues).toEqual([]);
    expect(preview.rows[0]).toMatchObject({ name: '台北磐石', ...EMPTY_TEAM_STAFF });
  });

  it('matches staff headers in any order, with spaces and full-width digits', async () => {
    const file = await sheetFrom([
      ['隊員 ２', '種子序', '教練', '隊伍名稱', '組別', '隊員1'],
      ['海葉君', 2, '海藍君', '高雄海風', DIVISION, '風松君'],
    ]);

    expect(await parseTeamWorkbook(file)).toEqual([{
      rowNumber: 2, division: DIVISION, name: '高雄海風', org: '', seed: 2,
      coach: '海藍君', member1: '風松君', member2: '海葉君',
    }]);
  });

  it('moves members forward and flags a bad staff name in the 隊職員 column', async () => {
    const file = await sheetFrom([
      ['組別', '隊伍名稱', '領隊', '隊員1', '隊員2', '隊員3'],
      [DIVISION, '甲隊', '', '', '', '風松君'],
      [DIVISION, '乙隊', `陳${String.fromCodePoint(0x202e)}志明`, '', '', ''],
    ]);

    const preview = validateRows(await parseTeamWorkbook(file), {
      divisions: [{ name: DIVISION, existingNames: [] }],
    });

    expect(preview.rows.find((row) => row.name === '甲隊')).toMatchObject({ member1: '風松君', member3: null });
    expect(preview.issues).toEqual([expect.objectContaining({ rowNumber: 3, column: '領隊', severity: 'warning' })]);
  });
});

describe('buildTeamExport', () => {
  it('uses the template column layout with no example rows', async () => {
    const sheet = (
      await open(await buildTeamExport([{ divisionName: DIVISION, name: '台北磐石', org: null, seed: null, ...EMPTY_TEAM_STAFF }]))
    ).getWorksheet(ROSTER_SHEET_NAME)!;

    expect(TEMPLATE_HEADERS.map((_, i) => sheet.getRow(1).getCell(i + 1).value)).toEqual([
      ...TEMPLATE_HEADERS,
    ]);
    expect(sheet.getRow(1).getCell(TEMPLATE_HEADERS.length + 1).value).toBeNull();
    expect(sheet.rowCount).toBe(2);
  });

  it('writes every field in template order', async () => {
    const sheet = (await open(await buildTeamExport([{
      divisionName: DIVISION, name: '台北磐石', org: '雲光市滾球運動協會', seed: 3,
      leader: '風虹君', manager: null, coach: '海藍君',
      member1: '風松君', member2: '海葉君', member3: null, member4: null,
    }]))).getWorksheet(ROSTER_SHEET_NAME)!;

    expect(TEMPLATE_HEADERS.map((_, i) => sheet.getRow(2).getCell(i + 1).value ?? '')).toEqual([
      DIVISION, '雲光市滾球運動協會', '台北磐石',
      '風虹君', '', '海藍君', '風松君', '海葉君', '', '', 3,
    ]);
  });

  it('round-trips export → parse → validate with no issues', async () => {
    const teams = [
      { divisionName: DIVISION, name: '台北磐石', org: '雲光市滾球運動協會', seed: 1,
        ...EMPTY_TEAM_STAFF, leader: '風虹君', coach: '海藍君', member1: '風松君', member2: '海葉君' },
      { divisionName: DIVISION, name: '高雄海風', org: null, seed: 2, ...EMPTY_TEAM_STAFF },
      { divisionName: DIVISION, name: '新竹風城鐵球', org: '海杉縣滾球推廣協會', seed: null,
        ...EMPTY_TEAM_STAFF, manager: '風海君', member1: '風羽君', member2: '風冬君', member3: '風月君', member4: '風夏君' },
      { divisionName: DIVISION, name: 'Taipei Rock B', org: null, seed: 12, ...EMPTY_TEAM_STAFF },
    ];

    const preview = validateRows(await parseTeamWorkbook(await buildTeamExport(teams)), {
      divisions: [{ name: DIVISION, existingNames: [] }],
    });

    expect(preview.issues).toEqual([]);
    expect(preview.importable).toBe(true);
    expect(preview.rows).toEqual(teams.map((team, index) => ({ ...team, rowNumber: index + 2 })));
  });
});
