import { describe, expect, it } from 'vitest';

import { unresolvedTies } from '@/lib/stages/tie-prompt';

import cases from './__fixtures__/rr-cycles-ranking.cases.json';
import { computeStandings } from './standings';
import { TIEBREAK_RULES } from './tiebreak';
import type { MatchResult } from './types';

const teams = ['A', 'B', 'C'].map((id) => ({ id, name: id }));
const firstCyclePairs = ['BC', 'AC', 'AB'] as const;

function resultsFor(scoresByPair: (typeof cases)[number]['scoresByPair']): MatchResult[] {
  return [0, 1].flatMap((cycle) => firstCyclePairs.map((pair, index) => {
    const [first, second] = pair;
    const [scoreFirst, scoreSecond] = scoresByPair[pair][cycle];
    return {
      key: `rr:g1:r${cycle * firstCyclePairs.length + index + 1}:m1`,
      teamAId: cycle === 0 ? first : second,
      teamBId: cycle === 0 ? second : first,
      scoreA: cycle === 0 ? scoreFirst : scoreSecond,
      scoreB: cycle === 0 ? scoreSecond : scoreFirst,
    };
  }));
}

describe.each(cases)('two-cycle ranking $id', ({ id, allowDraws, scoresByPair, expected }) => {
  const rules = allowDraws ? TIEBREAK_RULES : ['legacy', ...TIEBREAK_RULES] as const;

  it.each(rules)('ranks all six results under %s', (rule) => {
    const options = rule === 'legacy' ? undefined : { rule, allowDraws };
    const standings = computeStandings(teams, resultsFor(scoresByPair), undefined, options);
    const rows = expected[rule]!.flatMap((teamIds, index, rankGroups) => {
      const rank = 1 + rankGroups.slice(0, index).reduce((count, group) => count + group.length, 0);
      return teamIds.map((teamId) => ({ teamId, rank, played: 4 }));
    });
    expect(standings.map(({ teamId, rank, played }) => ({ teamId, rank, played }))).toEqual(rows);

    if (id === 'K3') {
      expect(unresolvedTies({
        group: null,
        standings,
        advancement: new Map(),
        slots: null,
        outstanding: 0,
        drawnOutstanding: 0,
      }, true)).toEqual([{ rank: 1, teamIds: ['A', 'B'] }]);
    }
  });
});
