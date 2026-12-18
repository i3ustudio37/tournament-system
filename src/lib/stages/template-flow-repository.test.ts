import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clearStoredStagePlan, writePendingTemplate } from './template-flow-repository';

const { createClient, rpc } = vi.hoisted(() => ({ createClient: vi.fn(), rpc: vi.fn() }));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient }));

const tournamentId = 'c0d50402-0000-4000-8000-000000000001';
const divisionId = 'c0d50403-0000-4000-8000-000000000011';
const stageId = 'c0d50404-0000-4000-8000-000000000011';
const templateId = 'groups-round-robin-final';
const credentials = { p_tournament_id: tournamentId, p_division_id: divisionId };
const cleared = {
  version: 1, ok: true, code: 'cleared', revision: 10,
  clearedMatchCount: 2, clearedDrawStageIds: [stageId], clearedStageCount: 1,
};

beforeEach(() => {
  vi.resetAllMocks();
  createClient.mockResolvedValue({ rpc });
});

describe('writePendingTemplate', () => {
  it.each([templateId, null] as const)('sends the exact arguments and reads saved template %s', async (selected) => {
    rpc.mockResolvedValue({ data: { version: 1, ok: true, code: 'saved', template_id: selected }, error: null });

    await expect(writePendingTemplate(tournamentId, divisionId, selected)).resolves.toEqual({ ok: true, templateId: selected });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('set_division_pending_template_v1', {
      ...credentials, p_template_id: selected,
    });
  });

  it.each(['invalid_payload', 'not_found', 'tournament_published', 'has_stages'])('reads the fixed refusal %s', async (code) => {
    rpc.mockResolvedValue({ data: { version: 1, ok: false, code }, error: null });

    await expect(writePendingTemplate(tournamentId, divisionId, templateId)).resolves.toEqual({ ok: false, code });
  });

  it.each([
    { version: 1, ok: true, code: 'saved', template_id: 'groups-double-elim-final' },
    { version: 1, ok: true, code: 'saved', template_id: templateId, message: 'private detail' },
    { version: 1, ok: false, code: 'private detail' },
    { version: 2, ok: false, code: 'not_found' },
    null,
  ])('returns unavailable for a malformed response %#', async (data) => {
    rpc.mockResolvedValue({ data, error: null });

    await expect(writePendingTemplate(tournamentId, divisionId, templateId)).resolves.toEqual({ ok: false, code: 'unavailable' });
  });
});

describe('clearStoredStagePlan', () => {
  it('sends the server revision and reads all counts and draw ids', async () => {
    rpc.mockResolvedValue({ data: cleared, error: null });

    await expect(clearStoredStagePlan(tournamentId, divisionId, 9)).resolves.toEqual({
      ok: true, revision: 10, clearedMatchCount: 2, clearedDrawStageIds: [stageId], clearedStageCount: 1,
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('clear_division_stage_plan_v1', {
      ...credentials, p_expected_revision: 9,
    });
  });

  it.each([
    { code: 'invalid_payload' }, { code: 'not_found' }, { code: 'tournament_published' },
    { code: 'stale_revision' }, { code: 'event_started', startedCount: 0 },
    { code: 'invalid_transaction_state' }, { code: 'version_exhausted' },
  ])('reads the fixed refusal $code', async ({ code, ...details }) => {
    rpc.mockResolvedValue({ data: { version: 1, ok: false, code, ...details }, error: null });

    await expect(clearStoredStagePlan(tournamentId, divisionId, 9)).resolves.toEqual({ ok: false, code });
  });

  it.each([
    { ...cleared, revision: 9 },
    { ...cleared, clearedMatchCount: -1 },
    { ...cleared, clearedStageCount: 1.5 },
    { ...cleared, clearedDrawStageIds: [stageId, stageId] },
    { ...cleared, clearedDrawStageIds: ['not-a-uuid'] },
    { version: 1, ok: false, code: 'event_started' },
    { version: 1, ok: false, code: 'not_found', message: 'private detail' },
  ])('returns unavailable for a malformed response %#', async (data) => {
    rpc.mockResolvedValue({ data, error: null });

    await expect(clearStoredStagePlan(tournamentId, divisionId, 9)).resolves.toEqual({ ok: false, code: 'unavailable' });
  });
});

describe('database errors', () => {
  it.each([
    { sqlState: '40001', message: 'private detail', code: 'serialization_failure' },
    { sqlState: '55000', message: 'tournament_published', code: 'tournament_published' },
    { sqlState: '55000', message: 'private detail', code: 'locked' },
    { sqlState: '42501', message: 'private detail', code: 'unavailable' },
    { sqlState: '23514', message: 'private detail', code: 'unavailable' },
  ])('maps $sqlState to $code for returned and thrown errors', async ({ sqlState, message, code }) => {
    const error = Object.assign(new Error(message), { code: sqlState });
    rpc.mockResolvedValueOnce({ data: cleared, error }).mockRejectedValueOnce(error);

    await expect(clearStoredStagePlan(tournamentId, divisionId, 9)).resolves.toEqual({ ok: false, code });
    await expect(writePendingTemplate(tournamentId, divisionId, templateId)).resolves.toEqual({ ok: false, code });
  });
});
