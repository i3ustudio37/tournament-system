import { fetchFollowSnapshot } from './follow-reader';
import { listSnapshots, MAX_SNAPSHOTS } from './offline-snapshots';

export const REVALIDATED_AT_KEY = 'viewer-offline:revalidated-at';
export const REVALIDATE_INTERVAL_MS = 60 * 60 * 1000;

/** 首頁線上掛載／恢復連線時重驗，先記錄時間以免重複掛載啟動第二輪。 */
export async function revalidateOfflineSnapshots(now: number = Date.now()): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.onLine) return;
  try {
    const previous = localStorage.getItem(REVALIDATED_AT_KEY);
    const last = previous === null ? NaN : Number(previous);
    if (Number.isFinite(last) && now - last < REVALIDATE_INTERVAL_MS) return;
    localStorage.setItem(REVALIDATED_AT_KEY, String(now));
  } catch {
    // 無法保存節流時間時略過，避免每次掛載都送出一輪請求。
    return;
  }
  for (const { code } of (await listSnapshots()).slice(0, MAX_SNAPSHOTS)) {
    await fetchFollowSnapshot(code);
  }
}
