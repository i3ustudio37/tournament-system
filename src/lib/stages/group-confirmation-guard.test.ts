import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
const m = vi.hoisted(() => ({
  auth: vi.fn(), detail: vi.fn(), stages: vi.fn(), matches: vi.fn(), entries: vi.fn(), teams: vi.fn(), revision: vi.fn(),
  records: vi.fn(), write: vi.fn(), correct: vi.fn(), correctAt: vi.fn(), preview: vi.fn(), client: vi.fn(), rollback: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: m.auth }));
vi.mock('@/lib/supabase/server', () => ({ createClient: m.client }));
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: m.detail, listTeams: m.teams }));
vi.mock('@/lib/stages/repository', () => ({
  listStages: m.stages, listScoredMatches: m.matches, listStageEntries: m.entries, readScheduleRevision: m.revision,
  rollbackCorrectMatchScore: m.rollback, correctMatchScoreAtomicallyV2: m.correct, correctMatchScoreAtRevision: m.correctAt, previewScoreAdvancement: m.preview,
}));
vi.mock('@/lib/stages/tie-resolutions', () => ({ listTieResolutions: async () => [] }));
vi.mock('@/lib/stages/manual-rankings', () => ({ listManualRankings: async () => [] }));
vi.mock('@/lib/stages/group-confirmations', () => ({ listGroupConfirmations: m.records, writeGroupConfirmation: m.write }));
vi.mock('@/lib/teams/withdrawal-sweep', () => ({ sweepAfterWrite: vi.fn() }));
import { scoreConfirmationGuard, rollbackConfirmationGuard } from './group-confirmation-guard';
import { rollbackBoardScore } from '@/app/(board)/board/[id]/actions';
import { saveScore } from '@/app/(app)/t/[id]/scoring/actions';
import { confirmGroup, unconfirmGroup } from '@/app/(board)/board/[id]/confirmation-actions';
import { ADVANCEMENT_INCOMPLETE_ERROR, MOVED_ERROR, NO_SCORE_CHANGE_ERROR, SCORE_GRAPH_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { NOT_PUBLISHED_ERROR } from '@/lib/tournaments/publication-errors';
import { RANK_CONFIRM_COPY, rankBlockedMessage } from '@/lib/board/rank-confirm';
import { CONFIRMATION_SUBMITTED, type ConfirmationContext } from './group-confirmation';
import { defaultStageConfig } from './config';
import { confirmedRecords, rrConfirmationFixture, uuidFixture } from './group-confirmation-fixture';
import { propagationBlockMessage } from './propagate';
import { finalConfirmationFixture } from './final-confirmation-fixture';
import type { PublicBoardSnapshot } from '@/lib/public/contract/to-v1';
import type { ScoreAdvancementPreview } from './repository';

const GENERIC = '儲存失敗，請稍後再試一次。';
const noChange = (revision = 7): ScoreAdvancementPreview => ({ ok: true, revision, receivingFormat: null, blocked: [], truncated: false, swaps: [], relabeled: false });
let board: PublicBoardSnapshot;
const initial = { error: null, savedAt: null };

beforeEach(() => {
  vi.resetAllMocks(); board = uuidFixture(rrConfirmationFixture(2));
  m.auth.mockResolvedValue({ id: 'owner' }); m.detail.mockResolvedValue({ id: board.tournament.id });
  m.stages.mockImplementation(async () => board.stages); m.matches.mockImplementation(async () => board.matches.map(match => ({ ...match, endScores: null })));
  m.entries.mockImplementation(async () => board.entries); m.teams.mockImplementation(async () => board.teams);
  m.records.mockImplementation(async () => board.groupConfirmations ?? []); m.revision.mockResolvedValue(7);
  m.write.mockResolvedValue({ status: 'ok', revision: 8 });
  m.correct.mockResolvedValue({ ok: true, code: 'applied', revision: 8, updatedMatchCount: 1 });
  m.correctAt.mockResolvedValue({ ok: true, code: 'applied', revision: 8, updatedMatchCount: 1 });
  m.preview.mockImplementation(async (_t: string, revision: number) => noChange(revision));
});
/** Advancement submitted: confirmed records plus one receiving-stage entry. */
function submit(confirm = true) {
  board.groupConfirmations = confirm ? confirmedRecords(board) : [];
  board.entries.push({ ...board.entries[0], stageId: board.stages[1].id });
}
function ctx(): ConfirmationContext {
  return { stages: board.stages, matches: board.matches.map(match => ({ ...match, endScores: null })), entries: board.entries, teams: board.teams };
}
function prospective(a: number, b: number) { return ctx().matches.map((match, i) => i === 0 ? { ...match, scoreA: a, scoreB: b } : match); }
const write = { expected: { id: 'x' }, next: { scoreA: 5, scoreB: 13, endScores: null, status: 'done' } } as never;
function guard(a = 13, b = 7, blocked: Parameters<typeof scoreConfirmationGuard>[5] = []) {
  return scoreConfirmationGuard(board.tournament.id, 7, board.matches[0].id, prospective(a, b), ctx(), blocked, write);
}
function scoreForm(a: number, b: number, extra: Record<string, string> = {}) {
  const match = board.matches[0]; const f = new FormData();
  for (const [k, v] of Object.entries({ tournamentId: board.tournament.id, matchId: match.id, expectedScoreA: String(match.scoreA), expectedScoreB: String(match.scoreB), expectedStatus: match.status, expectedRevision: '7', expectedStageId: match.stageId, expectedMatchKey: match.matchKey, expectedTeamAId: match.teamAId!, expectedTeamBId: match.teamBId!, expectedEndScores: 'null', expectedStartedAt: match.actualStartedAt ?? '', scoreA: String(a), scoreB: String(b), finish: '1', ...extra })) f.set(k, v);
  return f;
}
const team = (i: number) => board.teams[i];
const receivingMatch = (id: string, matchKey: string, started = true) => ({ ...board.matches[0], id, stageId: board.stages[1].id, matchKey, groupNo: null, status: started ? 'done' as const : 'pending' as const, scoreA: started ? 13 : null, scoreB: started ? 2 : null, actualStartedAt: null });

describe('scoreConfirmationGuard (U2) preconditions', () => {
  it('returns null without a dry run when the match is not done, advancement is not submitted, or advanceCount is null', async () => {
    board.groupConfirmations = confirmedRecords(board);
    expect(await guard(5, 13)).toBeNull(); // not submitted
    submit();
    board.matches[0].status = 'playing'; expect(await guard(5, 13)).toBeNull();
    board.matches[0].status = 'done'; board.stages[0].config.advanceCount = null; expect(await guard(5, 13)).toBeNull();
    expect(m.preview).not.toHaveBeenCalled();
  });
  it('refuses with MOVED_ERROR when the revision changed', async () => {
    submit(); m.revision.mockResolvedValue(8);
    expect(await guard(5, 13)).toEqual({ kind: 'error', message: MOVED_ERROR }); expect(m.preview).not.toHaveBeenCalled();
  });
  it('same-stage blockers skip the dry run: their message when a confirmed group changes, otherwise null', async () => {
    submit();
    const blocked = [{ stageId: board.stages[0].id, matchId: board.matches[1].id, matchKey: 'rr:g2:r1:m1', stageName: '預賽' }];
    expect(await guard(5, 13, blocked)).toEqual({ kind: 'error', message: propagationBlockMessage(blocked) });
    expect(await guard(13, 7, blocked)).toBeNull();
    expect(m.preview).not.toHaveBeenCalled();
  });
  it('dry-runs with the server revision and the exact payload the save will send', async () => {
    submit(); await guard(13, 7);
    expect(m.preview).toHaveBeenCalledExactlyOnceWith(board.tournament.id, 7, (write as { expected: unknown }).expected, (write as { next: unknown }).next);
  });
});

describe('scoreConfirmationGuard (U2) dry-run outcomes', () => {
  it('returns null when nothing changes', async () => { submit(); expect(await guard(13, 7)).toBeNull(); });
  it.each(['stale_revision', 'stale_target'] as const)('%s → MOVED_ERROR', async code => {
    submit(); m.preview.mockResolvedValue({ ok: false, code });
    expect(await guard()).toEqual({ kind: 'error', message: MOVED_ERROR });
  });
  it.each([['no_change', NO_SCORE_CHANGE_ERROR], ['not_published', NOT_PUBLISHED_ERROR], ['unsupported_graph', SCORE_GRAPH_ERROR]] as const)('F1: %s keeps the existing commit sentence', async (code, message) => {
    submit(); m.preview.mockResolvedValue({ ok: false, code });
    expect(await guard()).toEqual({ kind: 'error', message });
  });
  it.each(['not_owner', 'invalid_payload', 'version_exhausted', 'invalid_transaction_state', 'unknown'] as const)('%s → general error', async code => {
    submit(); m.preview.mockResolvedValue({ ok: false, code });
    expect(await guard()).toEqual({ kind: 'error', message: GENERIC });
  });
  it.each([['single_elim', RANK_CONFIRM_COPY.fullUnwind], ['double_elim', RANK_CONFIRM_COPY.fullUnwind], ['round_robin', RANK_CONFIRM_COPY.unsupported], ['swiss', RANK_CONFIRM_COPY.unsupported]] as const)('advancement_tie into %s', async (format, message) => {
    submit(); m.preview.mockResolvedValue({ ok: false, code: 'advancement_tie', receivingFormat: format });
    expect(await guard()).toEqual({ kind: 'error', message });
  });
  it('advancement_incomplete keeps the existing message', async () => {
    submit(); m.preview.mockResolvedValue({ ok: false, code: 'advancement_incomplete', receivingFormat: 'single_elim' });
    expect(await guard()).toEqual({ kind: 'error', message: ADVANCEMENT_INCOMPLETE_ERROR });
  });
  it('a dry run answering another revision is MOVED_ERROR', async () => {
    submit(); m.preview.mockResolvedValue(noChange(9));
    expect(await guard()).toEqual({ kind: 'error', message: MOVED_ERROR });
  });
  it('lists started receiving matches by stage name and match description (elimination receiver)', async () => {
    submit(); const stage = board.stages[1];
    m.preview.mockResolvedValue({ ...noChange(), receivingFormat: 'single_elim', blocked: [
      { stageId: stage.id, matchId: 'm1', matchKey: 'se:r1:m1', matchNo: 5 }, { stageId: stage.id, matchId: 'm2', matchKey: 'se:r2:m1', matchNo: 9 }], swaps: [{ outTeamId: team(1).id, inTeamId: team(0).id, seedInStage: 2, groupNo: null }] });
    const verdict = await guard(5, 13);
    // Neither id is a match this request read: number only, latest first (F2 fallback 2).
    expect(verdict).toEqual({ kind: 'error', message: rankBlockedMessage([{ stageName: '決賽', matchKey: 'se:r1:m1', matchNo: 5 }, { stageName: '決賽', matchKey: 'se:r2:m1', matchNo: 9 }], false),
      blocked: { matches: [{ id: 'm2', matchNo: 9 }, { id: 'm1', matchNo: 5 }], truncated: false } });
    expect((verdict as { message: string }).message).toBe('這次沒有存檔：更正後晉級名單會變動，請先取消下一階段這幾場：決賽 #9、決賽 #5。');
  });
  it.each([
    ['double_elim', '3–4名賽'],
    ['single_elim', '季軍賽'],
  ] as const)('labels the unnumbered placement match of a %s receiver', async (format, label) => {
    submit();
    const stage = board.stages[1];
    board.stages[1] = { ...stage, format, config: defaultStageConfig(format) };
    m.preview.mockResolvedValue({ ...noChange(), receivingFormat: format, blocked: [
      { stageId: stage.id, matchId: 'third-place', matchKey: 'pl:p3-4', matchNo: null },
    ] });
    expect(await guard()).toEqual({
      kind: 'error', message: `${RANK_CONFIRM_COPY.blockedLead}決賽 · ${label}。`,
      blocked: { matches: [{ id: 'third-place', matchNo: null }], truncated: false },
    });
  });
  it('notes other matches when the dry run truncated the list', async () => {
    submit(); const stage = board.stages[1];
    const blocked = Array.from({ length: 8 }, (_, i) => ({ stageId: stage.id, matchId: `m${i}`, matchKey: `se:r1:m${i + 1}`, matchNo: i + 1 }));
    m.preview.mockResolvedValue({ ...noChange(), receivingFormat: 'double_elim', blocked, truncated: true });
    const verdict = await guard(5, 13) as { message: string };
    expect(verdict.message.endsWith('，另有其他場次。')).toBe(true);
    expect(verdict.message).toBe(rankBlockedMessage(blocked.map(b => ({ stageName: '決賽', matchKey: b.matchKey, matchNo: b.matchNo })), true));
    // F4: the board list carries the same truncation and order.
    expect((verdict as unknown as { blocked: unknown }).blocked).toEqual({ matches: [...blocked].reverse().map(b => ({ id: b.matchId, matchNo: b.matchNo })), truncated: true });
  });
  it('F2: names the match from the matches this request read; fallbacks never show an id', async () => {
    submit(); const stage = board.stages[1];
    const id = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
    const ghost = id(99);
    board.matches.push(
      { ...receivingMatch(id(1), 'se:r1:m1'), matchNo: 21, teamAId: team(0).id, teamBId: team(1).id },
      { ...receivingMatch(id(2), 'se:r2:m1'), matchNo: 26, teamAId: team(2).id, teamBId: ghost },
      { ...receivingMatch(id(3), 'se:r1:m2'), matchNo: null, teamAId: team(2).id, teamBId: team(3).id },
    );
    m.preview.mockResolvedValue({ ...noChange(), receivingFormat: 'double_elim', blocked: [
      { stageId: stage.id, matchId: id(1), matchKey: 'se:r1:m1', matchNo: 1 },
      { stageId: stage.id, matchId: id(2), matchKey: 'se:r2:m1', matchNo: 2 },
      { stageId: stage.id, matchId: id(3), matchKey: 'se:r1:m2', matchNo: null },
      { stageId: stage.id, matchId: id(4), matchKey: 'se:r3:m1', matchNo: 24 },
    ] });
    const verdict = await guard(5, 13) as { kind: string; message: string };
    expect(verdict.kind).toBe('error');
    expect(verdict.message).toBe('這次沒有存檔：更正後晉級名單會變動，請先取消下一階段這幾場：決賽 #26、決賽 #24、決賽 #21 隊伍 1－隊伍 2、決賽 · 第 1 輪 第 2 場。');
    expect(verdict.message).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
    // F4: same members and order as the sentence; match numbers from the same source.
    expect((verdict as unknown as { blocked: unknown }).blocked).toEqual({ matches: [{ id: id(2), matchNo: 26 }, { id: id(4), matchNo: 24 }, { id: id(1), matchNo: 21 }, { id: id(3), matchNo: null }], truncated: false });
  });
  it('F4: only the blocked-list refusal carries a match list', async () => {
    submit();
    const cases: ScoreAdvancementPreview[] = [
      { ok: false, code: 'advancement_tie', receivingFormat: 'single_elim' }, { ok: false, code: 'advancement_tie', receivingFormat: 'swiss' },
      { ok: false, code: 'no_change' }, { ok: false, code: 'not_published' }, { ok: false, code: 'unsupported_graph' }, { ok: false, code: 'unknown' },
      { ok: false, code: 'stale_revision' }, { ok: false, code: 'advancement_incomplete' },
      { ok: true, revision: 7, receivingFormat: 'round_robin', blocked: [{ stageId: board.stages[1].id, matchId: 'm1', matchKey: 'rr:r1:m1', matchNo: 1 }], truncated: false, swaps: [], relabeled: false },
    ];
    for (const preview of cases) {
      m.preview.mockResolvedValue(preview);
      const verdict = await guard(5, 13);
      expect(verdict?.kind).toBe('error'); expect(verdict).not.toHaveProperty('blocked');
    }
  });
  it('F2: an unknown stage name stays a general error', async () => {
    submit(); m.preview.mockResolvedValue({ ...noChange(), receivingFormat: 'single_elim', blocked: [{ stageId: board.stages[1].id, matchId: 'm1', matchKey: 'se:r1:m1', matchNo: 1 }] });
    board.stages[1] = { ...board.stages[1], name: undefined as unknown as string };
    expect(await guard(5, 13)).toEqual({ kind: 'error', message: GENERIC });
  });
  it.each(['round_robin', 'swiss'] as const)('started matches in a %s receiver cannot be completed in the system', async format => {
    submit(); board.stages[1] = { ...board.stages[1], format, config: { ...board.stages[1].config, format } as never };
    m.preview.mockResolvedValue({ ...noChange(), receivingFormat: format, blocked: [{ stageId: board.stages[1].id, matchId: 'm1', matchKey: 'rr:r1:m1', matchNo: 1 }] });
    expect(await guard(5, 13)).toEqual({ kind: 'error', message: RANK_CONFIRM_COPY.unsupported });
  });
  it('swaps ask for confirmation with team names, never ids', async () => {
    submit(); m.preview.mockResolvedValue({ ...noChange(), swaps: [{ outTeamId: team(0).id, inTeamId: team(1).id, seedInStage: 1, groupNo: null }] });
    expect(await guard(5, 13)).toEqual({ kind: 'confirm', revision: 7, groups: ['A 組'], swaps: [{ outTeam: '隊伍 1', inTeam: '隊伍 2' }], relabeled: false });
  });
  it('an unnamed swapped team is a general error without the id', async () => {
    submit(); const ghost = '00000000-0000-4000-8000-0000000000ff';
    m.preview.mockResolvedValue({ ...noChange(), swaps: [{ outTeamId: team(0).id, inTeamId: ghost, seedInStage: 1, groupNo: null }] });
    const verdict = await guard(5, 13);
    expect(verdict).toEqual({ kind: 'error', message: GENERIC }); expect(JSON.stringify(verdict)).not.toContain(ghost);
  });
  it('relabel only asks for confirmation with no groups or swaps', async () => {
    submit(false); m.preview.mockResolvedValue({ ...noChange(), relabeled: true });
    expect(await guard(13, 7)).toEqual({ kind: 'confirm', revision: 7, groups: [], swaps: [], relabeled: true });
  });
  it('a changed confirmed group alone asks for confirmation', async () => {
    submit(); expect(await guard(5, 13)).toEqual({ kind: 'confirm', revision: 7, groups: ['A 組'], swaps: [], relabeled: false });
  });
  it('a legacy tournament without non-legacy records still goes through the dry run', async () => {
    submit(false); m.preview.mockResolvedValue({ ...noChange(), swaps: [{ outTeamId: team(0).id, inTeamId: team(1).id, seedInStage: 1, groupNo: null }] });
    expect(await guard(5, 13)).toEqual({ kind: 'confirm', revision: 7, groups: [], swaps: [{ outTeam: '隊伍 1', inTeam: '隊伍 2' }], relabeled: false });
  });
  it('an elimination source (not confirmable) with advanceCount is no longer waved through', async () => {
    board = uuidFixture(finalConfirmationFixture('single_elim'));
    const stage = board.stages[0]; stage.config.advanceCount = 2;
    const target = { ...stage, id: '00000000-0000-4000-8000-999999999999', name: '決賽', stageOrder: stage.stageOrder + 1, format: 'single_elim' as const, config: { ...stage.config, format: 'single_elim' as const, advanceCount: null } };
    board.stages.push(target); board.entries.push({ ...board.entries[0], stageId: target.id });
    const done = board.matches.find(match => match.status === 'done')!;
    m.preview.mockResolvedValue({ ...noChange(), swaps: [{ outTeamId: done.teamAId!, inTeamId: done.teamBId!, seedInStage: 1, groupNo: null }] });
    const names = new Map(board.teams.map(t => [t.id, t.name]));
    const next = ctx().matches.map(match => match.id === done.id ? { ...match, scoreA: match.scoreB, scoreB: match.scoreA } : match);
    expect(await scoreConfirmationGuard(board.tournament.id, 7, done.id, next, ctx(), [], write)).toEqual({ kind: 'confirm', revision: 7, groups: [], swaps: [{ outTeam: names.get(done.teamAId!), inTeam: names.get(done.teamBId!) }], relabeled: false });
    expect(m.preview).toHaveBeenCalledOnce();
  });
});

describe('saveScore and commit (U2)', () => {
  it('returns confirm with savedAt null and writes nothing until the server revision is confirmed', async () => {
    submit(); m.preview.mockResolvedValue({ ...noChange(), swaps: [{ outTeamId: team(0).id, inTeamId: team(1).id, seedInStage: 1, groupNo: null }] });
    const first = await saveScore(initial, scoreForm(5, 13));
    expect(first).toEqual({ error: null, savedAt: null, confirm: { revision: 7, groups: ['A 組'], swaps: [{ outTeam: '隊伍 1', inTeam: '隊伍 2' }], relabeled: false } });
    expect(m.correctAt).not.toHaveBeenCalled(); expect(m.correct).not.toHaveBeenCalled();
    const second = await saveScore(initial, scoreForm(5, 13, { rankingConfirmed: '7' }));
    expect(second.error).toBeNull(); expect(second.savedAt).not.toBeNull(); expect(second.confirm).toBeUndefined();
    expect(m.correctAt).toHaveBeenCalledOnce(); expect(m.correctAt.mock.calls[0][1]).toBe(7); expect(m.correct).not.toHaveBeenCalled();
    // The dry run and the save got the same expected/next objects.
    expect(m.correctAt.mock.calls[0][2]).toEqual(m.preview.mock.calls.at(-1)![2]); expect(m.correctAt.mock.calls[0][3]).toEqual(m.preview.mock.calls.at(-1)![3]);
  });
  it('a confirmation equal to the client expectedRevision but not the server revision is not a confirmation', async () => {
    submit(); m.revision.mockResolvedValue(8);
    const result = await saveScore(initial, scoreForm(5, 13, { expectedRevision: '7', rankingConfirmed: '7' }));
    expect(result.savedAt).toBeNull(); expect(result.confirm?.revision).toBe(8);
    expect(m.preview.mock.calls[0][1]).toBe(8); expect(m.correctAt).not.toHaveBeenCalled(); expect(m.correct).not.toHaveBeenCalled();
  });
  it.each(['6', '8', 'abc', '', '-1'])('rankingConfirmed=%j does not confirm', async value => {
    submit();
    const result = await saveScore(initial, scoreForm(5, 13, { rankingConfirmed: value }));
    expect(result.savedAt).toBeNull(); expect(result.confirm).toBeDefined(); expect(m.correctAt).not.toHaveBeenCalled();
  });
  it('a revision-bound save is used even when the guard lets the save through', async () => {
    submit(); const result = await saveScore(initial, scoreForm(13, 7));
    expect(result.savedAt).not.toBeNull(); expect(m.correctAt).toHaveBeenCalledOnce(); expect(m.correct).not.toHaveBeenCalled();
  });
  it('without submitted advancement the plain v2 save is used', async () => {
    const result = await saveScore(initial, scoreForm(13, 7));
    expect(result.savedAt).not.toBeNull(); expect(m.correct).toHaveBeenCalledOnce(); expect(m.correctAt).not.toHaveBeenCalled(); expect(m.preview).not.toHaveBeenCalled();
  });
  it('F4: the blocked-list refusal reaches ScoreState with its match list, unsaved', async () => {
    submit(); const stage = board.stages[1]; const id = '00000000-0000-4000-8000-0000000000c1';
    board.matches.push({ ...receivingMatch(id, 'se:r1:m1'), matchNo: 30 });
    m.preview.mockResolvedValue({ ...noChange(), receivingFormat: 'single_elim', blocked: [{ stageId: stage.id, matchId: id, matchKey: 'se:r1:m1', matchNo: 30 }], truncated: false });
    const result = await saveScore(initial, scoreForm(5, 13, { rankingConfirmed: '7' }));
    expect(result).toEqual({ error: rankBlockedMessage([{ stageName: '決賽', matchKey: 'se:r1:m1', matchNo: 30, teamA: '隊伍 1', teamB: '隊伍 2' }], false), savedAt: null, blocked: { matches: [{ id, matchNo: 30 }], truncated: false } });
    expect(m.correctAt).not.toHaveBeenCalled(); expect(m.correct).not.toHaveBeenCalled();
    m.preview.mockResolvedValue({ ok: false, code: 'advancement_tie', receivingFormat: 'single_elim' });
    expect(await saveScore(initial, scoreForm(5, 13))).toEqual({ error: RANK_CONFIRM_COPY.fullUnwind, savedAt: null });
  });
  it('stale_revision from the revision-bound save is MOVED_ERROR', async () => {
    submit(); m.correctAt.mockResolvedValue({ ok: false, code: 'stale_revision' });
    expect(await saveScore(initial, scoreForm(5, 13, { rankingConfirmed: '7' }))).toEqual({ error: MOVED_ERROR, savedAt: null });
  });
  it.each([['single_elim', RANK_CONFIRM_COPY.fullUnwind], ['round_robin', RANK_CONFIRM_COPY.unsupported]] as const)('advancement_tie from the save into %s', async (format, message) => {
    submit(); board.stages[1] = { ...board.stages[1], format };
    m.correctAt.mockResolvedValue({ ok: false, code: 'advancement_tie' });
    expect((await saveScore(initial, scoreForm(13, 7))).error).toBe(message);
  });
  it('accepts a narrowed database blocker list for the next stage', async () => {
    submit();
    const a = receivingMatch('00000000-0000-4000-8000-0000000000a1', 'se:r1:m1');
    const b = receivingMatch('00000000-0000-4000-8000-0000000000a2', 'se:r1:m2');
    board.matches.push(a, b);
    m.correctAt.mockResolvedValue({ ok: false, code: 'blocked_dependency', blocked: [{ stageId: board.stages[1].id, matchKey: 'se:r1:m2' }] });
    const result = await saveScore(initial, scoreForm(13, 7));
    expect(result.error).toBe(propagationBlockMessage([{ stageName: '決賽', matchKey: 'se:r1:m2' }]));
  });
  it.each([
    ['double_elim', '3–4名賽'],
    ['single_elim', '季軍賽'],
  ] as const)('names a legacy placement database blocker in %s', async (format, label) => {
    submit();
    const stage = { ...board.stages[1], format, config: defaultStageConfig(format) };
    board.stages[1] = stage;
    board.matches.push(receivingMatch('00000000-0000-4000-8000-0000000000a1', 'pl:p3-4'));
    m.correctAt.mockResolvedValue({ ok: false, code: 'blocked_dependency', blocked: [{ stageId: stage.id, matchKey: 'pl:p3-4' }] });
    expect((await saveScore(initial, scoreForm(13, 7))).error).toContain(`決賽 · ${label}。`);
  });
  it.each(['unstarted', 'later-stage'] as const)('still refuses a database blocker that is %s', async kind => {
    submit();
    if (kind === 'later-stage') board.stages.push({ ...board.stages[1], id: '00000000-0000-4000-8000-0000000000b3', stageOrder: 3, name: '後段' });
    const stageId = kind === 'later-stage' ? board.stages[2].id : board.stages[1].id;
    board.matches.push({ ...receivingMatch('00000000-0000-4000-8000-0000000000a1', 'se:r1:m1', kind !== 'unstarted'), stageId });
    m.correctAt.mockResolvedValue({ ok: false, code: 'blocked_dependency', blocked: [{ stageId, matchKey: 'se:r1:m1' }] });
    expect((await saveScore(initial, scoreForm(13, 7))).error).toBe(MOVED_ERROR);
  });
});

describe('rollbackConfirmationGuard keeps its logic with the new sentences', () => {
  it.each([0, 1, 2])('U3 lets the RPC handle revision conflicts at read %i', async staleRead => {
    submit();
    m.revision.mockReset();
    for (let i = 0; i < staleRead; i++) m.revision.mockResolvedValueOnce(7);
    m.revision.mockResolvedValue(8);
    expect(await rollbackConfirmationGuard(board.tournament.id, 'owner', board.matches[0].id, { scoreA: 5, scoreB: 13, endScores: null, status: 'done' }, 7)).toBeNull();
  });
  it.each([0, 1, 2])('refuses a future client revision at read %i', async futureRead => {
    submit();
    m.revision.mockReset();
    for (let i = 0; i < futureRead; i++) m.revision.mockResolvedValueOnce(8);
    m.revision.mockResolvedValue(7);
    expect(await rollbackConfirmationGuard(board.tournament.id, 'owner', board.matches[0].id, { scoreA: 5, scoreB: 13, endScores: null, status: 'done' }, 8)).toBe(MOVED_ERROR);
    expect(m.revision).toHaveBeenCalledTimes(futureRead + 1);
  });
  it('U3 keeps ownership refusal even when the revision is stale', async () => {
    m.detail.mockResolvedValue(null); m.revision.mockResolvedValue(8);
    expect(await rollbackConfirmationGuard(board.tournament.id, 'owner', board.matches[0].id, { scoreA: 5, scoreB: 13, endScores: null, status: 'done' }, 7)).toBe(GENERIC);
  });
  it('U3 keeps started receiving matches blocked at the current revision', async () => {
    submit(); const receiving = receivingMatch('started', 'se:r1:m1'); board.matches.push(receiving);
    expect(await rollbackConfirmationGuard(board.tournament.id, 'owner', board.matches[0].id, { scoreA: 5, scoreB: 13, endScores: null, status: 'done' }, 7)).toBe('這次沒有存檔：改成這個比分，這組的名次會改變，但下一階段已有比賽開始或輸入比分，名次不能再改——決賽 · 第 1 輪 第 1 場。下一階段的出賽隊伍不受影響。請保留紙本比分與目前畫面，聯絡賽事負責人核對；不要刪除階段或比賽來繞過阻擋。');
  });

  it.each([
    ['double_elim', '3–4名賽'],
    ['single_elim', '季軍賽'],
  ] as const)('names the started legacy placement match in a %s stage', async (format, label) => {
    submit();
    board.stages[1] = { ...board.stages[1], format, config: defaultStageConfig(format) };
    board.matches.push(receivingMatch('legacy-placement', 'pl:p3-4'));
    const error = await rollbackConfirmationGuard(board.tournament.id, 'owner', board.matches[0].id,
      { scoreA: 5, scoreB: 13, endScores: null, status: 'done' }, 7);
    expect(error).toContain(`下一階段已有比賽開始或輸入比分，名次不能再改——決賽 · ${label}。`);
  });
  it('U3 passes stale_cascade through the board action after a version conflict', async () => {
    submit(); m.revision.mockResolvedValue(8);
    const preview = { ok: true, code: 'preview', revision: 8, voids: [], blocked: [], truncated: false };
    const stale = { ...preview, ok: false, code: 'stale_cascade' };
    m.rollback.mockResolvedValueOnce(preview).mockResolvedValueOnce(stale);
    const expected = { ...board.matches[0], teamAId: board.matches[0].teamAId!, teamBId: board.matches[0].teamBId!, tournamentId: board.tournament.id, divisionId: board.stages[0].divisionId, endScores: null, actualStartedAt: null };
    const next = { scoreA: 5, scoreB: 13, endScores: null, status: 'done' as const };
    const options = { preview: false as const, expectedRevision: 7, confirm: [] };
    expect(await rollbackBoardScore(board.tournament.id, expected, next, options)).toEqual(stale);
    expect(m.rollback).toHaveBeenNthCalledWith(2, board.tournament.id, expected, next, options);
  });

  it.each([['single_elim', RANK_CONFIRM_COPY.fullUnwind], ['round_robin', RANK_CONFIRM_COPY.unsupported]] as const)('ranking change before a %s receiver', async (format, message) => {
    submit(); board.stages[1] = { ...board.stages[1], format };
    expect(await rollbackConfirmationGuard(board.tournament.id, 'owner', board.matches[0].id, { scoreA: 5, scoreB: 13, endScores: null, status: 'done' }, 7)).toBe(message);
    expect(await rollbackConfirmationGuard(board.tournament.id, 'owner', board.matches[0].id, { scoreA: 13, scoreB: 7, endScores: null, status: 'done' }, 7)).toBeNull();
    expect(m.preview).not.toHaveBeenCalled();
  });
});

describe('re-confirmation after advancement (U2)', () => {
  function form(groupNo = 1) {
    const f = new FormData(); for (const [k, v] of Object.entries({ tournamentId: board.tournament.id, stageId: board.stages[0].id, groupNo: String(groupNo), schedule_revision: '7' })) f.set(k, v); return f;
  }
  it('an invalidated non-legacy record may be confirmed again with the engine ranking', async () => {
    submit(); board.matches[0].scoreA = 5; board.matches[0].scoreB = 13;
    expect((await confirmGroup(null, form())).error).toBeNull();
    expect(m.write).toHaveBeenCalledOnce();
    const ranking = m.write.mock.calls[0][4] as { teamId: string; rank: number }[];
    expect(ranking.find(r => r.rank === 1)?.teamId).toBe(team(1).id);
  });
  it('cancelling stays frozen after advancement even when invalidated', async () => {
    submit(); board.matches[0].scoreA = 5; board.matches[0].scoreB = 13;
    expect((await unconfirmGroup(null, form())).error).toBe(CONFIRMATION_SUBMITTED); expect(m.write).not.toHaveBeenCalled();
  });
  it('valid, missing and legacy records stay frozen after advancement', async () => {
    submit(); expect((await confirmGroup(null, form())).error).toBe(CONFIRMATION_SUBMITTED);
    board.groupConfirmations = []; expect((await confirmGroup(null, form())).error).toBe(CONFIRMATION_SUBMITTED);
    board.groupConfirmations = confirmedRecords(board).map(r => ({ ...r, legacy: true, ranking: null })); board.matches[0].scoreA = 5; board.matches[0].scoreB = 13;
    expect((await confirmGroup(null, form())).error).toBe(CONFIRMATION_SUBMITTED);
    expect(m.write).not.toHaveBeenCalled();
  });
});

describe('repository wrappers (U2)', () => {
  const expected = { id: '00000000-0000-4000-8000-000000000001', tournamentId: '00000000-0000-4000-8000-000000000002', divisionId: '00000000-0000-4000-8000-000000000003', stageId: '00000000-0000-4000-8000-000000000004', matchKey: 'rr:g1:r1:m1', teamAId: '00000000-0000-4000-8000-000000000005', teamBId: '00000000-0000-4000-8000-000000000006', scoreA: 13, scoreB: 5, endScores: null, status: 'done' as const, actualStartedAt: '2026-11-16T01:00:00.000Z' };
  const next = { scoreA: 5, scoreB: 13, endScores: null, status: 'done' as const };
  const repo = () => vi.importActual<typeof import('./repository')>('./repository');
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const ok = { version: 1, ok: true, revision: 7, receiving_format: 'single_elim', blocked: [{ stage_id: uuid(10), match_id: uuid(11), match_key: 'se:r1:m1', match_no: 3 }], truncated: false, swaps: [{ out_team_id: uuid(20), in_team_id: uuid(21), seed_in_stage: 2, group_no: null }], relabeled: false };
  it('both RPCs get the v2 payload and the revision; v2 itself is never called', async () => {
    const rpc = vi.fn().mockResolvedValueOnce({ data: ok, error: null }).mockResolvedValueOnce({ data: { version: 1, ok: true, code: 'applied', revision: 8, updated_match_count: 1 }, error: null });
    m.client.mockResolvedValue({ rpc });
    const { previewScoreAdvancement, correctMatchScoreAtRevision, buildAtomicScoreCorrectionPayload } = await repo();
    expect(await previewScoreAdvancement('t', 7, expected, next)).toEqual({ ok: true, revision: 7, receivingFormat: 'single_elim', blocked: [{ stageId: uuid(10), matchId: uuid(11), matchKey: 'se:r1:m1', matchNo: 3 }], truncated: false, swaps: [{ outTeamId: uuid(20), inTeamId: uuid(21), seedInStage: 2, groupNo: null }], relabeled: false });
    expect(await correctMatchScoreAtRevision('t', 7, expected, next)).toEqual({ ok: true, code: 'applied', revision: 8, updatedMatchCount: 1 });
    expect(rpc.mock.calls.map(c => c[0])).toEqual(['preview_score_advancement_v1', 'correct_match_score_at_revision_v1']);
    const base = buildAtomicScoreCorrectionPayload(expected, next);
    const payload = { ...base, target: { ...base.target, expected: { ...base.target.expected, actual_started_at: expected.actualStartedAt } } };
    for (const call of rpc.mock.calls) expect(call[1]).toEqual({ p_tournament_id: 't', p_payload: payload, p_revision: 7 });
  });
  it('maps stale_revision, a non-incremented revision and transport errors', async () => {
    const { correctMatchScoreAtRevision } = await repo();
    for (const [data, error, code] of [
      [{ version: 1, ok: false, code: 'stale_revision' }, null, 'stale_revision'],
      [{ version: 1, ok: true, code: 'applied', revision: 9, updated_match_count: 1 }, null, 'unknown'],
      [null, { code: 'ZC001', message: 'x' }, 'court_disabled'],
      [null, { code: '42501', message: 'x' }, 'unknown'],
    ] as const) {
      m.client.mockResolvedValue({ rpc: vi.fn().mockResolvedValue({ data, error }) });
      expect(await correctMatchScoreAtRevision('t', 7, expected, next)).toMatchObject({ ok: false, code });
    }
    expect(await correctMatchScoreAtRevision('t', -1, expected, next)).toEqual({ ok: false, code: 'unknown' });
  });
  it('reads only the closed preview shape', async () => {
    const { readScoreAdvancementPreview } = await repo();
    expect(readScoreAdvancementPreview({ version: 1, ok: false, code: 'advancement_tie', receiving_format: 'round_robin' }, 7)).toEqual({ ok: false, code: 'advancement_tie', receivingFormat: 'round_robin' });
    expect(readScoreAdvancementPreview({ version: 1, ok: false, code: 'stale_revision' }, 7)).toEqual({ ok: false, code: 'stale_revision' });
    for (const raw of [
      null, { ...ok, version: 2 }, { ...ok, revision: 8 }, { ...ok, extra: 1 }, { ...ok, truncated: true },
      { ...ok, relabeled: true }, { ...ok, blocked: [{ ...ok.blocked[0], match_id: 'x' }] },
      { ...ok, blocked: Array.from({ length: 9 }, (_, i) => ({ ...ok.blocked[0], match_id: uuid(30 + i) })) },
      { ...ok, swaps: [{ ...ok.swaps[0], in_team_id: uuid(20) }] }, { ...ok, swaps: [ok.swaps[0], ok.swaps[0]] },
      { ...ok, swaps: [{ ...ok.swaps[0], name: 'leak' }] }, { version: 1, ok: false, code: 'something_else' },
      { version: 1, ok: false, code: 'stale_target', detail: 1 },
    ]) expect(readScoreAdvancementPreview(raw, 7)).toEqual({ ok: false, code: 'unknown' });
  });
});

it('keeps preview revision conflicts blocked before reaching the write RPC', async () => {
  submit(); m.revision.mockResolvedValue(8);
  expect(await rollbackConfirmationGuard(board.tournament.id, 'owner', board.matches[0].id, { scoreA: 5, scoreB: 13, endScores: null, status: 'done' }, 7, true)).toBe(MOVED_ERROR);
});

it('limits ranking-only blockers to eight named matches and counts the rest', async () => {
  submit();
  board.matches.push(...Array.from({ length: 10 }, (_, i) => receivingMatch(`started-${i}`, `se:r1:m${i + 1}`)));
  const result = await rollbackConfirmationGuard(board.tournament.id, 'owner', board.matches[0].id, { scoreA: 5, scoreB: 13, endScores: null, status: 'done' }, 7);
  expect(result).toContain('決賽 · 第 1 輪 第 8 場，另有 2 場。');
  expect(result).not.toContain('第 9 場');
  expect(result).toContain('下一階段的出賽隊伍不受影響。');
  expect(result).not.toContain('會換掉後面比賽的出賽隊伍');
});
