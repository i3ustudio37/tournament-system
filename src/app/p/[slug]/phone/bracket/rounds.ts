import type { BracketRound } from '@participant/model/bracket';

/** 預設打開第一個還有沒打完比賽的輪次；全部打完就最後一輪（同 App `defaultRound`）。 */
export function defaultRound(rounds: BracketRound[]): number {
  const open = rounds.findIndex((round) => round.matches.some((match) => match.row.badge === 'pending' || match.row.badge === 'playing'));

  return open >= 0 ? open : Math.max(0, rounds.length - 1);
}
