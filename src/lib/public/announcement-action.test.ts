import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ requireUser: vi.fn(), getTournamentDetail: vi.fn(), createClient: vi.fn(), rpc: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: mocks.getTournamentDetail }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));
import { postAnnouncement } from '@/app/(app)/t/[id]/publish/actions';

const ID = '11111111-1111-4111-8111-111111111111';
const initial = { error: null, savedAt: null };
const generic = '無法儲存，請稍後再試。';
const KEY = '22222222-2222-4222-8222-222222222222';
function form(body = '賽事公告', id = ID, clientKey?: string) {
  const data = new FormData(); data.set('tournamentId', id); data.set('body', body);
  if (clientKey !== undefined) data.set('clientKey', clientKey);
  return data;
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireUser.mockResolvedValue({ id: 'owner' });
  mocks.getTournamentDetail.mockResolvedValue({ publicSlug: 'autumn-cup' });
  mocks.createClient.mockResolvedValue({ rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: { ok: true }, error: null });
});

describe('postAnnouncement', () => {
  it.each([
    ['not_found', generic], ['not_published', '賽事尚未發布。'],
    ['invalid_body', '公告須為 1–200 字，不得含特殊控制字元。'],
    ['daily_limit', '每個賽事每天最多發 10 則公告。'], ['client_key_conflict', generic], ['unknown', generic],
  ])('maps %s', async (code, error) => {
    mocks.rpc.mockResolvedValue({ data: { ok: false, code }, error: null });
    expect(await postAnnouncement(initial, form())).toEqual({ error, savedAt: null });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
  it('does not call the RPC when authentication redirects', async () => {
    mocks.requireUser.mockRejectedValue(new Error('NEXT_REDIRECT'));
    await expect(postAnnouncement(initial, form())).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.getTournamentDetail).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each(['missing', 'throws'])('does not call RPC for a non-owner (%s)', async (mode) => {
    if (mode === 'missing') mocks.getTournamentDetail.mockResolvedValue(null);
    else mocks.getTournamentDetail.mockRejectedValue(new Error('not owned'));
    expect(await postAnnouncement(initial, form())).toEqual({ error: generic, savedAt: null });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('rejects invalid IDs before ownership or RPC lookup', async () => {
    expect((await postAnnouncement(initial, form('公告', 'invalid'))).error).toBe(generic);
    expect(mocks.getTournamentDetail).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each(['字'.repeat(1001), ' '.repeat(1001), '😀'.repeat(1001)])('rejects more than 1,000 raw characters before normalization', async (body) => {
    expect((await postAnnouncement(initial, form(body))).error).toBe('公告須為 1–200 字，不得含特殊控制字元。');
    expect(mocks.createClient).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('normalizes CRLF and preserves full-width spaces before the cookie RPC, then revalidates both pages', async () => {
    const result = await postAnnouncement(initial, form(' \t\r\n\u3000第一行\r\n第二行\u3000 \r\n'));
    expect(result).toEqual({ error: null, savedAt: expect.any(Number) });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('post_announcement_v1', { tournament_id: ID, body: '\u3000第一行\n第二行\u3000' });
    expect(mocks.revalidatePath.mock.calls).toEqual([['/p/autumn-cup'], [`/t/${ID}/publish`]]);
  });
  it('passes the client key to the RPC (H9)', async () => {
    expect(await postAnnouncement(initial, form('公告', ID, KEY))).toEqual({ error: null, savedAt: expect.any(Number) });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('post_announcement_v1', { tournament_id: ID, body: '公告', client_key: KEY });
  });
  it('treats a replayed post as success (H9)', async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: true, id: ID, replayed: true }, error: null });
    expect(await postAnnouncement(initial, form('公告', ID, KEY))).toEqual({ error: null, savedAt: expect.any(Number) });
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(2);
  });
  it('keeps the keyless call when the key is empty', async () => {
    await postAnnouncement(initial, form('公告', ID, ''));
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('post_announcement_v1', { tournament_id: ID, body: '公告' });
  });
  it.each(['not-a-uuid', `${KEY} `.repeat(2), "x'; drop table announcements; --"])('rejects a malformed client key before ownership or RPC lookup (%s)', async (key) => {
    expect(await postAnnouncement(initial, form('公告', ID, key))).toEqual({ error: generic, savedAt: null });
    expect(mocks.getTournamentDetail).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('allows exactly 1,000 code points to reach DB validation', async () => {
    await postAnnouncement(initial, form('😀'.repeat(1000)));
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });
  it.each(['transport', 'reject', 'client', 'null', 'malformed'])('returns generic error for %s failures', async (mode) => {
    if (mode === 'transport') mocks.rpc.mockResolvedValue({ data: null, error: { message: 'private' } });
    if (mode === 'reject') mocks.rpc.mockRejectedValue(new Error('private'));
    if (mode === 'client') mocks.createClient.mockRejectedValue(new Error('private'));
    if (mode === 'null') mocks.rpc.mockResolvedValue({ data: null, error: null });
    if (mode === 'malformed') mocks.rpc.mockResolvedValue({ data: [], error: null });
    expect(await postAnnouncement(initial, form())).toEqual({ error: generic, savedAt: null });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
