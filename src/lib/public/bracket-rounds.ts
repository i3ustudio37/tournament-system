/**
 * 淘汰制輪次名稱 —— 公開頁籤表（手機版輪次標題）與公開契約 v1
 * （`PublicMatchV1.bracket.roundLabel`，#135）共用的唯一一份規則。
 *
 * 純函式、只有型別匯入：`contract/to-v1.ts` 在伺服器上用它，所以不能牽動 React。
 *
 * 規則依賽制（與公開頁現在顯示的一致）：
 * - 單敗：勝部依剩下隊數「32 強」…「4 強」，最後一輪「冠軍賽」。
 * - 雙敗：勝部「第 N 輪」、敗部「敗部 · 第 N 輪」、「冠軍賽」／「冠軍賽 第 2 場」。
 * - 分組雙敗：「勝部 · 第 N 輪」、「敗部 · 第 N 輪」（沒有冠軍賽）。
 * - 各賽制的名次區欄頭一律「名次賽」。
 */

import type { StageFormat } from '@/lib/engine';
import type { BracketPosition } from '@/lib/stages/bracket';

/** `32 強` … `4 強`, then `冠軍賽` for the last round. */
export function knockoutRoundLabel(round: number, lastRound: number): string {
  if (round >= lastRound) return '冠軍賽';

  return `${2 ** (lastRound - round + 1)} 強`;
}

/**
 * The heading a round of an elimination draw gets on the public board.
 *
 * `lastWinnersRound` is the deepest winners' round in the stage; only single
 * elimination reads it (to name rounds by teams left).
 */
export function bracketRoundLabel(
  format: StageFormat,
  position: Pick<BracketPosition, 'region' | 'round'>,
  lastWinnersRound: number,
): string {
  const { region, round } = position;

  if (region === 'placement') return '名次賽';
  if (format === 'single_elim') return knockoutRoundLabel(round, lastWinnersRound);
  if (region === 'grand_final') return `冠軍賽${round === 2 ? ' 第 2 場' : ''}`;
  if (region === 'losers') return `敗部 · 第 ${round} 輪`;

  return format === 'group_double_elim' ? `勝部 · 第 ${round} 輪` : `第 ${round} 輪`;
}

/**
 * The heading of a round on a drawing (the computer 賽程圖 and the phone tabs).
 *
 * Single elimination reads by the teams left, except that a field which is not
 * a power of two has byes in its first round, so that round stays 第 1 輪.
 * `firstRoundHasByes` is true when a first-round side walks over.
 */
export function drawingRoundLabel(
  format: StageFormat,
  position: Pick<BracketPosition, 'region' | 'round'>,
  lastWinnersRound: number,
  firstRoundHasByes: boolean,
): string {
  if (format === 'single_elim' && position.region === 'winners' && position.round === 1 && firstRoundHasByes) {
    return `第 ${position.round} 輪`;
  }

  return bracketRoundLabel(format, position, lastWinnersRound);
}

/**
 * True when a first-round side walks over (`empty`): the field is not a power
 * of two. `sides` pairs each match's parsed position with whether either side is empty.
 */
export function firstRoundHasByes(
  sides: Iterable<{ position: Pick<BracketPosition, 'region' | 'round'> | null; empty: boolean }>,
): boolean {
  for (const side of sides) {
    if (side.empty && side.position?.region === 'winners' && side.position.round === 1) return true;
  }

  return false;
}

/** The deepest winners' round among `positions`; 0 when there is none. */
export function lastWinnersRound(positions: Iterable<Pick<BracketPosition, 'region' | 'round'> | null>): number {
  let last = 0;

  for (const position of positions) {
    if (position?.region === 'winners' && position.round > last) last = position.round;
  }

  return last;
}
