import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
const m = vi.hoisted(() => ({ auth: vi.fn(), detail: vi.fn(), stages: vi.fn(), matches: vi.fn(), entries: vi.fn(), teams: vi.fn(), revision: vi.fn(), write: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: m.auth }));
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: m.detail, listTeams: m.teams }));
vi.mock('@/lib/stages/repository', () => ({ listStages: m.stages, listScoredMatches: m.matches, listStageEntries: m.entries, readScheduleRevision: m.revision }));
vi.mock('@/lib/stages/tie-resolutions', () => ({ listTieResolutions: async () => [] }));
vi.mock('@/lib/stages/manual-rankings', () => ({ writeManualRanking: m.write }));
import { setGroupManualRanking, clearGroupManualRanking } from '@/app/(board)/board/[id]/manual-ranking-actions';
import { rrConfirmationFixture, swissConfirmationFixture, gdeConfirmationFixture, uuidFixture } from './group-confirmation-fixture';
import { manualRankingError, readManualRankingResult } from './manual-ranking-records';
import { confirmationGroups, CONFIRMATION_SUBMITTED } from './group-confirmation';
import { rankingBasis } from '@/lib/engine/manual-ranking';
let board = uuidFixture(rrConfirmationFixture(2));
beforeEach(() => {
  vi.resetAllMocks(); board = uuidFixture(rrConfirmationFixture(2));
  m.auth.mockResolvedValue({ id: 'owner' }); m.detail.mockResolvedValue({ id: board.tournament.id });
  m.stages.mockImplementation(async () => board.stages); m.matches.mockImplementation(async () => board.matches);
  m.entries.mockImplementation(async () => board.entries); m.teams.mockImplementation(async () => board.teams);
  m.revision.mockResolvedValue(7); m.write.mockResolvedValue({ status: 'ok', revision: 8 });
});
function form(groupNo = 1) {
  const f = new FormData();
  for (const [key, value] of Object.entries({ tournamentId: board.tournament.id, stageId: board.stages[0].id, groupNo: String(groupNo), schedule_revision: '7' })) f.set(key, value);
  const group = confirmationGroups(board.stages[0], board).find(g => g.groupNo === groupNo);
  group?.ranking.slice().reverse().forEach(r => f.append('teamId', r.teamId));
  return f;
}
it.each(['not_found', 'invalid_transaction_state', 'stale_revision', 'not_published', 'invalid_format', 'invalid_group', 'advancement_submitted', 'invalid_ranking', 'basis_mismatch', 'unknown'] as const)('maps %s for both actions', async status => {
  m.write.mockResolvedValue({ status });
  for (const action of [setGroupManualRanking, clearGroupManualRanking]) expect(await action(null, form())).toMatchObject({ error: manualRankingError(status), savedAt: null });
  expect(readManualRankingResult({ status }, 7).status).toBe(status);
});
it.each([1,2])('derives group %i basis on the server and clears through the same scope', async groupNo => {
  const f = form(groupNo); f.set('basis', 'untrusted');
  const result = await setGroupManualRanking(null, f);
  expect(result).toMatchObject({ error: null, revision: 8, savedAt: expect.any(Number) });
  const group = confirmationGroups(board.stages[0], board).find(g => g.groupNo === groupNo)!;
  expect(m.write).toHaveBeenLastCalledWith(board.tournament.id, 7, board.stages[0].id, groupNo, { teamIds: f.getAll('teamId'), basis: rankingBasis(group.ranking) });
  expect((await clearGroupManualRanking(null, f)).error).toBeNull();
  expect(m.write).toHaveBeenLastCalledWith(board.tournament.id, 7, board.stages[0].id, groupNo, null);
});
it('requires one revision bump', () => {
  expect(readManualRankingResult({ status: 'ok', revision: 8 }, 7)).toEqual({ status: 'ok', revision: 8 });
  for (const raw of [null, { status: 'ok' }, { status: 'ok', revision: 7 }, { status: 'ok', revision: 9 }]) expect(readManualRankingResult(raw, 7).status).toBe('unknown');
});
it('rejects bad scope, nonowner, missing members, duplicates and stale snapshots', async () => {
  m.detail.mockResolvedValueOnce(null); expect((await setGroupManualRanking(null, form())).error).not.toBeNull();
  expect((await setGroupManualRanking(null, form(99))).error).not.toBeNull();
  for (const ids of [[], ['outsider'], [board.teams[0].id, board.teams[0].id]]) {
    const f = form(); f.delete('teamId'); ids.forEach(id => f.append('teamId', id)); expect((await setGroupManualRanking(null, f)).error).not.toBeNull();
  }
  for (const key of ['tournamentId','stageId','groupNo','schedule_revision']) { const f = form(); f.set(key, '-1'); expect((await setGroupManualRanking(null, f)).error).not.toBeNull(); }
  m.revision.mockResolvedValueOnce(7).mockResolvedValueOnce(8); expect((await setGroupManualRanking(null, form())).error).not.toBeNull();
  expect(m.write).not.toHaveBeenCalled();
});
it('requires completion, excludes GDE and freezes set and clear after advancement', async () => {
  board.matches[0].status = 'pending'; for (const action of [setGroupManualRanking, clearGroupManualRanking]) expect((await action(null, form())).error).not.toBeNull();
  board = uuidFixture(gdeConfirmationFixture(6, 5, 'tie')); expect((await setGroupManualRanking(null, form())).error).not.toBeNull();
  board = uuidFixture(rrConfirmationFixture(2)); board.entries.push({ ...board.entries[0], stageId: board.stages[1].id });
  for (const action of [setGroupManualRanking, clearGroupManualRanking]) expect((await action(null, form())).error).toBe(CONFIRMATION_SUBMITTED);
  expect(m.write).not.toHaveBeenCalled();
});
it('supports Swiss group zero only after its final round', async () => {
  board = uuidFixture(swissConfirmationFixture()); expect((await setGroupManualRanking(null, form(0))).error).toBeNull();
  board.matches = board.matches.filter(m => m.roundNo === 1); m.write.mockClear();
  expect((await setGroupManualRanking(null, form(0))).error).not.toBeNull(); expect(m.write).not.toHaveBeenCalled();
});
