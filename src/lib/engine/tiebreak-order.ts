import { parseSwissRule, type SwissCriterionCode } from './swiss-ranking';
import type { TieResolutionMethod } from './tiebreak';

export const RR_ORDER_CODES = ['rpt', 'rpr', 'rpd', 'rpf', 'pr', 'pd', 'pf'] as const;
export const RELATED_ORDER_CODES = ['rpt', 'rpr', 'rpd', 'rpf'] as const;
export const SWISS_ORDER_CODES = ['ow', 'oow', 'pd', 'pr', 'pf'] as const;
export type RROrderCode = (typeof RR_ORDER_CODES)[number];
export type RelatedOrderCode = (typeof RELATED_ORDER_CODES)[number];
export type SwissOrderCode = (typeof SWISS_ORDER_CODES)[number];

export const TIEBREAK_PRESETS = {
  'rel-ratio': { kind: 'rr-v1', name: '相關隊伍比序（商率優先）', criteria: ['rpt', 'rpr', 'rpd', 'rpf'] },
  'rel-diff': { kind: 'rr-v1', name: '相關隊伍比序（分差優先）', criteria: ['rpt', 'rpd', 'rpf'] },
  ratio: { kind: 'rr-v1', name: '總商率制', criteria: ['pr'] },
  diff: { kind: 'rr-v1', name: '全組分差', criteria: ['pd', 'pf'] },
  wc: { kind: 'swiss-v3', name: '世錦賽比序（瑞士）', criteria: ['ow', 'oow', 'pd'] },
} as const;

export type TiebreakPresetId = keyof typeof TIEBREAK_PRESETS;
export type RROrderRuleString = `rr-v1:${string}`;
export type SwissOrderRuleString = `swiss-v3:${string}`;
export type TiebreakOrderRuleString = RROrderRuleString | SwissOrderRuleString;

export type TiebreakOrderRule =
  | { kind: 'rr-v1'; criteria: readonly RROrderCode[]; end: TieResolutionMethod; from?: Exclude<TiebreakPresetId, 'wc'> }
  | { kind: 'swiss-v3'; criteria: readonly SwissOrderCode[]; end: TieResolutionMethod; from?: 'wc' };

export const NEW_RR_ORDER_RULE = 'rr-v1:rpt.rpr.rpd.rpf;end=playoff' satisfies RROrderRuleString;
export const NEW_SWISS_ORDER_RULE = 'swiss-v3:ow.oow.pd;end=playoff' satisfies SwissOrderRuleString;

const ORDER_PATTERN = /^(rr-v1|swiss-v3):([a-z]+(?:\.[a-z]+)*)?;end=(playoff|lot)(?:;from=(rel-ratio|rel-diff|ratio|diff|wc))?$/;

export function parseTiebreakOrder(value: unknown): TiebreakOrderRule | null {
  if (typeof value !== 'string') return null;
  const match = ORDER_PATTERN.exec(value);
  if (!match || match[0] !== value) return null;
  const [, kind, list, end, from] = match;
  const criteria = list ? list.split('.') : [];
  const allowed: readonly string[] = kind === 'rr-v1' ? RR_ORDER_CODES : SWISS_ORDER_CODES;
  if (new Set(criteria).size !== criteria.length || !criteria.every((code) => allowed.includes(code))) return null;
  if (from && TIEBREAK_PRESETS[from as TiebreakPresetId].kind !== kind) return null;
  return { kind, criteria, end, ...(from ? { from } : {}) } as TiebreakOrderRule;
}

export function tiebreakPresetOf(rule: TiebreakOrderRule): TiebreakPresetId | undefined {
  return (Object.keys(TIEBREAK_PRESETS) as TiebreakPresetId[]).find((id) => {
    const preset = TIEBREAK_PRESETS[id];
    return preset.kind === rule.kind && preset.criteria.length === rule.criteria.length &&
      preset.criteria.every((code, index) => code === rule.criteria[index]);
  });
}

export function formatTiebreakOrder(rule: TiebreakOrderRule): TiebreakOrderRuleString {
  const from = rule.from && !tiebreakPresetOf(rule) ? `;from=${rule.from}` : '';
  return `${rule.kind}:${rule.criteria.join('.')};end=${rule.end}${from}`;
}

export function isRelatedOrderCode(code: RROrderCode): code is RelatedOrderCode {
  return (RELATED_ORDER_CODES as readonly RROrderCode[]).includes(code);
}

export function tiebreakTraits(rule: unknown) {
  const order = parseTiebreakOrder(rule);
  const rr = order?.kind === 'rr-v1' ? order : null;
  const swissCriteria: readonly SwissCriterionCode[] | null =
    order?.kind === 'swiss-v3' ? order.criteria : parseSwissRule(rule)?.criteria ?? null;
  const ratioColumn = rr !== null ||
    rule === 'h2h-ratio-v1' || rule === 'h2h-diff-v1' || rule === 'ratio-v1';
  return {
    ratioColumn,
    ratioHeaderPlain: rr
      ? rr.criteria.includes('pr') && !rr.criteria.some(isRelatedOrderCode)
      : rule === 'ratio-v1',
    crossGroupRatio: rr
      ? rr.criteria.includes('rpr') || rr.criteria.includes('pr')
      : rule === 'h2h-ratio-v1' || rule === 'ratio-v1',
    crossGroupAvgPointsNote: rr !== null || rule === 'ratio-v1',
    swissCriteria,
    end: order?.end ?? null,
    isLegacy: order === null,
  };
}

export function standardSwissByeScore(pointsToWin: number) {
  return { for: pointsToWin, against: Math.floor(pointsToWin / 2) + 1 };
}

export function readSwissByeScores(
  pointsToWin: number,
  { byeWinScore, byeLoseScore }: { byeWinScore?: unknown; byeLoseScore?: unknown },
) {
  const win = typeof byeWinScore === 'number' && Number.isSafeInteger(byeWinScore) &&
    byeWinScore >= 1 && byeWinScore <= pointsToWin ? byeWinScore : undefined;
  const lose = typeof byeLoseScore === 'number' && Number.isSafeInteger(byeLoseScore) &&
    byeLoseScore >= 0 && byeLoseScore < (win ?? pointsToWin) ? byeLoseScore : undefined;
  return {
    ...(win === undefined ? {} : { byeWinScore: win }),
    ...(lose === undefined ? {} : { byeLoseScore: lose }),
  };
}

export function defaultSwissByeLoseScore(pointsToWin: number, win = pointsToWin): number {
  return Math.min(standardSwissByeScore(pointsToWin).against, win - 1);
}

export function configuredSwissByeScore(
  pointsToWin: number,
  scores: { byeWinScore?: number; byeLoseScore?: number } = {},
) {
  const { byeWinScore: win = pointsToWin, byeLoseScore: lose = defaultSwissByeLoseScore(pointsToWin, win) } =
    readSwissByeScores(pointsToWin, scores);
  return { for: win, against: lose };
}

export function swissByeScore(rule: unknown, pointsToWin: number, scores?: Parameters<typeof configuredSwissByeScore>[1]) {
  if (parseTiebreakOrder(rule)?.kind === 'swiss-v3') return configuredSwissByeScore(pointsToWin, scores);
  return parseSwissRule(rule)?.version === 2 ? standardSwissByeScore(pointsToWin) : null;
}
