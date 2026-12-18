/**
 * 公開快照裡的主辦方公告（範圍文件「S4a 行為」第 9 項）。純函式；畫面（`Announcements.tsx`）
 * 只顯示 `parseAnnouncements` 的結果，不自己讀 `announcements`。
 *
 * - `announcements` 缺少或不是陣列 → 空；元素欄位型別不對（或時間看不懂）→ 略過；同一個 id
 *   只留一則。
 * - 新→舊，最多 20 則；每則內文最多 200 個字元（以 `Array.from` 計，不切斷代理對）。
 * - 內文是主辦方輸入的純文字：保留換行，不解析標記、不自動連結（由畫面用 `<Text>` 顯示）。
 * - 「回報」用 mailto，主旨與內文帶賽事代碼、各則公告時間與 id，全部 `encodeURIComponent`。
 */
import type { PublicTournamentV1 } from '@contract/v1';

export const MAX_ANNOUNCEMENTS = 20;
export const MAX_ANNOUNCEMENT_CHARS = 200;
export const ANNOUNCEMENT_ATTRIBUTION = '公告由主辦方發布' as const;

export interface AnnouncementItem {
  id: string;
  body: string;
  createdAt: string;
  /** 發布時間，UTC+8，`YYYY/MM/DD HH:mm`。 */
  timeLabel: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** UTC+8（台灣無日光節約），不依賴 `Intl` 時區資料。 */
export function announcementTimeLabel(ms: number): string {
  const d = new Date(ms + 8 * 60 * 60 * 1000);
  return `${d.getUTCFullYear()}/${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function own(record: object, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, key) ? (record as Record<string, unknown>)[key] : undefined;
}

export function parseAnnouncements(snapshot: PublicTournamentV1 | undefined): AnnouncementItem[] {
  const raw: unknown = snapshot && typeof snapshot === 'object' ? own(snapshot, 'announcements') : undefined;
  if (!Array.isArray(raw)) return [];

  const parsed: { item: AnnouncementItem; ms: number; index: number }[] = [];
  raw.forEach((element: unknown, index) => {
    if (typeof element !== 'object' || element === null || Array.isArray(element)) return;
    const id = own(element, 'id');
    const body = own(element, 'body');
    const createdAt = own(element, 'createdAt');
    if (typeof id !== 'string' || id === '' || typeof body !== 'string' || typeof createdAt !== 'string') return;
    const ms = Date.parse(createdAt);
    if (!Number.isFinite(ms)) return;
    parsed.push({ item: { id, body, createdAt, timeLabel: announcementTimeLabel(ms) }, ms, index });
  });

  parsed.sort((a, b) => b.ms - a.ms || a.index - b.index);

  const seen = new Set<string>();
  const out: AnnouncementItem[] = [];
  for (const { item } of parsed) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const chars = Array.from(item.body);
    out.push(chars.length > MAX_ANNOUNCEMENT_CHARS ? { ...item, body: chars.slice(0, MAX_ANNOUNCEMENT_CHARS).join('') } : item);
    if (out.length >= MAX_ANNOUNCEMENTS) break;
  }
  return out;
}

/** 只取發布後未滿 24 小時的最新一則；未來時間不列入。 */
export function latestRecentAnnouncement(items: readonly AnnouncementItem[], now: number): AnnouncementItem | undefined {
  return items.filter((item) => {
    const age = now - Date.parse(item.createdAt);
    return age >= 0 && age < 24 * 60 * 60 * 1000;
  }).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
}

/** 以賽事代碼和公告 ID 定位單一公告。 */
export function dismissedAnnouncementKey(code: string, id: string): string {
  return `participant.dismissed-announcement.v1:${JSON.stringify([code, id])}`;
}

export function announcementReportUrl(code: string, items: readonly AnnouncementItem[], contactEmail: string): string {
  const subject = `回報公告：${code}`;
  const body = `賽事代碼：${code}\n${items.map((item) => `${item.timeLabel} · 公告 id：${item.id}`).join('\n')}\n\n請寫明要回報哪一則公告及原因：`;
  return `mailto:${contactEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
