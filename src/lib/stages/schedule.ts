/**
 * The schedule as the wall chart and the referees' clipboard read it.
 *
 * Everything the `/t/[id]/schedule` route needs that is not React: which matches
 * are actually played, what time each of them reads as, how they bucket into a
 * time × court grid, what a placeholder entrant is called, and which of them
 * cannot be played as scheduled.
 *
 * Pure — no database, no clock of its own — so `./schedule.test.ts` exercises it
 * directly. In particular the conflict check is *not* a second implementation:
 * it builds the engine's own `ScheduledMatch` / `GeneratedMatch` shapes out of
 * stored rows and hands them to `findConflicts`. A separate implementation would
 * drift from the one that guards generation, and the day it drifted a director
 * would be told their hand-placed match is fine when generation would refuse it.
 */

import type {
  GeneratedBracket,
  GeneratedMatch,
  ScheduleConflict,
  ScheduledMatch,
  Slot,
  Team,
} from '@/lib/engine';
import {
  findConflicts,
  generateDoubleElimination,
  generateGroupDoubleElimination,
  generateRoundRobin,
  generateSingleElimination,
  generateSwissRound1,
  occupancyMinutes,
} from '@/lib/engine';
import type { Division } from '@/lib/divisions/types';
import { matchOutcomeSlotLabel } from '@participant/model/slot-label';

import { bracketFieldSizeForAdvancement, formatClock } from './config';
import { describeFirstRoundAdvancementSlots, type AdvancementSlotDescription } from './advancement-slots';
import { describeStageMatchKey, formatStartTime, groupLetter, matchNumberLabel } from './labels';
import { calendarDateFromTimestamp, EVENT_TIME_ZONE } from './mapping';
import type { EventResources, MatchRecord, StageRecord } from './types';
import {
  PLACEHOLDER_TEAM_PREFIX,
  isPlaceholderTeamId,
  placeholderEntrants,
  toDivisionSchedule,
  toScheduleOptions,
} from './types';

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

/**
 * A start time as the schedule should read it, or `null` for a match that has
 * none.
 *
 * The 約 is the whole difference between a court call and a guess: `exact_time`
 * is false for every `ends` and `open` stage, where the clock is a planning
 * estimate. Presenting an estimate as a fact is how a director ends up
 * explaining to a team why their match started forty minutes late, so the
 * prefix is applied here rather than left to each caller to remember.
 */
export function formatScheduledTime(match: {
  scheduledAt: string | null;
  exactTime: boolean;
}): string | null {
  if (match.scheduledAt === null) return null;

  return formatStartTime(clockOf(match.scheduledAt), match.exactTime);
}

/** A stored `scheduled_at` as `HH:MM` in the tournament's own zone. */
function clockOf(timestamp: string): string {
  const parts = zonedParts(timestamp);

  return formatClock(parts.hour * 60 + parts.minute);
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function zonedParts(timestamp: string): ZonedParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: EVENT_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(timestamp));

  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? '0');

  return {
    year: read('year'),
    // `hourCycle` is not pinned, so 24:00 is a legal rendering of midnight.
    // Folding it to 0 keeps the day boundary where `eventMinute` puts it.
    hour: read('hour') % 24,
    month: read('month'),
    day: read('day'),
    minute: read('minute'),
  };
}

/**
 * A stored `scheduled_at` as minutes from midnight on the tournament's own day.
 *
 * Past midnight keeps counting — 25:10 is 1510, not 70 — because that is what
 * `eventTimestamp` wrote and because a tournament that overruns must sort after
 * the evening, not before the morning.
 */
export function eventMinute(timestamp: string, eventDate: string): number {
  const at = zonedParts(timestamp);
  const [year, month, day] = eventDate.split('-').map(Number);

  const dayOffset = Math.round(
    (Date.UTC(at.year, at.month - 1, at.day) - Date.UTC(year, month - 1, day)) / 86_400_000,
  );

  return dayOffset * 1440 + at.hour * 60 + at.minute;
}

/** How long a match of this stage occupies its court, excluding the buffer. */
export function playMinutes(stage: StageRecord): number {
  return occupancyMinutes({ ...stage.config.time, bufferMinutes: 0 });
}

// ---------------------------------------------------------------------------
// Placed, unplayed and conditional
// ---------------------------------------------------------------------------

/**
 * True for a match nobody turns up to play.
 *
 * `toMatchRows` gives a walkover neither a court nor a time, and gives every
 * other match both, so the pair is what identifies one. It is not a fixture: it
 * belongs in a list of byes with the team that advances, and never in the grid,
 * where it would occupy a slot no team is standing on.
 */
export function isUnplayed(match: Pick<MatchRecord, 'courtNo' | 'scheduledAt'>): boolean {
  return match.courtNo === null && match.scheduledAt === null;
}

/** A match with both a court and a time, i.e. one that appears on the grid. */
export interface PlacedMatch {
  match: MatchRecord;
  court: number;
  /** Minutes from midnight on the tournament's day. */
  minute: number;
  exact: boolean;
}

export function placedMatches(
  matches: readonly MatchRecord[],
  eventDate: string | null,
): PlacedMatch[] {
  if (eventDate === null) return [];

  return matches.flatMap((match) =>
    match.courtNo === null || match.scheduledAt === null
      ? []
      : [
          {
            match,
            court: match.courtNo,
            minute: eventMinute(match.scheduledAt, eventDate),
            exact: match.exactTime,
          },
        ],
  );
}

// ---------------------------------------------------------------------------
// Grid bucketing
// ---------------------------------------------------------------------------

/** The minimum a value needs to land in a cell of the time × court grid. */
export interface GridPlacement {
  court: number;
  /** Minutes from midnight on the tournament's day. */
  minute: number;
  exact: boolean;
}

export interface ScheduleGridSlot<T> {
  minute: number;
  /** `10:30`, or `約 10:30` when anything in the row is an estimate. */
  label: string;
  /** One entry per column of `courts`, in the same order. */
  cells: T[][];
}

export interface ScheduleGridModel<T> {
  /** Column headings, 1-based court numbers. */
  courts: number[];
  slots: ScheduleGridSlot<T>[];
}

/**
 * Bucket placed matches into rows of start time and columns of court.
 *
 * A cell is a list rather than a single match, because a referee is allowed to
 * double-book a court deliberately and the grid has to show that rather than
 * drop one of them. Courts beyond `courtCount` still get a column for the same
 * reason: a match sitting on a court the tournament no longer has is a problem
 * a director must be able to see.
 *
 * A row reads as an estimate — `約 10:30` — if *any* match in it is one. The
 * alternative rounds a row containing one estimated match up to a promise.
 */
export function buildScheduleGrid<T extends GridPlacement>(
  items: readonly T[],
  courtCount: number,
): ScheduleGridModel<T> {
  const highestCourt = items.reduce((max, item) => Math.max(max, item.court), courtCount);
  const courts = Array.from({ length: Math.max(1, highestCourt) }, (_unused, i) => i + 1);
  const columnOf = new Map(courts.map((court, index) => [court, index]));

  const byMinute = new Map<number, T[][]>();
  const exactByMinute = new Map<number, boolean>();

  for (const item of items) {
    let cells = byMinute.get(item.minute);

    if (!cells) {
      cells = courts.map(() => []);
      byMinute.set(item.minute, cells);
      exactByMinute.set(item.minute, true);
    }

    const column = columnOf.get(item.court);

    if (column === undefined) continue;

    cells[column].push(item);
    if (!item.exact) exactByMinute.set(item.minute, false);
  }

  const slots = [...byMinute.entries()]
    .sort(([x], [y]) => x - y)
    .map(([minute, cells]) => ({
      minute,
      label: formatStartTime(formatClock(minute), exactByMinute.get(minute) ?? true),
      cells,
    }));

  return { courts, slots };
}

// ---------------------------------------------------------------------------
// Placeholder entrants
// ---------------------------------------------------------------------------

/** What each side of a match is called when nobody has qualified for it yet. */
export interface PlaceholderLabels {
  a: string | null;
  b: string | null;
}

/**
 * `stage_id` and `match_key` together, because keys are unique per stage only.
 *
 * The separator is NUL: neither a UUID nor a match key can contain one, so the
 * pair round-trips unambiguously. Anything printable could in principle turn up
 * inside a future key and quietly merge two matches into one reference.
 */
const REF_SEPARATOR = '\u0000';

export function matchRef(stageId: string, matchKey: string): string {
  return `${stageId}${REF_SEPARATOR}${matchKey}`;
}

/** The bare `match_key` back out of a ref. Anything else is returned unchanged. */
export function matchKeyOf(ref: string): string {
  const cut = ref.indexOf(REF_SEPARATOR);

  return cut === -1 ? ref : ref.slice(cut + 1);
}

function generateBracket(stage: StageRecord, entrants: Team[]): GeneratedBracket {
  switch (stage.format) {
    case 'round_robin':
      return generateRoundRobin([...entrants], stage.config);
    case 'swiss':
      return generateSwissRound1([...entrants], stage.config);
    case 'single_elim':
      return generateSingleElimination([...entrants], stage.config);
    case 'double_elim':
      return generateDoubleElimination([...entrants], stage.config);
    case 'group_double_elim':
      return generateGroupDoubleElimination([...entrants], stage.config);
  }
}

function placeholderLabel(teamId: string, sourceStageName: string): string {
  const rank = teamId.slice(PLACEHOLDER_TEAM_PREFIX.length);

  return `「${sourceStageName}」第 ${rank} 名`;
}

/**
 * What the empty slots of every later stage are waiting for.
 *
 * A stage after the first is drawn against placeholder entrants and persisted
 * with both team columns NULL, so the row itself cannot say whether a null means
 * "qualifier 3 of the previous stage" or "the winner of an earlier bracket
 * match". The draw can: it is a pure function of the number of entrants, and
 * regeneration produces the same `match_key`s, so re-running it here recovers
 * exactly which placeholder sits in which slot.
 *
 * Showing `adv:1` on a wall chart tells a team nothing. Showing 「預賽」第 1 名
 * tells them what to win.
 */
export function derivePlaceholderLabels(
  stages: readonly StageRecord[],
  matches: readonly MatchRecord[] = [],
  printLabels?: Map<string, PlaceholderLabels>,
): Map<string, PlaceholderLabels> {
  const labels = new Map<string, PlaceholderLabels>();
  const byDivision = new Map<string, StageRecord[]>();
  const matchesByStage = new Map<string, MatchRecord[]>();

  for (const match of matches) {
    const stageMatches = matchesByStage.get(match.stageId);
    if (stageMatches === undefined) matchesByStage.set(match.stageId, [match]);
    else stageMatches.push(match);
  }

  for (const stage of stages) {
    const divisionStages = byDivision.get(stage.divisionId);

    if (divisionStages === undefined) byDivision.set(stage.divisionId, [stage]);
    else divisionStages.push(stage);
  }

  for (const divisionStages of byDivision.values()) {
    const ordered = divisionStages.sort((x, y) => x.stageOrder - y.stageOrder);

    for (let index = 0; index < ordered.length; index += 1) {
      const stage = ordered[index];
      const source = ordered[index - 1] ?? null;
      const advanceCount = source?.config.advanceCount ?? null;
      const stageMatches = matchesByStage.get(stage.id) ?? [];
      const fieldSize = source !== null && advanceCount !== null && advanceCount >= 2
        ? bracketFieldSizeForAdvancement(advanceCount, stage.config.byeRule)
        : source === null
          ? new Set(stageMatches.flatMap((match) => [match.teamAId, match.teamBId])
            .filter((teamId): teamId is string => teamId !== null)).size
          : 0;
      if (fieldSize < 2) continue;

      const bracket = generateBracket(stage, placeholderEntrants(fieldSize));
      const matchByKey = new Map(stageMatches.map((match) => [match.matchKey, match]));
      const nameOf = (slot: Slot): string | null => {
        if (slot.kind === 'team' && isPlaceholderTeamId(slot.teamId) && source !== null) {
          return placeholderLabel(slot.teamId, source.name);
        }
        if (slot.kind !== 'winner_of' && slot.kind !== 'loser_of') return null;

        const feederNo = matchByKey.get(slot.matchKey)?.matchNo;
        if (feederNo != null) return matchOutcomeSlotLabel(feederNo, slot.kind === 'winner_of' ? 'winner' : 'loser');
        const feederLabel = describeStageMatchKey(slot.matchKey, stages, stage.id);
        return `${feederLabel} ${slot.kind === 'winner_of' ? '勝隊' : '敗隊'}`;
      };
      const rankName = (rank: number): string => {
        if (rank === 1) return '冠軍';
        if (rank === 2) return '亞軍';
        if (rank === 3) return '季軍';
        return `第 ${rank} 名`;
      };
      const advancementSlots = source === null
        ? null
        : describeFirstRoundAdvancementSlots(source, stage);
      const advancementLabel = (slot: AdvancementSlotDescription): string => {
        switch (slot.kind) {
          case 'group-rank':
            return `${groupLetter(stages, source.id, slot.group)} 組${rankName(slot.rank)}`;
          case 'pending-draw':
            return `上一階段分組${rankName(slot.rank)}`;
          case 'best-next':
            return `${slot.rank === 3 ? '最佳第三名' : `最佳第 ${slot.rank} 名`}（第 ${slot.order} 順位）`;
        }
      };
      const printLabel = (slot: Slot, advancement: AdvancementSlotDescription | null): string | null => {
        if (advancement?.kind === 'group-rank' && source !== null) {
          return `「${groupLetter(stages, source.id, advancement.group)} 組」第 ${advancement.rank} 名`;
        }
        if (advancement?.kind === 'pending-draw' && slot.kind === 'team' && isPlaceholderTeamId(slot.teamId)) {
          return `籤位 ${slot.teamId.slice(PLACEHOLDER_TEAM_PREFIX.length)}`;
        }
        return advancement === null ? nameOf(slot) : advancementLabel(advancement);
      };
      const firstRound = bracket.matches
        .filter((match) => match.round === 1)
        .sort((left, right) => left.key.localeCompare(right.key, 'en', { numeric: true }));
      const firstRoundIndex = new Map(firstRound.map((match, index) => [match.key, index]));

      for (const match of bracket.matches) {
        const matchIndex = firstRoundIndex.get(match.key);
        const describedA = matchIndex === undefined ? null : (advancementSlots?.[matchIndex * 2] ?? null);
        const describedB = matchIndex === undefined ? null : (advancementSlots?.[matchIndex * 2 + 1] ?? null);
        const entry = {
          a: match.round === 1 && describedA !== null ? advancementLabel(describedA) : nameOf(match.a),
          b: match.round === 1 && describedB !== null ? advancementLabel(describedB) : nameOf(match.b),
        };

        if (entry.a !== null || entry.b !== null) {
          labels.set(matchRef(stage.id, match.key), entry);
        }
        if (printLabels) {
          const a = printLabel(match.a, describedA);
          const b = printLabel(match.b, describedB);
          if (a !== null || b !== null) printLabels.set(matchRef(stage.id, match.key), { a, b });
        }
      }
    }
  }

  return labels;
}

// ---------------------------------------------------------------------------
// Conflicts
// ---------------------------------------------------------------------------

export interface ScheduleConflictDetail {
  kind: ScheduleConflict['kind'] | 'team_buffer' | 'court_buffer' | 'trial_team_buffer';
  /** `matchRef` values, so a caller can highlight the rows involved. */
  refs: string[];
  /** A sentence naming the matches and, where relevant, the teams. */
  message: string;
  teamId?: string;
  playEndsAt?: string;
  earliestStartAt?: string;
}

export interface ScheduleConfirmation {
  status: 'needs_confirmation';
  revision: number;
  warningKey: string;
  warnings: ScheduleConflictDetail[];
}

export type ManualMatchRef = { stageId: string; matchKey: string; matchId?: string };
export interface ActiveCourtOverlap {
  match: ManualMatchRef;
  other: ManualMatchRef;
  blocked: { matchId: string; called: boolean; started: boolean }[];
}

export interface ConflictContext {
  stages: readonly StageRecord[];
  matches: readonly MatchRecord[];
  /** 賽事層級的比賽日與場地池。 */
  resources: EventResources;
  /**
   * 這場賽事的每一個組別。
   *
   * 引擎判「排在比賽時間外」時，對照的是**這一場比賽自己那個組別**的開放時段，
   * 而一場比賽屬於哪一組是它的階段說的（`stages.division_id`）。整場賽事一次產
   * 生賽程之後，`matches` 裡本來就同時有好幾個組別的比賽，全部拿第一個組別的時
   * 段去量，會把只打第 2 天的組別整個報成排在比賽時間外。
   *
   * 認不出組別的比賽退回用整場賽事的時段——那比直接判它違規好，理由見
   * `findConflicts`。
   */
  divisions: readonly Division[];
  /** The trusted first event-day date. Without one nothing is placed, so nothing clashes. */
  eventDate: string | null;
  teamNames: ReadonlyMap<string, string>;
}

/** A match as a phrase a director can find on the draw sheet. */
export function describeMatch(
  match: MatchRecord,
  stageName: string,
  stages: readonly StageRecord[] = [],
): string {
  const number = matchNumberLabel(match.matchNo);
  const within =
    match.groupNo === null
      ? describeStageMatchKey(match.matchKey, stages, match.stageId)
      : `${groupLetter(stages, match.stageId, match.groupNo)} 組 · 第 ${match.roundNo} 輪`;

  return `${number === null ? '' : `${number} · `}${stageName} · ${within}`;
}

/**
 * The same, with the fixture spelled out.
 *
 * Used by conflict messages, where the position alone is not enough: three
 * matches of A 組 第 1 輪 read identically, and "A 組 · 第 1 輪 和 A 組 · 第 1 輪
 * 撞在一起" names neither of the two a director has to move.
 */
export function describeMatchWithFixture(
  match: MatchRecord,
  stageName: string,
  teamNames: ReadonlyMap<string, string>,
  stages: readonly StageRecord[] = [],
): string {
  const nameOf = (teamId: string | null): string =>
    teamId === null ? '待定' : (teamNames.get(teamId) ?? '（已刪除的隊伍）');

  return `${describeMatch(match, stageName, stages)}（${nameOf(match.teamAId)} vs ${nameOf(match.teamBId)}）`;
}

/**
 * Every match that cannot be played as scheduled.
 *
 * The engine decides what a conflict *is*; this only translates. Composite refs
 * are handed to it as keys because `match_key` is unique per stage, not per
 * tournament — two round-robin stages both contain `rr:g1:r1:m1`, and a shared
 * key would make the engine compare a qualifying match against a final.
 */
const MAX_OCCUPANCY_MINUTES = 10_080;

export function scheduledPlayMinutes(stage: StageRecord): number {
  return Math.min(playMinutes(stage), MAX_OCCUPANCY_MINUTES);
}

type MatchStartState = Pick<MatchRecord, 'status' | 'actualStartedAt'>;

export function hasMatchStarted(match: MatchStartState): boolean {
  return match.status !== 'done' && (match.status !== 'pending' || match.actualStartedAt != null);
}

export function releasedCourtPair(
  moving: MatchStartState & Pick<MatchRecord, 'id'>,
  other: Pick<MatchRecord, 'id' | 'status'>,
  calledIds?: ReadonlySet<string>,
): boolean {
  return other.status === 'done' && !calledIds?.has(other.id)
    && (calledIds?.has(moving.id) === true || hasMatchStarted(moving));
}

export function courtOccupancyMinutes(time: StageRecord['config']['time']): number {
  return Math.min(occupancyMinutes(time), MAX_OCCUPANCY_MINUTES);
}

function scheduledMatchName(match: MatchRecord, context: MatchPairContext) {
  return match.matchNo === null
    ? describeMatchWithFixture(match, context.stages.find(({ id }) => id === match.stageId)?.name ?? '', context.teamNames, context.stages)
    : `第 ${match.matchNo} 場`;
}

function scheduledCourtPhrase(match: MatchRecord, context: MatchPairContext, suffix: string) {
  const name = context.resources.courts.find(({ courtNo }) => courtNo === match.courtNo)?.name?.trim();
  return name ? name + suffix : `場地 ${match.courtNo} ${suffix}`;
}

export function describeActiveCourtOverlap(overlap: ActiveCourtOverlap, context: ConflictContext): string {
  const byRef = new Map(context.matches.map((match) => [matchRef(match.stageId, match.matchKey), match]));
  const first = byRef.get(matchRef(overlap.match.stageId, overlap.match.matchKey));
  const second = byRef.get(matchRef(overlap.other.stageId, overlap.other.matchKey));
  if (!first || !second) return '所選場地的比賽時間與已叫場或已開打的場次重疊，請改排其他時間或場地。';
  const protectedMatch = overlap.blocked.find(({ started }) => started) ?? overlap.blocked[0];
  const other = protectedMatch.matchId === first.id ? second : first;
  const active = other === first ? second : first;
  const status = protectedMatch.started ? '已開打' : '已叫場';
  const next = protectedMatch.started ? '請改排其他時間或場地。' : '請改排其他時間或場地，或先取消叫場。';
  return `${scheduledMatchName(active, context)}${status}，與${scheduledMatchName(other, context)}在${scheduledCourtPhrase(first, context, '的比賽時間重疊')}。${next}`;
}

function teamTurnaroundWarnings(context: ConflictContext, relevant?: ReadonlySet<string>): ScheduleConflictDetail[] {
  const stages = new Map(context.stages.map((stage) => [stage.id, stage]));
  type Interval = { match: MatchRecord; ref: string; start: number; playEnd: number; restEnd: number };
  const byTeam = new Map<string, Interval[]>();
  for (const match of context.matches) {
    const stage = stages.get(match.stageId);
    const start = Date.parse(match.scheduledAt ?? '');
    if (!stage || match.courtNo === null || !Number.isFinite(start)) continue;
    const ref = matchRef(match.stageId, match.matchKey);
    const playEnd = start + Math.min(playMinutes(stage), MAX_OCCUPANCY_MINUTES) * 60_000;
    const restEnd = start + courtOccupancyMinutes(stage.config.time) * 60_000;
    for (const id of new Set([match.teamAId, match.teamBId])) {
      if (id === null || isPlaceholderTeamId(id)) continue;
      const list = byTeam.get(id);
      const interval = { match, ref, start, playEnd, restEnd };
      if (list) list.push(interval);
      else byTeam.set(id, [interval]);
    }
  }

  const warnings: ScheduleConflictDetail[] = [];
  for (const [teamId, intervals] of byTeam) {
    intervals.sort((a, b) => a.start - b.start || a.ref.localeCompare(b.ref));
    for (const [index, earlier] of intervals.entries()) {
      if (earlier.restEnd <= earlier.playEnd) continue;
      for (let i = index + 1; i < intervals.length; i++) {
        const later = intervals[i];
        if (later.start >= earlier.restEnd) break;
        if (later.start < earlier.playEnd || (relevant && !relevant.has(earlier.ref) && !relevant.has(later.ref))) continue;
        const earliestStartAt = new Date(earlier.restEnd).toISOString();
        const { hour, minute } = zonedParts(earliestStartAt);
        const earliest = formatClock(hour * 60 + minute);
        const team = context.teamNames.get(teamId) ?? '（已刪除的隊伍）';
        warnings.push({ kind: 'team_buffer', refs: [earlier.ref, later.ref], teamId,
          playEndsAt: new Date(earlier.playEnd).toISOString(), earliestStartAt,
          message: `${team} 在${scheduledMatchName(earlier.match, context)}後休息不足，最早 ${earliest} 可開始` });
      }
    }
  }
  return warnings;
}

export function assessManualSchedule(context: ConflictContext, options: {
  refs?: ReadonlySet<string>;
  courtRefs?: ReadonlySet<string>;
  calledIds?: ReadonlySet<string>;
  publishing?: boolean;
  teamBufferOnly?: boolean;
} = {}): { warnings: ScheduleConflictDetail[]; hard: ScheduleConflictDetail[] } {
  const { refs, courtRefs = refs, calledIds, publishing, teamBufferOnly } = options;
  const warnings = teamTurnaroundWarnings(context, refs);
  const hard: ScheduleConflictDetail[] = [];
  if (teamBufferOnly) return { warnings, hard };
  const matches = new Map(context.matches.map((match) => [matchRef(match.stageId, match.matchKey), match]));
  const stages = new Map(context.stages.map((stage) => [stage.id, stage]));

  for (const collision of findScheduleConflicts(context, { includeCourtBuffer: true })) {
    const changed = collision.kind === 'court_double_booked' ? courtRefs : refs;
    if (changed && !collision.refs.some((ref) => changed.has(ref))) continue;
    if (collision.kind !== 'court_double_booked') {
      (publishing ? hard : warnings).push(collision);
      continue;
    }
    const first = matches.get(collision.refs[0])!;
    const second = matches.get(collision.refs[1])!;
    if (!publishing && courtRefs) {
      const firstChanged = courtRefs.has(collision.refs[0]);
      const secondChanged = courtRefs.has(collision.refs[1]);
      if (firstChanged !== secondChanged
        && (firstChanged ? releasedCourtPair(first, second, calledIds) : releasedCourtPair(second, first, calledIds))) continue;
    }
    const startA = Date.parse(first.scheduledAt ?? '');
    const startB = Date.parse(second.scheduledAt ?? '');
    const endOf = (match: MatchRecord, start: number) =>
      start + scheduledPlayMinutes(stages.get(match.stageId)!) * 60_000;
    const playOverlap = startA < endOf(second, startB) && startB < endOf(first, startA);
    const pair = `${scheduledMatchName(first, context)}與${scheduledMatchName(second, context)}`;
    if (!playOverlap) {
      warnings.push({ ...collision, kind: 'court_buffer', message: `${pair}的場地緩衝不足` });
      continue;
    }
    const blocked = [first, second].map((match) => ({
      matchId: match.id, called: calledIds?.has(match.id) ?? false,
      started: hasMatchStarted(match),
    })).filter(({ called, started }) => called || started);
    if (!publishing && blocked.length) {
      hard.push({ ...collision, message: describeActiveCourtOverlap({ match: first, other: second, blocked }, context) });
      continue;
    }
    (publishing ? hard : warnings).push({ ...collision, message: `${pair}在${scheduledCourtPhrase(first, context, '時間重疊')}` });
  }
  return { warnings, hard };
}

type MatchPairContext = Pick<ConflictContext, 'stages' | 'divisions' | 'teamNames' | 'resources'>;

export function describeScheduleOverlap(
  kind: 'court_overlap' | 'team_overlap',
  first: MatchRecord,
  second: MatchRecord,
  context: MatchPairContext,
  teamId?: string,
): string {
  const { stages, divisions, teamNames } = context;
  const nameOf = (match: MatchRecord) => {
    const stage = stages.find(({ id }) => id === match.stageId);
    const divisionName = divisions.find(({ id }) => id === stage?.divisionId)?.name ?? '未命名組別';
    if (match.matchNo !== null) return `場次 ${match.matchNo}（${divisionName}）`;
    const teamName = (id: string | null) => id === null ? '待定' : teamNames.get(id) ?? '（已刪除的隊伍）';
    return `${divisionName}的${stage?.name ?? '階段'}第 ${match.roundNo} 輪，${teamName(match.teamAId)} vs ${teamName(match.teamBId)}`;
  };
  const pair = `${nameOf(first)}與${nameOf(second)}`;
  if (kind === 'team_overlap') {
    const shared = teamId ?? [first.teamAId, first.teamBId].find(
      (id) => id !== null && (id === second.teamAId || id === second.teamBId),
    );
    return `${(shared && teamNames.get(shared)) || '同一隊'}在同一時間排了兩場：${pair}。`;
  }
  return `${pair}在${scheduledCourtPhrase(first, context, '的佔用時間重疊')}。`;
}

// PostgREST preserves the fractional seconds of timestamptz. Date.parse
// discards digits past milliseconds, which can hide a half-open boundary clash.
function timestampMicros(timestamp: string | null): bigint | null {
  if (timestamp === null) return null;
  const milliseconds = Date.parse(timestamp);
  if (!Number.isFinite(milliseconds)) return null;
  const fractional = timestamp.match(/:\d{2}\.\d{3}(\d{1,3})/)?.[1] ?? '';
  return BigInt(milliseconds) * BigInt(1_000) + BigInt(fractional.padEnd(3, '0'));
}

/** F3c's cross-division placement check after the target division is redrawn. */
export function findRetainedCourtOverlap(
  context: ConflictContext,
  replacements: readonly MatchRecord[],
  retained: readonly MatchRecord[],
): string | null {
  type Occupancy = { match: MatchRecord; start: bigint; end: bigint; retained: boolean };
  const byCourt = new Map<number, Occupancy[]>();
  const stages = new Map(context.stages.map((stage) => [stage.id, stage]));

  function collect(matches: readonly MatchRecord[], isRetained: boolean) {
    for (const match of matches) {
      const stage = stages.get(match.stageId);
      if (match.courtNo === null || stage === undefined) continue;
      const start = timestampMicros(match.scheduledAt);
      if (start === null) continue;
      const end = start + BigInt(courtOccupancyMinutes(stage.config.time)) * BigInt(60_000_000);
      const interval = { match, start, end, retained: isRetained };
      const court = byCourt.get(match.courtNo);
      if (court) court.push(interval);
      else byCourt.set(match.courtNo, [interval]);
    }
  }

  collect(replacements, false);
  collect(retained, true);
  for (const intervals of byCourt.values()) {
    intervals.sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
    let kept: Occupancy | undefined;
    let replacement: Occupancy | undefined;
    for (const interval of intervals) {
      const other = interval.retained ? replacement : kept;
      if (other && interval.start < other.end) {
        const [first, second] = interval.retained ? [other, interval] : [interval, other];
        return describeScheduleOverlap('court_overlap', first.match, second.match, context);
      }
      // Only the interval ending latest on each side can overlap a later start.
      const sameSide = interval.retained ? kept : replacement;
      if (sameSide && sameSide.end >= interval.end) continue;
      if (interval.retained) kept = interval;
      else replacement = interval;
    }
  }
  return null;
}

function courtConflicts(
  placed: readonly PlacedMatch[],
  stages: ReadonlyMap<string, StageRecord>,
): ScheduleConflict[] {
  type Interval = { key: string; start: number; end: number };
  const courts = new Map<number, Interval[]>();
  for (const { match, court } of placed) {
    const stage = stages.get(match.stageId);
    const start = Date.parse(match.scheduledAt ?? '');
    if (stage === undefined || !Number.isFinite(start)) continue;
    const entry = {
      key: matchRef(match.stageId, match.matchKey),
      start,
      end: start + courtOccupancyMinutes(stage.config.time) * 60_000,
    };
    const intervals = courts.get(court);
    if (intervals === undefined) courts.set(court, [entry]);
    else intervals.push(entry);
  }

  const conflicts: ScheduleConflict[] = [];
  for (const intervals of courts.values()) {
    intervals.sort((a, b) => a.start - b.start);
    for (const [index, earlier] of intervals.entries()) {
      for (let laterIndex = index + 1; laterIndex < intervals.length; laterIndex += 1) {
        const later = intervals[laterIndex];
        if (later.start >= earlier.end) break;
        conflicts.push({
          kind: 'court_double_booked',
          matchKeys: [earlier.key, later.key].sort(),
          message: '',
        });
      }
    }
  }
  return conflicts;
}

export function findScheduleConflicts(
  context: ConflictContext,
  { includeCourtBuffer = false, includeTeamBuffer = false, newMatchRefsForTeamBuffer }: {
    includeCourtBuffer?: boolean;
    includeTeamBuffer?: boolean;
    newMatchRefsForTeamBuffer?: ReadonlySet<string>;
  } = {},
): ScheduleConflictDetail[] {
  const placed = placedMatches(context.matches.filter(({ scheduledAt }) =>
    !includeCourtBuffer || scheduledAt === null || Number.isFinite(Date.parse(scheduledAt))), context.eventDate);

  if (placed.length === 0) return [];

  const stagesById = new Map(context.stages.map((stage) => [stage.id, stage]));
  const byRef = new Map(placed.map((entry) => [matchRef(entry.match.stageId, entry.match.matchKey), entry]));

  // 一天都沒有就沒有「比賽時間」可言，於是每一場都會被判成排在比賽時間外——那是
  // 一整頁沒有任何人做得了什麼的紅字。這種賽事還沒有設定過場地與比賽日，先讓它
  // 安靜。
  if (context.resources.days.length === 0) return [];

  // `ScheduleOptions` 是場館的；每個組別自己的每日時間跟著它自己的
  // `DivisionSchedule` 走。這和產生賽程時交給排程器的是同一組東西。
  const options = toScheduleOptions(context.resources, null);
  const divisions = context.divisions.map((division) =>
    toDivisionSchedule(context.resources, division, []),
  );
  // 一場比賽屬於哪一組，由它的階段說。認不出階段的那一場給一個不在 `divisions`
  // 裡的 id，`findConflicts` 會讓它退回整場賽事的時段。
  const UNKNOWN_DIVISION = '__unknown__';
  const dayIndexByDate = new Map(context.resources.days.map(({ date }, index) => [date, index]));

  const scheduled: ScheduledMatch[] = placed.map((entry) => ({
    key: matchRef(entry.match.stageId, entry.match.matchKey),
    divisionId: stagesById.get(entry.match.stageId)?.divisionId ?? UNKNOWN_DIVISION,
    court: entry.court,
    startMinute: entry.minute,
    dayIndex: dayIndexByDate.get(calendarDateFromTimestamp(entry.match.scheduledAt!)) ?? -1,
    durationMinutes: Math.min(stagesById.has(entry.match.stageId)
      ? playMinutes(stagesById.get(entry.match.stageId)!)
      : 0, includeCourtBuffer ? MAX_OCCUPANCY_MINUTES : Infinity),
    exactTime: entry.exact,
  }));

  // Only the two team columns matter to the engine's team check, so the shim
  // carries them and nothing else. An unresolved slot constrains nothing, which
  // is exactly what `winner_of` means to `findConflicts`.
  const shims: GeneratedMatch[] = placed.map((entry) => ({
    key: matchRef(entry.match.stageId, entry.match.matchKey),
    round: entry.match.roundNo,
    a:
      entry.match.teamAId === null
        ? { kind: 'winner_of', matchKey: '' }
        : { kind: 'team', teamId: entry.match.teamAId },
    b:
      entry.match.teamBId === null
        ? { kind: 'winner_of', matchKey: '' }
        : { kind: 'team', teamId: entry.match.teamBId },
  }));

  const overlapsAndWindows = findConflicts(
    scheduled,
    shims,
    (match) => [match.a, match.b].flatMap((slot) => (slot.kind === 'team' ? [slot.teamId] : [])),
    options,
    divisions,
    newMatchRefsForTeamBuffer === undefined ? undefined : {
      newMatchKeys: newMatchRefsForTeamBuffer,
      occupancyByMatch: new Map(placed.flatMap(({ match }) => {
        const stage = stagesById.get(match.stageId);
        return stage === undefined ? [] : [[matchRef(match.stageId, match.matchKey), occupancyMinutes(stage.config.time)] as const];
      })),
    },
  );

  const conflicts = includeCourtBuffer
    ? [...courtConflicts(placed, stagesById), ...overlapsAndWindows.filter(({ kind }) => kind !== 'court_double_booked')]
    : overlapsAndWindows;

  const nameOf = (ref: string): string => {
    const entry = byRef.get(ref);

    if (!entry) return ref;

    return describeMatchWithFixture(
      entry.match,
      stagesById.get(entry.match.stageId)?.name ?? '',
      context.teamNames,
      context.stages,
    );
  };

  const seen = new Set<string>();

  const details = conflicts.flatMap((conflict) => {
    const fingerprint = `${conflict.kind} ${conflict.matchKeys.join(' ')}`;

    if (seen.has(fingerprint)) return [];

    seen.add(fingerprint);

    return [
      {
        kind: conflict.kind,
        refs: conflict.matchKeys,
        message: includeCourtBuffer && (conflict.kind === 'court_double_booked' || conflict.kind === 'team_double_booked')
          ? describeScheduleOverlap(
            conflict.kind === 'court_double_booked' ? 'court_overlap' : 'team_overlap',
            byRef.get(conflict.matchKeys[0])!.match,
            byRef.get(conflict.matchKeys[1])!.match,
            context,
          )
          : conflictMessage(conflict, byRef, nameOf, context),
      },
    ];
  });
  return includeTeamBuffer ? [...details, ...teamTurnaroundWarnings(context)] : details;
}

function conflictMessage(
  conflict: ScheduleConflict,
  byRef: ReadonlyMap<string, PlacedMatch>,
  nameOf: (ref: string) => string,
  context: ConflictContext,
): string {
  const named = conflict.matchKeys.map(nameOf).join('、');

  switch (conflict.kind) {
    case 'court_double_booked': {
      const court = byRef.get(conflict.matchKeys[0])?.court;

      return `場地 ${court ?? '—'} 同一時段排了兩場：${named}。`;
    }
    case 'team_double_booked': {
      const teamsOf = (ref: string): string[] => {
        const match = byRef.get(ref)?.match;

        return match ? [match.teamAId, match.teamBId].filter((id): id is string => id !== null) : [];
      };

      const first = teamsOf(conflict.matchKeys[0]);
      const shared = first.filter((id) => teamsOf(conflict.matchKeys[1] ?? '').includes(id));
      const names = shared.map((id) => context.teamNames.get(id) ?? '（已刪除的隊伍）').join('、');

      return `${names || '同一隊'} 同一時段要打兩場：${named}。`;
    }
    case 'inside_break': {
      const label = conflict.breakLabel?.trim() || '休息時間';

      return `${named} 排在${label}裡面。`;
    }
    // 落在所有開放時段之外，而且不是被某一段休息接住的：開賽前、收場後，或者
    // 這個組別根本沒有要打的日子。和 `inside_break` 分家純粹是為了這句話說得
    // 出口——「排在午休裡面」和「排在比賽時間外」要求主辦方做的事並不一樣。
    case 'outside_playing_hours':
      return `${named} 排在比賽時間外面。`;
  }
}
