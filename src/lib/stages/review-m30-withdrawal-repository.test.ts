import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
import { createClient } from '@/lib/supabase/server';
import { readWithdrawAdvancementResponse, withdrawAdvancementAtomically } from './repository';

const target = { tournamentId: 'tournament', divisionId: 'division', stageId: 'stage' };
const rpc = vi.fn();
const maybeSingle = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  maybeSingle.mockResolvedValue({ data: { id: target.tournamentId }, error: null });
  const eq = vi.fn();
  eq.mockReturnValue({ eq, maybeSingle });
  vi.mocked(createClient).mockResolvedValue({
    from: vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ eq }) }), rpc,
  } as never);
});

describe('M30 withdrawal repository', () => {
  it('accepts only the closed success response with the next revision', () => {
    expect(readWithdrawAdvancementResponse({ version: 1, ok: true, revision: 8 }, 7))
      .toEqual({ ok: true, revision: 8 });
  });
  it.each(['not_found', 'stale_revision', 'not_submitted', 'already_started', 'invalid_transaction_state'])(
    'accepts the documented failure %s', (code) => {
      expect(readWithdrawAdvancementResponse({ version: 1, ok: false, code }, 7)).toEqual({ ok: false, code });
    },
  );
  it.each([
    null, [], {}, { version: 2, ok: true, revision: 8 },
    { version: 1, ok: true, revision: '8' }, { version: 1, ok: true, revision: 7 },
    { version: 1, ok: true, revision: 8, extra: true },
    { version: 1, ok: false, code: 'other' },
    { version: 1, ok: false, code: 'not_found', revision: 8 },
    { version: 1, ok: 'true', revision: 8 },
  ])('rejects malformed RPC envelope %j', (raw) => {
    expect(readWithdrawAdvancementResponse(raw, 7)).toEqual({ ok: false, code: 'unknown' });
  });
  it('calls the exact RPC and parses its result', async () => {
    rpc.mockResolvedValue({ data: { version: 1, ok: true, revision: 8 }, error: null });
    expect(await withdrawAdvancementAtomically(target, 'owner', 7)).toEqual({ ok: true, revision: 8 });
    expect(rpc).toHaveBeenCalledWith('withdraw_advancement_v1', {
      p_tournament_id: target.tournamentId, p_target_stage_id: target.stageId, p_expected_revision: 7,
    });
  });
  it('rejects a non-owner without calling RPC', async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });
    expect(await withdrawAdvancementAtomically(target, 'other', 7)).toEqual({ ok: false, code: 'unknown' });
    expect(rpc).not.toHaveBeenCalled();
  });
  it.each([-1, 1.2, Number.MAX_SAFE_INTEGER, NaN])('rejects invalid revision %s', async (revision) => {
    expect(await withdrawAdvancementAtomically(target, 'owner', revision)).toEqual({ ok: false, code: 'unknown' });
    expect(rpc).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
  });
  it('treats RPC transport failures as errors', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'error', message: 'failed' } });
    expect(await withdrawAdvancementAtomically(target, 'owner', 7)).toEqual({ ok: false, code: 'unknown' });
    rpc.mockRejectedValueOnce(new Error('network'));
    expect(await withdrawAdvancementAtomically(target, 'owner', 7)).toEqual({ ok: false, code: 'unknown' });
    vi.restoreAllMocks();
  });
});
