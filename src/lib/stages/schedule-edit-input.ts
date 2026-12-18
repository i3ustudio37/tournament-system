import type { EventSchedule } from '@/lib/divisions/types';
import { parseTournamentId } from '@/lib/tournaments/validate';
import { LIMITS, parseClock } from './config';
import { isAllowedPlacement } from './locked-placement';
import { calendarDateFromTimestamp } from './mapping';
import { eventMinute } from './schedule';

export const MATCH_LOCK_LIMIT = 20_000; // private.schedule_match_limit_v1()
export const RETRY_ERRORS = {
  move: '無法移動場次，請確認場地、比賽日、時間與場次狀態後再試一次。',
  swap: '無法對調場次，請確認兩場的場地、時間與場次狀態後再試一次。',
  locks: '無法更新場次鎖定狀態，請確認所選場次後再試一次。',
  renumber: '無法依時間重新編號，請重新整理後再試一次。',
};

export type EditKind = keyof typeof RETRY_ERRORS;
export type EditInput =
  | { kind: 'move'; matchId: string; dayId: string; courtNo: number; minute: number }
  | { kind: 'swap'; matchA: string; matchB: string }
  | { kind: 'locks'; matchIds: string[]; locked: boolean }
  | { kind: 'renumber' };

export function uuid(raw: unknown): string | undefined {
  return parseTournamentId(raw)?.toLowerCase();
}

export function integer(raw: unknown): number | undefined {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : undefined;
}

export function inputOf(kind: EditKind, form: FormData): EditInput | null {
  if (kind === 'renumber') return { kind };
  if (kind === 'locks') {
    const rawIds = form.getAll('matchIds');
    const locked = form.get('locked');
    if (rawIds.length < 1 || rawIds.length > MATCH_LOCK_LIMIT || (locked !== 'true' && locked !== 'false')) return null;
    const matchIds = rawIds.map(uuid).filter((id): id is string => id !== undefined);
    if (matchIds.length !== rawIds.length || new Set(matchIds).size !== rawIds.length) return null;
    return { kind, matchIds, locked: locked === 'true' };
  }

  if (kind === 'swap') {
    const matchA = uuid(form.get('matchA'));
    const matchB = uuid(form.get('matchB'));
    return matchA === undefined || matchB === undefined || matchA === matchB
      ? null : { kind, matchA, matchB };
  }

  const matchId = uuid(form.get('matchId'));
  const dayId = uuid(form.get('dayId'));
  const courtNo = integer(form.get('courtNo'));
  const minute = parseClock(form.get('startTime'));
  if (matchId === undefined || dayId === undefined || courtNo === undefined || minute === null
    || courtNo < LIMITS.courts.min || courtNo > LIMITS.courts.max || minute < 0 || minute >= 1440) return null;
  return { kind, matchId, dayId, courtNo, minute };
}

export function canReceivePlacement(
  schedule: EventSchedule,
  divisionId: string,
  courtNo: number | null,
  scheduledAt: string | null,
): boolean {
  if (courtNo === null || scheduledAt === null || !Number.isFinite(Date.parse(scheduledAt))) return false;
  const date = calendarDateFromTimestamp(scheduledAt);
  const index = schedule.days.findIndex((day) => day.date === date);
  return isAllowedPlacement(schedule, divisionId, index, courtNo, eventMinute(scheduledAt, date));
}
