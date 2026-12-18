import { beforeEach, expect, it, vi } from 'vitest';
import { redirect } from 'next/navigation';
import type { ScoreState, StartState } from '@/app/(app)/t/[id]/scoring/actions';

const setStart = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/t/[id]/scoring/actions', () => ({ setMatchStart: setStart }));
import { submitStart } from '@/app/(app)/t/[id]/scoring/submitStart';
import { UNKNOWN_SCORE_ERROR, UNKNOWN_START_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import {
  markMatchSubmissionUnknown,
  runGuardedScoreSubmission,
  matchSubmissionFenceFor,
  matchSubmissionFenceVersion,
  subscribeMatchSubmissionFence,
} from '@/app/(app)/t/[id]/scoring/matchSubmissionFence';

const initial: StartState = {
  error: null, savedAt: null, matchId: null, actualStartedAt: null, revision: null,
};
const unknown: StartState = { ...initial, error: UNKNOWN_START_ERROR };
const scoreInitial: ScoreState = { error: null, savedAt: null };
let sequence = 0;
let matchId: string;

function form(intent = 'start', id = matchId): FormData {
  const data = new FormData();
  data.set('matchId', id);
  data.set('intent', intent);
  return data;
}

function deferred<State>() {
  let resolve!: (state: State) => void;
  const promise = new Promise<State>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  matchId = `start-submit-${++sequence}`;
});

it('uses the exact approved unknown-start message', () => {
  expect(UNKNOWN_START_ERROR).toBe('無法確認是否已開始。請先重新整理確認，確認前不要再按一次。');
});

it.each(['start', 'undo'])('never retries a lost %s response and clears success metadata', async intent => {
  setStart.mockRejectedValue(new TypeError('Failed to fetch'));
  const data = form(intent);
  const previous = { ...initial, savedAt: 123, matchId, actualStartedAt: '2026-10-03T10:00:00+08:00', revision: 4 };

  expect(await submitStart(previous, data)).toEqual(unknown);
  expect(setStart).toHaveBeenCalledExactlyOnceWith(previous, data);
  expect(matchSubmissionFenceFor(matchId)).toEqual({ pending: false, unknown: true });
  expect(await submitStart(unknown, data)).toEqual(unknown);
  expect(await submitStart(initial, form(intent))).toEqual(unknown);
  expect(setStart).toHaveBeenCalledTimes(1);
});

it.each([UNKNOWN_START_ERROR, UNKNOWN_SCORE_ERROR])('guards a previous unknown state: %s', async error => {
  expect(await submitStart({ ...initial, error }, form())).toEqual(unknown);
  expect(setStart).not.toHaveBeenCalled();
  expect(matchSubmissionFenceFor(matchId)).toEqual({ pending: false, unknown: true });
});

it.each(['start', 'undo'])('preserves resolved %s outcomes including timestamp and revision', async intent => {
  const success: StartState = {
    error: null, savedAt: 123, matchId,
    actualStartedAt: intent === 'start' ? '2026-10-03T10:00:00.123456+08:00' : null,
    revision: 5,
  };
  const rejected: StartState = { ...initial, error: '這場比賽目前不能開始。' };
  for (const result of [success, rejected]) {
    setStart.mockResolvedValueOnce(result);
    expect(await submitStart(initial, form(intent))).toBe(result);
    expect(matchSubmissionFenceFor(matchId)).toEqual({ pending: false, unknown: false });
  }
  expect(setStart).toHaveBeenCalledTimes(2);
});

it('rethrows framework redirects and releases pending without claiming an unknown outcome', async () => {
  setStart.mockImplementation(() => redirect('/login'));
  await expect(submitStart(initial, form())).rejects.toThrow('NEXT_REDIRECT');
  expect(setStart).toHaveBeenCalledTimes(1);
  expect(matchSubmissionFenceFor(matchId)).toEqual({ pending: false, unknown: false });
});

it.each(['start', 'undo'])('blocks score and duplicate start/undo while %s is pending', async intent => {
  const waiting = deferred<StartState>();
  setStart.mockReturnValueOnce(waiting.promise);
  const pending = submitStart(initial, form(intent));
  const score = vi.fn(async () => ({ error: null, savedAt: 1 }));
  expect(matchSubmissionFenceFor(matchId)).toEqual({ pending: true, unknown: false });
  expect(await runGuardedScoreSubmission(matchId, score, scoreInitial, form())).toBe(scoreInitial);
  expect(await submitStart(initial, form(intent === 'start' ? 'undo' : 'start'))).toBe(initial);
  expect(score).not.toHaveBeenCalled();
  expect(setStart).toHaveBeenCalledTimes(1);
  waiting.resolve(initial);
  await pending;
  expect(matchSubmissionFenceFor(matchId)).toEqual({ pending: false, unknown: false });
  expect(await runGuardedScoreSubmission(matchId, score, scoreInitial, form())).toEqual({ error: null, savedAt: 1 });
  expect(score).toHaveBeenCalledTimes(1);
});

it.each(['start', 'undo'])('blocks %s while score is pending and permits it after completion', async intent => {
  const waiting = deferred<ScoreState>();
  const score = vi.fn(() => waiting.promise);
  const pending = runGuardedScoreSubmission(matchId, score, scoreInitial, form());
  expect(await submitStart(initial, form(intent))).toBe(initial);
  expect(setStart).not.toHaveBeenCalled();
  waiting.resolve(scoreInitial);
  await pending;
  setStart.mockResolvedValueOnce(initial);
  expect(await submitStart(initial, form(intent))).toBe(initial);
  expect(setStart).toHaveBeenCalledTimes(1);
});

it.each(['start', 'undo'])('locks score after an unknown %s response', async intent => {
  setStart.mockResolvedValueOnce(unknown);
  expect(await submitStart(initial, form(intent))).toEqual(unknown);
  const score = vi.fn(async () => scoreInitial);
  expect(await runGuardedScoreSubmission(matchId, score, scoreInitial, form())).toEqual({
    error: UNKNOWN_SCORE_ERROR, savedAt: null,
  });
  expect(score).not.toHaveBeenCalled();
});

it.each(['start', 'undo'])('locks %s after an unknown score response', async intent => {
  const score = vi.fn(async () => ({ error: UNKNOWN_SCORE_ERROR, savedAt: null }));
  await runGuardedScoreSubmission(matchId, score, scoreInitial, form());
  expect(await submitStart(initial, form(intent))).toEqual(unknown);
  expect(setStart).not.toHaveBeenCalled();
});

it('recognizes either unknown error in the shared runner', async () => {
  await runGuardedScoreSubmission(matchId, async () => ({ error: UNKNOWN_START_ERROR, savedAt: null }), scoreInitial, form());
  expect(matchSubmissionFenceFor(matchId)).toEqual({ pending: false, unknown: true });
  const otherId = `${matchId}-other`;
  setStart.mockResolvedValueOnce({ ...initial, error: UNKNOWN_SCORE_ERROR });
  await submitStart(initial, form('undo', otherId));
  expect(matchSubmissionFenceFor(otherId)).toEqual({ pending: false, unknown: true });
});

it('keeps an unknown fence when an already pending request later succeeds', async () => {
  const waiting = deferred<StartState>();
  setStart.mockReturnValueOnce(waiting.promise);
  const pending = submitStart(initial, form());
  expect(await submitStart(unknown, form('undo'))).toEqual(unknown);
  expect(matchSubmissionFenceFor(matchId)).toEqual({ pending: true, unknown: true });
  waiting.resolve({ ...initial, savedAt: 123, matchId, revision: 5 });
  await pending;
  expect(matchSubmissionFenceFor(matchId)).toEqual({ pending: false, unknown: true });
  expect(await submitStart(initial, form())).toEqual(unknown);
  expect(setStart).toHaveBeenCalledTimes(1);
});

it('keeps another match writable during pending and unknown outcomes', async () => {
  const waiting = deferred<StartState>();
  setStart.mockReturnValueOnce(waiting.promise);
  const pending = submitStart(initial, form());
  const otherId = `${matchId}-other`;
  const score = vi.fn(async () => scoreInitial);
  await runGuardedScoreSubmission(otherId, score, scoreInitial, form('score', otherId));
  waiting.resolve(unknown);
  await pending;
  setStart.mockResolvedValueOnce(initial);
  expect(await submitStart(initial, form('undo', otherId))).toBe(initial);
  await runGuardedScoreSubmission(otherId, score, scoreInitial, form('score', otherId));
  expect(score).toHaveBeenCalledTimes(2);
  expect(setStart).toHaveBeenCalledTimes(2);
  expect(matchSubmissionFenceFor(otherId)).toEqual({ pending: false, unknown: false });
  expect(matchSubmissionFenceFor(matchId)).toEqual({ pending: false, unknown: true });
});

it('notifies version and state changes once per transition and supports unsubscribe', async () => {
  const waiting = deferred<StartState>();
  setStart.mockReturnValueOnce(waiting.promise);
  const version = matchSubmissionFenceVersion();
  const observed: Array<{ version: number; pending: boolean; unknown: boolean }> = [];
  const unsubscribe = subscribeMatchSubmissionFence(() => {
    observed.push({ version: matchSubmissionFenceVersion(), ...matchSubmissionFenceFor(matchId) });
  });
  try {
    const pending = submitStart(initial, form());
    await submitStart(initial, form('undo'));
    waiting.resolve(unknown);
    await pending;
    await submitStart(initial, form());
    markMatchSubmissionUnknown(matchId);
    expect(observed).toEqual([
      { version: version + 1, pending: true, unknown: false },
      { version: version + 2, pending: true, unknown: true },
      { version: version + 3, pending: false, unknown: true },
    ]);
    expect(matchSubmissionFenceVersion()).toBe(version + 3);
  } finally {
    unsubscribe();
  }
  markMatchSubmissionUnknown(`${matchId}-other`);
  expect(observed).toHaveLength(3);
});
