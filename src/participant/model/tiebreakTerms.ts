// 公開契約的比序用字與網站 ranking-text.ts 的定稿名詞同步。
type Term = { full: string; short: string; detail: string };

const points = { full: '積分', short: '積分', detail: '每場依勝、和、敗得到的分數加總。' };
const wins = { full: '勝場', short: '勝場', detail: '贏的場數。' };
const playoff = { full: '加賽', short: '加賽', detail: '全部比完仍同分，依加賽結果排；沒有結果就並列。' };
const lot = { full: '抽籤', short: '抽籤', detail: '全部比完仍同分，依抽籤結果排；沒有結果就並列。' };
const recordedTie = '比序都相同時，依大會的加賽或抽籤結果；沒有結果就並列。';
export const RELATED_TEAMS = { name: '相關隊伍', detail: '積分相同的隊伍。' };
export const SWISS_V3_BYE = {
  name: '輪空',
  detail: '這一輪沒有對手，記一勝。自己輪空那輪，BHN 加全場最低勝場、fBHN 加全場最低 BHN；對手的輪空勝照算 1 勝。',
};

export const RELATED_RANKING_TERMS = [
  { full: '相關隊伍積分', short: '相關積分', detail: '只算相關隊伍彼此之間的比賽，得到的積分。' },
  { full: '相關隊伍商率', short: '相關商率', detail: '只算相關隊伍彼此之間的比賽，得分除以失分。' },
  { full: '相關隊伍分差', short: '相關分差', detail: '只算相關隊伍彼此之間的比賽，得分減失分。' },
  { full: '相關隊伍得分', short: '相關得分', detail: '只算相關隊伍彼此之間的比賽，總得分。' },
] as const;

export const WHOLE_TABLE_RATIO_TERM = { full: '全組商率', short: '商率', detail: '全組所有比賽，得分除以失分。' };
const roundRobinTerms = [
  points, ...RELATED_RANKING_TERMS, WHOLE_TABLE_RATIO_TERM,
  { full: '全組分差', short: '分差', detail: '全組所有比賽，得分減失分。' },
  { full: '全組得分', short: '得分', detail: '全組所有比賽，總得分。' },
  playoff, lot,
];

export const SWISS_V3_TERMS = {
  ow: { full: '對手勝場（BHN）', short: 'BHN', detail: '所有對手的勝場加總。' },
  oow: { full: '對手的對手勝場（fBHN）', short: 'fBHN', detail: '每個對手的「對手勝場」加總。' },
  pd: { full: '分差', short: '分差', detail: '所有比賽，得分減失分。' },
  pr: { full: '商率', short: '商率', detail: '所有比賽，得分除以失分。' },
  pf: { full: '得分', short: '得分', detail: '所有比賽，總得分。' },
} as const;
const swissTerms = [wins, ...Object.values(SWISS_V3_TERMS), playoff, lot];

export function isRankingResolution(word: string | undefined): boolean {
  return word === playoff.full || word === lot.full;
}

export function isSwissV3Order(words: readonly string[] | null | undefined): boolean {
  return words?.[0] === wins.full && isRankingResolution(words.at(-1));
}

export function orderTerms(words: readonly string[], swiss: boolean, note?: string | null): Term[] | undefined {
  if (swiss ? !isSwissV3Order(words) : words[0] !== points.full) return undefined;
  const terms = swiss ? swissTerms : roundRobinTerms;
  return words.map(full => {
    // Q3 改名的舊規則也以「加賽」結尾，但契約摘要仍寫明可抽籤。
    if (full === playoff.full && note?.includes(recordedTie)) return { ...playoff, detail: recordedTie };
    return terms.find(term => term.full === full) ?? { full, short: full, detail: '' };
  });
}
