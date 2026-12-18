import { describe, expect, it } from 'vitest';
import { isStructureLockedForStage, readStageFields } from '@/app/(app)/t/[id]/stages/stage-fields-compat';
import { defaultStageConfig } from '@/lib/stages/config';

const firstStageId = '50000000-0000-4000-8000-000000000001';
const secondStageId = '50000000-0000-4000-8000-000000000002';
const thirdStageId = '50000000-0000-4000-8000-000000000003';

describe('stage structure change UI', () => {
  it('preserves legacy missing keys and stored values when the local edit form omits them', () => {
    const legacyConfig = defaultStageConfig('round_robin');
    delete legacyConfig.groupMethod;
    delete legacyConfig.sameUnit;
    delete legacyConfig.pairingRule;
    const legacy = readStageFields({
      clientKey: firstStageId,
      existingStageId: firstStageId,
      name: '舊分組',
      config: legacyConfig,
    }, new FormData(), true);
    expect(Object.hasOwn(legacy.config, 'groupMethod')).toBe(false);
    expect(Object.hasOwn(legacy.config, 'sameUnit')).toBe(false);
    expect(Object.hasOwn(legacy.config, 'pairingRule')).toBe(false);

    const configured = readStageFields({
      clientKey: secondStageId,
      existingStageId: secondStageId,
      name: '新分組',
      config: { ...defaultStageConfig('round_robin'), groupMethod: 'seed', sameUnit: 'allow' },
    }, new FormData(), true);
    expect(configured.config.groupMethod).toBe('seed');
    expect(configured.config.sameUnit).toBe('allow');
    expect(configured.config.pairingRule).toBe('avoid-v1');

    const partialConfig = defaultStageConfig('round_robin');
    delete partialConfig.groupMethod;
    partialConfig.sameUnit = 'allow';
    const partial = readStageFields({
      clientKey: thirdStageId,
      existingStageId: thirdStageId,
      name: '單鍵缺值',
      config: partialConfig,
    }, new FormData(), true);
    expect(Object.hasOwn(partial.config, 'groupMethod')).toBe(false);
    expect(partial.config.sameUnit).toBe('allow');
  });

  it('reads grouped double-elimination fields while preserving stored values', () => {
    const stage = {
      clientKey: 'group-double',
      existingStageId: thirdStageId,
      name: '分組雙敗',
      config: {
        ...defaultStageConfig('group_double_elim'),
        groupCount: 4,
        groupMethod: 'seed' as const,
        sameUnit: 'allow' as const,
        placementScope: 4 as const,
        tieMode: 'tie' as const,
        advanceCount: 8,
      },
    };
    const preserved = readStageFields(stage, new FormData(), false);

    expect(preserved.config).toMatchObject({
      format: 'group_double_elim',
      groupCount: 4,
      groupMethod: 'seed',
      sameUnit: 'allow',
      placementRule: 'band',
      placementScope: 4,
      tieMode: 'tie',
      advanceCount: 8,
    });

    const submitted = new FormData();
    submitted.set('format', 'group_double_elim');
    submitted.set('groupCount', '3');
    submitted.set('groupMethod', 'random');
    submitted.set('sameUnit', 'separate');
    submitted.set('placementScope', '2');
    submitted.set('tieMode', 'playoff');
    const edited = readStageFields(stage, submitted, false);

    expect(edited.config).toMatchObject({
      groupCount: 3,
      groupMethod: 'random',
      sameUnit: 'separate',
      placementScope: 2,
      tieMode: 'playoff',
      placementRule: 'band',
    });
  });

  it('locks an earlier stage when any later stage has a generated schedule', () => {
    expect(isStructureLockedForStage(0, true, [
      { graphLocked: false },
      { graphLocked: true },
      { graphLocked: true },
    ])).toBe(true);
    expect(isStructureLockedForStage(0, true, [
      { graphLocked: false },
      { graphLocked: false },
      { graphLocked: false },
    ])).toBe(false);
  });
});
