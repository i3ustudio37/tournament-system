import { expect, it } from 'vitest';
import { boardFixture, fixtureNow } from '@/app/style-check/board/fixture';
import { scoreFeedback } from './score-feedback';
import { canUndoScore, undoCourtError, undoError, undoScoreForm } from './score-undo';
const data = boardFixture(16);
const live = data.matches.find((match) => match.boardStatus === 'lv')!;
const entry = scoreFeedback(live, 13, 7, fixtureNow, 2);
it('only playing score saves allow undo, from 0 through 4999 ms, online', () => {
  expect(canUndoScore(entry, fixtureNow, false)).toBe(true);
  expect(canUndoScore(entry, fixtureNow + 4999, false)).toBe(true);
  for (const now of [fixtureNow - 1, fixtureNow + 5000]) expect(canUndoScore(entry, now, false)).toBe(false);
  expect(canUndoScore(entry, fixtureNow, true)).toBe(false);
  expect(canUndoScore({ ...entry, undoable: false }, fixtureNow, false)).toBe(false);
  expect(scoreFeedback({ ...live, boardStatus: 'dn' }, 13, 7, fixtureNow, 2).undoable).toBe(false);
});
it.each(['wt', 'lv'] as const)('rejects another %s match on the court before dispatch', (boardStatus) => {
  expect(undoCourtError(entry, [entry.match, { ...live, id: 'other', boardStatus }])).toBe('場地已有其他場次，請用「更正」。');
  expect(undoCourtError(entry, [entry.match, { ...live, id: 'other', boardStatus, court: 9 }])).toBeNull();
});
it('ignores pending and finished fixtures and the saved match itself', () => {
  expect(undoCourtError(entry, [live, { ...live, id: 'other', boardStatus: 'no' }])).toBeNull();
});
it('reopen uses the exact finished expectation with saved totals and null end history', () => {
  expect(Object.fromEntries(undoScoreForm(data.tournamentId, 9, entry))).toMatchObject({ intent: 'reopen', expectedRevision: '9', expectedScoreA: '13', expectedScoreB: '7', expectedStatus: 'done', expectedEndScores: 'null', expectedStartedAt: live.actualStartedAt });
});
it.each(['court_disabled', 'advancement_tie', 'advancement_incomplete', 'stale_revision', 'stale_target'])('preserves existing %s messages', (code) => {
  expect(undoError({ code, error: code, savedAt: null })).toBe(code);
});
it('maps blocked_dependency to undo copy', () => {
  expect(undoError({ code: 'blocked_dependency', error: 'old', savedAt: null })).toBe('後續場次已開始，無法復原，請用「更正」。');
});
it('checks fresh occupancy independently of the saved snapshot revision', () => {
  const oldSnapshot = [entry.match];
  const latestSnapshot = [...oldSnapshot, { ...live, id: 'new-call', boardStatus: 'wt' as const }];
  expect(undoCourtError(entry, oldSnapshot)).toBeNull();
  expect(undoCourtError(entry, latestSnapshot)).toBe('場地已有其他場次，請用「更正」。');
});
