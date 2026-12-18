import { beforeEach, expect, it, vi } from 'vitest';

const { createPublicClient, rpc } = vi.hoisted(() => ({ createPublicClient: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/supabase/public', () => ({ createPublicClient }));
vi.mock('@/lib/supabase/server', () => { throw new Error('Cookie client forbidden'); });

import { GET, dynamic } from '@/app/api/public/v1/tournaments/[code]/join/route';

const code = 'starfield-cup';
const open = { code, name: '星芽盃', introPath: `/p/${code}/intro`, registrationOpen: true, schedulePublished: false };
const published = { ...open, introPath: null, registrationOpen: false, schedulePublished: true };

function call(rawCode = code) {
  return GET(new Request('http://localhost/api/public/v1/tournaments/join', { headers: { Cookie: 'session=ignored' } }), {
    params: Promise.resolve({ code: rawCode }),
  });
}

beforeEach(() => {
  createPublicClient.mockReset().mockReturnValue({ rpc });
  rpc.mockReset().mockResolvedValue({ data: null, error: null });
});

it.each([open, published])('returns a fresh, whitelisted v1 join summary (%j)', async (summary) => {
  expect(dynamic).toBe('force-dynamic');
  rpc.mockResolvedValue({ data: { ...summary, id: 'private', contacts: ['private'] }, error: null });
  const response = await call(` ${code.toUpperCase()} `);
  expect(rpc).toHaveBeenCalledExactlyOnceWith('get_public_tournament_join_v1', { p_slug: code });
  expect(response.status).toBe(200);
  expect([...response.headers]).toEqual([
    ['cache-control', 'no-store'], ['content-type', 'application/json; charset=utf-8'], ['x-contract-version', '1'],
  ]);
  expect(await response.json()).toEqual({ contractVersion: 1, ...summary });
});

it('returns byte-identical 404s for invalid, unknown and ineligible codes', async () => {
  const invalid = await call('bad!');
  expect(createPublicClient).not.toHaveBeenCalled();
  for (const response of [invalid, await call('unknown-cup'), await call('closed-cup'), await call('draft-cup')]) {
    expect(response.status).toBe(404);
    expect([...response.headers]).toEqual([...invalid.headers]);
    expect(await response.text()).toBe('{"error":"not_found"}');
  }
});

it.each([
  { data: null, error: { message: 'private' } },
  { data: { ...published, introPath: 'https://example.invalid/' }, error: null },
  { data: { ...open, code: 'different-code' }, error: null },
])('returns a generic uncached 503 on backend or projection errors (%j)', async (result) => {
  rpc.mockResolvedValue(result);
  const response = await call();
  expect(response.status).toBe(503);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('Vercel-CDN-Cache-Control')).toBeNull();
  expect(await response.text()).toBe('{"error":"unavailable"}');
});
