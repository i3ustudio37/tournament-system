import { expect, it } from 'vitest';
import { boardFixture, fixtureNow } from '@/app/style-check/board/fixture';
import { scoreFeedback } from './score-feedback';
import { rememberUndo, recheckUndoPreselect, undoPanelScores } from './undo-preselect';

const live = boardFixture(16).matches.find((match) => match.boardStatus === 'lv')!;
const memory = rememberUndo(scoreFeedback(live, 13, 7, fixtureNow, 1));
const reopened = { ...live, scoreA: 13, scoreB: 7 };
it('remembers feedback scores and only preselects that reopened match', () => {
  expect(memory).toEqual({ matchId: live.id, a: 13, b: 7 });
  expect(undoPanelScores(memory, reopened)).toEqual({ a: 13, b: 7 });
  expect(undoPanelScores(memory, { ...reopened, id: 'other' })).toBeUndefined();
  expect(undoPanelScores(null, reopened)).toBeUndefined();
});
it('retains memory across unrelated refreshes and saves', () => {
  expect(recheckUndoPreselect(memory, [reopened])).toBe(memory);
  expect(recheckUndoPreselect(memory, [reopened], 'other')).toBe(memory);
});
it('clears after that match saves again or disappears', () => {
  expect(recheckUndoPreselect(memory, [reopened], live.id)).toBeNull();
  expect(recheckUndoPreselect(memory, [])).toBeNull();
  expect(recheckUndoPreselect(memory, [{ ...reopened, id: 'replacement' }])).toBeNull();
});
it.each(['dn', 'wt', 'no'] as const)('clears when polling reports %s instead of playing', (boardStatus) => {
  const match = { ...reopened, boardStatus };
  expect(recheckUndoPreselect(memory, [match])).toBeNull();
  expect(undoPanelScores(memory, match)).toBeUndefined();
});
it.each([{ scoreA: 12 }, { scoreB: 8 }, { scoreA: null }])('clears when a database score changes: %j', (scores) => {
  expect(recheckUndoPreselect(memory, [{ ...reopened, ...scores }])).toBeNull();
});
it('passes scores over 13 through to the existing other input behavior', () => {
  const large = rememberUndo(scoreFeedback(live, 15, 14, fixtureNow, 1));
  expect(undoPanelScores(large, { ...live, scoreA: 15, scoreB: 14 })).toEqual({ a: 15, b: 14 });
});
