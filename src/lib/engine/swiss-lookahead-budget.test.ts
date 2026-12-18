import { expect, it } from 'vitest';
import {
  checkedRound, firstRound, measureSwissBudgetCase, randomScore, scoreRound, seededRandom,
  SWISS_BUDGET_STRANDED_CASE as strandedName, SWISS_DEFAULT_RULES, swissBudgetCases, swissConfig, swissTeams, timedDraw,
} from './__fixtures__/swiss-lookahead';
import { SWISS_LOOKAHEAD_NODE_BUDGET } from './swiss-lookahead';

it('A9(2): finishes each 32-team / 6-round and 64-team / 7-round draw within 100 ms', () => {
  for (const rule of SWISS_DEFAULT_RULES) {
    for (const [size, rounds] of [[32, 6], [64, 7]]) {
      const teams = swissTeams(size);
      const config = swissConfig(rounds, rule);
      const score = randomScore(seededRandom(0x971132 + size));
      const history = scoreRound(firstRound(teams), score);
      let maxMs = 0;
      let mostNodes = 0;
      for (let round = 2; round <= rounds; round += 1) {
        const attempt = timedDraw(teams, config, history);
        expect(attempt.ms).toBeLessThanOrEqual(100);
        expect(attempt.exhausted).toBe(false);
        if (typeof attempt.result === 'string') throw new Error(attempt.result);
        checkedRound(teams, history, attempt.result, new Set(), round);
        history.push(...scoreRound(attempt.result, score));
        maxMs = Math.max(maxMs, attempt.ms);
        mostNodes = Math.max(mostNodes, attempt.usedNodes);
      }
      console.info('A9(2)', JSON.stringify({ rule, size, rounds, maxMs, mostNodes }));
    }
  }
});

it('A9(4): preserves worst-state results and exhausts the production node budget', () => {
  let exhausted = 0;
  for (const state of swissBudgetCases()) {
    const { name, round, teams, history, withdrawn, impossible } = state;
    const draws = measureSwissBudgetCase(state);
    for (const { next, old } of draws) {
      if (next.exhausted) expect(next.usedNodes, name).toBe(SWISS_LOOKAHEAD_NODE_BUDGET);
      if (next.exhausted || impossible) {
        expect(next.result, name).toEqual(old.result);
      } else {
        if (typeof next.result === 'string') throw new Error(next.result);
        checkedRound(teams, history, next.result, withdrawn, round);
      }
      if (name === strandedName) {
        expect(next.result).toBe('no repeat-free Swiss pairing exists for round 26');
      }
    }
    const hitBudget = draws.every(({ next }) => next.exhausted);
    exhausted += Number(hitBudget);
    if (name === strandedName) expect(hitBudget, name).toBe(true);
  }
  expect(exhausted, 'At least one worst state must use the entire production budget').toBeGreaterThan(0);
}, 30_000);
