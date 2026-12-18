import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ user: vi.fn(), detail: vi.fn(), revision: vi.fn(), disable: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.user }));
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: mocks.detail }));
vi.mock('@/lib/stages/repository', () => ({ readScheduleRevision: mocks.revision }));
vi.mock('@/lib/calls/repository', () => ({
  applyMatchCalls: vi.fn(), cancelMatchCall: vi.fn(), setCourtDisabled: mocks.disable,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
import { setCourtDisabled } from '@/app/(board)/board/[id]/actions';
import { courtDisableForm, courtDisableState, parseCourtDisable } from './court-disable';

const tournament = '10000000-0000-4000-8000-000000000000';
const match = '20000000-0000-4000-8000-000000000000';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.user.mockResolvedValue({ id: 'owner' }); mocks.detail.mockResolvedValue({ id: tournament });
  mocks.revision.mockResolvedValue(23); mocks.disable.mockResolvedValue({ ok: true, revision: 24 });
});

describe('court disable form', () => {
  it('round-trips court and target state', () => {
    expect(parseCourtDisable(courtDisableForm(tournament, 11, true))).toEqual({ courtNo: 11, disabled: true });
    expect(parseCourtDisable(courtDisableForm(tournament, 1, false))).toEqual({ courtNo: 1, disabled: false });
  });
  it.each([['0', '1'], ['-1', '1'], ['1.5', '1'], ['01', '1'], ['2147483648', '1'], ['', '1'], ['3', 'true'], ['3', ''], [null, '1'], ['3', null]])(
    'rejects court %j / disabled %j', (court, disabled) => {
      const form = new FormData();
      if (court !== null) form.set('courtNo', court);
      if (disabled !== null) form.set('disabled', disabled);
      expect(parseCourtDisable(form)).toBeNull();
    },
  );
});

describe('court disable messages', () => {
  it('treats no_change as already done and keeps the occupant for the swap step', () => {
    expect(courtDisableState({ ok: true, revision: 24 })).toEqual({ ok: true, code: 'ok', revision: 24, matchId: null, error: null });
    expect(courtDisableState({ ok: false, code: 'no_change' })).toEqual({ ok: true, code: 'no_change', revision: null, matchId: null, error: null });
    expect(courtDisableState({ ok: false, code: 'court_occupied', matchId: match }))
      .toEqual({ ok: false, code: 'court_occupied', matchId: match, error: '這個場地有已叫場或進行中的比賽，請先把比賽換到別的場地。' });
  });
  it.each(['not_found', 'invalid_payload', 'invalid_transaction_state', 'stale_revision', 'court_not_found', 'unknown'] as const)(
    'gives %s a message and no match id', (code) => {
      const state = courtDisableState({ ok: false, code });
      expect(state).toMatchObject({ ok: false, code, matchId: null });
      expect(state.error).toEqual(expect.any(String));
    },
  );
});

describe('setCourtDisabled owner-only boundary', () => {
  it('authenticates and checks ownership before reading revision or writing', async () => {
    mocks.detail.mockResolvedValue(null);
    expect(await setCourtDisabled(courtDisableForm(tournament, 3, true))).toMatchObject({ ok: false, code: 'not_found' });
    expect(mocks.user).toHaveBeenCalledOnce(); expect(mocks.detail).toHaveBeenCalledWith(tournament, 'owner');
    expect(mocks.revision).not.toHaveBeenCalled(); expect(mocks.disable).not.toHaveBeenCalled();
  });
  it('rejects a malformed tournament id without looking it up', async () => {
    const form = courtDisableForm('not-a-uuid', 3, true);
    expect(await setCourtDisabled(form)).toMatchObject({ ok: false, code: 'not_found' });
    expect(mocks.detail).not.toHaveBeenCalled(); expect(mocks.disable).not.toHaveBeenCalled();
  });
  it('rejects a malformed court before reading revision', async () => {
    const form = courtDisableForm(tournament, 3, true); form.set('courtNo', '0');
    expect(await setCourtDisabled(form)).toMatchObject({ ok: false, code: 'invalid_payload' });
    expect(mocks.revision).not.toHaveBeenCalled(); expect(mocks.disable).not.toHaveBeenCalled();
  });
  it('uses the server revision, writes once and revalidates on success', async () => {
    const form = courtDisableForm(tournament, 3, true); form.set('expectedRevision', '999');
    expect(await setCourtDisabled(form)).toEqual({ ok: true, code: 'ok', revision: 24, matchId: null, error: null });
    expect(mocks.disable).toHaveBeenCalledExactlyOnceWith(tournament, 23, 3, true);
    expect(mocks.revalidate.mock.calls.map((c) => c[0])).toEqual([`/board/${tournament}`, `/t/${tournament}/schedule`]);
  });
  it('returns court_occupied with the occupant and does not revalidate', async () => {
    mocks.disable.mockResolvedValue({ ok: false, code: 'court_occupied', matchId: match });
    expect(await setCourtDisabled(courtDisableForm(tournament, 3, true))).toMatchObject({ ok: false, code: 'court_occupied', matchId: match });
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
  it('enables with disabled=false', async () => {
    await setCourtDisabled(courtDisableForm(tournament, 4, false));
    expect(mocks.disable).toHaveBeenCalledExactlyOnceWith(tournament, 23, 4, false);
  });
});
