import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  revalidatePath: vi.fn(),
  getTournamentDetail: vi.fn(),
  listDivisionTargets: vi.fn(),
  readPlanRevision: vi.fn(),
  readPlanDivisionSnapshot: vi.fn(),
  readSourceDivisionStages: vi.fn(),
  replaceStagePlan: vi.fn(),
  clearAndReplaceStagePlan: vi.fn(),
  updateStageRaw: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listDivisionTargets: mocks.listDivisionTargets,
}));
vi.mock('@/lib/stages/plan-autosave-repository', () => ({
  readPlanRevision: mocks.readPlanRevision,
  readPlanDivisionSnapshot: mocks.readPlanDivisionSnapshot,
  readSourceDivisionStages: mocks.readSourceDivisionStages,
  replaceStagePlan: mocks.replaceStagePlan,
  clearAndReplaceStagePlan: mocks.clearAndReplaceStagePlan,
  updateStageRaw: mocks.updateStageRaw,
}));

import * as actions from '@/app/(app)/t/[id]/stages/plan-actions';
import {
  applyStagePlanFromDivision,
  previewStagePlanFromDivision,
  saveStagePlan,
  type PlanImpact,
} from '@/app/(app)/t/[id]/stages/plan-actions';
import type { PlanBaseline } from '@/lib/stages/plan-baseline';
import type { StageConfig } from '@/lib/engine';
import type { Json } from '@/lib/supabase/database.types';

import { readStageConfig, toStoredConfig } from './config';
import type { PlanDivisionSnapshot, PlanSnapshotStage } from './plan-autosave-repository';
import type { StagePlanDraft } from './stage-plan';
import { createStageTemplateDraft, resolveStageTemplateLayout } from './templates';

const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const T = '11111111-1111-4111-8111-111111111111';
const D = '22222222-2222-4222-8222-222222222222';
const D2 = '33333333-3333-4333-8333-333333333333';
const S1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const S2 = 'aaaaaaaa-0000-4000-8000-000000000002';

const TEMPLATE = createStageTemplateDraft('groups-round-robin-final', D, 0, 8);

/** A stored stage: raw config as the column holds it (with a legacy key), normalized as read. */
function storedStage(id: string, order: number, name: string, config: StageConfig): PlanSnapshotStage {
  const rawConfig = { ...(toStoredConfig(config) as Record<string, Json>), schedule: { legacy: true } };
  return { id, order, name, format: config.format, rawConfig, config: readStageConfig(rawConfig, config.format) };
}

function state(overrides: Partial<PlanDivisionSnapshot> = {}): PlanDivisionSnapshot {
  return {
    published: false,
    startedCount: 0,
    stages: [
      storedStage(S1, 1, '預賽', TEMPLATE.stages[0].config),
      storedStage(S2, 2, '決賽', TEMPLATE.stages[1].config),
    ],
    matchCount: 0,
    currentDraws: [],
    rosterCount: 8,
    ...overrides,
  };
}

function baselineOf(snapshot: PlanDivisionSnapshot, revision: number): PlanBaseline {
  return {
    revision,
    stages: snapshot.stages.map((stage) => ({
      id: stage.id, order: stage.order, name: stage.name, format: stage.format, config: stage.config,
    })),
    matchCount: snapshot.matchCount,
    currentDraws: snapshot.currentDraws.map((draw) => ({ ...draw })),
    rosterCount: snapshot.rosterCount,
  };
}

function draftOf(snapshot: PlanDivisionSnapshot, edit: (stages: StagePlanDraft['stages'][number][]) => void = () => {}): StagePlanDraft {
  const stages = snapshot.stages.map((stage) => ({
    clientKey: stage.id, existingStageId: stage.id, name: stage.name,
    config: JSON.parse(JSON.stringify(stage.config)) as StageConfig,
  }));
  edit(stages);
  return { divisionId: D, expectedRevision: 0, stages };
}

/** Revision reads return `revision` unless a sequence is queued. */
function revisions(...values: number[]) {
  mocks.readPlanRevision.mockReset();
  for (const value of values) mocks.readPlanRevision.mockResolvedValueOnce(value);
  mocks.readPlanRevision.mockResolvedValue(values.at(-1) ?? 5);
}

const SCHEDULED = state({ matchCount: 12, currentDraws: [{ stageId: S1, version: 1 }] });
const IMPACT: PlanImpact = { revision: 5, clearedMatchCount: 12, clearedDrawStageIds: [S1] };

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.requireUser.mockResolvedValue({ id: OWNER });
  mocks.getTournamentDetail.mockResolvedValue({ id: T });
  mocks.listDivisionTargets.mockResolvedValue([
    { id: D, name: 'A', divisionOrder: 1, stageCount: 2 },
    { id: D2, name: 'B', divisionOrder: 2, stageCount: 2 },
  ]);
  revisions(5);
  mocks.readPlanDivisionSnapshot.mockResolvedValue(state());
  mocks.replaceStagePlan.mockImplementation(async (_t, _d, revision: number, draft: StagePlanDraft) => ({
    ok: true, revision: revision + 1, stageCount: draft.stages.length,
  }));
  mocks.clearAndReplaceStagePlan.mockImplementation(async (_t, _d, revision: number, draft: StagePlanDraft) => ({
    ok: true, revision: revision + 1, stageCount: draft.stages.length, clearedMatchCount: 12, clearedDrawStageIds: [S1],
  }));
  mocks.updateStageRaw.mockImplementation(async (_t, _d, _s, revision: number) => ({ ok: true, revision: revision + 1 }));
});

function writes() {
  return mocks.replaceStagePlan.mock.calls.length + mocks.clearAndReplaceStagePlan.mock.calls.length
    + mocks.updateStageRaw.mock.calls.length;
}

describe('module', () => {
  it('exports exactly the three actions', () => {
    expect(Object.keys(actions).sort()).toEqual(
      ['applyStagePlanFromDivision', 'previewStagePlanFromDivision', 'saveStagePlan'],
    );
  });
});

describe('saveStagePlan: decisions', () => {
  it.each([
    [undefined, 'swiss-v3:ow.oow.pd;end=playoff'],
    ['swiss-v1:owc1.ow.bow.h2h;self=virtual;opp=half', 'swiss-v2:owc1.ow.bow.h2h;self=virtual;opp=half'],
  ] as const)('writes a new Swiss draft with %s as %s', async (rule, expected) => {
    const empty = state({ stages: [] });
    mocks.readPlanDivisionSnapshot.mockResolvedValue(empty);
    const draft: StagePlanDraft = {
      divisionId: D, expectedRevision: 5,
      stages: [{
        clientKey: 'new-swiss', existingStageId: null, name: '瑞士制',
        config: {
          format: 'swiss', pointsToWin: 13, roundCount: 3, advanceCount: null,
          time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
          tiebreakRule: rule,
        },
      }],
    };
    await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(empty, 5) }))
      .resolves.toMatchObject({ status: 'saved' });
    expect(mocks.replaceStagePlan.mock.calls[0][3].stages[0].config.tiebreakRule).toBe(expected);
  });

  it.each([
    'swiss-v1:owc1.ow.bow.h2h;self=virtual;opp=half',
    'swiss-v2:ow.oow.pd;self=virtual;opp=full',
  ] as const)('preserves an omitted %s when autosaving other settings', async (rule) => {
    const snapshot = state({
      stages: [storedStage(S1, 1, 'Swiss', {
        format: 'swiss', pointsToWin: 13, roundCount: 3, advanceCount: null,
        time: { mode: 'timed', minutes: 30, bufferMinutes: 5 }, tiebreakRule: rule,
      })],
    });
    mocks.readPlanDivisionSnapshot.mockResolvedValue(snapshot);
    const draft = draftOf(snapshot, ([item]) => {
      delete item.config.tiebreakRule;
      item.config.pointsToWin = 11;
    });
    await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(snapshot, 5) }))
      .resolves.toMatchObject({ status: 'saved' });
    expect(mocks.replaceStagePlan.mock.calls[0][3].stages[0].config).toMatchObject({
      pointsToWin: 11, tiebreakRule: rule,
    });
  });

  it('an unchanged draft is unchanged and writes nothing (SR14)', async () => {
    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft: draftOf(state()), baseline: baselineOf(state(), 5) });
    expect(result).toEqual({ status: 'unchanged', revision: 5 });
    expect(writes()).toBe(0);
  });

  it('SR15: the revision moving during both reads → conflict, nothing written', async () => {
    revisions(5, 6, 6, 7);
    const draft = draftOf(state(), (stages) => { stages[0].config.pointsToWin = 11; });
    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(state(), 5) });
    expect(result).toEqual({ status: 'conflict', revision: 7 });
    expect(writes()).toBe(0);
  });

  it('SR15: moving once, then stable → the second consistent read is used', async () => {
    revisions(5, 6, 6, 6);
    const draft = draftOf(state(), (stages) => { stages[0].config.pointsToWin = 11; });
    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(state(), 6) });
    expect(result.status).toBe('saved');
    expect(mocks.replaceStagePlan.mock.calls[0][2]).toBe(6);
  });

  it('non-structural without schedule → the existing plan replace', async () => {
    const draft = draftOf(state(), (stages) => { stages[0].config.pointsToWin = 11; });
    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(state(), 5) });
    expect(result).toMatchObject({ status: 'saved', clearedMatchCount: 0, clearedDrawStageIds: [] });
    expect(mocks.replaceStagePlan).toHaveBeenCalledTimes(1);
    expect(mocks.replaceStagePlan.mock.calls[0][3].stages[0].config.pointsToWin).toBe(11);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/t/${T}/d/${D}/stages`);
  });

  it('non-structural replace that reports cleared draws is an error', async () => {
    mocks.replaceStagePlan.mockResolvedValue({ ok: true, revision: 6, stageCount: 2, clearedDrawStageIds: [S1] });
    const draft = draftOf(state(), (stages) => { stages[0].config.pointsToWin = 11; });
    await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(state(), 5) }))
      .resolves.toEqual({ status: 'error', code: 'unavailable' });
  });

  it('non-structural with schedule → update_stage_v1 per stage: stored config plus the changed key only', async () => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(SCHEDULED);
    const draft = draftOf(SCHEDULED, (stages) => {
      stages[0].config.pointsToWin = 11;
      stages[1].config.finalRankingRule = 'scope-only';
    });
    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(SCHEDULED, 5) });
    expect(result.status).toBe('saved');
    expect(mocks.replaceStagePlan).not.toHaveBeenCalled();
    expect(mocks.updateStageRaw).toHaveBeenCalledTimes(2);
    const [first, second] = mocks.updateStageRaw.mock.calls;
    expect(first.slice(0, 6)).toEqual([T, D, S1, 5, '預賽', 'round_robin']);
    expect(first[6]).toEqual({ ...(SCHEDULED.stages[0].rawConfig as object), pointsToWin: 11 });
    expect(second.slice(2, 4)).toEqual([S2, 6]);
    expect(second[6]).toEqual({ ...(SCHEDULED.stages[1].rawConfig as object), finalRankingRule: 'scope-only' });
  });

  it('crossGroupRule is non-structural too (no clear, no confirmation)', async () => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(SCHEDULED);
    const draft = draftOf(SCHEDULED, (stages) => { stages[0].config.crossGroupRule = 'manual'; });
    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(SCHEDULED, 5) });
    expect(result.status).toBe('saved');
    expect(mocks.clearAndReplaceStagePlan).not.toHaveBeenCalled();
    expect(mocks.updateStageRaw.mock.calls[0][6]).toMatchObject({ crossGroupRule: 'manual', schedule: { legacy: true } });
  });

  it('a failure after the first stage update → partial with the reloaded baseline', async () => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(SCHEDULED);
    mocks.updateStageRaw
      .mockResolvedValueOnce({ ok: true, revision: 6 })
      .mockResolvedValueOnce({ ok: false, failure: 'unavailable', code: 'x' });
    const draft = draftOf(SCHEDULED, (stages) => { stages[0].name = 'A'; stages[1].name = 'B'; });
    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(SCHEDULED, 5) });
    expect(result).toMatchObject({ status: 'partial', failedStageId: S2, baseline: { revision: 5 } });
    expect(mocks.revalidatePath).toHaveBeenCalled();
  });

  it('structural without schedule → the existing plan replace', async () => {
    const draft = draftOf(state(), (stages) => { stages[0].config.groupCount = 3; stages[0].config.groupAdvanceCounts = [2, 1, 1]; });
    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(state(), 5) });
    expect(result.status).toBe('saved');
    expect(mocks.replaceStagePlan).toHaveBeenCalledTimes(1);
    expect(mocks.clearAndReplaceStagePlan).not.toHaveBeenCalled();
  });

  it('structural with schedule: confirmation first, then the new RPC with the same impact', async () => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(SCHEDULED);
    const draft = draftOf(SCHEDULED, (stages) => { stages[1].config.placementScope = 2; });
    const baseline = baselineOf(SCHEDULED, 5);
    await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline }))
      .resolves.toEqual({ status: 'needs_confirmation', impact: IMPACT });
    expect(writes()).toBe(0);

    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline, confirm: IMPACT });
    expect(result).toMatchObject({ status: 'saved', clearedMatchCount: 12, clearedDrawStageIds: [S1] });
    expect(mocks.clearAndReplaceStagePlan).toHaveBeenCalledTimes(1);
    expect(mocks.clearAndReplaceStagePlan.mock.calls[0].slice(0, 3)).toEqual([T, D, 5]);
  });

  it('a confirmation whose content differs asks again', async () => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(SCHEDULED);
    const draft = draftOf(SCHEDULED, (stages) => { stages[1].config.placementScope = 2; });
    for (const confirm of [
      { ...IMPACT, clearedMatchCount: 11 },
      { ...IMPACT, clearedDrawStageIds: [] },
    ]) {
      await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(SCHEDULED, 5), confirm }))
        .resolves.toEqual({ status: 'needs_confirmation', impact: IMPACT });
    }
    expect(writes()).toBe(0);
  });

  it('invalid drafts are not written', async () => {
    const draft = draftOf(state(), (stages) => { stages[0].config.advanceCount = 3; });
    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(state(), 5) });
    expect(result.status).toBe('invalid');
    expect(writes()).toBe(0);
  });

  it.each([
    ['a malformed draft', { draft: { nope: true } }],
    ['a draft for another division', { draft: { ...draftOf(state()), divisionId: D2 } }],
    ['a malformed baseline', { baseline: { revision: 'x' } }],
    ['a malformed confirm', { confirm: { revision: 5 } }],
  ])('%s → invalid', async (_label, patch) => {
    const input = { tournamentId: T, divisionId: D, draft: draftOf(state()), baseline: baselineOf(state(), 5), ...patch };
    await expect(saveStagePlan(input as never)).resolves.toEqual({ status: 'invalid', issueCount: 1 });
    expect(mocks.readPlanDivisionSnapshot).not.toHaveBeenCalled();
  });
});

describe('saveStagePlan: baseline check (SR4/SR5/SR8)', () => {
  it('F1a 6b: an old baseline before a second stage was added → conflict without writes', async () => {
    const original = state({ stages: [state().stages[0]] });
    revisions(6);
    const draft = draftOf(original, (stages) => { stages[0].name = '草稿預賽'; });
    await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(original, 5) }))
      .resolves.toEqual({ status: 'conflict', revision: 6 });
    expect(writes()).toBe(0);
  });

  it('the same division changed elsewhere → conflict', async () => {
    revisions(6);
    const moved = state({ stages: [{ ...state().stages[0], name: '別的分頁改的' }, state().stages[1]] });
    mocks.readPlanDivisionSnapshot.mockResolvedValue(moved);
    const draft = draftOf(state(), (stages) => { stages[0].config.pointsToWin = 11; });
    await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(state(), 5) }))
      .resolves.toEqual({ status: 'conflict', revision: 6 });
    expect(writes()).toBe(0);
  });

  it('another division moved the revision → continue with the new revision and confirm there', async () => {
    revisions(8);
    mocks.readPlanDivisionSnapshot.mockResolvedValue(SCHEDULED);
    const draft = draftOf(SCHEDULED, (stages) => { stages[1].config.placementScope = 2; });
    const baseline = baselineOf(SCHEDULED, 5);
    const asked = await saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline });
    expect(asked).toEqual({ status: 'needs_confirmation', impact: { ...IMPACT, revision: 8 } });

    const confirmed = await saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline, confirm: { ...IMPACT, revision: 8 } });
    expect(confirmed.status).toBe('saved');
    expect(mocks.clearAndReplaceStagePlan.mock.calls[0][2]).toBe(8);
  });

  it('a confirm with an old revision → conflict, read once, no retry, no write', async () => {
    revisions(9);
    mocks.readPlanDivisionSnapshot.mockResolvedValue(SCHEDULED);
    const draft = draftOf(SCHEDULED, (stages) => { stages[1].config.placementScope = 2; });
    const result = await saveStagePlan({
      tournamentId: T, divisionId: D, draft, baseline: baselineOf(SCHEDULED, 5), confirm: { ...IMPACT, revision: 8 },
    });
    expect(result).toEqual({ status: 'conflict', revision: 9 });
    expect(mocks.readPlanDivisionSnapshot).toHaveBeenCalledTimes(1);
    expect(writes()).toBe(0);
  });
});

describe('saveStagePlan: locked (published or started)', () => {
  it.each([
    ['published', state({ published: true }), 'published'],
    ['started', state({ startedCount: 2 }), 'event_started'],
  ])('%s: a name change goes through update_stage_v1 with the stored format and raw config (SR17)', async (_label, snapshot) => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(snapshot);
    const draft = draftOf(snapshot, (stages) => { stages[0].name = '  新名稱  '; });
    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(snapshot, 5) });
    expect(result.status).toBe('saved');
    expect(mocks.updateStageRaw).toHaveBeenCalledTimes(1);
    const call = mocks.updateStageRaw.mock.calls[0];
    expect(call.slice(0, 6)).toEqual([T, D, S1, 5, '新名稱', snapshot.stages[0].format]);
    expect(call[6]).toBe(snapshot.stages[0].rawConfig);
    expect(call[6]).toHaveProperty('schedule');
    expect(mocks.replaceStagePlan).not.toHaveBeenCalled();
  });

  it.each([
    ['published', state({ published: true }), 'published'],
    ['started', state({ startedCount: 1 }), 'event_started'],
  ])('%s: any config change is refused', async (_label, snapshot, reason) => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(snapshot);
    for (const edit of [
      (stages: StagePlanDraft['stages'][number][]) => { stages[0].config.pointsToWin = 11; },
      (stages: StagePlanDraft['stages'][number][]) => { stages[0].config.crossGroupRule = 'manual'; },
      (stages: StagePlanDraft['stages'][number][]) => { stages[0].config.tiebreakRule = 'diff-v1'; },
      (stages: StagePlanDraft['stages'][number][]) => { stages[0].name = '新'; stages[0].config.groupCount = 3; },
    ]) {
      await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft: draftOf(snapshot, edit), baseline: baselineOf(snapshot, 5) }))
        .resolves.toEqual({ status: 'locked', reason });
    }
    expect(writes()).toBe(0);
  });

  it.each([
    { published: true, startedCount: 0 },
    { published: false, startedCount: 1 },
  ])('P3a 04: changes only a name with a legacy bye choice when locked (%j)', async (lock) => {
    const original = state();
    const final = storedStage(S2, 2, '決賽', {
      ...original.stages[1].config, pairingRule: 'draw-v1', byeRule: 'draw',
    });
    const snapshot = state({ ...lock, stages: [original.stages[0], final] });
    mocks.readPlanDivisionSnapshot.mockResolvedValue(snapshot);
    const draft = draftOf(snapshot, (stages) => { stages[1].name = '  總決賽  '; });
    await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(snapshot, 5) }))
      .resolves.toMatchObject({ status: 'saved' });
    expect(writes()).toBe(1);
    expect(mocks.updateStageRaw).toHaveBeenCalledExactlyOnceWith(T, D, S2, 5, '總決賽', final.format, final.rawConfig);
  });

  it.each(['  ', '賽'.repeat(81)])('P3a 04: rejects an illegal name when locked', async (name) => {
    const snapshot = state({ published: true });
    mocks.readPlanDivisionSnapshot.mockResolvedValue(snapshot);
    const draft = draftOf(snapshot, (stages) => { stages[0].name = name; });
    await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(snapshot, 5) }))
      .resolves.toEqual({ status: 'invalid', issueCount: 1 });
    expect(writes()).toBe(0);
  });

  it('P3a 04: still rejects a name-only write if the division changed concurrently', async () => {
    const original = state({ published: true });
    mocks.readPlanDivisionSnapshot.mockResolvedValue({ ...original, matchCount: 1 });
    const draft = draftOf(original, (stages) => { stages[1].name = '總決賽'; });
    await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(original, 4) }))
      .resolves.toEqual({ status: 'conflict', revision: 5 });
    expect(writes()).toBe(0);
  });

  it('the RPC reporting event_started (stage-keyed result rows) → locked', async () => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(SCHEDULED);
    mocks.clearAndReplaceStagePlan.mockResolvedValue({ ok: false, failure: 'event_started', code: 'event_started' });
    const draft = draftOf(SCHEDULED, (stages) => { stages[1].config.placementScope = 2; });
    await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(SCHEDULED, 5), confirm: IMPACT }))
      .resolves.toEqual({ status: 'locked', reason: 'event_started' });
  });
});

describe('saveStagePlan: pairing rules (SR16)', () => {
  it('stored pairing rule changed in the draft → structural, the new rule is written', async () => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(SCHEDULED);
    expect(SCHEDULED.stages[1].config.pairingRule).toBeDefined();
    const draft = draftOf(SCHEDULED, (stages) => { stages[1].config.pairingRule = 'draw-v1'; });
    await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(SCHEDULED, 5) }))
      .resolves.toMatchObject({ status: 'needs_confirmation' });
    await saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(SCHEDULED, 5), confirm: IMPACT });
    expect(mocks.clearAndReplaceStagePlan.mock.calls[0][3].stages[1].config.pairingRule).toBe('draw-v1');
  });

  it('legacy stage without a pairing rule: a draft rule is dropped → none, nothing written', async () => {
    const legacy = state();
    const stage = legacy.stages[1];
    const rest = { ...(stage.rawConfig as Record<string, Json>) };
    delete rest.pairingRule;
    delete rest.byeRule;
    legacy.stages[1] = { ...stage, rawConfig: rest, config: readStageConfig(rest, stage.format) };
    expect(legacy.stages[1].config.pairingRule).toBeUndefined();
    mocks.readPlanDivisionSnapshot.mockResolvedValue(legacy);
    const draft = draftOf(legacy, (stages) => { stages[1].config.pairingRule = 'crossover-v1'; });
    await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(legacy, 5) }))
      .resolves.toEqual({ status: 'unchanged', revision: 5 });
    expect(writes()).toBe(0);
  });
});

describe('saveStagePlan: write races', () => {
  const nonStructural = () => draftOf(state(), (stages) => { stages[0].config.pointsToWin = 11; });

  it('stale without confirm: re-run from the baseline check once, then write', async () => {
    mocks.replaceStagePlan.mockResolvedValueOnce({ ok: false, failure: 'stale', code: 'stale_revision' });
    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft: nonStructural(), baseline: baselineOf(state(), 5) });
    expect(result.status).toBe('saved');
    expect(mocks.replaceStagePlan).toHaveBeenCalledTimes(2);
  });

  it('stale twice → conflict', async () => {
    mocks.replaceStagePlan.mockResolvedValue({ ok: false, failure: 'stale', code: 'stale_revision' });
    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft: nonStructural(), baseline: baselineOf(state(), 5) });
    expect(result).toEqual({ status: 'conflict', revision: 5 });
    expect(mocks.replaceStagePlan).toHaveBeenCalledTimes(2);
  });

  it('stale, and the re-run decides differently (a schedule appeared) → conflict, never an unconfirmed clear', async () => {
    mocks.replaceStagePlan.mockResolvedValueOnce({ ok: false, failure: 'stale', code: 'existing_matches' });
    mocks.readPlanDivisionSnapshot
      .mockResolvedValueOnce(state())
      .mockResolvedValue(SCHEDULED);
    const draft = draftOf(state(), (stages) => { stages[0].config.groupCount = 3; stages[0].config.groupAdvanceCounts = [2, 1, 1]; });
    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(state(), 5) });
    expect(result.status).toBe('conflict');
    expect(mocks.clearAndReplaceStagePlan).not.toHaveBeenCalled();
  });

  it('stale with confirm → conflict at once', async () => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(SCHEDULED);
    mocks.clearAndReplaceStagePlan.mockResolvedValue({ ok: false, failure: 'stale', code: 'stale_revision' });
    const draft = draftOf(SCHEDULED, (stages) => { stages[1].config.placementScope = 2; });
    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft, baseline: baselineOf(SCHEDULED, 5), confirm: IMPACT });
    expect(result.status).toBe('conflict');
    expect(mocks.clearAndReplaceStagePlan).toHaveBeenCalledTimes(1);
  });

  it('55000 graph guard: one re-run, then unavailable', async () => {
    mocks.replaceStagePlan.mockResolvedValue({ ok: false, failure: 'graph_locked', code: '55000:stage_graph_locked' });
    const result = await saveStagePlan({ tournamentId: T, divisionId: D, draft: nonStructural(), baseline: baselineOf(state(), 5) });
    expect(result).toEqual({ status: 'error', code: 'unavailable' });
    expect(mocks.replaceStagePlan).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['published', { failure: 'published' }, { status: 'locked', reason: 'published' }],
    ['not_found', { failure: 'not_found' }, { status: 'error', code: 'not_found' }],
    ['invalid', { failure: 'invalid' }, { status: 'invalid', issueCount: 1 }],
    ['unavailable', { failure: 'unavailable' }, { status: 'error', code: 'unavailable' }],
  ])('write failure %s', async (_label, failure, expected) => {
    mocks.replaceStagePlan.mockResolvedValue({ ok: false, code: 'x', ...failure });
    await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft: nonStructural(), baseline: baselineOf(state(), 5) }))
      .resolves.toEqual(expected);
  });

  it('a snapshot read error → unavailable', async () => {
    mocks.readPlanDivisionSnapshot.mockRejectedValue(new Error('down'));
    await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft: nonStructural(), baseline: baselineOf(state(), 5) }))
      .resolves.toEqual({ status: 'error', code: 'unavailable' });
  });
});

describe('authorisation', () => {
  it('another owner (no detail) → not_found, nothing read', async () => {
    mocks.getTournamentDetail.mockResolvedValue(null);
    await expect(saveStagePlan({ tournamentId: T, divisionId: D, draft: draftOf(state()), baseline: baselineOf(state(), 5) }))
      .resolves.toEqual({ status: 'error', code: 'not_found' });
    expect(mocks.getTournamentDetail).toHaveBeenCalledWith(T, OWNER);
    expect(mocks.readPlanDivisionSnapshot).not.toHaveBeenCalled();
  });

  it('a division of another tournament, or a malformed id → not_found', async () => {
    const other = '44444444-4444-4444-8444-444444444444';
    await expect(saveStagePlan({ tournamentId: T, divisionId: other, draft: draftOf(state()), baseline: baselineOf(state(), 5) }))
      .resolves.toEqual({ status: 'error', code: 'not_found' });
    await expect(saveStagePlan({ tournamentId: 'x', divisionId: D, draft: draftOf(state()), baseline: baselineOf(state(), 5) }))
      .resolves.toEqual({ status: 'error', code: 'not_found' });
    expect(mocks.readPlanDivisionSnapshot).not.toHaveBeenCalled();
  });
});

describe('cross-division apply (D2, SR9)', () => {
  const sourceStages = [
    { name: '預賽', config: { ...TEMPLATE.stages[0].config } },
    { name: '決賽', config: { ...TEMPLATE.stages[1].config } },
  ];

  beforeEach(() => {
    mocks.readSourceDivisionStages.mockResolvedValue(sourceStages);
  });

  it.each([
    ['a division of another tournament or owner', '44444444-4444-4444-8444-444444444444'],
    ['the target itself', D],
    ['a malformed id', 'not-a-uuid'],
  ])('source is %s → not_found, nothing read', async (_label, sourceDivisionId) => {
    await expect(previewStagePlanFromDivision({ tournamentId: T, divisionId: D, sourceDivisionId, baseline: baselineOf(state(), 5) }))
      .resolves.toEqual({ status: 'error', code: 'not_found' });
    await expect(applyStagePlanFromDivision({ tournamentId: T, divisionId: D, sourceDivisionId, baseline: baselineOf(state(), 5) }))
      .resolves.toEqual({ status: 'error', code: 'not_found' });
    expect(mocks.readSourceDivisionStages).not.toHaveBeenCalled();
    expect(writes()).toBe(0);
  });

  it('preview: new stages only, resized for the target roster, impact of the target', async () => {
    const target = state({ rosterCount: 12, matchCount: 12, currentDraws: [{ stageId: S1, version: 1 }] });
    mocks.readPlanDivisionSnapshot.mockResolvedValue(target);
    const result = await previewStagePlanFromDivision({ tournamentId: T, divisionId: D, sourceDivisionId: D2, baseline: baselineOf(target, 5) });
    expect(mocks.readSourceDivisionStages).toHaveBeenCalledWith(T, D2);
    expect(result.status).toBe('preview');
    if (result.status !== 'preview') return;
    const { preview } = result;
    expect(preview.impact).toEqual(IMPACT);
    expect(preview.replacedStages).toEqual([{ name: '預賽', format: 'round_robin' }, { name: '決賽', format: 'single_elim' }]);
    const layout = resolveStageTemplateLayout(12);
    expect(preview.newStages[0]).toEqual({ name: '預賽', format: 'round_robin', groupCount: layout.groupCount, advanceCount: layout.knockoutSize });
    expect(preview.draft.divisionId).toBe(D);
    expect(preview.draft.stages.every((stage) => stage.existingStageId === null)).toBe(true);
    expect(JSON.stringify(preview.draft)).not.toContain(S1);
    expect(JSON.stringify(preview.draft)).not.toContain(S2);
    expect(writes()).toBe(0);
  });

  it('locked target → locked for preview and apply', async () => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(state({ published: true }));
    await expect(previewStagePlanFromDivision({ tournamentId: T, divisionId: D, sourceDivisionId: D2, baseline: baselineOf(state(), 5) }))
      .resolves.toEqual({ status: 'locked', reason: 'published' });
    await expect(applyStagePlanFromDivision({ tournamentId: T, divisionId: D, sourceDivisionId: D2, baseline: baselineOf(state(), 5) }))
      .resolves.toEqual({ status: 'locked', reason: 'published' });
    expect(writes()).toBe(0);
  });

  it('apply on an empty target writes directly', async () => {
    const empty = state({ stages: [] });
    mocks.readPlanDivisionSnapshot.mockResolvedValue(empty);
    const result = await applyStagePlanFromDivision({ tournamentId: T, divisionId: D, sourceDivisionId: D2, baseline: baselineOf(empty, 5) });
    expect(result.status).toBe('saved');
    expect(mocks.replaceStagePlan).toHaveBeenCalledTimes(1);
    expect(mocks.replaceStagePlan.mock.calls[0][3].stages.every((stage: { existingStageId: string | null }) => stage.existingStageId === null)).toBe(true);
  });

  it('apply on a target with stages only: confirmation, then the existing replace', async () => {
    const baseline = baselineOf(state(), 5);
    const impact = { revision: 5, clearedMatchCount: 0, clearedDrawStageIds: [] };
    await expect(applyStagePlanFromDivision({ tournamentId: T, divisionId: D, sourceDivisionId: D2, baseline }))
      .resolves.toEqual({ status: 'needs_confirmation', impact });
    expect(writes()).toBe(0);
    const result = await applyStagePlanFromDivision({ tournamentId: T, divisionId: D, sourceDivisionId: D2, baseline, confirm: impact });
    expect(result.status).toBe('saved');
    expect(mocks.replaceStagePlan).toHaveBeenCalledTimes(1);
    expect(mocks.clearAndReplaceStagePlan).not.toHaveBeenCalled();
  });

  it('apply on a scheduled target: confirmed → the new RPC; mismatched → asked again', async () => {
    mocks.readPlanDivisionSnapshot.mockResolvedValue(SCHEDULED);
    const baseline = baselineOf(SCHEDULED, 5);
    await expect(applyStagePlanFromDivision({ tournamentId: T, divisionId: D, sourceDivisionId: D2, baseline, confirm: { ...IMPACT, clearedMatchCount: 1 } }))
      .resolves.toEqual({ status: 'needs_confirmation', impact: IMPACT });
    const result = await applyStagePlanFromDivision({ tournamentId: T, divisionId: D, sourceDivisionId: D2, baseline, confirm: IMPACT });
    expect(result.status).toBe('saved');
    expect(mocks.clearAndReplaceStagePlan).toHaveBeenCalledTimes(1);
  });
});
