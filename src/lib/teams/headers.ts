/**
 * Team roster — column headers and the aliases a reader accepts for them.
 *
 * One table for every place that reads a header a director typed: the Excel
 * reader (`./parse.ts`) now, and pasted rosters (#5) next. Keeping the aliases
 * here is what makes "隊名" mean the same thing in a pasted roster as in a
 * spreadsheet.
 *
 * The canonical header of each column is what the template, the export and the
 * import preview print. Aliases only widen what is *read*: an old template whose
 * name column says 「隊名」 still imports, and nothing ever writes 「隊名」 again.
 *
 * Pure, so it can be tested without a workbook.
 */

import { TEAM_STAFF_HEADERS } from './staff';

/** Every column a roster file can carry, by the name the code uses for it. */
export type TeamHeaderField =
  | 'division'
  | 'org'
  | 'name'
  | 'leader'
  | 'manager'
  | 'coach'
  | 'member1'
  | 'member2'
  | 'member3'
  | 'member4'
  | 'seed';

/**
 * Columns in template order (#4): 組別、單位、隊伍名稱、領隊、管理、教練、
 * 隊員1～4、種子序. The form, the expanded roster row and the printed roster
 * use the same order without 組別.
 */
export const TEAM_HEADER_FIELDS = [
  'division',
  'org',
  'name',
  'leader',
  'manager',
  'coach',
  'member1',
  'member2',
  'member3',
  'member4',
  'seed',
] as const satisfies readonly TeamHeaderField[];

/** The header each column is written with. */
export const TEAM_HEADERS = {
  division: '組別',
  org: '單位',
  name: '隊伍名稱',
  ...TEAM_STAFF_HEADERS,
  seed: '種子序',
} as const satisfies Record<TeamHeaderField, string>;

/**
 * Other spellings read as the same column. 「隊名」 is the old template's name
 * header; 「種子」 is the short form people type when pasting.
 */
const HEADER_ALIASES: Partial<Record<TeamHeaderField, readonly string[]>> = {
  name: ['隊名'],
  seed: ['種子'],
};

/**
 * The comparison key for a header cell: every kind of whitespace removed,
 * full-width digits and letters folded to half-width (NFKC), case ignored.
 * 「隊員１」, 「隊員 1」 and 「隊員1」 are one header.
 */
export function headerKey(value: string): string {
  return value.normalize('NFKC').replace(/[\s\u200b\ufeff]+/gu, '').toLowerCase();
}

const FIELD_BY_KEY: ReadonlyMap<string, TeamHeaderField> = new Map(
  TEAM_HEADER_FIELDS.flatMap((field) =>
    [TEAM_HEADERS[field], ...(HEADER_ALIASES[field] ?? [])].map(
      (spelling) => [headerKey(spelling), field] as const,
    ),
  ),
);

/** The column a header cell names, or `null` when it is not one of ours. */
export function matchTeamHeader(value: string): TeamHeaderField | null {
  return FIELD_BY_KEY.get(headerKey(value)) ?? null;
}
