import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(), getTournamentDetail: vi.fn(), listDivisionTargets: vi.fn(),
  withdrawSwissRoundAtomically: vi.fn(), revalidatePath: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: mocks.getTournamentDetail, listDivisionTargets: mocks.listDivisionTargets }));
vi.mock('@/lib/stages/repository', () => ({ withdrawSwissRoundAtomically: mocks.withdrawSwissRoundAtomically }));

import { withdrawSwissRound } from '@/app/(app)/t/[id]/stages/actions';

const event = '11111111-1111-4111-8111-111111111111';
const division = '22222222-2222-4222-8222-222222222222';
const stage = '33333333-3333-4333-8333-333333333333';
const initial = { error: null, savedAt: null };

function form(fields: Record<string, string> = {}) {
  const values = new FormData();
  Object.entries({ tournamentId: event, divisionId: division, stageId: stage, round: '2', schedule_revision: '7', ...fields })
    .forEach(([key, value]) => values.set(key, value));
  return values;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireUser.mockResolvedValue({ id: 'owner' });
  mocks.getTournamentDetail.mockResolvedValue({ id: event });
  mocks.listDivisionTargets.mockResolvedValue([{ id: division }]);
});

it.each(['tournament', 'division'])('authorizes %s before any withdrawal RPC', async (scope) => {
  if (scope === 'tournament') mocks.getTournamentDetail.mockResolvedValue(null);
  else mocks.listDivisionTargets.mockResolvedValue([]);
  await expect(withdrawSwissRound(initial, form({ stageId: 'invalid', schedule_revision: '' })))
    .resolves.toEqual({ error: '找不到這場賽事，或賽事已刪除。', savedAt: null });
  expect(mocks.withdrawSwissRoundAtomically).not.toHaveBeenCalled();
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

it('passes the confirmed round and revision and refreshes affected routes', async () => {
  mocks.withdrawSwissRoundAtomically.mockResolvedValue({ ok: true, revision: 8 });
  await expect(withdrawSwissRound(initial, form())).resolves.toEqual({ error: null, savedAt: expect.any(Number) });
  expect(mocks.withdrawSwissRoundAtomically).toHaveBeenCalledExactlyOnceWith(event, division, stage, 2, 7);
  const paths = mocks.revalidatePath.mock.calls.map(([path]) => path);
  expect(paths).toEqual(expect.arrayContaining([`/board/${event}`, `/t/${event}/d/${division}/stages`, `/t/${event}/schedule`, `/t/${event}/d/${division}/standings`]));
});

it('keeps server refusals in the dialog without refreshing routes', async () => {
  mocks.withdrawSwissRoundAtomically.mockResolvedValue({ ok: false, error: '賽程已更新，請重新整理後再撤回。' });
  await expect(withdrawSwissRound(initial, form())).resolves.toEqual({ error: '賽程已更新，請重新整理後再撤回。', savedAt: null });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});
