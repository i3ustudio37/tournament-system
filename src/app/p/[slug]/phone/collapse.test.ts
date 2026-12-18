import { describe, expect, it } from 'vitest';
import { nextCollapse, resetCollapse } from './collapse';

describe('window scroll collapse', () => {
  it('requires more than eight pixels in the same direction', () => {
    let state = nextCollapse(resetCollapse(0), 4, 1000);
    state = nextCollapse(state, 8, 1000);
    expect(state.collapsed).toBe(false);
    state = nextCollapse(state, 9, 1000);
    expect(state.collapsed).toBe(true);
    state = nextCollapse(state, 1, 1000);
    expect(state.collapsed).toBe(true);
    expect(nextCollapse(state, 0.5, 1000).collapsed).toBe(false);
  });

  it('resets accumulated distance when direction changes', () => {
    let state = nextCollapse(resetCollapse(100), 107, 1000);
    state = nextCollapse(state, 104, 1000);
    expect(state.distance).toBe(3);
    state = nextCollapse(state, 112, 1000);
    expect(state.collapsed).toBe(false);
    expect(nextCollapse(state, 113, 1000).collapsed).toBe(true);
  });

  it('restores at the top, including negative rubber band positions', () => {
    const state = nextCollapse(resetCollapse(0), 100, 1000);
    for (const y of [0, -20]) expect(nextCollapse(state, y, 1000)).toEqual(resetCollapse(0));
  });

  it('restores when content has at most 24 pixels to scroll', () => {
    const state = nextCollapse(resetCollapse(0), 100, 1000);
    for (const max of [-10, 0, 24]) expect(nextCollapse(state, 10, max).collapsed).toBe(false);
    expect(nextCollapse(resetCollapse(0), 10, 25).collapsed).toBe(true);
  });

  it('ignores bottom rubber band movement and its return, then resumes tracking', () => {
    let state = nextCollapse(resetCollapse(0), 100, 100);
    state = nextCollapse(state, 130, 100);
    expect(state.collapsed).toBe(true);
    state = nextCollapse(state, 110, 100);
    expect(state.collapsed).toBe(true);
    state = nextCollapse(state, 100, 100);
    expect(state.collapsed).toBe(true);
    expect(state.distance).toBe(0);
    expect(nextCollapse(state, 91, 100).collapsed).toBe(false);
  });

  it('does not count identical positions twice', () => {
    const state = nextCollapse(resetCollapse(0), 8, 100);
    expect(nextCollapse(state, 8, 100)).toBe(state);
  });
});
