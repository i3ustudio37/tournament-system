import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixtures from './offline-fixtures.json';
import type { OfflineSnapshot } from './offline-snapshots';

vi.mock('./offline-snapshots', () => ({
  MAX_SNAPSHOTS: 30, listSnapshots: vi.fn(), saveSnapshot: vi.fn(), purgeSnapshot: vi.fn(),
}));
import { listSnapshots, purgeSnapshot, saveSnapshot } from './offline-snapshots';
import { REVALIDATED_AT_KEY, REVALIDATE_INTERVAL_MS, revalidateOfflineSnapshots } from './offline-revalidation';

const now = Date.parse(fixtures.now);
const snapshots = [fixtures.normal, fixtures.withRules].map<OfflineSnapshot>((record) => ({
  ...record,
  snapshot: { ...record.snapshot, contractVersion: 1, timeZone: 'Asia/Taipei' },
}));
let storage: Map<string, string>;
beforeEach(() => {
  vi.clearAllMocks();
  storage = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal('navigator', { onLine: true });
  vi.mocked(listSnapshots).mockResolvedValue(snapshots);
});
afterEach(() => vi.unstubAllGlobals());

describe('S2 home hourly snapshot revalidation', () => {
  it('revalidates saved, unfollowed codes sequentially and saves 200 / purges 404', async () => {
    let resolve!: (response: Response) => void;
    const fetch = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetch);
    const run = revalidateOfflineSnapshots(now);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(storage.get(REVALIDATED_AT_KEY)).toBe(String(now));
    resolve(Response.json(fixtures.normal.snapshot));
    await run;
    expect(fetch.mock.calls).toEqual([
      ['/api/public/v1/tournaments/offline-cup', { credentials: 'omit', cache: 'no-store' }],
      ['/api/public/v1/tournaments/rules-cup', { credentials: 'omit', cache: 'no-store' }],
    ]);
    expect(saveSnapshot).toHaveBeenCalledExactlyOnceWith(fixtures.normal.snapshot, undefined, expect.any(Date));
    expect(purgeSnapshot).toHaveBeenCalledExactlyOnceWith('rules-cup');
  });

  it('throttles repeated and simultaneous mounts, allowing another round at exactly one hour', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
    await Promise.all([revalidateOfflineSnapshots(now), revalidateOfflineSnapshots(now)]);
    await revalidateOfflineSnapshots(now + REVALIDATE_INTERVAL_MS - 1);
    expect(listSnapshots).toHaveBeenCalledTimes(1);
    await revalidateOfflineSnapshots(now + REVALIDATE_INTERVAL_MS);
    expect(listSnapshots).toHaveBeenCalledTimes(2);
    expect(saveSnapshot).not.toHaveBeenCalled();
    expect(purgeSnapshot).not.toHaveBeenCalled();
  });

  it('uses the persisted timestamp across page loads', async () => {
    storage.set(REVALIDATED_AT_KEY, String(now));
    await revalidateOfflineSnapshots(now + 1);
    expect(listSnapshots).not.toHaveBeenCalled();
  });

  it('reads at most 30 codes and continues after a failed request', async () => {
    vi.mocked(listSnapshots).mockResolvedValue(Array.from({ length: 31 }, (_, index) => ({ ...snapshots[0], code: `cup-${index.toString().padStart(3, '0')}` })));
    const fetch = vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    await revalidateOfflineSnapshots(now);
    expect(fetch).toHaveBeenCalledTimes(30);
    expect(fetch.mock.lastCall?.[0]).toBe('/api/public/v1/tournaments/cup-029');
    expect(saveSnapshot).not.toHaveBeenCalled();
    expect(purgeSnapshot).not.toHaveBeenCalled();
  });

  it('does not consume the interval while offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    await revalidateOfflineSnapshots(now);
    expect(storage.has(REVALIDATED_AT_KEY)).toBe(false);
    expect(listSnapshots).not.toHaveBeenCalled();
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
    await revalidateOfflineSnapshots(now);
    expect(listSnapshots).toHaveBeenCalledTimes(1);
  });

  it('quietly skips when localStorage is blocked', async () => {
    vi.stubGlobal('localStorage', { getItem() { throw new Error('blocked'); } });
    await expect(revalidateOfflineSnapshots(now)).resolves.toBeUndefined();
    expect(listSnapshots).not.toHaveBeenCalled();
  });

  it('repairs an invalid persisted timestamp', async () => {
    storage.set(REVALIDATED_AT_KEY, 'invalid');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
    await revalidateOfflineSnapshots(now);
    expect(listSnapshots).toHaveBeenCalledTimes(1);
    expect(storage.get(REVALIDATED_AT_KEY)).toBe(String(now));
  });
});
