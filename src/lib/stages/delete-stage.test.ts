import { beforeEach, describe, expect, it, vi } from 'vitest';

const actionMocks = vi.hoisted(() => ({
  getTournamentDetail: vi.fn(),
  listDivisionTargets: vi.fn(),
  revalidatePath: vi.fn(),
  requireUser: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: actionMocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: actionMocks.requireUser }));
vi.mock('@/lib/stages/draw.server', () => ({ cryptoRng: vi.fn() }));
vi.mock('@/lib/divisions/repository', () => ({ readEventSchedule: vi.fn() }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: actionMocks.getTournamentDetail,
  listDivisionTargets: actionMocks.listDivisionTargets,
  listTeams: vi.fn(),
  listTeamsForDivision: vi.fn(),
}));

import { removeStage } from '@/app/(app)/t/[id]/stages/actions';
import { createClient } from '@/lib/supabase/server';
import { defaultStageConfig } from './config';
import { deleteStage, moveStage } from './repository';
import type { StageRecord } from './types';

const TOURNAMENT_ID = '10000000-0000-4000-8000-000000000001';
const DIVISION_ID = '20000000-0000-4000-8000-000000000001';
const OTHER_DIVISION_ID = '20000000-0000-4000-8000-000000000002';
const OWNER_ID = '30000000-0000-4000-8000-000000000001';
const TARGET_ID = '40000000-0000-4000-8000-000000000001';
const DELETE_ERROR = '分組雙敗淘汰不能是最後一個階段，請在後面加上決賽階段。';

function stage(
  id: string,
  divisionId: string,
  stageOrder: number,
  format: StageRecord['format'],
): StageRecord {
  return {
    id,
    divisionId,
    stageOrder,
    name: `階段 ${stageOrder}`,
    format,
    config: defaultStageConfig(format),
    status: 'active',
  };
}

function asDatabaseRow(record: StageRecord) {
  return {
    id: record.id,
    division_id: record.divisionId,
    stage_order: record.stageOrder,
    name: record.name,
    format: record.format,
    config: record.config,
    status: record.status,
  };
}

function fluentResult(response: unknown) {
  const query: Record<string, unknown> = {};
  const keepChaining = vi.fn(() => query);
  query.eq = keepChaining;
  query.order = keepChaining;
  query.range = keepChaining;
  query.select = keepChaining;
  query.maybeSingle = vi.fn().mockResolvedValue(response);
  query.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(response).then(resolve, reject);
  return query;
}

function fakeSupabase(rows: readonly StageRecord[] = []) {
  const ownerResult = { data: { id: TOURNAMENT_ID, schedule_revision: 7 }, error: null };
  const listResult = { data: rows.map(asDatabaseRow), error: null };
  const writeResult = { data: { id: TARGET_ID }, error: null };
  const ownerQuery = fluentResult(ownerResult);
  const listQuery = fluentResult(listResult);
  const deleteQuery = fluentResult(writeResult);
  const updateQuery = fluentResult(writeResult);
  const deleteStageRows = vi.fn(() => deleteQuery);
  const updateStageRows = vi.fn(() => updateQuery);
  const emptyQuery = fluentResult({ data: [], error: null });
  const from = vi.fn((table: string) => table === 'tournaments'
    ? { select: vi.fn(() => ownerQuery) }
    : table === 'stage_draws' || table === 'matches'
    ? { select: vi.fn(() => emptyQuery) }
    : {
      select: vi.fn(() => listQuery),
      delete: deleteStageRows,
      update: updateStageRows,
    });

  const rpc = vi.fn().mockResolvedValue({ data: { ok: true, revision: 8 }, error: null });
  return { client: { from, rpc }, deleteStageRows, updateStageRows, rpc };
}

function removeForm(stageId = TARGET_ID): FormData {
  const form = new FormData();
  form.set('tournamentId', TOURNAMENT_ID);
  form.set('divisionId', DIVISION_ID);
  form.set('stageId', stageId);
  return form;
}

beforeEach(() => {
  vi.clearAllMocks();
  actionMocks.requireUser.mockResolvedValue({ id: OWNER_ID });
  actionMocks.getTournamentDetail.mockResolvedValue({
    id: TOURNAMENT_ID,
    name: '測試賽事',
    venue: null,
    publicSlug: 'delete-stage-test',
    isPublic: false,
    publishedAt: null,
    createdAt: '2026-09-01T00:00:00.000Z',
    teamCount: 4,
    stageCount: 3,
  });
  actionMocks.listDivisionTargets.mockResolvedValue([
    { id: DIVISION_ID, name: '公開組', divisionOrder: 1, stageCount: 3 },
  ]);
});

describe('deleteStage', () => {
  it('allows deleting the last group double elimination stage when a preceding stage remains', async () => {
    const target = stage(TARGET_ID, DIVISION_ID, 3, 'group_double_elim');
    const db = fakeSupabase();
    vi.mocked(createClient).mockResolvedValue(db.client as never);

    await expect(deleteStage(
      { tournamentId: TOURNAMENT_ID, divisionId: DIVISION_ID, stageId: TARGET_ID },
      OWNER_ID,
      [
        target,
        stage('other-division-gde', OTHER_DIVISION_ID, 99, 'group_double_elim'),
        stage('preceding', DIVISION_ID, 1, 'round_robin'),
      ],
      { expectedRevision: 7 },
    )).resolves.toEqual({ ok: true });

    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('delete_stage_v1', {
      p_tournament_id: TOURNAMENT_ID, p_division_id: DIVISION_ID, p_stage_id: TARGET_ID,
      p_expected_revision: 7, p_clear_draw_stage_ids: [],
    });
    expect(db.deleteStageRows).not.toHaveBeenCalled();
  });

  it('allows deleting a group double elimination stage with a later stage, using sorted same-division order', async () => {
    const target = stage(TARGET_ID, DIVISION_ID, 2, 'group_double_elim');
    const db = fakeSupabase();
    vi.mocked(createClient).mockResolvedValue(db.client as never);

    await expect(deleteStage(
      { tournamentId: TOURNAMENT_ID, divisionId: DIVISION_ID, stageId: TARGET_ID },
      OWNER_ID,
      [
        stage('other-division-gde', OTHER_DIVISION_ID, 99, 'group_double_elim'),
        stage('later-final', DIVISION_ID, 3, 'single_elim'),
        target,
        stage('preceding', DIVISION_ID, 1, 'round_robin'),
      ],
      { expectedRevision: 7 },
    )).resolves.toEqual({ ok: true });

    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('delete_stage_v1', {
      p_tournament_id: TOURNAMENT_ID, p_division_id: DIVISION_ID, p_stage_id: TARGET_ID,
      p_expected_revision: 7, p_clear_draw_stage_ids: [],
    });
    expect(db.deleteStageRows).not.toHaveBeenCalled();
  });

  it('rejects deleting an earlier stage when the existing group double elimination stage would become last', async () => {
    const db = fakeSupabase();
    vi.mocked(createClient).mockResolvedValue(db.client as never);

    await expect(deleteStage(
      { tournamentId: TOURNAMENT_ID, divisionId: DIVISION_ID, stageId: TARGET_ID },
      OWNER_ID,
      [
        stage('last-gde', DIVISION_ID, 3, 'group_double_elim'),
        stage('middle', DIVISION_ID, 2, 'round_robin'),
        stage(TARGET_ID, DIVISION_ID, 1, 'round_robin'),
        stage('other-division-final', OTHER_DIVISION_ID, 99, 'single_elim'),
      ],
      { expectedRevision: 7 },
    )).resolves.toEqual({ ok: false, error: DELETE_ERROR });

    expect(db.deleteStageRows).not.toHaveBeenCalled();
  });

  it('does not block deletion when the resulting last stage uses another format', async () => {
    const db = fakeSupabase();
    vi.mocked(createClient).mockResolvedValue(db.client as never);

    await expect(deleteStage(
      { tournamentId: TOURNAMENT_ID, divisionId: DIVISION_ID, stageId: TARGET_ID },
      OWNER_ID,
      [
        stage('last-double-elim', DIVISION_ID, 2, 'double_elim'),
        stage(TARGET_ID, DIVISION_ID, 1, 'swiss'),
      ],
      { expectedRevision: 7 },
    )).resolves.toEqual({ ok: true });

    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('delete_stage_v1', {
      p_tournament_id: TOURNAMENT_ID, p_division_id: DIVISION_ID, p_stage_id: TARGET_ID,
      p_expected_revision: 7, p_clear_draw_stage_ids: [],
    });
    expect(db.deleteStageRows).not.toHaveBeenCalled();
  });

  it('returns the repository error unchanged from the removeStage action', async () => {
    const existing = [
      stage(TARGET_ID, DIVISION_ID, 1, 'round_robin'),
      stage('middle', DIVISION_ID, 2, 'round_robin'),
      stage('last-gde', DIVISION_ID, 3, 'group_double_elim'),
    ];
    const db = fakeSupabase(existing);
    vi.mocked(createClient).mockResolvedValue(db.client as never);

    await expect(removeStage({ error: null, savedAt: null }, removeForm())).resolves.toEqual({
      error: DELETE_ERROR,
      savedAt: null,
    });

    expect(db.deleteStageRows).not.toHaveBeenCalled();
    expect(actionMocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe('clearing a first-stage draw ahead of a stage-order change', () => {
  const FIRST = '40000000-0000-4000-8000-000000000009';
  const clearOptions = { expectedRevision: 7, clearDraw: { stageId: FIRST, expectedRevision: 7 } };
  const existing = () => [stage(FIRST, DIVISION_ID, 1, 'round_robin'), stage(TARGET_ID, DIVISION_ID, 2, 'single_elim')];
  const clearedResponse = {
    data: { ok: true, revision: 8 },
    error: null,
  };

  it('clears and deletes with one atomic RPC and the revision the action chose', async () => {
    const db = fakeSupabase();
    db.rpc.mockResolvedValue(clearedResponse);
    vi.mocked(createClient).mockResolvedValue(db.client as never);

    await expect(deleteStage(
      { tournamentId: TOURNAMENT_ID, divisionId: DIVISION_ID, stageId: FIRST },
      OWNER_ID, existing(), clearOptions,
    )).resolves.toEqual({ ok: true });

    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('delete_stage_v1', {
      p_tournament_id: TOURNAMENT_ID, p_division_id: DIVISION_ID, p_stage_id: FIRST, p_expected_revision: 7, p_clear_draw_stage_ids: [FIRST],
    });
    expect(db.deleteStageRows).not.toHaveBeenCalled();
    expect(db.updateStageRows).not.toHaveBeenCalled();
  });

  it('clears and swaps through one move RPC without direct writes', async () => {
    const db = fakeSupabase();
    vi.mocked(createClient).mockResolvedValue(db.client as never);
    expect(await moveStage(
      { tournamentId: TOURNAMENT_ID, divisionId: DIVISION_ID, stageId: FIRST },
      OWNER_ID, 'down', existing(), clearOptions,
    )).toEqual({ ok: true });
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('move_stage_v1', {
      p_tournament_id: TOURNAMENT_ID, p_division_id: DIVISION_ID, p_stage_id: FIRST,
      p_direction: 'down', p_expected_revision: 7, p_clear_draw_stage_ids: [FIRST],
    });
    expect(db.deleteStageRows).not.toHaveBeenCalled();
    expect(db.updateStageRows).not.toHaveBeenCalled();
  });

  it('does not delete or move when the clear fails, and does not clear for a refused operation', async () => {
    const db = fakeSupabase();
    db.rpc.mockResolvedValue({ data: { version: 1, ok: false, code: 'existing_matches' }, error: null });
    vi.mocked(createClient).mockResolvedValue(db.client as never);

    await expect(deleteStage(
      { tournamentId: TOURNAMENT_ID, divisionId: DIVISION_ID, stageId: FIRST },
      OWNER_ID, existing(), clearOptions,
    )).resolves.toMatchObject({ ok: false });
    await expect(moveStage(
      { tournamentId: TOURNAMENT_ID, divisionId: DIVISION_ID, stageId: FIRST },
      OWNER_ID, 'down', existing(), clearOptions,
    )).resolves.toMatchObject({ ok: false });
    expect(db.deleteStageRows).not.toHaveBeenCalled();
    expect(db.updateStageRows).not.toHaveBeenCalled();

    db.rpc.mockClear();
    await expect(moveStage(
      { tournamentId: TOURNAMENT_ID, divisionId: DIVISION_ID, stageId: FIRST },
      OWNER_ID, 'up', existing(), clearOptions,
    )).resolves.toMatchObject({ ok: false });
    expect(db.rpc).not.toHaveBeenCalled();
  });
});
