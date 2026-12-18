/**
 * Server-side auth helpers.
 *
 * Server modules only — this file reaches for `next/headers` and
 * `next/navigation`, neither of which exists in a Client Component. The
 * `server-only` import below makes a mistaken client import fail at build time
 * instead of at runtime, which matters here more than in most modules: the
 * failure this prevents is an auth check that compiles and then does not run.
 *
 * Protected pages call `requireUser()`. Everything that decides what an
 * operator may see should go through it rather than reading cookies directly,
 * so the check cannot be forgotten in one place and enforced in another.
 */

import 'server-only';

import { cache } from 'react';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { User } from '@supabase/supabase-js';

import { LOGIN_PATH, safeRedirectTarget } from './redirect';
import { createClient } from './server';
import { PATHNAME_HEADER } from './session';

/**
 * The signed-in user, or `null`.
 *
 * **`getUser()`, never `getSession()`.** `getSession()` reads the session out
 * of the cookie and decodes it locally — it does not ask the auth server
 * whether that token is genuine. The cookie is data the client sends us, so a
 * forged or edited one is returned as though it were real, and any check built
 * on it can be spoofed into admitting an attacker as whichever user they name.
 * `getUser()` validates the access token against Supabase Auth and is the only
 * form safe to gate access on. `getSession()` is fine for questions that are
 * not about permission — "is there a session at all", to decide whether to
 * render a sign-in button — and this app has no such question yet.
 *
 * Wrapped in React's `cache` so that several protected components in one render
 * pass share a single validation round-trip instead of one apiece.
 */
export const getCurrentUser = cache(async (): Promise<User | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();

  if (error) {
    // Expected whenever nobody is signed in, or the refresh token has expired.
    // Not surfaced to the page: a caller only needs "no user".
    return null;
  }

  return data.user ?? null;
});

/**
 * The signed-in user, or a redirect to the sign-in page.
 *
 * Returns `User`, not `User | null`, because `redirect()` throws — so anything
 * after the guard is reached only by an authenticated request, and TypeScript
 * knows it.
 */
export async function requireUser(): Promise<User> {
  const user = await getCurrentUser();

  if (!user) {
    redirect(await loginPath());
  }

  return user;
}

/**
 * `/login`, carrying the current path so a successful sign-in lands the
 * operator where they were headed.
 *
 * The path comes from a header the proxy sets. On any route the proxy matches,
 * that header is overwritten and a client cannot influence it — but a route it
 * does not match would pass a client-supplied `x-pathname` straight through, so
 * the value is validated here rather than trusted. The worst a forged header
 * can then achieve is sending its own author to another page on this origin.
 */
async function loginPath(): Promise<string> {
  const requestHeaders = await headers();
  const target = safeRedirectTarget(requestHeaders.get(PATHNAME_HEADER));

  return target === null
    ? LOGIN_PATH
    : `${LOGIN_PATH}?redirectTo=${encodeURIComponent(target)}`;
}
