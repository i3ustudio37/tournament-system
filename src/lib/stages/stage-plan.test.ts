import { describe, expect, it } from 'vitest';

import { defaultStageConfig, readStageConfig, toStoredConfig } from './config';
import {
  buildStagePlanPreview,
  createStagePlanPreset,
  findLegacyTwoTeamDoubleEliminationStageIds,
  parseStagePlanDraft,
  STAGE_PLAN_MAX_STAGE_COUNT,
  type StagePlanDraft,
  type StagePlanItem,
} from './stage-plan';

function item(
  clientKey: string,
  name: string,
  format: 'round_robin' | 'swiss' | 'single_elim' | 'double_elim' | 'group_double_elim',
  advanceCount: number | null,
): StagePlanItem {
  return {
    clientKey,
    existingStageId: null,
    name,
    config: { ...defaultStageConfig(format), advanceCount },
  };
}

function draft(stages: StagePlanItem[]): StagePlanDraft {
  return { divisionId: 'division-1', expectedRevision: 7, stages };
}

describe('buildStagePlanPreview', () => {
  it('validates the whole entrant chain and counts matches with the real generators', () => {
    const result = buildStagePlanPreview(
      draft([
        item('qualifying', '預賽', 'round_robin', 4),
        item('final', '決賽', 'single_elim', null),
      ]),
      8,
    );

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.stages).toEqual([
      expect.objectContaining({
        clientKey: 'qualifying',
        entrantCount: 8,
        advanceCount: 4,
        matchCount: 28,
        courtMinutes: 1540,
      }),
      expect.objectContaining({
        clientKey: 'final',
        entrantCount: 4,
        advanceCount: null,
        matchCount: 3,
        courtMinutes: 165,
      }),
    ]);
    expect(result.transitions).toEqual([
      { fromClientKey: 'qualifying', toClientKey: 'final', advanceCount: 4 },
    ]);
  });

  it('accepts full advancement for every format and counts the next stage entrants', () => {
    const cases = [
      ['round_robin', 8],
      ['single_elim', 8],
      ['double_elim', 8],
      ['group_double_elim', 8],
    ] as const;
    for (const [format, entrants] of cases) {
      const first = item('first', '第一階段', format, entrants);
      if (format === 'single_elim') first.config.placementScope = 4;
      if (format === 'group_double_elim') first.config.groupCount = 3;
      const result = buildStagePlanPreview(
        draft([first, item('final', '決賽', 'single_elim', null)]),
        entrants,
      );
      expect(result.errors).toEqual([]);
      expect(result.valid).toBe(true);
      expect(result.stages[1]).toMatchObject({ entrantCount: entrants });
      expect(result.transitions).toEqual([
        { fromClientKey: 'first', toClientKey: 'final', advanceCount: entrants },
      ]);
    }
  });

  it('asks a non-band double elimination that advances everyone for band placements', () => {
    // A stored (legacy) stage: new stages default to band placements.
    const first = item('first', '雙敗', 'double_elim', 8);
    first.existingStageId = '20000000-0000-4000-8000-000000000009';
    delete first.config.placementRule;
    first.config.placementScope = 4;
    const result = buildStagePlanPreview(
      draft([first, item('final', '決賽', 'single_elim', null)]),
      8,
    );
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      expect.objectContaining({
        clientKey: 'first',
        field: 'advanceCount',
        message: '全部晉級需要使用分段名次規則。',
      }),
    ]);
  });

  it('keeps a stage after a full-advancement group double elimination on avoid-v1', () => {
    const groups = item('groups', '分組雙敗', 'group_double_elim', 8);
    const final = item('final', '決賽', 'single_elim', null);
    const plan = { ...draft([groups, final]), divisionId: '20000000-0000-4000-8000-000000000001' };
    const parsed = parseStagePlanDraft(JSON.stringify(plan));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const full = buildStagePlanPreview(parsed.value, 8);
    expect(full.errors).toEqual([]);
    expect(full.stages[1]?.config.pairingRule).toBe('avoid-v1');

    // Advancing fewer teams still gets the grouped-source default.
    const partial = parseStagePlanDraft(JSON.stringify({
      ...plan,
      stages: [{ ...groups, config: { ...groups.config, advanceCount: 4 } }, final],
    }));
    expect(partial.ok).toBe(true);
    if (!partial.ok) return;
    expect(buildStagePlanPreview(partial.value, 8).stages[1]?.config.pairingRule).toBe('crossover-v1');

    // An existing stage's explicit crossover is a real conflict, not defaulted away.
    const existing = {
      ...final, existingStageId: '20000000-0000-4000-8000-000000000009',
      config: { ...final.config, pairingRule: 'crossover-v1' as const },
    };
    const conflict = buildStagePlanPreview({ ...parsed.value, stages: [groups, existing] }, 8);
    expect(conflict.errors).toEqual([
      expect.objectContaining({ clientKey: 'final', field: 'pairingRule' }),
    ]);
  });

  it('lists every generated placement match instead of hiding the extra fixtures', () => {
    const final = item('final', '決賽', 'single_elim', null);
    final.config.placementScope = 8;

    const result = buildStagePlanPreview(draft([final]), 8);

    expect(result.valid).toBe(true);
    expect(result.stages[0]).toMatchObject({
      matchCount: 12,
      placementMatches: [
        { key: 'pl:p3-4', label: '季軍賽' },
        { key: 'pl:p5-8:s1', label: '5–8名賽' },
        { key: 'pl:p5-8:s2', label: '5–8名賽' },
        { key: 'pl:p5-6', label: '5–6名賽' },
        { key: 'pl:p7-8', label: '7–8名賽' },
      ],
    });
  });

  it('excludes bye walkovers from estimated court time', () => {
    const final = item('final', '決賽', 'single_elim', null);
    final.config.placementScope = 4;

    const result = buildStagePlanPreview(draft([final]), 5);
    const node = result.stages[0];

    expect(result.valid).toBe(true);
    expect(node?.matchCount).toBeGreaterThan(node?.playableMatchCount ?? 0);
    expect(node?.courtMinutes).toBe((node?.playableMatchCount ?? 0) * 55);
  });

  it('shows the configured total Swiss rounds while counting the generated first round', () => {
    const swiss: StagePlanItem = {
      clientKey: 'swiss',
      existingStageId: null,
      name: '瑞士制預賽',
      config: defaultStageConfig('swiss'),
    };

    const result = buildStagePlanPreview(draft([swiss]), 8);

    expect(result.stages[0]).toMatchObject({
      matchCount: 4,
      playableMatchCount: 4,
      totalRounds: 3,
    });
  });

  it('previews group double elimination with its real independent bracket generator', () => {
    const result = buildStagePlanPreview(
      draft([
        item('groups', '分組雙敗', 'group_double_elim', 4),
        item('final', '決賽', 'single_elim', null),
      ]),
      8,
    );

    expect(result.valid).toBe(true);
    expect(result.stages[0]).toMatchObject({
      entrantCount: 8,
      advanceCount: 4,
      matchCount: 10,
    });

    const minimumGroupSize = buildStagePlanPreview(
      draft([
        item('minimum-groups', '兩隊一組', 'group_double_elim', 2),
        item('minimum-final', '決賽', 'single_elim', null),
      ]),
      4,
    );
    expect(minimumGroupSize.valid).toBe(true);
    expect(minimumGroupSize.stages[0]).toMatchObject({ entrantCount: 4, matchCount: 2 });
  });

  it.each([
    {
      label: '單一階段',
      stages: [item('groups', '分組雙敗', 'group_double_elim', null)],
      rosterCount: 4,
    },
    {
      label: '前面已有階段',
      stages: [
        item('qualifying', '預賽', 'round_robin', 4),
        item('groups', '分組雙敗', 'group_double_elim', null),
      ],
      rosterCount: 8,
    },
  ])('rejects group double elimination as the last stage ($label)', ({ stages, rosterCount }) => {
    const result = buildStagePlanPreview(draft(stages), rosterCount);

    expect(result.valid).toBe(false);
    expect(result.errors).toContainEqual({
      clientKey: 'groups',
      field: 'format',
      message: '分組雙敗淘汰不能是最後一個階段，請在後面加上決賽階段。',
    });
  });

  it('accepts a ranking-only round robin that sends every team to the final', () => {
    const result = buildStagePlanPreview(
      draft([
        item('qualifying', '預賽', 'round_robin', 8),
        item('final', '決賽', 'single_elim', null),
      ]),
      8,
    );

    expect(result.errors.filter((error) => error.clientKey === 'qualifying')).toEqual([]);
  });

  it('locates a transition error on the exact draft card and field', () => {
    const result = buildStagePlanPreview(
      draft([
        item('qualifying', '預賽', 'round_robin', 9),
        item('final', '決賽', 'single_elim', null),
      ]),
      8,
    );

    expect(result.valid).toBe(false);
    expect(result.errors).toContainEqual({
      clientKey: 'qualifying',
      field: 'advanceCount',
      message: expect.stringContaining('不能多於本階段的 8 隊'),
    });
    expect(result.stages[0]?.matchCount).toBeNull();
  });

  it('keeps an unknown roster editable but blocks applying the plan', () => {
    const result = buildStagePlanPreview(
      draft([item('final', '決賽', 'single_elim', null)]),
      null,
    );

    expect(result.valid).toBe(false);
    expect(result.errors).toContainEqual({
      clientKey: null,
      field: 'stages',
      message: expect.stringContaining('隊伍數尚未確定'),
    });
    expect(result.stages[0]).toMatchObject({ entrantCount: null, matchCount: null });
  });

  it('rejects an empty plan and duplicate client keys', () => {
    const empty = buildStagePlanPreview(draft([]), 8);
    const duplicate = buildStagePlanPreview(
      draft([
        item('same', '預賽', 'round_robin', 4),
        item('same', '決賽', 'single_elim', null),
      ]),
      8,
    );

    expect(empty.errors).toContainEqual({
      clientKey: null,
      field: 'stages',
      message: expect.stringContaining('至少需要一個階段'),
    });
    expect(duplicate.errors).toContainEqual({
      clientKey: 'same',
      field: 'clientKey',
      message: expect.stringContaining('不可重複'),
    });
  });

  it('rejects a new two-team double-elimination plan', () => {
    const result = buildStagePlanPreview(
      draft([item('final', '決賽', 'double_elim', null)]),
      2,
    );

    expect(result.errors).toContainEqual({
      clientKey: 'final',
      field: 'format',
      message: '雙敗淘汰至少需要 3 隊；2 隊請使用單敗淘汰。',
    });
  });

  it.each(['none', 'single', 'reset'] as const)(
    'previews a stored legacy two-team double-elimination plan with %s final mode',
    (grandFinal) => {
      const final = item('final', '決賽', 'double_elim', null);
      final.existingStageId = '20000000-0000-4000-8000-000000000001';
      final.config.grandFinal = grandFinal;
      const legacyIds = findLegacyTwoTeamDoubleEliminationStageIds([final], 2);

      const result = buildStagePlanPreview(draft([final]), 2, {
        legacyTwoTeamDoubleEliminationStageIds: legacyIds,
      });

      expect(result.valid).toBe(true);
      expect(result.stages[0]).toMatchObject({
        matchCount: 1,
        playableMatchCount: 1,
      });
    },
  );

  it('does not let an existing non-legacy stage opt into the two-team exception', () => {
    const stored = item('final', '決賽', 'single_elim', null);
    stored.existingStageId = '20000000-0000-4000-8000-000000000001';
    const legacyIds = findLegacyTwoTeamDoubleEliminationStageIds([stored], 2);
    const submitted = {
      ...stored,
      config: { ...stored.config, format: 'double_elim' as const, grandFinal: 'none' as const },
    };

    const result = buildStagePlanPreview(draft([submitted]), 2, {
      legacyTwoTeamDoubleEliminationStageIds: legacyIds,
    });

    expect(result.errors).toContainEqual({
      clientKey: 'final',
      field: 'format',
      message: '雙敗淘汰至少需要 3 隊；2 隊請使用單敗淘汰。',
    });
  });

  it('shares the 16-stage wire limit with the live preview', () => {
    const makeChain = (stageCount: number): StagePlanItem[] =>
      Array.from({ length: stageCount }, (_unused, index) =>
        item(
          `stage-${index + 1}`,
          `階段 ${index + 1}`,
          'round_robin',
          index === stageCount - 1 ? null : stageCount - index,
        ),
      );

    const atLimit = buildStagePlanPreview(
      draft(makeChain(STAGE_PLAN_MAX_STAGE_COUNT)),
      STAGE_PLAN_MAX_STAGE_COUNT + 1,
    );
    const overLimit = buildStagePlanPreview(
      draft(makeChain(STAGE_PLAN_MAX_STAGE_COUNT + 1)),
      STAGE_PLAN_MAX_STAGE_COUNT + 2,
    );

    expect(atLimit.valid).toBe(true);
    expect(overLimit.errors).toContainEqual({
      clientKey: null,
      field: 'stages',
      message: `階段規劃最多只能有 ${STAGE_PLAN_MAX_STAGE_COUNT} 個階段。`,
    });
  });
});

describe('createStagePlanPreset', () => {
  it('creates a valid qualifying-to-final starting point for eight teams', () => {
    const plan = createStagePlanPreset('qualifying-final', 'division-1', 11, 8);
    const preview = buildStagePlanPreview(plan, 8);

    expect(plan.stages.map((stage) => stage.name)).toEqual(['預賽', '決賽']);
    expect(plan.stages.map((stage) => stage.config.advanceCount)).toEqual([4, null]);
    expect(preview.valid).toBe(true);
  });

  it('creates a valid three-stage starting point without inventing a DAG', () => {
    const plan = createStagePlanPreset('qualifying-semifinal-final', 'division-1', 12, 16);
    const preview = buildStagePlanPreview(plan, 16);

    expect(plan.stages.map((stage) => stage.name)).toEqual(['預賽', '複賽', '決賽']);
    expect(plan.stages.map((stage) => stage.config.advanceCount)).toEqual([8, 2, null]);
    expect(preview.stages.map((stage) => stage.entrantCount)).toEqual([16, 8, 2]);
    expect(preview.valid).toBe(true);
  });

  it('supports an intentionally empty custom plan', () => {
    expect(createStagePlanPreset('custom', 'division-1', 3, 8).stages).toEqual([]);
  });
});

describe('parseStagePlanDraft', () => {
  it.each([
    { byeWinScore: 0 },
    { byeWinScore: 14 },
    { byeWinScore: 4.5 },
    { byeLoseScore: -1 },
    { byeWinScore: 5, byeLoseScore: 5 },
    { byeLoseScore: 5, tiebreakRule: 'swiss-v2:ow.oow.pd;self=virtual;opp=full' },
  ])('B0 rejects invalid Swiss bye score keys %j', (scores) => {
    const stage = item('qualifying', '預賽', 'swiss', null);
    expect(parseStagePlanDraft(JSON.stringify({
      divisionId: '20000000-0000-4000-8000-000000000001',
      expectedRevision: 4,
      stages: [{ ...stage, config: { ...stage.config, ...scores } }],
    }))).toMatchObject({ ok: false });
  });

  it.each(['round_robin', 'swiss', 'single_elim', 'double_elim', 'group_double_elim'] as const)(
    'checks and stores the optional forfeiting score for %s',
    (format) => {
      const stage = item('qualifying', '預賽', format, 4);
      const parse = (forfeitWinScore: number | undefined, forfeitLoseScore: unknown) => parseStagePlanDraft(JSON.stringify({
        divisionId: '20000000-0000-4000-8000-000000000001',
        expectedRevision: 4,
        stages: [{ ...stage, config: { ...stage.config, pointsToWin: 13, forfeitWinScore, forfeitLoseScore } }],
      }));

      for (const [win, max] of [[undefined, 12], [7, 6]] as const) {
        for (const lose of [0, max]) {
          const result = parse(win, lose);
          if (!result.ok) throw new Error(result.error);
          const config = result.value.stages[0].config;
          expect(config.forfeitLoseScore).toBe(lose);
          if (lose === 0) expect(toStoredConfig(config)).not.toHaveProperty('forfeitLoseScore');
          else expect(toStoredConfig(config)).toHaveProperty('forfeitLoseScore', lose);
        }
        for (const lose of [max + 1, -1, 2.5, '3', null, true]) {
          expect(parse(win, lose)).toMatchObject({ ok: false });
        }
      }
    },
  );

  it('preserves the stored JSON bytes for legacy stages with and without a winning score override', () => {
    const configs = [
      '{"format":"single_elim","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"placementScope":4}',
      '{"format":"single_elim","pointsToWin":13,"forfeitWinScore":7,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"placementScope":4}',
    ];
    const original = draft(configs.map((json, index) => ({
      ...item(`stage-${index}`, '決賽', 'single_elim', null),
      existingStageId: `20000000-0000-4000-8000-00000000000${index + 2}`,
      config: JSON.parse(json),
    })));
    original.divisionId = '20000000-0000-4000-8000-000000000001';
    const result = parseStagePlanDraft(JSON.stringify(original));
    if (!result.ok) throw new Error(result.error);
    expect(result.value.stages.map(({ config }) => JSON.stringify(toStoredConfig(config)))).toEqual(configs);
  });

  it.each(['round_robin', 'swiss', 'single_elim', 'double_elim', 'group_double_elim'] as const)(
    'checks the optional forfeit win score for %s',
    (format) => {
      const stage = item('qualifying', '預賽', format, 4);
      const final = item('final', '決賽', 'single_elim', null);
      const parse = (score: unknown) => parseStagePlanDraft(JSON.stringify({
        divisionId: '20000000-0000-4000-8000-000000000001',
        expectedRevision: 4,
        stages: [{ ...stage, config: { ...stage.config, forfeitWinScore: score } }, final],
      }));
      expect(parse(7)).toMatchObject({ ok: true, value: { stages: [
        { config: { format, forfeitWinScore: 7 } }, { config: { format: 'single_elim' } },
      ] } });
      for (const score of [0, '7', 14, null, 7.5]) expect(parse(score)).toMatchObject({ ok: false });
    },
  );

  it('accepts the exact serialized draft shape', () => {
    const plan = createStagePlanPreset(
      'qualifying-final',
      '20000000-0000-4000-8000-000000000001',
      4,
      8,
    );

    expect(parseStagePlanDraft(JSON.stringify(plan))).toEqual({ ok: true, value: plan });
  });

  it('defaults missing S9a keys for new plans but preserves them on an existing legacy stage', () => {
    const plan = createStagePlanPreset(
      'qualifying-final',
      '20000000-0000-4000-8000-000000000001',
      4,
      8,
    );
    const newQualifying = { ...plan.stages[0], config: { ...plan.stages[0].config } };
    delete newQualifying.config.groupMethod;
    delete newQualifying.config.sameUnit;

    const parsedNew = parseStagePlanDraft(JSON.stringify({ ...plan, stages: [newQualifying, plan.stages[1]] }));
    expect(parsedNew.ok).toBe(true);
    if (parsedNew.ok) {
      expect(parsedNew.value.stages[0].config).toMatchObject({
        groupMethod: 'random',
        sameUnit: 'separate',
      });
    }

    const legacy = item('legacy', '舊預賽', 'round_robin', 4);
    legacy.existingStageId = '20000000-0000-4000-8000-000000000009';
    delete legacy.config.groupMethod;
    delete legacy.config.sameUnit;
    const parsedLegacy = parseStagePlanDraft(JSON.stringify({ ...plan, stages: [legacy, plan.stages[1]] }));
    expect(parsedLegacy.ok).toBe(true);
    if (parsedLegacy.ok) {
      expect(parsedLegacy.value.stages[0].config).not.toHaveProperty('groupMethod');
      expect(parsedLegacy.value.stages[0].config).not.toHaveProperty('sameUnit');
    }
  });

  it('defaults S9b on new stages, preserves its absence on legacy stages, and rejects invalid values', () => {
    const added = item('new-final', '新決賽', 'single_elim', null);
    delete added.config.pairingRule;
    const validDivisionDraft = { ...draft([added]), divisionId: '20000000-0000-4000-8000-000000000001' };
    const parsedNew = parseStagePlanDraft(JSON.stringify(validDivisionDraft));
    expect(parsedNew.ok).toBe(true);
    if (parsedNew.ok) expect(parsedNew.value.stages[0]?.config.pairingRule).toBe('avoid-v1');

    const legacy = item('old-final', '舊決賽', 'single_elim', null);
    legacy.existingStageId = '20000000-0000-4000-8000-000000000009';
    delete legacy.config.pairingRule;
    const parsedLegacy = parseStagePlanDraft(JSON.stringify({ ...draft([legacy]), divisionId: validDivisionDraft.divisionId }));
    expect(parsedLegacy.ok).toBe(true);
    if (parsedLegacy.ok) {
      expect(parsedLegacy.value.stages[0]?.config).not.toHaveProperty('pairingRule');
    }

    const invalid = { ...added, config: { ...added.config, pairingRule: 'avoid-v2' } };
    expect(parseStagePlanDraft(JSON.stringify({ ...validDivisionDraft, stages: [invalid] })).ok).toBe(false);
  });

  it('defaults random pairing for a non-power-of-two elimination receiver and validates its bye choice', () => {
    const source = item('groups', '分組預賽', 'round_robin', 6);
    source.config.groupCount = 3;
    const final = item('final', '決賽', 'single_elim', null);
    const plan = {
      ...draft([source, final]),
      divisionId: '20000000-0000-4000-8000-000000000001',
    };
    const parsed = parseStagePlanDraft(JSON.stringify(plan));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.stages[1].config.pairingRule).toBe('draw-v1');
    expect(buildStagePlanPreview(parsed.value, 12).errors).toEqual([
      expect.objectContaining({ clientKey: 'final', field: 'byeRule' }),
    ]);
    parsed.value.stages[1].config.byeRule = 'fill-best-next';
    expect(buildStagePlanPreview(parsed.value, 12).valid).toBe(true);

    parsed.value.stages[1].config.pairingRule = 'draw-v1';
    parsed.value.stages[1].config.byeRule = 'draw';
    expect(buildStagePlanPreview(parsed.value, 12).valid).toBe(true);

    source.config.groupCount = 1;
    const invalid = parseStagePlanDraft(JSON.stringify({ ...plan, stages: [source, {
      ...final, config: { ...final.config, pairingRule: 'draw-v1' },
    }] }));
    expect(invalid.ok).toBe(true);
    if (invalid.ok) expect(buildStagePlanPreview(invalid.value, 12).errors).toEqual([
      expect.objectContaining({ clientKey: 'final', field: 'pairingRule' }),
    ]);
  });

  it('accepts the exact group double-elimination shape, defaults pairing only for new stages, and rejects grandFinal', () => {
    const added = item('new-groups', '分組雙敗', 'group_double_elim', null);
    delete added.config.pairingRule;
    const plan = {
      ...draft([added]),
      divisionId: '20000000-0000-4000-8000-000000000001',
    };

    const parsedNew = parseStagePlanDraft(JSON.stringify(plan));
    expect(parsedNew.ok).toBe(true);
    if (parsedNew.ok) {
      expect(parsedNew.value.stages[0]?.config).toMatchObject({
        format: 'group_double_elim',
        groupCount: 2,
        groupMethod: 'random',
        sameUnit: 'separate',
        placementRule: 'band',
        tieMode: 'playoff',
        placementScope: 2,
        pairingRule: 'avoid-v1',
      });
    }

    const legacy = item('old-groups', '既有分組雙敗', 'group_double_elim', null);
    legacy.existingStageId = '20000000-0000-4000-8000-000000000009';
    delete legacy.config.pairingRule;
    const parsedLegacy = parseStagePlanDraft(
      JSON.stringify({ ...plan, stages: [legacy] }),
    );
    expect(parsedLegacy.ok).toBe(true);
    if (parsedLegacy.ok) {
      expect(parsedLegacy.value.stages[0]?.config).not.toHaveProperty('pairingRule');
    }

    const withGrandFinal = {
      ...added,
      config: { ...added.config, grandFinal: 'none' },
    };
    expect(
      parseStagePlanDraft(JSON.stringify({ ...plan, stages: [withGrandFinal] })).ok,
    ).toBe(false);
  });

  it.each(['groupCount', 'groupMethod', 'sameUnit', 'placementRule', 'tieMode', 'placementScope'] as const)(
    'requires %s in a group double-elimination config',
    (field) => {
      const added = item('groups', '分組雙敗', 'group_double_elim', null);
      const config: Record<string, unknown> = { ...added.config };
      delete config[field];
      const plan = {
        ...draft([{ ...added, config: config as unknown as typeof added.config }]),
        divisionId: '20000000-0000-4000-8000-000000000001',
      };

      expect(parseStagePlanDraft(JSON.stringify(plan)).ok).toBe(false);
    },
  );

  it.each([1, 3, 5, 6, 7, 8] as const)(
    'accepts single-elimination placement scope %i in the stage-plan wire shape',
    (placementScope) => {
      const final = item('final', '決賽', 'single_elim', null);
      final.config.placementScope = placementScope;
      const plan = {
        ...draft([final]),
        divisionId: '20000000-0000-4000-8000-000000000001',
      };

      expect(parseStagePlanDraft(JSON.stringify(plan))).toEqual({ ok: true, value: plan });
    },
  );

  it.each([1, 3, 5, 6, 7, 8] as const)(
    'accepts new double-elimination placement scope %i in the stage-plan wire shape',
    (placementScope) => {
      const final = item('final', '決賽', 'double_elim', null);
      final.config.placementScope = placementScope;

      const plan = {
        ...draft([final]),
        divisionId: '20000000-0000-4000-8000-000000000001',
      };
      const parsed = parseStagePlanDraft(JSON.stringify(plan));
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(parsed.value.stages[0]?.config.placementRule).toBe('band');
    },
  );

  it('adds band and playoff defaults to a new double-elimination stage', () => {
    const final = item('final', '決賽', 'double_elim', null);
    delete final.config.placementRule;
    delete final.config.tieMode;
    final.config.placementScope = 6;
    const plan = {
      ...draft([final]),
      divisionId: '20000000-0000-4000-8000-000000000001',
    };

    const parsed = parseStagePlanDraft(JSON.stringify(plan));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.stages[0]?.config).toMatchObject({
        placementRule: 'band',
        tieMode: 'playoff',
      });
    }
  });

  it('keeps existing double-elimination plans on their legacy scope choices', () => {
    const final = item('final', '舊決賽', 'double_elim', null);
    final.existingStageId = '20000000-0000-4000-8000-000000000009';
    delete final.config.placementRule;
    delete final.config.tieMode;
    final.config.placementScope = 4;
    const plan = {
      ...draft([final]),
      divisionId: '20000000-0000-4000-8000-000000000001',
    };

    expect(parseStagePlanDraft(JSON.stringify(plan))).toEqual({ ok: true, value: plan });
    final.config.placementScope = 3;
    expect(parseStagePlanDraft(JSON.stringify({ ...plan, stages: [final] })).ok).toBe(false);
  });

  it.each([
    ['unknown top-level field', { extra: true }],
    ['negative revision', { expectedRevision: -1 }],
    ['wrong division id', { divisionId: 'not-a-uuid' }],
  ])('rejects %s', (_label, override) => {
    const plan = createStagePlanPreset(
      'qualifying-final',
      '20000000-0000-4000-8000-000000000001',
      4,
      8,
    );

    expect(parseStagePlanDraft(JSON.stringify({ ...plan, ...override }))).toEqual({
      ok: false,
      error: '階段規劃資料不正確，請重新整理後再試一次。',
    });
  });

  it('rejects malformed or extra config fields instead of defaulting them', () => {
    const plan = createStagePlanPreset(
      'qualifying-final',
      '20000000-0000-4000-8000-000000000001',
      4,
      8,
    );
    const config = { ...plan.stages[0].config, pointsToWin: '13', surprise: true };
    const stages = [{ ...plan.stages[0], config }, plan.stages[1]];

    expect(parseStagePlanDraft(JSON.stringify({ ...plan, stages }))).toEqual({
      ok: false,
      error: '階段規劃資料不正確，請重新整理後再試一次。',
    });
  });

  it('rejects oversized wire payloads before parsing', () => {
    expect(parseStagePlanDraft(' '.repeat(65_537))).toEqual({
      ok: false,
      error: '階段規劃資料過大，請減少階段數量後再試一次。',
    });
  });
});

it('preserves a custom forfeit win score, omits the default, and reports an error if the target drops below it', () => {
  const stage = item('final', '決賽', 'single_elim', null);
  const planAt = (pointsToWin: number, forfeitWinScore: number) => buildStagePlanPreview(draft([
    { ...stage, config: { ...stage.config, pointsToWin, forfeitWinScore } },
  ]), 4);

  const custom = planAt(13, 7);
  expect(custom.valid).toBe(true);
  expect(readStageConfig(toStoredConfig(custom.stages[0].config), 'single_elim').forfeitWinScore).toBe(7);

  const atTarget = planAt(13, 13);
  expect(atTarget.valid).toBe(true);
  expect(atTarget.stages[0].config).not.toHaveProperty('forfeitWinScore');

  const below = planAt(6, 7);
  expect(below.errors).toContainEqual({
    clientKey: 'final', field: 'forfeitWinScore', message: '「棄權勝方分數」必須是 1 到 6 之間的整數。',
  });
  expect(below.stages[0].config.forfeitWinScore).toBe(7);
});

const rankingDraft = (stages: StagePlanItem[]) => ({
  ...draft(stages),
  divisionId: '20000000-0000-4000-8000-000000000001',
});

describe('parseStagePlanDraft — #19 ranking keys', () => {
  it('accepts the keys each format may carry and keeps their values', () => {
    const qualifying = item('qualifying', '預賽', 'round_robin', 4);
    qualifying.config = { ...qualifying.config, tiebreakRule: 'h2h-diff-v1', crossGroupRule: 'manual' };
    const final = item('final', '決賽', 'single_elim', null);
    const parsed = parseStagePlanDraft(JSON.stringify(rankingDraft([qualifying, final])));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.stages[0].config).toMatchObject({
      tiebreakRule: 'h2h-diff-v1', crossGroupRule: 'manual',
    });
    expect(parsed.value.stages[1].config.finalRankingRule).toBe('bands-v1');
  });

  it('rejects unknown values and keys on a format that cannot carry them', () => {
    const bad = item('qualifying', '預賽', 'round_robin', null);
    bad.config = { ...bad.config, tiebreakRule: 'quotient-v1' as never };
    expect(parseStagePlanDraft(JSON.stringify(rankingDraft([bad]))).ok).toBe(false);

    const elim = item('final', '決賽', 'single_elim', null);
    elim.config = { ...elim.config, tiebreakRule: 'h2h-ratio-v1' };
    expect(parseStagePlanDraft(JSON.stringify(rankingDraft([elim]))).ok).toBe(false);

    const groups = item('groups', '分組雙敗', 'group_double_elim', 4);
    groups.config = { ...groups.config, finalRankingRule: 'bands-v1' };
    expect(parseStagePlanDraft(JSON.stringify(rankingDraft([groups]))).ok).toBe(false);
  });
});

describe('parseStagePlanDraft — #67 Swiss ranking', () => {
  it('a new Swiss stage carries the FIPJP default and round-trips', () => {
    const swiss = item('swiss', '瑞士制', 'swiss', null);
    expect(swiss.config.tiebreakRule).toBe('swiss-v3:ow.oow.pd;end=playoff');
    const parsed = parseStagePlanDraft(JSON.stringify(rankingDraft([swiss])));
    expect(parsed.ok && parsed.value.stages[0].config.tiebreakRule).toBe('swiss-v3:ow.oow.pd;end=playoff');
  });

  it('accepts diff-v1 and a custom string on Swiss', () => {
    for (const rule of ['diff-v1', 'swiss-v1:ow.prog;self=virtual;opp=none'] as const) {
      const swiss = item('swiss', '瑞士制', 'swiss', null);
      swiss.config = { ...swiss.config, tiebreakRule: rule };
      const parsed = parseStagePlanDraft(JSON.stringify(rankingDraft([swiss])));
      expect(parsed.ok && parsed.value.stages[0].config.tiebreakRule).toBe(rule);
    }
  });

  it('rejects a head-to-head rule on Swiss and a swiss-v1 string on round robin', () => {
    const swiss = item('swiss', '瑞士制', 'swiss', null);
    swiss.config = { ...swiss.config, tiebreakRule: 'h2h-ratio-v1' };
    expect(parseStagePlanDraft(JSON.stringify(rankingDraft([swiss]))).ok).toBe(false);

    const bad = item('swiss', '瑞士制', 'swiss', null);
    bad.config = { ...bad.config, tiebreakRule: 'swiss-v1:ow.ow;self=zero;opp=full' as never };
    expect(parseStagePlanDraft(JSON.stringify(rankingDraft([bad]))).ok).toBe(false);

    const league = item('league', '循環賽', 'round_robin', null);
    league.config = { ...league.config, tiebreakRule: 'swiss-v1:ow;self=zero;opp=full' as never };
    expect(parseStagePlanDraft(JSON.stringify(rankingDraft([league]))).ok).toBe(false);
  });
});
