vi.mock('@/lib/stages/group-confirmation-guard', () => ({ scoreConfirmationGuard: vi.fn(async () => null) }));
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { redirect } from 'next/navigation';

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getTournamentDetail: vi.fn(),
  listStages: vi.fn(),
  listScoredMatches: vi.fn(),
  listStageEntries: vi.fn(),
  listTeams: vi.fn(),
  readScheduleRevision: vi.fn(),
  setMatchStartAtomicallyV2: vi.fn(),
  planPropagation: vi.fn(),
  revalidatePath: vi.fn(),
  order: [] as string[],
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listTeams: mocks.listTeams,
}));
vi.mock('@/lib/stages/repository', () => ({
  listStages: mocks.listStages,
  listScoredMatches: mocks.listScoredMatches,
  listStageEntries: mocks.listStageEntries,
  readScheduleRevision: mocks.readScheduleRevision,
  setMatchStartAtomicallyV2: mocks.setMatchStartAtomicallyV2,
  correctMatchScoreAtomicallyV2: vi.fn(),
}));
vi.mock('@/lib/stages/propagate', () => ({
  placementSeedsForStageData: vi.fn(() => new Map()),
  planPropagation: mocks.planPropagation,
  propagationBlockMessage: vi.fn(),
}));

import { setMatchStart, startAllMatches, type StartState } from '@/app/(app)/t/[id]/scoring/actions';
import { COURT_DISABLED_ERROR, UNKNOWN_START_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { NOT_PUBLISHED_ERROR } from '@/lib/tournaments/publication-errors';
import { defaultStageConfig } from './config';
import type { ScoredMatchRecord } from './results';
import { matchRef } from './schedule';
import type { StageRecord } from './types';

const TOURNAMENT = '10000000-0000-4000-8000-000000000001';
const DIVISION = '20000000-0000-4000-8000-000000000001';
const STAGE_ID = '50000000-0000-4000-8000-000000000001';
const MATCH_ID = '70000000-0000-4000-8000-000000000001';
const TEAM_A = '60000000-0000-4000-8000-000000000001';
const TEAM_B = '60000000-0000-4000-8000-000000000002';
const STARTED_AT = '2026-10-03T10:11:12.123456+08:00';
const GENERIC = '無法儲存，請稍後再試。';
const NOT_FOUND = '找不到這場賽事，或賽事已刪除。';
const MOVED = '這場比賽的資料已更新，請重新整理頁面後再試。';
const CANNOT_START = '無法開始這場比賽。';
const INITIAL: StartState = {
  error: null, savedAt: null, matchId: null, actualStartedAt: null, revision: null,
};
const STAGE: StageRecord = {
  id: STAGE_ID, divisionId: DIVISION, stageOrder: 1, name: '預賽',
  format: 'round_robin', config: defaultStageConfig('round_robin'), status: 'active',
};
const MATCH: ScoredMatchRecord = {
  id: MATCH_ID, stageId: STAGE_ID, matchKey: 'rr:r1:m1', roundNo: 1,
  groupNo: null, teamAId: TEAM_A, teamBId: TEAM_B,
  scoreA: null, scoreB: null, endScores: null, matchNo: 1,
  courtNo: 1, scheduledAt: null, exactTime: true, conditional: false,
  status: 'pending', actualStartedAt: null,
};

function formFor(action: 'start' | 'undo' = 'start', match = MATCH): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    tournamentId: TOURNAMENT, matchId: match.id, intent: action,
    expectedRevision: '7', expectedStageId: match.stageId, expectedMatchKey: match.matchKey,
    expectedTeamAId: match.teamAId ?? '', expectedTeamBId: match.teamBId ?? '',
    expectedScoreA: match.scoreA === null ? '' : String(match.scoreA),
    expectedScoreB: match.scoreB === null ? '' : String(match.scoreB),
    expectedStatus: match.status,
    expectedEndScores: JSON.stringify(match.endScores?.map(({ a, b }) => [a, b]) ?? null),
    expectedStartedAt: match.actualStartedAt ?? '',
  })) form.set(key, value);
  return form;
}

function failed(error: string): StartState {
  return { ...INITIAL, error };
}

function expectNoWrite(): void {
  expect(mocks.setMatchStartAtomicallyV2).not.toHaveBeenCalled();
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.order.length = 0;
  mocks.requireUser.mockImplementation(async () => {
    mocks.order.push('auth');
    return { id: 'owner' };
  });
  mocks.getTournamentDetail.mockImplementation(async () => {
    mocks.order.push('owner');
    return { id: TOURNAMENT };
  });
  mocks.readScheduleRevision.mockImplementation(async () => {
    mocks.order.push('revision');
    return 7;
  });
  mocks.listStages.mockImplementation(async () => {
    mocks.order.push('stages');
    return [STAGE];
  });
  mocks.listScoredMatches.mockImplementation(async () => {
    mocks.order.push('matches');
    return [MATCH];
  });
  mocks.listStageEntries.mockResolvedValue([]);
  mocks.listTeams.mockResolvedValue([]);
  mocks.planPropagation.mockReturnValue({ updates: [], blocked: [], voided: [] });
  mocks.setMatchStartAtomicallyV2.mockImplementation(async (_id, _revision, action) => {
    mocks.order.push('write');
    return { ok: true, code: 'applied', action, revision: 8,
      actualStartedAt: action === 'start' ? STARTED_AT : null };
  });
});

describe('setMatchStart authorization and form boundary', () => {
  it('preserves the login redirect before reading caller-supplied ids or writing', async () => {
    mocks.requireUser.mockImplementation(() => redirect('/login'));
    await expect(setMatchStart(INITIAL, new FormData())).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.getTournamentDetail).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it('scopes ownership to the authenticated user and hides another owner’s tournament', async () => {
    mocks.getTournamentDetail.mockResolvedValue(null);
    expect(await setMatchStart(INITIAL, formFor())).toEqual(failed(NOT_FOUND));
    expect(mocks.getTournamentDetail).toHaveBeenCalledExactlyOnceWith(TOURNAMENT, 'owner');
    expect(mocks.readScheduleRevision).not.toHaveBeenCalled();
    expect(mocks.listScoredMatches).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it.each([
    ['tournamentId', NOT_FOUND], ['matchId', GENERIC], ['expectedStageId', GENERIC],
    ['expectedTeamAId', GENERIC], ['expectedTeamBId', GENERIC],
  ])('rejects malformed %s before loading a snapshot', async (field, error) => {
    const form = formFor();
    form.set(field, 'not-a-uuid');
    expect(await setMatchStart(INITIAL, form)).toEqual(failed(error));
    if (field === 'tournamentId') expect(mocks.getTournamentDetail).not.toHaveBeenCalled();
    expect(mocks.readScheduleRevision).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it.each([
    ['intent', 'reopen'], ['intent', ''], ['expectedRevision', '-1'],
    ['expectedRevision', '7.0'], ['expectedRevision', '9007199254740992'],
    ['expectedScoreA', '1.5'], ['expectedScoreB', '-1'], ['expectedStatus', 'finished'],
    ['expectedMatchKey', ''], ['expectedMatchKey', 'x'.repeat(129)],
    ['expectedEndScores', '[{"a":1,"b":0}]'], ['expectedEndScores', ' null'],
    ['expectedStartedAt', 'not-a-date'],
    ['expectedStartedAt', '2026-10-03T10:11:12.123456789012345+08:00'],
  ])('rejects invalid %s=%s before the RPC', async (field, value) => {
    const form = formFor();
    form.set(field, value);
    expect(await setMatchStart(INITIAL, form)).toEqual(failed(GENERIC));
    expect(mocks.readScheduleRevision).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it.each(['intent', 'expectedStartedAt', 'expectedTeamAId', 'expectedTeamBId'])
  ('rejects missing %s', async (field) => {
    const form = formFor();
    form.delete(field);
    expect(await setMatchStart(INITIAL, form)).toEqual(failed(GENERIC));
    expectNoWrite();
  });

  it('rejects a file in the expected timestamp field', async () => {
    const form = formFor();
    form.set('expectedStartedAt', new Blob(['2026-10-03T10:11:12Z']), 'timestamp.txt');
    expect(await setMatchStart(INITIAL, form)).toEqual(failed(GENERIC));
    expectNoWrite();
  });
});

describe('setMatchStart revision and exact target CAS', () => {
  it('accepts a globally advanced revision when the target is unchanged', async () => {
    mocks.readScheduleRevision.mockResolvedValue(8);
    expect((await setMatchStart(INITIAL, formFor())).error).toBeNull();
    expect(mocks.listScoredMatches).toHaveBeenCalled();
    expect(mocks.setMatchStartAtomicallyV2).toHaveBeenCalledTimes(1);
  });

  it('rejects a mixed snapshot when the revision changes during its reads', async () => {
    mocks.readScheduleRevision.mockResolvedValueOnce(7).mockResolvedValueOnce(8);
    expect(await setMatchStart(INITIAL, formFor())).toEqual(failed(MOVED));
    expect(mocks.readScheduleRevision).toHaveBeenCalledTimes(2);
    expectNoWrite();
  });

  it.each([
    ['expectedStageId', '50000000-0000-4000-8000-000000000002'],
    ['expectedMatchKey', 'rr:r1:m2'], ['expectedTeamAId', TEAM_B],
    ['expectedTeamBId', TEAM_A], ['expectedTeamAId', ''],
    ['expectedScoreA', '1'], ['expectedScoreB', '1'], ['expectedStatus', 'playing'],
    ['expectedEndScores', '[[1,0]]'], ['expectedStartedAt', STARTED_AT],
  ])('rejects drift in %s before the RPC', async (field, value) => {
    const form = formFor();
    form.set(field, value);
    expect(await setMatchStart(INITIAL, form)).toEqual(failed(MOVED));
    expectNoWrite();
  });

  it('does not normalize timestamps with the same parsed millisecond into a CAS match', async () => {
    const playing: ScoredMatchRecord = {
      ...MATCH, status: 'playing', scoreA: 0, scoreB: 0, actualStartedAt: STARTED_AT,
    };
    mocks.listScoredMatches.mockResolvedValue([playing]);
    const form = formFor('undo', playing);
    const normalized = new Date(STARTED_AT).toISOString();
    expect(Date.parse(normalized)).toBe(Date.parse(STARTED_AT));
    form.set('expectedStartedAt', normalized);
    expect(await setMatchStart(INITIAL, form)).toEqual(failed(MOVED));
    expectNoWrite();
  });

  it('rejects a missing target without sending its UUID to the write RPC', async () => {
    mocks.listScoredMatches.mockResolvedValue([]);
    expect(await setMatchStart(INITIAL, formFor()))
      .toEqual(failed('找不到這場比賽，請重新整理頁面。'));
    expectNoWrite();
  });

  it('rejects a target without its trusted stage scope', async () => {
    mocks.listStages.mockResolvedValue([]);
    expect(await setMatchStart(INITIAL, formFor())).toEqual(failed(MOVED));
    expectNoWrite();
  });

  it('does not write when reading the snapshot fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      mocks.listScoredMatches.mockRejectedValue(new Error('snapshot unavailable'));
      expect(await setMatchStart(INITIAL, formFor())).toEqual(failed(GENERIC));
      expectNoWrite();
    } finally {
      log.mockRestore();
    }
  });
});

describe('setMatchStart availability boundary', () => {
  it('rejects a void reset final even if its stored teams are both populated', async () => {
    const reset = { ...MATCH, matchKey: 'de:gf:2', conditional: true };
    mocks.listScoredMatches.mockResolvedValue([reset]);
    mocks.planPropagation.mockReturnValue({ updates: [], blocked: [],
      voided: [matchRef(STAGE_ID, reset.matchKey)] });
    expect(await setMatchStart(INITIAL, formFor('start', reset))).toEqual(failed(CANNOT_START));
    expectNoWrite();
  });

  it.each([
    ['waiting', { ...MATCH, teamAId: null, teamBId: null }],
    ['waiting for one round-robin team', { ...MATCH, teamAId: null }],
    ['bye', { ...MATCH, matchKey: 'se:r1:m1', teamBId: null }],
    ['playing', { ...MATCH, status: 'playing' as const, scoreA: 0, scoreB: 0 }],
    ['done', { ...MATCH, status: 'done' as const, scoreA: 13, scoreB: 0 }],
  ])('does not start a %s match with matching expected values', async (_label, match) => {
    mocks.listScoredMatches.mockResolvedValue([match]);
    expect(await setMatchStart(INITIAL, formFor('start', match))).toEqual(failed(CANNOT_START));
    expectNoWrite();
  });

  it('does not apply resolver updates to other rows when starting a ready match', async () => {
    mocks.planPropagation.mockReturnValue({
      updates: [{ stageId: STAGE_ID, matchKey: 'se:r2:m1', teamAId: TEAM_A, teamBId: null }],
      blocked: [], voided: [],
    });
    expect((await setMatchStart(INITIAL, formFor())).error).toBeNull();
    expect(mocks.setMatchStartAtomicallyV2).toHaveBeenCalledTimes(1);
    expect(mocks.setMatchStartAtomicallyV2.mock.calls[0][3].id).toBe(MATCH_ID);
  });
});

describe('setMatchStart RPC outcomes', () => {
  it.each([
    ['not_published', NOT_PUBLISHED_ERROR], ['stale_revision', MOVED], ['stale_target', MOVED],
    ['not_startable', '無法開始這場比賽。請重新整理確認狀態。'],
    ['not_undoable', '這場比賽已有比分，無法復原為待賽，請用記分卡更正。'],
    ['unsupported_config', '這個階段的計分設定不允許從 0 : 0 開始。請重新整理並檢查賽制。'],
    ['unsupported_graph', '目前的淘汰賽結構無法安全開始這場比賽。請重新整理並檢查賽程。'],
    ['unknown', UNKNOWN_START_ERROR], ['not_owner', GENERIC], ['invalid_payload', GENERIC],
    ['invalid_transaction_state', GENERIC], ['court_disabled', COURT_DISABLED_ERROR],
  ])('maps %s to the approved message without retrying or revalidating', async (code, error) => {
    mocks.setMatchStartAtomicallyV2.mockResolvedValue({ ok: false, code });
    expect(await setMatchStart(INITIAL, formFor())).toEqual(failed(error));
    expect(mocks.setMatchStartAtomicallyV2).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('starts through one RPC with trusted scope after a stable revision sandwich', async () => {
    expect(await setMatchStart(INITIAL, formFor())).toEqual({
      error: null, savedAt: expect.any(Number), matchId: MATCH_ID,
      actualStartedAt: STARTED_AT, revision: 8,
    });
    expect(mocks.order).toEqual(['auth', 'owner', 'revision', 'stages', 'matches', 'revision', 'write']);
    expect(mocks.setMatchStartAtomicallyV2).toHaveBeenCalledExactlyOnceWith(TOURNAMENT, 7, 'start', {
      id: MATCH_ID, tournamentId: TOURNAMENT, divisionId: DIVISION,
      stageId: STAGE_ID, matchKey: MATCH.matchKey, teamAId: TEAM_A, teamBId: TEAM_B,
      scoreA: null, scoreB: null, endScores: null, status: 'pending', actualStartedAt: null,
    });
    expect(mocks.revalidatePath.mock.calls).toEqual(
      ['standings', 'schedule', 'bracket'].map((route) => [`/t/${TOURNAMENT}/${route}`]),
    );
  });

  it('treats an absent optional timestamp on an older record as null', async () => {
    const legacy = { ...MATCH };
    delete legacy.actualStartedAt;
    mocks.listScoredMatches.mockResolvedValue([legacy]);
    expect((await setMatchStart(INITIAL, formFor('start', legacy))).error).toBeNull();
    expect(mocks.setMatchStartAtomicallyV2.mock.calls[0][3].actualStartedAt).toBeNull();
  });

  it.each([STARTED_AT, '2026-10-03T10:11:12.12345678901234+08:00'])
  ('undoes using the original expected timestamp %s and revalidates the same four paths', async (timestamp) => {
    const playing: ScoredMatchRecord = {
      ...MATCH, status: 'playing', scoreA: 0, scoreB: 0, actualStartedAt: timestamp,
    };
    mocks.listScoredMatches.mockResolvedValue([playing]);
    expect(await setMatchStart(INITIAL, formFor('undo', playing))).toEqual({
      error: null, savedAt: expect.any(Number), matchId: MATCH_ID, actualStartedAt: null, revision: 8,
    });
    expect(mocks.setMatchStartAtomicallyV2).toHaveBeenCalledExactlyOnceWith(TOURNAMENT, 7, 'undo', {
      id: MATCH_ID, tournamentId: TOURNAMENT, divisionId: DIVISION,
      stageId: STAGE_ID, matchKey: MATCH.matchKey, teamAId: TEAM_A, teamBId: TEAM_B,
      scoreA: 0, scoreB: 0, endScores: null, status: 'playing', actualStartedAt: timestamp,
    });
    expect(mocks.planPropagation).not.toHaveBeenCalled();
    expect(mocks.revalidatePath.mock.calls).toEqual(
      ['standings', 'schedule', 'bracket'].map((route) => [`/t/${TOURNAMENT}/${route}`]),
    );
  });

  it('leaves an undo race to the atomic RPC and returns its approved refusal', async () => {
    const scored: ScoredMatchRecord = {
      ...MATCH, status: 'playing', scoreA: 1, scoreB: 0, actualStartedAt: STARTED_AT,
    };
    mocks.listScoredMatches.mockResolvedValue([scored]);
    mocks.setMatchStartAtomicallyV2.mockResolvedValue({ ok: false, code: 'not_undoable' });
    expect(await setMatchStart(INITIAL, formFor('undo', scored))).toEqual(
      failed('這場比賽已有比分，無法復原為待賽，請用記分卡更正。'),
    );
    expect(mocks.setMatchStartAtomicallyV2).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe('startAllMatches', () => {
  const matches = [1, 2, 3, 4].map((n) => ({
    ...MATCH,
    id: `70000000-0000-4000-8000-00000000000${n}`,
    matchKey: `rr:r1:m${n}`,
    courtNo: n,
  }));

  function installBatch(failedId?: string) {
    let rows = matches.map((match) => ({ ...match }));
    let revision = 7;
    mocks.listScoredMatches.mockImplementation(async () => rows);
    mocks.readScheduleRevision.mockImplementation(async () => revision);
    mocks.setMatchStartAtomicallyV2.mockImplementation(async (_id, before, action, expected) => {
      expect(before).toBe(revision);
      expect(action).toBe('start');
      if (expected.id === failedId) return { ok: false, code: 'court_disabled' };
      rows = rows.map((match) => match.id === expected.id
        ? { ...match, status: 'playing', actualStartedAt: STARTED_AT, scoreA: 0, scoreB: 0 }
        : match);
      return { ok: true, code: 'applied', action, revision: ++revision, actualStartedAt: STARTED_AT };
    });
    return matches.map((match) => formFor('start', match));
  }

  it('starts every submitted match in order and invalidates once for the batch', async () => {
    const forms = installBatch();
    const result = await startAllMatches(TOURNAMENT, forms);
    expect(result).toEqual({
      started: matches.map((match, i) => ({ matchId: match.id, actualStartedAt: STARTED_AT, revision: 8 + i })),
      failed: null,
    });
    expect(mocks.requireUser).toHaveBeenCalledOnce();
    expect(mocks.getTournamentDetail).toHaveBeenCalledOnce();
    expect(mocks.revalidatePath.mock.calls).toEqual([[`/board/${TOURNAMENT}`], ...['standings', 'schedule', 'bracket'].map((path) => [`/t/${TOURNAMENT}/${path}`])]);
  });

  it('stops at the third failure and returns the two starts before it', async () => {
    const forms = installBatch(matches[2].id);
    const result = await startAllMatches(TOURNAMENT, forms);
    expect(result.started.map(({ matchId }) => matchId)).toEqual(matches.slice(0, 2).map(({ id }) => id));
    expect(result.failed).toEqual({ matchId: matches[2].id, error: COURT_DISABLED_ERROR });
    expect(mocks.setMatchStartAtomicallyV2).toHaveBeenCalledTimes(3);
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(4);
  });

  it('rejects a repeated submission before rewriting a started match', async () => {
    const forms = installBatch();
    await startAllMatches(TOURNAMENT, forms);
    const repeated = await startAllMatches(TOURNAMENT, forms);
    expect(repeated).toEqual({ started: [], failed: { matchId: matches[0].id, error: MOVED } });
    expect(mocks.setMatchStartAtomicallyV2).toHaveBeenCalledTimes(4);
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(5);
  });
});
