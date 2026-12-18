import { describe, expect, it, vi } from 'vitest';

import type { StageConfig } from '@/lib/engine';

import { defaultStageConfig, toStoredConfig } from './config';
import { parseStagePlanDraft } from './stage-plan';
import {
  buildCrossApplyDraft,
  canonicalJson,
  changedConfigKeys,
  classifyStagePlan,
  configKeyCategory,
  isGroupQualifyingFinal,
  mergeNonStructuralConfig,
  NON_STRUCTURAL_CONFIG_KEYS,
  planImpact,
  readConsistently,
  sameDivisionState,
  sameImpact,
  STRUCTURAL_CONFIG_KEYS,
  type ConfigKeyCategory,
  type PlanDivisionState,
} from './plan-autosave';
import { resolveStageTemplateLayout } from './templates';

const S1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const S2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const S3 = 'aaaaaaaa-0000-4000-8000-000000000003';
const D = 'dddddddd-0000-4000-8000-000000000001';

/**
 * Every StageConfig key with the contract's category (§5h「主協調的決定」).
 * `Record<keyof Required<StageConfig>, …>` makes a key added to the engine
 * type without a category here a compile error.
 */
const EXPECTED_CATEGORY: Record<keyof Required<StageConfig>, ConfigKeyCategory> = {
  format: 'structural',
  groupCount: 'structural',
  cycleCount: 'structural',
  groupMethod: 'structural',
  sameUnit: 'structural',
  pairingRule: 'structural',
  byeRule: 'structural',
  roundCount: 'structural',
  advanceCount: 'structural',
  groupAdvanceCounts: 'structural',
  placementScope: 'structural',
  placementRule: 'structural',
  tieMode: 'structural',
  grandFinal: 'structural',
  time: 'non_structural',
  pointsToWin: 'non_structural',
  forfeitWinScore: 'non_structural',
  forfeitLoseScore: 'non_structural',
  byeWinScore: 'non_structural',
  byeLoseScore: 'non_structural',
  allowDraws: 'non_structural',
  tiebreakRule: 'non_structural',
  crossGroupRule: 'non_structural',
  finalRankingRule: 'non_structural',
};

function rr(overrides: Partial<StageConfig> = {}): StageConfig {
  return {
    ...defaultStageConfig('round_robin'),
    groupCount: 2,
    groupMethod: 'random',
    sameUnit: 'separate',
    pairingRule: 'avoid-v1',
    advanceCount: 4,
    ...overrides,
  };
}

function se(overrides: Partial<StageConfig> = {}): StageConfig {
  return { ...defaultStageConfig('single_elim'), advanceCount: null, ...overrides };
}

const CURRENT = [
  { id: S1, name: '預賽', config: rr() },
  { id: S2, name: '決賽', config: se() },
];

function draftOf(stages: { id: string | null; name: string; config: StageConfig }[]) {
  return stages.map((stage) => ({ existingStageId: stage.id, name: stage.name, config: stage.config }));
}

describe('key categories (contract list)', () => {
  it.each(Object.entries(EXPECTED_CATEGORY))('%s is %s', (key, category) => {
    expect(configKeyCategory(key)).toBe(category);
  });

  it('the two exported lists are exactly the contract list, with no overlap', () => {
    const nonStructural = Object.entries(EXPECTED_CATEGORY)
      .filter(([, category]) => category === 'non_structural').map(([key]) => key).sort();
    const structural = Object.entries(EXPECTED_CATEGORY)
      .filter(([, category]) => category === 'structural').map(([key]) => key).sort();
    expect([...NON_STRUCTURAL_CONFIG_KEYS].sort()).toEqual(nonStructural);
    expect([...STRUCTURAL_CONFIG_KEYS].sort()).toEqual(structural);
  });

  it('an unknown key is structural', () => {
    expect(configKeyCategory('schedule')).toBe('structural');
    expect(configKeyCategory('somethingNew')).toBe('structural');
  });
});

describe('classifyStagePlan', () => {
  it.each([
    [{ byeLoseScore: 5 }, 'byeLoseScore', 5],
    [{ byeWinScore: 5 }, 'byeWinScore', 5],
  ] as const)('B0 parses and merges the non-structural Swiss bye edit %j', (scores, key, score) => {
    const config = { ...defaultStageConfig('swiss'), advanceCount: null };
    const current = [{ id: S1, name: '瑞士制', config }];
    const draft = parseStagePlanDraft(JSON.stringify({
      divisionId: D, expectedRevision: 4,
      stages: [{ clientKey: S1, existingStageId: S1, name: '瑞士制', config: toStoredConfig({ ...config, ...scores }) }],
    }));
    if (!draft.ok) throw new Error(draft.error);
    const [next] = draft.value.stages;
    expect(next.config).toEqual({ ...config, ...scores });
    expect(classifyStagePlan(current, [next])).toEqual({
      kind: 'non_structural', onlyNames: false,
      stages: [{ stageId: S1, nameChanged: false, changedKeys: [key] }],
    });
    expect(mergeNonStructuralConfig(config, { ...next.config }, [key])).toMatchObject({ [key]: score });
    expect(mergeNonStructuralConfig({ ...next.config }, config, [key])).not.toHaveProperty(key);
  });

  it('an identical draft is none', () => {
    expect(classifyStagePlan(CURRENT, draftOf(CURRENT))).toEqual({ kind: 'none' });
  });

  it('object key order does not matter', () => {
    const reordered = Object.fromEntries(Object.entries(rr()).reverse()) as unknown as StageConfig;
    expect(classifyStagePlan(CURRENT, draftOf([{ ...CURRENT[0], config: reordered }, CURRENT[1]])))
      .toEqual({ kind: 'none' });
  });

  it('a name change alone is non-structural with onlyNames', () => {
    expect(classifyStagePlan(CURRENT, draftOf([{ ...CURRENT[0], name: '分組賽' }, CURRENT[1]]))).toEqual({
      kind: 'non_structural',
      onlyNames: true,
      stages: [{ stageId: S1, nameChanged: true, changedKeys: [] }],
    });
  });

  const nonStructuralEdits: [string, Partial<StageConfig>, 0 | 1][] = [
    ['time (minutes)', { time: { mode: 'timed', minutes: 30, bufferMinutes: 10 } }, 0],
    ['time (extraEnds)', { time: { ...rr().time, extraEnds: 1 } }, 0],
    ['pointsToWin', { pointsToWin: 11 }, 0],
    ['forfeitWinScore', { forfeitWinScore: 7 }, 0],
    ['forfeitLoseScore', { forfeitLoseScore: 3 }, 0],
    ['allowDraws', { allowDraws: true }, 0],
    ['tiebreakRule', { tiebreakRule: 'diff-v1' }, 0],
    ['crossGroupRule', { crossGroupRule: 'manual' }, 0],
    ['finalRankingRule', { finalRankingRule: 'scope-only' }, 1],
  ];
  it.each(nonStructuralEdits)('%s alone is non-structural', (_label, patch, index) => {
    const stages = CURRENT.map((stage, i) => (i === index ? { ...stage, config: { ...stage.config, ...patch } } : stage));
    const diff = classifyStagePlan(CURRENT, draftOf(stages));
    expect(diff.kind).toBe('non_structural');
    if (diff.kind === 'non_structural') {
      expect(diff.onlyNames).toBe(false);
      expect(diff.stages).toHaveLength(1);
      expect(diff.stages[0].stageId).toBe(CURRENT[index].id);
      expect(diff.stages[0].changedKeys).toEqual([Object.keys(patch)[0]]);
    }
  });

  const structuralEdits: [string, Partial<StageConfig>, 0 | 1][] = [
    ['format', { format: 'swiss', roundCount: 3 }, 0],
    ['groupCount', { groupCount: 3 }, 0],
    ['groupMethod', { groupMethod: 'seed' }, 0],
    ['sameUnit', { sameUnit: 'allow' }, 0],
    ['pairingRule', { pairingRule: 'crossover-v1' }, 1],
    ['byeRule', { byeRule: 'fill-best-next' }, 1],
    ['advanceCount', { advanceCount: 8 }, 0],
    ['groupAdvanceCounts', { groupAdvanceCounts: [3, 1] }, 0],
    ['placementScope', { placementScope: 4 }, 1],
    ['tieMode', { tieMode: 'tie' }, 1],
  ];
  it.each(structuralEdits)('%s is structural', (_label, patch, index) => {
    const stages = CURRENT.map((stage, i) => (i === index ? { ...stage, config: { ...stage.config, ...patch } } : stage));
    expect(classifyStagePlan(CURRENT, draftOf(stages))).toEqual({ kind: 'structural' });
  });

  it('roundCount, grandFinal and placementRule are structural', () => {
    const swiss = { ...defaultStageConfig('swiss'), roundCount: 3 };
    const de = { ...defaultStageConfig('double_elim'), grandFinal: 'single' as const };
    const current = [{ id: S1, name: 'A', config: swiss }, { id: S2, name: 'B', config: de }];
    expect(classifyStagePlan(current, draftOf([{ ...current[0], config: { ...swiss, roundCount: 4 } }, current[1]])))
      .toEqual({ kind: 'structural' });
    expect(classifyStagePlan(current, draftOf([current[0], { ...current[1], config: { ...de, grandFinal: 'reset' } }])))
      .toEqual({ kind: 'structural' });
    expect(classifyStagePlan(current, draftOf([current[0], { ...current[1], config: { ...de, placementRule: undefined } }])))
      .toEqual({ kind: 'structural' });
  });

  describe('a key that appears or disappears is a change (presence, not defaults)', () => {
    it('structural key appears: groupAdvanceCounts added', () => {
      const stages = [{ ...CURRENT[0], config: { ...rr(), groupAdvanceCounts: [2, 2] } }, CURRENT[1]];
      expect(classifyStagePlan(CURRENT, draftOf(stages))).toEqual({ kind: 'structural' });
    });

    it('structural key disappears: pairingRule removed', () => {
      const rest = rr();
      delete rest.pairingRule;
      expect(classifyStagePlan(CURRENT, draftOf([{ ...CURRENT[0], config: rest }, CURRENT[1]])))
        .toEqual({ kind: 'structural' });
    });

    it('structural key disappears even when its default equals the stored value (groupMethod)', () => {
      const rest = rr();
      delete rest.groupMethod;
      expect(classifyStagePlan(CURRENT, draftOf([{ ...CURRENT[0], config: rest }, CURRENT[1]])))
        .toEqual({ kind: 'structural' });
    });

    it('a key holding undefined counts as absent', () => {
      const stages = [{ ...CURRENT[0], config: { ...rr(), groupAdvanceCounts: undefined } }, CURRENT[1]];
      expect(classifyStagePlan(CURRENT, draftOf(stages))).toEqual({ kind: 'none' });
    });

    it('non-structural key appears: tiebreakRule added', () => {
      const stages = [{ ...CURRENT[0], config: { ...rr(), tiebreakRule: 'diff-v1' as const } }, CURRENT[1]];
      const diff = classifyStagePlan(CURRENT, draftOf(stages));
      expect(diff).toMatchObject({ kind: 'non_structural', stages: [{ changedKeys: ['tiebreakRule'] }] });
    });

    it('non-structural key disappears: allowDraws removed', () => {
      const current = [{ ...CURRENT[0], config: rr({ allowDraws: false }) }, CURRENT[1]];
      const diff = classifyStagePlan(current, draftOf([{ ...current[0], config: rr() }, current[1]]));
      expect(diff).toMatchObject({ kind: 'non_structural', stages: [{ changedKeys: ['allowDraws'] }] });
    });

    it('an unknown key on either side is structural', () => {
      const withUnknown = { ...rr(), schedule: { courts: 2 } } as unknown as StageConfig;
      expect(classifyStagePlan(CURRENT, draftOf([{ ...CURRENT[0], config: withUnknown }, CURRENT[1]])))
        .toEqual({ kind: 'structural' });
      expect(changedConfigKeys(withUnknown, rr())).toEqual(['schedule']);
    });
  });

  it('adding, removing and reordering stages are structural', () => {
    expect(classifyStagePlan(CURRENT, draftOf([...CURRENT, { id: null, name: '名次賽', config: se() }])))
      .toEqual({ kind: 'structural' });
    expect(classifyStagePlan(CURRENT, draftOf([CURRENT[0]]))).toEqual({ kind: 'structural' });
    expect(classifyStagePlan(CURRENT, draftOf([CURRENT[1], CURRENT[0]]))).toEqual({ kind: 'structural' });
  });

  it('a new stage in place of a stored one, or a foreign id, is structural', () => {
    expect(classifyStagePlan(CURRENT, draftOf([{ ...CURRENT[0], id: null }, CURRENT[1]])))
      .toEqual({ kind: 'structural' });
    expect(classifyStagePlan(CURRENT, draftOf([{ ...CURRENT[0], id: S3 }, CURRENT[1]])))
      .toEqual({ kind: 'structural' });
  });

  it('name plus a non-structural key on two stages', () => {
    const stages = [
      { ...CURRENT[0], name: '分組', config: rr({ pointsToWin: 11 }) },
      { ...CURRENT[1], name: '冠軍賽' },
    ];
    expect(classifyStagePlan(CURRENT, draftOf(stages))).toEqual({
      kind: 'non_structural',
      onlyNames: false,
      stages: [
        { stageId: S1, nameChanged: true, changedKeys: ['pointsToWin'] },
        { stageId: S2, nameChanged: true, changedKeys: [] },
      ],
    });
  });
});

describe('mergeNonStructuralConfig', () => {
  it('removes a custom forfeit win score when the draft returns to the default', () => {
    expect(mergeNonStructuralConfig(
      { ...rr(), forfeitWinScore: 7 }, { ...rr() }, ['forfeitWinScore'],
    )).not.toHaveProperty('forfeitWinScore');
  });
  it('removes a custom forfeit lose score when the draft returns to the default', () => {
    expect(mergeNonStructuralConfig(
      { ...rr(), forfeitLoseScore: 3 }, { ...rr() }, ['forfeitLoseScore'],
    )).not.toHaveProperty('forfeitLoseScore');
  });
  const raw = {
    format: 'round_robin', groupCount: 2, pointsToWin: 13, tiebreakRule: 'diff-v1',
    time: { mode: 'timed', minutes: 45, bufferMinutes: 10 }, schedule: { legacy: true },
  };

  it('keeps every other stored key (structural and unknown) and applies the changed ones', () => {
    const merged = mergeNonStructuralConfig(
      raw,
      { format: 'round_robin', groupCount: 3, pointsToWin: 11, time: { mode: 'open', minutes: 40, bufferMinutes: 5 } },
      ['pointsToWin', 'tiebreakRule'],
    );
    expect(merged).toEqual({
      format: 'round_robin', groupCount: 2, pointsToWin: 11,
      time: { mode: 'timed', minutes: 45, bufferMinutes: 10 }, schedule: { legacy: true },
    });
    expect(raw.tiebreakRule).toBe('diff-v1');
  });

  it('refuses a structural key', () => {
    expect(() => mergeNonStructuralConfig(raw, { groupCount: 3 }, ['groupCount'])).toThrow();
  });
});

describe('impact and state comparison', () => {
  const state: PlanDivisionState = {
    revision: 7,
    stages: [
      { id: S2, order: 2, name: '決賽', format: 'single_elim', config: se() },
      { id: S1, order: 1, name: '預賽', format: 'round_robin', config: rr() },
    ],
    matchCount: 12,
    currentDraws: [{ stageId: S2, version: 1 }, { stageId: S1, version: 3 }],
    rosterCount: 8,
  };

  it('lists the cleared draws in stage order', () => {
    expect(planImpact(state, 9)).toEqual({ revision: 9, clearedMatchCount: 12, clearedDrawStageIds: [S1, S2] });
  });

  it('sameImpact needs all three items', () => {
    const base = { revision: 9, clearedMatchCount: 12, clearedDrawStageIds: [S1, S2] };
    expect(sameImpact(base, { ...base, clearedDrawStageIds: [S2, S1] })).toBe(true);
    expect(sameImpact(base, { ...base, revision: 10 })).toBe(false);
    expect(sameImpact(base, { ...base, clearedMatchCount: 11 })).toBe(false);
    expect(sameImpact(base, { ...base, clearedDrawStageIds: [S1] })).toBe(false);
  });

  it('sameDivisionState ignores the revision and object key order', () => {
    const copy = JSON.parse(JSON.stringify({ ...state, revision: 99 })) as PlanDivisionState;
    expect(sameDivisionState(state, copy)).toBe(true);
    expect(sameDivisionState(state, { ...state, currentDraws: [...state.currentDraws].reverse() })).toBe(true);
  });

  it.each([
    ['a name', { stages: [{ ...state.stages[0], name: 'X' }, state.stages[1]] }],
    ['a config', { stages: [state.stages[0], { ...state.stages[1], config: rr({ pointsToWin: 9 }) }] }],
    ['the match count', { matchCount: 0 }],
    ['a draw version', { currentDraws: [{ stageId: S2, version: 2 }, { stageId: S1, version: 3 }] }],
    ['the roster', { rosterCount: 9 }],
  ])('sameDivisionState sees %s', (_label, patch) => {
    expect(sameDivisionState(state, { ...state, ...patch } as PlanDivisionState)).toBe(false);
  });

  it('canonicalJson drops undefined members', () => {
    expect(canonicalJson({ b: 1, a: undefined, c: [{ y: 1, x: 2 }] })).toBe('{"b":1,"c":[{"x":2,"y":1}]}');
  });
});

describe('readConsistently (SR15)', () => {
  it('one stable read', async () => {
    const readRevision = vi.fn().mockResolvedValueOnce(5).mockResolvedValueOnce(5);
    const readState = vi.fn().mockResolvedValue('state');
    await expect(readConsistently(readRevision, readState)).resolves.toEqual({ ok: true, revision: 5, state: 'state' });
    expect(readState).toHaveBeenCalledTimes(1);
  });

  it('a revision that moved during the read is read again once', async () => {
    const readRevision = vi.fn()
      .mockResolvedValueOnce(5).mockResolvedValueOnce(6)
      .mockResolvedValueOnce(6).mockResolvedValueOnce(6);
    const readState = vi.fn().mockResolvedValueOnce('old').mockResolvedValueOnce('new');
    await expect(readConsistently(readRevision, readState)).resolves.toEqual({ ok: true, revision: 6, state: 'new' });
  });

  it('moving twice is not consistent', async () => {
    const readRevision = vi.fn()
      .mockResolvedValueOnce(5).mockResolvedValueOnce(6)
      .mockResolvedValueOnce(6).mockResolvedValueOnce(7);
    const readState = vi.fn().mockResolvedValue('state');
    await expect(readConsistently(readRevision, readState)).resolves.toEqual({ ok: false, revision: 7 });
    expect(readState).toHaveBeenCalledTimes(2);
    expect(readRevision).toHaveBeenCalledTimes(4);
  });
});

describe('buildCrossApplyDraft (D2)', () => {
  it('resizes a group qualifying → single elimination plan with the S08 rule', () => {
    const source = [
      { name: '預賽', config: rr({ groupCount: 8, advanceCount: 16, groupAdvanceCounts: [2, 2, 2, 2, 2, 2, 2, 2] }) },
      { name: '決賽', config: se({ placementScope: 4 }) },
    ];
    const draft = buildCrossApplyDraft(source, D, 3, 12);
    const layout = resolveStageTemplateLayout(12);
    expect(draft.divisionId).toBe(D);
    expect(draft.expectedRevision).toBe(3);
    expect(draft.stages.map((stage) => stage.existingStageId)).toEqual([null, null]);
    expect(draft.stages[0].config.groupCount).toBe(layout.groupCount);
    expect(draft.stages[0].config.advanceCount).toBe(layout.knockoutSize);
    expect(draft.stages[0].config.groupAdvanceCounts).toEqual(
      Array.from({ length: layout.groupCount }, () => layout.advancePerGroup),
    );
    expect(draft.stages[1].config).toEqual(se({ placementScope: 4 }));
    expect(source[0].config.groupCount).toBe(8);
  });

  it('group double elimination → single elimination is resized too', () => {
    const gde = { ...defaultStageConfig('group_double_elim'), groupCount: 4, advanceCount: 8 };
    expect(isGroupQualifyingFinal([{ name: 'A', config: gde }, { name: 'B', config: se() }])).toBe(true);
  });

  it('other shapes are copied as they are', () => {
    const source = [{ name: '循環', config: rr({ groupCount: 1, advanceCount: null }) }];
    expect(isGroupQualifyingFinal(source)).toBe(false);
    expect(isGroupQualifyingFinal([{ name: 'A', config: rr({ groupCount: 1 }) }, { name: 'B', config: se() }])).toBe(false);
    const draft = buildCrossApplyDraft(source, D, 0, 12);
    expect(draft.stages).toEqual([
      { clientKey: 'cross-apply-1', existingStageId: null, name: '循環', config: source[0].config },
    ]);
  });
});
