import { useSyncExternalStore } from 'react';
import type { AnnouncementItem } from '@participant/push/announcements';

/**
 * 看過的最新公告時間（每個賽事一筆，存在瀏覽器），對齊 App `follow-store` 的
 * `announcementsSeenAt` 與 `unreadAnnouncements`：
 * - 有未讀 = 最新一則存在，且（沒有紀錄，或最新一則比紀錄新）。
 * - 讀不到儲存 = 當作已讀（不顯示鈴鐺）。
 * - 寫不進儲存 = 這次瀏覽先記在記憶體，鈴鐺照樣消失。
 */
export const SEEN_UNAVAILABLE = 'unavailable';

/** `''` = no record yet; `SEEN_UNAVAILABLE` = storage unreadable; otherwise an ISO time. */
export type SeenAt = string;

const memory = new Map<string, SeenAt>();
const listeners = new Set<() => void>();

export function seenStorageKey(code: string): string {
  return `bocce-announcements-seen:${code}`;
}

const time = (value: string) => Date.parse(value);

export function readSeen(code: string): SeenAt {
  let stored: string | null;

  try {
    stored = window.localStorage.getItem(seenStorageKey(code));
  } catch {
    stored = null;
    if (!memory.has(code)) return SEEN_UNAVAILABLE;
  }

  const kept = memory.get(code);
  const valid = stored !== null && Number.isFinite(time(stored)) ? stored : '';

  if (kept !== undefined && time(kept) > (valid === '' ? -Infinity : time(valid))) return kept;

  return valid;
}

/** Announcements newer than what the visitor has seen, newest first. */
export function unreadOf(items: readonly AnnouncementItem[], seen: SeenAt): AnnouncementItem[] {
  if (seen === SEEN_UNAVAILABLE) return [];

  const after = seen === '' ? -Infinity : time(seen);

  return items.filter((item) => time(item.createdAt) > after);
}

/** Records the newest announcement as seen; never moves the record back. */
export function markSeen(code: string, items: readonly AnnouncementItem[]): void {
  const newest = items[0];

  if (newest === undefined) return;

  const seen = readSeen(code);

  if (seen !== SEEN_UNAVAILABLE && unreadOf([newest], seen).length === 0) return;

  try {
    window.localStorage.setItem(seenStorageKey(code), newest.createdAt);
    memory.delete(code);
  } catch {
    memory.set(code, newest.createdAt);
  }

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);

  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

/** Server and hydration: nothing is known, so no bell is drawn. */
export function useSeenAt(code: string): SeenAt {
  return useSyncExternalStore(subscribe, () => readSeen(code), () => SEEN_UNAVAILABLE);
}
