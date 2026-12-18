import { hasPublishedAdjustmentStatus } from '@/app/(app)/t/[id]/schedule/placement';
import type { RetainableMatch } from './retained-matches';

export type DraftPlacement = { courtNo: number; scheduledAt: string; scheduleLocked: boolean };

export type ScheduleDraftRow = {
  match_id: string;
  court_no: number;
  scheduled_at: string;
  schedule_locked: boolean;
  match_no: number | null;
  source_court_no: number;
  source_scheduled_at: string;
  source_schedule_locked: boolean;
  source_match_no: number | null;
};

export type ScheduleDraftConflictReason = 'source_changed' | 'not_movable' | 'invalid_placement' | 'number_taken';
export type ScheduleDraftConflict = { matchId: string; reason: ScheduleDraftConflictReason };
export type ScheduleDraftConflictDisplay = ScheduleDraftConflict & {
  matchNo: number | null;
  teamA: string;
  teamB: string;
  numberChanged: boolean;
};

export function hasDraftNumberChange(row: ScheduleDraftRow): boolean {
  return row.match_no !== row.source_match_no;
}

export function effectiveScheduleMatch<T extends RetainableMatch>(
  match: T,
  draft: ScheduleDraftRow | undefined,
  called = false,
): T {
  if (draft === undefined) return match;
  const useDraftNumber = !draft.schedule_locked && hasPublishedAdjustmentStatus(match, called) && match.endScores == null;
  return {
    ...match, courtNo: draft.court_no, scheduledAt: draft.scheduled_at, scheduleLocked: draft.schedule_locked,
    matchNo: useDraftNumber ? draft.match_no ?? match.matchNo : match.matchNo,
  };
}
