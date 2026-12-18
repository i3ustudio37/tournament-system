/**
 * Team roster — staff and member names (#4).
 *
 * Seven optional names per team: 領隊、管理、教練、隊員 1～4. They are shown on
 * the public page to anyone without signing in, so every value goes through the
 * shared public-text rule (`@/lib/text/public-text`), the same rule the database
 * enforces with `private.public_text_valid_v1` on each column (M4,
 * `20261007090000_roster_and_units.sql`).
 *
 * TS field names mirror the columns one to one (`member1` ↔ `member_1`), so a
 * row read back from the database can be written back exactly — which is what
 * `restore` in `./repository.ts` needs after a failed overwrite.
 *
 * Pure, so it can be tested without a request.
 */

import type { Tables } from '@/lib/supabase/database.types';
import { MAX_PERSON_NAME_LENGTH, normalizePublicText } from '@/lib/text/public-text';

export const TEAM_STAFF_FIELDS = [
  'leader',
  'manager',
  'coach',
  'member1',
  'member2',
  'member3',
  'member4',
] as const;

export type TeamStaffField = (typeof TEAM_STAFF_FIELDS)[number];

/** `null` means "not stated"; an empty string is never stored. */
export type TeamStaff = Record<TeamStaffField, string | null>;

export const EMPTY_TEAM_STAFF: TeamStaff = {
  leader: null,
  manager: null,
  coach: null,
  member1: null,
  member2: null,
  member3: null,
  member4: null,
};

/** The header each field uses in the spreadsheet and the import preview. */
export const TEAM_STAFF_HEADERS = {
  leader: '領隊',
  manager: '管理',
  coach: '教練',
  member1: '隊員1',
  member2: '隊員2',
  member3: '隊員3',
  member4: '隊員4',
} as const satisfies Record<TeamStaffField, string>;

export type TeamStaffHeader = (typeof TEAM_STAFF_HEADERS)[TeamStaffField];

/** The label the form, the expanded roster row and the printed roster use. */
export const TEAM_STAFF_LABELS_DISPLAY = {
  leader: '領隊',
  manager: '管理',
  coach: '教練',
  member1: '隊員 1',
  member2: '隊員 2',
  member3: '隊員 3',
  member4: '隊員 4',
} as const satisfies Record<TeamStaffField, string>;

/** What a message calls the field. */
const TEAM_STAFF_LABELS: Record<TeamStaffField, string> = {
  leader: '領隊',
  manager: '管理',
  coach: '教練',
  member1: '第 1 位隊員',
  member2: '第 2 位隊員',
  member3: '第 3 位隊員',
  member4: '第 4 位隊員',
};

const MEMBER_FIELDS = ['member1', 'member2', 'member3', 'member4'] as const;

type StaffColumns = Pick<
  Tables<'teams'>,
  'leader' | 'manager' | 'coach' | 'member_1' | 'member_2' | 'member_3' | 'member_4'
>;

export function teamStaffMessage(field: TeamStaffField, reason: 'tooLong' | 'forbidden'): string {
  const label = TEAM_STAFF_LABELS[field];
  return reason === 'tooLong'
    ? `${label}的姓名不可超過 ${MAX_PERSON_NAME_LENGTH} 個字。`
    : `${label}的姓名不可包含控制字元或文字方向控制字元。`;
}

export type TeamStaffResult =
  | { ok: true; value: TeamStaff }
  | { ok: false; field: TeamStaffField; reason: 'tooLong' | 'forbidden'; error: string };

/**
 * Normalise the seven raw values.
 *
 * Each is trimmed with the shared blank set; blank becomes `null`. Members are
 * then moved forward so filled slots are contiguous (隊員 1、3 → 隊員 1、2):
 * the database accepts gaps, but nothing the app writes has one.
 */
export function normalizeTeamStaff(
  raw: Partial<Record<TeamStaffField, unknown>>,
): TeamStaffResult {
  const value: TeamStaff = { ...EMPTY_TEAM_STAFF };

  for (const field of TEAM_STAFF_FIELDS) {
    const result = normalizePublicText(raw[field], MAX_PERSON_NAME_LENGTH);
    if (!result.ok) {
      return { ok: false, field, reason: result.reason, error: teamStaffMessage(field, result.reason) };
    }
    value[field] = result.value;
  }

  const members = MEMBER_FIELDS.flatMap((field) => (value[field] === null ? [] : [value[field]]));
  MEMBER_FIELDS.forEach((field, index) => {
    value[field] = members[index] ?? null;
  });

  return { ok: true, value };
}

/** The non-empty member names, in order, skipping any stored gap. */
export function teamMembers(staff: TeamStaff): string[] {
  return MEMBER_FIELDS.flatMap((field) => (staff[field] === null ? [] : [staff[field]]));
}

/** The seven `teams` columns for a write. */
export function staffToColumns(staff: TeamStaff): StaffColumns {
  return {
    leader: staff.leader,
    manager: staff.manager,
    coach: staff.coach,
    member_1: staff.member1,
    member_2: staff.member2,
    member_3: staff.member3,
    member_4: staff.member4,
  };
}

/** The seven columns of a `teams` row, exactly as stored (gaps kept). */
export function staffFromColumns(row: StaffColumns): TeamStaff {
  return {
    leader: row.leader,
    manager: row.manager,
    coach: row.coach,
    member1: row.member_1,
    member2: row.member_2,
    member3: row.member_3,
    member4: row.member_4,
  };
}

/** Just the seven names of anything that carries them (a `TeamRecord`). */
export function pickTeamStaff(source: TeamStaff): TeamStaff {
  return Object.fromEntries(
    TEAM_STAFF_FIELDS.map((field) => [field, source[field]]),
  ) as TeamStaff;
}
