import { describe, expect, it } from 'vitest';
import { boardStartTime } from './start-time';

describe('boardStartTime', () => {
  it('formats the actual start in Taipei regardless of the input timezone', () => {
    expect(boardStartTime('2026-11-12T02:05:00Z')).toBe('10:05');
    expect(boardStartTime('2026-11-12T16:05:00Z')).toBe('00:05');
  });
  it('omits missing starts', () => expect(boardStartTime(null)).toBeNull());
});
