import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StageConfig, StageFormat } from '@/lib/engine';
import { configuredSwissByeScore, NEW_SWISS_ORDER_RULE } from '@/lib/engine/tiebreak-order';

import {
  acceptsNewPairing,
  defaultPairingRule,
  DOUBLE_ELIM_PLACEMENT_SCOPES,
  FIELD_LABELS,
  PLACEMENT_SCOPES,
  formatClock,
  graphAffectingStageConfigChanged,
  parseClock,
  readStageConfig,
  defaultStageConfig,
  toStoredConfig,
  validateStageConfig,
  validateStageInput,
} from './config';
import { buildStagePlanPreview, parseStagePlanDraft } from './stage-plan';

const cycleFeature = vi.hoisted(() => ({ enabled: false }));

vi.mock(import('@/lib/engine/round-robin-cycles'), async (importOriginal) => ({
  ...await importOriginal(),
  get ROUND_ROBIN_CYCLES_ENABLED() { return cycleFeature.enabled; },
}));

/** A complete, valid payload; each test overrides only the field it is about. */
function payload(overrides: Record<string, unknown> = {}) {
  return {
    name: '預賽',
    format: 'round_robin',
    pointsToWin: '11',
    groupCount: '3',
    roundCount: '',
    grandFinal: '',
    placementScope: '',
    advanceCount: '6',
    timeMode: 'ends',
    minutes: '',
    endsLimit: '5',
    minutesPerEnd: '8',
    bufferMinutes: '10',
    ...overrides,
  };
}

function groupDoublePayload(overrides: Record<string, unknown> = {}) {
  return payload({
    format: 'group_double_elim',
    groupCount: '2',
    groupMethod: 'random',
    sameUnit: 'separate',
    placementRule: 'band',
    tieMode: 'playoff',
    placementScope: '2',
    advanceCount: '4',
    ...overrides,
  });
}

const MIDDLE = { entrantCount: 12, isLastStage: false };
const LAST = { entrantCount: 6, isLastStage: true };

describe('forfeit score configuration', () => {
  it.each(['round_robin', 'swiss', 'single_elim', 'double_elim', 'group_double_elim'] as const)(
    'validates both scores for %s before storage', (format) => {
      const config = { ...defaultStageConfig(format), forfeitWinScore: 7 };
      if (format === 'group_double_elim') config.advanceCount = 4;
      const context = format === 'group_double_elim' ? MIDDLE : LAST;
      for (const score of [0, 6]) {
        const result = validateStageConfig('比賽', { ...config, forfeitLoseScore: score }, context);
        if (!result.ok) throw new Error(result.error);
        expect(result.value.config.forfeitLoseScore).toBe(score === 0 ? undefined : 6);
      }
      for (const score of [-1, 7, 8, 2.5, '3']) {
        expect(validateStageConfig('比賽', { ...config, forfeitLoseScore: score as number }, context)).toEqual({
          ok: false, field: 'forfeitLoseScore', error: '「棄權方分數」必須是 0 到 6 之間的整數。',
        });
      }
    },
  );

  it.each(['7', null, false, 0, -1, 7.5, Infinity, NaN, 14, 2 ** 53])('drops a stored winning score of %s', (score) => {
    const config = readStageConfig({ pointsToWin: 13, forfeitWinScore: score, forfeitLoseScore: 12 }, 'single_elim');
    expect(config).not.toHaveProperty('forfeitWinScore');
    expect(config.forfeitLoseScore).toBe(12);
  });

  it.each(['3', null, true, -1, 2.5, Infinity, NaN, 7, 8, 2 ** 53])('drops a stored forfeiting score of %s', (score) => {
    const config = readStageConfig({ pointsToWin: 13, forfeitWinScore: 7, forfeitLoseScore: score }, 'single_elim');
    expect(config.forfeitWinScore).toBe(7);
    expect(config).not.toHaveProperty('forfeitLoseScore');
  });

  it.each([0, 6])('normalizes and stores a valid forfeiting score of %s', (score) => {
    const config = readStageConfig({ pointsToWin: 13, forfeitWinScore: 7, forfeitLoseScore: score }, 'single_elim');
    expect(config.forfeitLoseScore).toBe(score);
    if (score === 0) expect(toStoredConfig(config)).not.toHaveProperty('forfeitLoseScore');
    else expect(toStoredConfig(config)).toHaveProperty('forfeitLoseScore', score);
  });
});

describe('B1 Swiss v3 bye score config', () => {
  const config: StageConfig = { ...defaultStageConfig('swiss'), tiebreakRule: NEW_SWISS_ORDER_RULE };

  it.each([[13, 7], [11, 6], [1, 0], [2, 1]])('defaults to %i:%i', (pointsToWin, against) => {
    const read = readStageConfig({ ...config, pointsToWin }, 'swiss');
    expect(configuredSwissByeScore(pointsToWin, read)).toEqual({ for: pointsToWin, against });
  });

  it.each([0, 14, 7.5, '7', null])('rejects and drops an invalid bye win score of %s', (byeWinScore) => {
    const draft = { ...config, byeWinScore: byeWinScore as number, byeLoseScore: 12 };
    expect(validateStageConfig('比賽', draft, LAST)).toEqual({
      ok: false, field: 'byeWinScore', error: '「輪空得分」必須是 1 到 13 之間的整數。',
    });
    expect(readStageConfig(draft, 'swiss')).not.toHaveProperty('byeWinScore');
    expect(readStageConfig(draft, 'swiss').byeLoseScore).toBe(12);
  });

  it.each([-1, 5, 6, 2.5, '3'])('rejects and drops a bye loss score of %s when the bye win score is 5', (byeLoseScore) => {
    const draft = { ...config, byeWinScore: 5, byeLoseScore: byeLoseScore as number };
    expect(validateStageConfig('比賽', draft, LAST)).toEqual({
      ok: false, field: 'byeLoseScore', error: '「輪空失分」必須是 0 到 4 之間的整數。',
    });
    expect(readStageConfig(draft, 'swiss')).not.toHaveProperty('byeLoseScore');
  });

  it.each([[13, 7], [5, 4]])('drops explicit defaults from %i:%i', (byeWinScore, byeLoseScore) => {
    const draft = { ...config, byeWinScore, byeLoseScore };
    const normalized = validateStageConfig('比賽', draft, LAST);
    if (!normalized.ok) throw new Error(normalized.error);
    expect(normalized.value.config).not.toHaveProperty('byeLoseScore');
    const stored = toStoredConfig(draft);
    expect(stored).not.toHaveProperty('byeLoseScore');
    if (byeWinScore === 13) expect(stored).not.toHaveProperty('byeWinScore');
    else expect(stored).toHaveProperty('byeWinScore', byeWinScore);
  });

  it.each([
    defaultStageConfig('round_robin'),
    { ...config, tiebreakRule: 'swiss-v2:ow.oow.pd;self=virtual;opp=full' } as const,
    { ...config, tiebreakRule: undefined },
  ])('drops both keys for $format with rule $tiebreakRule', (base) => {
    const draft = { ...base, byeWinScore: 11, byeLoseScore: 5 };
    const normalized = validateStageConfig('比賽', draft, LAST);
    if (!normalized.ok) throw new Error(normalized.error);
    for (const value of [toStoredConfig(draft), readStageConfig(draft, draft.format), normalized.value.config]) {
      expect(value).not.toHaveProperty('byeWinScore');
      expect(value).not.toHaveProperty('byeLoseScore');
    }
  });
});

function parseCycleDraft(config: unknown) {
  return parseStagePlanDraft(JSON.stringify({
    divisionId: '20000000-0000-4000-8000-000000000001',
    expectedRevision: 0,
    stages: [{ clientKey: 'final', existingStageId: null, name: '決賽', config }],
  }));
}

describe.each([false, true])('cycleCount with feature enabled = %j', (enabled) => {
  beforeEach(() => { cycleFeature.enabled = enabled; });
  afterEach(() => { cycleFeature.enabled = false; });

  it.each([1, 2, 3, 4, 0, 5, -1, 2.5, '2', null])('checks %j at each entry point', (cycleCount) => {
    const config = { ...defaultStageConfig('round_robin'), cycleCount };
    const form = validateStageInput(payload({ cycleCount, groupCount: '1', advanceCount: '' }), LAST);
    const draft = parseCycleDraft(config);
    const read = readStageConfig(config, 'round_robin');
    const usesExtraCycles = [2, 3, 4].some((n) => n === cycleCount);
    const accepted = cycleCount === 1 || (enabled && usesExtraCycles);

    if (!accepted) {
      expect(form).toEqual({
        ok: false,
        field: 'cycleCount',
        error: usesExtraCycles
          ? '「循環次數」目前只能設定為 1。'
          : '「循環次數」必須是 1 到 4 之間的整數。',
      });
      expect(draft).toEqual({ ok: false, error: '階段規劃資料不正確，請重新整理後再試一次。' });
      expect(read).not.toHaveProperty('cycleCount');
      return;
    }

    if (!form.ok) throw new Error(form.error);
    if (!draft.ok) throw new Error(draft.error);
    expect(draft.value.stages[0].config.cycleCount).toBe(cycleCount);
    if (cycleCount === 1) {
      expect(read).not.toHaveProperty('cycleCount');
      expect(form.value.config).not.toHaveProperty('cycleCount');
    } else {
      expect(read.cycleCount).toBe(cycleCount);
      expect(form.value.config.cycleCount).toBe(cycleCount);
    }

    const roundTrip = validateStageConfig('決賽', read, LAST);
    if (!roundTrip.ok) throw new Error(roundTrip.error);
    const stored = toStoredConfig(roundTrip.value.config);
    if (cycleCount === 1) expect(stored).not.toHaveProperty('cycleCount');
    else expect(stored).toHaveProperty('cycleCount', cycleCount);
  });

  it.each<StageFormat>(['swiss', 'single_elim', 'double_elim', 'group_double_elim'])(
    'rejects the key for %s and omits it when reading or writing', (format) => {
      const config = defaultStageConfig(format);
      expect(parseCycleDraft(config).ok).toBe(true);
      for (const cycleCount of [1, 2]) {
        expect(validateStageInput(payload({ format, cycleCount }), MIDDLE)).toEqual({
          ok: false, field: 'cycleCount', error: '「循環次數」只適用於循環賽。',
        });
        const contaminated = { ...config, cycleCount };
        expect(parseCycleDraft(contaminated).ok).toBe(false);
        expect(readStageConfig(contaminated, format)).not.toHaveProperty('cycleCount');
        expect(toStoredConfig(contaminated)).not.toHaveProperty('cycleCount');
        expect(graphAffectingStageConfigChanged(config, contaminated)).toBe(false);
      }
    },
  );

  it('strips an explicit single cycle on write and distinguishes extra cycles in the graph', () => {
    const config = defaultStageConfig('round_robin');
    const one = { ...config, cycleCount: 1 };
    const two = { ...config, cycleCount: 2 };
    expect(toStoredConfig(one)).toEqual(toStoredConfig(config));
    if (enabled) expect(toStoredConfig(two)).toHaveProperty('cycleCount', 2);
    else expect(toStoredConfig(two)).toEqual(toStoredConfig(config));
    expect(graphAffectingStageConfigChanged(config, one)).toBe(false);
    expect(graphAffectingStageConfigChanged(one, two)).toBe(true);
  });

  it('uses the validated cycle setting in the grouped stage preview', () => {
    const cycleCount = enabled ? 2 : 1;
    const draft = parseCycleDraft({ ...defaultStageConfig('round_robin'), groupCount: 2, cycleCount });
    if (!draft.ok) throw new Error(draft.error);
    const preview = buildStagePlanPreview(draft.value, 9);
    expect(preview.errors).toEqual([]);
    expect(preview.stages[0]).toMatchObject({ matchCount: 16 * cycleCount, totalRounds: 5 * cycleCount });
  });
});

describe('validateStageInput', () => {
  it('offers every integer placement scope from 1 to 8', () => {
    expect(PLACEMENT_SCOPES).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(DOUBLE_ELIM_PLACEMENT_SCOPES).toEqual([2, 4, 8]);
  });

  it('accepts a round-robin qualifying stage', () => {
    const result = validateStageInput(payload(), MIDDLE);

    expect(result).toEqual({
      ok: true,
      value: {
        name: '預賽',
        format: 'round_robin',
        config: {
          format: 'round_robin',
          pointsToWin: 11,
          time: { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 },
          groupCount: 3,
          groupMethod: 'random',
          sameUnit: 'separate',
          pairingRule: 'avoid-v1',
          advanceCount: 6,
          // #19 new-stage defaults; not the last stage, so no final ranking.
          tiebreakRule: 'rr-v1:rpt.rpr.rpd.rpf;end=playoff',
          crossGroupRule: 'stats-v1',
        },
      },
    });
  });

  it('treats advanceCount as the stage-wide total: two groups sending one each is 2 (C-10)', () => {
    const perGroupOne = validateStageInput(payload({ groupCount: '2', advanceCount: '2' }), MIDDLE);
    expect(perGroupOne.ok).toBe(true);

    const onlyOne = validateStageInput(payload({ groupCount: '2', advanceCount: '1' }), MIDDLE);
    expect(onlyOne.ok).toBe(false);
    if (onlyOne.ok) return;
    expect(onlyOne.field).toBe('advanceCount');
  });

  it('refuses a round robin with zero groups, naming the field', () => {
    const result = validateStageInput(payload({ groupCount: '0' }), MIDDLE);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('groupCount');
    expect(result.error).toContain(FIELD_LABELS.groupCount);
  });

  it('refuses more groups than the field can fill with two teams each', () => {
    const result = validateStageInput(payload({ groupCount: '7' }), MIDDLE);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('groupCount');
    expect(result.error).toContain('最多 6 組');
  });

  it('accepts the two new round-robin draw settings and rejects unknown values', () => {
    const configured = validateStageInput(
      payload({ groupMethod: 'seed', sameUnit: 'allow' }),
      MIDDLE,
    );
    expect(configured.ok).toBe(true);
    if (configured.ok) {
      expect(configured.value.config).toMatchObject({ groupMethod: 'seed', sameUnit: 'allow' });
    }

    const badMethod = validateStageInput(payload({ groupMethod: 'by_name' }), MIDDLE);
    expect(badMethod).toMatchObject({ ok: false, field: 'groupMethod' });
    const badUnit = validateStageInput(payload({ sameUnit: 'mix' }), MIDDLE);
    expect(badUnit).toMatchObject({ ok: false, field: 'sameUnit' });
  });

  it('accepts the closed group double-elimination config and keeps the shared score and time fields', () => {
    const result = validateStageInput(
      groupDoublePayload({
        groupCount: '3',
        groupMethod: 'seed',
        sameUnit: 'allow',
        tieMode: 'tie',
        placementScope: '3',
        advanceCount: '6',
        timeMode: 'timed',
        minutes: '30',
        bufferMinutes: '5',
      }),
      MIDDLE,
    );

    expect(result).toEqual({
      ok: true,
      value: {
        name: '預賽',
        format: 'group_double_elim',
        config: {
          format: 'group_double_elim',
          pointsToWin: 11,
          time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
          groupCount: 3,
          groupMethod: 'seed',
          sameUnit: 'allow',
          pairingRule: 'avoid-v1',
          placementRule: 'band',
          tieMode: 'tie',
          placementScope: 3,
          advanceCount: 6,
          crossGroupRule: 'stats-v1',
        },
      },
    });
  });

  it.each([
    ['groupCount', { groupCount: '1' }],
    ['groupMethod', { groupMethod: '' }],
    ['sameUnit', { sameUnit: '' }],
    ['placementRule', { placementRule: '' }],
    ['tieMode', { tieMode: '' }],
    ['placementScope', { placementScope: '' }],
  ] as const)('requires group double-elimination field %s', (field, override) => {
    expect(validateStageInput(groupDoublePayload(override), MIDDLE)).toMatchObject({
      ok: false,
      field,
    });
  });

  it('rejects group double elimination grand-final settings and unsupported field values', () => {
    expect(validateStageInput(groupDoublePayload({ grandFinal: 'none' }), MIDDLE)).toMatchObject({
      ok: false,
      field: 'grandFinal',
      error: '分組雙敗淘汰不使用「冠軍賽」設定。',
    });
    expect(validateStageInput(groupDoublePayload({ groupMethod: 'manual' }), MIDDLE)).toMatchObject({
      ok: false,
      field: 'groupMethod',
    });
    expect(validateStageInput(groupDoublePayload({ sameUnit: 'mix' }), MIDDLE)).toMatchObject({
      ok: false,
      field: 'sameUnit',
    });
    expect(validateStageInput(groupDoublePayload({ placementRule: 'seeded' }), MIDDLE)).toMatchObject({
      ok: false,
      field: 'placementRule',
    });
    expect(validateStageInput(groupDoublePayload({ tieMode: 'seed' }), MIDDLE)).toMatchObject({
      ok: false,
      field: 'tieMode',
    });
  });

  it('requires at least two groups with two entrants each and caps scope at the smallest group size', () => {
    expect(validateStageInput(groupDoublePayload({ groupCount: '1' }), MIDDLE)).toMatchObject({
      ok: false,
      field: 'groupCount',
    });
    expect(validateStageInput(groupDoublePayload({ groupCount: '7' }), MIDDLE)).toMatchObject({
      ok: false,
      field: 'groupCount',
      error: expect.stringContaining('最多 6 組'),
    });
    expect(
      validateStageInput(groupDoublePayload({ groupCount: '3', placementScope: '5' }), MIDDLE),
    ).toMatchObject({ ok: false, field: 'placementScope' });
  });

  it('validates group advancement as a divisible total within each group scope', () => {
    expect(
      validateStageInput(groupDoublePayload({ groupCount: '3', advanceCount: '4' }), MIDDLE),
    ).toMatchObject({
      ok: false,
      field: 'advanceCount',
      error: expect.stringContaining('必須能被 3 組整除'),
    });
    expect(
      validateStageInput(groupDoublePayload({ advanceCount: '6' }), MIDDLE),
    ).toMatchObject({
      ok: false,
      field: 'advanceCount',
      error: expect.stringContaining('每組晉級 3 隊'),
    });
  });

  it('does not allow a group advancement cut through a tied placement band', () => {
    const cut = validateStageInput(
      groupDoublePayload({
        placementScope: '8',
        tieMode: 'tie',
        advanceCount: '10',
      }),
      { entrantCount: 16, isLastStage: false },
    );

    expect(cut).toMatchObject({
      ok: false,
      field: 'advanceCount',
      error: expect.stringContaining('每組晉級 5 隊會切在並列的第 5–6 名中間'),
    });

    const bandEnd = validateStageInput(
      groupDoublePayload({ placementScope: '8', tieMode: 'tie', advanceCount: '12' }),
      { entrantCount: 16, isLastStage: false },
    );
    expect(bandEnd.ok).toBe(true);
  });

  it('defaults the S9b marker for new stages and rejects unknown pairing rules', () => {
    const created = validateStageInput(payload(), MIDDLE);
    expect(created.ok).toBe(true);
    if (created.ok) expect(created.value.config.pairingRule).toBe('avoid-v1');

    expect(validateStageInput(payload({ pairingRule: 'avoid-v2' }), MIDDLE)).toMatchObject({
      ok: false,
      field: 'pairingRule',
      error: '請選擇「晉級配對規則」：「avoid-v1」。',
    });
  });

  it('defaults crossover only for a grouped source feeding an elimination stage', () => {
    const source = { ...defaultStageConfig('round_robin'), groupCount: 4, advanceCount: 8 };
    const context = { entrantCount: 8, isLastStage: true, sourceConfig: source, sourceEntrantCount: 16 };
    const final = payload({ format: 'single_elim', placementScope: '2', advanceCount: '' });
    const result = validateStageInput(final, context);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.config.pairingRule).toBe('crossover-v1');

    expect(validateStageInput({ ...final, pairingRule: 'draw-v1' }, context).ok).toBe(true);
    expect(validateStageInput({ ...final, pairingRule: 'draw-v1' }, LAST)).toMatchObject({
      ok: false, field: 'pairingRule',
    });
    expect(validateStageInput({ ...final, byeRule: 'draw' }, LAST)).toMatchObject({
      ok: false, field: 'byeRule',
    });
    expect(validateStageInput({ ...final, byeRule: 'draw' }, context)).toMatchObject({
      ok: false, field: 'byeRule',
    });

    const nonPowerSource = { ...source, advanceCount: 6 };
    const nonPowerContext = { ...context, entrantCount: 6, sourceConfig: nonPowerSource };
    expect(validateStageInput(final, nonPowerContext)).toMatchObject({ ok: false, field: 'byeRule' });
    const nonPowerDefault = validateStageInput({ ...final, byeRule: 'draw' }, nonPowerContext);
    expect(nonPowerDefault.ok).toBe(true);
    if (nonPowerDefault.ok) expect(nonPowerDefault.value.config.pairingRule).toBe('draw-v1');
    expect(validateStageInput({ ...final, pairingRule: 'crossover-v1', byeRule: 'draw' }, nonPowerContext))
      .toMatchObject({
        ok: false,
        field: 'pairingRule',
        error: expect.stringContaining('2 的次方'),
      });
  });

  it('offers only avoid-v1 after a group double elimination that sends every team on', () => {
    const source = {
      ...defaultStageConfig('group_double_elim'), groupCount: 2, placementScope: 2 as const, advanceCount: 8,
    };
    const final = payload({ format: 'single_elim', placementScope: '2', advanceCount: '' });
    const full = { entrantCount: 8, isLastStage: true, sourceConfig: source, sourceEntrantCount: 8 };

    expect(acceptsNewPairing('single_elim', full)).toBe(false);
    expect(defaultPairingRule('single_elim', full)).toBe('avoid-v1');
    const plain = validateStageInput(final, full);
    expect(plain.ok).toBe(true);
    if (plain.ok) expect(plain.value.config.pairingRule).toBe('avoid-v1');
    expect(validateStageInput({ ...final, pairingRule: 'avoid-v1' }, full).ok).toBe(true);
    for (const pairingRule of ['crossover-v1', 'draw-v1']) {
      expect(validateStageInput({ ...final, pairingRule }, full)).toMatchObject({
        ok: false, field: 'pairingRule',
      });
    }

    // One team short of everyone: the grouped rules apply as before.
    const partial = { ...full, sourceEntrantCount: 16 };
    expect(acceptsNewPairing('single_elim', partial)).toBe(true);
    expect(defaultPairingRule('single_elim', partial)).toBe('crossover-v1');

    // Without the source entrant count full advancement is not known.
    expect(acceptsNewPairing('single_elim', { ...full, sourceEntrantCount: null })).toBe(true);
  });

  it('keeps crossover and draw pairing after a round robin that sends every team on', () => {
    const source = { ...defaultStageConfig('round_robin'), groupCount: 2, advanceCount: 8 };
    const context = { entrantCount: 8, isLastStage: true, sourceConfig: source, sourceEntrantCount: 8 };
    expect(acceptsNewPairing('single_elim', context)).toBe(true);
    expect(defaultPairingRule('single_elim', context)).toBe('crossover-v1');
  });

  it('requires a feasible bye or fill rule for non-power-of-two grouped advancement', () => {
    const final = payload({ format: 'single_elim', placementScope: '2', advanceCount: '' });
    const source = { ...defaultStageConfig('round_robin'), groupCount: 3, advanceCount: 6 };
    const context = { entrantCount: 6, isLastStage: true, sourceConfig: source, sourceEntrantCount: 8 };
    expect(validateStageInput(final, context)).toMatchObject({ ok: false, field: 'byeRule' });
    expect(validateStageInput({ ...final, byeRule: 'draw' }, context).ok).toBe(true);
    expect(validateStageInput({ ...final, byeRule: 'fill-best-next' }, context)).toMatchObject({
      ok: false, field: 'byeRule', error: expect.stringContaining('第 3 名'),
    });
    expect(validateStageInput({ ...final, byeRule: 'fill-best-next' }, {
      ...context, sourceEntrantCount: 12,
    }).ok).toBe(true);

    const tooMany = { ...defaultStageConfig('round_robin'), groupCount: 6, advanceCount: 18 };
    for (const byeRule of ['draw', 'fill-best-next']) {
      expect(validateStageInput({ ...final, byeRule }, {
        entrantCount: 18, isLastStage: true, sourceConfig: tooMany, sourceEntrantCount: 30,
      })).toMatchObject({ ok: false, field: 'byeRule' });
    }
  });

  it('checks fill rank against grouped double-elimination placement scope', () => {
    const source = { ...defaultStageConfig('group_double_elim'), groupCount: 3, advanceCount: 6 };
    const final = payload({ format: 'double_elim', grandFinal: 'none', placementRule: 'band', placementScope: '2', byeRule: 'fill-best-next', advanceCount: '' });
    const context = { entrantCount: 6, isLastStage: true, sourceConfig: source, sourceEntrantCount: 12 };
    expect(validateStageInput(final, context)).toMatchObject({ ok: false, field: 'byeRule' });
    expect(validateStageInput(final, {
      ...context, sourceConfig: { ...source, placementScope: 3 as const },
    }).ok).toBe(true);
  });

  it('revalidates a stored pairing when its caller cannot provide the source stage', () => {
    const stored = { ...defaultStageConfig('single_elim'), pairingRule: 'draw-v1' as const, byeRule: 'draw' as const };
    expect(validateStageConfig('決賽', stored, { entrantCount: 6, isLastStage: true }).ok).toBe(true);
    expect(validateStageConfig('決賽', stored, { entrantCount: 6, isLastStage: true,
      sourceConfig: defaultStageConfig('swiss'),
    })).toMatchObject({ ok: false, field: 'pairingRule' });
  });

  it('refuses a Swiss stage with more rounds than the teams allow', () => {
    const result = validateStageInput(
      payload({ format: 'swiss', roundCount: '12', groupCount: '' }),
      MIDDLE,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('roundCount');
    expect(result.error).toContain(FIELD_LABELS.roundCount);
    expect(result.error).toContain('最多 11 輪');
  });

  it.each([3, 5, 7])('allows %i odd-team Swiss rounds, but rejects one more', (count) => {
    const context = { entrantCount: count, isLastStage: true };
    expect(validateStageInput(payload({ format: 'swiss', roundCount: String(count), advanceCount: '', groupCount: '' }), context).ok).toBe(true);
    const excessive = validateStageInput(payload({ format: 'swiss', roundCount: String(count + 1), advanceCount: '', groupCount: '' }), context);
    expect(excessive.ok).toBe(false);
    if (!excessive.ok) expect(excessive.field).toBe('roundCount');
  });

  it('allows exactly n-1 Swiss rounds', () => {
    const result = validateStageInput(
      payload({ format: 'swiss', roundCount: '11', groupCount: '' }),
      MIDDLE,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.config.roundCount).toBe(11);
    expect(result.value.config.groupCount).toBeUndefined();
  });

  it('skips the count-dependent rules when the entrant count is unknown', () => {
    const result = validateStageInput(payload({ format: 'swiss', roundCount: '20' }), {
      entrantCount: null,
      isLastStage: false,
    });

    expect(result.ok).toBe(true);
  });

  it('keeps only the fields the chosen format owns', () => {
    const result = validateStageInput(
      payload({ format: 'double_elim', grandFinal: 'reset', placementScope: '8' }),
      MIDDLE,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.config.grandFinal).toBe('reset');
    // `groupCount: '3'` is still in the payload and must not survive.
    expect(result.value.config.groupCount).toBeUndefined();
    expect(result.value.config.roundCount).toBeUndefined();
  });

  it('refuses an unknown grand-final mode', () => {
    const result = validateStageInput(
      payload({ format: 'double_elim', grandFinal: 'best_of_three' }),
      MIDDLE,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('grandFinal');
  });

  it.each(PLACEMENT_SCOPES)(
    'accepts single-elimination placement scope %i',
    (placementScope) => {
      const result = validateStageInput(
        payload({ format: 'single_elim', placementScope: String(placementScope) }),
        { entrantCount: 12, isLastStage: true },
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.config.placementScope).toBe(placementScope);
    },
  );

  it.each(
    [4, 5, 6, 8, 16].flatMap((entrantCount) =>
      PLACEMENT_SCOPES.map((placementScope) => [entrantCount, placementScope] as const),
    ),
  )('validates the placement range for a %i-team field and scope %i', (entrantCount, placementScope) => {
    const result = validateStageInput(
      payload({ format: 'single_elim', placementScope: String(placementScope) }),
      { entrantCount, isLastStage: true },
    );

    expect(result.ok).toBe(placementScope <= entrantCount);
    if (!result.ok) expect(result.field).toBe('placementScope');
  });

  it.each(PLACEMENT_SCOPES)('accepts new double-elimination placement scope %i', (placementScope) => {
    const result = validateStageInput(
      payload({ format: 'double_elim', grandFinal: 'single', placementScope: String(placementScope) }),
      { entrantCount: 12, isLastStage: true },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.config.placementScope).toBe(placementScope);
    expect(result.value.config.placementRule).toBe('band');
    expect(result.value.config.tieMode).toBe('playoff');
  });

  it('rejects a new double-elimination scope larger than the field', () => {
    const result = validateStageInput(
      payload({ format: 'double_elim', grandFinal: 'none', placementScope: '5' }),
      { entrantCount: 4, isLastStage: true },
    );

    expect(result).toMatchObject({ ok: false, field: 'placementScope' });
  });

  it('ignores placement scope for formats that do not own it', () => {
    const result = validateStageInput(payload({ placementScope: '8' }), MIDDLE);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.config.placementScope).toBeUndefined();
  });

  it('refuses a single-elimination placement scope outside 1 to 8', () => {
    const result = validateStageInput(
      payload({ format: 'single_elim', placementScope: '9' }),
      MIDDLE,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('placementScope');
    expect(result.error).toContain(FIELD_LABELS.placementScope);
  });

  it.each([1, 3, 5, 6, 7])('keeps legacy double-elimination scope %i restricted', (placementScope) => {
    const result = validateStageConfig(
      '舊決賽',
      {
        ...defaultStageConfig('double_elim'),
        placementRule: undefined,
        placementScope: placementScope as 1 | 3 | 5 | 6 | 7,
      },
      { ...MIDDLE, isLastStage: true },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('placementScope');
  });

  it('rejects double-elimination ties without the band rule', () => {
    const legacyConfig = defaultStageConfig('double_elim');
    delete legacyConfig.placementRule;
    const result = validateStageConfig(
      '舊決賽',
      { ...legacyConfig, tieMode: 'tie' },
      { entrantCount: 8, isLastStage: true },
    );

    expect(result).toMatchObject({
      ok: false,
      field: 'tieMode',
      error: '雙敗淘汰選擇並列時，必須同時使用 band 名次規則。',
    });
  });

  it.each([
    ['single_elim', 8, 3],
    ['double_elim', 8, 5],
  ] as const)('%s rejects an advancement cut inside a tied band', (format, entrantCount, advanceCount) => {
    const result = validateStageInput(
      payload({
        format,
        grandFinal: 'none',
        placementRule: format === 'double_elim' ? 'band' : undefined,
        tieMode: 'tie',
        placementScope: '8',
        advanceCount: String(advanceCount),
      }),
      { entrantCount, isLastStage: false },
    );

    expect(result).toMatchObject({
      ok: false,
      field: 'advanceCount',
      error:
        `晉級 ${advanceCount} 隊會切在並列的第 ${format === 'single_elim' ? '3–4' : '5–6'} 名中間，` +
        `請改成晉級 ${format === 'single_elim' ? 2 : 4} 或 ${format === 'single_elim' ? 4 : 6} 隊，或把名次改成加賽。`,
    });
  });

  it('allows an advancement cut at the end of a tied band', () => {
    const result = validateStageInput(
      payload({
        format: 'double_elim',
        grandFinal: 'none',
        placementRule: 'band',
        tieMode: 'tie',
        placementScope: '8',
        advanceCount: '6',
      }),
      { entrantCount: 8, isLastStage: false },
    );

    expect(result.ok).toBe(true);
  });

  it.each([
    ['4', 3],
    ['8', 7],
  ])('refuses placement scope %s when only %i entrants are available', (scope, entrantCount) => {
    const result = validateStageInput(
      payload({ format: 'single_elim', placementScope: scope }),
      { entrantCount, isLastStage: true },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('placementScope');
  });

  it('allows an unresolved entrant count while editing a placement-scope draft', () => {
    const result = validateStageInput(
      payload({ format: 'single_elim', placementScope: '8' }),
      { entrantCount: null, isLastStage: true },
    );

    expect(result.ok).toBe(true);
  });

  it('requires an elimination stage to decide every advancing place', () => {
    const result = validateStageInput(
      payload({ format: 'single_elim', placementScope: '4', advanceCount: '6' }),
      MIDDLE,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('advanceCount');
    expect(result.error).toContain('前 4 名');
  });

  it('keeps advancement capped at the configured placement scope when scope 3 also resolves place 4', () => {
    const result = validateStageInput(
      payload({ format: 'single_elim', placementScope: '3', advanceCount: '4' }),
      { entrantCount: 8, isLastStage: false },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('advanceCount');
    expect(result.error).toContain('前 3 名');
  });

  it('refuses a new two-team double-elimination stage', () => {
    const result = validateStageInput(
      payload({ format: 'double_elim', grandFinal: 'reset', placementScope: '2' }),
      { entrantCount: 2, isLastStage: true },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('format');
    expect(result.error).toContain('至少需要 3 隊');
  });

  it('forces advanceCount to null on the last stage', () => {
    const result = validateStageInput(payload({ format: 'single_elim' }), LAST);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.config.advanceCount).toBeNull();
  });

  it('requires advanceCount on any stage that is not last', () => {
    const result = validateStageInput(payload({ advanceCount: '' }), MIDDLE);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('advanceCount');
  });

  it('lets a ranking stage send every team on, but never more', () => {
    expect(validateStageInput(payload({ advanceCount: '12' }), MIDDLE).ok).toBe(true);

    const result = validateStageInput(payload({ advanceCount: '13' }), MIDDLE);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('advanceCount');
  });

  describe('full advancement (advanceCount equals the stage entrant count)', () => {
    it('lets a single elimination send every team on, beyond its placement scope', () => {
      const result = validateStageInput(
        payload({ format: 'single_elim', groupCount: '', placementScope: '4', advanceCount: '12' }),
        MIDDLE,
      );
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.config.advanceCount).toBe(12);
    });

    it('still caps a partial single-elimination advance at the placement scope', () => {
      const result = validateStageInput(
        payload({ format: 'single_elim', groupCount: '', placementScope: '4', advanceCount: '11' }),
        MIDDLE,
      );
      expect(result).toMatchObject({ ok: false, field: 'advanceCount' });
    });

    it('lets a band double elimination send every team on and asks non-band ones for band placements', () => {
      const band = payload({
        format: 'double_elim', groupCount: '', grandFinal: 'none', placementRule: 'band',
        placementScope: '2', advanceCount: '12',
      });
      expect(validateStageInput(band, MIDDLE).ok).toBe(true);

      const legacy = validateStageInput(
        { ...band, placementRule: '', placementScope: '4' },
        MIDDLE,
        false,
      );
      expect(legacy).toMatchObject({
        ok: false,
        field: 'advanceCount',
        error: '全部晉級需要使用分段名次規則。',
      });
    });

    it('skips the per-group split for a group double elimination that sends everyone on', () => {
      // Twelve teams in five groups: 3, 3, 2, 2, 2. No equal split exists.
      const full = groupDoublePayload({ groupCount: '5', advanceCount: '12' });
      const result = validateStageInput(full, MIDDLE);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.config.advanceCount).toBe(12);

      expect(validateStageInput({ ...full, advanceCount: '11' }, MIDDLE)).toMatchObject({
        ok: false,
        field: 'advanceCount',
        error: expect.stringContaining('整除'),
      });
      expect(validateStageInput({ ...full, advanceCount: '10' }, MIDDLE).ok).toBe(true);
    });

    it('does not apply the tied-band cut check when everyone advances', () => {
      for (const format of ['single_elim', 'group_double_elim'] as const) {
        const tied = format === 'single_elim'
          ? payload({
              format, groupCount: '', placementScope: '8', tieMode: 'tie', advanceCount: '8',
            })
          : groupDoublePayload({
              groupCount: '2', placementScope: '4', tieMode: 'tie', advanceCount: '8',
            });
        expect(validateStageInput(tied, { entrantCount: 8, isLastStage: false }).ok).toBe(true);
      }
    });

    it('still refuses advancing more teams than enter the stage', () => {
      const result = validateStageInput(
        groupDoublePayload({ advanceCount: '14' }),
        MIDDLE,
      );
      expect(result).toMatchObject({ ok: false, field: 'advanceCount' });
    });
  });

  it('refuses a blank name', () => {
    const result = validateStageInput(payload({ name: '   ' }), MIDDLE);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('name');
  });

  it('refuses a non-integer points cap', () => {
    const result = validateStageInput(payload({ pointsToWin: '11.5' }), MIDDLE);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('pointsToWin');
  });

  it('refuses a timed stage with no match length', () => {
    const result = validateStageInput(
      payload({ timeMode: 'timed', minutes: '', endsLimit: '', minutesPerEnd: '' }),
      MIDDLE,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('minutes');
  });

  it('allows a zero buffer but not a negative one', () => {
    expect(validateStageInput(payload({ bufferMinutes: '0' }), MIDDLE).ok).toBe(true);

    const negative = validateStageInput(payload({ bufferMinutes: '-5' }), MIDDLE);

    expect(negative.ok).toBe(false);
    if (negative.ok) return;
    expect(negative.field).toBe('bufferMinutes');
  });

  it('rejects a format that is not one of the four', () => {
    const result = validateStageInput(payload({ format: 'ladder' }), MIDDLE);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('format');
  });
});

describe('validateStageConfig', () => {
  it('applies the same rules to a config that is already stored', () => {
    const stored = readStageConfig(
      {
        pointsToWin: 11,
        groupCount: 9,
        time: { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 },
        advanceCount: 6,
      },
      'round_robin',
    );

    const result = validateStageConfig('預賽', stored, MIDDLE);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('groupCount');
  });

  it('catches a stage that stopped being last and never gained an advance count', () => {
    const stored = readStageConfig(
      { pointsToWin: 13, time: { mode: 'open', minutes: 45, bufferMinutes: 10 } },
      'single_elim',
    );

    expect(validateStageConfig('決賽', stored, LAST).ok).toBe(true);

    const result = validateStageConfig('決賽', stored, MIDDLE);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.field).toBe('advanceCount');
  });

  it.each(['none', 'single', 'reset'] as const)(
    'keeps a legacy two-team double-elimination config valid in %s mode',
    (grandFinal) => {
      const stored = readStageConfig(
        {
          pointsToWin: 13,
          grandFinal,
          time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
        },
        'double_elim',
      );

      const result = validateStageConfig('舊雙敗決賽', stored, {
        entrantCount: 2,
        isLastStage: true,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.config.placementScope).toBe(2);
    },
  );

  it('applies the group double-elimination rules to stored configs', () => {
    const stored = readStageConfig(
      {
        pointsToWin: 11,
        groupCount: 2,
        groupMethod: 'seed',
        sameUnit: 'allow',
        placementScope: 2,
        placementRule: 'band',
        tieMode: 'playoff',
        advanceCount: 4,
        time: { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 },
      },
      'group_double_elim',
    );

    expect(validateStageConfig('分組淘汰', stored, MIDDLE)).toMatchObject({
      ok: true,
      value: {
        format: 'group_double_elim',
        config: {
          groupCount: 2,
          groupMethod: 'seed',
          sameUnit: 'allow',
          placementRule: 'band',
          placementScope: 2,
          advanceCount: 4,
        },
      },
    });
  });
});

describe('graphAffectingStageConfigChanged', () => {
  const base = defaultStageConfig('single_elim');

  it.each([
    ['format', { ...base, format: 'double_elim' as const, grandFinal: 'none' as const }],
    ['placementScope', { ...base, placementScope: 4 as const }],
    ['advanceCount', { ...base, advanceCount: 2 }],
  ])('detects a %s change', (_field, next) => {
    expect(graphAffectingStageConfigChanged(base, next)).toBe(true);
  });

  it('treats changing an existing double-elimination rule to band as a graph change', () => {
    const current = { ...defaultStageConfig('double_elim') };
    delete current.placementRule;

    expect(graphAffectingStageConfigChanged(current, { ...current, placementRule: 'band' })).toBe(true);
  });

  it('signs the pairing rule and distinguishes a missing legacy marker', () => {
    const current = { ...defaultStageConfig('single_elim') };
    delete current.pairingRule;

    expect(graphAffectingStageConfigChanged(current, current)).toBe(false);
    expect(graphAffectingStageConfigChanged(current, { ...current, pairingRule: 'avoid-v1' })).toBe(true);
    expect(graphAffectingStageConfigChanged(current, { ...current, pairingRule: 'crossover-v1' })).toBe(true);
    expect(graphAffectingStageConfigChanged({ ...current, pairingRule: 'crossover-v1' }, {
      ...current, pairingRule: 'draw-v1',
    })).toBe(true);
    expect(graphAffectingStageConfigChanged(current, { ...current, byeRule: 'draw' })).toBe(true);
    expect(graphAffectingStageConfigChanged({ ...current, byeRule: 'draw' }, {
      ...current, byeRule: 'fill-best-next',
    })).toBe(true);
  });

  it('ignores timing and score-cap changes that preserve the graph', () => {
    expect(
      graphAffectingStageConfigChanged(base, {
        ...base,
        pointsToWin: 11,
        time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
      }),
    ).toBe(false);
  });

  it('treats the new round-robin draw settings as graph changes while preserving absent legacy keys', () => {
    const current = defaultStageConfig('round_robin');
    const legacy = { ...current };
    delete legacy.groupMethod;
    delete legacy.sameUnit;

    expect(graphAffectingStageConfigChanged(current, { ...current, groupMethod: 'seed' })).toBe(true);
    expect(graphAffectingStageConfigChanged(current, { ...current, sameUnit: 'allow' })).toBe(true);
    expect(graphAffectingStageConfigChanged(legacy, legacy)).toBe(false);
    expect(graphAffectingStageConfigChanged(legacy, current)).toBe(true);
  });

  it('treats group double-elimination structure settings as graph changes', () => {
    const current = defaultStageConfig('group_double_elim');

    expect(graphAffectingStageConfigChanged(current, { ...current, groupCount: 3 })).toBe(true);
    expect(graphAffectingStageConfigChanged(current, { ...current, groupMethod: 'seed' })).toBe(true);
    expect(graphAffectingStageConfigChanged(current, { ...current, sameUnit: 'allow' })).toBe(true);
    expect(graphAffectingStageConfigChanged(current, { ...current, placementScope: 4 })).toBe(true);
    expect(graphAffectingStageConfigChanged(current, { ...current, tieMode: 'tie' })).toBe(true);
  });

  it('normalises absent elimination scope to the legacy value 2', () => {
    const legacy = { ...base };
    delete legacy.placementScope;
    expect(graphAffectingStageConfigChanged(legacy, base)).toBe(false);
  });
});

describe('clock helpers', () => {
  it('round-trips a wall-clock time', () => {
    expect(parseClock('09:30')).toBe(570);
    expect(formatClock(570)).toBe('09:30');
  });

  it('reads times typed without a colon', () => {
    expect(parseClock('0930')).toBe(570);
    expect(parseClock('930')).toBe(570);
    expect(parseClock('9')).toBe(540);
  });

  it('rejects impossible times', () => {
    expect(parseClock('24:00')).toBeNull();
    expect(parseClock('12:60')).toBeNull();
    expect(parseClock('')).toBeNull();
    expect(parseClock(null)).toBeNull();
  });
});

describe('jsonb round-tripping', () => {
  it('recovers a config written by validateStageInput', () => {
    const validated = validateStageInput(payload(), MIDDLE);

    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const stored = toStoredConfig(validated.value.config);

    expect(readStageConfig(stored, 'round_robin')).toEqual(validated.value.config);
    // 沒有 `schedule` 鍵。場地與比賽日已經是 `courts` / `event_days` 的資料列。
    expect(Object.keys(stored as object)).not.toContain('schedule');
  });

  it('falls back to a playable config rather than throwing on junk', () => {
    const config = readStageConfig({ pointsToWin: 'eleven', time: 42 }, 'swiss');

    expect(config.format).toBe('swiss');
    expect(config.pointsToWin).toBe(13);
    expect(config.time.mode).toBe('open');
    expect(config.roundCount).toBe(3);
  });

  it('defaults legacy elimination configs to placement scope 2 and round-trips explicit scopes', () => {
    expect(readStageConfig({}, 'single_elim').placementScope).toBe(2);
    expect(readStageConfig({ placementScope: 4 }, 'single_elim').placementScope).toBe(4);
    expect(readStageConfig({ placementScope: 8 }, 'double_elim').placementScope).toBe(8);
    expect(readStageConfig({ placementScope: 6 }, 'single_elim').placementScope).toBe(6);
    expect(readStageConfig({ placementScope: 6 }, 'double_elim').placementScope).toBe(2);
    expect(readStageConfig({ placementScope: 4 }, 'double_elim').placementRule).toBeUndefined();
    expect(readStageConfig({ placementScope: 4 }, 'double_elim').tieMode).toBeUndefined();
    expect(readStageConfig({ placementRule: 'band', placementScope: 6 }, 'double_elim'))
      .toMatchObject({ placementRule: 'band', placementScope: 6 });
    expect(readStageConfig({ placementScope: 9 }, 'single_elim').placementScope).toBe(2);

    const stored = toStoredConfig({
      ...readStageConfig({}, 'single_elim'),
      placementScope: 8,
    });
    expect(stored).toMatchObject({ placementScope: 8 });
    expect(toStoredConfig({
      ...readStageConfig({ placementRule: 'band' }, 'double_elim'),
      placementRule: 'band',
      placementScope: 6,
    })).toMatchObject({ placementRule: 'band', placementScope: 6 });
  });

  it('preserves missing S9a keys on stored round-robin configs and reads explicit values', () => {
    const legacy = readStageConfig({ groupCount: 2 }, 'round_robin');
    expect(legacy.groupMethod).toBeUndefined();
    expect(legacy.sameUnit).toBeUndefined();
    expect(legacy.pairingRule).toBeUndefined();
    const validated = validateStageConfig('舊分組', legacy, LAST);
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.value.config).not.toHaveProperty('groupMethod');
      expect(validated.value.config).not.toHaveProperty('sameUnit');
      expect(validated.value.config).not.toHaveProperty('pairingRule');
    }

    expect(readStageConfig({ groupMethod: 'seed', sameUnit: 'allow' }, 'round_robin'))
      .toMatchObject({ groupMethod: 'seed', sameUnit: 'allow' });
    expect(readStageConfig({ pairingRule: 'avoid-v1' }, 'round_robin').pairingRule).toBe('avoid-v1');
    expect(readStageConfig({ pairingRule: 'crossover-v1', byeRule: 'draw' }, 'single_elim'))
      .toMatchObject({ pairingRule: 'crossover-v1', byeRule: 'draw' });
    expect(toStoredConfig(readStageConfig({ pairingRule: 'draw-v1', byeRule: 'fill-best-next' }, 'double_elim')))
      .toMatchObject({ pairingRule: 'draw-v1', byeRule: 'fill-best-next' });
    expect(readStageConfig({}, 'round_robin')).not.toHaveProperty('groupMethod');
  });

  it('defaults new elimination stages to scope 2 and strips scope from other formats', () => {
    expect(defaultStageConfig('single_elim').placementScope).toBe(2);
    expect(defaultStageConfig('double_elim').placementScope).toBe(2);
    expect(defaultStageConfig('double_elim')).toMatchObject({ placementRule: 'band', tieMode: 'playoff' });
    expect(defaultStageConfig('group_double_elim')).toMatchObject({
      format: 'group_double_elim',
      groupCount: 2,
      groupMethod: 'random',
      sameUnit: 'separate',
      placementRule: 'band',
      placementScope: 2,
      tieMode: 'playoff',
      pairingRule: 'avoid-v1',
    });
    expect(defaultStageConfig('round_robin').pairingRule).toBe('avoid-v1');
    expect(defaultStageConfig('swiss').pairingRule).toBe('avoid-v1');
    expect(defaultStageConfig('single_elim').pairingRule).toBe('avoid-v1');
    expect(defaultStageConfig('double_elim').pairingRule).toBe('avoid-v1');
    expect(defaultStageConfig('round_robin').placementScope).toBeUndefined();
    expect(defaultStageConfig('round_robin')).toMatchObject({
      groupMethod: 'random',
      sameUnit: 'separate',
    });

    const stored = toStoredConfig({
      ...defaultStageConfig('round_robin'),
      placementScope: 8,
    });
    expect(Object.keys(stored as object)).not.toContain('placementScope');
    expect(Object.keys(stored as object)).not.toContain('tieMode');
    const misplacedDrawSettings = toStoredConfig({
      ...defaultStageConfig('single_elim'),
      groupMethod: 'random',
      sameUnit: 'separate',
    });
    expect(Object.keys(misplacedDrawSettings as object)).not.toContain('groupMethod');
    expect(Object.keys(misplacedDrawSettings as object)).not.toContain('sameUnit');
  });

  it('round-trips group double-elimination settings without accepting a grand final key', () => {
    const config = {
      ...defaultStageConfig('group_double_elim'),
      advanceCount: 4,
      time: { mode: 'ends' as const, endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 },
    };
    const stored = toStoredConfig(config);

    expect(readStageConfig(stored, 'group_double_elim')).toEqual(config);
    expect(Object.keys(stored as object)).not.toContain('grandFinal');
    expect(
      toStoredConfig({ ...config, grandFinal: 'reset' } as typeof config & { grandFinal: 'reset' }),
    ).not.toHaveProperty('grandFinal');
    expect(
      readStageConfig({ groupMethod: 'seed', sameUnit: 'allow', tieMode: 'tie' }, 'group_double_elim'),
    ).toMatchObject({
      groupCount: 2,
      groupMethod: 'seed',
      sameUnit: 'allow',
      placementRule: 'band',
      tieMode: 'tie',
      placementScope: 2,
    });
  });

  /*
   * 舊版把賽事的場地與開賽時間鏡射進每一個 `stages.config` 的 `schedule` 鍵。
   * 那份鏡射退休了，而且**必須被忽略，不能被沿用**：舊格式的
   * `breaks[].startMinute` 是「開賽之後幾分鐘」，新格式是「當天午夜起算幾分
   * 鐘」，沿用會把 09:00 開賽、開賽後 180 分鐘的午休（也就是 12:00）讀成午夜起
   * 算 180 分鐘，午休就搬到凌晨 3 點去了。遷移檔已經把每一筆換算好寫進
   * `event_days.breaks`，階段裡那一份是死資料。
   */
  it('ignores a legacy config.schedule key instead of honouring it', () => {
    const legacy = {
      format: 'round_robin',
      pointsToWin: 13,
      time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
      groupCount: 2,
      advanceCount: 4,
      schedule: {
        courtCount: 8,
        dayStartMinute: 9 * 60,
        // 舊約定：開賽後 180 分鐘 = 12:00。照字面讀成絕對時間就是 03:00。
        breaks: [{ startMinute: 180, durationMinutes: 60, label: '午休' }],
      },
    };

    const config = readStageConfig(legacy, 'round_robin');

    // 讀出來的東西裡沒有任何一處帶著那八面場地或那個午休。
    expect(config).toEqual({
      format: 'round_robin',
      pointsToWin: 13,
      time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
      groupCount: 2,
      advanceCount: 4,
    });
    expect(JSON.stringify(config)).not.toContain('180');

    // 而且再存一次就把它清掉了：舊資料不會因為被讀過一輪就活下來。
    expect(Object.keys(toStoredConfig(config) as object)).not.toContain('schedule');
  });
});
