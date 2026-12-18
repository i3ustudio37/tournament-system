import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
// #54 F1: rules are read through the cookieless anon client, never the cookie one.
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/lib/supabase/public', () => ({ createPublicClient: vi.fn() }));

import { createPublicClient } from '@/lib/supabase/public';
import { createClient } from '@/lib/supabase/server';

import { fixtureRulesJson } from './contract-fixture';
import { readPublicRules } from './rules';

function mockRpc(result: { data: unknown; error: unknown }) {
  const rpc = vi.fn().mockResolvedValue(result);
  const from = vi.fn();
  vi.mocked(createPublicClient).mockReturnValue({ rpc, from } as never);
  return { rpc, from };
}

describe('readPublicRules', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects an impossible slug before any request', async () => {
    await expect(readPublicRules('../private')).resolves.toBeNull();
    await expect(readPublicRules('ABC-DEF123')).resolves.toBeNull();
    expect(createPublicClient).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
  });

  it('calls only get_public_rules_v1 with the slug, never a table', async () => {
    const { rpc, from } = mockRpc({ data: fixtureRulesJson(), error: null });

    const rules = await readPublicRules('2026-open-k3m9px');

    expect(rpc).toHaveBeenCalledExactlyOnceWith('get_public_rules_v1', { p_slug: '2026-open-k3m9px' });
    expect(from).not.toHaveBeenCalled();
    expect(createPublicClient).toHaveBeenCalledOnce();
    expect(createClient).not.toHaveBeenCalled();
    expect(rules?.name).toBe('2026 夏季公開賽');
    expect(rules?.published).toBe(true);
    expect(rules?.rendered.chapters.map((chapter) => chapter.key)).toContain('registration');
    // Public side: never the organizer's per-division award lines.
    expect(rules?.rendered.chapters.find((chapter) => chapter.key === 'awards')?.organizerLines).toEqual([]);
  });

  it('returns null when the RPC says there are no public rules', async () => {
    mockRpc({ data: null, error: null });

    await expect(readPublicRules('2026-open-k3m9px')).resolves.toBeNull();
  });

  it('returns null for a payload it cannot read, without throwing', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockRpc({ data: { tournament: 'nope' }, error: null });

    await expect(readPublicRules('2026-open-k3m9px')).resolves.toBeNull();
    consoleError.mockRestore();
  });

  it('throws on an RPC error instead of turning it into "no rules"', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockRpc({ data: null, error: { code: '42501', message: 'permission denied' } });

    await expect(readPublicRules('2026-open-k3m9px')).rejects.toThrow('無法載入競賽規程。');
    consoleError.mockRestore();
  });
});
