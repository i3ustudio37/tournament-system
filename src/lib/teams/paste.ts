/**
 * Pure parser and validation adapter for the plain-text team paste flow (#5).
 *
 * A pasted roster is one team per line, split on TAB or a half-width comma,
 * with an optional header row. The header aliases and the field order are the
 * ones the spreadsheet reader uses (`./headers.ts`), so a column means the same
 * thing pasted as it does uploaded. Validation of the rows themselves is the
 * shared `validateRows`; this file only turns text into rows and says what it
 * understood, so the preview can show the director before they confirm.
 */

import {
  TEAM_HEADER_FIELDS,
  TEAM_HEADERS,
  headerKey,
  matchTeamHeader,
  type TeamHeaderField,
} from './headers';
import { validateRows } from './validate';
import { MAX_EVENT_TEAMS, type ImportPreview, type RawTeamRow, type RowIssue } from './types';

/** Bound server-action work before splitting or validating an untrusted string. */
export const MAX_PASTE_CHARS = 256 * 1024;

/** A pasted row is always filed under the current division, so 組別 is not a field here. */
export type PasteField = Exclude<TeamHeaderField, 'division'>;

/** The no-header column order, derived from the template order. */
const PASTE_FIELDS: readonly PasteField[] = TEAM_HEADER_FIELDS.filter(
  (field): field is PasteField => field !== 'division',
);

/** Without a header row the columns are fixed: 單位 … 種子序. */
const MAX_COLUMNS_WITHOUT_HEADER = PASTE_FIELDS.length;

/** Field → 0-based column index. */
export type PasteColumnMap = Partial<Record<PasteField, number>>;

export type PasteDelimiter = 'tab' | 'comma';

/** What the whole paste turned out to use; `none` when no line has a second column. */
export type PasteDelimiterSummary = PasteDelimiter | 'mixed' | 'none';

export type SplitLineResult =
  | { cells: string[]; delimiter: PasteDelimiter }
  | { error: string };

export interface PasteHeader {
  columns: PasteColumnMap;
  /** Number of cells in the header row, trailing blanks included. */
  width: number;
  /** Header cells that are not blank and not one of ours, in column order. */
  unrecognized: { index: number; title: string }[];
  /** Header cell indexes that are blank; reported only when data sits under them. */
  blankColumns: number[];
  /** A 「組別」 column was present; it is never imported. */
  hasDivision: boolean;
}

export type DetectHeaderResult = PasteHeader | { duplicate: string } | null;

export interface PasteSummary {
  delimiter: PasteDelimiterSummary;
  /** 1-based physical line of the header row, `null` when there is none. */
  headerRow: number | null;
  /** Unrecognised columns, worded for the preview. They are never imported. */
  unrecognized: string[];
  /** The paste carried a 「組別」 column that was ignored. */
  ignoredDivision: boolean;
}

export interface ParsedPasteTeams {
  /** Every nonblank data line, retaining its original 1-based line number. */
  rows: RawTeamRow[];
  /** Format errors (quotes, too many columns) found while splitting. */
  issues: RowIssue[];
  /** Lines whose cells could not be read; they are shown but never validated. */
  unreadable: number[];
  /** The original text of each unreadable line, by line number, so the preview can show it. */
  unreadableText: Record<number, string>;
  summary: PasteSummary;
}

export type PasteParseResult =
  | { ok: true; value: ParsedPasteTeams }
  | { ok: false; error: string };

export interface PasteTeamsPreview {
  /** Source rows are kept so the director can see every line, including errors. */
  rows: RawTeamRow[];
  /** Only rows accepted by the existing team validator can reach appendTeams. */
  validRows: ImportPreview['rows'];
  issues: RowIssue[];
  importable: boolean;
  /** The original text of each line that could not be split into cells. */
  unreadableText: Record<number, string>;
  summary: PasteSummary;
}

/** The blanks a quoted field may be padded with; TAB is a separator, not padding. */
function isPadding(char: string | undefined): boolean {
  return char === ' ' || char === '\u3000' || char === '\u00a0';
}

/**
 * Split one line into cells, honouring CSV double quotes.
 *
 * One left-to-right pass with no backtracking: the cost is linear in the line
 * however many quotes it holds. TAB wins over comma when the line has any TAB,
 * which is what Excel copies; the full-width 「，」 is just a character.
 */
export function splitPastedLine(line: string): SplitLineResult {
  const delimiter: PasteDelimiter = line.includes('\t') ? 'tab' : 'comma';
  const separator = delimiter === 'tab' ? '\t' : ',';
  const cells: string[] = [];
  const length = line.length;
  let start = 0;

  for (;;) {
    let cursor = start;
    while (isPadding(line[cursor])) cursor += 1;

    if (line[cursor] !== '"') {
      // A quote that does not open the field is an ordinary character.
      let end = start;
      while (end < length && line[end] !== separator) end += 1;
      cells.push(line.slice(start, end));
      if (end >= length) return { cells, delimiter };
      start = end + 1;
      continue;
    }

    let value = '';
    let closed = false;
    cursor += 1;
    while (cursor < length) {
      if (line[cursor] === '"') {
        if (line[cursor + 1] === '"') {
          value += '"';
          cursor += 2;
          continue;
        }
        closed = true;
        cursor += 1;
        break;
      }
      value += line[cursor];
      cursor += 1;
    }

    if (!closed) {
      // A quote that runs past the end of the line is also what a quoted
      // newline looks like, since lines are split before cells are read.
      return { error: '引號沒有關閉；欄位內不能換行，請把這一格放在同一行。' };
    }

    while (isPadding(line[cursor])) cursor += 1;
    if (cursor < length && line[cursor] !== separator) {
      return { error: '引號結束後還有其他文字，請把整格用雙引號包住。' };
    }

    cells.push(value);
    if (cursor >= length) return { cells, delimiter };
    start = cursor + 1;
  }
}

/** Blank by the same rule header cells use: every kind of whitespace counts. */
function isBlankCell(cell: string): boolean {
  return headerKey(cell) === '';
}

/**
 * Read a row as a header row, or `null` when it is data.
 *
 * It is a header only when it names 隊伍名稱 (or 隊名) and at least one other
 * known column, so a team that happens to be called 「隊名」 is not swallowed.
 */
export function detectHeader(cells: readonly string[]): DetectHeaderResult {
  const matched = cells.map((cell) => matchTeamHeader(cell));
  const known = matched.filter((field) => field !== null).length;
  if (!matched.includes('name') || known < 2) return null;

  const columns: PasteColumnMap = {};
  const seen = new Set<TeamHeaderField>();
  const unrecognized: PasteHeader['unrecognized'] = [];
  const blankColumns: number[] = [];
  let hasDivision = false;

  for (let index = 0; index < cells.length; index += 1) {
    const field = matched[index];
    if (field === null) {
      if (isBlankCell(cells[index])) blankColumns.push(index);
      else unrecognized.push({ index, title: cells[index].trim() });
      continue;
    }
    if (seen.has(field)) return { duplicate: TEAM_HEADERS[field] };
    seen.add(field);
    if (field === 'division') hasDivision = true;
    else columns[field] = index;
  }

  return { columns, width: cells.length, unrecognized, blankColumns, hasDivision };
}

/**
 * Pick a row's values out of its cells: by the header's columns, or in the
 * fixed order when there is no header. Missing trailing cells stay unset, and
 * 組別 is never set so `validateRows` files the row under the current division.
 */
export function mapCells(
  cells: readonly string[],
  mapping: PasteColumnMap | null,
): Omit<RawTeamRow, 'rowNumber'> {
  const row: Omit<RawTeamRow, 'rowNumber'> = {};
  PASTE_FIELDS.forEach((field, order) => {
    const value = cells[mapping === null ? order : (mapping[field] ?? -1)];
    if (value !== undefined) row[field] = value;
  });
  return row;
}

/** Index (0-based) of the last cell with anything in it, or -1. */
function lastFilledIndex(cells: readonly string[]): number {
  for (let index = cells.length - 1; index >= 0; index -= 1) {
    if (!isBlankCell(cells[index])) return index;
  }
  return -1;
}

function summariseDelimiters(found: ReadonlySet<PasteDelimiter>): PasteDelimiterSummary {
  if (found.size === 0) return 'none';
  if (found.size === 2) return 'mixed';
  return found.has('tab') ? 'tab' : 'comma';
}

/**
 * Parse pasted text into rows, one nonblank line per row.
 * Blank lines are ignored, while the reported row number always refers to the
 * original pasted text. A line that cannot be read, or that has more columns
 * than the header (or the fixed order) allows, is reported instead of being
 * silently cut short.
 */
export function parsePastedTeams(raw: unknown): PasteParseResult {
  if (typeof raw !== 'string') {
    return { ok: false, error: '貼上內容格式不正確，請重新貼上隊伍名單。' };
  }

  if (raw.length > MAX_PASTE_CHARS) {
    return {
      ok: false,
      error: `貼上內容過長，最多 ${MAX_PASTE_CHARS.toLocaleString('zh-TW')} 個字元。`,
    };
  }

  const rows: RawTeamRow[] = [];
  const issues: RowIssue[] = [];
  const unreadable: number[] = [];
  const unreadableText: Record<number, string> = {};
  const delimiters = new Set<PasteDelimiter>();
  // A BOM (Excel's UTF-8 CSV) would otherwise hide a quote that opens the first cell.
  const lines = raw.replace(/^\uFEFF/u, '').split(/\r\n|\n|\r/u);
  let header: PasteHeader | null = null;
  let headerRow: number | null = null;
  let seenContent = false;
  const dataUnderBlank = new Set<number>();

  for (let index = 0; index < lines.length; index += 1) {
    const rowNumber = index + 1;
    const split = splitPastedLine(lines[index]);
    if ('cells' in split && split.cells.every(isBlankCell)) continue;

    const isFirstContent = !seenContent;
    seenContent = true;

    if (isFirstContent && 'cells' in split) {
      const detected = detectHeader(split.cells);
      if (detected !== null && 'duplicate' in detected) {
        return {
          ok: false,
          error: `標題列的「${detected.duplicate}」出現兩次，請刪掉其中一欄。`,
        };
      }
      if (detected !== null) {
        header = detected;
        headerRow = rowNumber;
        if (split.cells.length > 1) delimiters.add(split.delimiter);
        continue;
      }
    }

    if (rows.length >= MAX_EVENT_TEAMS + 1) {
      return {
        ok: false,
        error:
          `貼上內容超過 ${MAX_EVENT_TEAMS + 1} 筆非空列的預覽上限；` +
          `每場賽事最多新增 ${MAX_EVENT_TEAMS} 隊，請先縮短名單。`,
      };
    }

    if ('error' in split) {
      rows.push({ rowNumber, name: '', org: '' });
      unreadable.push(rowNumber);
      unreadableText[rowNumber] = lines[index];
      issues.push({
        rowNumber,
        column: TEAM_HEADERS.name,
        severity: 'error',
        message: split.error,
      });
      continue;
    }

    const { cells } = split;
    if (cells.length > 1) delimiters.add(split.delimiter);
    const mapped = mapCells(cells, header?.columns ?? null);
    rows.push({ rowNumber, ...mapped });

    // The line has content, but only under columns that are never imported:
    // `validateRows` drops it as blank, so say why instead of losing it quietly.
    if (header !== null && Object.values(mapped).every((value) => isBlankCell(String(value ?? '')))) {
      issues.push({
        rowNumber,
        column: TEAM_HEADERS.name,
        severity: 'warning',
        message: '這一行只有未辨識的欄位有資料，不會匯入。',
      });
    }

    const lastFilled = lastFilledIndex(cells);
    if (header === null && lastFilled >= MAX_COLUMNS_WITHOUT_HEADER) {
      issues.push({
        rowNumber,
        column: TEAM_HEADERS.seed,
        severity: 'error',
        message: `沒有標題列時最多 ${MAX_COLUMNS_WITHOUT_HEADER} 欄（單位到種子序），這一行有 ${lastFilled + 1} 欄。`,
      });
    } else if (header !== null) {
      if (lastFilled >= header.width) {
        issues.push({
          rowNumber,
          column: TEAM_HEADERS.name,
          severity: 'error',
          message: '這一行的欄位比標題列多，多出的內容不會匯入，請刪除或補上標題。',
        });
      }
      for (const column of header.blankColumns) {
        if (cells[column] !== undefined && !isBlankCell(cells[column])) dataUnderBlank.add(column);
      }
    }
  }

  const unrecognized =
    header === null
      ? []
      : [
          ...header.unrecognized.map(({ index, title }) => ({ index, label: title })),
          ...[...dataUnderBlank].map((index) => ({ index, label: `第 ${index + 1} 欄（沒有標題）` })),
        ]
          .sort((left, right) => left.index - right.index)
          .map(({ label }) => label);

  return {
    ok: true,
    value: {
      rows,
      issues,
      unreadable,
      unreadableText,
      summary: {
        delimiter: summariseDelimiters(delimiters),
        headerRow,
        unrecognized,
        ignoredDivision: header?.hasDivision ?? false,
      },
    },
  };
}

/** Apply the existing import rules to a single already-authorised division. */
export function validatePastedTeams(
  parsed: ParsedPasteTeams,
  divisionName: string,
  existingNames: readonly string[],
): PasteTeamsPreview {
  const unreadable = new Set(parsed.unreadable);
  const validated: ImportPreview = validateRows(
    parsed.rows.filter((row) => !unreadable.has(row.rowNumber)),
    { divisions: [{ name: divisionName, existingNames }] },
  );
  const issues = [...validated.issues, ...parsed.issues].sort(
    (left, right) => left.rowNumber - right.rowNumber,
  );

  return {
    rows: parsed.rows,
    validRows: validated.rows,
    issues,
    importable:
      validated.importable && !parsed.issues.some((issue) => issue.severity === 'error'),
    unreadableText: parsed.unreadableText,
    summary: parsed.summary,
  };
}
