import { expect, it, vi } from 'vitest';
import { defaultStageConfig } from '@/lib/stages/config';
vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({ stages: vi.fn(), matches: vi.fn(), withdrawals: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: () => ({ select: () => ({ eq: mocks.withdrawals }) }) }) }));
vi.mock('@/lib/stages/repository', () => ({
 correctMatchScoreAtomicallyV2: vi.fn(), readScheduleRevision: async () => 7,
 listStages: mocks.stages,
 listScoredMatches: mocks.matches, listStageEntries: async () => [],
}));
vi.mock('./repository', () => ({ listTeams: async () => [{ id: 'a', name: 'A隊' }, { id: 'b', name: 'B隊' }] }));
import { previewWithdrawal } from './withdrawal';
it.each([
 { selected: 'a', forfeitWinScore: undefined, forfeitLoseScore: undefined, expectedScore: 13 },
 { selected: 'b', forfeitWinScore: undefined, forfeitLoseScore: undefined, expectedScore: 13 },
 { selected: 'a', forfeitWinScore: 7, forfeitLoseScore: undefined, expectedScore: 7 },
 { selected: 'a', forfeitWinScore: 7, forfeitLoseScore: 3, expectedScore: 7 },
 { selected: 'b', forfeitWinScore: 7, forfeitLoseScore: 3, expectedScore: 7 },
])('previews both withdrawal directions for side $selected with scores $expectedScore:$forfeitLoseScore', async ({ selected, forfeitWinScore, forfeitLoseScore, expectedScore }) => {
 const opponent = selected === 'a' ? 'b' : 'a';
 const config = defaultStageConfig('round_robin');
 if (forfeitWinScore !== undefined) config.forfeitWinScore = forfeitWinScore;
 if (forfeitLoseScore !== undefined) config.forfeitLoseScore = forfeitLoseScore;
 mocks.stages.mockResolvedValue([{ id: 's', divisionId: 'd', stageOrder: 1, name: '預賽', format: 'round_robin', status: 'active', config }]);
 mocks.matches.mockResolvedValue([{ id: 'm', stageId: 's', matchKey: 'rr:r1:m1', roundNo: 1, groupNo: null, teamAId: 'a', teamBId: 'b', scoreA: null, scoreB: null, endScores: null, matchNo: 1, courtNo: 1, scheduledAt: null, exactTime: true, conditional: false, status: 'pending', actualStartedAt: null }]);
 mocks.withdrawals.mockResolvedValue({ data: [], error: null });
 const ordinary = await previewWithdrawal('t', selected);
 expect(ordinary.matches).toHaveLength(1);
 expect(ordinary.matches[0]).toMatchObject({ opponentWins: true, forfeitWinScore: expectedScore, forfeitLoseScore: forfeitLoseScore ?? 0 });
 mocks.withdrawals.mockResolvedValue({ data: [{ team_id: opponent, withdrawn_at: '2026-01-01T00:00:00Z' }], error: null });
 const later = await previewWithdrawal('t', selected);
 expect(later.matches).toHaveLength(1);
 expect(later.matches[0]).toMatchObject({ opponentWins: false, forfeitWinScore: expectedScore, forfeitLoseScore: forfeitLoseScore ?? 0 });
});
