import type { ManualRankingRecord } from '@/lib/stages/manual-ranking-records';
/**
 * The public scoreboard's read model — the pure half.
 *
 * `/p/[slug]` shows exactly what the three private pages show, so it builds its
 * views out of the same modules they do (`@/lib/stages/*`). What is genuinely
 * new here is the one question only a spectator asks: **is it over, and who
 * won?** A director reads that off the bracket they have been watching all day;
 * somebody who has just opened the link on their phone needs it stated.
 *
 * No database, no React, no clock — `./board.test.ts` exercises it directly.
 * The I/O half is `./read.ts`.
 */

import type { Team } from '@/lib/engine';
import type { Division, EventDay } from '@/lib/divisions/types';
import { planPropagation, resolveStagePlaces } from '@/lib/stages/propagate';
import { buildStageStandings } from '@/lib/stages/results';
import type { StageEntryRecord } from '@/lib/stages/repository';
import { hasSwissReservationShape } from '@/lib/stages/swiss';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { matchRef } from '@/lib/stages/schedule';
import type { TieResolutionRecord } from '@/lib/stages/tie-resolution-records';
import type { TeamRecord } from '@/lib/teams/repository';
import { SLUG_PATTERN } from '@/lib/tournaments/slug';

/**
 * Whether a path segment can possibly be a `public_slug`.
 *
 * `tournaments.public_slug` carries `check (public_slug ~ '^[a-z0-9-]{6,64}$')`,
 * so anything else cannot match a row and is a 404 without a round-trip. This is
 * a cheap-request guard, not an authorisation check: the grant, the RLS policy
 * and `is_public` are what decide whether a real slug resolves.
 */
export function isPublicSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug);
}

// ---------------------------------------------------------------------------
// URL selection
// ---------------------------------------------------------------------------

export type PublicBoardView = 'now' | 'schedule' | 'bracket' | 'standings' | 'info';

/** The five tabs, in the order the board shows them. */
export const PUBLIC_BOARD_VIEWS: readonly PublicBoardView[] = [
  'now',
  'schedule',
  'bracket',
  'standings',
  'info',
];

/**
 * Views that older links name. `results` was the four-tab board's standings
 * tab; links to it were pasted into group chats and keep working.
 */
const LEGACY_PUBLIC_BOARD_VIEWS: ReadonlyMap<string, PublicBoardView> = new Map([
  ['results', 'standings'],
]);

export interface PublicBoardQuery {
  view?: unknown;
  d?: unknown;
  sd?: unknown;
  day?: unknown;
  rankStage?: unknown;
  rankGroup?: unknown;
}

/** The only selection a public page is allowed to use after parsing a URL. */
export interface PublicBoardSelection {
  view: PublicBoardView;
  /** The trusted zero-based day index, or the first day when one exists. */
  dayIndex: number | null;
  dayOrder: number | null;
  /** The trusted division order, or null for all divisions on the schedule. */
  divisionOrder: number | null;
  /** The trusted division id resolved from `divisionOrder`, never from a query. */
  divisionId: string | null;
  /** True only when the URL explicitly names a trusted division. */
  hasUrlDivision?: boolean;
  /** Empty means all trusted divisions on the schedule. */
  scheduleDivisionIds?: readonly string[];
}

type TrustedDivision = Pick<Division, 'id' | 'divisionOrder'>;
type TrustedDay = Pick<EventDay, 'dayOrder'>;

export interface PublicBoardScheduleSelectors {
  days: readonly Pick<EventDay, 'dayOrder'>[];
  divisions: readonly Pick<Division, 'id' | 'divisionOrder'>[];
}

/** Sort the display metadata before any URL value is resolved against it. */
export function trustedPublicDivisions<T extends TrustedDivision>(
  divisions: readonly T[],
): T[] {
  return [...divisions].sort(
    (left, right) => left.divisionOrder - right.divisionOrder || left.id.localeCompare(right.id),
  );
}

export function trustedPublicDays<T extends TrustedDay>(days: readonly T[]): T[] {
  return [...days].sort((left, right) => left.dayOrder - right.dayOrder);
}

function strictPositiveOrder(value: unknown): number | null {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;

  const order = Number(value);

  return Number.isSafeInteger(order) ? order : null;
}

/** Unknown values, including query arrays, intentionally select the now view. */
export function parsePublicBoardView(value: unknown): PublicBoardView {
  if (typeof value !== 'string') return 'now';
  if ((PUBLIC_BOARD_VIEWS as readonly string[]).includes(value)) return value as PublicBoardView;

  return LEGACY_PUBLIC_BOARD_VIEWS.get(value) ?? 'now';
}

/**
 * Resolve all public selectors against the rows already read for the board.
 *
 * The URL can name an order, but it can never name a database id. A focused
 * bracket/standings view needs one division, so an absent or stale `d` falls
 * back to the first trusted division; now, schedule and info deliberately treat
 * the same input as "all". A day always falls back to the first trusted day.
 */
export function parsePublicBoardSelection(
  query: PublicBoardQuery,
  schedule: PublicBoardScheduleSelectors,
): PublicBoardSelection {
  const view = parsePublicBoardView(query.view);
  const divisions = trustedPublicDivisions(schedule.divisions);
  const days = trustedPublicDays(schedule.days);
  const firstDivision = divisions[0];
  const firstDay = days[0];
  const requestedDivision = strictPositiveOrder(query.d);
  const requestedDay = strictPositiveOrder(query.day);
  const division =
    requestedDivision === null
      ? undefined
      : divisions.find((entry) => entry.divisionOrder === requestedDivision);
  let scheduleDivisionIds = division === undefined ? [] : [division.id];
  if (view === 'schedule' && typeof query.sd === 'string') {
    const orders = new Set(query.sd === 'all' ? [] : query.sd.split(',').map(strictPositiveOrder));
    const ids = divisions.filter((entry) => orders.has(entry.divisionOrder)).map((entry) => entry.id);
    scheduleDivisionIds = ids.length === divisions.length ? [] : ids;
  }

  const dayIndex =
    requestedDay === null
      ? firstDay === undefined
        ? null
        : 0
      : days.findIndex((entry) => entry.dayOrder === requestedDay);
  const resolvedDayIndex = dayIndex === -1 ? (firstDay === undefined ? null : 0) : dayIndex;
  const day = resolvedDayIndex === null ? undefined : days[resolvedDayIndex];

  if (view === 'schedule' || view === 'now' || view === 'info') {
    return {
      view,
      dayIndex: resolvedDayIndex,
      dayOrder: day?.dayOrder ?? null,
      divisionOrder: division?.divisionOrder ?? null,
      divisionId: division?.id ?? null,
      hasUrlDivision: division !== undefined,
      scheduleDivisionIds,
    };
  }

  const effectiveDivision = division ?? firstDivision;

  return {
    view,
    dayIndex: resolvedDayIndex,
    dayOrder: day?.dayOrder ?? null,
    divisionOrder: effectiveDivision?.divisionOrder ?? null,
    scheduleDivisionIds,
    divisionId: effectiveDivision?.id ?? null,
    hasUrlDivision: division !== undefined,
  };
}

/**
 * Build a public link from trusted selection values only.
 *
 * The default now view and first trusted day are omitted because the
 * parser restores them. The schedule argument is required so an order absent
 * from the trusted snapshot can never be serialized.
 */
export interface PublicBoardHrefInput {
  view: PublicBoardView;
  divisionOrder: number | null;
  dayOrder: number | null;
}

export function canonicalPublicBoardHref(
  basePath: string,
  selection: PublicBoardHrefInput,
  schedule: PublicBoardScheduleSelectors,
): string {
  const params = new URLSearchParams();
  const divisions = trustedPublicDivisions(schedule.divisions);
  const days = trustedPublicDays(schedule.days);
  const divisionOrder =
    selection.divisionOrder !== null &&
    divisions.some((division) => division.divisionOrder === selection.divisionOrder)
      ? selection.divisionOrder
      : null;
  const dayOrder =
    selection.dayOrder !== null && days.some((day) => day.dayOrder === selection.dayOrder)
      ? selection.dayOrder
      : null;

  if (selection.view !== 'now') params.set('view', selection.view);
  if (divisionOrder !== null) params.set('d', String(divisionOrder));
  if (dayOrder !== null && dayOrder !== days[0]?.dayOrder) {
    params.set('day', String(dayOrder));
  }

  const cleanBase = basePath.split('?')[0] ?? basePath;
  const encoded = params.toString();

  return encoded.length === 0 ? cleanBase : `${cleanBase}?${encoded}`;
}

// ---------------------------------------------------------------------------
// Exact division scope
// ---------------------------------------------------------------------------

export interface PublicDivisionScope {
  stages: StageRecord[];
  matches: MatchRecord[];
  teams: TeamRecord[];
  entries: StageEntryRecord[];
  /** #19: recorded play-offs; present only when the caller read them. */
  manualRankings?: readonly ManualRankingRecord[];
  tieResolutions?: TieResolutionRecord[];
}

export interface PublicDivisionScopeInput {
  divisionId: string;
  stages: readonly StageRecord[];
  matches: readonly MatchRecord[];
  teams: readonly TeamRecord[];
  entries: readonly StageEntryRecord[];
  manualRankings?: readonly ManualRankingRecord[];
  tieResolutions?: readonly TieResolutionRecord[];
}

/** Keep the records of these stages, and the key only when the input had it. */
function scopedResolutions(
  records: readonly TieResolutionRecord[] | undefined,
  stageIds: ReadonlySet<string>,
): Pick<PublicDivisionScope, 'tieResolutions'> {
  return records === undefined
    ? {}
    : { tieResolutions: records.filter((record) => stageIds.has(record.stageId)) };
}

/**
 * Scope every child collection through the trusted stage/division relation.
 *
 * Stage ids are the only bridge matches and entries have, while teams carry the
 * division id directly. Rows that cannot be proved to belong to this exact
 * division are omitted rather than being folded into a sibling division.
 */
export function scopePublicDivision(
  input: PublicDivisionScopeInput,
): PublicDivisionScope {
  const stages = input.stages.filter((stage) => stage.divisionId === input.divisionId);
  const stageIds = new Set(stages.map((stage) => stage.id));

  return {
    stages,
    matches: input.matches.filter((match) => stageIds.has(match.stageId)),
    teams: input.teams.filter((team) => team.divisionId === input.divisionId),
    entries: input.entries.filter((entry) => stageIds.has(entry.stageId)),
    ...scopedResolutions(input.tieResolutions, stageIds),
    ...(input.manualRankings === undefined ? {} : { manualRankings: input.manualRankings.filter(r => stageIds.has(r.stageId)) }),
  };
}

/**
 * The rows a public board may show: everything that belongs to a division on
 * the trusted schedule. A stage (and its matches and entries) or a team whose
 * division is not listed is dropped rather than shown under another division.
 * A tournament with no divisions on its schedule keeps every row.
 */
export function trustedPublicRows(input: {
  divisions: readonly Pick<Division, 'id'>[];
  stages: readonly StageRecord[];
  matches: readonly MatchRecord[];
  teams: readonly TeamRecord[];
  entries: readonly StageEntryRecord[];
  manualRankings?: readonly ManualRankingRecord[];
  tieResolutions?: readonly TieResolutionRecord[];
}): PublicDivisionScope {
  if (input.divisions.length === 0) {
    return {
      stages: [...input.stages],
      matches: [...input.matches],
      teams: [...input.teams],
      entries: [...input.entries],
      ...(input.manualRankings === undefined ? {} : { manualRankings: [...input.manualRankings] }),
      ...(input.tieResolutions === undefined ? {} : { tieResolutions: [...input.tieResolutions] }),
    };
  }

  const divisionIds = new Set(input.divisions.map((division) => division.id));
  const stages = input.stages.filter((stage) => divisionIds.has(stage.divisionId));
  const stageIds = new Set(stages.map((stage) => stage.id));

  return {
    stages,
    matches: input.matches.filter((match) => stageIds.has(match.stageId)),
    teams: input.teams.filter((team) => divisionIds.has(team.divisionId)),
    entries: input.entries.filter((entry) => stageIds.has(entry.stageId)),
    ...scopedResolutions(input.tieResolutions, stageIds),
    ...(input.manualRankings === undefined ? {} : { manualRankings: input.manualRankings.filter(r => stageIds.has(r.stageId)) }),
  };
}

export interface ChampionView {
  /** The stage that decided it, e.g. `決賽`. */
  stageName: string;
  teamName: string;
}

export interface ChampionInput {
  stages: readonly StageRecord[];
  matches: readonly MatchRecord[];
  teams: readonly Team[];
  entries: readonly { stageId: string; teamId: string; groupNo: number | null }[];
  manualRankings?: readonly ManualRankingRecord[];
  tieResolutions?: readonly TieResolutionRecord[];
}

const DELETED_TEAM = '（已刪除的隊伍）';

/**
 * The tournament's champion, or `null` while there is not one.
 *
 * Decided by the last stage that has any matches — not the last stage that
 * exists, because a final drawn but never generated has decided nothing, and not
 * the first stage to finish, because qualifying finishing does not crown
 * anybody.
 *
 * Both halves defer to code that already exists. An elimination stage asks
 * `resolveStagePlaces`, which is the one place that knows a reset grand final
 * can be over after game one. A round robin or Swiss stage asks
 * `buildStageStandings` and refuses while it is provisional, so a leader with
 * matches left to play is never announced as the winner.
 *
 * `null` in three honest cases: nothing decided yet, a grouped final (which has
 * one table per group and therefore no single first place), and a tie for first
 * that the tiebreakers did not separate — where naming one of them would be a
 * fabrication.
 */
export function findChampion(input: ChampionInput): ChampionView | null {
  const decision = findChampionDecision(input);

  if (decision === null) return null;

  const names = new Map(input.teams.map((team) => [team.id, team.name]));

  return { stageName: decision.stageName, teamName: names.get(decision.teamId) ?? DELETED_TEAM };
}

/** The ids behind `findChampion`, for callers that hand data on rather than print it. */
export interface ChampionDecision {
  stageId: string;
  stageName: string;
  teamId: string;
}

/**
 * `findChampion`'s rule, returning ids. The public API (`./contract/to-v1.ts`)
 * reports the same champion the page prints, so both go through this one rule.
 */
export function findChampionDecision(input: ChampionInput): ChampionDecision | null {
  const ordered = [...input.stages].sort((x, y) => x.stageOrder - y.stageOrder);
  const withMatches = ordered.filter((stage) =>
    input.matches.some((match) => match.stageId === stage.id),
  );
  const final = withMatches[withMatches.length - 1];

  if (final === undefined) return null;

  const stageMatches = input.matches.filter((match) => match.stageId === final.id);

  if (final.format === 'single_elim' || final.format === 'double_elim') {
    const first = resolveStagePlaces(final, stageMatches).first;

    return first === undefined
      ? null
      : { stageId: final.id, stageName: final.name, teamId: first };
  }

  const standings = buildStageStandings({
    stage: final,
    matches: stageMatches,
    teams: input.teams,
    entries: input.entries.filter((entry) => entry.stageId === final.id),
    voided: new Set(planPropagation(ordered, input.matches).voided),
    tieResolutions: input.tieResolutions,
    manualRankings: input.manualRankings ?? [],
  });

  if (standings.provisional || standings.tables.length !== 1) return null;

  const leaders = standings.tables[0].standings.filter((row) => row.rank === 1);

  if (leaders.length !== 1) return null;

  return { stageId: final.id, stageName: final.name, teamId: leaders[0].teamId };
}

export interface BoardProgress {
  /** Matches somebody actually plays — walkovers excluded. */
  playable: number;
  finished: number;
  /** True once every playable match has a result. */
  complete: boolean;
}

/**
 * How far through the day the tournament is.
 *
 * Walkovers and unfilled Swiss reservation slots are not counted on either side
 * of the ratio. Nobody plays them, and counting a reservation reports a match
 * that has not been paired yet.
 */
export function boardProgress(
  matches: readonly MatchRecord[],
  voided: ReadonlySet<string> = new Set(),
  standings: readonly { provisional?: boolean }[] = [],
): BoardProgress {
  const playable = matches.filter(
    (match) =>
      !voided.has(matchRef(match.stageId, match.matchKey)) &&
      !hasSwissReservationShape(match) &&
      (match.courtNo !== null || match.scheduledAt !== null),
  );
  const finished = playable.filter(
    (match) => match.scoreA !== null && match.scoreB !== null && match.status === 'done',
  );
  const hasUnpairedReservation = matches.some(
    (match) => !voided.has(matchRef(match.stageId, match.matchKey)) && hasSwissReservationShape(match),
  );

  return {
    playable: playable.length,
    finished: finished.length,
    complete: playable.length > 0 && finished.length === playable.length && !hasUnpairedReservation && !standings.some((table) => table.provisional === true),
  };
}
