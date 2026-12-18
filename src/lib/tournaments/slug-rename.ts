/**
 * Owner-chosen tournament code (#410 P2, M42 `rename_tournament_slug_v1`).
 *
 * The database is the authority: it re-checks the format, the owner, the
 * retired codes and the rate limit, and records every attempt. This module
 * only mirrors the format so the dialog can answer without a round trip, and
 * turns the RPC's result code into the one line the dialog shows.
 *
 * The rule is stricter than the table CHECK (`^[a-z0-9-]{6,64}$`): letters or
 * digits at both ends and no `--`. Codes the system generates already satisfy
 * it (`slug.ts` collapses separators and trims them).
 */

export const CUSTOM_SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const CUSTOM_SLUG_MIN_LENGTH = 6;
export const CUSTOM_SLUG_MAX_LENGTH = 64;

export const SLUG_RULE_HINT = '小寫英文、數字、連字號，6–64 字';
export const SLUG_ERROR_INVALID = '只能用小寫英文、數字、連字號，6–64 字；連字號不能放頭尾或連用';
export const SLUG_ERROR_TAKEN = '這個代碼已被使用';
export const SLUG_ERROR_RATE_LIMITED = '24 小時內最多改 5 次，請稍後再試';
export const SLUG_ERROR_GENERIC = '儲存未完成。';

/** Result codes `rename_tournament_slug_v1` returns. */
export type SlugRenameCode = 'ok' | 'unchanged' | 'invalid' | 'taken' | 'rate_limited' | 'not_found';

/**
 * What the input shows while typing: ASCII capitals become lower case.
 * Nothing else is rewritten — a space, `_` or a full-width letter stays visible
 * so the error line can point at it rather than the code silently changing.
 */
export function normalizeSlugInput(raw: string): string {
  return raw.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}

/** True once the value holds a character no code may contain. */
export function hasIllegalSlugCharacter(value: string): boolean {
  return /[^a-z0-9-]/.test(value);
}

/** The full rule the RPC applies (step 4). */
export function isValidCustomSlug(value: string): boolean {
  return value.length >= CUSTOM_SLUG_MIN_LENGTH
    && value.length <= CUSTOM_SLUG_MAX_LENGTH
    && CUSTOM_SLUG_PATTERN.test(value);
}

export type SlugSaveDecision = 'unchanged' | 'invalid' | 'save';

/** What pressing 儲存 does before anything is sent. */
export function decideSlugSave(value: string, current: string): SlugSaveDecision {
  if (value === current) return 'unchanged';
  return isValidCustomSlug(value) ? 'save' : 'invalid';
}

export type SlugRenameOutcome =
  | { kind: 'ok' }
  | { kind: 'unchanged' }
  | { kind: 'error'; message: string };

/**
 * The dialog's reaction to an RPC result. `not_found` (not the owner, or no
 * such tournament) and anything unrecognised share the generic line, so the
 * dialog never says why, nor which tournament holds a code.
 */
export function slugRenameOutcome(code: unknown): SlugRenameOutcome {
  switch (code) {
    case 'ok': return { kind: 'ok' };
    case 'unchanged': return { kind: 'unchanged' };
    case 'invalid': return { kind: 'error', message: SLUG_ERROR_INVALID };
    case 'taken': return { kind: 'error', message: SLUG_ERROR_TAKEN };
    case 'rate_limited': return { kind: 'error', message: SLUG_ERROR_RATE_LIMITED };
    default: return { kind: 'error', message: SLUG_ERROR_GENERIC };
  }
}
