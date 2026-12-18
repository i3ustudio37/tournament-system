// 凍結來源 fe371573 · apps/participant/src/model/ranking.ts。
/** 公開契約的比序步驟；與網站 ranking-text 的文字保持一致。 */
export const WHOLE_TABLE_RATIO_STEP = '全組得失分商率（得分÷失分）';

export function hasWholeTableRatio(tiebreakers: readonly string[] | null | undefined): boolean {
  return tiebreakers?.includes(WHOLE_TABLE_RATIO_STEP) ?? false;
}
