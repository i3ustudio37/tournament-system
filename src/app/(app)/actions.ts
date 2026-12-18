'use server';

/**
 * Tournament create / delete.
 *
 * Every action calls `requireUser()` itself. A Server Action is a public HTTP
 * endpoint reachable with any payload, whatever the page around it renders, and
 * `src/proxy.ts` only refreshes the session — it decides nothing. The guard,
 * the explicit `owner_id` filter and the RLS policies are three independent
 * layers, and each one is written as though the other two were absent.
 *
 * Errors come back as sentences. A raw Postgres error is a leak as well as
 * noise: `23505` on `public_slug` says a row exists that this operator may not
 * see, which is precisely what RLS is hiding.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireUser } from '@/lib/supabase/auth';
import { createClient } from '@/lib/supabase/server';
import { generateSlug } from '@/lib/tournaments/slug';
import { parseTournamentId, validateTournamentInput } from '@/lib/tournaments/validate';
import { publicationErrorFromDatabase } from '@/lib/tournaments/publication-errors';

import { UNKNOWN_DELETE_ERROR } from './delete-messages';

/** Postgres `unique_violation`, surfaced by PostgREST as the error code. */
const UNIQUE_VIOLATION = '23505';

/**
 * How many slugs to try before giving up.
 *
 * Each attempt draws a fresh 6-character suffix from a 32-character alphabet,
 * so a second collision after a first is already implausible; four bounds the
 * loop so a genuinely broken constraint cannot spin here.
 */
const SLUG_ATTEMPTS = 4;

const GENERIC_WRITE_ERROR = '儲存失敗，請稍後再試一次。';

export interface FormState {
  /** `null` before the first submission, and on success. */
  error: string | null;
  /**
   * Milliseconds at the moment the write succeeded, `null` otherwise.
   *
   * The forms key themselves on this so a successful submission remounts and
   * clears them, and so the delete dialog knows to close. A boolean would not
   * do: two successes in a row are indistinguishable, and the second would not
   * re-run the effect.
   */
  savedAt: number | null;
}

/*
 * No `export const IDLE` here: a 'use server' module may only export async
 * functions, so the initial state lives with the form that needs it.
 */

/**
 * Create a tournament owned by the signed-in operator.
 */
export async function createTournament(
  _previousState: FormState,
  formData: FormData,
): Promise<FormState> {
  const user = await requireUser();

  const validated = validateTournamentInput({
    name: formData.get('name'),
    venue: formData.get('venue'),
  });

  if (!validated.ok) {
    return { error: validated.error, savedAt: null };
  }

  const { name, venue } = validated.value;
  const supabase = await createClient();

  for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt += 1) {
    // A fresh slug per attempt: the suffix is the only part that varies, and
    // retrying with the same one would collide again forever.
    const { data, error } = await supabase
      .from('tournaments')
      .insert({
        owner_id: user.id,
        name,
        venue,
        public_slug: generateSlug(name),
      })
      .select('id')
      .single();

    if (!error) {
      const id = parseTournamentId(data?.id);

      if (id === null) {
        return { error: GENERIC_WRITE_ERROR, savedAt: null };
      }

      revalidatePath('/');
      redirect(`/t/${id}`);
    }

    /*
     * The only retryable failure. `public_slug` is the sole UNIQUE constraint
     * on this table, so a 23505 here can be nothing else — but the message is
     * checked anyway, because a constraint added later must not be silently
     * swallowed by a loop written before it existed.
     *
     * Note what is deliberately not said to the operator: that the slug is
     * taken. The row holding it may belong to somebody else and may be
     * unpublished, and confirming it exists would turn this form into a probe
     * for private tournaments. A retry is invisible; the fallback message
     * blames the system, not a name they cannot see.
     */
    const collided =
      error.code === UNIQUE_VIOLATION && error.message.includes('public_slug');

    if (!collided) {
      console.error('[tournaments] insert failed:', error.code, error.message);
      return { error: GENERIC_WRITE_ERROR, savedAt: null };
    }

    console.warn('[tournaments] public_slug collision, retrying');
  }

  console.error(`[tournaments] gave up after ${SLUG_ATTEMPTS} slug collisions`);

  return { error: '無法產生可用的公開網址，請再試一次。', savedAt: null };
}

/**
 * Delete a tournament and, by cascade, everything under it.
 *
 * Irreversible: `teams`, `stages`, `stage_entries` and `matches` all carry
 * `on delete cascade`, so entered scores go with it. The confirmation that
 * names the tournament and states the cascade lives in the UI; this side only
 * refuses to act on a payload that does not carry an id.
 */
export async function deleteTournament(
  _previousState: FormState,
  formData: FormData,
): Promise<FormState> {
  const user = await requireUser();
  const id = parseTournamentId(formData.get('id'));

  if (id === null) {
    return { error: GENERIC_WRITE_ERROR, savedAt: null };
  }

  const supabase = await createClient();

  const query = supabase
    .from('tournaments')
    .delete({ count: 'exact' })
    .eq('id', id)
    .eq('owner_id', user.id);

  let result: Awaited<typeof query>;
  try {
    result = await query;
  } catch {
    return { error: UNKNOWN_DELETE_ERROR, savedAt: null };
  }

  if (result.error !== null) {
    const publicationError = publicationErrorFromDatabase(result.error);
    if (publicationError !== null) return { error: publicationError, savedAt: null };
  }

  if (result.error !== null || result.count !== 1) {
    return { error: UNKNOWN_DELETE_ERROR, savedAt: null };
  }

  if (process.env.INTRO_ASSET_CLEANUP_SECRET) {
    const { scheduleIntroAssetCleanup } = await import('@/lib/intro/asset-gateway');
    scheduleIntroAssetCleanup();
  }
  revalidatePath('/');

  return { error: null, savedAt: Date.now() };
}
