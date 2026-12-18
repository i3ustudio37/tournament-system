import { describe, expect, it } from 'vitest';

import {
  generateDoubleElimination,
  generateSingleElimination,
  resolveEliminationPlacements,
  resolveEliminationPlaces,
} from './elimination';
import type {
  GeneratedBracket,
  GeneratedMatch,
  GrandFinalMode,
  MatchResult,
  PlacementScope,
  StageConfig,
  Team,
} from './types';

function teams(count: number): Team[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `t${i + 1}`,
    name: `Team ${i + 1}`,
    seed: i + 1,
  }));
}

function config(grandFinal?: GrandFinalMode, placementScope?: PlacementScope): StageConfig {
  return {
    format: grandFinal === undefined ? 'single_elim' : 'double_elim',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
    ...(grandFinal === undefined ? {} : { grandFinal }),
    ...(placementScope === undefined ? {} : { placementScope }),
  };
}

function byKey(bracket: GeneratedBracket): Map<string, GeneratedMatch> {
  return new Map(bracket.matches.map((m) => [m.key, m]));
}

function assertDependenciesOrdered(bracket: GeneratedBracket): void {
  const index = byKey(bracket);
  for (const m of bracket.matches) {
    for (const slot of [m.a, m.b]) {
      if (slot.kind !== 'winner_of' && slot.kind !== 'loser_of') continue;
      const source = index.get(slot.matchKey);
      expect(source, `${m.key} references missing ${slot.matchKey}`).toBeDefined();
      if (!source) continue;
      expect(
        source.round,
        `${m.key} (round ${m.round}) must come after ${source.key} (round ${source.round})`,
      ).toBeLessThan(m.round);
    }
  }
}

describe('generateSingleElimination', () => {
  it('produces 7 matches over 3 rounds for 8 teams', () => {
    const bracket = generateSingleElimination(teams(8), config());

    expect(bracket.matches).toHaveLength(7);
    expect(bracket.totalRounds).toBe(3);
    expect(bracket.matches.filter((m) => m.round === 1)).toHaveLength(4);
    expect(bracket.matches.filter((m) => m.round === 2)).toHaveLength(2);
    expect(bracket.matches.filter((m) => m.round === 3)).toHaveLength(1);
    expect(bracket.matches.map((m) => m.key)).toContain('se:r1:m1');
    expect(bracket.matches.map((m) => m.key)).toContain('se:r3:m1');
    expect(bracket.groupAssignments).toEqual({});
    assertDependenciesOrdered(bracket);
  });

  it('seeds 1 against the weakest team and puts 1 and 2 in opposite halves', () => {
    const bracket = generateSingleElimination(teams(8), config());
    const first = bracket.matches.filter((m) => m.round === 1);

    const slots = first.map((m) => [m.a, m.b] as const);
    expect(slots[0][0]).toEqual({ kind: 'team', teamId: 't1' });
    expect(slots[0][1]).toEqual({ kind: 'team', teamId: 't8' });
    expect(slots[3][0]).toEqual({ kind: 'team', teamId: 't3' });
    expect(slots[3][1]).toEqual({ kind: 'team', teamId: 't6' });

    // Seed 1 feeds semi-final 1, seed 2 feeds semi-final 2.
    const semis = bracket.matches.filter((m) => m.round === 2);
    expect(semis[0].a).toEqual({ kind: 'winner_of', matchKey: 'se:r1:m1' });
    expect(semis[1].a).toEqual({ kind: 'winner_of', matchKey: 'se:r1:m3' });
    const secondSeedMatch = first.find(
      (m) =>
        (m.a.kind === 'team' && m.a.teamId === 't2') ||
        (m.b.kind === 'team' && m.b.teamId === 't2'),
    );
    expect(secondSeedMatch?.key).toBe('se:r1:m3');
  });

  it('gives the two byes to the top two seeds when 6 teams enter', () => {
    const bracket = generateSingleElimination(teams(6), config());

    expect(bracket.matches).toHaveLength(7);
    const first = bracket.matches.filter((m) => m.round === 1);
    expect(first).toHaveLength(4);

    const byeTeams = first
      .filter((m) => m.a.kind === 'bye' || m.b.kind === 'bye')
      .map((m) => (m.a.kind === 'team' ? m.a.teamId : m.b.kind === 'team' ? m.b.teamId : null));

    expect(byeTeams.sort()).toEqual(['t1', 't2']);
    // Opposite halves: the top half is matches 1-2, the bottom half 3-4.
    expect(first[0].a).toEqual({ kind: 'team', teamId: 't1' });
    expect(first[0].b).toEqual({ kind: 'bye' });
    expect(first[2].a).toEqual({ kind: 'team', teamId: 't2' });
    expect(first[2].b).toEqual({ kind: 'bye' });
    assertDependenciesOrdered(bracket);
  });

  it('adds a stable third-place match from the two semi-final losers', () => {
    const bracket = generateSingleElimination(teams(4), config(undefined, 4));
    const placement = byKey(bracket).get('pl:p3-4');

    expect(bracket.matches).toHaveLength(4);
    expect(placement?.side).toBe('placement');
    expect(placement?.a).toEqual({ kind: 'loser_of', matchKey: 'se:r1:m1' });
    expect(placement?.b).toEqual({ kind: 'loser_of', matchKey: 'se:r1:m2' });
    assertDependenciesOrdered(bracket);
  });

  it.each([8, 16])('adds the complete top-eight placement path for %i teams', (count) => {
    const bracket = generateSingleElimination(teams(count), config(undefined, 8));
    const index = byKey(bracket);
    const placementKeys = bracket.matches
      .filter((match) => match.side === 'placement')
      .map((match) => match.key);

    expect(placementKeys).toEqual([
      'pl:p3-4',
      'pl:p5-8:s1',
      'pl:p5-8:s2',
      'pl:p5-6',
      'pl:p7-8',
    ]);
    expect(index.get('pl:p5-8:s1')?.a).toEqual({
      kind: 'loser_of',
      matchKey: count === 8 ? 'se:r1:m1' : 'se:r2:m1',
    });
    expect(index.get('pl:p5-8:s1')?.b).toEqual({
      kind: 'loser_of',
      matchKey: count === 8 ? 'se:r1:m4' : 'se:r2:m4',
    });
    expect(index.get('pl:p5-6')?.a).toEqual({
      kind: 'winner_of',
      matchKey: 'pl:p5-8:s1',
    });
    expect(index.get('pl:p7-8')?.b).toEqual({
      kind: 'loser_of',
      matchKey: 'pl:p5-8:s2',
    });
    expect(bracket.matches).toHaveLength(count - 1 + 5);
    assertDependenciesOrdered(bracket);
  });

  it('keeps placement sources reachable through five- and eleven-team byes', () => {
    const cases = [
      generateSingleElimination(teams(5), config(undefined, 4)),
      generateSingleElimination(teams(11), config(undefined, 8)),
    ];

    expect(cases[0].matches.filter((match) => match.side === 'placement')).toHaveLength(1);
    expect(cases[1].matches.filter((match) => match.side === 'placement')).toHaveLength(5);
    cases.forEach(assertDependenciesOrdered);
  });
});

describe('generateDoubleElimination', () => {
  it('emits 13 matches with no grand final for 8 teams', () => {
    const bracket = generateDoubleElimination(teams(8), config('none'));

    expect(bracket.matches.filter((m) => m.side === 'winners')).toHaveLength(7);
    expect(bracket.matches.filter((m) => m.side === 'losers')).toHaveLength(6);
    expect(bracket.matches.filter((m) => m.side === 'grand_final')).toHaveLength(0);
    expect(bracket.matches).toHaveLength(13);
    expect(bracket.matches.every((m) => m.side !== undefined)).toBe(true);
    assertDependenciesOrdered(bracket);
  });

  it('adds one grand final for "single" and a conditional reset for "reset"', () => {
    const single = generateDoubleElimination(teams(8), config('single'));
    expect(single.matches).toHaveLength(14);
    const gf1 = byKey(single).get('de:gf:1');
    expect(gf1?.side).toBe('grand_final');
    expect(gf1?.a).toEqual({ kind: 'winner_of', matchKey: 'de:wb:r3:m1' });
    expect(gf1?.b).toEqual({ kind: 'winner_of', matchKey: 'de:lb:r4:m1' });
    expect(gf1?.conditional).toBeFalsy();
    assertDependenciesOrdered(single);

    const reset = generateDoubleElimination(teams(8), config('reset'));
    expect(reset.matches).toHaveLength(15);
    const gf2 = byKey(reset).get('de:gf:2');
    expect(gf2?.conditional).toBe(true);
    expect(gf2?.a).toEqual({ kind: 'winner_of', matchKey: 'de:gf:1' });
    expect(gf2?.b).toEqual({ kind: 'loser_of', matchKey: 'de:gf:1' });
    expect(reset.totalRounds).toBe(gf2?.round);
    assertDependenciesOrdered(reset);
  });

  it("feeds the losers' bracket from the winners' bracket in alternating rounds", () => {
    const bracket = generateDoubleElimination(teams(8), config('none'));
    const index = byKey(bracket);

    // lb r1: fresh losers of wb r1 only.
    const lb1 = bracket.matches.filter((m) => m.key.startsWith('de:lb:r1:'));
    expect(lb1).toHaveLength(2);
    expect(lb1.every((m) => m.a.kind === 'loser_of' && m.b.kind === 'loser_of')).toBe(true);

    // lb r2 is a minor round: lb survivors against fresh wb r2 losers.
    const lb2 = bracket.matches.filter((m) => m.key.startsWith('de:lb:r2:'));
    expect(lb2).toHaveLength(2);
    for (const m of lb2) {
      const kinds = [m.a.kind, m.b.kind].sort();
      expect(kinds).toEqual(['loser_of', 'winner_of']);
    }

    // lb r3 is a major round: only lb survivors.
    const lb3 = bracket.matches.filter((m) => m.key.startsWith('de:lb:r3:'));
    expect(lb3).toHaveLength(1);
    expect(lb3[0].a.kind).toBe('winner_of');
    expect(lb3[0].b.kind).toBe('winner_of');

    // lb r4 is the losers' final: survivor vs the wb finalist who lost.
    const lb4 = bracket.matches.filter((m) => m.key.startsWith('de:lb:r4:'));
    expect(lb4).toHaveLength(1);
    expect(lb4[0].b).toEqual({ kind: 'loser_of', matchKey: 'de:wb:r3:m1' });

    // Every losers' match must run after the winners' match feeding it.
    for (const m of bracket.matches) {
      for (const slot of [m.a, m.b]) {
        if (slot.kind === 'loser_of') {
          const source = index.get(slot.matchKey);
          expect(source?.round).toBeLessThan(m.round);
        }
      }
    }
  });

  it('works for a 4-team field', () => {
    const bracket = generateDoubleElimination(teams(4), config('single'));
    expect(bracket.matches.filter((m) => m.side === 'winners')).toHaveLength(3);
    expect(bracket.matches.filter((m) => m.side === 'losers')).toHaveLength(2);
    expect(bracket.matches).toHaveLength(6);
    assertDependenciesOrdered(bracket);
  });

  it('uses late losers-bracket eliminations as the deterministic top-four frontier', () => {
    const bracket = generateDoubleElimination(teams(4), config('none', 4));
    const placement = byKey(bracket).get('pl:p3-4');

    expect(placement?.a).toEqual({ kind: 'loser_of', matchKey: 'de:lb:r2:m1' });
    expect(placement?.b).toEqual({ kind: 'loser_of', matchKey: 'de:lb:r1:m1' });
    expect(placement?.side).toBe('placement');
    assertDependenciesOrdered(bracket);
  });

  it.each(['none', 'single', 'reset'] as const)(
    'keeps the legacy two-team bracket to one winners match in %s mode',
    (mode) => {
      const bracket = generateDoubleElimination(teams(2), config(mode, 2));

      expect(bracket.matches).toEqual([
        expect.objectContaining({ key: 'de:wb:r1:m1', side: 'winners' }),
      ]);
    },
  );

  it.each([8, 16])('adds a complete deterministic top-eight path for %i teams', (count) => {
    const bracket = generateDoubleElimination(teams(count), config('none', 8));
    const placement = bracket.matches.filter((match) => match.side === 'placement');

    expect(placement.map((match) => match.key)).toEqual([
      'pl:p3-4',
      'pl:p5-8:s1',
      'pl:p5-8:s2',
      'pl:p5-6',
      'pl:p7-8',
    ]);
    expect(placement[0].a).toEqual({
      kind: 'loser_of',
      matchKey: count === 8 ? 'de:lb:r4:m1' : 'de:lb:r6:m1',
    });
    expect(placement[0].b).toEqual({
      kind: 'loser_of',
      matchKey: count === 8 ? 'de:lb:r3:m1' : 'de:lb:r5:m1',
    });
    expect(bracket.matches).toHaveLength((count - 1) * 2 - 1 + 5);
    assertDependenciesOrdered(bracket);
  });
});

// ---------------------------------------------------------------------------
// Regression: no phantom losers'-bracket matches (defect 2)
// ---------------------------------------------------------------------------

describe('generateDoubleElimination with an awkward field size', () => {
  /** A match nobody can play: neither side can ever be filled. */
  function phantoms(bracket: GeneratedBracket): GeneratedMatch[] {
    const empty = (slot: GeneratedMatch['a']) => slot.kind === 'bye';
    return bracket.matches.filter((m) => empty(m.a) && empty(m.b));
  }

  function playable(bracket: GeneratedBracket): GeneratedMatch[] {
    return bracket.matches.filter((m) => m.a.kind !== 'bye' && m.b.kind !== 'bye');
  }

  it('drops the losers-bracket match fed by two adjacent winners-bracket byes', () => {
    const bracket = generateDoubleElimination(teams(5), config('none'));
    const index = byKey(bracket);

    // wb r1 m3 and m4 are both walkovers, so neither produces a loser and the
    // match that used to pair them had nobody on either side.
    expect(index.get('de:wb:r1:m3')?.b).toEqual({ kind: 'bye' });
    expect(index.get('de:wb:r1:m4')?.b).toEqual({ kind: 'bye' });
    expect(index.has('de:lb:r1:m2')).toBe(false);

    // The slot it used to feed is now an honest bye, not a dangling reference.
    expect(index.get('de:lb:r2:m2')?.a).toEqual({ kind: 'bye' });
    expect(index.get('de:lb:r2:m2')?.b).toEqual({
      kind: 'loser_of',
      matchKey: 'de:wb:r2:m1',
    });

    expect(phantoms(bracket)).toEqual([]);
    assertDependenciesOrdered(bracket);
  });

  it('emits no phantom at 11 teams either', () => {
    const bracket = generateDoubleElimination(teams(11), config('single'));
    expect(byKey(bracket).has('de:lb:r1:m2')).toBe(false);
    expect(phantoms(bracket)).toEqual([]);
    assertDependenciesOrdered(bracket);
  });

  it('keeps placement frontiers reachable after 5- and 11-team pruning', () => {
    const cases = [
      generateDoubleElimination(teams(5), config('none', 4)),
      generateDoubleElimination(teams(11), config('single', 8)),
    ];

    for (const bracket of cases) {
      expect(bracket.matches.filter((match) => match.side === 'placement')).not.toHaveLength(0);
      expect(phantoms(bracket)).toEqual([]);
      assertDependenciesOrdered(bracket);
    }
  });

  it('keeps the playable match counts unchanged', () => {
    expect(playable(generateDoubleElimination(teams(5), config('none')))).toHaveLength(7);
    expect(playable(generateDoubleElimination(teams(5), config('single')))).toHaveLength(8);
    expect(playable(generateDoubleElimination(teams(5), config('reset')))).toHaveLength(9);
    expect(playable(generateDoubleElimination(teams(11), config('single')))).toHaveLength(20);
  });

  it('leaves the sizes that were already correct alone', () => {
    for (const size of [4, 6, 8, 16]) {
      const bracket = generateDoubleElimination(teams(size), config('single'));
      expect(phantoms(bracket), `${size} teams`).toEqual([]);
      assertDependenciesOrdered(bracket);
    }
  });

  it('consumes every feed exactly once and orphans none', () => {
    for (const size of [4, 5, 6, 8, 11, 16]) {
      const bracket = generateDoubleElimination(teams(size), config('single'));
      const index = byKey(bracket);

      const consumed = new Map<string, number>();
      for (const m of bracket.matches) {
        for (const slot of [m.a, m.b]) {
          if (slot.kind !== 'winner_of' && slot.kind !== 'loser_of') continue;
          const tag = `${slot.kind}:${slot.matchKey}`;
          consumed.set(tag, (consumed.get(tag) ?? 0) + 1);
          expect(consumed.get(tag), `${tag} consumed twice at ${size} teams`).toBe(1);
        }
      }

      // Every playable winners'-bracket match knocks somebody down into the
      // losers' bracket, so its loser must be picked up somewhere.
      for (const m of bracket.matches) {
        if (m.side !== 'winners') continue;
        if (m.a.kind === 'bye' || m.b.kind === 'bye') continue;
        expect(
          consumed.has(`loser_of:${m.key}`),
          `${m.key} loser is orphaned at ${size} teams`,
        ).toBe(true);
      }

      // Every real team can still reach the grand final.
      const reachable = new Set<string>();
      const walk = (key: string) => {
        const m = index.get(key);
        if (!m) return;
        for (const slot of [m.a, m.b]) {
          if (slot.kind === 'team') reachable.add(slot.teamId);
          else if (slot.kind === 'winner_of' || slot.kind === 'loser_of') walk(slot.matchKey);
          else if (slot.kind === 'band') slot.sources.forEach(walk);
        }
      };
      walk('de:gf:1');
      expect(reachable.size, `${size} teams`).toBe(size);
    }
  });
});

describe('resolveEliminationPlaces', () => {
  const wbFinal = 'de:wb:r3:m1';
  const lbFinal = 'de:lb:r4:m1';

  function played(key: string, a: string, b: string, winner: string): MatchResult {
    return {
      key,
      teamAId: a,
      teamBId: b,
      scoreA: winner === a ? 13 : 7,
      scoreB: winner === b ? 13 : 7,
    };
  }

  it('uses the two bracket champions when there is no grand final', () => {
    const bracket = generateDoubleElimination(teams(8), config('none'));
    const results = [
      played(wbFinal, 't1', 't2', 't1'),
      played(lbFinal, 't3', 't2', 't3'),
    ];

    expect(resolveEliminationPlaces(bracket, results)).toEqual({ first: 't1', second: 't3' });
  });

  it('uses the single decider when grandFinal is "single"', () => {
    const bracket = generateDoubleElimination(teams(8), config('single'));
    const results = [
      played(wbFinal, 't1', 't2', 't1'),
      played(lbFinal, 't3', 't2', 't3'),
      played('de:gf:1', 't1', 't3', 't3'),
    ];

    expect(resolveEliminationPlaces(bracket, results)).toEqual({ first: 't3', second: 't1' });
  });

  it('voids the reset match when the winners-bracket champion wins game 1', () => {
    const bracket = generateDoubleElimination(teams(8), config('reset'));
    const results = [
      played(wbFinal, 't1', 't2', 't1'),
      played(lbFinal, 't3', 't2', 't3'),
      played('de:gf:1', 't1', 't3', 't1'),
    ];

    expect(resolveEliminationPlaces(bracket, results)).toEqual({ first: 't1', second: 't3' });
  });

  it('lets the reset match decide when the winners-bracket champion loses game 1', () => {
    const bracket = generateDoubleElimination(teams(8), config('reset'));
    const base = [
      played(wbFinal, 't1', 't2', 't1'),
      played(lbFinal, 't3', 't2', 't3'),
      played('de:gf:1', 't1', 't3', 't3'),
    ];

    // Game 1 alone decides nothing once the reset is live.
    expect(resolveEliminationPlaces(bracket, base)).toEqual({});

    expect(
      resolveEliminationPlaces(bracket, [...base, played('de:gf:2', 't3', 't1', 't1')]),
    ).toEqual({ first: 't1', second: 't3' });

    expect(
      resolveEliminationPlaces(bracket, [...base, played('de:gf:2', 't3', 't1', 't3')]),
    ).toEqual({ first: 't3', second: 't1' });
  });

  it('returns nothing while the deciding matches are unplayed', () => {
    const bracket = generateDoubleElimination(teams(8), config('none'));
    expect(resolveEliminationPlaces(bracket, [])).toEqual({});
  });

  it.each(['none', 'single', 'reset'] as const)(
    'uses the sole winners match for both legacy two-team places in %s mode',
    (mode) => {
      const bracket = generateDoubleElimination(teams(2), config(mode, 2));
      const results = [played('de:wb:r1:m1', 't1', 't2', 't2')];

      expect(resolveEliminationPlaces(bracket, results)).toEqual({ first: 't2', second: 't1' });
    },
  );
});

describe('resolveEliminationPlacements', () => {
  function played(key: string, a: string, b: string, winner: string): MatchResult {
    return {
      key,
      teamAId: a,
      teamBId: b,
      scoreA: winner === a ? 13 : 7,
      scoreB: winner === b ? 13 : 7,
    };
  }

  function playEveryMatch(bracket: GeneratedBracket): MatchResult[] {
    const outcomes = new Map<string, { winner: string; loser: string | null }>();
    const results: MatchResult[] = [];
    const teamIn = (slot: GeneratedMatch['a']): string | null => {
      if (slot.kind === 'team') return slot.teamId;
      if (slot.kind === 'bye') return null;
      if (slot.kind === 'band') throw new Error('legacy test unexpectedly received a band feed');
      const source = outcomes.get(slot.matchKey);
      if (source === undefined) throw new Error(`unresolved test source ${slot.matchKey}`);
      return slot.kind === 'winner_of' ? source.winner : source.loser;
    };

    for (const match of [...bracket.matches].sort(
      (left, right) => left.round - right.round || left.key.localeCompare(right.key),
    )) {
      const a = teamIn(match.a);
      const b = teamIn(match.b);
      if (a === null && b === null) throw new Error(`empty test match ${match.key}`);
      if (a === null || b === null) {
        const winner = a ?? b;
        if (winner === null) throw new Error(`unresolved test winner ${match.key}`);
        outcomes.set(match.key, { winner, loser: null });
        continue;
      }
      const result = played(match.key, a, b, a);
      results.push(result);
      outcomes.set(match.key, { winner: a, loser: b });
    }

    return results;
  }

  it.each(
    [4, 5, 6, 7, 8, 16].flatMap((teamCount) =>
      Array.from(
        { length: Math.min(8, teamCount) },
        (_, index) => [teamCount, (index + 1) as PlacementScope] as const,
      ),
    ),
  )('keeps placements for a %i-team single-elimination stage at scope %i', (teamCount, scope) => {
    const bracket = generateSingleElimination(teams(teamCount), config(undefined, scope));
    const placements = resolveEliminationPlacements(bracket, playEveryMatch(bracket), scope);
    const placementKeys = bracket.matches
      .filter((match) => match.side === 'placement')
      .map((match) => match.key);
    const expectedPlacementKeys =
      scope < 3
        ? []
        : scope < 5
          ? ['pl:p3-4']
          : teamCount === 5
            ? ['pl:p3-4']
            : teamCount === 6
              ? ['pl:p3-4', 'pl:p5-6']
              : teamCount === 7
                ? ['pl:p3-4', 'pl:p5-8:s1', 'pl:p5-8:s2', 'pl:p5-6']
              : ['pl:p3-4', 'pl:p5-8:s1', 'pl:p5-8:s2', 'pl:p5-6', 'pl:p7-8'];
    const expectedRankCount =
      scope === 1 ? 1 : scope === 2 ? 2 : scope <= 4 ? 4 : Math.min(teamCount, 8);
    const baseCount = generateSingleElimination(teams(teamCount), config(undefined, 2)).matches.length;

    expect(bracket.matches).toHaveLength(baseCount + expectedPlacementKeys.length);
    expect(placementKeys).toEqual(expectedPlacementKeys);
    expect(placements.scope).toBe(scope);
    expect(placements.placements.map((placement) => placement.rank)).toEqual(
      Array.from({ length: expectedRankCount }, (_, index) => index + 1),
    );
    expect(placements.placements.every((placement) => placement.teamId !== null)).toBe(true);
    expect(placements.complete).toBe(true);
  });

  it.each([3, 4] as const)(
    'resolves the sole pre-final loser as third place for three teams at scope %i',
    (scope) => {
      const bracket = generateSingleElimination(teams(3), config(undefined, scope));
      const legacyBracket = generateSingleElimination(teams(3), config(undefined, 2));
      const finalRound = Math.max(
        ...bracket.matches
          .filter((match) => match.side !== 'placement')
          .map((match) => match.round),
      );
      const preFinalMatches = bracket.matches.filter(
        (match) =>
          match.side !== 'placement' &&
          match.round < finalRound &&
          match.a.kind !== 'bye' &&
          match.b.kind !== 'bye',
      );

      expect(bracket.matches.map((match) => match.key)).toEqual(
        legacyBracket.matches.map((match) => match.key),
      );
      expect(bracket.matches.filter((match) => match.side === 'placement')).toEqual([]);
      expect(preFinalMatches).toHaveLength(1);

      const [preFinalMatch] = preFinalMatches;
      const unplayed = resolveEliminationPlacements(bracket, [], scope);
      expect(unplayed.placements).toEqual([
        { rank: 1, teamId: null, decidedBy: null },
        { rank: 2, teamId: null, decidedBy: null },
        { rank: 3, teamId: null, decidedBy: null },
      ]);

      const preFinalResult = playEveryMatch(bracket).find(
        (result) => result.key === preFinalMatch.key,
      );
      if (!preFinalResult) throw new Error('expected completed pre-final match');

      const decided = resolveEliminationPlacements(bracket, [preFinalResult], scope);
      expect(decided.placements).toEqual([
        { rank: 1, teamId: null, decidedBy: null },
        { rank: 2, teamId: null, decidedBy: null },
        { rank: 3, teamId: preFinalResult.teamBId, decidedBy: preFinalMatch.key },
      ]);
      expect(decided.complete).toBe(false);
    },
  );

  it('uses the configured scope to distinguish first place from the legacy top-two fallback', () => {
    const bracket = generateSingleElimination(teams(4), config(undefined, 1));
    const results = playEveryMatch(bracket);

    expect(resolveEliminationPlacements(bracket, results, 1)).toEqual({
      scope: 1,
      placements: [{ rank: 1, teamId: 't1', decidedBy: 'se:r2:m1' }],
      complete: true,
    });
    expect(resolveEliminationPlacements(bracket, results).scope).toBe(2);
  });

  it('returns the complete ordered top eight from one authoritative graph', () => {
    const bracket = generateSingleElimination(teams(8), config(undefined, 8));
    const placements = resolveEliminationPlacements(bracket, [
      played('se:r3:m1', 't1', 't2', 't1'),
      played('pl:p3-4', 't3', 't4', 't3'),
      played('pl:p5-6', 't5', 't6', 't5'),
      played('pl:p7-8', 't7', 't8', 't7'),
    ]);

    expect(placements).toEqual({
      scope: 8,
      placements: [
        { rank: 1, teamId: 't1', decidedBy: 'se:r3:m1' },
        { rank: 2, teamId: 't2', decidedBy: 'se:r3:m1' },
        { rank: 3, teamId: 't3', decidedBy: 'pl:p3-4' },
        { rank: 4, teamId: 't4', decidedBy: 'pl:p3-4' },
        { rank: 5, teamId: 't5', decidedBy: 'pl:p5-6' },
        { rank: 6, teamId: 't6', decidedBy: 'pl:p5-6' },
        { rank: 7, teamId: 't7', decidedBy: 'pl:p7-8' },
        { rank: 8, teamId: 't8', decidedBy: 'pl:p7-8' },
      ],
      complete: true,
    });
  });

  it('returns eight unique decided ranks for a complete 16-team graph', () => {
    const bracket = generateSingleElimination(teams(16), config(undefined, 8));
    const placements = resolveEliminationPlacements(bracket, playEveryMatch(bracket));
    const decided = placements.placements.map((placement) => placement.teamId);

    expect(placements.complete).toBe(true);
    expect(decided).toHaveLength(8);
    expect(new Set(decided).size).toBe(8);
  });

  it('uses the same placement result model for double elimination', () => {
    const bracket = generateDoubleElimination(teams(8), config('none', 8));
    const placements = resolveEliminationPlacements(bracket, [
      played('de:wb:r3:m1', 't1', 't2', 't1'),
      played('de:lb:r4:m1', 't3', 't2', 't3'),
      played('pl:p3-4', 't2', 't4', 't2'),
      played('pl:p5-6', 't5', 't6', 't5'),
      played('pl:p7-8', 't7', 't8', 't7'),
    ]);

    expect(placements.placements.map((placement) => placement.teamId)).toEqual([
      't1',
      't3',
      't2',
      't4',
      't5',
      't6',
      't7',
      't8',
    ]);
    expect(placements.complete).toBe(true);
  });

  it('keeps undecided ranks explicit instead of inventing standings', () => {
    const bracket = generateSingleElimination(teams(4), config(undefined, 4));
    const placements = resolveEliminationPlacements(bracket, [
      played('se:r2:m1', 't1', 't2', 't1'),
    ]);

    expect(placements.scope).toBe(4);
    expect(placements.placements).toEqual([
      { rank: 1, teamId: 't1', decidedBy: 'se:r2:m1' },
      { rank: 2, teamId: 't2', decidedBy: 'se:r2:m1' },
      { rank: 3, teamId: null, decidedBy: null },
      { rank: 4, teamId: null, decidedBy: null },
    ]);
    expect(placements.complete).toBe(false);
  });

  it('fails duplicate teams closed for every affected rank', () => {
    const bracket = generateSingleElimination(teams(4), config(undefined, 4));
    const placements = resolveEliminationPlacements(bracket, [
      played('se:r2:m1', 't1', 't2', 't1'),
      played('pl:p3-4', 't1', 't4', 't1'),
    ]);

    expect(placements.placements).toEqual([
      { rank: 1, teamId: null, decidedBy: null },
      { rank: 2, teamId: 't2', decidedBy: 'se:r2:m1' },
      { rank: 3, teamId: null, decidedBy: null },
      { rank: 4, teamId: 't4', decidedBy: 'pl:p3-4' },
    ]);
    expect(placements.complete).toBe(false);
  });

  it('keeps a placement pair pending when its recorded pairing drifts from known sources', () => {
    const bracket = generateSingleElimination(teams(4), config(undefined, 4));
    const placements = resolveEliminationPlacements(bracket, [
      played('se:r1:m1', 't1', 't4', 't1'),
      played('se:r1:m2', 't2', 't3', 't2'),
      played('pl:p3-4', 't1', 't3', 't1'),
    ]);

    expect(placements.placements.slice(2)).toEqual([
      { rank: 3, teamId: null, decidedBy: null },
      { rank: 4, teamId: null, decidedBy: null },
    ]);
  });

  it('keeps a placement pair pending when its graph names an unknown source', () => {
    const bracket = generateSingleElimination(teams(4), config(undefined, 4));
    const placement = bracket.matches.find((match) => match.key === 'pl:p3-4');
    if (placement === undefined) throw new Error('expected third-place match');
    placement.a = { kind: 'loser_of', matchKey: 'se:missing' };

    const placements = resolveEliminationPlacements(bracket, [
      played('pl:p3-4', 't4', 't3', 't4'),
    ]);

    expect(placements.placements.slice(2)).toEqual([
      { rank: 3, teamId: null, decidedBy: null },
      { rank: 4, teamId: null, decidedBy: null },
    ]);
  });

  it('propagates an invalid upstream result instead of trusting a downstream pairing', () => {
    const bracket = generateSingleElimination(teams(4), config(undefined, 4));
    const placements = resolveEliminationPlacements(bracket, [
      {
        key: 'se:r1:m1',
        teamAId: 't1',
        teamBId: 't4',
        scoreA: 7,
        scoreB: 7,
      },
      played('se:r1:m2', 't2', 't3', 't2'),
      played('pl:p3-4', 't4', 't3', 't4'),
    ]);

    expect(placements.placements.slice(2)).toEqual([
      { rank: 3, teamId: null, decidedBy: null },
      { rank: 4, teamId: null, decidedBy: null },
    ]);
  });

  it('propagates an invalid ancestor through a missing intermediate match', () => {
    const bracket = generateSingleElimination(teams(8), config(undefined, 4));
    const placements = resolveEliminationPlacements(bracket, [
      {
        key: 'se:r1:m1',
        teamAId: 't1',
        teamBId: 't8',
        scoreA: 7,
        scoreB: 7,
      },
      played('pl:p3-4', 't4', 't5', 't4'),
    ]);

    expect(placements.placements.slice(2)).toEqual([
      { rank: 3, teamId: null, decidedBy: null },
      { rank: 4, teamId: null, decidedBy: null },
    ]);
  });

  it.each(['none', 'single', 'reset'] as const)(
    'returns complete legacy two-team placements in %s mode',
    (mode) => {
      const bracket = generateDoubleElimination(teams(2), config(mode, 2));
      const placements = resolveEliminationPlacements(bracket, [
        played('de:wb:r1:m1', 't1', 't2', 't2'),
      ]);

      expect(placements).toEqual({
        scope: 2,
        placements: [
          { rank: 1, teamId: 't2', decidedBy: 'de:wb:r1:m1' },
          { rank: 2, teamId: 't1', decidedBy: 'de:wb:r1:m1' },
        ],
        complete: true,
      });
    },
  );

  it('awards a single fifth place after a five-team tied single elimination', () => {
    const bracket = generateSingleElimination(teams(5), { ...config(undefined, 5), tieMode: 'tie' });
    const result = resolveEliminationPlacements(bracket, playEveryMatch(bracket), 5);
    expect(result.placements.filter((place) => place.rank === 5)).toEqual([
      { rank: 5, teamId: 't5', decidedBy: expect.any(String) },
    ]);
    expect(result.complete).toBe(true);
  });
});
