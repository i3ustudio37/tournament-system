import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  SWISS_RULE_CASES,
  SWISS_RULE_FRAGMENT,
  renderSwissRuleFixture,
} from '../../../scripts/pgtap-cases-sql.mjs';

import { computeStandings } from './standings';
import {
  SWISS_TEMPLATE_RULES,
  formatSwissRule,
  normalizeSwissRule,
  parseSwissRule,
  swissHalfWinValues,
  swissRoundOf,
  templateOf,
  type SwissOpponentBye,
  type SwissSelfBye,
} from './swiss-ranking';
import { normalizeTiebreakRule, tiebreakRuleAllowed, type TiebreakRule } from './tiebreak';
import { BYE_TEAM_ID, type MatchResult, type Team } from './types';

const ROOT = path.resolve(__dirname, '../../..');
const read = (relative: string) => readFileSync(path.join(ROOT, relative), 'utf8');
const cases = JSON.parse(read(SWISS_RULE_CASES)) as { cases: { label: string; value: string; valid: boolean }[] };

function team(id: string): Team {
  return { id, name: id.toUpperCase(), seed: null };
}

const counters = new Map<number, number>();
function m(round: number, teamAId: string, scoreA: number, scoreB: number, teamBId: string): MatchResult {
  const n = (counters.get(round) ?? 0) + 1;
  counters.set(round, n);
  return { key: `swiss:r${round}:m${n}`, teamAId, teamBId, scoreA, scoreB };
}
function bye(round: number, teamId: string): MatchResult {
  return { key: `swiss:r${round}:m9`, teamAId: teamId, teamBId: BYE_TEAM_ID, scoreA: 0, scoreB: 0 };
}

/** Analysis §2.1 / plan §2.4: six teams, three rounds, no bye. */
const sixTeams = ['a', 'b', 'c', 'd', 'e', 'f'].map(team);
const sixResults = [
  m(1, 'a', 13, 11, 'b'),
  m(1, 'c', 13, 3, 'd'),
  m(1, 'e', 13, 10, 'f'),
  m(2, 'a', 13, 12, 'e'),
  m(2, 'c', 13, 1, 'f'),
  m(2, 'b', 13, 11, 'd'),
  m(3, 'a', 13, 10, 'c'),
  m(3, 'b', 13, 12, 'e'),
  m(3, 'd', 13, 9, 'f'),
];

/** Five teams, three rounds, one bye a round (E, D, B). */
const fiveTeams = ['a', 'b', 'c', 'd', 'e'].map(team);
const fiveResults = [
  m(1, 'a', 13, 5, 'b'),
  m(1, 'c', 13, 7, 'd'),
  bye(1, 'e'),
  m(2, 'a', 13, 10, 'c'),
  m(2, 'e', 13, 9, 'b'),
  bye(2, 'd'),
  m(3, 'a', 13, 6, 'd'),
  m(3, 'c', 13, 12, 'e'),
  bye(3, 'b'),
];

function rows(teams: Team[], results: MatchResult[]) {
  return computeStandings(teams, results).map((s) => ({ teamId: s.teamId, won: s.won }));
}

function values(teams: Team[], results: MatchResult[], self: SwissSelfBye, opp: SwissOpponentBye) {
  const half = swissHalfWinValues(rows(teams, results), results, { self, opp });
  return Object.fromEntries(
    [...half].map(([id, v]) => [
      id,
      { ow: v.ow / 2, owc1: v.owc1 / 2, owm: v.owm / 2, oow: v.oow / 2, bow: v.bow / 2, prog: v.prog / 2 },
    ]),
  );
}

describe('swiss-v1 rule strings', () => {
  it.each(cases.cases.map((c) => [c.label, c] as const))('%s', (_label, c) => {
    expect(parseSwissRule(c.value) !== null).toBe(c.valid);
    expect(tiebreakRuleAllowed('swiss', c.value)).toBe(c.valid);
  });

  it('format is the inverse of parse for every valid case', () => {
    for (const c of cases.cases.filter((x) => x.valid)) {
      const parsed = parseSwissRule(c.value);
      expect(parsed).not.toBeNull();
      expect(formatSwissRule(parsed!)).toBe(c.value);
    }
  });

  it('matches the committed pgTAP fragment (run node scripts/pgtap-cases-sql.mjs)', () => {
    expect(read(SWISS_RULE_FRAGMENT)).toBe(renderSwissRuleFixture(cases));
    expect(/^[\n\x20-\x7e]*$/.test(read(SWISS_RULE_FRAGMENT))).toBe(true);
  });

  it('rejects non-strings', () => {
    for (const value of [undefined, null, 1, {}, ['ow']]) expect(parseSwissRule(value)).toBeNull();
  });

  it('round-robin never takes a swiss-v1 string; Swiss takes diff-v1 but no head-to-head rule', () => {
    const rule = SWISS_TEMPLATE_RULES['opponent-wins'];
    expect(tiebreakRuleAllowed('round_robin', rule)).toBe(false);
    expect(tiebreakRuleAllowed('round_robin', 'h2h-ratio-v1')).toBe(true);
    expect(tiebreakRuleAllowed('swiss', 'diff-v1')).toBe(true);
    expect(tiebreakRuleAllowed('swiss', 'h2h-ratio-v1')).toBe(false);
    expect(tiebreakRuleAllowed('single_elim', 'diff-v1')).toBe(false);
  });

  it('normalizes anything not allowed to diff-v1', () => {
    expect(normalizeTiebreakRule('swiss', undefined)).toBe('diff-v1');
    expect(normalizeTiebreakRule('swiss', 'swiss-v1:ow.ow;self=zero;opp=full')).toBe('diff-v1');
    expect(normalizeTiebreakRule('swiss', 'h2h-diff-v1')).toBe('diff-v1');
    expect(normalizeTiebreakRule('round_robin', SWISS_TEMPLATE_RULES.chess)).toBe('diff-v1');
    expect(normalizeTiebreakRule('swiss', SWISS_TEMPLATE_RULES.chess)).toBe(SWISS_TEMPLATE_RULES.chess);
    expect(normalizeTiebreakRule('round_robin', 'h2h-diff-v1')).toBe('h2h-diff-v1');
  });

  it('templates are recognised by their exact string, anything else is custom', () => {
    expect(templateOf('swiss-v1:ow.pd.pf.h2h;self=zero;opp=full')).toBe('opponent-wins');
    expect(templateOf('diff-v1')).toBe('diff');
    expect(templateOf('swiss-v1:owc1.ow.bow.h2h;self=virtual;opp=half')).toBe('chess');
    expect(templateOf('swiss-v1:ow.oow.pd.pf.h2h;self=zero;opp=full')).toBe('two-level');
    expect(templateOf('swiss-v1:ow.pd.pf;self=zero;opp=full')).toBe('custom');
    for (const rule of Object.values(SWISS_TEMPLATE_RULES)) {
      expect(tiebreakRuleAllowed('swiss', rule)).toBe(true);
    }
  });

  it('a ranking without opponent criteria stores the default bye options', () => {
    expect(normalizeSwissRule({ criteria: ['pd', 'pf'], self: 'virtual', opp: 'none' })).toEqual({
      criteria: ['pd', 'pf'],
      self: 'zero',
      opp: 'full',
    });
    const withOpponents = { criteria: ['bow' as const], self: 'virtual' as const, opp: 'none' as const };
    expect(normalizeSwissRule(withOpponents)).toEqual(withOpponents);
  });
});

describe('swissRoundOf', () => {
  it('reads bare and stage-prefixed keys alike', () => {
    expect(swissRoundOf('swiss:r3:m2')).toBe(3);
    expect(swissRoundOf('stage-1\u0000swiss:r3:m2')).toBe(3);
    expect(swissRoundOf('stage-1\u0000swiss:r12:m10')).toBe(12);
  });

  it('treats a key it cannot read as round 1', () => {
    expect(swissRoundOf('m7')).toBe(1);
    expect(swissRoundOf('rr:g1:r3:m1')).toBe(1);
  });

  it('gives the same progressive score with prefixed keys', () => {
    const prefixed = sixResults.map((r) => ({ ...r, key: `stage-x\u0000${r.key}` }));
    expect(values(sixTeams, prefixed, 'zero', 'full')).toEqual(values(sixTeams, sixResults, 'zero', 'full'));
  });
});

describe('swiss values — plan §2.4 example', () => {
  it('matches the hand-checked table', () => {
    expect(values(sixTeams, sixResults, 'zero', 'full')).toEqual({
      a: { ow: 5, owc1: 4, owm: 2, oow: 14, bow: 5, prog: 6 },
      b: { ow: 5, owc1: 4, owm: 1, oow: 14, bow: 2, prog: 3 },
      c: { ow: 4, owc1: 4, owm: 1, oow: 13, bow: 1, prog: 5 },
      e: { ow: 5, owc1: 5, owm: 2, oow: 14, bow: 0, prog: 3 },
      d: { ow: 4, owc1: 4, owm: 2, oow: 13, bow: 0, prog: 1 },
      f: { ow: 4, owc1: 3, owm: 1, oow: 13, bow: 0, prog: 0 },
    });
  });

  it('does not drop a contribution when there are too few', () => {
    const two = [m(1, 'a', 13, 0, 'b'), m(2, 'a', 13, 0, 'c'), m(2, 'b', 13, 0, 'd')];
    const v = values(['a', 'b', 'c', 'd'].map(team), two, 'zero', 'full');
    // A met B (1 win) and C (0): two entries → cut-1 drops one, median drops none.
    expect(v.a).toMatchObject({ ow: 1, owc1: 1, owm: 1 });
    // D has one entry: nothing is dropped.
    expect(v.d).toMatchObject({ ow: 1, owc1: 1, owm: 1 });
  });

  it('counts an unfinished round as no entry, and a departed opponent as nothing', () => {
    // F has left the table: E's match against it is an entry worth 0.
    const v = values(['a', 'b', 'e'].map(team), [m(1, 'a', 13, 0, 'b'), m(1, 'e', 13, 0, 'f')], 'zero', 'full');
    expect(v.e).toMatchObject({ ow: 0, owc1: 0, bow: 0, prog: 0 });
    expect(v.a).toMatchObject({ ow: 0, owc1: 0 });
  });
});

describe('swiss values — byes (five teams, one bye a round)', () => {
  const owTable: [SwissSelfBye, SwissOpponentBye, Record<string, number>][] = [
    ['zero', 'full', { a: 4, b: 5, c: 6, d: 5, e: 3 }],
    ['zero', 'half', { a: 3, b: 4.5, c: 5, d: 5, e: 2.5 }],
    ['zero', 'none', { a: 2, b: 4, c: 4, d: 5, e: 2 }],
    ['virtual', 'full', { a: 4, b: 6, c: 6, d: 6, e: 5 }],
    ['virtual', 'half', { a: 3, b: 5.5, c: 5, d: 6, e: 4.5 }],
    ['virtual', 'none', { a: 2, b: 5, c: 4, d: 6, e: 4 }],
  ];

  it.each(owTable)('self=%s opp=%s: opponent wins', (self, opp, expected) => {
    const v = values(fiveTeams, fiveResults, self, opp);
    expect(Object.fromEntries(Object.entries(v).map(([id, x]) => [id, x.ow]))).toEqual(expected);
  });

  it('a bye is an entry: zero drops first in the cut-1 sum', () => {
    // E: bye (0), B (1 win), C (2 wins) → cut-1 drops the bye.
    expect(values(fiveTeams, fiveResults, 'zero', 'full').e).toMatchObject({ ow: 3, owc1: 3, owm: 1 });
  });

  it('beaten opponents count the bye win by the self option', () => {
    // E won its bye and beat B (1 win, one of them a bye).
    expect(values(fiveTeams, fiveResults, 'zero', 'full').e.bow).toBe(1);
    expect(values(fiveTeams, fiveResults, 'zero', 'half').e.bow).toBe(0.5);
    expect(values(fiveTeams, fiveResults, 'virtual', 'full').e.bow).toBe(3);
  });

  it('opponents’ opponent wins recurse with the same options', () => {
    expect(values(fiveTeams, fiveResults, 'zero', 'full').a.oow).toBe(16);
    expect(values(fiveTeams, fiveResults, 'zero', 'full').e.oow).toBe(11);
    // virtual: E's bye adds E's own opponent wins (5); B and C are 6 each.
    expect(values(fiveTeams, fiveResults, 'virtual', 'full').e.oow).toBe(17);
  });

  it('progressive counts a bye as a win in its round', () => {
    const v = values(fiveTeams, fiveResults, 'zero', 'full');
    expect(Object.fromEntries(Object.entries(v).map(([id, x]) => [id, x.prog]))).toEqual({
      a: 6,
      b: 1,
      c: 4,
      d: 2,
      e: 5,
    });
  });

  it('a team behind on rounds keeps its running total (provisional)', () => {
    // Round 3 only half played: C has no round-3 result yet.
    const partial = fiveResults.filter((r) => !(r.teamAId === 'c' && r.teamBId === 'e'));
    expect(values(fiveTeams, partial, 'zero', 'full').c.prog).toBe(1 + 1 + 1);
  });
});

function ranked(teams: Team[], results: MatchResult[], rule: TiebreakRule, resolutions = []) {
  return computeStandings(teams, results, undefined, { rule, resolutions });
}

describe('swiss-v1 ranking — templates on the plan §2.4 example', () => {
  const place = (rule: TiebreakRule) => ranked(sixTeams, sixResults, rule).map((s) => s.teamId);

  it('opponent wins puts B ahead of C', () => {
    const standings = ranked(sixTeams, sixResults, SWISS_TEMPLATE_RULES['opponent-wins']);
    expect(standings.map((s) => [s.teamId, s.rank, s.decidedBy])).toEqual([
      ['a', 1, 'wins'],
      ['b', 2, 'opponentWins'],
      ['c', 3, 'wins'],
      ['e', 4, 'opponentWins'],
      ['d', 5, 'wins'],
      ['f', 6, null],
    ]);
    expect(standings[1].tiebreakValues).toEqual([
      { code: 'ow', value: 5 },
      { code: 'pd', value: 1 },
      { code: 'pf', value: 37 },
    ]);
  });

  it('diff puts C ahead of B, exactly as before', () => {
    expect(place('diff-v1')).toEqual(computeStandings(sixTeams, sixResults).map((s) => s.teamId));
    expect(place('diff-v1').slice(1, 3)).toEqual(['c', 'b']);
    expect(ranked(sixTeams, sixResults, 'diff-v1')[0].tiebreakValues).toBeUndefined();
  });

  it('chess: level after cut-1, then opponent wins', () => {
    const standings = ranked(sixTeams, sixResults, SWISS_TEMPLATE_RULES.chess);
    expect(standings.slice(1, 3).map((s) => [s.teamId, s.decidedBy])).toEqual([
      ['b', 'opponentWins'],
      ['c', 'wins'],
    ]);
  });

  it('two-level: B by opponent wins', () => {
    expect(place(SWISS_TEMPLATE_RULES['two-level']).slice(1, 3)).toEqual(['b', 'c']);
  });
});

describe('swiss-v1 ranking — ties', () => {
  // Three teams, each 1–1, all opponents with the same wins: a full tie.
  const teams = ['a', 'b', 'c'].map(team);
  const cycle = [m(1, 'a', 13, 10, 'b'), m(2, 'b', 13, 10, 'c'), m(3, 'c', 13, 10, 'a')];

  it('a three-way tie shares a rank', () => {
    const standings = ranked(teams, cycle, 'swiss-v1:ow.pd.pf.h2h;self=zero;opp=full');
    expect(standings.map((s) => s.rank)).toEqual([1, 1, 1]);
  });

  it('applies a recorded play-off only to the same set of teams', () => {
    const rule = 'swiss-v1:ow.pd.pf.h2h;self=zero;opp=full' as const;
    const same = ranked(teams, cycle, rule, [{ teamIds: ['c', 'a', 'b'], method: 'lot' }] as never);
    expect(same.map((s) => [s.teamId, s.rank, s.tieResolution])).toEqual([
      ['c', 1, 'lot'],
      ['a', 2, 'lot'],
      ['b', 3, 'lot'],
    ]);
    const other = ranked(teams, cycle, rule, [{ teamIds: ['c', 'a'], method: 'lot' }] as never);
    expect(other.map((s) => s.rank)).toEqual([1, 1, 1]);
  });

  it('looks at the pair’s own match only when h2h is picked', () => {
    // A beat B; both on one win and 25 points.
    const four = ['a', 'b', 'c', 'd'].map(team);
    const results = [
      m(1, 'a', 13, 12, 'b'),
      m(1, 'c', 13, 0, 'd'),
      m(2, 'c', 13, 12, 'a'),
      m(2, 'b', 13, 12, 'd'),
    ];
    const withH2h = ranked(four, results, 'swiss-v1:pf.h2h;self=zero;opp=full');
    expect(withH2h.map((s) => [s.teamId, s.rank, s.decidedBy])).toEqual([
      ['c', 1, 'wins'],
      ['a', 2, 'headToHead'],
      ['b', 3, 'wins'],
      ['d', 4, null],
    ]);
    const without = ranked(four, results, 'swiss-v1:pf;self=zero;opp=full');
    const a = without.find((s) => s.teamId === 'a');
    const b = without.find((s) => s.teamId === 'b');
    expect(a?.rank).toBe(b?.rank);
  });

  it('a team that has not played sits last', () => {
    const standings = ranked(['a', 'b', 'z'].map(team), [m(1, 'b', 13, 12, 'a')], 'swiss-v1:ow;self=zero;opp=full');
    expect(standings.map((s) => s.teamId)).toEqual(['b', 'a', 'z']);
  });

  it('points ratio ranks by cross-multiplication and shows null when nothing conceded', () => {
    const standings = ranked(
      ['a', 'b', 'c', 'd'].map(team),
      [m(1, 'a', 13, 0, 'c'), m(1, 'b', 13, 6, 'd')],
      'swiss-v1:pr;self=zero;opp=full',
    );
    expect(standings.slice(0, 2).map((s) => [s.teamId, s.decidedBy, s.tiebreakValues])).toEqual([
      ['a', 'pointsRatio', [{ code: 'pr', value: null }]],
      ['b', 'wins', [{ code: 'pr', value: 2.167 }]],
    ]);
  });

  it('an unparseable swiss-v1 string ranks as diff-v1', () => {
    const bad = 'swiss-v1:ow.ow;self=zero;opp=full' as TiebreakRule;
    expect(ranked(sixTeams, sixResults, bad).map((s) => [s.teamId, s.decidedBy])).toEqual(
      ranked(sixTeams, sixResults, 'diff-v1').map((s) => [s.teamId, s.decidedBy]),
    );
  });
});
