import type { MatchRow } from '@participant/model/view';
import {
  buildMatchViews, dayLocalMinute, type MatchView, type ScheduleSelection,
} from '@/app/(app)/t/[id]/schedule/model';
import { formatClockMinute } from '@/lib/clock-text';
import { shortDateWithWeekday } from '@/lib/divisions/board';
import type { Division, EventDay, EventSchedule } from '@/lib/divisions/types';
import { resolveOrganizerDivision, scheduleViewKind } from '@/lib/organizer-flow';
import { isBracketKey } from './bracket';
import { calendarDateFromTimestamp } from './mapping';
import { planPropagation } from './propagate';
import { eventMinute, findScheduleConflicts, playMinutes, type ScheduleConflictDetail } from './schedule';
import { eventDayOffsets, type MatchRecord, type StageRecord } from './types';

type Query = { [key in 'view' | 'd' | 'stage' | 'day']?: string | string[] };
type OrderedStage = Pick<StageRecord, 'id' | 'name' | 'stageOrder' | 'divisionId'>;

export function scheduleViewDivisionOrder(value: Query['d']) {
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

export function parseScheduleView(query: Query, divisions: readonly Pick<Division, 'id' | 'divisionOrder'>[],
  days: readonly Pick<EventDay, 'dayOrder'>[], stages: readonly OrderedStage[],
) {
  const divisionId = resolveOrganizerDivision('', scheduleViewDivisionOrder(query.d), divisions);
  const divisionOrder = divisions.find(division => division.id === divisionId)?.divisionOrder ?? null;
  const view = scheduleViewKind(query.view, divisionId !== null);
  const dayIndex = days.length === 0 ? null
    : Math.max(0, days.findIndex(day => view === 'table' && String(day.dayOrder) === query.day));
  const listDayOrder = view === 'list' ? days.find(day => String(day.dayOrder) === query.day)?.dayOrder : undefined;
  const stageOptions = view === 'bracket' ? stages.filter(stage => stage.divisionId === divisionId)
    .sort((a, b) => a.stageOrder - b.stageOrder) : [];
  const stage = stageOptions.find(stage => String(stage.stageOrder) === query.stage) ?? stageOptions[0] ?? null;
  return {
    view, divisionId, stage, stageOptions, listDayOrder,
    selection: { divisionOrder, dayIndex, dayOrder: dayIndex === null ? null : days[dayIndex].dayOrder },
  };
}

export type ScheduleViewSelection = ReturnType<typeof parseScheduleView>;

export function scheduleMatchLabel(matchNo: number | string | null): string | null {
  if (matchNo === null) return null;
  return `#${typeof matchNo === 'number' ? matchNo : matchNo.replace(/^場次 /, '')}`;
}

function scheduleTeamLabel(name: string, teamId: string | null, printSource: string | null | undefined) {
  if (teamId !== null) return name;
  // A pending draw has a concrete slot even when the screen label repeats for several teams.
  return printSource?.startsWith('籤位 ') ? printSource : name;
}

export function scheduleCard(view: MatchView, showDivision: boolean) {
  const { status, scoreA, scoreB } = view.scoreEntry;
  const matchState = status === 'playing' ? '進行中' : status === 'done' ? '已完賽' : null;
  const showScores = matchState !== null && (scoreA !== null || scoreB !== null);
  const number = scheduleMatchLabel(view.matchNo);
  const round = isBracketKey(view.matchKey) ? view.printTitle?.round : null;
  const roundTitle = view.matchKey.startsWith('se:') && round === '冠軍賽' ? '決賽' : round;
  return {
    number,
    title: [number, showDivision ? view.divisionName : null].filter(Boolean).join(' '),
    round: roundTitle ? `${view.stageName} · ${roundTitle}` : `${view.stageName} ${view.label.replaceAll(' · ', ' ')}`,
    teamA: scheduleTeamLabel(view.teamA, view.scoreEntry.teamAId, view.printSources?.a),
    teamB: scheduleTeamLabel(view.teamB, view.scoreEntry.teamBId, view.printSources?.b),
    scoreA: showScores ? scoreA : null,
    scoreB: showScores ? scoreB : null,
    state: matchState,
    status,
    conflicted: view.conflicted,
  };
}

export function roundRobinMatchDetail(row: Pick<MatchRow, 'matchNo' | 'a' | 'b' | 'courtName' | 'time' | 'badge' | 'score'>) {
  const bye = row.badge === 'bye';
  return {
    title: scheduleMatchLabel(row.matchNo) ?? (bye ? '輪空' : '場次'),
    court: bye ? '不佔用場地' : row.courtName,
    time: bye ? '不佔用時間' : row.time === '時間待定' ? '尚未排定時間' : row.time,
    teamA: row.a.hint ?? row.a.name,
    teamB: row.b.hint ?? row.b.name,
    score: row.badge === 'playing' || row.badge === 'done' ? row.score : null,
  };
}

type MinuteGroup = {
  kind: 'matches'; key: string; minute: number | null; clock: string;
  matches: MatchView[]; estimated: boolean; occupiedCourts: number[];
};
type BreakGroup = { kind: 'break'; key: string; minute: number; clock: string; label: string };
type ListDay = { key: string; label: string; count: number; groups: (MinuteGroup | BreakGroup)[] };

function orderMatches(a: MatchView, b: MatchView) {
  return (a.court ?? Infinity) - (b.court ?? Infinity) || (a.matchNo ?? Infinity) - (b.matchNo ?? Infinity);
}

function minuteGroups(rows: readonly MatchView[]) {
  const groups = new Map<number, MatchView[]>();
  for (const match of rows) {
    if (match.minute === null) continue;
    const group = groups.get(match.minute) ?? [];
    group.push(match);
    groups.set(match.minute, group);
  }
  return [...groups].sort(([left], [right]) => left - right)
    .map(([minute, matches]) => ({ minute, clock: formatClockMinute(dayLocalMinute(minute)), matches: matches.sort(orderMatches) }));
}

function conflictsFor(rows: readonly MatchView[], conflicts: readonly ScheduleConflictDetail[]) {
  const refs = new Set(rows.map(match => match.ref));
  return conflicts.filter(conflict => conflict.refs.some(ref => refs.has(ref)));
}

function courtOccupancy(rows: readonly MatchView[], stageById: ReadonlyMap<string, StageRecord>) {
  const starts = rows.flatMap(match => {
    const stage = stageById.get(match.stageId);
    if (!stage || match.court === null || match.minute === null) return [];
    return [{ court: match.court, start: match.minute, end: match.minute + playMinutes(stage) }];
  }).sort((a, b) => a.start - b.start);
  const ends = new Map<number, number>();
  let next = 0;
  const occupancy = new Map<number, number[]>();
  const minutes = [...new Set(rows.flatMap(({ minute }) => minute === null ? [] : [minute]))].sort((a, b) => a - b);
  for (const minute of minutes) {
    while (next < starts.length && starts[next].start <= minute) {
      const { court, end } = starts[next++];
      ends.set(court, Math.max(ends.get(court) ?? -Infinity, end));
    }
    occupancy.set(minute, [...ends].filter(([, end]) => end > minute).map(([court]) => court).sort((a, b) => a - b));
  }
  return occupancy;
}

export function buildScheduleInspection(input: {
  stages: readonly StageRecord[];
  matches: readonly MatchRecord[];
  teamNames: ReadonlyMap<string, string>;
  resources: EventSchedule;
}, selection: ScheduleSelection) {
  const { resources, stages, matches, teamNames } = input;
  const { days, divisions, courts } = resources;
  const eventDate = days[0]?.date ?? null;
  const conflicts = findScheduleConflicts({ stages, matches, resources, divisions, eventDate, teamNames },
    { includeCourtBuffer: true, includeTeamBuffer: true });
  const rows = buildMatchViews({
    stages, matches, teamNames, eventDate, divisions,
    conflictRefs: new Set(conflicts.flatMap(conflict => conflict.refs)),
    voided: new Set(planPropagation(stages, matches).voided),
  });
  const visible = (match: MatchView) => selection.divisionOrder === null || match.divisionOrder === selection.divisionOrder;
  const focused = rows.filter(visible);
  const byes = focused.filter(match => match.walkover);
  const playable = rows.filter(match => !match.walkover);
  const stageById = new Map(stages.map(stage => [stage.id, stage]));
  const records = new Map(matches.map(match => [match.id, match]));
  const dayIndexByDate = new Map(days.map(({ date }, index) => [date, index]));
  const matchDates = new Map(matches.flatMap(({ id, scheduledAt }) => scheduledAt === null
    || !Number.isFinite(Date.parse(scheduledAt)) ? [] : [[id, calendarDateFromTimestamp(scheduledAt)] as const]));
  const matchDays = new Map([...matchDates].map(([id, date]) => [id, dayIndexByDate.get(date)] as const));
  const roundKey = (row: MatchView) => JSON.stringify([row.stageId, row.roundNo, records.get(row.id)?.groupNo]);
  const rounds = new Map<string, Set<number | null | undefined>>();
  for (const row of playable) {
    if (row.reserved) continue;
    const key = roundKey(row);
    const indexes = rounds.get(key) ?? new Set();
    // A stored date outside the event is evidence against using a default day.
    indexes.add(matchDays.has(row.id) ? matchDays.get(row.id) ?? null : undefined);
    rounds.set(key, indexes);
  }
  const byeDay = (bye: MatchView) => {
    const indexes = rounds.get(roundKey(bye));
    if (indexes && (indexes.size > 1 || !indexes.has(undefined))) {
      return indexes.size === 1 ? [...indexes][0] ?? undefined : undefined;
    }
    const division = divisions.find(entry => entry.id === stageById.get(bye.stageId)?.divisionId);
    return division?.dayIndexes.length === 1 && days[division.dayIndexes[0]] ? division.dayIndexes[0] : undefined;
  };
  const byeDays = new Map(byes.map(bye => [bye.id, byeDay(bye)]));
  const occupancy = courtOccupancy(playable, stageById);
  const courtColumns = [...courts].sort((a, b) => a.courtNo - b.courtNo);
  const knownCourts = new Set(courtColumns.map(court => court.courtNo));
  const dayOffsets = eventDayOffsets(days);
  const tableByDay = days.map((day, index) => {
    const offset = dayOffsets[index];
    const matches = playable.filter(match => matchDays.get(match.id) === index);
    const visibleMatches = matches.filter(visible);
    const printRows = rows.filter(match => match.walkover ? byeDays.get(match.id) === index
      : records.get(match.id)?.scheduledAt === null || matchDays.get(match.id) === index);
    const slots = minuteGroups(matches.filter(match => match.court !== null && knownCourts.has(match.court)))
      .map(({ minute, clock, matches }) => ({
        minute, clock, estimated: matches.some(match => visible(match) && !match.exactTime),
        occupiedCourts: occupancy.get(minute) ?? [],
        cells: courtColumns.map(court => matches.filter(match => match.court === court.courtNo && visible(match))),
      }));
    return {
      slots,
      unplaced: visibleMatches.filter(match => match.court === null || !knownCourts.has(match.court)),
      printRows,
      listPrintRows: index === 0 ? printRows : printRows.filter(match =>
        match.walkover || records.get(match.id)?.scheduledAt !== null),
      conflicts: conflictsFor(printRows.filter(visible), conflicts),
      list: {
        key: day.id, label: shortDateWithWeekday(day.date), count: visibleMatches.length,
        groups: [
          ...minuteGroups(visibleMatches).map(group => ({
            ...group, kind: 'matches' as const, key: `m-${group.minute}`,
            estimated: group.matches.some(match => !match.exactTime), occupiedCourts: occupancy.get(group.minute) ?? [],
          })),
          ...day.breaks.map((period, index) => ({
            kind: 'break' as const, key: `b-${index}`,
            minute: offset + period.startMinute,
            clock: `${formatClockMinute(period.startMinute)}–${formatClockMinute(period.startMinute + period.durationMinutes)}`,
            label: period.label?.trim() || '休息',
          })),
        ].sort((a, b) => a.minute - b.minute || Number(a.kind === 'matches') - Number(b.kind === 'matches')),
      } satisfies ListDay,
    };
  });
  const unplaced = playable.filter(match => visible(match) && matchDays.get(match.id) === undefined);
  const outsidePrintRows = new Map<string, MatchView[]>();
  for (const match of unplaced) {
    const date = matchDates.get(match.id);
    const timestamp = records.get(match.id)?.scheduledAt;
    if (date === undefined || !timestamp) continue;
    const group = outsidePrintRows.get(date) ?? [];
    group.push(match.minute === null ? { ...match, minute: eventMinute(timestamp, date) } : match);
    outsidePrintRows.set(date, group);
  }
  const list: ListDay[] = tableByDay.map(day => day.list);
  if (unplaced.length > 0) list.push({
    key: 'unplaced', label: '尚未排定時間', count: unplaced.length,
    groups: [{ kind: 'matches', key: 'unplaced', minute: null, clock: '', matches: [...unplaced].sort(orderMatches),
      estimated: false, occupiedCourts: [] }],
  });
  return {
    byes, courts: courtColumns, hasMatches: focused.length > 0,
    tableByDay, unplaced, list, undatedPrintByes: byes.filter(bye => byeDays.get(bye.id) === undefined),
    undatedPrintMatches: days.length === 0 ? unplaced.filter(match => records.get(match.id)?.scheduledAt === null) : [],
    outsidePrintDays: [...outsidePrintRows].sort(([a], [b]) => a.localeCompare(b))
      .map(([date, printRows]) => ({ date, printRows })),
    conflicts: conflictsFor(focused, conflicts),
  };
}

export type ScheduleInspection = ReturnType<typeof buildScheduleInspection>;
