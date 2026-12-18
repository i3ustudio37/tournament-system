import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  eq: vi.fn(),
  from: vi.fn(),
  maybeSingle: vi.fn(),
  revalidatePath: vi.fn(),
  requireUser: vi.fn(),
  select: vi.fn(),
  update: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));

import { updateSchedulePolicy } from '@/app/(app)/t/[id]/actions';

const TOURNAMENT_ID = '11111111-1111-4111-8111-111111111111';
const INITIAL = { error: null, savedAt: null };

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const valid = () => form({ id: TOURNAMENT_ID, courtSharing: 'alternate', fillIdleCourts: 'false' });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireUser.mockResolvedValue({ id: 'owner-1' });
  mocks.maybeSingle.mockResolvedValue({ data: { id: TOURNAMENT_ID }, error: null });
  mocks.select.mockReturnValue({ maybeSingle: mocks.maybeSingle });
  const chain = { eq: mocks.eq, select: mocks.select };
  mocks.eq.mockReturnValue(chain);
  mocks.update.mockReturnValue(chain);
  mocks.from.mockReturnValue({ update: mocks.update });
  mocks.createClient.mockResolvedValue({ from: mocks.from });
});

it('writes only the two columns, filtered by id and owner', async () => {
  const result = await updateSchedulePolicy(INITIAL, valid());

  expect(result).toEqual({ error: null, savedAt: expect.any(Number) });
  expect(mocks.from).toHaveBeenCalledExactlyOnceWith('tournaments');
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ court_sharing: 'alternate', fill_idle_courts: false });
  expect(mocks.eq.mock.calls).toEqual([
    ['id', TOURNAMENT_ID],
    ['owner_id', 'owner-1'],
  ]);
  expect(mocks.select).toHaveBeenCalledExactlyOnceWith('id');
  expect(mocks.revalidatePath).toHaveBeenCalledExactlyOnceWith(`/t/${TOURNAMENT_ID}`);
});

it('authenticates before reading anything', async () => {
  mocks.requireUser.mockRejectedValue(new Error('NEXT_REDIRECT'));

  await expect(updateSchedulePolicy(INITIAL, valid())).rejects.toThrow('NEXT_REDIRECT');
  expect(mocks.createClient).not.toHaveBeenCalled();
});

it('rejects a malformed id or value without touching the database', async () => {
  for (const values of <Record<string, string>[]>[
    { id: 'not-a-uuid', courtSharing: 'alternate', fillIdleCourts: 'true' },
    { id: TOURNAMENT_ID, courtSharing: 'strict', fillIdleCourts: 'true' },
    { id: TOURNAMENT_ID, courtSharing: 'alternate', fillIdleCourts: 'on' },
    { id: TOURNAMENT_ID, courtSharing: 'alternate' },
  ]) {
    const result = await updateSchedulePolicy(INITIAL, form(values));

    expect(result.savedAt).toBeNull();
    expect(result.error).not.toBeNull();
  }

  expect(mocks.createClient).not.toHaveBeenCalled();
});

it('answers not found when no row comes back (someone else’s tournament)', async () => {
  mocks.maybeSingle.mockResolvedValue({ data: null, error: null });

  await expect(updateSchedulePolicy(INITIAL, valid())).resolves.toEqual({
    error: '找不到這場賽事，或賽事已刪除。',
    savedAt: null,
  });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

it('maps the publish lock to the published message', async () => {
  mocks.maybeSingle.mockResolvedValue({ data: null, error: { code: '55000', message: 'tournament_published' } });

  await expect(updateSchedulePolicy(INITIAL, valid())).resolves.toEqual({
    error: '賽事已發布，設定已鎖定。要修改請先到『發布』取消比賽。',
    savedAt: null,
  });
});

it('hides other database errors behind a generic message', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.maybeSingle.mockResolvedValue({ data: null, error: { code: '23514', message: 'private detail' } });

  await expect(updateSchedulePolicy(INITIAL, valid())).resolves.toEqual({
    error: '無法儲存，請稍後再試。',
    savedAt: null,
  });
});
