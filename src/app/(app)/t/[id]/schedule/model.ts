/**
 * One row of `matches`, in the shape both views render.
 *
 * Built once on the server and handed to the grid and the list alike, so the two
 * cannot disagree about what a match is called, what time it reads as, or
 * whether it clashes. The alternative — each view deriving its own labels — is
 * how a wall chart and a clipboard end up disagreeing in front of a director.
 */

import type { MatchTitle } from '@participant/model/match-title';
import { stageMatchTitle } from '@/lib/public/match-title-meta';
import { formatClock } from '@/lib/stages/config';
import { clockFromTimestamp } from '@/lib/stages/mapping';
import { eventDayOffsets } from '@/lib/stages/types';
import type { Division, EventDay } from '@/lib/divisions/types';
import { describeStageMatchKey, groupLetter, matchNumberLabel } from '@/lib/stages/labels';
import {
  derivePlaceholderLabels,
  eventMinute,
  formatScheduledTime,
  isUnplayed,
  matchRef,
  type PlaceholderLabels,
} from '@/lib/stages/schedule';
import {
  availabilityOf,
  priorStageFor,
  type MatchAvailability,
} from '@/lib/stages/scoring';
import type { EndScore } from '@/lib/stages/results';
import { hasSwissReservationShape } from '@/lib/stages/swiss';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { StatusKey } from '@/lib/ui/status';
import { overdueWindow, startTiming, type OverdueWindow, type StartTiming, type StartTimingInput } from '@/lib/ui/start-timing';

export type StatusTone = 'neutral' | 'success' | 'info' | 'warning';

export interface MatchView {
  id: string;
  /** `matchRef(stageId, matchKey)` — what conflicts are reported against. */
  ref: string;
  stageId: string;
  matchKey: string;
  stageName: string;
  matchNo: number | null;
  matchNoLabel: string | null;
  /** The trusted division metadata carried by the match's stage. */
  divisionOrder: number | null;
  divisionName: string | null;
  /** A compact label used where multiple divisions share one schedule. */
  divisionLabel: string | null;
  roundNo: number;
  /** Where it sits in its stage: `A 組 · 第 1 輪`, `勝部 · 第 2 輪 第 1 場`. */
  label: string;
  /** The same, prefixed with the stage, for anywhere the stage is not obvious. */
  fullLabel: string;
  /** O5 title for the printed schedule. */
  printTitle?: MatchTitle;
  teamA: string;
  teamB: string;
  /** Paper labels for empty sides, resolved from the same bracket graph as the screen labels. */
  printSources?: PlaceholderLabels;
  /** `X 輪空，直接晉級`, for a match nobody plays. */
  byeLine: string;
  status: string;
  statusTone: StatusTone;
  /** Shared result-entry state, including direct prerequisites when waiting. */
  availability: MatchAvailability;
  /** Raw score state required by the shared atomic result-entry form. */
  scoreEntry: {
    teamAId: string | null;
    teamBId: string | null;
    mode: StageRecord['config']['time']['mode'];
    allowDraws?: boolean;
    pointsToWin: number;
    endsLimit: number;
    scoreA: number | null;
    scoreB: number | null;
    endScores: EndScore[] | null;
    status: MatchRecord['status'];
    actualStartedAt?: string | null;
  };
  conditional: boolean;
  /** A Swiss slot with a scheduled place that is not paired yet. */
  reserved: boolean;
  conflicted: boolean;
  /** True when neither a court nor a time was assigned: a walkover. */
  walkover: boolean;
  court: number | null;
  /** Minutes from midnight on the tournament's day, for ordering and bucketing. */
  minute: number | null;
  /** `10:30` or `約 10:30`. Null for a walkover. */
  timeLabel: string | null;
  actualClock: string | null;
  timing: StartTiming;
  overdueWindow: OverdueWindow | null;
  /** `HH:MM`, for the adjust dialog's time input. */
  startTime: string | null;
  exactTime: boolean;
}

export interface MatchViewInput {
  stages: readonly StageRecord[];
  matches: readonly (MatchRecord & { endScores?: EndScore[] | null })[];
  teamNames: ReadonlyMap<string, string>;
  eventDate: string | null;
  /** Trusted display metadata from the event schedule, keyed by id. */
  divisions?: readonly Pick<Division, 'id' | 'divisionOrder' | 'name'>[];
  /** Refs the conflict check flagged, so a row can mark itself. */
  conflictRefs: ReadonlySet<string>;
  /** Matches settled without play, such as an unnecessary reset final. */
  voided?: ReadonlySet<string>;
}

/** UI labels only; availability and result-entry data stay authoritative. */
export function matchStatusKey(view: MatchView): StatusKey {
  if (view.reserved) return 'hold';
  if (view.availability.kind === 'waiting') return 'wait';
  if (view.availability.kind === 'void') return 'nop';
  if (view.walkover || view.availability.kind === 'bye') return 'bye';
  if (view.availability.kind === 'done' || view.scoreEntry.status === 'done') return 'done';
  return view.scoreEntry.status === 'playing' ? 'live' : 'sched';
}

export function matchSettled(view: MatchView): boolean {
  const status = matchStatusKey(view);

  return status === 'done' || status === 'bye' || status === 'nop';
}

export function matchBadges(view: MatchView): StatusKey[] {
  return [
    ...(!view.exactTime && view.minute !== null ? ['est' as const] : []),
    ...(view.conditional ? ['cond' as const] : []),
    ...(view.conflicted ? ['conflict' as const] : []),
  ];
}

const DELETED_TEAM = '（已刪除的隊伍）';

function statusOf(
  match: MatchRecord,
  walkover: boolean,
  availability: MatchAvailability,
  reserved: boolean,
): { text: string; tone: StatusTone } {
  if (reserved) return { text: '預留時段', tone: 'neutral' };
  if (availability.kind === 'waiting') return { text: '等待結果', tone: 'warning' };
  if (availability.kind === 'void') return { text: '不用打', tone: 'neutral' };
  if (walkover) return { text: '輪空', tone: 'warning' };

  if (match.scoreA !== null && match.scoreB !== null) {
    return { text: `${match.scoreA} : ${match.scoreB}`, tone: 'success' };
  }

  if (match.status === 'playing') return { text: '進行中', tone: 'info' };
  if (match.status === 'done') return { text: '已結束', tone: 'success' };

  return { text: '未開始', tone: 'neutral' };
}

export function buildMatchViews(input: MatchViewInput, now: Date | null = null): MatchView[] {
  const stagesById = new Map(input.stages.map((stage) => [stage.id, stage]));
  const divisionsById = new Map((input.divisions ?? []).map((division) => [division.id, division]));
  const printLabels = new Map<string, PlaceholderLabels>();
  const placeholders = derivePlaceholderLabels(input.stages, input.matches, printLabels);
  const matchesByStage = new Map<string, MatchRecord[]>();

  for (const match of input.matches) {
    const stageMatches = matchesByStage.get(match.stageId);

    if (stageMatches === undefined) matchesByStage.set(match.stageId, [match]);
    else stageMatches.push(match);
  }
  const printTitles = new Map(input.stages.map((stage) =>
    [stage.id, stageMatchTitle(stage, matchesByStage.get(stage.id) ?? [], input.stages)]));

  return input.matches.map((match) => {
    const ref = matchRef(match.stageId, match.matchKey);
    const walkover = isUnplayed(match);
    const reserved = hasSwissReservationShape(match);
    const stage = stagesById.get(match.stageId);
    const division = stage === undefined ? undefined : divisionsById.get(stage.divisionId);
    const slots = placeholders.get(ref);

    /*
     * A null team column means one of three things and the schedule has to tell
     * them apart: a place in an earlier stage nobody has finished in yet
     * (`「預賽」第 1 名`, recovered from the draw), a bracket slot fed by a match
     * not yet played (`待定`), or the empty side of a walkover.
     */
    const nameOf = (teamId: string | null, placeholder: string | null): string => {
      if (teamId !== null) return input.teamNames.get(teamId) ?? DELETED_TEAM;

      return placeholder ?? '待定';
    };

    const teamA = nameOf(match.teamAId, slots?.a ?? null);
    const teamB = nameOf(match.teamBId, slots?.b ?? null);

    const label =
      stage?.format === 'group_double_elim' || match.groupNo === null
        ? describeStageMatchKey(match.matchKey, input.stages, match.stageId)
        : `${groupLetter(input.stages, match.stageId, match.groupNo)} 組 · 第 ${match.roundNo} 輪`;
    const matchNoLabel = matchNumberLabel(match.matchNo);

    const availability = availabilityOf({
      match,
      stageMatches: matchesByStage.get(match.stageId) ?? [],
      placeholders,
      priorStage: priorStageFor(input.stages, input.matches, stage),
      voided: input.voided,
    });
    const timingInput: StartTimingInput = {
      status: match.status,
      scheduledAt: match.scheduledAt,
      exactTime: match.exactTime,
      actualStartedAt: match.actualStartedAt ?? null,
      startable: availability.kind === 'ready',
      now,
    };

    const status = statusOf(match, walkover, availability, reserved);

    /*
     * Which side of a walkover advances.
     *
     * Not simply "the non-null team column": in a stage drawn against
     * placeholders both columns are null, and the side that walks over is the
     * one the draw put a placeholder in. Falling back to the column alone would
     * print a bare 輪空，直接晉級 for every bye in the finals and leave the
     * qualifier who gets the free pass unnamed.
     */
    const known = (teamId: string | null, placeholder: string | null): boolean =>
      teamId !== null || placeholder !== null;

    const present = known(match.teamAId, slots?.a ?? null)
      ? teamA
      : known(match.teamBId, slots?.b ?? null)
        ? teamB
        : null;

    return {
      id: match.id,
      ref,
      stageId: match.stageId,
      matchKey: match.matchKey,
      stageName: stage?.name ?? '（已刪除的階段）',
      matchNo: match.matchNo,
      matchNoLabel,
      divisionOrder: division?.divisionOrder ?? null,
      divisionName: division?.name ?? null,
      divisionLabel:
        stage === undefined
          ? null
          : division === undefined
            ? '組別（已刪除）'
            : `組別 ${division.divisionOrder} · ${division.name}`,
      roundNo: match.roundNo,
      label,
      fullLabel: [matchNoLabel, stage?.name, label].filter(Boolean).join(' · '),
      printTitle: printTitles.get(match.stageId)?.(match),
      teamA,
      teamB,
      printSources: printLabels.get(ref),
      // `輪空 vs 輪空` would be a fixture between two absences, so a walkover is
      // written as one phrase rather than as two sides.
      byeLine: present === null ? '輪空，直接晉級' : `${present} 輪空，直接晉級`,
      status: status.text,
      statusTone: status.tone,
      availability,
      scoreEntry: {
        teamAId: match.teamAId,
        teamBId: match.teamBId,
        mode: stage?.config.time.mode ?? 'open',
        ...(stage?.format === 'round_robin' && stage.config.allowDraws === true ? { allowDraws: true } : {}),
        pointsToWin: stage?.config.pointsToWin ?? 13,
        endsLimit: stage?.config.time.endsLimit ?? 0,
        scoreA: match.scoreA,
        scoreB: match.scoreB,
        endScores: match.endScores ?? null,
        status: match.status,
        actualStartedAt: match.actualStartedAt ?? null,
      },
      conditional: match.conditional,
      reserved,
      conflicted: input.conflictRefs.has(ref),
      walkover,
      court: match.courtNo,
      minute:
        match.scheduledAt === null || input.eventDate === null
          ? null
          : eventMinute(match.scheduledAt, input.eventDate),
      timeLabel: formatScheduledTime(match),
      actualClock:
        (match.status === 'playing' || match.status === 'done') && match.actualStartedAt
          ? clockFromTimestamp(match.actualStartedAt)
          : null,
      timing: startTiming(timingInput),
      overdueWindow: overdueWindow(timingInput),
      startTime:
        match.scheduledAt === null || input.eventDate === null
          ? null
          : formatClock(eventMinute(match.scheduledAt, input.eventDate)),
      exactTime: match.exactTime,
    };
  });
}

export interface ScheduleQuery {
  day?: unknown;
  d?: unknown;
}

export interface ScheduleSelection {
  /** Zero-based index into the trusted schedule.days array. */
  dayIndex: number | null;
  /** The trusted day_order used in navigation links. */
  dayOrder: number | null;
  /** The trusted division_order, or null for all divisions. */
  divisionOrder: number | null;
}

function strictOrder(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) return null;

  const value = Number(raw);

  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Resolve the two shareable schedule selectors without trusting URL ordering.
 * Arrays, malformed values and unknown orders intentionally fall back to the
 * first configured day and all divisions.
 */
export function parseScheduleSelection(
  query: ScheduleQuery,
  days: readonly Pick<EventDay, 'dayOrder'>[],
  divisions: readonly Pick<Division, 'divisionOrder'>[],
): ScheduleSelection {
  const firstDay = days[0];
  const requestedDay = strictOrder(query.day);
  const requestedDivision = strictOrder(query.d);
  const dayIsKnown = requestedDay !== null && days.some((day) => day.dayOrder === requestedDay);
  const divisionIsKnown =
    requestedDivision !== null &&
    divisions.some((division) => division.divisionOrder === requestedDivision);

  // Treat a malformed selector as a malformed selection as a whole. This keeps
  // a copied URL with an array or stale order deterministic: first day, all
  // divisions, rather than a half-applied focus.
  if (
    (query.day !== undefined && !dayIsKnown) ||
    (query.d !== undefined && !divisionIsKnown)
  ) {
    return {
      dayIndex: firstDay === undefined ? null : 0,
      dayOrder: firstDay?.dayOrder ?? null,
      divisionOrder: null,
    };
  }

  const dayIndex =
    requestedDay === null
      ? firstDay === undefined
        ? null
        : 0
      : days.findIndex((day) => day.dayOrder === requestedDay);
  const resolvedDayIndex = dayIndex === -1 ? (firstDay === undefined ? null : 0) : dayIndex;
  const selectedDay = resolvedDayIndex === null ? undefined : days[resolvedDayIndex];
  const knownDivision = requestedDivision === null ? null : requestedDivision;

  return {
    dayIndex: resolvedDayIndex,
    dayOrder: selectedDay?.dayOrder ?? null,
    divisionOrder: knownDivision,
  };
}

/** Preserve the opposite selector while constructing a shareable link. */
export function scheduleHref(
  basePath: string,
  selection: { dayOrder: number | null; divisionOrder: number | null },
): string {
  const query = new URLSearchParams();

  if (selection.dayOrder !== null) query.set('day', String(selection.dayOrder));
  if (selection.divisionOrder !== null) query.set('d', String(selection.divisionOrder));

  const encoded = query.toString();

  return encoded.length === 0 ? basePath : `${basePath}?${encoded}`;
}

/** Retain all unplaced/walkover rows while selecting placed rows by event day. */
export function selectScheduleDay<T extends Pick<MatchView, 'court' | 'minute'>>(
  views: readonly T[],
  selectedDate: string | null,
  eventDate: string | null,
): T[] {
  if (selectedDate === null || eventDate === null) return [...views];
  const [, start] = eventDayOffsets([{ date: eventDate }, { date: selectedDate }]);

  return views.filter(
    (view) =>
      view.court === null ||
      view.minute === null ||
      (view.minute >= start && view.minute < start + 1440),
  );
}

/** Convert an absolute event minute to the clock coordinate used by one day. */
export function dayLocalMinute(minute: number): number {
  return ((minute % 1440) + 1440) % 1440;
}

/** A placed match, i.e. one that belongs on the grid. */
export interface PlacedView extends MatchView {
  court: number;
  minute: number;
}

export function isPlacedView(view: MatchView): view is PlacedView {
  return view.court !== null && view.minute !== null;
}

export interface RoundGroup {
  stageId: string;
  stageName: string;
  roundNo: number;
  views: MatchView[];
}

/**
 * The list view's shape: stage, then round, then time.
 *
 * Stages keep their running order rather than being sorted by name — the day
 * runs in that order, and a referee reading down the page is reading forwards
 * through it. Within a round, an unplaced match sorts last, because there is no
 * clock to file it under.
 */
export function groupByStageAndRound(
  views: readonly MatchView[],
  stages: readonly StageRecord[],
): RoundGroup[] {
  const groups: RoundGroup[] = [];
  const index = new Map<string, RoundGroup>();

  for (const stage of [...stages].sort((x, y) => x.stageOrder - y.stageOrder)) {
    const rounds = new Set(
      views.filter((view) => view.stageId === stage.id).map((view) => view.roundNo),
    );

    for (const roundNo of [...rounds].sort((x, y) => x - y)) {
      const group: RoundGroup = { stageId: stage.id, stageName: stage.name, roundNo, views: [] };

      groups.push(group);
      index.set(`${stage.id}:${roundNo}`, group);
    }
  }

  for (const view of views) {
    index.get(`${view.stageId}:${view.roundNo}`)?.views.push(view);
  }

  for (const group of groups) {
    group.views.sort((x, y) => {
      if (x.minute !== y.minute) return (x.minute ?? Infinity) - (y.minute ?? Infinity);
      return (x.court ?? Infinity) - (y.court ?? Infinity);
    });
  }

  return groups.filter((group) => group.views.length > 0);
}
