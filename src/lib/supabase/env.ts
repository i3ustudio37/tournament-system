/**
 * The two Supabase environment values, read in exactly one place.
 *
 * Both are public by design. The anon key is inlined into the client bundle by
 * `next build` (that is what the `NEXT_PUBLIC_` prefix means) and is handed to
 * every browser that loads the app. It confers nothing on its own: what
 * protects the data is row-level security in
 * `supabase/migrations/0001_init.sql`.
 *
 * There is no service-role variable here, and there must never be one. That key
 * carries BYPASSRLS, so a client constructed with it sees — and can rewrite —
 * every tenant's tournaments with no policy evaluated. The migration's Realtime
 * section depends on the same invariant: per-subscriber authorisation stops
 * filtering the moment a service-role key is used. If you find yourself
 * wanting one, the answer is a policy or a `security definer` function, not a
 * key that turns the policies off.
 *
 * Read as direct `process.env.NEXT_PUBLIC_*` member expressions so the build
 * can substitute the literals; a computed lookup (`process.env[name]`) is not
 * inlined and would arrive as `undefined` in the browser.
 */

export interface SupabaseEnv {
  url: string;
  anonKey: string;
}

/**
 * Called lazily from each client factory rather than validated at module load.
 * A module-level throw would take down every page that transitively imports
 * this file — including ones that never talk to Supabase — and in the browser
 * it would surface as a blank screen rather than as the error below.
 */
export function supabaseEnv(): SupabaseEnv {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error(
      'Missing Supabase configuration. Set NEXT_PUBLIC_SUPABASE_URL and ' +
        'NEXT_PUBLIC_SUPABASE_ANON_KEY in .env.local, then restart the dev ' +
        'server — NEXT_PUBLIC_ values are read at build time, not per request.',
    );
  }

  return { url, anonKey };
}
