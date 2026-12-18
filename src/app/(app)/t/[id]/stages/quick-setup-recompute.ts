import { isGroupQualifyingFinal } from '@/lib/stages/plan-autosave';
import type { StagePlanItem } from '@/lib/stages/stage-plan';
import { resolveStageTemplateLayout } from '@/lib/stages/templates';
import type { DivisionQuickSetup } from '@/lib/tournaments/quick-setup-repository';

export function recomputeQuickSetupStages(
  stages: readonly StagePlanItem[],
  rosterCount: number,
): StagePlanItem[] | null {
  if (!isGroupQualifyingFinal(stages)) return null;

  const [qualifying, final] = stages;
  const layout = resolveStageTemplateLayout(rosterCount);
  return [{
    ...qualifying,
    config: {
      ...qualifying.config,
      groupCount: layout.groupCount,
      advanceCount: layout.knockoutSize,
      groupAdvanceCounts: Array.from({ length: layout.groupCount }, () => layout.advancePerGroup),
    },
  }, final];
}

export function quickSetupRecomputeCount(
  quickSetup: Pick<DivisionQuickSetup, 'appliedTeamCount'> | null | undefined,
  stages: readonly StagePlanItem[],
  rosterCount: number,
  locked: boolean,
): number | null {
  const appliedCount = quickSetup?.appliedTeamCount;
  if (locked || appliedCount == null || appliedCount === rosterCount || !isGroupQualifyingFinal(stages)) {
    return null;
  }

  const { groupCount, advanceCount, groupAdvanceCounts } = stages[0].config;
  const layout = resolveStageTemplateLayout(rosterCount);
  const perGroupChanged = groupAdvanceCounts !== undefined
    && (groupAdvanceCounts.length !== layout.groupCount
      || groupAdvanceCounts.some((count) => count !== layout.advancePerGroup));
  return groupCount !== layout.groupCount || advanceCount !== layout.knockoutSize || perGroupChanged
    ? appliedCount
    : null;
}
