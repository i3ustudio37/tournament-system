import { dateKey, formatClock } from '@participant/model/format';
import type { TimeIndexEntry } from './TimeIndex';

export function currentTimeIndex(entries: readonly TimeIndexEntry[], day: string | null, nowMs: number, timeZone: string): number {
  const now = new Date(nowMs).toISOString();
  const live = entries.findIndex((entry) => entry.playing);
  if (live !== -1) return live;
  if (day !== dateKey(now, timeZone)) return -1;
  const clock = formatClock(now, timeZone);
  let current = -1;
  entries.forEach((entry, index) => {
    const time = entry.title.match(/\d{2}:\d{2}/)?.[0];
    if (time && clock && time <= clock) current = index;
  });
  return current;
}
