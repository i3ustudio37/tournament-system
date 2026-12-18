import { allFinished } from '@participant/model/now';
import { formatEventDayTitle } from '@participant/model/event-day-title';
import type { PublicTournamentV1 } from './contract/v1';
import type { FollowLive } from './follow-reader';

export type HomeStatus = 'playing' | 'upcoming' | 'finished';
export const HOME_STATUS_LABEL: Record<HomeStatus, string> = {
  playing: '進行中', upcoming: '即將開始', finished: '已結束',
};

export function homeStatus(snapshot: PublicTournamentV1): HomeStatus {
  if (allFinished(snapshot.matches, snapshot.results.standings)) return 'finished';
  const started = snapshot.matches.some((m) => !m.bye && !m.reserved && !m.voided && (m.status === 'playing' || m.status === 'done'));
  return started ? 'playing' : 'upcoming';
}

export function homeDates(snapshot: PublicTournamentV1): string | null {
  return formatEventDayTitle(snapshot.schedule.days.map(({ date }) => date)) || null;
}

export function homeMeta(snapshot: PublicTournamentV1): string | null {
  return [homeDates(snapshot), snapshot.tournament.venue?.trim() || null].filter(Boolean).join(' · ') || null;
}

export function homeOfflineLine(live: FollowLive): string | null {
  if (live.status !== 'ok' || !live.stale) return null;
  const date = new Date(live.snapshot.readAt);
  const time = Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('en-GB', {
    timeZone: live.snapshot.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(date);
  return `離線，資料更新於 ${time}`;
}
