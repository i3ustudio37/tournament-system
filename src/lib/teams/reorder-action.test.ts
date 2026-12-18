import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_TEAMS } from '@/lib/teams/types';

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  getTournamentDetail: vi.fn(),
  listDivisionTargets: vi.fn(),
  requireUser: vi.fn(),
  revalidatePath: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listDivisionTargets: mocks.listDivisionTargets,
}));

import { reorderTeams } from '@/app/(app)/t/[id]/teams/actions';

const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TOURNAMENT = '11111111-1111-4111-8111-111111111111';
const DIVISION = '22222222-2222-4222-8222-222222222222';
const TEAM_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const TEAM_B = 'aaaaaaaa-0000-4000-8000-000000000002';
const GENERIC_ERROR = '無法儲存，請稍後再試。';
const NOT_FOUND = '找不到這場賽事，或賽事已刪除。';
const INITIAL = { error: null, savedAt: null };

function form(teamIds: string | Blob | null = JSON.stringify([TEAM_B, TEAM_A])) {
  const data = new FormData();
  data.set('tournamentId', TOURNAMENT);
  data.set('divisionId', DIVISION);
  if (teamIds !== null) data.set('teamIds', teamIds);
  return data;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireUser.mockResolvedValue({ id: OWNER });
  mocks.getTournamentDetail.mockResolvedValue({ id: TOURNAMENT });
  mocks.listDivisionTargets.mockResolvedValue([{ id: DIVISION }]);
  mocks.createClient.mockResolvedValue({ rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: { ok: true, changed: 2 }, error: null });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe('reorderTeams', () => {
  it.each([
    ['missing', null],
    ['file', new Blob(['[]'])],
    ['over 16 KB', ' '.repeat(16 * 1024) + JSON.stringify([TEAM_A])],
    ['malformed JSON', '['],
    ['not an array', JSON.stringify({ teamId: TEAM_A })],
    ['not a UUID', JSON.stringify(['team-a'])],
    ['not a string', JSON.stringify([123])],
    ['UUID surrounded by spaces', JSON.stringify([` ${TEAM_A} `])],
    ['case-insensitive duplicate', JSON.stringify([TEAM_A, TEAM_A.toUpperCase()])],
    ['empty', '[]'],
    ['over the team limit', JSON.stringify(Array.from({ length: MAX_TEAMS + 1 }, (_, index) =>
      `aaaaaaaa-0000-4000-8000-${String(index).padStart(12, '0')}`))],
  ])('rejects %s input before calling the RPC', async (_name, value) => {
    expect(await reorderTeams(INITIAL, form(value))).toEqual({ error: GENERIC_ERROR, savedAt: null });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('authorises the tournament before validating the payload', async () => {
    mocks.getTournamentDetail.mockResolvedValue(null);
    expect(await reorderTeams(INITIAL, form('invalid'))).toEqual({ error: NOT_FOUND, savedAt: null });
    expect(mocks.getTournamentDetail).toHaveBeenCalledWith(TOURNAMENT, OWNER);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('requires the division to belong to the tournament', async () => {
    mocks.listDivisionTargets.mockResolvedValue([]);
    expect(await reorderTeams(INITIAL, form())).toEqual({ error: NOT_FOUND, savedAt: null });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['not_found', NOT_FOUND],
    ['published', '賽事已發布，無法調整順序。'],
    ['roster_changed', '名單已有變動，請重新整理頁面後再調整。'],
    ['invalid_payload', GENERIC_ERROR],
    ['invalid_state', GENERIC_ERROR],
    ['unknown server error', GENERIC_ERROR],
  ])('maps %s to a fixed error', async (code, error) => {
    mocks.rpc.mockResolvedValue({ data: { ok: false, code }, error: null });
    expect(await reorderTeams(INITIAL, form())).toEqual({ error, savedAt: null });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    null, [], { ok: 'true', changed: 2 }, { ok: true }, { ok: true, changed: -1 },
    { ok: true, changed: 0.5 }, { ok: true, changed: '2' },
    { ok: true, changed: 2, extra: 'server details' },
    { ok: false, code: 42 }, { ok: false, code: 'published', extra: 'server details' },
  ].map((data) => ({ data })))('rejects malformed response $data', async ({ data }) => {
    mocks.rpc.mockResolvedValue({ data, error: null });
    expect(await reorderTeams(INITIAL, form())).toEqual({ error: GENERIC_ERROR, savedAt: null });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each(['55000', '23505'])('hides the RPC error message for %s', async (code) => {
    mocks.rpc.mockResolvedValue({ data: { ok: true, changed: 2 }, error: { code, message: 'server details' } });
    expect(await reorderTeams(INITIAL, form())).toEqual({ error: GENERIC_ERROR, savedAt: null });
    expect(console.error).toHaveBeenCalledWith(expect.any(String), code, 'server details');
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('hides errors thrown by the RPC', async () => {
    mocks.rpc.mockRejectedValue(new Error('server details'));
    expect(await reorderTeams(INITIAL, form())).toEqual({ error: GENERIC_ERROR, savedAt: null });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([0, 2])('passes normalised IDs in the requested order and revalidates on success (%d changed)', async (changed) => {
    mocks.rpc.mockResolvedValue({ data: { ok: true, changed }, error: null });
    expect(await reorderTeams(INITIAL, form(JSON.stringify([TEAM_B.toUpperCase(), TEAM_A]))))
      .toEqual({ error: null, savedAt: expect.any(Number) });
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.rpc).toHaveBeenCalledWith('renumber_division_teams_v1', {
      p_tournament_id: TOURNAMENT,
      p_division_id: DIVISION,
      p_team_ids: [TEAM_B, TEAM_A],
    });
    expect(mocks.revalidatePath.mock.calls.flat()).toEqual([
      `/t/${TOURNAMENT}/d/${DIVISION}/teams`, `/t/${TOURNAMENT}/teams`, `/t/${TOURNAMENT}`, '/',
    ]);
  });
});
