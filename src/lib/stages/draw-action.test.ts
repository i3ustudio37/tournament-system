import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/calls/repository', () => ({ listMatchCalls: async () => [] }));
vi.mock('@/lib/teams/withdrawal-sweep', () => ({ sweepAfterWrite: vi.fn() }));
vi.mock('@/lib/teams/withdrawal', () => ({ listTeamWithdrawals: async () => [] }));

const mocks = vi.hoisted(() => ({
  adjustStageScheduleAtomically: vi.fn(),
  changeStageStructureAtomically: vi.fn(),
  cryptoRng: vi.fn(),
  deleteStage: vi.fn(),
  getTournamentDetail: vi.fn(),
  insertStage: vi.fn(),
  listCurrentDrawRecords: vi.fn(),
  listCurrentDrawSnapshots: vi.fn(),
  listDivisionTargets: vi.fn(),
  listMatches: vi.fn(),
  listMatchesForDivision: vi.fn(),
  listScoredMatches: vi.fn(),
  listStageEntries: vi.fn(),
  listStageEntriesForDivision: vi.fn(),
  listStages: vi.fn(),
  listStagesForDivision: vi.fn(),
  listTeams: vi.fn(),
  listTeamsForDivision: vi.fn(),
  moveStage: vi.fn(),
  persistDivisionSchedulesAtomically: vi.fn(),
  persistSwissRoundAtomically: vi.fn(),
  persistTournamentScheduleAtomically: vi.fn(),
  previewStageStructureChange: vi.fn(),
  readEventSchedule: vi.fn(),
  readSchedulePolicy: vi.fn(async () => ({ mode: 'sequential' as const, fillIdleCourts: true })),
  readScheduleRevision: vi.fn(),
  readDrawSnapshot: vi.fn(),
  readTournamentIdForStage: vi.fn(),
  redrawStageAtomically: vi.fn(),
  replaceDivisionStagePlanAtomically: vi.fn(),
  revalidatePath: vi.fn(),
  requireUser: vi.fn(),
  updateStage: vi.fn(),
}));

vi.mock('@/lib/stages/schedule-edit-repository', async (load) => ({
  ...await load<typeof import('@/lib/stages/schedule-edit-repository')>(),
  adjustStageScheduleAtomically: mocks.adjustStageScheduleAtomically,
  isScheduleRevision: (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
  listScheduleEditMatches: mocks.listScoredMatches,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/stages/draw.server', () => ({ cryptoRng: mocks.cryptoRng }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/divisions/repository', () => ({
  readEventSchedule: mocks.readEventSchedule,
  readSchedulePolicy: mocks.readSchedulePolicy,
}));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listDivisionTargets: mocks.listDivisionTargets,
  listTeams: mocks.listTeams,
  listTeamsForDivision: mocks.listTeamsForDivision,
}));
vi.mock('@/lib/stages/repository', () => ({
  changeStageStructureAtomically: mocks.changeStageStructureAtomically,
  deleteStage: mocks.deleteStage,
  insertStage: mocks.insertStage,
  listCurrentDrawRecords: mocks.listCurrentDrawRecords,
  drawSnapshotsEqual: (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b),
  listCurrentDrawSnapshots: mocks.listCurrentDrawSnapshots,
  listMatches: mocks.listMatches,
  listMatchesForDivision: mocks.listMatchesForDivision,
  listScoredMatches: mocks.listScoredMatches,
  listStageEntries: mocks.listStageEntries,
  listStageEntriesForDivision: mocks.listStageEntriesForDivision,
  listStages: mocks.listStages,
  listStagesForDivision: mocks.listStagesForDivision,
  moveStage: mocks.moveStage,
  persistDivisionSchedulesAtomically: mocks.persistDivisionSchedulesAtomically,
  persistSwissRoundAtomically: mocks.persistSwissRoundAtomically,
  persistTournamentScheduleAtomically: mocks.persistTournamentScheduleAtomically,
  previewStageStructureChange: mocks.previewStageStructureChange,
  readScheduleRevision: mocks.readScheduleRevision,
  readTournamentIdForStage: mocks.readTournamentIdForStage,
  redrawStageAtomically: mocks.redrawStageAtomically,
  readDrawSnapshot: mocks.readDrawSnapshot,
  replaceDivisionStagePlanAtomically: mocks.replaceDivisionStagePlanAtomically,
  STAGE_GRAPH_LOCKED_ERROR: '階段圖已鎖定',
  updateStage: mocks.updateStage,
}));

import { fixtureDivisionWith, fixtureSchedule } from '@/lib/divisions/fixtures';
import type { DrawSnapshot } from '@/lib/engine';
import { NEW_SWISS_TIEBREAK_RULE, swapInSnapshot } from '@/lib/engine';
import { defaultStageConfig } from '@/lib/stages/config';
import { eventTimestamp } from '@/lib/stages/mapping';
import * as scheduleGeneration from '@/lib/stages/generate';
import type { GeneratedStage } from '@/lib/stages/generate';
import type { StageRecord } from '@/lib/stages/types';
import type { TeamRecord, TournamentDetail } from '@/lib/teams/repository';
import {
  adjustStageAndSchedule,
  drawSwissRound,
  generateDivisionSchedules,
  generateSchedule,
  redrawStage,
} from '@/app/(app)/t/[id]/stages/actions';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

const TOURNAMENT_ID = '10000000-0000-4000-8000-000000000001';
const DIVISION_ID = '20000000-0000-4000-8000-000000000001';
const STAGE_ID = '30000000-0000-4000-8000-000000000001';
const TEAM_IDS = [
  '40000000-0000-4000-8000-000000000001',
  '40000000-0000-4000-8000-000000000002',
  '40000000-0000-4000-8000-000000000003',
  '40000000-0000-4000-8000-000000000004',
];

const DETAIL: TournamentDetail = {
  id: TOURNAMENT_ID,
  name: '抽籤整合測試',
  venue: null,
  publicSlug: 'draw-action-test',
  isPublic: false,
  publishedAt: null,
  createdAt: '2026-09-01T00:00:00.000Z',
  teamCount: TEAM_IDS.length,
  stageCount: 1,
  units: {},
};

function roster(ids: readonly string[] = TEAM_IDS): TeamRecord[] {
  return ids.map((id, index) => ({
    id,
    divisionId: DIVISION_ID,
    name: `隊伍 ${index + 1}`,
    org: `單位 ${index + 1}`,
    seed: index + 1,
    teamNo: index + 1,
    ...EMPTY_TEAM_STAFF,
  }));
}

function stage(): StageRecord {
  return {
    id: STAGE_ID,
    divisionId: DIVISION_ID,
    stageOrder: 1,
    name: '預賽',
    format: 'round_robin',
    config: { ...defaultStageConfig('round_robin'), groupCount: 1 },
    status: 'active',
  };
}

function groupDoubleStage(): StageRecord {
  return {
    ...stage(),
    format: 'group_double_elim',
    config: {
      ...defaultStageConfig('group_double_elim'),
      groupCount: 2,
      groupMethod: 'seed',
      sameUnit: 'allow',
    },
  };
}

function groupSnapshot(ids: readonly string[] = TEAM_IDS): Extract<DrawSnapshot, { kind: 'groups' }> {
  return {
    version: 1,
    kind: 'groups',
    method: 'random',
    sameUnit: 'separate',
    groupCount: 1,
    inputTeamIds: [...ids].sort(),
    groups: [[...ids]],
  };
}

function generationForm(mode?: string): FormData {
  const form = new FormData();
  form.set('tournamentId', TOURNAMENT_ID);
  if (mode !== undefined) form.set('mode', mode);
  return form;
}

const NO_DIVISIONS_STATE = {
  error: null,
  savedAt: null,
  warnings: [],
  matchCount: 0,
  generatedDivisionIds: [],
  renumbered: false,
  unplaced: [],
};

function redrawForm(reason = '  重新抽籤測試  '): FormData {
  const form = new FormData();
  form.set('tournamentId', TOURNAMENT_ID);
  form.set('divisionId', DIVISION_ID);
  form.set('stageId', STAGE_ID);
  form.set('reason', reason);
  return form;
}

function adjustmentForm(snapshot: unknown, reason = ''): FormData {
  const form = new FormData();
  form.set('tournamentId', TOURNAMENT_ID);
  form.set('divisionId', DIVISION_ID);
  form.set('stageId', STAGE_ID);
  form.set('expectedDrawVersion', '1');
  form.set('expectedRevision', '7');
  form.set('acknowledgedLockedMatchIds', '[]');
  form.set('snapshot', JSON.stringify(snapshot));
  form.set('reason', reason);
  return form;
}

function parseSnapshotForAction(raw: unknown): DrawSnapshot | null {
  if (raw === null || typeof raw !== 'object') return null;
  const snapshot = raw as Partial<DrawSnapshot> & { version?: unknown; adjusted?: unknown };
  if (snapshot.version !== 1 || snapshot.adjusted !== true) return null;
  if (snapshot.kind !== 'groups' && snapshot.kind !== 'bracket' && snapshot.kind !== 'group_double_elim') return null;
  return snapshot as DrawSnapshot;
}

function configureGeneration(
  teams = roster(),
  snapshots: Readonly<Record<string, DrawSnapshot>> = {},
): void {
  const schedule = fixtureSchedule({
    courtCount: 4,
    dayStartMinute: 9 * 60,
    dayEndMinute: 18 * 60,
  });
  const division = { ...schedule.divisions[0], id: DIVISION_ID, name: '公開組' };
  mocks.requireUser.mockResolvedValue({ id: 'owner-1' });
  mocks.getTournamentDetail.mockResolvedValue(DETAIL);
  mocks.listTeams.mockResolvedValue(teams);
  mocks.listStages.mockResolvedValue([stage()]);
  mocks.readEventSchedule.mockResolvedValue({ ...schedule, divisions: [division] });
  mocks.listCurrentDrawSnapshots.mockResolvedValue(snapshots);
  mocks.listScoredMatches.mockResolvedValue([]);
  mocks.readScheduleRevision.mockResolvedValue(7);
  mocks.persistTournamentScheduleAtomically.mockResolvedValue({
    ok: true,
    revision: 8,
    matchCount: 6,
    entryCount: teams.length,
    draws: [],
  });
  mocks.persistDivisionSchedulesAtomically.mockResolvedValue({
    ok: true,
    revision: 8,
    matchCount: 6,
    entryCount: teams.length,
    draws: [],
  });
  mocks.cryptoRng.mockReturnValue(() => 0.5);
}

function configureRedraw(): void {
  mocks.requireUser.mockResolvedValue({ id: 'owner-1' });
  mocks.getTournamentDetail.mockResolvedValue(DETAIL);
  mocks.listDivisionTargets.mockResolvedValue([
    { id: DIVISION_ID, name: '公開組', divisionOrder: 1, stageCount: 1 },
  ]);
  mocks.listStagesForDivision.mockResolvedValue([stage()]);
  mocks.listTeamsForDivision.mockResolvedValue(roster());
  mocks.listCurrentDrawSnapshots.mockResolvedValue({ [STAGE_ID]: groupSnapshot() });
  mocks.readScheduleRevision.mockResolvedValue(7);
  mocks.cryptoRng.mockReturnValue(() => 0.5);
  mocks.redrawStageAtomically.mockResolvedValue({ ok: true, revision: 8, stageId: STAGE_ID, version: 2, snapshot: groupSnapshot() });
}

function configureAdjustment(
  current: DrawSnapshot = groupSnapshot(),
  selectedStage: StageRecord = stage(),
): void {
  const schedule = fixtureSchedule({ courtCount: 4, dayStartMinute: 9 * 60, dayEndMinute: 18 * 60 });
  const division = { ...schedule.divisions[0], id: DIVISION_ID, name: '公開組' };
  mocks.requireUser.mockResolvedValue({ id: 'owner-1' });
  mocks.getTournamentDetail.mockResolvedValue(DETAIL);
  mocks.listDivisionTargets.mockResolvedValue([
    { id: DIVISION_ID, name: '公開組', divisionOrder: 1, stageCount: 1 },
  ]);
  mocks.listStages.mockResolvedValue([selectedStage]);
  mocks.listTeams.mockResolvedValue(roster());
  mocks.readEventSchedule.mockResolvedValue({ ...schedule, divisions: [division] });
  mocks.listCurrentDrawSnapshots.mockResolvedValue({ [STAGE_ID]: current });
  mocks.listCurrentDrawRecords.mockResolvedValue({ [STAGE_ID]: { drawVersion: 1, snapshot: current } });
  mocks.listScoredMatches.mockResolvedValue([]);
  mocks.readScheduleRevision.mockResolvedValue(7);
  mocks.adjustStageScheduleAtomically.mockImplementation(async ({ generated }: { generated: GeneratedStage[] }) => ({
    ok: true,
    matchCount: generated.reduce((count, entry) => count + entry.rows.length, 0),
  }));
  mocks.readDrawSnapshot.mockImplementation(parseSnapshotForAction);
}

function configurePublishedSwissRound() {
  const swiss: StageRecord = { ...stage(), format: 'swiss', config: {
    ...defaultStageConfig('swiss'), tiebreakRule: NEW_SWISS_TIEBREAK_RULE,
    roundCount: 2, time: { mode: 'timed', minutes: 40, bufferMinutes: 10 },
  } };
  configureAdjustment(groupSnapshot(), swiss);
  mocks.getTournamentDetail.mockResolvedValue({ ...DETAIL, isPublic: true, publishedAt: '2026-08-15T00:00:00Z' });
  mocks.listTeamsForDivision.mockResolvedValue(roster());
  mocks.listStageEntriesForDivision.mockResolvedValue(TEAM_IDS.map((teamId, index) => ({ stageId: STAGE_ID, teamId, seedInStage: index + 1 })));
  const oldRound = [0, 1].map((index) => ({ id: `swiss-first-${index}`, stageId: STAGE_ID,
    matchKey: `swiss:r1:m${index + 1}`, roundNo: 1, groupNo: null, teamAId: TEAM_IDS[index], teamBId: TEAM_IDS[index + 2],
    scoreA: 13, scoreB: 8, endScores: null, matchNo: index + 1, courtNo: index + 1,
    scheduledAt: eventTimestamp('2026-08-15', 540), exactTime: true, conditional: false, status: 'done' }));
  const reserved = oldRound.map((match, index) => ({ ...match, id: `swiss-reserved-${index}`,
    matchKey: `swiss:r2:m${index + 1}`, matchNo: index + 3, roundNo: 2, teamAId: null, teamBId: null,
    scoreA: null, scoreB: null, scheduledAt: eventTimestamp('2026-08-15', 580), status: 'pending' }));
  mocks.listScoredMatches.mockResolvedValue([...oldRound, ...reserved]);
  mocks.persistSwissRoundAtomically.mockResolvedValue({ ok: true, revision: 8 });
  return reserved;
}

describe('draw server actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns a retryable error when the second schedule revision read fails', async () => {
    configurePublishedSwissRound();
    mocks.readScheduleRevision.mockResolvedValueOnce(7).mockRejectedValueOnce(new Error('temporary read failure'));

    await expect(drawSwissRound({ error: null, savedAt: null }, redrawForm())).resolves.toEqual({
      error: '無法儲存，請稍後再試。',
      savedAt: null,
    });
    expect(mocks.readScheduleRevision).toHaveBeenCalledTimes(2);
    expect(mocks.persistSwissRoundAtomically).not.toHaveBeenCalled();
  });

  it('keeps the coordinates of published Swiss reservations and confirms the rest warning before filling them', async () => {
    const reserved = configurePublishedSwissRound();

    const request = redrawForm();
    const preview = await drawSwissRound({ error: null, savedAt: null }, request);
    expect(preview).toMatchObject({ status: 'needs_confirmation', revision: 7, warningKey: expect.any(String), warnings: [
      ...TEAM_IDS.map(() => expect.objectContaining({ kind: 'team_buffer', message: expect.stringContaining('09:50') })),
    ] });
    expect(mocks.persistSwissRoundAtomically).not.toHaveBeenCalled();
    request.set('warningRevision', '7');
    request.set('warningKey', preview.warningKey!);
    expect(await drawSwissRound(preview, request)).toMatchObject({ error: null, savedAt: expect.any(Number) });
    expect(mocks.persistSwissRoundAtomically).toHaveBeenCalledExactlyOnceWith(TOURNAMENT_ID, DIVISION_ID, STAGE_ID, 7,
      reserved.map(({ scheduledAt, courtNo, matchNo, matchKey }) => expect.objectContaining({
        scheduled_at: scheduledAt, court_no: courtNo, match_no: matchNo, match_key: matchKey,
      })));
  });

  it('creates a CSPRNG-backed snapshot on the first schedule generation', async () => {
    configureGeneration();

    await expect(generateSchedule(
      { error: null, savedAt: null, warnings: [], matchCount: 0 },
      generationForm(),
    )).resolves.toMatchObject({ error: null });

    expect(mocks.cryptoRng).toHaveBeenCalledTimes(1);
    expect(mocks.persistTournamentScheduleAtomically).toHaveBeenCalledWith(
      TOURNAMENT_ID,
      7,
      [expect.objectContaining({ drawSnapshot: expect.objectContaining({ kind: 'groups' }) })],
    );
  });

  it('reuses a still-applicable snapshot without drawing again', async () => {
    const saved = groupSnapshot();
    configureGeneration(roster(), { [STAGE_ID]: saved });

    await expect(generateSchedule(
      { error: null, savedAt: null, warnings: [], matchCount: 0 },
      generationForm(),
    )).resolves.toMatchObject({ error: null });

    expect(mocks.cryptoRng).not.toHaveBeenCalled();
    expect(mocks.persistTournamentScheduleAtomically).toHaveBeenCalledWith(
      TOURNAMENT_ID,
      7,
      [expect.objectContaining({ drawSnapshot: saved })],
    );
  });

  it('reuses the current adjusted snapshot when the organizer generates the schedule again', async () => {
    const manual = swapInSnapshot(groupSnapshot(), TEAM_IDS[0], TEAM_IDS[1]);
    configureGeneration(roster(), { [STAGE_ID]: manual });

    await expect(generateSchedule(
      { error: null, savedAt: null, warnings: [], matchCount: 0 },
      generationForm(),
    )).resolves.toMatchObject({ error: null });

    expect(mocks.cryptoRng).not.toHaveBeenCalled();
    expect(mocks.persistTournamentScheduleAtomically).toHaveBeenCalledWith(
      TOURNAMENT_ID,
      7,
      [expect.objectContaining({ drawSnapshot: manual })],
    );
  });

  it('redraws when the saved snapshot input roster has changed', async () => {
    const changedIds = [...TEAM_IDS.slice(0, 3), '40000000-0000-4000-8000-000000000005'];
    configureGeneration(roster(changedIds), { [STAGE_ID]: groupSnapshot() });

    await expect(generateSchedule(
      { error: null, savedAt: null, warnings: [], matchCount: 0 },
      generationForm(),
    )).resolves.toMatchObject({ error: null });

    expect(mocks.cryptoRng).toHaveBeenCalledTimes(1);
    const persisted = mocks.persistTournamentScheduleAtomically.mock.calls[0]?.[2];
    expect(persisted?.[0]?.drawSnapshot?.inputTeamIds).toEqual([...changedIds].sort());
  });

  it('tells the organizer when a stale setup draw was redrawn', async () => {
    const changedIds = [...TEAM_IDS.slice(0, 3), '40000000-0000-4000-8000-000000000005'];
    configureGeneration(roster(changedIds), { [STAGE_ID]: groupSnapshot() });

    const state = await generateSchedule(
      { error: null, savedAt: null, warnings: [], matchCount: 0 },
      generationForm(),
    );

    expect(state.warnings).toContain('隊伍名單在抽籤後有變更，已自動重新抽籤；請到賽制頁確認分組或籤表。');
  });

  it('does not warn about a redraw on the first generation without a saved draw', async () => {
    configureGeneration();

    const state = await generateSchedule(
      { error: null, savedAt: null, warnings: [], matchCount: 0 },
      generationForm(),
    );

    expect(state.warnings.some((warning) => warning.includes('自動重新抽籤'))).toBe(false);
  });

  it('trims and sends the required redraw reason with one new snapshot', async () => {
    configureRedraw();

    await expect(redrawStage(redrawForm())).resolves.toMatchObject({ error: null });

    expect(mocks.redrawStageAtomically).toHaveBeenCalledWith(
      TOURNAMENT_ID,
      STAGE_ID,
      7,
      '重新抽籤測試',
      expect.objectContaining({ kind: 'groups' }),
    );
  });

  it.each([
    ['not_found', '找不到這場賽事，或賽事已刪除。'],
    ['stale_revision', '賽程資源剛被其他分頁更新，請重新整理後再產生。'],
    ['tournament_published', '賽事已發布，設定已鎖定。要修改請先到『發布』取消比賽。'],
    ['invalid_reason', '請填寫重新抽籤原因（1–200 字）。'],
    ['affected_results', '無法重新抽籤，因為受影響階段已有比分、進行中或已結束的比賽。'],
    ['draw_not_found', '這個階段尚未有可重新抽籤的快照。'],
    ['version_exhausted', '抽籤版本已達上限，請聯絡管理員。'],
    ['invalid_payload', '無法儲存，請稍後再試。'],
    ['invalid_transaction_state', '無法儲存，請稍後再試。'],
    ['unknown', '無法儲存，請稍後再試。'],
  ])('maps redraw error code %s to its approved Chinese message', async (code, message) => {
    configureRedraw();
    mocks.redrawStageAtomically.mockResolvedValueOnce({ ok: false, code });

    await expect(redrawStage(redrawForm('理由'))).resolves.toEqual({
      error: message,
      savedAt: null,
    });
  });

  it('rejects a blank reason before attempting to redraw', async () => {
    configureRedraw();

    await expect(redrawStage(redrawForm('  '))).resolves.toEqual({
      error: '請填寫重新抽籤原因（1–200 字）。',
      savedAt: null,
    });
    expect(mocks.redrawStageAtomically).not.toHaveBeenCalled();
  });

  it('preflights the full schedule before writing a manual draw', async () => {
    configureAdjustment();
    const saved = groupSnapshot();
    const manual = swapInSnapshot(saved, TEAM_IDS[0], TEAM_IDS[1]);
    const schedule = fixtureSchedule({ courtCount: 4, dayStartMinute: 9 * 60, dayEndMinute: 18 * 60 });
    mocks.readEventSchedule.mockResolvedValueOnce({
      ...schedule,
      divisions: [{ ...schedule.divisions[0], id: DIVISION_ID, name: '公開組' }],
      days: [],
    });

    await expect(adjustStageAndSchedule(adjustmentForm(manual))).resolves.toMatchObject({
      error: expect.stringContaining('還沒有設定任何比賽日'),
      savedAt: null,
    });
    expect(mocks.redrawStageAtomically).not.toHaveBeenCalled();
    expect(mocks.persistDivisionSchedulesAtomically).not.toHaveBeenCalled();
  });

  it('sends manual draw and preflight schedule together with the confirmed revision', async () => {
    configureAdjustment();
    const saved = groupSnapshot();
    const manual = swapInSnapshot(saved, TEAM_IDS[0], TEAM_IDS[1]);

    await expect(adjustStageAndSchedule(adjustmentForm(manual))).resolves.toMatchObject({
      error: null,
      savedAt: expect.any(Number),
      matchCount: 6,
    });
    expect(mocks.adjustStageScheduleAtomically).toHaveBeenCalledExactlyOnceWith({
      id: TOURNAMENT_ID, divisionId: DIVISION_ID, stageId: STAGE_ID, revision: 7,
      drawVersion: 1, reason: '手動調整：手動調整分組與對戰', snapshot: manual, acknowledgedLocks: [],
      generated: [expect.objectContaining({ drawSnapshot: manual })],
    });
    expect(mocks.redrawStageAtomically).not.toHaveBeenCalled();
    expect(mocks.persistDivisionSchedulesAtomically).not.toHaveBeenCalled();
    expect(mocks.persistTournamentScheduleAtomically).not.toHaveBeenCalled();
  });

  it('re-times only the adjusted division when another one is generated and a third is not ready', async () => {
    configureAdjustment();
    const schedule = fixtureSchedule({ courtCount: 4, dayStartMinute: 9 * 60, dayEndMinute: 18 * 60 });
    const make = (id: string, order: number, name: string) =>
      fixtureDivisionWith(schedule.days, { id, name, divisionOrder: order, courtNos: [1, 2, 3, 4] });
    const otherId = '20000000-0000-4000-8000-000000000002';
    const thirdId = '20000000-0000-4000-8000-000000000003';
    mocks.readEventSchedule.mockResolvedValue({
      ...schedule,
      divisions: [make(DIVISION_ID, 1, '公開組'), make(otherId, 2, '樂活組'), make(thirdId, 3, '女子組')],
    });
    const otherStage: StageRecord = { ...stage(), id: '30000000-0000-4000-8000-000000000002', divisionId: otherId };
    const thirdStage: StageRecord = { ...stage(), id: '30000000-0000-4000-8000-000000000003', divisionId: thirdId };
    mocks.listStages.mockResolvedValue([stage(), otherStage, thirdStage]);
    // 樂活組已排好三場，女子組沒有隊伍（未就緒）。
    mocks.listScoredMatches.mockResolvedValue([1, 2, 3].map((court) => ({
      id: `other-${court}`, stageId: otherStage.id, matchKey: `rr:g1:r1:m${court}`, roundNo: 1, groupNo: 1,
      teamAId: null, teamBId: null, scoreA: null, scoreB: null, matchNo: court,
      endScores: null, actualStartedAt: null, courtNo: court, scheduledAt: '2026-08-15T01:00:00.000Z',
      exactTime: false, conditional: false, status: 'pending', scheduleLocked: court === 1,
    })));
    const manual = swapInSnapshot(groupSnapshot(), TEAM_IDS[0], TEAM_IDS[1]);

    await expect(adjustStageAndSchedule(adjustmentForm(manual))).resolves.toMatchObject({ error: null });

    const [{ generated, divisionId, acknowledgedLocks }] = mocks.adjustStageScheduleAtomically.mock.calls[0];
    expect(divisionId).toBe(DIVISION_ID);
    expect(acknowledgedLocks).toEqual([]);
    expect((generated as GeneratedStage[]).map(({ stage }) => stage.id)).toEqual([STAGE_ID]);
    const numbers = (generated as GeneratedStage[]).flatMap(({ rows }) => rows.map(({ match_no }) => match_no));
    expect(numbers.sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([4, 5, 6, 7, 8, 9]);
  });

  it('fails before the redraw, with a hint, when the adjusted division no longer fits beside the others', async () => {
    configureAdjustment();
    const schedule = fixtureSchedule({ courtCount: 1, dayStartMinute: 9 * 60, dayEndMinute: 12 * 60 });
    const make = (id: string, order: number, name: string) =>
      fixtureDivisionWith(schedule.days, { id, name, divisionOrder: order, courtNos: [1] });
    const otherId = '20000000-0000-4000-8000-000000000002';
    mocks.readEventSchedule.mockResolvedValue({
      ...schedule,
      divisions: [make(DIVISION_ID, 1, '公開組'), make(otherId, 2, '樂活組')],
    });
    const otherStage: StageRecord = { ...stage(), id: '30000000-0000-4000-8000-000000000002', divisionId: otherId };
    mocks.listStages.mockResolvedValue([stage(), otherStage]);
    // 唯一的場地從 09:00 到 11:50 被樂活組佔滿。
    mocks.listScoredMatches.mockResolvedValue(Array.from({ length: 12 }, (_u, index) => ({
      id: `other-${index}`, stageId: otherStage.id, matchKey: `rr:g1:r1:m${index}`, roundNo: 1, groupNo: 1,
      teamAId: null, teamBId: null, scoreA: null, scoreB: null, matchNo: index + 1,
      endScores: null, actualStartedAt: null, courtNo: 1,
      scheduledAt: eventTimestamp(schedule.days[0].date, 9 * 60 + index * 50),
      exactTime: false, conditional: false, status: 'pending',
    })));
    const manual = swapInSnapshot(groupSnapshot(), TEAM_IDS[0], TEAM_IDS[1]);

    await expect(adjustStageAndSchedule(adjustmentForm(manual))).resolves.toMatchObject({
      error: expect.stringContaining('全部重新產生'),
      savedAt: null,
    });
    expect(mocks.redrawStageAtomically).not.toHaveBeenCalled();
    expect(mocks.persistDivisionSchedulesAtomically).not.toHaveBeenCalled();
  });

  describe('manual adjustment across retained divisions', () => {
    const retainedDivisionId = '20000000-0000-4000-8000-000000000002';
    const retainedStage = { ...stage(), id: '30000000-0000-4000-8000-000000000002', divisionId: retainedDivisionId };
    const manual = swapInSnapshot(groupSnapshot(), TEAM_IDS[0], TEAM_IDS[1]);
    const generate = scheduleGeneration.generateTournamentSchedule;

    function retainedMatch(scheduledAt: string, courtNo = 1, teamAId: string | null = null) {
      return {
        id: 'retained-match', stageId: retainedStage.id, matchKey: 'rr:g1:r1:m1', roundNo: 1, groupNo: 1,
        matchNo: 1, teamAId, teamBId: null, courtNo, scheduledAt, exactTime: false, conditional: false,
        scoreA: null, scoreB: null, endScores: null, actualStartedAt: null, status: 'pending', scheduleLocked: false,
      };
    }

    beforeEach(() => {
      configureAdjustment();
      const schedule = fixtureSchedule({ courtCount: 4, dayStartMinute: 9 * 60, dayEndMinute: 18 * 60 });
      mocks.readEventSchedule.mockResolvedValue({
        ...schedule,
        divisions: [
          fixtureDivisionWith(schedule.days, { id: DIVISION_ID, name: '公開組', divisionOrder: 1, courtNos: [1] }),
          fixtureDivisionWith(schedule.days, { id: retainedDivisionId, name: '樂活組', divisionOrder: 2, courtNos: [1, 2] }),
        ],
      });
      mocks.listStages.mockResolvedValue([stage(), retainedStage]);
    });

    it.each([
      ['比賽時間重疊且新舊座標相同', '2026-08-15T01:00:00Z', true],
      ['比賽時間只重疊秒數', '2026-08-15T00:15:30Z', false],
      ['只撞保留場地的緩衝', '2026-08-15T00:05:30Z', false],
      ['精確到微秒才看得出場地緩衝重疊', '2026-08-15T00:05:00.000001Z', false],
    ] as const)('blocks confirmation when %s', async (_label, scheduledAt, projectOverlap) => {
      const kept = retainedMatch(scheduledAt);
      const stored = [kept];
      mocks.listScoredMatches.mockResolvedValue(stored);
      if (scheduledAt === '2026-08-15T00:15:30Z') {
        mocks.listStages.mockResolvedValue([stage(), { ...retainedStage, config: {
          ...retainedStage.config, time: { mode: 'open', minutes: 45, bufferMinutes: 0 },
        } }]);
      }
      const generation = vi.spyOn(scheduleGeneration, 'generateTournamentSchedule');
      if (projectOverlap) generation.mockImplementationOnce((input) => {
        const result = generate({ ...input, retainedMatches: [] });
        if (!result.ok) throw new Error('expected projected matches');
        const row = result.stages[0].rows.find((entry) => Date.parse(entry.scheduled_at ?? '') === Date.parse('2026-08-15T01:00:00Z'))!;
        stored.push({ ...kept, id: 'adjusted-match', stageId: STAGE_ID, matchKey: row.match_key, matchNo: 2 });
        return result;
      });
      try {
        const result = await adjustStageAndSchedule(adjustmentForm(manual));
        if (generation.mock.results[0]?.type === 'throw') throw generation.mock.results[0].value;
        expect(result).toMatchObject({
          error: expect.stringMatching(/公開組.*場次 1（樂活組）|場次 1（樂活組）.*公開組/),
          scheduleBlocked: true, savedAt: null, matchCount: 0,
        });
        expect(result.warningKey).toBeUndefined();
        expect(mocks.adjustStageScheduleAtomically).not.toHaveBeenCalled();
      } finally {
        generation.mockRestore();
      }
    });

    it('allows matching half-open court boundaries', async () => {
      mocks.listScoredMatches.mockResolvedValue([retainedMatch('2026-08-15T00:05:00Z')]);
      expect(await adjustStageAndSchedule(adjustmentForm(manual))).toMatchObject({ error: null, savedAt: expect.any(Number) });
      expect(mocks.adjustStageScheduleAtomically).toHaveBeenCalledOnce();
    });

    it('offers confirmation for a court-buffer overlap between two unlocked replacement rows', async () => {
      const generation = vi.spyOn(scheduleGeneration, 'generateTournamentSchedule').mockImplementation((input) => {
        const result = generate(input);
        if (!result.ok) throw new Error('expected projected matches');
        const rows = result.stages[0].rows;
        const first = rows[0];
        const disjoint = rows.find((row) => row !== first &&
          ![first.team_a_id, first.team_b_id].includes(row.team_a_id) &&
          ![first.team_a_id, first.team_b_id].includes(row.team_b_id))!;
        disjoint.court_no = first.court_no;
        disjoint.scheduled_at = new Date(Date.parse(first.scheduled_at!) + 45 * 60_000).toISOString();
        return result;
      });
      try {
        const preview = await adjustStageAndSchedule(adjustmentForm(manual));
        expect(preview).toMatchObject({
          status: 'needs_confirmation', warningKey: expect.any(String),
          warnings: expect.arrayContaining([expect.objectContaining({ kind: 'court_buffer' })]),
        });
        expect(mocks.adjustStageScheduleAtomically).not.toHaveBeenCalled();
        const confirmed = adjustmentForm(manual);
        confirmed.set('warningKey', preview.warningKey!);
        expect(await adjustStageAndSchedule(confirmed)).toMatchObject({ error: null, savedAt: expect.any(Number) });
        expect(mocks.adjustStageScheduleAtomically).toHaveBeenCalledOnce();
      } finally {
        generation.mockRestore();
      }
    });

    it.each([
      ['同隊比賽時間重疊', '2026-08-15T01:00:00Z', 'team_double_booked'],
      ['只撞隊伍休息時間', '2026-08-15T00:15:00Z', 'team_buffer'],
    ] as const)('still offers confirmation for %s', async (_label, time, kind) => {
      const kept = retainedMatch(time, 2);
      mocks.listScoredMatches.mockResolvedValue([kept]);
      const generation = vi.spyOn(scheduleGeneration, 'generateTournamentSchedule');
      generation.mockImplementation((input) => {
        const result = generate({ ...input, retainedMatches: [] });
        if (!result.ok) throw new Error('expected projected matches');
        const row = result.stages[0].rows.find((entry) => Date.parse(entry.scheduled_at ?? '') === Date.parse('2026-08-15T01:00:00Z'))!;
        kept.teamAId = row.team_a_id ?? null;
        return result;
      });
      try {
        const result = await adjustStageAndSchedule(adjustmentForm(manual));
        if (generation.mock.results[0]?.type === 'throw') throw generation.mock.results[0].value;
        expect(result).toMatchObject({
          status: 'needs_confirmation', warningKey: expect.any(String),
          warnings: expect.arrayContaining([expect.objectContaining({ kind })]),
        });
        expect(mocks.adjustStageScheduleAtomically).not.toHaveBeenCalled();
        const confirmed = adjustmentForm(manual);
        confirmed.set('warningKey', result.warningKey!);
        expect(await adjustStageAndSchedule(confirmed)).toMatchObject({ error: null, savedAt: expect.any(Number) });
        expect(mocks.adjustStageScheduleAtomically).toHaveBeenCalledOnce();
      } finally {
        generation.mockRestore();
      }
    });
  });

  it('reports a write-back rejection without offering schedule recovery', async () => {
    configureAdjustment();
    const manual = swapInSnapshot(groupSnapshot(), TEAM_IDS[0], TEAM_IDS[1]);
    mocks.adjustStageScheduleAtomically.mockResolvedValueOnce({ ok: false, code: 'court_overlap' });

    await expect(adjustStageAndSchedule(adjustmentForm(manual, '隊伍更正'))).resolves.toEqual({
      error: '無法完成手動調整。籤位和賽程都未變更。', savedAt: null, matchCount: 0,
    });
    expect(mocks.adjustStageScheduleAtomically).toHaveBeenCalledOnce();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('keeps a lost response unresolved when only the draw is present', async () => {
    configureAdjustment();
    const manual = swapInSnapshot(groupSnapshot(), TEAM_IDS[0], TEAM_IDS[1]);
    mocks.listCurrentDrawRecords
      .mockResolvedValueOnce({ [STAGE_ID]: { drawVersion: 1, snapshot: groupSnapshot() } })
      .mockResolvedValueOnce({ [STAGE_ID]: { drawVersion: 2, snapshot: manual } });
    mocks.readScheduleRevision.mockResolvedValueOnce(7).mockResolvedValueOnce(7).mockResolvedValue(8);
    mocks.listStageEntriesForDivision.mockResolvedValue([]);
    mocks.adjustStageScheduleAtomically.mockResolvedValueOnce({ ok: false, code: 'unknown' });

    await expect(adjustStageAndSchedule(adjustmentForm(manual))).resolves.toEqual({
      error: '無法確認手動調整的結果。請重新整理後查看籤位和賽程。', savedAt: null, matchCount: 0,
    });
    expect(mocks.adjustStageScheduleAtomically).toHaveBeenCalledOnce();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('recognizes an ambiguous write after verifying the full replacement', async () => {
    configureAdjustment();
    const manual = swapInSnapshot(groupSnapshot(), TEAM_IDS[0], TEAM_IDS[1]);
    mocks.listCurrentDrawRecords
      .mockResolvedValueOnce({ [STAGE_ID]: { drawVersion: 1, snapshot: groupSnapshot() } })
      .mockResolvedValueOnce({ [STAGE_ID]: { drawVersion: 2, snapshot: manual } });
    mocks.readScheduleRevision.mockResolvedValueOnce(7).mockResolvedValueOnce(7).mockResolvedValue(8);
    mocks.adjustStageScheduleAtomically.mockImplementationOnce(async ({ generated }: { generated: GeneratedStage[] }) => {
      mocks.listScoredMatches.mockResolvedValue(generated.flatMap(({ stage, rows }) => rows.map((row) => ({
        id: row.match_key, stageId: stage.id, matchKey: row.match_key, roundNo: row.round_no,
        groupNo: row.group_no ?? null, teamAId: row.team_a_id ?? null, teamBId: row.team_b_id ?? null,
        courtNo: row.court_no ?? null, scheduledAt: row.scheduled_at ?? null, matchNo: row.match_no ?? null,
        exactTime: row.exact_time ?? false, conditional: row.conditional ?? false, scheduleLocked: false,
        scoreA: null, scoreB: null, endScores: null, status: 'pending',
      }))));
      mocks.listStageEntriesForDivision.mockResolvedValue(generated.flatMap(({ entryRows }) => entryRows.map((row) => ({
        stageId: row.stage_id, teamId: row.team_id, groupNo: row.group_no ?? null, seedInStage: row.seed_in_stage ?? null,
      }))));
      return { ok: false, code: 'unknown' };
    });
    await expect(adjustStageAndSchedule(adjustmentForm(manual))).resolves.toMatchObject({ error: null, matchCount: 6 });
    expect(mocks.adjustStageScheduleAtomically).toHaveBeenCalledOnce();
  });

  it('requires exactly the affected locked rows and rejects a stale confirmation', async () => {
    configureAdjustment();
    const later = { ...stage(), id: '30000000-0000-4000-8000-000000000002', stageOrder: 2,
      config: { ...stage().config, groupCount: 1, advanceCount: null } };
    mocks.listStages.mockResolvedValue([stage(), later]);
    mocks.listScoredMatches.mockResolvedValue([STAGE_ID, later.id].map((stageId, index) => ({
      id: TEAM_IDS[index], stageId, scoreA: null, scoreB: null, endScores: null, status: 'pending', scheduleLocked: true,
    })));
    const manual = swapInSnapshot(groupSnapshot(), TEAM_IDS[0], TEAM_IDS[1]);
    for (const ids of [[], [TEAM_IDS[0]], TEAM_IDS.slice(0, 3)]) {
      const form = adjustmentForm(manual);
      form.set('acknowledgedLockedMatchIds', JSON.stringify(ids));
      await expect(adjustStageAndSchedule(form)).resolves.toMatchObject({ error: expect.stringContaining('再確認影響範圍') });
    }
    const stale = adjustmentForm(manual);
    stale.set('expectedRevision', '6');
    stale.set('acknowledgedLockedMatchIds', JSON.stringify(TEAM_IDS.slice(0, 2)));
    await expect(adjustStageAndSchedule(stale)).resolves.toMatchObject({ error: expect.stringContaining('再確認影響範圍') });
    expect(mocks.adjustStageScheduleAtomically).not.toHaveBeenCalled();
  });

  it('rejects a manual redraw when a later affected stage already has a result', async () => {
    configureAdjustment();
    const laterStage = { ...stage(), id: '30000000-0000-4000-8000-000000000002', stageOrder: 2 };
    mocks.listStages.mockResolvedValue([stage(), laterStage]);
    mocks.listScoredMatches.mockResolvedValue([{
      stageId: laterStage.id,
      scoreA: 13,
      scoreB: 7,
      endScores: null,
      status: 'done',
    }]);
    const manual = swapInSnapshot(groupSnapshot(), TEAM_IDS[0], TEAM_IDS[1]);

    await expect(adjustStageAndSchedule(adjustmentForm(manual))).resolves.toMatchObject({
      error: expect.stringContaining('已有比分、進行中或已結束'),
      savedAt: null,
    });
    expect(mocks.redrawStageAtomically).not.toHaveBeenCalled();
    expect(mocks.persistDivisionSchedulesAtomically).not.toHaveBeenCalled();
  });

  it('rejects a hand-built advancement payload and an overlong audit note', async () => {
    configureAdjustment();
    const advancement = {
      version: 1,
      kind: 'advancement',
      adjusted: true,
      inputTeamIds: [...TEAM_IDS],
    };
    await expect(adjustStageAndSchedule(adjustmentForm(advancement))).resolves.toMatchObject({
      error: expect.stringContaining('資料無效'),
      savedAt: null,
    });
    expect(mocks.redrawStageAtomically).not.toHaveBeenCalled();

    const manual = swapInSnapshot(groupSnapshot(), TEAM_IDS[0], TEAM_IDS[1]);
    await expect(adjustStageAndSchedule(adjustmentForm(manual, '說明'.repeat(196)))).resolves.toEqual({
      error: '說明最多 195 字。',
      savedAt: null,
      matchCount: 0,
    });
    expect(mocks.redrawStageAtomically).not.toHaveBeenCalled();
  });

  it.each(['team-set', 'shape', 'not-a-swap'])('rejects an invalid submitted snapshot (%s) before redraw', async (failure) => {
    let current: DrawSnapshot = groupSnapshot();
    let selectedStage = stage();
    let candidate: DrawSnapshot;
    if (failure === 'team-set') {
      const groupsCurrent = groupSnapshot();
      current = groupsCurrent;
      candidate = {
        ...groupsCurrent,
        adjusted: true,
        inputTeamIds: [...TEAM_IDS.slice(0, -1), '40000000-0000-4000-8000-000000000005'],
      };
    } else if (failure === 'shape') {
      const groupsCurrent = groupSnapshot();
      current = groupsCurrent;
      candidate = {
        ...groupsCurrent,
        adjusted: true,
        groups: [[TEAM_IDS[0]], TEAM_IDS.slice(1)],
      };
    } else {
      current = {
        version: 1,
        kind: 'group_double_elim',
        method: 'seed',
        sameUnit: 'allow',
        groupCount: 2,
        inputTeamIds: [...TEAM_IDS],
        groups: [[TEAM_IDS[0], TEAM_IDS[1]], [TEAM_IDS[2], TEAM_IDS[3]]],
        bracketOrders: [[TEAM_IDS[1], TEAM_IDS[0]], [TEAM_IDS[3], TEAM_IDS[2]]],
      };
      selectedStage = groupDoubleStage();
      candidate = {
        ...current,
        adjusted: true,
        method: 'random',
      };
    }
    configureAdjustment(current, selectedStage);

    await expect(adjustStageAndSchedule(adjustmentForm(candidate))).resolves.toMatchObject({
      error: expect.any(String),
      savedAt: null,
      matchCount: 0,
    });
    expect(mocks.redrawStageAtomically).not.toHaveBeenCalled();
    expect(mocks.persistDivisionSchedulesAtomically).not.toHaveBeenCalled();
  });

  describe('generateDivisionSchedules', () => {
    it.each([undefined, '', 'everything', 'READY'])('rejects mode %s before reading anything', async (mode) => {
      configureGeneration();

      await expect(generateDivisionSchedules(NO_DIVISIONS_STATE, generationForm(mode)))
        .resolves.toMatchObject({ error: '無法儲存，請稍後再試。', savedAt: null });
      expect(mocks.listStages).not.toHaveBeenCalled();
      expect(mocks.persistDivisionSchedulesAtomically).not.toHaveBeenCalled();
    });

    it('generates the ready division through the division batch write with its own draw', async () => {
      configureGeneration();

      await expect(generateDivisionSchedules(NO_DIVISIONS_STATE, generationForm('ready')))
        .resolves.toMatchObject({
          error: null,
          matchCount: 6,
          generatedDivisionIds: [DIVISION_ID],
          renumbered: false,
        });

      expect(mocks.cryptoRng).toHaveBeenCalledTimes(1);
      expect(mocks.persistDivisionSchedulesAtomically).toHaveBeenCalledWith(
        TOURNAMENT_ID,
        7,
        [DIVISION_ID],
        [expect.objectContaining({ drawSnapshot: expect.objectContaining({ kind: 'groups' }) })],
        [],
      );
      expect(mocks.persistTournamentScheduleAtomically).not.toHaveBeenCalled();
    });

    it('refuses all when a generated division no longer passes its checks', async () => {
      configureGeneration(roster(TEAM_IDS.slice(0, 1)));
      mocks.listScoredMatches.mockResolvedValue([{
        id: 'm1', stageId: STAGE_ID, matchKey: 'rr:g1:r1:m1', roundNo: 1, groupNo: 1,
        teamAId: TEAM_IDS[0], teamBId: TEAM_IDS[1], scoreA: null, scoreB: null, matchNo: 1,
        endScores: null, actualStartedAt: null, courtNo: 1, scheduledAt: '2026-08-15T01:00:00.000Z',
        exactTime: false, conditional: false, status: 'pending',
      }]);

      await expect(generateDivisionSchedules(NO_DIVISIONS_STATE, generationForm('all')))
        .resolves.toMatchObject({
          error: expect.stringContaining('公開組'),
          savedAt: null,
          generatedDivisionIds: [],
        });
      expect(mocks.persistDivisionSchedulesAtomically).not.toHaveBeenCalled();
    });

    it('reports what did not fit and writes nothing', async () => {
      configureGeneration();
      const schedule = fixtureSchedule({ courtCount: 4, dayStartMinute: 9 * 60, dayEndMinute: 10 * 60 });
      mocks.readEventSchedule.mockResolvedValue({
        ...schedule,
        divisions: [{ ...schedule.divisions[0], id: DIVISION_ID, name: '公開組' }],
      });

      const state = await generateDivisionSchedules(NO_DIVISIONS_STATE, generationForm('ready'));

      expect(state.error).toContain('排不進比賽時間');
      expect(state.unplaced.map((entry) => entry.divisionId)).toEqual([DIVISION_ID]);
      expect(state.generatedDivisionIds).toEqual([]);
      expect(mocks.persistDivisionSchedulesAtomically).not.toHaveBeenCalled();
    });

    it('stops when the schedule changed while the rows were being read', async () => {
      configureGeneration();
      mocks.readScheduleRevision.mockResolvedValueOnce(7).mockResolvedValueOnce(8);

      await expect(generateDivisionSchedules(NO_DIVISIONS_STATE, generationForm('ready')))
        .resolves.toMatchObject({ error: '賽程資源剛被其他分頁更新，請重新整理後再產生。' });
      expect(mocks.persistDivisionSchedulesAtomically).not.toHaveBeenCalled();
    });

    it('surfaces the database refusal and keeps the warnings', async () => {
      configureGeneration();
      mocks.persistDivisionSchedulesAtomically.mockResolvedValueOnce({ ok: false, error: '賽程剛剛被其他分頁更新' });

      await expect(generateDivisionSchedules(NO_DIVISIONS_STATE, generationForm('ready')))
        .resolves.toMatchObject({ error: '賽程剛剛被其他分頁更新', savedAt: null });
    });
  });
});

describe('F11 scheduled adjustment version CAS', () => {
  it('rejects the second editor after the first advances draw version', async () => {
    vi.resetAllMocks();
    const current = groupSnapshot();
    configureAdjustment(current);
    const swapped = swapInSnapshot(current, TEAM_IDS[0], TEAM_IDS[1]);
    expect((await adjustStageAndSchedule(adjustmentForm(swapped))).error).toBeNull();
    mocks.adjustStageScheduleAtomically.mockClear();
    mocks.listCurrentDrawRecords.mockResolvedValue({ [STAGE_ID]: { drawVersion: 2, snapshot: swapped } });
    expect((await adjustStageAndSchedule(adjustmentForm(swapped))).error).toContain('再確認影響範圍');
    expect(mocks.redrawStageAtomically).not.toHaveBeenCalled();
  });
});
