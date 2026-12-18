/**
 * Score entry — what may be entered, and what a referee is shown when it may not.
 *
 * Two halves, both pure so `./scoring.test.ts` exercises them without a database
 * or a browser:
 *
 *  1. **Validation.** A Server Action is a public HTTP endpoint reachable with
 *     any payload whatever the page renders, and `matches.score_a` has only
 *     `>= 0` on it. The points cap, the no-draw rule and the per-end rules live
 *     here, and every message names the thing it is about — a referee at the
 *     piste cannot act on 「輸入不正確」.
 *
 *  2. **Playability.** Which matches can be scored now, and for the ones that
 *     cannot, *why*: which earlier match has to finish first, or which place in
 *     the previous stage is still open. Hiding them would leave a director
 *     wondering whether the draw is broken.
 */

import type { MatchKey, StageConfig, StageFormat } from '@/lib/engine';
import { matchOutcomeSlotLabel } from '@participant/model/slot-label';
import { buildFeedEdges } from './bracket';
import { describeMatchKey, describeStageMatchKey, groupLabel, groupLetter } from './labels';
import { classifyMatch, endTotals, MAX_END_POINTS, type EndScore } from './results';
import { matchRef } from './schedule';
import type { MatchRecord, StageRecord } from './types';

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export type ScoreField = 'scoreA' | 'scoreB' | 'ends';

export type ScoreResult<T> =
  | { ok: true; value: T }
  | { ok: false; field: ScoreField; error: string };

/** A whole number, or `null` for anything else — including `"7.5"` and `""`. */
function readInt(value: unknown): number | null {
  const text = typeof value === 'string' ? value.trim() : '';

  if (!/^\d+$/.test(text)) return null;

  const parsed = Number(text);

  return Number.isSafeInteger(parsed) ? parsed : null;
}

export interface Totals {
  a: number;
  b: number;
}

/**
 * The two totals a `timed` or `open` stage is scored with.
 *
 * The cap is the stage's own `pointsToWin`: an `open` match ends when someone
 * reaches it, and a `timed` one cannot pass it either, so anything above is a
 * typo — 113 for 13 — and is refused rather than stored and later disbelieved.
 *
 * A draw is refused when finishing unless the round-robin stage allows draws.
 * Mid-match the score really can be level, and a tool that will not let a
 * referee write down 6:6 at half time is a tool they stop using.
 */
export function validateTotals(
  raw: { a: unknown; b: unknown },
  config: StageConfig,
  finish: boolean,
): ScoreResult<Totals> {
  const cap = config.pointsToWin;
  const a = readInt(raw.a);
  const b = readInt(raw.b);

  if (a === null) return { ok: false, field: 'scoreA', error: '請輸入左方隊伍的分數（0 以上的整數）。' };
  if (b === null) return { ok: false, field: 'scoreB', error: '請輸入右方隊伍的分數（0 以上的整數）。' };

  if (a > cap) {
    return { ok: false, field: 'scoreA', error: `分數不能超過本階段的目標分數 ${cap} 分。` };
  }

  if (b > cap) {
    return { ok: false, field: 'scoreB', error: `分數不能超過本階段的目標分數 ${cap} 分。` };
  }

  if (finish && a === b && !(config.format === 'round_robin' && config.allowDraws === true)) {
    return {
      ok: false,
      field: 'scoreA',
      error: '本階段不允許平手，請確認分數，或先存成進行中。',
    };
  }

  return { ok: true, value: { a, b } };
}

/**
 * The per-end scores an `ends` stage is scored with.
 *
 * Three rules, all of them the game's rather than the app's:
 *
 *  - exactly one side scores in an end. Both sides scoring is impossible —
 *    only the team whose boule is closest scores — and neither side scoring
 *    means the end was not played;
 *  - an end is worth at most six points, one per boule;
 *  - neither running total may pass the stage's `pointsToWin`, for the same
 *    reason `validateTotals` caps the totals it is handed: the match is over
 *    when someone reaches it;
 *  - the stage's `endsLimit` is how many ends are played. Extra ends are
 *    accepted *only* while the match is still level, because a fixed-ends match
 *    that ties has to be broken somehow and the database will not accept a drawn
 *    `done` match. Level *at* the limit is not enough: the tie-break end that
 *    separates the two sides ends the match, and an end played after it would
 *    let the team that lost overtake the team that won. So each extra end is
 *    checked against the running totals in front of it, not against the totals
 *    at the limit.
 */
export function validateEnds(
  raw: readonly { a: unknown; b: unknown }[],
  config: StageConfig,
): ScoreResult<EndScore[]> {
  const limit = config.time.endsLimit ?? 0;
  const cap = config.pointsToWin;
  const ends: EndScore[] = [];

  for (let index = 0; index < raw.length; index += 1) {
    const a = readInt(raw[index].a);
    const b = readInt(raw[index].b);
    const ordinal = `第 ${index + 1} 局`;

    if (a === null || b === null) {
      return { ok: false, field: 'ends', error: `${ordinal}：請輸入 0 以上的整數。` };
    }

    if (a > MAX_END_POINTS || b > MAX_END_POINTS) {
      return {
        ok: false,
        field: 'ends',
        error: `${ordinal}：一局最多 ${MAX_END_POINTS} 分（一顆球一分）。`,
      };
    }

    if (a > 0 && b > 0) {
      return { ok: false, field: 'ends', error: `${ordinal}：一局只有一方得分。` };
    }

    if (a === 0 && b === 0) {
      return { ok: false, field: 'ends', error: `${ordinal}：還沒有填分數，請填好再儲存。` };
    }

    if (limit > 0 && index >= limit) {
      const before = endTotals(ends);

      if (before.a !== before.b) {
        return {
          ok: false,
          field: 'ends',
          error: `本階段打 ${limit} 局，${limit} 局後已經分出勝負，不能再加局。`,
        };
      }
    }

    ends.push({ a, b });

    const running = endTotals(ends);

    if (running.a > cap || running.b > cap) {
      return {
        ok: false,
        field: 'ends',
        error: `${ordinal}：累計分數不能超過本階段的目標分數 ${cap} 分。`,
      };
    }
  }

  return { ok: true, value: ends };
}

/** True once enough ends are recorded and the totals separate the two sides. */
export function endsComplete(ends: readonly EndScore[], config: StageConfig): boolean {
  const limit = config.time.endsLimit ?? 0;
  const totals = endTotals(ends);

  return ends.length >= limit && totals.a !== totals.b;
}

/** Why a full set of ends still cannot end the match, or `null` when it can. */
export function endsBlockedReason(
  ends: readonly EndScore[],
  config: StageConfig,
): string | null {
  const limit = config.time.endsLimit ?? 0;

  if (ends.length < limit) return `還要打 ${limit - ends.length} 局才會結束。`;

  const totals = endTotals(ends);

  if (totals.a === totals.b) {
    return `${ends.length} 局打完仍然同分，法式滾球沒有平手，請加打一局分出勝負。`;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Playability
// ---------------------------------------------------------------------------

export interface MatchDependency {
  matchRef: string;
  stageId: string;
  matchKey: string;
  label: string;
  /**
   * #48: set when this one entry stands for every remaining match of a Swiss
   * stage (「「瑞士制」其餘場次」; `remaining` counts the ones not yet decided). The ref is the first of them, so a link
   * still lands somewhere useful; show `label`, not that match's number.
   */
  remaining?: number;
}

export type MatchAvailability =
  /** Both sides known and the result not yet final. */
  | { kind: 'ready' }
  /** Both sides known and the result already recorded. Still correctable. */
  | { kind: 'done' }
  /** Nobody plays it. */
  | { kind: 'bye'; winnerTeamId: string }
  /**
   * Settled without being played, because the stage ended before it was needed.
   * Only the reset grand final can reach this.
   */
  | { kind: 'void'; reason: string }
  /** A real fixture whose entrant is not decided. `reason` says what is awaited. */
  | { kind: 'waiting'; reason: string; dependencies: readonly MatchDependency[] };

export interface AvailabilityInput {
  match: MatchRecord;
  /** Every match of the same stage, for the feed graph. */
  stageMatches: readonly MatchRecord[];
  /** `derivePlaceholderLabels` over every stage. */
  placeholders: ReadonlyMap<string, { a: string | null; b: string | null }>;
  /** The immediately preceding stage in the same division, when this draw uses qualifiers. */
  priorStage?: PriorStage | null;
  /** Stages provide the division and order used by human-readable group labels. */
  stages?: readonly StageRecord[];
  /**
   * `matchRef` values that `planPropagation` reports as settled without being
   * played. Without them a void reset final reads as 「還不能計分」 forever, which
   * is the opposite of the truth: it is not waiting for anything, it is over.
   */
  voided?: ReadonlySet<string>;
}

/** The stage whose results decide a later stage's qualifier slots. */
export interface PriorStage {
  name: string;
  /** Lets a Swiss stage be summarised instead of listing every remaining pairing. */
  format?: StageFormat;
  matches: readonly MatchRecord[];
}

/** The immediately preceding stage whose unfinished results decide qualifier slots. */
export function priorStageFor(
  stages: readonly StageRecord[],
  matches: readonly MatchRecord[],
  current: StageRecord | undefined,
): PriorStage | null {
  if (current === undefined) return null;

  const prior = stages
    .filter(
      (stage) =>
        stage.divisionId === current.divisionId && stage.stageOrder < current.stageOrder,
    )
    .sort((left, right) => right.stageOrder - left.stageOrder)[0];

  if (prior === undefined) return null;

  return {
    name: prior.name,
    format: prior.format,
    matches: matches.filter((match) => match.stageId === prior.id),
  };
}

/**
 * What is standing between this match and a score.
 *
 * The feed graph is reconstructed from the stage's own `match_key`s by
 * `buildFeedEdges` — the database stores no slot graph — so the answer names the
 * actual earlier match a referee has to go and finish, not a generic 「待定」.
 * When the stage is a later one drawn against qualifiers, the placeholder labels
 * name the place instead: 「預賽」第 1 名.
 */
export function availabilityOf(input: AvailabilityInput): MatchAvailability {
  const { match } = input;

  if (input.voided?.has(matchRef(match.stageId, match.matchKey))) {
    return {
      kind: 'void',
      reason: '勝部冠軍已經在冠軍賽第 1 場獲勝，這一場不用打，這個階段已經結束。',
    };
  }

  const shape = classifyMatch(match);

  if (shape.kind === 'bye') return { kind: 'bye', winnerTeamId: shape.winnerTeamId };

  if (shape.kind === 'playable') {
    return match.status === 'done' && match.scoreA !== null && match.scoreB !== null
      ? { kind: 'done' }
      : { kind: 'ready' };
  }

  return { kind: 'waiting', ...waitingDetails(input) };
}

function waitingDetails(
  input: AvailabilityInput,
): Pick<Extract<MatchAvailability, { kind: 'waiting' }>, 'reason' | 'dependencies'> {
  const { match } = input;
  const slots = input.placeholders.get(matchRef(match.stageId, match.matchKey));
  const wanted: string[] = [];

  const isMatchOutcome = (label: string | null | undefined): label is string =>
    label !== null && label !== undefined && /(?:勝隊|敗隊)$/.test(label);
  if (match.teamAId === null && slots?.a && !isMatchOutcome(slots.a)) wanted.push(slots.a);
  if (match.teamBId === null && slots?.b && !isMatchOutcome(slots.b)) wanted.push(slots.b);
  const waitsForQualifier = wanted.length > 0;

  const keys = input.stageMatches.map((entry) => entry.matchKey);

  /*
   * A bye counts as decided. Nobody plays it, so it never reaches `done` and
   * never carries a score — waiting for its "result" would be waiting forever,
   * and telling a referee to go and finish a match that does not exist is worse
   * than saying nothing.
   */
  const decided = new Set(
    input.stageMatches
      .filter(
        (entry) =>
          classifyMatch(entry).kind === 'bye' ||
          (entry.status === 'done' && entry.scoreA !== null && entry.scoreB !== null),
      )
      .map((entry) => entry.matchKey),
  );

  const feeders: Array<{ key: MatchKey; kind: 'winner' | 'loser' }> = [];
  let hasFeeders = false;

  for (const edge of buildFeedEdges(keys)) {
    if (edge.to !== match.matchKey) continue;

    hasFeeders = true;

    if (decided.has(edge.from)) continue;
    if (feeders.some((feeder) => feeder.key === edge.from)) continue;

    feeders.push({ key: edge.from, kind: edge.kind });
  }

  const dependencies = feeders.map(({ key, kind }): MatchDependency => {
    const feeder = input.stageMatches.find((entry) => entry.matchKey === key)!;
    const label = feeder.matchNo === null
      ? `${describeStageMatchKey(feeder.matchKey, input.stages ?? [], feeder.stageId)} ${kind === 'winner' ? '勝隊' : '敗隊'}`
      : matchOutcomeSlotLabel(feeder.matchNo, kind);

    return {
      matchRef: matchRef(feeder.stageId, feeder.matchKey),
      stageId: feeder.stageId,
      matchKey: feeder.matchKey,
      label,
    };
  });

  /*
   * A Swiss stage still has every later round to pair and play, so naming its
   * remaining fixtures one by one fills a schedule card with twenty lines that
   * all say the same thing. Name the stage and the places instead.
   */
  let swissSummary: string | null = null;

  if (waitsForQualifier && input.priorStage !== null && input.priorStage !== undefined) {
    const priorStage = input.priorStage;
    const dependenciesBefore = dependencies.length;

    for (const priorMatch of priorStage.matches) {
      const priorRef = matchRef(priorMatch.stageId, priorMatch.matchKey);
      const decided =
        input.voided?.has(priorRef) === true ||
        classifyMatch(priorMatch).kind === 'bye' ||
        (priorMatch.status === 'done' &&
          priorMatch.scoreA !== null &&
          priorMatch.scoreB !== null);

      if (decided) continue;

      dependencies.push({
        matchRef: priorRef,
        stageId: priorMatch.stageId,
        matchKey: priorMatch.matchKey,
        label: `${input.priorStage.name} · ${describeStageMatchKey(
          priorMatch.matchKey,
          input.stages ?? [],
          priorMatch.stageId,
        )}`,
      });
    }

    if (priorStage.format === 'swiss' && dependencies.length > dependenciesBefore) {
      swissSummary = `等待「${priorStage.name}」結束（${summarizePlaces(wanted, priorStage.name)}）`;
      // One link for the whole stage, not one per remaining pairing (#48).
      const remaining = dependencies.splice(dependenciesBefore);
      dependencies.push({ ...remaining[0], label: `「${priorStage.name}」其餘場次`, remaining: remaining.length });
    }
  }

  if (swissSummary !== null) {
    const feederResults = dependencies
      .filter((dependency) => dependency.stageId === match.stageId)
      .map((dependency) => `「${dependency.label}」結果`);

    return {
      reason: [swissSummary, ...feederResults].join('、'),
      dependencies,
    };
  }

  for (const dependency of dependencies) wanted.push(`「${dependency.label}」結果`);

  // Every match feeding this one is settled, yet the slot is still empty: the
  // draw has produced the qualifiers but they have not been written into this
  // fixture. Say that rather than blaming a stage that has already finished.
  if (wanted.length === 0 && hasFeeders) {
    return { reason: '前面幾場的晉級隊伍還沒有填進這場比賽。', dependencies };
  }

  if (wanted.length === 0) {
    return { reason: '等待前一個階段結束後才知道由誰出賽。', dependencies };
  }

  return { reason: `等待 ${wanted.join('、')}`, dependencies };
}

/**
 * The places a match is waiting for, without repeating the stage name:
 * 「瑞士制」第 4 名、「瑞士制」第 5 名 → 第 4、5 名.
 */
function summarizePlaces(labels: readonly string[], stageName: string): string {
  const prefix = `「${stageName}」`;
  const places = labels.map((label) => (label.startsWith(prefix) ? label.slice(prefix.length) : label));
  const ranks = places.map((place) => /^第 (\d+) 名$/.exec(place)?.[1] ?? null);

  if (ranks.every((rank): rank is string => rank !== null)) return `第 ${ranks.join('、')} 名`;

  return places.join('、');
}

/**
 * Where a match sits in its stage, as a referee would say it.
 *
 * The same phrasing the schedule uses — a round-robin match is named by its
 * group and round, everything else by its key — so the two pages cannot disagree
 * about what a fixture is called.
 */
export function positionLabel(
  match: Pick<MatchRecord, 'matchKey' | 'groupNo' | 'roundNo'> & Partial<Pick<MatchRecord, 'stageId'>>,
  stages: readonly StageRecord[] = [],
): string {
  if (match.stageId === undefined) {
    if (match.groupNo !== null) return `${groupLabel(match.groupNo)} 組 · 第 ${match.roundNo} 輪`;
    // The old key is shared by both elimination formats. With no stage ID,
    // use the format only when the available elimination stages agree.
    const eliminationStages = stages.filter(({ format }) => format === 'single_elim' || format === 'double_elim');
    const format = eliminationStages[0]?.format;
    return describeMatchKey(match.matchKey, undefined, eliminationStages.every(stage => stage.format === format) ? format : undefined);
  }

  return match.groupNo === null
    ? describeStageMatchKey(match.matchKey, stages, match.stageId)
    : `${groupLetter(stages, match.stageId, match.groupNo)} 組 · 第 ${match.roundNo} 輪`;
}

/**
 * Match order for the scoring list: earliest start first.
 *
 * A match with no time sorts last rather than first. The list is read from the
 * top by someone holding a phone next to a piste, so the next fixture to finish
 * has to be the first thing under their thumb.
 */
export function compareByStart(
  x: { minute: number | null; court: number | null },
  y: { minute: number | null; court: number | null },
): number {
  if (x.minute !== y.minute) return (x.minute ?? Infinity) - (y.minute ?? Infinity);

  return (x.court ?? Infinity) - (y.court ?? Infinity);
}
