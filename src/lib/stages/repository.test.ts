import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import type { DrawSnapshot } from '@/lib/engine';
import type { AdvancementDrawSnapshot } from './advance';
import type { GeneratedStage } from './generate';
import { createClient } from '@/lib/supabase/server';
import { TOURNAMENT_PUBLISHED_ERROR } from '@/lib/tournaments/publication-errors';
import { defaultStageConfig } from './config';
import { EVENT_STARTED_MESSAGE } from './stage-structure-messages';
import type { StagePlanDraft } from './stage-plan';
import {
  buildStageStructureChangePayload,
  buildAtomicScoreCorrectionPayload,
  buildAtomicSchedulePayload,
  buildDivisionSchedulePayload,
  buildStagePlanWritePayload,
  persistDivisionSchedulesAtomically,
  readDivisionSchedulesResponse,
  changeStageStructureAtomically,
  adjustMatchAtomically,
  applyAdvancementAtomically,
  redrawAdvancementAtomically,
  readAdvancementDrawSnapshot,
  readStageTiebreakEditable,
  readRedrawAdvancementResponse,
  readAtomicScoreCorrectionResponse,
  readAtomicScheduleResponse,
  readDrawSnapshot,
  readAtomicStageStructureChangeResponse,
  readRedrawStageResponse,
  readStageStructurePreviewResponse,
  readStagePlanWriteResponse,
  readSaveStageDrawResponse,
  readClearStageDrawResponse,
  saveStageDrawAtomically,
  clearStageDrawAtomically,
  stageDrawFailureMessage,
  type SaveStageDrawFailureCode,
  previewStageStructureChange,
  replaceDivisionStagePlanAtomically,
  stageUpdateError,
  updateStage,
  setMatchStartAtomically,
  setMatchStartAtomicallyV2,
  correctMatchScoreAtomicallyV2,
  readAtomicMatchStartResponse,
  listMatches,
  listMatchesForDivision,
  listScoredMatches,
  type AtomicMatchStartExpected,
  type AtomicMatchStartAction,
} from './repository';

const ADVANCEMENT_TEAM_IDS = [
  '40000000-0000-4000-8000-000000000001',
  '40000000-0000-4000-8000-000000000002',
];
const ADVANCEMENT_STAGE_ID = '30000000-0000-4000-8000-000000000001';
const ADVANCEMENT_TOURNAMENT_ID = '10000000-0000-4000-8000-000000000001';
const ADVANCEMENT_OWNER_ID = '00000000-0000-4000-8000-000000000001';

describe('readStageTiebreakEditable', () => {
  const tournamentId = ADVANCEMENT_TOURNAMENT_ID;
  const divisionId = '20000000-0000-4000-8000-000000000001';

  it('maps editable and locked rows by stage id', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [
        { stage_id: 'editable-stage', editable: true },
        { stage_id: 'locked-stage', editable: false },
      ],
      error: null,
    });
    vi.mocked(createClient).mockResolvedValueOnce({ rpc } as never);

    await expect(readStageTiebreakEditable(tournamentId, divisionId))
      .resolves.toEqual(new Map([['editable-stage', true], ['locked-stage', false]]));
    expect(rpc).toHaveBeenCalledExactlyOnceWith('get_stage_tiebreak_editable_v1', {
      p_tournament_id: tournamentId,
      p_division_id: divisionId,
    });
  });

  it('returns null for an RPC error', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: '42501' } });
    vi.mocked(createClient).mockResolvedValueOnce({ rpc } as never);

    await expect(readStageTiebreakEditable(tournamentId, divisionId)).resolves.toBeNull();
  });

  it('returns null when creating the client or calling the RPC throws', async () => {
    vi.mocked(createClient).mockRejectedValueOnce(new Error('client unavailable'));
    await expect(readStageTiebreakEditable(tournamentId, divisionId)).resolves.toBeNull();

    const rpc = vi.fn().mockRejectedValue(new Error('RPC unavailable'));
    vi.mocked(createClient).mockResolvedValueOnce({ rpc } as never);
    await expect(readStageTiebreakEditable(tournamentId, divisionId)).resolves.toBeNull();
  });
});

function advancementSnapshot(): AdvancementDrawSnapshot {
  return {
    version: 1, kind: 'advancement', method: 'draw-v1', pairingRule: 'draw-v1',
    byeRule: null, sourceGroupCount: 2, inputTeamIds: ADVANCEMENT_TEAM_IDS,
    qualified: ADVANCEMENT_TEAM_IDS.map((teamId, index) =>
      ({ teamId, group: index + 1, rank: 1 })),
    fillers: [],
    seeds: ADVANCEMENT_TEAM_IDS.map((teamId, index) =>
      ({ seed: index + 1, teamId, group: index + 1, rank: 1, source: 'qualified' })),
    byeTeamIds: [],
    firstRound: [{ matchKey: 'se:r1:m1', teamAId: ADVANCEMENT_TEAM_IDS[0],
      teamBId: ADVANCEMENT_TEAM_IDS[1] }],
  };
}

describe('advancement snapshot and RPC adapters', () => {
  it('accepts the closed advancement snapshot and rejects extra keys', () => {
    const snapshot = advancementSnapshot();
    expect(readAdvancementDrawSnapshot(snapshot)).toEqual(snapshot);
    expect(readAdvancementDrawSnapshot({ ...snapshot, extra: true })).toBeNull();
  });

  it('sends the sixth apply parameter as null for fixed pairing', async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: { id: ADVANCEMENT_TOURNAMENT_ID }, error: null });
    const ownerFilter = vi.fn().mockReturnValue({ maybeSingle });
    const tournamentFilter = vi.fn().mockReturnValue({ eq: ownerFilter });
    const from = vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ eq: tournamentFilter }) });
    const rpc = vi.fn().mockResolvedValue({ data: { version: 1, ok: true, revision: 8 }, error: null });
    vi.mocked(createClient).mockResolvedValue({ from, rpc } as never);
    const scope = { tournamentId: ADVANCEMENT_TOURNAMENT_ID,
      divisionId: '20000000-0000-4000-8000-000000000001', stageId: ADVANCEMENT_STAGE_ID };
    const entries = [{ team_id: ADVANCEMENT_TEAM_IDS[0], group_no: 1, seed_in_stage: 1 }];
    const fills = [{ match_id: '50000000-0000-4000-8000-000000000001',
      team_a_id: ADVANCEMENT_TEAM_IDS[0], team_b_id: ADVANCEMENT_TEAM_IDS[1] }];
    await expect(applyAdvancementAtomically(scope, ADVANCEMENT_OWNER_ID, 7,
      entries, fills, null)).resolves.toEqual({ ok: true, revision: 8 });
    expect(rpc).toHaveBeenCalledWith('apply_advancement_v1', {
      p_tournament_id: scope.tournamentId, p_target_stage_id: scope.stageId,
      p_expected_revision: 7, p_entries: entries, p_fills: fills,
      p_advancement_snapshot: null,
    });

    const snapshot = advancementSnapshot();
    rpc.mockResolvedValueOnce({ data: { version: 1, ok: true, revision: 8 }, error: null });
    await applyAdvancementAtomically(scope, ADVANCEMENT_OWNER_ID, 7, entries, fills, snapshot);
    expect(rpc).toHaveBeenLastCalledWith('apply_advancement_v1', expect.objectContaining({
      p_advancement_snapshot: snapshot,
    }));
  });

  it('sends only the redraw contract and validates the returned snapshot', async () => {
    const snapshot = advancementSnapshot();
    const response = { version: 1, ok: true, code: 'redrawn', revision: 8,
      stage_id: ADVANCEMENT_STAGE_ID, draw_version: 2, snapshot };
    expect(readRedrawAdvancementResponse(response, 7, ADVANCEMENT_STAGE_ID, snapshot))
      .toMatchObject({ ok: true, revision: 8, version: 2 });
    expect(readRedrawAdvancementResponse({ ...response, snapshot: { ...snapshot, fillers: [{}] } },
      7, ADVANCEMENT_STAGE_ID, snapshot)).toEqual({ ok: false, code: 'unknown' });
    expect(readRedrawAdvancementResponse({ version: 1, ok: false, code: 'affected_results' },
      7, ADVANCEMENT_STAGE_ID, snapshot)).toEqual({ ok: false, code: 'affected_results' });

    const maybeSingle = vi.fn().mockResolvedValue({ data: { id: ADVANCEMENT_TOURNAMENT_ID }, error: null });
    const ownerFilter = vi.fn().mockReturnValue({ maybeSingle });
    const tournamentFilter = vi.fn().mockReturnValue({ eq: ownerFilter });
    const from = vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ eq: tournamentFilter }) });
    const rpc = vi.fn().mockResolvedValue({ data: response, error: null });
    vi.mocked(createClient).mockResolvedValue({ from, rpc } as never);
    const scope = { tournamentId: ADVANCEMENT_TOURNAMENT_ID,
      divisionId: '20000000-0000-4000-8000-000000000001', stageId: ADVANCEMENT_STAGE_ID };
    const entries = [{ team_id: ADVANCEMENT_TEAM_IDS[0], group_no: 1, seed_in_stage: 1 }];
    const fills = [{ match_id: '50000000-0000-4000-8000-000000000001',
      team_a_id: ADVANCEMENT_TEAM_IDS[0], team_b_id: ADVANCEMENT_TEAM_IDS[1] }];
    await expect(redrawAdvancementAtomically(scope, ADVANCEMENT_OWNER_ID, 7,
      '重抽原因', entries, fills, snapshot)).resolves.toMatchObject({ ok: true, revision: 8 });
    expect(rpc).toHaveBeenCalledWith('redraw_advancement_v1', {
      p_tournament_id: scope.tournamentId, p_target_stage_id: scope.stageId,
      p_expected_revision: 7, p_reason: '重抽原因', p_entries: entries, p_fills: fills,
      p_advancement_snapshot: snapshot,
    });
  });
});

function generatedStage(): GeneratedStage {
  return {
    stage: { id: 'stage-1' } as GeneratedStage['stage'],
    entrants: [],
    bracket: {} as GeneratedStage['bracket'],
    pendingRounds: 0,
    rows: [
      {
        id: 'must-not-leave-builder',
        tournament_id: 'tournament-1',
        division_id: 'division-1',
        stage_id: 'stage-1',
        match_key: 'rr:g1:r1:m1',
        round_no: 1,
        group_no: 1,
        team_a_id: null,
        team_b_id: 'team-b',
        score_a: 13,
        score_b: 2,
        end_scores: [[1, 0]],
        match_no: 8,
        court_no: 2,
        scheduled_at: '2026-08-15T01:00:00.000Z',
        exact_time: true,
        status: 'done',
        conditional: false,
      },
    ],
    entryRows: [
      {
        id: 'entry-id-must-not-leave-builder',
        tournament_id: 'tournament-1',
        division_id: 'division-1',
        stage_id: 'stage-1',
        team_id: 'team-a',
        group_no: 1,
        seed_in_stage: 2,
      },
    ],
  };
}

describe('buildAtomicSchedulePayload', () => {
  it('emits only the RPC allowlist and represents generated null participants explicitly', () => {
    const payload = buildAtomicSchedulePayload([generatedStage()]);

    expect(payload).toEqual({
      version: 1,
      stages: [
        {
          stage_id: 'stage-1',
          replace_entries: true,
          matches: [
            {
              match_key: 'rr:g1:r1:m1',
              round_no: 1,
              group_no: 1,
              team_a_id: null,
              team_b_id: 'team-b',
              court_no: 2,
              scheduled_at: '2026-08-15T01:00:00.000Z',
              exact_time: true,
              conditional: false,
              match_no: 8,
            },
          ],
          entries: [{ team_id: 'team-a', group_no: 1, seed_in_stage: 2 }],
        },
      ],
    });

    expect(Object.keys(payload.stages[0].matches[0]).sort()).toEqual(
      [
        'match_key',
        'round_no',
        'group_no',
        'team_a_id',
        'team_b_id',
        'court_no',
        'scheduled_at',
        'exact_time',
        'conditional',
        'match_no',
      ].sort(),
    );
    expect(Object.keys(payload.stages[0].matches[0])).toEqual([
      'match_key',
      'round_no',
      'group_no',
      'team_a_id',
      'team_b_id',
      'court_no',
      'scheduled_at',
      'exact_time',
      'conditional',
      'match_no',
    ]);
  });

  it('does not replace committed entries for a placeholder stage', () => {
    const stage = generatedStage();
    stage.entryRows = [];

    expect(buildAtomicSchedulePayload([stage]).stages[0]).toMatchObject({
      replace_entries: false,
      entries: [],
    });
  });

  it('passes placement match keys through the atomic payload unchanged', () => {
    const stage = generatedStage();
    stage.rows[0].match_key = 'pl:p3-4';
    stage.rows[0].group_no = null;

    expect(buildAtomicSchedulePayload([stage]).stages[0].matches[0]).toMatchObject({
      match_key: 'pl:p3-4',
      group_no: null,
    });
  });

  it('includes only the closed draw snapshot on a drawn stage', () => {
    const stage = generatedStage();
    stage.drawSnapshot = {
      version: 1,
      kind: 'bracket',
      inputTeamIds: [
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000002',
      ],
      order: [
        '00000000-0000-4000-8000-000000000002',
        '00000000-0000-4000-8000-000000000001',
      ],
    };

    expect(buildAtomicSchedulePayload([stage]).stages[0].draw_snapshot).toEqual(stage.drawSnapshot);
  });
});

describe('readDrawSnapshot', () => {
  const team1 = '00000000-0000-4000-8000-000000000001';
  const team2 = '00000000-0000-4000-8000-000000000002';
  const team3 = '00000000-0000-4000-8000-000000000003';
  const team4 = '00000000-0000-4000-8000-000000000004';

  it('accepts exact groups and bracket snapshots', () => {
    expect(readDrawSnapshot({
      version: 1,
      kind: 'groups',
      method: 'random',
      sameUnit: 'separate',
      groupCount: 2,
      inputTeamIds: [team1, team2, team3, team4],
      groups: [[team2, team3], [team1, team4]],
    })).toEqual({
      version: 1,
      kind: 'groups',
      method: 'random',
      sameUnit: 'separate',
      groupCount: 2,
      inputTeamIds: [team1, team2, team3, team4],
      groups: [[team2, team3], [team1, team4]],
    });

    expect(readDrawSnapshot({
      version: 1,
      kind: 'bracket',
      inputTeamIds: [team1, team2],
      order: [team2, team1],
    })).toEqual({
      version: 1,
      kind: 'bracket',
      inputTeamIds: [team1, team2],
      order: [team2, team1],
    });

    expect(readDrawSnapshot({
      version: 1,
      kind: 'group_double_elim',
      method: 'seed',
      sameUnit: 'separate',
      groupCount: 2,
      inputTeamIds: [team1, team2, team3, team4],
      groups: [[team2, team3], [team1, team4]],
      bracketOrders: [[team3, team2], [team4, team1]],
    })).toEqual({
      version: 1,
      kind: 'group_double_elim',
      method: 'seed',
      sameUnit: 'separate',
      groupCount: 2,
      inputTeamIds: [team1, team2, team3, team4],
      groups: [[team2, team3], [team1, team4]],
      bracketOrders: [[team3, team2], [team4, team1]],
    });
  });

  it('accepts only adjusted:true on all known-team snapshot kinds', () => {
    const snapshots = [
      {
        version: 1,
        kind: 'groups',
        method: 'random',
        sameUnit: 'allow',
        groupCount: 2,
        inputTeamIds: [team1, team2, team3, team4],
        groups: [[team1, team2], [team3, team4]],
      },
      {
        version: 1,
        kind: 'bracket',
        inputTeamIds: [team1, team2],
        order: [team2, team1],
      },
      {
        version: 1,
        kind: 'group_double_elim',
        method: 'seed',
        sameUnit: 'separate',
        groupCount: 2,
        inputTeamIds: [team1, team2, team3, team4],
        groups: [[team1, team2], [team3, team4]],
        bracketOrders: [[team2, team1], [team4, team3]],
      },
    ];

    for (const snapshot of snapshots) {
      expect(readDrawSnapshot({ ...snapshot, adjusted: true })).toEqual({ ...snapshot, adjusted: true });
      for (const adjusted of [false, null, 'true', 1]) {
        expect(readDrawSnapshot({ ...snapshot, adjusted })).toBeNull();
      }
    }
  });

  it('rejects extra keys, unsorted inputs, duplicate members, invalid groups, and advancement placeholders', () => {
    const valid = {
      version: 1,
      kind: 'groups',
      method: 'seed',
      sameUnit: 'allow',
      groupCount: 2,
      inputTeamIds: [team1, team2, team3, team4],
      groups: [[team1, team2], [team3, team4]],
    };
    const malformed: unknown[] = [
      { ...valid, extra: true },
      { ...valid, inputTeamIds: [team2, team1, team3, team4] },
      { ...valid, groups: [[team1, team2], [team2, team4]] },
      { ...valid, groups: [[team1, team2], [team3]] },
      { ...valid, inputTeamIds: ['adv:1', team2, team3, team4] },
      {
        version: 1,
        kind: 'group_double_elim',
        method: 'random',
        sameUnit: 'allow',
        groupCount: 2,
        inputTeamIds: [team1, team2, team3, team4],
        groups: [[team1, team2], [team3, team4]],
        bracketOrders: [[team1, team1], [team3, team4]],
      },
      {
        version: 1,
        kind: 'group_double_elim',
        method: 'random',
        sameUnit: 'allow',
        groupCount: 2,
        inputTeamIds: [team1, team2, team3, team4],
        groups: [[team1, team2], [team3, team4]],
        bracketOrders: [[team1, team3], [team3, team4]],
      },
      {
        version: 1,
        kind: 'group_double_elim',
        method: 'random',
        sameUnit: 'allow',
        groupCount: 2,
        inputTeamIds: [team1, team2, team3, team4],
        groups: [[team1, team2], [team3, team4]],
        bracketOrders: [[team1, team2]],
      },
    ];

    for (const snapshot of malformed) expect(readDrawSnapshot(snapshot)).toBeNull();
  });
});

describe('readAtomicScheduleResponse', () => {
  it('accepts the exact success shape', () => {
    expect(
      readAtomicScheduleResponse({
        ok: true,
        revision: 4,
        match_count: 12,
        entry_count: 8,
        draws: [],
      }),
    ).toEqual({ ok: true, revision: 4, matchCount: 12, entryCount: 8, draws: [] });
  });

  it('maps stable conflict codes and fails closed on malformed success', () => {
    expect(readAtomicScheduleResponse({ ok: false, code: 'stale_revision' })).toEqual({
      ok: false,
      error: '賽程剛剛被其他分頁更新，請重新整理後再產生一次。',
    });
    expect(readAtomicScheduleResponse({ ok: false, code: 'playing_matches' })).toEqual({
      ok: false,
      error: '目前有比賽正在進行，不能重新產生賽程。',
    });
    expect(readAtomicScheduleResponse({ ok: true, revision: 4 })).toEqual({
      ok: false,
      error: '儲存失敗，請稍後再試一次。',
    });
  });

  it('requires returned draw rows to exactly match the submitted stage snapshots', () => {
    const stageId = '50000000-0000-4000-8000-000000000001';
    const team1 = '00000000-0000-4000-8000-000000000001';
    const team2 = '00000000-0000-4000-8000-000000000002';
    const snapshot = { version: 1 as const, kind: 'bracket' as const,
      inputTeamIds: [team1, team2], order: [team2, team1] };
    const response = {
      ok: true,
      revision: 8,
      match_count: 2,
      entry_count: 2,
      draws: [{ stage_id: stageId, version: 1, snapshot }],
    };

    expect(readAtomicScheduleResponse(response, [{ stageId, snapshot }])).toMatchObject({
      ok: true,
      draws: [{ stageId, version: 1, snapshot }],
    });
    expect(readAtomicScheduleResponse({ ...response, extra: true }, [{ stageId, snapshot }])).toMatchObject({
      ok: false,
    });
    expect(readAtomicScheduleResponse({
      ...response,
      draws: [{ ...response.draws[0], snapshot: { ...snapshot, order: [team1, team2] } }],
    }, [{ stageId, snapshot }])).toMatchObject({ ok: false });

    const adjustedSnapshot = { ...snapshot, adjusted: true as const };
    expect(readAtomicScheduleResponse({
      ...response,
      draws: [{ ...response.draws[0], snapshot: adjustedSnapshot }],
    }, [{ stageId, snapshot: adjustedSnapshot }])).toMatchObject({
      ok: true,
      draws: [{ snapshot: adjustedSnapshot }],
    });
    expect(readAtomicScheduleResponse(response, [{ stageId, snapshot: adjustedSnapshot }]))
      .toMatchObject({ ok: false });
    expect(readAtomicScheduleResponse({
      ...response,
      draws: [{ ...response.draws[0], snapshot: adjustedSnapshot }],
    }, [{ stageId, snapshot }])).toMatchObject({ ok: false });
  });
});

describe('readRedrawStageResponse', () => {
  const stageId = '50000000-0000-4000-8000-000000000001';
  const snapshot: DrawSnapshot = {
    version: 1,
    kind: 'bracket',
    inputTeamIds: [
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
    ],
    order: [
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000001',
    ],
  };

  it('accepts only the exact +1 redraw result and closed error codes', () => {
    expect(readRedrawStageResponse({
      version: 1,
      ok: true,
      code: 'redrawn',
      revision: 8,
      stage_id: stageId,
      draw_version: 2,
      snapshot,
    }, 7, stageId, snapshot)).toEqual({
      ok: true,
      revision: 8,
      stageId,
      version: 2,
      snapshot,
    });
    expect(readRedrawStageResponse({ version: 1, ok: false, code: 'affected_results' },
      7, stageId, snapshot)).toEqual({ ok: false, code: 'affected_results' });
    expect(readRedrawStageResponse({ version: 1, ok: false, code: 'unknown_code' },
      7, stageId, snapshot)).toEqual({ ok: false, code: 'unknown' });
    expect(readRedrawStageResponse({
      version: 1,
      ok: true,
      code: 'redrawn',
      revision: 9,
      stage_id: stageId,
      draw_version: 2,
      snapshot,
    }, 7, stageId, snapshot)).toEqual({ ok: false, code: 'unknown' });
  });

  it('requires the adjusted marker to match the submitted snapshot', () => {
    const adjustedSnapshot = { ...snapshot, adjusted: true as const };
    const response = {
      version: 1,
      ok: true,
      code: 'redrawn',
      revision: 8,
      stage_id: stageId,
      draw_version: 2,
      snapshot: adjustedSnapshot,
    };
    expect(readRedrawStageResponse(response, 7, stageId, adjustedSnapshot)).toMatchObject({
      ok: true,
      snapshot: adjustedSnapshot,
    });
    expect(readRedrawStageResponse({ ...response, snapshot }, 7, stageId, adjustedSnapshot))
      .toEqual({ ok: false, code: 'unknown' });
    expect(readRedrawStageResponse(response, 7, stageId, snapshot))
      .toEqual({ ok: false, code: 'unknown' });
  });
});

describe('stageUpdateError', () => {
  it('maps the published setting lock to the approved guidance', () => {
    expect(stageUpdateError({ code: '55000', message: 'tournament_published' })).toBe(
      '賽事已發布，設定已鎖定。要修改請先到『發布』取消比賽。',
    );
    expect(readAtomicScheduleResponse({ ok: false, code: 'tournament_published' })).toEqual({
      ok: false,
      error: '賽事已發布，設定已鎖定。要修改請先到『發布』取消比賽。',
    });
  });
  it('maps the database graph guard to the actionable lock message', () => {
    expect(stageUpdateError({ code: '55000', message: 'stage_graph_locked' })).toContain(
      '這個階段或下一階段已有賽程',
    );
  });

  it('explains the database pairing guard instead of a generic failure', () => {
    expect(stageUpdateError({ code: '22023', message: 'invalid_pairing_config' })).toBe(
      '晉級配對設定與前後階段不相容，請確認每組晉級數、配對方式與輪空規則。',
    );
  });

  it('maps a malformed per-group advance count (22023) to a clear message', () => {
    const message = stageUpdateError({ code: '22023', message: 'invalid_group_advance_counts' });
    expect(message).toContain('各組晉級數');
    expect(message).not.toBe('儲存失敗，請稍後再試一次。');
    expect(stageUpdateError({ code: '22023', message: 'something else' })).toBe(
      '儲存失敗，請稍後再試一次。',
    );
  });

  it('does not expose unrelated database failures', () => {
    expect(stageUpdateError({ code: '55000', message: 'other failure' })).toBe(
      '儲存失敗，請稍後再試一次。',
    );
  });
});

describe('stage structure change response contracts', () => {
  const firstStageId = '50000000-0000-4000-8000-000000000001';
  const secondStageId = '50000000-0000-4000-8000-000000000002';

  it('accepts a preview only with the exact shape and unique UUID stages', () => {
    const response = {
      version: 1,
      ok: true,
      revision: 7,
      stages: [
        { id: firstStageId, stageOrder: 1 },
        { id: secondStageId, stageOrder: 2 },
      ],
      clearMatchCount: 12,
      blockedMatchKeys: ['rr:g1:r2:m1'],
      blockedCount: 1,
    };

    expect(readStageStructurePreviewResponse(response)).toEqual({
      ok: true,
      revision: 7,
      stages: [
        { id: firstStageId, stageOrder: 1 },
        { id: secondStageId, stageOrder: 2 },
      ],
      clearMatchCount: 12,
      blockedMatchKeys: ['rr:g1:r2:m1'],
      blockedCount: 1,
    });

    expect(
      readStageStructurePreviewResponse({
        ...response,
        stages: [response.stages[0], { id: firstStageId.toUpperCase(), stageOrder: 2 }],
      }),
    ).toEqual({ ok: false, code: 'unknown' });

    for (const malformed of [
      { ...response, extra: true },
      { ...response, stages: [] },
      { ...response, stages: [{ id: 'not-a-uuid', stageOrder: 1 }] },
      { ...response, stages: [{ id: firstStageId, stageOrder: 0 }] },
      { ...response, stages: [response.stages[0], { id: secondStageId, stageOrder: 1 }] },
      { ...response, blockedMatchKeys: Array.from({ length: 9 }, (_value, i) => `key-${i}`) },
      { ...response, blockedMatchKeys: ['one', 'two'], blockedCount: 1 },
      { ...response, clearMatchCount: 0, blockedCount: 1 },
    ]) {
      expect(readStageStructurePreviewResponse(malformed)).toEqual({ ok: false, code: 'unknown' });
    }

    expect(
      readStageStructurePreviewResponse({
        ...response,
        blockedMatchKeys: ['same-match-key', 'same-match-key'],
        blockedCount: 2,
      }),
    ).toMatchObject({ ok: true, blockedCount: 2 });
    expect(readStageStructurePreviewResponse({ version: 1, ok: false, code: 'not_found' })).toEqual({
      ok: false,
      code: 'not_found',
    });
    expect(readStageStructurePreviewResponse({ version: 1, ok: false, code: 'future_code' })).toEqual({
      ok: false,
      code: 'unknown',
    });
    expect(readStageStructurePreviewResponse({
      version: 1, ok: false, code: 'event_started', startedCount: 2,
    })).toEqual({ ok: false, code: 'event_started', startedCount: 2 });
    for (const malformed of [
      { version: 1, ok: false, code: 'event_started' },
      { version: 1, ok: false, code: 'event_started', startedCount: 0 },
      { version: 1, ok: false, code: 'event_started', startedCount: 1.5 },
      { version: 1, ok: false, code: 'event_started', startedCount: 1, extra: true },
    ]) {
      expect(readStageStructurePreviewResponse(malformed)).toEqual({ ok: false, code: 'unknown' });
    }
  });

  it('accepts only the exact atomic success and blocked shapes and allowlisted errors', () => {
    expect(
      readAtomicStageStructureChangeResponse(
        {
          version: 1,
          ok: true,
          revision: 8,
          clearedMatchCount: 12,
          stages: [{ id: firstStageId, stageOrder: 1 }],
        },
        7,
      ),
    ).toEqual({
      ok: true,
      revision: 8,
      clearedMatchCount: 12,
      stages: [{ id: firstStageId, stageOrder: 1 }],
    });

    expect(
      readAtomicStageStructureChangeResponse(
        {
          version: 1,
          ok: false,
          code: 'blocked',
          blockedMatchKeys: ['rr:g1:r2:m1'],
          blockedCount: 1,
        },
        7,
      ),
    ).toEqual({
      ok: false,
      code: 'blocked',
      blockedMatchKeys: ['rr:g1:r2:m1'],
      blockedCount: 1,
    });
    expect(
      readAtomicStageStructureChangeResponse(
        {
          version: 1,
          ok: false,
          code: 'blocked',
          blockedMatchKeys: ['same-match-key', 'same-match-key'],
          blockedCount: 2,
        },
        7,
      ),
    ).toMatchObject({ ok: false, code: 'blocked', blockedCount: 2 });

    expect(
      readAtomicStageStructureChangeResponse(
        { version: 1, ok: false, code: 'stale_revision' },
        7,
      ),
    ).toEqual({ ok: false, code: 'stale_revision' });
    expect(
      readAtomicStageStructureChangeResponse({ version: 1, ok: false, code: 'not_found' }, 7),
    ).toEqual({ ok: false, code: 'not_found' });
    expect(readAtomicStageStructureChangeResponse(
      { version: 1, ok: false, code: 'event_started', startedCount: 3 },
      7,
    )).toEqual({ ok: false, code: 'event_started', startedCount: 3 });
    expect(
      readAtomicStageStructureChangeResponse(
        { version: 1, ok: false, code: 'future_code' },
        7,
      ),
    ).toEqual({ ok: false, code: 'unknown' });

    for (const malformed of [
      {
        version: 1,
        ok: true,
        revision: 9,
        clearedMatchCount: 12,
        stages: [{ id: firstStageId, stageOrder: 1 }],
      },
      {
        version: 1,
        ok: true,
        revision: 8,
        clearedMatchCount: 12,
        stages: [{ id: firstStageId, stageOrder: 1 }, { id: firstStageId, stageOrder: 2 }],
      },
      {
        version: 1,
        ok: false,
        code: 'blocked',
        blockedMatchKeys: Array.from({ length: 9 }, (_value, i) => `key-${i}`),
        blockedCount: 9,
      },
      { version: 1, ok: false, code: 'blocked', blockedMatchKeys: [], blockedCount: 0 },
      { version: 1, ok: false, code: 'stale_revision', unexpected: true },
      { version: 1, ok: false, code: 'event_started' },
      { version: 1, ok: false, code: 'event_started', startedCount: 0 },
      { version: 1, ok: false, code: 'event_started', startedCount: 2, unexpected: true },
    ]) {
      expect(readAtomicStageStructureChangeResponse(malformed, 7)).toEqual({
        ok: false,
        code: 'unknown',
      });
    }
  });

  it('sends only the structure fields to each RPC', async () => {
    const previewResponse = {
      version: 1,
      ok: true,
      revision: 7,
      stages: [{ id: firstStageId, stageOrder: 1 }],
      clearMatchCount: 0,
      blockedMatchKeys: [],
      blockedCount: 0,
    };
    const previewRpc = vi.fn().mockResolvedValue({ data: previewResponse, error: null });
    vi.mocked(createClient).mockResolvedValue({ rpc: previewRpc } as never);

    await expect(
      previewStageStructureChange(
        '10000000-0000-4000-8000-000000000001',
        '20000000-0000-4000-8000-000000000001',
        firstStageId,
      ),
    ).resolves.toMatchObject({ ok: true, revision: 7 });
    expect(previewRpc).toHaveBeenCalledWith('preview_stage_structure_change', {
      p_tournament_id: '10000000-0000-4000-8000-000000000001',
      p_division_id: '20000000-0000-4000-8000-000000000001',
      p_stage_id: firstStageId,
    });

    const change = {
      name: 'ignored name',
      format: 'round_robin' as const,
      config: defaultStageConfig('round_robin'),
    };
    expect(buildStageStructureChangePayload(change)).toEqual({
      format: 'round_robin',
      config: change.config,
    });
    expect(Object.keys(buildStageStructureChangePayload(change))).toEqual(['format', 'config']);

    const writeResponse = {
      version: 1,
      ok: true,
      revision: 8,
      clearedMatchCount: 0,
      stages: [{ id: firstStageId, stageOrder: 1 }],
    };
    const writeRpc = vi.fn().mockResolvedValue({ data: writeResponse, error: null });
    vi.mocked(createClient).mockResolvedValue({ rpc: writeRpc } as never);

    await expect(
      changeStageStructureAtomically(
        '10000000-0000-4000-8000-000000000001',
        '20000000-0000-4000-8000-000000000001',
        firstStageId,
        7,
        change,
      ),
    ).resolves.toMatchObject({ ok: true, revision: 8 });
    expect(writeRpc).toHaveBeenCalledWith('change_stage_structure', {
      p_tournament_id: '10000000-0000-4000-8000-000000000001',
      p_division_id: '20000000-0000-4000-8000-000000000001',
      p_stage_id: firstStageId,
      p_expected_revision: 7,
      p_change: { format: 'round_robin', config: change.config },
    });
  });

  it('fails closed when the structure RPC client or call throws', async () => {
    vi.mocked(createClient).mockRejectedValueOnce(new Error('client unavailable'));
    await expect(
      previewStageStructureChange(
        '10000000-0000-4000-8000-000000000001',
        '20000000-0000-4000-8000-000000000001',
        firstStageId,
      ),
    ).resolves.toEqual({ ok: false, code: 'unknown' });

    const rpc = vi.fn().mockRejectedValue(new Error('RPC unavailable'));
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);
    await expect(
      changeStageStructureAtomically(
        '10000000-0000-4000-8000-000000000001',
        '20000000-0000-4000-8000-000000000001',
        firstStageId,
        7,
        { format: 'round_robin', config: defaultStageConfig('round_robin') },
      ),
    ).resolves.toEqual({ ok: false, code: 'unknown' });
  });
});

describe('atomic Stage Plan contract', () => {
  const plan: StagePlanDraft = {
    divisionId: '20000000-0000-4000-8000-000000000001',
    expectedRevision: 7,
    stages: [
      {
        clientKey: 'client-only-key',
        existingStageId: '50000000-0000-4000-8000-000000000001',
        name: '預賽',
        config: { ...defaultStageConfig('round_robin'), advanceCount: 4 },
      },
      {
        clientKey: 'new-final',
        existingStageId: null,
        name: '決賽',
        config: defaultStageConfig('single_elim'),
      },
    ],
  };

  it('strips client-only keys and emits only the v1 RPC allowlist', () => {
    const payload = buildStagePlanWritePayload(plan);

    expect(payload).toEqual({
      version: 1,
      stages: [
        {
          existing_stage_id: '50000000-0000-4000-8000-000000000001',
          name: '預賽',
          format: 'round_robin',
          // A stage something advances out of drops the final-ranking key (#19).
          config: { ...plan.stages[0].config, finalRankingRule: undefined },
        },
        {
          existing_stage_id: null,
          name: '決賽',
          format: 'single_elim',
          config: plan.stages[1].config,
        },
      ],
    });
    expect(JSON.stringify(payload)).not.toContain('client-only-key');
  });

  it('accepts only an exact +1 success response with the expected count', () => {
    expect(
      readStagePlanWriteResponse(
        { version: 1, ok: true, code: 'applied', revision: 8, stage_count: 2 },
        7,
        2,
      ),
    ).toEqual({ ok: true, revision: 8, stageCount: 2 });

    expect(
      readStagePlanWriteResponse(
        { version: 1, ok: true, code: 'applied', revision: 9, stage_count: 2 },
        7,
        2,
      ),
    ).toEqual({ ok: false, error: '儲存失敗，請稍後再試一次。' });
  });

  it('maps actionable rejection codes and fails closed on unknown output', () => {
    expect(
      readStagePlanWriteResponse(
        { version: 1, ok: false, code: 'stale_revision' },
        7,
        2,
      ),
    ).toEqual({
      ok: false,
      code: 'stale_revision',
      error: '階段規劃剛剛被其他分頁更新。請先比較最新版本，再選擇採用最新版或明確覆寫。',
    });
    expect(
      readStagePlanWriteResponse(
        { version: 1, ok: false, code: 'existing_matches' },
        7,
        2,
      ),
    ).toEqual({
      ok: false,
      error: '這個組別已經產生賽程，不能整批替換階段規劃。請先使用既有的安全賽程流程。',
    });
    expect(
      readStagePlanWriteResponse(
        { version: 1, ok: false, code: 'future_code', extra: true },
        7,
        2,
      ),
    ).toEqual({ ok: false, error: '儲存失敗，請稍後再試一次。' });
  });

  it('sends one RPC attempt and never retries an unknown write result', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);

    await expect(
      replaceDivisionStagePlanAtomically(
        '10000000-0000-4000-8000-000000000001',
        plan,
      ),
    ).resolves.toEqual({ ok: false, error: '儲存失敗，請稍後再試一次。' });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe('atomic score correction contract', () => {
  const expected = {
    id: '70000000-0000-4000-8000-000000000001', tournamentId: '10000000-0000-4000-8000-000000000001',
    divisionId: '20000000-0000-4000-8000-000000000001', stageId: '50000000-0000-4000-8000-000000000001',
    matchKey: 'se:r1:m1', teamAId: '60000000-0000-4000-8000-000000000001', teamBId: '60000000-0000-4000-8000-000000000002',
    scoreA: null, scoreB: null, endScores: null, status: 'pending' as const,
  };

  it('builds only the closed v1 allowlist and preserves null versus ends', () => {
    const payload = buildAtomicScoreCorrectionPayload(expected, { scoreA: 2, scoreB: 1, endScores: [{ a: 2, b: 0 }], status: 'playing' });
    expect(Object.keys(payload)).toEqual(['version','target']);
    expect(Object.keys(payload.target.expected).sort()).toEqual([
      'id','tournament_id','division_id','stage_id','match_key','team_a_id','team_b_id','score_a','score_b','end_scores','status',
    ].sort());
    expect(payload.target.expected.end_scores).toBeNull();
    expect(payload.target.next.end_scores).toEqual([[2,0]]);
  });

  it('accepts only exact responses and the expected +1 revision', () => {
    expect(readAtomicScoreCorrectionResponse({ version:1,ok:true,code:'applied',revision:8,updated_match_count:2 }, 7))
      .toEqual({ ok:true,code:'applied',revision:8,updatedMatchCount:2 });
    expect(readAtomicScoreCorrectionResponse({ version:1,ok:true,code:'applied',revision:9,updated_match_count:2 }, 7))
      .toEqual({ ok:false,code:'unknown' });
    expect(readAtomicScoreCorrectionResponse({ version:1,ok:false,code:'stale_revision' }, 7))
      .toEqual({ ok:false,code:'stale_revision' });
    expect(readAtomicScoreCorrectionResponse({ version:1,ok:false,code:'not_published' }, 7))
      .toEqual({ ok:false,code:'not_published' });
    expect(readAtomicScoreCorrectionResponse({ version:1,ok:false,code:'stale_revision',extra:true }, 7))
      .toEqual({ ok:false,code:'unknown' });
  });

  it('parses bounded blocked refs and rejects malformed/unknown output', () => {
    expect(readAtomicScoreCorrectionResponse({ version:1,ok:false,code:'blocked_dependency',blocked:[
      { stage_id: expected.stageId, match_key:'se:r2:m1' },
    ]}, 7)).toEqual({ ok:false,code:'blocked_dependency',blocked:[{ stageId:expected.stageId,matchKey:'se:r2:m1' }] });
    expect(readAtomicScoreCorrectionResponse({ version:1,ok:false,code:'future_code' }, 7)).toEqual({ ok:false,code:'unknown' });
  });
});

describe('division-scoped atomic match adjustment', () => {
  it('forwards the trusted division scope to adjust_match_v1', async () => {
    const tournamentId = '10000000-0000-4000-8000-000000000001';
    const ownerId = '00000000-0000-4000-8000-000000000001';
    const divisionId = '20000000-0000-4000-8000-000000000002';
    const matchId = '70000000-0000-4000-8000-000000000003';
    const maybeSingle = vi.fn().mockResolvedValue({ data: { id: tournamentId }, error: null });
    const ownerFilter = vi.fn().mockReturnValue({ maybeSingle });
    const tournamentFilter = vi.fn().mockReturnValue({ eq: ownerFilter });
    const select = vi.fn().mockReturnValue({ eq: tournamentFilter });
    const from = vi.fn().mockReturnValue({ select });
    const rpc = vi.fn().mockResolvedValue({ data: { version: 1, ok: true, revision: 8 }, error: null });
    vi.mocked(createClient).mockResolvedValue({ from, rpc } as never);

    await expect(
      adjustMatchAtomically(
        tournamentId,
        ownerId,
        divisionId,
        matchId,
        7,
        { courtNo: 2, scheduledAt: '2026-09-25T10:00:00+08:00', exactTime: true },
      ),
    ).resolves.toEqual({ ok: true, revision: 8 });

    expect(rpc).toHaveBeenCalledWith('adjust_match_v1', {
      p_tournament_id: tournamentId,
      p_division_id: divisionId,
      p_match_id: matchId,
      p_expected_revision: 7,
      p_court_no: 2,
      p_scheduled_at: '2026-09-25T10:00:00+08:00',
      p_exact_time: true,
    });
  });
});

describe('S4 court_disabled mapping (SQLSTATE ZC001 from the M33 guard triggers)', () => {
  const tournamentId = '10000000-0000-4000-8000-000000000001';
  const zc001 = { code: 'ZC001', message: 'court_disabled' };
  const other = { code: 'P0001', message: 'court_disabled' };
  const expected = {
    id: '70000000-0000-4000-8000-000000000001', tournamentId,
    divisionId: '20000000-0000-4000-8000-000000000001', stageId: '50000000-0000-4000-8000-000000000001',
    matchKey: 'rr:r1:m1', teamAId: '60000000-0000-4000-8000-000000000001', teamBId: '60000000-0000-4000-8000-000000000002',
    scoreA: 13, scoreB: 5, endScores: null, status: 'done' as const, actualStartedAt: null,
  };
  const owned = (rpc: ReturnType<typeof vi.fn>) => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: { id: tournamentId }, error: null });
    const select = vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ maybeSingle }) }) });
    vi.mocked(createClient).mockResolvedValue({ from: vi.fn().mockReturnValue({ select }), rpc } as never);
  };
  const adjust = () => adjustMatchAtomically(tournamentId, '00000000-0000-4000-8000-000000000001',
    expected.divisionId, expected.id, 7, { courtNo: 2, scheduledAt: '2026-09-25T10:00:00+08:00', exactTime: true });
  const start = () => setMatchStartAtomicallyV2(tournamentId, 7, 'start', { ...expected, status: 'pending', scoreA: null, scoreB: null });
  const reopen = () => correctMatchScoreAtomicallyV2(tournamentId, 7, expected,
    { scoreA: 13, scoreB: 5, endScores: null, status: 'playing' });

  it.each([
    ['adjustMatchAtomically', adjust], ['setMatchStartAtomicallyV2', start], ['correctMatchScoreAtomicallyV2', reopen],
  ] as const)('%s maps ZC001 to court_disabled and every other error to unknown', async (_name, write) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      owned(vi.fn().mockResolvedValue({ data: null, error: zc001 }));
      await expect(write()).resolves.toEqual({ ok: false, code: 'court_disabled' });
      owned(vi.fn().mockResolvedValue({ data: null, error: other }));
      await expect(write()).resolves.toEqual({ ok: false, code: 'unknown' });
    } finally {
      log.mockRestore();
    }
  });

  it('never accepts court_disabled as a JSON response code', () => {
    expect(readAtomicMatchStartResponse({ version: 1, ok: false, code: 'court_disabled' }, 7, 'start'))
      .toEqual({ ok: false, code: 'unknown' });
    expect(readAtomicScoreCorrectionResponse({ version: 1, ok: false, code: 'court_disabled' }, 7))
      .toEqual({ ok: false, code: 'unknown' });
  });
});

describe('atomic match start contract', () => {
  const timestamp = '2026-10-03T09:10:11.123456+08:00';
  const expected: AtomicMatchStartExpected = {
    id: '70000000-0000-4000-8000-000000000001',
    tournamentId: '10000000-0000-4000-8000-000000000001',
    divisionId: '20000000-0000-4000-8000-000000000001',
    stageId: '50000000-0000-4000-8000-000000000001',
    matchKey: 'se:r1:m1',
    teamAId: '60000000-0000-4000-8000-000000000001',
    teamBId: '60000000-0000-4000-8000-000000000002',
    scoreA: null, scoreB: null, endScores: null, status: 'pending', actualStartedAt: null,
  };
  const response = (action: AtomicMatchStartAction) => ({
    version: 1, ok: true, code: 'applied', revision: 8, action,
    actual_started_at: action === 'start' ? timestamp : null,
  });

  it.each(['start', 'undo'] as const)('sends the closed %s payload with exact CAS values', async (action) => {
    const state = action === 'start' ? expected : {
      ...expected, scoreA: 0, scoreB: 0, status: 'playing' as const, actualStartedAt: timestamp,
    };
    const rpc = vi.fn().mockResolvedValue({ data: response(action), error: null });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);
    await expect(setMatchStartAtomically(expected.tournamentId, 7, action, {
      ...state, extra: 'must be stripped',
    } as AtomicMatchStartExpected)).resolves.toEqual({
      ok: true, code: 'applied', action, revision: 8, actualStartedAt: action === 'start' ? timestamp : null,
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('set_match_start_v1', {
      p_tournament_id: expected.tournamentId,
      p_expected_revision: 7,
      p_payload: {
        version: 1, action,
        expected: {
          id: state.id, tournament_id: state.tournamentId, division_id: state.divisionId,
          stage_id: state.stageId, match_key: state.matchKey,
          team_a_id: state.teamAId, team_b_id: state.teamBId,
          score_a: state.scoreA, score_b: state.scoreB, end_scores: null,
          status: state.status, actual_started_at: state.actualStartedAt,
        },
      },
    });
  });

  it.each([
    { teamAId: null, teamBId: expected.teamBId },
    { teamAId: expected.teamAId, teamBId: null },
    { teamAId: null, teamBId: null },
  ])('preserves nullable teams in expected CAS: %j', async (teams) => {
    const state: AtomicMatchStartExpected = { ...expected, ...teams };
    const rpc = vi.fn().mockResolvedValue({
      data: { version: 1, ok: false, code: 'not_startable' }, error: null,
    });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);
    await expect(setMatchStartAtomically(expected.tournamentId, 7, 'start', state))
      .resolves.toEqual({ ok: false, code: 'not_startable' });
    expect(rpc.mock.calls[0][1].p_payload.expected).toMatchObject({
      team_a_id: teams.teamAId, team_b_id: teams.teamBId,
    });
  });

  it('serializes expected end scores without changing the timestamp', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: response('undo'), error: null });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);
    await setMatchStartAtomically(expected.tournamentId, 7, 'undo', {
      ...expected, endScores: [{ a: 2, b: 0 }, { a: 0, b: 1 }], actualStartedAt: timestamp,
    });
    expect(rpc.mock.calls[0][1].p_payload.expected).toMatchObject({
      end_scores: [[2, 0], [0, 1]], actual_started_at: timestamp,
    });
  });

  it.each([
    'invalid_payload', 'not_owner', 'invalid_transaction_state', 'stale_revision',
    'not_published', 'stale_target', 'not_startable', 'not_undoable',
    'unsupported_config', 'unsupported_graph',
  ])('preserves the known %s rejection and rejects extra fields', async (code) => {
    const rpc = vi.fn().mockResolvedValue({ data: { version: 1, ok: false, code }, error: null });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);
    await expect(setMatchStartAtomically(expected.tournamentId, 7, 'start', expected))
      .resolves.toEqual({ ok: false, code });
    expect(readAtomicMatchStartResponse({ version: 1, ok: false, code, extra: true }, 7, 'start'))
      .toEqual({ ok: false, code: 'unknown' });
  });

  it.each(['start', 'undo'] as const)('rejects malformed %s responses without retrying', async (action) => {
    const valid = response(action);
    const { actual_started_at: omittedTimestamp, ...missingTimestamp } = valid;
    void omittedTimestamp;
    const malformed = [
      null, undefined, [], 'applied', 1, {},
      missingTimestamp,
      { ...valid, version: 2 }, { ...valid, version: '1' },
      { ...valid, ok: 'true' }, { ...valid, code: 'stale_target' },
      { ...valid, action: action === 'start' ? 'undo' : 'start' },
      { ...valid, action: null }, { ...valid, action: 'future' },
      { ...valid, extra: true },
      ...[7, 9, -1, 8.5, '8', null, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]
        .map((revision) => ({ ...valid, revision })),
      ...[undefined, 0, false, {}, [], action === 'start' ? null : timestamp]
        .map((actual_started_at) => ({ ...valid, actual_started_at })),
      { version: 1, ok: false, code: 'future_code' },
      { version: 1, ok: false, code: 'applied' },
      { version: 1, ok: false, code: 1 },
      { version: 1, ok: false },
      { version: 2, ok: false, code: 'stale_target' },
    ];
    for (const data of malformed) {
      const rpc = vi.fn().mockResolvedValue({ data, error: null });
      vi.mocked(createClient).mockResolvedValue({ rpc } as never);
      await expect(setMatchStartAtomically(expected.tournamentId, 7, action, expected))
        .resolves.toEqual({ ok: false, code: 'unknown' });
      expect(rpc).toHaveBeenCalledTimes(1);
    }
  });

  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1])(
    'rejects unsafe expected revision %s before creating a client', async (revision) => {
      vi.mocked(createClient).mockClear();
      await expect(setMatchStartAtomically(expected.tournamentId, revision, 'start', expected))
        .resolves.toEqual({ ok: false, code: 'unknown' });
      expect(createClient).not.toHaveBeenCalled();
      expect(readAtomicMatchStartResponse(response('start'), revision, 'start'))
        .toEqual({ ok: false, code: 'unknown' });
    },
  );

  it.each([0, Number.MAX_SAFE_INTEGER - 1])('accepts exact +1 for revision %s', async (revision) => {
    const rpc = vi.fn().mockResolvedValue({
      data: { ...response('start'), revision: revision + 1 }, error: null,
    });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);
    await expect(setMatchStartAtomically(expected.tournamentId, revision, 'start', expected))
      .resolves.toEqual({ ok: true, code: 'applied', action: 'start', revision: revision + 1, actualStartedAt: timestamp });
  });

  it('fails closed on RPC errors even if the accompanying data looks successful', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: response('start'), error: { code: '40001', message: 'CAS failed' },
    });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);
    await expect(setMatchStartAtomically(expected.tournamentId, 7, 'start', expected))
      .resolves.toEqual({ ok: false, code: 'unknown' });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('fails closed when client creation throws', async () => {
    vi.mocked(createClient).mockRejectedValueOnce(new Error('client unavailable'));
    await expect(setMatchStartAtomically(expected.tournamentId, 7, 'start', expected))
      .resolves.toEqual({ ok: false, code: 'unknown' });
  });

  it('fails closed when RPC throws without retrying', async () => {
    const rpc = vi.fn().mockRejectedValue(new Error('connection lost'));
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);
    await expect(setMatchStartAtomically(expected.tournamentId, 7, 'undo', expected))
      .resolves.toEqual({ ok: false, code: 'unknown' });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it.each([timestamp, '2026-10-03T01:10:11.123456Z', null])(
    'reads the actual start timestamp %s unchanged', async (actualStartedAt) => {
      const row = {
        id: expected.id, stage_id: expected.stageId, match_key: expected.matchKey,
        round_no: 1, group_no: null, team_a_id: expected.teamAId, team_b_id: expected.teamBId,
        score_a: 0, score_b: 0, match_no: 1, end_scores: null, court_no: 1,
        scheduled_at: '2026-10-03T09:00:00+08:00', exact_time: true, conditional: false,
        status: 'playing', actual_started_at: actualStartedAt,
      };
      const range = vi.fn().mockResolvedValue({ data: [row], error: null });
      const query = { eq: vi.fn(), order: vi.fn(), range };
      query.eq.mockReturnValue(query);
      query.order.mockReturnValue(query);
      const select = vi.fn().mockReturnValue(query);
      const from = vi.fn().mockReturnValue({ select });
      vi.mocked(createClient).mockResolvedValue({ from } as never);
      await expect(listScoredMatches(expected.tournamentId)).resolves.toEqual([{
        id: expected.id, stageId: expected.stageId, matchKey: expected.matchKey,
        roundNo: 1, groupNo: null, teamAId: expected.teamAId, teamBId: expected.teamBId,
        scoreA: 0, scoreB: 0, matchNo: 1, endScores: null, courtNo: 1,
        scheduledAt: row.scheduled_at, exactTime: true, conditional: false,
        status: 'playing', actualStartedAt,
      }]);
      expect(from).toHaveBeenCalledWith('matches');
      const columns = select.mock.calls[0][0].split(', ');
      expect(columns).toContain('actual_started_at');
      expect(new Set(columns).size).toBe(columns.length);
      expect(query.eq).toHaveBeenCalledWith('tournament_id', expected.tournamentId);
    },
  );
});

describe.each([
  { name: 'listMatches', read: () => listMatches('tournament-1') },
  { name: 'listMatchesForDivision', read: () => listMatchesForDivision('tournament-1', 'division-1') },
])('$name actual start timestamp', ({ name, read }) => {
  it.each(['2026-10-03T09:10:11.123456+08:00', '2026-10-03T01:10:11.123456Z', '', null, undefined])(
    'selects the timestamp once and maps %s without normalizing it', async (actualStartedAt) => {
      const row = {
        id: 'match-1', stage_id: 'stage-1', match_key: 'se:r1:m1',
        round_no: 1, group_no: null, team_a_id: 'team-a', team_b_id: 'team-b',
        score_a: 0, score_b: 0, match_no: 1, court_no: 1,
        scheduled_at: '2026-10-03T09:00:00+08:00', exact_time: true, conditional: false,
        status: 'playing', actual_started_at: actualStartedAt,
      };
      const range = vi.fn().mockResolvedValue({ data: [row], error: null });
      const query = { eq: vi.fn(), order: vi.fn(), range };
      query.eq.mockReturnValue(query);
      query.order.mockReturnValue(query);
      const select = vi.fn().mockReturnValue(query);
      const from = vi.fn().mockReturnValue({ select });
      vi.mocked(createClient).mockResolvedValue({ from } as never);

      await expect(read()).resolves.toEqual([{
        id: row.id, stageId: row.stage_id, matchKey: row.match_key,
        roundNo: 1, groupNo: null, teamAId: 'team-a', teamBId: 'team-b',
        scoreA: 0, scoreB: 0, matchNo: 1, courtNo: 1,
        scheduledAt: row.scheduled_at, actualStartedAt: actualStartedAt ?? null,
        exactTime: true, conditional: false, status: 'playing',
      }]);
      expect(from).toHaveBeenCalledWith('matches');
      const columns = select.mock.calls[0][0].split(', ');
      expect(columns).toContain('actual_started_at');
      expect(new Set(columns).size).toBe(columns.length);
      expect(query.eq).toHaveBeenCalledWith('tournament_id', 'tournament-1');
      if (name === 'listMatchesForDivision') {
        expect(query.eq).toHaveBeenCalledWith('division_id', 'division-1');
      }
    },
  );
});

describe('setup draw RPC contracts (save_stage_draw_v1 / clear_stage_draw_v1)', () => {
  const target = {
    tournamentId: '10000000-0000-4000-8000-000000000001',
    divisionId: '20000000-0000-4000-8000-000000000001',
    stageId: '50000000-0000-4000-8000-000000000001',
  };
  const snapshot: DrawSnapshot = {
    version: 1,
    kind: 'groups',
    method: 'random',
    sameUnit: 'separate',
    groupCount: 2,
    inputTeamIds: [
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000003',
      '00000000-0000-4000-8000-000000000004',
    ],
    groups: [
      ['00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003'],
      ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000004'],
    ],
  };
  const saveCodes: readonly Exclude<SaveStageDrawFailureCode, 'unknown'>[] = [
    'not_owner', 'wrong_division', 'stale_revision', 'tournament_published',
    'invalid_transaction_state', 'version_exhausted', 'invalid_action',
    'invalid_snapshot', 'stage_not_first', 'stage_not_drawable',
    'existing_matches', 'draw_exists', 'draw_not_found',
  ];
  const clearCodes = [
    'not_owner', 'wrong_division', 'stale_revision', 'tournament_published',
    'invalid_transaction_state', 'version_exhausted', 'existing_matches', 'draw_not_found',
  ] as const;

  it('maps every RPC code to its own zh-TW message', () => {
    expect(Object.fromEntries([...saveCodes, 'unknown' as const].map((code) =>
      [code, stageDrawFailureMessage(code)]))).toEqual({
      not_owner: '找不到這場賽事，或你沒有修改權限。',
      wrong_division: '找不到這個組別或階段，請重新整理後再試一次。',
      stale_revision: '賽程剛剛被其他分頁更新，請重新整理後再試一次。',
      tournament_published: TOURNAMENT_PUBLISHED_ERROR,
      invalid_transaction_state: '抽籤沒有存檔，請重新整理後再試一次。',
      version_exhausted: '抽籤版本已達上限，請聯絡管理員。',
      invalid_action: '抽籤動作或調整說明無效（說明最多 150 字、只能一行）。',
      invalid_snapshot: '抽籤結果和目前的隊伍名單或分組設定不一致，請重新抽籤。',
      stage_not_first: '只有第 1 階段可以在產生賽程前抽籤。',
      stage_not_drawable: '這個階段的賽制不需要抽籤。',
      existing_matches: '這個組別已經產生賽程，請改用賽程頁的重新抽籤或手動調整。',
      draw_exists: '這個階段已經抽過籤，請重新整理後改用「重新抽籤」。',
      draw_not_found: '這個階段目前沒有抽籤，請重新整理後再試一次。',
      unknown: '儲存失敗，請稍後再試一次。',
    });
  });

  it('accepts only the exact +1 save result with the same snapshot', () => {
    const success = {
      version: 1, ok: true, code: 'saved', revision: 8,
      stage_id: target.stageId, draw_version: 1, snapshot,
    };
    expect(readSaveStageDrawResponse(success, 7, target.stageId, snapshot)).toEqual({
      ok: true, revision: 8, stageId: target.stageId, version: 1, snapshot,
    });
    const unknown = { ok: false, code: 'unknown', error: '儲存失敗，請稍後再試一次。' };
    expect(readSaveStageDrawResponse({ ...success, revision: 9 }, 7, target.stageId, snapshot))
      .toEqual(unknown);
    expect(readSaveStageDrawResponse({ ...success, draw_version: 0 }, 7, target.stageId, snapshot))
      .toEqual(unknown);
    expect(readSaveStageDrawResponse({ ...success, extra: true }, 7, target.stageId, snapshot))
      .toEqual(unknown);
    expect(readSaveStageDrawResponse(
      { ...success, snapshot: { ...snapshot, groups: [snapshot.groups[1], snapshot.groups[0]] } },
      7, target.stageId, snapshot,
    )).toEqual(unknown);
    expect(readSaveStageDrawResponse(
      { ...success, stage_id: '50000000-0000-4000-8000-000000000002' }, 7, target.stageId, snapshot,
    )).toEqual(unknown);
  });

  it('passes every closed save failure code through with its message and fails closed otherwise', () => {
    for (const code of saveCodes) {
      expect(readSaveStageDrawResponse({ version: 1, ok: false, code }, 7, target.stageId, snapshot))
        .toEqual({ ok: false, code, error: stageDrawFailureMessage(code) });
    }
    expect(readSaveStageDrawResponse({ version: 1, ok: false, code: 'future_code' }, 7, target.stageId, snapshot))
      .toMatchObject({ ok: false, code: 'unknown' });
    expect(readSaveStageDrawResponse({ version: 1, ok: false, code: 'not_owner', extra: 1 }, 7, target.stageId, snapshot))
      .toMatchObject({ ok: false, code: 'unknown' });
  });

  it('accepts only the exact +1 clear result and its closed failure codes', () => {
    const success = {
      version: 1, ok: true, code: 'cleared', revision: 8,
      stage_id: target.stageId, cleared_version: 3,
    };
    expect(readClearStageDrawResponse(success, 7, target.stageId)).toEqual({
      ok: true, revision: 8, stageId: target.stageId, clearedVersion: 3,
    });
    expect(readClearStageDrawResponse({ ...success, revision: 7 }, 7, target.stageId))
      .toMatchObject({ ok: false, code: 'unknown' });
    for (const code of clearCodes) {
      expect(readClearStageDrawResponse({ version: 1, ok: false, code }, 7, target.stageId))
        .toEqual({ ok: false, code, error: stageDrawFailureMessage(code) });
    }
    expect(readClearStageDrawResponse({ version: 1, ok: false, code: 'invalid_snapshot' }, 7, target.stageId))
      .toMatchObject({ ok: false, code: 'unknown' });
  });

  it('sends exactly the RPC arguments once and never retries', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { version: 1, ok: false, code: 'draw_exists' }, error: null,
    });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);

    await expect(saveStageDrawAtomically(target, 7, 'adjust', '交換 A 與 B', snapshot))
      .resolves.toEqual({ ok: false, code: 'draw_exists', error: stageDrawFailureMessage('draw_exists') });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('save_stage_draw_v1', {
      p_tournament_id: target.tournamentId,
      p_division_id: target.divisionId,
      p_stage_id: target.stageId,
      p_expected_revision: 7,
      p_action: 'adjust',
      p_detail: '交換 A 與 B',
      p_snapshot: snapshot,
    });

    rpc.mockClear();
    rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'denied' } });
    await expect(clearStageDrawAtomically(target, 7))
      .resolves.toMatchObject({ ok: false, code: 'unknown' });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('clear_stage_draw_v1', {
      p_tournament_id: target.tournamentId,
      p_division_id: target.divisionId,
      p_stage_id: target.stageId,
      p_expected_revision: 7,
    });
  });

  it('rejects malformed input before calling the database', async () => {
    const rpc = vi.fn();
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);

    await expect(saveStageDrawAtomically(target, 7, 'draw', '說明', snapshot))
      .resolves.toMatchObject({ ok: false, code: 'invalid_action' });
    await expect(saveStageDrawAtomically(target, 7, 'adjust', '長'.repeat(151), snapshot))
      .resolves.toMatchObject({ ok: false, code: 'invalid_action' });
    await expect(saveStageDrawAtomically(target, 7, 'adjust', '第一行\n第二行', snapshot))
      .resolves.toMatchObject({ ok: false, code: 'invalid_action' });
    await expect(saveStageDrawAtomically(
      target, 7, 'shuffle' as never, null, snapshot,
    )).resolves.toMatchObject({ ok: false, code: 'invalid_action' });
    await expect(saveStageDrawAtomically({ ...target, stageId: 'not-a-uuid' }, 7, 'draw', null, snapshot))
      .resolves.toMatchObject({ ok: false, code: 'unknown' });
    await expect(clearStageDrawAtomically(target, -1))
      .resolves.toMatchObject({ ok: false, code: 'unknown' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('reads clearedDrawStageIds from a stage plan replacement and fails closed on a malformed list', () => {
    const cleared = ['50000000-0000-4000-8000-000000000001'];
    expect(readStagePlanWriteResponse(
      { version: 1, ok: true, code: 'applied', revision: 8, stage_count: 2, clearedDrawStageIds: cleared },
      7, 2,
    )).toEqual({ ok: true, revision: 8, stageCount: 2, clearedDrawStageIds: cleared });
    for (const bad of [[], ['not-a-uuid'], [cleared[0], cleared[0]], ['ABCDEF00-0000-4000-8000-000000000001'], 'x']) {
      expect(readStagePlanWriteResponse(
        { version: 1, ok: true, code: 'applied', revision: 8, stage_count: 2, clearedDrawStageIds: bad },
        7, 2,
      )).toEqual({ ok: false, error: '儲存失敗，請稍後再試一次。' });
    }
  });
});

describe('division schedule batches (persist_division_schedules_v1)', () => {
  const tournamentId = '10000000-0000-4000-8000-0000000000d1';
  const divisionA = '20000000-0000-4000-8000-0000000000a1';
  const divisionB = '20000000-0000-4000-8000-0000000000b1';
  const keptMatch = '70000000-0000-4000-8000-0000000000b1';

  it('wraps the whole-tournament stage payload with division_ids and renumber only', () => {
    const payload = buildDivisionSchedulePayload(
      [divisionA], [generatedStage()], [{ matchId: keptMatch, matchNo: 3 }],
    );
    expect(payload).toEqual({
      version: 1,
      division_ids: [divisionA],
      stages: buildAtomicSchedulePayload([generatedStage()]).stages,
      renumber: [{ match_id: keptMatch, match_no: 3 }],
    });
    expect(Object.keys(payload ?? {})).toEqual(['version', 'division_ids', 'stages', 'renumber']);
    expect(Object.keys(payload?.renumber[0] ?? {})).toEqual(['match_id', 'match_no']);
  });

  it('refuses inputs the RPC would refuse', () => {
    const stages = [generatedStage()];
    expect(buildDivisionSchedulePayload([], stages, [])).toBeNull();
    expect(buildDivisionSchedulePayload([divisionA, divisionA.toUpperCase()], stages, [])).toBeNull();
    expect(buildDivisionSchedulePayload(['not-a-uuid'], stages, [])).toBeNull();
    expect(buildDivisionSchedulePayload(
      Array.from({ length: 65 }, (_, index) =>
        `20000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`),
      stages, [],
    )).toBeNull();
    for (const matchNo of [0, -1, 1.5, 2_147_483_648, Number.NaN]) {
      expect(buildDivisionSchedulePayload([divisionA], stages, [{ matchId: keptMatch, matchNo }])).toBeNull();
    }
    expect(buildDivisionSchedulePayload([divisionA], stages, [
      { matchId: keptMatch, matchNo: 1 }, { matchId: keptMatch, matchNo: 2 },
    ])).toBeNull();
    expect(buildDivisionSchedulePayload([divisionA], stages, [{ matchId: 'x', matchNo: 1 }])).toBeNull();
  });

  it('accepts the exact success shape, draws included', () => {
    expect(readDivisionSchedulesResponse({
      ok: true, revision: 9, match_count: 3, entry_count: 0, draws: [],
    })).toEqual({ ok: true, revision: 9, matchCount: 3, entryCount: 0, draws: [] });
    expect(readDivisionSchedulesResponse({ ok: true, revision: 9, match_count: 3, entry_count: 0 }))
      .toEqual({ ok: false, error: '儲存失敗，請稍後再試一次。' });
  });

  it('maps refusal codes to fixed messages and logs the code on the server only', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const overlap = readDivisionSchedulesResponse({ ok: false, code: 'court_overlap' });
      expect(overlap).toEqual({ ok: false, error: expect.stringContaining('同一面場地') });
      expect(log).toHaveBeenCalledWith('[stages] division schedule write refused:', 'court_overlap');
      expect(readDivisionSchedulesResponse({ ok: false, code: 'invalid_transaction_state' }))
        .toEqual({ ok: false, error: '儲存失敗，請稍後再試一次。' });
      expect(readDivisionSchedulesResponse({ ok: false, code: 'stale_revision' })).toEqual({
        ok: false, error: '賽程剛剛被其他分頁更新，請重新整理後再產生一次。',
      });
      expect(readDivisionSchedulesResponse({ ok: false, code: 'tournament_published' }))
        .toEqual({ ok: false, error: TOURNAMENT_PUBLISHED_ERROR });
      expect(readDivisionSchedulesResponse({ ok: false, code: 'scored_match_removed' }).ok).toBe(false);
      expect(readDivisionSchedulesResponse({ ok: false, code: 'invalid_payload' }))
        .toEqual({ ok: false, error: '儲存失敗，請稍後再試一次。' });
      expect(readDivisionSchedulesResponse({ ok: false, code: 'court_overlap', detail: 'x' }))
        .toEqual({ ok: false, error: '儲存失敗，請稍後再試一次。' });
    } finally {
      log.mockRestore();
    }
  });

  it('calls the RPC with the closed payload and reads its response', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { ok: true, revision: 5, match_count: 1, entry_count: 1, draws: [] },
      error: null,
    });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);

    await expect(persistDivisionSchedulesAtomically(
      tournamentId, 4, [divisionA], [generatedStage()], [{ matchId: keptMatch, matchNo: 2 }],
    )).resolves.toEqual({ ok: true, revision: 5, matchCount: 1, entryCount: 1, draws: [] });
    expect(rpc).toHaveBeenCalledWith('persist_division_schedules_v1', {
      p_tournament_id: tournamentId,
      p_expected_revision: 4,
      p_payload: buildDivisionSchedulePayload(
        [divisionA], [generatedStage()], [{ matchId: keptMatch, matchNo: 2 }],
      ),
    });
  });

  it('fails closed without calling the RPC on a bad revision or payload', async () => {
    const rpc = vi.fn();
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(persistDivisionSchedulesAtomically(tournamentId, -1, [divisionA], [], []))
        .resolves.toEqual({ ok: false, error: '儲存失敗，請稍後再試一次。' });
      await expect(persistDivisionSchedulesAtomically(tournamentId, 4, [], [], []))
        .resolves.toEqual({ ok: false, error: '儲存失敗，請稍後再試一次。' });
      expect(rpc).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('maps a transport error to a generic message, and 40001 to the stale message', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const rpc = vi.fn()
        .mockResolvedValueOnce({ data: null, error: { code: '40001', message: 'revision invariant failed' } })
        .mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'permission denied' } });
      vi.mocked(createClient).mockResolvedValue({ rpc } as never);
      await expect(persistDivisionSchedulesAtomically(tournamentId, 4, [divisionB], [], []))
        .resolves.toEqual({ ok: false, error: '賽程剛剛被其他分頁更新，請重新整理後再產生一次。' });
      await expect(persistDivisionSchedulesAtomically(tournamentId, 4, [divisionB], [], []))
        .resolves.toEqual({ ok: false, error: '儲存失敗，請稍後再試一次。' });
    } finally {
      log.mockRestore();
    }
  });
});


describe('cross-stage score correction failures', () => {
  it.each(['advancement_tie', 'advancement_incomplete'] as const)('accepts the closed %s response', (code) => {
    expect(readAtomicScoreCorrectionResponse({ version: 1, ok: false, code }, 7)).toEqual({ ok: false, code });
    expect(readAtomicScoreCorrectionResponse({ version: 1, ok: false, code, extra: true }, 7)).toEqual({ ok: false, code: 'unknown' });
  });
});

describe('F9 v2 revision response', () => {
  it('accepts a revision jump for score and start, preserving exact response validation', () => {
    expect(readAtomicScoreCorrectionResponse({version:1,ok:true,code:'applied',revision:10,updated_match_count:1}))
      .toEqual({ok:true,code:'applied',revision:10,updatedMatchCount:1});
    expect(readAtomicMatchStartResponse({version:1,ok:true,code:'applied',action:'start',revision:10,actual_started_at:'2026-10-28T00:00:00Z'},undefined,'start'))
      .toMatchObject({ok:true,revision:10});
    expect(readAtomicScoreCorrectionResponse({version:1,ok:true,code:'applied',revision:10.5,updated_match_count:1}))
      .toEqual({ok:false,code:'unknown'});
  });
});

describe('S12 forfeit rollout compatibility', () => {
 const expected = { id: ADVANCEMENT_TEAM_IDS[0], tournamentId: ADVANCEMENT_TOURNAMENT_ID, divisionId: ADVANCEMENT_STAGE_ID, stageId: ADVANCEMENT_STAGE_ID, matchKey: 'se:r1:m1', teamAId: ADVANCEMENT_TEAM_IDS[0], teamBId: ADVANCEMENT_TEAM_IDS[1], scoreA: null, scoreB: null, endScores: null, status: 'pending' as const, actualStartedAt: null };
 const next = { scoreA: 0, scoreB: 13, endScores: null, status: 'done' as const };
 it.each(['PGRST202', '42883'])('falls back only when the wrapper is missing (%s)', async (code) => {
  const rpc = vi.fn().mockResolvedValueOnce({ data: null, error: { code } }).mockResolvedValueOnce({ data: { version: 1, ok: false, code: 'stale_revision' }, error: null });
  vi.mocked(createClient).mockResolvedValue({ rpc } as never);
  await correctMatchScoreAtomicallyV2(ADVANCEMENT_TOURNAMENT_ID, 7, expected, next, 'a');
  expect(rpc.mock.calls.map((c) => c[0])).toEqual(['forfeit_match_v1','correct_match_score_v2']);
  expect(rpc.mock.calls[0][1].p_side).toBe('a'); expect(rpc.mock.calls[1][1].p_payload).toEqual(rpc.mock.calls[0][1].p_payload);
 });
 it.each([null, '42501', 'PGRST204'])('does not retry business or other transport errors (%s)', async (code) => {
  const rpc = vi.fn().mockResolvedValue({ data: { version: 1, ok: false, code: 'invalid_payload' }, error: code ? { code, message: 'test' } : null });
  vi.mocked(createClient).mockResolvedValue({ rpc } as never);
  await correctMatchScoreAtomicallyV2(ADVANCEMENT_TOURNAMENT_ID, 7, expected, next, 'b'); expect(rpc).toHaveBeenCalledTimes(1); expect(rpc.mock.calls[0][0]).toBe('forfeit_match_v1');
 });
});

// U2b: both reads must use the same owner-visible tournament and stage scope.
describe('readWithdrawnAdvancementSnapshot', () => {
  async function setup(drawChanges: Record<string, unknown> = {}, auditChanges: Record<string, unknown> = {}) {
    const queries: { table: string; query: Record<string, ReturnType<typeof vi.fn>> }[] = [];
    const from = vi.fn((table: string) => {
      const data = table === 'stage_draws'
        ? [{ version: 7, is_current: false, snapshot: advancementSnapshot(), ...drawChanges }]
        : [{ reason: '撤回晉級', prev_version: 7, next_version: null, ...auditChanges }];
      const query: Record<string, ReturnType<typeof vi.fn>> = {};
      for (const method of ['select', 'eq', 'order']) query[method] = vi.fn(() => query);
      query.limit = vi.fn(async () => ({ data, error: null }));
      queries.push({ table, query });
      return query;
    });
    vi.mocked(createClient).mockResolvedValue({ from } as never);
    const { readWithdrawnAdvancementSnapshot } = await import('./repository');
    const result = await readWithdrawnAdvancementSnapshot(ADVANCEMENT_TOURNAMENT_ID, ADVANCEMENT_STAGE_ID);
    for (const { query } of queries) {
      expect(query.eq).toHaveBeenCalledWith('tournament_id', ADVANCEMENT_TOURNAMENT_ID);
      expect(query.eq).toHaveBeenCalledWith('stage_id', ADVANCEMENT_STAGE_ID);
      expect(query.limit).toHaveBeenCalledWith(1);
    }
    return { result, queries };
  }
  it('does not reuse the maximum version when it is current', async () => {
    const { result, queries } = await setup({ is_current: true });
    expect(result).toBeNull(); expect(queries).toHaveLength(1);
  });
  it('does not reuse malformed or non-advancement snapshots', async () => {
    expect((await setup({ snapshot: { kind: 'initial' } })).result).toBeNull();
  });
  it('does not reuse when the latest audit is a redraw', async () => {
    expect((await setup({}, { reason: '重新抽籤' })).result).toBeNull();
  });
  it('does not reuse when the withdrawn version differs', async () => {
    expect((await setup({}, { prev_version: 6 })).result).toBeNull();
  });
  it('requires a null next version on the withdrawal audit', async () => {
    expect((await setup({}, { next_version: 8 })).result).toBeNull();
  });
  it('returns the snapshot and database version only for the matching latest withdrawal', async () => {
    const { result, queries } = await setup();
    expect(result).toEqual({ snapshot: advancementSnapshot(), version: 7 });
    expect(queries[0].query.order).toHaveBeenCalledWith('version', { ascending: false });
    expect(queries[1].query.order.mock.calls).toEqual([
      ['created_at', { ascending: false }], ['id', { ascending: false }],
    ]);
  });
});


describe('legacy stage update RPC', () => {
  it.each([
    ['event_started', EVENT_STARTED_MESSAGE],
    ['tournament_published', TOURNAMENT_PUBLISHED_ERROR],
  ])('shows existing lock guidance for %s', async (code, message) => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: { id: ADVANCEMENT_TOURNAMENT_ID }, error: null });
    const ownerFilter = vi.fn().mockReturnValue({ maybeSingle });
    const tournamentFilter = vi.fn().mockReturnValue({ eq: ownerFilter });
    const from = vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ eq: tournamentFilter }) });
    const rpc = vi.fn().mockResolvedValue({ data: { ok: false, code }, error: null });
    vi.mocked(createClient).mockResolvedValue({ from, rpc } as never);

    await expect(updateStage({
      tournamentId: ADVANCEMENT_TOURNAMENT_ID,
      divisionId: '20000000-0000-4000-8000-000000000001',
      stageId: ADVANCEMENT_STAGE_ID,
    }, ADVANCEMENT_OWNER_ID, {
      name: '預賽', format: 'round_robin', config: defaultStageConfig('round_robin'),
    }, 7)).resolves.toEqual({ ok: false, error: message });
    expect(rpc).toHaveBeenCalledWith('update_stage_v1', expect.objectContaining({ p_expected_revision: 7 }));
  });
});
