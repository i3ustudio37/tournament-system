import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: vi.fn() }));
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: vi.fn() }));
vi.mock('@/lib/stages/repository', () => ({ readScheduleRevision: vi.fn() }));
vi.mock('@/lib/divisions/repository', () => ({
  copyDivisionAtomically: vi.fn(),
  editEventDayAtomically: vi.fn(),
  insertDivision: vi.fn(),
  insertCourts: vi.fn(),
  insertEventDay: vi.fn(),
  readEventSchedule: vi.fn(),
  replaceDivisionResourcesAtomically: vi.fn(),
  reorderDivisionAtomically: vi.fn(),
  updateCourtName: vi.fn(),
  updateDivisionDetails: vi.fn(),
  updateDivision: vi.fn(),
}));

import { requireUser } from '@/lib/supabase/auth';
import { getTournamentDetail } from '@/lib/teams/repository';
import { readScheduleRevision } from '@/lib/stages/repository';
import { revalidatePath } from 'next/cache';
import {
  copyDivisionAtomically,
  editEventDayAtomically,
  insertDivision,
  insertCourts,
  insertEventDay,
  readEventSchedule,
  replaceDivisionResourcesAtomically,
  reorderDivisionAtomically,
  updateCourtName,
  updateDivisionDetails,
  updateDivision,
} from './repository';
import {
  addCourts,
  addDivision,
  addEventDay,
  copyDivision,
  editEventDay,
  moveDivision,
  renameCourt,
  renameDivision,
  replaceDivisionResources,
  retryDivisionAllocation,
  updateDivisionRulesDetails,
} from '@/app/(app)/t/[id]/resource-actions';

const TOURNAMENT_ID = '11111111-1111-4111-8111-111111111111';
const DIVISION_ID = '22222222-2222-4222-8222-222222222222';
const COURT_ID = '33333333-3333-4333-8333-333333333333';
const DAY_ID = '44444444-4444-4444-8444-444444444444';
const INITIAL = { error: null, savedAt: null };

function form(fields: Record<string, string> = {}) {
  const value = new FormData();
  value.set('tournamentId', TOURNAMENT_ID);
  for (const [name, field] of Object.entries(fields)) value.set(name, field);
  return value;
}

const schedule = {
  courts: [{ id: COURT_ID, courtNo: 1, name: null }],
  days: [{ id: DAY_ID, date: '2026-09-24', dayOrder: 1, startMinute: 540, endMinute: 1080, breaks: [] }],
  divisions: [{
    id: DIVISION_ID, divisionOrder: 1, name: '公開組', courtNos: [1], dayIndexes: [0],
    dayWindows: [{ eventDayId: DAY_ID, startMinute: 600, endMinute: 1020 }],
  }],
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireUser).mockResolvedValue({ id: 'owner' } as never);
  vi.mocked(getTournamentDetail).mockResolvedValue({ id: TOURNAMENT_ID } as never);
  vi.mocked(readScheduleRevision).mockResolvedValue(7);
  vi.mocked(readEventSchedule).mockResolvedValue(schedule);
});

describe('editEventDay', () => {
  it.each([7, 8])('returns the RPC revision %i, including an unchanged day', async (revision) => {
    vi.mocked(editEventDayAtomically).mockResolvedValue({ ok: true, revision, clearedMatchCount: 0 });

    const result = await editEventDay(INITIAL, form({
      revision: '7', eventDayId: DAY_ID, date: '2026-09-24', start: '09:00', end: revision === 7 ? '18:00' : '21:00',
    }));

    expect(result).toMatchObject({
      error: null,
      revision,
      savedAt: expect.any(Number),
      notice: revision === 7 ? '設定沒有變更。' : '已儲存比賽日。',
    });
  });

  it('rejects a stale revision before attempting to write', async () => {
    vi.mocked(readScheduleRevision).mockResolvedValue(8);

    const result = await editEventDay(INITIAL, form({
      revision: '7', eventDayId: DAY_ID, date: '2026-09-24', start: '09:00', end: '21:00',
    }));

    expect(result.error).toBe('資料剛被其他分頁更新，請重新整理後再試。');
    expect(result.conflict).toBe(true);
    expect(editEventDayAtomically).not.toHaveBeenCalled();
  });

  it('marks an atomic stale write as a conflict', async () => {
    vi.mocked(editEventDayAtomically).mockResolvedValue({ ok: false, error: '資料剛被其他分頁更新，請重新整理後再試。', conflict: true });
    const result = await editEventDay(INITIAL, form({ revision: '7', eventDayId: DAY_ID, date: '2026-09-24', start: '09:00', end: '21:00' }));
    expect(result).toEqual({ savedAt: null, error: '資料剛被其他分頁更新，請重新整理後再試。', conflict: true });
  });
});

describe('addEventDay', () => {
  it('submits the chosen date and returns the acknowledged schedule revision', async () => {
    vi.mocked(insertEventDay).mockResolvedValue({ ok: true, revision: 8 });
    const result = await addEventDay(INITIAL, form({
      revision: '7', date: '2026-09-20', start: '09:00', end: '18:00',
    }));
    expect(result).toMatchObject({ error: null, revision: 8 });
    expect(insertEventDay).toHaveBeenCalledWith(TOURNAMENT_ID, 7, {
      date: '2026-09-20', startMinute: 540, endMinute: 1080, breaks: [],
    });
  });

  it.each([
    ['7', '2026-09-24', '比賽日日期不得重複。'],
    ['6', '2026-09-26', '資料剛被其他分頁更新，請重新整理後再試。'],
  ])('rejects using revision %s and date %s before writing', async (revision, date, error) => {
    expect((await addEventDay(INITIAL, form({ revision, date, start: '09:00', end: '18:00' }))).error).toBe(error);
    expect(insertEventDay).not.toHaveBeenCalled();
  });
});

describe('moveDivision', () => {
  const ids = ['a', 'b', 'c'].map((letter) => `${letter.repeat(8)}-0000-4000-8000-000000000000`);
  const threeDivisions = {
    ...schedule,
    divisions: ids.map((id, index) => ({ ...schedule.divisions[0], id, divisionOrder: index + 1, name: `組 ${index + 1}` })),
  };

  it('chains adjacent swaps, each guarded by the previous revision', async () => {
    vi.mocked(readEventSchedule).mockResolvedValue(threeDivisions);
    vi.mocked(reorderDivisionAtomically)
      .mockResolvedValueOnce({ ok: true, revision: 8, clearedMatchCount: 2, newOrder: 2 })
      .mockResolvedValueOnce({ ok: true, revision: 9, clearedMatchCount: 1, newOrder: 1 });

    const state = await moveDivision(INITIAL, form({ divisionId: ids[2], revision: '7', targetOrder: '1' }));

    expect(reorderDivisionAtomically).toHaveBeenNthCalledWith(1, TOURNAMENT_ID, ids[2], 7, 'up');
    expect(reorderDivisionAtomically).toHaveBeenNthCalledWith(2, TOURNAMENT_ID, ids[2], 8, 'up');
    expect(state).toMatchObject({ error: null, revision: 9, notice: expect.stringContaining('已清除 3 場') });
  });

  it('reports how far a move got when a later swap fails', async () => {
    vi.mocked(readEventSchedule).mockResolvedValue(threeDivisions);
    vi.mocked(reorderDivisionAtomically)
      .mockResolvedValueOnce({ ok: true, revision: 8, clearedMatchCount: 0, newOrder: 2 })
      .mockResolvedValueOnce({ ok: false, error: '衝突' });

    const state = await moveDivision(INITIAL, form({ divisionId: ids[0], revision: '7', targetOrder: '3' }));

    expect(state.error).toBe('只移到第 2 順位：衝突');
  });

  it('rejects an out-of-range target without writing', async () => {
    vi.mocked(readEventSchedule).mockResolvedValue(threeDivisions);
    const state = await moveDivision(INITIAL, form({ divisionId: ids[0], revision: '7', targetOrder: '4' }));
    expect(state.error).not.toBeNull();
    expect(reorderDivisionAtomically).not.toHaveBeenCalled();
  });
});

describe('resource write actions', () => {
  it('retains the created division through a temporary authorization failure on retry', async () => {
    vi.mocked(insertDivision).mockResolvedValue({ ok: true, id: DIVISION_ID });
    vi.mocked(replaceDivisionResourcesAtomically).mockResolvedValueOnce({ ok: false, error: 'conflict', conflict: true });
    const created = await addDivision(INITIAL, form({ name: '公開組' }));
    vi.mocked(getTournamentDetail).mockResolvedValueOnce(null);
    const interrupted = await retryDivisionAllocation(created, form({ divisionId: DIVISION_ID }));
    expect(interrupted).toMatchObject({ createdDivisionId: DIVISION_ID, error: expect.any(String) });
    vi.mocked(replaceDivisionResourcesAtomically).mockResolvedValueOnce({ ok: true, revision: 8, courtCount: 1, dayCount: 1, clearedMatchCount: 0 });
    const retried = await retryDivisionAllocation(interrupted, form({ divisionId: interrupted.createdDivisionId! }));
    expect(retried.error).toBeNull();
    expect(insertDivision).toHaveBeenCalledTimes(1);
  });
  it('reports partial creation and retries that same division with its time override', async () => {
    vi.mocked(insertDivision).mockResolvedValue({ ok: true, id: DIVISION_ID });
    vi.mocked(replaceDivisionResourcesAtomically)
      .mockResolvedValueOnce({ ok: false, error: '資料剛被其他分頁更新，請重新整理後再試。', conflict: true })
      .mockResolvedValueOnce({ ok: true, revision: 8, courtCount: 1, dayCount: 1, clearedMatchCount: 0 });

    const created = await addDivision(INITIAL, form({ name: '公開組' }));
    expect(created).toMatchObject({
      createdDivisionId: DIVISION_ID,
      savedAt: null,
      error: expect.stringContaining('組別已新增，配給尚未完成'),
    });

    const retried = await retryDivisionAllocation(INITIAL, form({ divisionId: DIVISION_ID }));
    expect(retried).toMatchObject({ error: null, createdDivisionId: DIVISION_ID, revision: 8 });
    expect(insertDivision).toHaveBeenCalledTimes(1);
    expect(replaceDivisionResourcesAtomically).toHaveBeenLastCalledWith(
      TOURNAMENT_ID, DIVISION_ID, 7, [COURT_ID],
      [{ eventDayId: DAY_ID, startMinute: 600, endMinute: 1020 }],
    );
  });

  it('creates a division with a pending-allocation notice when resources are absent', async () => {
    vi.mocked(insertDivision).mockResolvedValue({ ok: true, id: DIVISION_ID });
    vi.mocked(readEventSchedule).mockResolvedValue({ ...schedule, courts: [], days: [] });

    const state = await addDivision(INITIAL, form({ name: '公開組' }));
    expect(state).toMatchObject({ error: null, createdDivisionId: DIVISION_ID, notice: expect.stringContaining('待新增資源後再配給') });
    expect(replaceDivisionResourcesAtomically).not.toHaveBeenCalled();
  });

  it('allocates available days even while there are no courts yet', async () => {
    vi.mocked(insertDivision).mockResolvedValue({ ok: true, id: DIVISION_ID });
    vi.mocked(readEventSchedule).mockResolvedValue({ ...schedule, courts: [] });
    vi.mocked(replaceDivisionResourcesAtomically).mockResolvedValue({
      ok: true, revision: 8, courtCount: 0, dayCount: 1, clearedMatchCount: 0,
    });

    const state = await addDivision(INITIAL, form({ name: '公開組' }));
    expect(state.notice).toContain('仍缺場地或比賽日');
    expect(replaceDivisionResourcesAtomically).toHaveBeenCalledWith(
      TOURNAMENT_ID, DIVISION_ID, 7, [],
      [{ eventDayId: DAY_ID, startMinute: 600, endMinute: 1020 }],
    );
  });

  it('returns the RPC revision from a successful allocation save', async () => {
    vi.mocked(replaceDivisionResourcesAtomically).mockResolvedValue({
      ok: true, revision: 9, courtCount: 1, dayCount: 1, clearedMatchCount: 0,
    });
    const fields = form({ divisionId: DIVISION_ID, revision: '7' });
    fields.append('courtIds', COURT_ID);
    fields.append('dayIds', DAY_ID);
    const state = await replaceDivisionResources(INITIAL, fields);
    expect(state).toMatchObject({ error: null, revision: 9 });
  });

  it('passes the exact old court name for CAS and returns the saved name', async () => {
    vi.mocked(updateCourtName).mockResolvedValue({ ok: true });
    const state = await renameCourt(INITIAL, form({
      courtId: COURT_ID, name: '新名', expectedName: ' 舊名 ',
    }));
    expect(updateCourtName).toHaveBeenCalledWith(TOURNAMENT_ID, 'owner', COURT_ID, '新名', ' 舊名 ');
    expect(state).toMatchObject({ error: null, savedName: '新名' });
  });

  it('preserves the repository conflict marker for a stale court name', async () => {
    vi.mocked(updateCourtName).mockResolvedValue({ ok: false, error: '資料剛被其他分頁更新，請重新整理後再試。', conflict: true });
    const state = await renameCourt(INITIAL, form({ courtId: COURT_ID, name: '新名', expectedName: '舊名' }));
    expect(state).toEqual({ savedAt: null, error: '資料剛被其他分頁更新，請重新整理後再試。', conflict: true });
  });

  it('validates batch count before calling the repository', async () => {
    const state = await addCourts(INITIAL, form({ count: '0', name: '中央' }));
    expect(state.error).toContain('一次可新增');
    expect(insertCourts).not.toHaveBeenCalled();
  });
});

describe('updateDivisionRulesDetails (#14)', () => {
  const details = {
    divisionId: DIVISION_ID,
    teamCap: ' 16 ',
    playFormat: 'custom',
    playFormatCustom: ' 混合 3 對 3 ',
    targetDistanceMin: '6',
    targetDistanceMax: '10',
  };

  it('writes the validated details for the signed-in owner', async () => {
    vi.mocked(updateDivisionDetails).mockResolvedValue({ ok: true });

    const state = await updateDivisionRulesDetails(INITIAL, form(details));

    expect(state).toMatchObject({ error: null, savedAt: expect.any(Number), revision: 7 });
    expect(getTournamentDetail).toHaveBeenCalledWith(TOURNAMENT_ID, 'owner');
    expect(updateDivisionDetails).toHaveBeenCalledWith(TOURNAMENT_ID, 'owner', DIVISION_ID, {
      teamCap: 16,
      playFormat: 'custom',
      playFormatCustom: '混合 3 對 3',
      targetDistanceMin: 6,
      targetDistanceMax: 10,
    });
  });

  it('clears every field when the form is blank', async () => {
    vi.mocked(updateDivisionDetails).mockResolvedValue({ ok: true });

    await updateDivisionRulesDetails(INITIAL, form({
      divisionId: DIVISION_ID, teamCap: '', playFormat: '', playFormatCustom: '', targetDistanceMin: '', targetDistanceMax: '',
    }));

    expect(updateDivisionDetails).toHaveBeenCalledWith(TOURNAMENT_ID, 'owner', DIVISION_ID, {
      teamCap: null, playFormat: null, playFormatCustom: null, targetDistanceMin: null, targetDistanceMax: null,
    });
  });

  it('refuses a tournament the user does not own without writing', async () => {
    vi.mocked(getTournamentDetail).mockResolvedValue(null);

    const state = await updateDivisionRulesDetails(INITIAL, form(details));

    expect(state.error).toBe('找不到這場賽事，或賽事已刪除。');
    expect(updateDivisionDetails).not.toHaveBeenCalled();
  });

  it.each([
    [{ teamCap: '1' }, '隊數上限'],
    [{ teamCap: '16.5' }, '隊數上限'],
    [{ playFormat: 'singles' }, '比賽型式'],
    [{ playFormatCustom: '' }, '選擇自訂時'],
    [{ playFormat: 'doubles' }, '只有比賽型式選「自訂」'],
    [{ targetDistanceMax: '' }, '一起填寫'],
    [{ targetDistanceMin: '12' }, '最小值不得大於最大值'],
    [{ targetDistanceMax: '21' }, '1 到 20 公尺'],
  ])('rejects invalid details %o without writing', async (override, message) => {
    const state = await updateDivisionRulesDetails(INITIAL, form({ ...details, ...override }));

    expect(state.error).toContain(message);
    expect(updateDivisionDetails).not.toHaveBeenCalled();
  });

  it('rejects a malformed division id without writing', async () => {
    const state = await updateDivisionRulesDetails(INITIAL, form({ ...details, divisionId: 'not-a-uuid' }));

    expect(state.error).not.toBeNull();
    expect(updateDivisionDetails).not.toHaveBeenCalled();
  });

  it('passes a repository failure through', async () => {
    vi.mocked(updateDivisionDetails).mockResolvedValue({ ok: false, error: '無法儲存，請稍後再試。' });

    const state = await updateDivisionRulesDetails(INITIAL, form(details));

    expect(state).toMatchObject({ error: '無法儲存，請稍後再試。', savedAt: null });
  });
});

describe('copyDivision (S06 DIV2)', () => {
  const CREATED_ID = '55555555-5555-4555-8555-555555555555';
  const OTHER_ID = '66666666-6666-4666-8666-666666666666';

  it('copies a trusted division with the authorised revision and returns the new id and revision', async () => {
    vi.mocked(copyDivisionAtomically).mockResolvedValue({
      ok: true, revision: 8, divisionId: CREATED_ID, divisionOrder: 2, name: '公開組 複本',
    });

    const state = await copyDivision(INITIAL, form({ sourceDivisionId: DIVISION_ID, revision: '7' }));

    expect(copyDivisionAtomically).toHaveBeenCalledExactlyOnceWith(TOURNAMENT_ID, DIVISION_ID, 7);
    expect(state).toMatchObject({ error: null, createdDivisionId: CREATED_ID, revision: 8, savedAt: expect.any(Number) });
    expect(revalidatePath).toHaveBeenCalledWith(`/t/${TOURNAMENT_ID}`);
  });

  it('ignores any submitted name or order: only the three CAS arguments reach the repository', async () => {
    vi.mocked(copyDivisionAtomically).mockResolvedValue({
      ok: true, revision: 8, divisionId: CREATED_ID, divisionOrder: 2, name: '公開組 複本',
    });

    await copyDivision(INITIAL, form({
      sourceDivisionId: DIVISION_ID, revision: '7',
      name: '<script>', divisionOrder: '1', targetOrder: '1', order: '1',
    }));

    expect(copyDivisionAtomically).toHaveBeenCalledExactlyOnceWith(TOURNAMENT_ID, DIVISION_ID, 7);
    expect(vi.mocked(copyDivisionAtomically).mock.calls[0]).toHaveLength(3);
  });

  it.each([
    ['a division outside the trusted schedule', OTHER_ID],
    ['a malformed id', 'not-a-uuid'],
    ['an empty id', ''],
  ])('returns RESOURCE_NOT_FOUND_ERROR for %s without writing', async (_label, sourceDivisionId) => {
    const state = await copyDivision(INITIAL, form({ sourceDivisionId, revision: '7' }));

    expect(state).toEqual({ error: '找不到指定的賽事資源，請重新整理後再試。', savedAt: null });
    expect(copyDivisionAtomically).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('refuses a stale revision and a tournament the user does not own before the repository', async () => {
    const stale = await copyDivision(INITIAL, form({ sourceDivisionId: DIVISION_ID, revision: '6' }));
    expect(stale.error).toBe('資料剛被其他分頁更新，請重新整理後再試。');

    vi.mocked(getTournamentDetail).mockResolvedValue(null);
    const notOwner = await copyDivision(INITIAL, form({ sourceDivisionId: DIVISION_ID, revision: '7' }));
    expect(notOwner.error).toBe('找不到這場賽事，或賽事已刪除。');
    expect(copyDivisionAtomically).not.toHaveBeenCalled();
  });

  it('turns a repository exception into GENERIC_ERROR', async () => {
    vi.mocked(copyDivisionAtomically).mockRejectedValue(new Error('duplicate key value violates unique constraint'));

    const state = await copyDivision(INITIAL, form({ sourceDivisionId: DIVISION_ID, revision: '7' }));

    expect(state).toEqual({ error: '無法儲存，請稍後再試。', savedAt: null });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('passes a repository refusal through without revalidating', async () => {
    vi.mocked(copyDivisionAtomically).mockResolvedValue({ ok: false, error: '複本名稱已用完，請先修改幾個複本的名稱後再試。' });

    const state = await copyDivision(INITIAL, form({ sourceDivisionId: DIVISION_ID, revision: '7' }));

    expect(state).toEqual({ error: '複本名稱已用完，請先修改幾個複本的名稱後再試。', savedAt: null });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe('F2b allocation action outcomes', () => {
  const stale = '資料剛被其他分頁更新，請重新整理後再試。';
  const fields = () => form({ divisionId: DIVISION_ID, revision: '7', courtIds: COURT_ID, dayIds: DAY_ID });

  it.each(['stale before read', 'changed during read'])('reports %s without calling RPC', async (kind) => {
    if (kind === 'stale before read') vi.mocked(readScheduleRevision).mockResolvedValue(8);
    else vi.mocked(readScheduleRevision).mockResolvedValueOnce(7).mockResolvedValueOnce(8);
    expect(await replaceDivisionResources(INITIAL, fields())).toEqual({ error: stale, savedAt: null, conflict: true });
    expect(replaceDivisionResourcesAtomically).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each(['conflict', 'locked'] as const)('returns the RPC %s without revalidation after a stable preflight', async (marker) => {
    const error = marker === 'conflict' ? stale : '目前有比賽正在進行，無法修改組別資源。';
    vi.mocked(replaceDivisionResourcesAtomically).mockResolvedValue({ ok: false, error, [marker]: true });
    expect(await replaceDivisionResources(INITIAL, fields())).toEqual({ error, savedAt: null, [marker]: true });
    expect(replaceDivisionResourcesAtomically).toHaveBeenCalledWith(
      TOURNAMENT_ID, DIVISION_ID, 7, [COURT_ID], expect.any(Array),
    );
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each(['revision', 'courtIds'])('rejects an invalid %s before RPC without setting a marker', async (field) => {
    const data = fields();
    data.set(field, 'invalid');
    expect(await replaceDivisionResources(INITIAL, data)).toEqual({ error: expect.any(String), savedAt: null });
    expect(replaceDivisionResourcesAtomically).not.toHaveBeenCalled();
  });

  it('marks the result unknown when the repository throws', async () => {
    vi.mocked(replaceDivisionResourcesAtomically).mockRejectedValue(new Error('transport'));
    expect(await replaceDivisionResources(INITIAL, fields())).toEqual({
      error: '無法儲存，請稍後再試。', savedAt: null, outcomeUnknown: true,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe('F2b metadata write-after-read', () => {
  it('returns the version read after the owner-scoped rename', async () => {
    vi.mocked(updateDivision).mockResolvedValue({ ok: true });
    vi.mocked(readScheduleRevision).mockResolvedValue(8);
    expect(await renameDivision(INITIAL, form({ divisionId: DIVISION_ID, name: '新名稱' })))
      .toEqual({ error: null, savedAt: expect.any(Number), revision: 8 });
    expect(updateDivision).toHaveBeenCalledWith(TOURNAMENT_ID, 'owner', DIVISION_ID, '新名稱');
    expect(vi.mocked(updateDivision).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(readScheduleRevision).mock.invocationCallOrder[0]);
  });

  it.each([
    ['rename', renameDivision, updateDivision],
    ['details', updateDivisionRulesDetails, updateDivisionDetails],
  ] as const)('keeps %s successful if the post-write version read fails', async (_label, action, update) => {
    vi.mocked(update).mockResolvedValue({ ok: true });
    vi.mocked(readScheduleRevision).mockRejectedValue(new Error('read failed'));
    expect(await action(INITIAL, form({ divisionId: DIVISION_ID, name: '新名稱', teamCap: '16' })))
      .toEqual({ error: null, savedAt: expect.any(Number) });
    expect(update).toHaveBeenCalledTimes(1);
    expect(readScheduleRevision).toHaveBeenCalledWith(TOURNAMENT_ID);
    expect(revalidatePath).toHaveBeenCalledWith(`/t/${TOURNAMENT_ID}`);
  });
});
