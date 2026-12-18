import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  changeStageStructureAtomically: vi.fn(),
  clearStageDrawAtomically: vi.fn(),
  getTournamentDetail: vi.fn(),
  listCurrentDrawSnapshots: vi.fn(),
  listDivisionTargets: vi.fn(),
  listMatchesForDivision: vi.fn(),
  listStagesForDivision: vi.fn(),
  listTeamsForDivision: vi.fn(),
  order: [] as string[],
  previewStageStructureChange: vi.fn(),
  readScheduleRevision: vi.fn(),
  revalidatePath: vi.fn(),
  replaceDivisionStagePlanAtomically: vi.fn(),
  requireUser: vi.fn(),
  updateStage: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/stages/draw.server', () => ({ cryptoRng: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listDivisionTargets: mocks.listDivisionTargets,
  listTeams: vi.fn(),
  listTeamsForDivision: mocks.listTeamsForDivision,
}));
vi.mock('@/lib/divisions/repository', () => ({ readEventSchedule: vi.fn() }));
vi.mock('@/lib/stages/repository', () => ({
  changeStageStructureAtomically: mocks.changeStageStructureAtomically,
  clearStageDrawAtomically: mocks.clearStageDrawAtomically,
  deleteStage: vi.fn(),
  insertStage: vi.fn(),
  listCurrentDrawSnapshots: mocks.listCurrentDrawSnapshots,
  listMatches: vi.fn(),
  listMatchesForDivision: mocks.listMatchesForDivision,
  listStageEntriesForDivision: vi.fn(),
  listStages: vi.fn(),
  listStagesForDivision: mocks.listStagesForDivision,
  moveStage: vi.fn(),
  persistSwissRoundAtomically: vi.fn(),
  persistTournamentScheduleAtomically: vi.fn(),
  previewStageStructureChange: mocks.previewStageStructureChange,
  readScheduleRevision: mocks.readScheduleRevision,
  replaceDivisionStagePlanAtomically: mocks.replaceDivisionStagePlanAtomically,
  STAGE_GRAPH_LOCKED_ERROR: 'stage graph locked',
  updateStage: mocks.updateStage,
}));

import {
  applyStagePlan,
  changeStageStructure,
  editStage,
  previewStageStructureChange,
} from '@/app/(app)/t/[id]/stages/actions';
import { defaultStageConfig } from './config';
import type { StageRecord } from './types';

const TOURNAMENT_ID = '10000000-0000-4000-8000-000000000001';
const DIVISION_ID = '20000000-0000-4000-8000-000000000001';
const STAGE_ID = '50000000-0000-4000-8000-000000000001';
const TARGET_STAGE_ID = '50000000-0000-4000-8000-000000000002';
const PUBLIC_SLUG = 'spring-cup-abc234';

const STAGE: StageRecord = {
  id: STAGE_ID,
  divisionId: DIVISION_ID,
  stageOrder: 1,
  name: '預賽',
  format: 'round_robin',
  config: defaultStageConfig('round_robin'),
  status: 'active',
};

function validForm(): FormData {
  const form = new FormData();
  form.set('expectedName', STAGE.name);
  form.set('expectedFormat', STAGE.format);
  form.set('expectedConfig', JSON.stringify(STAGE.config));
  form.set('format', 'round_robin');
  form.set('pointsToWin', '13');
  form.set('groupCount', '2');
  form.set('roundCount', '3');
  form.set('grandFinal', 'none');
  form.set('placementScope', '2');
  form.set('advanceCount', '4');
  form.set('timeMode', 'timed');
  form.set('minutes', '30');
  form.set('endsLimit', '3');
  form.set('minutesPerEnd', '10');
  form.set('bufferMinutes', '5');
  return form;
}

function followingStage(
  stageOrder: number,
  name: string,
  format: StageRecord['format'],
  overrides: Partial<StageRecord['config']>,
): StageRecord {
  return {
    id: `60000000-0000-4000-8000-${String(stageOrder).padStart(12, '0')}`,
    divisionId: DIVISION_ID,
    stageOrder,
    name,
    format,
    config: { ...defaultStageConfig(format), ...overrides },
    status: 'active',
  };
}

describe('stage structure actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.order.length = 0;
    mocks.listCurrentDrawSnapshots.mockResolvedValue({});
    mocks.readScheduleRevision.mockResolvedValue(7);
    mocks.requireUser.mockResolvedValue({ id: 'owner-1' });
    mocks.getTournamentDetail.mockResolvedValue({
      id: TOURNAMENT_ID,
      name: '春季盃',
      venue: null,
      publicSlug: PUBLIC_SLUG,
      isPublic: true,
      createdAt: '2026-09-25T00:00:00Z',
      teamCount: 8,
      stageCount: 1,
    });
    mocks.listDivisionTargets.mockResolvedValue([
      { id: DIVISION_ID, name: '公開組', divisionOrder: 1, stageCount: 1 },
    ]);
    mocks.listStagesForDivision.mockImplementation(async () => {
      mocks.order.push('stages');
      return [STAGE];
    });
    mocks.listTeamsForDivision.mockImplementation(async () => {
      mocks.order.push('teams');
      return Array.from({ length: 8 }, (_unused, index) => ({ id: `team-${index + 1}` }));
    });
    mocks.readScheduleRevision.mockImplementation(async () => {
      mocks.order.push('revision');
      return 7;
    });
    mocks.previewStageStructureChange.mockResolvedValue({
      ok: true,
      revision: 7,
      stages: [{ id: STAGE_ID, stageOrder: 1 }],
      clearMatchCount: 2,
      blockedMatchKeys: [],
      blockedCount: 0,
    });
    mocks.changeStageStructureAtomically.mockImplementation(async () => {
      mocks.order.push('write');
      return {
        ok: true,
        revision: 8,
        clearedMatchCount: 2,
        stages: [{ id: STAGE_ID, stageOrder: 1 }],
      };
    });
  });

  it('authorises the positional preview ids and validates the stage belongs to that division', async () => {
    await expect(
      previewStageStructureChange(TOURNAMENT_ID, DIVISION_ID, STAGE_ID),
    ).resolves.toEqual({
      ok: true,
      revision: 7,
      stages: [{ id: STAGE_ID, stageOrder: 1 }],
      clearMatchCount: 2,
      blockedMatchKeys: [],
      blockedCount: 0,
    });
    expect(mocks.previewStageStructureChange).toHaveBeenCalledWith(
      TOURNAMENT_ID,
      DIVISION_ID,
      STAGE_ID,
    );

    mocks.listStagesForDivision.mockResolvedValueOnce([]);
    await expect(
      previewStageStructureChange(TOURNAMENT_ID, DIVISION_ID, STAGE_ID),
    ).resolves.toMatchObject({ ok: false, error: '找不到這個賽制階段，請重新整理頁面。' });
    expect(mocks.previewStageStructureChange).toHaveBeenCalledTimes(1);
  });

  it('reads the revision before context, validates, writes, and revalidates all affected routes', async () => {
    const form = validForm();
    form.set('name', 'caller supplied name is ignored');

    await expect(
      changeStageStructure(TOURNAMENT_ID, DIVISION_ID, STAGE_ID, form),
    ).resolves.toMatchObject({ error: null, clearedMatchCount: 2 });

    expect(mocks.order).toEqual(['revision', 'stages', 'teams', 'revision', 'write']);
    expect(mocks.changeStageStructureAtomically).toHaveBeenCalledWith(
      TOURNAMENT_ID,
      DIVISION_ID,
      STAGE_ID,
      7,
      expect.objectContaining({ name: '預賽', format: 'round_robin' }),
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/t/${TOURNAMENT_ID}/d/${DIVISION_ID}/stages`);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/t/${TOURNAMENT_ID}/schedule`);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/p/${PUBLIC_SLUG}`);
  });

  it('keeps a missing pairingRule absent when the server applies an existing stage plan', async () => {
    const config = { ...defaultStageConfig('round_robin') };
    delete config.pairingRule;
    mocks.listStagesForDivision.mockResolvedValueOnce([{ ...STAGE, config }]);
    mocks.replaceDivisionStagePlanAtomically.mockResolvedValueOnce({ ok: true, revision: 8 });
    const form = new FormData();
    form.set('tournamentId', TOURNAMENT_ID);
    form.set('divisionId', DIVISION_ID);
    form.set('plan', JSON.stringify({
      divisionId: DIVISION_ID,
      expectedRevision: 7,
      stages: [{
        clientKey: STAGE_ID,
        existingStageId: STAGE_ID,
        name: '預賽',
        config,
      }],
    }));

    await expect(applyStagePlan({
      error: null,
      errorClientKey: null,
      errorField: null,
      savedAt: null,
    }, form)).resolves.toMatchObject({ error: null });

    const written = mocks.replaceDivisionStagePlanAtomically.mock.calls.at(-1)?.[1];
    expect(written?.stages[0]?.config).not.toHaveProperty('pairingRule');
    expect(written?.stages[0]?.config).not.toHaveProperty('byeRule');
  });

  it('saves crossover on a new elimination stage following grouped qualifying', async () => {
    const source = { ...defaultStageConfig('round_robin'), groupCount: 2, advanceCount: 4 };
    mocks.listStagesForDivision.mockResolvedValueOnce([{ ...STAGE, config: source }]);
    mocks.replaceDivisionStagePlanAtomically.mockResolvedValueOnce({ ok: true, revision: 8 });
    const form = new FormData();
    form.set('tournamentId', TOURNAMENT_ID);
    form.set('divisionId', DIVISION_ID);
    form.set('plan', JSON.stringify({
      divisionId: DIVISION_ID,
      expectedRevision: 7,
      stages: [
        { clientKey: STAGE_ID, existingStageId: STAGE_ID, name: '預賽', config: source },
        { clientKey: 'new-final', existingStageId: null, name: '決賽', config: defaultStageConfig('single_elim') },
      ],
    }));

    await expect(applyStagePlan({
      error: null, errorClientKey: null, errorField: null, savedAt: null,
    }, form)).resolves.toMatchObject({ error: null });
    const written = mocks.replaceDivisionStagePlanAtomically.mock.calls.at(-1)?.[1];
    expect(written?.stages[1]?.config.pairingRule).toBe('crossover-v1');
    expect(written?.stages[1]?.config).not.toHaveProperty('byeRule');
  });

  it('rejects a saved plan whose last stage is group double elimination before the write RPC', async () => {
    const form = new FormData();
    form.set('tournamentId', TOURNAMENT_ID);
    form.set('divisionId', DIVISION_ID);
    form.set('plan', JSON.stringify({
      divisionId: DIVISION_ID,
      expectedRevision: 7,
      stages: [{
        clientKey: 'groups',
        existingStageId: null,
        name: '分組雙敗',
        config: defaultStageConfig('group_double_elim'),
      }],
    }));

    await expect(applyStagePlan({
      error: null,
      errorClientKey: null,
      errorField: null,
      savedAt: null,
    }, form)).resolves.toEqual({
      error: '分組雙敗淘汰不能是最後一個階段，請在後面加上決賽階段。',
      errorClientKey: 'groups',
      errorField: 'format',
      savedAt: null,
    });

    expect(mocks.replaceDivisionStagePlanAtomically).not.toHaveBeenCalled();
  });

  it('validates each following stage with the preceding validated advancement count', async () => {
    const followingStages = [
      followingStage(2, '複賽', 'round_robin', { groupCount: 2, advanceCount: 2 }),
      followingStage(3, '決賽', 'round_robin', { groupCount: 1, advanceCount: null }),
    ];
    mocks.listStagesForDivision.mockImplementationOnce(async () => {
      mocks.order.push('stages');
      return [STAGE, ...followingStages];
    });

    await expect(
      changeStageStructure(TOURNAMENT_ID, DIVISION_ID, STAGE_ID, validForm()),
    ).resolves.toMatchObject({ error: null, clearedMatchCount: 2 });

    expect(mocks.changeStageStructureAtomically).toHaveBeenCalledTimes(1);
  });

  it.each([
    { groupMethod: undefined, sameUnit: undefined },
    { groupMethod: 'seed' as const, sameUnit: undefined },
    { groupMethod: undefined, sameUnit: 'allow' as const },
  ])('keeps omitted legacy draw keys absent on edit: %o', async ({ groupMethod, sameUnit }) => {
    const config = { ...defaultStageConfig('round_robin') };
    if (groupMethod === undefined) delete config.groupMethod;
    else config.groupMethod = groupMethod;
    if (sameUnit === undefined) delete config.sameUnit;
    else config.sameUnit = sameUnit;
    mocks.listStagesForDivision.mockResolvedValueOnce([{ ...STAGE, config }]);
    mocks.listMatchesForDivision.mockResolvedValueOnce([]);
    mocks.updateStage.mockResolvedValueOnce({ ok: true });

    const form = validForm();
    form.set('expectedConfig', JSON.stringify(config));
    form.set('name', '更新後預賽');
    form.set('stageId', STAGE_ID);
    form.set('tournamentId', TOURNAMENT_ID);
    form.set('divisionId', DIVISION_ID);

    await expect(editStage({ error: null, savedAt: null }, form)).resolves.toEqual({
      error: null,
      savedAt: expect.any(Number),
    });

    const written = mocks.updateStage.mock.calls.at(-1)?.[2];
    expect(written?.config.groupMethod).toBe(groupMethod);
    expect(written?.config.sameUnit).toBe(sameUnit);
    if (groupMethod === undefined) expect(written?.config).not.toHaveProperty('groupMethod');
    if (sameUnit === undefined) expect(written?.config).not.toHaveProperty('sameUnit');
  });

  describe.each(['edit', 'structure'] as const)('%s ranking settings', (action) => {
    it.each([
      { groupCount: 1, isLastStage: false },
      { groupCount: 1, isLastStage: true },
      { groupCount: 2, isLastStage: true },
    ])('preserves omitted ranking keys for %o', async ({ groupCount, isLastStage }) => {
      const config = {
        ...defaultStageConfig('round_robin'),
        groupCount,
        advanceCount: isLastStage ? null : 4,
      };
      if (!isLastStage) delete config.finalRankingRule;
      const form = rankingForm(config, isLastStage);
      form.set('timeMode', 'open');
      form.set('minutes', '45');
      form.set('bufferMinutes', '10');

      const written = await saveRankingForm(form);
      expect(written).toEqual({
        name: action === 'edit' ? '更新後預賽' : STAGE.name,
        format: 'round_robin',
        config,
      });
      expect(written.config.crossGroupRule).toBe('stats-v1');
    });

    it('keeps legacy ranking keys absent', async () => {
      const config = { ...defaultStageConfig('round_robin') };
      delete config.tiebreakRule;
      delete config.crossGroupRule;
      delete config.finalRankingRule;
      const written = await saveRankingForm(rankingForm(config));
      expect(written.config).not.toHaveProperty('tiebreakRule');
      expect(written.config).not.toHaveProperty('crossGroupRule');
      expect(written.config).not.toHaveProperty('finalRankingRule');
    });

    it('lets explicit ranking values override stored values', async () => {
      const form = rankingForm(defaultStageConfig('round_robin'));
      form.set('tiebreakRule', 'diff-v1');
      form.set('crossGroupRule', 'manual');
      form.set('finalRankingRule', 'scope-only');
      const written = await saveRankingForm(form);
      expect(written.config).toMatchObject({
        tiebreakRule: 'diff-v1', crossGroupRule: 'manual', finalRankingRule: 'scope-only',
      });
    });

    it('drops ranking keys that do not apply to the target format or position', async () => {
      const form = rankingForm(defaultStageConfig('round_robin'), false);
      form.set('format', 'single_elim');
      form.set('advanceCount', '2');
      form.set('tieMode', 'playoff');
      const written = await saveRankingForm(form);
      expect(written.config.format).toBe('single_elim');
      expect(written.config).not.toHaveProperty('tiebreakRule');
      expect(written.config).not.toHaveProperty('crossGroupRule');
      expect(written.config).not.toHaveProperty('finalRankingRule');
    });

    function rankingForm(config: StageRecord['config'], isLastStage = true): FormData {
      mocks.listStagesForDivision.mockResolvedValueOnce([
        { ...STAGE, config },
        ...(isLastStage ? [] : [followingStage(2, '決賽', 'round_robin', {})]),
      ]);
      mocks.listMatchesForDivision.mockResolvedValueOnce([]);
      mocks.updateStage.mockResolvedValueOnce({ ok: true });
      const form = validForm();
      form.set('expectedConfig', JSON.stringify(config));
      form.set('name', '更新後預賽');
      form.set('stageId', STAGE_ID);
      form.set('tournamentId', TOURNAMENT_ID);
      form.set('divisionId', DIVISION_ID);
      form.set('groupCount', String(config.groupCount));
      form.set('advanceCount', config.advanceCount === null ? '' : String(config.advanceCount));
      return form;
    }

    async function saveRankingForm(form: FormData) {
      const result = action === 'edit'
        ? await editStage({ error: null, savedAt: null }, form)
        : await changeStageStructure(TOURNAMENT_ID, DIVISION_ID, STAGE_ID, form);
      expect(result).toMatchObject({ error: null });
      return action === 'edit'
        ? mocks.updateStage.mock.calls.at(-1)![2]
        : mocks.changeStageStructureAtomically.mock.calls.at(-1)![4];
    }
  });

  it('keeps a legacy stage without pairingRule on its existing behavior when edited', async () => {
    const config = { ...defaultStageConfig('round_robin') };
    delete config.pairingRule;
    mocks.listStagesForDivision.mockResolvedValueOnce([{ ...STAGE, config }]);
    mocks.listMatchesForDivision.mockResolvedValueOnce([]);
    mocks.updateStage.mockResolvedValueOnce({ ok: true });

    const form = validForm();
    form.set('expectedConfig', JSON.stringify(config));
    form.set('name', '更新後預賽');
    form.set('stageId', STAGE_ID);
    form.set('tournamentId', TOURNAMENT_ID);
    form.set('divisionId', DIVISION_ID);
    form.set('pairingRule', 'avoid-v1');
    form.set('byeRule', 'draw');

    await expect(editStage({ error: null, savedAt: null }, form)).resolves.toMatchObject({ error: null });
    const written = mocks.updateStage.mock.calls.at(-1)?.[2];
    expect(written?.config).not.toHaveProperty('pairingRule');
    expect(written?.config).not.toHaveProperty('byeRule');
  });

  it('keeps both new keys absent when editing a legacy grouped-source elimination stage', async () => {
    const source = {
      ...defaultStageConfig('round_robin'),
      groupCount: 3,
      advanceCount: 6,
    };
    const targetConfig = { ...defaultStageConfig('single_elim') };
    delete targetConfig.pairingRule;
    delete targetConfig.byeRule;
    const target: StageRecord = {
      ...STAGE,
      id: TARGET_STAGE_ID,
      stageOrder: 2,
      format: 'single_elim',
      config: targetConfig,
    };
    mocks.listStagesForDivision.mockResolvedValueOnce([
      { ...STAGE, config: source },
      target,
    ]);
    mocks.listTeamsForDivision.mockResolvedValueOnce(Array.from({ length: 12 }, (_unused, index) => ({
      id: `team-${index + 1}`,
    })));
    mocks.listMatchesForDivision.mockResolvedValueOnce([]);
    mocks.updateStage.mockResolvedValueOnce({ ok: true });

    const form = validForm();
    form.set('expectedFormat', target.format);
    form.set('expectedConfig', JSON.stringify(target.config));
    form.set('name', '更新後決賽');
    form.set('stageId', TARGET_STAGE_ID);
    form.set('tournamentId', TOURNAMENT_ID);
    form.set('divisionId', DIVISION_ID);
    form.set('format', 'single_elim');
    form.set('advanceCount', '');
    form.set('tieMode', 'playoff');

    await expect(editStage({ error: null, savedAt: null }, form)).resolves.toMatchObject({ error: null });
    const written = mocks.updateStage.mock.calls.at(-1)?.[2];
    expect(written?.config).not.toHaveProperty('pairingRule');
    expect(written?.config).not.toHaveProperty('byeRule');
  });

  it('reads and saves explicit pairing and bye rule edits', async () => {
    const source = {
      ...defaultStageConfig('round_robin'),
      groupCount: 3,
      advanceCount: 6,
    };
    const target: StageRecord = {
      ...STAGE,
      id: TARGET_STAGE_ID,
      stageOrder: 2,
      format: 'single_elim',
      config: {
        ...defaultStageConfig('single_elim'),
        pairingRule: 'draw-v1',
        byeRule: 'draw',
      },
    };
    mocks.listStagesForDivision.mockResolvedValueOnce([{ ...STAGE, config: source }, target]);
    mocks.listTeamsForDivision.mockResolvedValueOnce(Array.from({ length: 12 }, (_unused, index) => ({
      id: `team-${index + 1}`,
    })));
    mocks.listMatchesForDivision.mockResolvedValueOnce([]);
    mocks.updateStage.mockResolvedValueOnce({ ok: true });

    const form = validForm();
    form.set('expectedFormat', target.format);
    form.set('expectedConfig', JSON.stringify(target.config));
    form.set('name', '更新後決賽');
    form.set('stageId', TARGET_STAGE_ID);
    form.set('tournamentId', TOURNAMENT_ID);
    form.set('divisionId', DIVISION_ID);
    form.set('format', 'single_elim');
    form.set('advanceCount', '');
    form.set('tieMode', 'playoff');
    form.set('pairingRule', 'draw-v1');
    form.set('byeRule', 'fill-best-next');

    await expect(editStage({ error: null, savedAt: null }, form)).resolves.toMatchObject({ error: null });
    const written = mocks.updateStage.mock.calls.at(-1)?.[2];
    expect(written?.config).toMatchObject({ pairingRule: 'draw-v1', byeRule: 'fill-best-next' });
  });

  it('rejects an incompatible later stage without calling the write RPC', async () => {
    const followingStages = [
      followingStage(2, '複賽', 'round_robin', { groupCount: 2, advanceCount: 2 }),
      followingStage(3, '決賽', 'round_robin', { groupCount: 2, advanceCount: null }),
    ];
    mocks.listStagesForDivision.mockImplementationOnce(async () => {
      mocks.order.push('stages');
      return [STAGE, ...followingStages];
    });

    await expect(
      changeStageStructure(TOURNAMENT_ID, DIVISION_ID, STAGE_ID, validForm()),
    ).resolves.toEqual({
      error: '後面階段「決賽」與新的晉級設定不相容：「分組數量」最多 1 組：2 隊分成 2 組會有分組不足 2 隊。',
      savedAt: null,
    });

    expect(mocks.order).toEqual(['revision', 'stages', 'teams', 'revision']);
    expect(mocks.changeStageStructureAtomically).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    ['stale_revision', '賽程已變更，請重新整理後再試。'],
    ['blocked', '受影響的階段已有比分或進行中的場次，無法修改賽制。'],
    ['not_found', '無法儲存，請稍後再試。'],
    ['invalid_payload', '無法儲存，請稍後再試。'],
    ['invalid_transaction_state', '無法儲存，請稍後再試。'],
    ['unknown', '無法儲存，請稍後再試。'],
  ])('maps %s to its action message without revalidating', async (code, error) => {
    mocks.changeStageStructureAtomically.mockResolvedValue({ ok: false, code });

    await expect(
      changeStageStructure(TOURNAMENT_ID, DIVISION_ID, STAGE_ID, validForm()),
    ).resolves.toEqual({ error, savedAt: null });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('returns the event-start marker and explanation for a write-time start race', async () => {
    mocks.changeStageStructureAtomically.mockResolvedValue({
      ok: false,
      code: 'event_started',
      startedCount: 2,
    });

    await expect(
      changeStageStructure(TOURNAMENT_ID, DIVISION_ID, STAGE_ID, validForm()),
    ).resolves.toEqual({
      error: '賽事已經開始（已有比分或進行中的場次），不能再修改賽制。',
      savedAt: null,
      eventStarted: true,
    });
  });

  it('maps event_started preview responses to the shared explanation', async () => {
    mocks.previewStageStructureChange.mockResolvedValue({
      ok: false,
      code: 'event_started',
      startedCount: 2,
    });

    await expect(
      previewStageStructureChange(TOURNAMENT_ID, DIVISION_ID, STAGE_ID),
    ).resolves.toEqual({
      ok: false,
      code: 'event_started',
      startedCount: 2,
      error: '賽事已經開始（已有比分或進行中的場次），不能再修改賽制。',
    });
  });

  it('does not call the write RPC for invalid form input', async () => {
    const form = validForm();
    form.set('groupCount', '0');

    await expect(
      changeStageStructure(TOURNAMENT_ID, DIVISION_ID, STAGE_ID, form),
    ).resolves.toMatchObject({ error: expect.stringContaining('分組數量'), savedAt: null });
    expect(mocks.order).toEqual(['revision', 'stages', 'teams', 'revision']);
    expect(mocks.changeStageStructureAtomically).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('rejects group double elimination as the last stage without calling the write RPC', async () => {
    const form = validForm();
    form.set('format', 'group_double_elim');
    form.set('groupMethod', 'random');
    form.set('sameUnit', 'separate');
    form.set('placementRule', 'band');
    form.set('tieMode', 'playoff');
    form.set('grandFinal', '');

    await expect(
      changeStageStructure(TOURNAMENT_ID, DIVISION_ID, STAGE_ID, form),
    ).resolves.toEqual({
      error: '分組雙敗淘汰不能是最後一個階段，請在後面加上決賽階段。',
      savedAt: null,
    });

    expect(mocks.order).toEqual(['revision', 'stages', 'teams', 'revision']);
    expect(mocks.changeStageStructureAtomically).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('returns generic errors when authorization or repository work throws', async () => {
    mocks.listDivisionTargets.mockRejectedValueOnce(new Error('authorization read failed'));
    await expect(
      previewStageStructureChange(TOURNAMENT_ID, DIVISION_ID, STAGE_ID),
    ).resolves.toEqual({ ok: false, error: '無法儲存，請稍後再試。' });

    mocks.previewStageStructureChange.mockRejectedValueOnce(new Error('preview RPC failed'));
    await expect(
      previewStageStructureChange(TOURNAMENT_ID, DIVISION_ID, STAGE_ID),
    ).resolves.toEqual({ ok: false, error: '無法儲存，請稍後再試。' });

    mocks.changeStageStructureAtomically.mockRejectedValueOnce(new Error('write RPC failed'));
    await expect(
      changeStageStructure(TOURNAMENT_ID, DIVISION_ID, STAGE_ID, validForm()),
    ).resolves.toEqual({ error: '無法儲存，請稍後再試。', savedAt: null });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe('stage edit pairing compatibility', () => {
  const SOURCE = { ...defaultStageConfig('round_robin'), groupCount: 3, advanceCount: 6 };
  const DRAW_TARGET: StageRecord = {
    ...STAGE,
    id: TARGET_STAGE_ID,
    stageOrder: 2,
    name: '決賽',
    format: 'single_elim',
    config: { ...defaultStageConfig('single_elim'), pairingRule: 'draw-v1', byeRule: 'draw' },
  };

  function editForm(stageId: string, overrides: Record<string, string>): FormData {
    const form = validForm();
    const original = stageId === STAGE_ID ? { ...STAGE, config: SOURCE } : DRAW_TARGET;
    form.set('expectedName', original.name);
    form.set('expectedFormat', original.format);
    form.set('expectedConfig', JSON.stringify(original.config));
    form.set('stageId', stageId);
    form.set('tournamentId', TOURNAMENT_ID);
    form.set('divisionId', DIVISION_ID);
    for (const [key, value] of Object.entries(overrides)) form.set(key, value);
    return form;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireUser.mockResolvedValue({ id: 'owner-1' });
    mocks.getTournamentDetail.mockResolvedValue({
      id: TOURNAMENT_ID, name: '春季盃', venue: null, publicSlug: PUBLIC_SLUG, isPublic: true,
      createdAt: '2026-09-25T00:00:00Z', teamCount: 18, stageCount: 2,
    });
    mocks.listDivisionTargets.mockResolvedValue([
      { id: DIVISION_ID, name: '公開組', divisionOrder: 1, stageCount: 2 },
    ]);
    mocks.listStagesForDivision.mockResolvedValue([{ ...STAGE, config: SOURCE }, DRAW_TARGET]);
    mocks.listTeamsForDivision.mockResolvedValue(
      Array.from({ length: 18 }, (_unused, index) => ({ id: `team-${index + 1}` })),
    );
    mocks.listMatchesForDivision.mockResolvedValue([]);
    mocks.readScheduleRevision.mockResolvedValue(7);
    mocks.updateStage.mockResolvedValue({ ok: true });
    mocks.changeStageStructureAtomically.mockResolvedValue({
      ok: true, revision: 8, clearedMatchCount: 0, stages: [{ id: STAGE_ID, stageOrder: 1 }],
    });
  });

  it.each(['9', '12'])(
    'names the later draw stage when %s qualifiers leave more byes than group winners',
    async (advanceCount) => {
      const result = await editStage(
        { error: null, savedAt: null },
        editForm(STAGE_ID, { name: '預賽', groupCount: '3', advanceCount }),
      );

      expect(result.savedAt).toBeNull();
      expect(result.error).toContain('「決賽」');
      expect(result.error).toContain('輪空數量超過分組冠軍數');
      expect(mocks.updateStage).not.toHaveBeenCalled();
    },
  );

  it('rejects the same incompatible advancement in the structure editor with the reason', async () => {
    const result = await changeStageStructure(
      TOURNAMENT_ID, DIVISION_ID, STAGE_ID, editForm(STAGE_ID, { groupCount: '3', advanceCount: '9' }),
    );

    expect(result.error).toContain('「決賽」');
    expect(result.error).toContain('輪空數量超過分組冠軍數');
    expect(mocks.changeStageStructureAtomically).not.toHaveBeenCalled();
  });

  it('still saves a compatible advancement change', async () => {
    await expect(editStage(
      { error: null, savedAt: null },
      editForm(STAGE_ID, { name: '預賽', groupCount: '3', advanceCount: '3' }),
    )).resolves.toMatchObject({ error: null });
    expect(mocks.updateStage).toHaveBeenCalledTimes(1);
  });

  it('drops elimination-only pairing keys when a draw stage is switched to Swiss', async () => {
    const result = await editStage(
      { error: null, savedAt: null },
      editForm(TARGET_STAGE_ID, { name: '決賽', format: 'swiss', advanceCount: '' }),
    );

    expect(result).toMatchObject({ error: null });
    const written = mocks.updateStage.mock.calls.at(-1)?.[2];
    expect(written?.config).toMatchObject({ format: 'swiss', pairingRule: 'avoid-v1' });
    expect(written?.config).not.toHaveProperty('byeRule');
  });

  it('drops elimination-only pairing keys when the structure editor switches to Swiss', async () => {
    const result = await changeStageStructure(
      TOURNAMENT_ID, DIVISION_ID, TARGET_STAGE_ID,
      editForm(TARGET_STAGE_ID, { format: 'swiss', advanceCount: '' }),
    );

    expect(result).toMatchObject({ error: null });
    const written = mocks.changeStageStructureAtomically.mock.calls.at(-1)?.[4];
    expect(written?.config).toMatchObject({ format: 'swiss', pairingRule: 'avoid-v1' });
    expect(written?.config).not.toHaveProperty('byeRule');
  });

  it('keeps draw pairing when switching between elimination formats', async () => {
    const result = await editStage(
      { error: null, savedAt: null },
      editForm(TARGET_STAGE_ID, { name: '決賽', format: 'double_elim', advanceCount: '', placementRule: 'band' }),
    );

    expect(result).toMatchObject({ error: null });
    const written = mocks.updateStage.mock.calls.at(-1)?.[2];
    expect(written?.config).toMatchObject({ format: 'double_elim', pairingRule: 'draw-v1', byeRule: 'draw' });
  });
});
