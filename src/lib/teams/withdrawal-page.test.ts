import { expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ revision: vi.fn(async () => 7), opsRead: vi.fn(), withdrawals: vi.fn(), swissReads: vi.fn(async (): Promise<unknown> => ({ snapshots: [], advancementStageIds: [] })),
  buildOps: vi.fn(), info: vi.fn(), board: { days: [], matches: [], renderedAt: 0 }, ops: {},
  snapshot: { revision: 7, stages: [{ format: 'swiss' }] }, publicSnapshot: {} }));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('not found'); } }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: async () => ({ id: 'owner' }) }));
vi.mock('@/lib/organizer-flow-data', () => ({ loadTournamentRenderSnapshot: async () => mocks.snapshot }));
vi.mock('@/lib/calls/repository', () => ({ listMatchCalls: async () => [], listCourtDisables: async () => [] }));
vi.mock('@/lib/board/model', () => ({ buildBoardData: () => mocks.board, defaultBoardDay: () => '' }));
vi.mock('@/lib/stages/repository', () => ({ readScheduleRevision: mocks.revision, readSwissWithdrawalData: mocks.swissReads }));
vi.mock('@/lib/board/ops-data', () => ({ loadOpsData: async () => { await mocks.opsRead(); return mocks.ops; } }));
vi.mock('@/lib/board/ops-model', () => ({ buildOpsView: (...args: unknown[]) => { mocks.buildOps(...args); return mocks.ops; } }));
vi.mock('@/lib/board/public-shape', () => ({ toBoardPublicSnapshot: () => mocks.publicSnapshot }));
vi.mock('@/lib/board/info-model', () => ({ buildInfoView: mocks.info }));
vi.mock('@/lib/board/operation-log-data', () => ({ loadOperationLog: async () => ({ available: false, rows: [], truncated: false }) }));
vi.mock('@/lib/teams/withdrawal', () => ({ listTeamWithdrawals: mocks.withdrawals }));
vi.mock('@/app/(board)/board/[id]/Board', () => ({ Board: () => null }));
import BoardPage from '@/app/(board)/board/[id]/page';
it.each(['42P01', 'PGRST205', '42501', 'transport', null])('keeps board data and disables withdrawal when read fails (%s)', async (failure) => {
 mocks.info.mockClear();
 mocks.info.mockReturnValue({ teams: [], pages: {}, awards: [] });
 if (failure) mocks.withdrawals.mockRejectedValueOnce(new Error(failure));
 else mocks.withdrawals.mockResolvedValueOnce([{ teamId: 'team', withdrawnAt: 'now' }]);
 const page = await BoardPage({ params: Promise.resolve({ id: 'f3800001-0000-4000-8000-000000000002' }), searchParams: Promise.resolve({}) });
 expect(page.props.data).toBe(mocks.board);
 expect(page.props.ops).toBe(mocks.ops);
 expect(page.props.info).toEqual({ teams: [], pages: {}, awards: [], format: { snapshot: mocks.publicSnapshot, eligibility: {}, forfeitScores: {}, byeScores: {} } });
 expect(page.props.withdrawalAvailable).toBe(!failure);
 expect(mocks.info).toHaveBeenCalledWith(mocks.snapshot, mocks.ops, mocks.board.matches, new Set(failure ? [] : ['team']));
});

it.each([mocks.opsRead, mocks.withdrawals, mocks.swissReads])('discards the Board snapshot when the revision advances during a read', async (changedRead) => {
 mocks.withdrawals.mockResolvedValueOnce([]);
 mocks.swissReads.mockResolvedValueOnce({ snapshots: [], advancementStageIds: [] });
 let revision = 7;
 changedRead.mockReset().mockImplementationOnce(async () => { revision = 8; return []; });
 mocks.revision.mockImplementation(async () => revision);
 const page = await BoardPage({ params: Promise.resolve({ id: 'f3800001-0000-4000-8000-000000000002' }), searchParams: Promise.resolve({}) });
 expect(page.props.data).toBeNull();
 expect(page.props.ops).toBeUndefined();
 mocks.revision.mockResolvedValue(7);
});

it.each(['withdrawals', 'swissReads'] as const)('preserves the board and marks %s unreadable for Swiss withdrawal', async (broken) => {
  mocks.buildOps.mockClear();
  mocks.withdrawals.mockReset().mockResolvedValue([]);
  mocks.swissReads.mockReset().mockResolvedValue({ snapshots: [], advancementStageIds: [] });
  mocks[broken].mockRejectedValueOnce(new Error('read error'));
  const page = await BoardPage({ params: Promise.resolve({ id: 'f3800001-0000-4000-8000-000000000002' }), searchParams: Promise.resolve({}) });
  expect(page.props.data).toBe(mocks.board);
  expect(mocks.buildOps).toHaveBeenCalledWith(mocks.snapshot, mocks.ops, '', mocks.publicSnapshot, expect.objectContaining({
    withdrawnTeamIds: broken === 'withdrawals' ? null : new Set(),
    withdrawalData: broken === 'swissReads' ? null : { snapshots: [], advancementStageIds: [] },
  }));
});
