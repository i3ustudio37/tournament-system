import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/public/page-data', () => ({ readPublicPage: vi.fn() }));
const { rpc, abortSignal } = vi.hoisted(() => ({ rpc: vi.fn(), abortSignal: vi.fn() }));
vi.mock('@/lib/supabase/public', () => ({ createPublicClient: () => ({ rpc }) }));

import { GET } from '@/app/api/public/v1/tournaments/[code]/route';
import { readPublicPage } from '@/lib/public/page-data';

import { fixtureBoard, fixtureRules } from './contract-fixture';
import { toPublicTournamentV1 } from './contract/to-v1';

function call(code: string, query = ''): Promise<Response> {
  return GET(new Request(`http://localhost/api/public/v1/tournaments/${encodeURIComponent(code)}${query}`), {
    params: Promise.resolve({ code }),
  });
}

/** Status, every header and the raw body bytes: what "byte-identical" means here. */
async function wire(response: Response) {
  return {
    status: response.status,
    headers: [...response.headers.entries()].sort(),
    body: Buffer.from(await response.arrayBuffer()).toString('hex'),
  };
}

describe('GET /api/public/v1/tournaments/[code]', () => {
  beforeEach(() => {
    vi.mocked(readPublicPage).mockReset();
    rpc.mockReset().mockReturnValue({ abortSignal });
    abortSignal.mockReset().mockResolvedValue({ data: null, error: null });
  });

  it('returns the v1 snapshot for a published code, normalised before the read', async () => {
    vi.mocked(readPublicPage).mockResolvedValue({ board: fixtureBoard() as never, rules: null });

    const response = await call('  2026-OPEN-K3M9PX \n');

    expect(readPublicPage).toHaveBeenCalledExactlyOnceWith('2026-open-k3m9px', { rulesOnlyWhenPublished: true });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('vercel-cdn-cache-control')).toBe('max-age=5');
    expect(response.headers.get('cdn-cache-control')).toBeNull();
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('x-contract-version')).toBe('1');
    expect(await response.json()).toEqual(toPublicTournamentV1(fixtureBoard()));
  });

  it.each(['', '?shape=cycles'])('#54: 200 headers are exactly the ADR 0015 set; no stale-while-revalidate anywhere (%s)', async (query) => {
    vi.mocked(readPublicPage).mockResolvedValue({ board: fixtureBoard() as never, rules: null });

    const response = await call('2026-open-k3m9px', query);

    expect([...response.headers.entries()].sort()).toEqual([
      ['cache-control', 'no-store'],
      ['content-type', 'application/json; charset=utf-8'],
      ['vercel-cdn-cache-control', 'max-age=5'],
      ['x-contract-version', '1'],
    ]);
  });

  it('#54: a conversion failure is a no-store 503 JSON, not a framework 500', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(readPublicPage).mockResolvedValue({ board: { tournament: null } as never, rules: null });

    const response = await call('2026-open-k3m9px');

    expect(response.status).toBe(503);
    expect(await response.text()).toBe('{"error":"unavailable"}');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('vercel-cdn-cache-control')).toBeNull();
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('answers a malformed code, an unknown code and an unpublished code with byte-identical 404s', async () => {
    // Malformed: too short after trimming, so the database is never asked.
    const malformed = await call(' abc12 ');
    expect(readPublicPage).not.toHaveBeenCalled();

    // Unknown and unpublished both come back from the reader as `null`: the
    // `is_public = true` predicate lives in `readPublicBoard`, not here.
    vi.mocked(readPublicPage).mockResolvedValueOnce({ board: null, rules: null });
    const unknown = await call('no-such-event-zz9999');
    vi.mocked(readPublicPage).mockResolvedValueOnce({ board: null, rules: null });
    const unpublished = await call('2026-open-k3m9px');

    const [a, b, c] = await Promise.all([wire(malformed), wire(unknown), wire(unpublished)]);

    expect(a.status).toBe(404);
    expect(Buffer.from(a.body, 'hex').toString('utf8')).toBe('{"error":"not_found"}');
    expect(a.headers).toEqual([
      ['cache-control', 'no-store'],
      ['content-type', 'application/json; charset=utf-8'],
      ['x-contract-version', '1'],
    ]);
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('projects the intro only after reading the exact published ID and code, and disables CDN caching', async () => {
    const board = fixtureBoard();
    const { id, publicSlug } = board.tournament;
    const path = `/p/${publicSlug}/intro`;
    vi.mocked(readPublicPage).mockResolvedValue({ board, rules: null });
    abortSignal.mockResolvedValueOnce({ data: path, error: null });
    const response = await call(publicSlug);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('get_public_tournament_intro_path_v1', { p_tournament_id: id, p_slug: publicSlug });
    expect(abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Vercel-CDN-Cache-Control')).toBeNull();
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect((await response.json()).tournament.introPath).toBe(path);
    const closed = await call(publicSlug);
    expect((await closed.json()).tournament).not.toHaveProperty('introPath');
    expect(closed.headers.get('Vercel-CDN-Cache-Control')).toBe('max-age=5');
  });

  it('does not query an intro for a board returned under a different code', async () => {
    vi.mocked(readPublicPage).mockResolvedValue({ board: fixtureBoard(), rules: null });
    const response = await call('replaced-code');
    expect(response.status).toBe(200);
    expect((await response.json()).tournament).not.toHaveProperty('introPath');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('keeps the original snapshot when the current code belongs to a different ID before the narrow read', async () => {
    const board = fixtureBoard();
    const { id, publicSlug } = board.tournament;
    vi.mocked(readPublicPage).mockResolvedValue({ board, rules: null });
    const current = { id: 'replacement-id', slug: publicSlug };
    rpc.mockImplementationOnce((_name, { p_tournament_id, p_slug }) => ({
      abortSignal: async () => ({
        data: p_tournament_id === current.id && p_slug === current.slug ? `/p/${current.slug}/intro` : null,
        error: null,
      }),
    }));

    const response = await call(publicSlug);

    expect(rpc).toHaveBeenCalledExactlyOnceWith('get_public_tournament_intro_path_v1', { p_tournament_id: id, p_slug: publicSlug });
    expect(response.status).toBe(200);
    expect(response.headers.get('Vercel-CDN-Cache-Control')).toBe('max-age=5');
    const snapshot = await response.json();
    expect(snapshot.tournament.id).toBe(id);
    expect(snapshot.tournament).not.toHaveProperty('introPath');
  });

  it.each([
    { data: null, error: { code: 'XX000' } },
    { data: '/p/wrong-code/intro', error: null },
  ])('degrades intro RPC failures or mismatched paths to the original 200 (%j)', async (result) => {
    const board = fixtureBoard();
    vi.mocked(readPublicPage).mockResolvedValue({ board, rules: null });
    abortSignal.mockResolvedValueOnce(result);
    const response = await call(board.tournament.publicSlug);
    expect(response.status).toBe(200);
    expect(response.headers.get('Vercel-CDN-Cache-Control')).toBe('max-age=5');
    expect((await response.json()).tournament).not.toHaveProperty('introPath');
  });

  it('aborts the ongoing narrow request after three seconds and returns the original 200', async () => {
    vi.useFakeTimers();
    try {
      const board = fixtureBoard();
      vi.mocked(readPublicPage).mockResolvedValue({ board, rules: null });
      abortSignal.mockReturnValueOnce(new Promise(() => {}));
      const pending = call(board.tournament.publicSlug);
      await vi.advanceTimersByTimeAsync(2999);
      const signal = abortSignal.mock.calls[0][0] as AbortSignal;
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const response = await pending;
      expect(signal.aborted).toBe(true);
      expect(response.status).toBe(200);
      expect((await response.json()).tournament).not.toHaveProperty('introPath');
    } finally { vi.useRealTimers(); }
  });

  it.each(['', '   ', '../../etc', 'ab_cdef', '春季盃-abc234', 'x'.repeat(65)])(
    'treats %j as not found without reading',
    async (code) => {
      const response = await call(code);

      expect(response.status).toBe(404);
      expect(await response.text()).toBe('{"error":"not_found"}');
      expect(readPublicPage).not.toHaveBeenCalled();
    },
  );

  it('#14: answers an unpublished code with public rules with the same 404 (rules mode is web only)', async () => {
    const malformed = await call(' abc12 ');
    vi.mocked(readPublicPage).mockResolvedValueOnce({ board: null, rules: fixtureRules() });
    const rulesOnly = await call('2026-open-k3m9px');

    expect(rulesOnly.status).toBe(404);
    expect(await wire(rulesOnly)).toEqual(await wire(malformed));
  });

  it('#14: includes the rules of a published tournament, and rules: null when they could not be read', async () => {
    vi.mocked(readPublicPage).mockResolvedValueOnce({ board: fixtureBoard() as never, rules: fixtureRules() });
    const withRules = await (await call('2026-open-k3m9px')).json();

    expect(withRules).toEqual(JSON.parse(JSON.stringify(toPublicTournamentV1(fixtureBoard(), fixtureRules()))));
    expect(withRules.rules.chapters.length).toBeGreaterThan(0);

    // readPublicPage degrades a failed rules read to `rules: null` for a published board.
    vi.mocked(readPublicPage).mockResolvedValueOnce({ board: fixtureBoard() as never, rules: null });
    const response = await call('2026-open-k3m9px');

    expect(response.status).toBe(200);
    expect((await response.json()).rules).toBeNull();
  });

  it('turns a database error into 503, never a 404', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(readPublicPage).mockRejectedValue(new Error('無法載入賽事資料。'));

    const response = await call('2026-open-k3m9px');

    expect(response.status).toBe(503);
    expect(await response.text()).toBe('{"error":"unavailable"}');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('vercel-cdn-cache-control')).toBeNull();
    expect(response.headers.get('x-contract-version')).toBe('1');
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('exposes only GET', async () => {
    const route = await import('@/app/api/public/v1/tournaments/[code]/route');

    expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['GET']);
    expect(route.dynamic).toBe('force-dynamic');
  });
});
