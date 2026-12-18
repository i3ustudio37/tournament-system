/**
 * Tiebreak rules — how teams level on wins are put in order inside one table.
 *
 * A stage picks one named rule (`stages.config.tiebreakRule`). A stage without
 * the key ranks by `diff-v1`, the rule every table used before rules existed,
 * so an already published tournament never changes its order.
 *
 * - `diff-v1`: wins → whole-table points difference → whole-table points
 *   scored → head-to-head when exactly two teams are left.
 * - `ratio-v1`: wins (or 3/1/0 points) → whole-table points ratio → recorded tie.
 *   No head-to-head or recursive mini-table applies.
 * - `h2h-ratio-v1`: wins → head-to-head among the tied teams → their points
 *   ratio → their points difference → their points scored.
 * - `h2h-diff-v1`: wins → head-to-head among the tied teams → their points
 *   difference → their points scored.
 *
 * - `swiss-v1:…` (#67, Swiss stages only): wins → the picked criteria over
 *   the whole table (see `swiss-ranking.ts`) → head-to-head when exactly two
 *   teams are left, if picked.
 *
 * Draw-enabled round robin replaces the wins key with 3/1/0 points, including
 * the head-to-head mini-table rate.
 *
 * In both head-to-head rules, whenever a step separates only some of the tied
 * teams, every group still level starts again from head-to-head, counting only
 * the matches among that smaller group. Every rule ends with the organizer's
 * recorded play-off or lot (a {@link TieResolution}) and then a shared rank.
 *
 * Ratios and rates are compared by integer cross-multiplication, never as
 * floats, so `1/3` and `2/6` are exactly equal.
 */

import {
  parseSwissRule,
  swissFieldMinValues,
  swissHalfWinValues,
  type SwissCriterionCode,
  type SwissHalfWinValues,
  type SwissRule,
  type SwissRuleString,
} from './swiss-ranking';
import {
  isRelatedOrderCode,
  parseTiebreakOrder,
  tiebreakTraits,
  type RelatedOrderCode,
  type TiebreakOrderRuleString,
} from './tiebreak-order';
import { BYE_TEAM_ID, type MatchResult, type Standing, type StageFormat } from './types';

/** The named rules predating configurable ordering. */
export const TIEBREAK_RULES = ['diff-v1', 'h2h-ratio-v1', 'h2h-diff-v1', 'ratio-v1'] as const;
export type FixedTiebreakRule = (typeof TIEBREAK_RULES)[number];
export type TiebreakRule = FixedTiebreakRule | SwissRuleString | TiebreakOrderRuleString;

/** The rule a stage without a `tiebreakRule` key ranks by. */
export const LEGACY_TIEBREAK_RULE: FixedTiebreakRule = 'diff-v1';

/**
 * Whether `value` is a rule a stage of `format` may store. Both league
 * formats accept their ordered format and their applicable legacy rules.
 */
export function tiebreakRuleAllowed(format: StageFormat, value: unknown): value is TiebreakRule {
  const order = parseTiebreakOrder(value);
  if (order) return format === (order.kind === 'rr-v1' ? 'round_robin' : 'swiss');
  if (format === 'round_robin') return (TIEBREAK_RULES as readonly unknown[]).includes(value);
  if (format === 'swiss') return value === LEGACY_TIEBREAK_RULE || parseSwissRule(value) !== null;
  return false;
}

/**
 * The rule a stage of `format` ranks by: its stored value when allowed, else
 * `diff-v1` — so a missing key, an unknown value or an unparseable `swiss-v1:`
 * string rank, read and pair the same way.
 */
export function normalizeTiebreakRule(format: StageFormat, value: unknown): TiebreakRule {
  return tiebreakRuleAllowed(format, value) ? value : LEGACY_TIEBREAK_RULE;
}

/**
 * How teams with the same place in different groups are compared (best Nth,
 * and seed order among equal places). `manual`: the organizer picks, as before
 * rules existed. `stats-v1`: by results (plan §2.2).
 */
export const CROSS_GROUP_RULES = ['manual', 'stats-v1'] as const;
export type CrossGroupRule = (typeof CROSS_GROUP_RULES)[number];
export const LEGACY_CROSS_GROUP_RULE: CrossGroupRule = 'manual';

/**
 * A division's overall placements, set on its last stage. `scope-only`: only
 * the elimination placement scope, as before rules existed. `bands-v1`:
 * every team, tied in bands by where it went out (plan §2.4).
 */
export const FINAL_RANKING_RULES = ['scope-only', 'bands-v1'] as const;
export type FinalRankingRule = (typeof FINAL_RANKING_RULES)[number];
export const LEGACY_FINAL_RANKING_RULE: FinalRankingRule = 'scope-only';

export const TIE_RESOLUTION_METHODS = ['playoff', 'lot'] as const;
export type TieResolutionMethod = (typeof TIE_RESOLUTION_METHODS)[number];

/**
 * An organizer's record of how a tie that outlasted every tiebreaker was
 * settled off the schedule: `teamIds` in finishing order. It applies only to a
 * tied group made of exactly these teams; any other tie ignores it.
 */
export interface TieResolution {
  teamIds: string[];
  method: TieResolutionMethod;
}

/** The step that put a team ahead of the next one in the table. */
export type TiebreakCriterion =
  | 'unplayed'
  | 'wins'
  | 'points'
  | 'headToHead'
  | 'pointsRatio'
  | 'pointsDiff'
  | 'pointsFor'
  | 'relatedPoints'
  | 'relatedRatio'
  | 'relatedDiff'
  | 'relatedFor'
  | 'opponentWins'
  | 'opponentWinsCut1'
  | 'opponentWinsMedian'
  | 'opponentsOpponentWins'
  | 'beatenOpponentWins'
  | 'progressive'
  | 'tieResolution';

/** The criterion each Swiss code ranks by. */
export const SWISS_CODE_CRITERION: Readonly<Record<SwissCriterionCode, TiebreakCriterion>> = {
  ow: 'opponentWins',
  owc1: 'opponentWinsCut1',
  owm: 'opponentWinsMedian',
  oow: 'opponentsOpponentWins',
  bow: 'beatenOpponentWins',
  prog: 'progressive',
  pd: 'pointsDiff',
  pr: 'pointsRatio',
  pf: 'pointsFor',
  h2h: 'headToHead',
};

export interface TiebreakOptions {
  allowDraws?: boolean;
  rule?: TiebreakRule;
  resolutions?: readonly TieResolution[];
  entrantIds?: ReadonlySet<string>;
}

const RELATED_ORDER_STEPS = {
  rpt: ['headToHead', 'relatedPoints'],
  rpr: ['pointsRatio', 'relatedRatio'],
  rpd: ['pointsDiff', 'relatedDiff'],
  rpf: ['pointsFor', 'relatedFor'],
} as const satisfies Record<RelatedOrderCode, readonly [TiebreakCriterion, TiebreakCriterion]>;

/** A team's accumulated line before it is ranked. */
export type TableRow = Omit<
  Standing,
  'rank' | 'group' | 'pointsRatio' | 'decidedBy' | 'tieResolution' | 'tiebreakValues'
>;

/**
 * Compare `forA / againstA` with `forB / againstB`; negative when A is ahead.
 * Nothing conceded is an infinite ratio, so it ranks first; two teams that
 * both conceded nothing are level on ratio.
 */
export function compareRatio(
  forA: number,
  againstA: number,
  forB: number,
  againstB: number,
): number {
  if (againstA === 0 && againstB === 0) return 0;
  if (againstA === 0) return -1;
  if (againstB === 0) return 1;
  return forB * againstA - forA * againstB;
}

/** Compare win rates `wonA / playedA` with `wonB / playedB`; both played > 0. */
export function compareRate(
  wonA: number,
  playedA: number,
  wonB: number,
  playedB: number,
): number {
  return wonB * playedA - wonA * playedB;
}

/** Display value of a points ratio; `null` when nothing was conceded. */
export function pointsRatioOf(pointsFor: number, pointsAgainst: number): number | null {
  return pointsAgainst === 0 ? null : pointsFor / pointsAgainst;
}

interface Block<R> {
  members: R[];
  method: TieResolutionMethod | null;
}

interface Ordering<R> {
  blocks: Block<R>[];
  /** `separators[i]` split `blocks[i]` from `blocks[i + 1]`. */
  separators: TiebreakCriterion[];
}

interface MiniLine {
  played: number;
  won: number;
  points: number;
  pointsFor: number;
  pointsAgainst: number;
}

type Compare<R> = (x: R, y: R) => number;

function sameSet(ids: readonly string[], members: readonly TableRow[]): boolean {
  if (ids.length !== members.length) return false;
  const wanted = new Set(ids);
  if (wanted.size !== ids.length) return false;
  return members.every((m) => wanted.has(m.teamId));
}

/**
 * Rank one table (a group, or a whole ungrouped stage). `rows` are the
 * table's teams with their accumulated lines; `results` may contain matches
 * outside the table, which are ignored.
 */
export function rankTable(
  rows: readonly TableRow[],
  results: readonly MatchResult[],
  options: TiebreakOptions,
  nameById: ReadonlyMap<string, string>,
): Standing[] {
  const order = parseTiebreakOrder(options.rule);
  // A value this build does not know ranks by the legacy rule, like a stage
  // without the key. The caller has already checked the rule fits the format.
  const swiss: SwissRule | null = parseSwissRule(options.rule);
  const rule: TiebreakRule = order ? options.rule as TiebreakOrderRuleString :
    swiss !== null || (TIEBREAK_RULES as readonly unknown[]).includes(options.rule)
      ? (options.rule as TiebreakRule)
      : LEGACY_TIEBREAK_RULE;
  const resolutions = options.resolutions ?? [];

  const stable: Compare<TableRow> = (x, y) => {
    const nx = nameById.get(x.teamId) ?? x.teamId;
    const ny = nameById.get(y.teamId) ?? y.teamId;
    if (nx !== ny) return nx < ny ? -1 : 1;
    return x.teamId < y.teamId ? -1 : 1;
  };

  const inTable = new Set(rows.map((r) => r.teamId));
  const played = results.filter(
    (r) =>
      r.teamAId !== BYE_TEAM_ID &&
      r.teamBId !== BYE_TEAM_ID &&
      inTable.has(r.teamAId) &&
      inTable.has(r.teamBId),
  );

  /** Sort by `cmp` (then by name) and cut wherever `cmp` tells two apart. */
  const partition = (members: readonly TableRow[], cmp: Compare<TableRow>): TableRow[][] => {
    const sorted = [...members].sort((x, y) => cmp(x, y) || stable(x, y));
    const groups: TableRow[][] = [];
    for (const row of sorted) {
      const last = groups[groups.length - 1];
      if (last && cmp(last[0], row) === 0) last.push(row);
      else groups.push([row]);
    }
    return groups;
  };

  const concat = (parts: Ordering<TableRow>[], between: TiebreakCriterion): Ordering<TableRow> => {
    const out: Ordering<TableRow> = { blocks: [], separators: [] };
    parts.forEach((part, i) => {
      if (i > 0) out.separators.push(between);
      out.blocks.push(...part.blocks);
      out.separators.push(...part.separators);
    });
    return out;
  };

  /** Every tiebreaker is spent: a recorded play-off or lot, else a shared rank. */
  const settle = (members: readonly TableRow[]): Ordering<TableRow> => {
    if (members.length > 1) {
      const record = resolutions.find((r) => sameSet(r.teamIds, members));
      if (record) {
        const byId = new Map(members.map((m) => [m.teamId, m]));
        return {
          blocks: record.teamIds.map((id) => ({
            members: [byId.get(id) as TableRow],
            method: record.method,
          })),
          separators: record.teamIds.slice(1).map(() => 'tieResolution' as const),
        };
      }
    }
    return { blocks: [{ members: [...members].sort(stable), method: null }], separators: [] };
  };

  /** Lines counting only the matches among `members`. */
  const miniTable = (members: readonly TableRow[]): Map<string, MiniLine> => {
    const ids = new Set(members.map((m) => m.teamId));
    const lines = new Map<string, MiniLine>();
    for (const id of ids) lines.set(id, { played: 0, won: 0, points: 0, pointsFor: 0, pointsAgainst: 0 });
    for (const r of played) {
      if (!ids.has(r.teamAId) || !ids.has(r.teamBId)) continue;
      const a = lines.get(r.teamAId) as MiniLine;
      const b = lines.get(r.teamBId) as MiniLine;
      a.played += 1;
      b.played += 1;
      a.pointsFor += r.scoreA;
      a.pointsAgainst += r.scoreB;
      b.pointsFor += r.scoreB;
      b.pointsAgainst += r.scoreA;
      if (r.scoreA > r.scoreB) { a.won += 1; a.points += 3; }
      else if (r.scoreB > r.scoreA) { b.won += 1; b.points += 3; }
      else { a.points += 1; b.points += 1; }
    }
    return lines;
  };

  const headToHeadSteps: TiebreakCriterion[] =
    rule === 'h2h-ratio-v1'
      ? ['headToHead', 'pointsRatio', 'pointsDiff', 'pointsFor']
      : ['headToHead', 'pointsDiff', 'pointsFor'];

  const miniCompare = (step: TiebreakCriterion, lines: Map<string, MiniLine>): Compare<TableRow> => {
    const line = (row: TableRow) => lines.get(row.teamId) as MiniLine;
    switch (step) {
      case 'headToHead':
        // Compare average points when draws are allowed, otherwise win rate.
        return (x, y) => compareRate(
          options.allowDraws ? line(x).points : line(x).won, line(x).played,
          options.allowDraws ? line(y).points : line(y).won, line(y).played,
        );
      case 'pointsRatio':
        return (x, y) =>
          compareRatio(
            line(x).pointsFor,
            line(x).pointsAgainst,
            line(y).pointsFor,
            line(y).pointsAgainst,
          );
      case 'pointsDiff':
        return (x, y) =>
          line(y).pointsFor - line(y).pointsAgainst - (line(x).pointsFor - line(x).pointsAgainst);
      case 'pointsFor':
        return (x, y) => line(y).pointsFor - line(x).pointsFor;
      default:
        throw new Error(`not a head-to-head step: ${step}`);
    }
  };

  /** Head-to-head rules: split a level group, restarting on every remainder. */
  const resolveAmong = (members: readonly TableRow[]): Ordering<TableRow> => {
    if (members.length === 1) return { blocks: [{ members: [...members], method: null }], separators: [] };
    const lines = miniTable(members);
    // A tied team that has not met the others yet gives head-to-head nothing
    // to read; the table is provisional and the group stays level. Its
    // tiebreakers are not spent, so no recorded play-off applies either.
    if (![...lines.values()].every((l) => l.played > 0)) {
      return { blocks: [{ members: [...members].sort(stable), method: null }], separators: [] };
    }
    for (const step of headToHeadSteps) {
      const groups = partition(members, miniCompare(step, lines));
      if (groups.length > 1) return concat(groups.map(resolveAmong), step);
    }
    return settle(members);
  };

  /** `diff-v1`: only a pair can be split by head-to-head. */
  const resolveLegacy = (members: readonly TableRow[]): Ordering<TableRow> => {
    if (members.length === 1) return { blocks: [{ members: [...members], method: null }], separators: [] };
    if (members.length === 2) {
      let ordered: [TableRow, TableRow] | null = null;
      if (swiss !== null) {
        const winner = pairWinner(members[0].teamId, members[1].teamId);
        if (winner) {
          ordered = members[0].teamId === winner ? [members[0], members[1]] : [members[1], members[0]];
        }
      } else {
        const lines = miniTable(members);
        const [a, b] = members;
        if ((lines.get(a.teamId)?.played ?? 0) > 0 && (lines.get(b.teamId)?.played ?? 0) > 0) {
          const cmp = miniCompare('headToHead', lines)(a, b);
          if (cmp !== 0) ordered = cmp < 0 ? [a, b] : [b, a];
        }
      }
      if (ordered) {
        return {
          blocks: [{ members: [ordered[0]], method: null }, { members: [ordered[1]], method: null }],
          separators: ['headToHead'],
        };
      }
    }
    return settle(members);
  };

  /** Winner of every meeting between x and y; null if split, drawn or unmet. */
  const pairWinner = (x: string, y: string): string | null => {
    let winner: string | null | undefined;
    for (const r of played) {
      const meets =
        (r.teamAId === x && r.teamBId === y) || (r.teamAId === y && r.teamBId === x);
      if (!meets) continue;
      const won = r.scoreA > r.scoreB ? r.teamAId : r.scoreB > r.scoreA ? r.teamBId : null;
      if (winner === undefined) winner = won;
      else if (winner !== won) winner = null;
    }
    return winner ?? null;
  };

  // Whole-table steps, in order. A team that has not played yet has a neutral
  // difference, which would otherwise float it above teams carrying real
  // losses, so unplayed teams always sit at the bottom.
  const tableSteps: [TiebreakCriterion, Compare<TableRow>][] = [
    ['unplayed', (x, y) => ((x.played === 0) === (y.played === 0) ? 0 : x.played === 0 ? 1 : -1)],
    options.allowDraws && order?.kind !== 'swiss-v3'
      ? ['points', (x, y) => (y.points ?? 3 * y.won) - (x.points ?? 3 * x.won)]
      : ['wins', (x, y) => y.won - x.won],
  ];
  const wholeTableSteps = {
    pd: ['pointsDiff', (x, y) => y.pointsDiff - x.pointsDiff],
    pf: ['pointsFor', (x, y) => y.pointsFor - x.pointsFor],
    pr: ['pointsRatio', (x, y) => compareRatio(x.pointsFor, x.pointsAgainst, y.pointsFor, y.pointsAgainst)],
  } satisfies Record<string, [TiebreakCriterion, Compare<TableRow>]>;
  const fieldMin = order?.kind === 'swiss-v3' ? swissFieldMinValues(rows, results, options.entrantIds) : null;
  if (order?.kind === 'swiss-v3' && fieldMin) {
    for (const code of order.criteria) {
      tableSteps.push(code === 'ow' || code === 'oow'
        ? [SWISS_CODE_CRITERION[code], (x, y) => (fieldMin.get(y.teamId)?.[code] ?? 0) - (fieldMin.get(x.teamId)?.[code] ?? 0)]
        : wholeTableSteps[code]);
    }
  }
  /** Re-read the mini-table after every split, including splits by a whole-table step. */
  const resolveOrder = (members: readonly TableRow[]): Ordering<TableRow> => {
    if (members.length < 2 || order?.kind !== 'rr-v1') return settle(members);
    let lines: Map<string, MiniLine> | undefined;
    for (const code of order.criteria) {
      let step: TiebreakCriterion;
      let compare: Compare<TableRow>;
      if (isRelatedOrderCode(code)) {
        lines ??= miniTable(members);
        if ([...lines.values()].some((line) => line.played === 0)) {
          return { blocks: [{ members: [...members].sort(stable), method: null }], separators: [] };
        }
        const [miniStep, relatedStep] = RELATED_ORDER_STEPS[code];
        step = relatedStep;
        compare = miniCompare(miniStep, lines);
      } else {
        [step, compare] = wholeTableSteps[code];
      }
      const groups = partition(members, compare);
      if (groups.length > 1) return concat(groups.map(resolveOrder), step);
    }
    return settle(members);
  };
  if (rule === 'diff-v1') {
    tableSteps.push(['pointsDiff', (x, y) => y.pointsDiff - x.pointsDiff]);
    tableSteps.push(['pointsFor', (x, y) => y.pointsFor - x.pointsFor]);
  }
  if (rule === 'ratio-v1') {
    tableSteps.push(['pointsRatio', (x, y) =>
      compareRatio(x.pointsFor, x.pointsAgainst, y.pointsFor, y.pointsAgainst)]);
  }
  const swissValues = swiss === null ? null : swissHalfWinValues(rows, results, swiss);
  if (swiss !== null && swissValues !== null) {
    const half = (row: TableRow) => swissValues.get(row.teamId) as SwissHalfWinValues;
    for (const code of swiss.criteria) {
      switch (code) {
        case 'h2h':
          break;
        case 'pd':
          tableSteps.push(['pointsDiff', (x, y) => y.pointsDiff - x.pointsDiff]);
          break;
        case 'pf':
          tableSteps.push(['pointsFor', (x, y) => y.pointsFor - x.pointsFor]);
          break;
        case 'pr':
          tableSteps.push([
            'pointsRatio',
            (x, y) => compareRatio(x.pointsFor, x.pointsAgainst, y.pointsFor, y.pointsAgainst),
          ]);
          break;
        default:
          tableSteps.push([SWISS_CODE_CRITERION[code], (x, y) => half(y)[code] - half(x)[code]]);
      }
    }
  }
  const tableCompare: Compare<TableRow> = (x, y) => {
    for (const [, cmp] of tableSteps) {
      const c = cmp(x, y);
      if (c !== 0) return c;
    }
    return 0;
  };
  const firstDifference = (x: TableRow, y: TableRow): TiebreakCriterion => {
    for (const [step, cmp] of tableSteps) if (cmp(x, y) !== 0) return step;
    throw new Error('rows are level');
  };

  const clusters = partition(rows, tableCompare);
  const resolve =
    order ? resolveOrder : swiss !== null
      ? swiss.criteria.includes('h2h')
        ? resolveLegacy
        : settle
      : rule === 'ratio-v1'
        ? settle
        : rule === 'diff-v1'
          ? resolveLegacy
          : resolveAmong;
  const ordering: Ordering<TableRow> = { blocks: [], separators: [] };
  clusters.forEach((cluster, i) => {
    if (i > 0) ordering.separators.push(firstDifference(clusters[i - 1][0], cluster[0]));
    const part = resolve(cluster);
    ordering.blocks.push(...part.blocks);
    ordering.separators.push(...part.separators);
  });

  const out: Standing[] = [];
  const swissCriteria = tiebreakTraits(rule).swissCriteria;
  let position = 1;
  ordering.blocks.forEach((block, i) => {
    const decidedBy = block.members.length === 1 ? (ordering.separators[i] ?? null) : null;
    for (const row of block.members) {
      const standing: Standing = {
        ...row,
        rank: position,
        pointsRatio: pointsRatioOf(row.pointsFor, row.pointsAgainst),
        decidedBy,
        tieResolution: block.method,
      };
      if (swissCriteria !== null) {
        standing.tiebreakValues = swissTiebreakValues(swissCriteria, row, (fieldMin ?? swissValues)?.get(row.teamId));
      }
      out.push(standing);
    }
    position += block.members.length;
  });
  return out;
}

/** One picked Swiss criterion's value for a row, in display units. */
export interface SwissTiebreakValue {
  code: Exclude<SwissCriterionCode, 'h2h'>;
  /** Wins for opponent sums and `prog` (may be .5); points for `pd`/`pf`; a 3-place ratio for `pr`, `null` when nothing was conceded. */
  value: number | null;
}

function swissTiebreakValues(
  criteria: readonly SwissCriterionCode[],
  row: TableRow,
  half: Partial<SwissHalfWinValues> | undefined,
): SwissTiebreakValue[] {
  const out: SwissTiebreakValue[] = [];
  for (const code of criteria) {
    switch (code) {
      case 'h2h':
        break;
      case 'pd':
        out.push({ code, value: row.pointsDiff });
        break;
      case 'pf':
        out.push({ code, value: row.pointsFor });
        break;
      case 'pr': {
        const ratio = pointsRatioOf(row.pointsFor, row.pointsAgainst);
        out.push({ code, value: ratio === null ? null : Math.round(ratio * 1000) / 1000 });
        break;
      }
      default:
        out.push({ code, value: (half?.[code] ?? 0) / 2 });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Cross-group comparison (#19 B5, plan §2.2)
// ---------------------------------------------------------------------------

/** A team's line in its own group, for comparing equal places across groups. */
export interface CrossGroupLine {
  points?: number;
  played: number;
  won: number;
  pointsFor: number;
  pointsAgainst: number;
}

/**
 * Compare two teams from different round-robin groups at the same place;
 * negative when A is ahead. Draw-enabled stages compare average points first,
 * followed by win rate and the stage rule's stats
 * without head-to-head (they never met): ratio (ratio rule only), per-match
 * difference, per-match points. Per-match values make groups of different
 * sizes comparable. A team that has not played sits behind one that has.
 */
export function compareAcrossGroups(rule: TiebreakRule, a: CrossGroupLine, b: CrossGroupLine, allowDraws = false): number {
  if ((a.played === 0) !== (b.played === 0)) return a.played === 0 ? 1 : -1;
  if (a.played === 0) return 0;
  if (allowDraws) {
    const points = compareRate(a.points ?? 3 * a.won, a.played, b.points ?? 3 * b.won, b.played);
    if (points !== 0) return points;
  }
  const rate = compareRate(a.won, a.played, b.won, b.played);
  if (rate !== 0) return rate;
  if (tiebreakTraits(rule).crossGroupRatio) {
    const ratio = compareRatio(a.pointsFor, a.pointsAgainst, b.pointsFor, b.pointsAgainst);
    if (ratio !== 0) return ratio;
  }
  const diff = (b.pointsFor - b.pointsAgainst) * a.played - (a.pointsFor - a.pointsAgainst) * b.played;
  if (diff !== 0) return diff;
  return b.pointsFor * a.played - a.pointsFor * b.played;
}

/** Group double elimination sources compare equal places by points ratio alone. */
export function compareRatioAcrossGroups(a: CrossGroupLine, b: CrossGroupLine): number {
  return compareRatio(a.pointsFor, a.pointsAgainst, b.pointsFor, b.pointsAgainst);
}
