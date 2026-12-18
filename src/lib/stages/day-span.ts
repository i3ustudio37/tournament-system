/**
 * When each division's play actually starts and finishes, per calendar day.
 *
 * The scheduler is a greedy earliest-start filler: it packs matches into the
 * first free slot and never balances how long each division takes to finish.
 * A division holding one court therefore runs hours later than one holding
 * eight — correct behaviour, and a direct consequence of the court allocation,
 * but invisible at the moment the director makes that allocation. Surfacing
 * the resulting spans next to the allocation is the intended mitigation:
 * present the consequence rather than change the algorithm, because balancing
 * finish times would mean rewriting the greedy strategy the engine's tests are
 * built around.
 *
 * Pure, so `./day-span.test.ts` exercises it without a database or React.
 */

import { calendarDateFromTimestamp, clockFromTimestamp } from './mapping';
import type { MatchRecord, StageRecord } from './types';

/** One division's play on one calendar day. */
export interface DaySpan {
  /** `HH:MM` of the first match. */
  first: string;
  /** `HH:MM` of the last match's start — not when it finishes. */
  last: string;
  /**
   * False when any match in the span has an estimated start time.
   *
   * A span is only as reliable as its least reliable member. Reporting
   * `09:00–17:30` as exact when the last fixture is a guess turns a planning
   * estimate into a promise to the teams waiting for it, which is the failure
   * `formatScheduledTime` and the schedule grid both exist to prevent.
   */
  exact: boolean;
}

/** Key into the returned map: `<divisionId>:<YYYY-MM-DD>`. */
export function daySpanKey(divisionId: string, date: string): string {
  return `${divisionId}:${date}`;
}

/**
 * Span every division's matches by the calendar day they land on.
 *
 * A day a division does not play is absent from the map rather than present
 * with a zero span, so the caller can tell "nothing scheduled yet" apart from
 * "one match, at midnight".
 */
export function divisionDaySpans({
  stages,
  matches,
}: {
  stages: readonly Pick<StageRecord, 'id' | 'divisionId'>[];
  matches: readonly Pick<MatchRecord, 'stageId' | 'scheduledAt' | 'exactTime'>[];
}): Map<string, DaySpan> {
  const divisionByStage = new Map(stages.map((stage) => [stage.id, stage.divisionId]));
  const spans = new Map<string, DaySpan>();

  for (const match of matches) {
    // Walkovers deliberately carry no placement. A future bracket slot can
    // have null teams and a real time, so participant nullability is not the
    // test — the missing timestamp is.
    if (match.scheduledAt === null) continue;

    const divisionId = divisionByStage.get(match.stageId);
    if (divisionId === undefined) continue;

    const key = daySpanKey(divisionId, calendarDateFromTimestamp(match.scheduledAt));
    const clock = clockFromTimestamp(match.scheduledAt);
    const current = spans.get(key);

    if (current === undefined) {
      spans.set(key, { first: clock, last: clock, exact: match.exactTime });
      continue;
    }

    // `HH:MM` is zero-padded and fixed width, so lexicographic order is
    // chronological order within a day. Comparing the strings avoids parsing
    // each timestamp twice.
    spans.set(key, {
      first: clock < current.first ? clock : current.first,
      last: clock > current.last ? clock : current.last,
      exact: current.exact && match.exactTime,
    });
  }

  return spans;
}
