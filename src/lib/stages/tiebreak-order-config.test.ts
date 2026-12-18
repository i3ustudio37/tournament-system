import { describe, expect, it } from 'vitest';
import { readStageFields } from '@/app/(app)/t/[id]/stages/stage-fields-compat';
import { NEW_SWISS_ORDER_RULE, NEW_SWISS_TIEBREAK_RULE, type StageConfig } from '@/lib/engine';
import {
  defaultStageConfig,
  keepUnsetLegacySwissRule,
  NEW_STAGE_RANKING,
  NEW_STAGE_USES_ORDER_RULE,
  newStageTiebreakRule,
  readStageConfig,
  toStoredConfig,
  validateStageConfig,
  validateStageInput,
  withNewSwissRanking,
} from './config';
import { buildCrossApplyDraft } from './plan-autosave';
import { keepOmittedPlanPairingRules } from './plan-pairing-rules';

const context = { entrantCount: 8, isLastStage: true };
const custom = [
  ['round_robin', 'rr-v1:pd.rpt;end=lot;from=rel-ratio'],
  ['swiss', 'swiss-v3:pd.pf;end=lot;from=wc'],
] as const;

describe('A7 stage rule storage', () => {
  it.each(custom)('preserves custom %s through validation, storage and cross-division copying', (format, rule) => {
    const config = { ...defaultStageConfig(format), tiebreakRule: rule };
    const checked = validateStageConfig('預賽', config, context);
    expect(checked.ok).toBe(true);
    if (!checked.ok) throw new Error(JSON.stringify(checked));
    const serialized = toStoredConfig(checked.value.config);
    expect(serialized).toMatchObject({ tiebreakRule: rule });
    const stored = readStageConfig(serialized, format);
    expect(withNewSwissRanking(stored).tiebreakRule).toBe(rule);
    expect(keepUnsetLegacySwissRule(config, stored).tiebreakRule).toBe(rule);
    const copied = buildCrossApplyDraft([{ name: '預賽', config: stored }], 'division-copy', 3, 8);
    expect(copied.stages[0].config.tiebreakRule).toBe(rule);
  });

  it.each([undefined, 'swiss-v1:ow.oow.pd;self=virtual;opp=full', NEW_SWISS_TIEBREAK_RULE] as const)(
    'preserves v3 after editing a Swiss stage with %s', (tiebreakRule) => {
      const stored = { ...defaultStageConfig('swiss'), tiebreakRule };
      for (const rule of [NEW_SWISS_ORDER_RULE, custom[1][1]] as const) {
        const next: StageConfig = { ...stored, tiebreakRule: rule };
        expect(keepUnsetLegacySwissRule(stored, next)).toBe(next);
        expect(toStoredConfig(keepOmittedPlanPairingRules(stored, next, context))).toMatchObject({ tiebreakRule: rule });
        const form = new FormData();
        form.set('tiebreakRule', rule);
        const read = readStageFields({ clientKey: 'stage', existingStageId: 'stage', name: '瑞士制', config: stored }, form, true, context);
        expect(toStoredConfig(read.config)).toMatchObject({ tiebreakRule: rule });
      }
    },
  );

  it('keeps v3 when a draft omits it, and keeps existing v2 on unrelated edits', () => {
    for (const rule of [NEW_SWISS_ORDER_RULE, NEW_SWISS_TIEBREAK_RULE] as const) {
      const stored: StageConfig = { ...defaultStageConfig('swiss'), tiebreakRule: rule };
      const next: StageConfig = { ...stored };
      delete next.tiebreakRule;
      expect(keepUnsetLegacySwissRule(stored, next).tiebreakRule).toBe(rule);
      expect(keepOmittedPlanPairingRules(stored, next).tiebreakRule).toBe(rule);
    }
  });

  // Run this matrix with the release switch at each value.
  it.each(['round_robin', 'swiss'] as const)('uses the configured default for a newly created %s stage', (format) => {
    const expected = format === 'swiss'
      ? NEW_STAGE_USES_ORDER_RULE ? 'swiss-v3:ow.oow.pd;end=playoff' : 'swiss-v2:ow.oow.pd;self=virtual;opp=full'
      : NEW_STAGE_USES_ORDER_RULE ? 'rr-v1:rpt.rpr.rpd.rpf;end=playoff' : 'h2h-ratio-v1';
    expect(newStageTiebreakRule(format)).toBe(expected);
    expect(defaultStageConfig(format).tiebreakRule).toBe(expected);
    if (format === 'round_robin') expect(NEW_STAGE_RANKING.tiebreakRule).toBe(expected);
    const config: StageConfig = { ...defaultStageConfig(format) };
    delete config.tiebreakRule;
    if (format === 'swiss') expect(withNewSwissRanking(config).tiebreakRule).toBe(expected);
    for (const provided of [false, true]) {
      const raw = {
        name: '預賽', format, pointsToWin: '13', groupCount: '1', roundCount: '3', advanceCount: '',
        timeMode: 'timed', minutes: '30', bufferMinutes: '10', grandFinal: '', endsLimit: '', minutesPerEnd: '',
        ...(provided ? { tiebreakRule: expected } : {}),
      };
      const result = validateStageInput(raw, context);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(JSON.stringify(result));
      expect(toStoredConfig(withNewSwissRanking(result.value.config))).toMatchObject({ tiebreakRule: expected });
    }
  });
});
