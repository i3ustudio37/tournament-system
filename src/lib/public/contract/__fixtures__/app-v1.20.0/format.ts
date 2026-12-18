/* eslint-disable */
// @ts-nocheck
// Source: 06b0430669b928002054eee06098f6059cfca6f2 apps/participant/src/model/format.ts
/**
 * 時間與日期的顯示。契約的時間都是 ISO 8601 UTC，顯示時區看快照的 `timeZone`
 * （目前固定 `Asia/Taipei`）。不共用網站的格式化程式，以 `Intl` 重寫（規格 §5）。
 */

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

/** `Intl` 不支援時區時的退路；目前契約只會送 `Asia/Taipei`（UTC+8、無日光節約）。 */
const FALLBACK_OFFSET_MINUTES: Record<string, number> = { 'Asia/Taipei': 480 };

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function wallClock(iso: string, timeZone: string): WallClock | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    let formatter = formatters.get(timeZone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        hourCycle: 'h23',
      });
      formatters.set(timeZone, formatter);
    }
    const parts = Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]));
    return {
      year: Number(parts.year),
      month: Number(parts.month),
      day: Number(parts.day),
      hour: Number(parts.hour) % 24,
      minute: Number(parts.minute),
    };
  } catch {
    const shifted = new Date(date.getTime() + (FALLBACK_OFFSET_MINUTES[timeZone] ?? 0) * 60000);
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
    };
  }
}

const pad = (n: number) => String(n).padStart(2, '0');

/** `HH:MM`（24 小時制）；無法解析回 `null`。 */
export function formatClock(iso: string | null, timeZone: string): string | null {
  if (!iso) return null;
  const t = wallClock(iso, timeZone);
  return t ? `${pad(t.hour)}:${pad(t.minute)}` : null;
}

/** 賽事時區的日期 `YYYY-MM-DD`，與 `schedule.days[].date` 同格式。 */
export function dateKey(iso: string | null, timeZone: string): string | null {
  if (!iso) return null;
  const t = wallClock(iso, timeZone);
  return t ? `${t.year}-${pad(t.month)}-${pad(t.day)}` : null;
}

/** `YYYY-MM-DD` → `8/1（六）`。 */
export function formatDay(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  const [, y, m, d] = match.map(Number);
  const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${m}/${d}（${weekday}）`;
}

/** `YYYY-MM-DD` → `08/01（六）`（月、日補零）。 */
export function formatDayPadded(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  const [, y, m, d] = match.map(Number);
  return `${pad(m)}/${pad(d)}（${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}）`;
}

/** 當天午夜起算的分鐘數 → `HH:MM`。 */
export function formatMinute(minute: number): string {
  const clamped = Math.max(0, Math.min(1440, Math.round(minute)));
  return `${pad(Math.floor(clamped / 60))}:${pad(clamped % 60)}`;
}

/** 比賽時間：預估時間加「約」，沒有時間回 `null`（畫面顯示「時間待定」）。 */
export function matchTime(scheduledAt: string | null, exactTime: boolean, timeZone: string): string | null {
  const clock = formatClock(scheduledAt, timeZone);
  if (clock === null) return null;
  return exactTime ? clock : `約 ${clock}`;
}

/**
 * 快照時間：同一天 `HH:MM`，不同天 `M/D HH:MM`（離線好幾天時不會誤以為是今天）。
 */
export function formatSnapshotTime(readAt: string, timeZone: string, now: Date = new Date()): string {
  const clock = formatClock(readAt, timeZone);
  if (clock === null) return '—';
  const day = dateKey(readAt, timeZone);
  if (day === dateKey(now.toISOString(), timeZone)) return clock;
  const [, m, d] = (day ?? '').split('-').map(Number);
  return `${m}/${d} ${clock}`;
}
