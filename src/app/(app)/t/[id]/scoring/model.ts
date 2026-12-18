/**
 * The scoring page's rows, built once on the server.
 *
 * The same idea as the schedule's `model.ts`: every label a card shows is
 * derived here, so the list, the cards and the "not yet playable" section cannot
 * disagree about what a fixture is called or which side is which.
 *
 * Nothing here writes. What can be entered, and what happens when it is, lives
 * in `./actions.ts`; what may be entered lives in `@/lib/stages/scoring`.
 */

import type { TimeMode } from '@/lib/engine';
import type { Division } from '@/lib/divisions/types';
import { formatClock } from '@/lib/stages/config';
import { clockFromTimestamp } from '@/lib/stages/mapping';
import { describeStageMatchKey, matchNumberLabel } from '@/lib/stages/labels';
import { derivePlaceholderLabels, eventMinute, formatScheduledTime, matchRef } from '@/lib/stages/schedule';
import type { EndScore, ScoredMatchRecord } from '@/lib/stages/results';
import { isSwissReservation } from '@/lib/stages/swiss';
import {
  availabilityOf,
  compareByStart,
  positionLabel,
  priorStageFor,
  type MatchAvailability,
} from '@/lib/stages/scoring';
import type { MatchStatus, StageRecord } from '@/lib/stages/types';
import { isForfeitable } from './forfeit';

const DELETED_TEAM = '（已刪除的隊伍）';

export interface ScoreRow {
  id: string;
  stageId: string;
  matchKey: string;
  teamAId: string | null;
  teamBId: string | null;
  /** Trusted division metadata carried by the match's stage. */
  divisionId: string | null;
  divisionOrder: number | null;
  divisionName: string | null;
  /** A compact trusted label for the all-divisions view. */
  divisionLabel: string | null;
  stageName: string;
  stageOrder: number;
  matchNo: number | null;
  matchNoLabel: string | null;
  /** `A 組 · 第 1 輪`, `勝部 · 第 2 輪 第 1 場`. */
  label: string;
  fullLabel: string;
  teamA: string;
  teamB: string;
  /** `10:30` or `約 10:30`; null for a match with no time. */
  timeLabel: string | null;
  scheduledAt: string | null;
  exactTime: boolean;
  actualStartedAt: string | null;
  court: number | null;
  /** Minutes from midnight on the tournament's day, for ordering. */
  minute: number | null;
  mode: TimeMode;
  allowDraws?: boolean;
  pointsToWin: number;
  /** Effective winning score for a forfeit. Older fixtures can use pointsToWin. */
  forfeitWinScore?: number;
  /** Effective forfeiting score. Older fixtures can use 0. */
  forfeitLoseScore?: number;
  /** `ends` stages only. */
  endsLimit: number;
  scoreA: number | null;
  scoreB: number | null;
  endScores: EndScore[] | null;
  status: MatchStatus;
  conditional: boolean;
  availability: MatchAvailability;
}

export interface ScoreRowsInput {
  stages: readonly StageRecord[];
  matches: readonly ScoredMatchRecord[];
  teamNames: ReadonlyMap<string, string>;
  /** Trusted display metadata from the event schedule, keyed by id. */
  divisions?: readonly Pick<Division, 'id' | 'divisionOrder' | 'name'>[];
  eventDate: string | null;
  placeholders: ReadonlyMap<string, { a: string | null; b: string | null }>;
  /** `matchRef` values that are settled without being played. */
  voided: ReadonlySet<string>;
}

export function buildScoreRows(input: ScoreRowsInput): ScoreRow[] {
  const stagesById = new Map(input.stages.map((stage) => [stage.id, stage]));
  const divisionsById = new Map((input.divisions ?? []).map((division) => [division.id, division]));
  const matchesByStage = new Map<string, ScoredMatchRecord[]>();
  const scoringMatches = input.matches.filter((match) => !isSwissReservation(match));
  const placeholders = new Map(derivePlaceholderLabels(input.stages, scoringMatches));
  for (const [ref, labels] of input.placeholders) placeholders.set(ref, labels);

  for (const match of scoringMatches) {
    const stageMatches = matchesByStage.get(match.stageId);

    if (stageMatches === undefined) matchesByStage.set(match.stageId, [match]);
    else stageMatches.push(match);
  }

  return scoringMatches.map((match) => {
    const stage = stagesById.get(match.stageId);
    const division = stage === undefined ? undefined : divisionsById.get(stage.divisionId);
    const slots = placeholders.get(matchRef(match.stageId, match.matchKey));

    /*
     * A null team column reads as three different things and the referee has to
     * be able to tell them apart: a qualifying place from the previous stage, a
     * bracket slot whose feeder has not been played, or the empty side of a bye.
     * The first is recovered from the draw; the other two both read 待定 here
     * and are separated by the section the card lands in.
     */
    const nameOf = (teamId: string | null, placeholder: string | null): string =>
      teamId !== null ? (input.teamNames.get(teamId) ?? DELETED_TEAM) : (placeholder ?? '待定');

    const label =
      stage?.format === 'group_double_elim'
        ? describeStageMatchKey(match.matchKey, input.stages, match.stageId)
        : positionLabel(match, input.stages);
    const matchNoLabel = matchNumberLabel(match.matchNo);

    return {
      id: match.id,
      stageId: match.stageId,
      matchKey: match.matchKey,
      teamAId: match.teamAId,
      teamBId: match.teamBId,
      divisionId: stage?.divisionId ?? null,
      divisionOrder: division?.divisionOrder ?? null,
      divisionName: division?.name ?? null,
      divisionLabel:
        stage === undefined
          ? null
          : division === undefined
            ? '組別（已刪除）'
            : `組別 ${division.divisionOrder} · ${division.name}`,
      stageName: stage?.name ?? '（已刪除的階段）',
      stageOrder: stage?.stageOrder ?? 0,
      matchNo: match.matchNo,
      matchNoLabel,
      label,
      fullLabel: [matchNoLabel, stage?.name, label].filter(Boolean).join(' · '),
      teamA: nameOf(match.teamAId, slots?.a ?? null),
      teamB: nameOf(match.teamBId, slots?.b ?? null),
      timeLabel: formatScheduledTime(match),
      scheduledAt: match.scheduledAt,
      exactTime: match.exactTime,
      actualStartedAt: match.actualStartedAt ?? null,
      court: match.courtNo,
      minute:
        match.scheduledAt === null || input.eventDate === null
          ? null
          : eventMinute(match.scheduledAt, input.eventDate),
      mode: stage?.config.time.mode ?? 'open',
      ...(stage?.format === 'round_robin' && stage.config.allowDraws === true ? { allowDraws: true } : {}),
      pointsToWin: stage?.config.pointsToWin ?? 13,
      forfeitWinScore: stage?.config.forfeitWinScore ?? stage?.config.pointsToWin ?? 13,
      forfeitLoseScore: stage?.config.forfeitLoseScore ?? 0,
      endsLimit: stage?.config.time.endsLimit ?? 0,
      scoreA: match.scoreA,
      scoreB: match.scoreB,
      endScores: match.endScores,
      status: match.status,
      conditional: match.conditional,
      availability: availabilityOf({
        match,
        stageMatches: matchesByStage.get(match.stageId) ?? [],
        placeholders,
        priorStage: priorStageFor(input.stages, scoringMatches, stage),
        stages: input.stages,
        voided: input.voided,
      }),
    };
  });
}

export interface ScoreSections {
  /** Playable now, unfinished. Ordered so the next match to finish is first. */
  ready: ScoreRow[];
  /** Already recorded. Kept on the page because a referee mistypes. */
  done: ScoreRow[];
  /** Not playable yet, with the reason spelled out. */
  waiting: ScoreRow[];
  /** Nobody plays these; the side shown advances free. */
  byes: ScoreRow[];
  /** Settled without being played, because the stage ended first. */
  settled: ScoreRow[];
}

/**
 * Split the rows into the four things a referee does with them.
 *
 * Waiting matches are a section, not a filter. A director who cannot find a
 * fixture on this page has to be told it exists and what it is waiting for —
 * hiding it turns a scheduled dependency into a suspected bug.
 */
export function sectionScoreRows(rows: readonly ScoreRow[]): ScoreSections {
  const byStart = (x: ScoreRow, y: ScoreRow) => compareByStart(x, y);
  const byPosition = (x: ScoreRow, y: ScoreRow) =>
    x.stageOrder - y.stageOrder || byStart(x, y) || (x.label < y.label ? -1 : 1);

  return {
    ready: rows.filter((row) => row.availability.kind === 'ready').sort(byStart),
    done: rows.filter((row) => row.availability.kind === 'done').sort(byStart),
    waiting: rows.filter((row) => row.availability.kind === 'waiting').sort(byPosition),
    byes: rows.filter((row) => row.availability.kind === 'bye').sort(byPosition),
    settled: rows.filter((row) => row.availability.kind === 'void').sort(byPosition),
  };
}

export interface ScoringSelection {
  /** The trusted division selected by `?d=`, or null for all divisions. */
  division: Pick<Division, 'id' | 'divisionOrder' | 'name'> | null;
  divisionOrder: number | null;
}

function strictDivisionOrder(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) return null;

  const value = Number(raw);

  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Resolve the optional shareable scoring division without trusting URL data.
 * Arrays, malformed values and unknown orders intentionally mean all divisions.
 */
export function parseDivisionFocus(
  raw: unknown,
  divisions: readonly Pick<Division, 'id' | 'divisionOrder' | 'name'>[],
): Pick<Division, 'id' | 'divisionOrder' | 'name'> | null {
  const requestedOrder = strictDivisionOrder(raw);

  if (requestedOrder === null) return null;

  return divisions.find((division) => division.divisionOrder === requestedOrder) ?? null;
}

/** Parse the scoring page's optional `?d=<division_order>` selector. */
export function parseScoringSelection(
  query: { d?: unknown },
  divisions: readonly Pick<Division, 'id' | 'divisionOrder' | 'name'>[],
): ScoringSelection {
  const division = parseDivisionFocus(query.d, divisions);

  return { division, divisionOrder: division?.divisionOrder ?? null };
}

/** Build a shareable scoring URL while keeping the query value canonical. */
export function scoringHref(basePath: string, divisionOrder: number | null): string {
  return divisionOrder === null ? basePath : `${basePath}?d=${divisionOrder}`;
}

/** Stable same-page target for prerequisite links from locked fixtures. */
export function scoreMatchAnchor(stageId: string, matchKey: string): string {
  return `match-${stageId}-${matchKey.replaceAll(':', '-')}`;
}

/** `10:30 · 場地 2`, or as much of it as the match actually has. */
export function whenAndWhere(row: ScoreRow): string {
  return [row.timeLabel, row.court === null ? null : `場地 ${row.court}`]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

/** A start time as `HH:MM`, for anywhere a bare clock reads better. */
export function clockOf(row: ScoreRow): string | null {
  return row.minute === null ? null : formatClock(row.minute);
}

/** `場次 N` as shown everywhere on the scoring page. */
export function scoreMatchLabel(row: Pick<ScoreRow, 'matchNo' | 'matchNoLabel'>): string {
  return row.matchNo == null ? '場次 未編號' : row.matchNoLabel ?? `場次 ${row.matchNo}`;
}

/** The recorded start as `HH:MM` in Asia/Taipei; keep the raw timestamp for CAS. */
export function actualClockOf(row: Pick<ScoreRow, 'actualStartedAt'>): string | null {
  return row.actualStartedAt === null ? null : clockFromTimestamp(row.actualStartedAt);
}

// Display-only helpers. Keep the original rows (including CAS fields) intact.
export type ScoreStatusFilter = 'all' | 'live' | 'sched' | 'done' | 'wait';

export function scoreRowStatus(row: ScoreRow): 'live' | 'sched' | 'done' | 'wait' | 'bye' | 'nop' {
  switch (row.availability.kind) {
    case 'ready': return row.status === 'playing' ? 'live' : 'sched';
    case 'done': return 'done';
    case 'waiting': return 'wait';
    case 'bye': return 'bye';
    case 'void': return 'nop';
  }
}

export function canScoreRow(row: ScoreRow): boolean {
  return (row.availability.kind === 'ready' || row.availability.kind === 'done')
    && row.teamAId !== null && row.teamBId !== null;
}

/**
 * The desk shares the pending/playing forfeit rule with the server action.
 */
export function canForfeitRow(row: ScoreRow): boolean {
  return row.availability.kind === 'ready' && isForfeitable(row);
}

export function sortScoreRows(rows: readonly ScoreRow[]): ScoreRow[] {
  return [...rows].sort((a, b) => (a.matchNo ?? Infinity) - (b.matchNo ?? Infinity)
    || a.id.localeCompare(b.id));
}

/** eventMinute already uses the tournament's time zone, including day offsets. */
export function scoreRowDate(row: ScoreRow, eventDate: string | null): string | null {
  if (row.minute === null || eventDate === null) return null;
  const date = new Date(`${eventDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + Math.floor(row.minute / 1440));
  return date.toISOString().slice(0, 10);
}

export function scoreDateLabel(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  return `${day.getUTCMonth() + 1}/${day.getUTCDate()}（${'日一二三四五六'[day.getUTCDay()]}）`;
}

export function initialScoreDay(rows: readonly ScoreRow[], eventDate: string | null, divisionId: string, days: readonly string[]): string {
  const scoped = rows.filter((row) => !divisionId || row.divisionId === divisionId);
  const dates = scoped.map((row) => scoreRowDate(row, eventDate));
  return dates.filter((date) => date !== null).sort()[0]
    ?? (dates.includes(null) ? 'unscheduled' : [...days].sort()[0] ?? '');
}

export function filterScoreRows(rows: readonly ScoreRow[], filters: {
  day?: string;
  eventDate?: string | null;
  divisionId?: string;
  query?: string;
  status?: ScoreStatusFilter;
}): ScoreRow[] {
  const query = filters.query?.trim().toLocaleLowerCase() ?? '';
  return sortScoreRows(rows.filter((row) =>
    (!filters.day || (scoreRowDate(row, filters.eventDate ?? null) ?? 'unscheduled') === filters.day)
    && (!filters.divisionId || row.divisionId === filters.divisionId)
    && (!filters.status || filters.status === 'all' || scoreRowStatus(row) === filters.status)
    && (!query || String(row.matchNo ?? '').includes(query)
      || `場次 ${row.matchNo ?? '未編號'}`.includes(query)
      || row.teamA.toLocaleLowerCase().includes(query) || row.teamB.toLocaleLowerCase().includes(query)),
  ));
}

export interface ScoreTimeSegment {
  key: string;
  minute: number | null;
  rows: ScoreRow[];
  current: boolean;
  liveCount: number;
  doneCount: number;
}

/** Contiguous segments preserve match-number order even after a time adjustment. */
export function groupScoreRows(rows: readonly ScoreRow[], context: readonly ScoreRow[] = rows): ScoreTimeSegment[] {
  const liveTimes = new Set(context.filter((row) => scoreRowStatus(row) === 'live').map((row) => row.minute));
  const segments: ScoreTimeSegment[] = [];
  for (const row of sortScoreRows(rows)) {
    let segment = segments.at(-1);
    if (!segment || segment.minute !== row.minute) {
      segment = { key: `${row.minute ?? 'unscheduled'}:${row.id}`, minute: row.minute,
        rows: [], current: liveTimes.has(row.minute), liveCount: 0, doneCount: 0 };
      segments.push(segment);
    }
    segment.rows.push(row);
    if (scoreRowStatus(row) === 'live') segment.liveCount += 1;
    if (scoreRowStatus(row) === 'done') segment.doneCount += 1;
  }
  return segments;
}

export function visibleScoreRows(segment: ScoreTimeSegment, expanded: boolean, forceExpanded = false): ScoreRow[] {
  return expanded || forceExpanded ? segment.rows : segment.rows.slice(0, segment.current ? 12 : 4);
}

export function scoreNavigation(rows: readonly ScoreRow[], selectedId: string): { previous: ScoreRow | null; next: ScoreRow | null } {
  const ordered = sortScoreRows(rows);
  const index = ordered.findIndex((row) => row.id === selectedId);
  if (index < 0) return { previous: null, next: null };
  return {
    previous: ordered.slice(0, index).reverse().find(canScoreRow) ?? null,
    next: ordered.slice(index + 1).find(canScoreRow) ?? null,
  };
}
