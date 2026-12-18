/**
 * Team roster — the database mapping.
 *
 * Turns validated rows into `teams` inserts. Pure and Supabase-free, so the one
 * decision worth testing here — how `team_no` is assigned — can be exercised
 * directly.
 *
 * Why `team_no` is computed in the application at all: the column is `not null`
 * with no default, and it is what appears beside a team on a printed schedule.
 * Postgres could generate it with a sequence, but a sequence is global and
 * these numbers are per division（`0003_divisions.sql` 把 `unique (tournament_id,
 * team_no)` 收窄成 `unique (division_id, team_no)`），所以號碼要從**同一個組別**
 * 已經有的資料列推出來——隊伍不跨組別，男子雙人和女子三人各自都有自己的第 1 隊。
 */

import type { TablesInsert } from '@/lib/supabase/database.types';

import { staffToColumns, type TeamStaff } from './staff';
import type { ValidTeamRow } from './types';

/** The name/org/seed and staff names of one team, without any of the
 *  database bookkeeping. */
export interface TeamFields extends TeamStaff {
  name: string;
  org: string | null;
  seed: number | null;
}

/**
 * The full row a snapshot needs to be put back exactly: id and number included,
 * every staff column as stored. Used by `restore` after a failed overwrite.
 */
export interface TeamSnapshotRow extends TeamStaff {
  id: string;
  divisionId: string;
  name: string;
  org: string | null;
  seed: number | null;
  teamNo: number;
}

/** Re-inserts for a snapshot, column for column (`./repository.ts` `restore`). */
export function toRestoreInserts(
  tournamentId: string,
  snapshot: readonly TeamSnapshotRow[],
): TablesInsert<'teams'>[] {
  return snapshot.map((team) => ({
    id: team.id,
    tournament_id: tournamentId,
    division_id: team.divisionId,
    name: team.name,
    org: team.org,
    seed: team.seed,
    team_no: team.teamNo,
    ...staffToColumns(team),
  }));
}

/**
 * The next free number, given the numbers already in use.
 *
 * One past the highest, never the lowest gap. Filling a gap would put a number
 * back on a team that is not the one the schedule already calls by it, and
 * these numbers are printed and read out at the courts — a hole in the
 * numbering is easier to live with than a number that means two things.
 * Deleting the *last* team does free its number again, which is the one case
 * where nothing else has been printed in between.
 *
 * Non-integers and numbers below 1 are ignored rather than trusted: the column
 * is `check (team_no > 0)`, so a stored value outside that range is impossible,
 * and treating a corrupt one as the maximum would push every future number out
 * with it.
 */
export function nextTeamNo(existing: readonly number[]): number {
  let highest = 0;

  for (const value of existing) {
    if (Number.isInteger(value) && value > highest) highest = value;
  }

  return highest + 1;
}

/**
 * 一支隊伍歸屬的地方：賽事 + 組別。
 *
 * 兩個都要，而不是只給組別再回頭查賽事。`teams.tournament_id` 是去正規化的欄
 * 位，RLS 直接用它做一次主鍵查找（見 `0001_init.sql`）；資料庫用一條
 * `(division_id, tournament_id) → divisions (id, tournament_id)` 的複合外鍵保
 * 證兩者一致，所以這裡照實兩個都帶。
 */
export interface TeamOwner {
  tournamentId: string;
  divisionId: string;
}

/**
 * Insert rows for a whole import.
 *
 * `existingTeamNos` is what keeps an append stable: the numbers already issued
 * are left alone and the new teams continue from the end. Pass an empty array
 * for an overwrite, where nothing survives and numbering restarts at 1.
 *
 * The order of `rows` is the order of the spreadsheet, so the numbers follow
 * the file the director filled in rather than an alphabetical accident.
 */
export function toTeamInserts(
  owner: TeamOwner,
  rows: readonly ValidTeamRow[],
  existingTeamNos: readonly number[] = [],
): TablesInsert<'teams'>[] {
  let teamNo = nextTeamNo(existingTeamNos);

  return rows.map((row) => ({
    tournament_id: owner.tournamentId,
    division_id: owner.divisionId,
    name: row.name,
    org: row.org,
    seed: row.seed,
    team_no: teamNo++,
    ...staffToColumns(row),
  }));
}

/**
 * 一個組別在這次匯入裡分到的那一段。
 *
 * `existingTeamNos` 只能是**這個組別**已經發出去的號碼。這是整份檔案涵蓋多個組別
 * 之後最容易寫錯的一行：拿整場賽事的號碼去續號，男子雙人的第 1 隊會變成第 87
 * 隊，而且不會有任何錯誤——`unique (division_id, team_no)` 對跳號沒有意見，只有印
 * 出來的秩序冊會不對。覆寫的組別傳空陣列，號碼從 1 重來。
 */
export interface DivisionTeamImport {
  divisionId: string;
  rows: readonly ValidTeamRow[];
  existingTeamNos?: readonly number[];
}

/**
 * 一次匯入橫跨好幾個組別時的所有 insert。
 *
 * 每一組各自從自己的號碼續下去，組與組之間互不影響——這就是「隊伍不跨組別」在編號
 * 上的樣子。回傳的順序是 `groups` 的順序，也就是呼叫端決定的組別順序。
 */
export function toEventTeamInserts(
  tournamentId: string,
  groups: readonly DivisionTeamImport[],
): TablesInsert<'teams'>[] {
  return groups.flatMap((group) =>
    toTeamInserts(
      { tournamentId, divisionId: group.divisionId },
      group.rows,
      group.existingTeamNos ?? [],
    ),
  );
}

/** One manually added team, numbered the same way a whole import is. */
export function toTeamInsert(
  owner: TeamOwner,
  fields: TeamFields,
  existingTeamNos: readonly number[] = [],
): TablesInsert<'teams'> {
  return {
    tournament_id: owner.tournamentId,
    division_id: owner.divisionId,
    name: fields.name,
    org: fields.org,
    seed: fields.seed,
    team_no: nextTeamNo(existingTeamNos),
    ...staffToColumns(fields),
  };
}
