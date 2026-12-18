import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  cancelTournamentAtomically: vi.fn(),
  getTournamentDetail: vi.fn(),
  loadPublishOverview: vi.fn(),
  publishTournamentAtomically: vi.fn(),
  readScheduleRevision: vi.fn(),
  requireUser: vi.fn(),
  revalidatePath: vi.fn(),
  adjustMatchAtomically: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
}));
vi.mock('@/lib/stages/repository', () => ({
  readScheduleRevision: mocks.readScheduleRevision,
}));
vi.mock('@/lib/tournaments/publication-overview', () => ({
  loadPublishOverview: mocks.loadPublishOverview,
}));
vi.mock('@/lib/tournaments/repository', () => ({
  cancelTournamentAtomically: mocks.cancelTournamentAtomically,
  publishTournamentAtomically: mocks.publishTournamentAtomically,
}));

import {
  cancelTournament,
  publishTournament,
  type CancelWriteState,
  type PublishWriteState,
} from '@/app/(app)/t/[id]/publish/actions';
import type { TournamentDetail } from '@/lib/teams/repository';

const TOURNAMENT_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const INITIAL_PUBLISH_STATE: PublishWriteState = { error: null, savedAt: null };
const INITIAL_CANCEL_STATE: CancelWriteState = { error: null, savedAt: null };
const READY_OVERVIEW = { checklist: { ready: true, items: [] }, conflictCount: 0 };
const DETAIL: TournamentDetail = {
  id: TOURNAMENT_ID,
  name: '秋季公開賽',
  venue: null,
  publicSlug: 'autumn-open',
  isPublic: false,
  publishedAt: null,
  createdAt: '2026-09-24T00:00:00.000Z',
  teamCount: 0,
  stageCount: 0,
  units: {},
};

function publishForm(confirmed: string | null = 'yes'): FormData {
  const data = new FormData();
  data.set('tournamentId', TOURNAMENT_ID);
  if (confirmed !== null) data.set('confirmed', confirmed);
  return data;
}

function cancelForm(confirmName = '秋季公開賽'): FormData {
  const data = new FormData();
  data.set('tournamentId', TOURNAMENT_ID);
  data.set('confirmName', confirmName);
  return data;
}

describe('publish and cancel tournament actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireUser.mockResolvedValue({ id: OWNER_ID });
    mocks.getTournamentDetail.mockResolvedValue(DETAIL);
    mocks.readScheduleRevision.mockResolvedValue(12);
    mocks.loadPublishOverview.mockResolvedValue(READY_OVERVIEW);
    mocks.publishTournamentAtomically.mockResolvedValue({
      ok: true,
      revision: 13,
      publishedAt: '2026-09-25T00:00:00.000Z',
    });
    mocks.cancelTournamentAtomically.mockResolvedValue({
      ok: true,
      revision: 13,
      clearedMatchCount: 4,
      scoredMatchCount: 2,
    });
  });

  it.each([
    ['stale_revision', '賽程已變更，請重新整理後再發布。'],
    ['already_published', '賽事已發布。'],
    ['no_schedule', '無法發布，因為尚未產生賽程。'],
    ['unplaced_matches', '無法發布，因為有場次尚未排定場地或時間。'],
    ['court_time_clash', '有場次同時排在同一個場地，無法發布。'],
    ['not_found', '無法儲存，請稍後再試。'],
    ['unknown', '無法儲存，請稍後再試。'],
  ] as const)('maps publish failure %s', async (code, error) => {
    mocks.publishTournamentAtomically.mockResolvedValue({ ok: false, code });

    await expect(publishTournament(INITIAL_PUBLISH_STATE, publishForm())).resolves.toEqual({
      error,
      savedAt: null,
    });
  });

  it.each([
    ['confirm_mismatch', '輸入的賽事名稱不一致。'],
    ['not_published', '賽事尚未發布。'],
    ['stale_revision', '賽程已變更，請重新整理後再發布。'],
    ['not_found', '無法儲存，請稍後再試。'],
    ['unknown', '無法儲存，請稍後再試。'],
  ] as const)('maps cancellation failure %s', async (code, error) => {
    mocks.cancelTournamentAtomically.mockResolvedValue({ ok: false, code });

    await expect(cancelTournament(INITIAL_CANCEL_STATE, cancelForm())).resolves.toEqual({
      error,
      savedAt: null,
    });
  });

  it.each([
    ['missing', null],
    ['unchecked', 'no'],
    ['unexpected', 'true'],
  ] as const)(
    'refuses %s confirmation before loading the checklist or calling the RPC',
    async (_kind, confirmed) => {
      await expect(publishTournament(INITIAL_PUBLISH_STATE, publishForm(confirmed))).resolves.toEqual({
        error: '請先勾選確認後再發布。',
        savedAt: null,
      });

      expect(mocks.readScheduleRevision).toHaveBeenCalledOnce();
      expect(mocks.loadPublishOverview).not.toHaveBeenCalled();
      expect(mocks.publishTournamentAtomically).not.toHaveBeenCalled();
    },
  );

  it('refuses an incomplete publish checklist without calling the RPC', async () => {
    mocks.loadPublishOverview.mockResolvedValue({
      checklist: { ready: false, items: [] },
      conflictCount: 0,
    });

    await expect(publishTournament(INITIAL_PUBLISH_STATE, publishForm())).resolves.toEqual({
      error: '發布前檢查尚未全部通過，請先完成後再發布。',
      savedAt: null,
    });
    expect(mocks.publishTournamentAtomically).not.toHaveBeenCalled();
  });

  it('rejects a direct publish action for a roster mismatch before calling the RPC', async () => {
    const detail = '請重新產生「男子組」的賽程。';
    mocks.loadPublishOverview.mockResolvedValue({
      checklist: { ready: false, items: [{ key: 'roster-schedule', ready: false, detail }] },
      conflictCount: 0,
    });

    await expect(publishTournament(INITIAL_PUBLISH_STATE, publishForm())).resolves.toEqual({
      error: detail,
      savedAt: null,
    });
    expect(mocks.publishTournamentAtomically).not.toHaveBeenCalled();
  });

  it('asks for a second confirmation for turnaround warnings before publishing', async () => {
    mocks.loadPublishOverview.mockResolvedValue({ ...READY_OVERVIEW, warnings: [
      { kind: 'team_buffer', message: '松隊 在第 1 場後休息不足，最早 09:40 可開始' },
    ] });

    const form = publishForm();
    const preview = await publishTournament(INITIAL_PUBLISH_STATE, form);
    expect(mocks.publishTournamentAtomically).not.toHaveBeenCalled();
    expect(preview).toMatchObject({ status: 'needs_confirmation', revision: 12, warningKey: expect.any(String) });
    form.set('warningKey', String(Reflect.get(preview, 'warningKey')));
    expect(await publishTournament(preview, form)).toMatchObject({ error: null, savedAt: expect.any(Number) });
    expect(mocks.publishTournamentAtomically).toHaveBeenCalledExactlyOnceWith(TOURNAMENT_ID, 12);
  });

  it('discards a warning read across a revision change', async () => {
    mocks.readScheduleRevision.mockResolvedValueOnce(12).mockResolvedValueOnce(13);
    mocks.loadPublishOverview.mockResolvedValue({ ...READY_OVERVIEW, warnings: [
      { kind: 'trial_team_buffer', message: '試排時間不足以保留所有隊伍的換場緩衝' },
    ] });
    await expect(publishTournament(INITIAL_PUBLISH_STATE, publishForm())).resolves.toEqual({
      error: '賽程已變更，請重新整理後再發布。', savedAt: null,
    });
    expect(mocks.publishTournamentAtomically).not.toHaveBeenCalled();
  });

  it('retains the explicit overlap guard even if checklist state is inconsistent', async () => {
    mocks.loadPublishOverview.mockResolvedValue({
      checklist: READY_OVERVIEW.checklist,
      conflictCount: 1,
    });

    await expect(publishTournament(INITIAL_PUBLISH_STATE, publishForm())).resolves.toEqual({
      error: '發布前檢查尚未全部通過，請先完成後再發布。',
      savedAt: null,
    });
    expect(mocks.publishTournamentAtomically).not.toHaveBeenCalled();
  });

  it('returns stale when an adjustment changes revision after checking the overview', async () => {
    let liveRevision = 12;
    mocks.loadPublishOverview.mockImplementation(async () => {
      // Model adjust_match_v1 committing after the server checked the schedule.
      mocks.adjustMatchAtomically();
      liveRevision += 1;
      return READY_OVERVIEW;
    });
    mocks.publishTournamentAtomically.mockImplementation(async (_id: string, expectedRevision: number) =>
      expectedRevision === liveRevision
        ? { ok: true, revision: liveRevision + 1, publishedAt: '2026-09-25T00:00:00.000Z' }
        : { ok: false, code: 'stale_revision' },
    );

    await expect(publishTournament(INITIAL_PUBLISH_STATE, publishForm())).resolves.toEqual({
      error: '賽程已變更，請重新整理後再發布。',
      savedAt: null,
    });
    expect(mocks.adjustMatchAtomically).toHaveBeenCalledOnce();
    expect(mocks.loadPublishOverview.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.publishTournamentAtomically.mock.invocationCallOrder[0],
    );
    expect(mocks.publishTournamentAtomically).toHaveBeenCalledWith(TOURNAMENT_ID, 12);
  });

  it('publishes with the captured revision only after the complete checklist passes', async () => {
    await expect(publishTournament(INITIAL_PUBLISH_STATE, publishForm())).resolves.toEqual({
      error: null,
      savedAt: expect.any(Number),
    });

    expect(mocks.readScheduleRevision.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.loadPublishOverview.mock.invocationCallOrder[0],
    );
    expect(mocks.loadPublishOverview).toHaveBeenCalledWith(TOURNAMENT_ID, OWNER_ID);
    expect(mocks.publishTournamentAtomically).toHaveBeenCalledWith(TOURNAMENT_ID, 12);
  });

  it('returns cancellation counts and revalidates the affected routes on success', async () => {
    await expect(cancelTournament(INITIAL_CANCEL_STATE, cancelForm())).resolves.toEqual({
      error: null,
      savedAt: expect.any(Number),
      clearedMatchCount: 4,
      scoredMatchCount: 2,
    });

    expect(mocks.cancelTournamentAtomically).toHaveBeenCalledWith(
      TOURNAMENT_ID,
      12,
      '秋季公開賽',
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/t/[id]', 'layout');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/p/autumn-open');
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/t/${TOURNAMENT_ID}/schedule`);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/t/${TOURNAMENT_ID}/standings`);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/t/${TOURNAMENT_ID}/bracket`);
  });

  it('does not read or mutate when the owner-scoped tournament lookup misses', async () => {
    mocks.getTournamentDetail.mockResolvedValue(null);

    await expect(publishTournament(INITIAL_PUBLISH_STATE, publishForm())).resolves.toEqual({
      error: '無法儲存，請稍後再試。',
      savedAt: null,
    });
    expect(mocks.readScheduleRevision).not.toHaveBeenCalled();
    expect(mocks.publishTournamentAtomically).not.toHaveBeenCalled();
  });
});
