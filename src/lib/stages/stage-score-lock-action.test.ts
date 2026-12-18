import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getTournamentDetail: vi.fn(),
  listStagesForDivision: vi.fn(),
  listMatchesForDivision: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  replaceDivisionStagePlanAtomically: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => mocks }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/stages/draw.server', () => ({ cryptoRng: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: async () => ({ id: 'owner' }) }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listDivisionTargets: async () => [{ id: DIVISION_ID }],
  listTeamsForDivision: async () => Array.from({ length: 8 }, (_, index) => ({ id: `team-${index}` })),
}));
vi.mock('@/lib/divisions/repository', () => ({}));
vi.mock('@/lib/stages/repository', async (importOriginal) => ({
  ...await importOriginal<typeof import('./repository')>(),
  readScheduleRevision: async () => 7,
  listCurrentDrawSnapshots: async () => ({}),
  listStagesForDivision: mocks.listStagesForDivision,
  listMatchesForDivision: mocks.listMatchesForDivision,
  replaceDivisionStagePlanAtomically: mocks.replaceDivisionStagePlanAtomically,
  STAGE_GRAPH_LOCKED_ERROR: 'stage graph locked',
}));

import { editStage } from '@/app/(app)/t/[id]/stages/actions';
import { saveStagePlan } from '@/app/(app)/t/[id]/stages/plan-actions';
import { defaultStageConfig, readStageConfig, toStoredConfig } from './config';
import { STAGE_HAS_SCORES_ERROR } from './stage-has-scores';
import type { StageRecord } from './types';

const TOURNAMENT_ID = '10000000-0000-4000-8000-000000000001';
const DIVISION_ID = '20000000-0000-4000-8000-000000000001';
const STAGE_ID = '50000000-0000-4000-8000-000000000001';
const ORIGINAL_RULE = 'rr-v1:pr;end=lot';
const CHANGED_RULE = 'rr-v1:pd;end=lot';
const STAGE: StageRecord = {
  id: STAGE_ID,
  divisionId: DIVISION_ID,
  stageOrder: 1,
  name: '預賽',
  format: 'round_robin',
  config: { ...defaultStageConfig('round_robin'), tiebreakRule: ORIGINAL_RULE },
  status: 'active',
};

function edit(stage: StageRecord, rule?: string) {
  mocks.listStagesForDivision.mockResolvedValue([stage]);
  const form = new FormData();
  for (const [key, value] of Object.entries({
    tournamentId: TOURNAMENT_ID,
    divisionId: DIVISION_ID,
    stageId: stage.id,
    expectedName: stage.name,
    expectedFormat: stage.format,
    expectedConfig: JSON.stringify(stage.config),
    name: '資格賽',
    format: stage.format,
    pointsToWin: '13',
    groupCount: '1',
    roundCount: '3',
    timeMode: 'open',
    minutes: '45',
    bufferMinutes: '10',
  })) {
    form.set(key, value);
  }
  if (rule !== undefined) form.set('tiebreakRule', rule);
  return editStage({ error: null, savedAt: null }, form);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getTournamentDetail.mockResolvedValue({ id: TOURNAMENT_ID, publishedAt: null });
  mocks.listMatchesForDivision.mockResolvedValue([{ stageId: STAGE_ID, status: 'pending', scoreA: 0, scoreB: null }]);
  mocks.from.mockImplementation(() => ({
    select() { return this; },
    eq() { return this; },
    maybeSingle: async () => ({ data: { id: TOURNAMENT_ID }, error: null }),
  }));
  mocks.rpc.mockResolvedValue({ data: { ok: true, revision: 8 }, error: null });
});

it('rejects a changed rule before either write for an unpublished stage with scores', async () => {
  const result = await edit(STAGE, CHANGED_RULE);
  expect.soft(result).toEqual({ error: STAGE_HAS_SCORES_ERROR, savedAt: null });
  expect.soft(mocks.rpc).not.toHaveBeenCalled();
  expect.soft(mocks.replaceDivisionStagePlanAtomically).not.toHaveBeenCalled();
});

it('allows a scored stage update with the original rule', async () => {
  await expect(edit(STAGE, ORIGINAL_RULE)).resolves.toMatchObject({ error: null });
  expect(mocks.rpc).toHaveBeenCalledOnce();
  expect(mocks.rpc.mock.calls[0][1]).toMatchObject({
    p_name: '資格賽', p_config: { tiebreakRule: ORIGINAL_RULE },
  });
});

it('rejects a published scored edit without suggesting unpublishing', async () => {
  mocks.getTournamentDetail.mockResolvedValue({ id: TOURNAMENT_ID, publishedAt: '2026-12-01T00:00:00Z' });
  await expect(edit(STAGE, CHANGED_RULE)).resolves.toEqual({ error: STAGE_HAS_SCORES_ERROR, savedAt: null });
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.replaceDivisionStagePlanAtomically).not.toHaveBeenCalled();
});

const scoreLock = { data: null, error: { code: '55000', message: 'stage_has_scores' } };

it('reports the database lock for end scores that editStage cannot read', async () => {
  mocks.listMatchesForDivision.mockResolvedValue([{ stageId: STAGE_ID, status: 'pending', scoreA: null, scoreB: null }]);
  mocks.rpc.mockResolvedValueOnce(scoreLock);
  await expect(edit(STAGE, CHANGED_RULE)).resolves.toEqual({ error: STAGE_HAS_SCORES_ERROR, savedAt: null });
  expect(mocks.rpc).toHaveBeenCalledOnce();
});

const legacy = [
  ['round_robin', undefined],
  ['swiss', undefined],
  ['swiss', 'swiss-v2:ow.oow.pd;self=virtual;opp=full'],
  ['round_robin', 'h2h-ratio-v1'],
  ['round_robin', 'diff-v1'],
] as const;

function legacyStage(format: typeof legacy[number][0], rule: typeof legacy[number][1]) {
  const config = defaultStageConfig(format);
  if (rule === undefined) delete config.tiebreakRule;
  else config.tiebreakRule = rule;
  return { ...STAGE, format, config };
}

it.each(legacy)('editStage preserves %s (%s) when only the name is edited', async (format, rule) => {
  const stage = legacyStage(format, rule);
  await expect(edit(stage)).resolves.toMatchObject({ error: null });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('update_stage_v1', expect.objectContaining({ p_name: '資格賽' }));
  const sent = mocks.rpc.mock.calls[0][1].p_config;
  if (rule === undefined) expect(sent).not.toHaveProperty('tiebreakRule');
  else expect(sent.tiebreakRule).toBe(rule);
});

// Exercise the real snapshot query, draft parser, save decision and RPC adapter.
function autosaveFixture(stage: StageRecord, scoreColumn: 'score_a' | 'end_scores', published = false) {
  const raw = { ...JSON.parse(JSON.stringify(toStoredConfig(stage.config))), schedule: { legacy: true } };
  const config = readStageConfig(raw, stage.format);
  const stored = { id: stage.id, name: stage.name, format: stage.format, config: raw, stage_order: 1, division_id: DIVISION_ID };
  mocks.from.mockImplementation((table: string) => ({
    select() { return this; },
    eq() { return this; },
    maybeSingle: async () => ({ data: { id: TOURNAMENT_ID, is_public: published, published_at: null } }),
    order: async () => ({ data: [stored] }),
    or: async (filter: string) => ({ count: Number(filter.split(',').includes(scoreColumn + '.not.is.null')) }),
    data: [],
    count: table === 'teams' ? 8 : 1,
  }));
  const baseline = {
    revision: 7, matchCount: 1, currentDraws: [], rosterCount: 8,
    stages: [{ id: stage.id, name: stage.name, order: 1, format: stage.format, config }],
  };
  const save = (rename: boolean) => saveStagePlan({
    tournamentId: TOURNAMENT_ID, divisionId: DIVISION_ID, baseline,
    draft: {
      divisionId: DIVISION_ID, expectedRevision: 7,
      stages: [{
        clientKey: stage.id, existingStageId: stage.id, name: rename ? '資格賽' : stage.name,
        config: rename ? config : { ...config, pointsToWin: 11 },
      }],
    },
  });
  return { raw: structuredClone(raw), save };
}

for (const score of ['score_a', 'end_scores'] as const) {
  it.each(legacy)(`autosave preserves raw %s (%s) on rename with ${score} only`, async (format, rule) => {
    const { raw, save } = autosaveFixture(legacyStage(format, rule), score);
    await expect(save(true)).resolves.toMatchObject({ status: 'saved' });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('update_stage_v1', expect.objectContaining({ p_name: '資格賽' }));
    expect(mocks.rpc.mock.calls[0][1].p_config).toStrictEqual(raw);
  });

  for (const published of [false, true]) {
    const reason = published ? 'published' : 'event_started';
    it.each(legacy)(`autosave blocks %s (%s) config changes for ${score} / ${reason}`, async (format, rule) => {
      const { save } = autosaveFixture(legacyStage(format, rule), score, published);
      await expect(save(false)).resolves.toEqual({ status: 'locked', reason });
      expect(mocks.rpc).not.toHaveBeenCalled();
    });
  }
}

it('returns has_scores without retrying a refused autosave', async () => {
  const { save } = autosaveFixture(STAGE, 'score_a');
  mocks.rpc.mockResolvedValueOnce(scoreLock);
  await expect(save(true)).resolves.toEqual({ status: 'error', code: 'has_scores' });
  expect(mocks.rpc).toHaveBeenCalledOnce();
});
