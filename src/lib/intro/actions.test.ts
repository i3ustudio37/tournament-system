import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setIntroPublic } from '@/app/(app)/t/[id]/intro/actions';

const { requireUser, rpc, from, select, eq, maybeSingle, revalidatePath } = vi.hoisted(() => ({
  requireUser: vi.fn(), rpc: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(),
  maybeSingle: vi.fn(), revalidatePath: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc, from }) }));
vi.mock('@/lib/intro/asset-gateway', () => ({ scheduleIntroAssetCleanup: vi.fn() }));

const id = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';
const code = 'renamed-cup';
const hideAt = '2099-12-21T00:00:00+08:00';
const openAck = { ok: true, revision: 8, enabled: true, hideAt };
const closeAck = { ok: true, revision: 8, enabled: false, hideAt: null };
const previewAtNine = {
  revision: 9, enabled: false, public: false, registrationHidden: false, listedInDirectory: false,
  intro: {
    code, name: '另一分頁的版本', venue: null, dates: [], divisionNames: [], units: {},
    rulesPublic: false, schedulePublished: false, hideAt: null, indexable: false,
    registration: { opensAt: null, opensImmediately: null, closesAt: null, url: null, entryFee: null,
      contacts: [], phase: 'none', open: false },
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  requireUser.mockResolvedValue({ id: userId });
  from.mockReturnValue({ select });
  select.mockReturnValue({ eq });
  eq.mockReturnValue({ eq, maybeSingle });
  maybeSingle.mockResolvedValue({ data: { public_slug: code }, error: null });
});

describe('public switch acknowledgement', () => {
  it.each([openAck, closeAck])('returns revision $revision with enabled=$enabled even when preview returns 503 or null', async (ack) => {
    for (const preview of [{ data: null, error: { code: '503' } }, { data: null, error: null }]) {
      rpc.mockImplementation(async (name) => name === 'set_tournament_intro_public_v1'
        ? { data: ack, error: null } : preview);
      revalidatePath.mockClear();

      await expect(setIntroPublic(id, 7, ack.enabled)).resolves.toEqual({ ...ack, code });
      expect(rpc).toHaveBeenCalledWith('set_tournament_intro_public_v1', {
        p_tournament_id: id, p_expected_revision: 7, p_enabled: ack.enabled,
      });
      expect(from).toHaveBeenCalledWith('tournaments');
      expect(eq).toHaveBeenCalledWith('id', id);
      expect(eq).toHaveBeenCalledWith('owner_id', userId);
      expect(revalidatePath.mock.calls).toEqual([
        [`/t/${id}`], [`/t/${id}/intro/preview`], [`/p/${code}/intro`], [`/p/${code}`],
      ]);
    }
  });

  it('never attaches a concurrent owner snapshot to the acknowledged revision', async () => {
    rpc.mockImplementation(async (name) => name === 'set_tournament_intro_public_v1'
      ? { data: openAck, error: null } : { data: previewAtNine, error: null });

    await expect(setIntroPublic(id, 7, true)).resolves.toEqual({ ...openAck, code });
  });

  it.each(['stale', 'not_owner', 'no_event_days', 'hide_at_passed'])('keeps the failure from the write RPC (%s)', async (code) => {
    rpc.mockResolvedValue({ data: { ok: false, code }, error: null });

    const result = await setIntroPublic(id, 7, true);
    expect(result).toEqual({ ok: false, error: expect.any(String) });
    expect(from).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    { data: null, error: { code: '503' } },
    { data: { ok: true }, error: null },
    { data: { ...openAck, revision: 9 }, error: null },
    { data: { ...openAck, enabled: false }, error: null },
    { data: { ...openAck, hideAt: null }, error: null },
  ])('does not confirm an unknown write result %#', async (response) => {
    rpc.mockResolvedValue(response);

    await expect(setIntroPublic(id, 7, true)).resolves.toEqual({ ok: false, error: '無法儲存公開設定，請稍後再試。' });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('retains the ack and invalidates public routes when the server cannot resolve the code', async () => {
    rpc.mockResolvedValue({ data: closeAck, error: null });
    maybeSingle.mockRejectedValue(new Error('code lookup failed'));

    await expect(setIntroPublic(id, 7, false)).resolves.toEqual({ ...closeAck, code: null });
    expect(revalidatePath.mock.calls).toEqual([
      [`/t/${id}`], [`/t/${id}/intro/preview`], ['/p/[slug]/intro', 'page'], ['/p/[slug]', 'page'],
    ]);
  });

  it('requires a user before reaching the write', async () => {
    requireUser.mockRejectedValue(new Error('login redirect'));

    await expect(setIntroPublic(id, 7, true)).rejects.toThrow('login redirect');
    expect(rpc).not.toHaveBeenCalled();
  });
});
