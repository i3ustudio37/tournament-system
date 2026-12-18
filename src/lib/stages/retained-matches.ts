/**
 * 保留場次（retained matches）：這次不重排的組別已經存在資料庫裡的場次。
 *
 * 分批產生（plan §4.2、§6.1.2）要靠它做兩件事：
 *  1. 讓引擎知道哪些場地時間已被佔用（補空檔模式的既有區間與隊伍忙碌）；
 *  2. 讓場次號可以對「目標新列＋保留的可改號列」整體依時間重編。
 *
 * 判斷「有沒有排」一律用「有場地且有開始時間」，不用「有沒有隊伍」：瑞士制保留列
 * 的隊伍是 null，但有場地與時間（M6 的 SQL 也是這個規則）。
 *
 * Pure: 沒有資料庫、沒有時鐘。
 */

import { occupancyMinutes } from '@/lib/engine';

import type { DivisionScheduleSummary, StageScheduleSummary, TimePoint } from './generate';
import { calendarDateFromTimestamp } from './mapping';
import { eventMinute, playMinutes } from './schedule';
import type { MatchRecord, StageRecord } from './types';
import { eventDayOffsets } from './types';

export interface RetainedMatch {
  id: string;
  divisionId: string;
  stageId: string;
  stageOrder: number;
  matchKey: string;
  /** The number the row holds now; `null` for an unnumbered row. */
  matchNo: number | null;
  courtNo: number | null;
  /** The stored timestamp; ordering and the SQL rule use this, not the minute. */
  scheduledAt: string | null;
  /** Minutes from midnight of the first event day; `null` without a usable time. */
  startMinute: number | null;
  /** Court time including the changeover buffer. */
  occupancyMinutes: number;
  /** Play time, which is what a team is busy for. */
  playMinutes: number;
  /** The concrete teams of the match (byes, feeds and swiss slots are absent). */
  teamIds: string[];
  /**
   * May get a new number: has both a court and a start time, is pending, has no
   * score, no per-end score and no recorded start (plan §12.1). Everything else
   * keeps its number and is skipped by the renumbering.
   */
  renumberable: boolean;
}

/** The fields of a stored match this module reads; `endScores` is optional. */
export type RetainableMatch = MatchRecord & { endScores?: readonly unknown[] | null };

/** A match with both a court and a usable start time occupies its court. */
export function isPlacedRetained(match: RetainedMatch): match is RetainedMatch & {
  courtNo: number;
  startMinute: number;
} {
  return match.courtNo !== null && match.startMinute !== null;
}

export function isRenumberableMatch(match: RetainableMatch): boolean {
  return match.courtNo !== null
    && match.scheduledAt !== null
    && Number.isFinite(Date.parse(match.scheduledAt))
    && match.status === 'pending'
    && match.scoreA === null
    && match.scoreB === null
    && (match.endScores === undefined || match.endScores === null)
    && (match.actualStartedAt === undefined || match.actualStartedAt === null);
}

/**
 * The matches of every division not in `targetDivisionIds`, as retained matches.
 * A match whose stage is unknown cannot tell how long it holds its court and is
 * left out (the database joins on the stage, so this does not happen in practice).
 */
export function toRetainedMatches(
  matches: readonly RetainableMatch[],
  stages: readonly StageRecord[],
  eventDate: string | null,
  targetDivisionIds: ReadonlySet<string>,
): RetainedMatch[] {
  const stageById = new Map(stages.map((stage) => [stage.id, stage]));

  return matches.flatMap((match): RetainedMatch[] => {
    const stage = stageById.get(match.stageId);
    if (stage === undefined || targetDivisionIds.has(stage.divisionId)) return [];

    const minute = eventDate !== null && match.scheduledAt !== null
      ? eventMinute(match.scheduledAt, eventDate)
      : Number.NaN;

    return [{
      id: match.id,
      divisionId: stage.divisionId,
      stageId: stage.id,
      stageOrder: stage.stageOrder,
      matchKey: match.matchKey,
      matchNo: match.matchNo,
      courtNo: match.courtNo,
      scheduledAt: match.scheduledAt,
      startMinute: Number.isFinite(minute) ? minute : null,
      occupancyMinutes: occupancyMinutes(stage.config.time),
      playMinutes: playMinutes(stage),
      teamIds: [match.teamAId, match.teamBId].filter((id): id is string => id !== null),
      renumberable: isRenumberableMatch(match),
    }];
  });
}

/**
 * What an already generated division looks like, read back from its stored
 * matches: the same numbers `summarizeDivisions` gives a fresh generation, but
 * from rows that were written earlier. Counts only matches with a court and a
 * time (walkovers have neither); `end` is the end of play, not of the buffer.
 */
export function summarizeStoredDivision(
  divisionId: string,
  stages: readonly StageRecord[],
  matches: readonly Pick<MatchRecord, 'stageId' | 'courtNo' | 'scheduledAt'>[],
  dates: readonly string[],
): DivisionScheduleSummary {
  const mine = stages
    .filter((stage) => stage.divisionId === divisionId)
    .sort((a, b) => a.stageOrder - b.stageOrder);
  const dayIndexByDate = new Map(dates.map((date, index) => [date, index]));
  const offsets = eventDayOffsets(dates.map((date) => ({ date })));
  const point = (dayIndex: number, minute: number): TimePoint => ({ dayIndex, minute: minute - offsets[dayIndex] });

  const placed = (stage: StageRecord) => matches.flatMap((match) => {
    if (match.stageId !== stage.id || match.courtNo === null || match.scheduledAt === null) return [];
    if (dates.length === 0 || !Number.isFinite(Date.parse(match.scheduledAt))) return [];
    const dayIndex = dayIndexByDate.get(calendarDateFromTimestamp(match.scheduledAt));
    const minute = eventMinute(match.scheduledAt, dates[0]);
    return [{ court: match.courtNo, dayIndex, minute, end: minute + playMinutes(stage) }];
  });

  const perStage = mine.map((stage) => ({ stage, rows: placed(stage) }));
  const all = perStage.flatMap((entry) => entry.rows);
  const bounds = (rows: typeof all) => {
    let start: TimePoint | null = null;
    let end: TimePoint | null = null;
    let first = Infinity;
    let last = -Infinity;
    for (const row of rows) {
      if (row.dayIndex === undefined) continue;
      if (row.minute < first) {
        first = row.minute;
        start = point(row.dayIndex, first);
      }
      if (row.end > last) {
        last = row.end;
        end = point(row.dayIndex, last);
      }
    }
    return { start, end };
  };

  return {
    divisionId,
    matchCount: all.length,
    courtsUsed: new Set(all.map((row) => row.court)).size,
    ...bounds(all),
    stages: perStage.map(({ stage, rows }): StageScheduleSummary => ({
      stageId: stage.id,
      stageName: stage.name,
      stageOrder: stage.stageOrder,
      matchCount: rows.length,
      ...bounds(rows),
    })),
  };
}
