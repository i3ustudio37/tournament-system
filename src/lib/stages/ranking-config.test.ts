/** #19: the three ranking keys in stage configs (plan §2.5, §4.1, §4.3). */
import { describe, expect, it } from 'vitest';

import {
  defaultStageConfig,
  keepUnsetLegacySwissRule,
  NEW_STAGE_RANKING,
  rankingKeysFor,
  readStageConfig,
  toStoredConfig,
  validateStageConfig,
  validateStageInput,
} from './config';

function payload(overrides: Record<string, unknown> = {}) {
  return {
    name: '預賽',
    format: 'round_robin',
    pointsToWin: '13',
    groupCount: '2',
    roundCount: '',
    grandFinal: '',
    placementScope: '',
    advanceCount: '4',
    timeMode: 'open',
    minutes: '45',
    endsLimit: '',
    minutesPerEnd: '',
    bufferMinutes: '10',
    ...overrides,
  };
}

const MIDDLE = { entrantCount: 12, isLastStage: false };
const LAST = { entrantCount: 8, isLastStage: true };

function rankingOf(config: object) {
  const { tiebreakRule, crossGroupRule, finalRankingRule } = config as Record<string, unknown>;
  return { tiebreakRule, crossGroupRule, finalRankingRule };
}

describe('ranking keys — which stages carry them', () => {
  it('tiebreakRule: round robin and Swiss (#67); crossGroupRule: round robin and group double elim; final: last stage', () => {
    expect(rankingKeysFor('round_robin', false)).toEqual({
      tiebreakRule: true, crossGroupRule: true, finalRankingRule: false,
    });
    expect(rankingKeysFor('group_double_elim', false)).toEqual({
      tiebreakRule: false, crossGroupRule: true, finalRankingRule: false,
    });
    expect(rankingKeysFor('single_elim', true)).toEqual({
      tiebreakRule: false, crossGroupRule: false, finalRankingRule: true,
    });
    expect(rankingKeysFor('swiss', true).tiebreakRule).toBe(true);
  });
});

describe('ranking keys — new stages get the new defaults', () => {
  it('a new middle round robin gets the related-team order and cross-group stats', () => {
    const result = validateStageInput(payload(), MIDDLE);
    expect(result.ok && rankingOf(result.value.config)).toEqual({
      tiebreakRule: 'rr-v1:rpt.rpr.rpd.rpf;end=playoff',
      crossGroupRule: 'stats-v1',
      finalRankingRule: undefined,
    });
  });

  it('a new last round robin also gets bands', () => {
    const result = validateStageInput(payload({ advanceCount: '' }), LAST);
    expect(result.ok && rankingOf(result.value.config)).toEqual(NEW_STAGE_RANKING);
  });

  it('a new last single elimination only gets the final ranking', () => {
    const result = validateStageInput(
      payload({ format: 'single_elim', groupCount: '', placementScope: '4', advanceCount: '' }),
      LAST,
    );
    expect(result.ok && rankingOf(result.value.config)).toEqual({
      tiebreakRule: undefined,
      crossGroupRule: undefined,
      finalRankingRule: 'bands-v1',
    });
  });

  it('defaultStageConfig writes the keys a new stage of each format carries', () => {
    expect(rankingOf(defaultStageConfig('round_robin'))).toEqual(NEW_STAGE_RANKING);
    expect(rankingOf(defaultStageConfig('group_double_elim'))).toEqual({
      tiebreakRule: undefined, crossGroupRule: 'stats-v1', finalRankingRule: undefined,
    });
    expect(rankingOf(defaultStageConfig('swiss'))).toEqual({
      tiebreakRule: 'swiss-v3:ow.oow.pd;end=playoff', crossGroupRule: undefined, finalRankingRule: 'bands-v1',
    });
  });
});

describe('ranking keys — explicit values', () => {
  it('keeps explicit legacy values', () => {
    const result = validateStageInput(
      payload({ advanceCount: '', tiebreakRule: 'diff-v1', crossGroupRule: 'manual', finalRankingRule: 'scope-only' }),
      LAST,
    );
    expect(result.ok && rankingOf(result.value.config)).toEqual({
      tiebreakRule: 'diff-v1', crossGroupRule: 'manual', finalRankingRule: 'scope-only',
    });
  });

  it('keeps h2h-diff-v1', () => {
    const result = validateStageInput(payload({ tiebreakRule: 'h2h-diff-v1' }), MIDDLE);
    expect(result.ok && result.value.config.tiebreakRule).toBe('h2h-diff-v1');
  });

  it.each([
    ['tiebreakRule', 'quotient-v1'],
    ['crossGroupRule', 'auto'],
    ['finalRankingRule', 'full-v1'],
    ['tiebreakRule', 3],
  ])('refuses %s = %j', (field, value) => {
    const result = validateStageInput(payload({ advanceCount: '', [field]: value }), LAST);
    expect(result).toMatchObject({ ok: false, field });
  });

  it('ignores keys that do not apply, like other format-specific leftovers', () => {
    const elim = validateStageInput(
      payload({
        format: 'single_elim', groupCount: '', placementScope: '4', advanceCount: '',
        tiebreakRule: 'h2h-ratio-v1', crossGroupRule: 'stats-v1',
      }),
      LAST,
    );
    expect(elim.ok && rankingOf(elim.value.config).tiebreakRule).toBeUndefined();
    expect(elim.ok && rankingOf(elim.value.config).crossGroupRule).toBeUndefined();

    const middle = validateStageInput(payload({ finalRankingRule: 'bands-v1' }), MIDDLE);
    expect(middle.ok && middle.value.config.finalRankingRule).toBeUndefined();
  });
});

describe('ranking keys — stored stages', () => {
  it('a stored stage without the keys stays without them (legacy rules)', () => {
    const stored = readStageConfig(
      { format: 'round_robin', pointsToWin: 13, time: { mode: 'open', minutes: 45, bufferMinutes: 10 }, groupCount: 2, advanceCount: 4 },
      'round_robin',
    );
    expect(rankingOf(stored)).toEqual({
      tiebreakRule: undefined, crossGroupRule: undefined, finalRankingRule: undefined,
    });
    const revalidated = validateStageConfig('預賽', stored, MIDDLE);
    expect(revalidated.ok && rankingOf(revalidated.value.config)).toEqual({
      tiebreakRule: undefined, crossGroupRule: undefined, finalRankingRule: undefined,
    });
  });

  it('re-validating a stored stage keeps its keys', () => {
    const stored = { ...defaultStageConfig('round_robin'), tiebreakRule: 'h2h-diff-v1' as const };
    const revalidated = validateStageConfig('預賽', stored, LAST);
    expect(revalidated.ok && rankingOf(revalidated.value.config)).toEqual({
      tiebreakRule: 'h2h-diff-v1', crossGroupRule: 'stats-v1', finalRankingRule: 'bands-v1',
    });
  });

  it('readStageConfig reads valid keys and treats unknown or misplaced ones as missing', () => {
    const base = { pointsToWin: 13, time: { mode: 'open', minutes: 45, bufferMinutes: 10 } };
    expect(rankingOf(readStageConfig(
      { ...base, tiebreakRule: 'h2h-ratio-v1', crossGroupRule: 'stats-v1', finalRankingRule: 'bands-v1' },
      'round_robin',
    ))).toEqual({ tiebreakRule: 'h2h-ratio-v1', crossGroupRule: 'stats-v1', finalRankingRule: 'bands-v1' });
    expect(rankingOf(readStageConfig(
      { ...base, tiebreakRule: 'h2h-future-v9', crossGroupRule: 1, finalRankingRule: null },
      'round_robin',
    ))).toEqual({ tiebreakRule: undefined, crossGroupRule: undefined, finalRankingRule: undefined });
    expect(rankingOf(readStageConfig(
      { ...base, tiebreakRule: 'h2h-ratio-v1', crossGroupRule: 'stats-v1' },
      'single_elim',
    ))).toEqual({ tiebreakRule: undefined, crossGroupRule: undefined, finalRankingRule: undefined });
  });

  it('toStoredConfig drops keys the stage cannot carry', () => {
    const stored = toStoredConfig({
      ...defaultStageConfig('single_elim'),
      tiebreakRule: 'h2h-ratio-v1',
      crossGroupRule: 'stats-v1',
      advanceCount: 4,
    }) as Record<string, unknown>;
    expect(stored).not.toHaveProperty('tiebreakRule');
    expect(stored).not.toHaveProperty('crossGroupRule');
    expect(stored).not.toHaveProperty('finalRankingRule');

    const last = toStoredConfig(defaultStageConfig('round_robin')) as Record<string, unknown>;
    expect(rankingOf(last)).toEqual(NEW_STAGE_RANKING);
  });
});

const OPPONENT_WINS = 'swiss-v1:ow.pd.pf.h2h;self=zero;opp=full';
const CHESS = 'swiss-v1:owc1.ow.bow.h2h;self=virtual;opp=half';

function swissPayload(overrides: Record<string, unknown> = {}) {
  return payload({ format: 'swiss', groupCount: '', roundCount: '3', advanceCount: '', ...overrides });
}

describe('ranking keys — Swiss stages (#67)', () => {
  it('a new Swiss stage gets the FIPJP default', () => {
    const result = validateStageInput(swissPayload(), LAST);
    expect(result.ok && result.value.config.tiebreakRule).toBe('swiss-v3:ow.oow.pd;end=playoff');
  });

  it('keeps diff-v1 and any valid swiss-v1 string', () => {
    for (const rule of ['diff-v1', CHESS, 'swiss-v1:prog;self=zero;opp=full']) {
      const result = validateStageInput(swissPayload({ tiebreakRule: rule }), LAST);
      expect(result.ok && result.value.config.tiebreakRule).toBe(rule);
    }
  });

  it.each([
    ['a head-to-head rule', 'h2h-ratio-v1'],
    ['a repeated criterion', 'swiss-v1:ow.ow;self=zero;opp=full'],
    ['h2h not last', 'swiss-v1:h2h.ow;self=zero;opp=full'],
  ])('refuses %s', (_label, rule) => {
    const result = validateStageInput(swissPayload({ tiebreakRule: rule }), LAST);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.field).toBe('tiebreakRule');
  });

  it('round robin refuses a swiss-v1 string', () => {
    const result = validateStageInput(payload({ tiebreakRule: OPPONENT_WINS }), MIDDLE);
    expect(result.ok).toBe(false);
  });

  it('a stored Swiss stage without the key stays without it', () => {
    const base = { pointsToWin: 13, time: { mode: 'open', minutes: 45, bufferMinutes: 10 }, roundCount: 3, advanceCount: null };
    const stored = readStageConfig(base, 'swiss');
    expect(stored.tiebreakRule).toBeUndefined();
    const revalidated = validateStageInput(swissPayload(), LAST, false);
    expect(revalidated.ok && revalidated.value.config.tiebreakRule).toBeUndefined();
  });

  it('readStageConfig reads a valid Swiss key and drops an invalid one', () => {
    const base = { pointsToWin: 13, time: { mode: 'open', minutes: 45, bufferMinutes: 10 }, roundCount: 3 };
    expect(readStageConfig({ ...base, tiebreakRule: CHESS }, 'swiss').tiebreakRule).toBe(CHESS);
    expect(readStageConfig({ ...base, tiebreakRule: 'diff-v1' }, 'swiss').tiebreakRule).toBe('diff-v1');
    expect(readStageConfig({ ...base, tiebreakRule: 'h2h-ratio-v1' }, 'swiss').tiebreakRule).toBeUndefined();
    expect(readStageConfig({ ...base, tiebreakRule: 'swiss-v1:ow;self=zero' }, 'swiss').tiebreakRule).toBeUndefined();
    expect(readStageConfig({ ...base, groupCount: 1, tiebreakRule: CHESS }, 'round_robin').tiebreakRule).toBeUndefined();
  });

  it('toStoredConfig keeps a Swiss rule', () => {
    const stored = toStoredConfig({ ...defaultStageConfig('swiss'), tiebreakRule: CHESS }) as Record<string, unknown>;
    expect(stored.tiebreakRule).toBe(CHESS);
  });

  it('an existing Swiss stage without the key does not gain diff-v1 (plan §3)', () => {
    const stored = readStageConfig({ pointsToWin: 13, time: { mode: 'open', minutes: 45, bufferMinutes: 10 }, roundCount: 3 }, 'swiss');
    const next = { ...stored, tiebreakRule: 'diff-v1' as const };
    expect(keepUnsetLegacySwissRule(stored, next)).not.toHaveProperty('tiebreakRule');
    // A real change is written.
    expect(keepUnsetLegacySwissRule(stored, { ...stored, tiebreakRule: CHESS }).tiebreakRule).toBe(CHESS);
    // A stage that already has the key keeps writing it.
    const keyed = { ...stored, tiebreakRule: 'diff-v1' as const };
    expect(keepUnsetLegacySwissRule(keyed, next).tiebreakRule).toBe('diff-v1');
    // New stages (no stored config) and other formats are untouched.
    expect(keepUnsetLegacySwissRule(undefined, next).tiebreakRule).toBe('diff-v1');
    const rr = { ...defaultStageConfig('round_robin'), tiebreakRule: 'diff-v1' as const };
    expect(keepUnsetLegacySwissRule({ ...rr, tiebreakRule: undefined }, rr).tiebreakRule).toBe('diff-v1');
  });
});
