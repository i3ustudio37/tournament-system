import { describe, expect, it } from 'vitest';

import type { StageConfig } from '@/lib/engine';

import { defaultStageConfig } from './config';
import { applyPlanPairingRules, keepOmittedPlanPairingRules } from './plan-pairing-rules';
import type { StagePlanDraft } from './stage-plan';

const S1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const S2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const D = 'dddddddd-0000-4000-8000-000000000001';

function se(overrides: Partial<StageConfig> = {}): StageConfig {
  return { ...defaultStageConfig('single_elim'), advanceCount: null, ...overrides };
}

function without(config: StageConfig, ...keys: (keyof StageConfig)[]): StageConfig {
  const next = { ...config };
  for (const key of keys) delete next[key];
  return next;
}

describe('keepOmittedPlanPairingRules (copy of actions.ts:294-307)', () => {
  it('1. stored has no pairingRule / byeRule (legacy): never written, even when the draft carries them', () => {
    const stored = without(se(), 'pairingRule', 'byeRule');
    const next = keepOmittedPlanPairingRules(stored, se({ pairingRule: 'crossover-v1', byeRule: 'fill-best-next' }));
    expect('pairingRule' in next).toBe(false);
    expect('byeRule' in next).toBe(false);
  });

  it('2. stored has them, draft carries them: the draft values', () => {
    const stored = se({ pairingRule: 'avoid-v1', byeRule: 'draw' });
    const next = keepOmittedPlanPairingRules(stored, se({ pairingRule: 'crossover-v1', byeRule: 'fill-best-next' }));
    expect(next.pairingRule).toBe('crossover-v1');
    expect(next.byeRule).toBe('fill-best-next');
  });

  it('3. stored has them, draft omits them: carryPairingRules of the stored config', () => {
    const stored = se({ pairingRule: 'draw-v1', byeRule: 'fill-best-next' });
    const next = keepOmittedPlanPairingRules(stored, without(se(), 'pairingRule', 'byeRule'));
    expect(next.pairingRule).toBe('draw-v1');
    expect(next.byeRule).toBe('fill-best-next');
  });

  it('4. each key on its own: legacy byeRule stays absent while pairingRule follows the draft', () => {
    const stored = without(se({ pairingRule: 'avoid-v1' }), 'byeRule');
    const next = keepOmittedPlanPairingRules(stored, se({ pairingRule: 'crossover-v1', byeRule: 'draw' }));
    expect(next.pairingRule).toBe('crossover-v1');
    expect('byeRule' in next).toBe(false);
  });

  it('draft changes the format: omitted rules are filtered for the new format', () => {
    const stored = se({ pairingRule: 'crossover-v1', byeRule: 'fill-best-next' });
    const draft: StageConfig = without(
      { ...defaultStageConfig('round_robin'), groupCount: 1, advanceCount: null },
      'pairingRule', 'byeRule',
    );
    const next = keepOmittedPlanPairingRules(stored, draft);
    expect(next.format).toBe('round_robin');
    expect(next.pairingRule).toBe('avoid-v1');
    expect('byeRule' in next).toBe(false);
  });

  it('keepUnsetLegacySwissRule: diff-v1 is dropped again for a Swiss stage stored without a rule', () => {
    const stored = without({ ...defaultStageConfig('swiss'), roundCount: 3, advanceCount: null }, 'tiebreakRule');
    const next = keepOmittedPlanPairingRules(stored, { ...stored, tiebreakRule: 'diff-v1' });
    expect('tiebreakRule' in next).toBe(false);
  });
});

describe('applyPlanPairingRules', () => {
  const stored = [{ id: S1, config: without(se(), 'pairingRule', 'byeRule') }];
  const draft: StagePlanDraft = {
    divisionId: D,
    expectedRevision: 1,
    stages: [
      { clientKey: S1, existingStageId: S1, name: 'A', config: se({ pairingRule: 'crossover-v1' }) },
      { clientKey: 'new', existingStageId: null, name: 'B', config: se({ pairingRule: 'crossover-v1' }) },
      { clientKey: S2, existingStageId: S2, name: 'C', config: se({ pairingRule: 'crossover-v1' }) },
    ],
  };

  it('touches existing stages only; new stages and unknown ids are left alone', () => {
    const next = applyPlanPairingRules(draft, stored);
    expect('pairingRule' in next.stages[0].config).toBe(false);
    expect(next.stages[1]).toBe(draft.stages[1]);
    expect(next.stages[2]).toBe(draft.stages[2]);
    expect(draft.stages[0].config.pairingRule).toBe('crossover-v1');
  });
});
