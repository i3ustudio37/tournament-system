/**
 * Bracket geometry — what the draw sheet looks like, derived from match keys.
 *
 * The database stores `match_key` and nothing about the slot graph: a bracket
 * row knows it is `de:lb:r4:m1` and knows which two teams are standing on it,
 * but not that its winner walks into `de:gf:1`. `src/lib/engine/elimination.ts`
 * knows, because it built the graph — but it builds it from a *field of teams*,
 * and the bracket view has rows, not a field. So the feed graph is reconstructed
 * here from the keys alone, following the same scheme the generator emits.
 *
 * Three numbering systems meet in this file and confusing them is the whole
 * difficulty:
 *
 *  - the **key round** (`de:lb:r4:m1` → 4) is the round within its own bracket
 *    side. It is what a referee says out loud and what the draw sheet prints, so
 *    it is what a node is *labelled* with;
 *  - the **global depth** is the longest dependency chain ending at a match —
 *    `applyGlobalRounds` in the engine, recomputed here from the reconstructed
 *    graph. It is what a node is *positioned* by, because it is the only number
 *    under which a match always sits strictly right of everything it needs;
 *  - the **slot**, an integer lane within a region, assigned to first-round
 *    matches in draw order and averaged upwards. It is what a node's vertical
 *    position comes from.
 *
 * Using the global depth for the horizontal axis is what makes a double
 * elimination read correctly rather than as "the losers' bracket is just more
 * rounds". Losers' round `r` always has depth `r + 1` — its minor rounds are
 * anchored by the winners'-bracket losers dropping into them — so the whole
 * losers' region lands exactly one column to the right of the winners' round it
 * follows, which is the "runs alongside" shape a director expects. That fact
 * falls out of the graph; it is not a nudge applied to the layout.
 *
 * Pure: no React, no database, no measurement. `./bracket.test.ts` exercises it
 * at 4, 5, 6, 8, 11 and 16 teams against the real generator's output.
 */

import {
  generateSingleElimination,
  type MatchKey,
  type StageConfig,
  type Team,
} from '@/lib/engine';

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/**
 * Which of the three regions of an elimination draw a match belongs to.
 *
 * A single-elimination stage has only `winners`; its keys carry no side marker
 * and every match is on the one bracket there is.
 */
export type BracketRegion = 'winners' | 'losers' | 'grand_final' | 'placement';

export type PlacementPurpose =
  | 'rank_3_4'
  | 'classification_5_8'
  | 'rank_5_6'
  | 'rank_7_8';

export interface BracketPosition {
  region: BracketRegion;
  /** Round within the region, as the key spells it. 1-based. */
  round: number;
  /** Match within that round, as the key spells it. 1-based. */
  index: number;
  /** Present when a placement key has a known purpose. */
  purpose?: PlacementPurpose;
  /** Present only for group double-elimination keys. 1-based. */
  group?: number;
}

const SINGLE_KEY = /^se:r(\d+):m(\d+)$/;
const DOUBLE_KEY = /^de:(wb|lb):r(\d+):m(\d+)$/;
const GRAND_FINAL_KEY = /^de:gf:(\d+)$/;
const PLACEMENT_CLASSIFICATION_KEY = /^pl:p5-8:s([12])$/;
const GROUP_DOUBLE_KEY = /^gde:g([1-9]\d*):(wb|lb):r(\d+):m(\d+)$/;
const GROUP_PLACEMENT_KEY = /^gde:g([1-9]\d*):pl:p([1-9]\d*)-([1-9]\d*)(?::(s1|s2|f|t))?$/;

/**
 * A bracket match key as a position, or `null` for anything else.
 *
 * `null` rather than a throw: a round-robin or Swiss key is a perfectly ordinary
 * thing to hand this function — the caller is filtering a stage's rows — and so
 * is a key written by a future generator this file has not been taught.
 *
 * The two grand finals are treated as rounds 1 and 2 of their own region. They
 * really are sequential (the reset is played only if the first is lost by the
 * winners'-bracket champion), so the same round-then-index ordering that governs
 * the other two regions governs them.
 */
export function parseBracketKey(key: MatchKey): BracketPosition | null {
  const groupDouble = GROUP_DOUBLE_KEY.exec(key);
  if (groupDouble) {
    return {
      region: groupDouble[2] === 'wb' ? 'winners' : 'losers',
      round: Number(groupDouble[3]),
      index: Number(groupDouble[4]),
      group: Number(groupDouble[1]),
    };
  }

  const groupPlacement = GROUP_PLACEMENT_KEY.exec(key);
  if (groupPlacement) {
    const suffix = groupPlacement[4];
    return {
      region: 'placement',
      round: suffix === 'f' || suffix === 't' ? 2 : 1,
      index: suffix === 's2' || suffix === 't' ? 2 : 1,
      group: Number(groupPlacement[1]),
    };
  }

  const single = SINGLE_KEY.exec(key);
  if (single) return { region: 'winners', round: Number(single[1]), index: Number(single[2]) };

  const double = DOUBLE_KEY.exec(key);
  if (double) {
    return {
      region: double[1] === 'wb' ? 'winners' : 'losers',
      round: Number(double[2]),
      index: Number(double[3]),
    };
  }

  const grand = GRAND_FINAL_KEY.exec(key);
  if (grand) return { region: 'grand_final', round: Number(grand[1]), index: 1 };

  if (key === 'pl:p3-4') {
    return { region: 'placement', round: 1, index: 1, purpose: 'rank_3_4' };
  }

  const classification = PLACEMENT_CLASSIFICATION_KEY.exec(key);
  if (classification) {
    return {
      region: 'placement',
      round: 1,
      index: Number(classification[1]) + 1,
      purpose: 'classification_5_8',
    };
  }

  if (key === 'pl:p5-6') {
    return { region: 'placement', round: 2, index: 1, purpose: 'rank_5_6' };
  }

  if (key === 'pl:p7-8') {
    return { region: 'placement', round: 2, index: 2, purpose: 'rank_7_8' };
  }

  return null;
}

/** True for any key this module can place on a bracket. */
export function isBracketKey(key: MatchKey): boolean {
  return parseBracketKey(key) !== null;
}

export const REGION_LABELS: Record<BracketRegion, string> = {
  winners: '勝部',
  losers: '敗部',
  grand_final: '總決賽',
  placement: '名次賽',
};

// ---------------------------------------------------------------------------
// Feed graph
// ---------------------------------------------------------------------------

/**
 * `winner` — the side that advances; `loser` — the side that drops into the
 * losers' bracket. Both are real structure, and both are needed to get the
 * columns right: it is the loser feeds that anchor a losers' minor round to the
 * winners' round it takes drop-ins from.
 */
export type FeedKind = 'winner' | 'loser';

export interface FeedEdge {
  from: MatchKey;
  to: MatchKey;
  kind: FeedKind;
}

/**
 * Every feed between the given matches, reconstructed from their keys.
 *
 * An edge is emitted only when *both* ends are present. That is not defensive
 * tidying — `pruneUnplayable` drops matches nobody can play (a losers' round-1
 * match built from two winners'-bracket walkovers has nobody on either side, and
 * that happens at 5 and 11 teams), so a bracket read back from the database is
 * genuinely missing nodes that the textbook shape would have. A dangling edge
 * would be drawn as a line to nowhere.
 *
 * What it produces is the *structural* graph: where a result would travel if
 * there were one. That is one edge broader than the generator's slot graph in a
 * single respect — a walkover has a winner but no loser, so the generator leaves
 * that drop out of the losers' bracket unwired, while this reconstruction cannot
 * see from a key alone that the match was uncontested and emits it. Nothing
 * downstream is harmed by the difference: loser feeds are not drawn, and the
 * phantom always shares a round with the real drops beside it, so the column
 * arithmetic in `feedDepths` lands in the same place either way.
 *
 * The rules otherwise mirror `generateSingleElimination` /
 * `generateDoubleElimination` exactly; the test file checks them against the
 * generator's own slot graph rather than against a second copy of the
 * arithmetic.
 */
export function buildFeedEdges(keys: readonly MatchKey[]): FeedEdge[] {
  const groupKeys = new Map<number, MatchKey[]>();
  const ordinaryKeys: MatchKey[] = [];

  for (const key of keys) {
    const position = parseBracketKey(key);
    if (position?.group === undefined) {
      ordinaryKeys.push(key);
      continue;
    }

    const group = groupKeys.get(position.group);
    if (group) group.push(key);
    else groupKeys.set(position.group, [key]);
  }

  if (groupKeys.size === 0) return buildOrdinaryFeedEdges(keys);

  const edges = buildOrdinaryFeedEdges(ordinaryKeys);

  for (const group of groupKeys.values()) {
    const originalByNormalized = new Map<MatchKey, MatchKey>();
    const normalizedKeys = group.map((key): MatchKey => {
      const sideMatch = GROUP_DOUBLE_KEY.exec(key);
      const placementMatch = GROUP_PLACEMENT_KEY.exec(key);
      let normalized: MatchKey;

      if (sideMatch) {
        normalized = `de:${sideMatch[2]}:r${sideMatch[3]}:m${sideMatch[4]}`;
      } else if (placementMatch) {
        normalized = `pl:de:p${placementMatch[2]}-${placementMatch[3]}${
          placementMatch[4] === undefined ? '' : `:${placementMatch[4]}`
        }`;
      } else {
        return key;
      }

      originalByNormalized.set(normalized, key);
      return normalized;
    });

    for (const edge of buildOrdinaryFeedEdges(normalizedKeys)) {
      const from = originalByNormalized.get(edge.from);
      const to = originalByNormalized.get(edge.to);
      if (from !== undefined && to !== undefined) edges.push({ from, to, kind: edge.kind });
    }

    // Band slots name several source matches and are represented by the
    // placement node itself. Reconstruct the explicit match-to-match playoff
    // feeds; the band's source list remains structural metadata.
    const bands = new Map<string, Map<string, MatchKey>>();
    for (const key of group) {
      const placement = GROUP_PLACEMENT_KEY.exec(key);
      if (!placement || placement[4] === undefined) continue;
      const bandKey = `p${placement[2]}-${placement[3]}`;
      const band = bands.get(bandKey);
      if (band) band.set(placement[4], key);
      else bands.set(bandKey, new Map([[placement[4], key]]));
    }

    for (const band of bands.values()) {
      const semi1 = band.get('s1');
      const semi2 = band.get('s2');
      const final = band.get('f');
      const thirdPlace = band.get('t');
      if (semi1 !== undefined && final !== undefined) {
        edges.push({ from: semi1, to: final, kind: 'winner' });
      }
      if (semi2 !== undefined && final !== undefined) {
        edges.push({ from: semi2, to: final, kind: 'winner' });
      }
      if (semi1 !== undefined && thirdPlace !== undefined) {
        edges.push({ from: semi1, to: thirdPlace, kind: 'loser' });
      }
      if (semi2 !== undefined && thirdPlace !== undefined) {
        edges.push({ from: semi2, to: thirdPlace, kind: 'loser' });
      }
    }
  }

  return edges;
}

function buildOrdinaryFeedEdges(keys: readonly MatchKey[]): FeedEdge[] {
  const present = new Set(keys);
  const parsed = new Map<MatchKey, BracketPosition>();

  for (const key of keys) {
    const position = parseBracketKey(key);
    if (position !== null) parsed.set(key, position);
  }

  if (parsed.size === 0) return [];

  const doubles = [...parsed.keys()].some((key) => key.startsWith('de:'));

  // The number of winners'-bracket rounds is the size of the field, in the only
  // form the keys record it: a draw of 2^n entrants has exactly n rounds.
  let wbRounds = 0;
  for (const position of parsed.values()) {
    if (position.region === 'winners') wbRounds = Math.max(wbRounds, position.round);
  }

  const size = 2 ** wbRounds;
  /** Losers' rounds run to `2(n-1)`; the last one produces the losers' champion. */
  const lbFinalRound = wbRounds >= 2 ? 2 * (wbRounds - 1) : 0;

  const wbKey = (round: number, index: number): MatchKey =>
    doubles ? `de:wb:r${round}:m${index}` : `se:r${round}:m${index}`;
  const lbKey = (round: number, index: number): MatchKey => `de:lb:r${round}:m${index}`;

  const edges: FeedEdge[] = [];
  const add = (from: MatchKey, to: MatchKey, kind: FeedKind): void => {
    if (from !== to && present.has(from) && present.has(to)) edges.push({ from, to, kind });
  };

  const hasClassificationSemi1 = present.has('pl:p5-8:s1');
  const hasClassificationSemi2 = present.has('pl:p5-8:s2');
  const partialSingleClassification =
    !doubles &&
    size === 8 &&
    ((present.has('pl:p5-6') && !hasClassificationSemi1 && !hasClassificationSemi2) ||
      ((hasClassificationSemi1 || hasClassificationSemi2) && !present.has('pl:p7-8')));

  if (partialSingleClassification) {
    const entrantCount = hasClassificationSemi1 || hasClassificationSemi2 ? 7 : 6;
    const teams: Team[] = Array.from({ length: entrantCount }, (_unused, index) => ({
      id: `feed:${index + 1}`,
      name: `Team ${index + 1}`,
      seed: index + 1,
    }));
    const config: StageConfig = {
      format: 'single_elim',
      pointsToWin: 13,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 0 },
      placementScope: 5,
    };
    const bracket = generateSingleElimination(teams, config);

    for (const match of bracket.matches) {
      if (!present.has(match.key)) continue;

      for (const slot of [match.a, match.b]) {
        if (slot.kind === 'winner_of') add(slot.matchKey, match.key, 'winner');
        if (slot.kind === 'loser_of') add(slot.matchKey, match.key, 'loser');
      }
    }

    return edges;
  }

  for (const [key, position] of parsed) {
    switch (position.region) {
      case 'winners': {
        if (position.round < wbRounds) {
          add(key, wbKey(position.round + 1, Math.ceil(position.index / 2)), 'winner');
        } else {
          // The winners' champion goes straight to the grand final, when the
          // stage is configured to play one at all.
          add(key, 'de:gf:1', 'winner');
        }

        if (!doubles) break;

        if (position.round === 1) {
          // Everyone knocked out in winners' round 1 meets in losers' round 1.
          add(key, lbKey(1, Math.ceil(position.index / 2)), 'loser');
        } else {
          // Losers of winners' round r drop into losers' minor round 2r-2, and
          // are crossed against the survivors in reverse order — the usual
          // device for delaying a rematch of a pairing already played.
          const minorRound = 2 * position.round - 2;
          const count = size / 2 ** position.round;
          add(key, lbKey(minorRound, count + 1 - position.index), 'loser');
        }
        break;
      }

      case 'losers': {
        if (position.round === lbFinalRound) {
          add(key, 'de:gf:1', 'winner');
        } else if (position.round % 2 === 1) {
          // Odd rounds feed the minor round that follows, one for one: the
          // survivor waits on the same lane for the next drop-in.
          add(key, lbKey(position.round + 1, position.index), 'winner');
        } else {
          // Even (minor) rounds halve among themselves into the next major.
          add(key, lbKey(position.round + 1, Math.ceil(position.index / 2)), 'winner');
        }
        break;
      }

      case 'grand_final': {
        // The reset is a rematch: both sides of it come out of the first game.
        if (position.round === 1) {
          add(key, 'de:gf:2', 'winner');
          add(key, 'de:gf:2', 'loser');
        }
        break;
      }

      case 'placement':
        break;
    }
  }

  const baseKeys = [...parsed]
    .filter(([, position]) => position.region !== 'placement')
    .map(([key]) => key);
  const baseDepths = feedDepths(baseKeys, edges);
  const frontier = [...parsed]
    .filter(([, position]) =>
      doubles
        ? position.region === 'losers'
        : position.region === 'winners' && position.round < wbRounds,
    )
    .map(([key]) => key)
    .sort((left, right) => {
      const byDepth = (baseDepths.get(right) ?? 1) - (baseDepths.get(left) ?? 1);
      if (byDepth !== 0) return byDepth;
      return left < right ? -1 : left > right ? 1 : 0;
    });

  if (present.has('pl:p3-4') && frontier.length >= 2) {
    add(frontier[0], 'pl:p3-4', 'loser');
    add(frontier[1], 'pl:p3-4', 'loser');
  }

  if (
    present.has('pl:p5-8:s1') &&
    present.has('pl:p5-8:s2') &&
    frontier.length >= 6
  ) {
    add(frontier[2], 'pl:p5-8:s1', 'loser');
    add(frontier[5], 'pl:p5-8:s1', 'loser');
    add(frontier[3], 'pl:p5-8:s2', 'loser');
    add(frontier[4], 'pl:p5-8:s2', 'loser');
  }

  add('pl:p5-8:s1', 'pl:p5-6', 'winner');
  add('pl:p5-8:s2', 'pl:p5-6', 'winner');
  add('pl:p5-8:s1', 'pl:p7-8', 'loser');
  add('pl:p5-8:s2', 'pl:p7-8', 'loser');

  return edges;
}

/**
 * The longest dependency chain ending at each match, 1-based.
 *
 * The same quantity the engine stores in `matches.round_no`, recomputed from the
 * reconstructed graph rather than read back. Recomputing keeps the layout a pure
 * function of the keys — the tests can lay out a bracket that has never been
 * near a database — and keeps the columns correct even for a row whose stored
 * round is stale.
 */
export function feedDepths(
  keys: readonly MatchKey[],
  edges: readonly FeedEdge[],
): Map<MatchKey, number> {
  const sources = new Map<MatchKey, MatchKey[]>();

  for (const edge of edges) {
    const list = sources.get(edge.to);
    if (list) list.push(edge.from);
    else sources.set(edge.to, [edge.from]);
  }

  const depths = new Map<MatchKey, number>();

  const resolve = (key: MatchKey, seen: Set<MatchKey>): number => {
    const cached = depths.get(key);
    if (cached !== undefined) return cached;
    // A cycle cannot arise from a well-formed key set, but a malformed one must
    // not take the page down with a stack overflow.
    if (seen.has(key)) return 1;

    seen.add(key);

    let depth = 1;
    for (const source of sources.get(key) ?? []) {
      depth = Math.max(depth, resolve(source, seen) + 1);
    }

    seen.delete(key);
    depths.set(key, depth);

    return depth;
  };

  for (const key of keys) {
    if (parseBracketKey(key) !== null) resolve(key, new Set());
  }

  return depths;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

/**
 * Drawing dimensions, in SVG user units.
 *
 * Dimensions, not positions: every coordinate the layout produces is derived
 * from the graph and these five sizes, so a bracket of 4 and a bracket of 16 are
 * laid out by the same arithmetic rather than by numbers tuned to one field.
 *
 * `regionGap` is load-bearing rather than decorative. The band between the
 * winners' and losers' regions is where the grand final sits and where every
 * connector that spans more than one column runs, so it has to be at least a
 * node tall — see `edgePoints`.
 */
export interface BracketMetrics {
  nodeWidth: number;
  nodeHeight: number;
  /** Horizontal space between two columns of nodes. */
  columnGap: number;
  /** Vertical distance between two adjacent lanes. Must exceed `nodeHeight`. */
  rowPitch: number;
  /** Height of the empty band between regions. Must exceed `nodeHeight`. */
  regionGap: number;
  padding: number;
}

export const BRACKET_METRICS: BracketMetrics = {
  nodeWidth: 184,
  nodeHeight: 72,
  columnGap: 48,
  rowPitch: 92,
  regionGap: 144,
  // Room above each band for its region name and its round headings.
  padding: 56,
};

export interface BracketNodeLayout extends BracketPosition {
  key: MatchKey;
  /** 0-based column, i.e. global depth minus one. */
  column: number;
  x: number;
  y: number;
  width: number;
  height: number;
  centerY: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface BracketEdgeLayout {
  from: MatchKey;
  to: MatchKey;
  kind: FeedKind;
  /** The connector as a polyline. Every turn is a right angle. */
  points: Point[];
  /** The same, as an SVG path `d`. */
  d: string;
}

export interface BracketRegionLayout {
  region: BracketRegion;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BracketLayout {
  nodes: BracketNodeLayout[];
  /** The connectors that are drawn: winner feeds only. See `buildFeedEdges`. */
  edges: BracketEdgeLayout[];
  regions: BracketRegionLayout[];
  width: number;
  height: number;
}

interface Placed extends BracketPosition {
  key: MatchKey;
  column: number;
  slot: number;
}

/**
 * Lane assignment within one region.
 *
 * A depth-first walk from the region's final: a match with no surviving feed of
 * its own takes the next free lane, and every other match centres between the
 * outermost of the matches feeding it. That is what keeps the drawing planar —
 * a subtree occupies a contiguous run of lanes, so two connectors can only meet
 * where the bracket really does converge.
 *
 * It also handles a ragged first round without being told about it. At 5 or 11
 * teams `pruneUnplayable` removes losers'-bracket matches that nobody could
 * play; the matches that would have fed them simply are not there, so their
 * successors become lane-takers themselves and the round closes up.
 */
interface Member extends BracketPosition {
  key: MatchKey;
}

function assignLanes(
  members: readonly Member[],
  children: ReadonlyMap<MatchKey, MatchKey[]>,
  hasParent: ReadonlySet<MatchKey>,
): Map<MatchKey, number> {
  const lanes = new Map<MatchKey, number>();
  let nextLane = 0;

  const visit = (key: MatchKey): number => {
    const kids = children.get(key) ?? [];

    if (kids.length === 0) {
      const lane = nextLane;
      nextLane += 1;
      lanes.set(key, lane);
      return lane;
    }

    const values = kids.map(visit);
    const lane = (Math.min(...values) + Math.max(...values)) / 2;
    lanes.set(key, lane);

    return lane;
  };

  const roots = members
    .filter((member) => !hasParent.has(member.key))
    // Normally exactly one — the region's final. More than one means the draw
    // was pruned into disconnected pieces; deepest first keeps them in the order
    // they resolve.
    .sort((x, y) => y.round - x.round || x.index - y.index);

  for (const root of roots) visit(root.key);

  return lanes;
}

/**
 * The connector from one node to another, as a right-angled polyline.
 *
 * Three segments: out of the source's right edge into the gap that follows its
 * column, vertically along that gap to the target's centre line, then in to the
 * target's left edge. Both of those are places nothing can be drawn — the
 * vertical run sits strictly between two columns, and the horizontal run sits on
 * the target's own centre line, which within the target's row is occupied by the
 * target alone.
 *
 * That is also why a connector spanning several columns is safe. The winners'
 * final reaches the grand final across every losers'-bracket column in between,
 * but the grand final's centre line is inside the empty band between the two
 * regions, so the long horizontal run crosses nothing. Routing the corner
 * anywhere else — half way along, say — would put that run through whichever
 * column it happened to land in.
 */
function edgePoints(from: BracketNodeLayout, to: BracketNodeLayout, gap: number): Point[] {
  const x1 = from.x + from.width;
  const y1 = from.centerY;
  const x2 = to.x;
  const y2 = to.centerY;
  const corner = x1 + gap / 2;

  const points: Point[] = [
    { x: x1, y: y1 },
    { x: corner, y: y1 },
    { x: corner, y: y2 },
    { x: x2, y: y2 },
  ];

  // A straight run needs two points, not four; the duplicates would show up as
  // stray line joins under a thick stroke.
  return points.filter(
    (point, index) =>
      index === 0 || point.x !== points[index - 1].x || point.y !== points[index - 1].y,
  );
}

function pathOf(points: readonly Point[]): string {
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'} ${round2(point.x)} ${round2(point.y)}`)
    .join(' ');
}

/** Two decimals: enough for a hairline, short enough to keep the markup small. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Where every match and every connector goes.
 *
 * Takes keys, not rows: the shape of a draw is a function of its keys alone, so
 * the layout can be tested against a bracket the generator produced without a
 * database in the way, and the renderer can join the result back to its rows by
 * key.
 */
export function layoutBracket(
  keys: readonly MatchKey[],
  metrics: Partial<BracketMetrics> = {},
): BracketLayout {
  const m = { ...BRACKET_METRICS, ...metrics };

  const positions: { key: MatchKey; position: BracketPosition }[] = [];
  for (const key of keys) {
    const position = parseBracketKey(key);
    if (position !== null) positions.push({ key, position });
  }

  if (positions.length === 0) {
    return { nodes: [], edges: [], regions: [], width: 0, height: 0 };
  }

  const bracketKeys = positions.map((entry) => entry.key);
  const feeds = buildFeedEdges(bracketKeys);
  const depths = feedDepths(bracketKeys, feeds);
  const regionOf = new Map(positions.map((entry) => [entry.key, entry.position.region]));

  // Lanes follow the winner feeds only, and only within a region. A loser feed
  // crosses from the winners' bracket into the losers' — following it would try
  // to give one match a lane in two regions at once.
  const children = new Map<MatchKey, MatchKey[]>();
  const hasParent = new Set<MatchKey>();

  for (const edge of feeds) {
    if (edge.kind !== 'winner') continue;
    if (regionOf.get(edge.from) !== regionOf.get(edge.to)) continue;

    const list = children.get(edge.to);
    if (list) list.push(edge.from);
    else children.set(edge.to, [edge.from]);

    hasParent.add(edge.from);
  }

  for (const list of children.values()) {
    // Draw order, so the top half of a bracket stays the top half.
    list.sort((x, y) => (parseBracketKey(x)?.index ?? 0) - (parseBracketKey(y)?.index ?? 0));
  }

  const placed: Placed[] = [];
  const laneCount = new Map<BracketRegion, number>();

  for (const region of ['winners', 'losers', 'grand_final', 'placement'] as const) {
    const members = positions
      .filter((entry) => entry.position.region === region)
      .map((entry) => ({ key: entry.key, ...entry.position }))
      .sort((x, y) => x.round - y.round || x.index - y.index);

    if (members.length === 0) continue;

    const lanes =
      region === 'placement'
        ? new Map(members.map((member) => [member.key, member.index - 1]))
        : assignLanes(members, children, hasParent);
    let highest = 0;

    for (const member of members) {
      const lane = lanes.get(member.key) ?? 0;
      highest = Math.max(highest, lane);
      placed.push({
        ...member,
        column: (depths.get(member.key) ?? 1) - 1,
        slot: lane,
      });
    }

    laneCount.set(region, highest);
  }

  const winnersHeight =
    laneCount.has('winners') ? (laneCount.get('winners') ?? 0) * m.rowPitch + m.nodeHeight : 0;
  const winnersTop = m.padding;
  const winnersBottom = winnersTop + winnersHeight;

  const hasLosers = laneCount.has('losers');
  const losersTop = winnersBottom + (winnersHeight > 0 ? m.regionGap : 0);
  const losersHeight = hasLosers ? (laneCount.get('losers') ?? 0) * m.rowPitch + m.nodeHeight : 0;
  const hasPlacement = laneCount.has('placement');
  const championshipBottom = hasLosers ? losersTop + losersHeight : winnersBottom;
  const placementTop = championshipBottom + (hasPlacement ? m.regionGap : 0);
  const placementHeight = hasPlacement
    ? (laneCount.get('placement') ?? 0) * m.rowPitch + m.nodeHeight
    : 0;

  /*
   * The grand final does not get a band of its own. It sits on the centre line
   * of the empty band between the two brackets, which is both where it belongs
   * — the two sides converge on it — and what makes the long connectors from the
   * two finals safe: their horizontal runs are on that same line, and the band
   * is by construction empty.
   */
  const gutterCenter = hasLosers
    ? winnersBottom + m.regionGap / 2
    : winnersTop + winnersHeight / 2;

  const nodes: BracketNodeLayout[] = placed.map((entry) => {
    const x = m.padding + entry.column * (m.nodeWidth + m.columnGap);
    const centerY =
      entry.region === 'grand_final'
        ? gutterCenter
        : (entry.region === 'placement'
            ? placementTop
            : entry.region === 'losers'
              ? losersTop
              : winnersTop) +
          entry.slot * m.rowPitch +
          m.nodeHeight / 2;

    return {
      key: entry.key,
      region: entry.region,
      round: entry.round,
      index: entry.index,
      column: entry.column,
      x,
      y: centerY - m.nodeHeight / 2,
      width: m.nodeWidth,
      height: m.nodeHeight,
      centerY,
    };
  });

  nodes.sort((x, y) => x.column - y.column || x.centerY - y.centerY);

  const nodeByKey = new Map(nodes.map((node) => [node.key, node]));

  const edges: BracketEdgeLayout[] = feeds.flatMap((edge) => {
    if (edge.kind !== 'winner') return [];

    const from = nodeByKey.get(edge.from);
    const to = nodeByKey.get(edge.to);

    if (!from || !to) return [];

    const points = edgePoints(from, to, m.columnGap);

    return [{ from: edge.from, to: edge.to, kind: edge.kind, points, d: pathOf(points) }];
  });

  const regions: BracketRegionLayout[] = (
    ['winners', 'losers', 'grand_final', 'placement'] as const
  ).flatMap((region) => {
      const members = nodes.filter((node) => node.region === region);

      if (members.length === 0) return [];

      const left = Math.min(...members.map((node) => node.x));
      const right = Math.max(...members.map((node) => node.x + node.width));
      const top = Math.min(...members.map((node) => node.y));
      const bottom = Math.max(...members.map((node) => node.y + node.height));

      return [
        {
          region,
          label: REGION_LABELS[region],
          x: left,
          y: top,
          width: right - left,
          height: bottom - top,
        },
      ];
    });

  const width =
    Math.max(...nodes.map((node) => node.x + node.width), m.padding) + m.padding;
  const height =
    Math.max(
      ...nodes.map((node) => node.y + node.height),
      hasPlacement ? placementTop + placementHeight : championshipBottom,
    ) + m.padding;

  return { nodes, edges, regions, width, height };
}
