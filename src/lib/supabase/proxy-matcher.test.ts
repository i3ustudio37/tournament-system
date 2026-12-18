import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/session', () => ({ updateSession: vi.fn() }));

import { config } from '@/proxy';

/** Next.js matches `matcher` entries as path-to-regexp patterns anchored at both ends. */
const matcher = new RegExp(`^${config.matcher[0]}$`);

describe('proxy matcher', () => {
  it.each(['/offline.html', '/offline.js'])('issue 125: skips the offline shell %s without session refresh', (path) => {
    expect(matcher.test(path)).toBe(false);
  });
  it.each(['/api/public/v1/tournaments', '/api/public/v1/tournaments/x', '/api/public/v1/tournaments/2026-open-k3m9px'])(
    '#54: skips the public API %s (no session refresh, so the CDN can cache it)',
    (path) => {
      expect(matcher.test(path)).toBe(false);
    },
  );

  it('issue 137: skips the apple-app-site-association file (Apple fetches it, no session)', () => {
    expect(matcher.test('/.well-known/apple-app-site-association')).toBe(false);
  });

  it.each(['/dashboard', '/p/abc123', '/api/teams', '/api/publicity', '/.well-known/apple-app-site-association-x', '/offline.html-extra', '/offline.html/nested', '/another.html'])('still runs for %s', (path) => {
    expect(matcher.test(path)).toBe(true);
  });
});
