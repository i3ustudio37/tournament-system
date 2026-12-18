import { formatSnapshotTime } from '@participant/model/format';

/**
 * 標題列第二行，文字與順序同 App 的 `statusLine`（離線優先於全部結束）。
 * 離線只看 `LiveStatus` 的 HTTP 連線狀態，與 App 一樣代表「畫面上的資料不是最新的」。
 */
export function headerStatusLine({
  loading,
  offline,
  finished,
  readAt,
  timeZone,
  now,
}: {
  loading: boolean;
  offline: boolean;
  finished: boolean;
  readAt: string;
  timeZone: string;
  now: Date;
}): string {
  if (loading) return '更新中…';

  const time = formatSnapshotTime(readAt, timeZone, now);

  if (offline) return `離線，資料更新於 ${time}`;
  if (finished) return '全部比賽已結束';

  return `更新於 ${time}`;
}
