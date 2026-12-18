// 凍結來源 fe371573 · apps/participant/src/model/tieNotice.ts。
import type { StandingsRow } from './view';

export const TIE_PLAYOFF_NOTICE = '比序相同，由大會加賽決定最終名次';
export const TIE_LOT_NOTICE = '比序相同，由大會抽籤決定最終名次';
export const TIE_PLAYOFF_OR_LOT_NOTICE = '比序相同，由大會加賽或抽籤決定最終名次';

export function tieNoticeText(rows: readonly Pick<StandingsRow, 'resolution' | 'tiedPending'>[]): string {
  const methods = rows.flatMap(({ resolution }) => resolution === null ? [] : [resolution]);
  if (rows.some(({ tiedPending }) => tiedPending) || methods.length === 0) return TIE_PLAYOFF_OR_LOT_NOTICE;
  if (methods.every((method) => method === '抽籤')) return TIE_LOT_NOTICE;
  if (methods.every((method) => method === '加賽')) return TIE_PLAYOFF_NOTICE;
  return TIE_PLAYOFF_OR_LOT_NOTICE;
}
