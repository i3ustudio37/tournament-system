import type { ManualRankingRecord } from '@/lib/stages/manual-ranking-records';
/**
 * The source stage's advancement plan and its complete finishing order, shared
 * by the advancement Server Actions and the standings page (which needs the
 * full order to offer replacements, #168). Pure derivation, no I/O.
 */

import {
  eliminationGrouping,
  planAdvancement,
  planEliminationAdvancement,
  type AdvancementCandidate,
} from '@/lib/stages/advance';
import { crossGroupComparator, stageTeamLines } from '@/lib/stages/cross-group';
import { unequalGroupAdvanceCounts } from '@/lib/stages/group-advance-counts';
import {
  placementSeedsForStageData,
  planStagePropagation,
  resolveStagePlacements,
  resolveStageRanking,
} from '@/lib/stages/propagate';
import type {
  listStageEntriesForDivision,
} from '@/lib/stages/repository';
import { buildStageStandings, countOutstanding } from '@/lib/stages/results';
import type { TieResolutionRecord } from '@/lib/stages/tie-resolution-records';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { listTeamsForDivision } from '@/lib/teams/repository';

export function sourceAdvancement(
  source: StageRecord,
  matches: readonly MatchRecord[],
  entries: Awaited<ReturnType<typeof listStageEntriesForDivision>>,
  teams: Awaited<ReturnType<typeof listTeamsForDivision>>,
  tieResolutions: readonly TieResolutionRecord[],
  manualRankings: readonly ManualRankingRecord[] = [],
) {
  const sourceMatches = matches.filter((match) => match.stageId === source.id);
  const sourcePlacementSeeds = placementSeedsForStageData(entries, teams).get(source.id) ?? [];
  const sourcePropagation = planStagePropagation(source, sourceMatches, sourcePlacementSeeds);
  const isGroupDoubleElimination = source.format === 'group_double_elim';
  const unequalCounts = isGroupDoubleElimination ? unequalGroupAdvanceCounts(source.config) : undefined;
  const isElimination = source.format === 'single_elim' ||
    source.format === 'double_elim' || isGroupDoubleElimination;
  const placements = isElimination
    ? resolveStagePlacements(source, sourceMatches, sourcePlacementSeeds)
    : null;
  // #19: stats-v1 compares equal places across groups (null = legacy order).
  const sourceCompare = crossGroupComparator(source) ?? undefined;
  const teamLines = isGroupDoubleElimination && sourceCompare !== undefined
    ? stageTeamLines(sourceMatches)
    : undefined;
  if (isElimination) {
    const entrantCount = entries.filter((entry) => entry.stageId === source.id).length;
    const ranking = resolveStageRanking(source, sourceMatches, sourcePlacementSeeds);
    return {
      plan: planEliminationAdvancement({
        stageName: source.name,
        advanceCount: source.config.advanceCount ?? null,
        placements,
        outstanding: countOutstanding(sourceMatches, new Set(sourcePropagation.voided)),
        ...eliminationGrouping(source),
        entrantCount,
        ...(unequalCounts === undefined ? {} : { groupAdvanceCounts: unequalCounts }),
        ranking: source.config.advanceCount === entrantCount || unequalCounts !== undefined
          ? ranking
          : null,
        ...(isGroupDoubleElimination && sourceCompare !== undefined
          ? { sameRankCompare: sourceCompare, teamLines }
          : {}),
      }),
      sourceStandings: (ranking ?? []).map((entry): AdvancementCandidate => ({
        teamId: entry.teamId,
        group: entry.group ?? null,
        rank: entry.placementRank ?? entry.groupOrder ?? entry.order,
        ...(teamLines?.get(entry.teamId) === undefined ? {} : { ranking: teamLines.get(entry.teamId) }),
      })),
      sourceCompare,
    };
  }
  const standings = buildStageStandings({
    stage: source,
    matches: sourceMatches,
    teams,
    entries: entries.filter((entry) => entry.stageId === source.id),
    voided: new Set(sourcePropagation.voided),
    tieResolutions,
    manualRankings,
  });
  return {
    plan: planAdvancement(standings),
    sourceStandings: standings.tables.flatMap((table) => table.standings.map((standing) => ({
      teamId: standing.teamId,
      group: table.group,
      rank: standing.rank,
      ranking: { won: standing.won, pointsDiff: standing.pointsDiff,
        pointsFor: standing.pointsFor, played: standing.played,
        pointsAgainst: standing.pointsAgainst },
    }))) as AdvancementCandidate[],
    sourceCompare,
  };
}
