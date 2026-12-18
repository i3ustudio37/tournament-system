/**
 * Server Supabase client — Server Components, Server Actions, Route Handlers.
 *
 * A new client per request, never a module-level singleton. The client holds
 * the caller's session, so sharing one across requests would serve one
 * operator's data to another. `cookies()` is request-scoped and would throw
 * outside a request anyway, which is a useful backstop rather than the reason.
 *
 * This client authenticates with the anon key and therefore runs under the
 * `authenticated` (or `anon`) role with RLS in force. That is deliberate: the
 * policies in `supabase/migrations/0001_init.sql` are the authorisation model,
 * so server code gets no more reach than the browser does. There is no
 * service-role path anywhere in this app.
 *
 * Not for public reads. This client reads the request's `sb-*-auth-token`
 * cookies and, in a Route Handler or Server Action, *writes* them back through
 * `setAll` (a refreshed token, or a clearing `Set-Cookie` for one it cannot
 * use). On the CDN-cached public API (ADR 0015) that put one visitor's session
 * headers on a cacheable 200 (#54). Every read in `src/lib/public/` therefore
 * uses `createPublicClient()` from `./public` — anon role, no cookie access.
 */

import { createServerClient } from '@supabase/ssr';
import { cookies, headers } from 'next/headers';
import type { SupabaseClient } from '@supabase/supabase-js';

import { createAuthRefreshGuard, REFRESH_RATE_LIMIT_HEADER } from './auth-refresh-guard';
import type { Database } from './database.types';
import { supabaseEnv } from './env';
import { retryPostgrestRead } from './retry-postgrest-read';

/**
 * Either client, for repository readers shared by owner pages and the public
 * read model: owner callers omit it (cookie client), `src/lib/public/read`
 * passes the cookieless one.
 */
export type DatabaseClient = SupabaseClient<Database>;

export function createClient(): Promise<DatabaseClient> {
  return createRequestClient({ preserveRateLimitedSession: true });
}

export function createSignOutClient(): Promise<DatabaseClient> {
  return createRequestClient({ preserveRateLimitedSession: false });
}

async function createRequestClient({ preserveRateLimitedSession }: {
  preserveRateLimitedSession: boolean;
}): Promise<DatabaseClient> {
  const { url, anonKey } = supabaseEnv();
  const [cookieStore, requestHeaders] = await Promise.all([cookies(), headers()]);
  // Proxy scrubs this header at covered entry points. It can only suppress a
  // matching refresh attempt. All verification and RLS still run as before.
  const refreshGuard = createAuthRefreshGuard(url, requestHeaders.get(REFRESH_RATE_LIMIT_HEADER));

  return createServerClient<Database>(url, anonKey, {
    global: { fetch: retryPostgrestRead(url, refreshGuard.fetch) },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },

      /**
       * `@supabase/ssr` 0.12 passes a second argument, `headers`: the
       * `Cache-Control: private, no-store` family that must accompany a
       * response which sets auth cookies, so a CDN cannot cache one operator's
       * `Set-Cookie` and replay it to the next visitor. Nothing in
       * `next/headers` can set response headers from a Server Component or
       * Server Action, so they are dropped here — `src/proxy.ts` applies them
       * on the path that actually performs token refresh during navigation.
       *
       * In a Route Handler or Server Action `cookieStore.set` succeeds, so a
       * refresh or sign-out here does reach the response as `Set-Cookie`. That
       * is why routes the proxy does not cover and whose responses a CDN may
       * cache (`/api/public/`) must not use this client at all.
       */
      setAll(cookiesToSet) {
        const writes = preserveRateLimitedSession
          ? cookiesToSet.filter(refreshGuard.keepCookieWrite)
          : cookiesToSet;
        try {
          for (const { name, value, options } of writes) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Thrown when called during Server Component render, where cookies
          // are read-only. Safe to swallow *because* the proxy refreshes the
          // session on every matched request, so the refreshed token has
          // already been written by the time a page renders. Remove the proxy
          // and this catch silently starts discarding rotated tokens.
        }
      },
    },
  });
}
