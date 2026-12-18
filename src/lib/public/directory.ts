import { SLUG_PATTERN } from '@/lib/tournaments/slug';
import { introPath } from '@/lib/intro/model';
import type {
  PublicDirectoryTournamentV1,
  PublicDirectoryWhenV1,
  PublicTournamentDirectoryV1,
} from './contract/v1-directory';

export const DIRECTORY_LIMIT = 50;
export const DIRECTORY_MAX_OFFSET = 1_000_000;
export const DIRECTORY_QUERY_MAX_LENGTH = 100;

export interface DirectoryQuery {
  q: string;
  when: PublicDirectoryWhenV1;
  limit: number;
  offset: number;
  includeRegistration?: true;
}

/** 不把搜尋字放入錯誤、紀錄或回應；搜尋字交給 SQL 作純文字子字串比對。 */
export function parseDirectoryQuery(params: URLSearchParams): DirectoryQuery | null {
  for (const key of ['q', 'when', 'limit', 'offset', 'includeRegistration']) {
    if (params.getAll(key).length > 1) return null;
  }
  const rawQuery = params.get('q') ?? '';
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(rawQuery)) return null;
  const q = rawQuery.trim();
  if (Array.from(q).length > DIRECTORY_QUERY_MAX_LENGTH) return null;
  const when = params.get('when') ?? 'ongoing';
  if (when !== 'ongoing' && when !== 'upcoming' && when !== 'recent') return null;
  const registration = params.get('includeRegistration') ?? '0';
  if (registration !== '0' && registration !== '1') return null;

  const limit = integerParameter(params.get('limit'), 20, 1, DIRECTORY_LIMIT);
  const offset = integerParameter(params.get('offset'), 0, 0, DIRECTORY_MAX_OFFSET);
  if (limit === null || offset === null) return null;
  return { q, when, limit, offset, ...(registration === '1' ? { includeRegistration: true } : {}) };
}

function integerParameter(raw: string | null, fallback: number, min: number, max: number): number | null {
  if (raw === null) return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}

function record(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

function date(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const parsed = new Date(`${raw}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === raw;
}

/** 僅投影公開摘要；即使 RPC 未來新增內部欄位也不會直接轉送給 App。 */
export function readDirectoryResult(raw: unknown, query: DirectoryQuery): PublicTournamentDirectoryV1 {
  const status = query.when === 'recent' ? 'finished' : query.when;
  if (!record(raw) || !Array.isArray(raw.tournaments) || raw.tournaments.length > query.limit) {
    throw new Error('Invalid directory response');
  }
  const tournaments: PublicDirectoryTournamentV1[] = raw.tournaments.map((item: unknown) => {
    if (
      !record(item) || typeof item.code !== 'string' || !SLUG_PATTERN.test(item.code) ||
      typeof item.name !== 'string' || item.name.length === 0 ||
      !date(item.startDate) || !date(item.endDate) || item.startDate > item.endDate ||
      (item.venue !== null && typeof item.venue !== 'string') ||
      item.status !== status
    ) throw new Error('Invalid directory response');
    const tournament: PublicDirectoryTournamentV1 = {
      code: item.code,
      name: item.name,
      startDate: item.startDate,
      endDate: item.endDate,
      venue: item.venue,
      status,
    };
    if (!query.includeRegistration) return tournament;

    const { dates, registrationOpen, schedulePublished } = item;
    if (!Array.isArray(dates) || !dates.every(date) || dates.length === 0 ||
        dates[0] !== tournament.startDate || dates.at(-1) !== tournament.endDate ||
        dates.some((day, index) => index > 0 && day <= dates[index - 1]) ||
        (item.introPath !== null && item.introPath !== introPath(tournament.code)) ||
        typeof registrationOpen !== 'boolean' || typeof schedulePublished !== 'boolean' ||
        (registrationOpen && item.introPath === null) ||
        (!schedulePublished && (!registrationOpen || status !== 'upcoming'))
    ) throw new Error('Invalid directory response');
    return { ...tournament, dates, introPath: item.introPath, registrationOpen, schedulePublished };
  });
  const nextOffset = raw.nextOffset;
  if (nextOffset !== null && (
    !Number.isSafeInteger(nextOffset) || tournaments.length !== query.limit ||
    nextOffset !== query.offset + tournaments.length || (nextOffset as number) > DIRECTORY_MAX_OFFSET
  )) throw new Error('Invalid directory response');

  return { contractVersion: 1, timeZone: 'Asia/Taipei', tournaments, nextOffset: nextOffset as number | null };
}
