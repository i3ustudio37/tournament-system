/**
 * The public 賽程 tab — the pure half.
 *
 * The tab lists the day by time slot: one section per start time, its heading
 * pinned while the slot's matches scroll past, the matches in court order. On a
 * match day it opens on the slot being played; on any other day it opens on the
 * first slot. A spectator who has picked a team can narrow the list (and the
 * desktop grid) to that team's matches.
 *
 * No React, no DOM, no clock — `./schedule.test.ts` exercises it directly. The
 * clock arrives as the board's `now` (the read time), never read here.
 */

import type { MatchView } from '@/app/(app)/t/[id]/schedule/model';
import { timelineGroups } from '@/lib/schedule-timeline';
import { calendarDateFromTimestamp } from '@/lib/stages/mapping';

export type PublicScheduleSlot = ReturnType<typeof timelineGroups>[number];

/**
 * The time slots of a day, earliest first; inside a slot, by court number.
 *
 * Walkovers have no court or start time and are excluded. `current` marks the
 * first slot that is not entirely over — the slot the tab calls 目前.
 */
export function publicScheduleSlots(views: readonly MatchView[]): PublicScheduleSlot[] {
  return timelineGroups(views.filter((view) => !view.walkover));
}

export interface PublicScheduleScrollInput {
  /** The board's read time; null when the snapshot carried no valid clock. */
  now: Date | null;
  /** The selected Taipei calendar date. */
  selectedDate: string | null;
}

/**
 * Which slot the tab should open on, or null to stay at the top.
 *
 * Only when the read time falls on the selected day: then the 目前 slot. Any
 * other day — before the event, after it, or another event day picked in the
 * filter — stays on the first slot, as does a day whose 目前 slot is the first
 * one anyway or whose slots are all over.
 */
export function publicScheduleScrollTarget(
  slots: readonly Pick<PublicScheduleSlot, 'key' | 'current'>[],
  { now, selectedDate }: PublicScheduleScrollInput,
): string | null {
  if (now === null || selectedDate === null) return null;
  if (!Number.isFinite(now.getTime())) return null;
  if (calendarDateFromTimestamp(now.toISOString()) !== selectedDate) return null;

  const index = slots.findIndex((slot) => slot.current);

  return index > 0 ? slots[index].key : null;
}

/** Whether a row names `teamId` on either side. */
export function involvesTeam(
  row: { teamIds: readonly (string | null)[] },
  teamId: string,
): boolean {
  return row.teamIds.includes(teamId);
}

/**
 * 只看追蹤的隊伍 on the list: each slot keeps only the rows with `teamId`, and a
 * slot left empty is dropped. A null team leaves the slots as they are.
 */
export function slotsForTeam<
  Row extends { teamIds: readonly (string | null)[] },
  Slot extends { rows: readonly Row[] },
>(slots: readonly Slot[], teamId: string | readonly string[] | null): Slot[] {
  if (teamId === null) return [...slots];
  const ids = typeof teamId === 'string' ? [teamId] : teamId;

  return slots.flatMap((slot) => {
    const rows = slot.rows.filter((row) => ids.some((id) => involvesTeam(row, id)));

    return rows.length === 0 ? [] : [{ ...slot, rows }];
  });
}

/**
 * 只看追蹤的隊伍 on the grid: only the time rows where `teamId` plays. The other
 * courts in those rows stay, so a spectator still sees who else is on at the
 * same time; the team itself is marked by `MyTeamHighlight`.
 */
export function gridRowsForTeam<
  Row extends { cells: readonly (readonly { teamAId?: string | null; teamBId?: string | null }[])[] },
>(rows: readonly Row[], teamId: string | readonly string[] | null): Row[] {
  if (teamId === null) return [...rows];
  const ids = new Set(typeof teamId === 'string' ? [teamId] : teamId);

  return rows.filter((row) =>
    row.cells.some((cell) =>
      cell.some((match) => (match.teamAId != null && ids.has(match.teamAId)) || (match.teamBId != null && ids.has(match.teamBId))),
    ),
  );
}
