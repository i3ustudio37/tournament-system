import { isDeepStrictEqual } from 'node:util';
import { expect, it } from 'vitest';
import { generateSwissNextRound as legacySwissNextRound } from './__fixtures__/swiss-9823140b';
import {
  checkedRound, firstRound, matchTeams, outcome, randomScore, scoreRound,
  seededRandom, SWISS_DEFAULT_RULES, swissConfig, swissTeams,
} from './__fixtures__/swiss-lookahead';
import { generateSwissNextRound } from './swiss';
import { BYE_TEAM_ID, type MatchResult } from './types';

const scenarios = [
  { size: 40, withdrawals: [0, 0], attempts: 2000 },
  { size: 39, withdrawals: [0, 0], attempts: 2000 },
  { size: 38, withdrawals: [0, 0], attempts: 2000 },
  { size: 40, withdrawals: [1, 0], attempts: 500 },
  { size: 40, withdrawals: [2, 0], attempts: 500 },
  { size: 40, withdrawals: [0, 1], attempts: 500 },
  { size: 40, withdrawals: [0, 2], attempts: 500 },
  { size: 40, withdrawals: [1, 1], attempts: 500 },
];

it('A10: preserves three-round Starfield Cup draws for both default rankings', () => {
  const legacyStops: object[] = [];
  const newStops: object[] = [];
  const differences: object[] = [];
  for (const rule of SWISS_DEFAULT_RULES) {
    const config = swissConfig(3, rule);
    for (const [index, { size, withdrawals, attempts }] of scenarios.entries()) {
      const teams = swissTeams(size);
      const opening = firstRound(teams);
      let maxMs = 0;
      let legacyDeadEnds = 0;
      let newDeadEnds = 0;
      let exhausted = 0;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        const seed = 0x20261202 + index * 10000 + attempt;
        const score = randomScore(seededRandom(seed));
        const chooseWithdrawal = seededRandom(seed ^ 0x57a910);
        const withdrawn = new Set<string>();
        const byeTeams = new Set<string>();
        const history: MatchResult[] = [];
        for (let round = 1; round <= 3; round += 1) {
          const active = teams.filter(({ id }) => !withdrawn.has(id));
          for (let count = withdrawals[round - 2] ?? 0; count > 0; count -= 1) {
            const [removed] = active.splice(Math.floor(chooseWithdrawal() * active.length), 1);
            withdrawn.add(removed.id);
          }

          const legacy = round === 1 ? opening : outcome(() => legacySwissNextRound(teams, config, history, withdrawn));
          const started = performance.now();
          const next = round === 1 ? firstRound(teams) : outcome(() => generateSwissNextRound(
            teams, config, history, withdrawn, (stats) => { exhausted += Number(stats.exhausted); },
          ));
          maxMs = Math.max(maxMs, performance.now() - started);
          const state = { rule, size, withdrawals, seed, round, withdrawn: [...withdrawn] };
          if (typeof legacy === 'string') {
            legacyDeadEnds += 1;
            if (index < 3) legacyStops.push({ ...state, error: legacy });
          } else if (!isDeepStrictEqual(next, legacy)) {
            differences.push({ ...state, next, legacy });
          }
          if (typeof next === 'string') {
            newDeadEnds += 1;
            newStops.push({ ...state, error: next });
            break;
          }
          checkedRound(teams, history, next, withdrawn, round);
          for (const match of next) {
            const [team, opponent] = matchTeams(match);
            if (opponent === BYE_TEAM_ID) {
              if (byeTeams.has(team)) throw new Error(`Repeated bye: ${JSON.stringify(state)}, ${team}`);
              byeTeams.add(team);
            }
          }
          history.push(...scoreRound(next, score));
        }
      }
      console.info('A10', { rule, size, withdrawals, attempts, legacyDeadEnds, newDeadEnds, exhausted, maxMs });
      expect(exhausted).toBe(0);
      expect(maxMs, `${rule}, ${size} teams, withdrawals ${withdrawals}`).toBeLessThanOrEqual(100);
    }
  }
  expect(legacyStops, 'Every legacy dead end without withdrawals').toEqual([]);
  expect(newStops, 'Every new dead end').toEqual([]);
  expect(differences, 'Full output differences wherever the legacy engine paired').toEqual([]);
}, 120_000);
