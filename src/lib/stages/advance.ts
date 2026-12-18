/**
 * One stage finishing, and the next one filling up.
 *
 * The next stage already exists. It was drawn at generation time against
 * `advanceCount` placeholder entrants, because a bracket's *shape* — and
 * therefore every `match_key` and every court and time in it — is fixed by the
 * size of the field and not by who qualifies. So this is not a draw: it is
 * filling in team columns and writing `stage_entries`. Regenerating instead
 * would throw away the schedule a director has already printed.
 *
 * ## Contested places are not resolved here
 *
 * `splitAdvancement` divides a stage-wide `advanceCount` between the groups and
 * reports the remainder as *contested*, and `markAdvancement` marks the teams in
 * reach of it. Nothing in this file awards those places. Point difference is not
 * comparable across groups that played different opponents — B 組 winning 13:2
 * against a weak group is not evidence against A 組 winning 13:9 against a
 * strong one — so the app would be inventing a ranking rather than computing
 * one. The contenders are presented and the director chooses.
 *
 * With `groupAdvanceCounts` every group has its own fixed number of places and
 * nothing is contested; a group smaller than its count blocks advancement.
 *
 * The same mechanism covers a tie that survives every tiebreaker. `computeStandings`
 * gives genuinely level teams the same rank, so a tied cluster straddling the
 * line has no computable order either; it arrives here as contending, and it is
 * a decision for the same reason.
 *
 * ## Seeding
 *
 * Qualifiers are ordered by finishing position across the whole stage — every
 * group winner, then every runner-up, and so on — and seeded 1..n in that order.
 * That is what makes `seedOrder` keep the group winners apart: seed 1 meets the
 * lowest seed, seed 2 sits in the far half, and two teams out of the same group
 * meet as late as the bracket allows.
 *
 * Pure, so `./advance.test.ts` exercises it without a database.
 */

import type {
  ByeRule,
  DrawRng,
  EliminationPlacements,
  RankedEntrant,
  Team,
} from '@/lib/engine';
import { eliminationTierKey } from './elimination-tier';
import {
  crossoverSlots,
  drawAdvancement,
  fillBestNext,
  generateDoubleElimination,
  generateGroupDoubleElimination,
  generateRoundRobin,
  generateSingleElimination,
  generateSwissRound1,
  seedOrder,
  type GeneratedBracket,
  type GroupDoubleElimDrawSnapshot,
  type Slot,
} from '@/lib/engine';
import type { TablesInsert } from '@/lib/supabase/database.types';

import {
  reorderEqualRankRuns,
  roundRobinComparator,
  type CandidateCompare,
  type CandidateRanking,
} from './cross-group';
import { UNEQUAL_COUNTS_PAIRING_MESSAGE } from './group-advance-counts';
import { describeMatchKey, groupLabel } from './labels';
import { toStageEntryRows } from './mapping';
import type { SlotUpdate } from './propagate';
import type { StageStandings } from './results';
import type { MatchRecord, StageRecord } from './types';

// ---------------------------------------------------------------------------
// Who is through
// ---------------------------------------------------------------------------

export interface AdvancementCandidate {
  teamId: string;
  /** 1-based group, or `null` for a stage that runs as one table. */
  group: number | null;
  rank: number;
  /**
   * Standings values, used only to compare equal ranks across groups (seeding;
   * with `crossGroupRule = stats-v1` also contested places). `played` and
   * `pointsAgainst` are present when the source supplies them (#19).
   */
  ranking?: CandidateRanking;
  /**
   * Full advancement only: the position in the advancement order. `rank` stays the
   * official placement inside the placement scope, and the position inside the
   * group (or stage) outside it.
   */
  order?: number;
  /** Full advancement only: outside the placement scope there is an order, not a placement. */
  orderOnly?: boolean;
}

export interface AdvancementPlan {
  /** `null` when the stage does not feed another one. */
  advanceCount: number | null;
  /** Through on the results alone, in finishing order. */
  qualified: AdvancementCandidate[];
  /** Places the director has to award by hand. Zero when it all divides. */
  openPlaces: number;
  /** Teams eligible for those places, in finishing order. */
  contenders: AdvancementCandidate[];
  /** Matches of this stage still to be decided. */
  outstanding: number;
  /** Why advancement cannot run at all, or `null` when it can. */
  blockedReason: string | null;
  /**
   * #19 `stats-v1`: contested places the cross-group comparison awarded (also
   * in `qualified`), for the panel to explain. Absent under `manual`.
   */
  autoAwarded?: AdvancementCandidate[];
}

/** Finishing order across the whole stage: every 1st place, then every 2nd. */
function byFinishingPosition(x: AdvancementCandidate, y: AdvancementCandidate): number {
  return (
    x.rank - y.rank ||
    (x.group ?? 0) - (y.group ?? 0) ||
    (x.teamId < y.teamId ? -1 : x.teamId > y.teamId ? 1 : 0)
  );
}

export function planAdvancement(standings: StageStandings): AdvancementPlan {
  const qualified: AdvancementCandidate[] = [];
  const contenders: AdvancementCandidate[] = [];
  let outstanding = 0;

  for (const table of standings.tables) {
    outstanding += table.outstanding;

    for (const standing of table.standings) {
      const candidate: AdvancementCandidate = {
        teamId: standing.teamId,
        group: table.group,
        rank: standing.rank,
        ranking: {
          won: standing.won,
          ...(standing.points === undefined ? {} : { points: standing.points }),
          pointsDiff: standing.pointsDiff,
          pointsFor: standing.pointsFor,
          played: standing.played,
          pointsAgainst: standing.pointsAgainst,
        },
      };

      const state = table.advancement.get(standing.teamId);

      if (state === 'qualified') qualified.push(candidate);
      else if (state === 'contending') contenders.push(candidate);
    }
  }

  qualified.sort(byFinishingPosition);
  contenders.sort(byFinishingPosition);

  const advanceCount = standings.advanceCount;
  let openPlaces = advanceCount === null ? 0 : Math.max(0, advanceCount - qualified.length);

  // #19 stats-v1: award contested places by the cross-group comparison, and
  // seed equal places by it. `manual` (and every legacy stage) is untouched.
  const statsCompare = standings.format === 'round_robin' && standings.crossGroupRule === 'stats-v1'
    ? roundRobinComparator(standings.tiebreakRule, standings.allowDraws)
    : null;
  let autoAwarded: AdvancementCandidate[] | undefined;
  let remaining = contenders;
  if (statsCompare !== null && outstanding === 0 && openPlaces > 0 && contenders.length > 0) {
    const award = awardContestedPlaces(contenders, openPlaces, statsCompare, standings.crossGroupResolutions);
    autoAwarded = award.awarded;
    remaining = award.remaining;
    qualified.push(...award.awarded);
    openPlaces -= award.awarded.length;
  }
  const seeded = statsCompare === null ? qualified : sortByPlaceThenCompare(qualified, statsCompare);

  const plan = {
    advanceCount,
    qualified: seeded,
    openPlaces,
    contenders: openPlaces === 0 ? [] : remaining,
    outstanding,
  };
  return {
    ...plan,
    ...(autoAwarded === undefined ? {} : { autoAwarded }),
    blockedReason: advancementBlock(standings, { ...plan, contenders: remaining }),
  };
}

/** Rank first; equal ranks by the comparison, then group and id. */
function sortByPlaceThenCompare(
  list: readonly AdvancementCandidate[],
  compare: CandidateCompare,
): AdvancementCandidate[] {
  return [...list].sort((left, right) =>
    left.rank - right.rank
    || compare(left, right)
    || (left.group ?? 0) - (right.group ?? 0)
    || (left.teamId < right.teamId ? -1 : left.teamId > right.teamId ? 1 : 0));
}

function sameTeamSet(ids: readonly string[], members: readonly AdvancementCandidate[]): boolean {
  if (ids.length !== members.length) return false;
  const wanted = new Set(ids);
  return members.every((member) => wanted.has(member.teamId));
}

/**
 * Fill `places` from the contenders (plan §2.2). Within a group, places go in
 * rank order; across groups the lower rank goes first ("A 組第 2 always before
 * any 3rd"), and equal ranks by `compare`. A group whose next rank is a tie
 * the stage could not break is taken whole if it fits, or stops the award.
 * A cross-group tie at the cut is ordered by a matching cross-group tie
 * resolution, or stops the award. Whatever is not awarded stays contending.
 */
function awardContestedPlaces(
  contenders: readonly AdvancementCandidate[],
  places: number,
  compare: CandidateCompare,
  resolutions: readonly { teamIds: string[] }[],
): { awarded: AdvancementCandidate[]; remaining: AdvancementCandidate[] } {
  const byGroup = new Map<number, AdvancementCandidate[]>();
  for (const candidate of contenders) {
    const group = candidate.group ?? 0;
    const list = byGroup.get(group) ?? [];
    list.push(candidate);
    byGroup.set(group, list);
  }
  for (const list of byGroup.values()) list.sort(byFinishingPosition);

  const awarded: AdvancementCandidate[] = [];
  // Where the award stopped, only these teams can still take the places.
  let stillLevel: AdvancementCandidate[] | null = null;
  let left = places;
  while (left > 0) {
    const heads = [...byGroup.entries()]
      .filter(([, list]) => list.length > 0)
      .map(([group, list]) => ({ group, members: list.filter((c) => c.rank === list[0]!.rank) }));
    if (heads.length === 0) break;
    const tierRank = Math.min(...heads.map((head) => head.members[0]!.rank));
    const tier = heads.filter((head) => head.members[0]!.rank === tierRank);
    const take = (members: readonly AdvancementCandidate[]) => {
      for (const member of members) {
        awarded.push(member);
        const list = byGroup.get(member.group ?? 0)!;
        list.splice(list.indexOf(member), 1);
      }
      left -= members.length;
    };

    if (tier.some((head) => head.members.length > 1)) {
      const all = tier.flatMap((head) => head.members);
      if (all.length <= left) {
        take(all);
        continue;
      }
      stillLevel = all;
      break;
    }

    const ordered = sortByPlaceThenCompare(tier.map((head) => head.members[0]!), compare);
    if (ordered.length <= left) {
      take(ordered);
      continue;
    }
    // The cut falls inside this tier: everything strictly ahead of the cut
    // goes through; a tie across the cut needs a recorded play-off.
    const cutTeam = ordered[left - 1]!;
    const ahead = ordered.filter((candidate) => compare(candidate, cutTeam) < 0);
    const level = ordered.filter((candidate) => compare(candidate, cutTeam) === 0);
    const levelPlaces = left - ahead.length;
    if (level.length === levelPlaces) {
      take([...ahead, ...level]);
      continue;
    }
    const record = resolutions.find((entry) => sameTeamSet(entry.teamIds, level));
    if (record !== undefined) {
      const byId = new Map(level.map((candidate) => [candidate.teamId, candidate]));
      take([...ahead, ...record.teamIds.slice(0, levelPlaces).map((id) => byId.get(id)!)]);
      continue;
    }
    take(ahead);
    stillLevel = level;
    break;
  }
  const remaining = contenders.filter((candidate) => !awarded.includes(candidate));
  return {
    awarded,
    remaining: stillLevel === null ? remaining : remaining.filter((candidate) => stillLevel!.includes(candidate)),
  };
}

/**
 * Grouping fields `planEliminationAdvancement` needs for a stage. The standings
 * page and the advance action both read it, so the plan they show and the plan
 * they submit agree: a group double elimination counts places per group.
 */
export function eliminationGrouping(
  stage: Pick<StageRecord, 'format' | 'config'>,
): Pick<EliminationAdvancementInput, 'grouped' | 'groupCount'> {
  return stage.format === 'group_double_elim'
    ? { grouped: true, groupCount: stage.config.groupCount }
    : {};
}

/**
 * Elimination stages advance from explicit final places, never from win/loss
 * standings. Lower placement matches still belong to the stage, so advancement
 * waits until every non-void match has finished even when the first N places
 * are already known.
 */
export function planEliminationAdvancement(input: EliminationAdvancementInput): AdvancementPlan {
  const plan = planEliminationAdvancementInOrder(input);
  // #19 stats-v1 (group double elimination): equal places across groups are
  // ordered by this stage's points ratio, then group. Band order is kept.
  if (input.sameRankCompare === undefined || plan.blockedReason !== null || plan.qualified.length === 0) {
    return plan;
  }
  const lines = input.teamLines;
  const withLines = plan.qualified.map((candidate) => {
    const ranking = lines?.get(candidate.teamId);
    return ranking === undefined ? candidate : { ...candidate, ranking };
  });
  // With the full ranking (full advancement, whole-group counts), teams
  // outside the placement scope knocked out in the same round form one band
  // across groups (plan §2.2); inside the scope the band is the placement.
  if (input.ranking != null && input.ranking.length > 0) {
    const bandOf = new Map(input.ranking.map((entry) => [
      entry.teamId,
      eliminationTierKey(entry, input.ranking!, input.grouped === true),
    ]));
    return { ...plan, qualified: reorderBands(withLines, (candidate) => bandOf.get(candidate.teamId) ?? `t${candidate.teamId}`, input.sameRankCompare) };
  }
  return { ...plan, qualified: reorderEqualRankRuns(withLines, input.sameRankCompare) };
}

/**
 * Merge each band (all teams with one key, wherever they sit) at its first
 * position, order it by `compare` then group, keep bands in first-seen order,
 * and renumber `order`.
 */
function reorderBands(
  list: readonly AdvancementCandidate[],
  keyOf: (candidate: AdvancementCandidate) => string,
  compare: CandidateCompare,
): AdvancementCandidate[] {
  const bands = new Map<string, AdvancementCandidate[]>();
  for (const candidate of list) {
    const key = keyOf(candidate);
    const band = bands.get(key);
    if (band) band.push(candidate);
    else bands.set(key, [candidate]);
  }
  const out = [...bands.values()].flatMap((band) => [...band].sort((left, right) =>
    compare(left, right)
    || (left.group ?? 0) - (right.group ?? 0)
    || (left.teamId < right.teamId ? -1 : left.teamId > right.teamId ? 1 : 0)));
  return out.map((candidate, index) =>
    candidate.order === undefined ? candidate : { ...candidate, order: index + 1 });
}

type EliminationAdvancementInput = {
  stageName: string;
  advanceCount: number | null;
  placements: EliminationPlacements | null;
  outstanding: number;
  /** Set for group-scoped elimination placements; `advanceCount` stays stage-wide. */
  grouped?: boolean;
  groupCount?: number;
  /**
   * How many teams this stage has. `advanceCount` equal to it means everybody
   * advances, which is ordered by `ranking` instead of by the placements.
   */
  entrantCount?: number;
  /** `rankAllEntrants` of the stage; read for full advancement and for whole-group counts. */
  ranking?: readonly RankedEntrant[] | null;
  /** Grouped stage with unequal per-group counts (#18): one per group, summing to `advanceCount`. */
  groupAdvanceCounts?: readonly number[];
  /** #19 `crossGroupRule = stats-v1`: compares equal places across groups. */
  sameRankCompare?: CandidateCompare;
  /** #19: each team's line in this stage, read by `sameRankCompare`. */
  teamLines?: ReadonlyMap<string, CandidateRanking>;
};

function planEliminationAdvancementInOrder(input: EliminationAdvancementInput): AdvancementPlan {
  const { stageName, advanceCount, placements, outstanding } = input;
  const grouped = input.grouped ?? input.groupCount !== undefined;
  const groupCount = input.groupCount;
  const base = {
    advanceCount,
    qualified: [] as AdvancementCandidate[],
    openPlaces: 0,
    contenders: [] as AdvancementCandidate[],
    outstanding,
  };

  if (advanceCount === null) {
    return {
      ...base,
      blockedReason: `「${stageName}」還沒有設定晉級隊伍數，不知道有幾隊要進入下一個階段。`,
    };
  }

  if (grouped && (!Number.isSafeInteger(groupCount) || groupCount === undefined || groupCount < 2)) {
    return {
      ...base,
      blockedReason: `「${stageName}」的分組數量無效，無法判定各組的晉級名額。請檢查階段設定。`,
    };
  }

  if (input.entrantCount !== undefined && advanceCount === input.entrantCount) {
    return planFullElimination(input, base, grouped);
  }

  if (grouped && input.groupAdvanceCounts !== undefined) {
    return planUnequalGroupElimination(input, base);
  }

  if (grouped && advanceCount % groupCount! !== 0) {
    return {
      ...base,
      blockedReason:
        `「${stageName}」的總晉級隊伍數 ${advanceCount} 不能平均分給 ${groupCount} 組。` +
        '請調整晉級隊伍數，使每組名額相同。',
    };
  }

  const perGroupCount = grouped ? advanceCount / groupCount! : advanceCount;
  if (placements === null || perGroupCount > placements.scope) {
    return {
      ...base,
      blockedReason:
        `「${stageName}」尚未建立足以決出${grouped ? '每組' : ''}前 ${perGroupCount} 名的淘汰名次路徑。` +
        '請先檢查名次範圍與賽程。',
    };
  }

  if (outstanding > 0) {
    return {
      ...base,
      blockedReason:
        `「${stageName}」還有 ${outstanding} 場沒有結束，最終名次尚未完成。` +
        '請先把這個階段打完，再送出晉級名單。',
    };
  }

  let required: EliminationPlacements['placements'];
  if (grouped) {
    const placementsByGroup = new Map<number, EliminationPlacements['placements'][number][]>();
    for (const placement of placements.placements) {
      if (
        placement.group === undefined ||
        !Number.isSafeInteger(placement.group) ||
        placement.group < 1 ||
        placement.group > groupCount!
      ) {
        return {
          ...base,
          blockedReason: `「${stageName}」的分組名次資料不完整，無法安全判定晉級名單。請檢查名次結果。`,
        };
      }
      const groupPlacements = placementsByGroup.get(placement.group) ?? [];
      groupPlacements.push(placement);
      placementsByGroup.set(placement.group, groupPlacements);
    }

    const missingGroup = Array.from({ length: groupCount! }, (_unused, index) => index + 1)
      .find((group) => (placementsByGroup.get(group)?.length ?? 0) < perGroupCount);
    if (missingGroup !== undefined) {
      return {
        ...base,
        blockedReason:
          `「${stageName}」第 ${missingGroup} 組的前 ${perGroupCount} 名尚未全部建立。` +
          '請檢查名次範圍與賽程。',
      };
    }

    // Rank 1 from every group precedes rank 2 from every group, matching the
    // grouped standings seeding order while preserving each group's placement order.
    required = Array.from({ length: perGroupCount }, (_unused, placeIndex) =>
      Array.from({ length: groupCount! }, (_unusedGroup, groupIndex) =>
        placementsByGroup.get(groupIndex + 1)![placeIndex]!,
      ),
    ).flat();
  } else {
    required = placements.placements.slice(0, advanceCount);
  }

  if (required.length !== advanceCount || required.some((placement) => placement.teamId === null)) {
    return {
      ...base,
      blockedReason:
        `「${stageName}」的${grouped ? '各組' : ''}前 ${grouped ? perGroupCount : advanceCount} 名尚未全部決定。` +
        '請檢查名次戰結果與受阻擋的後續場次。',
    };
  }

  return {
    ...base,
    qualified: required.map((placement) => ({
      teamId: placement.teamId!,
      group: grouped ? placement.group! : null,
      rank: placement.rank,
    })),
    blockedReason: null,
  };
}

/**
 * Grouped elimination with a different number of advancers per group. A count
 * inside the placement scope reads the group's placements; a larger one is a
 * whole group and reads the full ranking (`rankAllEntrants`).
 */
function planUnequalGroupElimination(
  input: EliminationAdvancementInput,
  base: Omit<AdvancementPlan, 'blockedReason'>,
): AdvancementPlan {
  const { stageName, advanceCount, placements, outstanding, ranking } = input;
  const counts = input.groupAdvanceCounts!;
  const groupCount = input.groupCount!;
  const blocked = (blockedReason: string): AdvancementPlan => ({ ...base, blockedReason });

  if (
    counts.length !== groupCount ||
    counts.some((count) => !Number.isSafeInteger(count) || count < 1) ||
    counts.reduce((total, count) => total + count, 0) !== advanceCount
  ) {
    return blocked(
      `「${stageName}」的各組晉級數設定不正確（需要 ${groupCount} 個數字，合計 ${advanceCount}）。請檢查階段設定。`,
    );
  }

  const scope = placements?.scope ?? 0;
  const needsRanking = counts.some((count) => count > scope);
  if ((placements === null && !needsRanking) || (needsRanking && (ranking == null))) {
    return blocked(
      `「${stageName}」尚未建立足以決出各組晉級名次的淘汰名次路徑。請先檢查名次範圍與賽程。`,
    );
  }

  if (outstanding > 0) {
    return blocked(
      `「${stageName}」還有 ${outstanding} 場沒有結束，最終名次尚未完成。` +
      '請先把這個階段打完，再送出晉級名單。',
    );
  }

  const placementsByGroup = new Map<number, EliminationPlacements['placements'][number][]>();
  for (const placement of placements?.placements ?? []) {
    if (
      placement.group === undefined ||
      !Number.isSafeInteger(placement.group) ||
      placement.group < 1 ||
      placement.group > groupCount
    ) {
      return blocked(`「${stageName}」的分組名次資料不完整，無法安全判定晉級名單。請檢查名次結果。`);
    }
    const list = placementsByGroup.get(placement.group) ?? [];
    list.push(placement);
    placementsByGroup.set(placement.group, list);
  }

  const perGroup: AdvancementCandidate[][] = [];
  for (let index = 0; index < groupCount; index += 1) {
    const group = index + 1;
    const wanted = counts[index]!;
    if (wanted <= scope) {
      const places = (placementsByGroup.get(group) ?? []).slice(0, wanted);
      if (places.length < wanted || places.some((place) => place.teamId === null)) {
        return blocked(
          `「${stageName}」${groupLabel(group)} 組的前 ${wanted} 名尚未全部決定。` +
          '請檢查名次戰結果與受阻擋的後續場次。',
        );
      }
      perGroup.push(places.map((place) => ({ teamId: place.teamId!, group, rank: place.rank })));
      continue;
    }
    const members = (ranking ?? [])
      .filter((entry) => entry.group === group)
      .sort((left, right) => (left.groupOrder ?? 0) - (right.groupOrder ?? 0));
    if (members.some((entry) => entry.groupOrder === undefined)) {
      return blocked(`「${stageName}」的分組名次資料不完整，無法安全判定晉級名單。請檢查名次結果。`);
    }
    if (members.length !== wanted) {
      return blocked(
        `「${stageName}」${groupLabel(group)} 組有 ${members.length} 隊，` +
        `但晉級 ${wanted} 隊超過名次範圍，必須整組晉級。請調整各組晉級數。`,
      );
    }
    perGroup.push(members.map((entry): AdvancementCandidate => ({
      teamId: entry.teamId,
      group,
      rank: entry.groupOrder!,
      order: entry.order,
      ...(entry.placementRank === null ? { orderOnly: true } : {}),
    })));
  }

  // Rank 1 from every group precedes rank 2 from every group, as for an even split.
  const qualified: AdvancementCandidate[] = [];
  const deepest = Math.max(...counts);
  for (let place = 0; place < deepest; place += 1) {
    for (const group of perGroup) {
      const candidate = group[place];
      if (candidate !== undefined) qualified.push(candidate);
    }
  }

  return { ...base, qualified, blockedReason: null };
}

/**
 * Everybody advances, so there is no cut to resolve: the order comes from
 * `rankAllEntrants` (official placements inside the placement scope, then the
 * round of elimination and the pre-stage seed). The stage still has to be
 * finished, exactly as for a partial advancement.
 */
function planFullElimination(
  input: EliminationAdvancementInput,
  base: Omit<AdvancementPlan, 'blockedReason'>,
  grouped: boolean,
): AdvancementPlan {
  const { stageName, advanceCount, ranking, outstanding } = input;
  const unplaced = ranking == null || ranking.length !== advanceCount;
  if (unplaced) {
    return {
      ...base,
      blockedReason:
        `「${stageName}」尚未建立可以排出全部 ${advanceCount} 隊晉級順序的賽程。` +
        '請先檢查賽程與參賽名單。',
    };
  }
  if (outstanding > 0) {
    return {
      ...base,
      blockedReason:
        `「${stageName}」還有 ${outstanding} 場沒有結束，晉級順序尚未完成。` +
        '請先把這個階段打完，再送出晉級名單。',
    };
  }
  if (grouped && ranking.some((entry) => entry.group === undefined)) {
    return {
      ...base,
      blockedReason: `「${stageName}」的分組名次資料不完整，無法安全判定晉級名單。請檢查名次結果。`,
    };
  }

  return {
    ...base,
    qualified: ranking.map((entry): AdvancementCandidate => ({
      teamId: entry.teamId,
      group: grouped ? entry.group! : null,
      // Pairing sorts by `rank`: inside the scope it is the official placement,
      // outside it (and for every grouped team) the position within the group.
      rank: grouped
        ? entry.groupOrder!
        : entry.placementRank ?? entry.order,
      order: entry.order,
      ...(entry.placementRank === null ? { orderOnly: true } : {}),
    })),
    blockedReason: null,
  };
}

function advancementBlock(
  standings: StageStandings,
  plan: Omit<AdvancementPlan, 'blockedReason'>,
): string | null {
  if (plan.advanceCount === null) {
    return `「${standings.stageName}」還沒有設定晉級隊伍數，不知道有幾隊要進入下一個階段。`;
  }

  // Per-group counts cannot be checked against round-robin group sizes in the
  // database (they are only known once the groups are drawn), so check here.
  for (const table of standings.tables) {
    const wanted = standings.groupAdvanceCounts?.[(table.group ?? 1) - 1];
    if (wanted !== undefined && table.standings.length < wanted) {
      return (
        `「${standings.stageName}」${groupLabel(table.group ?? 1)} 組只有 ${table.standings.length} 隊，` +
        `但各組晉級數設定 ${wanted} 隊。請先到賽制頁調整各組晉級數。`
      );
    }
  }

  if (standings.format === 'swiss' && standings.provisional) {
    return `「${standings.stageName}」尚未完成設定的瑞士制輪數，請先把這個階段打完，再決定晉級名單。`;
  }

  if (plan.outstanding > 0) {
    return (
      `「${standings.stageName}」還有 ${plan.outstanding} 場沒有結束，名次還會變動。` +
      '請先把這個階段打完，再決定晉級名單。'
    );
  }

  if (plan.qualified.length + plan.contenders.length < plan.advanceCount) {
    return (
      `「${standings.stageName}」只有 ${plan.qualified.length + plan.contenders.length} 隊可以晉級，` +
      `但下一個階段需要 ${plan.advanceCount} 隊。請先檢查這個階段的隊伍數與晉級設定。`
    );
  }

  return null;
}

/** A contested place as the director is asked about it: 「A 組 第 3 名」. */
export function describeCandidate(
  candidate: AdvancementCandidate,
  teamNames: ReadonlyMap<string, string>,
  labelGroup: (groupNo: number) => string = groupLabel,
): string {
  const where = candidate.group === null ? '' : `${labelGroup(candidate.group)} 組 `;

  if (candidate.orderOnly === true) {
    return `${teamNames.get(candidate.teamId) ?? '（已刪除的隊伍）'}（${where}晉級順序 ${candidate.order}）`;
  }

  return `${teamNames.get(candidate.teamId) ?? '（已刪除的隊伍）'}（${where}第 ${candidate.rank} 名）`;
}

export type AdvancementOrder =
  | { ok: true; order: string[]; qualifiers: AdvancementCandidate[] }
  | { ok: false; error: string };

/**
 * The qualifiers in seeding order, once the director has settled the open places.
 *
 * `picks` are validated rather than trusted: a Server Action is a public HTTP
 * endpoint, and awarding a place to a team that finished below the line would be
 * indistinguishable, afterwards, from a legitimate decision.
 */
export function resolveAdvancement(
  plan: AdvancementPlan,
  picks: readonly string[],
): AdvancementOrder {
  if (plan.blockedReason !== null) return { ok: false, error: plan.blockedReason };

  const unique = [...new Set(picks)];

  if (unique.length !== picks.length) {
    return { ok: false, error: '同一隊不能佔用兩個晉級名額，請重新選擇。' };
  }

  if (picks.length !== plan.openPlaces) {
    return {
      ok: false,
      error:
        plan.openPlaces === 0
          ? '這個階段的晉級名額已經由成績決定，不需要挑選。請重新整理頁面再試一次。'
          : `還有 ${plan.openPlaces} 個名額要決定，請剛好選 ${plan.openPlaces} 隊。`,
    };
  }

  const eligible = new Map(plan.contenders.map((candidate) => [candidate.teamId, candidate]));

  for (const teamId of picks) {
    if (!eligible.has(teamId)) {
      return { ok: false, error: '選到的隊伍不在爭取晉級的名單裡，請重新整理頁面再試一次。' };
    }
  }

  const chosen = plan.contenders.filter((candidate) => picks.includes(candidate.teamId));
  const qualifiers = [...plan.qualified, ...chosen];

  return {
    ok: true,
    order: qualifiers.map((candidate) => candidate.teamId),
    qualifiers,
  };
}

// ---------------------------------------------------------------------------
// Director adjustments (#168): a removed team's place goes to a replacement
// ---------------------------------------------------------------------------

/**
 * 主辦方調整 (#168 S1): a team removed from the advancement list and the team
 * that takes its seat. Stored as a record and applied on top of the derived
 * list every time (ADR 0001, 0013), so a score fix can never silently bring
 * a disqualified team back.
 */
export interface AdvancementOverride {
  /** The source stage. */
  stageId: string;
  /** The removed team. */
  teamId: string;
  kind: 'disqualified' | 'withdrawn';
  replacementTeamId: string;
  /** ISO timestamp; decides the order records are applied in. */
  createdAt: string;
}

/**
 * - `applied`: the removed team was on the list and the replacement took its seat.
 * - `removed-not-qualified`: the removed team finished outside the list on its own;
 *   nothing is replaced and the replacement is not added.
 * - `needs-new-replacement`: the replacement cannot take the seat (it is already on
 *   the list, e.g. after a score fix); the director must choose another or revert.
 */
export type AdvancementOverrideStatus = 'applied' | 'removed-not-qualified' | 'needs-new-replacement';

export interface AppliedAdvancement {
  order: string[];
  qualifiers: AdvancementCandidate[];
  /** Keyed by the removed team of each record. */
  statuses: Map<string, AdvancementOverrideStatus>;
  /**
   * Non-null while some record has no usable replacement. The list is then
   * missing a seat and must not be submitted; the removed team is already gone
   * from it either way.
   */
  blockedReason: string | null;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareOverrides(left: AdvancementOverride, right: AdvancementOverride): number {
  const leftTime = Date.parse(left.createdAt);
  const rightTime = Date.parse(right.createdAt);
  const byTime = Number.isNaN(leftTime) || Number.isNaN(rightTime) ? 0 : leftTime - rightTime;
  return byTime || compareText(left.createdAt, right.createdAt) || compareText(left.teamId, right.teamId);
}

/**
 * Put the replacements into the seats of the removed teams.
 *
 * Records apply oldest first, so A→B followed by B→C leaves C in A's seat. A
 * replacement inherits the whole seat — group, rank, order and ranking — which is
 * what keeps the pairing and the saved draw snapshot in place. A removed team is
 * never on the returned list, whatever the status.
 */
export function applyAdvancementOverrides(
  resolved: { order: readonly string[]; qualifiers: readonly AdvancementCandidate[] },
  overrides: readonly AdvancementOverride[],
  teamNames: ReadonlyMap<string, string> = new Map(),
): AppliedAdvancement {
  const nameOf = (teamId: string) => teamNames.get(teamId) ?? '（已刪除的隊伍）';
  const order = [...resolved.order];
  const qualifiers = [...resolved.qualifiers];
  const statuses = new Map<string, AdvancementOverrideStatus>();
  const removedSoFar = new Set<string>();
  const problems: string[] = [];

  for (const override of [...overrides].sort(compareOverrides)) {
    const { teamId, replacementTeamId } = override;
    removedSoFar.add(teamId);
    const qualifierIndex = qualifiers.findIndex((candidate) => candidate.teamId === teamId);
    const orderIndex = order.indexOf(teamId);

    if (qualifierIndex === -1 && orderIndex === -1) {
      statuses.set(teamId, 'removed-not-qualified');
      continue;
    }

    const onList = qualifiers.some((candidate) => candidate.teamId === replacementTeamId) ||
      order.includes(replacementTeamId);
    if (onList || removedSoFar.has(replacementTeamId)) {
      statuses.set(teamId, 'needs-new-replacement');
      problems.push(onList
        ? `${nameOf(teamId)} 的替補 ${nameOf(replacementTeamId)} 已自然晉級，請改選替補或撤銷調整。`
        : `${nameOf(teamId)} 的替補 ${nameOf(replacementTeamId)} 也已被移除，請改選替補或撤銷調整。`);
      if (qualifierIndex !== -1) qualifiers.splice(qualifierIndex, 1);
      if (orderIndex !== -1) order.splice(orderIndex, 1);
      continue;
    }

    statuses.set(teamId, 'applied');
    if (qualifierIndex !== -1) {
      qualifiers[qualifierIndex] = { ...qualifiers[qualifierIndex]!, teamId: replacementTeamId };
    }
    if (orderIndex !== -1) order[orderIndex] = replacementTeamId;
  }

  const removed = new Set(overrides.map((override) => override.teamId));
  return {
    order: order.filter((teamId) => !removed.has(teamId)),
    qualifiers: qualifiers.filter((candidate) => !removed.has(candidate.teamId)),
    statuses,
    blockedReason: problems.length === 0 ? null : problems.join(' '),
  };
}

export interface ReplacementCandidatesInput {
  /** The source stage's complete finishing order (every team, group and rank). */
  sourceStandings: readonly AdvancementCandidate[];
  /** The list as it stands now (after the existing records are applied). */
  qualifiers: readonly AdvancementCandidate[];
  /** The team being removed. */
  removedTeamId: string;
  /** Every record of the stage. The record of `removedTeamId` itself is ignored. */
  overrides: readonly AdvancementOverride[];
  /** The best-next fillers of the current draw snapshot: never usable as a replacement. */
  fillerTeamIds?: readonly string[];
  /** Grouped source with crossover or draw pairing: the replacement must come from the same group. */
  sameGroupOnly: boolean;
}

/**
 * Every legal replacement for `removedTeamId`, best first: teams not on the list,
 * not removed, not another record's replacement, not a filler. The removed
 * team's own group comes first; with `sameGroupOnly` it is the only group.
 */
export function replacementCandidates(input: ReplacementCandidatesInput): AdvancementCandidate[] {
  const seat = input.qualifiers.find((candidate) => candidate.teamId === input.removedTeamId) ??
    input.sourceStandings.find((candidate) => candidate.teamId === input.removedTeamId);
  const seatGroup = seat?.group ?? null;
  const others = input.overrides.filter((override) => override.teamId !== input.removedTeamId);
  const excluded = new Set<string>([
    input.removedTeamId,
    ...input.qualifiers.map((candidate) => candidate.teamId),
    ...others.flatMap((override) => [override.teamId, override.replacementTeamId]),
    ...(input.fillerTeamIds ?? []),
  ]);
  const seen = new Set<string>();
  const pool = input.sourceStandings.filter((candidate) => {
    if (excluded.has(candidate.teamId) || seen.has(candidate.teamId)) return false;
    if (input.sameGroupOnly && seatGroup !== null && candidate.group !== seatGroup) return false;
    seen.add(candidate.teamId);
    return true;
  });
  const sameGroup = (candidate: AdvancementCandidate) => seatGroup !== null && candidate.group === seatGroup ? 0 : 1;

  return pool.sort((left, right) =>
    sameGroup(left) - sameGroup(right) ||
    left.rank - right.rank ||
    (left.group ?? 0) - (right.group ?? 0) ||
    compareText(left.teamId, right.teamId));
}

/** The suggested replacement: the first of {@link replacementCandidates}, or `null`. */
export function suggestReplacement(input: ReplacementCandidatesInput): string | null {
  return replacementCandidates(input)[0]?.teamId ?? null;
}

// ---------------------------------------------------------------------------
// Filling the next stage
// ---------------------------------------------------------------------------

function generateBracket(
  stage: StageRecord,
  entrants: Team[],
  sourceGroups?: ReadonlyMap<string, number | null>,
  targetGroups?: ReadonlyMap<string, number>,
  groupDoubleElimSnapshot?: GroupDoubleElimDrawSnapshot,
): GeneratedBracket {
  switch (stage.format) {
    case 'round_robin':
      return generateRoundRobin([...entrants], stage.config, undefined, targetGroups);
    case 'swiss':
      return generateSwissRound1([...entrants], stage.config, sourceGroups);
    case 'single_elim':
      return generateSingleElimination([...entrants], stage.config);
    case 'double_elim':
      return generateDoubleElimination([...entrants], stage.config);
    case 'group_double_elim':
      return generateGroupDoubleElimination([...entrants], stage.config, groupDoubleElimSnapshot);
  }
}

export interface NextStageDraw {
  /** Team columns to write. Keys the draw does not fill are absent. */
  fills: SlotUpdate[];
  entryRows: TablesInsert<'stage_entries'>[];
  /** Required for draw-v1 and fill-best-next; DB action persists it atomically. */
  advancementSnapshot?: AdvancementDrawSnapshot;
}

export interface AdvancementDrawSnapshot {
  version: 1;
  kind: 'advancement';
  method: 'draw-v1' | 'fill-best-next';
  pairingRule: 'draw-v1';
  byeRule: ByeRule | null;
  sourceGroupCount: number;
  inputTeamIds: string[];
  qualified: Array<{ teamId: string; group: number; rank: number }>;
  fillers: Array<{ teamId: string; group: number; rank: number; order: number }>;
  seeds: Array<{
    seed: number;
    teamId: string;
    group: number;
    rank: number;
    source: 'qualified' | 'fill';
  }>;
  byeTeamIds: string[];
  firstRound: Array<{ matchKey: string; teamAId: string | null; teamBId: string | null }>;
}

export interface NextStageInput {
  tournamentId: string;
  /** The stage being filled. */
  stage: StageRecord;
  /** Its matches, as stored. */
  matches: readonly MatchRecord[];
  /** Qualifiers in finishing order; index 0 becomes seed 1. */
  order: readonly string[];
  /** Source-stage rank/group data in the same order as `order`. */
  qualifiers?: readonly AdvancementCandidate[];
  /** Group count on the source stage; missing or below two keeps legacy pairing. */
  sourceGroupCount?: number;
  /** The source stage's per-group advance counts, when it sets them (#18). */
  sourceGroupAdvanceCounts?: readonly number[];
  /** Complete source tables are needed only for fill-best-next. */
  sourceStandings?: readonly AdvancementCandidate[];
  /**
   * #19 `crossGroupRule = stats-v1` on the source: how equal places from
   * different groups compare (seeding and fill-best-next). Absent = legacy.
   */
  sourceCompare?: CandidateCompare;
  /** Server CSPRNG injected by the action for draws and true tiebreaks. */
  rng?: DrawRng;
  /** Current stage_draws advancement snapshot, if one exists. */
  savedAdvancementSnapshot?: AdvancementDrawSnapshot | null;
  /**
   * #168: every record's removed team and its replacement, one entry per record.
   * Direction does not matter (a revert swaps them back). When the saved draw
   * differs from the qualifiers only by these swaps, the draw is rewritten in
   * place instead of being re-drawn.
   */
  overridePairs?: ReadonlyArray<{ from: string; to: string }>;
  /** #168: removed teams; never picked as best-next fillers. */
  removedTeamIds?: readonly string[];
  teamNames: ReadonlyMap<string, string>;
}

function newPairingCandidates(input: NextStageInput): AdvancementCandidate[] | null {
  if (
    (input.stage.config.pairingRule !== 'crossover-v1' && input.stage.config.pairingRule !== 'draw-v1') ||
    (input.sourceGroupCount ?? 1) < 2 ||
    (input.stage.format !== 'single_elim' && input.stage.format !== 'double_elim') ||
    input.qualifiers === undefined ||
    input.qualifiers.length !== input.order.length
  ) return null;

  const byId = new Map(input.qualifiers.map((candidate) => [candidate.teamId, candidate]));
  if (
    byId.size !== input.order.length ||
    input.order.some((teamId) => !byId.has(teamId)) ||
    input.qualifiers.some((candidate) => candidate.group === null)
  ) return null;

  return input.order.map((teamId) => byId.get(teamId)!).sort(pairingComparator(input.sourceCompare));
}

function isPowerOfTwo(value: number): boolean {
  return value > 0 && Number.isInteger(Math.log2(value));
}

function canonicalQualifiers(
  qualifiers: readonly AdvancementCandidate[],
): Array<{ teamId: string; group: number; rank: number }> {
  return qualifiers
    .map((candidate) => ({ teamId: candidate.teamId, group: candidate.group!, rank: candidate.rank }))
    .sort((left, right) => left.group - right.group || left.rank - right.rank ||
      (left.teamId < right.teamId ? -1 : left.teamId > right.teamId ? 1 : 0));
}

export function sameQualifiedInput(
  snapshot: AdvancementDrawSnapshot,
  qualifiers: readonly AdvancementCandidate[],
  pairingRule: 'draw-v1',
  byeRule: ByeRule | undefined,
  groupCount: number,
): boolean {
  return snapshot.version === 1 && snapshot.kind === 'advancement' &&
    snapshot.pairingRule === pairingRule && snapshot.byeRule === (byeRule ?? null) &&
    snapshot.sourceGroupCount === groupCount &&
    JSON.stringify(snapshot.qualified) === JSON.stringify(canonicalQualifiers(qualifiers));
}

/**
 * #168: the saved draw, with replacements in the seats of removed teams.
 *
 * Applies only when every seat that differs from the qualifiers differs by a
 * record's swap (a chain A→B→C counts, and so does a revert); anything else
 * returns `null` and the caller treats the draw as changed, as before. The
 * result is a new object and changes ids only, in `inputTeamIds` (sorted again,
 * the way the database checks it), `qualified`, `seeds`, `byeTeamIds` and
 * `firstRound`; seats, positions and fillers stay.
 */
function rewriteSnapshotForOverrides(
  snapshot: AdvancementDrawSnapshot,
  qualifiers: readonly AdvancementCandidate[],
  byeRule: ByeRule | undefined,
  groupCount: number,
  pairs: ReadonlyArray<{ from: string; to: string }> | undefined,
  teamNames: ReadonlyMap<string, string>,
): AdvancementDrawSnapshot | { error: string } | null {
  if (
    pairs === undefined || pairs.length === 0 ||
    snapshot.version !== 1 || snapshot.kind !== 'advancement' || snapshot.pairingRule !== 'draw-v1' ||
    snapshot.byeRule !== (byeRule ?? null) || snapshot.sourceGroupCount !== groupCount
  ) return null;

  const linked = new Map<string, Set<string>>();
  const link = (left: string, right: string) => {
    const set = linked.get(left) ?? new Set<string>();
    set.add(right);
    linked.set(left, set);
  };
  for (const { from, to } of pairs) {
    link(from, to);
    link(to, from);
  }
  const connected = (start: string, goal: string): boolean => {
    const seen = new Set([start]);
    const queue = [start];
    for (let head = 0; head < queue.length; head += 1) {
      for (const next of linked.get(queue[head]!) ?? []) {
        if (next === goal) return true;
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    return false;
  };

  const seatOf = (row: { group: number | null; rank: number }) => `${row.group}:${row.rank}`;
  const savedSeats = new Map(snapshot.qualified.map((row) => [seatOf(row), row.teamId]));
  const currentSeats = new Map(qualifiers.map((row) => [seatOf(row), row.teamId]));
  if (
    savedSeats.size !== snapshot.qualified.length || currentSeats.size !== qualifiers.length ||
    savedSeats.size !== currentSeats.size ||
    [...currentSeats.keys()].some((seat) => !savedSeats.has(seat))
  ) return null;

  const swap = new Map<string, string>();
  for (const [seat, savedId] of savedSeats) {
    const currentId = currentSeats.get(seat)!;
    if (currentId === savedId) continue;
    if (!connected(savedId, currentId)) return null;
    swap.set(savedId, currentId);
  }
  if (swap.size === 0) return null;

  for (const replacement of swap.values()) {
    if (snapshot.fillers.some((filler) => filler.teamId === replacement)) {
      return {
        error: `${teamNames.get(replacement) ?? '（已刪除的隊伍）'} 同時是「最佳下一名」補位隊伍，` +
          '不能當替補，請改選其他替補或撤銷調整。',
      };
    }
  }

  const sub = (teamId: string) => swap.get(teamId) ?? teamId;
  const subOrNull = (teamId: string | null) => (teamId === null ? null : sub(teamId));
  const rewritten: AdvancementDrawSnapshot = {
    ...snapshot,
    inputTeamIds: snapshot.inputTeamIds.map(sub).sort(),
    qualified: snapshot.qualified.map((row) => ({ teamId: sub(row.teamId), group: row.group, rank: row.rank })),
    fillers: snapshot.fillers.map((row) => ({ ...row })),
    seeds: snapshot.seeds.map((row) => ({ ...row, teamId: sub(row.teamId) })),
    byeTeamIds: snapshot.byeTeamIds.map(sub),
    firstRound: snapshot.firstRound.map((row) => ({
      matchKey: row.matchKey,
      teamAId: subOrNull(row.teamAId),
      teamBId: subOrNull(row.teamBId),
    })),
  };

  return sameQualifiedInput(rewritten, qualifiers, 'draw-v1', byeRule, groupCount) ? rewritten : null;
}

interface AdvancementSnapshotPlan {
  seedingOrder: string[];
  candidates: AdvancementCandidate[];
  byeTeamIds: string[];
  metadata: Omit<AdvancementDrawSnapshot, 'inputTeamIds' | 'seeds' | 'firstRound'> | null;
  reusedSnapshot: AdvancementDrawSnapshot | null;
}

/** The shared best-next calculation; the supplied RNG is consumed only for ties. */
export function calculateAdvancementFillers(
  sourceStandings: readonly AdvancementCandidate[],
  qualifiers: readonly AdvancementCandidate[],
  groupCount: number,
  rng: DrawRng,
  compare?: CandidateCompare,
  removedTeamIds: readonly string[] = [],
): AdvancementDrawSnapshot['fillers'] {
  const formalIds = new Set(qualifiers.map((candidate) => candidate.teamId));
  const removedIds = new Set(removedTeamIds);
  const available = sourceStandings.filter((candidate) =>
    !formalIds.has(candidate.teamId) && !removedIds.has(candidate.teamId));
  const fillCount = 2 ** Math.ceil(Math.log2(qualifiers.length)) - qualifiers.length;
  return fillBestNext(available, Math.floor(qualifiers.length / groupCount), fillCount, rng, compare)
    .map(({ teamId, group, rank, order }) => ({ teamId, group: group!, rank, order }));
}

function planConfiguredEliminationDraw(
  input: NextStageInput,
  qualifiers: readonly AdvancementCandidate[],
): AdvancementSnapshotPlan | { error: string } {
  const pairingRule = input.stage.config.pairingRule;
  if (pairingRule !== 'crossover-v1' && pairingRule !== 'draw-v1') {
    return { error: '晉級配對規則無效，請重新整理階段設定。' };
  }
  const groupCount = input.sourceGroupCount ?? 0;
  const advanceCount = qualifiers.length;
  const byeRule = input.stage.config.byeRule;
  let currentSnapshot = input.savedAdvancementSnapshot ?? null;

  // A submitted draw records seats, including any byes granted at that time.
  // Score corrections may reorder the same qualifiers after play has begun;
  // keep their drawn group/rank seats rather than silently drawing again.
  if (currentSnapshot !== null && currentSnapshot.sourceGroupCount === groupCount &&
      currentSnapshot.pairingRule === pairingRule && currentSnapshot.byeRule === (byeRule ?? null)) {
    const savedSeats = new Map(currentSnapshot.qualified.map((row) => [row.teamId, row]));
    if (savedSeats.size === qualifiers.length && currentSnapshot.qualified.length === qualifiers.length &&
        new Set(qualifiers.map((row) => row.teamId)).size === qualifiers.length &&
        qualifiers.every((row) => savedSeats.has(row.teamId))) {
      qualifiers = qualifiers.map((row) => ({ ...row,
        group: savedSeats.get(row.teamId)!.group, rank: savedSeats.get(row.teamId)!.rank,
      }));
    }
  }


  if (advanceCount < 2) return { error: '晉級抽籤至少需要 2 隊，請檢查來源名單。' };
  if (pairingRule === 'crossover-v1') {
    if (byeRule !== undefined || !isPowerOfTwo(advanceCount)) {
      return { error: '固定交叉只適用於晉級總數為 2 的次方的階段；其他隊數請選擇抽籤配對。' };
    }
    if (advanceCount % groupCount !== 0) {
      return { error: '固定交叉需要各組晉級相同隊數，請調整各組晉級名額或改用抽籤配對。' };
    }
  } else if (!isPowerOfTwo(advanceCount)) {
    if (byeRule === undefined) return { error: '晉級總數不是 2 的次方，請先設定輪空或補位規則。' };
    const missing = 2 ** Math.ceil(Math.log2(advanceCount)) - advanceCount;
    if (missing > groupCount) {
      return { error: byeRule === 'draw'
        ? '輪空數量超過分組冠軍數，請調整每組晉級數。'
        : '補位數量超過分組數，請調整每組晉級數。' };
    }
  } else if (byeRule !== undefined) {
    return { error: '晉級總數為 2 的次方，不可設定輪空或補位規則。' };
  }
  const bracketSize = 2 ** Math.ceil(Math.log2(advanceCount));
  if (byeRule === 'fill-best-next' && bracketSize - advanceCount > groupCount) {
    return { error: '補位數量超過分組數，請調整每組晉級數。' };
  }

  if (pairingRule === 'crossover-v1' && currentSnapshot !== null) {
    return { error: `「${input.stage.name}」的固定交叉配對不應有抽籤快照，請重新產生賽程。` };
  }

  // #168: a replacement took a removed team's seat. The saved draw keeps every
  // position and only swaps the ids, so nothing is drawn again.
  if (
    pairingRule === 'draw-v1' &&
    currentSnapshot !== null &&
    !sameQualifiedInput(currentSnapshot, qualifiers, 'draw-v1', byeRule, groupCount)
  ) {
    const rewritten = rewriteSnapshotForOverrides(
      currentSnapshot, qualifiers, byeRule, groupCount, input.overridePairs, input.teamNames,
    );
    if (rewritten !== null && 'error' in rewritten) return rewritten;
    if (rewritten !== null) currentSnapshot = rewritten;
  }

  if (
    pairingRule === 'draw-v1' &&
    currentSnapshot !== null &&
    sameQualifiedInput(currentSnapshot, qualifiers, 'draw-v1', byeRule, groupCount)
  ) {
    const seedRows = [...currentSnapshot.seeds].sort((left, right) => left.seed - right.seed);
    const formalById = new Map(qualifiers.map((candidate) => [candidate.teamId, candidate]));
    const ids = seedRows.map((row) => row.teamId);
    const fillerById = new Map(currentSnapshot.fillers.map((filler) => [filler.teamId, filler]));
    const expectedBracketSize = 2 ** Math.ceil(Math.log2(advanceCount));
    const expectedFillerCount = byeRule === 'fill-best-next'
      ? expectedBracketSize - advanceCount
      : 0;
    const expectedByeCount = byeRule === 'draw' || byeRule === undefined
      ? expectedBracketSize - advanceCount
      : 0;
    const fillerGroups = currentSnapshot.fillers.map((filler) => filler.group);
    const validSnapshot = seedRows.length === advanceCount + currentSnapshot.fillers.length &&
      currentSnapshot.method === (byeRule === 'fill-best-next' ? 'fill-best-next' : 'draw-v1') &&
      seedRows.every((row, index) => row.seed === index + 1) &&
      new Set(ids).size === ids.length &&
      qualifiers.every((candidate) => ids.includes(candidate.teamId)) &&
      currentSnapshot.fillers.length === expectedFillerCount &&
      new Set(currentSnapshot.fillers.map((filler) => filler.teamId)).size === currentSnapshot.fillers.length &&
      new Set(fillerGroups).size === fillerGroups.length &&
      currentSnapshot.fillers.every((filler, index) =>
        filler.order === index + 1 &&
        filler.rank === Math.floor(advanceCount / groupCount) + 1 &&
        filler.group >= 1 && filler.group <= groupCount,
      ) &&
      currentSnapshot.fillers.every((candidate) => !formalById.has(candidate.teamId)) &&
      currentSnapshot.inputTeamIds.length === ids.length &&
      JSON.stringify([...currentSnapshot.inputTeamIds].sort()) === JSON.stringify([...ids].sort()) &&
      new Set(currentSnapshot.byeTeamIds).size === currentSnapshot.byeTeamIds.length &&
      currentSnapshot.byeTeamIds.length === expectedByeCount &&
      currentSnapshot.byeTeamIds.every((teamId) => formalById.get(teamId)?.rank === 1) &&
      (byeRule !== 'fill-best-next' || currentSnapshot.byeTeamIds.length === 0) &&
      seedRows.every((row) => {
        const formal = formalById.get(row.teamId);
        const filler = fillerById.get(row.teamId);
        return formal !== undefined
          ? row.source === 'qualified' && row.group === formal.group && row.rank === formal.rank
          : filler !== undefined && row.source === 'fill' &&
            row.group === filler.group && row.rank === filler.rank;
      }) &&
      currentSnapshot.fillers.every((candidate) => {
        const entry = seedRows.find((row) => row.teamId === candidate.teamId);
        return entry?.source === 'fill' && entry.group === candidate.group &&
          entry.rank === candidate.rank &&
          entry.seed === advanceCount + candidate.order;
      });
    if (!validSnapshot) return { error: `「${input.stage.name}」的晉級抽籤快照資料不完整，請重新產生賽程。` };

    const candidates = seedRows.map((row) => formalById.get(row.teamId) ?? {
      teamId: row.teamId,
      group: row.group,
      rank: row.rank,
    });
    if (candidates.some((candidate, index) =>
      candidate.group !== seedRows[index]?.group || candidate.rank !== seedRows[index]?.rank,
    )) return { error: `「${input.stage.name}」的晉級抽籤快照名次與名單不一致，請重新產生賽程。` };

    return {
      seedingOrder: seedRows.map((row) => row.teamId),
      candidates,
      byeTeamIds: [...currentSnapshot.byeTeamIds],
      metadata: null,
      reusedSnapshot: currentSnapshot,
    };
  }

  if (currentSnapshot !== null && input.matches.some((match) =>
    match.stageId === input.stage.id &&
    (match.status !== 'pending' || match.scoreA !== null || match.scoreB !== null),
  )) {
    return { error: `「${input.stage.name}」已有進行中或已完成的比賽，不能更換晉級抽籤快照。` };
  }

  const formalIds = new Set(qualifiers.map((candidate) => candidate.teamId));
  let fillers: Array<{ teamId: string; group: number; rank: number; order: number }> = [];
  let candidates: AdvancementCandidate[] = [...qualifiers];

  if (pairingRule === 'crossover-v1') {
    if (byeRule !== undefined || !isPowerOfTwo(advanceCount)) {
      return { error: '固定交叉只適用於晉級總數為 2 的次方的階段；其他隊數請選擇抽籤配對。' };
    }
    if (advanceCount % groupCount !== 0) {
      return { error: '固定交叉需要各組晉級相同隊數，請調整各組晉級名額或改用抽籤配對。' };
    }
    // #330: a crossover seat is 「組別:名次」 too; say which tie is still open.
    const crossoverTie = drawSeatTieReason(qualifiers);
    if (crossoverTie !== null) return { error: crossoverTie };
    const slots = crossoverSlots(groupCount, advanceCount / groupCount);
    const candidateByPlace = new Map(qualifiers.map((candidate) => [
      `${candidate.group}:${candidate.rank}`,
      candidate.teamId,
    ]));
    const slotTeamIds = slots.flatMap(({ a, b }) => [
      candidateByPlace.get(`${a.group}:${a.rank}`),
      candidateByPlace.get(`${b.group}:${b.rank}`),
    ]);
    if (slotTeamIds.some((teamId) => teamId === undefined) || new Set(slotTeamIds).size !== advanceCount) {
      return { error: '來源階段的組別名次資料不完整，無法套用固定交叉。' };
    }
    const bracketOrder = seedOrder(advanceCount);
    const bySeed = Array<string>(advanceCount);
    slotTeamIds.forEach((teamId, slotIndex) => {
      bySeed[bracketOrder[slotIndex]! - 1] = teamId!;
    });
    return {
      seedingOrder: bySeed,
      candidates,
      byeTeamIds: [],
      metadata: null,
      reusedSnapshot: null,
    };
  }

  if (byeRule === 'fill-best-next') {
    const fillCount = bracketSize - advanceCount;
    if (fillCount > groupCount) return { error: '補位數量超過分組數，請調整每組晉級數。' };
    if (input.sourceStandings === undefined) {
      return { error: '缺少來源階段完整名次，無法選出最佳下一名補位。' };
    }
    if (input.rng === undefined) return { error: '最佳下一名需要伺服器亂數，請重新送出晉級。' };
    try {
      fillers = calculateAdvancementFillers(input.sourceStandings, qualifiers, groupCount,
        input.rng, input.sourceCompare, input.removedTeamIds);
    } catch {
      return { error: '來源階段無法提供足夠的下一名隊伍，請檢查名次範圍與賽程。' };
    }
    if (fillers.some((candidate) => formalIds.has(candidate.teamId))) {
      return { error: '最佳下一名補位與正式晉級名單重複，請重新整理名次後再試。' };
    }
    candidates = [...qualifiers, ...fillers];
  }

  // #296: a draw seat is 「組別:名次」, one team each. A tie still unresolved
  // after every tiebreaker would give two qualifiers the same seat.
  const seatTie = drawSeatTieReason(qualifiers);
  if (seatTie !== null) return { error: seatTie };

  if (input.rng === undefined) return { error: '晉級抽籤需要伺服器亂數，請重新送出晉級。' };
  const rngQualifiers = candidates.map(({ teamId, group, rank, ranking }) => ({
    teamId,
    group,
    rank,
    ...(ranking === undefined ? {} : { ranking }),
  }));
  let drawn: ReturnType<typeof drawAdvancement>;
  try {
    drawn = drawAdvancement(
      rngQualifiers,
      {
        groupCount,
        ...(fillers.length === 0 ? {} : { lowestSeedTeamIds: fillers.map((candidate) => candidate.teamId) }),
      },
      input.rng,
    );
  } catch {
    return { error: '無法依分組限制排定晉級籤位，請檢查設定與名次資料。' };
  }

  return {
    seedingOrder: drawn.order.map((candidate) => candidate.teamId),
    candidates,
    byeTeamIds: drawn.byeTeamIds,
    metadata: {
      version: 1,
      kind: 'advancement',
      method: byeRule === 'fill-best-next' ? 'fill-best-next' : 'draw-v1',
      pairingRule,
      byeRule: byeRule ?? null,
      sourceGroupCount: groupCount,
      qualified: canonicalQualifiers(qualifiers),
      fillers,
      byeTeamIds: drawn.byeTeamIds,
    },
    reusedSnapshot: null,
  };
}

/** Seed order among qualifiers: rank, then the source's cross-group rule (or legacy stats). */
function pairingComparator(compare?: CandidateCompare) {
  if (compare === undefined) return comparePairingCandidates;
  return (left: AdvancementCandidate, right: AdvancementCandidate): number =>
    left.rank - right.rank ||
    compare(left, right) ||
    (left.group ?? 0) - (right.group ?? 0) ||
    (left.teamId < right.teamId ? -1 : left.teamId > right.teamId ? 1 : 0);
}

function comparePairingCandidates(left: AdvancementCandidate, right: AdvancementCandidate): number {
  const leftRanking = left.ranking;
  const rightRanking = right.ranking;
  return (
    left.rank - right.rank ||
    (rightRanking?.won ?? 0) - (leftRanking?.won ?? 0) ||
    (rightRanking?.pointsDiff ?? 0) - (leftRanking?.pointsDiff ?? 0) ||
    (rightRanking?.pointsFor ?? 0) - (leftRanking?.pointsFor ?? 0) ||
    (left.group ?? 0) - (right.group ?? 0) ||
    (left.teamId < right.teamId ? -1 : left.teamId > right.teamId ? 1 : 0)
  );
}

function isGroupedPairingTarget(stage: StageRecord): boolean {
  return (
    stage.format === 'single_elim' ||
    stage.format === 'double_elim' ||
    stage.format === 'group_double_elim' ||
    stage.format === 'swiss' ||
    (stage.format === 'round_robin' && (stage.config.groupCount ?? 1) >= 2)
  );
}

function pairingCandidates(input: NextStageInput): AdvancementCandidate[] | null {
  if (
    input.stage.config.pairingRule !== 'avoid-v1' ||
    (input.sourceGroupCount ?? 1) < 2 ||
    !isGroupedPairingTarget(input.stage) ||
    input.qualifiers === undefined ||
    input.qualifiers.length !== input.order.length
  ) {
    return null;
  }

  const byId = new Map(input.qualifiers.map((candidate) => [candidate.teamId, candidate]));
  if (
    byId.size !== input.order.length ||
    input.order.some((teamId) => !byId.has(teamId)) ||
    input.qualifiers.some((candidate) => candidate.group === null)
  ) {
    return null;
  }

  return input.order.map((teamId) => byId.get(teamId)!).sort(pairingComparator(input.sourceCompare));
}

/**
 * A later group double-elimination stage receives its draw from qualifiers,
 * whether or not the source stage had groups. Keep the source rank and
 * tiebreaks when available; legacy callers without candidate metadata already
 * provide `order` in finishing order.
 */
function groupDoubleEliminationCandidates(
  input: NextStageInput,
  useAvoidV1: boolean,
): AdvancementCandidate[] {
  const byId = new Map((input.qualifiers ?? []).map((candidate) => [candidate.teamId, candidate]));
  const hasExactCandidates =
    input.qualifiers !== undefined &&
    input.qualifiers.length === input.order.length &&
    byId.size === input.order.length &&
    input.order.every((teamId) => byId.has(teamId));

  if (!hasExactCandidates) {
    return input.order.map((teamId, index) => ({ teamId, group: null, rank: index + 1 }));
  }

  const candidates = input.order.map((teamId) => byId.get(teamId)!);
  return useAvoidV1 ? candidates.sort(pairingComparator(input.sourceCompare)) : candidates;
}

/** Build the deterministic group/seed map used only while filling a later GDE stage. */
function groupDoubleEliminationDraw(
  candidates: readonly AdvancementCandidate[],
  groupCount: number,
  useAvoidV1: boolean,
  sourceCompare?: CandidateCompare,
): { orderedCandidates: AdvancementCandidate[]; snapshot: GroupDoubleElimDrawSnapshot } {
  const orderedCandidates = [...candidates];
  const legacySnake = useAvoidV1
    ? null
    : snakeGroupNumbers(orderedCandidates.length, groupCount);
  const targetGroupOf = useAvoidV1
    ? distributeQualifiersToGroups(orderedCandidates, groupCount)
    : new Map(
        orderedCandidates.map((candidate, index) => [
          candidate.teamId,
          legacySnake?.[index] ?? 1,
        ]),
      );
  const groups = Array.from({ length: groupCount }, (_unused, index) => {
    const members = orderedCandidates.filter(
      (candidate) => targetGroupOf.get(candidate.teamId) === index + 1,
    );
    return useAvoidV1 ? members.sort(pairingComparator(sourceCompare)) : members;
  });
  const groupTeamIds = groups.map((group) => group.map((candidate) => candidate.teamId));

  return {
    // Flattening group 1, group 2, ... makes seed_in_stage unique across the
    // whole stage. Within each group, ascending seeds are exactly this
    // bracketOrder, matching the existing grouped-entry convention.
    orderedCandidates: groups.flat(),
    snapshot: {
      version: 1,
      kind: 'group_double_elim',
      // Engine input only: this deterministic advancement result is never
      // persisted as a stage_draws snapshot.
      method: 'seed',
      sameUnit: 'allow',
      groupCount,
      inputTeamIds: orderedCandidates.map((candidate) => candidate.teamId).sort(),
      groups: groupTeamIds,
      bracketOrders: groupTeamIds.map((group) => [...group]),
    },
  };
}

function firstRoundSeedPairs(entrantCount: number): [number, number][] {
  let size = 1;
  while (size < entrantCount) size *= 2;
  const positions = seedOrder(size);
  const pairs: [number, number][] = [];
  for (let index = 0; index < positions.length; index += 2) {
    const a = positions[index];
    const b = positions[index + 1];
    if (a !== undefined && b !== undefined && a <= entrantCount && b <= entrantCount) {
      pairs.push([a - 1, b - 1]);
    }
  }
  return pairs;
}

/** Reorders within finishing ranks to minimize first-round group conflicts. */
function minimizeEliminationGroupConflicts(
  candidates: AdvancementCandidate[],
): AdvancementCandidate[] {
  const ordered = [...candidates];
  const preferredIndex = new Map(candidates.map((candidate, index) => [candidate.teamId, index]));
  const pairs = firstRoundSeedPairs(ordered.length);
  const pairAtPosition = new Map<number, number>();
  pairs.forEach(([a, b], index) => {
    pairAtPosition.set(a, index);
    pairAtPosition.set(b, index);
  });
  const conflictsAt = (pair: [number, number], swap?: [number, number]): number => {
    const candidateAt = (position: number): AdvancementCandidate => {
      if (swap?.[0] === position) return ordered[swap[1]];
      if (swap?.[1] === position) return ordered[swap[0]];
      return ordered[position];
    };
    const left = candidateAt(pair[0]);
    const right = candidateAt(pair[1]);
    return left.group !== null && left.group === right.group ? 1 : 0;
  };

  let conflictCount = pairs.reduce((count, pair) => count + conflictsAt(pair), 0);
  while (true) {
    let best: [number, number] | null = null;
    let bestConflicts = conflictCount;
    let bestRank = Number.NEGATIVE_INFINITY;
    let bestDisplacement = Number.POSITIVE_INFINITY;
    for (let left = 0; left < ordered.length; left += 1) {
      for (let right = left + 1; right < ordered.length; right += 1) {
        if (
          ordered[left].rank !== ordered[right].rank ||
          ordered[left].group === ordered[right].group
        ) {
          continue;
        }
        const affected = new Set([pairAtPosition.get(left), pairAtPosition.get(right)]);
        let before = 0;
        let after = 0;
        for (const pairIndex of affected) {
          if (pairIndex === undefined) continue;
          const pair = pairs[pairIndex];
          if (pair === undefined) continue;
          before += conflictsAt(pair);
          after += conflictsAt(pair, [left, right]);
        }
        const nextCount = conflictCount - before + after;
        const leftPreferred = preferredIndex.get(ordered[left].teamId) ?? left;
        const rightPreferred = preferredIndex.get(ordered[right].teamId) ?? right;
        const displacement =
          Math.abs(left - rightPreferred) + Math.abs(right - leftPreferred);
        const swapRank = ordered[left].rank;
        if (
          nextCount < bestConflicts ||
          (nextCount === bestConflicts && nextCount < conflictCount &&
            (swapRank > bestRank ||
              (swapRank === bestRank &&
                (displacement < bestDisplacement ||
                  (displacement === bestDisplacement &&
                    (best === null || left < best[0] || (left === best[0] && right < best[1])))))))
        ) {
          bestConflicts = nextCount;
          bestRank = swapRank;
          bestDisplacement = displacement;
          best = [left, right];
        }
      }
    }
    if (best === null || bestConflicts >= conflictCount) break;
    [ordered[best[0]], ordered[best[1]]] = [ordered[best[1]], ordered[best[0]]];
    conflictCount = bestConflicts;
  }
  return ordered;
}

function snakeGroupNumbers(count: number, groupCount: number): number[] {
  return Array.from({ length: count }, (_unused, index) => {
    const row = Math.floor(index / groupCount);
    const position = index % groupCount;
    return (row % 2 === 0 ? position : groupCount - 1 - position) + 1;
  });
}

function pairCount(count: number): number {
  return (count * (count - 1)) / 2;
}

// Repeated matching bounds are costly at 200 teams; 1,000 visits cap that work while <=12-team cases finish exactly.
const MAX_PAIRING_SEARCH_NODES = 1_000;

/** Minimum pair count after distributing `additions` over these target groups. */
function minimumPairCountAfterAdding(loads: Int32Array, additions: number): number {
  const sorted = [...loads].sort((left, right) => left - right);
  let total = sorted.reduce((sum, count) => sum + pairCount(count), 0);
  let remaining = additions;
  let active = 1;

  while (remaining > 0 && active < sorted.length) {
    const level = sorted[active - 1] ?? 0;
    const next = sorted[active] ?? level;
    const amountToNext = (next - level) * active;
    if (remaining < amountToNext) {
      const fullLevels = Math.floor(remaining / active);
      const extraGroups = remaining % active;
      total += active * (pairCount(level + fullLevels) - pairCount(level));
      total += extraGroups * (level + fullLevels);
      return total;
    }

    total += active * (pairCount(next) - pairCount(level));
    remaining -= amountToNext;
    active += 1;
  }

  if (remaining > 0) {
    const level = sorted[active - 1] ?? 0;
    const fullLevels = Math.floor(remaining / active);
    const extraGroups = remaining % active;
    total += active * (pairCount(level + fullLevels) - pairCount(level));
    total += extraGroups * (level + fullLevels);
  }

  return total;
}

/** Maximum assignment count with source-target capacity one and target quotas. */
function maximumRankAssignmentFlow(
  sources: readonly { count: number; loads?: Int32Array }[],
  targetQuotas: Int32Array,
  groupCount: number,
): number {
  type FlowEdge = { to: number; reverse: number; capacity: number };
  const sourceNode = 0;
  const firstSourceNode = 1;
  const firstTargetNode = firstSourceNode + sources.length;
  const sinkNode = firstTargetNode + groupCount;
  const graph: FlowEdge[][] = Array.from({ length: sinkNode + 1 }, () => []);
  const addEdge = (from: number, to: number, capacity: number): void => {
    const forward: FlowEdge = { to, reverse: graph[to]?.length ?? 0, capacity };
    const backward: FlowEdge = { to: from, reverse: graph[from]?.length ?? 0, capacity: 0 };
    graph[from]?.push(forward);
    graph[to]?.push(backward);
  };

  sources.forEach((source, sourceIndex) => {
    const node = firstSourceNode + sourceIndex;
    addEdge(sourceNode, node, source.count);
    for (let target = 0; target < groupCount; target += 1) {
      if ((source.loads?.[target] ?? 0) === 0) addEdge(node, firstTargetNode + target, 1);
    }
  });
  for (let target = 0; target < groupCount; target += 1) {
    addEdge(firstTargetNode + target, sinkNode, targetQuotas[target] ?? 0);
  }

  let flow = 0;
  while (true) {
    const levels = new Int32Array(graph.length).fill(-1);
    const queue = [sourceNode];
    levels[sourceNode] = 0;
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const node = queue[cursor] ?? sinkNode;
      for (const edge of graph[node] ?? []) {
        if (edge.capacity > 0 && levels[edge.to] === -1) {
          levels[edge.to] = (levels[node] ?? 0) + 1;
          queue.push(edge.to);
        }
      }
    }
    if (levels[sinkNode] === -1) break;

    const nextEdge = new Int32Array(graph.length);
    const send = (node: number, available: number): number => {
      if (node === sinkNode) return available;
      const edges = graph[node] ?? [];
      for (let edgeIndex = nextEdge[node] ?? 0; edgeIndex < edges.length; edgeIndex += 1) {
        nextEdge[node] = edgeIndex;
        const edge = edges[edgeIndex];
        if (
          edge === undefined ||
          edge.capacity === 0 ||
          levels[edge.to] !== (levels[node] ?? 0) + 1
        ) {
          continue;
        }
        const sent = send(edge.to, Math.min(available, edge.capacity));
        if (sent === 0) continue;
        edge.capacity -= sent;
        const reverse = graph[edge.to]?.[edge.reverse];
        if (reverse !== undefined) reverse.capacity += sent;
        return sent;
      }
      nextEdge[node] = edges.length;
      return 0;
    };

    let sent = send(sourceNode, Number.MAX_SAFE_INTEGER);
    while (sent > 0) {
      flow += sent;
      sent = send(sourceNode, Number.MAX_SAFE_INTEGER);
    }
  }

  return flow;
}

/** Assigns qualifiers within the per-rank capacities emitted by the legacy snake allocator. */
function distributeQualifiersToGroups(
  candidates: readonly AdvancementCandidate[],
  groupCount: number,
): ReadonlyMap<string, number> {
  const snake = snakeGroupNumbers(candidates.length, groupCount);
  const quotasByRank = new Map<number, Int32Array>();
  const loadsBySource = new Map<number, Int32Array>();
  const remainingBySource = new Map<number, number>();
  const candidatesBySource = new Map<number, number[]>();
  const candidatesByRank = new Map<number, number[]>();
  const remainingTotal = new Map<number, number>();
  const legacyMembers = new Map<number, AdvancementCandidate[]>();
  const legacyAssignment = new Int16Array(candidates.length);

  for (const groupNo of snake) {
    remainingTotal.set(groupNo, (remainingTotal.get(groupNo) ?? 0) + 1);
    if (!legacyMembers.has(groupNo)) legacyMembers.set(groupNo, []);
  }

  candidates.forEach((candidate, index) => {
    const preferred = snake[index] ?? 1;
    const destinations = [...remainingTotal]
      .filter(([, capacity]) => capacity > 0)
      .map(([groupNo]) => groupNo)
      .sort((left, right) => {
        const leftMembers = legacyMembers.get(left) ?? [];
        const rightMembers = legacyMembers.get(right) ?? [];
        const leftRepeats = candidate.group === null
          ? 0
          : leftMembers.filter((member) => member.group === candidate.group).length;
        const rightRepeats = candidate.group === null
          ? 0
          : rightMembers.filter((member) => member.group === candidate.group).length;
        return (
          leftRepeats - rightRepeats ||
          Math.abs(left - preferred) - Math.abs(right - preferred) ||
          leftMembers.length - rightMembers.length ||
          left - right
        );
      });
    const destination = destinations[0];
    if (destination === undefined) return;

    legacyAssignment[index] = destination - 1;
    legacyMembers.get(destination)?.push(candidate);
    remainingTotal.set(destination, (remainingTotal.get(destination) ?? 0) - 1);

    const quotas = quotasByRank.get(candidate.rank) ?? new Int32Array(groupCount);
    quotas[destination - 1] = (quotas[destination - 1] ?? 0) + 1;
    quotasByRank.set(candidate.rank, quotas);
    const rankCandidates = candidatesByRank.get(candidate.rank) ?? [];
    rankCandidates.push(index);
    candidatesByRank.set(candidate.rank, rankCandidates);

    if (candidate.group !== null) {
      if (!loadsBySource.has(candidate.group)) {
        loadsBySource.set(candidate.group, new Int32Array(groupCount));
      }
      remainingBySource.set(candidate.group, (remainingBySource.get(candidate.group) ?? 0) + 1);
      const sourceCandidates = candidatesBySource.get(candidate.group) ?? [];
      sourceCandidates.push(index);
      candidatesBySource.set(candidate.group, sourceCandidates);
    }
  });

  const compareDestination = (candidateIndex: number, left: number, right: number): number => {
    const preferred = (snake[candidateIndex] ?? 1) - 1;
    return Math.abs(left - preferred) - Math.abs(right - preferred) || left - right;
  };

  // A complete zero-conflict pass is globally optimal and lexicographically first:
  // each candidate takes its earliest still-available target in comparator order.
  const zeroRemaining = new Map(
    [...quotasByRank].map(([rank, quotas]) => [rank, quotas.slice()]),
  );
  const zeroLoads = new Map<number, Int32Array>();
  const zeroAssignment = new Int16Array(candidates.length);
  let hasZeroAssignment = true;
  const canCompleteZeroRank = (rank: number, firstPosition: number): boolean => {
    const candidateIndexes = candidatesByRank.get(rank) ?? [];
    const rankRemaining = zeroRemaining.get(rank);
    if (rankRemaining === undefined) return false;
    const sources = new Map<number | string, { count: number; loads?: Int32Array }>();
    let demand = 0;
    for (let position = firstPosition; position < candidateIndexes.length; position += 1) {
      const candidate = candidates[candidateIndexes[position] ?? -1];
      if (candidate === undefined) return false;
      const key: number | string = candidate.group ?? `null:${candidate.teamId}`;
      const source = sources.get(key) ?? {
        count: 0,
        ...(candidate.group === null ? {} : { loads: zeroLoads.get(candidate.group) }),
      };
      source.count += 1;
      sources.set(key, source);
      demand += 1;
    }
    if (rankRemaining.reduce((sum, capacity) => sum + capacity, 0) !== demand) return false;
    return maximumRankAssignmentFlow([...sources.values()], rankRemaining, groupCount) === demand;
  };

  for (const [rank, candidateIndexes] of candidatesByRank) {
    const rankRemaining = zeroRemaining.get(rank);
    if (rankRemaining === undefined) {
      hasZeroAssignment = false;
      break;
    }
    for (let position = 0; position < candidateIndexes.length; position += 1) {
      const candidateIndex = candidateIndexes[position];
      const candidate = candidates[candidateIndex ?? -1];
      if (candidate === undefined) {
        hasZeroAssignment = false;
        break;
      }
      const sourceLoads = candidate.group === null
        ? undefined
        : (zeroLoads.get(candidate.group) ?? new Int32Array(groupCount));
      const destinations = Array.from({ length: groupCount }, (_unused, destination) => destination)
        .filter((destination) =>
          (rankRemaining[destination] ?? 0) > 0 && (sourceLoads?.[destination] ?? 0) === 0,
        )
        .sort((left, right) => compareDestination(candidateIndex ?? 0, left, right));
      let chosen = false;
      for (const destination of destinations) {
        rankRemaining[destination] = (rankRemaining[destination] ?? 0) - 1;
        if (sourceLoads !== undefined && candidate.group !== null) {
          sourceLoads[destination] = 1;
          zeroLoads.set(candidate.group, sourceLoads);
        }
        if (canCompleteZeroRank(rank, position + 1)) {
          zeroAssignment[candidateIndex ?? 0] = destination;
          chosen = true;
          break;
        }
        if (sourceLoads !== undefined && candidate.group !== null) {
          sourceLoads[destination] = 0;
        }
        rankRemaining[destination] = (rankRemaining[destination] ?? 0) + 1;
      }
      if (!chosen) {
        hasZeroAssignment = false;
        break;
      }
    }
    if (!hasZeroAssignment) break;
  }
  if (hasZeroAssignment) {
    return new Map(
      candidates.map((candidate, index) => [candidate.teamId, (zeroAssignment[index] ?? 0) + 1]),
    );
  }

  const compareAssignments = (left: Int16Array, right: Int16Array): number => {
    for (let index = 0; index < candidates.length; index += 1) {
      const order = compareDestination(index, left[index] ?? 0, right[index] ?? 0);
      if (order !== 0) return order;
    }
    return 0;
  };

  const conflictCount = (assignment: Int16Array): number => {
    const counts = new Map<number, Int32Array>();
    let conflicts = 0;
    candidates.forEach((candidate, index) => {
      if (candidate.group === null) return;
      const groupCounts = counts.get(candidate.group) ?? new Int32Array(groupCount);
      const destination = assignment[index] ?? 0;
      conflicts += groupCounts[destination] ?? 0;
      groupCounts[destination] = (groupCounts[destination] ?? 0) + 1;
      counts.set(candidate.group, groupCounts);
    });
    return conflicts;
  };

  const remainingByRank = new Map(
    [...quotasByRank].map(([rank, quotas]) => [rank, quotas.slice()]),
  );
  const assignment = new Int16Array(candidates.length);
  const isAssigned = new Uint8Array(candidates.length);
  const bestAssignment = legacyAssignment.slice();
  let bestConflicts = conflictCount(bestAssignment);
  const localLoads = new Map<number, Int32Array>();
  candidates.forEach((candidate, index) => {
    if (candidate.group === null) return;
    const loads = localLoads.get(candidate.group) ?? new Int32Array(groupCount);
    loads[bestAssignment[index] ?? 0] = (loads[bestAssignment[index] ?? 0] ?? 0) + 1;
    localLoads.set(candidate.group, loads);
  });

  // First-improvement swaps keep each rank's legacy quotas and strictly decrease conflicts.
  while (true) {
    let improved = false;
    for (let left = 0; left < candidates.length && !improved; left += 1) {
      const leftCandidate = candidates[left];
      if (leftCandidate === undefined) continue;
      const leftTarget = bestAssignment[left] ?? 0;
      for (let right = left + 1; right < candidates.length; right += 1) {
        const rightCandidate = candidates[right];
        if (
          rightCandidate === undefined ||
          leftCandidate.rank !== rightCandidate.rank
        ) continue;
        const rightTarget = bestAssignment[right] ?? 0;
        if (leftTarget === rightTarget) continue;

        let delta = 0;
        if (leftCandidate.group !== null && leftCandidate.group !== rightCandidate.group) {
          const loads = localLoads.get(leftCandidate.group);
          delta += (loads?.[rightTarget] ?? 0) - (loads?.[leftTarget] ?? 0) + 1;
        }
        if (rightCandidate.group !== null && rightCandidate.group !== leftCandidate.group) {
          const loads = localLoads.get(rightCandidate.group);
          delta += (loads?.[leftTarget] ?? 0) - (loads?.[rightTarget] ?? 0) + 1;
        }
        if (delta >= 0) continue;

        [bestAssignment[left], bestAssignment[right]] = [rightTarget, leftTarget];
        if (leftCandidate.group !== null && leftCandidate.group !== rightCandidate.group) {
          const loads = localLoads.get(leftCandidate.group);
          if (loads !== undefined) {
            loads[leftTarget] = (loads[leftTarget] ?? 0) - 1;
            loads[rightTarget] = (loads[rightTarget] ?? 0) + 1;
          }
        }
        if (rightCandidate.group !== null && rightCandidate.group !== leftCandidate.group) {
          const loads = localLoads.get(rightCandidate.group);
          if (loads !== undefined) {
            loads[rightTarget] = (loads[rightTarget] ?? 0) - 1;
            loads[leftTarget] = (loads[leftTarget] ?? 0) + 1;
          }
        }
        bestConflicts += delta;
        improved = true;
        break;
      }
    }
    if (!improved) break;
  }

  const sourcePairBound = (sourceGroup: number): number => {
    const loads = loadsBySource.get(sourceGroup) ?? new Int32Array(groupCount);
    const remaining = remainingBySource.get(sourceGroup) ?? 0;
    const waterFillBound = minimumPairCountAfterAdding(loads, remaining);
    const targetOwner = new Int32Array(groupCount).fill(-1);
    let matched = 0;

    const augment = (candidateIndex: number, visitedTargets: Uint8Array): boolean => {
      const candidate = candidates[candidateIndex];
      if (candidate === undefined) return false;
      const rankRemaining = remainingByRank.get(candidate.rank);
      if (rankRemaining === undefined) return false;

      for (let target = 0; target < groupCount; target += 1) {
        if (
          (loads[target] ?? 0) > 0 ||
          (rankRemaining[target] ?? 0) === 0 ||
          visitedTargets[target] === 1
        ) {
          continue;
        }
        visitedTargets[target] = 1;
        const previousOwner = targetOwner[target] ?? -1;
        if (previousOwner === -1 || augment(previousOwner, visitedTargets)) {
          targetOwner[target] = candidateIndex;
          return true;
        }
      }
      return false;
    };

    for (const candidateIndex of candidatesBySource.get(sourceGroup) ?? []) {
      if (isAssigned[candidateIndex] === 1) continue;
      if (augment(candidateIndex, new Uint8Array(groupCount))) matched += 1;
    }

    const existingPairs = [...loads].reduce((sum, count) => sum + pairCount(count), 0);
    return Math.max(waterFillBound, existingPairs + remaining - matched);
  };

  const remainingRankConflictDeficit = (): number => {
    let deficit = 0;

    for (const [rank, candidateIndexes] of candidatesByRank) {
      const rankRemaining = remainingByRank.get(rank);
      if (rankRemaining === undefined) continue;
      const demand = rankRemaining.reduce((sum, capacity) => sum + capacity, 0);
      if (demand === 0) continue;

      const sourceCounts = new Map<number | string, { count: number; loads?: Int32Array }>();
      for (const candidateIndex of candidateIndexes) {
        if (isAssigned[candidateIndex] === 1) continue;
        const candidate = candidates[candidateIndex];
        if (candidate === undefined) continue;
        const key: number | string = candidate.group ?? `null:${candidate.teamId}`;
        const current = sourceCounts.get(key) ?? {
          count: 0,
          ...(candidate.group === null ? {} : { loads: loadsBySource.get(candidate.group) }),
        };
        current.count += 1;
        sourceCounts.set(key, current);
      }

      const assignable = maximumRankAssignmentFlow([...sourceCounts.values()], rankRemaining, groupCount);
      deficit += demand - assignable;
    }

    return deficit;
  };

  const sourceBounds = new Map<number, number>();
  let initialBound = 0;
  for (const sourceGroup of loadsBySource.keys()) {
    const bound = sourcePairBound(sourceGroup);
    sourceBounds.set(sourceGroup, bound);
    initialBound += bound;
  }

  const prefixCanImproveTieBreak = (): boolean => {
    for (let index = 0; index < candidates.length; index += 1) {
      if (isAssigned[index] !== 1) return true;
      const order = compareDestination(index, assignment[index] ?? 0, bestAssignment[index] ?? 0);
      if (order !== 0) return order < 0;
    }
    return true;
  };

  let visitedNodes = 0;
  const search = (index: number, conflicts: number, bound: number): void => {
    // Count pruned and complete states too, so the cap bounds all DFS evaluations.
    if (visitedNodes >= MAX_PAIRING_SEARCH_NODES) return;
    visitedNodes += 1;
    const layeredBound = conflicts + remainingRankConflictDeficit();
    bound = Math.max(bound, layeredBound);
    if (
      bound > bestConflicts ||
      (bound === bestConflicts && !prefixCanImproveTieBreak())
    ) {
      return;
    }
    if (index === candidates.length) {
      if (
        conflicts < bestConflicts ||
        (conflicts === bestConflicts && compareAssignments(assignment, bestAssignment) < 0)
      ) {
        bestConflicts = conflicts;
        bestAssignment.set(assignment);
      }
      return;
    }

    let selectedIndex = -1;
    let selectedZeroOptions = Number.POSITIVE_INFINITY;
    let selectedOptions = Number.POSITIVE_INFINITY;
    for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex += 1) {
      if (isAssigned[candidateIndex] === 1) continue;
      const nextCandidate = candidates[candidateIndex];
      if (nextCandidate === undefined) continue;
      const nextRemaining = remainingByRank.get(nextCandidate.rank);
      if (nextRemaining === undefined) continue;
      const nextLoads = nextCandidate.group === null
        ? undefined
        : loadsBySource.get(nextCandidate.group);
      let zeroOptions = 0;
      let options = 0;
      for (let destination = 0; destination < groupCount; destination += 1) {
        if ((nextRemaining[destination] ?? 0) === 0) continue;
        options += 1;
        if ((nextLoads?.[destination] ?? 0) === 0) zeroOptions += 1;
      }
      if (
        zeroOptions < selectedZeroOptions ||
        (zeroOptions === selectedZeroOptions && options < selectedOptions) ||
        (zeroOptions === selectedZeroOptions && options === selectedOptions &&
          (selectedIndex < 0 || candidateIndex < selectedIndex))
      ) {
        selectedIndex = candidateIndex;
        selectedZeroOptions = zeroOptions;
        selectedOptions = options;
      }
    }

    const candidate = candidates[selectedIndex];
    if (candidate === undefined) return;
    const rankRemaining = remainingByRank.get(candidate.rank);
    if (rankRemaining === undefined) return;
    const sourceLoads = candidate.group === null ? undefined : loadsBySource.get(candidate.group);
    const destinations = Array.from({ length: groupCount }, (_unused, destination) => destination)
      .filter((destination) => (rankRemaining[destination] ?? 0) > 0)
      .sort((left, right) =>
        (sourceLoads?.[left] ?? 0) - (sourceLoads?.[right] ?? 0) ||
        compareDestination(selectedIndex, left, right),
      );

    for (const destination of destinations) {
      const previousLoad = sourceLoads?.[destination] ?? 0;
      assignment[selectedIndex] = destination;
      isAssigned[selectedIndex] = 1;
      rankRemaining[destination] = (rankRemaining[destination] ?? 0) - 1;
      if (candidate.group !== null) {
        if (sourceLoads === undefined) continue;
        sourceLoads[destination] = previousLoad + 1;
        const oldBound = sourceBounds.get(candidate.group) ?? 0;
        const remaining = (remainingBySource.get(candidate.group) ?? 0) - 1;
        remainingBySource.set(candidate.group, remaining);
        const nextBound = sourcePairBound(candidate.group);
        sourceBounds.set(candidate.group, nextBound);
        bound += nextBound - oldBound;
      }

      search(index + 1, conflicts + previousLoad, bound);

      rankRemaining[destination] = (rankRemaining[destination] ?? 0) + 1;
      isAssigned[selectedIndex] = 0;
      if (candidate.group !== null && sourceLoads !== undefined) {
        sourceLoads[destination] = previousLoad;
        const oldBound = sourceBounds.get(candidate.group) ?? 0;
        const remaining = (remainingBySource.get(candidate.group) ?? 0) + 1;
        remainingBySource.set(
          candidate.group,
          remaining,
        );
        const restoredBound = sourcePairBound(candidate.group);
        sourceBounds.set(candidate.group, restoredBound);
        bound += restoredBound - oldBound;
      }
      if (visitedNodes >= MAX_PAIRING_SEARCH_NODES) break;
    }
  };

  search(0, 0, initialBound);

  return new Map(
    candidates.map((candidate, index) => [candidate.teamId, (bestAssignment[index] ?? 0) + 1]),
  );
}

export type NextStageResult =
  | { ok: true; value: NextStageDraw }
  | { ok: false; error: string };

/**
 * #296/#330: why a `draw-v1` or `crossover-v1` advancement cannot be seated yet — two qualifiers of one
 * group still share a place (a tie no tiebreaker or recorded play-off split),
 * so they would take the same 「組別:名次」 seat. `null` when every seat is unique.
 */
export function drawSeatTieReason(
  qualifiers: readonly Pick<AdvancementCandidate, 'group' | 'rank' | 'teamId'>[],
  labelGroup: (groupNo: number) => string = groupLabel,
): string | null {
  const seen = new Set<string>();
  const sorted = [...qualifiers].sort((left, right) =>
    (left.group ?? 0) - (right.group ?? 0) || left.rank - right.rank);
  for (const candidate of sorted) {
    if (candidate.group === null) continue;
    const seat = `${candidate.group}:${candidate.rank}`;
    if (seen.has(seat)) {
      return `${labelGroup(candidate.group)} 組第 ${candidate.rank} 名還有並列未分出，請先記錄加賽結果。`;
    }
    seen.add(seat);
  }
  return null;
}

/** Whether sending into `target` seats teams by 「組別:名次」 (`draw-v1`, #330: `crossover-v1`). */
export function drawsAdvancementSeats(source: StageRecord, target: StageRecord): boolean {
  return (target.config.pairingRule === 'draw-v1' || target.config.pairingRule === 'crossover-v1') &&
    (source.config.groupCount ?? 1) >= 2 &&
    (target.format === 'single_elim' || target.format === 'double_elim');
}

/**
 * The next stage's team columns and entry rows.
 *
 * The draw is re-run with the real qualifiers seeded 1..n, which produces the
 * same keys the placeholder draw produced — the shape depends on the size of the
 * field, and the size has not changed — so every generated match joins back to
 * the row that is already scheduled. A key that does not join means the stage
 * was regenerated with a different field in the meantime, and the safe answer is
 * to say so rather than to write half a bracket.
 */
export function planNextStageDraw(input: NextStageInput): NextStageResult {
  const stageMatches = input.matches.filter((match) => match.stageId === input.stage.id);

  if (stageMatches.length === 0) {
    return {
      ok: false,
      error: `「${input.stage.name}」還沒有產生賽程，請先到「賽制與賽程」產生一次。`,
    };
  }

  // Unequal per-group counts only ever seed by finishing order (avoid-v1).
  if (
    input.sourceGroupAdvanceCounts !== undefined &&
    new Set(input.sourceGroupAdvanceCounts).size > 1 &&
    (input.stage.config.pairingRule === 'crossover-v1' ||
      input.stage.config.pairingRule === 'draw-v1' ||
      input.stage.config.byeRule !== undefined)
  ) {
    return { ok: false, error: UNEQUAL_COUNTS_PAIRING_MESSAGE };
  }

  const qualifiers = pairingCandidates(input);
  const configuredQualifiers = newPairingCandidates(input);
  const requestsConfiguredPairing =
    (input.stage.config.pairingRule === 'crossover-v1' || input.stage.config.pairingRule === 'draw-v1') &&
    (input.sourceGroupCount ?? 1) >= 2 &&
    (input.stage.format === 'single_elim' || input.stage.format === 'double_elim');
  if (requestsConfiguredPairing && configuredQualifiers === null) {
    return { ok: false, error: '來源分組的晉級名單、組別或名次資料不完整，無法安全排定籤位。' };
  }
  const configuredPlan = configuredQualifiers === null
    ? null
    : planConfiguredEliminationDraw(input, configuredQualifiers);
  if (configuredPlan !== null && 'error' in configuredPlan) {
    return { ok: false, error: configuredPlan.error };
  }

  let seedingOrder = input.order;
  let targetGroups: ReadonlyMap<string, number> | undefined;
  let groupDoubleElimSnapshot: GroupDoubleElimDrawSnapshot | undefined;
  if (configuredPlan !== null) seedingOrder = configuredPlan.seedingOrder;
  if (input.stage.format === 'group_double_elim') {
    const useAvoidV1 = input.stage.config.pairingRule === 'avoid-v1';
    const draw = groupDoubleEliminationDraw(
      groupDoubleEliminationCandidates(input, useAvoidV1),
      input.stage.config.groupCount ?? 2,
      useAvoidV1,
      input.sourceCompare,
    );
    seedingOrder = draw.orderedCandidates.map((candidate) => candidate.teamId);
    groupDoubleElimSnapshot = draw.snapshot;
  } else if (configuredPlan === null && qualifiers !== null) {
    if (input.stage.format === 'single_elim' || input.stage.format === 'double_elim') {
      seedingOrder = minimizeEliminationGroupConflicts(qualifiers).map((candidate) => candidate.teamId);
    } else if (input.stage.format === 'round_robin') {
      targetGroups = distributeQualifiersToGroups(qualifiers, input.stage.config.groupCount ?? 1);
      seedingOrder = qualifiers.map((candidate) => candidate.teamId);
    } else {
      seedingOrder = qualifiers.map((candidate) => candidate.teamId);
    }
  }

  const entrants: Team[] = seedingOrder.map((teamId, index) => ({
    id: teamId,
    name: input.teamNames.get(teamId) ?? teamId,
    org: null,
    // Position in the previous stage's finishing order. This is what spreads the
    // group winners across the bracket; `teams.seed` is a different number.
    seed: index + 1,
  }));

  if (entrants.length < 2) {
    return { ok: false, error: `「${input.stage.name}」至少要有 2 隊才能排定出賽隊伍。` };
  }

  const sourceGroups = qualifiers === null
    ? undefined
    : new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.group]));
  const bracket = generateBracket(
    input.stage,
    entrants,
    sourceGroups,
    targetGroups,
    groupDoubleElimSnapshot,
  );

  let advancementSnapshot = configuredPlan?.reusedSnapshot ?? null;
  if (configuredPlan?.metadata !== null && configuredPlan?.metadata !== undefined) {
    const candidateById = new Map(configuredPlan.candidates.map((candidate) => [candidate.teamId, candidate]));
    const qualifiedIds = new Set(configuredPlan.metadata.qualified.map((candidate) => candidate.teamId));
    const fillerOrder = new Map(configuredPlan.metadata.fillers.map((candidate) => [candidate.teamId, candidate.order]));
    const seeds = seedingOrder.map((teamId, index) => {
      const candidate = candidateById.get(teamId);
      if (candidate === undefined || candidate.group === null) return null;
      return {
        seed: index + 1,
        teamId,
        group: candidate.group,
        rank: candidate.rank,
        source: qualifiedIds.has(teamId) ? 'qualified' as const : 'fill' as const,
      };
    });
    if (seeds.some((seed) => seed === null)) {
      return { ok: false, error: '晉級抽籤籤位缺少來源組別名次，請重新整理名次後再試。' };
    }
    const firstRound = bracket.matches
      .filter((match) => input.stage.format === 'single_elim'
        ? /^se:r1:m\d+$/.test(match.key)
        : /^de:wb:r1:m\d+$/.test(match.key))
      .map((match) => ({
        matchKey: match.key,
        teamAId: match.a.kind === 'team' ? match.a.teamId : null,
        teamBId: match.b.kind === 'team' ? match.b.teamId : null,
      }));
    const inputTeamIds = [...candidateById.keys()].sort();
    advancementSnapshot = {
      ...configuredPlan.metadata,
      inputTeamIds,
      seeds: seeds as AdvancementDrawSnapshot['seeds'],
      fillers: configuredPlan.metadata.fillers.map((filler) => {
        const order = fillerOrder.get(filler.teamId);
        return order === undefined ? filler : { ...filler, order };
      }),
      firstRound,
    };
  } else if (advancementSnapshot !== null) {
    const firstRound = bracket.matches
      .filter((match) => input.stage.format === 'single_elim'
        ? /^se:r1:m\d+$/.test(match.key)
        : /^de:wb:r1:m\d+$/.test(match.key))
      .map((match) => ({
        matchKey: match.key,
        teamAId: match.a.kind === 'team' ? match.a.teamId : null,
        teamBId: match.b.kind === 'team' ? match.b.teamId : null,
      }));
    if (JSON.stringify(firstRound) !== JSON.stringify(advancementSnapshot.firstRound)) {
      return { ok: false, error: `「${input.stage.name}」的晉級抽籤快照與第一輪場次不一致，請重新產生賽程。` };
    }
  }
  const byKey = new Map(stageMatches.map((match) => [match.matchKey, match]));

  const teamIdOf = (slot: Slot): string | null => (slot.kind === 'team' ? slot.teamId : null);

  const fills: SlotUpdate[] = [];
  const blocked: string[] = [];

  for (const generated of bracket.matches) {
    const match = byKey.get(generated.key);

    if (match === undefined) {
      return {
        ok: false,
        error:
          `「${input.stage.name}」目前的賽程和晉級隊伍數對不起來（找不到 ${describeMatchKey(generated.key)}）。` +
          '請先到「賽制與賽程」重新產生一次賽程，再排定出賽隊伍。',
      };
    }

    const teamAId = teamIdOf(generated.a);
    const teamBId = teamIdOf(generated.b);

    if (teamAId === match.teamAId && teamBId === match.teamBId) continue;

    if (match.scoreA !== null || match.scoreB !== null) {
      blocked.push(describeMatchKey(generated.key));
      continue;
    }

    fills.push({ matchId: match.id, matchKey: generated.key, teamAId, teamBId });
  }

  if (blocked.length > 0) {
    return {
      ok: false,
      error:
        `「${input.stage.name}」的以下比賽已經輸入比分，重新排定出賽隊伍會讓這些成績失去對應的對戰——` +
        `${blocked.slice(0, 8).join('、')}${blocked.length > 8 ? `，另有 ${blocked.length - 8} 場` : ''}。` +
        '請先確認是否要保留這些成績。',
    };
  }

  return {
    ok: true,
    value: {
      fills,
      ...(advancementSnapshot === null ? {} : { advancementSnapshot }),
      entryRows: toStageEntryRows(entrants, bracket.groupAssignments, {
        tournamentId: input.tournamentId,
        // 參賽名單和它的階段在同一個組別裡，這是資料庫用
        // `(stage_id, division_id)` 的複合外鍵保證的事，所以直接取階段的組別，
        // 不另外要求呼叫端再傳一次。
        divisionId: input.stage.divisionId,
        stageId: input.stage.id,
      }),
    },
  };
}
