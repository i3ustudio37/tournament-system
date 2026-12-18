/**
 * The forfeit shortcut (#168 S2b): "this team did not play, the opponent wins".
 *
 * There is no forfeit state anywhere. A forfeit is an ordinary final score, the
 * winner and forfeiting side on the stage's forfeit scores, written through
 * the same path as any other score. This file only decides which matches may be
 * forfeited and what score that is; the server action and the desk both ask it,
 * so the button and the check behind the button cannot disagree.
 */

import type { StageConfig } from '@/lib/engine';
import { rangeError } from '@/lib/stages/config';
import type { NextScore } from '@/lib/stages/repository';
import { validateTotals } from '@/lib/stages/scoring';
import type { MatchStatus } from '@/lib/stages/types';

import { NOT_FORFEITABLE_ERROR } from './messages';

export type ForfeitSide = 'a' | 'b';

/** The fields of a match that decide whether it may be forfeited. */
export interface ForfeitTarget {
  teamAId: string | null;
  teamBId: string | null;
  scoreA: number | null;
  scoreB: number | null;
  endScores: readonly unknown[] | null;
  status: MatchStatus;
}

export type ForfeitResult =
  | { ok: true; value: NextScore }
  | { ok: false; error: string };

/**
 * Both teams must be known. Playing scores and end history are overwritten;
 * pending fixtures must have no score. Finished matches require correction.
 */
export function isForfeitable(match: ForfeitTarget): boolean {
  return match.teamAId !== null && match.teamBId !== null
    && (match.status === 'playing' || (match.status === 'pending'
      && match.scoreA === null && match.scoreB === null && match.endScores === null));
}

/**
 * The score that records `forfeiting` as the side that did not play.
 *
 * The opponent gets `forfeitWinScore` (defaulting to `pointsToWin`), the forfeiting side
 * gets `forfeitLoseScore` (defaulting to 0), and
 * `endScores` is null in every scoring mode — the same representation
 * `saveScore` writes for a final-score-only match. The result is run through
 * `validateTotals` so a stage whose cap could not hold it is refused rather
 * than written.
 */
export function forfeitScore(
  match: ForfeitTarget,
  config: StageConfig,
  forfeiting: ForfeitSide,
): ForfeitResult {
  if (!isForfeitable(match)) return { ok: false, error: NOT_FORFEITABLE_ERROR };

  const { pointsToWin, forfeitWinScore: win = pointsToWin, forfeitLoseScore: lose = 0 } = config;
  if (!Number.isFinite(pointsToWin) || !Number.isSafeInteger(win) || win < 1 || win > pointsToWin) {
    return { ok: false, error: rangeError('forfeitWinScore', 1, pointsToWin) };
  }
  if (!Number.isSafeInteger(lose) || lose < 0 || lose >= win) {
    return { ok: false, error: rangeError('forfeitLoseScore', 0, win - 1) };
  }

  const raw = forfeiting === 'a' ? { a: String(lose), b: String(win) } : { a: String(win), b: String(lose) };
  const totals = validateTotals(raw, config, true);

  if (!totals.ok) return { ok: false, error: totals.error };

  return {
    ok: true,
    value: { scoreA: totals.value.a, scoreB: totals.value.b, endScores: null, status: 'done' },
  };
}
