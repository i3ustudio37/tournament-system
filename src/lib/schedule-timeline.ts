import type { MatchView } from '@/app/(app)/t/[id]/schedule/model';
import { dayLocalMinute } from '@/app/(app)/t/[id]/schedule/model';
import { formatClock } from '@/lib/stages/config';

/**
 * The grid step: the smallest estimated time one match takes (play plus the
 * changeover buffer) across the stages of the views in view, so no match is
 * ever wider than a column. `minutesByStage` holds that per-stage figure.
 * Null when none of the views has one, which leaves the timeline grouped by
 * each start minute instead of a grid.
 */
export function timelineStep(
  views: readonly Pick<MatchView, 'stageId'>[],
  minutesByStage: ReadonlyMap<string, number>,
): number | null {
  let step: number | null = null;
  for (const view of views) {
    const minutes = minutesByStage.get(view.stageId);
    if (minutes === undefined || !(minutes > 0)) continue;
    step = step === null ? minutes : Math.min(step, minutes);
  }
  return step;
}

interface TimelineGroup {
  key: string;
  rows: MatchView[];
  complete: boolean;
  current: boolean;
  label: string;
}

function sortRows(matches: readonly MatchView[]): MatchView[] {
  return [...matches].sort((a, b) => (a.court ?? Infinity) - (b.court ?? Infinity) || a.ref.localeCompare(b.ref));
}

/**
 * Columns of the timeline. Without a `step` each start minute is one column.
 * With a `step` the placed matches share one fixed grid that starts at the
 * earliest of them and runs to the latest, so empty slots (breaks, gaps) stay
 * visible; a match that starts between two slots sits in the slot that
 * contains it, and its card shows the actual time.
 */
export function timelineGroups(views: readonly MatchView[], step: number | null = null): TimelineGroup[] {
  const placed = views.filter((view) => view.minute !== null);
  const unplaced = views.filter((view) => view.minute === null);
  const slotStart = (index: number, origin: number) => origin + index * (step ?? 0);
  const buckets = new Map<number, MatchView[]>();
  let origin = 0;
  let last = -1;

  if (step !== null && placed.length > 0) {
    origin = Math.min(...placed.map((view) => view.minute as number));
    for (const view of placed) {
      const index = Math.floor(((view.minute as number) - origin) / step);
      buckets.set(index, [...(buckets.get(index) ?? []), view]);
      last = Math.max(last, index);
    }
  }

  const columns: { key: string; label: string; rows: MatchView[] }[] = [];
  if (step !== null) {
    for (let index = 0; index <= last; index += 1) {
      const start = slotStart(index, origin);
      columns.push({ key: String(start), label: formatClock(dayLocalMinute(start)), rows: sortRows(buckets.get(index) ?? []) });
    }
  } else {
    const byMinute = new Map<number, MatchView[]>();
    for (const view of placed) {
      const minute = view.minute as number;
      byMinute.set(minute, [...(byMinute.get(minute) ?? []), view]);
    }
    for (const [minute, matches] of [...byMinute.entries()].sort(([a], [b]) => a - b)) {
      const rows = sortRows(matches);
      const rawLabel = rows[0]?.timeLabel ?? '尚未排定時間';
      const mixed = rows.some((row) => row.exactTime) && rows.some((row) => !row.exactTime);
      columns.push({
        key: String(minute),
        label: mixed ? `${rawLabel.replace(/^約\s*/, '')} · 含估算場次` : rawLabel,
        rows,
      });
    }
  }
  if (unplaced.length > 0) columns.push({ key: 'unplaced', label: '尚未排定時間', rows: sortRows(unplaced) });

  let markedCurrent = false;
  return columns.map((column) => {
    const complete = column.rows.every((row) => row.reserved || ['done', 'bye', 'void'].includes(row.availability.kind));
    const current = !markedCurrent && !complete;
    if (current) markedCurrent = true;
    return { key: column.key, rows: column.rows, complete, current, label: column.label };
  });
}
