import { useSyncExternalStore } from 'react';

/** 同 App 的 key：循環賽「圖／表」的選擇記在瀏覽器。 */
export const MODE_KEY = 'participant.round-robin-mode.v1';
/** App 最終版的瑞士制獨立偏好，不覆蓋循環賽。 */
export const SWISS_MODE_KEY = 'participant.swiss-mode.v1';

export type RoundRobinMode = 'diagram' | 'table';

/** 讀不到（沒有紀錄、值不認得、儲存被擋）都回 `null`，由呼叫端用預設。 */
export function readMode(key = MODE_KEY): RoundRobinMode | null {
  try {
    const value = window.localStorage.getItem(key);

    return value === 'diagram' || value === 'table' ? value : null;
  } catch {
    return null;
  }
}

export function writeMode(mode: RoundRobinMode, key = MODE_KEY): void {
  try {
    window.localStorage.setItem(key, mode);
  } catch {
    // 寫不進去也照常切換，只是下次不記得。
  }
}

function subscribe(onChange: () => void): () => void {
  // 別的分頁改了偏好。
  window.addEventListener('storage', onChange);

  return () => window.removeEventListener('storage', onChange);
}

/** 記住的圖／表；伺服器端與水合時是 `null`（預設），水合後才讀瀏覽器，所以不會有水合錯誤。 */
export function useStoredMode(key = MODE_KEY): RoundRobinMode | null {
  return useSyncExternalStore(subscribe, () => readMode(key), () => null);
}
