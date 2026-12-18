/**
 * Public Supabase client — the spectator's view, for every public read on the
 * server (`src/lib/public/`: `/p/[slug]`, `/p/[slug]/rules` and
 * `GET /api/public/v1/tournaments/{code}`).
 *
 * It always runs as the `anon` role and never touches request cookies: no
 * `cookies()` call, no session storage, no token refresh. That is the whole
 * point, for two reasons:
 *
 *   1. **No `Set-Cookie` on a cached response (#54, ADR 0015).** The cookie
 *      client in `./server` reads the caller's `sb-*-auth-token` and, through
 *      `@supabase/ssr`'s `setAll`, writes refreshed or cleared session cookies.
 *      In a Route Handler that write succeeds, so a request carrying an auth
 *      cookie got a 200 with `Vercel-CDN-Cache-Control: max-age=5` *and*
 *      `Set-Cookie` — one visitor's session headers on a CDN-cacheable
 *      response. A client that has no cookie access cannot produce them.
 *   2. **A public page is the public page.** Reading as `anon` means a
 *      signed-in organizer sees exactly what a spectator sees; RLS for `anon`
 *      plus the explicit `is_public = true` predicate in `../public/read` is
 *      the one policy that applies. Owner and organizer paths keep using
 *      `./server`'s `createClient()`.
 *
 * Built with `@supabase/supabase-js` directly rather than `@supabase/ssr`'s
 * `createServerClient` with a stubbed cookie store: there is then no cookie
 * adapter at all to get wrong, and `persistSession: false` keeps the auth
 * client's (empty) session in memory only, with no refresh timer.
 *
 * Same anon key as every other client — never a service-role key (see
 * `./env`). A new client per call, like `./server`: it holds no session, but a
 * module-level singleton would still outlive the request for no gain.
 */

import 'server-only';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import type { Database } from './database.types';
import { supabaseEnv } from './env';

export function createPublicClient(): SupabaseClient<Database> {
  const { url, anonKey } = supabaseEnv();

  return createClient<Database>(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
