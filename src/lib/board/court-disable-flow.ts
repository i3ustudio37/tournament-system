import type { BoardData, BoardMatch } from './model';

/** Physical occupancy spans days and prefers a playing match, as the RPC does. */
export function disableCourtMatch(data: BoardData, courtNo: number): BoardMatch | null {
  const atCourt = data.matches.filter((match) => match.court === courtNo).sort((a, b) => a.id.localeCompare(b.id));
  return atCourt.find((match) => match.boardStatus === 'lv') ?? atCourt.find((match) => match.boardStatus === 'wt') ?? null;
}
export function disableCourtIntent(data: BoardData, courtNo: number, offline: boolean, pending: boolean): 'blocked' | 'move' | 'toggle' {
  if (offline || pending) return 'blocked';
  return !data.courts.find((court) => court.courtNo === courtNo)?.disabled && disableCourtMatch(data, courtNo) ? 'move' : 'toggle';
}
/** Selecting any other court clears the previous move prompt; no write for occupancy. */
export function selectDisableCourt(data: BoardData, courtNo: number, awaitingMove: number | null, offline: boolean, pending: boolean): { awaitingMove: number | null; toggle: boolean } {
  const intent = disableCourtIntent(data, courtNo, offline, pending);
  if (intent === 'blocked') return { awaitingMove, toggle: false };
  return { awaitingMove: intent === 'move' && awaitingMove !== courtNo ? courtNo : null, toggle: intent === 'toggle' };
}
export interface DisableAfterMove { courtNo: number; matchId: string }
/** A cancelled or failed move never advances to the second write. */
export async function finishDisableMove(flow: DisableAfterMove | null, matchId: string, saved: boolean, disable: (courtNo: number, disabled: boolean) => Promise<boolean>): Promise<boolean> {
  return flow !== null && flow.matchId === matchId && saved ? disable(flow.courtNo, true) : false;
}
