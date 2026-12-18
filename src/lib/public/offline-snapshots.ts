import type { PublicTournamentV1 } from './contract/v1';

// S3 offline.js 必須使用相同的磁碟格式與常數；只有這個模組建立 stores。
export const OFFLINE_DB_NAME = 'viewer-offline';
export const OFFLINE_DB_VERSION = 1;
export const SNAPSHOTS_STORE = 'snapshots';
export const TOMBSTONES_STORE = 'tombstones';
export const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_SNAPSHOTS = 30;
const PURGE_GUARD_MS = 15_000;

export type OfflineTournamentSnapshot = Omit<PublicTournamentV1, 'rules'>;
export interface OfflineSnapshot {
  code: string;
  snapshot: OfflineTournamentSnapshot;
  readAt: string;
  savedAt: string;
}

type StoreName = typeof SNAPSHOTS_STORE | typeof TOMBSTONES_STORE;

/** 小型可注入介面：run 必須序列化且原子提交兩個 stores 的讀寫。 */
export interface SnapshotTransaction {
  get(store: StoreName, code: string): Promise<unknown>;
  getAll(store: StoreName): Promise<unknown[]>;
  put(store: StoreName, value: OfflineSnapshot | { code: string; purgedAt: string }): Promise<void>;
  delete(store: StoreName, code: string): Promise<void>;
  clear(store: StoreName): Promise<void>;
}
export interface SnapshotStorage {
  run<T>(work: (transaction: SnapshotTransaction) => Promise<T>): Promise<T>;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openDatabase(): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    const request = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    let blocked = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore(SNAPSHOTS_STORE, { keyPath: 'code' });
      db.createObjectStore(TOMBSTONES_STORE, { keyPath: 'code' });
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      resolve(null);
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

const indexedDbStorage: SnapshotStorage = {
  async run<T>(work: (transaction: SnapshotTransaction) => Promise<T>): Promise<T> {
    const db = await openDatabase();
    if (!db) throw new Error('IndexedDB unavailable');
    try {
      // 調用 work 只等待 IDB requests，不等待網路或 timers，避免交易失效。
      const transaction = db.transaction([SNAPSHOTS_STORE, TOMBSTONES_STORE], 'readwrite');
      const completed = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error ?? new Error('Transaction aborted'));
        transaction.onerror = () => reject(transaction.error);
      });
      const workResult = (async () => {
        try {
          return await work({
            get: (store, code) => requestResult(transaction.objectStore(store).get(code)),
            getAll: (store) => requestResult(transaction.objectStore(store).getAll()),
            put: async (store, value) => { await requestResult(transaction.objectStore(store).put(value)); },
            delete: async (store, code) => { await requestResult(transaction.objectStore(store).delete(code)); },
            clear: async (store) => { await requestResult(transaction.objectStore(store).clear()); },
          });
        } catch (error) {
          try { transaction.abort(); } catch { /* 交易可能已終止。 */ }
          throw error;
        }
      })();
      const [result] = await Promise.all([workResult, completed]);
      return result;
    } finally {
      db.close();
    }
  },
};

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function objectArray(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every(object);
}
function timestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
const CODE_PATTERN = /^[a-z0-9-]{6,64}$/;
function normalizeCode(code: string): string | null {
  const normalized = code.toLowerCase();
  return CODE_PATTERN.test(normalized) ? normalized : null;
}

/** 驗證離線畫面會走訪的物件與集合；不限制可新增的欄位與 enum 值。 */
function validSnapshot(value: unknown): value is PublicTournamentV1 {
  if (!object(value) || value.contractVersion !== 1 || !timestamp(value.readAt)
    || value.timeZone !== 'Asia/Taipei' || !object(value.tournament)
    || !object(value.schedule) || !object(value.results)) return false;
  const { tournament, schedule, results } = value;
  if (typeof tournament.code !== 'string' || normalizeCode(tournament.code) === null
    || typeof tournament.id !== 'string' || typeof tournament.name !== 'string'
    || (tournament.venue !== null && typeof tournament.venue !== 'string')
    || !object(tournament.units)
    || !Object.values(tournament.units).every((units) => Array.isArray(units) && units.every((unit) => typeof unit === 'string'))) return false;
  if (!objectArray(schedule.days) || !schedule.days.every((day) => objectArray(day.breaks))
    || !objectArray(schedule.courts) || !objectArray(schedule.divisions)
    || !schedule.divisions.every((division) => Array.isArray(division.courtNos)
      && Array.isArray(division.dayIndexes) && objectArray(division.dayWindows))) return false;
  if (!objectArray(value.teams) || !value.teams.every((team) => typeof team.id === 'string'
    && typeof team.name === 'string' && object(team.staff) && Array.isArray(team.staff.members)
    && team.staff.members.every((member) => typeof member === 'string'))
    || !objectArray(value.stages) || !objectArray(value.matches)) return false;
  if (!objectArray(results.standings) || !results.standings.every((table) => objectArray(table.rows)
    && Array.isArray(table.tiebreakers))
    || !objectArray(results.finalPlacements) || !results.finalPlacements.every((placement) => placement.places === null || objectArray(placement.places))
    || !objectArray(results.champions) || !objectArray(results.overallPlacements)
    || !results.overallPlacements.every((placement) => objectArray(placement.places))) return false;
  return objectArray(value.summary) && value.summary.every((summary) => Array.isArray(summary.tiebreakers)
    && objectArray(summary.stages) && summary.stages.every((stage) => objectArray(stage.items)));
}

function withoutRules(snapshot: PublicTournamentV1): OfflineTournamentSnapshot {
  const copy = { ...snapshot };
  delete copy.rules;
  return copy;
}

function decodeRecord(value: unknown): OfflineSnapshot | null {
  if (!object(value) || typeof value.code !== 'string' || normalizeCode(value.code) !== value.code
    || !timestamp(value.readAt) || !timestamp(value.savedAt) || !validSnapshot(value.snapshot)
    || value.readAt !== value.snapshot.readAt
    || value.code !== normalizeCode(value.snapshot.tournament.code)) return null;
  return {
    code: value.code,
    snapshot: withoutRules(value.snapshot),
    readAt: value.readAt,
    savedAt: value.savedAt,
  };
}

/** 所有公開操作都容忍不可用／故障的儲存環境。 */
export function createOfflineSnapshotStore(storage: SnapshotStorage = indexedDbStorage) {
  async function safely<T>(fallback: T, work: (transaction: SnapshotTransaction) => Promise<T>): Promise<T> {
    try { return await storage.run(work); } catch { return fallback; }
  }
  async function unexpired(transaction: SnapshotTransaction, raw: unknown, now: Date): Promise<OfflineSnapshot | null> {
    const record = decodeRecord(raw);
    if (!record) return null;
    if (now.getTime() - Date.parse(record.savedAt) > SNAPSHOT_MAX_AGE_MS) {
      await transaction.delete(SNAPSHOTS_STORE, record.code);
      return null;
    }
    return record;
  }
  return {
    async saveSnapshot(snapshot: PublicTournamentV1, now: Date = new Date(), requestedAt: Date = now): Promise<void> {
      await safely(undefined, async (transaction) => {
        if (!validSnapshot(snapshot)) return;
        const code = normalizeCode(snapshot.tournament.code)!;
        const tombstone = await transaction.get(TOMBSTONES_STORE, code);
        if (object(tombstone) && timestamp(tombstone.purgedAt)) {
          const purgedAt = Date.parse(tombstone.purgedAt);
          if (!Number.isFinite(requestedAt.getTime())
            || requestedAt.getTime() < purgedAt + PURGE_GUARD_MS
            || Date.parse(snapshot.readAt) < purgedAt) return;
        }
        const existing = decodeRecord(await transaction.get(SNAPSHOTS_STORE, code));
        if (existing && Date.parse(snapshot.readAt) < Date.parse(existing.readAt)) return;
        const record: OfflineSnapshot = {
          code, snapshot: withoutRules(snapshot), readAt: snapshot.readAt, savedAt: now.toISOString(),
        };
        await transaction.put(SNAPSHOTS_STORE, record);
        const records = (await transaction.getAll(SNAPSHOTS_STORE)).map(decodeRecord)
          .filter((entry): entry is OfflineSnapshot => entry !== null)
          .sort((a, b) => Date.parse(a.savedAt) - Date.parse(b.savedAt));
        for (const oldest of records.slice(0, Math.max(0, records.length - MAX_SNAPSHOTS))) {
          await transaction.delete(SNAPSHOTS_STORE, oldest.code);
        }
      });
    },
    async getSnapshot(code: string, now: Date = new Date()): Promise<OfflineSnapshot | null> {
      return safely(null, async (transaction) => {
        const normalized = normalizeCode(code);
        if (normalized === null) return null;
        return unexpired(transaction, await transaction.get(SNAPSHOTS_STORE, normalized), now);
      });
    },
    async listSnapshots(now: Date = new Date()): Promise<OfflineSnapshot[]> {
      return safely([], async (transaction) => {
        const records: OfflineSnapshot[] = [];
        for (const raw of await transaction.getAll(SNAPSHOTS_STORE)) {
          const record = await unexpired(transaction, raw, now);
          if (record) records.push(record);
        }
        return records;
      });
    },
    async purgeSnapshot(code: string, now: Date = new Date()): Promise<void> {
      await safely(undefined, async (transaction) => {
        const normalized = normalizeCode(code);
        if (normalized === null) return;
        const previous = await transaction.get(TOMBSTONES_STORE, normalized);
        // 較晚完成的舊 purge／本機時間回退不得把墓碑時間倒退。
        const purgedAt = object(previous) && timestamp(previous.purgedAt)
          && Date.parse(previous.purgedAt) > now.getTime() ? previous.purgedAt : now.toISOString();
        await transaction.delete(SNAPSHOTS_STORE, normalized);
        await transaction.put(TOMBSTONES_STORE, { code: normalized, purgedAt });
      });
    },
    async clearAll(): Promise<void> {
      await safely(undefined, async (transaction) => {
        await transaction.clear(SNAPSHOTS_STORE);
        await transaction.clear(TOMBSTONES_STORE);
      });
    },
  };
}

export const { saveSnapshot, getSnapshot, listSnapshots, purgeSnapshot, clearAll } = createOfflineSnapshotStore();
