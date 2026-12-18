'use client';

import { unstable_rethrow } from 'next/navigation';
import { forfeitMatch, type ScoreState } from './actions';
import { UNKNOWN_SCORE_ERROR } from './messages';
import { runGuardedScoreSubmission } from './matchSubmissionFence';

/**
 * Same fence as a score save: a lost response cannot say whether the forfeit
 * committed, so the match stays blocked until the page is reloaded.
 */
export async function submitForfeit(previous: ScoreState, form: FormData): Promise<ScoreState> {
  const matchId = String(form.get('matchId') ?? '');

  return runGuardedScoreSubmission(matchId, async (state, data) => {
    try {
      return await forfeitMatch(state, data);
    } catch (error) {
      unstable_rethrow(error);
      return { error: UNKNOWN_SCORE_ERROR, savedAt: null };
    }
  }, previous, form);
}
