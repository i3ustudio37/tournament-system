import { useSyncExternalStore } from 'react';

import {
  decodeFollows,
  emptyFollows,
  encodeFollows,
  FOLLOWS_STORAGE_KEY,
  migrateLegacyMyTeams,
  type FollowState,
} from '@/lib/public/follows';

/**
 * 隊伍追蹤的瀏覽器儲存（#123），首頁「我的賽況」與公開頁共用。
 *
 * localStorage 是唯一來源，所以重新整理、關掉分頁再開都還在；別的分頁改了會經
 * `storage` 事件同步。儲存被拒（無痕視窗、空間滿）時改存在記憶體，這一頁仍可使用。
 * 第一次有人訂閱時把舊「我的隊伍」轉成追蹤（`migrateLegacyMyTeams`，只做一次）。
 */
const listeners = new Set<() => void>();
const SERVER_STATE: FollowState = emptyFollows();

let unsavedRaw: string | null = null;
let cachedRaw: string | null | undefined;
let cachedState: FollowState = SERVER_STATE;
let migrated = false;

function notify() {
  for (const listener of listeners) listener();
}

function readRaw(): string | null {
  if (unsavedRaw !== null) return unsavedRaw;

  try {
    return window.localStorage.getItem(FOLLOWS_STORAGE_KEY);
  } catch {
    return null;
  }
}

function readState(): FollowState {
  const raw = readRaw();

  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedState = decodeFollows(raw);
  }

  return cachedState;
}

function save(state: FollowState) {
  const raw = encodeFollows(state);

  try {
    window.localStorage.setItem(FOLLOWS_STORAGE_KEY, raw);
    unsavedRaw = null;
  } catch {
    unsavedRaw = raw;
  }
}

function legacyEntries(): [string, string | null][] {
  const entries: [string, string | null][] = [];

  try {
    const storage = window.localStorage;

    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key !== null) entries.push([key, storage.getItem(key)]);
    }
  } catch {
    // No storage: nothing to migrate.
  }

  return entries;
}

function migrateOnce() {
  if (migrated) return;
  migrated = true;

  const current = readState();
  if (current.legacyMigrated) return;
  save(migrateLegacyMyTeams(current, legacyEntries()));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  if (!migrated) {
    migrateOnce();
    queueMicrotask(notify);
  }

  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

/** 讀取→更新→寫回；更新函式回傳同一個物件時不寫。 */
export function updateFollows(update: (state: FollowState) => FollowState) {
  const current = readState();
  const next = update(current);

  if (next === current) return;
  save(next);
  notify();
}

/** 目前的追蹤；伺服器與 hydration 前是空的。 */
export function useFollows(): FollowState {
  return useSyncExternalStore(subscribe, readState, () => SERVER_STATE);
}
