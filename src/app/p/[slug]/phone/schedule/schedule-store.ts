import { decodeSchedulePreference, type SchedulePreference } from '@participant/model/schedule-filter';

/**
 * 賽程篩選的瀏覽器儲存，規則同 App 的 `createScheduleFilterStore`：每個賽事一份、
 * 只存組別／階段／小組／場地／只看追蹤（比賽日不存）。key 沿用 App 的格式。
 * 同步讀寫，所以可以放進 `useSyncExternalStore`：伺服器與水合那一次讀不到（回 null），
 * 掛上之後才換成瀏覽器裡的值。儲存被拒（無痕視窗、空間滿）時改存在記憶體，這一頁仍可使用。
 */
export const scheduleFilterKey = (code: string): string => `participant.scheduleFilter.v2:${code}`;
export const legacyScheduleFilterKey = (code: string): string => `participant.scheduleFilter.v1:${code}`;
export type LinkedSchedulePreference = SchedulePreference & { linkedD: string | null };

const listeners = new Set<() => void>();
const unsaved = new Map<string, string>();

function notify() {
  for (const listener of listeners) listener();
}

export function subscribeScheduleFilter(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);

  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

/** 存著的原始字串；讀不到（或被拒）就是 null。 */
export function readScheduleFilterRaw(code: string, legacy = false): string | null {
  const memory = legacy ? undefined : unsaved.get(code);

  if (memory !== undefined) return memory;

  try {
    return window.localStorage.getItem(legacy ? legacyScheduleFilterKey(code) : scheduleFilterKey(code));
  } catch {
    return null;
  }
}

/** 只檢查型別，不對照快照；對照快照由 `normalizeSchedulePreference` 做。壞掉的內容當作沒有。 */
export function parseScheduleFilter(raw: string | null | undefined, legacy: boolean): LinkedSchedulePreference | null {
  if (raw == null) return null;

  try {
    const value: unknown = JSON.parse(raw);

    const pref = decodeSchedulePreference(value, legacy);
    if (pref === null) return null;
    const { linkedD } = value as Record<string, unknown>;
    return { ...pref, linkedD: !legacy && typeof linkedD === 'string' ? linkedD : null };
  } catch {
    return null;
  }
}

export function serializeScheduleFilter(value: LinkedSchedulePreference): string {
  const { divisionIds, linkedD, stageId, groupNo, courtNo, followedOnly } = value;

  return JSON.stringify({ divisionIds, linkedD, stageId, groupNo, courtNo, followedOnly });
}

export function saveScheduleFilter(code: string, raw: string): void {
  try {
    window.localStorage.setItem(scheduleFilterKey(code), raw);
    unsaved.delete(code);
  } catch {
    unsaved.set(code, raw);
  }
  notify();
}
