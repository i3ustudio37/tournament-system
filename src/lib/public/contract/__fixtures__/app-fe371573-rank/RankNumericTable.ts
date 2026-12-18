// 凍結來源 fe371573 · apps/participant/src/ui/RankNumericTable.tsx。
// 摘錄表頭選擇及無障礙欄名的原始運算式，以函式取代 React Native 容器。
import { appRankColumns } from './appRankColumns';
import { rankColumns, swissRankColumns } from './rankColumns';
import type { StandingsRow, SwissRankCriterion } from './view';

const fullColumnNames: Record<string, string> = {
  賽: '出賽場數', 勝: '勝場', 和: '和局', 敗: '敗場', 分差: '得失分差',
};

export function rankNumericColumns(
  allRows: { standing?: StandingsRow | null }[],
  wide: boolean,
  swissCriteria?: readonly SwissRankCriterion[],
  rankTab?: 'card' | 'expanded',
  fontScale = 1,
) {
  const card = rankTab === "card";
  const standings = allRows.flatMap(row => row.standing ? [row.standing] : []);
  const columns = (rankTab ? appRankColumns(standings, wide, swissCriteria, card, fontScale)
    : swissCriteria ? swissRankColumns(standings, swissCriteria, wide).columns : rankColumns(standings, wide))
    .map(col => ({ ...col, accessibleLabel: col.accessibleLabel ?? fullColumnNames[col.label] ?? col.label }));
  return columns;
}
