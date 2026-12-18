import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setStageTiebreakRule } from '@/app/(app)/t/[id]/stages/tiebreak-order/tiebreak-rule-action';
import { defaultStageConfig } from './config';

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  createClient: vi.fn(),
  rpc: vi.fn(),
  readPlanRevision: vi.fn(),
  readPlanDivisionSnapshot: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));
vi.mock('@/lib/stages/plan-autosave-repository', () => ({
  readPlanRevision: mocks.readPlanRevision,
  readPlanDivisionSnapshot: mocks.readPlanDivisionSnapshot,
}));

const input = {
  tournamentId: '00000000-0000-4000-8000-000000000001',
  divisionId: '00000000-0000-4000-8000-000000000002',
  stageId: '00000000-0000-4000-8000-000000000003',
  expectedRevision: 3,
  rule: 'rr-v1:pr;end=lot',
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireUser.mockResolvedValue({ id: 'owner' });
  mocks.createClient.mockResolvedValue({ rpc: mocks.rpc });
});

describe('setStageTiebreakRule', () => {
  it('requires authentication before validating even a malformed input', async () => {
    const redirect = new Error('login');
    mocks.requireUser.mockRejectedValueOnce(redirect);
    await expect(setStageTiebreakRule(null)).rejects.toBe(redirect);
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it.each([
    ['missing input', null],
    ['array', []],
    ['tournament UUID', { ...input, tournamentId: 'invalid' }],
    ['division UUID', { ...input, divisionId: 'invalid' }],
    ['stage UUID', { ...input, stageId: 'invalid' }],
    ['negative revision', { ...input, expectedRevision: -1 }],
    ['fractional revision', { ...input, expectedRevision: 1.5 }],
    ['unsafe revision', { ...input, expectedRevision: Number.MAX_SAFE_INTEGER + 1 }],
    ['non-string rule', { ...input, rule: 13 }],
    ['old rule', { ...input, rule: 'diff-v1' }],
    ['malformed order', { ...input, rule: 'rr-v1:pr.pr;end=lot' }],
  ])('rejects %s before RPC', async (_label, invalidInput) => {
    await expect(setStageTiebreakRule(invalidInput)).resolves.toEqual({ status: 'invalid' });
    expect(mocks.requireUser).toHaveBeenCalledOnce();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['stage_has_scores', 'has_scores'],
    ['invalid_rule', 'invalid'],
    ['wrong_format', 'invalid'],
    ['not_owner', 'unavailable'],
    ['wrong_division', 'unavailable'],
    ['not_found', 'unavailable'],
    ['invalid_transaction_state', 'unavailable'],
    ['version_exhausted', 'unavailable'],
  ])('maps %s to %s', async (code, status) => {
    mocks.rpc.mockResolvedValueOnce({ data: { ok: false, code }, error: null });
    await expect(setStageTiebreakRule(input)).resolves.toEqual({ status });
    expect(mocks.readPlanDivisionSnapshot).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('maps a stale revision to conflict with the current revision', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { ok: false, code: 'stale_revision' }, error: null });
    mocks.readPlanRevision.mockResolvedValueOnce(5);
    await expect(setStageTiebreakRule(input)).resolves.toEqual({ status: 'conflict', revision: 5 });
  });

  it('maps a transport error to unavailable', async () => {
    mocks.rpc.mockRejectedValueOnce(new Error('network'));
    await expect(setStageTiebreakRule(input)).resolves.toEqual({ status: 'unavailable' });
  });

  it('returns the committed RPC revision when reloading the baseline fails', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { ok: true, revision: 4 }, error: null });
    mocks.readPlanRevision.mockResolvedValue(4);
    mocks.readPlanDivisionSnapshot.mockRejectedValueOnce(new Error('snapshot read failed'));
    await expect(setStageTiebreakRule(input)).resolves.toEqual({ status: 'saved_stale', revision: 4 });
    expect(mocks.readPlanDivisionSnapshot).toHaveBeenCalledOnce();
  });

  it.each([undefined, '4', -1, 4.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects an invalid RPC revision %s before reloading the baseline', async (revision) => {
      mocks.rpc.mockResolvedValueOnce({ data: { ok: true, revision }, error: null });
      await expect(setStageTiebreakRule(input)).resolves.toEqual({ status: 'unavailable' });
      expect(mocks.readPlanDivisionSnapshot).not.toHaveBeenCalled();
    },
  );

  it('writes only the rule, revalidates stage paths and returns the reloaded baseline', async () => {
    const config = { ...defaultStageConfig('round_robin'), tiebreakRule: input.rule };
    const stage = { id: input.stageId, order: 1, name: '預賽', format: 'round_robin', config };
    const baseline = { revision: 4, stages: [stage], matchCount: 1, currentDraws: [], rosterCount: 2 };
    mocks.rpc.mockResolvedValueOnce({ data: { ok: true, revision: 4 }, error: null });
    mocks.readPlanRevision.mockResolvedValue(4);
    mocks.readPlanDivisionSnapshot.mockResolvedValueOnce({ ...baseline, published: true, startedCount: 0 });
    await expect(setStageTiebreakRule(input)).resolves.toEqual({ status: 'saved', baseline });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('set_stage_tiebreak_rule_v1', {
      p_tournament_id: input.tournamentId,
      p_division_id: input.divisionId,
      p_stage_id: input.stageId,
      p_expected_revision: 3,
      p_rule: input.rule,
    });
    expect(mocks.revalidatePath.mock.calls.flat()).toEqual([
      `/t/${input.tournamentId}/d/${input.divisionId}/stages`, `/t/${input.tournamentId}/stages`,
      `/t/${input.tournamentId}`, '/', `/t/${input.tournamentId}/schedule`, `/t/${input.tournamentId}/bracket`,
      `/t/${input.tournamentId}/standings`, `/t/${input.tournamentId}/summary`,
    ]);
  });
});

it('maps the score lock trigger error even when the RPC returns no data', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '55000', message: 'stage_has_scores' } });
  await expect(setStageTiebreakRule(input)).resolves.toEqual({ status: 'has_scores' });
});
