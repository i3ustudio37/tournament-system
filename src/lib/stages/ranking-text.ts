/**
 * Ranking rules in words (#19) — one source for the format summary, the
 * public standings and the stage settings form.
 *
 * Pure. The `diff-v1` wording is the text every page showed before rules
 * existed, kept byte for byte so an existing tournament reads the same.
 */

import {
  LEGACY_CROSS_GROUP_RULE,
  LEGACY_FINAL_RANKING_RULE,
  normalizeTiebreakRule,
  parseSwissRule,
  parseTiebreakOrder,
  isRelatedOrderCode,
  standardSwissByeScore,
  configuredSwissByeScore,
  TIEBREAK_PRESETS,
  usesOpponents,
  type CrossGroupRule,
  type FinalRankingRule,
  type StageConfig,
  type SwissCriterionCode,
  type SwissOpponentBye,
  type SwissRule,
  type SwissSelfBye,
  type SwissTemplateId,
  type TiebreakCriterion,
  type TiebreakOrderRule,
  type TiebreakPresetId,
  type TiebreakRule,
} from '@/lib/engine';

/**
 * The rule a stage ranks by: its key when the format allows it (round-robin,
 * and Swiss since #67), or the legacy rule.
 */
export function tiebreakRuleOf(config: Pick<StageConfig, 'format' | 'tiebreakRule'>): TiebreakRule {
  return normalizeTiebreakRule(config.format, config.tiebreakRule);
}

export function crossGroupRuleOf(config: Pick<StageConfig, 'crossGroupRule'>): CrossGroupRule {
  return config.crossGroupRule ?? LEGACY_CROSS_GROUP_RULE;
}

export function finalRankingRuleOf(config: Pick<StageConfig, 'finalRankingRule'>): FinalRankingRule {
  return config.finalRankingRule ?? LEGACY_FINAL_RANKING_RULE;
}

const LEGACY_WORDS: readonly string[] = [
  '勝場數',
  '小分差（得分減失分）',
  '得分',
  '兩隊對戰成績',
];

export const WHOLE_TABLE_RATIO_STEP = '全組得失分商率（得分÷失分）';

export { TIEBREAK_PRESETS };

const LEGACY_RENAMED_PRESETS: Readonly<Partial<Record<TiebreakRule, TiebreakPresetId>>> = {
  'h2h-ratio-v1': 'rel-ratio',
  'h2h-diff-v1': 'rel-diff',
  'ratio-v1': 'ratio',
};

export function renamedTiebreakPresetLabel(rule: TiebreakRule): string | undefined {
  const preset = LEGACY_RENAMED_PRESETS[rule];
  return preset === undefined ? undefined : TIEBREAK_PRESETS[preset].name;
}

const FIELD_MIN_BYE = '自己輪空那輪，BHN 加全場最低勝場、fBHN 加全場最低 BHN；對手的輪空勝照算 1 勝。';

export const TIEBREAK_ORDER_TERMS = {
  points: { full: '積分', short: '積分', description: '每場依勝、和、敗得到的分數加總。' },
  related: { full: '相關隊伍', description: '積分相同的隊伍。' },
  rpt: { full: '相關隊伍積分', short: '相關積分', description: '只算相關隊伍彼此之間的比賽，得到的積分。' },
  rpr: { full: '相關隊伍商率', short: '相關商率', description: '只算相關隊伍彼此之間的比賽，得分除以失分。' },
  rpd: { full: '相關隊伍分差', short: '相關分差', description: '只算相關隊伍彼此之間的比賽，得分減失分。' },
  rpf: { full: '相關隊伍得分', short: '相關得分', description: '只算相關隊伍彼此之間的比賽，總得分。' },
  pr: { full: '全組商率', short: '商率', description: '全組所有比賽，得分除以失分。' },
  pd: { full: '全組分差', short: '分差', description: '全組所有比賽，得分減失分。' },
  pf: { full: '全組得分', short: '得分', description: '全組所有比賽，總得分。' },
  wins: { full: '勝場', short: '勝場', description: '贏的場數。' },
  swiss: {
    ow: { full: '對手勝場（BHN）', short: 'BHN', description: '所有對手的勝場加總。' },
    oow: { full: '對手的對手勝場（fBHN）', short: 'fBHN', description: '每個對手的「對手勝場」加總。' },
    pd: { full: '分差', short: '分差', description: '所有比賽，得分減失分。' },
    pr: { full: '商率', short: '商率', description: '所有比賽，得分除以失分。' },
    pf: { full: '得分', short: '得分', description: '所有比賽，總得分。' },
  },
  bye: { full: '輪空', description: `這一輪沒有對手，記一勝。${FIELD_MIN_BYE}` },
  playoff: { full: '加賽', short: '加賽', description: '全部比完仍同分，依加賽結果排；沒有結果就並列。' },
  lot: { full: '抽籤', short: '抽籤', description: '全部比完仍同分，依抽籤結果排；沒有結果就並列。' },
} as const;

function orderForWords(rule: TiebreakRule, format?: StageConfig['format']): TiebreakOrderRule | null {
  const order = parseTiebreakOrder(rule);
  if (order) return order;
  const id = LEGACY_RENAMED_PRESETS[rule];
  if (format === 'swiss' || id === undefined) return null;
  return { ...TIEBREAK_PRESETS[id], end: 'playoff' };
}

function orderTerms(rule: TiebreakOrderRule) {
  return rule.kind === 'rr-v1'
    ? rule.criteria.map((code) => TIEBREAK_ORDER_TERMS[code])
    : rule.criteria.map((code) => TIEBREAK_ORDER_TERMS.swiss[code]);
}

function orderLegend(rule: TiebreakOrderRule): string {
  return orderTerms(rule).filter(({ short, full }) => short !== full)
    .map(({ short, description }) => `${short}：${description}`).join('');
}

export function swissCriterionLabel(rule: TiebreakRule, code: SwissCriterionCode): string {
  const order = parseTiebreakOrder(rule);
  if (order?.kind === 'swiss-v3' && code in TIEBREAK_ORDER_TERMS.swiss) {
    return TIEBREAK_ORDER_TERMS.swiss[code as keyof typeof TIEBREAK_ORDER_TERMS.swiss].full;
  }
  return SWISS_CRITERION_LABELS[code];
}

// ---------------------------------------------------------------------------
// Swiss ranking (#67)
// ---------------------------------------------------------------------------

/** Column and 比序 label of each Swiss criterion. */
export const SWISS_CRITERION_LABELS: Readonly<Record<SwissCriterionCode, string>> = {
  ow: '對手勝場',
  owc1: '對手勝場（去最低）',
  owm: '對手勝場（中間）',
  oow: '對手的對手勝場',
  bow: '打敗對手的勝場',
  prog: '累進分',
  pd: '得失分差',
  pr: '商率',
  pf: '得分',
  h2h: '兩隊對戰',
};

/** One plain sentence per criterion (plan §2.1 白話). */
export const SWISS_CRITERION_HINTS: Readonly<Record<SwissCriterionCode, string>> = {
  ow: '所有對手的勝場加總',
  owc1: '去掉最弱那一輪再加總',
  owm: '去掉最高與最低再加總',
  oow: '每個對手的「對手勝場」加總',
  bow: '只加總被你打敗的對手的勝場',
  prog: '每輪結束時的勝場逐輪加總',
  pd: '得分減失分',
  pr: '得分÷失分',
  pf: '總得分',
  h2h: '仍同分且剛好兩隊、打過，看誰贏；只能放最後',
};

const SWISS_STEP_WORDS: Readonly<Record<SwissCriterionCode, string>> = {
  ow: '對手勝場（所有對手的勝場加總）',
  owc1: '對手勝場去最低（去掉最弱那一輪再加總）',
  owm: '對手勝場中間值（去掉最高與最低再加總）',
  oow: '對手的對手勝場（每個對手的對手勝場加總）',
  bow: '打敗對手的勝場（只加總被你打敗的對手的勝場）',
  prog: '累進分（每輪結束時的勝場逐輪加總）',
  pd: '得失分差（得分減失分）',
  pr: '得失分商率（得分÷失分）',
  pf: '得分',
  h2h: '兩隊對戰成績',
};

export const SWISS_SELF_BYE_LABELS: Readonly<Record<SwissSelfBye, string>> = {
  zero: '算 0',
  virtual: '當作對上和自己同勝場的對手（參考西洋棋）',
};

export const SWISS_OPP_BYE_LABELS: Readonly<Record<SwissOpponentBye, string>> = {
  full: '算 1（照排名表）',
  half: '算半個（參考西洋棋）',
  none: '不算',
};

const SELF_BYE_WORDS: Readonly<Record<SwissSelfBye, string>> = {
  zero: '自己輪空那輪算 0',
  virtual: '自己輪空那輪當作對上和自己同勝場的對手',
};

const OPP_BYE_WORDS: Readonly<Record<SwissOpponentBye, string>> = {
  full: '對手的輪空勝算 1',
  half: '對手的輪空勝算半個',
  none: '對手的輪空勝不算',
};

/** The bye options in one clause, e.g. 「自己輪空那輪算 0，對手的輪空勝算 1」. */
export function swissByeWords(rule: Pick<SwissRule, 'self' | 'opp'>): string {
  return `${SELF_BYE_WORDS[rule.self]}，${OPP_BYE_WORDS[rule.opp]}`;
}

function swissSteps(rule: SwissRule): string[] {
  let byesSaid = false;
  const steps = rule.criteria.map((code) => {
    const words = SWISS_STEP_WORDS[code];
    if (byesSaid || !usesOpponents({ criteria: [code] })) return words;
    byesSaid = true;
    // The bye options belong to the first opponent criterion's explanation.
    return `${words.slice(0, -1)}；${swissByeWords(rule)}）`;
  });
  return ['勝場數', ...steps];
}

export interface SwissTemplateOption {
  id: SwissTemplateId;
  label: string;
  /** The plan §2.4 example, in one sentence. */
  example: string;
}

/** Plan §2.3, with the §2.4 example (B and C both on 2 wins, never met). */
export const SWISS_TEMPLATE_OPTIONS: readonly SwissTemplateOption[] = [
  {
    id: 'opponent-wins',
    label: '對手勝場制',
    example: '勝場 → 對手勝場 → 分差 → 得分 → 兩隊對戰。例：B、C 都 2 勝，B 碰到的對手共 5 勝、C 共 4 勝 → B 在前。',
  },
  {
    id: 'diff',
    label: '分差制（舊規則）',
    example: '勝場 → 分差 → 得分 → 兩隊對戰。例：B、C 都 2 勝，C 分差 +19、B +1 → C 在前。',
  },
  {
    id: 'chess',
    label: '西洋棋式',
    example:
      '勝場 → 對手勝場（去最低）→ 對手勝場 → 打敗對手的勝場 → 兩隊對戰。例：B、C 去最低後同為 4，再比對手勝場 5 > 4 → B 在前。',
  },
  {
    id: 'two-level',
    label: '雙層對手勝場（建議）',
    example: '勝場 → 對手勝場 → 對手的對手勝場 → 分差。例：B 對手勝場 5 > C 的 4 → B 在前。',
  },
];

/** The tiebreakers in the order the engine applies them. */
function baseTiebreakWords(rule: TiebreakRule, format?: StageConfig['format']): string[] {
  const swiss = parseSwissRule(rule);
  if (swiss) return swissSteps(swiss);
  if (format === 'swiss') return ['勝場數', SWISS_STEP_WORDS.pd, SWISS_STEP_WORDS.pf, SWISS_STEP_WORDS.h2h];
  return [...LEGACY_WORDS];
}

/** 公開契約的積分表與主辦端共用，未開平手的文字保持原樣。 */
export function tiebreakWords(rule: TiebreakRule, allowDraws = false, format?: StageConfig['format']): string[] {
  const order = orderForWords(rule, format);
  if (order) return [
    TIEBREAK_ORDER_TERMS[order.kind === 'rr-v1' ? 'points' : 'wins'].full,
    ...orderTerms(order).map(({ full }) => full),
    TIEBREAK_ORDER_TERMS[order.end].full,
  ];
  const words = baseTiebreakWords(rule, format);
  return allowDraws
    ? ['積分（勝 3、和 1、負 0）', ...words.slice(1).map((word) => word.replace('相關隊伍間勝場', '相關隊伍間積分'))]
    : words;
}

const SWISS_SHORT: Readonly<Record<SwissCriterionCode, string>> = {
  ow: 'BHN', owc1: 'BHN-1', owm: 'MBHN', oow: 'fBHN', bow: 'SB', prog: '累進',
  pd: '分差', pr: '商率', pf: '得分', h2h: '兩隊對戰',
};

const FIXED_SHORT = new Map([
  ['小分差（得分減失分）', '分差'],
  ['得失分差（得分減失分）', '分差'],
  ['兩隊對戰成績', '兩隊對戰'],
]);

/** Steps after the primary ranking criterion, for summaries and print. */
export function shortTiebreakSteps(rule: TiebreakRule, allowDraws = false, format?: StageConfig['format']) {
  const order = orderForWords(rule, format);
  if (order) return [...orderTerms(order), TIEBREAK_ORDER_TERMS[order.end]].map(({ short, full }) => ({ short, full }));
  const swiss = parseSwissRule(rule);
  return swiss
    ? swiss.criteria.map((code) => ({ short: SWISS_SHORT[code], full: SWISS_CRITERION_HINTS[code] }))
    : tiebreakWords(rule, allowDraws, format).slice(1).map((full) => ({
      short: FIXED_SHORT.get(full) ?? full,
      full,
    }));
}

export function shortTiebreakPrimary(rule: TiebreakRule, allowDraws = false): '積分' | '勝場' {
  const order = orderForWords(rule);
  return order?.kind === 'rr-v1' || (order?.kind !== 'swiss-v3' && allowDraws) ? '積分' : '勝場';
}

export function shortTiebreakWords(rule: TiebreakRule, allowDraws = false): string[] {
  return [shortTiebreakPrimary(rule, allowDraws), ...shortTiebreakSteps(rule, allowDraws).map(({ short }) => short)];
}

const LEGACY_NOTE =
  '四項全部比完仍然相同的隊伍並列同一個名次，不再另外抽籤。輪空算一勝，但不計得失分。';

const RECORDED_TIE =
  '比序全部用完仍然相同時，依主辦方記錄的加賽或抽籤結果排序；沒有紀錄的並列同一個名次。';

const SUMMARY_TIE_RESULT = '依大會的加賽或抽籤結果；沒有結果就並列。';
const SUMMARY_RECORDED_TIE = `比序都相同時，${SUMMARY_TIE_RESULT}`;

type SummaryTiebreakOptions = Partial<Pick<StageConfig, 'allowDraws' | 'pointsToWin' | 'byeWinScore' | 'byeLoseScore'>>;

const RR_BYE = '輪空算一勝，但不計得失分。';
const RELATED_POINTS_NOTE = '積分相同時，比的是相關隊伍之間的成績。';

function orderNote(
  rule: TiebreakOrderRule,
  summary?: SummaryTiebreakOptions,
): string {
  const end = TIEBREAK_ORDER_TERMS[rule.end].description;
  const legend = summary ? orderLegend(rule) : '';
  if (rule.kind === 'rr-v1') {
    if (summary) return `${summary.allowDraws ? '積分：勝 3、和 1、負 0。' : ''}${legend}${end}`;
    return `${end}${RR_BYE}`;
  }
  const provisional = rule.criteria.some((code) => code === 'ow' || code === 'oow')
    ? '只算打完的比賽，全部輪次打完前是暫定。' : '';
  const byeScore = summary?.pointsToWin === undefined ? null : configuredSwissByeScore(summary.pointsToWin, summary);
  const bye = byeScore === null
    ? '輪空算一勝，輪空比分計入得失分（比分見賽制說明）。'
    : `輪空算一勝，記 ${byeScore.for}:${byeScore.against}。`;
  return `${legend}${provisional}${end}${bye}${FIELD_MIN_BYE}`;
}

/**
 * What happens past the last tiebreaker. `diff-v1` keeps the old sentence
 * unless the organizer has recorded a play-off for that stage.
 */
export function tiebreakNote(rule: TiebreakRule, hasResolutions = false, summary?: SummaryTiebreakOptions): string {
  const order = parseTiebreakOrder(rule);
  if (order) return orderNote(order, order.kind === 'swiss-v3' && summary?.pointsToWin === undefined ? undefined : summary);
  const swiss = parseSwissRule(rule);
  if (swiss) return summary?.pointsToWin === undefined ? swissNote(swiss) : swissSummaryNote(swiss, summary.pointsToWin);
  const note = roundRobinNote(rule, hasResolutions, summary !== undefined);
  if (!summary) return note;

  const renamed = orderForWords(rule);
  const legend = renamed ? orderLegend(renamed) : shortTiebreakSteps(rule, summary.allowDraws)
    .filter(({ short, full }) => short !== full)
    .map(({ short, full }) => `${short}：${short === '分差' ? SWISS_CRITERION_HINTS.pd : full}。`)
    .join('');
  const points = summary.allowDraws ? '積分：勝 3、和 1、負 0。' : '';
  return `${points}${legend}${note}`;
}

function roundRobinNote(rule: TiebreakRule, hasResolutions: boolean, forSummary: boolean): string {
  const recordedTie = forSummary ? SUMMARY_RECORDED_TIE : RECORDED_TIE;
  if (rule === 'ratio-v1') return recordedTie;
  if (rule !== 'h2h-ratio-v1' && rule !== 'h2h-diff-v1') {
    if (!hasResolutions) return LEGACY_NOTE;
    const result = forSummary ? SUMMARY_TIE_RESULT : '依主辦方記錄的加賽或抽籤結果排序；沒有紀錄的並列同一個名次。';
    return `四項全部比完仍然相同的隊伍，${result}輪空算一勝，但不計得失分。`;
  }
  return `${recordedTie}${RR_BYE}`;
}

function swissSummaryNote(rule: SwissRule, pointsToWin: number): string {
  const hints = { ...SWISS_CRITERION_HINTS, ow: '對手的勝場加總', oow: '每個對手的 BHN 加總' };
  const legend = rule.criteria.map((code) => `${SWISS_SHORT[code]}：${hints[code]}。`).join('');
  const provisional = usesOpponents(rule) || rule.criteria.includes('prog')
    ? '只算打完的比賽，全部輪次打完前是暫定。'
    : '';
  const bye = rule.version === 2
    ? `輪空算一勝，記 ${pointsToWin}:${standardSwissByeScore(pointsToWin).against}。`
    : '輪空算一勝，但不計得失分。';
  return `${legend}${provisional}${SUMMARY_RECORDED_TIE}${bye}`;
}

function swissNote(rule: SwissRule): string {
  const provisional =
    usesOpponents(rule) || rule.criteria.includes('prog')
      ? '對手勝場與累進分只算已完成的比賽，全部輪次打完前為暫定。'
      : '';
  const bye = rule.version === 2
    ? '輪空算一勝，標準比分計入得失分。13 分制記 13：7，其他分制以目標分數為得分，失分為目標分數的一半取整後加一。'
    : '輪空算一勝，但不計得失分。';
  return `${provisional}${RECORDED_TIE}${bye}`;
}

/** The one-line explanation above a public standings table. */
export function standingsIntro(rule: TiebreakRule, allowDraws = false): string {
  const order = parseTiebreakOrder(rule);
  if (order) {
    const related = order.kind === 'rr-v1' && order.criteria.some(isRelatedOrderCode) ? RELATED_POINTS_NOTE : '';
    return `積分榜排名依序比較：${tiebreakWords(rule, allowDraws).join(' → ')}。${related}${orderNote(order)}`;
  }
  if (rule === 'ratio-v1') return `積分榜排名依序比較：${tiebreakWords(rule, allowDraws).join(' → ')}。${RR_BYE}`;
  if (rule === 'h2h-ratio-v1' || rule === 'h2h-diff-v1') {
    return `積分榜排名依序比較：${tiebreakWords(rule, allowDraws).join(' → ')}。${RELATED_POINTS_NOTE}${allowDraws ? '' : RR_BYE}`;
  }
  if (allowDraws) return `積分榜排名依序比較：${tiebreakWords(rule, true).join(' → ')}。積分相同時，比的是同分隊伍之間的成績。`;
  const swiss = parseSwissRule(rule);
  if (swiss) return `積分榜排名依序比較：${swissSteps(swiss).join(' → ')}。${swissNote(swiss)}`;
  return (
    // The old JSX joined its two source lines with one space; kept as rendered.
    '積分榜排名依序比較：勝場數 → 小分差（得分減失分）→ 得分 → 兩隊對戰結果。 ' +
    '全部相同的隊伍並列同一個名次。輪空算一勝，但不計得失分。'
  );
}

/**
 * The step that put a team ahead of the next one, in words. `null` for the
 * steps a table already shows by itself (wins, points, or matches played).
 */
export function decidedByLabel(
  rule: TiebreakRule,
  criterion: TiebreakCriterion | null | undefined,
  format?: StageConfig['format'],
  tieResolution?: 'playoff' | 'lot' | null,
): string | null {
  const order = parseTiebreakOrder(rule);
  const rr = order?.kind === 'rr-v1';
  const relatedLegacy = rule === 'h2h-ratio-v1' || rule === 'h2h-diff-v1';
  // diff-v1 and Swiss rules compare the whole table, not just the tied teams.
  const swiss = format === 'swiss' || order?.kind === 'swiss-v3' || parseSwissRule(rule) !== null;
  const wholeTable = rule === 'diff-v1' || rule === 'ratio-v1' || swiss;
  switch (criterion) {
    case 'relatedPoints':
      return TIEBREAK_ORDER_TERMS.rpt.full;
    case 'relatedRatio':
      return TIEBREAK_ORDER_TERMS.rpr.full;
    case 'relatedDiff':
      return TIEBREAK_ORDER_TERMS.rpd.full;
    case 'relatedFor':
      return TIEBREAK_ORDER_TERMS.rpf.full;
    case 'headToHead':
      return relatedLegacy ? TIEBREAK_ORDER_TERMS.rpt.full : '對戰關係';
    case 'pointsRatio':
      if (rr || rule === 'ratio-v1') return TIEBREAK_ORDER_TERMS.pr.full;
      return wholeTable ? '商率' : '相關隊伍商率';
    case 'pointsDiff':
      return rr ? TIEBREAK_ORDER_TERMS.pd.full : swiss ? swissCriterionLabel(rule, 'pd') : wholeTable ? '小分差' : '相關隊伍分差';
    case 'pointsFor':
      return rr ? TIEBREAK_ORDER_TERMS.pf.full : wholeTable ? '得分' : '相關隊伍得分';
    case 'opponentWins':
      return swissCriterionLabel(rule, 'ow');
    case 'opponentWinsCut1':
      return SWISS_CRITERION_LABELS.owc1;
    case 'opponentWinsMedian':
      return SWISS_CRITERION_LABELS.owm;
    case 'opponentsOpponentWins':
      return swissCriterionLabel(rule, 'oow');
    case 'beatenOpponentWins':
      return SWISS_CRITERION_LABELS.bow;
    case 'progressive':
      return SWISS_CRITERION_LABELS.prog;
    case 'tieResolution':
      return tieResolution === 'lot' ? '抽籤' : '加賽';
    default:
      return null;
  }
}

/** #330: one line under a table whose tie outlasted every tiebreaker (open or settled by a 加賽紀錄). */
export const TIE_PLAYOFF_NOTICE = '比序相同，由大會加賽決定最終名次';
export const TIE_LOT_NOTICE = '比序相同，由大會抽籤決定最終名次';
export const TIE_PLAYOFF_OR_LOT_NOTICE = '比序相同，由大會加賽或抽籤決定最終名次';

/**
 * Which of the three lines goes under a table: every recorded tie settled the
 * same way and nothing still open says so; anything else says both.
 */
export function tieNoticeText(methods: readonly unknown[], hasUnresolved: boolean): string {
  if (hasUnresolved || methods.length === 0) return TIE_PLAYOFF_OR_LOT_NOTICE;
  if (methods.every((method) => method === 'lot')) return TIE_LOT_NOTICE;
  if (methods.every((method) => method === 'playoff')) return TIE_PLAYOFF_NOTICE;
  return TIE_PLAYOFF_OR_LOT_NOTICE;
}

/**
 * The 比序 cell for one standings row. Every team in a recorded tie resolution
 * shows it, including the last of the group, whose own `decidedBy` is whatever
 * separates it from the next team (or nothing) (#103 X4).
 */
export function standingDecidedByLabel(
  rule: TiebreakRule,
  standing: { decidedBy?: TiebreakCriterion | null; tieResolution?: 'playoff' | 'lot' | null },
): string | null {
  if (standing.tieResolution !== null && standing.tieResolution !== undefined) {
    return decidedByLabel(rule, 'tieResolution', undefined, standing.tieResolution);
  }
  return decidedByLabel(rule, standing.decidedBy);
}

// ---------------------------------------------------------------------------
// Settings form
// ---------------------------------------------------------------------------

export interface RuleOption<V extends string> {
  value: V;
  label: string;
  /** The plan §2 example, in one sentence. */
  example: string;
}

/** Plan §2: A, B, C all 2–1; among the three B has the best ratio and difference, A the best whole-table difference. */
export const TIEBREAK_RULE_OPTIONS: readonly RuleOption<TiebreakRule>[] = [
  {
    value: 'h2h-ratio-v1',
    label: '規程制（商率優先）',
    example:
      '積分 → 對戰關係 → 相關隊伍得失分商率 → 相關隊伍得失分差 → 相關隊伍得分 → 加賽。' +
      '例：A、B、C 都 2 勝 1 敗、彼此之間各 1 勝 1 敗時，比三隊之間的商率，B 最高排第一。',
  },
  {
    value: 'h2h-diff-v1',
    label: '規程制（分差優先）',
    example:
      '積分 → 對戰關係 → 相關隊伍得失分差 → 相關隊伍得分 → 加賽。' +
      '例：同上，比三隊之間的分差，B +7 最多排第一。',
  },
  {
    value: 'ratio-v1',
    label: '總商率制',
    example: '積分 → 全組得失分商率 → 加賽。例：同上，不看對戰關係，比全組商率，A 最高排第一。',
  },
  {
    value: 'diff-v1',
    label: '分差制（舊規則）',
    example:
      '勝場數 → 全組小分差 → 全組得分 → 只剩兩隊時看對戰。' +
      '例：同上，比全組分差，A +12 最多排第一。',
  },
];

export const CROSS_GROUP_RULE_OPTIONS: readonly RuleOption<CrossGroupRule>[] = [
  {
    value: 'stats-v1',
    label: '依成績比較',
    example:
      '不同組的同名次（例如取最好的第 3 名）：循環賽先比勝率，再依本階段比序比商率、每場平均分差與得分；' +
      '分組雙敗比商率。也決定同名次隊伍的種子順序。',
  },
  {
    value: 'manual',
    label: '主辦方選（舊規則）',
    example: '列出各組同名次的隊伍，由主辦方手動選擇誰晉級。',
  },
];

export const FINAL_RANKING_RULE_OPTIONS: readonly RuleOption<FinalRankingRule>[] = [
  {
    value: 'bands-v1',
    label: '分段並列',
    example:
      '每一隊都有總名次：名次範圍內依比賽決定，之外依在哪一輪、哪個階段被淘汰分段並列。' +
      '例：8 強輸的 4 隊並列第 5，小組第 3 並列第 9。',
  },
  {
    value: 'scope-only',
    label: '只公布名次範圍（舊規則）',
    example: '只公布淘汰賽名次範圍內的名次，其他隊伍不排總名次。',
  },
];
