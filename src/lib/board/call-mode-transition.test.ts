import { describe, expect, it } from 'vitest';
import { callTransitionReducer as reduce, CALL_TRANSITION_MS, type CallTransitionState } from './call-mode-transition';

describe('call mode transition state', () => {
  it('uses the same 280 ms duration for both directions', () => {
    expect(CALL_TRANSITION_MS).toBe(280);
  });
  it('visits idle → entering → active → leaving → idle', () => {
    let state: CallTransitionState = { phase: 'idle', generation: 0 };
    state = reduce(state, { type: 'request', active: true, animated: true });
    expect(state.phase).toBe('entering');
    state = reduce(state, { type: 'finish', generation: state.generation }); expect(state.phase).toBe('active');
    state = reduce(state, { type: 'request', active: false, animated: true }); expect(state.phase).toBe('leaving');
    expect(reduce(state, { type: 'finish', generation: state.generation }).phase).toBe('idle');
  });
  it('ignores stale completions after rapid entry / exit / entry', () => {
    const entering = reduce({ phase: 'idle', generation: 0 }, { type: 'request', active: true, animated: true });
    const leaving = reduce(entering, { type: 'request', active: false, animated: true });
    const again = reduce(leaving, { type: 'request', active: true, animated: true });
    expect(reduce(again, { type: 'finish', generation: entering.generation })).toBe(again);
    expect(reduce(again, { type: 'finish', generation: leaving.generation })).toBe(again);
    expect(reduce(again, { type: 'finish', generation: again.generation }).phase).toBe('active');
  });
  it.each([true, false])('switches immediately without animation (active=%s)', (active) => {
    expect(reduce({ phase: 'entering', generation: 1 }, { type: 'request', active, animated: false }).phase).toBe(active ? 'active' : 'idle');
  });
});
