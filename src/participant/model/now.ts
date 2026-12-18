/**
 * 「現在」分頁（App 1.1.0 S4）：規則對齊網頁 `selectPublicNowRounds` 與 `boardProgress`。
 *
 * - 進行中：雙方已知、狀態 `playing` 的每一場，依場地。
 * - 接下來已排定的場次：雙方已知、有場地與時間、還沒開始的場次中，最早時段的每一場，依場地。
 *   前一時段沒打的場次也算在最早時段——「接下來打什麼」的老實答案。
 * - 瑞士待配對：每個瑞士階段最早一輪尚未配對的預留時段。
 * - 全部結束：每一場要打的比賽都有比分（輪空、不用打不算；還有未配對的瑞士制預留時段就不算結束）。
 *
 * 每區段追蹤隊伍置頂，其餘維持場地順序；不推導任何名次。
 */
import type { PublicMatchV1, PublicTournamentV1 } from '@contract/v1';
import { stageGroupLabel } from './group-label';
import { dateKey, formatClock, formatDay } from './format';
import { buildLookup, matchRow, matchRowTitle, type Lookup, type MatchRow } from './view';

export type NowState = 'live' | 'complete' | 'waiting' | 'empty';
export const NOW_NEXT_TITLE = '接下來已排定的場次';

export interface NowRounds {
  state: NowState;
  now: NowMatchRow[];
  next: NowMatchRow[];
  /** 組別（適用時）、比賽日期與時段。 */
  nextWhen: string | null;
  pendingSwiss?: PendingSwissRound[];
  nextSlot?: NowSlot;
}

export type NowMatchRow = MatchRow & { lineContext: string };

export interface PendingSwissRound {
  stageId: string;
  title: string;
  when: string;
}

export interface NowSlot {
  scheduledAt: string;
  date: string;
  dayOrder: number | undefined;
  divisionName: string | null;
  clock: string;
  estimated: boolean;
  mixedPrecision: boolean;
}

type NowSchedule = Pick<PublicTournamentV1['schedule'], 'days' | 'divisions'>;
type NowCalendar = {
  days: readonly Pick<NowSchedule['days'][number], 'date' | 'dayOrder'>[];
  divisions: readonly Pick<NowSchedule['divisions'][number], 'id' | 'name'>[];
  stages: readonly Pick<PublicTournamentV1['stages'][number], 'id' | 'divisionId' | 'format'>[];
  timeZone: string;
};
type ScheduledMatch = Pick<PublicMatchV1, 'scheduledAt' | 'exactTime' | 'stageId'>;
type Reservation = Pick<PublicMatchV1, 'scheduledAt' | 'stageId' | 'roundNo' | 'status'> & {
  reserved?: boolean;
  voided?: boolean;
  actualStartedAt?: string | null;
};

/** 比賽列與賽程篩選共用同階段的小組名稱。 */
export function matchGroupLabel(snapshot: PublicTournamentV1, match: PublicMatchV1): string | null {
  return stageGroupLabel(snapshot, match.stageId, match.groupNo);
}

/** 精簡列顯示場次標題；競賽組別只在多組別賽事顯示。 */
export function matchLineContext(snapshot: PublicTournamentV1, match: PublicMatchV1, lookup: Lookup = buildLookup(snapshot)): string {
  const stage = lookup.stages.get(match.stageId);
  const division = lookup.multiDivision && stage ? lookup.divisions.get(stage.divisionId) : null;
  return [division, matchRowTitle(lookup, match).title].filter(Boolean).join(' · ');
}

function time(match: Pick<ScheduledMatch, 'scheduledAt'>): number {
  const timestamp = match.scheduledAt === null ? NaN : Date.parse(match.scheduledAt);
  return Number.isFinite(timestamp) ? timestamp : Infinity;
}

const court = (m: PublicMatchV1) => m.courtNo ?? Number.POSITIVE_INFINITY;

function byCourt(a: PublicMatchV1, b: PublicMatchV1): number {
  const placedTime = (match: PublicMatchV1) => match.scheduledAt ? Date.parse(match.scheduledAt) : Infinity;
  return court(a) - court(b) || placedTime(a) - placedTime(b) || a.id.localeCompare(b.id);
}

/** 雙方都是名單上的隊伍，而且是一場要打的比賽。 */
function ready(lookup: Lookup, m: PublicMatchV1): boolean {
  return (
    !m.reserved &&
    !m.bye &&
    !m.voided &&
    m.teamAId !== null &&
    m.teamBId !== null &&
    lookup.teams.has(m.teamAId) &&
    lookup.teams.has(m.teamBId)
  );
}

function eventDayOrder(date: string, days: NowCalendar['days']): number | undefined {
  return days.length > 1 ? days.find((day) => day.date === date)?.dayOrder : undefined;
}

function dayLabel(date: string, order: number | undefined): string {
  return [order === undefined ? null : `第 ${order} 天`, formatDay(date)].filter(Boolean).join(' · ');
}

export function formatNowSlot(slot: NowSlot): string {
  return [
    slot.divisionName,
    dayLabel(slot.date, slot.dayOrder),
    slot.estimated ? `約 ${slot.clock}` : slot.clock,
  ].filter(Boolean).join(' · ');
}

/** Only mixed slots need extra timing information on an individual row. */
export function nextMatchLineContext(row: NowMatchRow, slot: NowSlot | undefined): string {
  return slot?.mixedPrecision && row.time.startsWith('約 ')
    ? [row.time, row.lineContext].filter(Boolean).join(' · ')
    : row.lineContext;
}

/** Caller supplies ready, unstarted matches. Slot equality uses their timestamps. */
export function selectEarliestNowSlot<T extends ScheduledMatch>(ready: readonly T[], calendar: NowCalendar): {
  matches: T[];
  slot?: NowSlot;
} {
  const first = Math.min(...ready.map(time));
  if (!Number.isFinite(first)) return { matches: [] };
  const matches = ready.filter((match) => time(match) === first);
  const scheduledAt = new Date(first).toISOString();
  const date = dateKey(scheduledAt, calendar.timeZone);
  const clock = formatClock(scheduledAt, calendar.timeZone);
  if (date === null || clock === null) return { matches };
  const divisionsByStage = new Map(calendar.stages.map((stage) => [stage.id, stage.divisionId]));
  const divisionIds = new Set(matches.map((match) => divisionsByStage.get(match.stageId)));
  const divisionName = calendar.divisions.length > 1 && divisionIds.size === 1
    ? calendar.divisions.find((division) => divisionIds.has(division.id))?.name ?? null
    : null;
  const estimated = matches.every((match) => !match.exactTime);
  return {
    matches,
    slot: {
      scheduledAt,
      date,
      dayOrder: eventDayOrder(date, calendar.days),
      divisionName,
      clock,
      estimated,
      mixedPrecision: !estimated && matches.some((match) => !match.exactTime),
    },
  };
}

export function selectPendingSwiss(matches: readonly Reservation[], calendar: NowCalendar): PendingSwissRound[] {
  const earliestByStage = new Map<string, Reservation>();
  for (const match of matches) {
    if (!match.reserved || match.voided || match.status !== 'pending' || match.actualStartedAt != null ||
      !Number.isInteger(match.roundNo) || match.roundNo < 1) continue;
    const earliest = earliestByStage.get(match.stageId);
    if (earliest === undefined || match.roundNo < earliest.roundNo ||
      (match.roundNo === earliest.roundNo && time(match) < time(earliest))) {
      earliestByStage.set(match.stageId, match);
    }
  }

  return calendar.stages.flatMap((stage) => {
    const match = earliestByStage.get(stage.id);
    if (stage.format !== 'swiss' || match === undefined) return [];
    const division = calendar.divisions.length > 1
      ? calendar.divisions.find((item) => item.id === stage.divisionId)?.name
      : undefined;
    const date = dateKey(match.scheduledAt, calendar.timeZone);
    const clock = formatClock(match.scheduledAt, calendar.timeZone);
    return [{
      stageId: stage.id,
      title: [division, `第 ${match.roundNo} 輪待配對`].filter(Boolean).join(' · '),
      when: date && clock
        ? `${dayLabel(date, eventDayOrder(date, calendar.days))} · 預留時段 ${clock}`
        : '時間待定',
    }];
  });
}

/** 同網頁 `boardProgress().complete`。 */
export function allFinished(matches: readonly PublicMatchV1[], standings: PublicTournamentV1['results']['standings'] = []): boolean {
  if (standings.some(table => table.provisional === true)) return false;
  const playable = matches.filter((m) => !m.voided && !m.reserved && !m.bye && (m.courtNo !== null || m.scheduledAt !== null));
  const unpaired = matches.some((m) => !m.voided && m.reserved);
  return (
    playable.length > 0 &&
    playable.every((m) => m.status === 'done' && m.scoreA !== null && m.scoreB !== null) &&
    !unpaired
  );
}

export function selectNowRounds(
  snapshot: PublicTournamentV1,
  lookup: Lookup = buildLookup(snapshot),
  followed: ReadonlySet<string> = new Set(),
): NowRounds {
  const { matches, timeZone } = snapshot;
  const marked = (m: PublicMatchV1) => (m.teamAId !== null && followed.has(m.teamAId)) || (m.teamBId !== null && followed.has(m.teamBId));
  const byFollowedCourt = (a: PublicMatchV1, b: PublicMatchV1) => Number(marked(b)) - Number(marked(a)) || byCourt(a, b);
  const row = (m: PublicMatchV1): NowMatchRow => ({ ...matchRow(lookup, m, timeZone), lineContext: matchLineContext(snapshot, m, lookup) });
  const now = matches.filter((m) => ready(lookup, m) && m.status === 'playing').sort(byFollowedCourt);
  const waiting = matches.filter(
    (m) => ready(lookup, m) && m.status === 'pending' && m.courtNo !== null,
  );
  const calendar = { ...snapshot.schedule, stages: snapshot.stages, timeZone };
  const { matches: next, slot: nextSlot } = selectEarliestNowSlot(waiting, calendar);
  const pendingSwiss = selectPendingSwiss(matches, calendar);

  const state: NowState =
    now.length > 0 || next.length > 0 ? 'live' : allFinished(matches, snapshot.results.standings) ? 'complete' : matches.length === 0 ? 'empty' : 'waiting';

  return {
    state,
    now: now.map(row),
    next: next.sort(byFollowedCourt).map(row),
    nextWhen: nextSlot ? formatNowSlot(nextSlot) : null,
    ...(nextSlot ? { nextSlot } : {}),
    ...(pendingSwiss.length > 0 ? { pendingSwiss } : {}),
  };
}
