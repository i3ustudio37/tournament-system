import { describe, expect, it } from 'vitest';

import { MAX_EVENT_TEAMS, MAX_NAME_LENGTH } from './types';
import {
  MAX_PASTE_CHARS,
  detectHeader,
  mapCells,
  parsePastedTeams,
  splitPastedLine,
  validatePastedTeams,
  type ParsedPasteTeams,
} from './paste';

/** Parse text that is expected to be accepted as a whole. */
function parse(text: string): ParsedPasteTeams {
  const parsed = parsePastedTeams(text);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

const DESIGN_SAMPLE = [
  '單位,隊伍名稱,領隊,管理,教練,隊員1,隊員2,隊員3,隊員4,種子序',
  '雲羽滾球促進協會,星谷 A,風虹君,風海君,海藍君,風松君,海葉君,風竹君,,1',
  '雲羽滾球促進協會,星谷 B,,,,海冬君,海虹君',
  '"星灣市,雲虹區滾球會",中正一隊,,,,風羽君,風冬君',
].join('\n');

describe('splitPastedLine', () => {
  it('splits on TAB when the line has one, and on a half-width comma otherwise', () => {
    expect(splitPastedLine('甲\t乙,丙')).toEqual({ cells: ['甲', '乙,丙'], delimiter: 'tab' });
    expect(splitPastedLine('甲,乙')).toEqual({ cells: ['甲', '乙'], delimiter: 'comma' });
    expect(splitPastedLine('甲,')).toEqual({ cells: ['甲', ''], delimiter: 'comma' });
  });

  it('does not split on the full-width comma or the enumeration comma', () => {
    expect(splitPastedLine('台北，磐石、隊')).toEqual({ cells: ['台北，磐石、隊'], delimiter: 'comma' });
  });

  it('keeps separators inside quotes and restores doubled quotes', () => {
    expect(splitPastedLine('"a,b",c')).toMatchObject({ cells: ['a,b', 'c'] });
    expect(splitPastedLine('"a\tb"\tc')).toMatchObject({ cells: ['a\tb', 'c'], delimiter: 'tab' });
    expect(splitPastedLine('"say ""hi""",x')).toMatchObject({ cells: ['say "hi"', 'x'] });
  });

  it('skips blanks around a quoted field, including full-width and no-break spaces', () => {
    expect(splitPastedLine('\u3000"a,b"\u00a0 ,c')).toMatchObject({ cells: ['a,b', 'c'] });
    expect(splitPastedLine('甲,  "乙"  ')).toMatchObject({ cells: ['甲', '乙'] });
  });

  it('treats a quote that does not open a field as an ordinary character', () => {
    expect(splitPastedLine('5"隊,乙')).toMatchObject({ cells: ['5"隊', '乙'] });
    expect(splitPastedLine('甲,a"b,c"')).toMatchObject({ cells: ['甲', 'a"b', 'c"'] });
  });

  it('reports an unclosed quote and says a field cannot span lines', () => {
    const result = splitPastedLine('甲,"乙,丙');
    expect(result).toHaveProperty('error');
    if (!('error' in result)) return;
    expect(result.error).toContain('引號沒有關閉');
    expect(result.error).toContain('不能換行');
  });

  it('reports text after a closing quote', () => {
    const result = splitPastedLine('"甲"乙,丙');
    expect(result).toHaveProperty('error');
    if (!('error' in result)) return;
    expect(result.error).toContain('引號結束後還有其他文字');
  });

  it('finishes pathological input in linear time', () => {
    const started = Date.now();
    splitPastedLine('"'.repeat(200_000));
    splitPastedLine('"a""'.repeat(50_000));
    splitPastedLine(' '.repeat(200_000) + 'x,'.repeat(50_000));
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('detectHeader', () => {
  it('maps recognised headers to their column, in any order', () => {
    const header = detectHeader(['種子', '隊名', '隊員１', '單位']);
    expect(header).toMatchObject({
      columns: { seed: 0, name: 1, member1: 2, org: 3 },
      width: 4,
      unrecognized: [],
      hasDivision: false,
    });
  });

  it('is not a header when only the name column is recognised', () => {
    expect(detectHeader(['隊伍名稱', '備註'])).toBeNull();
    expect(detectHeader(['隊名'])).toBeNull();
  });

  it('is not a header without a name column', () => {
    expect(detectHeader(['單位', '領隊'])).toBeNull();
  });

  it('lists unrecognised titles, notes blank columns and flags 組別 without mapping it', () => {
    expect(detectHeader(['組別', '隊伍名稱', ' 備註 ', '', '單位'])).toEqual({
      columns: { name: 1, org: 4 },
      width: 5,
      unrecognized: [{ index: 2, title: '備註' }],
      blankColumns: [3],
      hasDivision: true,
    });
  });

  it('reports the canonical title of a column that appears twice', () => {
    expect(detectHeader(['隊名', '隊伍名稱'])).toEqual({ duplicate: '隊伍名稱' });
    expect(detectHeader(['隊伍名稱', '種子', '種子序'])).toEqual({ duplicate: '種子序' });
    expect(detectHeader(['隊伍名稱', '隊員1', '隊員 1'])).toEqual({ duplicate: '隊員1' });
    expect(detectHeader(['組別', '隊伍名稱', '組別'])).toEqual({ duplicate: '組別' });
  });
});

describe('mapCells', () => {
  it('follows the header mapping and ignores columns outside it', () => {
    expect(mapCells(['x', 'B隊', 'y', '3'], { name: 1, seed: 3 })).toEqual({ name: 'B隊', seed: '3' });
  });

  it('uses the fixed order without a header and leaves omitted trailing cells unset', () => {
    expect(mapCells(['單位', '隊名', '領隊'], null)).toEqual({ org: '單位', name: '隊名', leader: '領隊' });
    expect(
      mapCells(['o', 'n', 'l', 'm', 'c', 'm1', 'm2', 'm3', 'm4', '2'], null),
    ).toEqual({
      org: 'o', name: 'n', leader: 'l', manager: 'm', coach: 'c',
      member1: 'm1', member2: 'm2', member3: 'm3', member4: 'm4', seed: '2',
    });
  });

  it('never sets the division', () => {
    expect('division' in mapCells(['a', 'b'], null)).toBe(false);
  });
});

describe('parsePastedTeams', () => {
  it('splits TAB-separated lines, skips blank lines and keeps physical line numbers', () => {
    const value = parse('\r\n北區\t台北磐石\n\n南區\t高雄海風\n');

    expect(value.rows).toEqual([
      { rowNumber: 2, org: '北區', name: '台北磐石' },
      { rowNumber: 4, org: '南區', name: '高雄海風' },
    ]);
    expect(value.issues).toEqual([]);
    expect(value.summary).toEqual({ delimiter: 'tab', headerRow: null, unrecognized: [], ignoredDivision: false });
  });

  it('splits comma-separated lines', () => {
    const value = parse('北區,台北磐石\n南區,高雄海風');
    expect(value.rows.map((row) => [row.org, row.name])).toEqual([['北區', '台北磐石'], ['南區', '高雄海風']]);
    expect(value.summary.delimiter).toBe('comma');
  });

  it('lets each line pick its own separator and reports the mix', () => {
    const value = parse('北區\t台北磐石\n南區,高雄海風');
    expect(value.rows.map((row) => [row.org, row.name])).toEqual([['北區', '台北磐石'], ['南區', '高雄海風']]);
    expect(value.summary.delimiter).toBe('mixed');
  });

  it('keeps a full-width comma inside the cell', () => {
    const value = parse('台北，磐石');
    expect(value.rows).toEqual([{ rowNumber: 1, org: '台北，磐石' }]);
    expect(value.summary.delimiter).toBe('none');
  });

  it('summarises a paste where no line has a second column as none', () => {
    expect(parse('甲隊\n乙隊').summary.delimiter).toBe('none');
  });

  it('keeps quoted separators together and restores doubled quotes', () => {
    const value = parse('"北,區","""隊""",x\n"a\tb"\t"say ""hi"""');
    expect(value.rows[0]).toMatchObject({ org: '北,區', name: '"隊"' });
    expect(value.rows[1]).toMatchObject({ org: 'a\tb', name: 'say "hi"' });
  });

  it('treats a mid-field quote as an ordinary character', () => {
    expect(parse('單位,5"隊').rows[0]).toMatchObject({ name: '5"隊' });
  });

  it('flags an unclosed quote on its own line without sending it to validation', () => {
    const value = parse('北區,甲隊\n"北區,乙隊\n南區,丙隊');
    expect(value.rows.map((row) => row.rowNumber)).toEqual([1, 2, 3]);
    expect(value.unreadable).toEqual([2]);

    const preview = validatePastedTeams(value, '男子雙人', []);
    expect(preview.rows).toHaveLength(3);
    expect(preview.issues.filter((issue) => issue.rowNumber === 2)).toHaveLength(1);
    expect(preview.issues[0]).toMatchObject({ rowNumber: 2, severity: 'error' });
    expect(preview.importable).toBe(false);
    expect(preview.validRows.map((row) => row.rowNumber)).toEqual([1, 3]);
  });

  it('reports a quote that spans two physical lines as an error on the first line', () => {
    const value = parse('北區,"甲\n隊",乙');
    expect(value.unreadable).toContain(1);
    expect(value.issues[0]).toMatchObject({ rowNumber: 1, severity: 'error' });
    expect(value.issues[0].message).toContain('不能換行');
  });

  it('reports text after a closing quote', () => {
    const value = parse('北區,"甲"隊');
    expect(value.unreadable).toEqual([1]);
    expect(value.issues[0].message).toContain('引號結束後');
  });

  describe('with a header row', () => {
    it('maps shuffled headers and does not import the header line', () => {
      const value = parse('種子序,隊員1,隊伍名稱,單位\n2,風松君,甲隊,北區');
      expect(value.rows).toEqual([{ rowNumber: 2, seed: '2', member1: '風松君', name: '甲隊', org: '北區' }]);
      expect(value.summary.headerRow).toBe(1);
    });

    it('lists unrecognised columns and does not import their data', () => {
      const value = parse('隊伍名稱,備註,單位\n甲隊,不要,北區');
      expect(value.rows[0]).toEqual({ rowNumber: 2, name: '甲隊', org: '北區' });
      expect(value.summary.unrecognized).toEqual(['備註']);
    });

    it('names a blank-titled column only when data sits under it', () => {
      expect(parse('隊伍名稱,,單位\n甲隊,x,北區').summary.unrecognized).toEqual(['第 2 欄（沒有標題）']);
      expect(parse('隊伍名稱,,單位\n甲隊,,北區').summary.unrecognized).toEqual([]);
    });

    it('fails the whole paste when a column title appears twice', () => {
      expect(parsePastedTeams('隊名,隊伍名稱\n甲,乙')).toEqual({
        ok: false,
        error: '標題列的「隊伍名稱」出現兩次，請刪掉其中一欄。',
      });
      expect(parsePastedTeams('隊伍名稱,隊員1,隊員１')).toMatchObject({ ok: false });
    });

    it('accepts the old 「隊名」 header and full-width digits', () => {
      const value = parse('隊名\t隊員１\n甲隊\t風松君');
      expect(value.rows[0]).toMatchObject({ name: '甲隊', member1: '風松君' });
    });

    it('does not take a lone recognised name cell for a header', () => {
      const value = parse('隊伍名稱,備註\n甲隊,x');
      expect(value.summary.headerRow).toBeNull();
      expect(value.rows).toHaveLength(2);
    });

    it('ignores a 組別 column and says so', () => {
      const value = parse('組別,隊伍名稱\n女子組,甲隊');
      expect(value.rows[0]).toEqual({ rowNumber: 2, name: '甲隊' });
      expect(value.summary.ignoredDivision).toBe(true);
      const preview = validatePastedTeams(value, '男子雙人', []);
      expect(preview.validRows[0].divisionName).toBe('男子雙人');
    });

    it('flags data beyond the header width', () => {
      const value = parse('隊伍名稱,單位\n甲隊,北區,多出來\n乙隊,北區,');
      expect(value.issues).toHaveLength(1);
      expect(value.issues[0]).toMatchObject({ rowNumber: 2, severity: 'error' });
      expect(value.issues[0].message).toContain('比標題列多');
    });

    it('reports a header-only paste as having no rows', () => {
      const value = parse('隊伍名稱,單位\n\n');
      expect(value.rows).toEqual([]);
      expect(value.summary.headerRow).toBe(1);
    });

    it('treats a header whose quotes are broken as a data line with an error', () => {
      const value = parse('隊伍名稱,"單位');
      expect(value.summary.headerRow).toBeNull();
      expect(value.unreadable).toEqual([1]);
    });
  });

  describe('without a header row', () => {
    it('lets the trailing columns be omitted', () => {
      expect(parse('北區,甲隊,風虹君').rows[0]).toEqual({ rowNumber: 1, org: '北區', name: '甲隊', leader: '風虹君' });
    });

    it('accepts exactly ten columns', () => {
      const value = parse('o,n,l,m,c,m1,m2,m3,m4,5');
      expect(value.issues).toEqual([]);
      expect(value.rows[0]).toMatchObject({ seed: '5', member4: 'm4' });
    });

    it('flags content in the eleventh column', () => {
      const value = parse('o,n,l,m,c,m1,m2,m3,m4,5,extra');
      expect(value.issues).toHaveLength(1);
      expect(value.issues[0]).toMatchObject({ rowNumber: 1, severity: 'error' });
      expect(value.issues[0].message).toBe('沒有標題列時最多 10 欄（單位到種子序），這一行有 11 欄。');
    });

    it('does not count trailing blank columns', () => {
      expect(parse('o,n,l,m,c,m1,m2,m3,m4,5,, ,').issues).toEqual([]);
      expect(parse('o\tn\t\t\t\t\t\t\t\t\t\t\t').issues).toEqual([]);
    });
  });

  it('rejects non-strings and an oversized payload before parsing lines', () => {
    expect(parsePastedTeams(null)).toMatchObject({ ok: false });
    expect(parsePastedTeams('x'.repeat(MAX_PASTE_CHARS + 1))).toMatchObject({ ok: false });
  });

  it('bounds the number of nonblank data rows, not counting the header', () => {
    const names = (count: number) => Array.from({ length: count }, (_, index) => `隊伍${index + 1}`);
    const header = '隊伍名稱,單位\n';

    expect(parsePastedTeams(names(MAX_EVENT_TEAMS + 2).join('\n'))).toMatchObject({ ok: false });
    expect(parsePastedTeams(header + names(MAX_EVENT_TEAMS + 2).join('\n'))).toMatchObject({ ok: false });
    expect(parsePastedTeams(header + names(MAX_EVENT_TEAMS + 1).join('\n'))).toMatchObject({ ok: true });
  });

  it('reads the design sample: comma, header on line 1, three teams with their staff', () => {
    const value = parse(DESIGN_SAMPLE);
    expect(value.summary).toEqual({ delimiter: 'comma', headerRow: 1, unrecognized: [], ignoredDivision: false });
    expect(value.rows.map((row) => row.rowNumber)).toEqual([2, 3, 4]);

    const preview = validatePastedTeams(value, '男子雙人', []);
    expect(preview.importable).toBe(true);
    expect(preview.validRows).toHaveLength(3);
    expect(preview.validRows[0]).toMatchObject({
      name: '星谷 A', org: '雲羽滾球促進協會', seed: 1, leader: '風虹君', manager: '風海君', coach: '海藍君',
      member1: '風松君', member2: '海葉君', member3: '風竹君', member4: null,
    });
    expect(preview.validRows[2]).toMatchObject({
      rowNumber: 4, org: '星灣市,雲虹區滾球會', name: '中正一隊', member1: '風羽君', member2: '風冬君',
    });
  });
});

describe('validatePastedTeams', () => {
  it('uses existing duplicate rules for pasted rows and the current roster', () => {
    const preview = validatePastedTeams(
      parse('甲,既有隊伍\n,重複隊伍\n乙, 重複隊伍 \n,可新增隊伍'),
      '男子雙人',
      ['既有隊伍'],
    );

    expect(preview.importable).toBe(false);
    expect(preview.validRows.map((row) => row.name)).toEqual(['可新增隊伍']);
    expect(preview.issues.map(({ rowNumber }) => rowNumber)).toEqual([1, 2, 3]);
    expect(preview.issues[0].message).toContain('已存在');
    expect(preview.issues.slice(1).every((issue) => issue.message.includes('重複'))).toBe(true);
  });

  it('reuses the required-name and maximum-name-length validation', () => {
    const preview = validatePastedTeams(
      parse(`單位,\n,${'隊'.repeat(MAX_NAME_LENGTH + 1)}\n,正常隊伍`),
      '男子雙人',
      [],
    );

    expect(preview.importable).toBe(false);
    expect(preview.issues.map((issue) => issue.rowNumber)).toEqual([1, 2]);
    expect(preview.issues[0].message).toContain('不可空白');
    expect(preview.issues[1].message).toContain(String(MAX_NAME_LENGTH));
    expect(preview.validRows.map((row) => row.rowNumber)).toEqual([3]);
  });

  it('blocks on an extra column even when the name is valid, and keeps the row', () => {
    const preview = validatePastedTeams(parse('a,b,c,d,e,f,g,h,i,j,k'), '男子雙人', []);

    expect(preview.importable).toBe(false);
    expect(preview.validRows).toHaveLength(1);
    expect(preview.issues.some((issue) => issue.rowNumber === 1 && issue.severity === 'error')).toBe(true);
  });

  it('warns about a bad seed without blocking, and keeps the team unseeded', () => {
    const preview = validatePastedTeams(parse(',甲隊,,,,,,,,abc'), '男子雙人', []);

    expect(preview.importable).toBe(true);
    expect(preview.validRows[0].seed).toBeNull();
    expect(preview.issues[0]).toMatchObject({ severity: 'warning', column: '種子序' });
  });

  it('warns about a staff name it has to drop, without blocking', () => {
    const preview = validatePastedTeams(parse(',甲隊,\u202e壞名字'), '男子雙人', []);

    expect(preview.importable).toBe(true);
    expect(preview.validRows[0].leader).toBeNull();
    expect(preview.issues[0]).toMatchObject({ severity: 'warning', column: '領隊' });
  });

  it('shows every nonblank line, including unreadable ones, ordered by line number', () => {
    const preview = validatePastedTeams(parse(',乙隊\n,"壞\n,甲隊'), '男子雙人', []);
    expect(preview.rows.map((row) => row.rowNumber)).toEqual([1, 2, 3]);
    expect(preview.summary.delimiter).toBe('comma');
  });
});

describe('paste edge cases from #48', () => {
  it('strips a leading BOM so a quoted first cell is still read as quoted', () => {
    const value = parse('\uFEFF"北區,一",甲隊');

    expect(value.unreadable).toEqual([]);
    expect(value.rows[0]).toMatchObject({ org: '北區,一', name: '甲隊' });
  });

  it('keeps the original text of an unreadable line', () => {
    const value = parse('北區,甲隊\n"北區,壞行');

    expect(value.unreadable).toEqual([2]);
    expect(value.unreadableText).toEqual({ 2: '"北區,壞行' });
  });

  it('warns about a line whose only data sits under unrecognised columns, without blocking', () => {
    const value = parse('單位,隊伍名稱,備註\n北區,甲隊,\n,,只有備註');

    expect(value.issues).toEqual([
      { rowNumber: 3, column: '隊伍名稱', severity: 'warning', message: '這一行只有未辨識的欄位有資料，不會匯入。' },
    ]);
    const preview = validatePastedTeams(value, '男子雙人', []);
    expect(preview.importable).toBe(true);
    expect(preview.validRows).toHaveLength(1);
  });
});
