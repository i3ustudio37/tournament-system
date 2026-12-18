import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boardFixture } from '@/app/style-check/board/fixture';
import { defaultStageConfig } from '@/lib/stages/config';
import { emptyStartState } from '@/app/(app)/t/[id]/scoring/expectation';
import { COURT_DISABLED_ERROR, MOVED_ERROR, NOT_STARTABLE_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { applyCallsForm, moveCalledForm, startBatchForm, startForm } from './forms';
import type { BoardData, BoardMatch } from './model';
import type { LiveBufferConfirmation } from './live-buffer';

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(), detail: vi.fn(), revision: vi.fn(), read: vi.fn(),
  apply: vi.fn(), start: vi.fn(), batchStart: vi.fn(), legacyStart: vi.fn(), matches: vi.fn(),
  calls: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: mocks.detail, listTeams: vi.fn(async () => []) }));
vi.mock('@/lib/stages/repository', () => ({
  readScheduleRevision: mocks.revision,
  correctMatchScoreAtomicallyV2: vi.fn(),
  listScoredMatches: mocks.matches,
  listStages: async () => [{ id: stageId, divisionId, config: defaultStageConfig('round_robin'), format: 'round_robin', stageOrder: 1 }],
  listStageEntries: vi.fn(async () => []),
  setMatchStartAtomically: mocks.batchStart,
  setMatchStartAtomicallyV2: mocks.legacyStart,
}));
vi.mock('@/lib/calls/repository', () => ({ applyMatchCalls: mocks.apply, listMatchCalls: mocks.calls }));
vi.mock('@/lib/board/live-buffer-repository', () => ({ readLiveBufferContext: mocks.read }));
vi.mock('@/lib/stages/group-confirmation-guard', () => ({ scoreConfirmationGuard: vi.fn() }));
vi.mock('@/lib/teams/withdrawal-sweep', () => ({ sweepAfterWrite: vi.fn() }));

import { applyCalls, startBoardMatch, startBoardMatches } from '@/app/(board)/board/[id]/actions';
import { setMatchStart } from '@/app/(app)/t/[id]/scoring/actions';

function uuid(n: number) { return `a511c000-0000-4000-8000-${String(n).padStart(12, '0')}`; }

const tournamentId = uuid(1);
const divisionId = uuid(2);
const stageId = uuid(3);
const firstId = uuid(11);
const secondId = uuid(12);
const movedId = uuid(13);
const teamAId = uuid(21);
const teamBId = uuid(22);
const teamCId = uuid(23);
const revision = 23;
const batchId = uuid(41);
const actualCall = { matchId: firstId, courtNo: 1, batchId };
const now = '2026-12-06T15:05:00.000Z';
const fixture = boardFixture(8);
const base = fixture.matches.find(({ boardStatus }) => boardStatus === 'no')!;
const first: BoardMatch = { ...base, id: firstId, court: 1, divisionId, stageId, matchKey: 'rr:g1:r1:m1',
  teamAId, teamBId, scoreA: null, scoreB: null, endScores: null, status: 'pending',
  actualStartedAt: null, boardStatus: 'no', allowedCourts: [1, 2, 3, 4], availability: { kind: 'ready' } };
const second: BoardMatch = { ...first, id: secondId, court: 2, matchKey: 'rr:g1:r1:m2', teamAId: teamCId, teamBId: uuid(24) };
const moved: BoardMatch = { ...first, id: movedId, court: 3, matchKey: 'rr:g1:r1:m3', teamAId: uuid(25), teamBId: uuid(26), boardStatus: 'wt' };
const previous = { id: uuid(31), stageId, teamAId, teamBId: uuid(27), matchNo: 4,
  actualFinishedAt: '2026-12-06T15:00:00.000Z', bufferMinutes: 10 };
const names = new Map([[teamAId, '甲隊'], [teamCId, '丙隊']]);
const message = '甲隊在第 4 場後休息不足，最早 23:10 可開始';

function context(matches: BoardMatch[], finished = [previous], calls: NonNullable<BoardData['courtMove']>['calls'] = []) {
  const board: BoardData = { ...fixture, tournamentId, revision, published: true, matches, courtMove: { matches: [], calls } };
  return { board, finished, teamNames: names };
}

function callForm(matchId = firstId, warningKey?: string, courtNo = 1) {
  const form = applyCallsForm(tournamentId, { calls: [{ match_id: matchId, court_no: courtNo }], moves: [] });
  if (warningKey !== undefined) form.set('warningKey', warningKey);
  return form;
}
function boardStart(warningKey?: string, target = first) {
  return startBoardMatch(emptyStartState(), startForm(tournamentId, revision, target), warningKey);
}
function boardBatch(warningKey?: string, targets = [first, second]) {
  return startBoardMatches(startBatchForm(tournamentId, revision, targets, warningKey));
}

function loadCalledMatches(finished = [previous], calls = [actualCall, { ...actualCall, matchId: secondId, courtNo: 2 }]) {
  mocks.read.mockResolvedValue(context([{ ...first, boardStatus: 'wt' }, { ...second, boardStatus: 'wt' }], finished, calls));
}

async function warningFor(result: Promise<unknown>) {
  const warning = await result as LiveBufferConfirmation;
  expect(warning).toMatchObject({ status: 'needs_confirmation', revision });
  expect(warning.warningKey).toEqual(expect.any(String));
  return warning;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
  mocks.requireUser.mockResolvedValue({ id: 'owner' });
  mocks.detail.mockResolvedValue({ id: tournamentId });
  mocks.revision.mockResolvedValue(revision);
  mocks.read.mockResolvedValue(context([first, second, moved]));
  mocks.apply.mockResolvedValue({ ok: true, revision: revision + 1 });
  mocks.calls.mockResolvedValue([actualCall]);
  mocks.legacyStart.mockReset().mockResolvedValue({ ok: true, revision: revision + 1, actualStartedAt: now });
  mocks.start.mockResolvedValue({ ok: true, revision: revision + 1, actualStartedAt: now });
  mocks.batchStart.mockImplementation((...args) => mocks.start(...args));
  mocks.matches.mockResolvedValue([first, second, moved].map((match) => ({ ...match, courtNo: match.court })));
});
afterEach(() => vi.useRealTimers());

describe('board call rest confirmation', () => {
  it('calls once when the operator confirms the same action', async () => {
    const { warningKey, warnings } = await warningFor(applyCalls(callForm()));
    expect(warnings).toEqual([{ kind: 'team_buffer', targetId: firstId, teamId: teamAId, message,
      earliestStartAt: '2026-12-06T15:10:00.000Z', previousMatchId: previous.id, previousFinishedAt: previous.actualFinishedAt }]);
    expect(mocks.apply).not.toHaveBeenCalled();
    mocks.revision.mockResolvedValueOnce(revision).mockResolvedValue(revision + 1);
    expect(await applyCalls(callForm(firstId, warningKey))).toEqual({ ok: true, revision: revision + 1,
      restConfirmed: true, batches: [{ matchId: firstId, batchId }] });
    expect(mocks.calls).toHaveBeenCalledExactlyOnceWith(tournamentId);
    expect(mocks.apply).toHaveBeenCalledExactlyOnceWith(tournamentId, revision, [{ matchId: firstId, courtNo: 1 }], []);
  });

  it.each(['before read', 'after read', 'read failed', 'wrong court'])('returns plain success if confirmation metadata fails (%s)', async (failure) => {
    const { warningKey } = await warningFor(applyCalls(callForm()));
    mocks.revision.mockResolvedValueOnce(revision)
      .mockResolvedValueOnce(failure === 'before read' ? revision + 2 : revision + 1)
      .mockResolvedValue(failure === 'after read' ? revision + 2 : revision + 1);
    if (failure === 'read failed') mocks.calls.mockRejectedValueOnce(new Error('calls unavailable'));
    if (failure === 'wrong court') mocks.calls.mockResolvedValueOnce([{ ...actualCall, courtNo: 4 }]);
    expect(await applyCalls(callForm(firstId, warningKey))).toEqual({ ok: true, revision: revision + 1 });
    if (failure === 'before read') expect(mocks.calls).not.toHaveBeenCalled();
    else expect(mocks.calls).toHaveBeenCalledOnce();
  });

  it('returns no metadata without a verified key even if the post-write revision matches', async () => {
    mocks.read.mockResolvedValue(context([first], []));
    mocks.revision.mockResolvedValueOnce(revision).mockResolvedValue(revision + 1);
    expect(await applyCalls(callForm())).toEqual({ ok: true, revision: revision + 1 });
    expect(mocks.calls).not.toHaveBeenCalled();

    mocks.read.mockResolvedValue(context([first]));
    mocks.revision.mockResolvedValueOnce(revision);
    await warningFor(applyCalls(callForm(firstId, 'wrong-key')));
    expect(mocks.apply).toHaveBeenCalledOnce();
    expect(mocks.calls).not.toHaveBeenCalled();
  });

  it('keeps the call warning key independent of the call batch ID', async () => {
    mocks.read.mockResolvedValue(context([first, moved], [previous], [{ matchId: movedId, courtNo: 3, batchId }]));
    const { warningKey } = await warningFor(applyCalls(callForm()));
    mocks.read.mockResolvedValue(context([first, moved], [previous], [{ matchId: movedId, courtNo: 3, batchId: uuid(42) }]));
    expect((await warningFor(applyCalls(callForm()))).warningKey).toBe(warningKey);
  });

  it('reconfirms when the prior match finishes again', async () => {
    const { warningKey } = await warningFor(applyCalls(callForm()));
    mocks.read.mockResolvedValue(context([first, second, moved], [{ ...previous, actualFinishedAt: '2026-12-06T15:04:00Z' }]));
    expect((await warningFor(applyCalls(callForm(firstId, warningKey)))).warningKey).not.toBe(warningKey);
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it.each(['target', 'team', 'court'])('reconfirms a changed %s', async (change) => {
    const { warningKey } = await warningFor(applyCalls(callForm()));
    const target = change === 'team' ? { ...first, teamBId: uuid(29) } : first;
    const otherTarget = { ...target, id: secondId, court: 2, matchKey: second.matchKey };
    mocks.read.mockResolvedValue(context([target, otherTarget, moved]));
    expect((await warningFor(applyCalls(callForm(change === 'target' ? secondId : firstId, warningKey, change === 'court' ? 4 : 1)))).warningKey).not.toBe(warningKey);
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it('allows an expired warning to be resubmitted', async () => {
    const { warningKey } = await warningFor(applyCalls(callForm()));
    vi.setSystemTime(new Date('2026-12-06T15:10:00Z'));
    expect(await applyCalls(callForm(firstId, warningKey))).toEqual({ ok: true, revision: revision + 1 });
    expect(mocks.apply).toHaveBeenCalledOnce();
    expect(mocks.calls).not.toHaveBeenCalled();
  });

  it('previews every new call and keeps an accompanying swap atomic', async () => {
    const form = applyCallsForm(tournamentId, { calls: [{ match_id: firstId, court_no: 3 }, { match_id: secondId, court_no: 2 }], moves: [{ match_id: movedId, court_no: 1 }] });
    mocks.read.mockResolvedValue(context([first, second, moved], [previous, { ...previous, id: uuid(32), matchNo: 6, teamAId: teamCId }]));
    const { warningKey, warnings } = await warningFor(applyCalls(form));
    expect(warnings.map(({ message }) => message)).toEqual([message, '丙隊在第 6 場後休息不足，最早 23:10 可開始']);
    expect(mocks.apply).not.toHaveBeenCalled();
    form.set('warningKey', warningKey);
    mocks.revision.mockResolvedValueOnce(revision).mockResolvedValue(revision + 1);
    mocks.calls.mockResolvedValue([{ ...actualCall, courtNo: 3 }, { matchId: secondId, courtNo: 2, batchId }]);
    expect(await applyCalls(form)).toEqual({ ok: true, revision: revision + 1, restConfirmed: true,
      batches: [{ matchId: firstId, batchId }, { matchId: secondId, batchId }] });
    expect(mocks.apply).toHaveBeenCalledExactlyOnceWith(tournamentId, revision,
      [{ matchId: firstId, courtNo: 3 }, { matchId: secondId, courtNo: 2 }], [{ matchId: movedId, courtNo: 1 }]);
  });

  it('keeps a court blocker ahead of the warning', async () => {
    const failure = { ok: false, code: 'conflicts', conflicts: [{ kind: 'call', matchId: firstId, courtNo: 3, reasons: ['court_busy'] }] };
    mocks.apply.mockResolvedValue(failure);
    expect(await applyCalls(callForm(firstId, undefined, 3))).toEqual(failure);
    expect(mocks.apply).toHaveBeenCalledOnce();
  });

  it('keeps moves-only results and skips the private read even during the buffer', async () => {
    expect(await applyCalls(moveCalledForm(tournamentId, firstId, 4))).toEqual({ ok: true, revision: revision + 1 });
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.apply).toHaveBeenCalledOnce();
  });

  it.each(['rejection', 'malformed data'])('permits the original call write on preview %s', async (failure) => {
    if (failure === 'rejection') mocks.read.mockRejectedValue(new Error('test-only read failure'));
    else mocks.read.mockResolvedValue(context([first], [{ ...previous, actualFinishedAt: 'invalid' }]));
    expect(await applyCalls(callForm())).toEqual({ ok: true, revision: revision + 1 });
    expect(mocks.apply).toHaveBeenCalledOnce();
  });
});

describe('board start rest confirmation', () => {
  beforeEach(() => {
    loadCalledMatches();
    // Count board writes through either RPC for the shared confirmation assertions.
    mocks.legacyStart.mockImplementation((...args) => mocks.start(...args));
  });

  it('starts through V2 exactly once and returns the same state as the scoring action', async () => {
    loadCalledMatches([]);
    const result = await boardStart();
    expect(mocks.legacyStart).toHaveBeenCalledOnce();
    expect(mocks.batchStart).not.toHaveBeenCalled();
    const scoringResult = await setMatchStart(emptyStartState(), startForm(tournamentId, revision, first));
    expect(result).toEqual(scoringResult);
  });

  it('starts an unchanged match after the revision advances during the rest preview', async () => {
    mocks.read.mockImplementationOnce(async () => {
      mocks.revision.mockResolvedValue(revision + 1);
      return context([first], []);
    });
    mocks.legacyStart.mockResolvedValueOnce({ ok: true, revision: revision + 2, actualStartedAt: now });
    expect(await boardStart()).toEqual({
      error: null, savedAt: Date.now(), matchId: firstId, actualStartedAt: now, revision: revision + 2,
    });
    expect(mocks.legacyStart).toHaveBeenCalledExactlyOnceWith(tournamentId, revision + 1, 'start', expect.objectContaining({ id: firstId }));
    expect(mocks.batchStart).not.toHaveBeenCalled();
  });

  it('returns the V2 disabled-court error when the rest preview cannot be read', async () => {
    mocks.read.mockRejectedValueOnce(new Error('test-only read failure'));
    mocks.legacyStart.mockResolvedValueOnce({ ok: false, code: 'court_disabled' });
    expect(await boardStart()).toEqual(emptyStartState(COURT_DISABLED_ERROR));
    expect(mocks.legacyStart).toHaveBeenCalledOnce();
    expect(mocks.batchStart).not.toHaveBeenCalled();
  });

  it.each([true, false])('C14(b) uses the occupied court blocker when the board snapshot is available (%s)', async (snapshotAvailable) => {
    const playing: BoardMatch = { ...second, court: 1, status: 'playing', boardStatus: 'lv', actualStartedAt: now };
    mocks.matches.mockResolvedValue([first, playing].map((match) => ({ ...match, courtNo: match.court })));
    if (snapshotAvailable) mocks.read.mockResolvedValue(context([first, playing], []));
    else mocks.read.mockRejectedValueOnce(new Error('test-only read failure'));
    const result = await boardStart();
    if (snapshotAvailable) {
      expect(result).toEqual(emptyStartState(NOT_STARTABLE_ERROR));
      expect(mocks.legacyStart).not.toHaveBeenCalled();
    } else {
      expect(result).toMatchObject({ error: null, matchId: firstId });
      expect(mocks.legacyStart).toHaveBeenCalledOnce();
    }
  });

  it('previews before a single start and writes exactly once after confirmation', async () => {
    const { warningKey, warnings } = await warningFor(boardStart());
    expect(warnings).toMatchObject([{ previousMatchId: previous.id, previousFinishedAt: previous.actualFinishedAt,
      batchId, courtNo: actualCall.courtNo }]);
    expect(mocks.start).not.toHaveBeenCalled();
    expect(await boardStart(warningKey)).toMatchObject({ matchId: firstId, revision: revision + 1 });
    expect(mocks.start).toHaveBeenCalledOnce();
  });

  describe.each([['single', boardStart], ['batch', boardBatch]] as const)('%s start', (_, start) => {
    it.each(['batch', 'court'] as const)('refuses the first key if the call %s changes before resubmission', async (change) => {
      const firstWarning = await warningFor(start());
      const changedCall = change === 'batch' ? { ...actualCall, batchId: uuid(42) } : { ...actualCall, courtNo: 4 };
      loadCalledMatches([previous], [changedCall, { ...actualCall, matchId: secondId, courtNo: 2 }]);
      const newWarning = await warningFor(start(firstWarning.warningKey));
      expect(newWarning.warningKey).not.toBe(firstWarning.warningKey);
      expect(newWarning.warnings).toMatchObject([{ batchId: changedCall.batchId, courtNo: changedCall.courtNo }]);
      expect(mocks.start).not.toHaveBeenCalled();
    });
  });

  it('reconfirms after a later finish or a changed batch target', async () => {
    const { warningKey } = await warningFor(boardStart());
    loadCalledMatches([{ ...previous, actualFinishedAt: '2026-12-06T15:04:00Z' }]);
    const updated = await warningFor(boardStart(warningKey));
    expect(updated.warningKey).not.toBe(warningKey);
    expect((await warningFor(boardBatch(updated.warningKey))).warningKey).not.toBe(updated.warningKey);
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it.each(['match', 'team'])('requires a new single-start check after the target %s changes', async (change) => {
    const { warningKey } = await warningFor(boardStart());
    const target = change === 'match'
      ? { ...first, id: secondId, matchKey: second.matchKey, court: 2 }
      : { ...first, teamBId: uuid(29) };
    mocks.matches.mockResolvedValue([{ ...target, courtNo: target.court }]);
    mocks.read.mockResolvedValue(context([{ ...target, boardStatus: 'wt' }]));
    expect((await warningFor(boardStart(warningKey, target))).warningKey).not.toBe(warningKey);
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('clears warnings at expiry and keeps the start response', async () => {
    const { warningKey } = await warningFor(boardStart());
    vi.setSystemTime(new Date('2026-12-06T15:10:00Z'));
    expect(await boardStart(warningKey)).toEqual({
      error: null, savedAt: Date.now(), matchId: firstId, actualStartedAt: now, revision: revision + 1,
    });
    expect(mocks.start).toHaveBeenCalledOnce();
  });

  it('reports only completed starts when a different write invalidates the batch revision', async () => {
    // The last selected match needs a warning; the first must still wait.
    loadCalledMatches([{ ...previous, teamAId: teamCId }]);
    const { warningKey } = await warningFor(boardBatch());
    expect(mocks.start).not.toHaveBeenCalled();
    mocks.start.mockImplementationOnce(async () => {
      mocks.revision.mockResolvedValue(revision + 2);
      return { ok: true, revision: revision + 1, actualStartedAt: now };
    });
    expect(await boardBatch(warningKey)).toEqual({
      started: [{ matchId: firstId, actualStartedAt: now, revision: revision + 1 }],
      failed: { matchId: secondId, error: MOVED_ERROR },
    });
    expect(mocks.start).toHaveBeenCalledOnce();
  });

  it('uses each successful revision to CAS the next start', async () => {
    const { warningKey } = await warningFor(boardBatch());
    mocks.start.mockImplementationOnce(async () => {
      mocks.revision.mockResolvedValue(revision + 1);
      return { ok: true, revision: revision + 1, actualStartedAt: now };
    }).mockResolvedValueOnce({ ok: true, revision: revision + 2, actualStartedAt: now });
    expect(await boardBatch(warningKey)).toEqual({ started: [
      { matchId: firstId, actualStartedAt: now, revision: revision + 1 },
      { matchId: secondId, actualStartedAt: now, revision: revision + 2 },
    ], failed: null });
    expect(mocks.start.mock.calls.map(([, expectedRevision]) => expectedRevision)).toEqual([revision, revision + 1]);
  });

  it('returns the existing court-disabled error before any start writes', async () => {
    const blocked = context([first, second]);
    blocked.board.courts = [{ courtNo: 1, disabled: true }, { courtNo: 2, disabled: false }];
    mocks.read.mockResolvedValue(blocked);
    expect(await boardBatch()).toEqual({ started: [], failed: {
      matchId: firstId, error: '這個場地已停用，請改用別的場地。',
    } });
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('leaves the first eligible match untouched when a selected target is stale', async () => {
    expect(await boardBatch(undefined, [first, { ...second, teamAId: uuid(29) }])).toEqual({
      started: [], failed: { matchId: secondId, error: MOVED_ERROR },
    });
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it.each(['rejection', 'malformed data'])('permits the original board start write on preview %s', async (failure) => {
    if (failure === 'rejection') mocks.read.mockRejectedValue(new Error('test-only read failure'));
    else loadCalledMatches([{ ...previous, actualFinishedAt: 'invalid' }]);
    expect(await boardStart()).toEqual({
      error: null, savedAt: Date.now(), matchId: firstId, actualStartedAt: now, revision: revision + 1,
    });
    expect(mocks.start).toHaveBeenCalledOnce();
  });
});

describe('board batch start payload', () => {
  it.each([1, 3, 9])('starts all %i selected matches in order', async (count) => {
    const targets = Array.from({ length: count }, (_, index): BoardMatch => ({
      ...first, id: uuid(100 + index), court: index + 1, matchKey: `rr:g1:r1:m${index + 1}`,
      teamAId: uuid(200 + 2 * index), teamBId: uuid(201 + 2 * index),
    }));
    mocks.read.mockResolvedValue(context(targets, []));
    mocks.matches.mockResolvedValue(targets.map((match) => ({ ...match, courtNo: match.court })));
    mocks.batchStart.mockImplementation(async (_id, expectedRevision: number) => {
      const nextRevision = expectedRevision + 1;
      mocks.revision.mockResolvedValue(nextRevision);
      return { ok: true, revision: nextRevision, actualStartedAt: now };
    });

    expect(await boardBatch(undefined, targets)).toEqual({
      started: targets.map(({ id }, index) => ({ matchId: id, actualStartedAt: now, revision: revision + index + 1 })),
      failed: null,
    });
    expect(mocks.batchStart).toHaveBeenCalledTimes(count);
  });

  it('rejects an empty selection before writing', async () => {
    expect(await boardBatch(undefined, [])).toEqual({
      started: [], failed: { matchId: null, error: '無法儲存，請稍後再試。' },
    });
    expect(mocks.batchStart).not.toHaveBeenCalled();
  });

  it('rejects more than 64 matches before writing', async () => {
    const targets = Array.from({ length: 65 }, (_, index) => ({ ...first, id: uuid(100 + index) }));
    expect(await boardBatch(undefined, targets)).toEqual({
      started: [], failed: { matchId: null, error: '超過批次開賽上限，請減少選取場次再試。' },
    });
    expect(mocks.batchStart).not.toHaveBeenCalled();
  });

  it('rejects a JSON field over 128 KiB in UTF-8 before writing', async () => {
    const form = startBatchForm(tournamentId, revision, [{ ...first, matchKey: '場'.repeat(48_000) }]);
    expect(await startBoardMatches(form)).toEqual({
      started: [], failed: { matchId: null, error: '超過批次開賽上限，請減少選取場次再試。' },
    });
    expect(mocks.batchStart).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON before writing', async () => {
    const form = startBatchForm(tournamentId, revision, [first]);
    form.set('matches', '[{');
    expect(await startBoardMatches(form)).toEqual({
      started: [], failed: { matchId: null, error: '無法儲存，請稍後再試。' },
    });
    expect(mocks.batchStart).not.toHaveBeenCalled();
  });

  it('rejects a duplicate match before reading the live board or writing', async () => {
    const duplicate = { ...first, id: first.id.toUpperCase() };
    expect(await boardBatch(undefined, [first, duplicate])).toEqual({
      started: [], failed: { matchId: duplicate.id, error: NOT_STARTABLE_ERROR },
    });
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.batchStart).not.toHaveBeenCalled();
  });
});

describe('existing Scoring action callers', () => {
  it.each(['start', 'undo'] as const)('keeps organizer %s on the original RPC and response', async (intent) => {
    const target = intent === 'start' ? first : { ...first, status: 'playing' as const, scoreA: 0, scoreB: 0, actualStartedAt: now };
    mocks.matches.mockResolvedValue([{ ...target, courtNo: 1 }]);
    if (intent === 'undo') mocks.legacyStart.mockResolvedValue({ ok: true, revision: revision + 1, actualStartedAt: null });
    const form = startForm(tournamentId, revision, target);
    form.set('intent', intent);
    expect(await setMatchStart(emptyStartState(), form)).toEqual({
      error: null, savedAt: Date.now(), matchId: firstId, actualStartedAt: intent === 'start' ? now : null, revision: revision + 1,
    });
    expect(mocks.legacyStart).toHaveBeenCalledOnce();
    expect(mocks.read).not.toHaveBeenCalled();
  });
});
