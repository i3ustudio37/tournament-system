import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createPublicClient: vi.fn(), rpc: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/public', () => ({ createPublicClient: mocks.createPublicClient }));
vi.mock('@/lib/supabase/server', () => { throw new Error('Cookie client forbidden'); });

import { readPublicDirectory } from './directory-read';
import { GET, dynamic } from '@/app/api/public/v1/tournaments/route';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.createPublicClient.mockReturnValue({ rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: { tournaments: [], nextOffset: null }, error: null });
});

it('reads only the directory RPC through the anon client with literal search input', async () => {
  await readPublicDirectory({ q: '%,_)', when: 'recent', limit: 50, offset: 100 });
  expect(mocks.createPublicClient).toHaveBeenCalledOnce();
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('list_tournament_directory_v1', {
    p_q: '%,_)', p_when: 'recent', p_limit: 50, p_offset: 100,
  });
});

it('does not expose or log RPC error details (which may contain the search)', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'private-search', details: 'private-search' } });
    await expect(readPublicDirectory({ q: 'private-search', when: 'ongoing', limit: 20, offset: 0 })).rejects.toThrow('Directory unavailable');
    expect(log).not.toHaveBeenCalled();
  } finally { log.mockRestore(); }
});

it('keeps a dynamic route and gives the same result with or without login cookies', async () => {
  expect(dynamic).toBe('force-dynamic');
  const url = 'http://localhost/api/public/v1/tournaments?when=upcoming';
  const plain = await GET(new Request(url));
  const signedIn = await GET(new Request(url, { headers: { Cookie: 'sb-auth-token=expired' } }));
  expect(await plain.text()).toBe(await signedIn.text());
  expect([...plain.headers]).toEqual([...signedIn.headers]);
  expect(signedIn.headers.has('Set-Cookie')).toBe(false);
});

it('validates in the actual route before creating a client', async () => {
  expect((await GET(new Request('http://localhost/api/public/v1/tournaments?limit=51'))).status).toBe(400);
  expect(mocks.createPublicClient).not.toHaveBeenCalled();
});

it('keeps opt-in and opt-out on separate RPCs with separate CDN policies', async () => {
  const url = `http://localhost/api/public/v1/tournaments?when=upcoming&offset=20&q=${encodeURIComponent('星芽%,_)')}`;
  const args = { p_when: 'upcoming', p_limit: 20, p_offset: 20 };
  const optIn = await GET(new Request(`${url}&includeRegistration=1`, { headers: { Cookie: 'sb-auth-token=ignored' } }));
  const optOut = await GET(new Request(`${url}&includeRegistration=0`));
  expect(mocks.rpc.mock.calls).toEqual([
    ['list_tournament_directory_v2', { ...args, p_query: '星芽%,_)', p_include_registration: true }],
    ['list_tournament_directory_v1', { ...args, p_q: '星芽%,_)' }],
  ]);
  expect(optIn.status).toBe(200);
  expect(optIn.headers.get('Cache-Control')).toBe('no-store');
  expect(optIn.headers.get('Vercel-CDN-Cache-Control')).toBeNull();
  expect(optIn.headers.get('Set-Cookie')).toBeNull();
  expect(optOut.headers.get('Vercel-CDN-Cache-Control')).toBe('max-age=5');
});

it('reads again after cancellation instead of retaining an application cache', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: { tournaments: [{
    code: 'taipei-2026', name: '公開賽', startDate: '2026-10-11', endDate: '2026-10-12',
    venue: null, status: 'ongoing',
  }], nextOffset: null }, error: null });
  const request = () => new Request('http://localhost/api/public/v1/tournaments');
  expect((await (await GET(request())).json()).tournaments).toHaveLength(1);
  // The SQL boundary returns no row once cancelled. Actual SQL behaviour is
  // covered by the written pgTAP test; this checks the route re-reads it.
  expect((await (await GET(request())).json()).tournaments).toEqual([]);
  expect(mocks.rpc).toHaveBeenCalledTimes(2);
});
