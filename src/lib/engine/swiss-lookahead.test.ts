import { isDeepStrictEqual } from 'node:util';
import { expect, it } from 'vitest';
import { generateSwissNextRound as legacySwissNextRound } from './__fixtures__/swiss-9823140b';
import { makeSwissOracle } from './__fixtures__/swiss-brute-force';
import {
  checkedRound, firstRound, matchTeams, observeDraw, outcome, randomScore, scoreRound, seededRandom,
  SWISS_DEFAULT_RULES, swissConfig, swissTeams,
} from './__fixtures__/swiss-lookahead';
import { swissTemplateRule } from './swiss-ranking';
import { BYE_TEAM_ID, type GeneratedMatch, type MatchResult, type StageConfig, type Team } from './types';

const NEVER_WITHDRAWN = new Set<string>();
const ZERO_SCORE = (): [number, number] => [0, 0];
const A1_RULES = [
  SWISS_DEFAULT_RULES[0], swissTemplateRule('opponent-wins', 2),
  swissTemplateRule('diff', 2), swissTemplateRule('chess', 2), 'diff-v1',
] as const;

function checkChangedFirstChoice(
  oracle: ReturnType<typeof makeSwissOracle>,
  teams: readonly Team[],
  config: StageConfig,
  history: MatchResult[],
  round: number,
  next: GeneratedMatch[] | string,
  previous: GeneratedMatch[] | string,
): boolean {
  if (isDeepStrictEqual(next, previous)) return false;
  if (typeof previous === 'string' || typeof next === 'string') {
    throw new Error(`Inconsistent draw availability: ${JSON.stringify({ config, round, history, next, previous })}`);
  }
  const remaining = config.roundCount! - round;
  if (oracle(teams, [...history, ...scoreRound(previous, ZERO_SCORE)], remaining)) {
    throw new Error(`A3(b): replaced a viable legacy draw: ${JSON.stringify({ config, round, history, previous, next })}`);
  }
  return true;
}

function exhaustiveFiveTeams(
  teams: Team[],
  config: StageConfig,
  draw: (history: MatchResult[]) => GeneratedMatch[] | string,
  onDraw?: (history: MatchResult[], round: number, matches: GeneratedMatch[]) => void,
) {
  const opening = firstRound(teams);
  const points = [0, 6, 12];
  const scores: [number, number][] = points.flatMap((loser) => [[13, loser], [loser, 13]]);
  const total = config.roundCount!;
  let deadEnds = 0;
  let finished = 0;
  let firstDeadEnd: { path: number; round: number; error: string } | undefined;
  function visit(history: MatchResult[], round: number, path: number): void {
    const matches = round === 1 ? opening : draw(history);
    if (typeof matches === 'string') {
      deadEnds += 36 ** Math.max(0, 4 - round);
      firstDeadEnd ??= { path, round, error: matches };
      return;
    }
    onDraw?.(history, round, matches);
    if (round === total) {
      finished += 1;
      return;
    }
    if (round > 3) {
      const score = randomScore(seededRandom(0x5a171 + path));
      visit([...history, ...scoreRound(matches, score)], round + 1, path);
      return;
    }
    for (let next = 0; next < 36; next += 1) {
      let score = next;
      const results = scoreRound(matches, () => {
        const selected = scores[score % 6];
        score = Math.floor(score / 6);
        return selected;
      });
      visit([...history, ...results], round + 1, path * 36 + next);
    }
  }
  visit([], 1, 0);
  return { deadEnds, finished, firstDeadEnd };
}

it('A1 / A3(b) / A9(1,3): exhausts five-team score paths and proves every changed legacy first choice is a dead end', () => {
  const clock = performance.now();
  const teams = swissTeams(5);
  const oracle = makeSwissOracle();
  const totals = [];
  for (const rule of A1_RULES) {
    for (const rounds of [4, 5]) {
      const config = swissConfig(rounds, rule);
      const observed = observeDraw();
      const legacy = (history: MatchResult[]) => outcome(() => legacySwissNextRound(teams, config, history));
      let changed = 0;
      const next = exhaustiveFiveTeams(teams, config, (history) => observed.draw(teams, config, history), (history, round, matches) => {
        checkedRound(teams, history, matches, NEVER_WITHDRAWN, round);
        if (round > 1) changed += Number(checkChangedFirstChoice(oracle, teams, config, history, round, matches, legacy(history)));
      });
      const baseline = exhaustiveFiveTeams(teams, config, legacy);
      const stats = observed.numbers();
      totals.push({ rule, rounds, next, legacyDeadEnds: baseline.deadEnds, changed, ...stats });
      expect(next.deadEnds, JSON.stringify(totals.at(-1))).toBe(0);
      expect(next.finished).toBe(46_656);
      expect(baseline.deadEnds + baseline.finished).toBe(46_656);
      if (rule === A1_RULES[0]) expect(baseline.deadEnds).toBe(11_664);
      expect(stats.exhausted).toBe(0);
    }
  }
  for (const row of totals) console.info('A1/A3(b)/A9(3)', JSON.stringify(row));
  console.info('A9(1) A1 total ms', performance.now() - clock);
}, 240_000);

function scoreForRound(seed: number, round: number) {
  return randomScore(seededRandom(seed ^ Math.imul(round, 0x17c3fa91)));
}

const NEAR_FULL = [
  [6, 4], [6, 5], [7, 6], [7, 7], [8, 6], [8, 7], [9, 8], [9, 9],
  [10, 8], [10, 9], [11, 10], [11, 11], [12, 7], [12, 9], [12, 10], [12, 11],
] as const;

it('A2 / A3(b) / A9(3): finishes 6–12 team events with both rankings and proves every changed legacy first choice is a dead end', () => {
  const oracle = makeSwissOracle();
  const runs = 2000;
  const totals = [];
  for (const rule of SWISS_DEFAULT_RULES) {
    for (const [index, [size, rounds]] of NEAR_FULL.entries()) {
      const teams = swissTeams(size);
      const config = swissConfig(rounds, rule);
      const opening = firstRound(teams);
      const observed = observeDraw();
      let legacyDeadEnds = 0;
      let deadEnds = 0;
      let changed = 0;
      let firstDeadEnd: { seed: number; round: number; error: string } | undefined;

      for (let attempt = 0; attempt < runs; attempt += 1) {
        const seed = 0x21002 + index * 10000 + attempt;
        const initial = scoreRound(opening, scoreForRound(seed, 1));
        let history: MatchResult[] | null = [...initial];
        let legacyHistory: MatchResult[] | null = [...initial];
        for (let round = 2; round <= rounds; round += 1) {
          const legacy = (results: MatchResult[]) => outcome(() => legacySwissNextRound(teams, config, results));
          const previous = legacyHistory === null ? null : legacy(legacyHistory);
          if (history !== null) {
            const matches = observed.draw(teams, config, history);
            const legacyAtState = legacyHistory !== null && isDeepStrictEqual(history, legacyHistory)
              ? previous! : legacy(history);
            if (typeof matches === 'string') {
              firstDeadEnd ??= { seed, round, error: matches };
              deadEnds += 1;
              history = null;
            } else {
              checkedRound(teams, history, matches, NEVER_WITHDRAWN, round);
              changed += Number(checkChangedFirstChoice(oracle, teams, config, history, round, matches, legacyAtState));
              history.push(...scoreRound(matches, scoreForRound(seed, round)));
            }
          }
          if (typeof previous === 'string') {
            legacyDeadEnds += 1;
            legacyHistory = null;
          } else if (previous !== null) {
            legacyHistory!.push(...scoreRound(previous, scoreForRound(seed, round)));
          }
        }
      }
      const stats = observed.numbers();
      const result = { rule, size, rounds, runs, legacyDeadEnds, deadEnds, changed, firstDeadEnd, ...stats };
      totals.push(result);
      expect(deadEnds, JSON.stringify(result)).toBe(0);
      expect(stats.exhausted, JSON.stringify(result)).toBe(0);
    }
  }
  for (const row of totals) console.info('A2/A3(b)/A9(3)', JSON.stringify(row));
}, 240_000);

it('A3(a): leaves every common full-round output identical under both default rankings', () => {
  const settings = [[8, 3], [12, 5], [16, 4], [16, 5], [16, 6], [16, 7], [20, 5], [24, 5], [32, 5], [32, 6]];
  for (const rule of SWISS_DEFAULT_RULES) {
    for (const [index, [size, rounds]] of settings.entries()) {
      const teams = swissTeams(size);
      const opening = firstRound(teams);
      const config = swissConfig(rounds, rule);
      const observed = observeDraw();
      for (let attempt = 0; attempt < 2000; attempt += 1) {
        const seed = 0x61239 + index * 10000 + attempt;
        const history = scoreRound(opening, scoreForRound(seed, 1));
        for (let round = 2; round <= rounds; round += 1) {
          const matches = observed.draw(teams, config, history);
          const legacy = outcome(() => legacySwissNextRound(teams, config, history));
          if (typeof matches === 'string' || !isDeepStrictEqual(matches, legacy)) {
            throw new Error(`A3(a): ${JSON.stringify({ rule, size, rounds, seed, round, matches, legacy })}`);
          }
          history.push(...scoreRound(matches, scoreForRound(seed, round)));
        }
      }
      console.info('A3(a)', JSON.stringify({ rule, size, rounds, runs: 2000, ...observed.numbers() }));
    }
  }
}, 240_000);

it('A3(c) / A4: preserves the legacy result with no round count, at or past the last round, or with no feasible future', () => {
  const teams = swissTeams(5);
  const config = swissConfig(5, SWISS_DEFAULT_RULES[0]);
  const score = scoreForRound(0x20261202, 1);
  const observed = observeDraw();
  const starting = scoreRound(firstRound(teams), score);
  for (const roundCount of [undefined, 1, 2]) {
    const settings = { ...config, roundCount };
    expect(observed.draw(teams, settings, starting)).toEqual(legacySwissNextRound(teams, settings, starting));
  }
  expect(observed.numbers().mostNodes).toBe(0);

  const rounds = [
    [['t1', 't3'], ['t2', 't4'], ['t5', BYE_TEAM_ID]],
    [['t5', 't3'], ['t4', 't1'], ['t2', BYE_TEAM_ID]],
    [['t5', 't4'], ['t2', 't3'], ['t1', BYE_TEAM_ID]],
  ];
  const stranded = rounds.flatMap((pairs, index) => pairs.map(([teamAId, teamBId], match) => ({
    key: `swiss:r${index + 1}:m${match + 1}`, teamAId, teamBId, scoreA: 13, scoreB: 7,
  })));
  const legacy = outcome(() => legacySwissNextRound(teams, config, stranded));
  expect(legacy).toBe('no repeat-free Swiss pairing exists for round 4');
  expect(observed.draw(teams, config, stranded)).toEqual(legacy);

  const field = swissTeams(6);
  const withdrawn = new Set(['t5', 't6']);
  const history = scoreRound(firstRound(field), score);
  const oracle = makeSwissOracle();
  expect(oracle(field.slice(0, 4), history, 4)).toBe(false);
  expect(observed.draw(field, config, history, withdrawn)).toEqual(legacySwissNextRound(field, config, history, withdrawn));
});

it('A5(i–iii) / A9(3): across a withdrawal, completes every feasible season and keeps the legacy draw for infeasible ones', () => {
  const oracle = makeSwissOracle();
  const runs = 500;
  const totals = [];
  for (const rule of SWISS_DEFAULT_RULES) {
    for (const size of [8, 6, 7, 9]) {
      const teams = swissTeams(size);
      const opening = firstRound(teams);
      // The original field determines the configured limit. The rounds cannot
      // change once a withdrawal reduces the active field.
      const limit = size - Number(size % 2 === 0);
      for (const rounds of [limit - 1, limit]) {
        const config = swissConfig(rounds, rule);
        for (let k = 1; k <= rounds - 2; k += 1) {
          const observed = observeDraw();
          let feasible = 0;
          let infeasible = 0;
          let deadEnds = 0;
          for (let attempt = 0; attempt < runs; attempt += 1) {
            const seed = 0x5fd910 + size * 100_000 + rounds * 1000 + k * runs + attempt;
            const chooseWithdrawal = seededRandom(seed ^ 0x1ec79);
            const removed = teams[Math.floor(chooseWithdrawal() * size)].id;
            const withdrawn = new Set([removed]);
            const active = teams.filter(({ id }) => id !== removed);
            const history = scoreRound(opening, scoreForRound(seed, 1));
            let canFinish = false;
            for (let round = 2; round <= rounds; round += 1) {
              if (round === k + 1) {
                canFinish = oracle(active, history, rounds - k);
                if (canFinish) feasible += 1;
                else infeasible += 1;
              }
              const excluded = round > k ? withdrawn : NEVER_WITHDRAWN;
              const next = observed.draw(teams, config, history, excluded);
              const state = { rule, size, rounds, k, seed, round, removed };
              if (round > k && !canFinish) {
                const legacy = outcome(() => legacySwissNextRound(teams, config, history, withdrawn));
                if (!isDeepStrictEqual(next, legacy)) {
                  throw new Error(`A5: changed an infeasible draw: ${JSON.stringify({ ...state, next, legacy })}`);
                }
              }
              if (typeof next === 'string') {
                if (round <= k || canFinish) throw new Error(`A5: feasible draw failed: ${JSON.stringify({ ...state, next })}`);
                deadEnds += 1;
                break;
              }
              checkedRound(teams, history, next, excluded, round);
              history.push(...scoreRound(next, scoreForRound(seed, round)));
            }
          }
          const stats = observed.numbers();
          const result = { rule, size, rounds, k, runs, feasible, infeasible, deadEnds, ...stats };
          totals.push(result);
          expect(feasible + infeasible).toBe(runs);
          expect(stats.exhausted, JSON.stringify(result)).toBe(0);
        }
      }
    }
  }
  for (const row of totals) console.info('A5(i–iii)/A9(3)', JSON.stringify(row));
}, 240_000);

it('A5(iv): skips the lowest-ranked eligible bye when it makes the round impossible after a withdrawal', () => {
  const teams = swissTeams(6);
  const config = swissConfig(5, 'diff-v1');
  const withdrawn = new Set(['t6']);
  const remaining = teams.filter(({ id }) => id !== 't6');
  const history = [
    [['t2', 't4', 0, 13], ['t3', 't6', 1, 13], ['t1', 't5', 13, 6]],
    [['t1', 't3', 13, 1], ['t4', 't6', 6, 13], ['t2', 't5', 0, 13]],
    [['t2', 't6', 0, 13], ['t3', 't5', 1, 13], ['t1', 't4', 13, 6]],
  ].flatMap((round, index) => round.map(([teamAId, teamBId, scoreA, scoreB], match) => ({
    key: `swiss:r${index + 1}:m${match + 1}`, teamAId, teamBId, scoreA, scoreB,
  }))) as MatchResult[];
  const oracle = makeSwissOracle();
  const observed = observeDraw();

  // W56 line 74: the remaining graph is the path t1–t2–t3–t4–t5.
  // All five teams have zero byes, and t2 ranks last (0 wins, -39 PD).
  // With a t2 bye this round has no matching. The legacy draw skips t2
  // and gives t3 the bye, but that leaves round five impossible. The
  // oracle finds that two rounds can still be played by giving t1 and t5
  // the two byes, so the new draw must finish both rounds.
  expect(oracle(remaining.filter(({ id }) => id !== 't2'), history, 1)).toBe(false);
  expect(oracle(remaining, history, 2)).toBe(true);
  const legacy = legacySwissNextRound(teams, config, history, withdrawn);
  expect(matchTeams(legacy.at(-1)!)).toEqual(['t3', BYE_TEAM_ID]);
  expect(oracle(remaining, [...history, ...scoreRound(legacy, ZERO_SCORE)], 1)).toBe(false);

  for (let round = 4; round <= 5; round += 1) {
    const matches = observed.draw(teams, config, history, withdrawn);
    if (typeof matches === 'string') throw new Error(matches);
    checkedRound(teams, history, matches, withdrawn, round);
    expect(['t1', 't5']).toContain(matchTeams(matches.at(-1)!)[0]);
    history.push(...scoreRound(matches, scoreForRound(0x56, round)));
  }
  const stats = observed.numbers();
  console.info('A5(iv)/A9(3)', JSON.stringify({ legacyBye: 't3', feasible: true, ...stats }));
  expect(stats.exhausted).toBe(0);
});
