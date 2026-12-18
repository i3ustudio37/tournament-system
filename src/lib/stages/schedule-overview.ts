import { formatClockMinute } from '@/lib/clock-text';
import { shortDate, shortDateWithWeekday } from '@/lib/divisions/board';
import type { EventDay } from '@/lib/divisions/types';
import { bracketRoundLabel, lastWinnersRound } from '@/lib/public/bracket-rounds';
import { parseBracketKey } from './bracket';
import { isScoredMatch, planDivisionBatch, type BatchPlanInput } from './division-batch';
import type { StageScheduleSummary, TimePoint } from './generate';
import { formatDuration, type GenerateReadinessView } from './generate-readiness';
import type { DivisionGenerationStatus } from './generation-status';
import { stageFormatLabel } from './labels';
import { eventTimestamp } from './mapping';
import { toRetainedMatches } from './retained-matches';
import { classifyMatch } from './results';
import { adviseScheduleFit, type ScheduleDiagnosis } from './schedule-advice';
import { eventMinute, playMinutes } from './schedule';
import { seededRng } from './trial';
import type { StageRecord } from './types';

export interface ScheduleRound extends TimePoint {
  stageId: string;
  key?: string;
  round: number;
  label: string;
}

export interface ScheduleStage {
  id: string;
  order: number;
  label: string;
  final: boolean;
  matchCount: number;
  byeCount?: number;
  start: TimePoint | null;
  end: TimePoint | null;
  courts: number[];
}

export interface ScheduleSpan {
  stageId: string;
  dayIndex: number;
  start: number;
  end: number;
  final: boolean;
}

export interface ScheduleOverflow {
  date: string;
  minute: number;
  closingMinute: number;
  minutes: number;
}

export interface ScheduleDivision {
  id: string;
  name: string;
  divisionOrder: number;
  generation: DivisionGenerationStatus;
  fit: 'fits' | 'unplaced' | 'waiting' | 'error';
  matchCount: number;
  byeCount?: number;
  start: TimePoint | null;
  end: TimePoint | null;
  unplaced: number;
  overflow: ScheduleOverflow | null;
  stages: ScheduleStage[];
  spans: ScheduleSpan[];
  rounds: ScheduleRound[];
}

interface StoredScheduleMatch {
  id: string;
  placed: boolean;
  scored: boolean;
}

export interface ScheduleOverview {
  divisions: ScheduleDivision[];
  days: readonly EventDay[];
  courtCount: number;
  matchCount: number;
  byeCount?: number;
  latestEnd: TimePoint | null;
  /** Present on the live overview. Trial rows are excluded. */
  storedMatches?: Record<string, StoredScheduleMatch[]>;
  error?: string;
}

interface TimedMatch {
  at: string;
  court: number;
  round: number;
  key: string;
}

const DAY = 1440;
const byTime = (a: TimePoint, b: TimePoint) => a.dayIndex - b.dayIndex || a.minute - b.minute;

function earliest(points: readonly TimePoint[]): TimePoint | null {
  return points.reduce<TimePoint | null>((best, point) => best === null || byTime(point, best) < 0 ? point : best, null);
}

function latest(points: readonly TimePoint[]): TimePoint | null {
  return points.reduce<TimePoint | null>((best, point) => best === null || byTime(point, best) > 0 ? point : best, null);
}

export function pointText(point: TimePoint, days: readonly EventDay[]): string {
  const day = days[point.dayIndex];
  return [day && shortDate(day.date), formatClockMinute(point.minute)].filter(Boolean).join(' ');
}

export function scheduleRange(start: TimePoint | null, end: TimePoint | null, days: readonly EventDay[]): string | null {
  return start && end ? `${pointText(start, days)} – ${pointText(end, days)}` : null;
}

export function scheduleHours(days: readonly EventDay[], courtCount: number): string {
  const hours = days.map((day) => [
    `${formatClockMinute(day.startMinute)}–${formatClockMinute(day.endMinute)}`,
    ...day.breaks.map((entry) => `${entry.label} ${formatClockMinute(entry.startMinute)}–${formatClockMinute(entry.startMinute + entry.durationMinutes)}`),
  ].join(' · '));
  const distinct = [...new Set(hours)];
  const text = distinct.length <= 1 ? distinct[0] : days.map((day, index) => `${shortDate(day.date)} ${hours[index]}`).join('；');
  return [text, `${courtCount} 面場地`].filter(Boolean).join(' · ');
}

export function scheduleOverflow(diagnosis: ScheduleDiagnosis, days: readonly EventDay[]): ScheduleOverflow | null {
  const end = diagnosis.neededEnd;
  if (!end) return null;
  const closingMinute = diagnosis.days.find(day => day.dayIndex === end.dayIndex)?.endMinute ?? days[end.dayIndex]?.endMinute;
  if (closingMinute === undefined || end.minute <= closingMinute) return null;
  return { date: end.date, minute: end.minute, closingMinute, minutes: end.minute - closingMinute };
}

export function overflowText(division: ScheduleDivision): string {
  const over = division.overflow;
  return over
    ? `${division.name} 在 ${shortDate(over.date)} 排到 ${formatClockMinute(over.minute)}，超出 ${formatDuration(over.minutes)}`
    : `${division.name}有 ${division.unplaced} 場排不進比賽時間`;
}

export function overflowDetails(overflow: ScheduleOverflow) {
  return [
    ['哪一天', shortDateWithWeekday(overflow.date)],
    ['排到', `${formatClockMinute(overflow.minute)}（場館 ${formatClockMinute(overflow.closingMinute)} 結束）`],
    ['超出', formatDuration(overflow.minutes)],
  ];
}

/** Keep labels left-to-right. All ticks still render and expose their time. */
export function visibleRoundLabels(positions: readonly number[], width: number, labelWidth: number): boolean[] {
  if (width <= 0) return positions.map(() => false);
  const inset = Math.min(labelWidth / 2, width / 2);
  let lastRight = Number.NEGATIVE_INFINITY;
  return positions.map(position => {
    const center = Math.max(inset, Math.min(width - inset, position * width));
    const left = center - inset;
    if (left < lastRight) return false;
    lastRight = center + inset;
    return true;
  });
}

function timedStage(
  stage: StageRecord,
  final: boolean,
  matches: readonly TimedMatch[],
  days: readonly EventDay[],
  dayByOffset: ReadonlyMap<number, number>,
  matchCount: number,
  byeCount: number,
  estimate?: StageScheduleSummary,
) {
  const eventDate = days[0]?.date;
  const duration = playMinutes(stage);
  const starts: TimePoint[] = [];
  const ends: TimePoint[] = [];
  const rounds = new Map<string, ScheduleRound>();
  const spans = new Map<number, ScheduleSpan>();
  const corners = (dayIndex: number, start: number, end: number) => {
    const previous = spans.get(dayIndex);
    spans.set(dayIndex, {
      stageId: stage.id, dayIndex, final,
      start: Math.min(previous?.start ?? start, start), end: Math.max(previous?.end ?? end, end),
    });
  };

  const positioned = matches.map(match => ({ match, position: parseBracketKey(match.key) }));
  const lastRound = lastWinnersRound(positioned.map(entry => entry.position));
  for (const { match, position } of positioned) {
    const absolute = eventDate ? eventMinute(match.at, eventDate) : NaN;
    const offset = Math.floor(absolute / DAY) * DAY;
    const dayIndex = dayByOffset.get(offset);
    if (dayIndex === undefined) continue;
    const minute = absolute - offset;
    starts.push({ dayIndex, minute });
    ends.push({ dayIndex, minute: minute + duration });
    corners(dayIndex, minute, minute + duration);
    const roundKey = position ? `${position.region}:${position.round}` : String(match.round);
    const key = `${dayIndex}:${roundKey}`;
    const previous = rounds.get(key);
    if (previous === undefined || previous.minute > minute) {
      const label = position === null
        ? `${stage.name} 第 ${match.round} 輪`
        : final && stage.format === 'single_elim' && position.region === 'winners' && position.round === lastRound
          ? '冠亞軍' : bracketRoundLabel(stage.format, position, lastRound);
      rounds.set(key, { stageId: stage.id, key: roundKey, round: match.round, label, dayIndex, minute });
    }
  }

  const start = earliest(starts) ?? estimate?.start ?? null;
  const end = latest(ends) ?? estimate?.end ?? null;
  // Failed batch plans expose only stage ranges. Use those bounds without
  // filling in unscheduled days or inventing round times.
  if (start && end && spans.size === 0) {
    if (start.dayIndex === end.dayIndex) corners(start.dayIndex, start.minute, end.minute);
    else {
      if (days[start.dayIndex]) corners(start.dayIndex, start.minute, days[start.dayIndex].endMinute);
      if (days[end.dayIndex]) corners(end.dayIndex, days[end.dayIndex].startMinute, end.minute);
    }
  }
  const estimateEntrants = stage.format === 'single_elim' && final && lastRound > 0 ? ` ${2 ** lastRound} 強` : '';
  const summary: ScheduleStage = {
    id: stage.id, order: stage.stageOrder,
    label: `${stage.name} · ${stageFormatLabel(stage.format, stage.config.groupCount)}${estimateEntrants}`,
    final, matchCount, byeCount, start, end,
    courts: [...new Set(matches.map(match => match.court))].sort((a, b) => a - b),
  };
  return { summary, spans: [...spans.values()], rounds: [...rounds.values()] };
}

export function summarizeSchedule(divisions: ScheduleDivision[], days: readonly EventDay[], courtCount: number): ScheduleOverview {
  return {
    divisions, days, courtCount,
    matchCount: divisions.reduce((sum, division) => sum + division.matchCount, 0),
    byeCount: divisions.reduce((sum, division) => sum + (division.byeCount ?? 0), 0),
    latestEnd: latest(divisions.flatMap(division => division.end ? [division.end] : [])),
  };
}

type OverviewInput = Omit<BatchPlanInput, 'mode' | 'onlyDivisionId' | 'rng'> & { readiness: GenerateReadinessView };

/** Read-only view of the batch that would fill the remaining divisions. */
export function buildScheduleOverview(input: OverviewInput): ScheduleOverview {
  const { schedule, readiness } = input;
  const plan = readiness.divisions.some(division => division.generation.state === 'ready')
    ? planDivisionBatch({ ...input, mode: 'ready', rng: () => seededRng(input.tournamentId) })
    : null;
  const diagnostics = plan?.ok === false ? plan.diagnostics : undefined;
  const failures = diagnostics?.unplaced ?? [];
  const readyIds = new Set(readiness.divisions.filter(division => division.generation.state === 'ready').map(division => division.id));
  const readyEntries = failures.length > 0 ? [...schedule.divisions]
    .filter(division => readyIds.has(division.id))
    .sort((a, b) => a.divisionOrder - b.divisionOrder)
    .map(division => ({
      division,
      roster: input.teams.filter(team => team.divisionId === division.id),
      stages: input.stages.filter(stage => stage.divisionId === division.id).sort((a, b) => a.stageOrder - b.stageOrder),
    })) : [];
  const retained = failures.length > 0
    ? toRetainedMatches(input.matches, input.stages, schedule.days[0]?.date ?? null,
      readyIds)
    : [];
  const pending = new Map(plan?.ok ? plan.generated.map(stage => [stage.stage.id, stage.rows]) : []);
  const stored = Map.groupBy(input.matches, match => match.stageId);
  const storedMatches: NonNullable<ScheduleOverview['storedMatches']> = {};
  const eventDate = schedule.days[0]?.date;
  const dayByOffset = new Map(schedule.days.map((day, index) => [eventMinute(eventTimestamp(day.date, 0), eventDate), index]));

  const divisions = [...schedule.divisions].sort((a, b) => a.divisionOrder - b.divisionOrder).flatMap(division => {
    const state = readiness.divisions.find(entry => entry.id === division.id);
    if (!state) return [];
    const generated = state.generation.state === 'generated';
    const stages = input.stages.filter(stage => stage.divisionId === division.id).sort((a, b) => a.stageOrder - b.stageOrder);
    storedMatches[division.id] = stages.flatMap(({ id }) => (stored.get(id) ?? []).map(match => ({
      id: match.id, placed: match.scheduledAt !== null && match.courtNo !== null, scored: isScoredMatch(match),
    })));
    const failure = generated ? undefined : failures.find(entry => entry.divisionId === division.id);
    const estimate = generated ? undefined : diagnostics?.divisionSummaries.find(entry => entry.divisionId === division.id);
    const overflow = failure && readyEntries.some(entry => entry.division.id === division.id)
      ? scheduleOverflow(adviseScheduleFit({
          resources: schedule, divisions: readyEntries, drawSnapshots: input.drawSnapshots,
          retainedMatches: retained, divisionId: division.id, maxTrials: 2,
        }).diagnosis, schedule.days)
      : null;
    const summaries = stages.map((stage, index) => {
      const storedRows = stored.get(stage.id) ?? [];
      const stageEstimate = estimate?.stages.find(entry => entry.stageId === stage.id);
      const rows = generated
        ? storedRows.flatMap(row => row.scheduledAt !== null && row.courtNo !== null
          ? [{ at: row.scheduledAt, court: row.courtNo, round: row.roundNo, key: row.matchKey }] : [])
        : (pending.get(stage.id) ?? []).flatMap(row => row.scheduled_at && row.court_no
          ? [{ at: row.scheduled_at, court: row.court_no, round: row.round_no, key: row.match_key }] : []);
      const matchCount = generated ? storedRows.length : stageEstimate?.matchCount ?? rows.length;
      const byeCount = generated ? storedRows.filter(row => classifyMatch(row).kind === 'bye').length : 0;
      return timedStage(stage, index > 0 && index === stages.length - 1, rows, schedule.days, dayByOffset,
        matchCount, byeCount, stageEstimate);
    });
    const start = earliest(summaries.flatMap(({ summary }) => summary.start ? [summary.start] : []));
    const placedEnd = latest(summaries.flatMap(({ summary }) => summary.end ? [summary.end] : []));
    const overflowDayIndex = overflow === null ? -1 : schedule.days.findIndex(day => day.date === overflow.date);
    const end = overflow && overflowDayIndex >= 0 ? { dayIndex: overflowDayIndex, minute: overflow.minute } : placedEnd;
    const fit: ScheduleDivision['fit'] = generated || (plan?.ok && plan.targetDivisionIds.includes(division.id)) ? 'fits'
      : failure ? 'unplaced'
      : estimate && diagnostics?.conflictCount === 0 ? 'fits'
      : state.fit.state === 'error' || (state.generation.state === 'ready' && plan?.ok === false) ? 'error' : 'waiting';
    return [{
      id: division.id, name: division.name, divisionOrder: division.divisionOrder, generation: state.generation,
      fit, start, end, unplaced: failure?.unplaced ?? 0, overflow,
      matchCount: summaries.reduce((sum, entry) => sum + entry.summary.matchCount, failure?.unplaced ?? 0),
      byeCount: summaries.reduce((sum, entry) => sum + (entry.summary.byeCount ?? 0), 0),
      stages: summaries.map(entry => entry.summary), spans: summaries.flatMap(entry => entry.spans),
      rounds: summaries.flatMap(entry => entry.rounds).sort(byTime),
    }];
  });
  return {
    ...summarizeSchedule(divisions, schedule.days, schedule.courts.length),
    storedMatches,
    ...(plan?.ok === false && failures.length === 0 ? { error: plan.error } : {}),
  };
}
