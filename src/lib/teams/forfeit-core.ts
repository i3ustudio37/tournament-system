import { forfeitScore, type ForfeitSide } from '@/app/(app)/t/[id]/scoring/forfeit';
import { NOT_FORFEITABLE_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { placementSeedsForStageData, planPropagation } from '@/lib/stages/propagate';
import { correctMatchScoreAtomicallyV2 } from '@/lib/stages/repository';
import type { ScoredMatchRecord } from '@/lib/stages/results';
import { availabilityOf, priorStageFor } from '@/lib/stages/scoring';
import { derivePlaceholderLabels, matchRef } from '@/lib/stages/schedule';
import type { StageRecord } from '@/lib/stages/types';

export interface ForfeitContext {
 stages: readonly StageRecord[];
 matches: readonly ScoredMatchRecord[];
 placementSeedsByStage: ReturnType<typeof placementSeedsForStageData>;
}
export function prepareForfeit(context: ForfeitContext, match: ScoredMatchRecord, stage: StageRecord, side: ForfeitSide) {
 const { stages, matches, placementSeedsByStage } = context;
 const voided = new Set(planPropagation(stages, matches, placementSeedsByStage).voided);
 const availability = availabilityOf({ match, stageMatches: matches.filter((entry) => entry.stageId === stage.id),
 placeholders: derivePlaceholderLabels(stages, matches), priorStage: priorStageFor(stages, matches, stage), stages, voided });
 if (availability.kind !== 'ready' || voided.has(matchRef(match.stageId,match.matchKey))) {
  return { ok: false as const, error: NOT_FORFEITABLE_ERROR };
 }
 return forfeitScore(match,stage.config,side);
}
/** The same repository commit used by the manual action, without UI effects. */
export const commitForfeitScore = correctMatchScoreAtomicallyV2;
