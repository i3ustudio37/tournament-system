import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import * as actions from '@/app/(app)/t/[id]/schedule-draft-actions';
import type { ScheduleEditState } from '@/app/(app)/t/[id]/schedule-edit-actions';
import type { EventSchedule } from '@/lib/divisions/types';
import { LEGACY_COURT_SHARING } from '@/lib/tournaments/court-sharing';
import { defaultStageConfig } from './config';
import type { ScheduleEditMatch } from './locked-placement';
import type { ScheduleDraftRow } from './schedule-draft-model';
import type { StageRecord } from './types';

const repo = vi.hoisted(() => ({
  tournament: vi.fn(), calls: vi.fn(), revision: vi.fn(), matches: vi.fn(),
  draftVersion: vi.fn(), draftRows: vi.fn(), write: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: async () => ({ id: 'owner' }) }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: repo.tournament,
  listTeams: async () => [{ id: 'a', name: '甲隊' }, { id: 'b', name: '乙隊' }],
}));
vi.mock('@/lib/calls/repository', () => ({ listMatchCalls: repo.calls }));
vi.mock('@/lib/stages/repository', () => ({
  readScheduleRevision: repo.revision, listStages: async () => [stage],
}));
vi.mock('@/lib/divisions/repository', () => ({
  readEventSchedule: async () => schedule,
  readSchedulePolicy: async () => LEGACY_COURT_SHARING,
}));
vi.mock('@/lib/stages/schedule-edit-repository', async (importOriginal) => ({
  ...await importOriginal<typeof import('./schedule-edit-repository')>(),
  listScheduleEditMatches: repo.matches,
}));
vi.mock('@/lib/stages/schedule-draft-repository', () => ({
  readScheduleDraftVersion: repo.draftVersion, listScheduleDraftRows: repo.draftRows, callScheduleDraftRpc: repo.write,
}));

const id = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const tournamentId = id(1);
const dayId = id(2);
const nextDayId = id(3);
const stage: StageRecord = {
  id: id(4), divisionId: id(5), stageOrder: 1, name: '預賽',
  format: 'round_robin', config: defaultStageConfig('round_robin'), status: 'active',
};
const time = (clock: string, day = '12') => `2026-12-${day}T${clock}:00+08:00`;
const a: ScheduleEditMatch = {
  id: id(6), stageId: stage.id, matchKey: 'rr:g1:r1:m1', matchNo: 1, roundNo: 1, groupNo: 1,
  teamAId: 'a', teamBId: 'b', scoreA: null, scoreB: null, endScores: null, status: 'pending',
  conditional: false, actualStartedAt: null, courtNo: 1, scheduledAt: time('09:00'),
  exactTime: true, scheduleLocked: false,
};
const b = { ...a, id: id(7), matchKey: 'rr:g1:r1:m2', matchNo: 2,
  teamAId: 'c', teamBId: 'd', courtNo: 2, scheduledAt: time('10:00') };
const schedule: EventSchedule = {
  courts: [1, 2, 3].map(courtNo => ({ id: String(courtNo), courtNo, name: null })),
  days: [
    { id: dayId, date: '2026-12-12', dayOrder: 1, startMinute: 480, endMinute: 1200, breaks: [] },
    { id: nextDayId, date: '2026-12-13', dayOrder: 2, startMinute: 480, endMinute: 1200, breaks: [] },
  ],
  divisions: [{ id: stage.divisionId, name: '一般組', divisionOrder: 1, courtNos: [1, 2], dayIndexes: [0, 1], dayWindows: [] }],
};
const initial: ScheduleEditState = { error: null, conflicts: [], savedAt: null };
const statusError = '無法調整已叫場、已開始或已有比分的比賽。';
const staleMatchError = '賽程已更新，請再操作一次。';
const staleDraftError = '草稿已在其他視窗變更，請再操作一次。';
const retryMove = '無法移動場次，請確認場地、比賽日、時間與場次狀態後再試一次。';

function form(fields: Record<string, string> = {}) {
  const data = new FormData();
  for (const [name, value] of Object.entries({ tournamentId, expectedDraftVersion: '5', ...fields })) data.set(name, value);
  return data;
}
function move(fields: Record<string, string> = {}) {
  return form({
    matchId: a.id, dayId, courtNo: '1', startTime: '11:00',
    expectedDayId: dayId, expectedCourtNo: '1', expectedStartTime: '09:00', expectedLocked: 'false',
    ...fields,
  });
}
function swap() {
  return form({
    matchA: a.id, matchB: b.id,
    expectedADayId: dayId, expectedACourtNo: '1', expectedAStartTime: '09:00', expectedALocked: 'false',
    expectedBDayId: dayId, expectedBCourtNo: '2', expectedBStartTime: '10:00', expectedBLocked: 'false',
  });
}
function locks(ids: string[], locked: boolean) {
  const data = form({ locked: String(locked) });
  for (const id of ids) data.append('matchIds', id);
  return data;
}
function draft(overrides: Partial<ScheduleDraftRow> = {}): ScheduleDraftRow {
  return {
    match_id: a.id, court_no: 2, scheduled_at: time('11:00'), schedule_locked: false,
    source_court_no: 1, source_scheduled_at: time('09:00'), source_schedule_locked: false,
    match_no: a.matchNo, source_match_no: a.matchNo,
    ...overrides,
  };
}
const common = { p_tournament_id: tournamentId, p_expected_version: 5 };

beforeEach(() => {
  vi.resetAllMocks();
  repo.tournament.mockResolvedValue({ id: tournamentId, publishedAt: time('08:00'), isPublic: true });
  repo.calls.mockResolvedValue([]);
  repo.matches.mockResolvedValue([a, b]);
  repo.revision.mockResolvedValue(27);
  repo.draftVersion.mockResolvedValue(5);
  repo.draftRows.mockResolvedValue([]);
  repo.write.mockResolvedValue({ ok: true, version: 6, count: 1 });
});

it.each([
  { dayId, courtNo: '1', day: '12' },
  { dayId: nextDayId, courtNo: '1', day: '13' },
  { dayId, courtNo: '2', day: '12' },
])('B-1 writes a draft move to $dayId court $courtNo and only revalidates the owner page', async (target) => {
  expect(await actions.saveDraftMove(initial, move({ dayId: target.dayId, courtNo: target.courtNo })))
    .toMatchObject({ error: null, savedAt: expect.any(Number), draftVersion: 6 });
  expect(repo.write).toHaveBeenCalledExactlyOnceWith('save_schedule_draft_v1', {
    ...common,
    p_changes: [{
      match_id: a.id, court_no: Number(target.courtNo), scheduled_at: time('11:00', target.day),
      schedule_locked: false, expected_court_no: 1, expected_scheduled_at: a.scheduledAt, expected_schedule_locked: false,
    }],
  });
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith(`/t/${tournamentId}`);
});

it('B-2 swaps both effective placements in one write', async () => {
  repo.draftRows.mockResolvedValue([draft({ court_no: 1, scheduled_at: time('09:30') })]);
  const data = swap();
  data.set('expectedAStartTime', '09:30');
  await actions.saveDraftSwap(initial, data);
  expect(repo.write).toHaveBeenCalledExactlyOnceWith('save_schedule_draft_v1', {
    ...common,
    p_changes: [
      {
        match_id: a.id, court_no: 2, scheduled_at: b.scheduledAt, schedule_locked: false,
        expected_court_no: 1, expected_scheduled_at: time('09:30'), expected_schedule_locked: false,
      },
      {
        match_id: b.id, court_no: 1, scheduled_at: time('09:30'), schedule_locked: false,
        expected_court_no: 2, expected_scheduled_at: b.scheduledAt, expected_schedule_locked: false,
      },
    ],
  });
});

it('B-2 unlocks a draft placement with one write', async () => {
  repo.draftRows.mockResolvedValue([draft({ schedule_locked: true })]);
  await actions.saveDraftLocks(initial, locks([a.id], false));
  expect(repo.write).toHaveBeenCalledExactlyOnceWith('save_schedule_draft_v1', {
    ...common, p_changes: [{
      match_id: a.id, court_no: 2, scheduled_at: time('11:00'), schedule_locked: false,
      expected_court_no: 2, expected_scheduled_at: time('11:00'), expected_schedule_locked: true,
    }],
  });
});

it('B-2 locks 1,001 matches in one RPC and rejects a batch above 20,000', async () => {
  const matches = Array.from({ length: 1001 }, (_, index) => ({
    ...a, id: id(index + 100), matchKey: `rr:g1:r1:m${index + 1}`,
    courtNo: index + 1, teamAId: null, teamBId: null,
  }));
  repo.matches.mockResolvedValue(matches);
  await actions.saveDraftLocks(initial, locks(matches.map((match) => match.id), true));
  expect(repo.write).toHaveBeenCalledExactlyOnceWith('save_schedule_draft_v1', {
    ...common, p_changes: expect.arrayContaining([
      expect.objectContaining({ match_id: matches[0].id, schedule_locked: true }),
      expect.objectContaining({ match_id: matches[1000].id, schedule_locked: true }),
    ]),
  });
  expect(repo.write.mock.calls[0][1].p_changes).toHaveLength(1001);
  repo.write.mockClear();
  const oversized = Array.from({ length: 20_001 }, (_, index) => id(index + 100));
  expect(await actions.saveDraftLocks(initial, locks(oversized, true))).toMatchObject({ refresh: true });
  expect(repo.write).not.toHaveBeenCalled();
});

it.each<{ name: string; fields?: Partial<ScheduleEditMatch> }>([
  { name: 'playing', fields: { status: 'playing' } },
  { name: 'done', fields: { status: 'done' } },
  { name: 'scored', fields: { scoreA: 0 } },
  { name: 'with end scores', fields: { endScores: [] } },
  { name: 'started', fields: { actualStartedAt: a.scheduledAt } },
  { name: 'called' },
])('B-3 refuses a $name match in a forged move or swap', async ({ fields }) => {
  if (fields) repo.matches.mockResolvedValue([{ ...a, ...fields }, b]);
  else repo.calls.mockResolvedValue([{ matchId: a.id }]);
  expect(await actions.saveDraftMove(initial, move())).toMatchObject({ error: statusError });
  if (fields) repo.matches.mockResolvedValue([a, { ...b, ...fields }]);
  else repo.calls.mockResolvedValue([{ matchId: b.id }]);
  expect(await actions.saveDraftSwap(initial, swap())).toMatchObject({ error: statusError });
  expect(repo.write).not.toHaveBeenCalled();
});

it('B-3 refuses a move when the effective placement is locked', async () => {
  repo.draftRows.mockResolvedValue([draft({ schedule_locked: true })]);
  expect(await actions.saveDraftMove(initial, move({
    expectedCourtNo: '2', expectedStartTime: '11:00', expectedLocked: 'true',
  }))).toMatchObject({ error: '無法移動已鎖定的場次。' });
  expect(repo.write).not.toHaveBeenCalled();
});

it('B-4 only brackets draft reads, so a live revision change cannot invalidate the warning key', async () => {
  repo.revision.mockResolvedValueOnce(27).mockResolvedValue(28);
  const form = move({ courtNo: '2', startTime: '10:00' });
  const warning = await actions.saveDraftMove(initial, form);
  expect(warning).toMatchObject({ status: 'needs_confirmation', revision: 5, warningKey: expect.any(String) });
  expect(repo.write).not.toHaveBeenCalled();
  expect((await actions.saveDraftMove(initial, form)).warningKey).toBe(warning.warningKey);
  form.set('warningKey', warning.warningKey!);
  expect(await actions.saveDraftMove(initial, form)).toMatchObject({ draftVersion: 6 });
  expect(repo.revision).not.toHaveBeenCalled();
  expect(repo.write.mock.calls[0][1]).not.toHaveProperty('p_expected_revision');
  const [before, after] = repo.draftVersion.mock.invocationCallOrder;
  expect(repo.matches.mock.invocationCallOrder[0]).toBeGreaterThan(before);
  expect(repo.draftRows.mock.invocationCallOrder[0]).toBeLessThan(after);
});

it('B-5 requests a refresh for a stale tab, an in-flight change, and a write racing the snapshot', async () => {
  repo.draftVersion.mockResolvedValueOnce(6).mockResolvedValueOnce(6)
    .mockResolvedValueOnce(5).mockResolvedValueOnce(6);
  for (let i = 0; i < 2; i++) {
    expect(await actions.saveDraftMove(initial, move())).toMatchObject({ error: staleDraftError, refresh: true });
  }
  expect(repo.write).not.toHaveBeenCalled();
  repo.write.mockResolvedValueOnce({ ok: false, code: 'stale_draft' });
  const result = await actions.saveDraftMove(initial, move());
  expect(result).toMatchObject({ error: staleDraftError, refresh: true });
  expect(result).not.toHaveProperty('draftVersion');
});

it('B-21 rejects stale move, swap and lock expectations and rejects missing fields', async () => {
  repo.matches.mockResolvedValue([a, { ...b, courtNo: 1 }]);
  expect(await actions.saveDraftSwap(initial, swap())).toMatchObject({ error: staleMatchError, refresh: true });
  repo.matches.mockResolvedValue([{ ...a, courtNo: 2 }, b]);
  expect(await actions.saveDraftMove(initial, move())).toMatchObject({ error: staleMatchError, refresh: true });
  repo.matches.mockResolvedValue([{ ...a, scheduleLocked: true }, b]);
  expect(await actions.saveDraftMove(initial, move())).toMatchObject({ error: staleMatchError, refresh: true });
  const missing = move();
  missing.delete('expectedLocked');
  expect(await actions.saveDraftMove(initial, missing)).toMatchObject({ error: retryMove, refresh: true });
  expect(repo.write).not.toHaveBeenCalled();
});

it('B-21 locks a match at the position just read from the board', async () => {
  repo.matches.mockResolvedValue([{ ...a, courtNo: 2, scheduledAt: time('11:30') }, b]);
  expect(await actions.saveDraftLocks(initial, locks([a.id], true))).toMatchObject({ draftVersion: 6 });
  expect(repo.write).toHaveBeenCalledExactlyOnceWith('save_schedule_draft_v1', {
    ...common, p_changes: [{
      match_id: a.id, court_no: 2, scheduled_at: time('11:30'), schedule_locked: true,
      expected_court_no: 2, expected_scheduled_at: time('11:30'), expected_schedule_locked: false,
    }],
  });
});

it('B-7 lists a called match, removes it from the draft and then applies the remainder', async () => {
  const remaining = draft({
    match_id: b.id, source_court_no: 2, source_scheduled_at: time('10:00'), scheduled_at: time('12:00'),
    match_no: b.matchNo, source_match_no: b.matchNo,
  });
  repo.draftRows.mockResolvedValue([draft(), remaining]);
  repo.calls.mockResolvedValue([{ matchId: a.id }]);
  expect(await actions.applyScheduleDraft(initial, form())).toMatchObject({
    draftConflicts: [{ matchId: a.id, matchNo: 1, teamA: '甲隊', teamB: '乙隊', reason: 'not_movable' }],
    savedAt: null,
  });
  expect(repo.write).not.toHaveBeenCalled();
  const remove = form({ matchIds: a.id });
  expect(await actions.removeDraftMatches(initial, remove)).toMatchObject({ draftVersion: 6 });
  expect(repo.write).toHaveBeenCalledExactlyOnceWith('remove_schedule_draft_matches_v1', { ...common, p_match_ids: [a.id] });

  repo.draftRows.mockResolvedValue([remaining]);
  repo.draftVersion.mockResolvedValue(6);
  repo.write.mockResolvedValueOnce({ ok: true, version: 7, revision: 28, applied: 1 });
  expect(await actions.applyScheduleDraft(initial, form({ expectedDraftVersion: '6' })))
    .toMatchObject({ draftVersion: 7, changedCount: 1 });
  expect(repo.write).toHaveBeenLastCalledWith('apply_schedule_draft_v1', {
    ...common, p_expected_version: 6, p_expected_revision: 27,
  });
  expect(revalidatePath).toHaveBeenCalledWith(`/t/${tournamentId}/schedule`);
});

it('B-7 reports all changed sources and invalid placements before writing', async () => {
  repo.draftRows.mockResolvedValue([
    draft(),
    draft({
      match_id: b.id, source_court_no: 2, source_scheduled_at: time('10:00'), court_no: 3,
      match_no: b.matchNo, source_match_no: b.matchNo,
    }),
  ]);
  repo.matches.mockResolvedValue([{ ...a, scheduleLocked: true }, b]);
  expect(await actions.applyScheduleDraft(initial, form())).toMatchObject({
    draftConflicts: [
      { matchId: a.id, reason: 'source_changed' }, { matchId: b.id, reason: 'invalid_placement' },
    ],
  });
  expect(repo.write).not.toHaveBeenCalled();
});

it('B-8 requests a fresh warning key when a new collision appears', async () => {
  repo.draftRows.mockResolvedValue([draft({ scheduled_at: time('10:00') })]);
  const data = form();
  const warning = await actions.applyScheduleDraft(initial, data);
  expect(warning).toMatchObject({ status: 'needs_confirmation', conflicts: [expect.stringContaining('時間重疊')] });
  expect(repo.write).not.toHaveBeenCalled();
  data.set('warningKey', warning.warningKey!);
  repo.matches.mockResolvedValue([a, b, { ...b, id: id(8), matchKey: 'rr:g1:r1:m3', matchNo: 3, teamAId: 'e', teamBId: 'f' }]);
  const updated = await actions.applyScheduleDraft(initial, data);
  expect(updated).toMatchObject({ status: 'needs_confirmation', conflicts: [expect.any(String), expect.any(String)] });
  expect(updated.warningKey).not.toBe(warning.warningKey);
  expect(repo.write).not.toHaveBeenCalled();
  data.set('warningKey', updated.warningKey!);
  repo.write.mockResolvedValueOnce({ ok: true, version: 6, revision: 28, applied: 1 });
  expect(await actions.applyScheduleDraft(initial, data)).toMatchObject({ draftVersion: 6 });
  expect(repo.write).toHaveBeenCalledExactlyOnceWith('apply_schedule_draft_v1', { ...common, p_expected_revision: 27 });
});

it('QA-199 previews warnings even with a matching warning key and does not write or revalidate', async () => {
  repo.draftRows.mockResolvedValue([draft({ scheduled_at: time('10:00') })]);
  const firstPreview = await actions.applyScheduleDraft(initial, form({ preview: '1' }));
  expect(firstPreview).toMatchObject({
    status: 'needs_confirmation', revision: 5, warningKey: expect.any(String),
    conflicts: [expect.stringContaining('時間重疊')], savedAt: null,
  });
  const secondPreview = await actions.applyScheduleDraft(initial, form({
    preview: '1', warningKey: firstPreview.warningKey!,
  }));
  expect(secondPreview).toEqual(firstPreview);
  expect(repo.write).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('QA-199 returns ready for a warning-free preview without writing or revalidating', async () => {
  repo.draftRows.mockResolvedValue([draft()]);
  expect(await actions.applyScheduleDraft(initial, form({ preview: '1' }))).toEqual({
    error: null, conflicts: [], savedAt: null, revision: 5, ready: true,
  });
  expect(repo.write).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('QA-199 lists draft conflicts during preview without writing', async () => {
  repo.draftRows.mockResolvedValue([draft()]);
  repo.calls.mockResolvedValue([{ matchId: a.id }]);
  expect(await actions.applyScheduleDraft(initial, form({ preview: '1' }))).toMatchObject({
    draftConflicts: [{ matchId: a.id, matchNo: 1, teamA: '甲隊', teamB: '乙隊', reason: 'not_movable' }],
    savedAt: null,
  });
  expect(repo.write).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('QA-199 requests a refresh when previewing a stale draft', async () => {
  repo.draftRows.mockResolvedValue([draft()]);
  repo.draftVersion.mockResolvedValue(6);
  expect(await actions.applyScheduleDraft(initial, form({ preview: '1' }))).toEqual({
    error: staleDraftError, conflicts: [], savedAt: null, refresh: true,
  });
  expect(repo.write).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('B-9 brackets the reads with the live revision, refreshes on drift and accepts a retry', async () => {
  repo.draftRows.mockResolvedValue([draft()]);
  repo.revision.mockResolvedValueOnce(26);
  const error = { error: '賽程已更新，請再按一次套用。', refresh: true, savedAt: null };
  expect(await actions.applyScheduleDraft(initial, form())).toMatchObject(error);
  expect(repo.write).not.toHaveBeenCalled();
  const [before, after] = repo.revision.mock.invocationCallOrder;
  for (const read of [repo.matches, repo.draftRows, repo.calls]) {
    expect(read.mock.invocationCallOrder[0]).toBeGreaterThan(before);
    expect(read.mock.invocationCallOrder[0]).toBeLessThan(after);
  }
  repo.write.mockResolvedValueOnce({ ok: false, code: 'stale_revision' })
    .mockResolvedValueOnce({ ok: true, version: 6, revision: 28, applied: 1 });
  expect(await actions.applyScheduleDraft(initial, form())).toMatchObject(error);
  expect(await actions.applyScheduleDraft(initial, form())).toMatchObject({ error: null, draftVersion: 6 });
});

it('B-10 discards with the draft version and revalidates only the owner page', async () => {
  repo.write.mockResolvedValueOnce({ ok: true, version: 6 });
  expect(await actions.discardScheduleDraft(initial, form())).toMatchObject({ error: null, draftVersion: 6 });
  expect(repo.write).toHaveBeenCalledExactlyOnceWith('discard_schedule_draft_v1', common);
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith(`/t/${tournamentId}`);
});

it('B-19 blocks a live court collision in the precheck and handles one returned by the RPC', async () => {
  repo.draftRows.mockResolvedValue([draft({ scheduled_at: time('10:00') })]);
  repo.calls.mockResolvedValueOnce([{ matchId: b.id }]);
  const blocked = await actions.applyScheduleDraft(initial, form());
  expect(blocked.error).toContain('重疊');
  expect(repo.write).not.toHaveBeenCalled();
  const warning = await actions.applyScheduleDraft(initial, form());
  repo.write.mockResolvedValueOnce({
    ok: false, code: 'court_overlap_active',
    activeOverlap: {
      match: { stageId: a.stageId, matchId: a.id, matchKey: a.matchKey },
      other: { stageId: b.stageId, matchId: b.id, matchKey: b.matchKey },
      blocked: [{ matchId: b.id, called: true, started: false }],
    },
  });
  const result = await actions.applyScheduleDraft(initial, form({ warningKey: warning.warningKey! }));
  expect(result.error).toContain('重疊');
  expect(result).not.toHaveProperty('draftVersion');
  expect(result).not.toHaveProperty('refresh');
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('C-20 renumbers the draft with its version and revalidates the owner page', async () => {
  repo.write.mockResolvedValue({ ok: true, version: 6, count: 2, changed: 0 });
  expect(await actions.saveDraftRenumber(initial, form()))
    .toMatchObject({ error: null, draftVersion: 6, savedAt: expect.any(Number) });
  expect(repo.write).toHaveBeenCalledExactlyOnceWith('renumber_schedule_draft_v1', common);
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith(`/t/${tournamentId}`);
});

it.each([
  ['stale_draft', staleDraftError],
  ['not_found', '找不到這場賽事，或賽事已刪除。'],
  ['tournament_not_published', '無法調整尚未發布的賽事。'],
  ['unknown', '無法依時間重新編號，請重新整理後再試一次。'],
])('C-20 requests a refresh for %s from the renumber repository', async (code, error) => {
  repo.write.mockResolvedValueOnce({ ok: false, code });
  expect(await actions.saveDraftRenumber(initial, form())).toMatchObject({ error, refresh: true, savedAt: null });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('C-20 returns not found without writing an unauthorized renumber request', async () => {
  repo.tournament.mockResolvedValue(null);
  expect(await actions.saveDraftRenumber(initial, form()))
    .toMatchObject({ error: '找不到這場賽事，或賽事已刪除。', refresh: true });
  expect(repo.write).not.toHaveBeenCalled();
});

it.each([
  ['a called match', 'not_movable'],
  ['a number reserved by another match', 'number_taken'],
  ['a changed live number', 'source_changed'],
])('C-21 blocks %s before applying its number-only draft', async (_case, reason) => {
  repo.draftRows.mockResolvedValue([draft({ court_no: a.courtNo!, scheduled_at: a.scheduledAt!, match_no: b.matchNo })]);
  if (reason === 'not_movable') repo.calls.mockResolvedValue([{ matchId: a.id }]);
  if (reason === 'source_changed') repo.matches.mockResolvedValue([{ ...a, matchNo: 3 }, b]);
  expect(await actions.applyScheduleDraft(initial, form())).toMatchObject({
    draftConflicts: [{ matchId: a.id, reason, numberChanged: true }], savedAt: null,
  });
  expect(repo.write).not.toHaveBeenCalled();
});

it('C-21 uses the final numbers for a swap and maps an unknown write result to a refresh', async () => {
  repo.draftRows.mockResolvedValue([
    draft({ court_no: a.courtNo!, scheduled_at: a.scheduledAt!, match_no: b.matchNo }),
    draft({ match_id: b.id, court_no: b.courtNo!, scheduled_at: b.scheduledAt!,
      source_court_no: b.courtNo!, source_scheduled_at: b.scheduledAt!, source_match_no: b.matchNo, match_no: a.matchNo }),
  ]);
  repo.write.mockResolvedValueOnce({ ok: false, code: 'unknown' });
  expect(await actions.applyScheduleDraft(initial, form()))
    .toMatchObject({ error: '無法套用草稿，請重新整理後再試一次。', refresh: true });
  expect(repo.write).toHaveBeenCalledExactlyOnceWith('apply_schedule_draft_v1', { ...common, p_expected_revision: 27 });
});

it('C-21 annotates every RPC conflict with the number change from its draft row', async () => {
  repo.draftRows.mockResolvedValue([draft({ match_no: 3 }), draft({
    match_id: b.id, court_no: 2, scheduled_at: time('12:00'), source_court_no: 2, source_scheduled_at: time('10:00'),
    match_no: b.matchNo, source_match_no: b.matchNo,
  })]);
  repo.write.mockResolvedValue({
    ok: false, code: 'draft_conflicts',
    conflicts: [{ matchId: a.id, reason: 'invalid_placement' }, { matchId: b.id, reason: 'source_changed' }],
  });
  expect(await actions.applyScheduleDraft(initial, form())).toMatchObject({
    draftConflicts: [
      { matchId: a.id, reason: 'invalid_placement', numberChanged: true },
      { matchId: b.id, reason: 'source_changed', numberChanged: false },
    ],
  });
});

it.each([
  [null, '找不到這場賽事，或賽事已刪除。'],
  [{ id: tournamentId, publishedAt: null, isPublic: false }, '無法調整尚未發布的賽事。'],
])('C-22 checks tournament existence and publication before staleness', async (detail, error) => {
  repo.tournament.mockResolvedValueOnce({ id: tournamentId, publishedAt: time('08:00'), isPublic: true })
    .mockResolvedValueOnce(detail)
    .mockResolvedValueOnce({ id: tournamentId, publishedAt: time('08:00'), isPublic: true })
    .mockResolvedValueOnce(detail);
  repo.draftVersion.mockResolvedValue(6);
  repo.revision.mockResolvedValueOnce(27).mockResolvedValue(28);
  expect(await actions.saveDraftMove(initial, move())).toMatchObject({ error, refresh: true });
  expect(await actions.applyScheduleDraft(initial, form())).toMatchObject({ error, refresh: true });
  expect(repo.write).not.toHaveBeenCalled();
});

it('C-22 checks stale live revision before stale draft version when applying', async () => {
  repo.draftVersion.mockResolvedValue(6);
  repo.revision.mockResolvedValueOnce(27).mockResolvedValue(28);
  expect(await actions.applyScheduleDraft(initial, form()))
    .toMatchObject({ error: '賽程已更新，請再按一次套用。', refresh: true });
  expect(repo.write).not.toHaveBeenCalled();
});

it.each([
  ['move', actions.saveDraftMove, move],
  ['swap', actions.saveDraftSwap, swap],
  ['lock', actions.saveDraftLocks, () => locks([a.id], true)],
  ['apply', actions.applyScheduleDraft, form],
  ['discard', actions.discardScheduleDraft, form],
  ['remove', actions.removeDraftMatches, () => form({ matchIds: a.id })],
] as const)('C-23 hides an unauthorized tournament from the %s action', async (_name, action, input) => {
  repo.tournament.mockResolvedValue(null);
  expect(await action(initial, input())).toMatchObject({ error: '找不到這場賽事，或賽事已刪除。' });
  expect(repo.write).not.toHaveBeenCalled();
});

it('C-25 saves exactly seven keys per match even when the draft has a changed number', async () => {
  repo.draftRows.mockResolvedValue([draft({ court_no: 1, scheduled_at: time('09:30'), match_no: 3 })]);
  const data = swap();
  data.set('expectedAStartTime', '09:30');
  expect(await actions.saveDraftSwap(initial, data)).toMatchObject({ draftVersion: 6 });
  const [, { p_changes }] = repo.write.mock.calls[0];
  expect(p_changes.map((change: object) => Object.keys(change).sort())).toEqual(Array(2).fill([
    'court_no', 'expected_court_no', 'expected_schedule_locked', 'expected_scheduled_at',
    'match_id', 'schedule_locked', 'scheduled_at',
  ]));
});

it('C-22 returns not found when the tournament disappears between revision reads', async () => {
  repo.tournament.mockResolvedValueOnce({ id: tournamentId, publishedAt: time('08:00'), isPublic: true })
    .mockResolvedValueOnce(null);
  repo.draftVersion.mockResolvedValueOnce(5).mockResolvedValueOnce(0);
  repo.revision.mockResolvedValueOnce(27).mockRejectedValueOnce(new Error('無法載入賽程版本。'));
  expect(await actions.applyScheduleDraft(initial, form()))
    .toMatchObject({ error: '找不到這場賽事，或賽事已刪除。', refresh: true });
  expect(repo.write).not.toHaveBeenCalled();
});
