import { expect, it } from 'vitest';
import { roundRobinWatermark, roundRobinWatermarkText } from '@participant/model/roundRobinWatermark';
import { watermarkCases } from '@participant/model/roundRobinWatermark.cases';

it.each(watermarkCases)('fits $title in fixed diagram coordinates', ({ title, text, lines, fontSize }) => {
  expect(roundRobinWatermarkText({ title })).toBe(text);
  const result = roundRobinWatermark(text, 420, 420);
  if (lines === null) expect(result).toBeNull();
  else {
    expect(result?.lines).toEqual(lines);
    expect(result?.fontSize).toBeCloseTo(fontSize!);
  }
});
it('keeps the minimum size inclusive and falls back beyond the two-line boundary', () => {
  expect(roundRobinWatermark('字'.repeat(8), 420, 420)?.fontSize).toBeCloseTo(75.6);
  expect(roundRobinWatermark('字'.repeat(9), 420, 420)).toBeNull();
  expect(roundRobinWatermark('字'.repeat(8), 420 * 8 / 9, 420)?.fontSize).toBeCloseTo(67.2);
  expect(roundRobinWatermark('字'.repeat(8), 420 * 8 / 9 - 0.01, 420)).toBeNull();
  expect(roundRobinWatermark('A', 840, 840)?.fontSize).toBeCloseTo(588);
  for (const [text, width, height] of [['', 420, 420], ['A', 0, 420], ['A', 420, 0], ['A', NaN, 420]] as const) expect(roundRobinWatermark(text, width, height)).toBeNull();
});

it('preserves the complete ungrouped stage name', () => {
  expect(roundRobinWatermarkText({ title: '第 1 組', watermarkTitle: '公開組' })).toBe('公開組');
});
