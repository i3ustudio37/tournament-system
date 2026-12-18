import { formatClockMinute } from '@/lib/clock-text';
import { shortDateWithWeekday } from '@/lib/divisions/board';
import type { QuickSetupDraft } from '@/lib/tournaments/quick-setup';
import type { QuickEstimate } from '@/lib/tournaments/quick-setup-estimate';
import { visibleRoundLabels, type ScheduleDivision, type ScheduleOverview } from './schedule-overview';

type TimeRange = { start: number; end: number };
type DayRange = TimeRange & { dayIndex: number };

export type TimelineSpan = DayRange & { kind: 'preliminary' | 'final' };
export type TimelineRound = { dayIndex: number; minute: number; label: string };
export type TimelineDay = TimeRange & { title: string; breaks: TimeRange[] };

export interface TimelineRow {
  id: string;
  name: string;
  spans: TimelineSpan[];
  breaks: DayRange[];
  rounds?: TimelineRound[];
  dayIndexes?: number[];
  status?: 'fits' | 'unplaced';
  note?: string;
}

export interface StageTimelineModel {
  days: TimelineDay[];
  rows: TimelineRow[];
}

function timelineDays(days: readonly QuickSetupDraft['days'][number][]): TimelineDay[] {
  return days.map(({ date, startMinute, endMinute, breaks }, index) => ({
    title: `第 ${index + 1} 天 ${shortDateWithWeekday(date)}`,
    start: startMinute,
    end: endMinute,
    breaks: breaks.map(({ startMinute, durationMinutes }) => ({ start: startMinute, end: startMinute + durationMinutes })),
  }));
}

function rowBreaks(days: readonly TimelineDay[], spans: readonly TimelineSpan[]): DayRange[] {
  const lastEndByDay = new Map<number, number>();
  for (const { dayIndex, end } of spans) {
    lastEndByDay.set(dayIndex, Math.max(lastEndByDay.get(dayIndex) ?? end, end));
  }
  return days.flatMap((day, dayIndex) => {
    const lastEnd = lastEndByDay.get(dayIndex);
    if (lastEnd === undefined) return [];
    return day.breaks.flatMap(({ start, end }) => start < lastEnd
      ? [{ dayIndex, start, end: Math.min(end, lastEnd) }] : []);
  });
}

export function quickSetupTimeline(
  draft: Pick<QuickSetupDraft, 'days' | 'divisions'>,
  estimate: Exclude<QuickEstimate, { status: 'missing' }>,
): StageTimelineModel {
  const days = timelineDays(draft.days);
  const rows = draft.divisions.map(({ name, templateId, dayNos }, index): TimelineRow => {
    const id = String(index);
    const entry = estimate.divisions.get(index);
    if (!entry) return {
      id, name, spans: [], breaks: [],
      note: templateId === null ? '賽制之後再設，沒有算進來' : '尚未填估計隊數，沒有算進來',
    };
    if (entry.unplaced > 0) return {
      id, name, spans: [], breaks: [], status: 'unplaced', note: `排不進 ${entry.unplaced} 場`,
    };
    const dayIndexes = dayNos.map(number => number - 1);
    const spans = entry.spans.filter(({ dayIndex }) => dayIndexes.includes(dayIndex))
      .map(({ dayIndex, startMinute, endMinute, kind }): TimelineSpan => ({
        dayIndex, start: startMinute, end: endMinute, kind: kind === 'final' ? 'final' : 'preliminary',
      }));
    return { id, name, spans, breaks: rowBreaks(days, spans), dayIndexes, status: 'fits' };
  });
  return { days, rows };
}

type ScheduleTimelineDivision = Pick<ScheduleDivision, 'id' | 'name' | 'fit' | 'spans' | 'rounds'>;

export function scheduleStepTimeline(
  eventDays: ScheduleOverview['days'], divisions: readonly ScheduleTimelineDivision[],
): StageTimelineModel {
  const days = timelineDays(eventDays);
  const rows = divisions.map(({ id, name, fit, spans: stageSpans, rounds }): TimelineRow => {
    const spans = stageSpans.map(({ dayIndex, start, end, final }): TimelineSpan => ({
      dayIndex, start, end, kind: final ? 'final' : 'preliminary',
    }));
    return {
      id, name, spans, breaks: rowBreaks(days, spans),
      status: fit === 'unplaced' ? 'unplaced' : undefined,
      rounds: rounds.map(({ dayIndex, minute, label }) => ({ dayIndex, minute, label })),
    };
  });
  return { days, rows };
}

export function timelinePosition({ start, end }: TimeRange, minute: number): number {
  return Math.max(0, Math.min(1, (minute - start) / Math.max(1, end - start)));
}

export function timelineTicks({ start, end }: TimeRange): { minute: number; label: string }[] {
  const ticks = [start];
  for (let minute = Math.ceil((start + 45) / 120) * 120; minute <= end - 90; minute += 120) {
    ticks.push(minute);
  }
  if (end > start) ticks.push(end);
  return ticks.map(minute => {
    const time = formatClockMinute(minute);
    return { minute, label: minute % 60 === 0 ? time.slice(0, 2) : time };
  });
}

/** Keep the venue's start and end times, then fit whole-hour labels between them. */
export function visibleTimelineTicks(positions: readonly number[], width: number, labelWidths: readonly number[]): boolean[] {
  const lastIndex = positions.length - 1;
  const lastLeft = width - (labelWidths[lastIndex] ?? 0);
  let previousRight = labelWidths[0] ?? 0;
  return positions.map((position, index) => {
    if (index === 0 || index === lastIndex) return true;
    if (width <= 0) return false;
    const halfLabel = labelWidths[index] / 2;
    const center = position * width;
    if (center - halfLabel < previousRight || center + halfLabel > lastLeft) return false;
    previousRight = center + halfLabel;
    return true;
  });
}

export function timelineRoundVisibility(day: TimelineDay, rounds: readonly TimelineRound[], width: number, labelWidth: number): boolean[] {
  return visibleRoundLabels(rounds.map(({ minute }) => timelinePosition(day, minute)), width, labelWidth);
}
