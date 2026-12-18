// Match Next's Node request runtime before loading its server APIs in Vitest.
import 'next/dist/server/node-environment-baseline';

import { createServerClient, createChunks, type SetAllCookies } from '@supabase/ssr';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { NextRequest, type NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signOut } from '@/app/login/actions';
import { config, proxy } from '@/proxy';
import { requireUser } from './auth';
import { createAuthRefreshGuard, REFRESH_RATE_LIMIT_HEADER } from './auth-refresh-guard';
import { createClient } from './server';

const runtime = vi.hoisted(() => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock('next/headers', () => runtime);
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); } }));

const SUPABASE_URL = 'https://auth.example.test';
const ANON_KEY = 'synthetic-anon';
const AUTH_COOKIE = 'sb-auth-auth-token';
const NOW = Date.UTC(2026, 10, 29, 4);
const REFRESH_URL = `${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`;
const USER_URL = `${SUPABASE_URL}/auth/v1/user`;
const USER = { id: 'synthetic-owner', aud: 'authenticated' };
const OLD_REFRESH = 'synthetic-old-refresh';
const FLOW_ID = 'a'.repeat(32);
const upstream = vi.fn<typeof fetch>();

type Cookie = { name: string; value: string };

function authError(status: number, code: string) {
  return Response.json({ code, msg: 'Synthetic Auth error' }, {
    status, headers: { 'x-supabase-api-version': '2024-01-01' },
  });
}

function rateLimited() {
  return authError(429, 'over_request_rate_limit');
}

function sessionCookies({ expiresIn = -10, chunked = false, refreshToken = OLD_REFRESH } = {}) {
  const session = {
    access_token: chunked ? 'a'.repeat(2700) : 'synthetic-old-access',
    refresh_token: refreshToken,
    expires_at: NOW / 1000 + expiresIn,
    expires_in: 3600,
    user: USER,
  };
  return createChunks(AUTH_COOKIE, encodeCookie(session));
}

function encodeCookie(value: unknown) {
  return `base64-${Buffer.from(JSON.stringify(value)).toString('base64url')}`;
}

function withAuthCompanions(cookies: Cookie[]) {
  return cookies.concat([
    { name: `${AUTH_COOKIE}-user.0`, value: encodeCookie({ user: USER }) },
    { name: `${AUTH_COOKIE}-code-verifier`, value: encodeCookie('synthetic-legacy-verifier') },
    { name: `${AUTH_COOKIE}-flows-code-verifier`, value: encodeCookie([FLOW_ID]) },
    { name: `${AUTH_COOKIE}-flow-${FLOW_ID}-code-verifier.0`, value: encodeCookie('synthetic-flow-verifier') },
  ]);
}

function cookieHeader(cookies: Cookie[]) {
  return cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
}

function request(cookies: Cookie[], headers?: HeadersInit) {
  const requestHeaders = new Headers(headers);
  requestHeaders.set('cookie', cookieHeader(cookies));
  return new NextRequest('https://app.example.test/t/demo?tab=teams', { headers: requestHeaders });
}

function forwardedHeaders(response: NextResponse) {
  const headers = new Headers();
  for (const name of response.headers.get('x-middleware-override-headers')?.split(',') ?? []) {
    headers.set(name, response.headers.get(`x-middleware-request-${name}`)!);
  }
  return headers;
}

function mockRequestContext(headers: Headers, { writable = true } = {}) {
  const incoming = new NextRequest('https://app.example.test/t/demo', { headers });
  const set = vi.fn((name: string, value: string) => {
    if (!writable) throw new Error('Cookies are read-only during render');
    incoming.cookies.set(name, value);
  });
  runtime.headers.mockResolvedValue(headers);
  runtime.cookies.mockResolvedValue({ getAll: () => incoming.cookies.getAll(), set });
  return set;
}

function allowRotation() {
  upstream.mockImplementation(async (url) => {
    if (url === REFRESH_URL) return Response.json({
      access_token: 'synthetic-rotated-access', refresh_token: 'synthetic-rotated-refresh',
      expires_in: 3600, token_type: 'bearer', user: USER,
    });
    if (url === USER_URL) return Response.json(USER);
    throw new Error('Unexpected request in rotation fixture');
  });
}

function refreshCalls() {
  return upstream.mock.calls.filter(([url]) => url === REFRESH_URL);
}

async function withoutDelay<T>(operation: Promise<T>): Promise<T> {
  const settled = vi.fn();
  void operation.then(settled, settled);
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  return operation;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.resetAllMocks();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', ANON_KEY);
  vi.stubGlobal('fetch', upstream);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('proxy session refresh', () => {
  it.each([
    { chunked: false, format: 'JSON' }, { chunked: true, format: 'JSON' },
    { chunked: false, format: 'plain text' }, { chunked: true, format: 'plain text' },
  ])('retains expired cookies on $format 429 (chunked=$chunked) with no retry delay', async ({ chunked, format }) => {
    const cookies = withAuthCompanions(sessionCookies({ chunked }));
    const incoming = request(cookies);
    const timer = vi.spyOn(globalThis, 'setTimeout');
    upstream.mockImplementation(async () => format === 'JSON'
      ? rateLimited()
      : new Response('rate limited', { status: 429 }));

    const response = await withoutDelay(proxy(incoming));

    expect(refreshCalls()).toHaveLength(1);
    expect(upstream).toHaveBeenCalledOnce();
    expect(timer.mock.calls.filter(([, delay]) => Number(delay) > 0)).toEqual([]);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(incoming.cookies.getAll()).toEqual(cookies);
    expect(forwardedHeaders(response).get('cookie')).toBe(cookieHeader(cookies));
    expect(forwardedHeaders(response).get(REFRESH_RATE_LIMIT_HEADER)).toBeTruthy();
    expect(response.headers.get(REFRESH_RATE_LIMIT_HEADER)).toBeNull();
  });

  it.each([false, true])('clears expired cookies when Auth rejects the refresh token (chunked=%s)', async (chunked) => {
    const cookies = withAuthCompanions(sessionCookies({ chunked }));
    upstream.mockImplementation(async () => authError(400, 'refresh_token_not_found'));
    const response = await withoutDelay(proxy(request(cookies)));
    expect(refreshCalls()).toHaveLength(1);
    expect(response.cookies.getAll().map(({ name }) => name).sort()).toEqual(cookies.map(({ name }) => name).sort());
    expect(response.cookies.getAll().every(({ maxAge, value }) => maxAge === 0 && value === '')).toBe(true);
    expect(forwardedHeaders(response).has(REFRESH_RATE_LIMIT_HEADER)).toBe(false);
  });

  it('authenticates a sufficiently fresh token without refreshing and strips a forged marker', async () => {
    upstream.mockImplementation(async () => Response.json(USER));
    const incoming = request(sessionCookies({ expiresIn: 3600 }), { [REFRESH_RATE_LIMIT_HEADER]: 'forged' });
    const response = await withoutDelay(proxy(incoming));
    expect(refreshCalls()).toHaveLength(0);
    expect(upstream).toHaveBeenCalledExactlyOnceWith(USER_URL, expect.anything());
    expect(forwardedHeaders(response).has(REFRESH_RATE_LIMIT_HEADER)).toBe(false);
  });

  it.each([3600, 30])('clears a revoked session with %ss remaining, even after a proactive refresh returns 429', async (expiresIn) => {
    const cookies = withAuthCompanions(sessionCookies({ expiresIn, chunked: true }));
    upstream.mockImplementation(async (url) => url === REFRESH_URL
      ? rateLimited()
      : authError(401, 'session_not_found'));
    const response = await withoutDelay(proxy(request(cookies)));
    expect(refreshCalls()).toHaveLength(expiresIn === 30 ? 1 : 0);
    expect(upstream.mock.lastCall?.[0]).toBe(USER_URL);
    expect(response.cookies.getAll().map(({ name }) => name).sort()).toEqual(cookies.map(({ name }) => name).sort());
    expect(response.cookies.getAll().every(({ maxAge }) => maxAge === 0)).toBe(true);
    expect(forwardedHeaders(response).has(REFRESH_RATE_LIMIT_HEADER)).toBe(false);
  });

  it('recovers authorization on a new request and sends the rotated token and cache headers', async () => {
    const initial = sessionCookies({ chunked: true });
    upstream.mockImplementation(async () => rateLimited());
    const limited = await withoutDelay(proxy(request(initial)));

    allowRotation();
    const next = new NextRequest('https://app.example.test/t/demo', {
      headers: { cookie: forwardedHeaders(limited).get('cookie')! },
    });
    const recovered = await withoutDelay(proxy(next));
    expect(refreshCalls()).toHaveLength(2);
    const rotated = recovered.cookies.get(AUTH_COOKIE)!;
    expect(rotated.value).toBeTruthy();
    expect(forwardedHeaders(recovered).get('cookie')).toContain(`${AUTH_COOKIE}=${rotated.value}`);
    for (const { name } of initial) expect(recovered.cookies.get(name)?.maxAge).toBe(0);
    expect(recovered.headers.get('cache-control')).toContain('private');
    expect(recovered.headers.get('cache-control')).toContain('no-store');
    expect(recovered.headers.get('expires')).toBe('0');
    expect(recovered.headers.get('pragma')).toBe('no-cache');
    const set = mockRequestContext(forwardedHeaders(recovered), { writable: false });
    const client = await createClient();
    const { data, error } = await withoutDelay(client.auth.getUser());
    expect(error).toBeNull();
    expect(data.user?.id).toBe(USER.id);
    expect(upstream.mock.lastCall?.[1]?.headers).toMatchObject({ Authorization: 'Bearer synthetic-rotated-access' });
    expect(refreshCalls()).toHaveLength(2);
    expect(set).not.toHaveBeenCalled();
  });
});

describe('refresh guard boundaries', () => {
  it.each([
    ['POST', `${SUPABASE_URL}/auth/v1/token?grant_type=password`],
    ['POST', 'https://other.example.test/auth/v1/token?grant_type=refresh_token'],
    ['GET', REFRESH_URL],
    ['GET', USER_URL],
    ['POST', `${SUPABASE_URL}/rest/v1/token?grant_type=refresh_token`],
  ])('returns %s %s 429 untouched without protecting auth cookies', async (method, url) => {
    const response = rateLimited();
    upstream.mockResolvedValue(response);
    const guard = createAuthRefreshGuard(SUPABASE_URL);
    expect(await guard.fetch(url, { method })).toBe(response);
    expect(guard.rateLimitedTokenDigest).toBeNull();
    expect(guard.keepCookieWrite({ name: AUTH_COOKIE, value: '', options: { maxAge: 0 } })).toBe(true);
  });

  it('only suppresses deletions for the current Supabase auth storage keys', async () => {
    const response = rateLimited();
    upstream.mockResolvedValue(response);
    const guard = createAuthRefreshGuard(SUPABASE_URL);
    expect(await guard.fetch(REFRESH_URL, { method: 'POST', body: JSON.stringify({ refresh_token: OLD_REFRESH }) })).toBe(response);
    const removal = { value: '', options: { maxAge: 0 } };
    expect(guard.keepCookieWrite({ name: AUTH_COOKIE, ...removal })).toBe(false);
    expect(guard.keepCookieWrite({ name: `${AUTH_COOKIE}.1`, ...removal })).toBe(false);
    expect(guard.keepCookieWrite({ name: 'sb-other-auth-token', ...removal })).toBe(true);
    expect(guard.keepCookieWrite({ name: `${AUTH_COOKIE}-unrelated`, ...removal })).toBe(true);
    expect(guard.keepCookieWrite({ name: AUTH_COOKIE, value: 'new-auth-value', options: {} })).toBe(true);
  });
});

describe('proxy and downstream Supabase clients', () => {
  it.each([false, true])('makes one upstream refresh across proxy and a downstream client (writable=%s)', async (writable) => {
    const cookies = sessionCookies({ chunked: true });
    upstream.mockImplementation(async () => rateLimited());
    const response = await withoutDelay(proxy(request(cookies, { [REFRESH_RATE_LIMIT_HEADER]: 'forged' })));
    const headers = forwardedHeaders(response);
    expect(headers.get(REFRESH_RATE_LIMIT_HEADER)).toBeTruthy();
    expect(headers.get(REFRESH_RATE_LIMIT_HEADER)).not.toBe('forged');
    expect(headers.get(REFRESH_RATE_LIMIT_HEADER)).not.toContain(OLD_REFRESH);
    const set = mockRequestContext(headers, { writable });
    const client = await createClient();
    const { data, error } = await withoutDelay(client.auth.getUser());
    expect(error).toMatchObject({ status: 429 });
    expect(data.user).toBeNull();
    expect(refreshCalls()).toHaveLength(1);
    expect(set).not.toHaveBeenCalled();
    const redirected = expect(requireUser()).rejects.toThrow('REDIRECT:/login?redirectTo=%2Ft%2Fdemo%3Ftab%3Dteams');
    await withoutDelay(redirected);
    expect(refreshCalls()).toHaveLength(1);
  });

  it('does not carry a proxy marker over to a different session', async () => {
    upstream.mockImplementation(async () => rateLimited());
    const limited = await withoutDelay(proxy(request(sessionCookies())));
    const headers = forwardedHeaders(limited);
    headers.set('cookie', cookieHeader(sessionCookies({ refreshToken: 'synthetic-other-refresh' })));
    mockRequestContext(headers);
    allowRotation();
    const client = await createClient();
    const { data, error } = await withoutDelay(client.auth.getUser());
    expect(error).toBeNull();
    expect(data.user?.id).toBe(USER.id);
    expect(refreshCalls()).toHaveLength(2);
  });

  it.each([429, 400])('handles an upstream %s in a writable Action without a proxy marker', async (status) => {
    const cookies = sessionCookies({ chunked: true });
    const set = mockRequestContext(request(cookies).headers);
    upstream.mockImplementation(async () => status === 429 ? rateLimited() : authError(400, 'refresh_token_not_found'));
    const client = await createClient();
    const { data, error } = await withoutDelay(client.auth.getUser());
    expect(error).toMatchObject({ status });
    expect(data.user).toBeNull();
    expect(refreshCalls()).toHaveLength(1);
    expect(set).toHaveBeenCalledTimes(status === 429 ? 0 : cookies.length);
    if (status === 400) {
      for (const { name } of cookies) expect(set).toHaveBeenCalledWith(name, '', expect.objectContaining({ maxAge: 0 }));
    }
  });

  it('clears all session chunks and auth companions on explicit sign-out during a refresh 429', async () => {
    const cookies = withAuthCompanions(sessionCookies({ chunked: true }));
    upstream.mockImplementation(async () => rateLimited());
    const response = await withoutDelay(proxy(request(cookies)));
    const set = mockRequestContext(forwardedHeaders(response));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const redirected = expect(signOut()).rejects.toThrow('REDIRECT:/login');
    await withoutDelay(redirected);
    expect(log).toHaveBeenCalledWith('[auth] sign-out failed:', expect.any(String), expect.any(String));
    for (const { name } of cookies) expect(set).toHaveBeenCalledWith(name, '', expect.objectContaining({ maxAge: 0 }));
    expect(refreshCalls()).toHaveLength(1);
  });

  it.each(['/', '/login', '/reset-password', '/t/demo', '/board/demo/revision', '/t/demo/teams/export'])(
    'matches the request and action entry %s even with a forged internal marker', (path) => {
      expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path,
        headers: { [REFRESH_RATE_LIMIT_HEADER]: 'forged' },
      })).toBe(true);
    },
  );
});

describe('auth-js upgrade guard with an unwrapped SSR client', () => {
  function unwrappedClient(setAll: SetAllCookies) {
    const cookies = sessionCookies({ chunked: true });
    return createServerClient(SUPABASE_URL, ANON_KEY, { cookies: { getAll: () => cookies, setAll } });
  }

  it.each([429, 400])('refresh %s clears the expired session without adding a retry', async (status) => {
    const setAll = vi.fn<SetAllCookies>();
    upstream.mockImplementation(async () => status === 429 ? rateLimited() : authError(400, 'refresh_token_not_found'));
    const { data, error } = await withoutDelay(unwrappedClient(setAll).auth.getUser());
    expect(error).toMatchObject({ status });
    expect(data.user).toBeNull();
    expect(refreshCalls()).toHaveLength(1);
    expect(setAll).toHaveBeenCalledOnce();
    expect(setAll.mock.calls[0][0]).toEqual(sessionCookies({ chunked: true }).map(({ name }) =>
      expect.objectContaining({ name, value: '', options: expect.objectContaining({ maxAge: 0 }) })));
  });

  it('backs off on 503 and eventually returns the error without deleting cookies', async () => {
    const setAll = vi.fn<SetAllCookies>();
    upstream.mockImplementation(async () => authError(503, 'synthetic_unavailable'));
    const pending = unwrappedClient(setAll).auth.getUser();
    await vi.advanceTimersByTimeAsync(0);
    expect(refreshCalls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(199);
    expect(refreshCalls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(refreshCalls()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(25_200);
    expect(refreshCalls()).toHaveLength(8);
    expect(vi.getTimerCount()).toBe(0);
    const { data, error } = await pending;
    expect(error).toMatchObject({ name: 'AuthRetryableFetchError', status: 503 });
    expect(data.user).toBeNull();
    expect(setAll).not.toHaveBeenCalled();
  });

  it('shares one in-flight refresh between INITIAL_SESSION and getUser on the same client', async () => {
    allowRotation();
    const client = unwrappedClient(vi.fn());
    const listener = vi.fn();
    const { data: { subscription } } = client.auth.onAuthStateChange(listener);
    try {
      const { data, error } = await withoutDelay(client.auth.getUser());
      expect(error).toBeNull();
      expect(data.user?.id).toBe(USER.id);
      expect(listener).toHaveBeenCalledWith('INITIAL_SESSION', expect.objectContaining({ access_token: 'synthetic-rotated-access' }));
      expect(refreshCalls()).toHaveLength(1);
    } finally {
      subscription.unsubscribe();
    }
  });
});
