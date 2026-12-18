'use client';

import type { ScoreState, StartState } from './actions';
import { emptyStartState } from './expectation';
import { UNKNOWN_SCORE_ERROR, UNKNOWN_START_ERROR } from './messages';

interface FenceState {
  pending: boolean;
  unknown: boolean;
}

type ScoreSubmitAction = (previousState: ScoreState, formData: FormData) => Promise<ScoreState>;

const CLEAR: FenceState = { pending: false, unknown: false };
const states = new Map<string, FenceState>();
const listeners = new Set<() => void>();
let version = 0;

function update(matchId: string, next: FenceState): void {
  const current = states.get(matchId) ?? CLEAR;

  if (current.pending === next.pending && current.unknown === next.unknown) return;

  states.set(matchId, next);
  version += 1;
  for (const listener of listeners) listener();
}

export function subscribeMatchSubmissionFence(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function matchSubmissionFenceVersion(): number {
  return version;
}

export function matchSubmissionFenceFor(matchId: string): FenceState {
  return states.get(matchId) ?? CLEAR;
}

export function markMatchSubmissionUnknown(matchId: string): void {
  const current = matchSubmissionFenceFor(matchId);
  update(matchId, { ...current, unknown: true });
}

/**
 * Keep the uncertain-outcome fence outside the dialog tree.
 *
 * Closing a schedule dialog unmounts its score card, and the same fixture also
 * exists in both schedule views. A module-scoped page-lifetime store lets every
 * instance see an in-flight or unknown submission. A full reload rebuilds this
 * module and is therefore the only thing that clears an unknown outcome after
 * the operator has checked the authoritative server state.
 */
export async function runGuardedScoreSubmission(
  matchId: string,
  submit: ScoreSubmitAction,
  previousState: ScoreState,
  formData: FormData,
): Promise<ScoreState> {
  return runGuardedSubmission(matchId, submit, previousState, formData, () => ({
    error: UNKNOWN_SCORE_ERROR, savedAt: null,
  }));
}

export async function runGuardedStartSubmission(
  matchId: string,
  submit: (previousState: StartState, formData: FormData) => Promise<StartState>,
  previousState: StartState,
  formData: FormData,
): Promise<StartState> {
  return runGuardedSubmission(matchId, submit, previousState, formData, () =>
    emptyStartState(UNKNOWN_START_ERROR));
}

async function runGuardedSubmission<State extends ScoreState>(
  matchId: string,
  submit: (previousState: State, formData: FormData) => Promise<State>,
  previousState: State,
  formData: FormData,
  unknownState: () => State,
): Promise<State> {
  const before = matchSubmissionFenceFor(matchId);

  if (before.unknown) return unknownState();
  if (before.pending) return previousState;

  update(matchId, { ...before, pending: true });

  try {
    const result = await submit(previousState, formData);

    if (result.error === UNKNOWN_SCORE_ERROR || result.error === UNKNOWN_START_ERROR) {
      markMatchSubmissionUnknown(matchId);
    }

    return result;
  } finally {
    const current = matchSubmissionFenceFor(matchId);
    update(matchId, { ...current, pending: false });
  }
}
