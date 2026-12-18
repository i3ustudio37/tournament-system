import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { retryPostgrestRead } from './retry-postgrest-read';

const origin = 'https://example.test';
const path = '/rest/v1/tournaments';
const url = `${origin}${path}?owner_id=eq.synthetic-owner`;
const jwtError = { code: 'PGRST303', message: 'JWT issued at future' };
const expiredJwt = { code: 'PGRST301', message: 'JWT expired' };

const upstream = vi.fn<typeof fetch>();
const fetchRead = retryPostgrestRead(origin, upstream);

beforeEach(() => {
  upstream.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('retryPostgrestRead', () => {
  it('replays the same GET once, returns its full body and logs only path and outcome', async () => {
    const data = [{ id: 'tournament-1', name: 'Synthetic tournament' }];
    upstream
      .mockResolvedValueOnce(Response.json(jwtError, { status: 401 }))
      .mockResolvedValueOnce(Response.json(data));
    const init = {
      headers: {
        Authorization: 'Bearer fake-access',
        apikey: 'fake-api-key',
        cookie: 'fake-session-cookie',
      },
      signal: new AbortController().signal,
    };

    const result = await fetchRead(url, init);

    expect(result.status).toBe(200);
    expect(await result.json()).toEqual(data);
    expect(upstream.mock.calls).toEqual([[url, init], [url, init]]);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[supabase] PGRST303 retried', { path, ok: true });
  });

  it('returns the second 401 with its full body after two PGRST303 responses', async () => {
    const secondResponse = Response.json(jwtError, { status: 401 });
    upstream
      .mockResolvedValueOnce(Response.json(jwtError, { status: 401 }))
      .mockResolvedValueOnce(secondResponse);

    const result = await fetchRead(url);

    expect(result).toBe(secondResponse);
    expect(result.status).toBe(401);
    expect(await result.json()).toEqual(jwtError);
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[supabase] PGRST303 retried', { path, ok: false });
  });

  it('handles a HEAD Request when the upstream supplies a JSON body', async () => {
    upstream
      .mockResolvedValueOnce(Response.json(jwtError, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const request = new Request(url, { method: 'HEAD' });

    expect((await fetchRead(request)).ok).toBe(true);
    expect(upstream.mock.calls).toEqual([[request, undefined], [request, { signal: request.signal }]]);
  });

  it('opts only the retry out of request memoization when no signal was supplied', async () => {
    upstream
      .mockResolvedValueOnce(Response.json(jwtError, { status: 401 }))
      .mockResolvedValueOnce(Response.json([]));

    expect((await fetchRead(url)).ok).toBe(true);
    expect(upstream.mock.calls).toEqual([[url, undefined], [url, { signal: expect.any(AbortSignal) }]]);
  });

  it.each([
    [401, JSON.stringify(expiredJwt)],
    [401, JSON.stringify({ message: 'Unauthorized' })],
    [401, 'Unauthorized'],
    [401, null],
    [500, JSON.stringify(jwtError)],
    [520, JSON.stringify(jwtError)],
  ])('passes through %i with body %s intact', async (status, body) => {
    const response = new Response(body, { status });
    upstream.mockResolvedValueOnce(response);

    const result = await fetchRead(url);

    expect(result).toBe(response);
    expect(await result.text()).toBe(body ?? '');
    expect(upstream).toHaveBeenCalledOnce();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it.each(['POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'])('passes through %s', async (method) => {
    upstream.mockResolvedValueOnce(Response.json(jwtError, { status: 401 }));

    const result = await fetchRead(new Request(url), { method });

    expect(await result.json()).toEqual(jwtError);
    expect(upstream).toHaveBeenCalledOnce();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it.each([
    `${origin}/auth/v1/user`,
    `${origin}/storage/v1/object`,
    `${origin}/rest/v1/rpc/example`,
    `https://other.example.test${path}`,
  ])('leaves %s outside the retry scope', async (input) => {
    upstream.mockResolvedValueOnce(Response.json(jwtError, { status: 401 }));

    expect(await (await fetchRead(input)).json()).toEqual(jwtError);
    expect(upstream).toHaveBeenCalledOnce();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('propagates an initial network failure without a retry', async () => {
    const error = new TypeError('Network failure');
    upstream.mockRejectedValueOnce(error);

    await expect(fetchRead(url)).rejects.toBe(error);
    expect(upstream).toHaveBeenCalledOnce();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('propagates a network failure on the second attempt and logs the failed retry', async () => {
    const error = new TypeError('Network failure');
    upstream
      .mockResolvedValueOnce(Response.json(jwtError, { status: 401 }))
      .mockRejectedValueOnce(error);

    await expect(fetchRead(url)).rejects.toBe(error);
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[supabase] PGRST303 retried', { path, ok: false });
  });
});
