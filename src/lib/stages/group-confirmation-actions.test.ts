vi.mock('@/lib/stages/manual-rankings', () => ({ listManualRankings: vi.fn(async () => []) }));
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
const m = vi.hoisted(() => ({ auth: vi.fn(), detail: vi.fn(), stages: vi.fn(), matches: vi.fn(), entries: vi.fn(), teams: vi.fn(), revision: vi.fn(), records: vi.fn(), write: vi.fn(), correct: vi.fn(), rollback: vi.fn(), apply: vi.fn(), override: vi.fn(), revert: vi.fn(), preview: vi.fn(), correctAt: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: m.auth }));
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: m.detail, listTeams: m.teams, listTeamsForDivision: m.teams, listDivisionTargets: async () => [{ id: board.stages[0].divisionId }] }));
vi.mock('@/lib/stages/repository', () => ({ listStages: m.stages, listStagesForDivision: m.stages, listScoredMatches: m.matches, listMatchesForDivision: m.matches, listStageEntries: m.entries, listStageEntriesForDivision: m.entries, readScheduleRevision: m.revision, readCurrentAdvancementSnapshot: async () => null, readWithdrawnAdvancementSnapshot: async () => null, correctMatchScoreAtomicallyV2: m.correct, rollbackCorrectMatchScore: m.rollback, applyAdvancementAtomically: m.apply, previewScoreAdvancement: m.preview, correctMatchScoreAtRevision: m.correctAt }));
vi.mock('@/lib/stages/tie-resolutions', () => ({ listTieResolutions: async () => [] }));
vi.mock('@/lib/stages/group-confirmations', () => ({ listGroupConfirmations: m.records, writeGroupConfirmation: m.write }));
vi.mock('@/lib/stages/advancement-overrides', () => ({ listAdvancementOverrides: async () => [], overrideAdvancementAtomically: m.override, revertAdvancementOverrideAtomically: m.revert }));
vi.mock('@/lib/stages/draw.server', () => ({ cryptoRng: () => () => 0.5 }));
vi.mock('@/lib/teams/withdrawal-sweep', () => ({ sweepAfterWrite: vi.fn() }));
vi.mock('@/lib/calls/repository', () => ({}));
import { confirmGroup, unconfirmGroup } from '@/app/(board)/board/[id]/confirmation-actions';
import { advanceToNextStage } from '@/app/(app)/t/[id]/standings/actions';
import { recordAdvancementOverride, revertAdvancementOverride } from '@/app/(app)/t/[id]/standings/override-actions';
import { saveScore } from '@/app/(app)/t/[id]/scoring/actions';
import { rollbackBoardScore } from '@/app/(board)/board/[id]/actions';
import { rrConfirmationFixture, swissConfirmationFixture, gdeConfirmationFixture, uuidFixture, confirmedRecords } from './group-confirmation-fixture';
import type { PublicBoardSnapshot } from '@/lib/public/contract/to-v1';
import { confirmationGroups, CONFIRMATION_SUBMITTED } from './group-confirmation';
import { confirmationError, readConfirmationResult, type ConfirmationStatus } from './group-confirmation-records';
import { rankBlockedMessage } from '@/lib/board/rank-confirm';
let board: PublicBoardSnapshot;
const initial = { error: null, savedAt: null, advanced: 0 };
beforeEach(() => {
  vi.resetAllMocks(); board = uuidFixture(rrConfirmationFixture(2));
  m.auth.mockResolvedValue({ id: 'owner' }); m.detail.mockResolvedValue({ id: board.tournament.id });
  m.stages.mockImplementation(async () => board.stages); m.matches.mockImplementation(async () => board.matches.map(match => ({ ...match, endScores: null })));
  m.entries.mockImplementation(async () => board.entries); m.teams.mockImplementation(async () => board.teams);
  m.records.mockImplementation(async () => board.groupConfirmations ?? []); m.revision.mockResolvedValue(7); m.write.mockResolvedValue({ status: 'ok', revision: 8 });
  m.correctAt.mockResolvedValue({ ok: true, revision: 8 });
  m.preview.mockResolvedValue({ ok: true, revision: 7, receivingFormat: null, blocked: [], truncated: false, swaps: [], relabeled: false });
  m.rollback.mockImplementation(async (_t, _e, _n, options) => options.preview ? { ok: true, code: 'preview', revision: 7, voids: [], moved: [] } : { ok: true, code: 'applied', revision: 8, voidedCount: 0, updatedMatchCount: 0 });
});
function form(groupNo = 1) {
  const f = new FormData(); for (const [k, v] of Object.entries({ tournamentId: board.tournament.id, divisionId: board.stages[0].divisionId, stageId: board.stages[0].id, groupNo: String(groupNo), schedule_revision: '7' })) f.set(k, v); return f;
}
function submit() { board.groupConfirmations = confirmedRecords(board); board.entries.push({ ...board.entries[0], stageId: board.stages[1].id }); }
function scoreForm(a: number, b: number) {
  const match = board.matches[0]; const f = form();
  for (const [k, v] of Object.entries({ matchId: match.id, expectedScoreA: String(match.scoreA), expectedScoreB: String(match.scoreB), expectedStatus: match.status, expectedRevision: '7', expectedStageId: match.stageId, expectedMatchKey: match.matchKey, expectedTeamAId: match.teamAId!, expectedTeamBId: match.teamBId!, expectedEndScores: 'null', expectedStartedAt: match.actualStartedAt ?? '', scoreA: String(a), scoreB: String(b), finish: '1' })) f.set(k, v);
  return f;
}
describe('confirmation writes and status contract', () => {
  it.each([['RR', () => rrConfirmationFixture(2), 1], ['Swiss', swissConfirmationFixture, 0], ['GDE', () => gdeConfirmationFixture(6, 5, 'tie'), 1]] as const)('%s confirms the real engine range', async (_name, make, groupNo) => {
    board = uuidFixture(make());
    expect((await confirmGroup(null, form(groupNo))).error).toBeNull();
    expect(m.write).toHaveBeenCalledWith(board.tournament.id, 7, board.stages[0].id, groupNo, confirmationGroups(board.stages[0], board)[0].ranking);
  });
  it('cancels using the user revision and never accepts caller ranking', async () => {
    const f = form(); f.set('ranking', '[]'); await unconfirmGroup(null, f);
    expect(m.write).toHaveBeenCalledWith(board.tournament.id, 7, board.stages[0].id, 1, null);
  });
  it.each(['not_found', 'stale_revision', 'invalid_transaction_state', 'not_published', 'invalid_format', 'invalid_group', 'invalid_ranking', 'advancement_submitted', 'unknown'] as ConfirmationStatus[])('handles %s without success', async status => {
    m.write.mockResolvedValue({ status });
    expect(await confirmGroup(null, form())).toMatchObject({ error: confirmationError(status), savedAt: null });
    expect(readConfirmationResult({ status }, 7).status).toBe(status);
  });
  it('requires exactly one revision bump', () => {
    expect(readConfirmationResult({ status: 'ok', revision: 8 }, 7)).toEqual({ status: 'ok', revision: 8 });
    for (const raw of [null, { ok: true, revision: 8 }, { status: 'ok' }, { status: 'ok', revision: 7 }, { status: 'ok', revision: 9 }]) expect(readConfirmationResult(raw, 7).status).toBe('unknown');
  });
  it('rejects nonowner, invalid group, incomplete matches, boundary ties and stale snapshots without writes', async () => {
    m.detail.mockResolvedValueOnce(null); expect((await confirmGroup(null, form())).error).not.toBeNull();
    expect((await confirmGroup(null, form(9))).error).not.toBeNull();
    board.matches[0].status = 'pending'; expect((await confirmGroup(null, form())).error).not.toBeNull();
    board.matches[0].status = 'done'; board.matches[0].scoreA = board.matches[0].scoreB = 5;
    expect((await confirmGroup(null, form())).error).not.toBeNull();
    m.revision.mockResolvedValueOnce(7).mockResolvedValueOnce(8); expect((await confirmGroup(null, form())).error).not.toBeNull();
    expect(m.write).not.toHaveBeenCalled();
  });
  it('freezes both confirmation writes after send', async () => {
    submit(); for (const action of [confirmGroup, unconfirmGroup]) expect((await action(null, form())).error).toBe(CONFIRMATION_SUBMITTED);
    expect(m.write).not.toHaveBeenCalled();
  });
});
describe('all advancement entrypoints enforce confirmation before writing', () => {
  it.each([advanceToNextStage, recordAdvancementOverride, revertAdvancementOverride])('%s refuses missing and invalidated groups', async action => {
    for (const records of [[], confirmedRecords(board)]) {
      board.groupConfirmations = records;
      if (records.length) board.matches[0].scoreA = 1;
      const result = await action(initial, form()); expect(result.error).toContain('還有小組沒確認名次：A 組'); expect(result.savedAt).toBeNull();
    }
    for (const write of [m.apply, m.override, m.revert]) expect(write).not.toHaveBeenCalled();
  });
});
describe('result actions enforce the shared ranking guard before score writes', () => {
  it.each([[5, 13, true], [13, 7, false]] as const)('saveScore %i:%i blocked=%s', async (a, b, blocked) => {
    submit(); const result = await saveScore(initial, scoreForm(a, b));
    // K5 (5:13): the ranking change asks for confirmation instead of an error; nothing is saved.
    expect(result.error).toBeNull();
    expect(result.savedAt === null).toBe(blocked);
    expect(result.confirm ?? null).toEqual(blocked ? { revision: 7, groups: ['A 組'], swaps: [], relabeled: false } : null);
    // K6 (13:7): the save is bound to the server-read revision; V2 is never called.
    expect(m.correct).not.toHaveBeenCalled();
    expect(m.correctAt).toHaveBeenCalledTimes(blocked ? 0 : 1);
    if (!blocked) expect(m.correctAt.mock.calls[0][1]).toBe(7);
    if (blocked) {
      const f = scoreForm(a, b); f.set('rankingConfirmed', '7');
      const confirmed = await saveScore(initial, f);
      expect(confirmed.error).toBeNull(); expect(confirmed.savedAt).not.toBeNull();
      expect(m.correctAt).toHaveBeenCalledOnce(); expect(m.correctAt.mock.calls[0][1]).toBe(7);
      expect(m.correct).not.toHaveBeenCalled();
    }
  });
  it.each([[5, 13, true], [13, 7, false]] as const)('rollback %i:%i blocked=%s', async (scoreA, scoreB, blocked) => {
    submit(); const match = board.matches[0];
    const expected = { ...match, teamAId: match.teamAId!, teamBId: match.teamBId!, endScores: null, actualStartedAt: match.actualStartedAt ?? null, tournamentId: board.tournament.id, divisionId: board.stages[0].divisionId };
    const result = await rollbackBoardScore(board.tournament.id, expected, { scoreA, scoreB, endScores: null, status: 'done' }, { preview: false, expectedRevision: 7, confirm: [] });
    expect(result.ok).toBe(!blocked); expect(m.rollback.mock.calls.filter(c => !c[3].preview)).toHaveLength(blocked ? 0 : 1);
  });
});

it('keeps started downstream matches ahead of the new ranking-change message', async () => {
  submit(); const source = board.matches[0];
  board.matches.push({ ...source, id: 'started-later', stageId: board.stages[1].id, matchKey: 'se:r1:m1', status: 'playing', scoreA: 1, scoreB: 0 });
  // K0-c: the dry run names the started receiving match, as the database would.
  m.preview.mockResolvedValue({ ok: true, revision: 7, receivingFormat: 'single_elim', blocked: [{ stageId: board.stages[1].id, matchId: 'started-later', matchKey: 'se:r1:m1', matchNo: null }], truncated: false, swaps: [], relabeled: false });
  const result = await saveScore(initial, scoreForm(5, 13));
  expect(result.error).toContain(rankBlockedMessage([{ stageName: board.stages[1].name, matchKey: 'se:r1:m1', matchNo: source.matchNo ?? null, teamA: '隊伍 1', teamB: '隊伍 2' }], false)); expect(result.error).not.toContain('A 組的名次會改變'); expect(m.correct).not.toHaveBeenCalled();
  expect(m.correctAt).not.toHaveBeenCalled(); expect(result.confirm).toBeUndefined();
});
it('detects revision changes while reading confirmations before sending', async () => {
  board.groupConfirmations = confirmedRecords(board);
  m.revision.mockResolvedValueOnce(7).mockResolvedValueOnce(7).mockResolvedValueOnce(8);
  expect((await advanceToNextStage(initial, form())).error).not.toBeNull(); expect(m.apply).not.toHaveBeenCalled();
});

// G5 reuses the authenticated, revision-guarded action without trusting caller ranks.
it.each(['single_elim', 'double_elim'] as const)('G5 %s confirms and cancels only the last stage', async format => {
  const { finalConfirmationFixture } = await import('./final-confirmation-fixture');
  board = uuidFixture(finalConfirmationFixture(format));
  const stage = board.stages[0];
  expect((await confirmGroup(null, form(0))).error).toBeNull();
  expect(m.write).toHaveBeenLastCalledWith(board.tournament.id, 7, stage.id, 0, confirmationGroups(stage, board)[0].ranking);
  expect((await unconfirmGroup(null, form(0))).error).toBeNull();
  expect(m.write).toHaveBeenLastCalledWith(board.tournament.id, 7, stage.id, 0, null);
  m.write.mockClear();
  board.matches = uuidFixture(finalConfirmationFixture(format, false)).matches;
  expect((await confirmGroup(null, form(0))).error).not.toBeNull();
  board.stages.push({ ...stage, id: 'later', stageOrder: stage.stageOrder + 1 });
  for (const action of [confirmGroup, unconfirmGroup]) expect((await action(null, form(0))).error).not.toBeNull();
  expect(m.write).not.toHaveBeenCalled();
});
it.each(['single_elim', 'double_elim'] as const)('G5 %s advancement needs no confirmation', async format => {
  const { finalConfirmationFixture } = await import('./final-confirmation-fixture');
  board = uuidFixture(finalConfirmationFixture(format));
  const stage = board.stages[0]; stage.config.advanceCount = 2;
  const target = { ...stage, id: '00000000-0000-4000-8000-999999999999', name: '決賽', stageOrder: stage.stageOrder + 1, format: 'single_elim' as const, config: { ...stage.config, format: 'single_elim' as const, advanceCount: null } };
  board.stages.push(target);
  board.matches.push({ ...board.matches[0], id: 'target-match', stageId: target.id, matchKey: 'se:r1:m1', teamAId: null, teamBId: null, scoreA: null, scoreB: null, status: 'pending', actualStartedAt: null });
  board.groupConfirmations = [];
  m.apply.mockResolvedValue({ ok: true, revision: 8 });
  const result = await advanceToNextStage(initial, form(0));
  expect(result.error).toBeNull();
  expect(m.apply).toHaveBeenCalledOnce();
});


it('seeding ties refuse confirmation and block previously confirmed advancement without writes', async () => {
  const { seedingTieFixture } = await import('./tie-seeding-fixture');
  board = uuidFixture(seedingTieFixture());
  expect((await confirmGroup(null, form(0))).error).not.toBeNull();
  expect(m.write).not.toHaveBeenCalled();
  board.groupConfirmations = confirmedRecords(board);
  expect((await advanceToNextStage(initial, form(0))).error).toBe('排名還有名次並列沒處理');
  expect(m.apply).not.toHaveBeenCalled();
});
