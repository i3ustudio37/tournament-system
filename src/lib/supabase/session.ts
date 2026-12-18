/**
 * Session refresh for `src/proxy.ts`.
 *
 * Access tokens are short-lived. Something has to notice an expired one, spend
 * the refresh token, and write the replacement back to the browser — and a
 * Server Component cannot, because cookies are read-only during render. That
 * job lands here, on every matched request, before any page runs.
 *
 * `setAll` may run during `getUser()`. Accumulate its writes so the response
 * can forward the updated request cookies and send the same writes back to
 * the browser. A rotated token needs to reach both.
 */

import { createServerClient, type SetAllCookies } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

import { createAuthRefreshGuard, REFRESH_RATE_LIMIT_HEADER } from './auth-refresh-guard';
import type { Database } from './database.types';
import { supabaseEnv } from './env';

/**
 * Carries the current path from the proxy to Server Components, which have no
 * other way to learn it. `requireUser()` uses it to build
 * `/login?redirectTo=…` so an operator lands back where they were aiming.
 *
 * The value is always overwritten, never merged, so a client that sends its own
 * `x-pathname` cannot inject one. Requests the proxy does not match carry
 * whatever the client sent, which is why the reader validates it as well —
 * see `safeRedirectTarget` in `./auth`.
 */
export const PATHNAME_HEADER = 'x-pathname';

/** Header values are ASCII; `Headers.set` throws on anything else. */
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

export async function updateSession(request: NextRequest): Promise<NextResponse> {
  const { url, anonKey } = supabaseEnv();
  const refreshGuard = createAuthRefreshGuard(url);
  const responseCookies: Parameters<SetAllCookies>[0] = [];
  const responseHeaders = new Headers();

  const supabase = createServerClient<Database>(url, anonKey, {
    global: { fetch: refreshGuard.fetch },
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },

      setAll(cookiesToSet, headers) {
        const writes = cookiesToSet.filter(refreshGuard.keepCookieWrite);
        // Update the *request* first, so a page rendered later in this same
        // pass reads the new token rather than the expired one it arrived with.
        for (const { name, value } of writes) {
          request.cookies.set(name, value);
        }
        responseCookies.push(...writes);

        // `Cache-Control: private, no-store` and friends, supplied by
        // @supabase/ssr. A response carrying `Set-Cookie` for a session token
        // must not be cached by a CDN or reverse proxy, or one operator's
        // session is served to the next visitor.
        for (const [name, value] of Object.entries(headers)) {
          responseHeaders.set(name, value);
        }
      },
    },
  });

  // Must be awaited before returning: this is what triggers the refresh, and
  // therefore `setAll`. Skipping it — or firing it without awaiting — returns a
  // response with no rotated cookies on it.
  //
  // `getUser()` rather than `getSession()`, for the reason given in `./auth`.
  const { error } = await supabase.auth.getUser();

  // RequestCookies.set rewrites request.headers in place. Clone only after
  // getUser() has made all cookie writes, then attach this request's marker.
  const headers = forwardedHeaders(request);
  if (error && refreshGuard.rateLimitedTokenDigest) {
    headers.set(REFRESH_RATE_LIMIT_HEADER, refreshGuard.rateLimitedTokenDigest);
  }
  const response = NextResponse.next({ request: { headers } });
  for (const { name, value, options } of responseCookies) {
    response.cookies.set(name, value, options);
  }
  for (const [name, value] of responseHeaders) {
    response.headers.set(name, value);
  }

  return response;
}

function forwardedHeaders(request: NextRequest): Headers {
  const headers = new Headers(request.headers);
  headers.delete(REFRESH_RATE_LIMIT_HEADER);

  // A malformed value would make `Headers.set` throw and turn every request
  // into a 500, so each candidate is checked before use. The WHATWG URL parser
  // percent-encodes both parts already, making this belt and braces rather than
  // a live concern — but a 500 on every route is not a failure worth risking to
  // save a regex.
  const withQuery = request.nextUrl.pathname + request.nextUrl.search;
  const path = PRINTABLE_ASCII.test(withQuery)
    ? withQuery
    : PRINTABLE_ASCII.test(request.nextUrl.pathname)
      ? request.nextUrl.pathname
      : '/';

  headers.set(PATHNAME_HEADER, path);

  return headers;
}
