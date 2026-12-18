import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchRevision, initialPollState, pollBoard, probeResult, PROBE_TIMEOUT } from './poll';
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
describe('board poll', () => {
  it('failed probe enters offline with no refresh even when navigator stays online', async () => {
    const probe = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const result = await pollBoard(initialPollState(1, 100), { visible: true, busy: false }, { probe, now: () => 15_100 });
    expect(result).toMatchObject({ state: { offline: true, lastDataAt: 100 }, refresh: false });
  });
  it('does not probe while hidden', async () => {
    const probe = vi.fn();
    expect(await pollBoard(initialPollState(1, 0), { visible: false, busy: false }, { probe, now: () => 15_000 })).toBeNull();
    expect(probe).not.toHaveBeenCalled();
  });
  it.each(['call mode', 'match panel', 'start-all dialog'])('keeps probing with %s open, defers refresh and refreshes once on close', async () => {
    const probe = vi.fn().mockResolvedValue(2);
    const deps = { probe, now: () => 15_000 };
    const busy = { visible: true, busy: true };
    const first = await pollBoard(initialPollState(1, 0), busy, deps);
    expect(probe).toHaveBeenCalledOnce();
    expect(first).toMatchObject({ state: { revision: 2, offline: false, refreshedAt: 0, lastDataAt: 0 }, refresh: false });
    probe.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const failed = await pollBoard(first!.state, busy, { ...deps, now: () => 30_000 });
    expect(failed).toMatchObject({ state: { offline: true, lastDataAt: 0 }, refresh: false });
    const recovered = await pollBoard(failed!.state, busy, { ...deps, now: () => 45_000 });
    expect(recovered).toMatchObject({ state: { offline: false, refreshedAt: 0 }, refresh: false, reconnected: true });
    expect(probe).toHaveBeenCalledTimes(3);
    const closed = await pollBoard(recovered!.state, { visible: true, busy: false, force: true }, { ...deps, now: () => 46_000 });
    expect(closed).toMatchObject({ state: { refreshedAt: 46_000 }, refresh: true, reconnected: false });
    expect(probeResult(closed!.state, 2, 60_000).refresh).toBe(false);
  });
  it('recovery refreshes once and announces reconnect when idle', async () => {
    const offline = probeResult(initialPollState(1, 100), null, 15_100).state;
    const recovered = await pollBoard(offline, { visible: true, busy: false }, { probe: async () => 1, now: () => 30_100 });
    expect(recovered).toMatchObject({ state: { offline: false }, refresh: true, reconnected: true });
    expect(probeResult(recovered!.state, 1, 45_100)).toMatchObject({ refresh: false, reconnected: false });
  });
  it('defers periodic and forced refresh while busy without skipping probes', async () => {
    const probe = vi.fn().mockResolvedValue(1);
    const result = await pollBoard(initialPollState(1, 0), { visible: true, busy: true, force: true }, { probe, now: () => 60_000 });
    expect(probe).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ state: { refreshedAt: 0 }, refresh: false });
  });
  it('refreshes for changed revision, after sixty seconds or after a dialog closes', () => {
    const state = initialPollState(1, 0);
    expect(probeResult(state, 1, 15_000).refresh).toBe(false);
    expect(probeResult(state, 2, 15_000).refresh).toBe(true);
    expect(probeResult(state, 1, 60_000).refresh).toBe(true);
    expect(probeResult(state, 1, 15_000, true).refresh).toBe(true);
  });
  it('aborts a hung probe after five seconds, even if the transport ignores the signal until abort', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url, options: RequestInit) => new Promise((_resolve, reject) => options.signal!.addEventListener('abort', () => reject(new Error('aborted'))))));
    const request = fetchRevision('/revision');
    const assertion = expect(request).rejects.toThrow('aborted');
    await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT); await assertion;
  });
  it('uses no-store, rejects redirects, HTTP errors, malformed bodies and invalid revisions', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ revision: 7 })); vi.stubGlobal('fetch', fetch);
    expect(await fetchRevision('/revision')).toBe(7);
    expect(fetch).toHaveBeenCalledWith('/revision', expect.objectContaining({ cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal) }));
    for (const body of [{ revision: -1 }, { revision: '7' }, { revision: 1.5 }, {}, null]) {
      fetch.mockResolvedValue(Response.json(body)); await expect(fetchRevision('/revision')).rejects.toThrow('invalid revision');
    }
    fetch.mockResolvedValue(new Response('', { status: 503 })); await expect(fetchRevision('/revision')).rejects.toThrow('probe failed');
  });
});
