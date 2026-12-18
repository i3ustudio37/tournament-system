import { confirmationGroups, isLastStage, groupConfirmationValid, type ConfirmationContext, type GroupConfirmationRecord, type GroupRank } from '@/lib/stages/group-confirmation';

/** Completed groups expose the existing public status shape. */
export function groupConfirmation({ outstanding, provisional = false, advancementSent, record, ranking = [] }: {
  outstanding: number; provisional?: boolean; advancementSent: boolean;
  record?: GroupConfirmationRecord; ranking?: readonly GroupRank[];
}): 'reference' | 'confirmed' | undefined {
  if (outstanding !== 0 || provisional) return undefined;
  return groupConfirmationValid(record, ranking, true, advancementSent) ? 'confirmed' : 'reference';
}

/** A complete result follows all occupied groups of its division's last stage. */
export function finalConfirmation(stage: ConfirmationContext['stages'][number], ctx: ConfirmationContext, complete: boolean): 'reference' | 'confirmed' | undefined {
  if (!complete || !isLastStage(stage, ctx.stages)) return undefined;
  const groups = confirmationGroups(stage, ctx).filter(g => g.ranking.length > 0);
  return groups.length > 0 && groups.every(g => g.confirmed) ? 'confirmed' : 'reference';
}
