import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublicTournamentV1 } from './contract/v1';
import fixtures from './offline-fixtures.json';
import {
  clearAll, createOfflineSnapshotStore, getSnapshot, listSnapshots, saveSnapshot, purgeSnapshot,
  MAX_SNAPSHOTS, OFFLINE_DB_NAME, OFFLINE_DB_VERSION, SNAPSHOT_MAX_AGE_MS,
  SNAPSHOTS_STORE, TOMBSTONES_STORE,
  type SnapshotStorage, type SnapshotTransaction,
} from './offline-snapshots';

const NOW = new Date(fixtures.now);
const CODE = fixtures.normal.code;

function snapshot(code = CODE, readAt = fixtures.now): PublicTournamentV1 {
  return {
    ...fixtures.normal.snapshot, contractVersion: 1, timeZone: 'Asia/Taipei', readAt,
    tournament: { ...fixtures.normal.snapshot.tournament, code },
  };
}

/** 與 IDB 一樣複製資料、序列化交易，成功才提交，失敗則回滾。 */
class MemoryStorage implements SnapshotStorage {
  stores = {
    [SNAPSHOTS_STORE]: new Map<string, unknown>(),
    [TOMBSTONES_STORE]: new Map<string, unknown>(),
  };
  private pending: Promise<unknown> = Promise.resolve();

  run<T>(work: (transaction: SnapshotTransaction) => Promise<T>): Promise<T> {
    const result = this.pending.then(async () => {
      const stores = structuredClone(this.stores);
      const value = await work({
        get: async (store, code) => structuredClone(stores[store].get(code)),
        getAll: async (store) => structuredClone([...stores[store].values()]),
        put: async (store, record) => { stores[store].set(record.code, structuredClone(record)); },
        delete: async (store, code) => { stores[store].delete(code); },
        clear: async (store) => { stores[store].clear(); },
      });
      this.stores = stores;
      return value;
    });
    this.pending = result.catch(() => undefined);
    return result;
  }
}
function setup() {
  const storage = new MemoryStorage();
  return { storage, api: createOfflineSnapshotStore(storage) };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('S1 offline snapshots', () => {
  it('writes and reads the shared normal fixture, including readAt and savedAt', async () => {
    const { storage, api } = setup();
    await api.saveSnapshot(snapshot(), NOW);
    expect(storage.stores.snapshots.get(CODE)).toEqual(fixtures.normal);
    expect(await api.getSnapshot(CODE, NOW)).toEqual(fixtures.normal);
    expect(await api.listSnapshots(NOW)).toEqual([fixtures.normal]);
  });

  it('removes the entire rules field before writing without mutating the input', async () => {
    const { storage, api } = setup();
    const input: PublicTournamentV1 = { ...fixtures.withRules.snapshot, contractVersion: 1, timeZone: 'Asia/Taipei' };
    await api.saveSnapshot(input, NOW);
    const stored = storage.stores.snapshots.get(fixtures.withRules.code);
    expect(stored).toHaveProperty('snapshot.tournament.name', '規程測試盃');
    expect(stored).not.toHaveProperty('snapshot.rules');
    expect(JSON.stringify(stored)).not.toContain('fixture@example.com');
    expect(await api.getSnapshot(fixtures.withRules.code, NOW)).not.toHaveProperty('snapshot.rules');
    expect(input.rules).toEqual(fixtures.withRules.snapshot.rules);
  });

  it('also strips rules from an existing shared fixture on read and list', async () => {
    const { storage, api } = setup();
    storage.stores.snapshots.set(fixtures.withRules.code, fixtures.withRules);
    expect(await api.getSnapshot(fixtures.withRules.code, NOW)).not.toHaveProperty('snapshot.rules');
    expect((await api.listSnapshots(NOW))[0]).not.toHaveProperty('snapshot.rules');
  });

  it('uses lowercase keys for save, get and purge', async () => {
    const { storage, api } = setup();
    await api.saveSnapshot(snapshot(CODE.toUpperCase()), NOW);
    expect([...storage.stores.snapshots.keys()]).toEqual([CODE]);
    expect(await api.getSnapshot(CODE.toUpperCase(), NOW)).toHaveProperty('code', CODE);
    await api.purgeSnapshot(CODE.toUpperCase(), NOW);
    expect(storage.stores.snapshots.size).toBe(0);
    expect(storage.stores.tombstones.get(CODE)).toEqual({ code: CODE, purgedAt: fixtures.now });
  });

  it('deletes the shared eight-day-old fixture when getting it', async () => {
    const { storage, api } = setup();
    storage.stores.snapshots.set(fixtures.expired.code, fixtures.expired);
    expect(await api.getSnapshot(fixtures.expired.code, NOW)).toBeNull();
    expect(storage.stores.snapshots.has(fixtures.expired.code)).toBe(false);
  });

  it('lists only valid unexpired records and deletes expired records', async () => {
    const { storage, api } = setup();
    for (const record of [fixtures.normal, fixtures.expired, fixtures.malformed]) {
      storage.stores.snapshots.set(record.code, record);
    }
    expect(await api.listSnapshots(NOW)).toEqual([fixtures.normal]);
    expect(storage.stores.snapshots.has(fixtures.expired.code)).toBe(false);
  });

  it('keeps exactly seven days and expires one millisecond later, using savedAt', async () => {
    const { storage, api } = setup();
    await api.saveSnapshot(snapshot(CODE, '2026-01-01T00:00:00Z'), NOW);
    const boundary = new Date(NOW.getTime() + SNAPSHOT_MAX_AGE_MS);
    expect(await api.getSnapshot(CODE, boundary)).not.toBeNull();
    expect(await api.getSnapshot(CODE, new Date(boundary.getTime() + 1))).toBeNull();
    expect(storage.stores.snapshots.size).toBe(0);
    expect(storage.stores.tombstones.size).toBe(0);
  });

  it('caps at 30, evicts the oldest savedAt, and preserves a refreshed record', async () => {
    const { storage, api } = setup();
    for (let index = 0; index < MAX_SNAPSHOTS; index += 1) {
      await api.saveSnapshot(snapshot(`cup-${String(index).padStart(4, '0')}`), new Date(NOW.getTime() + index));
    }
    await api.saveSnapshot(snapshot('cup-0000'), new Date(NOW.getTime() + 100));
    expect(storage.stores.snapshots.size).toBe(MAX_SNAPSHOTS);
    await api.saveSnapshot(snapshot('one-more'), new Date(NOW.getTime() + 101));
    expect(storage.stores.snapshots.size).toBe(MAX_SNAPSHOTS);
    expect(storage.stores.snapshots.has('cup-0000')).toBe(true);
    expect(storage.stores.snapshots.has('cup-0001')).toBe(false);
    expect(storage.stores.snapshots.has('one-more')).toBe(true);
  });

  it('purges one record and blocks an older in-flight 200 using its tombstone', async () => {
    const { storage, api } = setup();
    await api.saveSnapshot(snapshot(), NOW);
    await api.saveSnapshot(snapshot('other-cup'), NOW);
    const purgedAt = new Date(NOW.getTime() + 5000);
    await api.purgeSnapshot(CODE, purgedAt);
    await api.saveSnapshot(snapshot(), new Date(purgedAt.getTime() + 1000));
    expect(await api.getSnapshot(CODE, purgedAt)).toBeNull();
    expect(await api.getSnapshot('other-cup', purgedAt)).not.toBeNull();
    expect(storage.stores.tombstones.get(CODE)).toEqual({ code: CODE, purgedAt: purgedAt.toISOString() });
    // 讀取時間等於墓碑即可寫入；墓碑保留到 clearAll。
    await api.saveSnapshot(snapshot(CODE, purgedAt.toISOString()), purgedAt, new Date(purgedAt.getTime() + 15_000));
    expect(await api.getSnapshot(CODE, purgedAt)).not.toBeNull();
    expect(storage.stores.tombstones.has(CODE)).toBe(true);
  });

  it('writes a tombstone even when no snapshot exists and never moves it backwards', async () => {
    const { storage, api } = setup();
    await api.purgeSnapshot(CODE, NOW);
    await api.purgeSnapshot(CODE, new Date(NOW.getTime() - 1000));
    await api.saveSnapshot(snapshot(CODE, new Date(NOW.getTime() - 500).toISOString()), NOW);
    expect(storage.stores.snapshots.size).toBe(0);
    expect(storage.stores.tombstones.get(CODE)).toEqual({ code: CODE, purgedAt: fixtures.now });
  });

  it('does not let older readAt overwrite a newer snapshot or extend savedAt', async () => {
    const { api } = setup();
    await api.saveSnapshot(snapshot(), NOW);
    const older = snapshot(CODE, new Date(NOW.getTime() - 1000).toISOString());
    older.tournament.name = '舊資料';
    await api.saveSnapshot(older, new Date(NOW.getTime() + 1000));
    expect(await api.getSnapshot(CODE, NOW)).toEqual(fixtures.normal);
    const newer = snapshot(CODE, new Date(NOW.getTime() + 1000).toISOString());
    await api.saveSnapshot(newer, NOW);
    expect(await api.getSnapshot(CODE, NOW)).toHaveProperty('readAt', newer.readAt);
  });

  it('compares instants rather than ISO strings with different offsets', async () => {
    const { api } = setup();
    await api.purgeSnapshot(CODE, NOW);
    await api.saveSnapshot(snapshot(CODE, '2026-10-14T11:59:59+08:00'), NOW, new Date(NOW.getTime() + 15_000));
    expect(await api.getSnapshot(CODE, NOW)).toBeNull();
    await api.saveSnapshot(snapshot(CODE, '2026-10-14T12:00:00+08:00'), NOW, new Date(NOW.getTime() + 15_000));
    await api.saveSnapshot(snapshot(CODE, '2026-10-14T03:59:59Z'), NOW, new Date(NOW.getTime() + 15_000));
    expect(await api.getSnapshot(CODE, NOW)).toHaveProperty('readAt', '2026-10-14T12:00:00+08:00');
  });

  it('blocks a cached 200 requested five seconds after purge when the phone is ten seconds slow', async () => {
    const { api } = setup();
    await api.purgeSnapshot(CODE, NOW);
    const requestedAt = new Date(NOW.getTime() + 5000);
    const response = snapshot(CODE, new Date(NOW.getTime() + 15_000).toISOString());
    await api.saveSnapshot(response, new Date(NOW.getTime() + 20_000), requestedAt);
    expect(await api.getSnapshot(CODE, NOW)).toBeNull();
  });

  it('blocks a request started before purge even when readAt and save time are later', async () => {
    const { api } = setup();
    const requestedAt = new Date(NOW.getTime() - 1000);
    await api.purgeSnapshot(CODE, NOW);
    await api.saveSnapshot(snapshot(CODE, new Date(NOW.getTime() + 10_000).toISOString()), new Date(NOW.getTime() + 30_000), requestedAt);
    expect(await api.getSnapshot(CODE, NOW)).toBeNull();
  });

  it.each([
    [14_999, false],
    [15_000, true],
    [15_001, true],
  ])('allows republished data at request offset %i ms only after the purge guard (%s)', async (offset, allowed) => {
    const { api } = setup();
    await api.purgeSnapshot(CODE, NOW);
    const requestedAt = new Date(NOW.getTime() + offset);
    await api.saveSnapshot(snapshot(), new Date(NOW.getTime() + 30_000), requestedAt);
    const record = await api.getSnapshot(CODE, NOW);
    if (allowed) expect(record).toHaveProperty('readAt', fixtures.now);
    else expect(record).toBeNull();
  });

  it('rejects an invalid requestedAt when a tombstone exists', async () => {
    const { api } = setup();
    await api.purgeSnapshot(CODE, NOW);
    await api.saveSnapshot(snapshot(), new Date(NOW.getTime() + 30_000), new Date(NaN));
    expect(await api.getSnapshot(CODE, NOW)).toBeNull();
  });

  it.each([undefined, new Date(NOW.getTime() - 1000), new Date(NaN)])('keeps saves without a tombstone unchanged with requestedAt %s', async (requestedAt) => {
    const { api } = setup();
    await api.saveSnapshot(snapshot(), NOW, requestedAt);
    expect(await api.getSnapshot(CODE, NOW)).toEqual(fixtures.normal);
  });

  it('defaults requestedAt to now when saving after the purge guard', async () => {
    const { api } = setup();
    await api.purgeSnapshot(CODE, NOW);
    const now = new Date(NOW.getTime() + 15_000);
    await api.saveSnapshot(snapshot(), now);
    expect(await api.getSnapshot(CODE, now)).toHaveProperty('savedAt', now.toISOString());
  });

  it('still rejects readAt before purge by instant after the request guard has elapsed', async () => {
    const { api } = setup();
    await api.purgeSnapshot(CODE, NOW);
    const requestedAt = new Date(NOW.getTime() + 15_000);
    await api.saveSnapshot(snapshot(CODE, '2026-10-14T11:59:59+08:00'), new Date(NOW.getTime() + 30_000), requestedAt);
    expect(await api.getSnapshot(CODE, NOW)).toBeNull();
  });

  it('serializes simultaneous writes and purge so an older response cannot resurrect data', async () => {
    const { api } = setup();
    const newer = snapshot(CODE, new Date(NOW.getTime() + 1000).toISOString());
    await Promise.all([api.saveSnapshot(newer, NOW), api.saveSnapshot(snapshot(), NOW)]);
    expect(await api.getSnapshot(CODE, NOW)).toHaveProperty('readAt', newer.readAt);
    const purgeTime = new Date(NOW.getTime() + 5000);
    await Promise.all([api.purgeSnapshot(CODE, purgeTime), api.saveSnapshot(newer, NOW)]);
    expect(await api.getSnapshot(CODE, NOW)).toBeNull();
  });

  it('clearAll removes both stores and permits a new save', async () => {
    const { storage, api } = setup();
    await api.saveSnapshot(snapshot('other-cup'), NOW);
    await api.purgeSnapshot(CODE, NOW);
    await api.clearAll();
    expect(storage.stores.snapshots.size).toBe(0);
    expect(storage.stores.tombstones.size).toBe(0);
    await api.saveSnapshot(snapshot(CODE, '2026-10-13T04:00:00Z'), NOW);
    expect(await api.getSnapshot(CODE, NOW)).not.toBeNull();
  });

  it.each([
    ['shared malformed fixture', fixtures.malformed],
    ['null', null],
    ['wrong version', { ...fixtures.normal, snapshot: { ...snapshot(), contractVersion: 2 } }],
    ['invalid readAt', { ...fixtures.normal, readAt: 'invalid' }],
    ['invalid savedAt', { ...fixtures.normal, savedAt: 'invalid' }],
    ['mismatched readAt', { ...fixtures.normal, readAt: '2026-10-13T04:00:00Z' }],
    ['mismatched code', { ...fixtures.normal, code: 'another-cup' }],
    ['uppercase stored key', { ...fixtures.normal, code: CODE.toUpperCase() }],
    ['missing schedule', { ...fixtures.normal, snapshot: { ...snapshot(), schedule: null } }],
    ['non-array teams', { ...fixtures.normal, snapshot: { ...snapshot(), teams: {} } }],
    ['null match', { ...fixtures.normal, snapshot: { ...snapshot(), matches: [null] } }],
    ['invalid nested results', { ...fixtures.normal, snapshot: { ...snapshot(), results: { ...snapshot().results, standings: [{ rows: 'bad', tiebreakers: [] }] } } }],
  ])('treats %s as absent on get and list', async (_name, raw) => {
    const { storage, api } = setup();
    storage.stores.snapshots.set(CODE, raw);
    expect(await api.getSnapshot(CODE, NOW)).toBeNull();
    expect(await api.listSnapshots(NOW)).toEqual([]);
  });

  it('rejects malformed writes and invalid codes quietly', async () => {
    const { storage, api } = setup();
    await api.saveSnapshot(fixtures.malformed.snapshot as unknown as PublicTournamentV1, NOW);
    await api.saveSnapshot(snapshot('../../private'), NOW);
    expect(await api.getSnapshot('../../private', NOW)).toBeNull();
    await api.purgeSnapshot('../../private', NOW);
    expect(storage.stores.snapshots.size).toBe(0);
    expect(storage.stores.tombstones.size).toBe(0);
  });

  it('returns empty without throwing when IndexedDB is absent', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await expect(saveSnapshot(snapshot(), NOW)).resolves.toBeUndefined();
    await expect(getSnapshot(CODE, NOW)).resolves.toBeNull();
    await expect(listSnapshots(NOW)).resolves.toEqual([]);
    await expect(purgeSnapshot(CODE, NOW)).resolves.toBeUndefined();
    await expect(clearAll()).resolves.toBeUndefined();
  });

  it.each(['sync', 'async'])('returns empty when opening IndexedDB fails (%s)', async (failure) => {
    const open = vi.fn(() => {
      if (failure === 'sync') throw new Error('SecurityError');
      const request = { onerror: null as (() => void) | null, error: new Error('Open failed') };
      queueMicrotask(() => request.onerror?.());
      return request;
    });
    vi.stubGlobal('indexedDB', { open });
    await expect(saveSnapshot(snapshot(), NOW)).resolves.toBeUndefined();
    await expect(getSnapshot(CODE, NOW)).resolves.toBeNull();
    await expect(listSnapshots(NOW)).resolves.toEqual([]);
    await expect(purgeSnapshot(CODE, NOW)).resolves.toBeUndefined();
    await expect(clearAll()).resolves.toBeUndefined();
    expect(open).toHaveBeenCalledWith(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
  });

  it('creates exactly the two contracted stores during upgrade', async () => {
    const createObjectStore = vi.fn();
    vi.stubGlobal('indexedDB', { open: () => {
      const request = {
        result: { createObjectStore }, error: new Error('Stop after upgrade'),
        onupgradeneeded: null as (() => void) | null, onerror: null as (() => void) | null,
      };
      queueMicrotask(() => { request.onupgradeneeded?.(); request.onerror?.(); });
      return request;
    } });
    await saveSnapshot(snapshot(), NOW);
    expect(createObjectStore.mock.calls).toEqual([
      [SNAPSHOTS_STORE, { keyPath: 'code' }], [TOMBSTONES_STORE, { keyPath: 'code' }],
    ]);
    expect(OFFLINE_DB_NAME).toBe('viewer-offline');
    expect(OFFLINE_DB_VERSION).toBe(1);
    expect(SNAPSHOT_MAX_AGE_MS).toBe(604800000);
    expect(MAX_SNAPSHOTS).toBe(30);
  });

  it('handles blocked opens quietly and closes any late successful connection', async () => {
    const close = vi.fn();
    const request = {
      result: { close }, onblocked: null as (() => void) | null, onsuccess: null as (() => void) | null,
    };
    vi.stubGlobal('indexedDB', { open: () => {
      queueMicrotask(() => request.onblocked?.());
      return request;
    } });
    expect(await getSnapshot(CODE, NOW)).toBeNull();
    request.onsuccess?.();
    expect(close).toHaveBeenCalledOnce();
  });

  it('closes a database with missing stores and returns empty', async () => {
    const close = vi.fn();
    vi.stubGlobal('indexedDB', { open: () => {
      const request = {
        result: { close, transaction: () => { throw new Error('NotFoundError'); } },
        onsuccess: null as (() => void) | null,
      };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    } });
    expect(await listSnapshots(NOW)).toEqual([]);
    expect(close).toHaveBeenCalledOnce();
  });

  it('returns empty on storage transaction failure for every API', async () => {
    const api = createOfflineSnapshotStore({ run: async () => { throw new Error('QuotaExceededError'); } });
    await expect(api.saveSnapshot(snapshot(), NOW)).resolves.toBeUndefined();
    await expect(api.getSnapshot(CODE, NOW)).resolves.toBeNull();
    await expect(api.listSnapshots(NOW)).resolves.toEqual([]);
    await expect(api.purgeSnapshot(CODE, NOW)).resolves.toBeUndefined();
    await expect(api.clearAll()).resolves.toBeUndefined();
  });

  it('uses the current time by default', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW);
      const { api } = setup();
      await api.saveSnapshot(snapshot());
      expect(await api.getSnapshot(CODE)).toEqual(fixtures.normal);
      expect(await api.listSnapshots()).toEqual([fixtures.normal]);
      await api.purgeSnapshot(CODE);
      expect(await api.getSnapshot(CODE)).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});

describe('announcement offline snapshot persistence', () => {
  it('stores and reads announcements while stripping rules', async () => {
    const { storage, api } = setup();
    const input = snapshot();
    expect(input.announcements).toHaveLength(1);
    await api.saveSnapshot(input, NOW);
    expect(storage.stores.snapshots.get(CODE)).toHaveProperty('snapshot.announcements', input.announcements);
    expect(await api.getSnapshot(CODE, NOW)).toHaveProperty('snapshot.announcements', input.announcements);
  });
  it('reads old snapshots without announcements', async () => {
    const { api } = setup();
    const input = snapshot(); delete input.announcements;
    await api.saveSnapshot(input, NOW);
    expect(await api.getSnapshot(CODE, NOW)).not.toHaveProperty('snapshot.announcements');
    expect(await api.getSnapshot(CODE, NOW)).not.toBeNull();
  });
});
