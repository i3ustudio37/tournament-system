import { describe, expect, it } from 'vitest';

import type { GeneratedBracket, GeneratedMatch, StageConfig, Team } from '@/lib/engine';
import {
  generateDoubleElimination,
  generateGroupDoubleElimination,
  generateSingleElimination,
} from '@/lib/engine';

import {
  BRACKET_METRICS,
  buildFeedEdges,
  feedDepths,
  isBracketKey,
  layoutBracket,
  parseBracketKey,
  type BracketEdgeLayout,
  type BracketNodeLayout,
  type FeedEdge,
} from './bracket';

/**
 * Field sizes the layout has to be right for.
 *
 * 4, 8 and 16 are the clean powers of two. 5, 6 and 11 are the ones that
 * actually break things: the byes make the first round ragged, and at 5 and 11
 * `pruneUnplayable` deletes losers'-bracket matches outright, so the draw read
 * back from the database is missing nodes the textbook shape would have.
 */
const FIELD_SIZES = [4, 5, 6, 8, 11, 16] as const;

function teams(count: number): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `t${index + 1}`,
    name: `隊伍 ${index + 1}`,
    org: null,
    seed: index + 1,
  }));
}

function config(overrides: Partial<StageConfig> = {}): StageConfig {
  return {
    format: 'single_elim',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
    ...overrides,
  };
}

interface Draw {
  label: string;
  bracket: GeneratedBracket;
}

function draws(count: number): Draw[] {
  return [
    {
      label: `${count} 隊單敗`,
      bracket: generateSingleElimination(teams(count), config()),
    },
    {
      label: `${count} 隊雙敗（無冠軍賽）`,
      bracket: generateDoubleElimination(
        teams(count),
        config({ format: 'double_elim', grandFinal: 'none' }),
      ),
    },
    {
      label: `${count} 隊雙敗（敗部需連勝兩場）`,
      bracket: generateDoubleElimination(
        teams(count),
        config({ format: 'double_elim', grandFinal: 'reset' }),
      ),
    },
  ];
}

/** The feeds the generator actually built, as edges, for comparison. */
function generatorEdges(matches: readonly GeneratedMatch[]): FeedEdge[] {
  const present = new Set(matches.map((match) => match.key));
  const edges: FeedEdge[] = [];

  for (const match of matches) {
    for (const slot of [match.a, match.b]) {
      if (slot.kind !== 'winner_of' && slot.kind !== 'loser_of') continue;
      if (!present.has(slot.matchKey)) continue;

      edges.push({
        from: slot.matchKey,
        to: match.key,
        kind: slot.kind === 'winner_of' ? 'winner' : 'loser',
      });
    }
  }

  return edges;
}

function fingerprint(edges: readonly FeedEdge[]): string[] {
  return [...new Set(edges.map((edge) => `${edge.from} -${edge.kind}-> ${edge.to}`))].sort();
}

/** Matches nobody actually played, so no loser ever drops out of them. */
function walkovers(matches: readonly GeneratedMatch[]): Set<string> {
  return new Set(
    matches.filter((match) => match.a.kind === 'bye' || match.b.kind === 'bye').map((m) => m.key),
  );
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

describe('parseBracketKey', () => {
  it('reads a single-elimination key as a winners-side position', () => {
    expect(parseBracketKey('se:r3:m2')).toEqual({ region: 'winners', round: 3, index: 2 });
  });

  it('reads both sides of a double-elimination key', () => {
    expect(parseBracketKey('de:wb:r2:m5')).toEqual({ region: 'winners', round: 2, index: 5 });
    expect(parseBracketKey('de:lb:r4:m1')).toEqual({ region: 'losers', round: 4, index: 1 });
  });

  it('reads group double-elimination keys and preserves the 1-based group', () => {
    expect(parseBracketKey('gde:g3:wb:r10:m12')).toEqual({
      region: 'winners',
      round: 10,
      index: 12,
      group: 3,
    });
    expect(parseBracketKey('gde:g2:lb:r4:m1')).toEqual({
      region: 'losers',
      round: 4,
      index: 1,
      group: 2,
    });
    expect(parseBracketKey('gde:g2:pl:p5-8:s1')).toEqual({
      region: 'placement',
      round: 1,
      index: 1,
      group: 2,
    });
    expect(parseBracketKey('gde:g2:pl:p5-8:f')).toEqual({
      region: 'placement',
      round: 2,
      index: 1,
      group: 2,
    });
    expect(parseBracketKey('gde:g1:pl:p3-4')).toMatchObject({
      region: 'placement',
      group: 1,
    });
    expect(parseBracketKey('gde:g0:wb:r1:m1')).toBeNull();
    expect(parseBracketKey('gde:g1:pl:p5-8:extra')).toBeNull();
  });

  it('treats the two grand finals as rounds of their own region', () => {
    expect(parseBracketKey('de:gf:1')).toEqual({ region: 'grand_final', round: 1, index: 1 });
    expect(parseBracketKey('de:gf:2')).toEqual({ region: 'grand_final', round: 2, index: 1 });
  });

  it('decodes every placement key with its match purpose', () => {
    expect(parseBracketKey('pl:p3-4')).toEqual({
      region: 'placement',
      round: 1,
      index: 1,
      purpose: 'rank_3_4',
    });
    expect(parseBracketKey('pl:p5-8:s2')).toEqual({
      region: 'placement',
      round: 1,
      index: 3,
      purpose: 'classification_5_8',
    });
    expect(parseBracketKey('pl:p5-6')).toEqual({
      region: 'placement',
      round: 2,
      index: 1,
      purpose: 'rank_5_6',
    });
    expect(parseBracketKey('pl:p7-8')).toEqual({
      region: 'placement',
      round: 2,
      index: 2,
      purpose: 'rank_7_8',
    });
  });

  it('reads multi-digit rounds and indices rather than the first character', () => {
    expect(parseBracketKey('de:wb:r10:m12')).toEqual({ region: 'winners', round: 10, index: 12 });
  });

  it('rejects the keys of formats that have no bracket', () => {
    expect(parseBracketKey('rr:g1:r3:m2')).toBeNull();
    expect(parseBracketKey('swiss:r2:m5')).toBeNull();
    expect(isBracketKey('swiss:r2:m5')).toBe(false);
    expect(isBracketKey('de:gf:1')).toBe(true);
  });

  it('rejects keys that merely start like a bracket key', () => {
    expect(parseBracketKey('se:r1:m1:extra')).toBeNull();
    expect(parseBracketKey('de:wb:r1')).toBeNull();
    expect(parseBracketKey('')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Feed reconstruction
// ---------------------------------------------------------------------------

describe('buildFeedEdges', () => {
  for (const size of FIELD_SIZES) {
    for (const { label, bracket } of draws(size)) {
      it(`recovers every feed the generator wired — ${label}`, () => {
        const keys = bracket.matches.map((match) => match.key);
        const rebuilt = new Set(fingerprint(buildFeedEdges(keys)));

        for (const edge of fingerprint(generatorEdges(bracket.matches))) {
          expect(rebuilt.has(edge), edge).toBe(true);
        }
      });

      it(`invents no feed beyond a walkover's absent loser — ${label}`, () => {
        const keys = bracket.matches.map((match) => match.key);
        const wired = new Set(fingerprint(generatorEdges(bracket.matches)));
        const uncontested = walkovers(bracket.matches);

        for (const edge of buildFeedEdges(keys)) {
          if (wired.has(`${edge.from} -${edge.kind}-> ${edge.to}`)) continue;

          // The only edge the generator can leave out is the drop from a match
          // that had nobody to lose it.
          expect(edge.kind, `${edge.from} → ${edge.to}`).toBe('loser');
          expect(uncontested.has(edge.from), edge.from).toBe(true);
        }
      });
    }
  }

  it('recovers the losers-bracket cross-over, not a straight drop', () => {
    // 8 teams: the losers of winners' round 2 drop into losers' round 2 in
    // reverse order, so match 1 meets the survivor of lane 2 and vice versa.
    const bracket = generateDoubleElimination(
      teams(8),
      config({ format: 'double_elim', grandFinal: 'reset' }),
    );
    const edges = buildFeedEdges(bracket.matches.map((match) => match.key));
    const losing = edges.filter((edge) => edge.kind === 'loser' && edge.from.startsWith('de:wb:r2'));

    expect(losing).toEqual([
      { from: 'de:wb:r2:m1', to: 'de:lb:r2:m2', kind: 'loser' },
      { from: 'de:wb:r2:m2', to: 'de:lb:r2:m1', kind: 'loser' },
    ]);
  });

  it('reconstructs each group independently and matches its generator slot feeds', () => {
    const bracket = generateGroupDoubleElimination(
      teams(16),
      config({ format: 'group_double_elim', groupCount: 2, placementScope: 8 }),
    );
    const keys = bracket.matches.map((match) => match.key);
    const rebuilt = buildFeedEdges(keys);
    const expected = generatorEdges(bracket.matches);

    expect(fingerprint(rebuilt)).toEqual(fingerprint(expected));
    for (const edge of rebuilt) {
      const from = parseBracketKey(edge.from);
      const to = parseBracketKey(edge.to);
      expect(from?.group).toBeDefined();
      expect(to?.group).toBeDefined();
      expect(from?.group, `${edge.from} → ${edge.to}`).toBe(to?.group);
    }
  });

  it('sends both finals into the grand final, and the grand final into the reset', () => {
    const bracket = generateDoubleElimination(
      teams(8),
      config({ format: 'double_elim', grandFinal: 'reset' }),
    );
    const edges = buildFeedEdges(bracket.matches.map((match) => match.key));
    const into = (key: string) => edges.filter((edge) => edge.to === key).map((edge) => edge.from);

    expect(into('de:gf:1').sort()).toEqual(['de:lb:r4:m1', 'de:wb:r3:m1']);
    // Both sides of the reset are the first game's, so it is fed twice over.
    expect(edges.filter((edge) => edge.to === 'de:gf:2')).toEqual([
      { from: 'de:gf:1', to: 'de:gf:2', kind: 'winner' },
      { from: 'de:gf:1', to: 'de:gf:2', kind: 'loser' },
    ]);
  });

  it('never names a match that is not in the draw', () => {
    // At 5 teams `de:lb:r1:m2` is pruned: both of the winners'-bracket matches
    // that would have fed it are walkovers, so it has nobody on either side.
    const bracket = generateDoubleElimination(
      teams(5),
      config({ format: 'double_elim', grandFinal: 'single' }),
    );
    const keys = new Set(bracket.matches.map((match) => match.key));

    expect(keys.has('de:lb:r1:m2')).toBe(false);

    for (const edge of buildFeedEdges([...keys])) {
      expect(keys.has(edge.from)).toBe(true);
      expect(keys.has(edge.to)).toBe(true);
    }
  });

  it('has nothing to say about a draw with no bracket keys', () => {
    expect(buildFeedEdges(['rr:g1:r1:m1', 'swiss:r1:m1'])).toEqual([]);
  });

  it.each([
    ['5-team single elimination', generateSingleElimination(teams(5), config({ placementScope: 4 }))],
    [
      '11-team single elimination',
      generateSingleElimination(teams(11), config({ placementScope: 8 })),
    ],
    [
      '5-team double elimination',
      generateDoubleElimination(
        teams(5),
        config({ format: 'double_elim', grandFinal: 'none', placementScope: 4 }),
      ),
    ],
    [
      '11-team double elimination',
      generateDoubleElimination(
        teams(11),
        config({ format: 'double_elim', grandFinal: 'reset', placementScope: 8 }),
      ),
    ],
  ] as const)('recovers exact placement feeds for %s', (_label, bracket) => {
    const keys = bracket.matches.map((match) => match.key);
    const rebuilt = fingerprint(buildFeedEdges(keys));
    const expected = fingerprint(generatorEdges(bracket.matches));

    expect(rebuilt.filter((edge) => edge.includes('pl:'))).toEqual(
      expected.filter((edge) => edge.includes('pl:')),
    );
  });

  it.each([
    [6, 5],
    [6, 6],
    [7, 5],
    [7, 6],
    [7, 7],
  ] as const)('reconstructs the partial 5–8 classification feeds for %i teams at scope %i', (count, scope) => {
    const bracket = generateSingleElimination(teams(count), config({ placementScope: scope }));
    const keys = bracket.matches.map((match) => match.key);
    const rebuilt = fingerprint(buildFeedEdges(keys));
    const expected = fingerprint(generatorEdges(bracket.matches));

    expect(rebuilt.filter((edge) => edge.includes('pl:'))).toEqual(
      expected.filter((edge) => edge.includes('pl:')),
    );
  });
});

describe('feedDepths', () => {
  for (const size of FIELD_SIZES) {
    for (const { label, bracket } of draws(size)) {
      it(`agrees with the engine's global round — ${label}`, () => {
        const keys = bracket.matches.map((match) => match.key);
        const depths = feedDepths(keys, buildFeedEdges(keys));

        for (const match of bracket.matches) {
          expect(depths.get(match.key), match.key).toBe(match.round);
        }
      });
    }
  }
});

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

function overlaps(a: BracketNodeLayout, b: BracketNodeLayout): boolean {
  return (
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
  );
}

/** True when an axis-aligned segment passes through a node's interior. */
function cutsThrough(
  from: { x: number; y: number },
  to: { x: number; y: number },
  node: BracketNodeLayout,
): boolean {
  const left = Math.min(from.x, to.x);
  const right = Math.max(from.x, to.x);
  const top = Math.min(from.y, to.y);
  const bottom = Math.max(from.y, to.y);

  // Strict: a connector is allowed to graze a column gap boundary, and is
  // allowed to touch the node it starts or ends at.
  return (
    left < node.x + node.width && right > node.x && top < node.y + node.height && bottom > node.y
  );
}

function segments(edge: BracketEdgeLayout): [{ x: number; y: number }, { x: number; y: number }][] {
  return edge.points.slice(1).map((point, index) => [edge.points[index], point]);
}

describe('layoutBracket', () => {
  for (const size of FIELD_SIZES) {
    for (const { label, bracket } of draws(size)) {
      const keys = bracket.matches.map((match) => match.key);

      it(`places every match exactly once — ${label}`, () => {
        const layout = layoutBracket(keys);

        expect(layout.nodes.map((node) => node.key).sort()).toEqual([...keys].sort());
      });

      it(`never overlaps two nodes — ${label}`, () => {
        const { nodes } = layoutBracket(keys);

        for (let i = 0; i < nodes.length; i += 1) {
          for (let j = i + 1; j < nodes.length; j += 1) {
            expect(overlaps(nodes[i], nodes[j]), `${nodes[i].key} / ${nodes[j].key}`).toBe(false);
          }
        }
      });

      it(`connects only matches that exist — ${label}`, () => {
        const layout = layoutBracket(keys);
        const placed = new Set(layout.nodes.map((node) => node.key));

        expect(layout.edges.length).toBeGreaterThan(0);

        for (const edge of layout.edges) {
          expect(placed.has(edge.from), edge.from).toBe(true);
          expect(placed.has(edge.to), edge.to).toBe(true);
          expect(edge.points.length).toBeGreaterThanOrEqual(2);
          expect(edge.d.startsWith('M ')).toBe(true);
        }
      });

      it(`draws a connector for every winner feed in the draw — ${label}`, () => {
        const layout = layoutBracket(keys);
        const expected = buildFeedEdges(keys).filter((edge) => edge.kind === 'winner');

        expect(layout.edges.map((edge) => `${edge.from}>${edge.to}`).sort()).toEqual(
          expected.map((edge) => `${edge.from}>${edge.to}`).sort(),
        );
      });

      it(`runs no connector through a node — ${label}`, () => {
        const layout = layoutBracket(keys);
        const byKey = new Map(layout.nodes.map((node) => [node.key, node]));

        for (const edge of layout.edges) {
          for (const [from, to] of segments(edge)) {
            for (const node of layout.nodes) {
              if (node.key === edge.from || node.key === edge.to) continue;

              expect(
                cutsThrough(from, to, node),
                `${edge.from} → ${edge.to} crosses ${node.key}`,
              ).toBe(false);
            }
          }

          // Each connector really does start on one node's right edge and end on
          // the other's left edge, rather than merely avoiding everything.
          const start = byKey.get(edge.from)!;
          const end = byKey.get(edge.to)!;

          expect(edge.points[0]).toEqual({ x: start.x + start.width, y: start.centerY });
          expect(edge.points[edge.points.length - 1]).toEqual({ x: end.x, y: end.centerY });
        }
      });

      it(`bounds every node inside the canvas — ${label}`, () => {
        const layout = layoutBracket(keys);

        for (const node of layout.nodes) {
          expect(node.x).toBeGreaterThanOrEqual(0);
          expect(node.y).toBeGreaterThanOrEqual(0);
          expect(node.x + node.width).toBeLessThanOrEqual(layout.width);
          expect(node.y + node.height).toBeLessThanOrEqual(layout.height);
        }
      });

      it(`puts each match strictly right of everything feeding it — ${label}`, () => {
        const layout = layoutBracket(keys);
        const byKey = new Map(layout.nodes.map((node) => [node.key, node]));

        for (const edge of buildFeedEdges(keys)) {
          expect(byKey.get(edge.from)!.column, `${edge.from} → ${edge.to}`).toBeLessThan(
            byKey.get(edge.to)!.column,
          );
        }
      });
    }
  }

  it('gives the losers bracket its own band below the winners', () => {
    const bracket = generateDoubleElimination(
      teams(8),
      config({ format: 'double_elim', grandFinal: 'reset' }),
    );
    const layout = layoutBracket(bracket.matches.map((match) => match.key));
    const band = (region: string) => layout.regions.find((entry) => entry.region === region)!;

    expect(layout.regions.map((entry) => entry.label)).toEqual(['勝部', '敗部', '總決賽']);
    expect(band('winners').y + band('winners').height).toBeLessThanOrEqual(band('losers').y);
  });

  it('sits the grand final between the two brackets, past the last of both', () => {
    const bracket = generateDoubleElimination(
      teams(8),
      config({ format: 'double_elim', grandFinal: 'reset' }),
    );
    const layout = layoutBracket(bracket.matches.map((match) => match.key));
    const byKey = new Map(layout.nodes.map((node) => [node.key, node]));
    const winners = byKey.get('de:wb:r3:m1')!;
    const losers = byKey.get('de:lb:r4:m1')!;
    const first = byKey.get('de:gf:1')!;
    const reset = byKey.get('de:gf:2')!;

    expect(first.centerY).toBeGreaterThan(winners.centerY);
    expect(first.centerY).toBeLessThan(losers.centerY);
    expect(first.column).toBeGreaterThan(Math.max(winners.column, losers.column));
    expect(reset.column).toBe(first.column + 1);
    expect(reset.centerY).toBe(first.centerY);
  });

  it('lays a single-elimination draw out as one region of halving rounds', () => {
    const bracket = generateSingleElimination(teams(8), config());
    const layout = layoutBracket(bracket.matches.map((match) => match.key));
    const columns = new Map<number, number>();

    for (const node of layout.nodes) {
      columns.set(node.column, (columns.get(node.column) ?? 0) + 1);
    }

    expect(layout.regions).toHaveLength(1);
    expect([...columns.entries()].sort(([x], [y]) => x - y)).toEqual([
      [0, 4],
      [1, 2],
      [2, 1],
    ]);
  });

  it('centres a match between the two it takes its entrants from', () => {
    const bracket = generateSingleElimination(teams(4), config());
    const layout = layoutBracket(bracket.matches.map((match) => match.key));
    const byKey = new Map(layout.nodes.map((node) => [node.key, node]));

    expect(byKey.get('se:r2:m1')!.centerY).toBe(
      (byKey.get('se:r1:m1')!.centerY + byKey.get('se:r1:m2')!.centerY) / 2,
    );
  });

  it('closes up the ragged round a pruned draw leaves behind', () => {
    // 5 teams: losers' round 1 has one match instead of two, so the survivor of
    // the second lane arrives straight into the minor round.
    const bracket = generateDoubleElimination(
      teams(5),
      config({ format: 'double_elim', grandFinal: 'single' }),
    );
    const layout = layoutBracket(bracket.matches.map((match) => match.key));
    const losers = layout.nodes.filter((node) => node.region === 'losers');

    expect(losers.filter((node) => node.round === 1)).toHaveLength(1);

    for (let i = 0; i < losers.length; i += 1) {
      for (let j = i + 1; j < losers.length; j += 1) {
        expect(overlaps(losers[i], losers[j])).toBe(false);
      }
    }
  });

  it('scales with the metrics it is given rather than with fixed positions', () => {
    const bracket = generateSingleElimination(teams(8), config());
    const keys = bracket.matches.map((match) => match.key);
    const normal = layoutBracket(keys);
    const wide = layoutBracket(keys, { nodeWidth: BRACKET_METRICS.nodeWidth * 2 });

    expect(wide.width).toBeGreaterThan(normal.width);
    expect(wide.height).toBe(normal.height);
    expect(wide.nodes.map((node) => node.key)).toEqual(normal.nodes.map((node) => node.key));
  });

  it('has nothing to lay out for a stage with no bracket', () => {
    expect(layoutBracket([])).toEqual({
      nodes: [],
      edges: [],
      regions: [],
      width: 0,
      height: 0,
    });
  });

  it('places the placement path in its own labelled region', () => {
    const bracket = generateSingleElimination(teams(8), config({ placementScope: 8 }));
    const layout = layoutBracket(bracket.matches.map((match) => match.key));
    const placement = layout.nodes.filter((node) => node.region === 'placement');

    expect(placement).toHaveLength(5);
    expect(layout.regions.find((region) => region.region === 'placement')?.label).toBe('名次賽');
    expect(placement.every((node) => node.y >= 0)).toBe(true);
  });
});
