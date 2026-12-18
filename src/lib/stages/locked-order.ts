import { divisionDayWindows, type Division, type EventSchedule } from '@/lib/divisions/types';
import { fitInWindow, occupancyMinutes, type ScheduleWindow } from '@/lib/engine';

import type { GenerationDiagnostics } from './generate';
import { playMinutes } from './schedule';
import type { MatchRecord, StageRecord } from './types';
import { eventDayOffsets } from './types';

export interface ScheduledRow<T extends MatchRecord = MatchRecord> {
  stage: StageRecord;
  match: T;
  start: number;
  end: number;
}

function playingWindows(schedule: EventSchedule, division: Division): ScheduleWindow[] {
  const dayOffsets = eventDayOffsets(schedule.days);
  return [...division.dayIndexes].sort((a, b) => a - b).flatMap((index) => {
    const day = schedule.days[index];
    if (day === undefined) return [];
    const offset = dayOffsets[index];
    const breaks = [...day.breaks].sort((a, b) => a.startMinute - b.startMinute);
    return divisionDayWindows(day, division).flatMap(({ startMinute, endMinute }) => {
      const windows: ScheduleWindow[] = [];
      let start = startMinute;
      for (const recess of breaks) {
        if (recess.startMinute >= endMinute) break;
        const end = recess.startMinute + recess.durationMinutes;
        if (end <= start) continue;
        if (start < recess.startMinute) windows.push({ start: offset + start, end: offset + recess.startMinute });
        start = end;
      }
      if (start < endMinute) windows.push({ start: offset + start, end: offset + endMinute });
      return windows;
    });
  });
}

/** A Swiss reservation keeps the round barrier up through its buffer. */
function barrierEnd({ stage, match, start, end }: ScheduledRow): number {
  return stage.format === 'swiss' && match.roundNo > 1
    ? start + occupancyMinutes(stage.config.time)
    : end;
}

/** The generator groups misses by round, whose matches share the same scheduling barrier. */
export function findLockedOrderBlockers<T extends MatchRecord>(
  schedule: EventSchedule,
  diagnostics: GenerationDiagnostics,
  locked: readonly ScheduledRow<T>[],
  stagesById: ReadonlyMap<string, StageRecord>,
): { match: T; reason: '階段先後' | '比賽先後' }[] {
  const blockers: { match: T; reason: '階段先後' | '比賽先後' }[] = [];
  for (const { divisionId, rounds } of diagnostics.unplaced) {
    const division = schedule.divisions.find(({ id }) => id === divisionId);
    const mine = locked.filter(({ stage }) => stage.divisionId === divisionId);
    if (division === undefined || mine.length === 0) continue;
    const windows = playingWindows(schedule, division);

    for (const { stageId, stageOrder, round } of rounds) {
      const stage = stagesById.get(stageId)!;
      // The scheduler carries the latest placed end through skipped rounds and
      // stages. Feeds come from earlier rounds and share this same lower bound.
      const preceding = mine.filter((row) => row.stage.stageOrder < stageOrder
        || (row.stage.id === stageId && row.match.roundNo < round));
      if (preceding.length === 0) continue;
      const latestEnd = Math.max(...preceding.map(barrierEnd));
      const duration = playMinutes(stage);
      const firstFit = fitInWindow(0, duration, windows);
      // If time still exists after the barrier, court and team occupancy may
      // be what actually stopped this round. Let the reruns resolve that case.
      if (firstFit === null || fitInWindow(latestEnd, duration, windows) !== null) continue;

      for (const row of preceding) {
        if (barrierEnd(row) === latestEnd) {
          blockers.push({ match: row.match, reason: row.stage.id === stageId ? '比賽先後' : '階段先後' });
        }
      }
    }
  }
  return blockers;
}
