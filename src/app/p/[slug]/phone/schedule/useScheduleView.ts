import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import type { PublicTournamentV1 } from '@contract/v1';
import { effectiveDivision, normalizeScheduleDivisionIds, toggleScheduleDivision } from '@participant/model/filter';
import {
  DEFAULT_SCHEDULE_FILTER,
  changeScheduleDivisions,
  defaultScheduleDay,
  filteredSchedule,
  effectiveScheduleStage,
  normalizeSchedulePreference,
  scheduleCourts,
  scheduleDays,
  scheduleGroups,
  scheduleStages,
  stageFirstDay,
  type ScheduleFilter,
  type ScheduleLine,
  type SchedulePreference,
} from '@participant/model/schedule-filter';
import { findFollowedTournament } from '@/lib/public/follows';
import { trustedFollowedTeamIds } from '@/lib/public/my-team';
import { useFollows } from '../../follow-store';
import { useClientNowMs } from '../device';
import { dateOfDayParam, dayParamOfDate, parseDayParam, withDayParam } from '../day-param';
import {
  parseScheduleFilter,
  readScheduleFilterRaw,
  saveScheduleFilter,
  serializeScheduleFilter,
  subscribeScheduleFilter,
} from './schedule-store';

export interface ScheduleSection {
  key: string;
  title: string;
  data: ScheduleLine[];
}

function scheduleDivisionIdsFromUrl(snapshot: PublicTournamentV1, sd: string | null): readonly string[] | null {
  if (sd === null) return null;
  if (sd === 'all') return [];
  const orders = new Set(sd.split(',').map(parseDayParam));
  return normalizeScheduleDivisionIds(snapshot, snapshot.schedule.divisions
    .filter(({ divisionOrder }) => orders.has(divisionOrder))
    .map(({ id }) => id));
}

function orderForDivision(snapshot: PublicTournamentV1, divisionId: string | null | undefined): string | null {
  const division = snapshot.schedule.divisions.find(({ id }) => id === divisionId);
  return division ? String(division.divisionOrder) : null;
}

/**
 * 賽程分頁的狀態（同 App `ScheduleTab` 加 `useSchedulePreference`）。
 * `sd` 是賽程的選擇，`d` 是跨分頁的單組選擇；比賽日只存在網址。
 * 伺服器與水合那一次用預設篩選，掛上之後才讀瀏覽器儲存，所以不會水合不一致。
 */
export function useScheduleView(snapshot: PublicTournamentV1, initialDivisionId: string | null = null, teamQuery = '') {
  const { code } = snapshot.tournament;
  const follows = useFollows();
  const nowMs = useClientNowMs(snapshot.readAt);
  const stored = findFollowedTournament(follows, code)?.teamIds;
  const followed = useMemo(
    () => new Set(trustedFollowedTeamIds(stored ?? [], snapshot.teams.map((team) => team.id))),
    [stored, snapshot.teams],
  );
  const router = useRouter();
  const searchParams = useSearchParams();
  const search = searchParams?.toString() ?? '';
  const sd = searchParams?.get('sd') ?? null;
  const raw = useSyncExternalStore(subscribeScheduleFilter, () => readScheduleFilterRaw(code), () => undefined);
  const legacyRaw = useSyncExternalStore(subscribeScheduleFilter, () => raw === null ? readScheduleFilterRaw(code, true) : null, () => null);
  const saved = useMemo(() => raw === null ? parseScheduleFilter(legacyRaw, true) : parseScheduleFilter(raw, false), [raw, legacyRaw]);
  const dParams = searchParams?.getAll('d') ?? [];
  const requestedD = dParams.length === 1 ? parseDayParam(dParams[0]) : null;
  const urlDivisionId = dParams.length === 0 ? initialDivisionId
    : snapshot.schedule.divisions.find(({ divisionOrder }) => divisionOrder === requestedD)?.id ?? null;
  const sharedId = effectiveDivision(snapshot, urlDivisionId);
  const urlD = orderForDivision(snapshot, sharedId);
  const normalized = useMemo(() => {
    const storedIds = normalizeScheduleDivisionIds(snapshot, saved?.divisionIds ?? []);
    const newShared = sharedId !== null && urlD !== saved?.linkedD && storedIds.length < 2;
    const ids = scheduleDivisionIdsFromUrl(snapshot, sd) ?? (newShared ? [sharedId] : storedIds);
    return changeScheduleDivisions(snapshot, {
      ...DEFAULT_SCHEDULE_FILTER, ...saved, divisionId: null, divisionIds: storedIds,
    }, ids);
  }, [snapshot, saved, sharedId, urlD, sd]);
  const divisionIds = normalized.divisionIds ?? [];
  // 沒有追蹤隊伍時，隱藏的開關不能讓整份列表消失。
  const pref = useMemo(
    () => (followed.size === 0 && normalized.followedOnly ? { ...normalized, followedOnly: false } : normalized),
    [normalized, followed.size],
  );

  const restoredD = sd === null && urlD === null && divisionIds.length === 1 ? orderForDivision(snapshot, divisionIds[0]) : null;
  const linkedD = urlD ?? restoredD ?? (sd === null ? saved?.linkedD ?? null : null);
  const normalizedKey = serializeScheduleFilter({ ...normalized, linkedD });
  // 點 chip 會在 Next 完成換頁前存選擇；舊網址上的 sd 此時不能寫回來。
  const navigatingFrom = useRef<string | null>(null);
  const replacing = useRef<string | null>(null);
  useEffect(() => {
    if (raw === undefined || navigatingFrom.current === search) return;
    navigatingFrom.current = null;
    if ((saved !== null || sd !== null || urlD !== null) && raw !== normalizedKey) saveScheduleFilter(code, normalizedKey);
    if (restoredD === null) {
      replacing.current = null;
      return;
    }
    const params = new URLSearchParams(search);
    params.set('d', restoredD);
    const href = `${window.location.pathname}?${params}${window.location.hash}`;
    if (replacing.current !== href) {
      replacing.current = href;
      router.replace(href, { scroll: false });
    }
  }, [code, saved, raw, sd, urlD, normalizedKey, restoredD, router, search]);

  // 比賽日：網址 `?day=`（賽事日的 dayOrder，日期待定是 `tbd`）。選了之後直接改網址（不重新請求頁面），不在可選日期裡就用預設。
  // 選的當下先記在這裡，等 Next 同步完網址再以網址為準。
  const urlDay = dateOfDayParam(snapshot, parseDayParam(searchParams?.get('day')));
  const [picked, setPicked] = useState<{ date: string | null; at: string } | null>(null);
  const ownDay: string | null | undefined = picked !== null && picked.at === search ? picked.date : urlDay;
  const stages = scheduleStages(snapshot, divisionIds);
  const groups = scheduleGroups(snapshot, effectiveScheduleStage(snapshot, divisionIds, pref.stageId));
  const days = scheduleDays(snapshot, divisionIds, pref.stageId);
  const courts = scheduleCourts(snapshot, divisionIds, pref.stageId);
  const day = ownDay !== undefined && days.includes(ownDay)
    ? ownDay
    : defaultScheduleDay(snapshot, divisionIds, pref.stageId, new Date(nowMs));
  function save(pref: SchedulePreference, linkedD: string | null) {
    const next = serializeScheduleFilter({ ...pref, linkedD });
    if (next !== raw) saveScheduleFilter(code, next);
  }
  function divisionLink(id: string | null) {
    const ids = toggleScheduleDivision(snapshot, divisionIds, id);
    const next = changeScheduleDivisions(snapshot, normalized, ids);
    const params = new URLSearchParams(search);
    params.set('view', 'schedule');
    const nextD = ids.length === 1 ? orderForDivision(snapshot, ids[0]) : urlD;
    if (nextD === null) params.delete('d');
    else params.set('d', nextD);
    if (ids.length === 1) params.delete('sd');
    else params.set('sd', ids.length === 0 ? 'all' : ids.map((id) => orderForDivision(snapshot, id)).join(','));
    const nextDays = scheduleDays(snapshot, ids, next.stageId);
    const keepDay = ownDay !== undefined && nextDays.includes(ownDay)
      || nextDays.includes(day) && day !== defaultScheduleDay(snapshot, ids, next.stageId, new Date(nowMs));
    const dayParam = keepDay ? dayParamOfDate(snapshot, day) : null;
    if (dayParam === null) params.delete('day');
    else params.set('day', String(dayParam));
    const query = params.toString();
    return {
      href: `?${query}`,
      onNavigate() {
        if (query !== search) navigatingFrom.current = search;
        save(next, nextD);
      },
    };
  }
  function selectDay(date: string | null) {
    const href = withDayParam(`${window.location.pathname}${window.location.search}`, dayParamOfDate(snapshot, date));
    const at = new URLSearchParams(href.split('?')[1] ?? '').toString();

    // 傳 null：帶 Next 自己的 state 時 Next 不會同步 useSearchParams。
    window.history.replaceState(null, '', `${href}${window.location.hash}`);
    setPicked({ date, at });
  }
  const { rows } = useMemo(
    () => filteredSchedule(snapshot, pref, day, followed, teamQuery),
    [snapshot, pref, day, followed, teamQuery],
  );
  const sections = useMemo(() => {
    const result: ScheduleSection[] = [];

    for (const row of rows) {
      const last = result[result.length - 1];

      if (last && last.title === row.time) last.data.push(row);
      else result.push({ key: row.id, title: row.time, data: [row] });
    }
    return result;
  }, [rows]);

  return {
    followed,
    divisionIds,
    divisionLink,
    pref,
    stages,
    groups,
    days,
    courts,
    day,
    sections,
    hasFilters: stages.length > 1 || groups.length > 1 || days.length > 1 || courts.length > 1 || followed.size > 0,
    empty: snapshot.matches.length === 0 ? '賽程尚未公布。' : '沒有符合篩選的場次。',
    change(patch: Partial<ScheduleFilter>) {
      const next = { ...normalized, ...patch };
      const nextDay = patch.stageId ? stageFirstDay(snapshot, patch.stageId) : undefined;

      save(normalizeSchedulePreference(snapshot, next), urlD);
      if (nextDay !== undefined) selectDay(nextDay);
    },
    setDay: selectDay,
  };
}
