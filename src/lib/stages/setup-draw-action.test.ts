import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  changeStageStructureAtomically: vi.fn(),
  clearStageDrawAtomically: vi.fn(),
  cryptoRng: vi.fn(),
  deleteStage: vi.fn(),
  getTournamentDetail: vi.fn(),
  listCurrentDrawRecords: vi.fn(),
  listCurrentDrawSnapshots: vi.fn(),
  listDivisionTargets: vi.fn(),
  listMatchesForDivision: vi.fn(),
  listStagesForDivision: vi.fn(),
  listTeamsForDivision: vi.fn(),
  moveStage: vi.fn(),
  order: [] as string[],
  readScheduleRevision: vi.fn(),
  replaceDivisionStagePlanAtomically: vi.fn(),
  requireUser: vi.fn(),
  revalidatePath: vi.fn(),
  saveStageDrawAtomically: vi.fn(),
  updateStage: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/stages/draw.server', () => ({ cryptoRng: mocks.cryptoRng }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/divisions/repository', () => ({ readEventSchedule: vi.fn() }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listDivisionTargets: mocks.listDivisionTargets,
  listTeams: vi.fn(),
  listTeamsForDivision: mocks.listTeamsForDivision,
}));
vi.mock('@/lib/stages/repository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/stages/repository')>()),
  changeStageStructureAtomically: mocks.changeStageStructureAtomically,
  clearStageDrawAtomically: mocks.clearStageDrawAtomically,
  deleteStage: mocks.deleteStage,
  listCurrentDrawRecords: mocks.listCurrentDrawRecords,
  listCurrentDrawSnapshots: mocks.listCurrentDrawSnapshots,
  listMatchesForDivision: mocks.listMatchesForDivision,
  listStagesForDivision: mocks.listStagesForDivision,
  moveStage: mocks.moveStage,
  readScheduleRevision: mocks.readScheduleRevision,
  replaceDivisionStagePlanAtomically: mocks.replaceDivisionStagePlanAtomically,
  saveStageDrawAtomically: mocks.saveStageDrawAtomically,
  updateStage: mocks.updateStage,
}));

import {
  adjustStageDrawAtSetup,
  applyStagePlan,
  changeStageStructure,
  clearStageDraw,
  drawStageAtSetup,
  editStage,
  removeStage,
  reorderStage,
} from '@/app/(app)/t/[id]/stages/actions';
import { swapInSnapshot, type DrawSnapshot } from '@/lib/engine';
import { defaultStageConfig } from './config';
import { readDrawSnapshot, STAGE_GRAPH_LOCKED_ERROR } from './repository';
import {
  STAGE_DRAW_CLEAR_NOTICE,
  STAGE_DRAW_NON_FIRST_ORDER_ERROR,
} from './setup-draw';
import type { StageRecord } from './types';

const TOURNAMENT_ID = '10000000-0000-4000-8000-000000000001';
const DIVISION_ID = '20000000-0000-4000-8000-000000000001';
const STAGE_1 = '50000000-0000-4000-8000-000000000001';
const STAGE_2 = '50000000-0000-4000-8000-000000000002';
const TARGET = { tournamentId: TOURNAMENT_ID, divisionId: DIVISION_ID, stageId: STAGE_1 };
const TEAM_IDS = Array.from({ length: 8 }, (_unused, index) =>
  `40000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`);

function stageOne(overrides: Partial<StageRecord['config']> = {}): StageRecord {
  return {
    id: STAGE_1,
    divisionId: DIVISION_ID,
    stageOrder: 1,
    name: '預賽',
    format: 'round_robin',
    config: { ...defaultStageConfig('round_robin'), groupCount: 1, advanceCount: 4, ...overrides },
    status: 'active',
  };
}

function stageTwo(): StageRecord {
  return {
    id: STAGE_2,
    divisionId: DIVISION_ID,
    stageOrder: 2,
    name: '決賽',
    format: 'single_elim',
    config: { ...defaultStageConfig('single_elim'), advanceCount: null },
    status: 'active',
  };
}

function groupSnapshot(groupCount = 1): Extract<DrawSnapshot, { kind: 'groups' }> {
  const groups: string[][] = Array.from({ length: groupCount }, () => []);
  TEAM_IDS.forEach((id, index) => groups[index % groupCount].push(id));
  return {
    version: 1,
    kind: 'groups',
    method: 'random',
    sameUnit: 'separate',
    groupCount,
    inputTeamIds: [...TEAM_IDS].sort(),
    groups,
  };
}

function bracketSnapshot(): DrawSnapshot {
  return { version: 1, kind: 'bracket', inputTeamIds: [...TEAM_IDS].sort(), order: [...TEAM_IDS] };
}

function baseForm(extra: Record<string, string> = {}): FormData {
  const form = new FormData();
  form.set('tournamentId', TOURNAMENT_ID);
  form.set('divisionId', DIVISION_ID);
  form.set('stageId', STAGE_1);
  for (const [key, value] of Object.entries(extra)) form.set(key, value);
  return form;
}

/** The stage-edit form: group count and advance count are the fields under test. */
function editForm(extra: Record<string, string> = {}): FormData {
  return baseForm({
    expectedName: stageOne().name, expectedFormat: stageOne().format, expectedConfig: JSON.stringify(stageOne().config),
    name: '預賽',
    format: 'round_robin',
    pointsToWin: '13',
    groupCount: '1',
    roundCount: '3',
    grandFinal: 'none',
    placementScope: '2',
    advanceCount: '4',
    timeMode: 'timed',
    minutes: '30',
    endsLimit: '3',
    minutesPerEnd: '10',
    bufferMinutes: '5',
    ...extra,
  });
}

function configure(options: {
  stages?: StageRecord[];
  draws?: Record<string, DrawSnapshot>;
  matches?: { stageId: string }[];
  published?: boolean;
} = {}): void {
  mocks.listCurrentDrawRecords.mockImplementation(async () => Object.fromEntries(Object.entries(await mocks.listCurrentDrawSnapshots()).map(([id, snapshot]) => [id, { drawVersion: 1, snapshot }])));
  mocks.requireUser.mockResolvedValue({ id: 'owner-1' });
  mocks.getTournamentDetail.mockResolvedValue({
    id: TOURNAMENT_ID,
    name: '春季盃',
    venue: null,
    publicSlug: 'spring',
    isPublic: false,
    publishedAt: options.published ? '2026-10-01T00:00:00Z' : null,
    createdAt: '2026-09-25T00:00:00Z',
    teamCount: TEAM_IDS.length,
    stageCount: 2,
  });
  mocks.listDivisionTargets.mockResolvedValue([
    { id: DIVISION_ID, name: '公開組', divisionOrder: 1, stageCount: 2 },
  ]);
  mocks.listStagesForDivision.mockResolvedValue(options.stages ?? [stageOne(), stageTwo()]);
  mocks.listTeamsForDivision.mockResolvedValue(TEAM_IDS.map((id, index) => ({
    id, divisionId: DIVISION_ID, name: `隊伍 ${index + 1}`, org: `單位 ${index % 3}`, seed: index + 1, teamNo: index + 1,
  })));
  mocks.listCurrentDrawSnapshots.mockResolvedValue(options.draws ?? {});
  mocks.listMatchesForDivision.mockResolvedValue(options.matches ?? []);
  mocks.readScheduleRevision.mockResolvedValue(7);
  mocks.cryptoRng.mockReturnValue(() => 0.5);
  mocks.saveStageDrawAtomically.mockImplementation(async (_target, revision, _action, _detail, snapshot) => ({
    ok: true, revision: revision + 1, stageId: STAGE_1, version: 1, snapshot,
  }));
  mocks.clearStageDrawAtomically.mockImplementation(async () => {
    mocks.order.push('clear');
    return { ok: true, revision: 8, stageId: STAGE_1, clearedVersion: 1 };
  });
  mocks.updateStage.mockImplementation(async () => {
    mocks.order.push('update');
    return { ok: true };
  });
  mocks.deleteStage.mockResolvedValue({ ok: true });
  mocks.moveStage.mockResolvedValue({ ok: true });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.order.length = 0;
  configure();
});

describe('drawStageAtSetup', () => {
  it('saves a first draw with the draw action and no detail', async () => {
    await expect(drawStageAtSetup(baseForm())).resolves.toMatchObject({ error: null });
    expect(mocks.saveStageDrawAtomically).toHaveBeenCalledWith(
      TARGET, 7, 'draw', null, expect.objectContaining({ kind: 'groups', groupCount: 1 }),
    );
    expect(mocks.revalidatePath).toHaveBeenCalled();
  });

  it('redraws when any current draw exists, including a stale one', async () => {
    configure({ draws: { [STAGE_1]: { ...groupSnapshot(), inputTeamIds: ['x'] } } });
    await expect(drawStageAtSetup(baseForm())).resolves.toMatchObject({ error: null });
    expect(mocks.saveStageDrawAtomically.mock.calls[0]?.[2]).toBe('redraw');
  });

  it('builds a bracket snapshot for an elimination first stage', async () => {
    configure({ stages: [{ ...stageOne(), format: 'single_elim', config: { ...defaultStageConfig('single_elim'), advanceCount: null } }] });
    await drawStageAtSetup(baseForm());
    const snapshot = mocks.saveStageDrawAtomically.mock.calls[0]?.[4];
    expect(snapshot).toMatchObject({ kind: 'bracket', inputTeamIds: expect.any(Array) });
    expect(snapshot.order).toHaveLength(TEAM_IDS.length);
  });

  it('refuses once the division has matches or on a later stage', async () => {
    configure({ matches: [{ stageId: STAGE_1 }] });
    await expect(drawStageAtSetup(baseForm())).resolves.toMatchObject({ error: expect.stringContaining('已經產生賽程') });
    configure();
    await expect(drawStageAtSetup(baseForm({ stageId: STAGE_2 }))).resolves.toMatchObject({ error: expect.stringContaining('第 1 階段') });
    expect(mocks.saveStageDrawAtomically).not.toHaveBeenCalled();
  });

  it('saves an opening Swiss draw using the division roster', async () => {
    configure({ stages: [{ ...stageOne(), format: 'swiss', config: { ...defaultStageConfig('swiss'), advanceCount: null } }] });
    await expect(drawStageAtSetup(baseForm())).resolves.toMatchObject({ error: null });
    const snapshot = mocks.saveStageDrawAtomically.mock.calls[0]?.[4];
    expect(snapshot).toMatchObject({ kind: 'swiss', inputTeamIds: TEAM_IDS });
    expect(readDrawSnapshot(snapshot)).toEqual(snapshot);
    expect(readDrawSnapshot({ ...snapshot, order: TEAM_IDS.slice(1) })).toBeNull();
    expect(readDrawSnapshot({ ...snapshot, order: [...TEAM_IDS.slice(1), TEAM_IDS[1]] })).toBeNull();
    expect(readDrawSnapshot({ ...snapshot, groupCount: 1 })).toBeNull();
  });

  it('passes the repository failure message through', async () => {
    mocks.saveStageDrawAtomically.mockResolvedValueOnce({ ok: false, code: 'draw_exists', error: '已抽過' });
    await expect(drawStageAtSetup(baseForm())).resolves.toEqual({ error: '已抽過', savedAt: null });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe('adjustStageDrawAtSetup', () => {
  const current = groupSnapshot(2);
  const swapped = swapInSnapshot(current, TEAM_IDS[0], TEAM_IDS[1]);
  const adjustForm = (snapshot: unknown, reason = '') =>
    baseForm({ snapshot: JSON.stringify(snapshot), reason, expectedDrawVersion: '1' });

  beforeEach(() => {
    configure({
      stages: [stageOne({ groupCount: 2 }), stageTwo()],
      draws: { [STAGE_1]: current },
    });
  });

  it('F11 rejects the second setup editor after the first advances draw version', async () => {
    mocks.listCurrentDrawRecords.mockResolvedValue({ [STAGE_1]: { drawVersion: 1, snapshot: current } });
    expect((await adjustStageDrawAtSetup(adjustForm(swapped))).error).toBeNull();
    mocks.saveStageDrawAtomically.mockClear();
    mocks.listCurrentDrawRecords.mockResolvedValue({ [STAGE_1]: { drawVersion: 2, snapshot: swapped } });
    expect((await adjustStageDrawAtSetup(adjustForm(swapped))).error).toContain('其他畫面更新');
    expect(mocks.saveStageDrawAtomically).not.toHaveBeenCalled();
  });

  it('saves a swap with the adjust action and a single-line detail, without rescheduling', async () => {
    await expect(adjustStageDrawAtSetup(adjustForm(swapped, ' 換一組\n再換 '))).resolves.toEqual({
      error: null, savedAt: expect.any(Number), matchCount: 0,
    });
    expect(mocks.saveStageDrawAtomically).toHaveBeenCalledWith(TARGET, 7, 'adjust', '換一組 再換', swapped);
  });

  it('sends no detail when none was given', async () => {
    await adjustStageDrawAtSetup(adjustForm(swapped));
    expect(mocks.saveStageDrawAtomically.mock.calls[0]?.[3]).toBeNull();
  });

  it('rejects data that is not a swap of the current draw, or has no draw to adjust', async () => {
    const forged = { ...swapped, groups: [[...TEAM_IDS]] };
    await expect(adjustStageDrawAtSetup(adjustForm(forged))).resolves.toMatchObject({ error: expect.any(String), savedAt: null });
    await expect(adjustStageDrawAtSetup(adjustForm(current))).resolves.toMatchObject({ error: expect.stringContaining('無效') });
    configure({ stages: [stageOne({ groupCount: 2 }), stageTwo()], draws: {} });
    await expect(adjustStageDrawAtSetup(adjustForm(swapped))).resolves.toMatchObject({ error: expect.stringContaining('沒有抽籤') });
    await expect(adjustStageDrawAtSetup(adjustForm(swapped, 'x'.repeat(151)))).resolves.toMatchObject({ error: expect.stringContaining('150') });
    expect(mocks.saveStageDrawAtomically).not.toHaveBeenCalled();
  });

  it('refuses when matches exist or the tournament is published', async () => {
    configure({ stages: [stageOne({ groupCount: 2 }), stageTwo()], draws: { [STAGE_1]: current }, matches: [{ stageId: STAGE_1 }] });
    await expect(adjustStageDrawAtSetup(adjustForm(swapped))).resolves.toMatchObject({ error: expect.stringContaining('已經產生賽程') });
    configure({ stages: [stageOne({ groupCount: 2 }), stageTwo()], draws: { [STAGE_1]: current }, published: true });
    await expect(adjustStageDrawAtSetup(adjustForm(swapped))).resolves.toMatchObject({ error: expect.any(String) });
    expect(mocks.saveStageDrawAtomically).not.toHaveBeenCalled();
  });
});

describe('clearStageDraw', () => {
  it('clears the current draw of the first stage', async () => {
    configure({ draws: { [STAGE_1]: groupSnapshot() } });
    await expect(clearStageDraw(baseForm())).resolves.toMatchObject({ error: null });
    expect(mocks.clearStageDrawAtomically).toHaveBeenCalledWith(TARGET, 7);
  });

  it('refuses without a draw, with matches, and on a later stage', async () => {
    await expect(clearStageDraw(baseForm())).resolves.toMatchObject({ error: expect.stringContaining('沒有抽籤') });
    configure({ draws: { [STAGE_1]: groupSnapshot() }, matches: [{ stageId: STAGE_1 }] });
    await expect(clearStageDraw(baseForm())).resolves.toMatchObject({ error: expect.stringContaining('已經產生賽程') });
    configure({ draws: { [STAGE_1]: groupSnapshot() } });
    await expect(clearStageDraw(baseForm({ stageId: STAGE_2 }))).resolves.toMatchObject({ error: expect.any(String) });
    expect(mocks.clearStageDrawAtomically).not.toHaveBeenCalled();
  });
});

describe('F12 original stage values', () => {
  it.each(['details', 'structure'])('rejects the second %s editor after the first write', async (mode) => {
    const first = stageOne();
    const form = editForm();
    form.set('expectedName', first.name);
    form.set('expectedFormat', first.format);
    form.set('expectedConfig', JSON.stringify(first.config));
    mocks.changeStageStructureAtomically.mockResolvedValue({ ok: true, revision: 8, clearedMatchCount: 0, stages: [] });
    const submit = () => mode === 'details' ? editStage({ error: null, savedAt: null }, form)
      : changeStageStructure(TOURNAMENT_ID, DIVISION_ID, STAGE_1, form);
    expect((await submit()).error).toBeNull();
    mocks.updateStage.mockClear();
    mocks.changeStageStructureAtomically.mockClear();
    mocks.listStagesForDivision.mockResolvedValue([{ ...first, config: { ...first.config, pointsToWin: 11 } }]);
    expect((await submit()).error).toContain('其他畫面更新');
    expect(mocks.updateStage).not.toHaveBeenCalled();
    expect(mocks.changeStageStructureAtomically).not.toHaveBeenCalled();
  });
});

describe('F11-F13 stable snapshot boundaries', () => {
  it.each(['edit', 'structure', 'delete', 'move'])('rejects a mixed %s snapshot before writing', async (kind) => {
    mocks.readScheduleRevision.mockResolvedValueOnce(7).mockResolvedValueOnce(8);
    const form = editForm({ direction: 'down' });
    const result = kind === 'edit' ? await editStage({ error: null, savedAt: null }, form)
      : kind === 'structure' ? await changeStageStructure(TOURNAMENT_ID, DIVISION_ID, STAGE_1, form)
      : kind === 'delete' ? await removeStage({ error: null, savedAt: null }, form)
      : await reorderStage({ error: null, savedAt: null }, form);
    expect(result.error).toContain('其他畫面更新');
    expect(mocks.updateStage).not.toHaveBeenCalled();
    expect(mocks.changeStageStructureAtomically).not.toHaveBeenCalled();
    expect(mocks.deleteStage).not.toHaveBeenCalled();
    expect(mocks.moveStage).not.toHaveBeenCalled();
  });

  it('compares config independently of JSON object key order', async () => {
    const first = stageOne();
    const form = editForm({ expectedConfig: JSON.stringify(Object.fromEntries(Object.entries(first.config).reverse())) });
    expect((await editStage({ error: null, savedAt: null }, form)).error).toBeNull();
    expect(mocks.updateStage).toHaveBeenCalledWith(TARGET, 'owner-1', expect.anything(), 7);
  });
});

describe('editStage with a setup draw', () => {
  beforeEach(() => {
    configure({ draws: { [STAGE_1]: groupSnapshot() } });
  });

  it('asks for confirmation before clearing when the draw inputs change', async () => {
    const result = await editStage({ error: null, savedAt: null }, editForm({ groupCount: '2' }));
    expect(result).toMatchObject({ drawClearRequired: true, savedAt: null });
    expect(result.error).toContain(STAGE_DRAW_CLEAR_NOTICE);
    expect(mocks.clearStageDrawAtomically).not.toHaveBeenCalled();
    expect(mocks.updateStage).not.toHaveBeenCalled();
  });

  it('clears and writes in one plan RPC once confirmed', async () => {
    mocks.replaceDivisionStagePlanAtomically.mockResolvedValueOnce({ ok: true, clearedDrawStageIds: [STAGE_1] });
    const result = await editStage({ error: null, savedAt: null }, editForm({ groupCount: '2', confirmClearDraw: '1' }));
    expect(result).toMatchObject({ error: null, clearedDraw: true });
    expect(mocks.replaceDivisionStagePlanAtomically).toHaveBeenCalledTimes(1);
    const [tournamentId, draft] = mocks.replaceDivisionStagePlanAtomically.mock.calls[0] ?? [];
    expect(tournamentId).toBe(TOURNAMENT_ID);
    expect(draft).toMatchObject({ divisionId: DIVISION_ID, expectedRevision: 7 });
    expect(draft.stages.map((stage: { existingStageId: string }) => stage.existingStageId)).toEqual([STAGE_1, STAGE_2]);
    expect(draft.stages[0].config.groupCount).toBe(2);
    expect(mocks.clearStageDrawAtomically).not.toHaveBeenCalled();
    expect(mocks.updateStage).not.toHaveBeenCalled();
  });

  it('keeps the draw when the atomic write is rejected', async () => {
    mocks.replaceDivisionStagePlanAtomically.mockResolvedValueOnce({ ok: false, error: '儲存失敗，請稍後再試一次。' });
    const result = await editStage({ error: null, savedAt: null }, editForm({ groupCount: '2', confirmClearDraw: '1' }));
    expect(result).toEqual({ error: '儲存失敗，請稍後再試一次。', savedAt: null });
    expect(mocks.clearStageDrawAtomically).not.toHaveBeenCalled();
    expect(mocks.updateStage).not.toHaveBeenCalled();
  });

  it('leaves the draw alone for fields outside the draw input signature', async () => {
    const result = await editStage({ error: null, savedAt: null }, editForm({ pointsToWin: '11', advanceCount: '2', minutes: '40', name: '新名稱' }));
    expect(result).toMatchObject({ error: null });
    expect(result.clearedDraw).toBeUndefined();
    expect(mocks.clearStageDrawAtomically).not.toHaveBeenCalled();
    expect(mocks.updateStage).toHaveBeenCalledTimes(1);
  });

  it('leaves a draw that is not stage 1 alone unless the write is certain to fail the lock', async () => {
    configure({ draws: { [STAGE_1]: groupSnapshot(), [STAGE_2]: bracketSnapshot() } });
    const form = baseForm({
      expectedName: stageTwo().name, expectedFormat: stageTwo().format, expectedConfig: JSON.stringify(stageTwo().config),
      stageId: STAGE_2, name: '決賽', format: 'single_elim', pointsToWin: '13', groupCount: '1', roundCount: '3',
      grandFinal: 'none', placementScope: '4', advanceCount: '', tieMode: 'playoff', timeMode: 'timed',
      minutes: '30', endsLimit: '3', minutesPerEnd: '10', bufferMinutes: '5',
    });
    // placementScope is a structure field but not a draw input; stage 2 has no
    // successor and no matches, so the database lets it through.
    await expect(editStage({ error: null, savedAt: null }, form)).resolves.toMatchObject({ error: null });
    expect(mocks.clearStageDrawAtomically).not.toHaveBeenCalled();
  });

  it('is locked, clearing nothing, when the next stage has a current draw', async () => {
    configure({ draws: { [STAGE_1]: groupSnapshot(), [STAGE_2]: bracketSnapshot() } });
    const result = await editStage({ error: null, savedAt: null }, editForm({ advanceCount: '2' }));
    expect(result).toEqual({ error: STAGE_GRAPH_LOCKED_ERROR, savedAt: null });
    expect(mocks.clearStageDrawAtomically).not.toHaveBeenCalled();
    expect(mocks.updateStage).not.toHaveBeenCalled();
  });

  it('is locked once matches exist, even for a draw-input change', async () => {
    configure({ draws: { [STAGE_1]: groupSnapshot() }, matches: [{ stageId: STAGE_1 }] });
    const result = await editStage({ error: null, savedAt: null }, editForm({ groupCount: '2', confirmClearDraw: '1' }));
    expect(result).toEqual({ error: STAGE_GRAPH_LOCKED_ERROR, savedAt: null });
    expect(mocks.clearStageDrawAtomically).not.toHaveBeenCalled();
  });
});

describe('published, then cancelled: stage 1 and stage 2 both keep draws', () => {
  beforeEach(() => {
    configure({ draws: { [STAGE_1]: groupSnapshot(), [STAGE_2]: bracketSnapshot() } });
  });

  it.each([
    ['advanceCount', { advanceCount: '2' }],
    ['groupCount', { groupCount: '2' }],
  ])('editing stage 1 %s through editStage is refused before any write', async (_name, change) => {
    const result = await editStage({ error: null, savedAt: null }, editForm(change));
    expect(result.error).toBe(STAGE_GRAPH_LOCKED_ERROR);
    expect(mocks.clearStageDrawAtomically).not.toHaveBeenCalled();
    expect(mocks.updateStage).not.toHaveBeenCalled();
  });

  it.each([
    ['advanceCount', { advanceCount: '2' }],
    ['groupCount', { groupCount: '2' }],
  ])('editing stage 1 %s through change_stage_structure succeeds and never clears first', async (_name, change) => {
    mocks.changeStageStructureAtomically.mockResolvedValue({ ok: true, revision: 8, clearedMatchCount: 0, stages: [] });
    const result = await changeStageStructure(TOURNAMENT_ID, DIVISION_ID, STAGE_1, editForm(change));
    expect(result).toMatchObject({ error: null });
    expect(mocks.changeStageStructureAtomically).toHaveBeenCalledWith(TOURNAMENT_ID, DIVISION_ID, STAGE_1, 7, expect.anything());
    expect(mocks.clearStageDrawAtomically).not.toHaveBeenCalled();
    expect(mocks.updateStage).not.toHaveBeenCalled();
  });

  it('keeps the plan editor path open: applying a plan never pre-clears, the RPC reports it', async () => {
    mocks.replaceDivisionStagePlanAtomically.mockResolvedValue({
      ok: true, revision: 8, stageCount: 2, clearedDrawStageIds: [STAGE_1, STAGE_2],
    });
    const form = baseForm();
    form.set('plan', JSON.stringify({
      divisionId: DIVISION_ID,
      expectedRevision: 7,
      stages: [stageOne(), stageTwo()].map((stage) => ({
        clientKey: stage.id, existingStageId: stage.id, name: stage.name, config: stage.config,
      })),
    }));
    const result = await applyStagePlan(
      { error: null, errorClientKey: null, errorField: null, savedAt: null },
      form,
    );
    expect(result).toMatchObject({ error: null, clearedDrawStageIds: [STAGE_1, STAGE_2] });
    expect(mocks.clearStageDrawAtomically).not.toHaveBeenCalled();
  });
});

describe('removeStage / reorderStage with a first-stage draw', () => {
  beforeEach(() => {
    configure({ draws: { [STAGE_1]: groupSnapshot() } });
  });

  it('asks for confirmation, then passes the clear to deleteStage after its own pre-checks', async () => {
    await expect(removeStage({ error: null, savedAt: null }, baseForm())).resolves.toMatchObject({ drawClearRequired: true });
    expect(mocks.deleteStage).not.toHaveBeenCalled();

    await expect(removeStage({ error: null, savedAt: null }, baseForm({ confirmClearDraw: '1' }))).resolves.toMatchObject({ error: null });
    expect(mocks.deleteStage).toHaveBeenCalledWith(
      TARGET, 'owner-1', expect.any(Array), { expectedRevision: 7, clearDraw: { stageId: STAGE_1, expectedRevision: 7 } },
    );
  });

  it('does not touch the draw when another stage is deleted', async () => {
    await removeStage({ error: null, savedAt: null }, baseForm({ stageId: STAGE_2 }));
    expect(mocks.deleteStage.mock.calls[0]?.[3]).toEqual({ expectedRevision: 7 });
  });

  it('asks for confirmation when moving stage 1 or stage 2 across it', async () => {
    await expect(reorderStage({ error: null, savedAt: null }, baseForm({ direction: 'down' }))).resolves.toMatchObject({ drawClearRequired: true });
    await expect(reorderStage({ error: null, savedAt: null }, baseForm({ stageId: STAGE_2, direction: 'up' }))).resolves.toMatchObject({ drawClearRequired: true });
    expect(mocks.moveStage).not.toHaveBeenCalled();

    await reorderStage({ error: null, savedAt: null }, baseForm({ direction: 'down', confirmClearDraw: '1' }));
    expect(mocks.moveStage).toHaveBeenCalledWith(
      TARGET, 'owner-1', 'down', expect.any(Array), { expectedRevision: 7, clearDraw: { stageId: STAGE_1, expectedRevision: 7 } },
    );
  });

  it('does not clear when matches exist (the old behaviour applies)', async () => {
    configure({ draws: { [STAGE_1]: groupSnapshot() }, matches: [{ stageId: STAGE_1 }] });
    await removeStage({ error: null, savedAt: null }, baseForm());
    expect(mocks.deleteStage.mock.calls[0]?.[3]).toEqual({ expectedRevision: 7 });
  });

  it('refuses a reorder or delete that a leftover later-stage draw would make fail', async () => {
    configure({ draws: { [STAGE_1]: groupSnapshot(), [STAGE_2]: bracketSnapshot() } });
    await expect(reorderStage({ error: null, savedAt: null }, baseForm({ direction: 'down', confirmClearDraw: '1' })))
      .resolves.toEqual({ error: STAGE_DRAW_NON_FIRST_ORDER_ERROR, savedAt: null });
    await expect(removeStage({ error: null, savedAt: null }, baseForm({ confirmClearDraw: '1' })))
      .resolves.toEqual({ error: STAGE_DRAW_NON_FIRST_ORDER_ERROR, savedAt: null });
    expect(mocks.moveStage).not.toHaveBeenCalled();
    expect(mocks.deleteStage).not.toHaveBeenCalled();
    expect(mocks.clearStageDrawAtomically).not.toHaveBeenCalled();
  });
});
