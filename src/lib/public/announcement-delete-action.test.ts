import { beforeEach, describe, expect, it, vi } from 'vitest';

// #178 P2 (web v1.20.0): deleteAnnouncement server action. The DB side
// (owner check, IDOR, soft delete, push filters) is covered by
// supabase/tests/announcement_delete_test.sql. A dispatcher whose outbox row
// was removed mid-send gets false from complete_push_outbox_v1 and ignores it:
// supabase/functions/push-dispatch/dispatch.test.ts
// ('complete returning false or failing is not an error').
const mocks = vi.hoisted(() => ({ requireUser: vi.fn(), getTournamentDetail: vi.fn(), createClient: vi.fn(), rpc: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: mocks.getTournamentDetail }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));
import { deleteAnnouncement } from '@/app/(app)/t/[id]/publish/actions';

const TOURNAMENT = '11111111-1111-4111-8111-111111111111';
const ANNOUNCEMENT = '22222222-2222-4222-8222-222222222222';
const initial = { error: null, savedAt: null };
const generic = { error: '無法儲存，請稍後再試。', savedAt: null };
function form(tournamentId: unknown = TOURNAMENT, announcementId: unknown = ANNOUNCEMENT) {
  const data = new FormData();
  if (tournamentId !== null) data.set('tournamentId', tournamentId as string | Blob);
  if (announcementId !== null) data.set('announcementId', announcementId as string | Blob);
  return data;
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireUser.mockResolvedValue({ id: 'owner' });
  mocks.getTournamentDetail.mockResolvedValue({ publicSlug: 'autumn-cup' });
  mocks.createClient.mockResolvedValue({ rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: { ok: true }, error: null });
});

describe('deleteAnnouncement', () => {
  it('does not look anything up when the user is not signed in (requireUser redirects)', async () => {
    mocks.requireUser.mockRejectedValue(new Error('NEXT_REDIRECT'));
    await expect(deleteAnnouncement(initial, form())).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.getTournamentDetail).not.toHaveBeenCalled();
    expect(mocks.createClient).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each(['missing', 'throws'])('returns the generic error without calling the RPC for a non-owner (%s)', async (mode) => {
    if (mode === 'missing') mocks.getTournamentDetail.mockResolvedValue(null);
    else mocks.getTournamentDetail.mockRejectedValue(new Error('not owned'));
    expect(await deleteAnnouncement(initial, form())).toEqual(generic);
    expect(mocks.getTournamentDetail).toHaveBeenCalledWith(TOURNAMENT, 'owner');
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
  it.each([
    ['tournament not a uuid', 'invalid', ANNOUNCEMENT],
    ['announcement not a uuid', TOURNAMENT, 'invalid'],
    ['announcement injection', TOURNAMENT, `${ANNOUNCEMENT}' or '1'='1`],
    ['announcement missing', TOURNAMENT, null],
    ['announcement is a file', TOURNAMENT, new Blob([ANNOUNCEMENT])],
    ['tournament missing', null, ANNOUNCEMENT],
  ])('rejects %s before ownership or RPC lookup', async (_label, tournamentId, announcementId) => {
    expect(await deleteAnnouncement(initial, form(tournamentId, announcementId))).toEqual(generic);
    expect(mocks.getTournamentDetail).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each(['not_found', 'unknown'])('maps the RPC refusal %s to the generic error and does not revalidate', async (code) => {
    mocks.rpc.mockResolvedValue({ data: { ok: false, code }, error: null });
    expect(await deleteAnnouncement(initial, form())).toEqual(generic);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
  it.each(['transport', 'reject', 'client', 'null', 'malformed'])('returns the generic error for %s failures', async (mode) => {
    if (mode === 'transport') mocks.rpc.mockResolvedValue({ data: null, error: { message: 'private detail' } });
    if (mode === 'reject') mocks.rpc.mockRejectedValue(new Error('private detail'));
    if (mode === 'client') mocks.createClient.mockRejectedValue(new Error('private detail'));
    if (mode === 'null') mocks.rpc.mockResolvedValue({ data: null, error: null });
    if (mode === 'malformed') mocks.rpc.mockResolvedValue({ data: [], error: null });
    const result = await deleteAnnouncement(initial, form());
    expect(result).toEqual(generic);
    expect(JSON.stringify(result)).not.toContain('private');
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
  it('calls the cookie-scoped RPC with both ids and revalidates the public and publish pages', async () => {
    const result = await deleteAnnouncement(initial, form(` ${TOURNAMENT} `, ANNOUNCEMENT.toUpperCase()));
    expect(result).toEqual({ error: null, savedAt: expect.any(Number) });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('delete_announcement_v1', {
      p_tournament_id: TOURNAMENT,
      p_announcement_id: ANNOUNCEMENT.toUpperCase(),
    });
    expect(mocks.revalidatePath.mock.calls).toEqual([['/p/autumn-cup'], [`/t/${TOURNAMENT}/publish`]]);
  });
});
