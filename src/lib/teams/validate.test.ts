import { describe, expect, it } from 'vitest';

import { EMPTY_TEAM_STAFF } from './staff';
import { validateRows, type ValidationContext } from './validate';
import {
  MAX_NAME_LENGTH,
  MAX_ORG_LENGTH,
  MAX_SEED,
  MAX_TEAMS,
  type RawTeamRow,
} from './types';

function row(rowNumber: number, name?: string, org?: string, seed?: string | number): RawTeamRow {
  const blank = (name === undefined || name === '') && (org === undefined || org === '') && (seed === undefined || seed === '');
  return { rowNumber, division: blank ? undefined : ONLY, name, org, seed };
}

/**
 * 這一場賽事只有一個組別。
 *
 * 底下大部分測試問的都是和組別無關的事——隊名、種子序、長度——而在只有一個組別的
 * 賽事裡，空白的組別欄只有一個可能的答案，所以它們的行為和加入組別之前完全相同。
 * 這正是這個 helper 存在的意義：讓「值變了」的測試是真的變了，而不是被 context
 * 的形狀改動淹沒。
 */
const ONLY = '男子雙人';

function context(existingNames: readonly string[] = []): ValidationContext {
  return { divisions: [{ name: ONLY, existingNames }] };
}

describe('validateRows — name rules', () => {
  it('accepts a clean roster and trims name and org', () => {
    const preview = validateRows(
      [row(2, '  台北磐石 ', ' 雲杏市滾球協會 ', 1), row(3, '高雄海風', '', 2)],
      context(),
    );

    expect(preview.issues).toEqual([]);
    expect(preview.importable).toBe(true);
    expect(preview.rows).toEqual([
      { rowNumber: 2, divisionName: ONLY, name: '台北磐石', org: '雲杏市滾球協會', seed: 1, ...EMPTY_TEAM_STAFF },
      { rowNumber: 3, divisionName: ONLY, name: '高雄海風', org: null, seed: 2, ...EMPTY_TEAM_STAFF },
    ]);
  });

  it('rejects a blank or whitespace-only name', () => {
    const preview = validateRows([row(2, '   ', '某單位'), row(3, '　', '', 4)], context());

    expect(preview.issues).toHaveLength(2);
    expect(preview.issues.every((i) => i.severity === 'error' && i.column === '隊伍名稱')).toBe(true);
    expect(preview.issues.map((i) => i.rowNumber)).toEqual([2, 3]);
    expect(preview.rows).toEqual([]);
    expect(preview.importable).toBe(false);
  });

  it('flags every row of a duplicate name set, not only the later one', () => {
    const preview = validateRows(
      [row(2, '台北磐石'), row(3, '高雄海風'), row(4, '台北磐石'), row(5, '台北磐石')],
      context(),
    );

    expect(preview.issues.map((i) => i.rowNumber)).toEqual([2, 4, 5]);
    expect(preview.issues.every((i) => i.severity === 'error')).toBe(true);
    expect(preview.rows.map((r) => r.name)).toEqual(['高雄海風']);
    expect(preview.importable).toBe(false);
  });

  it('treats case and full-width/half-width spacing as the same name', () => {
    const preview = validateRows(
      [row(2, 'Taipei Rock'), row(3, 'taipei  rock'), row(4, 'Taipei　Rock')],
      context(),
    );

    expect(preview.issues.map((i) => i.rowNumber)).toEqual([2, 3, 4]);
    expect(preview.rows).toEqual([]);
  });

  it('rejects a name that collides with an existing team, ignoring case and spacing', () => {
    const preview = validateRows([row(2, ' 台北 磐石'), row(3, '高雄海風')], context(['台北　磐石']));

    expect(preview.issues).toHaveLength(1);
    expect(preview.issues[0]).toMatchObject({ rowNumber: 2, column: '隊伍名稱', severity: 'error' });
    expect(preview.rows.map((r) => r.name)).toEqual(['高雄海風']);
    expect(preview.importable).toBe(false);
  });

  // Defect 4: a name made only of zero-width characters looks empty in Excel
  // and also passes Postgres's `length(btrim(name)) > 0`, since `btrim` does
  // not strip U+200B. It must be treated as blank, not as a real team.
  it('rejects a name consisting only of a zero-width character', () => {
    const preview = validateRows([{ rowNumber: 2, division: ONLY, name: '​' }], context());

    expect(preview.issues).toHaveLength(1);
    expect(preview.issues[0]).toMatchObject({
      rowNumber: 2,
      column: '隊伍名稱',
      severity: 'error',
    });
    expect(preview.rows).toEqual([]);
    expect(preview.importable).toBe(false);
  });

  it('treats names differing only by an embedded zero-width character as duplicates', () => {
    const preview = validateRows(
      [row(2, '台北磐石'), row(3, '台北​磐石')],
      context(),
    );

    expect(preview.issues).toHaveLength(2);
    expect(preview.issues.every((i) => i.severity === 'error' && i.column === '隊伍名稱')).toBe(true);
    expect(preview.issues.map((i) => i.rowNumber)).toEqual([2, 3]);
    expect(preview.rows).toEqual([]);
    expect(preview.importable).toBe(false);
  });

  // Defect 5: macOS paste is the standard source of NFD text (e.g. an accent
  // as a base letter followed by a combining mark). The docstring on
  // `nameKey` already claims the comparison is "deliberately forgiving", so
  // an NFC/NFD pair must be recognised as the same name.
  it('treats an NFC name and its NFD-normalised equivalent as duplicates', () => {
    const nfc = 'Café'; // 'é' as a single precomposed code point
    const nfd = 'Café'; // 'e' + combining acute accent
    expect(nfc).not.toBe(nfd);
    expect(nfc.normalize('NFC')).toBe(nfc);

    const preview = validateRows([row(2, nfc), row(3, nfd)], context());

    expect(preview.issues).toHaveLength(2);
    expect(preview.issues.every((i) => i.severity === 'error' && i.column === '隊伍名稱')).toBe(true);
    expect(preview.rows).toEqual([]);
    expect(preview.importable).toBe(false);
  });

  it('detects an NFD name as colliding with an existing NFC name', () => {
    const nfc = 'Café';
    const nfd = 'Café';

    const preview = validateRows([row(2, nfd)], context([nfc]));

    expect(preview.issues).toHaveLength(1);
    expect(preview.issues[0]).toMatchObject({ rowNumber: 2, column: '隊伍名稱', severity: 'error' });
    expect(preview.rows).toEqual([]);
    expect(preview.importable).toBe(false);
  });
});

describe('validateRows — seed rules', () => {
  it('leaves a blank seed as null without an issue', () => {
    const preview = validateRows([row(2, '台北磐石'), row(3, '高雄海風', '', '  ')], context());

    expect(preview.issues).toEqual([]);
    expect(preview.rows.map((r) => r.seed)).toEqual([null, null]);
  });

  it.each([
    ['text', '第一'],
    ['zero', 0],
    ['negative', -3],
    ['decimal', 1.5],
    ['numeric text decimal', '2.5'],
  ])('warns and drops a seed that is %s', (_label, seed) => {
    const preview = validateRows([row(2, '台北磐石', '', seed)], context());

    expect(preview.issues).toHaveLength(1);
    expect(preview.issues[0]).toMatchObject({
      rowNumber: 2,
      column: '種子序',
      severity: 'warning',
    });
    expect(preview.rows).toEqual([{ rowNumber: 2, divisionName: ONLY, name: '台北磐石', org: null, seed: null, ...EMPTY_TEAM_STAFF }]);
    expect(preview.importable).toBe(true);
  });

  it('accepts a numeric string seed', () => {
    const preview = validateRows([row(2, '台北磐石', '', ' 7 ')], context());

    expect(preview.issues).toEqual([]);
    expect(preview.rows[0].seed).toBe(7);
  });

  it('drops every seed in a duplicate set and warns on each row', () => {
    const preview = validateRows(
      [row(2, 'A', '', 1), row(3, 'B', '', 1), row(4, 'C', '', 1), row(5, 'D', '', 2)],
      context(),
    );

    expect(preview.issues.map((i) => i.rowNumber)).toEqual([2, 3, 4]);
    expect(preview.issues.every((i) => i.severity === 'warning' && i.column === '種子序')).toBe(
      true,
    );
    expect(preview.rows.map((r) => r.seed)).toEqual([null, null, null, 2]);
    expect(preview.importable).toBe(true);
  });

  // Defect 1: parseSeed silently coerced non-numeric text (hex, exponential,
  // an explicit sign) via a bare `Number()` call.
  it.each([
    ['hex', '0x10'],
    ['exponential', '1e3'],
    ['explicit sign', '+2'],
  ])('warns and drops a seed that looks numeric to Number() but is %s', (_label, seed) => {
    const preview = validateRows([row(2, '台北磐石', '', seed)], context());

    expect(preview.issues).toHaveLength(1);
    expect(preview.issues[0]).toMatchObject({
      rowNumber: 2,
      column: '種子序',
      severity: 'warning',
    });
    expect(preview.rows).toEqual([{ rowNumber: 2, divisionName: ONLY, name: '台北磐石', org: null, seed: null, ...EMPTY_TEAM_STAFF }]);
    expect(preview.importable).toBe(true);
  });

  it('still accepts a whole number written as a decimal string, e.g. "1.0"', () => {
    const preview = validateRows([row(2, '台北磐石', '', '1.0')], context());

    expect(preview.issues).toEqual([]);
    expect(preview.rows).toEqual([{ rowNumber: 2, divisionName: ONLY, name: '台北磐石', org: null, seed: 1, ...EMPTY_TEAM_STAFF }]);
  });

  // Defect 2: a seed that is a positive JS integer but outside Postgres int4
  // range (`teams.seed` is `integer`) used to pass the preview and fail the
  // INSERT with no row number attached.
  it.each([
    ['one past int4 max', 2147483648],
    ['well past the safe-integer boundary', 9007199254740992],
    ['far out of range float', 1e300],
  ])('warns and drops a seed that is %s', (_label, seed) => {
    const preview = validateRows([row(2, '台北磐石', '', seed)], context());

    expect(preview.issues).toHaveLength(1);
    expect(preview.issues[0]).toMatchObject({
      rowNumber: 2,
      column: '種子序',
      severity: 'warning',
    });
    expect(preview.rows).toEqual([{ rowNumber: 2, divisionName: ONLY, name: '台北磐石', org: null, seed: null, ...EMPTY_TEAM_STAFF }]);
    expect(preview.importable).toBe(true);
  });

  it('accepts a seed exactly at MAX_SEED', () => {
    const preview = validateRows([row(2, '台北磐石', '', MAX_SEED)], context());

    expect(preview.issues).toEqual([]);
    expect(preview.rows[0].seed).toBe(MAX_SEED);
  });
});

// Defect 3: no length guard against the database CHECK constraints, so a name
// or org that validated clean in the preview was rejected by Postgres with no
// row number.
describe('validateRows — length limits', () => {
  it('errors on a name longer than MAX_NAME_LENGTH, stating the limit and the actual length', () => {
    const longName = '台'.repeat(300);
    const preview = validateRows([row(2, longName, '正常單位', 1)], context());

    expect(preview.issues).toHaveLength(1);
    expect(preview.issues[0]).toMatchObject({
      rowNumber: 2,
      column: '隊伍名稱',
      severity: 'error',
    });
    expect(preview.issues[0].message).toContain(String(MAX_NAME_LENGTH));
    expect(preview.issues[0].message).toContain(String(longName.length));
    expect(preview.rows).toEqual([]);
    expect(preview.importable).toBe(false);
  });

  it('accepts a name of exactly MAX_NAME_LENGTH', () => {
    const name = '台'.repeat(MAX_NAME_LENGTH);
    const preview = validateRows([row(2, name)], context());

    expect(preview.issues).toEqual([]);
    expect(preview.importable).toBe(true);
  });

  it('warns and drops an org longer than MAX_ORG_LENGTH, keeping the row importable', () => {
    const longOrg = '單'.repeat(500);
    const preview = validateRows([row(2, '台北磐石', longOrg, 1)], context());

    expect(preview.issues).toHaveLength(1);
    expect(preview.issues[0]).toMatchObject({
      rowNumber: 2,
      column: '單位',
      severity: 'warning',
    });
    expect(preview.issues[0].message).toContain(String(MAX_ORG_LENGTH));
    expect(preview.issues[0].message).toContain(String(longOrg.length));
    expect(preview.rows).toEqual([{ rowNumber: 2, divisionName: ONLY, name: '台北磐石', org: null, seed: 1, ...EMPTY_TEAM_STAFF }]);
    expect(preview.importable).toBe(true);
  });
});

describe('validateRows — sheet-level rules', () => {
  it('skips entirely blank rows silently', () => {
    const preview = validateRows(
      [row(2, '台北磐石'), row(3), row(4, '', '', ''), row(5, '高雄海風')],
      context(),
    );

    expect(preview.issues).toEqual([]);
    expect(preview.rows.map((r) => r.rowNumber)).toEqual([2, 5]);
  });

  it('errors once past MAX_TEAMS, naming the first over-limit row', () => {
    const rows = Array.from({ length: MAX_TEAMS + 3 }, (_, i) => row(i + 2, `隊伍 ${i + 1}`));

    const preview = validateRows(rows, context());

    const errors = preview.issues.filter((i) => i.severity === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ rowNumber: MAX_TEAMS + 2, column: '隊伍名稱' });
    expect(preview.importable).toBe(false);
  });

  it('allows exactly MAX_TEAMS rows', () => {
    const rows = Array.from({ length: MAX_TEAMS }, (_, i) => row(i + 2, `隊伍 ${i + 1}`));

    const preview = validateRows(rows, context());

    expect(preview.issues).toEqual([]);
    expect(preview.importable).toBe(true);
  });

  it('orders issues by row number, then by column order', () => {
    const preview = validateRows(
      [row(5, '', '', '壞的'), row(3, '重複'), row(4, '重複', '', 'x')],
      context(),
    );

    expect(preview.issues.map((i) => [i.rowNumber, i.column])).toEqual([
      [3, '隊伍名稱'],
      [4, '隊伍名稱'],
      [4, '種子序'],
      [5, '隊伍名稱'],
      [5, '種子序'],
    ]);
  });
});

describe('validateRows — staff and member names (M4)', () => {
  it('trims names, stores blanks as null and moves members forward', () => {
    const preview = validateRows(
      [{
        ...row(2, '台北磐石'),
        leader: ' 風杏君\u3000',
        coach: '',
        member1: '甲',
        member3: '\u200B丙',
      }],
      context(),
    );

    expect(preview.issues).toEqual([]);
    expect(preview.rows).toEqual([{
      rowNumber: 2,
      divisionName: ONLY,
      name: '台北磐石',
      org: null,
      seed: null,
      ...EMPTY_TEAM_STAFF,
      leader: '風杏君',
      member1: '甲',
      member2: '丙',
    }]);
  });

  it('warns and drops only the bad name, keeping the team and the other names', () => {
    const preview = validateRows(
      [{ ...row(2, '台北磐石'), leader: '王'.repeat(41), member1: '甲\u202E乙', member2: '丙' }],
      context(),
    );

    expect(preview.importable).toBe(true);
    expect(preview.issues).toEqual([
      expect.objectContaining({ rowNumber: 2, column: '領隊', severity: 'warning' }),
      expect.objectContaining({ rowNumber: 2, column: '隊員1', severity: 'warning' }),
    ]);
    expect(preview.rows[0]).toMatchObject({ leader: null, member1: '丙', member2: null });
  });

  it('a row with only staff names is not blank, so its missing team name is an error', () => {
    const preview = validateRows([{ rowNumber: 2, division: ONLY, coach: '風藍君' }], context());

    expect(preview.importable).toBe(false);
    expect(preview.issues[0]).toMatchObject({ rowNumber: 2, column: '隊伍名稱', severity: 'error' });
  });

  it('orders staff issues between 單位 and 種子序', () => {
    const preview = validateRows(
      [{ ...row(2, '台北磐石', '單'.repeat(MAX_ORG_LENGTH + 1), 'x'), member4: '王'.repeat(41) }],
      context(),
    );

    expect(preview.issues.map((i) => i.column)).toEqual(['單位', '隊員4', '種子序']);
  });
});
