import type { PublicAnnouncementV1 } from '@/lib/public/contract/v1';
import { taipeiDay } from './model';

export const ANNOUNCEMENT_DAILY_LIMIT = '每個賽事每天最多發 10 則公告。';
export function todayAnnouncements(items: PublicAnnouncementV1[], now: number) {
  const day = taipeiDay(now);
  return items.filter((item) => taipeiDay(item.createdAt) === day).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}
export function announcementQuota(items: PublicAnnouncementV1[], now: number, limitedDay: string | null) {
  const today = todayAnnouncements(items, now);
  return { today, remaining: Math.max(0, 10 - today.length), exhausted: today.length >= 10 || limitedDay === taipeiDay(now) };
}
export function announcementForm(tournamentId: string, fields: Record<string, string>) {
  const form = new FormData(); form.set('tournamentId', tournamentId);
  Object.entries(fields).forEach(([key, value]) => form.set(key, value));
  return form;
}
