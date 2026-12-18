/**
 * Cross-group comparison of equal places (#19 B5, plan §2.2–§2.3, §6.2).
 *
 * `crossGroupRule = stats-v1` compares teams from different groups at the same
 * place by results: a draw-enabled round-robin source by average points first,
 * then win rate and the stage's own stats
 * (`compareAcrossGroups`), a group-double-elimination source by points ratio.
 * The same comparison awards contested places and orders seeds among equal
 * places, because "the better third" and "the better winner" are one question.
 * `manual` (or no key) keeps everything exactly as before.
 *
 * Pure.
 */

import {
  BYE_TEAM_ID,
  compareAcrossGroups,
  compareRatioAcrossGroups,
  type CrossGroupLine,
} from '@/lib/engine';

import { crossGroupRuleOf, tiebreakRuleOf } from './ranking-text';
import type { MatchRecord, StageRecord } from './types';

/** What a candidate carries for the comparison (`AdvancementCandidate.ranking`). */
export interface CandidateRanking {
  points?: number;
  won: number;
  pointsDiff: number;
  pointsFor: number;
  played?: number;
  pointsAgainst?: number;
}

export type CandidateCompare = (
  left: { ranking?: CandidateRanking },
  right: { ranking?: CandidateRanking },
) => number;

function line(ranking: CandidateRanking | undefined): CrossGroupLine {
  return {
    points: ranking?.points ?? 3 * (ranking?.won ?? 0),
    played: ranking?.played ?? 0,
    won: ranking?.won ?? 0,
    pointsFor: ranking?.pointsFor ?? 0,
    pointsAgainst: ranking?.pointsAgainst ?? (ranking ? ranking.pointsFor - ranking.pointsDiff : 0),
  };
}

/** The round-robin comparison for a rule (used where only the rule is at hand). */
export function roundRobinComparator(rule: import('@/lib/engine').TiebreakRule, allowDraws = false): CandidateCompare {
  return (left, right) => compareAcrossGroups(rule, line(left.ranking), line(right.ranking), allowDraws);
}

/**
 * The comparison a source stage asks for, or `null` for `manual` (callers
 * then keep their legacy order exactly). Negative when `left` is ahead.
 */
export function crossGroupComparator(source: Pick<StageRecord, 'format' | 'config'>): CandidateCompare | null {
  if (crossGroupRuleOf(source.config) !== 'stats-v1') return null;
  if (source.format === 'round_robin') {
    const rule = tiebreakRuleOf(source.config);
    return (left, right) => compareAcrossGroups(rule, line(left.ranking), line(right.ranking), source.config.allowDraws === true);
  }
  if (source.format === 'group_double_elim') {
    return (left, right) => compareRatioAcrossGroups(line(left.ranking), line(right.ranking));
  }
  return null;
}

/** Every team's played / won / points over a stage's finished matches (no byes). */
export function stageTeamLines(matches: readonly MatchRecord[], allowDraws = false): Map<string, CandidateRanking> {
  const lines = new Map<string, CandidateRanking & { played: number; pointsAgainst: number }>();
  const of = (teamId: string) => {
    let entry = lines.get(teamId);
    if (!entry) {
      entry = { played: 0, won: 0, points: 0, pointsFor: 0, pointsAgainst: 0, pointsDiff: 0 };
      lines.set(teamId, entry);
    }
    return entry;
  };
  for (const match of matches) {
    if (match.status !== 'done' || match.scoreA === null || match.scoreB === null) continue;
    if (match.teamAId === null || match.teamBId === null) continue;
    if (match.teamAId === BYE_TEAM_ID || match.teamBId === BYE_TEAM_ID) continue;
    const a = of(match.teamAId);
    const b = of(match.teamBId);
    a.played += 1;
    b.played += 1;
    a.pointsFor += match.scoreA;
    a.pointsAgainst += match.scoreB;
    b.pointsFor += match.scoreB;
    b.pointsAgainst += match.scoreA;
    if (match.scoreA > match.scoreB) { a.won += 1; a.points = (a.points ?? 0) + 3; }
    else if (match.scoreB > match.scoreA) { b.won += 1; b.points = (b.points ?? 0) + 3; }
    else { a.points = (a.points ?? 0) + 1; b.points = (b.points ?? 0) + 1; }
  }
  for (const entry of lines.values()) {
    entry.pointsDiff = entry.pointsFor - entry.pointsAgainst;
    if (!allowDraws) delete entry.points;
  }
  return lines;
}

/**
 * Reorder each run of consecutive candidates with the same `rank` by
 * `compare`, then group. Runs never move, so the band order is unchanged;
 * a candidate's `order` (full advancement) is renumbered to its new position.
 */
export function reorderEqualRankRuns<T extends { rank: number; group: number | null; teamId: string; order?: number; ranking?: CandidateRanking }>(
  list: readonly T[],
  compare: CandidateCompare,
): T[] {
  const out: T[] = [];
  for (let start = 0; start < list.length;) {
    let end = start + 1;
    while (end < list.length && list[end]!.rank === list[start]!.rank) end += 1;
    const run = list.slice(start, end).sort((left, right) =>
      compare(left, right)
      || (left.group ?? 0) - (right.group ?? 0)
      || (left.teamId < right.teamId ? -1 : left.teamId > right.teamId ? 1 : 0));
    out.push(...run);
    start = end;
  }
  return out.map((candidate, index) =>
    candidate.order === undefined ? candidate : { ...candidate, order: index + 1 });
}
