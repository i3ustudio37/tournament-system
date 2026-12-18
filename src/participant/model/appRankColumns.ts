import { rankColumns, rankTableLayout, swissRankColumns } from './rankColumns';
import { WHOLE_TABLE_RATIO_STEP } from './ranking';
import { isRankingResolution, orderTerms, RELATED_RANKING_TERMS, RELATED_TEAMS, SWISS_V3_BYE, WHOLE_TABLE_RATIO_TERM } from './tiebreakTerms';
import { SWISS_RANK_LABELS, type StandingsRow, type SwissRankCriterion } from './view';

const swissDisplay = {
  ow: { short: 'BHN', detail: '加總所有對手的勝場' },
  owc1: { short: 'BHN-1', detail: '去掉勝場數最低的對手後，再加總其餘對手的勝場' },
  owm: { short: 'MBHN', detail: '去掉勝場數最高和最低的對手後，再加總其餘對手的勝場' },
  oow: { short: 'fBHN', detail: '加總每個對手的 BHN' },
  bow: { short: 'SB', detail: '只加總被你打敗的對手的勝場' },
  prog: { short: '累進', detail: '逐輪加總每輪結束時的累計勝場' },
  pd: { short: '分差', detail: '得分減失分' },
  pr: { short: '商率', detail: '得分除以失分' },
  pf: { short: '得分', detail: '所有比賽得分加總' },
  h2h: { short: '兩隊對戰', detail: '仍同分且只剩兩隊時，比較兩隊的交手成績' },
} satisfies Record<SwissRankCriterion, { short: string; detail: string }>;

const columnDetails: Record<string, string> = {
  積分: '勝、和、敗依大會規定的分數加總',
  勝: '贏的場數', 和: '打平的場數', 敗: '輸的場數', 賽: '已賽場數',
  分差: '全組得分減失分', 得分: '全組所有比賽得分加總',
  失分: '所有比賽失分加總', 商率: '全組得分除以失分',
  對戰: '同分隊伍之間比賽的成績',
  相關分差: '只算同分隊伍之間比賽的得分減失分',
  相關商率: '只算同分隊伍之間比賽的得分除以失分',
  相關得分: '只算同分隊伍之間比賽的得分',
  加賽: '以上都相同時，以加賽決定',
};
const expandedNames: Record<string, string> = { 勝: '勝場', 和: '和局', 敗: '敗場' };

function orderedColumns(rows: StandingsRow[], wide: boolean, criteria?: readonly SwissRankCriterion[]) {
  const columns = criteria ? swissRankColumns(rows, criteria, wide).columns : rankColumns(rows, wide);
  const numericCriteria = criteria?.filter(code => code !== 'h2h') ?? [];
  const labeled = columns.map((column, index) => {
    // 共用瑞士表先放勝、敗，再依比序放數字欄，最後補寬版得失分。
    const code = numericCriteria[index - 2];
    return code ? { ...column, label: swissDisplay[code].short } : column;
  });
  const featured = criteria ? ['勝', ...numericCriteria.slice(0, 3).map(code => swissDisplay[code].short)]
    : columns.some(column => column.label === '積分') ? ['勝', '和', '敗', '積分'] : ['勝', '敗'];
  const primary = featured.flatMap(label => labeled.filter(column => column.label === label));
  return { primary, all: [...primary, ...labeled.filter(column => !featured.includes(column.label))] };
}

export function appRankColumns(rows: StandingsRow[], wide: boolean, criteria?: readonly SwissRankCriterion[], card = false, fontScale = 1) {
  const { primary, all } = orderedColumns(rows, wide, criteria);
  const columns = card && !wide ? primary : all;
  let maxContent = 0;
  for (const column of columns) {
    if (column.label === '商率') continue;
    // 12pt 表頭估中文每字 12pt、英數及符號每字 12 × 0.6pt。
    const header = [...column.label].reduce((width, char) => width + (/\p{Script=Han}/u.test(char) ? 12 : 12 * 0.6), 0);
    maxContent = Math.max(maxContent, header);
    for (const row of rows) {
      // 14pt 等寬數字：實際顯示字串長度 × 14 × 0.6pt，含正負號和小數點。
      maxContent = Math.max(maxContent, column.value(row).length * (14 * 0.6));
    }
  }
  const width = Math.max(30, maxContent * fontScale + 6);
  return columns.map(column => ({ ...column, width: column.label === '商率' ? column.width * fontScale : width }));
}

export function appRankTableLayout(available: number, columns: ReturnType<typeof appRankColumns>, card: boolean) {
  const layout = rankTableLayout(available, columns, 128);
  return card ? { ...layout, names: Math.max(0, available - layout.numbers), scroll: false } : layout;
}

const roundRobinLabels = new Map([
  ['兩隊對戰成績', '對戰'],
  ['相關隊伍得失分差', '相關分差'],
  ['相關隊伍得失分商率（得分÷失分）', '相關商率'],
  ['相關隊伍得分', '相關得分'],
  ['全組得失分商率（得分÷失分）', '商率'],
  ['小分差（得分減失分）', '分差'],
  ['得分', '得分'],
  ['加賽', '加賽'],
]);

export function appRankSummary(
  rows: StandingsRow[], words: readonly string[], wide: boolean,
  criteria?: readonly SwissRankCriterion[], noteOrOptions?: string | null | { fullNames?: boolean },
) {
  const note = typeof noteOrOptions === 'string' ? noteOrOptions : undefined;
  const fullNames = typeof noteOrOptions === 'object' && noteOrOptions?.fullNames;
  const { all, primary } = orderedColumns(rows, wide, criteria);
  const pointsMode = all.some(column => column.label === '積分');
  const roundRobinSteps = words.map(full => {
    const short = full === '勝場數' || full === '積分（勝場數）' || full === '積分（勝 3、和 1、負 0）'
      ? pointsMode ? '積分' : '勝場'
      : full.startsWith('對戰關係（') && full.endsWith('）') ? '對戰' : roundRobinLabels.get(full) ?? full;
    return { short, full };
  });
  const swissSteps = criteria?.map(code => ({
    short: swissDisplay[code].short,
    full: code === 'pd' && !fullNames ? '分差' : SWISS_RANK_LABELS[code],
  }));
  const terms = orderTerms(words, criteria !== undefined, note)?.map(term =>
    fullNames && term.full === WHOLE_TABLE_RATIO_TERM.full
      ? { ...term, full: WHOLE_TABLE_RATIO_STEP, detail: columnDetails.商率 }
      : term,
  );
  const steps = terms ?? (swissSteps ? [{ short: '勝場', full: '勝場' }, ...swissSteps] : roundRobinSteps);
  const termByShort = new Map(terms?.map(term => [term.short === '勝場' ? '勝' : term.short, term]));
  const swissDetails = new Map(criteria?.map(code => [swissDisplay[code].short, {
    label: SWISS_RANK_LABELS[code],
    detail: swissDisplay[code].detail,
  }]));
  const keys = new Set([...all.map(column => column.label), ...steps.map(step => step.short === '勝場' ? '勝' : step.short)]);
  const explanations = [...keys].map(short => {
    const term = termByShort.get(short);
    if (term) {
      const name = short === '勝' ? '勝｜勝場' : short === term.full ? short : `${short}｜${term.full}`;
      return { name, detail: term.detail || undefined };
    }
    const swiss = swissDetails.get(short);
    const stepName = fullNames ? steps.find(step => step.short === short)?.full : undefined;
    const full = Object.hasOwn(expandedNames, short) ? expandedNames[short] : swiss?.label ?? stepName;
    const columnDetail = Object.hasOwn(columnDetails, short) ? columnDetails[short] : undefined;
    const detail = criteria && short === '得分' ? swissDisplay.pf.detail : swiss?.detail ?? columnDetail;
    const abbreviated = full && full !== short && (fullNames || short !== '分差');
    return { name: abbreviated ? `${short}｜${full}` : short, detail };
  });
  if (terms && criteria) explanations.push(SWISS_V3_BYE);
  if (terms && RELATED_RANKING_TERMS.some(({ full }) => words.includes(full))) explanations.push(RELATED_TEAMS);
  return {
    order: steps.filter(step => !isRankingResolution(step.full)).map(step => step.short),
    fullOrder: steps.map(step => step.full),
    explanations,
    hasMoreColumns: !wide && primary.length < all.length,
  };
}
