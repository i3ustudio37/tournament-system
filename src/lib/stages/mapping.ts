/**
 * Engine output → `matches` rows.
 *
 * Four things are decided here and nowhere else.
 *
 *  1. **Team columns.** A slot is a concrete team, a bye, or an unresolved feed
 *     (`winner_of` / `loser_of`). Only the first produces a team id, and only
 *     when that id belongs to the roster: a later stage is drawn against
 *     placeholder entrants, and those must land as NULL rather than as a
 *     foreign key to a team that does not exist.
 *
 *  2. **Walkovers.** A match with a bye is not played. The scheduler omits it
 *     from its output entirely, so it gets a row with no court and no time —
 *     not a fabricated slot. Inventing one would book a court for nobody and
 *     put a fixture on the programme that no team turns up for.
 *
 *  3. **`exact_time`.** True only when the stage's time mode is `timed`. The
 *     value comes from the scheduler, which already knows; it is not re-derived
 *     here, so the column and the UI's 約 prefix cannot disagree.
 *
 *  4. **`scheduled_at`.** The engine counts minutes from midnight; the column is
 *     `timestamptz`. Combining them needs a date and a zone — see
 *     `eventTimestamp`.
 *
 * Pure, so `./mapping.test.ts` exercises it without a database.
 */

import type { GeneratedMatch, MatchKey, ScheduledMatch, Slot } from '@/lib/engine';
import { isWalkover } from '@/lib/engine';
import type { TablesInsert } from '@/lib/supabase/database.types';

import { isPlaceholderTeamId } from './types';

/**
 * The tournament's wall clock.
 *
 * `scheduled_at` is `timestamptz`, so a wall-clock time is meaningless without
 * an offset. Event-day rows store calendar dates without a zone, and the
 * migrations are frozen. This app is Traditional Chinese and
 * single-region, so the offset is pinned to Taiwan's, which is exact rather
 * than approximate: Taiwan has observed no daylight saving since 1979, so
 * +08:00 holds for every date this will ever be given. If the app ever runs
 * somewhere that does observe DST, a fixed offset stops being correct and the
 * zone has to become data — which is a migration, not an edit here.
 */
export const EVENT_UTC_OFFSET = '+08:00';
export const EVENT_TIME_ZONE = 'Asia/Taipei';

/**
 * A trusted event-day date plus minutes-from-midnight as an ISO timestamp.
 *
 * A start past midnight rolls into the next day rather than wrapping: a
 * tournament that overruns is a real outcome, and folding 25:10 back to 01:10
 * on the same date would schedule the evening before the morning.
 */
export function eventTimestamp(eventDate: string, minuteFromMidnight: number): string {
  const dayOffset = Math.floor(minuteFromMidnight / 1440);
  const minuteOfDay = minuteFromMidnight - dayOffset * 1440;

  const [year, month, day] = eventDate.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + dayOffset));

  const date = [
    String(shifted.getUTCFullYear()).padStart(4, '0'),
    String(shifted.getUTCMonth() + 1).padStart(2, '0'),
    String(shifted.getUTCDate()).padStart(2, '0'),
  ].join('-');

  const clock = [
    String(Math.floor(minuteOfDay / 60)).padStart(2, '0'),
    String(minuteOfDay % 60).padStart(2, '0'),
  ].join(':');

  return `${date}T${clock}:00${EVENT_UTC_OFFSET}`;
}

/** A stored `scheduled_at` back as `HH:MM` in the tournament's own zone. */
export function clockFromTimestamp(timestamp: string): string {
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: EVENT_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp));
}

/** Calendar date of a timestamp in the tournament's fixed wall-clock zone. */
export function calendarDateFromTimestamp(timestamp: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: EVENT_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(timestamp));
  const values = new Map(parts.map((part) => [part.type, part.value]));

  return `${values.get('year')}-${values.get('month')}-${values.get('day')}`;
}

/** The roster team in a slot, or `null` for a bye, a feed, or a placeholder. */
function teamIdOf(slot: Slot): string | null {
  if (slot.kind !== 'team') return null;

  return isPlaceholderTeamId(slot.teamId) ? null : slot.teamId;
}

export interface MatchRowContext {
  tournamentId: string;
  /**
   * `matches.division_id`。
   *
   * 由呼叫端給，不從階段推回來。這一欄是 NOT NULL，而且和 `stage_id` 之間有一
   * 條 `(stage_id, division_id) → stages (id, division_id)` 的複合外鍵：兩者不
   * 一致的資料列插不進去。在這裡再推導一次，只是多一個會和資料庫吵架的地方。
   */
  divisionId: string;
  stageId: string;
  /** The same day rows and offsets the scheduler used. */
  days: readonly { date: string }[];
  dayOffsets: readonly number[];
  /** What the scheduler placed, by key. Walkovers are absent by design. */
  placements: Map<MatchKey, ScheduledMatch>;
}

/**
 * One stage's generated matches as rows ready to upsert.
 *
 * The score columns (`score_a`, `score_b`, `end_scores`) and `status` are
 * deliberately absent from every row. PostgREST builds its `ON CONFLICT DO
 * UPDATE SET` from the columns present in the payload, so leaving them out is
 * exactly what keeps a regeneration from wiping results that were already
 * entered. Adding them here — even as `null` — would undo the whole point.
 */
export function toMatchRows(
  matches: readonly GeneratedMatch[],
  context: MatchRowContext,
): TablesInsert<'matches'>[] {
  return matches.map((match) => {
    const placement = context.placements.get(match.key);
    const walkover = isWalkover(match);
    const day = placement && context.days[placement.dayIndex];

    return {
      tournament_id: context.tournamentId,
      division_id: context.divisionId,
      stage_id: context.stageId,
      match_key: match.key,
      round_no: match.round,
      group_no: match.group ?? null,
      team_a_id: teamIdOf(match.a),
      team_b_id: teamIdOf(match.b),
      // A walkover has no placement and must not be given one; anything else
      // without a placement is a scheduler bug, and a row with no court is a
      // visible symptom rather than a wrong time nobody questions.
      court_no: walkover ? null : (placement?.court ?? null),
      scheduled_at:
        walkover || !placement || !day
          ? null
          : eventTimestamp(day.date, placement.startMinute - context.dayOffsets[placement.dayIndex]),
      exact_time: placement?.exactTime ?? false,
      conditional: match.conditional ?? false,
    };
  });
}

/** The `stage_entries` rows for a stage whose entrants are known. */
export function toStageEntryRows(
  entrants: readonly { id: string; seed?: number | null }[],
  groupAssignments: Record<string, number>,
  context: { tournamentId: string; divisionId: string; stageId: string },
): TablesInsert<'stage_entries'>[] {
  return entrants
    .filter((team) => !isPlaceholderTeamId(team.id))
    .map((team, index) => ({
      tournament_id: context.tournamentId,
      division_id: context.divisionId,
      stage_id: context.stageId,
      team_id: team.id,
      group_no: groupAssignments[team.id] ?? null,
      // Position in the whole stage draw, unique across this stage. Grouped
      // draws flatten groups in group order, so ascending values within one
      // group are that group's bracketOrder. The tournament-wide `teams.seed`
      // is a different number and may be null.
      seed_in_stage: index + 1,
    }));
}
