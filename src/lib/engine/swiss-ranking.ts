/**
 * Swiss ranking (#67) — the tiebreakers a Swiss stage can pick after wins.
 *
 * A Swiss stage stores its whole ranking choice as one string in
 * `stages.config.tiebreakRule`, so the SQL key-count checks need no change:
 *
 *   swiss-v1|swiss-v2:<code>[.<code>]*;self=<zero|virtual>;opp=<full|half|none>
 *
 * - codes: 1–6 of {@link SWISS_CRITERIA}, no repeats, `h2h` only last.
 * - `self`: what a team's own bye round adds to the opponent sums — nothing
 *   (`zero`), or a virtual opponent with the team's own wins (`virtual`).
 * - `opp`: how much an opponent's bye wins count in its win total — fully
 *   (`full`), half each (`half`) or not at all (`none`).
 *
 * The same grammar is checked in SQL by `private.stage_tiebreak_config_valid_v1`
 * (M9); `swiss-rule.cases.json` holds the cases both sides must agree on.
 *
 * Opponent sums and the progressive score are kept in half wins (integers), so
 * a half-counted bye never introduces a float; display divides by two.
 */

import { BYE_TEAM_ID, type MatchResult } from './types';

export const SWISS_CRITERIA = ['ow', 'owc1', 'owm', 'oow', 'bow', 'prog', 'pd', 'pr', 'pf', 'h2h'] as const;
export type SwissCriterionCode = (typeof SWISS_CRITERIA)[number];

/** Criteria that read opponents' wins, and so depend on the bye options. */
export const OPPONENT_CRITERIA: readonly SwissCriterionCode[] = ['ow', 'owc1', 'owm', 'oow', 'bow'];

export const SWISS_SELF_OPTIONS = ['zero', 'virtual'] as const;
export type SwissSelfBye = (typeof SWISS_SELF_OPTIONS)[number];
export const SWISS_OPP_OPTIONS = ['full', 'half', 'none'] as const;
export type SwissOpponentBye = (typeof SWISS_OPP_OPTIONS)[number];

export const SWISS_MAX_CRITERIA = 6;

export type SwissRuleString = `swiss-v${1 | 2}:${string}`;

export interface SwissRule {
  version?: 2;
  criteria: SwissCriterionCode[];
  self: SwissSelfBye;
  opp: SwissOpponentBye;
}

const RULE_PATTERN =
  /^swiss-v([12]):([a-z0-9]+(?:\.[a-z0-9]+)*);self=(zero|virtual);opp=(full|half|none)$/;

/** Strict parse: exact spelling, order and case, as the SQL check. `null` if invalid. */
export function parseSwissRule(value: unknown): SwissRule | null {
  if (typeof value !== 'string') return null;
  const match = RULE_PATTERN.exec(value);
  if (!match) return null;
  const codes = match[2].split('.');
  if (codes.length < 1 || codes.length > SWISS_MAX_CRITERIA) return null;
  if (!codes.every((c) => (SWISS_CRITERIA as readonly string[]).includes(c))) return null;
  if (new Set(codes).size !== codes.length) return null;
  const h2h = codes.indexOf('h2h');
  if (h2h !== -1 && h2h !== codes.length - 1) return null;
  return {
    ...(match[1] === '2' ? { version: 2 as const } : {}),
    criteria: codes as SwissCriterionCode[],
    self: match[3] as SwissSelfBye,
    opp: match[4] as SwissOpponentBye,
  };
}

/** The inverse of {@link parseSwissRule}. */
export function formatSwissRule(rule: SwissRule): SwissRuleString {
  return `swiss-v${rule.version ?? 1}:${rule.criteria.join('.')};self=${rule.self};opp=${rule.opp}`;
}

export function isSwissRuleString(value: unknown): value is SwissRuleString {
  return parseSwissRule(value) !== null;
}

export function usesOpponents(rule: Pick<SwissRule, 'criteria'>): boolean {
  return rule.criteria.some((c) => OPPONENT_CRITERIA.includes(c));
}

/**
 * V1 omits meaningful bye weights when no criterion reads them (plan §2.3).
 * V2 remembers the organizer's weights while editing the criteria.
 */
export function normalizeSwissRule(rule: SwissRule): SwissRule {
  return rule.version === 2 || usesOpponents(rule) ? rule : { ...rule, self: 'zero', opp: 'full' };
}

/** Re-encode an existing ranking for a new stage, retaining explicit bye weights. */
export function swissRuleWithV2Scoring(value: unknown): SwissRuleString {
  const rule = parseSwissRule(value);
  return formatSwissRule(rule
    ? { ...rule, version: 2 }
    : { version: 2, criteria: ['pd', 'pf', 'h2h'], self: 'virtual', opp: 'full' });
}

// ---------------------------------------------------------------------------
// Templates (plan §2.3)
// ---------------------------------------------------------------------------

export const SWISS_TEMPLATE_IDS = ['opponent-wins', 'diff', 'chess', 'two-level'] as const;
export type SwissTemplateId = (typeof SWISS_TEMPLATE_IDS)[number];

export const SWISS_TEMPLATE_RULES: Readonly<Record<SwissTemplateId, 'diff-v1' | SwissRuleString>> = {
  'opponent-wins': 'swiss-v1:ow.pd.pf.h2h;self=zero;opp=full',
  diff: 'diff-v1',
  chess: 'swiss-v1:owc1.ow.bow.h2h;self=virtual;opp=half',
  'two-level': 'swiss-v1:ow.oow.pd.pf.h2h;self=zero;opp=full',
};

export const NEW_SWISS_TIEBREAK_RULE = 'swiss-v2:ow.oow.pd;self=virtual;opp=full' satisfies SwissRuleString;

export function swissTemplateRule(id: SwissTemplateId, version: SwissRule['version']): 'diff-v1' | SwissRuleString {
  const legacy = SWISS_TEMPLATE_RULES[id];
  if (version !== 2) return legacy;
  if (id === 'two-level') return NEW_SWISS_TIEBREAK_RULE;
  const rule = parseSwissRule(legacy);
  return rule
    ? formatSwissRule({ ...rule, version, self: 'virtual' })
    : swissRuleWithV2Scoring('diff-v1');
}

/** The template a stored rule matches, or `custom`. */
export function templateOf(rule: string): SwissTemplateId | 'custom' {
  const version = parseSwissRule(rule)?.version;
  for (const id of SWISS_TEMPLATE_IDS) if (swissTemplateRule(id, version) === rule) return id;
  return 'custom';
}

// ---------------------------------------------------------------------------
// Values (plan §2.1, §2.2)
// ---------------------------------------------------------------------------

/** The per-team numbers the opponent criteria and `prog` rank by, in half wins. */
export interface SwissHalfWinValues {
  ow: number;
  owc1: number;
  owm: number;
  oow: number;
  bow: number;
  prog: number;
}

/** The fields of a table row the values need. */
export interface SwissRow {
  teamId: string;
  won: number;
}

const ROUND_PATTERN = /(?:^|\u0000)swiss:r(\d+):m\d+$/;

/** A result's round from its match key (bare or `stageId\0` prefixed); 1 if absent. */
export function swissRoundOf(key: string): number {
  const parsed = ROUND_PATTERN.exec(key);
  return parsed ? Number(parsed[1]) : 1;
}

/** One round's entry: a bye, or a decided match (`opponent` null once that team left the table). */
type Entry = { kind: 'bye' } | { kind: 'match'; opponent: string | null; won: boolean };

function sum(values: readonly number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

/**
 * Every Swiss value for every row. `results` are the stage's decided matches
 * (byes included, as `BYE_TEAM_ID`); matches with a team outside `rows` count
 * as an entry worth nothing for the team inside.
 */
export function swissHalfWinValues(
  rows: readonly SwissRow[],
  results: readonly MatchResult[],
  rule: Pick<SwissRule, 'self' | 'opp'>,
): Map<string, SwissHalfWinValues> {
  const inTable = new Map(rows.map((r) => [r.teamId, r]));
  const entries = new Map<string, Entry[]>();
  const byes = new Map<string, number>();
  /** Wins gained per round, for the progressive score. */
  const winsByRound = new Map<string, Map<number, number>>();
  let lastRound = 0;
  for (const r of rows) {
    entries.set(r.teamId, []);
    byes.set(r.teamId, 0);
    winsByRound.set(r.teamId, new Map());
  }

  const addWin = (teamId: string, round: number) => {
    const rounds = winsByRound.get(teamId) as Map<number, number>;
    rounds.set(round, (rounds.get(round) ?? 0) + 1);
  };

  for (const r of results) {
    const aBye = r.teamAId === BYE_TEAM_ID;
    const bBye = r.teamBId === BYE_TEAM_ID;
    const round = swissRoundOf(r.key);
    if (aBye || bBye) {
      const teamId = aBye ? r.teamBId : r.teamAId;
      if (!inTable.has(teamId)) continue;
      lastRound = Math.max(lastRound, round);
      entries.get(teamId)?.push({ kind: 'bye' });
      byes.set(teamId, (byes.get(teamId) ?? 0) + 1);
      addWin(teamId, round);
      continue;
    }
    const aIn = inTable.has(r.teamAId);
    const bIn = inTable.has(r.teamBId);
    if (!aIn && !bIn) continue;
    lastRound = Math.max(lastRound, round);
    const aWon = r.scoreA > r.scoreB;
    const bWon = r.scoreB > r.scoreA;
    // The table's wins skip a match against a team that left it, so the
    // progressive score does too.
    if (aIn) {
      entries.get(r.teamAId)?.push({ kind: 'match', opponent: bIn ? r.teamBId : null, won: aWon });
      if (aWon && bIn) addWin(r.teamAId, round);
    }
    if (bIn) {
      entries.get(r.teamBId)?.push({ kind: 'match', opponent: aIn ? r.teamAId : null, won: bWon });
      if (bWon && aIn) addWin(r.teamBId, round);
    }
  }

  // An opponent's wins as the `opp` option counts them, in half wins.
  const byeWeight = rule.opp === 'full' ? 0 : rule.opp === 'half' ? 1 : 2;
  const adjustedWins = (teamId: string): number =>
    2 * (inTable.get(teamId)?.won ?? 0) - byeWeight * (byes.get(teamId) ?? 0);

  // A team's own bye: nothing, or a virtual opponent with the team's own
  // table wins (the bye counted as a win, `opp` not applied).
  const ownByeWorth = (teamId: string): number =>
    rule.self === 'virtual' ? 2 * (inTable.get(teamId)?.won ?? 0) : 0;

  // An entry against a team that is no longer in the table is worth nothing.
  const contributions = (teamId: string): number[] =>
    (entries.get(teamId) ?? []).map((e) => {
      if (e.kind === 'bye') return ownByeWorth(teamId);
      return e.opponent === null ? 0 : adjustedWins(e.opponent);
    });

  const ow = new Map<string, number>();
  for (const r of rows) ow.set(r.teamId, sum(contributions(r.teamId)));

  const out = new Map<string, SwissHalfWinValues>();
  for (const r of rows) {
    const list = entries.get(r.teamId) ?? [];
    const parts = contributions(r.teamId);
    const sorted = [...parts].sort((a, b) => a - b);
    const total = sum(parts);
    const owc1 = sorted.length >= 2 ? total - sorted[0] : total;
    const owm = sorted.length >= 3 ? total - sorted[0] - sorted[sorted.length - 1] : total;

    let oow = 0;
    let bow = 0;
    list.forEach((e, i) => {
      if (e.kind === 'bye') {
        // A bye is a win, so it also counts towards the beaten-opponents sum.
        oow += rule.self === 'virtual' ? (ow.get(r.teamId) ?? 0) : 0;
        bow += parts[i];
        return;
      }
      if (e.opponent !== null) oow += ow.get(e.opponent) ?? 0;
      if (e.won) bow += parts[i];
    });

    // Progressive: cumulative wins at the end of every round up to the last
    // round anyone has a result in; a round not yet finished keeps the total.
    const rounds = winsByRound.get(r.teamId) as Map<number, number>;
    let running = 0;
    let prog = 0;
    for (let round = 1; round <= lastRound; round += 1) {
      running += rounds.get(round) ?? 0;
      prog += running;
    }

    out.set(r.teamId, { ow: total, owc1, owm, oow, bow, prog: 2 * prog });
  }
  return out;
}

/** Opponent contributions in half wins, with null for the team's own bye. */
export function sumSwissFieldMin(contributions: readonly (number | null)[], minimum: number): number {
  return contributions.reduce<number>((total, value) => total + (value ?? minimum), 0);
}

/** Swiss v3 opponent sums. All rows contribute, but only entrants determine the minimum. */
export function swissFieldMinValues(
  rows: readonly SwissRow[],
  results: readonly MatchResult[],
  entrantIds?: ReadonlySet<string>,
): Map<string, Pick<SwissHalfWinValues, 'ow' | 'oow'>> {
  const opponents = new Map(rows.map(({ teamId }) => [teamId, [] as string[]]));
  for (const { teamAId, teamBId } of results) {
    opponents.get(teamAId)?.push(teamBId);
    opponents.get(teamBId)?.push(teamAId);
  }
  const entrantRows = entrantIds ? rows.filter(({ teamId }) => entrantIds.has(teamId)) : rows;
  const pool = entrantRows.length ? entrantRows : rows;
  const wins = new Map(rows.map(({ teamId, won }) => [teamId, 2 * won]));
  const minimum = (values: ReadonlyMap<string, number>) =>
    pool.length ? Math.min(...pool.map(({ teamId }) => values.get(teamId) ?? 0)) : 0;
  const totals = (values: ReadonlyMap<string, number>) => {
    const floor = minimum(values);
    return new Map([...opponents].map(([teamId, ids]) => [teamId, sumSwissFieldMin(
      ids.map((id) => id === BYE_TEAM_ID ? null : values.get(id) ?? 0),
      floor,
    )]));
  };
  const ow = totals(wins);
  const oow = totals(ow);
  return new Map(rows.map(({ teamId }) => [teamId, {
    ow: ow.get(teamId) ?? 0,
    oow: oow.get(teamId) ?? 0,
  }]));
}
