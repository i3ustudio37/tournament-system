import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(), getTournamentDetail: vi.fn(), listDivisionTargets: vi.fn(),
  listStagesForDivision: vi.fn(), withdrawAdvancementAtomically: vi.fn(),
  readScheduleRevision: vi.fn(), revalidatePath: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listDivisionTargets: mocks.listDivisionTargets,
}));
vi.mock('@/lib/stages/repository', () => ({
  listStagesForDivision: mocks.listStagesForDivision,
  withdrawAdvancementAtomically: mocks.withdrawAdvancementAtomically,
  readScheduleRevision: mocks.readScheduleRevision,
}));
import { withdrawAdvancement } from '@/app/(app)/t/[id]/standings/actions';

const tournamentId = '10000000-0000-4000-8000-000000000001';
const divisionId = '20000000-0000-4000-8000-000000000001';
const stageId = '30000000-0000-4000-8000-000000000002';
const initial = { error: null, savedAt: null, advanced: 0 };
function form(revision = '7') {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    tournamentId, divisionId, stageId, schedule_revision: revision,
  })) data.set(key, value);
  return data;
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireUser.mockResolvedValue({ id: 'owner' });
  mocks.getTournamentDetail.mockResolvedValue({ id: tournamentId });
  mocks.listDivisionTargets.mockResolvedValue([{ id: divisionId }]);
  mocks.listStagesForDivision.mockResolvedValue([{ id: stageId }]);
  mocks.withdrawAdvancementAtomically.mockResolvedValue({ ok: true, revision: 8 });
});

describe('M30 withdrawal action', () => {
  it('uses the form revision without reading a new revision, then revalidates', async () => {
    mocks.readScheduleRevision.mockRejectedValue(new Error('must not read'));
    const result = await withdrawAdvancement(initial, form('41'));
    expect(result.error).toBeNull();
    expect(result.savedAt).toEqual(expect.any(Number));
    expect(mocks.withdrawAdvancementAtomically).toHaveBeenCalledWith(
      { tournamentId, divisionId, stageId }, 'owner', 41,
    );
    expect(mocks.readScheduleRevision).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/t/' + tournamentId + '/d/' + divisionId + '/standings');
  });
  it.each([
    ['not_found', '找不到這場賽事，或賽事已刪除。'],
    ['stale_revision', '賽程已變更，請重新整理後再排定出賽隊伍。'],
    ['not_submitted', '這個階段尚未送出晉級名單，無法撤回。'],
    ['already_started', '後續階段已有比賽開打，無法撤回晉級。'],
    ['invalid_transaction_state', '無法儲存，請稍後再試。'],
    ['unknown', '無法儲存，請稍後再試。'],
  ])('maps %s and does not revalidate a rejected write', async (code, message) => {
    mocks.withdrawAdvancementAtomically.mockResolvedValue({ ok: false, code });
    expect(await withdrawAdvancement(initial, form())).toEqual({ ...initial, error: message });
    expect(mocks.readScheduleRevision).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
  it.each(['', '-1', '1.2', '1e2', '9007199254740991', '9007199254740992'])(
    'rejects invalid rendered revision %s before writing', async (revision) => {
      expect((await withdrawAdvancement(initial, form(revision))).error).not.toBeNull();
      expect(mocks.withdrawAdvancementAtomically).not.toHaveBeenCalled();
    },
  );
  it('rejects a missing revision', async () => {
    const data = form();
    data.delete('schedule_revision');
    expect((await withdrawAdvancement(initial, data)).error).not.toBeNull();
    expect(mocks.withdrawAdvancementAtomically).not.toHaveBeenCalled();
  });
  it.each(['tournament', 'division', 'stage'])('rejects an out-of-scope %s', async (scope) => {
    if (scope === 'tournament') mocks.getTournamentDetail.mockResolvedValue(null);
    if (scope === 'division') mocks.listDivisionTargets.mockResolvedValue([]);
    if (scope === 'stage') mocks.listStagesForDivision.mockResolvedValue([]);
    expect((await withdrawAdvancement(initial, form())).error).toBe('找不到這場賽事，或賽事已刪除。');
    expect(mocks.withdrawAdvancementAtomically).not.toHaveBeenCalled();
  });
});
