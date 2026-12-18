/**
 * Team roster — validation for a single team typed by hand.
 *
 * The spreadsheet path has `validateRows`, which is deliberately forgiving: a
 * mistyped seed in a 60-row upload is a warning that drops the seed, because
 * blocking the whole file over one cell would send the director back to typing
 * names by hand.
 *
 * A form with three boxes in front of the director is the opposite situation.
 * There is exactly one row, the person who typed the bad value is looking at
 * it, and silently dropping their seed would be a change they never asked for.
 * So every problem here is an error, and every error names the field.
 *
 * Pure, so `./manual.test.ts` can exercise it without a request.
 */

import type { TeamFields } from './rows';
import { normalizeTeamStaff, type TeamStaffField } from './staff';
import { MAX_NAME_LENGTH, MAX_ORG_LENGTH, MAX_SEED } from './types';

export type TeamInputResult =
  | { ok: true; value: TeamFields }
  | { ok: false; error: string };

export const TEAM_INPUT_MESSAGES = {
  nameMissing: '請輸入隊名。',
  nameTooLong: `隊名不可超過 ${MAX_NAME_LENGTH} 個字元。`,
  orgTooLong: `單位不可超過 ${MAX_ORG_LENGTH} 個字元。`,
  seedInvalid: `種子序必須是介於 1 到 ${MAX_SEED} 之間的整數，未排種請留空。`,
} as const;

/** `FormData.get` yields `string | File | null`; anything not text is not a field. */
function readText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * A team id, or `null`.
 *
 * Ids come back to the server through hidden form fields, which whoever holds
 * the page can edit. RLS and the explicit `tournament_id` filter on every write
 * are what stop one tournament's id from reaching another's row; this only
 * keeps a malformed value from being sent as a UUID and coming back as a
 * Postgres syntax error rather than a message.
 */
export function parseTeamId(raw: unknown): string | null {
  const value = readText(raw).trim();

  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

/**
 * Narrow a form payload into something insertable into `teams`.
 *
 * The bounds mirror the CHECK constraints in
 * `supabase/migrations/0001_init.sql` — `length(name) <= 80`,
 * `length(org) <= 120`, `seed > 0` — for the same reason
 * `validateTournamentInput` mirrors its own: the database is still the one
 * enforcing them, and matching it here is what turns a `23514` into a sentence.
 *
 * Uniqueness is *not* checked here. Only the database can answer it without a
 * race between the check and the insert, so it is left to the constraints and
 * translated by `describeTeamWriteError`.
 */
export function validateTeamInput(raw: {
  name: unknown;
  org: unknown;
  seed: unknown;
} & Partial<Record<TeamStaffField, unknown>>): TeamInputResult {
  const name = readText(raw.name).trim();

  if (name.length === 0) {
    return { ok: false, error: TEAM_INPUT_MESSAGES.nameMissing };
  }

  if (name.length > MAX_NAME_LENGTH) {
    return { ok: false, error: TEAM_INPUT_MESSAGES.nameTooLong };
  }

  const org = readText(raw.org).trim();

  if (org.length > MAX_ORG_LENGTH) {
    return { ok: false, error: TEAM_INPUT_MESSAGES.orgTooLong };
  }

  const rawSeed = readText(raw.seed).trim();
  let seed: number | null = null;

  if (rawSeed.length > 0) {
    // Digits only. `Number()` alone also accepts "0x10", "1e3" and "+2", none
    // of which is a seed anybody meant to type.
    if (!/^\d+$/.test(rawSeed)) {
      return { ok: false, error: TEAM_INPUT_MESSAGES.seedInvalid };
    }

    const parsed = Number(rawSeed);

    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_SEED) {
      return { ok: false, error: TEAM_INPUT_MESSAGES.seedInvalid };
    }

    seed = parsed;
  }

  // Staff and member names: shared public-text rule, blank → null, members
  // moved forward (see `./staff.ts`). A missing field is simply not stated.
  const staff = normalizeTeamStaff(raw);

  if (!staff.ok) return { ok: false, error: staff.error };

  return {
    ok: true,
    value: {
      name,
      // Blank means "not stated", which the column models as NULL. Storing ''
      // as well would give two representations of one fact.
      org: org.length > 0 ? org : null,
      seed,
      ...staff.value,
    },
  };
}
