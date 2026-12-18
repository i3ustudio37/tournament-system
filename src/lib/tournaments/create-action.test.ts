import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  from: vi.fn(),
  insert: vi.fn(),
  redirect: vi.fn(),
  revalidatePath: vi.fn(),
  requireUser: vi.fn(),
  select: vi.fn(),
  single: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));

import { createTournament } from '@/app/(app)/actions';

const TOURNAMENT_ID = '11111111-1111-4111-8111-111111111111';
const REDIRECT_SIGNAL = new Error('NEXT_REDIRECT');

function validTournamentForm(): FormData {
  const form = new FormData();
  form.set('name', '秋季公開賽');
  form.set('venue', '大安森林公園');
  return form;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireUser.mockResolvedValue({ id: 'owner-1' });
  mocks.single.mockResolvedValue({ data: { id: TOURNAMENT_ID }, error: null });
  mocks.select.mockReturnValue({ single: mocks.single });
  mocks.insert.mockReturnValue({ select: mocks.select });
  mocks.from.mockReturnValue({ insert: mocks.insert });
  mocks.createClient.mockResolvedValue({ from: mocks.from });
  mocks.redirect.mockImplementation(() => {
    throw REDIRECT_SIGNAL;
  });
});

it('redirects to the newly inserted tournament overview using its returned id', async () => {
  await expect(
    createTournament({ error: null, savedAt: null }, validTournamentForm()),
  ).rejects.toBe(REDIRECT_SIGNAL);

  expect(mocks.select).toHaveBeenCalledExactlyOnceWith('id');
  expect(mocks.single).toHaveBeenCalledExactlyOnceWith();
  expect(mocks.revalidatePath).toHaveBeenCalledExactlyOnceWith('/');
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(`/t/${TOURNAMENT_ID}`);
});

it('returns validation errors without writing or redirecting', async () => {
  const form = validTournamentForm();
  form.set('name', '');

  await expect(
    createTournament({ error: null, savedAt: null }, form),
  ).resolves.toEqual({ error: '請輸入賽事名稱。', savedAt: null });

  expect(mocks.createClient).not.toHaveBeenCalled();
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it('returns a safe write error without redirecting when the insert fails', async () => {
  mocks.single.mockResolvedValue({
    data: null,
    error: { code: '42501', message: 'private database detail' },
  });

  await expect(
    createTournament({ error: null, savedAt: null }, validTournamentForm()),
  ).resolves.toEqual({
    error: '儲存失敗，請稍後再試一次。',
    savedAt: null,
  });

  expect(mocks.revalidatePath).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it.each([
  ['null data', null],
  ['missing id', {}],
  ['invalid id', { id: 'not-a-tournament-uuid' }],
])(
  'returns a safe write error without retrying or redirecting for %s',
  async (_case, data) => {
    mocks.single.mockResolvedValue({ data, error: null });

    await expect(
      createTournament({ error: null, savedAt: null }, validTournamentForm()),
    ).resolves.toEqual({
      error: '儲存失敗，請稍後再試一次。',
      savedAt: null,
    });

    expect(mocks.insert).toHaveBeenCalledTimes(1);
    expect(mocks.single).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  },
);

it('does not redirect after exhausting public slug collision retries', async () => {
  mocks.single.mockResolvedValue({
    data: null,
    error: { code: '23505', message: 'duplicate key public_slug' },
  });

  await expect(
    createTournament({ error: null, savedAt: null }, validTournamentForm()),
  ).resolves.toEqual({
    error: '無法產生可用的公開網址，請再試一次。',
    savedAt: null,
  });

  expect(mocks.single).toHaveBeenCalledTimes(4);
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it('retries with a fresh code when the M42 trigger refuses a retired code', async () => {
  // private.guard_retired_slug raises exactly this (M42, 20261120090000).
  mocks.single
    .mockResolvedValueOnce({
      data: null,
      error: { code: '23505', message: 'tournament public_slug retired' },
    })
    .mockResolvedValueOnce({ data: { id: TOURNAMENT_ID }, error: null });

  await expect(
    createTournament({ error: null, savedAt: null }, validTournamentForm()),
  ).rejects.toBe(REDIRECT_SIGNAL);

  expect(mocks.insert).toHaveBeenCalledTimes(2);
  const [first] = mocks.insert.mock.calls[0];
  const [second] = mocks.insert.mock.calls[1];
  expect(second.public_slug).not.toBe(first.public_slug);
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(`/t/${TOURNAMENT_ID}`);
});

it('does not retry a 23505 that is not about public_slug', async () => {
  mocks.single.mockResolvedValue({
    data: null,
    error: { code: '23505', message: 'duplicate key value violates unique constraint "other_key"' },
  });

  await expect(
    createTournament({ error: null, savedAt: null }, validTournamentForm()),
  ).resolves.toEqual({ error: '儲存失敗，請稍後再試一次。', savedAt: null });
  expect(mocks.insert).toHaveBeenCalledTimes(1);
});

it('preserves authentication failures without writing or redirecting', async () => {
  const authenticationError = new Error('unauthenticated');
  mocks.requireUser.mockRejectedValue(authenticationError);

  await expect(
    createTournament({ error: null, savedAt: null }, validTournamentForm()),
  ).rejects.toBe(authenticationError);

  expect(mocks.createClient).not.toHaveBeenCalled();
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it('stays pending until the insert resolves and only then redirects', async () => {
  let resolveInsert!: (result: {
    data: { id: string };
    error: null;
  }) => void;
  mocks.single.mockReturnValue(
    new Promise((resolve) => {
      resolveInsert = resolve;
    }),
  );

  const action = createTournament(
    { error: null, savedAt: null },
    validTournamentForm(),
  );
  let settled = false;
  void action.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );

  await Promise.resolve();
  await Promise.resolve();

  expect(settled).toBe(false);
  expect(mocks.redirect).not.toHaveBeenCalled();

  resolveInsert({ data: { id: TOURNAMENT_ID }, error: null });

  await expect(action).rejects.toBe(REDIRECT_SIGNAL);
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(`/t/${TOURNAMENT_ID}`);
});
