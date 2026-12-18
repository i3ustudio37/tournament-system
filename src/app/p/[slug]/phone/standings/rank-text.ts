import type { StandingsRow } from '@participant/model/view';

/**
 * 隊名下面那一行與讀屏的名次文字。照抄 App `StandingsTab.tsx` 的 `standingDetail`／`rankLabel`
 * （那個檔案 import react-native，網頁不能直接 import）；standings.test.tsx 對照 App 的輸出。
 */
export function standingDetail(
  row: Pick<StandingsRow, 'advancement' | 'lost' | 'pointsFor' | 'pointsAgainst'> & Partial<Pick<StandingsRow, 'decidedBy' | 'adjustment' | 'drawn' | 'points'>>,
): string {
  return [
    row.adjustment,
    row.advancement,
    ...(row.points !== undefined ? [`積分 ${row.points}`, `和 ${row.drawn ?? 0}`] : []),
    `負 ${row.lost}`,
    `得 ${row.pointsFor}`,
    `失 ${row.pointsAgainst}`,
    row.decidedBy ? `以${row.decidedBy}分開` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** 讀屏的名次：「第 1 名，並列」「第 3 名，加賽決定」。 */
export function rankLabel(row: Pick<StandingsRow, 'rank' | 'tied' | 'resolution'>): string {
  return [`第 ${row.rank} 名`, row.tied ? '並列' : null, row.resolution ? `${row.resolution}決定` : null].filter(Boolean).join('，');
}
