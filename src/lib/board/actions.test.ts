import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ user: vi.fn(), detail: vi.fn(), revision: vi.fn(), apply: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.user }));
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: mocks.detail }));
vi.mock('@/lib/stages/repository', () => ({ readScheduleRevision: mocks.revision }));
vi.mock('@/lib/calls/repository', () => ({ applyMatchCalls: mocks.apply, cancelMatchCall: vi.fn(), moveMatchCall: vi.fn() }));
vi.mock('@/lib/board/live-buffer-repository', () => ({
  readLiveBufferContext: vi.fn(async () => ({ board: { revision: 23, matches: [], courts: [] }, finished: [], teamNames: new Map() })),
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
import { applyCalls } from '@/app/(board)/board/[id]/actions';
import { applyCallsForm, moveCalledForm } from './forms';
const tournament = '10000000-0000-4000-8000-000000000000';
const a = '20000000-0000-4000-8000-000000000000', b = '30000000-0000-4000-8000-000000000000';
const form = () => applyCallsForm(tournament, { calls: [{ match_id: a, court_no: 3 }], moves: [{ match_id: b, court_no: 9 }] });
beforeEach(() => {
  vi.clearAllMocks(); mocks.user.mockResolvedValue({ id: 'owner' }); mocks.detail.mockResolvedValue({ id: tournament }); mocks.revision.mockResolvedValue(23); mocks.apply.mockResolvedValue({ ok: true, revision: 24 });
});
describe('applyCalls owner-only boundary', () => {
  it('authenticates and checks ownership before reading revision or writing', async () => {
    mocks.detail.mockResolvedValue(null);
    expect(await applyCalls(form())).toEqual({ ok: false, code: 'not_found' });
    expect(mocks.user).toHaveBeenCalledOnce(); expect(mocks.detail).toHaveBeenCalledWith(tournament, 'owner');
    expect(mocks.revision).not.toHaveBeenCalled(); expect(mocks.apply).not.toHaveBeenCalled();
  });
  it('uses the current server revision and applies both arrays in one RPC, then revalidates all three pages', async () => {
    const f = form(); f.set('expectedRevision', '999');
    expect(await applyCalls(f)).toEqual({ ok: true, revision: 24 });
    expect(mocks.apply).toHaveBeenCalledExactlyOnceWith(tournament, 23, [{ matchId: a, courtNo: 3 }], [{ matchId: b, courtNo: 9 }]);
    expect(mocks.revalidate.mock.calls.map((c) => c[0])).toEqual([`/board/${tournament}`, `/t/${tournament}/schedule`]);
  });
  it('called-panel move sends no calls and exactly one move through the same RPC', async () => {
    await applyCalls(moveCalledForm(tournament, a, 9));
    expect(mocks.apply).toHaveBeenCalledExactlyOnceWith(tournament, 23, [], [{ matchId: a, courtNo: 9 }]);
  });
  it('rejects malformed combined payload before reading revision', async () => {
    const f = form(); f.set('moves', JSON.stringify([{ match_id: a, court_no: 9 }]));
    expect(await applyCalls(f)).toEqual({ ok: false, code: 'invalid_payload' });
    expect(mocks.revision).not.toHaveBeenCalled(); expect(mocks.apply).not.toHaveBeenCalled();
  });
  it.each(['conflicts', 'stale_revision'] as const)('returns %s without revalidating or splitting the transaction', async (code) => {
    const failure = code === 'conflicts' ? { ok: false, code, conflicts: [{ kind: 'move', matchId: b, courtNo: 9, reasons: ['court_busy'] }] } : { ok: false, code };
    mocks.apply.mockResolvedValue(failure);
    expect(await applyCalls(form())).toEqual(failure);
    expect(mocks.revalidate).not.toHaveBeenCalled(); expect(mocks.apply).toHaveBeenCalledOnce();
  });
});
