import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixtures from './offline-fixtures.json';

vi.mock('./offline-snapshots', () => ({ saveSnapshot: vi.fn(), purgeSnapshot: vi.fn() }));
import { purgeSnapshot, saveSnapshot } from './offline-snapshots';
import { createFollowReader, fetchFollowSnapshot } from './follow-reader';

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe('S2 public API snapshot writes and purges', () => {
  it('fetches a lowercase code without cookies or cache and saves a 200', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(fixtures.normal.snapshot));
    vi.stubGlobal('fetch', fetch);
    expect(await fetchFollowSnapshot('OFFLINE-CUP')).toEqual({ status: 'ok', snapshot: fixtures.normal.snapshot });
    expect(fetch).toHaveBeenCalledWith('/api/public/v1/tournaments/offline-cup', { credentials: 'omit', cache: 'no-store' });
    expect(saveSnapshot).toHaveBeenCalledExactlyOnceWith(fixtures.normal.snapshot, undefined, expect.any(Date));
    expect(purgeSnapshot).not.toHaveBeenCalled();
  });

  it('purges an API 404 before returning it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    expect(await fetchFollowSnapshot('offline-cup')).toEqual({ status: 'not_found' });
    expect(purgeSnapshot).toHaveBeenCalledExactlyOnceWith('offline-cup');
    expect(saveSnapshot).not.toHaveBeenCalled();
  });

  it.each(['503', '403', '201', 'network', 'invalid', 'json'])('leaves stored data alone on %s', async (failure) => {
    const fetch = vi.fn();
    if (failure === 'network') fetch.mockRejectedValue(new TypeError('offline'));
    else if (failure === 'invalid') fetch.mockResolvedValue(Response.json({ contractVersion: 2 }));
    else if (failure === 'json') fetch.mockResolvedValue(new Response('{'));
    else fetch.mockResolvedValue(new Response(null, { status: Number(failure) }));
    vi.stubGlobal('fetch', fetch);
    expect(await fetchFollowSnapshot('offline-cup')).toEqual({ status: 'unavailable' });
    expect(saveSnapshot).not.toHaveBeenCalled();
    expect(purgeSnapshot).not.toHaveBeenCalled();
  });

  it.each(['removal', 'invalidate', 'newer-refresh'])('purges an old 404 before the generation check after %s', async (change) => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => new Promise<Response>((done) => { resolve = done; })));
    const publish = vi.fn(), rename = vi.fn();
    const reader = createFollowReader({ publish, rename });
    const old = reader.refresh(['offline-cup']);
    if (change === 'invalidate') reader.invalidate();
    else await reader.refresh([]);
    publish.mockClear();
    resolve(new Response(null, { status: 404 }));
    await old;
    expect(purgeSnapshot).toHaveBeenCalledExactlyOnceWith('offline-cup');
    expect(publish).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
  });
});
