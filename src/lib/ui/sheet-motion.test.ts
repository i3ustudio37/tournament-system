import { describe, expect, it } from 'vitest';
import { dismissSheet } from './sheet-motion';

describe('sheet dismissal', () => {
  it('dismisses past one third, or a deliberate fast downward flick', () => {
    expect(dismissSheet(101, .1, 300)).toBe(true);
    expect(dismissSheet(100, .1, 300)).toBe(false);
    expect(dismissSheet(13, .81, 600)).toBe(true);
    expect(dismissSheet(12, 2, 600)).toBe(false);
    expect(dismissSheet(80, -.9, 600)).toBe(false);
  });
});
