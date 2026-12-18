import { isDeepStrictEqual } from 'node:util';
import { generateSwissNextRound as legacySwissNextRound } from './swiss-9823140b';
import { generateSwissNextRound, pairSwissFirstRound } from '../swiss';
import type { SwissLookaheadStats } from '../swiss-lookahead';
import { NEW_SWISS_TIEBREAK_RULE, SWISS_TEMPLATE_RULES } from '../swiss-ranking';
import { BYE_TEAM_ID, type GeneratedMatch, type MatchResult, type StageConfig, type Team } from '../types';

export const SWISS_DEFAULT_RULES = [NEW_SWISS_TIEBREAK_RULE, SWISS_TEMPLATE_RULES['opponent-wins']] as const;

export function swissTeams(size: number): Team[] {
  return Array.from({ length: size }, (_, index) => ({
    id: `t${index + 1}`, name: `Team ${index + 1}`, seed: index + 1,
  }));
}

export function swissConfig(roundCount: number, tiebreakRule: StageConfig['tiebreakRule']): StageConfig {
  return { format: 'swiss', pointsToWin: 13, time: { mode: 'timed', minutes: 30, bufferMinutes: 5 }, roundCount, tiebreakRule };
}

export function firstRound(teams: readonly Team[]): GeneratedMatch[] {
  return pairSwissFirstRound(teams.map(({ id }) => id));
}

export function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function matchTeams({ key, a, b }: GeneratedMatch): [string, string] {
  if (a.kind !== 'team' || (b.kind !== 'team' && b.kind !== 'bye')) {
    throw new Error(`Unexpected Swiss slots for ${key}`);
  }
  return [a.teamId, b.kind === 'team' ? b.teamId : BYE_TEAM_ID];
}

export function scoreRound(
  matches: readonly GeneratedMatch[],
  score: () => [number, number],
): MatchResult[] {
  return matches.map((match) => {
    const [teamAId, teamBId] = matchTeams(match);
    const [scoreA, scoreB] = teamBId === BYE_TEAM_ID ? [0, 0] : score();
    return { key: match.key, teamAId, teamBId, scoreA, scoreB };
  });
}

export function randomScore(random: () => number): () => [number, number] {
  return () => {
    const loser = Math.floor(random() * 13);
    return random() < 0.5 ? [13, loser] : [loser, 13];
  };
}

export function pairId(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export function checkedRound(
  teams: readonly Team[],
  history: readonly MatchResult[],
  matches: readonly GeneratedMatch[],
  withdrawn: ReadonlySet<string>,
  round: number,
): void {
  const active = new Set(teams.filter(({ id }) => !withdrawn.has(id)).map(({ id }) => id));
  const priorGames = new Set(history.map(({ teamAId, teamBId }) => pairId(teamAId, teamBId)));
  const byeCounts = new Map([...active].map((id) => [id, 0]));
  for (const { teamAId, teamBId } of history) {
    const id = teamAId === BYE_TEAM_ID ? teamBId : teamAId;
    if ((teamAId === BYE_TEAM_ID || teamBId === BYE_TEAM_ID) && byeCounts.has(id)) {
      byeCounts.set(id, (byeCounts.get(id) ?? 0) + 1);
    }
  }
  const minimum = Math.min(...byeCounts.values());
  const expectedByes = active.size % 2;
  let byes = 0;
  for (const [index, match] of matches.entries()) {
    const [a, b] = matchTeams(match);
    if (match.key !== `swiss:r${round}:m${index + 1}` || match.round !== round || !active.delete(a)) {
      throw new Error(`Invalid Swiss match ${match.key}: ${a} vs ${b}`);
    }
    if (b === BYE_TEAM_ID) {
      byes += 1;
      if (byeCounts.get(a) !== minimum || index !== matches.length - 1) {
        throw new Error(`Invalid bye for ${a} in ${match.key}`);
      }
    } else if (!active.delete(b) || priorGames.has(pairId(a, b))) {
      throw new Error(`Invalid opponent ${b} for ${a} in ${match.key}`);
    }
  }
  if (active.size !== 0 || byes !== expectedByes) {
    throw new Error(`Incomplete round ${round}: ${[...active]} left, ${byes} byes`);
  }
}

export function outcome(draw: () => GeneratedMatch[]): GeneratedMatch[] | string {
  try {
    return draw();
  } catch (error) {
    if (!(error instanceof Error) || !/^no repeat-free Swiss pairing exists for round \d+$/.test(error.message)) throw error;
    return error.message;
  }
}

export function observeDraw() {
  let calls = 0;
  let exhausted = 0;
  let mostNodes = 0;
  let maxMs = 0;
  return {
    draw(teams: readonly Team[], config: StageConfig, history: MatchResult[], withdrawn?: ReadonlySet<string>) {
      calls += 1;
      const start = performance.now();
      const result = outcome(() => generateSwissNextRound(teams, config, history, withdrawn, (stats) => {
        exhausted += Number(stats.exhausted);
        mostNodes = Math.max(mostNodes, stats.usedNodes);
      }));
      maxMs = Math.max(maxMs, performance.now() - start);
      return result;
    },
    numbers() { return { calls, exhausted, mostNodes, maxMs }; },
  };
}

export function timedDraw(teams: readonly Team[], config: StageConfig, history: MatchResult[], withdrawn?: ReadonlySet<string>) {
  let stats: SwissLookaheadStats = { usedNodes: 0, exhausted: false };
  let beforeFallbackMs = 0;
  const start = performance.now();
  const result = outcome(() => generateSwissNextRound(teams, config, history, withdrawn, (observed) => {
    beforeFallbackMs = performance.now() - start;
    stats = observed;
  }));
  return { result, ms: performance.now() - start, beforeFallbackMs, ...stats };
}

function roundRobinHistory(teams: readonly Team[], masks: number[]): MatchResult[] {
  // In a 32-team round robin, every nonzero XOR mask gives a full round.
  // Start with mask 16 (the opening fold). The lower seed wins each game.
  return masks.flatMap((mask, index) => teams.flatMap(({ id }, team) => {
    const opponent = team ^ mask;
    return team < opponent ? [{ teamAId: id, teamBId: teams[opponent].id, scoreA: 13, scoreB: 0 }] : [];
  }).map((match, game) => ({ ...match, key: `swiss:r${index + 1}:m${game + 1}` })));
}

function strandedHistory(teams: readonly Team[]): MatchResult[] {
  const left = teams.slice(0, 23);
  const right = teams.slice(23);
  // Play every cross-group game and one game for the two extra teams per
  // round. The unused edges are confined to two odd components (23 and 25).
  return right.flatMap((_, round) => {
    const rightAt = (index: number) => right[(round + index) % right.length].id;
    return [...left.map(({ id }, index) => [id, rightAt(index)]), [rightAt(23), rightAt(24)]]
      .map(([teamAId, teamBId], game) => ({
        key: `swiss:r${round + 1}:m${game + 1}`, teamAId, teamBId, scoreA: 13, scoreB: 0,
      }));
  });
}

export const SWISS_BUDGET_STRANDED_CASE = '48 teams / 31 rounds / round 26';

export function swissBudgetCases() {
  const large = swissTeams(32);
  const nearRoundRobin = swissConfig(31, 'diff-v1');
  const field = swissTeams(14);
  const infeasible = swissConfig(13, SWISS_DEFAULT_RULES[0]);
  const withdrawn = new Set(['t13', 't14']);
  const stranded = swissTeams(48);
  return [
    {
      name: '32 teams / 31 rounds / round 10', round: 10, teams: large, config: nearRoundRobin,
      history: roundRobinHistory(large, [16, 31, 30, 29, 28, 27, 26, 25, 24]),
      withdrawn: new Set<string>(), impossible: false,
    },
    {
      name: '32 teams / 31 rounds / round 20', round: 20, teams: large, config: nearRoundRobin,
      history: roundRobinHistory(large, [...Array.from({ length: 16 }, (_, index) => index + 16), 15, 14, 13]),
      withdrawn: new Set<string>(), impossible: false,
    },
    {
      // After the first round, the remaining 12 teams need 12 more games
      // each and have at most 11 possible opponents. The current round
      // still has many perfect matchings to consider.
      name: '14 to 12 teams / impossible after withdrawals', round: 2, teams: field, config: infeasible,
      history: scoreRound(firstRound(field), randomScore(seededRandom(0x91714))),
      withdrawn, impossible: true,
    },
    {
      // v1.81.0's single-round search already grew exponentially for large
      // near-round-robin fields with no current pairing (this construction:
      // 40 teams 34 ms, 48 teams 326 ms, 56 teams 3.1 s). That search is
      // still required when lookahead reaches its cap before a first draw.
      name: SWISS_BUDGET_STRANDED_CASE, round: 26, teams: stranded, config: nearRoundRobin,
      history: strandedHistory(stranded), withdrawn: new Set<string>(), impossible: true,
    },
  ];
}

export function measureSwissBudgetCase({
  name, teams, config, history, withdrawn,
}: ReturnType<typeof swissBudgetCases>[number]) {
  const draws = [];
  const measureLegacy = () => {
    const start = performance.now();
    const result = outcome(() => legacySwissNextRound(teams, config, history, withdrawn));
    return { result, ms: performance.now() - start };
  };
  const measureNext = () => timedDraw(teams, config, history, withdrawn);
  for (let run = 0; run < (name === SWISS_BUDGET_STRANDED_CASE ? 7 : 1); run += 1) {
    let next;
    let old;
    if (run % 2 === 0) {
      old = measureLegacy();
      next = measureNext();
    } else {
      next = measureNext();
      old = measureLegacy();
    }
    draws.push({ next, old, changed: !isDeepStrictEqual(next.result, old.result) });
  }
  return draws;
}
