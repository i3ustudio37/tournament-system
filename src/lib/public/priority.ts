import type { MatchView } from '@/app/(app)/t/[id]/schedule/model';
import { dateKey } from '@participant/model/format';
import { selectEarliestNowSlot, selectPendingSwiss, type NowSlot, type PendingSwissRound } from '@participant/model/now';
import type { MatchRecord } from '@/lib/stages/types';

function comparePlaced(left: MatchView, right: MatchView): number {
  const byMinute = (left.minute ?? Infinity) - (right.minute ?? Infinity);

  if (byMinute !== 0) return byMinute;

  const byCourt = (left.court ?? Infinity) - (right.court ?? Infinity);

  if (byCourt !== 0) return byCourt;

  return left.id.localeCompare(right.id);
}

function comparePlayingByCourt(left: MatchView, right: MatchView): number {
  const byCourt = (left.court ?? Infinity) - (right.court ?? Infinity);
  return byCourt === 0 ? comparePlaced(left, right) : byCourt;
}

function isReadyOnCourt(view: MatchView): boolean {
  return (
    !view.reserved &&
    view.availability.kind === 'ready' &&
    view.scoreEntry.status === 'pending' &&
    !view.walkover &&
    view.court !== null
  );
}

function isPlaying(view: MatchView): boolean {
  return !view.reserved && view.availability.kind === 'ready' && view.scoreEntry.status === 'playing';
}

/** Select the spectator-first match groups from the existing public read model. */
export function selectPublicNowNext(
  views: readonly MatchView[],
): { now: MatchView[]; next: MatchView[] } {
  const nextByCourt = new Map<number, MatchView>();
  for (const view of views
    .filter((view) => isReadyOnCourt(view) && view.minute !== null)
    .sort(comparePlaced)) {
    const court = view.court;
    if (court !== null && !nextByCourt.has(court)) nextByCourt.set(court, view);
  }

  return {
    now: views.filter(isPlaying),
    next: [...nextByCourt.values()],
  };
}

type PublicNowCalendar = Parameters<typeof selectEarliestNowSlot>[1] & {
  matches: readonly Pick<MatchRecord, 'id' | 'scheduledAt' | 'actualStartedAt'>[];
};

/** The public 現在 tab reads timestamps from the same matches as the schedule views. */
export function selectPublicNowRounds(
  views: readonly MatchView[],
  calendar: PublicNowCalendar,
): {
  now: MatchView[];
  next: MatchView[];
  nextSlot?: NowSlot;
  pendingSwiss: PendingSwissRound[];
  matchDates: ReadonlyMap<string, string>;
} {
  const rawById = new Map(calendar.matches.map((match) => [match.id, match]));
  const rows = views.map((view) => ({
    view,
    stageId: view.stageId,
    scheduledAt: rawById.get(view.id)?.scheduledAt ?? null,
    exactTime: view.exactTime,
  }));
  const { matches: next, slot: nextSlot } = selectEarliestNowSlot(
    rows.filter(({ view }) => isReadyOnCourt(view)),
    calendar,
  );
  const pendingSwiss = selectPendingSwiss(rows.map(({ view, ...match }) => ({
    ...match,
    roundNo: view.roundNo,
    status: view.scoreEntry.status,
    actualStartedAt: rawById.get(view.id)?.actualStartedAt,
    reserved: view.reserved,
    voided: view.availability.kind === 'void',
  })), calendar);
  const now = rows.filter(({ view }) => isPlaying(view));
  const matchDates = new Map<string, string>();
  for (const { view, scheduledAt } of [...now, ...next]) {
    const date = dateKey(scheduledAt, calendar.timeZone);
    if (date !== null) matchDates.set(view.id, date);
  }

  return {
    now: now.map(({ view }) => view).sort(comparePlayingByCourt),
    next: next.map(({ view }) => view).sort((left, right) =>
      (left.court ?? Infinity) - (right.court ?? Infinity) || left.id.localeCompare(right.id)),
    nextSlot,
    pendingSwiss,
    matchDates,
  };
}
