/**
 * What a regeneration is allowed to do to a stage that already has matches.
 *
 * `matches` carries `unique (stage_id, match_key)` and `match_key` is stable
 * across regeneration, so the safe operation is an upsert on that pair — never
 * a delete-then-insert. The difference matters the moment a director fixes the
 * day start time after entering three results: the same keys come back, the
 * upsert rewrites court and time, and the scores are untouched because the
 * payload never mentions them.
 *
 * The same reasoning applies to the team columns, and for the same reason it is
 * a preservation rather than a refusal. A later stage is drawn against
 * placeholders — the generator has no qualifiers to write, so it emits `null` —
 * and advancement fills those columns afterwards, sometimes with a place the
 * director broke a tie for by hand. Upserting the generator's `null` over that
 * would throw the whole advancement away to re-time the day. So a slot the
 * generator leaves empty keeps whatever is stored in it, and only a slot the
 * generator actually fills is rewritten. That covers both empty kinds — the
 * placeholder-drawn stage and a bracket slot fed by an earlier match — while a
 * first-stage row still takes its entrants from the draw, because there the
 * generator names them.
 *
 * Two things can still destroy a result, and both are refused here rather than
 * performed:
 *
 *   * a key that is no longer produced — the match is gone, and with it any
 *     score it carried;
 *   * a key that survives but whose teams changed — the score stays attached to
 *     a fixture that is no longer the one that was played.
 *
 * Refusing is the right answer for both. Regeneration is a convenience;
 * silently losing entered results is not recoverable, and the director who
 * meant it can delete the stage.
 *
 * Pure, so `./plan.test.ts` exercises the rule without a database.
 */

import type { TablesInsert } from '@/lib/supabase/database.types';

import type { MatchStatus } from './types';

export type ScheduleRegenerationPreflight =
  | { ok: true }
  | { ok: false; playingCount: number };

/**
 * Refuse a tournament-wide schedule regeneration while any match is playing.
 *
 * The caller passes every existing match, not only rows for the stages it is
 * about to regenerate: all divisions share the same courts and a re-timing of
 * one stage can move matches in another. Keeping this pure makes that scope
 * explicit and lets the rule be exercised without a database.
 */
export function preflightScheduleRegeneration(
  matches: readonly { status: MatchStatus }[],
): ScheduleRegenerationPreflight {
  const playingCount = matches.filter((match) => match.status === 'playing').length;

  return playingCount === 0 ? { ok: true } : { ok: false, playingCount };
}

/** As much of an existing row as the decision needs. */
export interface ExistingMatch {
  matchKey: string;
  teamAId: string | null;
  teamBId: string | null;
  scoreA: number | null;
  scoreB: number | null;
}

export type BlockReason = 'removed' | 'teams_changed';

export interface BlockedMatch {
  matchKey: string;
  reason: BlockReason;
}

export interface StageWritePlan {
  /** Rows to upsert on `(stage_id, match_key)`. */
  upserts: TablesInsert<'matches'>[];
  /** Keys to delete, because this generation no longer produces them. */
  deleteKeys: string[];
  /**
   * Why the whole regeneration must be refused. Non-empty means nothing is
   * written — not for this stage and not for any other, because a tournament
   * half-regenerated is a schedule nobody can read.
   */
  blocked: BlockedMatch[];
}

/** A match with a score recorded on either side is a played match. */
function hasScore(match: ExistingMatch): boolean {
  return match.scoreA !== null || match.scoreB !== null;
}

/**
 * A generated row the new draw does not intend anybody to play: a walkover.
 *
 * The rule is the one the module header states and `isUnplayed` owns — a bye is
 * the row with neither a court nor a time — read here off the insert payload the
 * generator produced rather than off a stored record.
 */
function isWalkover(row: TablesInsert<'matches'>): boolean {
  return (row.court_no ?? null) === null && (row.scheduled_at ?? null) === null;
}

/**
 * One generated row, with the slots the generator left empty taken from the row
 * already stored under the same key.
 *
 * Only the empty ones. A slot the generator filled is the draw speaking, and the
 * draw wins: regenerating a first stage after the roster changed has to be able
 * to move a team, and preserving what was there would quietly refuse to.
 *
 * And never in a way that contradicts what the new draw made of the key. A key
 * the new draw turned into a *walkover* is not the same fixture at a new time:
 * raising `advanceCount` from 4 to 6 turns `se:r1:m1` from a contested match
 * into 「adv:1 對輪空」, emitted with neither a court nor a time precisely so that
 * nobody turns up for it. Restoring both of the teams that played the old
 * fixture would leave a row with two teams, a score and no placement — a shape
 * the bye rule reads as 輪空 while `classifyMatch` still calls it playable.
 * Leaving the generator's `null`s there instead makes the teams differ, which is
 * what `planStageWrite` already refuses over, by name.
 *
 * Preserving *one* side of a walkover is still right, and is the common case: a
 * later stage's bye row carries the qualifier advancement wrote into it, and the
 * generator has no qualifiers to re-emit, so re-timing the day must not empty it.
 */
function preserveFilledSlots(
  row: TablesInsert<'matches'>,
  prior: ExistingMatch | undefined,
): TablesInsert<'matches'> {
  if (prior === undefined) return row;

  const teamA = (row.team_a_id ?? null) ?? prior.teamAId;
  const teamB = (row.team_b_id ?? null) ?? prior.teamBId;

  if (isWalkover(row) && teamA !== null && teamB !== null) return row;

  if (teamA === (row.team_a_id ?? null) && teamB === (row.team_b_id ?? null)) return row;

  return { ...row, team_a_id: teamA, team_b_id: teamB };
}

export function planStageWrite(
  generated: readonly TablesInsert<'matches'>[],
  existing: readonly ExistingMatch[],
): StageWritePlan {
  const existingByKey = new Map(existing.map((row) => [row.matchKey, row]));
  const upserts = generated.map((row) =>
    preserveFilledSlots(row, existingByKey.get(row.match_key)),
  );
  const generatedByKey = new Map(upserts.map((row) => [row.match_key, row]));
  const deleteKeys: string[] = [];
  const blocked: BlockedMatch[] = [];

  for (const row of existing) {
    const next = generatedByKey.get(row.matchKey);

    if (!next) {
      if (hasScore(row)) blocked.push({ matchKey: row.matchKey, reason: 'removed' });
      else deleteKeys.push(row.matchKey);
      continue;
    }

    if (!hasScore(row)) continue;

    // Ordered, not as a set: `score_a` belongs to `team_a_id`, so swapping the
    // two sides makes the recorded score read backwards.
    const sameTeams =
      (next.team_a_id ?? null) === row.teamAId && (next.team_b_id ?? null) === row.teamBId;

    if (!sameTeams) blocked.push({ matchKey: row.matchKey, reason: 'teams_changed' });
  }

  return { upserts, deleteKeys, blocked };
}
