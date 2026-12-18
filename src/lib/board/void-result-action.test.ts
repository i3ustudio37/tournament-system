import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ user: vi.fn(), client: vi.fn(), rpc: vi.fn(), revalidate: vi.fn(), sweep: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.user }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.client }));
vi.mock('@/lib/teams/withdrawal-sweep', () => ({ sweepAfterWrite: mocks.sweep }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
// Server-only modules the actions file imports for its other actions.
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: vi.fn() }));
vi.mock('@/lib/stages/repository', () => ({ readScheduleRevision: vi.fn() }));
vi.mock('@/lib/calls/repository', () => ({ applyMatchCalls: vi.fn(), cancelMatchCall: vi.fn(), setCourtDisabled: vi.fn() }));
import { voidBoardResult } from '@/app/(board)/board/[id]/actions';
import type { VoidExpected } from './void-result';

const T = '10000000-0000-4000-8000-000000000000';
const M = '20000000-0000-4000-8000-000000000000';
const expected: VoidExpected = { id: M, tournamentId: T, divisionId: M, stageId: M, matchKey: 'se:r2:m1', teamAId: M, teamBId: M,
  scoreA: 13, scoreB: 7, endScores: null, status: 'done', actualStartedAt: null };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.user.mockResolvedValue({ id: 'owner' });
  mocks.client.mockResolvedValue({ rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: { version: 1, ok: true, code: 'applied', revision: 8, cleared_count: 1 }, error: null });
});
describe('voidBoardResult server action', () => {
  it('authenticates, calls the RPC with the user-scoped client, then revalidates and sweeps', async () => {
    expect(await voidBoardResult(T, expected, 7)).toEqual({ ok: true, code: 'applied', revision: 8, clearedCount: 1 });
    expect(mocks.user).toHaveBeenCalledOnce();
    expect(mocks.client).toHaveBeenCalledOnce();
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('void_match_result_v1', expect.objectContaining({ p_tournament_id: T, p_match_id: M, p_revision: 7 }));
    expect(mocks.revalidate.mock.calls).toEqual([[`/board/${T}`, 'layout'], [`/t/${T}`, 'layout']]);
    expect(mocks.sweep).toHaveBeenCalledExactlyOnceWith(T);
    expect(mocks.user.mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[0]);
  });
  it('does not revalidate or sweep after a refusal', async () => {
    mocks.rpc.mockResolvedValue({ data: { version: 1, ok: false, code: 'not_owner' }, error: null });
    expect(await voidBoardResult(T, expected, 7)).toEqual({ ok: false, code: 'not_owner' });
    expect(mocks.revalidate).not.toHaveBeenCalled(); expect(mocks.sweep).not.toHaveBeenCalled();
  });
  it.each([
    ['bad tournament id', 'x', expected, 7],
    ['bad match id', T, { ...expected, id: 'x' }, 7],
    ['expected for another tournament', T, { ...expected, tournamentId: M }, 7],
    ['missing expected', T, null, 7],
    ['negative revision', T, expected, -1],
    ['fractional revision', T, expected, 1.5],
  ])('rejects %s before creating a client', async (_label, tournamentId, exp, revision) => {
    expect(await voidBoardResult(tournamentId as string, exp as VoidExpected, revision as number)).toEqual({ ok: false, code: 'invalid_payload' });
    expect(mocks.client).not.toHaveBeenCalled(); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('never calls the RPC when authentication fails', async () => {
    mocks.user.mockRejectedValue(new Error('redirect'));
    await expect(voidBoardResult(T, expected, 7)).rejects.toThrow('redirect');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('maps a client failure to unknown', async () => {
    mocks.client.mockRejectedValue(new Error('cookies'));
    expect(await voidBoardResult(T, expected, 7)).toEqual({ ok: false, code: 'unknown' });
  });
});
