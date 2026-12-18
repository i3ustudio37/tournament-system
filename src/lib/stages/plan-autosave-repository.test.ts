import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createClient: vi.fn() }));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));

import {
  clearAndReplaceStagePlan,
  planFailureFromDatabaseError,
  readClearAndReplaceResponse,
  readPlanDivisionSnapshot,
  readReplacePlanResponse,
  readUpdateStageResponse,
  replaceStagePlan,
  updateStageRaw,
} from './plan-autosave-repository';
import type { StagePlanDraft } from './stage-plan';
import { defaultStageConfig } from './config';

const T = '11111111-1111-4111-8111-111111111111';
const D = '22222222-2222-4222-8222-222222222222';
const S1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const S2 = 'aaaaaaaa-0000-4000-8000-000000000002';

type Call = { table: string; ops: [string, unknown[]][] };

/** A PostgREST stand-in: records every builder call and answers per table and filter. */
function fakeClient(answer: (call: Call) => unknown, rpcAnswer?: (fn: string, args: unknown) => unknown) {
  const calls: Call[] = [];
  const rpcCalls: { fn: string; args: unknown }[] = [];
  const client = {
    from(table: string) {
      const call: Call = { table, ops: [] };
      calls.push(call);
      const builder: Record<string, unknown> = {};
      for (const op of ['select', 'eq', 'or', 'order']) {
        builder[op] = (...args: unknown[]) => {
          call.ops.push([op, args]);
          return builder;
        };
      }
      builder.maybeSingle = () => Promise.resolve(answer(call));
      builder.then = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
        Promise.resolve(answer(call)).then(resolve, reject);
      return builder;
    },
    rpc(fn: string, args: unknown) {
      rpcCalls.push({ fn, args });
      return Promise.resolve(rpcAnswer?.(fn, args) ?? { data: null, error: null });
    },
  };
  return { client, calls, rpcCalls };
}

function eqs(call: Call): Record<string, unknown> {
  return Object.fromEntries(call.ops.filter(([op]) => op === 'eq').map(([, args]) => [args[0], args[1]]));
}

const RR_RAW = { format: 'round_robin', groupCount: 2, pointsToWin: 13, advanceCount: 4,
  time: { mode: 'timed', minutes: 45, bufferMinutes: 10 }, schedule: { legacy: true } };

function snapshotAnswer(overrides: Partial<Record<string, unknown>> = {}) {
  return (call: Call): unknown => {
    const filters = eqs(call);
    const isStarted = call.ops.some(([op]) => op === 'or');
    const key = call.table === 'matches' ? (isStarted ? 'started' : 'matches') : call.table;
    if (key in overrides) return overrides[key];
    switch (key) {
      case 'tournaments':
        return { data: { id: filters.id, is_public: false, published_at: null }, error: null };
      case 'stages':
        return {
          data: [
            { id: S1, division_id: D, stage_order: 1, name: '預賽', format: 'round_robin', config: RR_RAW },
            { id: S2, division_id: D, stage_order: 2, name: '決賽', format: 'single_elim', config: {} },
          ],
          error: null,
        };
      case 'matches':
        return { data: null, count: 12, error: null };
      case 'started':
        return { data: null, count: 0, error: null };
      case 'stage_draws':
        return { data: [{ stage_id: S1, version: 2 }], error: null };
      case 'teams':
        return { data: null, count: 8, error: null };
      default:
        throw new Error(`unexpected table ${call.table}`);
    }
  };
}

beforeEach(() => {
  mocks.createClient.mockReset();
});

describe('readPlanDivisionSnapshot', () => {
  it('scopes every read by tournament (and division) and keeps the raw config', async () => {
    const fake = fakeClient(snapshotAnswer());
    mocks.createClient.mockResolvedValue(fake.client);
    const snapshot = await readPlanDivisionSnapshot(T, D);

    expect(snapshot).toMatchObject({
      published: false, startedCount: 0, matchCount: 12, rosterCount: 8,
      currentDraws: [{ stageId: S1, version: 2 }],
    });
    expect(snapshot.stages[0].rawConfig).toBe(RR_RAW);
    expect(snapshot.stages[0].config).not.toHaveProperty('schedule');
    expect(snapshot.stages.map((stage) => stage.order)).toEqual([1, 2]);

    for (const call of fake.calls) {
      const filters = eqs(call);
      if (call.table === 'tournaments') expect(filters).toEqual({ id: T });
      else expect(filters.tournament_id).toBe(T);
    }
    const divisionScoped = fake.calls.filter((call) =>
      ['stages', 'stage_draws', 'teams'].includes(call.table)
      || (call.table === 'matches' && !call.ops.some(([op]) => op === 'or')));
    expect(divisionScoped).toHaveLength(4);
    for (const call of divisionScoped) expect(eqs(call).division_id).toBe(D);
    const started = fake.calls.find((call) => call.ops.some(([op]) => op === 'or'))!;
    expect(eqs(started)).toEqual({ tournament_id: T });
    expect(started.ops.find(([op]) => op === 'or')![1][0])
      .toBe('status.in.(playing,done),score_a.not.is.null,score_b.not.is.null,end_scores.not.is.null');
    expect(eqs(fake.calls.find((call) => call.table === 'stage_draws')!).is_current).toBe(true);
  });

  it('published is either flag', async () => {
    for (const flags of [{ is_public: true, published_at: null }, { is_public: false, published_at: '2026-11-01' }]) {
      mocks.createClient.mockResolvedValue(fakeClient(snapshotAnswer({
        tournaments: { data: { id: T, ...flags }, error: null },
      })).client);
      await expect(readPlanDivisionSnapshot(T, D)).resolves.toMatchObject({ published: true });
    }
  });

  it.each([
    ['a read error', { stages: { data: null, error: { code: 'XX', message: 'boom' } } }],
    ['a missing count', { teams: { data: null, count: null, error: null } }],
    ['no tournament', { tournaments: { data: null, error: null } }],
    ['a draw of another division', { stage_draws: { data: [{ stage_id: 'bbbbbbbb-0000-4000-8000-000000000009', version: 1 }], error: null } }],
    ['a stage row of another division', { stages: { data: [{ id: S1, division_id: T, stage_order: 1, name: 'x', format: 'round_robin', config: {} }], error: null } }],
  ])('throws on %s', async (_label, override) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.createClient.mockResolvedValue(fakeClient(snapshotAnswer(override)).client);
    await expect(readPlanDivisionSnapshot(T, D)).rejects.toThrow();
  });
});

describe('planFailureFromDatabaseError (SR18)', () => {
  it.each([
    [{ code: '55000', message: 'tournament_published' }, 'published'],
    [{ code: '55000', message: 'stage_graph_locked' }, 'graph_locked'],
    [{ code: '55000', message: 'stage_schedule_exists' }, 'graph_locked'],
    [{ code: '22023', message: 'invalid_pairing_config' }, 'invalid'],
    [{ code: '40001', message: 'serialization' }, 'stale'],
    [{ code: '42501', message: 'denied' }, 'unavailable'],
    [{}, 'unavailable'],
  ])('%j → %s', (error, failure) => {
    expect(planFailureFromDatabaseError(error).failure).toBe(failure);
  });
});

describe('readClearAndReplaceResponse', () => {
  const applied = { version: 1, ok: true, code: 'applied', revision: 6, stage_count: 2,
    clearedMatchCount: 12, clearedDrawStageIds: [S1] };

  it('accepts the exact success shape', () => {
    expect(readClearAndReplaceResponse(applied, 5, 2)).toEqual({
      ok: true, revision: 6, stageCount: 2, clearedMatchCount: 12, clearedDrawStageIds: [S1],
    });
  });

  it.each([
    ['a revision other than expected + 1', { ...applied, revision: 7 }],
    ['another stage count', { ...applied, stage_count: 3 }],
    ['an extra key', { ...applied, extra: true }],
    ['a missing key', { ...applied, clearedDrawStageIds: undefined }],
    ['a non-uuid draw id', { ...applied, clearedDrawStageIds: ['x'] }],
    ['a negative count', { ...applied, clearedMatchCount: -1 }],
  ])('rejects %s', (_label, raw) => {
    expect(readClearAndReplaceResponse(JSON.parse(JSON.stringify(raw)), 5, 2))
      .toMatchObject({ ok: false, failure: 'unavailable' });
  });

  it.each([
    ['not_found', 'not_found'],
    ['tournament_published', 'published'],
    ['invalid_payload', 'invalid'],
    ['stale_revision', 'stale'],
    ['invalid_transaction_state', 'unavailable'],
    ['version_exhausted', 'unavailable'],
    ['something_else', 'unavailable'],
  ])('code %s → %s', (code, failure) => {
    expect(readClearAndReplaceResponse({ version: 1, ok: false, code }, 5, 2)).toMatchObject({ ok: false, failure });
  });

  it('event_started carries startedCount', () => {
    expect(readClearAndReplaceResponse({ version: 1, ok: false, code: 'event_started', startedCount: 3 }, 5, 2))
      .toMatchObject({ failure: 'event_started' });
    expect(readClearAndReplaceResponse({ version: 1, ok: false, code: 'event_started' }, 5, 2))
      .toMatchObject({ failure: 'unavailable' });
  });
});

describe('readReplacePlanResponse / readUpdateStageResponse', () => {
  it('replace: optional non-empty clearedDrawStageIds', () => {
    const base = { version: 1, ok: true, code: 'applied', revision: 6, stage_count: 1 };
    expect(readReplacePlanResponse(base, 5, 1)).toEqual({ ok: true, revision: 6, stageCount: 1 });
    expect(readReplacePlanResponse({ ...base, clearedDrawStageIds: [S1] }, 5, 1))
      .toEqual({ ok: true, revision: 6, stageCount: 1, clearedDrawStageIds: [S1] });
    expect(readReplacePlanResponse({ ...base, clearedDrawStageIds: [] }, 5, 1)).toMatchObject({ ok: false });
  });

  it.each([
    ['not_owner', 'not_found'], ['wrong_division', 'not_found'], ['tournament_published', 'published'],
    ['invalid_payload', 'invalid'], ['stale_revision', 'stale'], ['existing_matches', 'stale'], ['other', 'unavailable'],
  ])('replace code %s → %s', (code, failure) => {
    expect(readReplacePlanResponse({ version: 1, ok: false, code }, 5, 1)).toMatchObject({ failure });
  });

  it('update: {ok, revision} with revision + 1 only', () => {
    expect(readUpdateStageResponse({ ok: true, revision: 6 }, 5)).toEqual({ ok: true, revision: 6 });
    expect(readUpdateStageResponse({ ok: true, revision: 7 }, 5)).toMatchObject({ failure: 'unavailable' });
    expect(readUpdateStageResponse({ ok: true, revision: 6, x: 1 }, 5)).toMatchObject({ failure: 'unavailable' });
  });

  it.each([
    ['not_owner', 'not_found'], ['wrong_division', 'not_found'], ['not_found', 'not_found'],
    ['invalid_payload', 'invalid'], ['stale_revision', 'stale'], ['version_exhausted', 'unavailable'],
    ['event_started', 'event_started'], ['tournament_published', 'published'],
  ])('update code %s → %s', (code, failure) => {
    expect(readUpdateStageResponse({ ok: false, code }, 5)).toMatchObject({ failure });
  });
});

describe('RPC calls', () => {
  const draft: StagePlanDraft = {
    divisionId: D,
    expectedRevision: 5,
    stages: [{ clientKey: 'k', existingStageId: S1, name: '決賽',
      config: { ...defaultStageConfig('single_elim'), advanceCount: null } }],
  };

  it('clear and replace sends the plan payload with both ids', async () => {
    const fake = fakeClient(() => null, () => ({
      data: { version: 1, ok: true, code: 'applied', revision: 6, stage_count: 1, clearedMatchCount: 0, clearedDrawStageIds: [] },
      error: null,
    }));
    mocks.createClient.mockResolvedValue(fake.client);
    await expect(clearAndReplaceStagePlan(T, D, 5, draft)).resolves.toMatchObject({ ok: true, revision: 6 });
    expect(fake.rpcCalls).toEqual([{
      fn: 'clear_and_replace_division_stage_plan_v1',
      args: {
        p_tournament_id: T, p_division_id: D, p_expected_revision: 5,
        p_payload: { version: 1, stages: [expect.objectContaining({ existing_stage_id: S1, name: '決賽', format: 'single_elim' })] },
      },
    }]);
  });

  it('a PostgREST 55000 tournament_published is published', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.createClient.mockResolvedValue(fakeClient(() => null, () => ({
      data: null, error: { code: '55000', message: 'tournament_published' },
    })).client);
    await expect(clearAndReplaceStagePlan(T, D, 5, draft)).resolves.toMatchObject({ failure: 'published' });
    await expect(replaceStagePlan(T, D, 5, draft)).resolves.toMatchObject({ failure: 'published' });
  });

  it('update_stage_v1 receives format and config verbatim', async () => {
    const fake = fakeClient(() => null, () => ({ data: { ok: true, revision: 6 }, error: null }));
    mocks.createClient.mockResolvedValue(fake.client);
    await updateStageRaw(T, D, S1, 5, '新名稱', 'round_robin', RR_RAW);
    expect(fake.rpcCalls[0]).toEqual({
      fn: 'update_stage_v1',
      args: { p_tournament_id: T, p_division_id: D, p_stage_id: S1, p_expected_revision: 5,
        p_name: '新名稱', p_format: 'round_robin', p_config: RR_RAW },
    });
    expect((fake.rpcCalls[0].args as { p_config: unknown }).p_config).toBe(RR_RAW);
  });
});
