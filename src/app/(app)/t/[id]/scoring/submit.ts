'use client';
import { unstable_rethrow } from 'next/navigation';
import { saveScore, type ScoreState } from './actions';
import { UNKNOWN_SCORE_ERROR } from './messages';

export async function submitScore(previous: ScoreState, form: FormData): Promise<ScoreState> {
  if (previous.error === UNKNOWN_SCORE_ERROR) {
    return { error: UNKNOWN_SCORE_ERROR, savedAt: null };
  }

  try {
    return await saveScore(previous, form);
  } catch (error) {
    // A transport failure cannot tell us whether the server committed. Keep
    // the form usable for inspection, without retrying or claiming a rollback.
    unstable_rethrow(error);
    return { error: UNKNOWN_SCORE_ERROR, savedAt: null };
  }
}
