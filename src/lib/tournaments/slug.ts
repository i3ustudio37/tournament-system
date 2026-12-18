/**
 * Public-slug generation.
 *
 * The slug is the only user-facing identifier for a published tournament
 * (`/p/<slug>`), and the database holds it to two constraints that this module
 * exists to satisfy:
 *
 *   * `check (public_slug ~ '^[a-z0-9-]{6,64}$')`
 *   * `unique`, across every row — including rows belonging to other operators,
 *     which the caller cannot see and must not be told about.
 *
 * Both are stated in `supabase/migrations/0001_init.sql`. This file is pure and
 * has no Supabase import so the regex side can be exercised directly; the
 * uniqueness side is a retry loop in the action, because only the database can
 * answer it.
 *
 * Why every slug ends in a random suffix
 * --------------------------------------
 * The tournaments this product is for are named in Traditional Chinese, so
 * there is nothing in `2026 全國法式滾球錦標賽` that a `[a-z0-9-]` slug can be
 * derived from. Romanising it would mean shipping a transliteration table for
 * one cosmetic gain, so we do not: the ASCII-usable part of the name is kept
 * where there is one (dates, "Open", a club's latin name), and a random suffix
 * is always appended. That suffix is what makes the result satisfy the length
 * floor when the base is empty, and what makes a second attempt after a unique
 * violation actually differ from the first.
 */

/** The database CHECK, restated. Nothing here may produce a value it rejects. */
export const SLUG_PATTERN = /^[a-z0-9-]{6,64}$/;

const SLUG_MAX_LENGTH = 64;

/** Long enough that a collision is a curiosity rather than a routine event. */
export const SUFFIX_LENGTH = 6;

/**
 * 32 characters, so a 5-bit mask selects one with no modulo bias. `l`, `o`, `0`
 * and `1` are left out: these slugs get read aloud and typed off a printed
 * schedule.
 */
const SUFFIX_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

/** Leaves room for `-` plus the suffix inside the 64-character ceiling. */
const BASE_MAX_LENGTH = SLUG_MAX_LENGTH - 1 - SUFFIX_LENGTH;

/**
 * The part of a name usable as a slug, or `''` when there is none.
 *
 * Anything outside `[a-z0-9]` becomes a separator — that includes every CJK
 * character, so a fully Chinese name correctly yields `''` rather than a row of
 * hyphens.
 */
export function slugBase(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, BASE_MAX_LENGTH)
    // A slice can land mid-separator and leave a trailing hyphen behind.
    .replace(/-+$/g, '');
}

/**
 * A fresh random suffix.
 *
 * `crypto.getRandomValues` rather than `Math.random()`. Not because a guessable
 * slug is an authorisation hole — it is not; RLS decides what a visitor may
 * read, and an unpublished tournament stays unreadable whoever guesses its
 * slug — but because `Math.random()` in two requests landing in the same
 * millisecond is not guaranteed to differ, and this value's entire job is to be
 * different from the one that just collided.
 */
export function randomSuffix(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(SUFFIX_LENGTH));
  let out = '';

  for (const byte of bytes) {
    // 32-character alphabet, so the low 5 bits index it uniformly.
    out += SUFFIX_ALPHABET[byte & 31];
  }

  return out;
}

/**
 * A slug for `name`, guaranteed to satisfy `SLUG_PATTERN`.
 *
 * `suffix` is injectable so tests can assert the shape without stubbing the
 * crypto global; production always takes the default.
 */
export function generateSlug(name: string, suffix: string = randomSuffix()): string {
  const base = slugBase(name);

  return base ? `${base}-${suffix}` : suffix;
}
