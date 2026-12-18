'use client';

import { unstable_rethrow } from 'next/navigation';
import { setMatchStart, type StartState } from './actions';
import { emptyStartState } from './expectation';
import { UNKNOWN_SCORE_ERROR, UNKNOWN_START_ERROR } from './messages';
import { markMatchSubmissionUnknown, runGuardedStartSubmission } from './matchSubmissionFence';

export async function submitStart(previous: StartState, form: FormData): Promise<StartState> {
  const matchId = String(form.get('matchId') ?? '');

  if (previous.error === UNKNOWN_START_ERROR || previous.error === UNKNOWN_SCORE_ERROR) {
    markMatchSubmissionUnknown(matchId);
  }

  return runGuardedStartSubmission(matchId, async (state, data) => {
    try {
      return await setMatchStart(state, data);
    } catch (error) {
      // A lost response cannot establish whether start or undo committed.
      unstable_rethrow(error);
      return emptyStartState(UNKNOWN_START_ERROR);
    }
  }, previous, form);
}
