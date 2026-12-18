export interface CollapseState {
  y: number;
  direction: number;
  distance: number;
  collapsed: boolean;
}

export function resetCollapse(y: number): CollapseState {
  return { y, direction: 0, distance: 0, collapsed: false };
}

/** Window scroll only: ignore bottom overscroll and its return journey. */
export function nextCollapse(state: CollapseState, y: number, max: number): CollapseState {
  if (y <= 0 || max <= 24) return resetCollapse(Math.max(0, y));
  if (y > max) return { ...state, y, direction: 0, distance: 0 };
  if (state.y > max) return { ...state, y, direction: 0, distance: 0 };
  const delta = y - state.y;
  if (delta === 0) return state;
  const direction = Math.sign(delta);
  const distance = (direction === state.direction ? state.distance : 0) + Math.abs(delta);
  return { y, direction, distance, collapsed: distance > 8 ? direction > 0 : state.collapsed };
}

export function collapseOffset(offset: number, previous: number, y: number, max: number, height: number): number {
  if (y <= 0 || max <= 24) return 0;
  if (y > max || previous > max) return offset;
  return Math.min(y, height, Math.max(0, offset + y - Math.max(0, previous)));
}

export function settleOffset(offset: number, y: number, height: number): number {
  return offset > height / 2 ? Math.min(y, height) : 0;
}
