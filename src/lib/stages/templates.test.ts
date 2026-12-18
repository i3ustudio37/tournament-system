import { describe, expect, it } from 'vitest';

import { defaultStageConfig, LIMITS } from './config';
import {
  buildStagePlanPreview,
  createStagePlanPreset,
  parseStagePlanDraft,
} from './stage-plan';
import {
  createStageTemplateDraft,
  describeRoundRobinOnly,
  describeStageTemplate,
  resolveStageTemplateLayout,
  type StageTemplateId,
} from './templates';

const DIVISION_ID = '20000000-0000-4000-8000-000000000001';

function isPowerOfTwo(value: number): boolean {
  return value >= 2 && Number.isInteger(Math.log2(value));
}

describe('stage templates', () => {
  it.each([
    [12, 4, 8],
    [16, 4, 8],
    [24, 8, 16],
    [32, 8, 16],
  ] as const)(
    'computes expected layout for %i teams -> %i groups -> %i knockout',
    (rosterCount, expectedGroups, expectedKnockout) => {
      const layout = resolveStageTemplateLayout(rosterCount);
      expect(layout.groupCount).toBe(expectedGroups);
      expect(layout.knockoutSize).toBe(expectedKnockout);
      expect(layout.advancePerGroup).toBe(2);
    },
  );

  it('satisfies K <= 2/3 N, groupCount = K / 2, and passes buildStagePlanPreview for all 6..128 teams', () => {
    const templateIds: readonly StageTemplateId[] = [
      'groups-round-robin-final',
      'groups-double-elim-final',
    ];

    for (let n = 6; n <= 128; n += 1) {
      const layout = resolveStageTemplateLayout(n);
      expect(isPowerOfTwo(layout.knockoutSize)).toBe(true);
      expect(layout.knockoutSize).toBeGreaterThanOrEqual(4);
      expect(layout.knockoutSize).toBeLessThanOrEqual((2 * n) / 3);
      expect(layout.knockoutSize * 2 > (2 * n) / 3 || layout.groupCount === LIMITS.groups.max).toBe(true);
      expect(layout.groupCount).toBe(layout.knockoutSize / 2);
      expect(layout.groupCount).toBeLessThanOrEqual(LIMITS.groups.max);

      for (const templateId of templateIds) {
        const draft = createStageTemplateDraft(templateId, DIVISION_ID, 3, n);
        expect(draft.stages).toHaveLength(2);
        const [qualifying, finalStage] = draft.stages;
        expect(qualifying?.config.format).toBe(
          templateId === 'groups-round-robin-final' ? 'round_robin' : 'group_double_elim',
        );
        expect(qualifying?.config.groupCount).toBe(layout.groupCount);
        expect(qualifying?.config.advanceCount).toBe(layout.knockoutSize);
        expect(qualifying?.config.groupAdvanceCounts).toEqual(
          Array.from({ length: layout.groupCount }, () => 2),
        );
        expect(qualifying?.config.time).toEqual({
          mode: 'open',
          minutes: 40,
          bufferMinutes: 10,
        });
        expect(qualifying?.config.placementScope).toBe(
          templateId === 'groups-round-robin-final' ? undefined : 2,
        );
        expect(finalStage?.config.format).toBe('single_elim');
        expect(finalStage?.config.advanceCount).toBeNull();
        expect(finalStage?.config.time).toEqual({
          mode: 'open',
          minutes: 40,
          bufferMinutes: 10,
        });
        expect(finalStage?.config.placementScope).toBe(4);

        const parsed = parseStagePlanDraft(JSON.stringify(draft));
        expect(parsed.ok).toBe(true);

        const preview = buildStagePlanPreview(draft, n);
        expect(preview.errors, `template=${templateId} n=${n}`).toEqual([]);
        expect(preview.valid, `template=${templateId} n=${n}`).toBe(true);
      }
    }
  });

  it('includes the third-place match in final preview match counts and preserves legacy preset defaults', () => {
    const rr12 = buildStagePlanPreview(
      createStageTemplateDraft('groups-round-robin-final', DIVISION_ID, 1, 12),
      12,
    );
    const gde12 = buildStagePlanPreview(
      createStageTemplateDraft('groups-double-elim-final', DIVISION_ID, 1, 12),
      12,
    );
    const rr32 = buildStagePlanPreview(
      createStageTemplateDraft('groups-round-robin-final', DIVISION_ID, 1, 32),
      32,
    );
    const gde32 = buildStagePlanPreview(
      createStageTemplateDraft('groups-double-elim-final', DIVISION_ID, 1, 32),
      32,
    );

    expect(rr12.stages.map((s) => s.matchCount)).toEqual([12, 8]);
    expect(gde12.stages.map((s) => s.matchCount)).toEqual([20, 8]);
    expect(rr32.stages.map((s) => s.matchCount)).toEqual([48, 16]);
    expect(gde32.stages.map((s) => s.matchCount)).toEqual([40, 16]);
    expect(rr12.stages[1]?.placementMatches).toEqual([
      { key: 'pl:p3-4', label: '季軍賽' },
    ]);

    const qualifyingFinal = createStagePlanPreset('qualifying-final', DIVISION_ID, 1, 12);
    expect(qualifyingFinal.stages[0]?.config.time).toEqual({
      mode: 'open',
      minutes: 45,
      bufferMinutes: 10,
    });
    expect(qualifyingFinal.stages[1]?.config.time).toEqual({
      mode: 'open',
      minutes: 45,
      bufferMinutes: 10,
    });
    expect(qualifyingFinal.stages[1]?.config.placementScope).toBe(2);

    const threeStage = createStagePlanPreset('qualifying-semifinal-final', DIVISION_ID, 1, 16);
    expect(threeStage.stages.every((s) => s.config.time.minutes === 45)).toBe(true);
    expect(threeStage.stages[2]?.config.placementScope).toBe(2);

    expect(defaultStageConfig('single_elim').time.minutes).toBe(45);
    expect(defaultStageConfig('single_elim').placementScope).toBe(2);
    expect(defaultStageConfig('round_robin').time.minutes).toBe(45);
  });

  it('caps groupCount at LIMITS.groups.max for very large team counts', () => {
    const layout = resolveStageTemplateLayout(256);
    expect(layout.groupCount).toBe(LIMITS.groups.max);
    expect(layout.knockoutSize).toBe(LIMITS.groups.max * 2);
  });

  it('falls back to 2 groups, 2 per group, 4 knockout when rosterCount is unknown or < 6', () => {
    for (const count of [null, 0, 2, 4, 5] as const) {
      for (const templateId of ['groups-round-robin-final', 'groups-double-elim-final'] as const) {
        const draft = createStageTemplateDraft(templateId, DIVISION_ID, 1, count);
        expect(draft.stages[0]?.config.groupCount).toBe(2);
        expect(draft.stages[0]?.config.advanceCount).toBe(4);
        expect(draft.stages[0]?.config.groupAdvanceCounts).toEqual([2, 2]);
        expect(draft.stages[1]?.config.format).toBe('single_elim');
      }
    }

    const previewUnknown = buildStagePlanPreview(
      createStageTemplateDraft('groups-round-robin-final', DIVISION_ID, 1, null),
      null,
    );
    expect(previewUnknown.valid).toBe(false);

    const previewTooFew = buildStagePlanPreview(
      createStageTemplateDraft('groups-double-elim-final', DIVISION_ID, 1, 3),
      3,
    );
    expect(previewTooFew.valid).toBe(false);
  });

  it('produces plain-language descriptions for even, uneven (3–4), and unknown team counts', () => {
    expect(describeStageTemplate('groups-round-robin-final', 12)).toBe(
      '12 隊分 4 組、每組 3 隊循環取 2 → 8 強單敗淘汰',
    );
    expect(describeStageTemplate('groups-double-elim-final', 12)).toBe(
      '12 隊分 4 組、每組 3 隊打雙敗取 2 → 8 強單敗淘汰',
    );
    expect(describeStageTemplate('groups-round-robin-final', 14)).toBe(
      '14 隊分 4 組、每組 3–4 隊循環取 2 → 8 強單敗淘汰',
    );
    expect(describeStageTemplate('groups-double-elim-final', 14)).toBe(
      '14 隊分 4 組、每組 3–4 隊打雙敗取 2 → 8 強單敗淘汰',
    );
    expect(describeStageTemplate('groups-round-robin-final', 32)).toBe(
      '32 隊分 8 組、每組 4 隊循環取 2 → 16 強單敗淘汰',
    );
    expect(describeStageTemplate('groups-double-elim-final', 32)).toBe(
      '32 隊分 8 組、每組 4 隊打雙敗取 2 → 16 強單敗淘汰',
    );

    const unknownRR = describeStageTemplate('groups-round-robin-final', null);
    const unknownGDE = describeStageTemplate('groups-double-elim-final', null);
    expect(unknownRR).not.toMatch(/\d/);
    expect(unknownGDE).not.toMatch(/\d/);
    expect(describeStageTemplate('groups-round-robin-final', 4)).not.toMatch(/\d/);

    expect(describeRoundRobinOnly(12)).toBe('12 隊每隊互打一次，共 66 場，依積分排名');
    expect(describeRoundRobinOnly(null)).not.toMatch(/\d/);
  });
});
