import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  deleteQuery: vi.fn(),
  firstEq: vi.fn(),
  from: vi.fn(),
  revalidatePath: vi.fn(),
  requireUser: vi.fn(),
  secondEq: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));

import { deleteTournament } from '@/app/(app)/actions';

const TOURNAMENT_ID = '11111111-1111-4111-8111-111111111111';
const UNKNOWN_DELETE_ERROR =
  '無法確認賽事是否已刪除。請先重新整理並核對賽事列表，確認前不要再次刪除。';

function deleteForm(): FormData {
  const form = new FormData();
  form.set('id', TOURNAMENT_ID);
  return form;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireUser.mockResolvedValue({ id: 'owner-1' });
  mocks.secondEq.mockResolvedValue({ error: null, count: 0 });
  mocks.firstEq.mockReturnValue({ eq: mocks.secondEq });
  mocks.deleteQuery.mockReturnValue({ eq: mocks.firstEq });
  mocks.from.mockReturnValue({ delete: mocks.deleteQuery });
  mocks.createClient.mockResolvedValue({ from: mocks.from });
});

it('treats a zero-row delete as unknown and does not revalidate', async () => {
  await expect(
    deleteTournament({ error: null, savedAt: null }, deleteForm()),
  ).resolves.toEqual({ error: UNKNOWN_DELETE_ERROR, savedAt: null });

  expect(mocks.deleteQuery).toHaveBeenCalledExactlyOnceWith({ count: 'exact' });
  expect(mocks.firstEq).toHaveBeenCalledExactlyOnceWith('id', TOURNAMENT_ID);
  expect(mocks.secondEq).toHaveBeenCalledExactlyOnceWith('owner_id', 'owner-1');
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

it('reports success only for one deleted owner row and revalidates the list', async () => {
  mocks.secondEq.mockResolvedValue({ error: null, count: 1 });

  await expect(
    deleteTournament({ error: null, savedAt: null }, deleteForm()),
  ).resolves.toEqual({ error: null, savedAt: expect.any(Number) });

  expect(mocks.revalidatePath).toHaveBeenCalledExactlyOnceWith('/');
});

it('treats incomplete or unexpected delete results uniformly as unknown', async () => {
  const unresolvedResults = [
    { error: null, count: null },
    { error: null, count: undefined },
    { error: null, count: 2 },
    { error: undefined, count: 1 },
  ];

  for (const result of unresolvedResults) {
    mocks.secondEq.mockResolvedValueOnce(result);

    await expect(
      deleteTournament({ error: null, savedAt: null }, deleteForm()),
    ).resolves.toEqual({ error: UNKNOWN_DELETE_ERROR, savedAt: null });
  }

  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

it('does not expose a returned delete error or claim success', async () => {
  mocks.secondEq.mockResolvedValue({
    error: { code: '42501', message: 'private database detail' },
    count: null,
  });

  await expect(
    deleteTournament({ error: null, savedAt: null }, deleteForm()),
  ).resolves.toEqual({ error: UNKNOWN_DELETE_ERROR, savedAt: null });

  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

it('treats a rejected delete query as unknown and does not revalidate', async () => {
  mocks.secondEq.mockRejectedValue(new TypeError('connection dropped'));

  await expect(
    deleteTournament({ error: null, savedAt: null }, deleteForm()),
  ).resolves.toEqual({ error: UNKNOWN_DELETE_ERROR, savedAt: null });

  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});
