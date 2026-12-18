import { describe, expect, it } from 'vitest';
import { quickSetupRecomputeCount, recomputeQuickSetupStages } from '@/app/(app)/t/[id]/stages/quick-setup-recompute';
import { createStageTemplateDraft, resolveStageTemplateLayout } from './templates';
import type { StagePlanItem } from './stage-plan';

const stages = createStageTemplateDraft('groups-round-robin-final', 'division', 1, 12).stages.map((stage, index) => ({
  ...stage,
  existingStageId: `stage-${index + 1}`,
  name: index === 0 ? '資格賽' : '冠軍賽',
  config: index === 0
    ? { ...stage.config, time: { ...stage.config.time, minutes: 55 }, allowDraws: true }
    : { ...stage.config, placementScope: 6 as const },
}));

describe('S05 C recalculation', () => {
  it('changes only the three grouping and advancement settings, keeping stage IDs, names and custom settings', () => {
    const original = structuredClone(stages);
    const layout = resolveStageTemplateLayout(32);
    expect(recomputeQuickSetupStages(stages, 32)).toEqual([
      {
        ...original[0],
        config: {
          ...original[0].config,
          groupCount: layout.groupCount,
          advanceCount: layout.knockoutSize,
          groupAdvanceCounts: Array(layout.groupCount).fill(layout.advancePerGroup),
        },
      },
      original[1],
    ]);
    expect(stages).toEqual(original);
  });

  const singleGroup: StagePlanItem[] = [{ ...stages[0], config: { ...stages[0].config, groupCount: 1 } }, stages[1]];
  const differentFinal: StagePlanItem[] = [stages[0], { ...stages[1], config: { ...stages[1].config, format: 'double_elim' } }];
  const applied = { appliedTeamCount: 12 };

  it.each([
    ['no row', undefined, stages, 32, false],
    ['no applied count', { appliedTeamCount: null }, stages, 32, false],
    ['one stage', applied, stages.slice(0, 1), 32, false],
    ['single group', applied, singleGroup, 32, false],
    ['different final', applied, differentFinal, 32, false],
    ['same roster count', applied, stages, 12, false],
    ['same layout', applied, stages, 16, false],
    ['locked', applied, stages, 32, true],
  ] as const)('hides the notice for %s', (_case, setup, current, count, locked) => {
    expect(quickSetupRecomputeCount(setup, current, count, locked)).toBeNull();
  });

  it('treats implicit even advancement as the same layout', () => {
    const implicit = [{
      ...stages[0],
      config: { ...stages[0].config, groupAdvanceCounts: undefined },
    }, stages[1]];
    expect(quickSetupRecomputeCount(applied, implicit, 16, false)).toBeNull();
  });

  it('detects an unequal advancement split with unchanged group count and total', () => {
    const unequal = [{ ...stages[0], config: { ...stages[0].config, groupAdvanceCounts: [1, 2, 2, 3] } }, stages[1]];
    expect(quickSetupRecomputeCount(applied, unequal, 16, false)).toBe(12);
  });

  it('detects a changed layout and accepts a previously acknowledged count of zero', () => {
    expect(quickSetupRecomputeCount(applied, stages, 32, false)).toBe(12);
    expect(quickSetupRecomputeCount({ appliedTeamCount: 0 }, stages, 32, false)).toBe(0);
    expect(recomputeQuickSetupStages(singleGroup, 32)).toBeNull();
  });
});
