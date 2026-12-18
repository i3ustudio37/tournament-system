import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clearStagePlan, setPendingTemplate } from '@/app/(app)/t/[id]/stages/template-flow-actions';
import type { PlanDivisionSnapshot } from './plan-autosave-repository';

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getTournamentDetail: vi.fn(),
  listDivisionTargets: vi.fn(),
  readPlanRevision: vi.fn(),
  readPlanDivisionSnapshot: vi.fn(),
  revalidatePath: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listDivisionTargets: mocks.listDivisionTargets,
}));
vi.mock('./plan-autosave-repository', () => ({
  readPlanRevision: mocks.readPlanRevision,
  readPlanDivisionSnapshot: mocks.readPlanDivisionSnapshot,
}));

const tournamentId = 'c0d50402-0000-4000-8000-000000000001';
const divisionId = 'c0d50403-0000-4000-8000-000000000011';
const stageId = 'c0d50404-0000-4000-8000-000000000011';
const otherStageId = 'c0d50404-0000-4000-8000-000000000012';
const userId = 'c0d50401-0000-4000-8000-000000000001';
const input = { tournamentId, divisionId };
const templateId = 'groups-round-robin-final';
const pending = { ...input, templateId } as const;

const state: PlanDivisionSnapshot = {
  published: false, startedCount: 0, stages: [], matchCount: 0, currentDraws: [], rosterCount: 4,
};
const schedule: PlanDivisionSnapshot = {
  ...state, matchCount: 2, currentDraws: [{ stageId, version: 1 }, { stageId: otherStageId, version: 3 }],
};
const impact = { revision: 9, clearedMatchCount: 2, clearedDrawStageIds: [stageId, otherStageId] };

const notFound = { status: 'error', code: 'not_found', message: '找不到這場賽事，或賽事已刪除。' };
const invalid = { status: 'invalid', message: '賽制資料無效。' };
const published = { status: 'locked', reason: 'published', message: '賽事已發布，無法變更賽制。' };
const locked = { status: 'locked', reason: 'locked', message: '賽制已鎖定，無法變更。' };
const started = { status: 'locked', reason: 'event_started', message: '賽事已開打，無法清空賽制。' };
const clearFailed = { status: 'error', code: 'unavailable', message: '無法清空賽制。' };
const saveFailed = { status: 'error', code: 'unavailable', message: '無法儲存待套用範本。' };
const conflict = { status: 'conflict', revision: 9, message: '賽制已變更，請重新整理後再試。' };

const paths = [
  `/t/${tournamentId}/d/${divisionId}/stages`, `/t/${tournamentId}/stages`, `/t/${tournamentId}`,
  '/', `/t/${tournamentId}/schedule`, `/t/${tournamentId}/bracket`, `/t/${tournamentId}/standings`, `/t/${tournamentId}/summary`,
];

function refusal(code: string, details: object = {}) {
  return { data: { version: 1, ok: false, code, ...details }, error: null };
}

function cleared(revision: number, clearedMatchCount = 0, clearedDrawStageIds: string[] = []) {
  return {
    data: { version: 1, ok: true, code: 'cleared', revision, clearedMatchCount, clearedDrawStageIds, clearedStageCount: 2 },
    error: null,
  };
}

function expectClearAt(revision: number, call = 1) {
  expect(mocks.rpc).toHaveBeenNthCalledWith(call, 'clear_division_stage_plan_v1', {
    p_tournament_id: tournamentId, p_division_id: divisionId, p_expected_revision: revision,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireUser.mockResolvedValue({ id: userId });
  mocks.getTournamentDetail.mockResolvedValue({ id: tournamentId });
  mocks.listDivisionTargets.mockResolvedValue([{ id: divisionId }]);
  mocks.readPlanRevision.mockResolvedValue(9);
  mocks.readPlanDivisionSnapshot.mockResolvedValue(state);
});

describe('authorisation and payload validation', () => {
  it('uses the signed-in owner, then the same tournament when checking the division', async () => {
    mocks.listDivisionTargets.mockResolvedValue([{ id: otherStageId }]);
    expect(await setPendingTemplate(pending)).toEqual(notFound);
    expect(await clearStagePlan(input)).toEqual(notFound);
    expect(mocks.requireUser).toHaveBeenCalledTimes(2);
    expect(mocks.getTournamentDetail).toHaveBeenCalledWith(tournamentId, userId);
    expect(mocks.listDivisionTargets).toHaveBeenCalledWith(tournamentId);
    expect(mocks.readPlanDivisionSnapshot).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('returns that same not_found for malformed UUIDs or a tournament unavailable to the owner', async () => {
    expect(await setPendingTemplate({ ...pending, tournamentId: 'wrong' })).toEqual(notFound);
    expect(await clearStagePlan({ ...input, divisionId: 'wrong' })).toEqual(notFound);
    expect(mocks.getTournamentDetail).not.toHaveBeenCalled();
    mocks.getTournamentDetail.mockResolvedValue(null);
    expect(await setPendingTemplate(pending)).toEqual(notFound);
    expect(await clearStagePlan(input)).toEqual(notFound);
    expect(mocks.listDivisionTargets).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('preserves the authentication redirect', async () => {
    const redirect = new Error('NEXT_REDIRECT');
    mocks.requireUser.mockRejectedValue(redirect);

    await expect(setPendingTemplate(pending)).rejects.toBe(redirect);
    await expect(clearStagePlan(input)).rejects.toBe(redirect);
    expect(mocks.getTournamentDetail).not.toHaveBeenCalled();
  });

  it('rejects extra top-level and confirmation fields before reading or writing', async () => {
    const extraPending = { ...pending, ownerId: userId };
    const extraClear = { ...input, expectedRevision: 9 };
    const extraConfirm = { ...impact, divisionId };
    expect(await setPendingTemplate(extraPending)).toEqual(invalid);
    expect(await clearStagePlan(extraClear)).toEqual(invalid);
    expect(await clearStagePlan({ ...input, confirm: extraConfirm })).toEqual(invalid);
    expect(mocks.requireUser).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each(['Groups-round-robin-final', ' groups-round-robin-final', 'groups-double-elim-final ', 'custom'])(
    'rejects template %s before any database call',
    async (untrusted) => {
      const result = await Reflect.apply(setPendingTemplate, undefined, [{ ...pending, templateId: untrusted }]);
      expect(result).toEqual(invalid);
      expect(mocks.requireUser).not.toHaveBeenCalled();
      expect(mocks.getTournamentDetail).not.toHaveBeenCalled();
      expect(mocks.rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    null,
    { ...impact, revision: -1 },
    { ...impact, revision: Number.MAX_SAFE_INTEGER + 1 },
    { ...impact, clearedMatchCount: 1.5 },
    { ...impact, clearedDrawStageIds: ['wrong'] },
    { ...impact, clearedDrawStageIds: [stageId, stageId] },
  ])('rejects a malformed confirmation %#', async (confirm) => {
    expect(await Reflect.apply(clearStagePlan, undefined, [{ ...input, confirm }])).toEqual(invalid);
    expect(mocks.readPlanRevision).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('keeps precheck query errors out of both action responses', async () => {
    mocks.getTournamentDetail.mockRejectedValue({ code: '42501', message: 'private detail' });
    expect(await setPendingTemplate(pending)).toEqual(saveFailed);
    expect(await clearStagePlan(input)).toEqual(clearFailed);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe('setPendingTemplate', () => {
  it.each([templateId, null] as const)('saves %s and revalidates the stage-plan paths', async (selected) => {
    mocks.rpc.mockResolvedValue({ data: { version: 1, ok: true, code: 'saved', template_id: selected }, error: null });

    expect(await setPendingTemplate({ ...input, templateId: selected })).toEqual({ status: 'saved', templateId: selected });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('set_division_pending_template_v1', {
      p_tournament_id: tournamentId, p_division_id: divisionId, p_template_id: selected,
    });
    expect(mocks.revalidatePath.mock.calls.map(([path]) => path)).toEqual(paths);
  });

  it.each([
    ['not_found', notFound],
    ['invalid_payload', invalid],
    ['tournament_published', published],
    ['has_stages', { status: 'has_stages', message: '此組別已有階段，無法儲存待套用範本。' }],
    ['private detail', saveFailed],
  ])('maps %s to a fixed response', async (code, expected) => {
    mocks.rpc.mockResolvedValue(refusal(code));
    expect(await setPendingTemplate(pending)).toEqual(expected);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe('clearStagePlan', () => {
  it.each([
    { ...state, matchCount: 2 },
    { ...state, currentDraws: schedule.currentDraws },
    schedule,
  ])('requires confirmation for scheduled matches or draws before writing %#', async (snapshot) => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(snapshot);
    expect(await clearStagePlan(input)).toEqual({
      status: 'needs_confirmation',
      impact: { revision: 9, clearedMatchCount: snapshot.matchCount, clearedDrawStageIds: snapshot.currentDraws.map((draw) => draw.stageId) },
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    { confirm: { ...impact, revision: 8 }, expected: conflict },
    { confirm: { ...impact, clearedDrawStageIds: [stageId] }, expected: { status: 'needs_confirmation', impact } },
    { confirm: { ...impact, clearedMatchCount: 1 }, expected: { status: 'needs_confirmation', impact } },
  ])('does not write when confirmation differs from the server read %#', async ({ confirm, expected }) => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(schedule);
    expect(await clearStagePlan({ ...input, confirm })).toEqual(expected);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('uses the revision that bounded the confirmed read and revalidates after clear', async () => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(schedule);
    mocks.rpc.mockResolvedValue(cleared(10, 2, [stageId, otherStageId]));

    expect(await clearStagePlan({ ...input, confirm: { ...impact, clearedDrawStageIds: [otherStageId, stageId] } })).toEqual({
      status: 'cleared', revision: 10, clearedMatchCount: 2, clearedDrawStageIds: [stageId, otherStageId], clearedStageCount: 2,
    });
    expect(mocks.readPlanRevision).toHaveBeenCalledTimes(2);
    expect(mocks.readPlanDivisionSnapshot).toHaveBeenCalledExactlyOnceWith(tournamentId, divisionId);
    expectClearAt(9);
    expect(mocks.revalidatePath.mock.calls.map(([path]) => path)).toEqual(paths);
  });

  it('reports a mismatch between confirmed and cleared impacts to the server log', async () => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(schedule);
    mocks.rpc.mockResolvedValue(cleared(10, 1, [stageId]));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await clearStagePlan({ ...input, confirm: impact })).toMatchObject({ status: 'cleared', clearedMatchCount: 1 });
      expect(log).toHaveBeenCalledExactlyOnceWith('[stage-template-flow] clear impact differs from the confirmed impact');
    } finally {
      log.mockRestore();
    }
  });

  it('does not retry stale_revision after confirmation', async () => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(schedule);
    mocks.rpc.mockResolvedValue(refusal('stale_revision'));

    expect(await clearStagePlan({ ...input, confirm: impact })).toEqual(conflict);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.readPlanDivisionSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('rejects an old confirmation if the event has since started', async () => {
    mocks.readPlanRevision.mockResolvedValue(10);
    mocks.readPlanDivisionSnapshot.mockResolvedValue({ ...schedule, startedCount: 1 });

    expect(await clearStagePlan({ ...input, confirm: impact })).toEqual({ ...conflict, revision: 10 });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('does not write when the impact could not be read at a consistent revision', async () => {
    mocks.readPlanRevision.mockResolvedValueOnce(9).mockResolvedValueOnce(10)
      .mockResolvedValueOnce(10).mockResolvedValueOnce(11);

    expect(await clearStagePlan(input)).toEqual({ ...conflict, revision: 11 });
    expect(mocks.readPlanDivisionSnapshot).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('clears without a confirmation when there are no matches or draws', async () => {
    mocks.rpc.mockResolvedValue(cleared(10));

    expect(await clearStagePlan(input)).toMatchObject({ status: 'cleared', revision: 10 });
    expectClearAt(9);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it('repeats the full read and decision once for an unconfirmed stale_revision with the same division state', async () => {
    mocks.readPlanRevision.mockResolvedValueOnce(9).mockResolvedValueOnce(9).mockResolvedValue(10);
    mocks.rpc.mockResolvedValueOnce(refusal('stale_revision')).mockResolvedValueOnce(cleared(11));

    expect(await clearStagePlan(input)).toMatchObject({ status: 'cleared', revision: 11 });
    expect(mocks.readPlanRevision).toHaveBeenCalledTimes(4);
    expect(mocks.readPlanDivisionSnapshot).toHaveBeenCalledTimes(2);
    expectClearAt(9);
    expectClearAt(10, 2);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it.each([
    schedule,
    { ...state, currentDraws: schedule.currentDraws },
    { ...state, matchCount: 1 },
    { ...state, startedCount: 1 },
    { ...state, published: true },
    { ...state, rosterCount: 5 },
  ])('returns conflict if state or confirmation decision changes during retry %#', async (updated) => {
    mocks.readPlanRevision.mockResolvedValueOnce(9).mockResolvedValueOnce(9).mockResolvedValue(10);
    mocks.readPlanDivisionSnapshot.mockResolvedValueOnce(state).mockResolvedValueOnce(updated);
    mocks.rpc.mockResolvedValue(refusal('stale_revision'));

    expect(await clearStagePlan(input)).toEqual({ ...conflict, revision: 10 });
    expect(mocks.readPlanDivisionSnapshot).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('returns conflict after the one permitted unconfirmed write retry', async () => {
    mocks.readPlanRevision.mockResolvedValueOnce(9).mockResolvedValueOnce(9).mockResolvedValue(10);
    mocks.rpc.mockResolvedValue(refusal('stale_revision'));

    expect(await clearStagePlan(input)).toEqual({ ...conflict, revision: 10 });
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.readPlanDivisionSnapshot).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])('maps a thrown 40001 to conflict without another write (confirmed = %s)', async (confirmed) => {
    if (confirmed) mocks.readPlanDivisionSnapshot.mockResolvedValue(schedule);
    mocks.rpc.mockRejectedValue(Object.assign(new Error('private detail'), { code: '40001' }));

    expect(await clearStagePlan(confirmed ? { ...input, confirm: impact } : input)).toEqual(conflict);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.readPlanDivisionSnapshot).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ ...state, published: true }, published],
    [{ ...state, startedCount: 1 }, started],
  ])('blocks a visibly locked snapshot before writing %#', async (snapshot, result) => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(snapshot);
    expect(await clearStagePlan(input)).toEqual(result);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    [refusal('not_found'), notFound],
    [refusal('invalid_payload'), invalid],
    [refusal('tournament_published'), published],
    [refusal('event_started', { startedCount: 0 }), started],
    [refusal('invalid_transaction_state'), clearFailed],
    [refusal('version_exhausted'), clearFailed],
    [{ data: null, error: { code: '55000', message: 'tournament_published' } }, published],
    [{ data: null, error: { code: '55000', message: 'private detail' } }, locked],
    [{ data: null, error: { code: '42501', message: 'private detail' } }, clearFailed],
    [{ data: null, error: { code: '23514', message: 'private detail' } }, clearFailed],
  ])('maps RPC refusal %# to fixed text and does not revalidate', async (reply, expected) => {
    mocks.rpc.mockResolvedValue(reply);
    expect(await clearStagePlan(input)).toEqual(expected);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
