import { expect, it } from 'vitest';
import {
  measureSwissBudgetCase, SWISS_BUDGET_STRANDED_CASE as strandedName, swissBudgetCases,
} from './__fixtures__/swiss-lookahead';
import { SWISS_LOOKAHEAD_NODE_BUDGET } from './swiss-lookahead';

function median(values: number[]): number {
  // All cases use an odd number of measurements.
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

it('A9(4): meets the timing limits for every named worst state', () => {
  const timings: { name: string; ms: number; oldMs: number; extraMs: number; beforeFallbackMs: number; hitBudget: boolean }[] = [];
  for (const state of swissBudgetCases()) {
    const { name } = state;
    const draws = measureSwissBudgetCase(state);
    const hitBudget = draws.every(({ next }) => next.exhausted);
    const time = {
      name,
      ms: median(draws.map(({ next }) => next.ms)),
      oldMs: median(draws.map(({ old }) => old.ms)),
      extraMs: median(draws.map(({ next, old }) => next.ms - old.ms)),
      beforeFallbackMs: median(draws.map(({ next }) => next.beforeFallbackMs)),
      hitBudget,
    };
    timings.push(time);
    console.info('A9(4)', JSON.stringify({
      ...time, trials: draws.length, maxMs: Math.max(...draws.map(({ next }) => next.ms)),
      usedNodes: draws[0].next.usedNodes, budget: SWISS_LOOKAHEAD_NODE_BUDGET,
      changed: draws.some(({ changed }) => changed),
    }));
  }
  for (const { name, ms, oldMs, extraMs, beforeFallbackMs, hitBudget } of timings) {
    if (hitBudget) expect(beforeFallbackMs, name).toBeLessThanOrEqual(30);
    if (name === strandedName || oldMs > 70) expect(extraMs, name).toBeLessThanOrEqual(30);
    if (oldMs <= 70) expect(ms, name).toBeLessThanOrEqual(100);
  }
}, 30_000);
