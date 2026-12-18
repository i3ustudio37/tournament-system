import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import { createClient } from '@/lib/supabase/server';

import {
  parseRosterConfirmedField,
  readRosterConfirmationRows,
  readRosterConfirmations,
  readSetRosterConfirmationResponse,
  rosterConfirmedFor,
  ROSTER_CONFIRM_ERROR,
  ROSTER_INVALID_REQUEST_ERROR,
  ROSTER_NO_TEAMS_ERROR,
  ROSTER_NOT_FOUND_ERROR,
  ROSTER_UNCONFIRM_ERROR,
  setRosterConfirmationAtomically,
  UNREADABLE_ROSTER_CONFIRMATIONS,
} from './roster-confirmation';

const TOURNAMENT_ID = '11111111-1111-4111-8111-111111111111';
const DIVISION_A = '22222222-2222-4222-8222-222222222222';
const DIVISION_B = '33333333-3333-4333-8333-333333333333';

const ROW_A = { division_id: DIVISION_A, confirmed_at: '2026-11-21T08:00:00+00:00', legacy: false };
const ROW_B = { division_id: DIVISION_B, confirmed_at: '2026-11-01T00:00:00+00:00', legacy: true };

/** A `from().select().eq()` chain that records every call. */
function readClient(result: { data: unknown; error: unknown } | Error) {
  const eq = vi.fn(() => (result instanceof Error ? Promise.reject(result) : Promise.resolve(result)));
  const select = vi.fn((columns: string) => ({ columns, eq }));
  const from = vi.fn(() => ({ select }));
  return { client: { from }, from, select, eq };
}

beforeEach(() => {
  vi.mocked(createClient).mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('readRosterConfirmations (SR1, SR11)', () => {
  it('selects only division_id, confirmed_at, legacy of this tournament and maps the rows', async () => {
    const chain = readClient({ data: [ROW_A, ROW_B], error: null });
    vi.mocked(createClient).mockResolvedValue(chain.client as never);

    await expect(readRosterConfirmations(TOURNAMENT_ID)).resolves.toEqual({
      readable: true,
      confirmations: [
        { divisionId: DIVISION_A, confirmedAt: ROW_A.confirmed_at, legacy: false },
        { divisionId: DIVISION_B, confirmedAt: ROW_B.confirmed_at, legacy: true },
      ],
    });
    expect(chain.from).toHaveBeenCalledWith('division_roster_confirmations');
    expect(chain.select).toHaveBeenCalledWith('division_id, confirmed_at, legacy');
    expect(chain.select.mock.calls[0]?.[0]).not.toContain('confirmed_by');
    expect(chain.eq).toHaveBeenCalledWith('tournament_id', TOURNAMENT_ID);
  });

  it('uses a client passed in instead of creating one', async () => {
    const chain = readClient({ data: [], error: null });

    await expect(readRosterConfirmations(TOURNAMENT_ID, chain.client as never)).resolves.toEqual({
      readable: true,
      confirmations: [],
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it('returns unreadable, never throws, when the table does not exist yet (migration not applied)', async () => {
    const chain = readClient({ data: null, error: { code: '42P01', message: 'relation does not exist' } });
    vi.mocked(createClient).mockResolvedValue(chain.client as never);

    await expect(readRosterConfirmations(TOURNAMENT_ID)).resolves.toBe(UNREADABLE_ROSTER_CONFIRMATIONS);
  });

  it('returns unreadable on a PostgREST schema-cache miss', async () => {
    const chain = readClient({ data: null, error: { code: 'PGRST205', message: 'Could not find the table' } });
    vi.mocked(createClient).mockResolvedValue(chain.client as never);

    await expect(readRosterConfirmations(TOURNAMENT_ID)).resolves.toEqual({ readable: false, confirmations: [] });
  });

  it('returns unreadable when the query rejects or the client cannot be created', async () => {
    const chain = readClient(new Error('network down'));
    vi.mocked(createClient).mockResolvedValue(chain.client as never);
    await expect(readRosterConfirmations(TOURNAMENT_ID)).resolves.toBe(UNREADABLE_ROSTER_CONFIRMATIONS);

    vi.mocked(createClient).mockRejectedValue(new Error('cookies unavailable'));
    await expect(readRosterConfirmations(TOURNAMENT_ID)).resolves.toBe(UNREADABLE_ROSTER_CONFIRMATIONS);
  });

  it('does not query with an id that is not a UUID', async () => {
    await expect(readRosterConfirmations('not-a-uuid')).resolves.toBe(UNREADABLE_ROSTER_CONFIRMATIONS);
    await expect(readRosterConfirmations('')).resolves.toBe(UNREADABLE_ROSTER_CONFIRMATIONS);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('treats null data without an error as unreadable', async () => {
    const chain = readClient({ data: null, error: null });
    vi.mocked(createClient).mockResolvedValue(chain.client as never);

    await expect(readRosterConfirmations(TOURNAMENT_ID)).resolves.toBe(UNREADABLE_ROSTER_CONFIRMATIONS);
  });
});

describe('readRosterConfirmationRows', () => {
  it('rejects the whole batch when any row has another shape', () => {
    expect(readRosterConfirmationRows([ROW_A, { ...ROW_B, confirmed_by: 'x' }])).toBe(UNREADABLE_ROSTER_CONFIRMATIONS);
    expect(readRosterConfirmationRows([{ division_id: DIVISION_A, confirmed_at: ROW_A.confirmed_at }])).toBe(
      UNREADABLE_ROSTER_CONFIRMATIONS,
    );
    expect(readRosterConfirmationRows([{ ...ROW_A, division_id: 'abc' }])).toBe(UNREADABLE_ROSTER_CONFIRMATIONS);
    expect(readRosterConfirmationRows([{ ...ROW_A, confirmed_at: '' }])).toBe(UNREADABLE_ROSTER_CONFIRMATIONS);
    expect(readRosterConfirmationRows([{ ...ROW_A, confirmed_at: null }])).toBe(UNREADABLE_ROSTER_CONFIRMATIONS);
    expect(readRosterConfirmationRows([{ ...ROW_A, legacy: 'false' }])).toBe(UNREADABLE_ROSTER_CONFIRMATIONS);
    expect(readRosterConfirmationRows([null])).toBe(UNREADABLE_ROSTER_CONFIRMATIONS);
    expect(readRosterConfirmationRows({ 0: ROW_A })).toBe(UNREADABLE_ROSTER_CONFIRMATIONS);
    expect(readRosterConfirmationRows('[]')).toBe(UNREADABLE_ROSTER_CONFIRMATIONS);
  });

  it('accepts an empty list as readable with no confirmation', () => {
    expect(readRosterConfirmationRows([])).toEqual({ readable: true, confirmations: [] });
  });
});

describe('rosterConfirmedFor', () => {
  const state = readRosterConfirmationRows([ROW_A]);

  it('is true for a division with a row and false for one without', () => {
    expect(rosterConfirmedFor(state, DIVISION_A)).toBe(true);
    expect(rosterConfirmedFor(state, DIVISION_B)).toBe(false);
  });

  it('counts a legacy row as confirmed', () => {
    expect(rosterConfirmedFor(readRosterConfirmationRows([ROW_B]), DIVISION_B)).toBe(true);
  });

  it('is undefined (field left out) when the read failed', () => {
    expect(rosterConfirmedFor(UNREADABLE_ROSTER_CONFIRMATIONS, DIVISION_A)).toBeUndefined();
  });
});

describe('parseRosterConfirmedField', () => {
  it('accepts exactly the strings true and false', () => {
    expect(parseRosterConfirmedField('true')).toBe(true);
    expect(parseRosterConfirmedField('false')).toBe(false);
  });

  it.each([['TRUE'], ['1'], ['0'], ['on'], [''], [' true'], [null], [undefined], [true], [false]])(
    'rejects %j',
    (raw) => {
      expect(parseRosterConfirmedField(raw)).toBeNull();
    },
  );

  it('rejects a File', () => {
    expect(parseRosterConfirmedField(new File(['true'], 'x.txt'))).toBeNull();
  });
});

describe('readSetRosterConfirmationResponse (exact keys, fixed sentences)', () => {
  it('maps the exact two-key success that matches the request', () => {
    expect(readSetRosterConfirmationResponse({ ok: true, confirmed: true }, true)).toEqual({ ok: true, confirmed: true });
    expect(readSetRosterConfirmationResponse({ ok: true, confirmed: false }, false)).toEqual({ ok: true, confirmed: false });
  });

  it('refuses a success with another key set or a confirmed value other than the request', () => {
    expect(readSetRosterConfirmationResponse({ ok: true, confirmed: true, extra: 1 }, true)).toEqual({
      ok: false,
      error: ROSTER_CONFIRM_ERROR,
    });
    expect(readSetRosterConfirmationResponse({ ok: true }, true)).toEqual({ ok: false, error: ROSTER_CONFIRM_ERROR });
    expect(readSetRosterConfirmationResponse({ ok: true, confirmed: false }, true)).toEqual({
      ok: false,
      error: ROSTER_CONFIRM_ERROR,
    });
    expect(readSetRosterConfirmationResponse({ ok: true, confirmed: 'false' }, false)).toEqual({
      ok: false,
      error: ROSTER_UNCONFIRM_ERROR,
    });
  });

  it('maps the codes to fixed sentences', () => {
    expect(readSetRosterConfirmationResponse({ ok: false, code: 'not_found' }, true)).toEqual({
      ok: false,
      error: ROSTER_NOT_FOUND_ERROR,
    });
    expect(readSetRosterConfirmationResponse({ ok: false, code: 'not_found' }, false)).toEqual({
      ok: false,
      error: ROSTER_NOT_FOUND_ERROR,
    });
    expect(readSetRosterConfirmationResponse({ ok: false, code: 'no_teams' }, true)).toEqual({
      ok: false,
      error: ROSTER_NO_TEAMS_ERROR,
    });
    expect(readSetRosterConfirmationResponse({ ok: false, code: 'invalid_payload' }, true)).toEqual({
      ok: false,
      error: ROSTER_CONFIRM_ERROR,
    });
    expect(readSetRosterConfirmationResponse({ ok: false, code: 'invalid_payload' }, false)).toEqual({
      ok: false,
      error: ROSTER_UNCONFIRM_ERROR,
    });
    expect(readSetRosterConfirmationResponse({ ok: false, code: 'something_new' }, true)).toEqual({
      ok: false,
      error: ROSTER_CONFIRM_ERROR,
    });
  });

  it('never passes a database string through', () => {
    const leaked = readSetRosterConfirmationResponse({ ok: false, code: 'permission denied for table teams' }, true);
    expect(leaked).toEqual({ ok: false, error: ROSTER_CONFIRM_ERROR });
    expect(readSetRosterConfirmationResponse({ ok: false, code: 'not_found', message: 'x' }, true)).toEqual({
      ok: false,
      error: ROSTER_CONFIRM_ERROR,
    });
    expect(readSetRosterConfirmationResponse({ ok: false, code: 1 }, true)).toEqual({ ok: false, error: ROSTER_CONFIRM_ERROR });
  });

  it('refuses anything that is not an object with a boolean ok', () => {
    for (const raw of [null, undefined, 'ok', [], [{ ok: true, confirmed: true }], { ok: 'true', confirmed: true }]) {
      expect(readSetRosterConfirmationResponse(raw, true)).toEqual({ ok: false, error: ROSTER_CONFIRM_ERROR });
    }
  });
});

describe('setRosterConfirmationAtomically', () => {
  it('calls set_division_roster_confirmation_v1 with exactly the three arguments', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { ok: true, confirmed: true }, error: null });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);

    await expect(setRosterConfirmationAtomically(TOURNAMENT_ID, DIVISION_A, true)).resolves.toEqual({
      ok: true,
      confirmed: true,
    });
    expect(rpc.mock.calls).toEqual([
      ['set_division_roster_confirmation_v1', { p_tournament_id: TOURNAMENT_ID, p_division_id: DIVISION_A, p_confirmed: true }],
    ]);
  });

  it('cancels with p_confirmed false', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { ok: true, confirmed: false }, error: null });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);

    await expect(setRosterConfirmationAtomically(TOURNAMENT_ID, DIVISION_A, false)).resolves.toEqual({
      ok: true,
      confirmed: false,
    });
    expect(rpc).toHaveBeenCalledWith('set_division_roster_confirmation_v1', {
      p_tournament_id: TOURNAMENT_ID,
      p_division_id: DIVISION_A,
      p_confirmed: false,
    });
  });

  it('maps a transport error to the fixed sentence and never shows error.message', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: '42883', message: 'function public.set_division_roster_confirmation_v1 does not exist' },
    });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);

    const confirm = await setRosterConfirmationAtomically(TOURNAMENT_ID, DIVISION_A, true);
    expect(confirm).toEqual({ ok: false, error: ROSTER_CONFIRM_ERROR });
    const cancel = await setRosterConfirmationAtomically(TOURNAMENT_ID, DIVISION_A, false);
    expect(cancel).toEqual({ ok: false, error: ROSTER_UNCONFIRM_ERROR });
  });

  it('does not throw when the call rejects', async () => {
    vi.mocked(createClient).mockResolvedValue({ rpc: vi.fn().mockRejectedValue(new Error('boom')) } as never);

    await expect(setRosterConfirmationAtomically(TOURNAMENT_ID, DIVISION_A, true)).resolves.toEqual({
      ok: false,
      error: ROSTER_CONFIRM_ERROR,
    });
  });

  it('does not call the RPC with ids that are not UUIDs or a non-boolean', async () => {
    await expect(setRosterConfirmationAtomically('x', DIVISION_A, true)).resolves.toEqual({
      ok: false,
      error: ROSTER_NOT_FOUND_ERROR,
    });
    await expect(setRosterConfirmationAtomically(TOURNAMENT_ID, 'y', true)).resolves.toEqual({
      ok: false,
      error: ROSTER_NOT_FOUND_ERROR,
    });
    await expect(setRosterConfirmationAtomically(TOURNAMENT_ID, DIVISION_A, 'true' as never)).resolves.toEqual({
      ok: false,
      error: ROSTER_INVALID_REQUEST_ERROR,
    });
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe('interface strings (docs/ui-terms.md)', () => {
  const errors = [ROSTER_NO_TEAMS_ERROR, ROSTER_CONFIRM_ERROR, ROSTER_UNCONFIRM_ERROR, ROSTER_INVALID_REQUEST_ERROR];

  it('start with 無法 and use the formal retry wording', () => {
    for (const sentence of errors) expect(sentence.startsWith('無法')).toBe(true);
    for (const sentence of [ROSTER_CONFIRM_ERROR, ROSTER_UNCONFIRM_ERROR, ROSTER_INVALID_REQUEST_ERROR]) {
      expect(sentence).toContain('請稍後再試');
    }
  });

  it('avoid the words the term list replaces', () => {
    for (const sentence of [...errors, ROSTER_NOT_FOUND_ERROR]) {
      expect(sentence).not.toMatch(/你|您|還沒|再試一次|請重試|失敗/);
    }
  });

  it('reuse the authoriseDivision 404 sentence', () => {
    expect(ROSTER_NOT_FOUND_ERROR).toBe('找不到這場賽事，或賽事已刪除。');
  });
});
