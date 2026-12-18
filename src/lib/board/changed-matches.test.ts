import { describe, expect, it } from 'vitest';
import { boardFixture } from '@/app/style-check/board/fixture';
import { changedMatchIds } from './changed-matches';
import { ownChangesReducer, ownChangesScope } from './own-changes';
import type { BoardMatch } from './model';
const base = boardFixture(16);
const none = { matchIds: new Set<string>(), suppressAll: false };
function change(patch: Partial<BoardMatch>, count = 1) {
  return { ...base, matches: base.matches.map((match, index) => index < count ? { ...match, ...patch } : match) };
}
describe('poll changes', () => {
  it('ignores the first load and snapshots with identical values', () => {
    expect(changedMatchIds(null, base, none).size).toBe(0);
    expect(changedMatchIds(base, structuredClone(base), none).size).toBe(0);
  });
  it.each([{ scoreA: 123 }, { scoreB: 123 }, { court: 123 }, { status: 'playing' as const }, { boardStatus: 'wt' as const }, { endScores: [{ a: 1, b: 2 }] }])('detects %j', (patch) => {
    const next = change(patch);
    expect(changedMatchIds(base, next, none)).toEqual(new Set([base.matches[0].id]));
  });
  it('highlights up to six changes and suppresses a larger batch before own exclusions', () => {
    expect(changedMatchIds(base, change({ scoreA: 123 }, 6), none).size).toBe(6);
    expect(changedMatchIds(base, change({ scoreA: 123 }, 7), none).size).toBe(0);
    expect(changedMatchIds(base, change({ scoreA: 123 }, 7), { ...none, matchIds: new Set([base.matches[0].id]) }).size).toBe(0);
  });
  it('excludes own writes while still showing other matches', () => {
    const next = change({ scoreA: 123 }, 2);
    expect(changedMatchIds(base, next, { ...none, matchIds: new Set([base.matches[0].id]) })).toEqual(new Set([base.matches[1].id]));
    expect(changedMatchIds(base, next, { ...none, suppressAll: true }).size).toBe(0);
  });
  it('excludes the corrected match and all cascade voids, including failed writes', () => {
    const ids = base.matches.slice(0, 3).map((match) => match.id);
    const registered = ownChangesReducer([], { type: 'register', id: 1, matchIds: ids });
    const failedOrSaved = ownChangesReducer(registered, { type: 'complete', id: 1, now: 5 });
    expect(changedMatchIds(base, change({ scoreA: 123 }, 3), ownChangesScope(failedOrSaved)).size).toBe(0);
  });
});
