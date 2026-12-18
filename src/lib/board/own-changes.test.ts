import { describe, expect, it } from 'vitest';
import { ownChangesReducer as reduce, ownChangesScope, type OwnChanges } from './own-changes';

function completed(suppressAll = false): OwnChanges {
  return reduce(reduce([], { type: 'register', id: 1, matchIds: ['one', 'two'], suppressAll }), { type: 'complete', id: 1, now: 1_000 });
}
describe('own changes retention', () => {
  it.each([false, true])('retains completed writes until new data at least 30 seconds later (global=%s)', (global) => {
    const state = completed(global);
    const immediate = reduce(state, { type: 'data', now: 1_000 });
    expect(immediate).toEqual(state);
    expect(reduce(immediate, { type: 'data', now: 30_999 })).toEqual(state);
    expect(ownChangesScope(state)).toEqual({ matchIds: new Set(['one', 'two']), suppressAll: global });
    expect(reduce(state, { type: 'data', now: 31_000 })).toEqual([]);
    expect(state).toHaveLength(1); // elapsed time alone never mutates the registry
  });
  it('keeps in-flight writes even if a request takes longer than 30 seconds', () => {
    const state = reduce([], { type: 'register', id: 1, matchIds: ['one'] });
    expect(reduce(state, { type: 'data', now: 90_000 })).toEqual(state);
    const done = reduce(state, { type: 'complete', id: 1, now: 90_000 });
    expect(reduce(done, { type: 'data', now: 119_999 })).toEqual(done);
    expect(reduce(done, { type: 'data', now: 120_000 })).toEqual([]);
  });
  it('tracks overlapping requests independently without dropping a newer write', () => {
    const state = reduce(completed(), { type: 'register', id: 2, matchIds: ['one'] });
    const next = reduce(state, { type: 'data', now: 31_000 });
    expect(next.map((entry) => entry.id)).toEqual([2]);
    expect(ownChangesScope(next).matchIds).toEqual(new Set(['one']));
  });
});
