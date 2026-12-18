import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// #54 F1: the public client must never touch request cookies. `cookies()` is the
// only way server code reaches them, so it is a spy that must stay untouched;
// the cookie-backed `@supabase/ssr` factory is a spy that must stay unused.
const headers = vi.hoisted(() => ({ cookies: vi.fn() }));
const ssr = vi.hoisted(() => ({ createServerClient: vi.fn(), createBrowserClient: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => headers);
vi.mock('@supabase/ssr', () => ssr);

import { createPublicClient } from './public';

const ANON_KEY = 'synthetic-anon-key';

describe('createPublicClient (#54 F1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://db.example.test');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', ANON_KEY);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('reads as anon with the anon key and never calls cookies()', async () => {
    const fetchMock = vi.fn(async () =>
      new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const supabase = createPublicClient();
    const { data, error } = await supabase.from('tournaments').select('id').eq('public_slug', 'abcdef');

    expect(error).toBeNull();
    expect(data).toEqual([]);
    expect(headers.cookies).not.toHaveBeenCalled();
    expect(ssr.createServerClient).not.toHaveBeenCalled();

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string | URL, RequestInit];
    expect(String(url)).toMatch(/^https:\/\/db\.example\.test\/rest\/v1\/tournaments\?/);
    const sent = new Headers(init.headers);
    // No session: the bearer is the anon key itself, i.e. the `anon` role.
    expect(sent.get('Authorization')).toBe(`Bearer ${ANON_KEY}`);
    expect(sent.get('apikey')).toBe(ANON_KEY);
    expect(sent.has('Cookie')).toBe(false);
  });

  it('runs an RPC as anon too, without reading or writing cookies', async () => {
    const fetchMock = vi.fn(async () =>
      new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await createPublicClient().rpc('get_public_rules_v1', { p_slug: 'abcdef' });

    expect(headers.cookies).not.toHaveBeenCalled();
    const [, init] = fetchMock.mock.calls[0] as unknown as [string | URL, RequestInit];
    expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${ANON_KEY}`);
  });

  it('keeps no session: nothing to persist, refresh or later write back', async () => {
    const supabase = createPublicClient();
    const { data } = await supabase.auth.getSession();

    expect(data.session).toBeNull();
    expect(headers.cookies).not.toHaveBeenCalled();
  });

  it('returns a fresh client per call (no module-level singleton)', () => {
    expect(createPublicClient()).not.toBe(createPublicClient());
  });
});
