import { describe, expect, it } from 'vitest';
import cycleCases from './__fixtures__/rr-cycles-ranking.cases.json';
import drawCases from './draws.cases.json';
import manualCases from './manual-ranking.cases.json';
import orderCases from './tiebreak-order-rank.cases.json';
import { computeStandings } from './standings';
import { sumSwissFieldMin, swissFieldMinValues } from './swiss-ranking';
import { compareAcrossGroups, tiebreakRuleAllowed, type TiebreakCriterion, type TiebreakRule, type TieResolution } from './tiebreak';
import { NEW_RR_ORDER_RULE, NEW_SWISS_ORDER_RULE, readSwissByeScores } from './tiebreak-order';
import { BYE_TEAM_ID, type MatchResult, type StageConfig } from './types';

const rankingCases: ((typeof orderCases.cases)[number] & Pick<StageConfig, 'byeWinScore' | 'byeLoseScore'>)[] =
  orderCases.cases;

const equivalentRules = [
  ['h2h-ratio-v1', NEW_RR_ORDER_RULE],
  ['h2h-diff-v1', 'rr-v1:rpt.rpd.rpf;end=playoff'],
  ['ratio-v1', 'rr-v1:pr;end=playoff'],
] as const;

const relatedEquivalent: Partial<Record<TiebreakCriterion, TiebreakCriterion>> = {
  relatedPoints: 'headToHead',
  relatedRatio: 'pointsRatio',
  relatedDiff: 'pointsDiff',
  relatedFor: 'pointsFor',
};
const teams = (ids: readonly string[]) => ids.map((id) => ({ id, name: id }));
const result = (key: string, teamAId: string, teamBId: string, scoreA: number, scoreB: number): MatchResult =>
  ({ key, teamAId, teamBId, scoreA, scoreB });

function resultsFor(matches: readonly {
  matchKey: string;
  teamAId: string | null;
  teamBId: string | null;
  scoreA: number | null;
  scoreB: number | null;
}[]): MatchResult[] {
  return matches.map((match) => result(match.matchKey, match.teamAId ?? BYE_TEAM_ID, match.teamBId ?? BYE_TEAM_ID,
    match.scoreA ?? 0, match.scoreB ?? 0));
}

function resolutionsFor(records: readonly { teamIds: string[]; method?: string }[]): TieResolution[] {
  return records.map(({ teamIds, method }) => ({ teamIds, method: method === 'lot' ? 'lot' : 'playoff' }));
}

function checkEquivalent(
  field: ReturnType<typeof teams>,
  matches: MatchResult[],
  allowDraws: boolean,
  assignments?: Record<string, number>,
  resolutions?: TieResolution[],
) {
  for (const [oldRule, newRule] of equivalentRules) {
    const rank = (rule: TiebreakRule) =>
      computeStandings(field, matches, assignments, { rule, allowDraws, resolutions }).map(({ teamId, rank, decidedBy }) => ({
        teamId, rank, decidedBy: decidedBy == null ? decidedBy : relatedEquivalent[decidedBy] ?? decidedBy,
      }));
    expect(rank(newRule)).toEqual(rank(oldRule));
  }
}

describe('A3 old and new preset equivalence', () => {
  it.each(manualCases.cases.filter(({ stage }) => stage.format === 'round_robin'))('$label', (testCase) => {
    const assignments = testCase.entries.some(({ groupNo }) => groupNo !== null)
      ? Object.fromEntries(testCase.entries.map(({ teamId, groupNo }) => [teamId, groupNo ?? 1]))
      : undefined;
    checkEquivalent(testCase.teams, resultsFor(testCase.matches), testCase.stage.config.allowDraws === true,
      assignments, resolutionsFor(testCase.tieResolutions));
  });

  it.each(drawCases.ranking)('$label', (testCase) => {
    checkEquivalent(teams(testCase.teams), testCase.matches.map((match, index) => ({ ...match, key: String(index) })),
      testCase.allowDraws ?? true, undefined, resolutionsFor(testCase.resolutions ?? []));
  });

  it.each(drawCases.rankBlock)('draw rank block: $label', ({ ids, results }) => {
    checkEquivalent(teams(ids), results.map(({ a, b, sa, sb }, index) => result(String(index), a, b, sa, sb)), true);
  });

  it.each(cycleCases)('two cycles: $id', ({ allowDraws, scoresByPair }) => {
    checkEquivalent(teams(['A', 'B', 'C']), Object.entries(scoresByPair).flatMap(([pair, scores]) =>
      scores.map(([sa, sb], index) => result(`${pair}${index}`, pair[0], pair[1], sa, sb))), allowDraws);
  });

  it('keeps diff-v1 head-to-head distinct from the new whole-table difference preset', () => {
    const testCase = manualCases.cases.find(({ label }) => label.startsWith('S1 '))!;
    const matches = resultsFor(testCase.matches);
    const rank = (rule: TiebreakRule) => computeStandings(testCase.teams, matches, undefined, { rule });
    const before = rank('diff-v1');
    const after = rank('rr-v1:pd.pf;end=playoff');
    const separator = before.findIndex(({ decidedBy }) => decidedBy === 'headToHead');
    expect(separator).toBeGreaterThanOrEqual(0);
    const first = before[separator].teamId;
    const second = before[separator + 1].teamId;
    expect(after.find(({ teamId }) => teamId === first)?.rank).toBe(after.find(({ teamId }) => teamId === second)?.rank);
  });
});

describe('A4–A5 shared TS/SQL ranking cases', () => {
  it.each(rankingCases)('$label', ({ rule, entries, matches, tieResolutions, allowDraws, pointsToWin, expected, byeWinScore, byeLoseScore }) => {
    const format = rule.startsWith('rr-') ? 'round_robin' : 'swiss';
    if (!tiebreakRuleAllowed(format, rule)) throw new Error(`Invalid fixture rule: ${rule}`);
    const byeScores = readSwissByeScores(pointsToWin, { byeWinScore, byeLoseScore });
    expect(byeScores.byeWinScore).toBe(byeWinScore);
    expect(byeScores.byeLoseScore).toBe(byeLoseScore);
    if (byeWinScore !== undefined || byeLoseScore !== undefined) expect(rule).toMatch(/^swiss-v3:/);
    const ids = new Set(entries.map(({ teamId }) => teamId));
    expect(ids.size).toBe(entries.length);
    expect(expected).toHaveLength(ids.size);
    expect(new Set(expected.map(({ teamId }) => teamId))).toEqual(ids);
    const assignments = new Map(entries.map(({ teamId, groupNo }) => [teamId, groupNo]));
    for (const match of matches) {
      expect(match.status).toBe('done');
      expect(ids.has(match.teamAId)).toBe(true);
      expect(assignments.get(match.teamAId)).toBe(match.groupNo);
      if (match.teamBId !== null) {
        expect(ids.has(match.teamBId)).toBe(true);
        expect(assignments.get(match.teamBId)).toBe(match.groupNo);
        expect(Number.isInteger(match.scoreA) && Number.isInteger(match.scoreB)).toBe(true);
      } else {
        expect(format).toBe('swiss');
        expect([match.scoreA, match.scoreB]).toEqual([null, null]);
      }
    }
    const rows = computeStandings(teams([...ids]), resultsFor(matches),
      format === 'round_robin' ? Object.fromEntries(entries.map(({ teamId, groupNo }) => [teamId, groupNo ?? 1])) : undefined,
      { rule, allowDraws, pointsToWin, ...byeScores, entrantIds: ids, resolutions: resolutionsFor(tieResolutions) });
    const ranking = rows.map(({ teamId, rank }) => ({ teamId, rank }));
    expect([...ranking].sort((a, b) => a.teamId.localeCompare(b.teamId))).toEqual(expected);
    if (rule === 'rr-v1:rpt.rpr.pd;end=playoff') {
      // A and B share the best related ratio. Re-reading their meeting puts A
      // first, while continuing to whole-field differential favors B.
      expect(rows.map(({ decidedBy }) => decidedBy)).toEqual(['relatedPoints', 'relatedRatio', 'wins', null]);
      const withoutRestart = [...rows.slice(0, 2)].sort((a, b) => b.pointsDiff - a.pointsDiff)
        .map(({ teamId }, i) => ({ teamId, rank: i + 1 }))
        .concat(ranking.slice(2));
      expect(withoutRestart).toEqual([
        { teamId: 'B', rank: 1 }, { teamId: 'A', rank: 2 }, { teamId: 'C', rank: 3 }, { teamId: 'D', rank: 4 },
      ]);
      expect(withoutRestart).not.toEqual(ranking);
    }
    if (rule === 'rr-v1:pd.rpr;end=playoff') {
      expect(rows.map(({ decidedBy }) => decidedBy)).toEqual(['relatedRatio', 'pointsDiff', 'wins', null]);
    }
    if (rule === NEW_SWISS_ORDER_RULE) {
      expect(rows.map((row) => [row.teamId, ...row.tiebreakValues!.slice(0, 2).map(({ value }) => value)])).toEqual([
        ['B', 5, 16], ['C', 5, 15], ['A', 5, 13], ['D', 6, 14], ['E', 4, 15],
      ]);
    }
  });
});

describe('A4–A5 cases specific to the live TS table', () => {
  it('stops at a related criterion before each team has met an opponent in the tie', () => {
    const matches = [result('ab', 'A', 'B', 13, 5), result('bd', 'B', 'D', 13, 2), result('cd', 'C', 'D', 13, 8)];
    const rows = computeStandings(teams(['A', 'B', 'C', 'D']), matches, undefined, {
      rule: NEW_RR_ORDER_RULE, resolutions: [{ teamIds: ['B', 'C', 'A'], method: 'playoff' }],
    });
    expect(rows.slice(0, 3).map(({ teamId, rank, tieResolution }) => [teamId, rank, tieResolution])).toEqual([
      ['A', 1, null], ['B', 1, null], ['C', 1, null],
    ]);
  });

  const games = [
    result('swiss:r1:m1', 'A', BYE_TEAM_ID, 0, 0),
    result('swiss:r1:m2', 'B', 'C', 13, 4),
    result('swiss:r2:m1', 'X', 'A', 13, 5),
    result('swiss:r2:m2', 'C', 'B', 13, 8),
  ];

  it('counts a match against a withdrawn team outside the table as zero', () => {
    const rows = [{ teamId: 'A', won: 1 }, { teamId: 'B', won: 1 }, { teamId: 'C', won: 1 }];
    expect(swissFieldMinValues(rows, games, new Set(['A', 'B', 'C'])).get('A')).toEqual({ ow: 2, oow: 2 });
  });

  it.each([undefined, new Set(['missing'])])('falls back to all rows when the entrant intersection is %s', (entrantIds) => {
    const rows = [{ teamId: 'A', won: 1 }, { teamId: 'B', won: 1 }, { teamId: 'C', won: 1 }, { teamId: 'X', won: 0 }];
    expect(swissFieldMinValues(rows, games, entrantIds).get('A')).toEqual({ ow: 0, oow: 2 });
  });

  it('includes match-only teams in the ranked table but excludes them from the minimum', () => {
    const matches = games.map((game) => game.teamAId === 'X' ? { ...game, scoreA: 5, scoreB: 13 } : game);
    const rows = computeStandings(teams(['A', 'B', 'C', 'X']), matches, undefined, {
      rule: NEW_SWISS_ORDER_RULE, entrantIds: new Set(['A', 'B', 'C']), pointsToWin: 13,
    });
    expect(rows.find(({ teamId }) => teamId === 'X')?.rank).toBe(4);
    expect(rows[0].tiebreakValues?.slice(0, 2)).toEqual([{ code: 'ow', value: 1 }, { code: 'oow', value: 3 }]);
  });

  it('counts the full win total of a match-only opponent', () => {
    const rows = [{ teamId: 'A', won: 2 }, { teamId: 'B', won: 2 }, { teamId: 'C', won: 1 }, { teamId: 'X', won: 1 }];
    const results = [...games, result('swiss:r3:m1', 'A', 'C', 13, 4)];
    expect(swissFieldMinValues(rows, results, new Set(['A', 'B', 'C'])).get('A')).toEqual({ ow: 6, oow: 20 });
  });
});

// FIPJP 2021, pp. 2–3: https://www.fipjp.org/images/actualit%C3%A9s2021/WOMAN_%202021_RESULTS.pdf
// FIPJP 2025, pp. 4–5: https://douaisis2025.fipjp.com/images/RESULTATS%20DOUAI%202025%20-%20WOMEN_%20COMPLET.pdf
// 2025 qualification standings: https://douaisis2025.fipjp.com/images/wmondial/classt-definitif.jpg
it.each([
  // SWE: bye, USA, ITA, ENG, LAT.
  { label: '2021 Sweden', wins: [null, 2, 4, 2, 2], bhn: [null, 14, 14, 11, 11], minWins: 1, minBhn: 8, ow: 11, oow: 58 },
  // SCO: KOR, LTU, FIN, bye, WAL.
  { label: '2025 Scotland', wins: [1, 1, 2, null, 1], bhn: [13, 9, 11, null, 14], minWins: 0, minBhn: 5, ow: 5, oow: 52 },
])('A5 reproduces official component totals for $label', ({ wins, bhn, minWins, minBhn, ow, oow }) => {
  const half = (values: (number | null)[]) => values.map((value) => value === null ? null : 2 * value);
  expect(sumSwissFieldMin(half(wins), minWins * 2)).toBe(ow * 2);
  expect(sumSwissFieldMin(half(bhn), minBhn * 2)).toBe(oow * 2);
});

it.each(equivalentRules)('A9 compares across groups equally for %s and %s', (oldRule, newRule) => {
  for (const { rows } of drawCases.crossGroup) {
    const lines = rows.map(({ played, won, points, pf, pa }) => ({ played, won, points, pointsFor: pf, pointsAgainst: pa }));
    for (const draws of [false, true]) {
      for (const a of lines) for (const b of lines) {
        expect(compareAcrossGroups(newRule, a, b, draws)).toBe(compareAcrossGroups(oldRule, a, b, draws));
      }
    }
  }
});
