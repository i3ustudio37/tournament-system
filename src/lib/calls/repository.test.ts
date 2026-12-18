import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
import { createClient } from '@/lib/supabase/server';
import {
  applyMatchCalls, callMatches, cancelMatchCall, listCourtDisables, listMatchCalls, moveMatchCall, readCallMatchesResponse,
  readSetCourtDisabledResponse, setCourtDisabled,
} from './repository';

const id = 'f3200000-0000-4000-8000-000000000001';
const success = { version: 1, ok: true, code: 'applied', revision: 8 };
const rpc = vi.fn();
const range = vi.fn();
const eq = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  eq.mockReturnValue({ order: vi.fn().mockReturnValue({ range }) });
  vi.mocked(createClient).mockResolvedValue({
    rpc, from: vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ eq }) }),
  } as never);
  rpc.mockResolvedValue({ data: success, error: null });
});

describe('M32 call repository', () => {
  it('accepts a next revision; only move may return an unchanged revision', () => {
    expect(readCallMatchesResponse(success, 7)).toEqual({ ok: true, revision: 8 });
    const same = { ...success, revision: 7 };
    expect(readCallMatchesResponse(same, 7)).toEqual({ ok: false, code: 'unknown' });
    expect(readCallMatchesResponse(same, 7, true)).toEqual({ ok: true, revision: 7 });
  });
  it('maps all conflict details', () => {
    expect(readCallMatchesResponse({ version: 1, ok: false, code: 'conflicts',
      conflicts: [{ match_id: id, court_no: 2, reasons: ['court_busy', 'team_busy'] }] }, 7))
      .toEqual({ ok: false, code: 'conflicts', conflicts: [{ matchId: id, courtNo: 2, reasons: ['court_busy', 'team_busy'] }] });
  });
  it.each(['not_found', 'not_called', 'invalid_payload', 'invalid_transaction_state',
    'stale_revision', 'court_not_allocated', 'court_unavailable', 'court_busy'])(
    'accepts %s', (code) => expect(readCallMatchesResponse({ version: 1, ok: false, code }, 7))
      .toEqual({ ok: false, code }),
  );
  it.each([null, [], {}, { ...success, version: 2 }, { ...success, revision: '8' },
    { ...success, revision: 9 }, { ...success, extra: true },
    { version: 1, ok: false, code: 'future' },
    { version: 1, ok: false, code: 'stale_revision', revision: 8 },
    { version: 1, ok: false, code: 'conflicts', conflicts: [] },
    { version: 1, ok: false, code: 'conflicts', conflicts: [{ match_id: id, court_no: 2, reasons: ['future'] }] },
    { version: 1, ok: false, code: 'conflicts', conflicts: [{ match_id: id, court_no: 1.5, reasons: ['court_busy'] }] },
  ])('rejects malformed or unknown response %j', (raw) => {
    expect(readCallMatchesResponse(raw, 7)).toEqual({ ok: false, code: 'unknown' });
  });
  it('sends only the call payload allowlist', async () => {
    expect(await callMatches('t', 7, [{ matchId: id, courtNo: 2 }])).toEqual({ ok: true, revision: 8 });
    expect(rpc).toHaveBeenCalledWith('call_matches_v1', {
      p_tournament_id: 't', p_expected_revision: 7, p_calls: [{ match_id: id, court_no: 2 }],
    });
  });
  it('applies calls and moves together, including unchanged moves', async () => {
    expect(await applyMatchCalls('t', 7, [{ matchId: id, courtNo: 5 }], [{ matchId: 'm', courtNo: 3 }]))
      .toEqual({ ok: true, revision: 8 });
    expect(rpc).toHaveBeenLastCalledWith('apply_match_calls_v1', {
      p_tournament_id: 't', p_expected_revision: 7,
      p_calls: [{ match_id: id, court_no: 5 }], p_moves: [{ match_id: 'm', court_no: 3 }],
    });
    rpc.mockResolvedValueOnce({ data: { ...success, revision: 7 }, error: null });
    expect(await applyMatchCalls('t', 7, [], [{ matchId: id, courtNo: 5 }])).toEqual({ ok: true, revision: 7 });
  });
  it.each(['call', 'move'] as const)('preserves %s conflict kind', async (kind) => {
    rpc.mockResolvedValueOnce({ data: { version: 1, ok: false, code: 'conflicts',
      conflicts: [{ match_id: id, court_no: 3, kind, reasons: ['not_called'] }] }, error: null });
    expect(await applyMatchCalls('t', 7, [], [{ matchId: id, courtNo: 3 }])).toEqual({
      ok: false, code: 'conflicts', conflicts: [{ matchId: id, courtNo: 3, kind, reasons: ['not_called'] }],
    });
  });
  it.each(['future', null, 1])('rejects unknown conflict kind %j', async (kind) => {
    rpc.mockResolvedValueOnce({ data: { version: 1, ok: false, code: 'conflicts',
      conflicts: [{ match_id: id, court_no: 3, kind, reasons: ['court_busy'] }] }, error: null });
    expect(await applyMatchCalls('t', 7, [], [{ matchId: id, courtNo: 3 }])).toEqual({ ok: false, code: 'unknown' });
  });
  it('wraps cancel and move, including no-op move', async () => {
    expect(await cancelMatchCall('t', 7, id)).toEqual({ ok: true, revision: 8 });
    expect(rpc).toHaveBeenLastCalledWith('cancel_match_call_v1', {
      p_tournament_id: 't', p_expected_revision: 7, p_match_id: id,
    });
    rpc.mockResolvedValue({ data: { ...success, revision: 7 }, error: null });
    expect(await moveMatchCall('t', 7, id, 2)).toEqual({ ok: true, revision: 7 });
    expect(rpc).toHaveBeenLastCalledWith('move_match_call_v1', {
      p_tournament_id: 't', p_expected_revision: 7, p_match_id: id, p_court_no: 2,
    });
  });
  it.each([-1, 1.5, NaN, Number.MAX_SAFE_INTEGER])('rejects invalid revision %s before writing', async (revision) => {
    expect(await cancelMatchCall('t', revision, id)).toEqual({ ok: false, code: 'unknown' });
    expect(createClient).not.toHaveBeenCalled();
  });
  it('handles transport errors', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'failed', message: 'failed' } });
    expect(await cancelMatchCall('t', 7, id)).toEqual({ ok: false, code: 'unknown' });
    rpc.mockRejectedValueOnce(new Error('network'));
    expect(await moveMatchCall('t', 7, id, 2)).toEqual({ ok: false, code: 'unknown' });
  });
  it('reads owner-visible calls with pagination and maps snake case', async () => {
    const row = { match_id: id, tournament_id: 't', division_id: 'd', court_no: 2,
      original_court_no: 1, batch_id: 'batch', called_at: 'time', called_by: 'owner' };
    range.mockResolvedValueOnce({ data: Array(1000).fill(row), error: null })
      .mockResolvedValueOnce({ data: [row], error: null });
    const calls = await listMatchCalls('t');
    expect(calls).toHaveLength(1001);
    expect(calls[1000]).toEqual({ matchId: id, tournamentId: 't', divisionId: 'd', courtNo: 2,
      originalCourtNo: 1, batchId: 'batch', calledAt: 'time', calledBy: 'owner' });
    expect(eq).toHaveBeenCalledWith('tournament_id', 't');
    expect(range.mock.calls).toEqual([[0, 999], [1000, 1999]]);
  });
  it('returns empty for RLS-hidden calls and reports read failure', async () => {
    range.mockResolvedValueOnce({ data: [], error: null });
    expect(await listMatchCalls('t')).toEqual([]);
    range.mockResolvedValueOnce({ data: null, error: { message: 'failure' } });
    await expect(listMatchCalls('t')).rejects.toThrow('無法讀取叫場資料。');
  });
});

describe('M33 court disable repository', () => {
  const ok = { version: 1, ok: true, code: 'ok', revision: 8 };
  it('accepts only the exact success with revision +1', () => {
    expect(readSetCourtDisabledResponse(ok, 7)).toEqual({ ok: true, revision: 8 });
    expect(readSetCourtDisabledResponse({ ...ok, revision: 7 }, 7)).toEqual({ ok: false, code: 'unknown' });
    expect(readSetCourtDisabledResponse({ ...ok, revision: 9 }, 7)).toEqual({ ok: false, code: 'unknown' });
    expect(readSetCourtDisabledResponse({ ...ok, code: 'applied' }, 7)).toEqual({ ok: false, code: 'unknown' });
    expect(readSetCourtDisabledResponse({ ...ok, extra: 1 }, 7)).toEqual({ ok: false, code: 'unknown' });
  });
  it.each(['no_change', 'not_found', 'invalid_payload', 'invalid_transaction_state', 'stale_revision', 'court_not_found'])(
    'accepts %s with exact keys only', (code) => {
      expect(readSetCourtDisabledResponse({ version: 1, ok: false, code }, 7)).toEqual({ ok: false, code });
      expect(readSetCourtDisabledResponse({ version: 1, ok: false, code, match_id: id }, 7)).toEqual({ ok: false, code: 'unknown' });
    },
  );
  it('only court_occupied carries a match_id, which must be a UUID', () => {
    expect(readSetCourtDisabledResponse({ version: 1, ok: false, code: 'court_occupied', match_id: id }, 7))
      .toEqual({ ok: false, code: 'court_occupied', matchId: id });
    expect(readSetCourtDisabledResponse({ version: 1, ok: false, code: 'court_occupied' }, 7)).toEqual({ ok: false, code: 'unknown' });
    expect(readSetCourtDisabledResponse({ version: 1, ok: false, code: 'court_occupied', match_id: 'x' }, 7)).toEqual({ ok: false, code: 'unknown' });
    expect(readSetCourtDisabledResponse({ version: 1, ok: false, code: 'court_occupied', match_id: id, extra: 1 }, 7))
      .toEqual({ ok: false, code: 'unknown' });
  });
  it.each([null, [], {}, { ...ok, version: 2 }, { version: 1, ok: false, code: 'court_unavailable' },
    { version: 1, ok: false, code: 'court_disabled' }, { version: 1, ok: false, code: 'conflicts', conflicts: [] }])(
    'rejects malformed or foreign response %j', (raw) => {
      expect(readSetCourtDisabledResponse(raw, 7)).toEqual({ ok: false, code: 'unknown' });
    },
  );
  it('sends exactly the four RPC arguments', async () => {
    rpc.mockResolvedValueOnce({ data: ok, error: null });
    expect(await setCourtDisabled('t', 7, 3, true)).toEqual({ ok: true, revision: 8 });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('set_court_disabled_v1', {
      p_tournament_id: 't', p_expected_revision: 7, p_court_no: 3, p_disabled: true,
    });
  });
  it.each([[-1, 3], [1.5, 3], [Number.MAX_SAFE_INTEGER, 3], [7, 0], [7, 1.5], [7, 2147483648]])(
    'rejects revision %s / court %s before writing', async (revision, courtNo) => {
      expect(await setCourtDisabled('t', revision, courtNo, false)).toEqual({ ok: false, code: 'unknown' });
      expect(createClient).not.toHaveBeenCalled();
    },
  );
  it('handles transport errors as unknown', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'ZC001', message: 'court_disabled' } });
    expect(await setCourtDisabled('t', 7, 3, true)).toEqual({ ok: false, code: 'unknown' });
    rpc.mockRejectedValueOnce(new Error('network'));
    expect(await setCourtDisabled('t', 7, 3, true)).toEqual({ ok: false, code: 'unknown' });
  });
  it('lists disabled court numbers with pagination, scoped by tournament', async () => {
    range.mockResolvedValueOnce({ data: Array(1000).fill({ court_no: 2 }), error: null })
      .mockResolvedValueOnce({ data: [{ court_no: 5 }], error: null });
    const courts = await listCourtDisables('t');
    expect(courts).toHaveLength(1001);
    expect(courts[1000]).toBe(5);
    expect(eq).toHaveBeenCalledWith('tournament_id', 't');
    expect(range.mock.calls).toEqual([[0, 999], [1000, 1999]]);
  });
  it('returns empty for RLS-hidden rows and reports read failure', async () => {
    range.mockResolvedValueOnce({ data: [], error: null });
    expect(await listCourtDisables('t')).toEqual([]);
    range.mockResolvedValueOnce({ data: null, error: { message: 'failure' } });
    await expect(listCourtDisables('t')).rejects.toThrow('無法讀取場地停用資料。');
  });
});
