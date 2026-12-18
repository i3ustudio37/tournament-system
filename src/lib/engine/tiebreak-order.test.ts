import { describe, expect, it } from 'vitest';
import { normalizeTiebreakRule, tiebreakRuleAllowed } from './tiebreak';
import {
  formatTiebreakOrder,
  NEW_RR_ORDER_RULE,
  NEW_SWISS_ORDER_RULE,
  parseTiebreakOrder,
  tiebreakPresetOf,
  tiebreakTraits,
} from './tiebreak-order';
import ruleCases from './tiebreak-order-rule.cases.json';

describe('A1–A2 order rule grammar and validation', () => {
  it.each(ruleCases.cases)('$format accepts $value: $valid', ({ value, format, valid, canonical }) => {
    if (format !== 'round_robin' && format !== 'swiss') throw new Error(`Unexpected format ${format}`);
    const parsed = parseTiebreakOrder(value);
    const otherFormat = format === 'swiss' ? value.startsWith('rr-v1:') : value.startsWith('swiss-v3:');
    expect(parsed !== null).toBe(valid || otherFormat);
    expect(tiebreakRuleAllowed(format, value)).toBe(valid);
    expect(normalizeTiebreakRule(format, value)).toBe(valid ? value : 'diff-v1');
    if (valid && parsed) {
      expect(formatTiebreakOrder(parsed)).toBe(canonical ?? value);
      expect(parseTiebreakOrder(formatTiebreakOrder(parsed))).toEqual(parseTiebreakOrder(canonical ?? value));
    }
  });

  it('Q4 uses the list alone and Q5 only writes the supplied origin of a custom list', () => {
    const alternateEnding = parseTiebreakOrder('rr-v1:rpt.rpr.rpd.rpf;end=lot;from=rel-ratio')!;
    const custom = parseTiebreakOrder('rr-v1:pd.rpt;end=lot;from=rel-ratio')!;
    const answers = {
      disregardEnd: { preset: 'rel-ratio', encoded: 'rr-v1:rpt.rpr.rpd.rpf;end=lot' },
      includeEnd: { preset: undefined, encoded: 'rr-v1:rpt.rpr.rpd.rpf;end=lot;from=rel-ratio' },
      keepOrigin: 'rr-v1:pd.rpt;end=lot;from=rel-ratio',
      omitOrigin: 'rr-v1:pd.rpt;end=lot',
    };
    expect({ preset: tiebreakPresetOf(alternateEnding), encoded: formatTiebreakOrder(alternateEnding) }).toEqual(answers.disregardEnd);
    expect(alternateEnding.from).toBe(parseTiebreakOrder(answers.includeEnd.encoded)?.from);
    expect(formatTiebreakOrder(custom)).toBe(answers.keepOrigin);
    expect(formatTiebreakOrder({ ...custom, from: undefined })).toBe(answers.omitOrigin);
  });
});

describe('A12 tiebreak rule traits', () => {
  it.each([
    [undefined, false, false, false, false, null],
    ['diff-v1', false, false, false, false, null],
    ['h2h-ratio-v1', true, false, true, false, null],
    ['h2h-diff-v1', true, false, false, false, null],
    ['ratio-v1', true, true, true, true, null],
    ['swiss-v1:ow.h2h;self=zero;opp=half', false, false, false, false, ['ow', 'h2h']],
    ['swiss-v2:ow.oow.pd;self=virtual;opp=full', false, false, false, false, ['ow', 'oow', 'pd']],
    [NEW_RR_ORDER_RULE, true, false, true, true, null],
    ['rr-v1:rpt.rpd.rpf;end=playoff', true, false, false, true, null],
    ['rr-v1:pr;end=playoff', true, true, true, true, null],
    ['rr-v1:pd.pf;end=playoff', true, false, false, true, null],
    ['rr-v1:;end=playoff', true, false, false, true, null],
    ['rr-v1:pr.rpt;end=lot', true, false, true, true, null],
    [NEW_SWISS_ORDER_RULE, false, false, false, false, ['ow', 'oow', 'pd']],
    ['swiss-v3:;end=playoff', false, false, false, false, []],
  ] as const)('exposes traits for %s', (rule, ratioColumn, ratioHeaderPlain, crossGroupRatio, crossGroupAvgPointsNote, swissCriteria) => {
    const order = parseTiebreakOrder(rule);
    expect(tiebreakTraits(rule)).toEqual({
      ratioColumn, ratioHeaderPlain, crossGroupRatio, crossGroupAvgPointsNote, swissCriteria,
      end: order?.end ?? null, isLegacy: order === null,
    });
  });
});
