import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fixtures from './offline-fixtures.json';
import boardFixture from './contract/__snapshots__/v1-fixture.json';
import { decodeFollows as decodeOnlineFollows, type FollowState } from './follows';
import { buildFollowSummary } from './follow-summary';
import {
  createOfflineSnapshotStore, getSnapshot, saveSnapshot,
  type OfflineSnapshot, type SnapshotStorage, type SnapshotTransaction,
} from './offline-snapshots';
import type { PublicTournamentV1 } from './contract/v1';

// 在 node 測試專案中建立真正的 jsdom，避免影響其他純函式測試環境。
const { JSDOM } = createRequire(import.meta.url)('jsdom');
const source = readFileSync(fileURLToPath(new URL('../../../public/offline.js', import.meta.url)), 'utf8');
const html = readFileSync(fileURLToPath(new URL('../../../public/offline.html', import.meta.url)), 'utf8');
const NOW = new Date(fixtures.now);
type Reader = {
  get(code: string, now?: Date): Promise<OfflineSnapshot | null>;
  list(now?: Date): Promise<OfflineSnapshot[]>;
  clear(): Promise<boolean>;
};
type OfflineApi = {
  DB_NAME: string; DB_VERSION: number; SNAPSHOTS: string; TOMBSTONES: string; MAX_AGE: number; MAX_TOURNAMENTS: number;
  openDatabase(factory?: unknown): Promise<IDBDatabase | null>;
  indexedStorage(factory?: unknown): SnapshotStorage & { clear(): Promise<boolean> };
  createReader(storage?: SnapshotStorage): Reader;
  decodeRecord(record: unknown): OfflineSnapshot | null;
  decodeFollows(text: string | null): FollowState;
  route(pathname: string, search: string): { home: boolean; code: string | null; view: string };
  publicHref(code: unknown, view?: unknown): string | null;
  formatClock(iso: string, now: Date, alwaysDate?: boolean): string;
  focusMatches(snapshot: PublicTournamentV1, ids: string[]): PublicTournamentV1['matches'];
  nowMatches(snapshot: PublicTournamentV1): { now: PublicTournamentV1['matches']; next: PublicTournamentV1['matches'] };
  renderApp(env: Window, reader: Reader, now: Date): Promise<void>;
  connectOnline(env: {
    document?: Document;
    indexedDB?: unknown;
    fetch: typeof fetch; location: { href: string; reload(): void }; navigator: { onLine: boolean };
    setTimeout: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>; clearTimeout: typeof clearTimeout;
    addEventListener: (type: string, listener: () => void | Promise<void>) => void;
  }): () => Promise<void>;
};
const context: { __offlineTest?: OfflineApi; URL: typeof URL; URLSearchParams: typeof URLSearchParams } = { URL, URLSearchParams };
runInNewContext(source, context);
const offline = context.__offlineTest!;

class MemoryStorage implements SnapshotStorage {
  stores = { snapshots: new Map<string, unknown>(), tombstones: new Map<string, unknown>() };
  async run<T>(work: (tx: SnapshotTransaction) => Promise<T>): Promise<T> {
    return work({
      get: async (store, code) => structuredClone(this.stores[store].get(code)),
      getAll: async (store) => structuredClone([...this.stores[store].values()]),
      put: async (store, record) => { this.stores[store].set(record.code, structuredClone(record)); },
      delete: async (store, code) => { this.stores[store].delete(code); },
      clear: async (store) => { this.stores[store].clear(); },
    });
  }
}

/** 模擬 IDB request／升級 abort／交易完成；同一替身交給 S3 與真正的 S1 adapter。 */
class MemoryIdb {
  exists = false;
  version = 1;
  stores = new Map<string, Map<string, unknown>>();
  aborts = 0;
  close = vi.fn();
  open = vi.fn((name: string, version?: number) => {
    if (name !== 'viewer-offline') throw new Error('Unexpected database');
    this.version = version ?? this.version;
    const request = { result: this.database(), error: new Error('AbortError'),
      transaction: { abort: () => { this.aborts += 1; aborted = true; } },
      onupgradeneeded: null as (() => void) | null, onsuccess: null as (() => void) | null,
      onerror: null as (() => void) | null, onblocked: null as (() => void) | null };
    let aborted = false;
    queueMicrotask(() => {
      if (!this.exists) request.onupgradeneeded?.();
      if (aborted) { request.onerror?.(); return; }
      this.exists = true; request.onsuccess?.();
    });
    return request;
  });
  deleteDatabase = vi.fn(() => {
    const request = { onsuccess: null as (() => void) | null, onerror: null as (() => void) | null, onblocked: null as (() => void) | null };
    queueMicrotask(() => { this.exists = false; this.stores.clear(); request.onsuccess?.(); });
    return request;
  });
  database() {
    return { version: this.version, close: this.close, objectStoreNames: { contains: (name: string) => this.stores.has(name) },
      createObjectStore: (name: string) => { this.stores.set(name, new Map()); },
      transaction: (names: string[]) => {
        if (names.some((name) => !this.stores.has(name))) throw new Error('NotFoundError');
        const stores = structuredClone(this.stores);
        let timer: ReturnType<typeof setTimeout>;
        const tx = { oncomplete: null as (() => void) | null, onerror: null as (() => void) | null,
          onabort: null as (() => void) | null, error: null,
          abort: () => { clearTimeout(timer); tx.onabort?.(); },
          objectStore: (name: string) => {
            const store = stores.get(name)!;
            const result = (work: () => unknown) => {
              const request = { result: undefined as unknown, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null, error: null };
              clearTimeout(timer);
              queueMicrotask(() => { request.result = structuredClone(work()); request.onsuccess?.(); });
              timer = setTimeout(() => { this.stores = stores; tx.oncomplete?.(); }, 0);
              return request;
            };
            return { get: (code: string) => result(() => store.get(code)), getAll: () => result(() => [...store.values()]),
              put: (record: OfflineSnapshot) => result(() => { store.set(record.code, structuredClone(record)); }),
              delete: (code: string) => result(() => { store.delete(code); }), clear: () => result(() => { store.clear(); }) };
          } };
        return tx;
      } };
  }
}

const windows: { close(): void }[] = [];
afterEach(() => { vi.unstubAllGlobals(); windows.splice(0).forEach((window) => window.close()); });
function browser(path: string) {
  const dom = new JSDOM(html, { url: `https://viewer.example${path}`, runScripts: 'outside-only' });
  windows.push(dom.window);
  return dom.window as Window;
}
function record(snapshot: PublicTournamentV1): OfflineSnapshot {
  return { code: snapshot.tournament.code, snapshot, readAt: snapshot.readAt, savedAt: fixtures.now };
}
function setup(raw: unknown = fixtures.normal) {
  const storage = new MemoryStorage();
  const code = (raw as { code: string }).code;
  storage.stores.snapshots.set(code, structuredClone(raw));
  return { storage, reader: offline.createReader(storage) };
}
function fullSnapshot(): PublicTournamentV1 {
  // 契約 fixture 的 t-a 等短 id 換成追蹤格式要求的 UUID，同步替換所有引用。
  const ids = new Map(boardFixture.teams.map((team, index) => [team.id, `11111111-1111-1111-1111-${String(index).padStart(12, '0')}`]));
  return JSON.parse(JSON.stringify(boardFixture, (_key, value) => typeof value === 'string' && ids.has(value) ? ids.get(value) : value));
}

describe('S3 IndexedDB contract', () => {
  it('aborts a missing database without creating it, then S1 can create, write and read it', async () => {
    const idb = new MemoryIdb();
    expect(await offline.openDatabase(idb)).toBeNull();
    expect(idb.aborts).toBe(1);
    expect(idb.exists).toBe(false);
    expect(idb.stores.size).toBe(0);
    expect(idb.open.mock.calls).toEqual([['viewer-offline']]);
    vi.stubGlobal('indexedDB', idb);
    const snapshot = fixtures.normal.snapshot as PublicTournamentV1;
    await saveSnapshot(snapshot, NOW);
    expect(idb.exists).toBe(true);
    expect([...idb.stores.keys()]).toEqual(['snapshots', 'tombstones']);
    expect(await getSnapshot(fixtures.normal.code, NOW)).toEqual(fixtures.normal);
    expect(await offline.createReader(offline.indexedStorage(idb)).get(fixtures.normal.code.toUpperCase(), NOW)).toEqual(fixtures.normal);
    expect(idb.open).toHaveBeenCalledWith('viewer-offline', 1);
  });
  it.each(['snapshots', 'tombstones'])('closes and treats a database missing %s as absent', async (missing) => {
    const idb = new MemoryIdb(); idb.exists = true;
    idb.stores.set(missing === 'snapshots' ? 'tombstones' : 'snapshots', new Map());
    expect(await offline.openDatabase(idb)).toBeNull();
    expect(idb.close).toHaveBeenCalledOnce();
  });
  it('does not read an unsupported version', async () => {
    const idb = new MemoryIdb(); idb.exists = true; idb.version = 2;
    idb.stores.set('snapshots', new Map()); idb.stores.set('tombstones', new Map());
    expect(await offline.openDatabase(idb)).toBeNull();
  });
  it('deletes the database, including both stores, even when no database existed', async () => {
    const idb = new MemoryIdb();
    expect(await offline.createReader(offline.indexedStorage(idb)).clear()).toBe(true);
    expect(idb.deleteDatabase).toHaveBeenCalledWith('viewer-offline');
    expect(idb.open).not.toHaveBeenCalled();
    idb.exists = true; idb.stores.set('snapshots', new Map()); idb.stores.set('tombstones', new Map());
    expect(await offline.createReader(offline.indexedStorage(idb)).clear()).toBe(true);
    expect(idb.stores.size).toBe(0);
  });
  it('uses the same disk constants and limits as S1', () => {
    expect([offline.DB_NAME, offline.DB_VERSION, offline.SNAPSHOTS, offline.TOMBSTONES, offline.MAX_AGE, offline.MAX_TOURNAMENTS])
      .toEqual(['viewer-offline', 1, 'snapshots', 'tombstones', 604800000, 30]);
  });
  it('returns absent on missing, throwing or blocked IndexedDB and closes a late connection', async () => {
    expect(await offline.openDatabase()).toBeNull();
    expect(await offline.openDatabase({ open: () => { throw new Error('SecurityError'); } })).toBeNull();
    const close = vi.fn();
    const request = { onblocked: null as (() => void) | null, onsuccess: null as (() => void) | null, result: { close } };
    const promise = offline.openDatabase({ open: () => request });
    request.onblocked?.(); expect(await promise).toBeNull(); request.onsuccess?.(); expect(close).toHaveBeenCalledOnce();
  });
});

describe('S3 snapshot parity and expiration', () => {
  it.each(['normal', 'withRules', 'malformed', 'expired'] as const)('agrees with S1 for shared fixture %s', async (key) => {
    const raw = fixtures[key];
    const { reader, storage } = setup(raw);
    const onlineStorage = new MemoryStorage(); onlineStorage.stores.snapshots.set(raw.code, structuredClone(raw));
    const s1 = createOfflineSnapshotStore(onlineStorage);
    expect(await reader.get(raw.code.toUpperCase(), NOW)).toEqual(await s1.getSnapshot(raw.code.toUpperCase(), NOW));
    expect(await reader.list(NOW)).toEqual(await s1.listSnapshots(NOW));
    expect([...storage.stores.snapshots.keys()]).toEqual([...onlineStorage.stores.snapshots.keys()]);
  });
  it('never displays an eight-day-old snapshot and deletes it', async () => {
    const { reader, storage } = setup(fixtures.expired);
    const window = browser(`/p/${fixtures.expired.code}`);
    await offline.renderApp(window, reader, NOW);
    expect(window.document.body.textContent).toContain('這場賽事還沒有離線資料，連上網路後再看');
    expect(window.document.body.textContent).not.toContain(fixtures.expired.snapshot.tournament.name);
    expect(storage.stores.snapshots.size).toBe(0);
  });
  it('keeps the seven-day boundary and deletes one millisecond later, using savedAt', async () => {
    const { reader, storage } = setup();
    const boundary = new Date(NOW.getTime() + offline.MAX_AGE);
    expect(await reader.get(fixtures.normal.code, boundary)).not.toBeNull();
    expect(await reader.get(fixtures.normal.code, new Date(boundary.getTime() + 1))).toBeNull();
    expect(storage.stores.snapshots.size).toBe(0);
  });
  it.each([
    { ...fixtures.normal, code: fixtures.normal.code.toUpperCase() },
    { ...fixtures.normal, readAt: 'bad' }, { ...fixtures.normal, savedAt: 'bad' },
    { ...fixtures.normal, snapshot: { ...fixtures.normal.snapshot, contractVersion: 2 } },
    { ...fixtures.normal, snapshot: { ...fixtures.normal.snapshot, matches: [null] } },
    { ...fixtures.normal, snapshot: { ...fixtures.normal.snapshot, summary: [{ stages: [{ items: null }], tiebreakers: [] }] } },
  ])('agrees with S1 on malformed record %#', async (raw) => {
    const { reader, storage } = setup(raw);
    expect(await reader.get(raw.code, NOW)).toBeNull();
    expect(await reader.list(NOW)).toEqual(await createOfflineSnapshotStore(storage).listSnapshots(NOW));
  });
  it('handles failed transactions quietly without claiming a successful clear', async () => {
    const reader = offline.createReader({ run: async () => { throw new Error('Failed'); } });
    expect(await reader.get(fixtures.normal.code, NOW)).toBeNull(); expect(await reader.list(NOW)).toEqual([]);
    expect(await reader.clear()).toBe(false);
  });
});

describe('S3 safe static shell in jsdom', () => {
  it('loads a deferred standalone script and never writes markup', () => {
    const window = browser('/');
    expect(window.document.querySelector('script')?.getAttribute('src')).toBe('/offline.js');
    expect(window.document.querySelector('script')?.hasAttribute('defer')).toBe(true);
    expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    expect(html).toContain('prefers-color-scheme: dark');
  });
  it.each(['', '?view=bracket', '?view=results', '?view=__proto__', '?view=javascript:alert(1)'])('defaults %s to now', (search) => {
    expect(offline.route('/p/OFFLINE-CUP', search)).toEqual({ home: false, code: 'offline-cup', view: 'now' });
  });
  it.each(['now', 'schedule', 'standings', 'info'])('selects the allowed view %s', (view) => {
    expect(offline.route('/p/offline-cup', `?view=${view}`).view).toBe(view);
  });
  it.each(['../private', 'javascript:alert(1)', 'abc', 'bad/code', 'foo%2fbar', null])('never constructs a public URL for %s', (code) => {
    expect(offline.publicHref(code)).toBeNull();
  });
  it('does not query storage or render tournament URLs for an invalid path', async () => {
    const window = browser('/p/bad%2Fcode'); const { reader } = setup(); const get = vi.spyOn(reader, 'get');
    await offline.renderApp(window, reader, NOW);
    expect(get).not.toHaveBeenCalled();
    expect([...window.document.querySelectorAll('a')].map((node) => node.getAttribute('href'))).toEqual(['/']);
  });
  it('shows injected markup as text and never exposes rules contacts or URLs', async () => {
    const raw = structuredClone(fixtures.withRules); raw.snapshot.tournament.name = '<img src=x onerror=alert(1)>';
    const { reader } = setup(raw); const window = browser(`/p/${raw.code}?view=info`);
    await offline.renderApp(window, reader, NOW);
    expect(window.document.querySelector('h1')?.textContent).toBe(raw.snapshot.tournament.name);
    expect(window.document.querySelector('img')).toBeNull();
    expect(window.document.body.textContent).not.toMatch(/fixture@example\.com|虛構聯絡人|0000000000|example\.com\/register/);
    expect([...window.document.querySelectorAll('a')].every((node) => node.getAttribute('href')?.startsWith('/'))).toBe(true);
  });
  it('uses compact numbered sources when opening a saved schedule', async () => {
    const raw = structuredClone(fixtures.withRules);
    Object.assign(raw.snapshot, { matches: [{
      ...boardFixture.matches[0], teamAId: null, teamBId: null, slotALabel: '場次 67 勝隊', slotBLabel: '#67敗隊',
    }] });
    const { reader } = setup(raw);
    const window = browser(`/p/${raw.code}?view=schedule`);
    await offline.renderApp(window, reader, NOW);
    expect(window.document.body.textContent).toContain('#67勝隊 對 #67敗隊');
  });
  it('displays readAt in Taipei, with a date only on different days', () => {
    expect(offline.formatClock('2026-10-13T16:05:00Z', new Date('2026-10-14T15:59:00Z'))).toBe('00:05');
    expect(offline.formatClock('2026-10-13T15:05:00Z', NOW)).toBe('10/13 23:05');
    expect(offline.formatClock('2025-10-14T04:00:00Z', NOW)).toBe('10/14 12:00');
  });
  it('decodes follows exactly like follows.ts, including limits, duplicate UUIDs and malformed entries', () => {
    const id = '11111111-1111-1111-1111-111111111111';
    const cases = [null, 'bad', 'null', '{}', JSON.stringify({ schemaVersion: 2, tournaments: [] }),
      JSON.stringify({ schemaVersion: 1, legacyMigrated: true, tournaments: [null, { code: 'OFFLINE-CUP' },
        { code: 'offline-cup', name: '字'.repeat(250), teamIds: [id, id, 'bad'], addedAt: 123 }, { code: 'offline-cup' },
        ...Array.from({ length: 35 }, (_, i) => ({ code: `cup-${String(i).padStart(3, '0')}`, teamIds: Array.from({ length: 25 }, (_, n) => `11111111-1111-1111-1111-${String(n).padStart(12, '0')}`) }))] })];
    for (const text of cases) expect(offline.decodeFollows(text)).toEqual(decodeOnlineFollows(text));
  });
  it('matches the online focus priority and deduplicates matches shared by followed teams', () => {
    const snapshot = fullSnapshot(); const ids = snapshot.teams.map((team) => team.id);
    expect(offline.focusMatches(snapshot, ids).map((match) => match.id)).toEqual(buildFollowSummary(snapshot, ids).matches.map((match) => match.id));
  });
  it('renders multiple followed tournaments, focus matches, idle and stale teams, but not unfollowed tournaments', async () => {
    const snapshot = fullSnapshot();
    snapshot.teams.push({ ...snapshot.teams[0], id: '88888888-8888-8888-8888-888888888888', name: '尚無賽程隊' });
    const { reader, storage } = setup(record(snapshot));
    storage.stores.snapshots.set(fixtures.normal.code, fixtures.normal);
    storage.stores.snapshots.set(fixtures.withRules.code, fixtures.withRules);
    const window = browser('/');
    const stale = '99999999-9999-9999-9999-999999999999';
    window.localStorage.setItem('public-follows.v1', JSON.stringify({ schemaVersion: 1, tournaments: [
      { code: snapshot.tournament.code, teamIds: [...snapshot.teams.map((team) => team.id), stale] },
      { code: fixtures.normal.code, teamIds: [] }, { code: 'missing-cup', name: '尚未看過盃', teamIds: [] },
    ] }));
    await offline.renderApp(window, reader, NOW);
    const text = window.document.getElementById('offline-content')!.textContent!;
    expect(text).toContain('我的賽況'); expect(text).toContain(snapshot.tournament.name);
    expect(text).toContain(fixtures.normal.snapshot.tournament.name); expect(text).toContain('尚未看過盃');
    expect(text).not.toContain(fixtures.withRules.snapshot.tournament.name);
    expect(text).toContain('部分追蹤隊伍已不在名單'); expect(text).toContain('尚未追蹤隊伍');
    expect(text).toContain('尚無賽程隊：尚無賽程');
    for (const row of buildFollowSummary(snapshot, snapshot.teams.map((team) => team.id)).matches) expect(text).toContain(row.teamA);
    expect(window.document.getElementById('offline-status')!.textContent).toContain(offline.formatClock(snapshot.readAt, NOW));
  });
  it.each(['now', 'schedule', 'standings', 'info'])('renders real contract data in the %s view', async (view) => {
    const snapshot = fullSnapshot(); const { reader } = setup(record(snapshot));
    const window = browser(`/p/${snapshot.tournament.code}?view=${view}`);
    await offline.renderApp(window, reader, NOW);
    expect(window.document.querySelector('h1')?.textContent).toBe(snapshot.tournament.name);
    expect(window.document.querySelector('nav a[aria-current="page"]')?.getAttribute('href')).toBe(offline.publicHref(snapshot.tournament.code, view));
    expect(window.document.querySelectorAll('nav a')).toHaveLength(4);
    if (view === 'schedule') expect(window.document.querySelectorAll('article')).toHaveLength(snapshot.matches.length);
    if (view === 'standings') expect(window.document.querySelectorAll('table').length).toBeGreaterThan(0);
    if (view === 'info') expect(window.document.body.textContent).toContain(snapshot.tournament.venue);
    expect(window.document.getElementById('offline-status')?.textContent).toBe(`離線，資料更新於 ${offline.formatClock(snapshot.readAt, NOW)}`);
  });
  it('selects only the first ready pending time slot, excluding reserved, bye, voided and unknown opponents', () => {
    const snapshot = fullSnapshot(); const template = snapshot.matches[0];
    const pending = { ...template, teamAId: snapshot.teams[0].id, teamBId: snapshot.teams[1].id,
      status: 'pending' as const, scheduledAt: fixtures.now, courtNo: 1, bye: false, voided: false, reserved: false };
    snapshot.matches = [pending, { ...pending, id: 'second-court', courtNo: 2 },
      { ...pending, id: 'later', scheduledAt: '2026-10-14T05:00:00Z' }, { ...pending, id: 'reserved', reserved: true },
      { ...pending, id: 'bye', bye: true }, { ...pending, id: 'voided', voided: true }, { ...pending, id: 'tbd', teamBId: null }];
    expect(offline.nowMatches(snapshot).next.map((match) => match.id)).toEqual([pending.id, 'second-court']);
  });
  it('switches tabs locally and updates the current pathname/query without fetching', async () => {
    const { reader } = setup(); const window = browser('/p/OFFLINE-CUP?view=bad');
    await offline.renderApp(window, reader, NOW);
    (window.document.querySelector('nav a[href$="view=schedule"]') as HTMLAnchorElement).click();
    expect(window.location.pathname).toBe('/p/offline-cup'); expect(window.location.search).toBe('?view=schedule');
    expect(window.document.querySelector('nav a[aria-current="page"]')?.textContent).toBe('賽程');
  });
  it('clears both stores and replaces the displayed tournament with a cleared message', async () => {
    const { reader, storage } = setup(); storage.stores.tombstones.set('deleted-cup', { code: 'deleted-cup' });
    const window = browser('/p/offline-cup'); await offline.renderApp(window, reader, NOW);
    (window.document.getElementById('offline-clear') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(window.document.getElementById('offline-content')?.textContent).toContain('已清除離線資料'));
    expect(storage.stores.snapshots.size).toBe(0); expect(storage.stores.tombstones.size).toBe(0);
    expect(window.document.getElementById('offline-content')?.textContent).not.toContain(fixtures.normal.snapshot.tournament.name);
  });
  it('auto-starts from the actual static HTML with no IndexedDB and handles the online event', async () => {
    const dom = new JSDOM(html, { url: 'https://viewer.example/p/offline-cup', runScripts: 'outside-only' });
    windows.push(dom.window); const fetch = vi.fn().mockRejectedValue(new Error('Offline'));
    dom.window.fetch = fetch; dom.window.eval(source);
    await vi.waitFor(() => expect(dom.window.document.getElementById('offline-content').textContent).toContain('還沒有離線資料'));
    dom.window.dispatchEvent(new dom.window.Event('online'));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith(dom.window.location.href, { method: 'HEAD', cache: 'no-store' }));
  });
});

describe('S3 online reachability', () => {
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });
  function network(fetcher: typeof fetch, initiallyOnline = false, document?: Document) {
    vi.useFakeTimers();
    const reload = vi.fn(); const navigator = { onLine: initiallyOnline };
    const listeners = new Map<string, () => void | Promise<void>>();
    const addEventListener = vi.fn((type: string, listener: () => void | Promise<void>) => { listeners.set(type, listener); });
    const online = offline.connectOnline({ fetch: fetcher, navigator, setTimeout, clearTimeout, document,
      location: { href: 'https://viewer.example/p/offline-cup?view=info', reload }, addEventListener });
    expect(addEventListener).toHaveBeenCalledWith('online', online);
    expect(addEventListener).toHaveBeenCalledWith('offline', expect.any(Function));
    return {
      online: () => { navigator.onLine = true; return online(); },
      goOffline: () => { navigator.onLine = false; return listeners.get('offline')!(); },
      navigator, reload,
    };
  }
  it.each([true, false])('switches the banner between server failure and offline (cached data: %s)', async (cached) => {
    const { reader } = setup(cached ? fixtures.normal : fixtures.expired);
    const window = browser(`/p/${cached ? fixtures.normal.code : fixtures.expired.code}`);
    await offline.renderApp(window, reader, NOW);
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockRejectedValue(new Error('Offline'));
    const { online, reload } = network(fetcher, false, window.document);
    await online();
    const banner = window.document.getElementById('offline-status')!;
    expect(banner.textContent).toMatch(/^伺服器暫時無法回應，/);
    expect(banner.textContent).not.toContain('離線');
    expect(banner.textContent).toContain(cached ? '資料更新於' : '沒有可用的本機資料');
    await offline.renderApp(window, reader, NOW);
    expect(banner.textContent).toMatch(/^伺服器暫時無法回應，/);
    await online();
    expect(banner.textContent).toMatch(/^離線，/);
    expect(reload).not.toHaveBeenCalled();
  });
  it.each([404, 503])('does not reload after HEAD returns %s', async (status) => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status })); const { online, reload } = network(fetcher);
    await online(); expect(reload).not.toHaveBeenCalled();
  });
  it('does not reload when HEAD rejects', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('Offline')); const { online, reload } = network(fetcher);
    await online(); expect(reload).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledWith('https://viewer.example/p/offline-cup?view=info', { method: 'HEAD', cache: 'no-store' });
  });
  it('retries failed HEAD every five seconds and reloads only after success', async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValue(new Response(null, { status: 200 }));
    const { online, reload } = network(fetcher);
    await online();
    expect(fetcher).toHaveBeenCalledTimes(1); expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4999);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetcher).toHaveBeenCalledTimes(3); expect(reload).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetcher).toHaveBeenCalledTimes(3); expect(vi.getTimerCount()).toBe(0);
  });
  it('stops pending retries on offline and restarts immediately on online', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('Offline'));
    const { online, goOffline, reload } = network(fetcher);
    await online(); expect(vi.getTimerCount()).toBe(1);
    await goOffline(); expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(15000);
    expect(fetcher).toHaveBeenCalledTimes(1); expect(reload).not.toHaveBeenCalled();
    await online(); expect(fetcher).toHaveBeenCalledTimes(2); expect(vi.getTimerCount()).toBe(1);
  });
  it('does not schedule a retry when an in-flight HEAD fails after offline', async () => {
    let reject!: (error: Error) => void;
    const fetcher = vi.fn(() => new Promise<Response>((_resolve, fail) => { reject = fail; }));
    const { online, goOffline, reload } = network(fetcher);
    const first = online(); await goOffline(); reject(new Error('Offline')); await first;
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetcher).toHaveBeenCalledOnce(); expect(reload).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('does not retry while navigator reports offline even without an offline event', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('Offline'));
    const { online, navigator } = network(fetcher);
    await online(); navigator.onLine = false;
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetcher).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });
  it('starts HEAD on load when already online and retries without another online event', async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValue(new Response(null, { status: 200 }));
    const { reload } = network(fetcher, true);
    expect(fetcher).toHaveBeenCalledOnce(); expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4999);
    expect(fetcher).toHaveBeenCalledOnce(); expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(reload).toHaveBeenCalledOnce();
  });
  it('reloads only after successful HEAD, permits a later retry and coalesces simultaneous events', async () => {
    let resolve!: (response: Response) => void;
    const fetcher = vi.fn().mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; }))
      .mockResolvedValue(new Response(null, { status: 200 }));
    const { online, reload } = network(fetcher); const first = online(); await online();
    await vi.advanceTimersByTimeAsync(10000); await online();
    expect(fetcher).toHaveBeenCalledTimes(1); expect(reload).not.toHaveBeenCalled();
    resolve(new Response(null, { status: 503 })); await first; expect(reload).not.toHaveBeenCalled();
    await online(); expect(reload).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(vi.getTimerCount()).toBe(0);
  });
});

describe('S3a offline announcements', () => {
  it.each(['now', 'info'])('renders plain announcement text in %s with Taipei time', async (view) => {
    const raw = structuredClone(fixtures.normal);
    raw.snapshot.announcements = [
      { id: 'new', body: '<script>alert(1)</script>\nhttps://example.com', createdAt: '2026-10-13T16:05:00Z' },
      { id: 'old', body: '較早公告', createdAt: '2026-10-13T15:00:00Z' },
    ];
    const { reader } = setup(raw); const window = browser(`/p/${raw.code}?view=${view}`);
    await offline.renderApp(window, reader, NOW);
    const section = [...window.document.querySelectorAll('section')].find((node) => node.querySelector('h2')?.textContent === '賽事公告')!;
    expect(section).toBeDefined();
    expect(section.textContent).toContain(raw.snapshot.announcements[0].body);
    expect(section.textContent).toContain('2026/10/14 00:05');
    expect(section.textContent).toContain('公告由主辦方發布');
    expect(section.querySelector('script')).toBeNull();
    expect(section.querySelector('a')).toBeNull();
    expect((section.querySelector('article p') as HTMLElement).style.whiteSpace).toBe('pre-line');
    expect(section.querySelectorAll('article')).toHaveLength(view === 'now' ? 1 : 2);
    if (view === 'now') expect(window.document.querySelector('section')).toBe(section);
    else expect(section.textContent).toContain('較早公告');
  });
  it.each([undefined, null, {}, 'invalid', [null, {}, { id: 'x', body: 1, createdAt: 'date' }]])(
    'ignores absent or malformed announcements (%j) without losing the board', async (announcements) => {
      const raw = structuredClone(fixtures.normal);
      Object.assign(raw.snapshot, { announcements });
      const { reader } = setup(raw); const window = browser(`/p/${raw.code}?view=info`);
      await offline.renderApp(window, reader, NOW);
      expect(window.document.body.textContent).toContain(raw.snapshot.tournament.name);
      expect(window.document.body.textContent).toContain(raw.snapshot.tournament.venue);
      expect(window.document.body.textContent).not.toContain('公告由主辦方發布');
    },
  );
  it('skips malformed items but keeps valid announcements', async () => {
    const raw = structuredClone(fixtures.normal);
    raw.snapshot.announcements.unshift(null as never, { id: 'bad', body: 12, createdAt: 'date' } as never);
    const { reader } = setup(raw); const window = browser(`/p/${raw.code}`);
    await offline.renderApp(window, reader, NOW);
    expect(window.document.body.textContent).toContain('離線公告');
  });
});


describe('withdrawn tournament HEAD', () => {
  async function withdraw(previous?: string) {
    const idb = new MemoryIdb(); idb.exists = true;
    idb.stores.set('snapshots', new Map([[fixtures.normal.code, structuredClone(fixtures.normal)]]));
    idb.stores.set('tombstones', new Map(previous ? [[fixtures.normal.code, { code: fixtures.normal.code, purgedAt: previous }]] : []));
    const window = browser(`/p/${fixtures.normal.code}`);
    await offline.renderApp(window, offline.createReader(offline.indexedStorage(idb)), NOW);
    expect(window.document.body.textContent).toContain(fixtures.normal.snapshot.tournament.name);
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    const retry = vi.fn(); const reload = vi.fn();
    const navigator = { onLine: false };
    const listeners = new Map<string, () => void | Promise<void>>();
    const online = offline.connectOnline({
      document: window.document, indexedDB: idb, fetch: fetcher, navigator,
      location: { href: window.location.href, reload }, setTimeout: retry, clearTimeout: vi.fn(),
      addEventListener: (type, listener) => { listeners.set(type, listener); },
    });
    const requestedAt = new Date(); navigator.onLine = true; await online();
    expect(idb.stores.get('snapshots')!.has(fixtures.normal.code)).toBe(false);
    const tombstone = idb.stores.get('tombstones')!.get(fixtures.normal.code) as { code: string; purgedAt: string };
    expect(tombstone).toEqual({ code: fixtures.normal.code, purgedAt: expect.any(String) });
    expect(new Date(tombstone.purgedAt).toISOString()).toBe(tombstone.purgedAt);
    expect(Date.parse(tombstone.purgedAt)).toBeGreaterThanOrEqual(requestedAt.getTime());
    expect(window.document.body.textContent).not.toContain(fixtures.normal.snapshot.tournament.name);
    expect(window.document.getElementById('offline-content')!.textContent).toBe('這場賽事已撤回');
    expect(window.document.getElementById('offline-status')!.textContent).toBe('這場賽事已撤回');
    expect(retry).not.toHaveBeenCalled(); expect(reload).not.toHaveBeenCalled();
    await listeners.get('offline')!(); await listeners.get('online')!();
    expect(fetcher).toHaveBeenCalledOnce();
    return { idb, tombstone };
  }
  it('atomically deletes the snapshot, writes an ISO tombstone and stops reconnect attempts', async () => {
    await withdraw();
  });
  it('keeps a newer tombstone and rejects a later save whose request predates it', async () => {
    const future = new Date(Date.now() + 60000).toISOString();
    const { idb, tombstone } = await withdraw(future);
    expect(tombstone.purgedAt).toBe(future);
    const store = createOfflineSnapshotStore(offline.indexedStorage(idb));
    const savedAt = new Date(Date.parse(future) + 20000);
    const snapshot = { ...fixtures.normal.snapshot, readAt: savedAt.toISOString() } as PublicTournamentV1;
    await store.saveSnapshot(snapshot, savedAt, new Date(Date.parse(future) - 1));
    expect(await store.getSnapshot(fixtures.normal.code, savedAt)).toBeNull();
    expect(idb.stores.get('tombstones')!.get(fixtures.normal.code)).toEqual(tombstone);
  });
});
