import { createHash } from 'node:crypto';
import type { SetAllCookies } from '@supabase/ssr';

export const REFRESH_RATE_LIMIT_HEADER = 'x-supabase-refresh-rate-limit';

const AUTH_PATH = '/auth/v1/';
// auth-js removes the session, cached user and PKCE verifiers together.
const AUTH_COOKIE_SUFFIX = /^(?:-user|-code-verifier|-flows-code-verifier|-flow-[a-f0-9]{32}-code-verifier)?(?:\.(?:0|[1-9]\d*))?$/;

type CookieWrite = Parameters<SetAllCookies>[0][number];

export function createAuthRefreshGuard(supabaseUrl: string, proxyLimitedTokenDigest: string | null = null) {
  const { origin, hostname } = new URL(supabaseUrl);
  const authCookie = `sb-${hostname.split('.')[0]}-auth-token`;
  // Each Supabase client gets its own state. A subsequent /user verification
  // must be able to clear cookies if it reports a revoked session.
  let rateLimited = false;
  let rateLimitedTokenDigest: string | null = null;

  const guardedFetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== origin || !url.pathname.startsWith(AUTH_PATH)) {
      return fetch(input, init);
    }

    rateLimited = false;
    rateLimitedTokenDigest = null;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (method.toUpperCase() !== 'POST' || url.pathname !== `${AUTH_PATH}token` ||
        url.searchParams.get('grant_type') !== 'refresh_token') {
      return fetch(input, init);
    }

    // Auth-js sends JSON in init.body. Bind the internal marker to this refresh
    // without putting the refresh token itself in forwarded headers.
    const tokenDigest = refreshTokenDigest(init?.body);
    const response = tokenDigest !== null && tokenDigest === proxyLimitedTokenDigest
      ? Response.json({ error_code: 'over_request_rate_limit', msg: 'Refresh rate limited' }, { status: 429 })
      : await fetch(input, init);

    if (response.status === 429) {
      rateLimited = true;
      rateLimitedTokenDigest = tokenDigest;
    }
    return response;
  };

  return {
    fetch: guardedFetch,
    get rateLimitedTokenDigest() { return rateLimitedTokenDigest; },
    keepCookieWrite({ name, value, options }: CookieWrite) {
      return !(rateLimited && value === '' && options.maxAge === 0 &&
        name.startsWith(authCookie) && AUTH_COOKIE_SUFFIX.test(name.slice(authCookie.length)));
    },
  };
}

function refreshTokenDigest(body: RequestInit['body']): string | null {
  if (typeof body !== 'string') return null;

  try {
    const token: unknown = JSON.parse(body)?.refresh_token;
    if (typeof token === 'string' && token.length > 0) {
      return createHash('sha256').update(token).digest('base64url');
    }
  } catch {
    // Non-SDK or malformed requests should pass through unchanged.
  }
  return null;
}
