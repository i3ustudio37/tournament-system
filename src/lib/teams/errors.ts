/**
 * Team roster — turning a Postgres error into something a director can act on.
 *
 * The application validates everything the database constrains, so in ordinary
 * use none of these fire. They fire on the cases validation cannot reach
 * without a race: two browser tabs adding the same team name, a seed taken
 * between the preview and the confirmation. In those cases the constraint is
 * the thing that actually decided, and the message has to say which one.
 *
 * `23505` on `teams` can be three different facts — a duplicate name, a
 * duplicate seed, a duplicate `team_no` — and they need three different
 * sentences, so the constraint name is what is matched on. The names come from
 * `supabase/migrations/0001_init.sql`:
 *
 *   * `unique (tournament_id, name)`     → teams_tournament_id_name_key
 *   * `unique (tournament_id, team_no)`  → teams_tournament_id_team_no_key
 *   * `create unique index teams_seed_idx`
 *
 * The first two are Postgres's own generated names for inline constraints; the
 * third is written out in the migration. If a constraint is ever renamed, this
 * falls back to the generic sentence rather than saying something wrong.
 *
 * Pure and free of any Supabase import, so `./errors.test.ts` can hand it the
 * error shapes directly.
 */

import { publicationErrorFromDatabase } from '@/lib/tournaments/publication-errors';

/** Postgres `unique_violation`. */
export const UNIQUE_VIOLATION = '23505';
/** Postgres `check_violation`. */
export const CHECK_VIOLATION = '23514';

/** Postgres `serialization_failure`. */
export const SERIALIZATION_FAILURE = '40001';
/** Postgres `deadlock_detected`. */
export const DEADLOCK_DETECTED = '40P01';

export const GENERIC_TEAM_WRITE_ERROR = '儲存失敗，請稍後再試一次。';

/**
 * Every write to `teams` bumps the tournament's schedule revision, and the
 * trigger refuses to wait for a lock held by another write to the same
 * tournament — a score being recorded, a schedule being generated — so it
 * raises `40001` instead (`guard_and_bump_schedule_revision`,
 * `20260804075834_expand_atomic_schedule.sql`). Nothing was saved and nothing
 * is wrong with what the director typed: the same submit a moment later works.
 */
export const TEAM_WRITE_RETRY_ERROR =
  '名單正被其他操作更新（例如記分或產生賽程），這次沒有存檔。請重試。';

/** The subset of `PostgrestError` this needs. Kept structural so a test does
 *  not have to construct a Supabase error object. */
export interface DatabaseErrorLike {
  code?: string | null;
  message?: string | null;
  details?: string | null;
}

/**
 * A sentence for a failed write to `teams`.
 *
 * `name` is the team name involved when there is one, so a duplicate-name
 * message can quote it. It is only ever interpolated into a message the caller
 * is about to show the same director who typed it.
 */
export function describeTeamWriteError(
  error: DatabaseErrorLike | null | undefined,
  name?: string,
): string {
  if (!error) return GENERIC_TEAM_WRITE_ERROR;

  const publicationError = publicationErrorFromDatabase({
    code: error.code ?? undefined,
    message: error.message ?? undefined,
  });
  if (publicationError !== null) return publicationError;

  if (error.code === SERIALIZATION_FAILURE || error.code === DEADLOCK_DETECTED) {
    return TEAM_WRITE_RETRY_ERROR;
  }

  // PostgREST puts the constraint name in `details` for some errors and in
  // `message` for others, depending on which layer raised it. Search both.
  const haystack = `${error.message ?? ''} ${error.details ?? ''}`;

  if (error.code === UNIQUE_VIOLATION) {
    if (haystack.includes('teams_tournament_id_name_key')) {
      return name
        ? `隊名「${name}」已存在於本賽事，請改成不同名稱。`
        : '隊名已存在於本賽事，請改成不同名稱。';
    }

    if (haystack.includes('teams_seed_idx')) {
      return '這個種子序已被其他隊伍使用，請改成其他數字或留空。';
    }

    if (haystack.includes('teams_tournament_id_team_no_key')) {
      // The application assigns `team_no`, so this means another write landed
      // between reading the current numbers and inserting. Retrying works.
      return '隊伍編號重複，可能有另一個視窗同時在修改名單。請重新整理後再試一次。';
    }
  }

  if (error.code === CHECK_VIOLATION) {
    return '輸入的內容不符合資料庫限制，請確認隊名、單位、隊職員姓名與種子序後再試一次。';
  }

  return GENERIC_TEAM_WRITE_ERROR;
}
