import { describe, expect, it } from 'vitest';

import { homeTabFor } from './home-tabs';

describe('home tabs (issue 122)', () => {
  it('defaults to 觀看賽事 when signed out and 我的賽事 when signed in', () => {
    expect(homeTabFor(undefined, false)).toBe('watch');
    expect(homeTabFor(undefined, true)).toBe('mine');
  });

  it('keeps a tab the visitor can see', () => {
    expect(homeTabFor('login', false)).toBe('watch');
    expect(homeTabFor('watch', true)).toBe('watch');
    expect(homeTabFor(['watch', 'mine'], false)).toBe('watch');
  });

  it('falls back to the default for a tab the visitor cannot see or an unknown value', () => {
    expect(homeTabFor('mine', false)).toBe('watch');
    expect(homeTabFor('login', true)).toBe('mine');
    expect(homeTabFor('admin', false)).toBe('watch');
    expect(homeTabFor('', true)).toBe('mine');
  });
});
