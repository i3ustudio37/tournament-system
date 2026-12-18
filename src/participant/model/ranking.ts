import { RELATED_RANKING_TERMS, WHOLE_TABLE_RATIO_TERM } from './tiebreakTerms';

/** 公開契約的比序步驟；與網站 ranking-text 的文字保持一致。 */
export const WHOLE_TABLE_RATIO_STEP = '全組得失分商率（得分÷失分）';

export function hasWholeTableRatio(tiebreakers: readonly string[] | null | undefined): boolean {
  if (!tiebreakers) return false;
  const wholeTable = [WHOLE_TABLE_RATIO_STEP, WHOLE_TABLE_RATIO_TERM.full].some(word => tiebreakers.includes(word));
  return wholeTable && !tiebreakers.some(word =>
    RELATED_RANKING_TERMS.some(({ full }) => word === full)
    || word.startsWith('相關隊伍得失分') || word.startsWith('對戰關係（'));
}
