import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  getTournamentDetail: vi.fn(),
  requireUser: vi.fn(),
  revalidatePath: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: mocks.getTournamentDetail }));
vi.mock('@/lib/stages/repository', () => ({ readScheduleRevision: vi.fn() }));
vi.mock('@/lib/tournaments/publication-overview', () => ({ loadPublishOverview: vi.fn() }));
vi.mock('@/lib/tournaments/repository', () => ({
  cancelTournamentAtomically: vi.fn(),
  publishTournamentAtomically: vi.fn(),
}));

import { renameTournamentSlug, type SlugWriteState } from '@/app/(app)/t/[id]/publish/actions';

const TOURNAMENT_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const INITIAL: SlugWriteState = { error: null, savedAt: null };

function form(slug: string | null = 'spring-cup-2026', id: string = TOURNAMENT_ID): FormData {
  const data = new FormData();
  data.set('tournamentId', id);
  if (slug !== null) data.set('slug', slug);
  return data;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireUser.mockResolvedValue({ id: OWNER_ID });
  mocks.getTournamentDetail.mockResolvedValue({ id: TOURNAMENT_ID, publicSlug: 'starfield-12' });
  mocks.rpc.mockResolvedValue({ data: 'ok', error: null });
  mocks.createClient.mockResolvedValue({ rpc: mocks.rpc });
});

it('calls the RPC with the code as typed and revalidates old and new paths on ok', async () => {
  const result = await renameTournamentSlug(INITIAL, form());

  expect(result.error).toBeNull();
  expect(result.savedAt).toEqual(expect.any(Number));
  expect(mocks.getTournamentDetail).toHaveBeenCalledWith(TOURNAMENT_ID, OWNER_ID);
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('rename_tournament_slug_v1', {
    p_tournament_id: TOURNAMENT_ID,
    p_slug: 'spring-cup-2026',
  });
  expect(mocks.revalidatePath.mock.calls).toEqual(expect.arrayContaining([
    ['/p/starfield-12'],
    ['/p/starfield-12/rules'],
    ['/p/starfield-12/intro'],
    ['/p/spring-cup-2026'],
    ['/p/spring-cup-2026/rules'],
    ['/p/spring-cup-2026/intro'],
    ['/t/[id]', 'layout'],
    ['/'],
    [`/t/${TOURNAMENT_ID}/publish`],
    [`/t/${TOURNAMENT_ID}/rules`],
  ]));
  expect(mocks.revalidatePath).toHaveBeenCalledTimes(10);
});

it('sends a malformed code to the RPC so the attempt is logged there', async () => {
  mocks.rpc.mockResolvedValue({ data: 'invalid', error: null });

  await expect(renameTournamentSlug(INITIAL, form('Ab--Cd'))).resolves.toEqual({
    error: '只能用小寫英文、數字、連字號，6–64 字；連字號不能放頭尾或連用',
    savedAt: null,
  });
  expect(mocks.rpc).toHaveBeenCalledWith('rename_tournament_slug_v1', { p_tournament_id: TOURNAMENT_ID, p_slug: 'Ab--Cd' });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

it.each([
  ['taken', '這個代碼已被使用'],
  ['rate_limited', '24 小時內最多改 5 次，請稍後再試'],
  ['not_found', '儲存未完成。'],
  ['something_new', '儲存未完成。'],
])('maps %s to its line and revalidates nothing', async (code, message) => {
  mocks.rpc.mockResolvedValue({ data: code, error: null });

  await expect(renameTournamentSlug(INITIAL, form())).resolves.toEqual({ error: message, savedAt: null });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

it('closes on unchanged without revalidating', async () => {
  mocks.rpc.mockResolvedValue({ data: 'unchanged', error: null });

  const result = await renameTournamentSlug(INITIAL, form('starfield-12'));
  expect(result.error).toBeNull();
  expect(result.savedAt).toEqual(expect.any(Number));
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

it.each([
  ['an RPC error', () => mocks.rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'private detail' } })],
  ['a thrown client', () => mocks.createClient.mockRejectedValue(new Error('network'))],
  ['a thrown RPC', () => mocks.rpc.mockRejectedValue(new Error('network'))],
])('turns %s into the generic line', async (_case, arrange) => {
  arrange();

  await expect(renameTournamentSlug(INITIAL, form())).resolves.toEqual({ error: '儲存未完成。', savedAt: null });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

it('does not call the RPC for a tournament the user cannot read', async () => {
  mocks.getTournamentDetail.mockResolvedValue(null);

  await expect(renameTournamentSlug(INITIAL, form())).resolves.toEqual({ error: '儲存未完成。', savedAt: null });
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it.each([
  ['an invalid tournament id', form('spring-cup-2026', 'not-a-uuid')],
  ['a missing code', form(null)],
])('refuses %s before any lookup', async (_case, data) => {
  await expect(renameTournamentSlug(INITIAL, data)).resolves.toEqual({ error: '儲存未完成。', savedAt: null });
  expect(mocks.getTournamentDetail).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('requires a signed-in user before anything else', async () => {
  const unauthenticated = new Error('unauthenticated');
  mocks.requireUser.mockRejectedValue(unauthenticated);

  await expect(renameTournamentSlug(INITIAL, form())).rejects.toBe(unauthenticated);
  expect(mocks.getTournamentDetail).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});
