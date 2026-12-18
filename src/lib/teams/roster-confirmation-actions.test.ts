import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getTournamentDetail: vi.fn(),
  listDivisionTargets: vi.fn(),
  requireUser: vi.fn(),
  revalidatePath: vi.fn(),
  setRosterConfirmationAtomically: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listDivisionTargets: mocks.listDivisionTargets,
}));
vi.mock('@/lib/teams/roster-confirmation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/teams/roster-confirmation')>()),
  setRosterConfirmationAtomically: mocks.setRosterConfirmationAtomically,
}));

import * as actions from '@/app/(app)/t/[id]/teams/confirmation-actions';
import { setRosterConfirmation } from '@/app/(app)/t/[id]/teams/confirmation-actions';
import {
  ROSTER_CONFIRM_ERROR,
  ROSTER_INVALID_REQUEST_ERROR,
  ROSTER_NO_TEAMS_ERROR,
  ROSTER_NOT_FOUND_ERROR,
  ROSTER_UNCONFIRM_ERROR,
  type RosterConfirmationActionState,
} from '@/lib/teams/roster-confirmation';
import type { DivisionRosterTarget, TournamentDetail } from '@/lib/teams/repository';

const OWNER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TOURNAMENT_ID = '11111111-1111-4111-8111-111111111111';
const DIVISION_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_DIVISION_ID = '33333333-3333-4333-8333-333333333333';

const DETAIL: TournamentDetail = {
  id: TOURNAMENT_ID,
  name: '秋季公開賽',
  venue: null,
  publicSlug: 'autumn-open',
  isPublic: false,
  publishedAt: null,
  createdAt: '2026-09-24T00:00:00.000Z',
  teamCount: 2,
  stageCount: 0,
  units: {},
};

const DIVISION: DivisionRosterTarget = { id: DIVISION_ID, name: '公開組', divisionOrder: 1, stageCount: 0 };

const INITIAL: RosterConfirmationActionState = { error: null, savedAt: null, confirmed: null };

function form(fields: Record<string, string | File | undefined>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) data.append(key, value);
  }
  return data;
}

function validForm(confirmed: string | File | undefined = 'true'): FormData {
  return form({ tournamentId: TOURNAMENT_ID, divisionId: DIVISION_ID, confirmed });
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.requireUser.mockResolvedValue({ id: OWNER_ID });
  mocks.getTournamentDetail.mockResolvedValue(DETAIL);
  mocks.listDivisionTargets.mockResolvedValue([DIVISION]);
  mocks.setRosterConfirmationAtomically.mockImplementation(async (_t: string, _d: string, confirmed: boolean) => ({
    ok: true,
    confirmed,
  }));
});

describe('confirmation-actions module', () => {
  it('exports only setRosterConfirmation', () => {
    expect(Object.keys(actions)).toEqual(['setRosterConfirmation']);
  });
});

describe('setRosterConfirmation (SR9)', () => {
  it('confirms through the trusted ids and revalidates the roster paths', async () => {
    const result = await setRosterConfirmation(INITIAL, validForm('true'));

    expect(result.error).toBeNull();
    expect(result.confirmed).toBe(true);
    expect(typeof result.savedAt).toBe('number');
    expect(mocks.requireUser).toHaveBeenCalledTimes(1);
    expect(mocks.getTournamentDetail).toHaveBeenCalledWith(TOURNAMENT_ID, OWNER_ID);
    expect(mocks.listDivisionTargets).toHaveBeenCalledWith(TOURNAMENT_ID);
    expect(mocks.setRosterConfirmationAtomically).toHaveBeenCalledWith(TOURNAMENT_ID, DIVISION_ID, true);
    expect(mocks.revalidatePath.mock.calls).toEqual([
      [`/t/${TOURNAMENT_ID}/d/${DIVISION_ID}/teams`],
      [`/t/${TOURNAMENT_ID}/teams`],
      [`/t/${TOURNAMENT_ID}`],
      ['/'],
    ]);
  });

  it('cancels with the string false', async () => {
    const result = await setRosterConfirmation(INITIAL, validForm('false'));

    expect(result).toMatchObject({ error: null, confirmed: false });
    expect(mocks.setRosterConfirmationAtomically).toHaveBeenCalledWith(TOURNAMENT_ID, DIVISION_ID, false);
  });

  it('works on a published tournament (no publish check)', async () => {
    mocks.getTournamentDetail.mockResolvedValue({ ...DETAIL, isPublic: true, publishedAt: '2026-11-20T00:00:00.000Z' });

    await expect(setRosterConfirmation(INITIAL, validForm('true'))).resolves.toMatchObject({ error: null, confirmed: true });
  });

  it('lets a signed-out request fail in requireUser before reading anything', async () => {
    mocks.requireUser.mockRejectedValue(new Error('NEXT_REDIRECT'));

    await expect(setRosterConfirmation(INITIAL, validForm('true'))).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.getTournamentDetail).not.toHaveBeenCalled();
    expect(mocks.setRosterConfirmationAtomically).not.toHaveBeenCalled();
  });

  it.each([
    ['a missing tournament id', { divisionId: DIVISION_ID, confirmed: 'true' }],
    ['a missing division id', { tournamentId: TOURNAMENT_ID, confirmed: 'true' }],
    ['a malformed tournament id', { tournamentId: 'abc', divisionId: DIVISION_ID, confirmed: 'true' }],
    ['a malformed division id', { tournamentId: TOURNAMENT_ID, divisionId: '../x', confirmed: 'true' }],
  ])('returns the 404 sentence for %s without any read', async (_label, fields) => {
    const result = await setRosterConfirmation(INITIAL, form(fields));

    expect(result).toEqual({ error: ROSTER_NOT_FOUND_ERROR, savedAt: null, confirmed: null });
    expect(mocks.getTournamentDetail).not.toHaveBeenCalled();
    expect(mocks.setRosterConfirmationAtomically).not.toHaveBeenCalled();
  });

  it.each([['TRUE'], ['1'], ['on'], [''], [undefined]])(
    'accepts only the strings true/false for confirmed (got %j)',
    async (confirmed) => {
      const result = await setRosterConfirmation(
        INITIAL,
        form({ tournamentId: TOURNAMENT_ID, divisionId: DIVISION_ID, confirmed }),
      );

      expect(result).toEqual({ error: ROSTER_INVALID_REQUEST_ERROR, savedAt: null, confirmed: null });
      expect(mocks.setRosterConfirmationAtomically).not.toHaveBeenCalled();
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
    },
  );

  it('refuses a File as confirmed', async () => {
    const result = await setRosterConfirmation(INITIAL, validForm(new File(['true'], 'confirmed.txt')));

    expect(result.error).toBe(ROSTER_INVALID_REQUEST_ERROR);
    expect(mocks.setRosterConfirmationAtomically).not.toHaveBeenCalled();
  });

  it('returns the 404 sentence for a tournament that is not the user’s', async () => {
    mocks.getTournamentDetail.mockResolvedValue(null);

    const result = await setRosterConfirmation(INITIAL, validForm('true'));

    expect(result.error).toBe(ROSTER_NOT_FOUND_ERROR);
    expect(mocks.listDivisionTargets).not.toHaveBeenCalled();
    expect(mocks.setRosterConfirmationAtomically).not.toHaveBeenCalled();
  });

  it('returns the 404 sentence for a division of another tournament', async () => {
    mocks.listDivisionTargets.mockResolvedValue([{ ...DIVISION, id: OTHER_DIVISION_ID }]);

    const result = await setRosterConfirmation(INITIAL, validForm('true'));

    expect(result.error).toBe(ROSTER_NOT_FOUND_ERROR);
    expect(mocks.setRosterConfirmationAtomically).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('uses the ids re-read from the database, not the submitted spelling', async () => {
    const upper = TOURNAMENT_ID.toUpperCase();
    mocks.getTournamentDetail.mockResolvedValue(DETAIL);

    await setRosterConfirmation(INITIAL, form({ tournamentId: upper, divisionId: DIVISION_ID, confirmed: 'true' }));

    expect(mocks.listDivisionTargets).toHaveBeenCalledWith(TOURNAMENT_ID);
    expect(mocks.setRosterConfirmationAtomically).toHaveBeenCalledWith(TOURNAMENT_ID, DIVISION_ID, true);
  });

  it('turns a failed read into the fixed sentence for the requested direction', async () => {
    mocks.getTournamentDetail.mockRejectedValue(new Error('無法載入賽事資料。'));
    await expect(setRosterConfirmation(INITIAL, validForm('true'))).resolves.toEqual({
      error: ROSTER_CONFIRM_ERROR,
      savedAt: null,
      confirmed: null,
    });

    mocks.getTournamentDetail.mockResolvedValue(DETAIL);
    mocks.listDivisionTargets.mockRejectedValue(new Error('無法載入組別。'));
    await expect(setRosterConfirmation(INITIAL, validForm('false'))).resolves.toEqual({
      error: ROSTER_UNCONFIRM_ERROR,
      savedAt: null,
      confirmed: null,
    });
    expect(mocks.setRosterConfirmationAtomically).not.toHaveBeenCalled();
  });

  it('passes the RPC error sentence through and does not revalidate', async () => {
    mocks.setRosterConfirmationAtomically.mockResolvedValue({ ok: false, error: ROSTER_NO_TEAMS_ERROR });

    const result = await setRosterConfirmation(INITIAL, validForm('true'));

    expect(result).toEqual({ error: ROSTER_NO_TEAMS_ERROR, savedAt: null, confirmed: null });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
