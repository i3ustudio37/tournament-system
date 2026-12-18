import { describe, expect, it } from 'vitest';
import { collapseOffset, settleOffset } from './collapse';

describe('App diff-clamp chrome', () => {
  it('tracks each delta and reverses from any scroll position', () => {
    expect(collapseOffset(0, 0, 30, 1000, 64)).toBe(30);
    expect(collapseOffset(30, 30, 90, 1000, 64)).toBe(64);
    expect(collapseOffset(64, 800, 780, 1000, 64)).toBe(44);
    expect(collapseOffset(44, 780, 760, 1000, 64)).toBe(24);
    expect(collapseOffset(64, 1000, 1040, 1000, 64)).toBe(64);
    expect(collapseOffset(64, 1040, 1000, 1000, 64)).toBe(64);
    expect(collapseOffset(64, 30, -5, 1000, 64)).toBe(0);
    expect(collapseOffset(30, 30, 40, 24, 64)).toBe(0);
  });
  it('completes only after halfway, and keeps the header visible near the top', () => {
    expect(settleOffset(32, 800, 64)).toBe(0);
    expect(settleOffset(33, 800, 64)).toBe(64);
    expect(settleOffset(33, 40, 64)).toBe(40);
  });
});
