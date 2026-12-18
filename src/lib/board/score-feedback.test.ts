import { afterEach, describe, expect, it, vi } from 'vitest';
import { boardFixture, fixtureNow } from '@/app/style-check/board/fixture';
import { callModeReducer, emptyCallMode } from './call-mode';
import { courtEntry, feedbackForCourt, scoreFeedback } from './score-feedback';

const data = boardFixture(16);
const match = data.matches.find((m) => m.boardStatus === 'wt')!;
afterEach(() => vi.useRealTimers());
describe('saved score on the court row', () => {
  it('shows both teams and the saved score for five seconds, then returns to empty', () => {
    vi.useFakeTimers(); vi.setSystemTime(fixtureNow);
    const feedback = scoreFeedback(match, 13, 7, Date.now(), data.revision);
    expect(feedbackForCourt([feedback], 3, Date.now())?.match).toMatchObject({ teamA: match.teamA, teamB: match.teamB, scoreA: 13, scoreB: 7, boardStatus: 'dn' });
    vi.advanceTimersByTime(4_999);
    expect(feedbackForCourt([feedback], 3, Date.now())).toBe(feedback);
    vi.advanceTimersByTime(1);
    expect(feedbackForCourt([feedback], 3, Date.now())).toBeNull();
    expect(courtEntry(null, feedbackForCourt([feedback], 3, Date.now()))).toBe('call');
  });
  it('clicking feedback takes the empty-court entrance and selects the next scheduled match', () => {
    const feedback = scoreFeedback(match, 13, 7, fixtureNow, data.revision);
    const savedData = { ...data, matches: data.matches.map((m) => m.id === match.id ? feedback.match : m) };
    expect(courtEntry(match, feedback)).toBe('call');
    const state = callModeReducer(emptyCallMode, { type: 'enter', source: 'court', courtNo: 3, day: '2026-11-12' }, savedData);
    expect(state.active).toBe(true);
    expect(state.entries).toHaveLength(1);
    expect(savedData.matches.find((m) => m.id === state.entries[0].matchId)?.teamA).toBe('福壽隊');
    expect(courtEntry(match, null)).toBe('panel');
  });
  it('does not leak to another court or display a result before it was saved', () => {
    const feedback = scoreFeedback(match, 13, 7, fixtureNow, data.revision);
    expect(feedbackForCourt([feedback], 4, fixtureNow)).toBeNull();
    expect(feedbackForCourt([feedback], 3, fixtureNow - 1)).toBeNull();
  });
});
