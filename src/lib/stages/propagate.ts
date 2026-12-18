/**
 * Results travelling forward inside one stage.
 *
 * A bracket row records who is standing on it, not where its winner goes: the
 * database stores `match_key` and two team columns, and nothing else. So the
 * moment `de:wb:r1:m1` is scored, `de:wb:r2:m1` has to be told — and the only
 * thing that knows the two are connected is the draw.
 *
 * ## Where the slot graph comes from
 *
 * Not from a stored edge table, and not from a second copy of the generator's
 * arithmetic. The bracket is *regenerated* — exactly as `derivePlaceholderLabels`
 * regenerates it to recover placeholder names — and its `winner_of` /
 * `loser_of` slots are read straight off. That is the one source that cannot
 * drift from what was drawn, and unlike `buildFeedEdges` it says *which side* of
 * the target a feed lands on, which is what filling a column requires.
 *
 * Without stage entries, a bracket is regenerated at the full power-of-two
 * field implied by its stored keys. A full field has no byes, so every
 * structural feed is present; feeds naming a key the database does not have
 * are then dropped. Grouped elimination uses its stage entries when supplied:
 * their group and seed order recover each independently drawn bracket.
 *
 * ## Derivation, not accumulation
 *
 * Nothing here is incremental. `resolveStage` recomputes every slot in the stage
 * from the current set of results, so running it twice changes nothing the first
 * run did not already do, and a corrected score produces the slots the corrected
 * score implies — including un-filling a slot whose feeder stopped being decided.
 *
 * That is also what makes the refusal possible. If a correction would change the
 * participants of a match that has *already been scored*, the recorded result no
 * longer belongs to any fixture, so nothing is written and the blocking matches
 * are named — the same principle as `planStageWrite`. Silently discarding a
 * referee's entry is not recoverable; refusing is.
 *
 * Pure, so `./propagate.test.ts` exercises it against the real generators.
 */

import type {
  EliminationPlacements,
  GeneratedBracket,
  PlacementSeed,
  RankedEntrant,
  Slot,
  Team,
} from '@/lib/engine';
import {
  generateDoubleElimination,
  generateGroupDoubleElimination,
  generateSingleElimination,
  teamAtPlacementSeed,
  rankAllEntrants,
  resolveEliminationPlacements,
} from '@/lib/engine';

import { parseBracketKey } from './bracket';
import { describeMatchKey } from './labels';
import { classifyMatch, isDecided } from './results';
import type { EndScore } from './results';
import { matchRef } from './schedule';
import { placeholderEntrants, type MatchRecord, type StageRecord } from './types';

/** The reset final. Played only when the losers' champion wins game one. */
export const GRAND_FINAL_KEY = 'de:gf:1';
export const GRAND_FINAL_RESET_KEY = 'de:gf:2';

// ---------------------------------------------------------------------------
// The slot graph
// ---------------------------------------------------------------------------

export type FeedSource =
  | { from: string; kind: 'winner' | 'loser' }
  | { kind: 'band'; sources: readonly string[]; seedRank: number };

/** Which earlier match fills each side of a match. `null` for a fixed side. */
export interface FeedSlots {
  a: FeedSource | null;
  b: FeedSource | null;
}

function sourceOf(slot: Slot, present: ReadonlySet<string>): FeedSource | null {
  if (slot.kind === 'band') {
    return slot.sources.every((source) => present.has(source))
      ? { kind: 'band', sources: slot.sources, seedRank: slot.seedRank }
      : null;
  }
  if (slot.kind !== 'winner_of' && slot.kind !== 'loser_of') return null;

  // A feed whose source was pruned out of the draw is not a feed at all: the
  // generator rewrote that side to a bye, and the stored row already says so.
  if (!present.has(slot.matchKey)) return null;

  return { from: slot.matchKey, kind: slot.kind === 'winner_of' ? 'winner' : 'loser' };
}

/**
 * The stage's draw, rebuilt from its stored keys.
 *
 * `null` for a format that has no bracket, and for a bracket stage that has not
 * been drawn. See the module note for the two reconstruction paths.
 */
function regenerateBracket(
  stage: StageRecord,
  keys: readonly string[],
  placementSeeds: readonly PlacementSeed[] = [],
): GeneratedBracket | null {
  if (stage.format === 'group_double_elim') {
    const groupCount = stage.config.groupCount ?? 2;
    const groups = Array.from({ length: groupCount }, (_unused, index) => {
      const group = index + 1;
      const supplied = placementSeeds.filter((seed) => seed.group === group);
      if (supplied.length > 0) return supplied;

      // Without stage entries, the stored keys still give us a structural
      // graph for a complete field. Scoring paths supply the real entries.
      const rounds = keys.reduce((max, key) => {
        const match = /^gde:g(\d+):wb:r(\d+):m\d+$/.exec(key);
        return match && Number(match[1]) === group ? Math.max(max, Number(match[2])) : max;
      }, 0);
      return placeholderEntrants(2 ** rounds).map((team) => ({
        teamId: `g${group}:${team.id}`,
        seedInStage: null,
        teamNo: null,
        group,
      }));
    });
    if (groups.some((group) => group.length < 2)) return null;

    const ordered = groups.map((group) => [...group].sort((left, right) =>
      (left.seedInStage ?? Infinity) - (right.seedInStage ?? Infinity) ||
      left.teamId.localeCompare(right.teamId),
    ));
    const ids = ordered.flat().map((seed) => seed.teamId);
    const entrants: Team[] = ordered.flat().map((seed) => ({
      id: seed.teamId,
      name: seed.teamId,
      org: null,
      seed: seed.seedInStage,
      ...(seed.teamNo === null ? {} : { teamNo: seed.teamNo }),
    }));
    return generateGroupDoubleElimination(entrants, stage.config, {
      version: 1,
      kind: 'group_double_elim',
      method: stage.config.groupMethod ?? 'random',
      sameUnit: stage.config.sameUnit ?? 'separate',
      groupCount,
      inputTeamIds: [...ids].sort(),
      groups: ordered.map((group) => group.map((seed) => seed.teamId)),
      bracketOrders: ordered.map((group) => group.map((seed) => seed.teamId)),
    });
  }
  if (stage.format !== 'single_elim' && stage.format !== 'double_elim') return null;

  let winnersRounds = 0;

  for (const key of keys) {
    const position = parseBracketKey(key);

    if (position?.region === 'winners') winnersRounds = Math.max(winnersRounds, position.round);
  }

  if (winnersRounds === 0) return null;

  const bracketSize = 2 ** winnersRounds;
  const present = new Set(keys);
  const actualEntrantCount = placementSeeds.length || undefined;
  let entrantCount = actualEntrantCount ?? bracketSize;

  // A three-team draw uses the four-slot bracket but never emits pl:p3-4; its
  // lone semi-final loser is third (S8a). Rebuild it with three entrants so the
  // resolver takes that branch instead of waiting on a phantom placement match.
  if (
    actualEntrantCount === undefined &&
    stage.format === 'single_elim' &&
    (stage.config.placementScope ?? 2) >= 3 &&
    bracketSize === 4 &&
    !present.has('pl:p3-4')
  ) {
    entrantCount = 3;
  }

  if (
    actualEntrantCount === undefined &&
    stage.format === 'single_elim' &&
    (stage.config.placementScope ?? 2) >= 5
  ) {
    if (present.has('pl:p7-8')) {
      entrantCount = bracketSize;
    } else if (present.has('pl:p5-8:s1') || present.has('pl:p5-8:s2')) {
      entrantCount = 7;
    } else if (present.has('pl:p5-6')) {
      entrantCount = 6;
    } else if (bracketSize === 8) {
      entrantCount = 5;
    }
  }

  // Partial 5–8 placement keys distinguish the smaller fields whose otherwise
  // identical power-of-two keys have different classification feeds.
  const entrants: Team[] = placeholderEntrants(entrantCount);

  return stage.format === 'single_elim'
    ? generateSingleElimination(entrants, stage.config)
    : generateDoubleElimination(entrants, stage.config);
}

/**
 * Every fed slot of a stage, by match key.
 *
 * Empty for a round robin and for Swiss: neither has a slot anyone advances
 * into. A Swiss round is *generated* from the standings rather than fed from
 * named matches — see `./swiss.ts`.
 */
export function buildFeedSlots(
  stage: StageRecord,
  keys: readonly string[],
  placementSeeds: readonly PlacementSeed[] = [],
): Map<string, FeedSlots> {
  const feeds = new Map<string, FeedSlots>();
  const bracket = regenerateBracket(stage, keys, placementSeeds);

  if (bracket === null) return feeds;

  const present = new Set(keys);

  for (const match of bracket.matches) {
    if (!present.has(match.key)) continue;

    const a = sourceOf(match.a, present);
    const b = sourceOf(match.b, present);

    if (a !== null || b !== null) feeds.set(match.key, { a, b });
  }

  return feeds;
}

export function placementSeedsForStageData(
  entries: readonly { stageId: string; teamId: string; seedInStage: number | null; groupNo?: number | null }[],
  teams: readonly { id: string; teamNo: number }[],
): Map<string, PlacementSeed[]> {
  const teamNoById = new Map(teams.map((team) => [team.id, team.teamNo]));
  const result = new Map<string, PlacementSeed[]>();
  for (const entry of entries) {
    const seeds = result.get(entry.stageId) ?? [];
    const teamNo = teamNoById.get(entry.teamId);
    seeds.push({
      teamId: entry.teamId,
      seedInStage: entry.seedInStage,
      teamNo: teamNo === undefined ? null : teamNo,
      ...(entry.groupNo == null ? {} : { group: entry.groupNo }),
    });
    result.set(entry.stageId, seeds);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

export interface MatchOutcome {
  winnerTeamId: string;
  /** `null` for a walkover: nobody lost, so nothing drops into the losers' side. */
  loserTeamId: string | null;
}

export interface ResolvedSlots {
  a: string | null;
  b: string | null;
}

export interface StageResolution {
  /** Who each match should have on it, given every result so far. */
  slots: Map<string, ResolvedSlots>;
  outcomes: Map<string, MatchOutcome>;
  /**
   * Matches that will never be played, because the stage is already decided.
   * Only the reset grand final can land here.
   */
  voided: Set<string>;
}

/** Longest feed chain ending at each key, so a match is resolved after its feeds. */
function feedOrder(keys: readonly string[], feeds: ReadonlyMap<string, FeedSlots>): string[] {
  const depths = new Map<string, number>();

  const resolve = (key: string, seen: Set<string>): number => {
    const cached = depths.get(key);

    if (cached !== undefined) return cached;
    // A well-formed key set cannot cycle, but a malformed one must not take the
    // page down with a stack overflow.
    if (seen.has(key)) return 1;

    seen.add(key);

    let depth = 1;

    for (const source of [feeds.get(key)?.a, feeds.get(key)?.b]) {
      if (!source) continue;
      const sourceKeys = source.kind === 'band' ? source.sources : [source.from];
      for (const sourceKey of sourceKeys) {
        depth = Math.max(depth, resolve(sourceKey, seen) + 1);
      }
    }

    seen.delete(key);
    depths.set(key, depth);

    return depth;
  };

  return [...keys].sort(
    (x, y) => resolve(x, new Set()) - resolve(y, new Set()) || (x < y ? -1 : x > y ? 1 : 0),
  );
}

function placementSeedsFromDraw(
  bracket: GeneratedBracket,
  matches: readonly MatchRecord[],
): PlacementSeed[] {
  const seedById = new Map((bracket.placementSeeds ?? []).map((seed) => [seed.teamId, seed]));
  const matchByKey = new Map(matches.map((match) => [match.matchKey, match]));
  const firstRound = bracket.matches.filter((match) => /^(?:se:r1|de:wb:r1|gde:g\d+:wb:r1):/.test(match.key));
  const inferred: PlacementSeed[] = [];

  for (const generated of firstRound) {
    const stored = matchByKey.get(generated.key);
    if (!stored) continue;
    for (const [slot, teamId] of [[generated.a, stored.teamAId], [generated.b, stored.teamBId]] as const) {
      if (slot.kind !== 'team' || teamId === null) continue;
      const seed = seedById.get(slot.teamId);
      if (seed) inferred.push({ ...seed, teamId });
    }
  }

  return inferred;
}

/**
 * Every slot of one stage, recomputed from the results as they stand.
 *
 * A match's outcome is read from its *stored* score, and only when the stored
 * team columns still match the ones the draw now implies. A score attached to a
 * pairing that is no longer the pairing is not a result — it is the thing that
 * makes a correction unsafe — so it decides nothing and is reported instead.
 */
export function resolveStage(
  stage: StageRecord,
  matches: readonly MatchRecord[],
  suppliedPlacementSeeds: readonly PlacementSeed[] = [],
): StageResolution {
  const byKey = new Map(matches.map((match) => [match.matchKey, match]));
  const feeds = buildFeedSlots(stage, [...byKey.keys()], suppliedPlacementSeeds);
  const bracket = regenerateBracket(
    stage,
    [...byKey.keys()],
    suppliedPlacementSeeds,
  );
  const placementSeeds =
    suppliedPlacementSeeds.length > 0
      ? suppliedPlacementSeeds
      : bracket === null
        ? []
        : placementSeedsFromDraw(bracket, matches);

  const slots = new Map<string, ResolvedSlots>();
  const outcomes = new Map<string, MatchOutcome>();
  const voided = new Set<string>();

  const teamFrom = (source: FeedSource): string | null => {
    if (source.kind === 'band') {
      const losers = source.sources.flatMap((sourceKey) => {
        const outcome = outcomes.get(sourceKey);
        return outcome?.loserTeamId === null || outcome === undefined ? [] : [outcome.loserTeamId];
      });
      if (losers.length !== source.sources.length) return null;
      const group = /^gde:g(\d+):/.exec(source.sources[0] ?? '')?.[1];
      const groupSeeds = group === undefined
        ? placementSeeds
        : placementSeeds.filter((seed) => seed.group === Number(group));
      return teamAtPlacementSeed(losers, source.seedRank, groupSeeds);
    }
    const outcome = outcomes.get(source.from);

    if (outcome === undefined) return null;

    return source.kind === 'winner' ? outcome.winnerTeamId : outcome.loserTeamId;
  };

  for (const key of feedOrder([...byKey.keys()], feeds)) {
    const match = byKey.get(key);

    if (match === undefined) continue;

    const feed = feeds.get(key);
    // A fed side is whatever the feed produced, and nothing until it produces
    // one. A fixed side keeps what is stored — a round-one entrant, or the null
    // a later stage waits on until advancement fills it.
    let a = feed?.a ? teamFrom(feed.a) : match.teamAId;
    let b = feed?.b ? teamFrom(feed.b) : match.teamBId;

    /*
     * The reset final is conditional in the strong sense: under `grandFinal:
     * 'reset'` the winners'-bracket champion needs one win and the losers'
     * champion needs two, so a game-one win by the winners'-bracket champion
     * ends the stage and this match is never played. Its own slots say who the
     * winners' champion is — side A of `de:gf:1` is fed by the winners' final —
     * so the condition is read off the draw rather than asserted.
     */
    if (key === GRAND_FINAL_RESET_KEY) {
      const decider = outcomes.get(GRAND_FINAL_KEY);
      const deciderSlots = slots.get(GRAND_FINAL_KEY);

      if (
        decider !== undefined &&
        deciderSlots?.a != null &&
        decider.winnerTeamId === deciderSlots.a
      ) {
        voided.add(key);
        a = null;
        b = null;
      }
    }

    slots.set(key, { a, b });

    if (voided.has(key)) continue;

    const shape = classifyMatch({
      matchKey: key,
      teamAId: a,
      teamBId: b,
      courtNo: match.courtNo,
      scheduledAt: match.scheduledAt,
    });

    if (shape.kind === 'bye') {
      outcomes.set(key, { winnerTeamId: shape.winnerTeamId, loserTeamId: null });
      continue;
    }

    if (shape.kind === 'awaiting') continue;
    if (!isDecided(match)) continue;
    // The score belongs to the two teams that were on the row when it was
    // entered. If the draw now says somebody else should be here, the score
    // decides nothing until a human resolves it.
    if (match.teamAId !== a || match.teamBId !== b) continue;

    const winnerIsA = (match.scoreA ?? 0) > (match.scoreB ?? 0);

    outcomes.set(key, {
      winnerTeamId: winnerIsA ? shape.teamAId : shape.teamBId,
      loserTeamId: winnerIsA ? shape.teamBId : shape.teamAId,
    });
  }

  return { slots, outcomes, voided };
}

/**
 * The two teams an elimination stage has settled, or an empty object.
 *
 * The rule is the engine's, not this module's: `resolveEliminationPlacements` is the
 * one place that knows a reset final is decided by game one when the winners'-
 * bracket champion takes it, and asking it here is what keeps the bracket page
 * from acquiring a second, drifting copy of that. The draw it needs is rebuilt
 * from the stored keys, exactly as the slot graph is.
 *
 * Only matches that are decided *and* still carry the pairing they were played
 * by are offered as results, for the reason `resolveStage` states.
 */
export function resolveStagePlaces(
  stage: StageRecord,
  matches: readonly MatchRecord[],
  placementSeeds: readonly PlacementSeed[] = [],
): { first?: string; second?: string } {
  const placements = resolveStagePlacements(stage, matches, placementSeeds);
  if (placements === null) return {};

  const first = placements.placements.find((placement) => placement.rank === 1)?.teamId;
  const second = placements.placements.find((placement) => placement.rank === 2)?.teamId;
  return {
    ...(first ? { first } : {}),
    ...(second ? { second } : {}),
  };
}

function stageBracketAndResults(
  stage: StageRecord,
  matches: readonly MatchRecord[],
  suppliedPlacementSeeds: readonly PlacementSeed[],
) {
  const stageMatches = matches.filter((match) => match.stageId === stage.id);
  const bracket = regenerateBracket(
    stage,
    stageMatches.map((match) => match.matchKey),
    suppliedPlacementSeeds,
  );

  if (bracket === null) return null;

  const placementSeeds =
    suppliedPlacementSeeds.length > 0
      ? suppliedPlacementSeeds
      : placementSeedsFromDraw(bracket, stageMatches);
  const resolution = resolveStage(stage, stageMatches, placementSeeds);

  const results = stageMatches.flatMap((match) =>
    isDecided(match) &&
    match.teamAId !== null &&
    match.teamBId !== null &&
    resolution.outcomes.has(match.matchKey)
      ? [
          {
            key: match.matchKey,
            teamAId: match.teamAId,
            teamBId: match.teamBId,
            scoreA: match.scoreA ?? 0,
            scoreB: match.scoreB ?? 0,
          },
        ]
      : [],
  );

  return { bracket, results, placementSeeds };
}

/** Full, authoritative final placements for an elimination stage. */
export function resolveStagePlacements(
  stage: StageRecord,
  matches: readonly MatchRecord[],
  suppliedPlacementSeeds: readonly PlacementSeed[] = [],
): EliminationPlacements | null {
  const resolved = stageBracketAndResults(stage, matches, suppliedPlacementSeeds);
  if (resolved === null) return null;

  return resolveEliminationPlacements(
    resolved.bracket,
    resolved.results,
    stage.config.placementScope,
    resolved.placementSeeds,
  );
}

/**
 * Every entrant of an elimination stage in one unique advancement order, for a
 * stage that advances all of its teams. `null` when the stage has no bracket.
 */
export function resolveStageRanking(
  stage: StageRecord,
  matches: readonly MatchRecord[],
  suppliedPlacementSeeds: readonly PlacementSeed[] = [],
): RankedEntrant[] | null {
  const resolved = stageBracketAndResults(stage, matches, suppliedPlacementSeeds);
  if (resolved === null) return null;

  return rankAllEntrants(
    resolved.bracket,
    resolved.results,
    { placementScope: stage.config.placementScope },
    resolved.placementSeeds,
  );
}

// ---------------------------------------------------------------------------
// The write
// ---------------------------------------------------------------------------

export interface SlotUpdate {
  matchId: string;
  matchKey: string;
  teamAId: string | null;
  teamBId: string | null;
}

interface PropagationBlockLabel {
  matchKey: string;
  stageName: string;
  stageFormat?: StageRecord['format'];
}

export interface PropagationPlan {
  /** Rows whose team columns no longer say what the results say. */
  updates: SlotUpdate[];
  /**
   * Matches that already carry a score and whose participants would change.
   * Non-empty means nothing is written at all.
   */
  blocked: (PropagationBlockLabel & { stageId: string; matchId: string; stageFormat: StageRecord['format'] })[];
  /**
   * Matches that are settled without being played, as `matchRef` values —
   * `match_key` is unique per stage only, and a tournament can hold two
   * double-elimination stages.
   */
  voided: string[];
}

const EMPTY_PLAN: PropagationPlan = { updates: [], blocked: [], voided: [] };

/** A match with a score on either side has been played, however partially. */
function hasRecordedState(match: MatchRecord & { endScores?: readonly EndScore[] | null }): boolean {
  return match.scoreA !== null || match.scoreB !== null
    || (match.endScores !== undefined && match.endScores !== null)
    || match.status !== 'pending';
}

export function planStagePropagation(
  stage: StageRecord,
  matches: readonly MatchRecord[],
  placementSeeds: readonly PlacementSeed[] = [],
): PropagationPlan {
  const stageMatches = matches.filter((match) => match.stageId === stage.id);

  if (stageMatches.length === 0) return EMPTY_PLAN;

  const resolution = resolveStage(stage, stageMatches, placementSeeds);
  const plan: PropagationPlan = {
    updates: [],
    blocked: [],
    voided: [...resolution.voided].map((key) => matchRef(stage.id, key)),
  };

  for (const match of stageMatches) {
    const resolved = resolution.slots.get(match.matchKey);

    if (resolved === undefined) continue;
    if (resolved.a === match.teamAId && resolved.b === match.teamBId) continue;

    if (hasRecordedState(match)) {
      plan.blocked.push({ stageId: stage.id, matchId: match.id, matchKey: match.matchKey, stageName: stage.name, stageFormat: stage.format });
      continue;
    }

    plan.updates.push({
      matchId: match.id,
      matchKey: match.matchKey,
      teamAId: resolved.a,
      teamBId: resolved.b,
    });
  }

  return plan;
}

/** Every stage of the tournament, in one plan. */
export function planPropagation(
  stages: readonly StageRecord[],
  matches: readonly MatchRecord[],
  placementSeedsByStage: ReadonlyMap<string, readonly PlacementSeed[]> = new Map(),
): PropagationPlan {
  const plan: PropagationPlan = { updates: [], blocked: [], voided: [] };

  for (const stage of stages) {
    const stagePlan = planStagePropagation(stage, matches, placementSeedsByStage.get(stage.id));

    plan.updates.push(...stagePlan.updates);
    plan.blocked.push(...stagePlan.blocked);
    plan.voided.push(...stagePlan.voided);
  }

  return plan;
}

/**
 * Why a correction was refused, naming every match that blocks it.
 *
 * Naming them is the whole point. "無法修改" leaves a director guessing; the
 * list tells them which matches to pause and preserve for owner review.
 */
export function propagationBlockMessage(
  blocked: readonly PropagationBlockLabel[],
): string {
  const named = blocked
    .slice(0, 8)
    .map((entry) => `${entry.stageName} · ${describeMatchKey(entry.matchKey, undefined, entry.stageFormat)}`)
    .join('、');

  const more = blocked.length > 8 ? `，另有 ${blocked.length - 8} 場` : '';

  return (
    '這次沒有存檔：改成這個比分會換掉後面比賽的出賽隊伍，而以下比賽已經輸入比分，' +
    `成績會失去對應的對戰——${named}${more}。` +
    '請暫停受影響的場次，保留紙本比分與目前畫面，聯絡賽事負責人核對；不要刪除階段或比賽來繞過阻擋。'
  );
}
