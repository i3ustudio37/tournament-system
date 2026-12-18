import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ownerCheck = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: ownerCheck }));

import { GET as cron } from '@/app/api/internal/intro-asset-cleanup/route';
import { GET as publicMedia } from '@/app/p/[slug]/intro/media/[assetId]/route';
import { GET as previewMedia } from '@/app/(app)/t/[id]/intro/media/[assetId]/route';
import { POST as upload } from '@/app/(app)/t/[id]/intro/upload/route';

const assetId = 'a2573000-0000-4000-8000-000000000030';
const id = 'a2573000-0000-4000-8000-000000000010';
const mockedFetch = vi.fn();
const request = new Request('https://app.example.test/p/aabbcc/intro/media/id');
const params = Promise.resolve({ slug: 'aabbcc', assetId });

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://upstream.example.test');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'fixture-anon');
  vi.stubEnv('INTRO_ASSET_GATEWAY_SECRET', 'fixture-gateway');
  vi.stubEnv('INTRO_ASSET_CLEANUP_SECRET', 'fixture-cleanup');
  vi.stubEnv('CRON_SECRET', 'fixture-cron');
  vi.stubGlobal('fetch', mockedFetch);
  vi.resetAllMocks();
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function mediaHeaders(response: Response) {
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
}

describe('intro private media boundary', () => {
  it('streams approved MIME from the fixed Edge origin, with no cookies or redirect follow', async () => {
    mockedFetch.mockResolvedValue(new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'image/webp', 'Set-Cookie': 'upstream=fault' } }));
    const response = await publicMedia(request, { params });
    mediaHeaders(response);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/webp');
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(await response.bytes()).toEqual(new Uint8Array([1, 2]));
    const [url, options] = mockedFetch.mock.calls[0];
    expect(String(url)).toBe('https://upstream.example.test/functions/v1/intro-assets');
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' });
    expect(options.headers.get('x-intro-action')).toBe('public-media');
    expect(options.headers.has('cookie')).toBe(false);
  });
  it('rejects unapproved MIME and uses the same no-store headers for a missing asset', async () => {
    mockedFetch.mockResolvedValue(new Response('unexpected', { headers: { 'Content-Type': 'text/html' } }));
    const response = await publicMedia(request, { params });
    mediaHeaders(response);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
  });
  it('does not forward owner preview from an unverified session', async () => {
    ownerCheck.mockResolvedValue({ auth: { getSession: async () => ({ data: { session: { access_token: 'cookie-value' } } }),
      getUser: async () => ({ data: { user: null }, error: new Error('fixture') }) } });
    const response = await previewMedia(request, { params: Promise.resolve({ id, assetId }) });
    mediaHeaders(response);
    expect(response.status).toBe(404);
    expect(mockedFetch).not.toHaveBeenCalled();
  });
  it('rejects cross-site uploads before loading credentials or decoding input', async () => {
    const input = new Request('https://app.example.test/upload', { method: 'POST', headers: {
      Origin: 'https://wrong.example.test', Host: 'app.example.test', 'Sec-Fetch-Site': 'cross-site',
      'x-intro-asset': assetId, 'x-intro-batch': id,
    } });
    expect((await upload(input, { params: Promise.resolve({ id }) })).status).toBe(403);
    expect(ownerCheck).not.toHaveBeenCalled();
    expect(mockedFetch).not.toHaveBeenCalled();
  });
  it('rejects missing or incorrect Cron auth before calling Edge', async () => {
    const url = 'https://app.example.test/api/internal/intro-asset-cleanup';
    expect((await cron(new Request(url))).status).toBe(401);
    expect((await cron(new Request(url, { headers: { Authorization: 'Bearer fixture-gateway' } }))).status).toBe(401);
    expect(mockedFetch).not.toHaveBeenCalled();
    mockedFetch.mockResolvedValue(Response.json({ claimed: 1, confirmed: 1 }));
    const response = await cron(new Request(url, { headers: { Authorization: 'Bearer fixture-cron' } }));
    expect(response.status).toBe(200);
    expect(mockedFetch.mock.calls[0][1].headers.get('x-intro-secret')).toBe('fixture-cleanup');
  });
});
