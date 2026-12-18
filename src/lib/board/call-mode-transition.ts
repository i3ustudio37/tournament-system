export type CallTransitionPhase = 'idle' | 'entering' | 'active' | 'leaving';
export interface CallTransitionState { phase: CallTransitionPhase; generation: number }
export type CallTransitionEvent =
  | { type: 'request'; active: boolean; animated: boolean }
  | { type: 'finish'; generation: number };

export function callTransitionReducer(state: CallTransitionState, event: CallTransitionEvent): CallTransitionState {
  if (event.type === 'finish') {
    if (event.generation !== state.generation) return state;
    return { ...state, phase: state.phase === 'entering' ? 'active' : state.phase === 'leaving' ? 'idle' : state.phase };
  }
  return { generation: state.generation + 1, phase: event.active ? event.animated ? 'entering' : 'active' : event.animated ? 'leaving' : 'idle' };
}

export const CALL_TRANSITION_MS = 280;
