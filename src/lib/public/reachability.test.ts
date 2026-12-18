import { afterEach, describe, expect, it, vi } from 'vitest';
import { canRefreshPublicBoard } from './reachability';

afterEach(() => vi.unstubAllGlobals());

describe('public board refresh reachability', () => {
  it('keeps the current page when its HTTP request cannot reach the server', async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError('offline'));
    vi.stubGlobal('fetch', fetch);
    expect(await canRefreshPublicBoard('/p/synthetic', new AbortController().signal)).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([200, 401, 403, 404])('allows status %i to replace any previously visible content', async (status) => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status }));
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    expect(await canRefreshPublicBoard('/p/synthetic', signal)).toBe(true);
    expect(fetch).toHaveBeenCalledWith('/p/synthetic', { method: 'HEAD', cache: 'no-store', signal });
  });

  it('retains the page during a temporary server failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
    expect(await canRefreshPublicBoard('/p/synthetic', new AbortController().signal)).toBe(false);
  });

  it('does not refresh after the caller cancels a successful probe', async () => {
    const controller = new AbortController();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => {
      controller.abort();
      return new Response(null, { status: 200 });
    }));
    expect(await canRefreshPublicBoard('/p/synthetic', controller.signal)).toBe(false);
  });
});
