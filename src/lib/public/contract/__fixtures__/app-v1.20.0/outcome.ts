/* eslint-disable */
// @ts-nocheck
// Source: 06b0430669b928002054eee06098f6059cfca6f2 apps/participant/src/model/outcome.ts
/** 完賽且同分才是和；進行中與尚未有完整比分都沒有勝敗。 */
export function matchOutcome({ status, scoreA, scoreB }: {
  status: string; scoreA: number | null; scoreB: number | null;
}): 'a' | 'b' | 'draw' | null {
  if (status !== 'done' || scoreA === null || scoreB === null) return null;
  if (scoreA === scoreB) return 'draw';
  return scoreA > scoreB ? 'a' : 'b';
}
