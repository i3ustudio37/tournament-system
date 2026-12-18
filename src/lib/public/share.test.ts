import '@/lib/configured-deployment.fixture';
import { SITE_ORIGIN } from '@/lib/public/site';
import { describe, expect, it } from 'vitest';
import { tournamentShareUrl } from './share';
import { decodeFollows } from './follows';

describe('tournament sharing URL', () => {
  it('uses the production host and only a validated canonical code', () => {
    expect(tournamentShareUrl('2026-open-k3m9px')).toBe(`${SITE_ORIGIN}/p/2026-open-k3m9px`);
    for (const code of ['//evil.test', 'https://evil.test/p/abcdef', '../abcdef', 'abcdef?x=1', 'abcdef#x', 'abcde', 'a'.repeat(65), 'ABCDEF', 'abcdef\n', 'abcdef\u2028', 'abcdef\u2029']) {
      expect(tournamentShareUrl(code)).toBeNull();
    }
  });
  it('cannot turn a tampered localStorage entry into an off-site sharing URL', () => {
    const raw = JSON.stringify({ schemaVersion: 1, migratedLegacy: true, tournaments: [{ code: 'https://evil.test/p/abcdef', name: '測試', teamIds: [], addedAt: '2026-11-07' }] });
    const state = decodeFollows(raw);
    expect(state.tournaments).toHaveLength(0);
    expect(tournamentShareUrl(JSON.parse(raw).tournaments[0].code)).toBeNull();
  });
});
