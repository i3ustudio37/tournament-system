import type { ManualRankingRecord } from './manual-ranking-records';
/**
 * Stored matches → engine results → standings.
 *
 * The seam this file exists for is one column pair: `matches.team_a_id` and
 * `matches.team_b_id` are NULL for two completely unrelated reasons, and the
 * standings table is wrong in a *different direction* for each of them.
 *
 *  - **A bye.** The draw put nothing on that side, so nobody was ever going to
 *    play here and the other side advances free. `computeStandings` wants this
 *    as a `MatchResult` whose opponent is `BYE_TEAM_ID`: played, won, no points.
 *    Dropping it loses a walkover win that genuinely counts — and in Swiss,
 *    where a bye is handed out every round of an odd field, that is most of the
 *    table.
 *
 *  - **An unresolved slot.** A real fixture whose entrant has not been decided:
 *    a bracket slot fed by a match nobody has played, or a later stage drawn
 *    against placeholder qualifiers. It is not a result at all. Feeding it in as
 *    a bye awards a free win that was never played.
 *
 * ## How the two are told apart
 *
 * Not by the team columns, which are identical, but by the placement, because
 * that is the one thing the writer records differently. `toMatchRows` in
 * `./mapping.ts` gives a walkover neither a court nor a time — deliberately, so
 * that a fixture nobody turns up for never books a piste — and gives every other
 * match both, from the scheduler. `isUnplayed` in `./schedule.ts` is that same
 * rule, and the schedule page's 輪空 list and `adjustMatch`'s refusal already
 * rest on it. So:
 *
 *     bye        ⟺ a null team column on a match with no court and no time
 *     unresolved ⟺ a null team column on a match that has both
 *
 * Two corroborating facts from `match_key` and the stage's format, both checked
 * here rather than assumed:
 *
 *  1. A `rr:` key can never be a bye. `generateRoundRobin` emits no match at all
 *     for the bye seat — the team drawn against it simply sits the round out,
 *     because a round robin has nothing to advance to. A round-robin row with a
 *     null column is therefore always a later stage waiting on qualifiers.
 *  2. A walkover whose *present* side is also null (a bye in a stage drawn
 *     against placeholders — the free pass belongs to a qualifier nobody has
 *     produced yet) names no winner, so it is not a result either. It counts as
 *     unresolved until the previous stage decides who gets it.
 *
 * Pure — no database, no clock — so `./results.test.ts` exercises it directly.
 */

import type {
  CrossGroupRule,
  MatchResult,
  Standing,
  StageConfig,
  Team,
  TieResolution,
  TiebreakRule,
} from '@/lib/engine';
import { BYE_TEAM_ID, computeStandings, tiebreakRuleAllowed } from '@/lib/engine';
import type { Json } from '@/lib/supabase/database.types';

import { swissStageComplete } from './swiss';
import { isUnplayed, matchRef } from './schedule';
import { groupAdvanceCountsState } from './group-advance-counts';
import { crossGroupRuleOf, tiebreakRuleOf } from './ranking-text';
import type { TieResolutionRecord } from './tie-resolution-records';
import type { MatchRecord, MatchStatus, StageRecord } from './types';

// ---------------------------------------------------------------------------
// Per-end scores
// ---------------------------------------------------------------------------

/** One end (mène): points scored by side A and side B. */
export interface EndScore {
  a: number;
  b: number;
}

/**
 * The most points one end can produce.
 *
 * Six boules per side, and the scoring side counts every boule closer to the
 * jack than its opponent's best — so six is the ceiling, not a house rule.
 */
export const MAX_END_POINTS = 6;

/** A stored `matches.end_scores` back as ends, or `null` when unreadable. */
export function readEndScores(raw: Json | null): EndScore[] | null {
  if (!Array.isArray(raw)) return null;

  const ends: EndScore[] = [];

  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length < 2) return null;

    const [a, b] = entry;

    if (typeof a !== 'number' || typeof b !== 'number') return null;
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b < 0) return null;

    ends.push({ a, b });
  }

  return ends;
}

/**
 * Ends as the column stores them: `[[a, b], ...]`.
 *
 * A pair per end rather than an object per end, because this is the shape the
 * migration's own comment documents and the one already in the database.
 */
export function writeEndScores(ends: readonly EndScore[]): Json {
  return ends.map((end) => [end.a, end.b]) as unknown as Json;
}

/**
 * What the ends add up to.
 *
 * The totals are *derived*, never entered: `score_a` / `score_b` are what the
 * standings read and what the public scoreboard prints, and a referee who
 * corrects one end must not have to remember to correct the total too.
 */
export function endTotals(ends: readonly EndScore[]): { a: number; b: number } {
  return ends.reduce(
    (total, end) => ({ a: total.a + end.a, b: total.b + end.b }),
    { a: 0, b: 0 },
  );
}

// ---------------------------------------------------------------------------
// What a row actually is
// ---------------------------------------------------------------------------

/** A match row with its per-end scores read back. */
export interface ScoredMatchRecord extends MatchRecord {
  endScores: EndScore[] | null;
}

export type MatchShape =
  /** Both sides known. It can be played, and scored. */
  | { kind: 'playable'; teamAId: string; teamBId: string }
  /** Nobody plays it; `winnerTeamId` advances free. */
  | { kind: 'bye'; winnerTeamId: string }
  /** A real fixture whose entrant is not decided yet. Not a result. */
  | { kind: 'awaiting' };

const ROUND_ROBIN_PREFIX = 'rr:';

/**
 * Which of the three a stored row is. See the file header for the rule.
 */
export function classifyMatch(
  match: Pick<MatchRecord, 'matchKey' | 'teamAId' | 'teamBId' | 'courtNo' | 'scheduledAt'>,
): MatchShape {
  if (match.teamAId !== null && match.teamBId !== null) {
    return { kind: 'playable', teamAId: match.teamAId, teamBId: match.teamBId };
  }

  // A round robin never produces a bye row, whatever its placement looks like.
  if (match.matchKey.startsWith(ROUND_ROBIN_PREFIX)) return { kind: 'awaiting' };

  if (!isUnplayed(match)) return { kind: 'awaiting' };

  const present = match.teamAId ?? match.teamBId;

  // A walkover in a stage drawn against placeholders: the free pass is real but
  // belongs to a qualifier who does not exist yet, so there is no winner to
  // credit and nothing to count.
  return present === null ? { kind: 'awaiting' } : { kind: 'bye', winnerTeamId: present };
}

/** True for a match a referee can enter a score against right now. */
export function isScorable(match: Pick<MatchRecord, 'teamAId' | 'teamBId'>): boolean {
  return match.teamAId !== null && match.teamBId !== null;
}

/** True once a match carries a final, countable result. */
export function isDecided(
  match: Pick<MatchRecord, 'status' | 'scoreA' | 'scoreB'>,
): boolean {
  return match.status === 'done' && match.scoreA !== null && match.scoreB !== null;
}

// ---------------------------------------------------------------------------
// Rows → engine results
// ---------------------------------------------------------------------------

/**
 * The results the engine should count, from the rows as stored.
 *
 * A bye is emitted the moment it exists, because it is already decided — there
 * is no game to wait for. Everything else is emitted only once it is `done` with
 * both scores, which is exactly what `matches_done_has_scores` and
 * the stage-aware draw guard guarantee in the database.
 *
 * The result key is `matchRef(stageId, matchKey)` rather than the bare
 * `match_key`, because keys are unique per stage only: two round-robin stages
 * both contain `rr:g1:r1:m1`.
 *
 * `keyOf` overrides that for the one caller that cannot use it:
 * `generateSwissNextRound` recovers the round number by matching the result key
 * against `/^swiss:r(\d+):/`, so it has to be handed bare `match_key`s. Passing
 * it composite refs would leave every round looking like round 1 and pair the
 * same round over and over.
 */
export function toMatchResults(
  matches: readonly MatchRecord[],
  keyOf: (match: MatchRecord) => string = (match) => matchRef(match.stageId, match.matchKey),
): MatchResult[] {
  return matches.flatMap((match) => {
    const shape = classifyMatch(match);
    const key = keyOf(match);

    if (shape.kind === 'bye') {
      // Scores of zero, and the engine discards them anyway: a walkover must
      // not move anyone's point difference.
      return [{ key, teamAId: shape.winnerTeamId, teamBId: BYE_TEAM_ID, scoreA: 0, scoreB: 0 }];
    }

    if (shape.kind === 'awaiting') return [];
    if (!isDecided(match)) return [];

    return [
      {
        key,
        teamAId: shape.teamAId,
        teamBId: shape.teamBId,
        scoreA: match.scoreA ?? 0,
        scoreB: match.scoreB ?? 0,
      },
    ];
  });
}

/**
 * Matches that can be played but have not produced a result yet.
 *
 * `voided` is `planPropagation`'s list of `matchRef`s — matches the stage has
 * already settled without playing, which today means only a reset grand final
 * the winners'-bracket champion made unnecessary. Such a row keeps the court and
 * time it was drawn with, so `classifyMatch` reads it as `awaiting` and it would
 * otherwise be counted forever: the standings would stay provisional and
 * `advancementBlock` would refuse to send anybody to the next stage, for a match
 * nobody is ever going to play. The void rule itself is not restated here — it
 * belongs to `resolveStage`, and under that to the engine.
 */
export function countOutstanding(
  matches: readonly MatchRecord[],
  voided: ReadonlySet<string> = new Set(),
): number {
  return matches.filter((match) => {
    if (voided.has(matchRef(match.stageId, match.matchKey))) return false;

    const shape = classifyMatch(match);

    if (shape.kind === 'bye') return false;
    if (shape.kind === 'awaiting') return true;

    return !isDecided(match);
  }).length;
}

// ---------------------------------------------------------------------------
// The advancement line
// ---------------------------------------------------------------------------

/**
 * How one table's share of the qualifying places breaks down.
 *
 * `advanceCount` is a stage-wide number — the next stage is drawn against that
 * many placeholder entrants — so a grouped stage has to split it. The places
 * divide evenly first; whatever is left over cannot be settled inside a single
 * group, because point difference is not comparable between groups that have
 * played different opponents. Those places are reported as contested rather than
 * silently awarded, and the teams in reach of them are marked as such.
 */
export interface AdvancementSlots {
  /** Places this table decides by itself. */
  guaranteed: number;
  /** Further places decided against the other groups. Zero when it divides. */
  contested: number;
}

export function splitAdvancement(advanceCount: number, groupCount: number): AdvancementSlots {
  const groups = Math.max(1, groupCount);

  return {
    guaranteed: Math.floor(advanceCount / groups),
    contested: advanceCount % groups,
  };
}

/**
 * The slots of every group, in group order. With `groupAdvanceCounts` each group
 * has exactly its own number of guaranteed places and none contested; without
 * it every group gets the even split `splitAdvancement` reports.
 */
export function splitAdvancementByGroup(
  advanceCount: number,
  groupCount: number,
  groupAdvanceCounts?: readonly number[],
): AdvancementSlots[] {
  const groups = Math.max(1, groupCount);

  if (groupAdvanceCounts !== undefined && groupAdvanceCounts.length === groups) {
    return groupAdvanceCounts.map((count) => ({ guaranteed: count, contested: 0 }));
  }

  return Array.from({ length: groups }, () => splitAdvancement(advanceCount, groups));
}

export type AdvanceState =
  /** Through, on the results so far. */
  | 'qualified'
  /** Level with, or competing for, a place that is not settled. */
  | 'contending'
  | 'out';

/**
 * Which teams are above the line.
 *
 * Ties are the whole difficulty. `computeStandings` gives genuinely level teams
 * the *same* rank, so "rank ≤ places" would put three teams into two places and
 * read as though all three were through. A tie is therefore only qualified when
 * the whole tied cluster fits inside the guaranteed places; a cluster that
 * straddles the line is contending, which is the truth — they have to be
 * separated before anyone knows.
 */
export function markAdvancement(
  standings: readonly Standing[],
  slots: AdvancementSlots,
): Map<string, AdvanceState> {
  const clusterSize = new Map<number, number>();

  for (const standing of standings) {
    clusterSize.set(standing.rank, (clusterSize.get(standing.rank) ?? 0) + 1);
  }

  const states = new Map<string, AdvanceState>();
  const reach = slots.guaranteed + slots.contested;

  for (const standing of standings) {
    const lastPosition = standing.rank + (clusterSize.get(standing.rank) ?? 1) - 1;

    if (lastPosition <= slots.guaranteed) states.set(standing.teamId, 'qualified');
    else if (standing.rank <= Math.max(reach, slots.guaranteed)) {
      states.set(standing.teamId, 'contending');
    } else states.set(standing.teamId, 'out');
  }

  return states;
}

// ---------------------------------------------------------------------------
// Whole tables
// ---------------------------------------------------------------------------

export interface StandingsTable {
  /** 1-based group number, or `null` for a stage that runs as one table. */
  group: number | null;
  standings: Standing[];
  advancement: Map<string, AdvanceState>;
  slots: AdvancementSlots | null;
  /** Matches in this table still to be decided. Non-zero means provisional. */
  outstanding: number;
  /** Display count; Swiss excludes unassigned reserved slots, matching swissDrawnMatchesFinished. */
  drawnOutstanding: number;
}

export interface StageStandings {
  stageId: string;
  stageName: string;
  format: StageConfig['format'];
  allowDraws?: boolean;
  /** The rule the tables were ranked by (#19); `diff-v1` for a stage without one. */
  tiebreakRule: TiebreakRule;
  /** How equal places in different groups compare (#19); `manual` without a key. */
  crossGroupRule: CrossGroupRule;
  /** This stage's cross-group tie resolutions, for `planAdvancement`. */
  crossGroupResolutions: TieResolution[];
  tables: StandingsTable[];
  /** `null` when nothing runs after this stage. */
  advanceCount: number | null;
  /** Per-group advance counts in group order, when the stage sets them (#18). */
  groupAdvanceCounts?: readonly number[] | null;
  /** True while any match in the stage is undecided. */
  provisional: boolean;
}

export interface StageStandingsInput {
  manualRankings: readonly ManualRankingRecord[];
  stage: StageRecord;
  /** Every match of this stage. */
  matches: readonly MatchRecord[];
  /** The whole roster, so a team's name is available for the stable sort. */
  teams: readonly Team[];
  /**
   * `stage_entries` for this stage, when they exist. Only the first stage has
   * them — a later stage is drawn against qualifiers nobody has produced — so
   * the entrants of a later stage are recovered from its own matches instead.
   */
  entries: readonly { teamId: string; groupNo: number | null }[];
  /**
   * `matchRef` values that `planPropagation` reports as settled without being
   * played. Omitting them leaves a voided reset final counted as outstanding,
   * which is what the scoring page already knows it is not.
   */
  voided?: ReadonlySet<string>;
  /**
   * The tournament's tie resolutions (#19); only this stage's group-scope
   * records are used. A record only orders a tie made of exactly its teams.
   */
  tieResolutions?: readonly TieResolutionRecord[];
}

/**
 * One stage's table, or one table per group.
 *
 * Groups come from `stage_entries` where they exist and from the matches' own
 * `group_no` otherwise, so a table is never missing a team that has drawn every
 * one of its matches into a bye.
 */
export function buildStageStandings(input: StageStandingsInput): StageStandings {
  const { stage } = input;
  const byId = new Map(input.teams.map((team) => [team.id, team]));

  /** Team → group, from the entries first and the matches as a fallback. */
  const groupOf = new Map<string, number>();
  const participants = new Set<string>();

  for (const entry of input.entries) {
    participants.add(entry.teamId);
    if (entry.groupNo !== null) groupOf.set(entry.teamId, entry.groupNo);
  }

  for (const match of input.matches) {
    for (const teamId of [match.teamAId, match.teamBId]) {
      if (teamId === null) continue;

      participants.add(teamId);

      if (match.groupNo !== null && !groupOf.has(teamId)) groupOf.set(teamId, match.groupNo);
    }
  }

  const field: Team[] = [...participants]
    .flatMap((teamId) => {
      const team = byId.get(teamId);

      return team ? [team] : [];
    })
    .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));

  const results = toMatchResults(input.matches);
  const grouped = stage.format === 'group_double_elim'
    || (stage.format === 'round_robin' && (stage.config.groupCount ?? 1) > 1);
  const groupCount = grouped ? (stage.config.groupCount ?? 1) : 1;
  const advanceCount = stage.config.advanceCount ?? null;
  const countsState = groupAdvanceCountsState(stage.config);
  // A malformed key is not read as an even split here: the advancement planner
  // sees no per-group counts and the database refuses the stored value anyway.
  const groupAdvanceCounts =
    grouped && advanceCount !== null && (countsState === 'equal' || countsState === 'unequal')
      ? stage.config.groupAdvanceCounts ?? null
      : null;
  const groupSlots = advanceCount === null
    ? null
    : splitAdvancementByGroup(advanceCount, groupCount, groupAdvanceCounts ?? undefined);
  const slotsOf = (group: number | null): AdvancementSlots | null =>
    groupSlots === null ? null : groupSlots[(group ?? 1) - 1] ?? groupSlots[0] ?? null;

  const assignments = grouped
    ? Object.fromEntries([...groupOf].filter(([teamId]) => participants.has(teamId)))
    : undefined;

  // #19: a stage without a rule key and without play-off records takes the
  // untouched legacy path, so its table is byte-for-byte what it always was.
  const tiebreakRule = tiebreakRuleOf(stage.config);
  const resolutions = (input.tieResolutions ?? [])
    .filter((record) => record.stageId === stage.id && record.scope === 'group')
    .map((record) => ({ teamIds: [...record.teamIds], method: record.method }));
  // #67: Swiss stages too, when they carry a valid rule or a record.
  const allowDraws = stage.format === 'round_robin' && stage.config.allowDraws === true;
  const ranked = (stage.format === 'round_robin' || stage.format === 'swiss') &&
    (allowDraws || tiebreakRuleAllowed(stage.format, stage.config.tiebreakRule) || resolutions.length > 0);
  const manual = (stage.format === 'round_robin' || stage.format === 'swiss')
    ? input.manualRankings.filter(record => record.stageId === stage.id) : [];
  const standings = ranked
    ? computeStandings(field, results, assignments, {
        rule: tiebreakRule, resolutions, allowDraws, manual, pointsToWin: stage.config.pointsToWin,
        byeWinScore: stage.config.byeWinScore, byeLoseScore: stage.config.byeLoseScore,
        entrantIds: new Set(input.entries.map(({ teamId }) => teamId)),
      })
    : computeStandings(field, results, assignments, { manual });

  const tableOf = (group: number | null, rows: Standing[]): StandingsTable => {
    const slots = slotsOf(group);
    const matches = input.matches.filter((match) => group === null || match.groupNo === group);
    const outstanding = countOutstanding(matches, input.voided);
    return {
      group,
      standings: rows,
      advancement: slots === null ? new Map() : markAdvancement(rows, slots),
      slots,
      outstanding,
      drawnOutstanding: stage.format === 'swiss'
        ? countOutstanding(
            matches.filter((match) => match.teamAId !== null || match.teamBId !== null),
            input.voided,
          )
        : outstanding,
    };
  };

  const tables = grouped
    ? [...new Set(standings.map((row) => row.group ?? 1))]
        .sort((x, y) => x - y)
        .map((group) => tableOf(group, standings.filter((row) => (row.group ?? 1) === group)))
    : [tableOf(null, standings)];

  return {
    stageId: stage.id,
    stageName: stage.name,
    format: stage.format,
    ...(allowDraws ? { allowDraws } : {}),
    tiebreakRule,
    crossGroupRule: crossGroupRuleOf(stage.config),
    crossGroupResolutions: (input.tieResolutions ?? [])
      .filter((record) => record.stageId === stage.id && record.scope === 'cross_group')
      .map((record) => ({ teamIds: [...record.teamIds], method: record.method })),
    tables,
    advanceCount,
    ...(groupAdvanceCounts === null ? {} : { groupAdvanceCounts }),
    provisional: stage.format === 'swiss'
      ? !swissStageComplete(stage, input.matches)
      : countOutstanding(input.matches, input.voided) > 0,
  };
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

/**
 * The status a match takes once these scores are stored.
 *
 * `done` needs two scores and a winner, unless this round-robin stage allows
 * draws. A save that does not meet the bar lands as `playing`.
 * A referee entering a running score mid-match is doing something legitimate.
 */
export function statusFor(scoreA: number, scoreB: number, finish: boolean, config?: Pick<StageConfig, 'format' | 'allowDraws'>): MatchStatus {
  const allowDraws = config?.format === 'round_robin' && config.allowDraws === true;
  return finish && (scoreA !== scoreB || allowDraws) ? 'done' : 'playing';
}
