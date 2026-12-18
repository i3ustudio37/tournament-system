/**
 * Team roster — every read and write that touches the database.
 *
 * Server modules only. `server-only` makes a mistaken client import a build
 * error rather than a runtime one, which matters here because the alternative —
 * a browser querying `teams` directly — is precisely what the Server Actions
 * above this file exist to avoid.
 *
 * Ownership is re-checked in this layer as well as in RLS. The policies in
 * `supabase/migrations/0001_init.sql` already scope every row to the operator
 * who owns the tournament, and `owns()` below asks the same question again. The
 * redundancy is the point: RLS is one edit away from being widened — a policy
 * rewritten for the public scoreboard, a `using (true)` typed while debugging —
 * and on that day these functions still refuse.
 */

import 'server-only';

import type { Tables } from '@/lib/supabase/database.types';
import { createClient, type DatabaseClient } from '@/lib/supabase/server';
import { readTournamentUnits, type TournamentUnits } from '@/lib/tournaments/units';

import { describeTeamWriteError, GENERIC_TEAM_WRITE_ERROR } from './errors';
import type { TeamFields, TeamOwner } from './rows';
import { toEventTeamInserts, toRestoreInserts, toTeamInsert } from './rows';
import { staffFromColumns, staffToColumns, type TeamStaff } from './staff';
import type { ValidTeamRow } from './types';

/**
 * Never `*` on `tournaments`: `anon` holds only a column-level grant, so
 * PostgREST expanding `*` into `owner_id` fails the moment the same query shape
 * is reused on a public path. The two embedded aggregates ride along on the
 * same round-trip and resolve through the foreign keys, so RLS still applies.
 */
const DETAIL_TOURNAMENT_COLUMNS =
  'id, name, venue, public_slug, is_public, published_at, created_at, units' as const;
const DETAIL_COLUMNS = `${DETAIL_TOURNAMENT_COLUMNS}, teams(count), stages(count)` as const;

/**
 * The columns of `teams` the roster page ever needs. Shared with the public
 * board (`@/lib/public/read`): anon reads the staff columns of published
 * tournaments through its table-level grant (plan §6, accepted exposure).
 */
const TEAM_COLUMNS =
  'id, division_id, name, org, seed, team_no, leader, manager, coach, member_1, member_2, member_3, member_4' as const;

/**
 * 一個組別，加上匯入閘門唯一在乎的那個數字：它自己有幾個賽制階段。
 *
 * 為什麼是內嵌 aggregate 而不是 `getTournamentDetail` 那個賽事層級的
 * `stages(count)`：那個數字回答的是「這場賽事有沒有人排過賽程」，而覆寫要問的是
 * 「**這個組別**有沒有」。用賽事層級的數字去擋，等於讓男子雙人的賽程擋住女子三人
 * 的名單匯入——見 `./gate.ts`。
 */
const IMPORT_DIVISION_COLUMNS = 'id, name, division_order, stages(count)' as const;

export interface DivisionRosterTarget {
  id: string;
  name: string;
  divisionOrder: number;
  stageCount: number;
}

export interface TournamentDetail {
  id: string;
  name: string;
  venue: string | null;
  publicSlug: string;
  isPublic: boolean;
  publishedAt: string | null;
  createdAt: string;
  /** 賽事單位，已依 `UNIT_CATEGORIES` 整理（`readTournamentUnits`）。 */
  units: TournamentUnits;
  teamCount: number;
  /** Stages block an overwrite, so the count is part of the detail, not a
   *  separate question asked later. */
  stageCount: number;
}

export interface TeamRecord extends TeamStaff {
  id: string;
  /** `teams.division_id`. 隊伍不跨組別，所以它同時也是這支隊伍的競賽範圍。 */
  divisionId: string;
  name: string;
  org: string | null;
  seed: number | null;
  teamNo: number;
}

/** A manual mutation target assembled only after action authorisation. */
export interface ManualTeamTarget extends TeamOwner {
  teamId: string;
}

/** What a write reports back. `error` is already a sentence for the director. */
export type WriteResult = { ok: true } | { ok: false; error: string };

/**
 * One tournament belonging to this operator, or `null`.
 *
 * `null` covers both "no such tournament" and "not yours", and the callers turn
 * both into the same 404. Distinguishing them would tell whoever guessed the id
 * that it exists, which is the one fact RLS is hiding.
 */
export async function getTournamentDetail(
  id: string,
  ownerId: string,
): Promise<TournamentDetail | null> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('tournaments')
    .select(DETAIL_COLUMNS)
    .eq('id', id)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (error) {
    console.error('[teams] tournament detail failed:', error.code, error.message);
    throw new Error('無法載入賽事資料。');
  }

  if (!data) return null;

  return {
    id: data.id,
    name: data.name,
    venue: data.venue,
    publicSlug: data.public_slug,
    isPublic: data.is_public,
    publishedAt: data.published_at,
    createdAt: data.created_at,
    units: readTournamentUnits(data.units),
    // PostgREST returns an embedded aggregate as a one-element array, empty
    // when there is nothing to count.
    teamCount: data.teams[0]?.count ?? 0,
    stageCount: data.stages[0]?.count ?? 0,
  };
}

/**
 * One `teams` row as selected by `TEAM_COLUMNS`, staff columns as stored. Also
 * reads the `teams` elements of `get_public_board_v1` (#181), which carry the
 * same columns.
 */
export function toTeamRecord(row: Pick<
  Tables<'teams'>,
  | 'id' | 'division_id' | 'name' | 'org' | 'seed' | 'team_no'
  | 'leader' | 'manager' | 'coach' | 'member_1' | 'member_2' | 'member_3' | 'member_4'
>): TeamRecord {
  return {
    id: row.id,
    divisionId: row.division_id,
    name: row.name,
    org: row.org,
    seed: row.seed,
    teamNo: row.team_no,
    ...staffFromColumns(row),
  };
}

/**
 * Ownership, as a boolean, for the writes that do not need the rest of the row.
 */
async function owns(tournamentId: string, ownerId: string): Promise<boolean> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('tournaments')
    .select('id')
    .eq('id', tournamentId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (error) {
    console.error('[teams] ownership check failed:', error.code, error.message);
    return false;
  }

  return data !== null;
}

/**
 * The roster, in the order it is printed: by `team_no`.
 *
 * Throws on a database error rather than returning an empty roster. An empty
 * roster is a real state with its own first-run message, and rendering it after
 * a failed query would tell a director their teams are gone.
 */
export async function listTeams(
  tournamentId: string,
  client?: DatabaseClient,
): Promise<TeamRecord[]> {
  const supabase = client ?? (await createClient());

  const { data, error } = await supabase
    .from('teams')
    .select(TEAM_COLUMNS)
    .eq('tournament_id', tournamentId)
    .order('team_no', { ascending: true })
    // #181 R5: `team_no` repeats across divisions; these make the order total,
    // the same ORDER BY as `get_public_board_v1`.
    .order('division_id', { ascending: true })
    .order('id', { ascending: true });

  if (error) {
    console.error('[teams] list failed:', error.code, error.message);
    throw new Error('無法載入隊伍名單。');
  }

  return (data ?? []).map(toTeamRecord);
}

/** One division's roster, guarded by both halves of its ownership tuple. */
export async function listTeamsForDivision(
  tournamentId: string,
  divisionId: string,
): Promise<TeamRecord[]> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('teams')
    .select(TEAM_COLUMNS)
    .eq('tournament_id', tournamentId)
    .eq('division_id', divisionId)
    .order('team_no', { ascending: true });

  if (error) {
    console.error('[teams] division list failed:', error.code, error.message);
    throw new Error('無法載入隊伍名單。');
  }

  return (data ?? []).map(toTeamRecord);
}

/**
 * 這場賽事的組別，各自帶著它自己的階段數。
 *
 * 依 `division_order` 排列，因為那是主辦方在每一個畫面上看到的順序，而預覽表格和
 * 錯誤訊息裡的組別順序沒有理由和它不同。
 */
export async function listDivisionTargets(
  tournamentId: string,
): Promise<DivisionRosterTarget[]> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('divisions')
    .select(IMPORT_DIVISION_COLUMNS)
    .eq('tournament_id', tournamentId)
    .order('division_order', { ascending: true });

  if (error) {
    console.error('[teams] division list failed:', error.code, error.message);
    throw new Error('無法載入組別。');
  }

  return (data ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    divisionOrder: row.division_order,
    // PostgREST returns an embedded aggregate as a one-element array, empty
    // when there is nothing to count.
    stageCount: row.stages[0]?.count ?? 0,
  }));
}

/**
 * 這次匯入要寫進哪一個組別的哪幾列。
 *
 * 一份檔案涵蓋整場賽事之後，一次匯入不再是「一個組別、一批列」，而是好幾組各一
 * 批。組別在這裡是**已經解析好的 id**，不是名字：把名字換成 id 是動作層的事，因
 * 為只有那裡知道哪些組別是這次順便建立的。
 */
export interface TeamImportGroup {
  divisionId: string;
  rows: readonly ValidTeamRow[];
}

/**
 * Append validated rows, continuing the existing numbering.
 *
 * `existing` is passed in rather than re-read here because the caller has
 * already read it — the same list is what `validateRows` needed to reject a
 * name that is already in the tournament, and reading it twice would open a
 * window between the two answers.
 */
export async function appendTeams(
  tournamentId: string,
  ownerId: string,
  groups: readonly TeamImportGroup[],
  existing: readonly TeamRecord[],
): Promise<WriteResult> {
  if (!(await owns(tournamentId, ownerId))) {
    return { ok: false, error: GENERIC_TEAM_WRITE_ERROR };
  }

  const inserts = toEventTeamInserts(tournamentId, groups.map((group) => ({
    divisionId: group.divisionId,
    rows: group.rows,
    // 號碼是**組別內**唯一的，所以續號只能看同組別已經發出去的號碼。拿整場賽事
    // 的號碼去續，會在多組別的賽事裡把每個組別的第 1 隊都推到很後面。
    existingTeamNos: existing
      .filter((team) => team.divisionId === group.divisionId)
      .map((team) => team.teamNo),
  })));

  if (inserts.length === 0) return { ok: true };

  const supabase = await createClient();
  const { error } = await supabase.from('teams').insert(inserts);

  if (error) {
    console.error('[teams] append failed:', error.code, error.message);
    return { ok: false, error: describeTeamWriteError(error) };
  }

  return { ok: true };
}

/**
 * Replace the roster.
 *
 * There is no transaction available: this app talks to Postgres through
 * PostgREST with the anon key, and there is no RPC to wrap the two statements
 * in (the migration's only functions live in the `private` schema precisely so
 * they are not callable). So the failure is handled instead of prevented — the
 * old rows are re-inserted from the snapshot the caller already holds, ids and
 * numbers included, and the director is told the roster is unchanged.
 *
 * Restoring the original ids is safe *because* the caller refuses an overwrite
 * once a stage exists: nothing in `stage_entries` or `matches` can be pointing
 * at these rows, so re-creating them cannot resurrect a half-deleted reference.
 *
 * If the restore itself fails, the message says so plainly. A roster that is
 * silently empty is the one outcome worth being loud about.
 *
 * 覆寫的範圍是 `groups` 裡的那幾個組別，一個不多。這是 `ImportMode` 那段說明在資
 * 料庫這一端的樣子，也是刪除條件寫成 `.in('division_id', ...)` 而不是只用
 * `.eq('tournament_id', ...)` 的原因——後者會清掉檔案從頭到尾沒有提過的組別，而預
 * 覽在結構上沒有任何一列能事先顯示那件事。
 */
export async function replaceTeams(
  tournamentId: string,
  ownerId: string,
  groups: readonly TeamImportGroup[],
  snapshot: readonly TeamRecord[],
): Promise<WriteResult> {
  if (!(await owns(tournamentId, ownerId))) {
    return { ok: false, error: GENERIC_TEAM_WRITE_ERROR };
  }

  if (groups.length === 0) return { ok: true };

  const divisionIds = groups.map((group) => group.divisionId);
  const supabase = await createClient();

  const { error: deleteError } = await supabase
    .from('teams')
    .delete()
    .in('division_id', divisionIds)
    .eq('tournament_id', tournamentId);

  if (deleteError) {
    // Nothing was written; the roster is exactly as it was.
    console.error('[teams] overwrite delete failed:', deleteError.code, deleteError.message);
    return { ok: false, error: describeTeamWriteError(deleteError) };
  }

  // 覆寫的組別號碼從 1 重來，所以不傳任何既有號碼——那些列剛剛才被刪掉。
  const inserts = toEventTeamInserts(tournamentId, groups);
  const { error: insertError } =
    inserts.length === 0
      ? { error: null }
      : await supabase.from('teams').insert(inserts);

  if (!insertError) return { ok: true };

  console.error('[teams] overwrite insert failed:', insertError.code, insertError.message);

  const replaced = new Set(divisionIds);
  const restored = await restore(
    tournamentId,
    snapshot.filter((team) => replaced.has(team.divisionId)),
  );

  return {
    ok: false,
    error: restored
      ? `${describeTeamWriteError(insertError)}原本的隊伍名單已保留，沒有任何變更。`
      : '匯入失敗，且原本的隊伍名單未能復原。請重新整理頁面確認目前的名單，必要時重新匯入。',
  };
}

/** Put the snapshot back, exactly as it was. */
async function restore(
  tournamentId: string,
  snapshot: readonly TeamRecord[],
): Promise<boolean> {
  if (snapshot.length === 0) return true;

  const supabase = await createClient();

  const { error } = await supabase.from('teams').insert(toRestoreInserts(tournamentId, snapshot));

  if (error) {
    console.error('[teams] roster restore failed:', error.code, error.message);
    return false;
  }

  return true;
}

/** Add one team by hand, at the end of the numbering. */
export async function insertTeam(
  target: TeamOwner,
  ownerId: string,
  fields: TeamFields,
  existing: readonly TeamRecord[],
): Promise<WriteResult> {
  if (!(await owns(target.tournamentId, ownerId))) {
    return { ok: false, error: GENERIC_TEAM_WRITE_ERROR };
  }

  const supabase = await createClient();

  const { error } = await supabase.from('teams').insert(
    toTeamInsert(
      target,
      fields,
      // 續號只看同組別，理由同 `appendTeams`。
      existing.filter((team) => team.divisionId === target.divisionId).map((team) => team.teamNo),
    ),
  );

  if (error) {
    console.error('[teams] insert failed:', error.code, error.message);
    return { ok: false, error: describeTeamWriteError(error, fields.name) };
  }

  return { ok: true };
}

/**
 * Edit one team's name, org, seed and staff names.
 *
 * `team_no` is deliberately not editable. It is printed on the schedule and
 * called out at the courts, so it is the one field a director should not be
 * able to shuffle after the fact.
 */
export async function updateTeam(
  target: ManualTeamTarget,
  ownerId: string,
  fields: TeamFields,
): Promise<WriteResult> {
  if (!(await owns(target.tournamentId, ownerId))) {
    return { ok: false, error: GENERIC_TEAM_WRITE_ERROR };
  }

  const supabase = await createClient();

  const { data, error } = await supabase
    .from('teams')
    .update({ name: fields.name, org: fields.org, seed: fields.seed, ...staffToColumns(fields) })
    .eq('id', target.teamId)
    // RLS proves tournament ownership but does not stop a valid team id from a
    // sibling division in that same tournament. All three values are required.
    .eq('tournament_id', target.tournamentId)
    .eq('division_id', target.divisionId)
    .select('id')
    .maybeSingle();

  if (error) {
    console.error('[teams] update failed:', error.code, error.message);
    return { ok: false, error: describeTeamWriteError(error, fields.name) };
  }

  // A predicate miss is an HTTP success with no affected row. It is not a
  // successful edit and must not expose which member of the tuple mismatched.
  if (data === null) return { ok: false, error: GENERIC_TEAM_WRITE_ERROR };

  return { ok: true };
}

/** Remove one team. Cascades into `stage_entries` and clears match slots. */
export async function deleteTeam(
  target: ManualTeamTarget,
  ownerId: string,
): Promise<WriteResult> {
  if (!(await owns(target.tournamentId, ownerId))) {
    return { ok: false, error: GENERIC_TEAM_WRITE_ERROR };
  }

  const supabase = await createClient();

  const { data, error } = await supabase
    .from('teams')
    .delete()
    .eq('id', target.teamId)
    .eq('tournament_id', target.tournamentId)
    .eq('division_id', target.divisionId)
    .select('id')
    .maybeSingle();

  if (error) {
    console.error('[teams] delete failed:', error.code, error.message);
    const writeError = describeTeamWriteError(error);
    return {
      ok: false,
      error: writeError === GENERIC_TEAM_WRITE_ERROR
        ? '刪除失敗，請稍後再試一次。'
        : writeError,
    };
  }

  if (data === null) return { ok: false, error: GENERIC_TEAM_WRITE_ERROR };

  return { ok: true };
}
