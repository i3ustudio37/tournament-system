import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import DivisionStagesPage from '@/app/(app)/t/[id]/d/[divisionId]/stages/page';
import StandingsPage from '@/app/(app)/t/[id]/d/[divisionId]/standings/page';
import { resolveDivisionRoute } from '@/app/(app)/t/[id]/division-routing';
import { findChampionDecision } from '@/lib/public/board';
import { fixtureSwissBoard } from '@/lib/public/contract-fixture-swiss';
import { fixtureRules } from '@/lib/public/contract-fixture';
import { toPublicTournamentV1 } from '@/lib/public/contract/to-v1';
import publicBaseline from '@/lib/public/contract/__snapshots__/v1-fixture-swiss.json';
import { listTeamWithdrawals } from '@/lib/teams/withdrawal';
import { confirmationGroups } from './group-confirmation';
import { listStageEntriesForDivision } from './repository';
import { planSwissNextRound } from './swiss';

vi.mock('server-only', () => ({}));
vi.mock('@/app/(app)/t/[id]/division-routing', () => ({ resolveDivisionRoute: vi.fn() }));
vi.mock('@/app/(app)/new/actions', () => ({
  readQuickSetup: async () => ({ status: 'empty' }), markQuickSetupApplied: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/stages/plan-actions', () => ({
  applyStagePlanFromDivision: vi.fn(), previewStagePlanFromDivision: vi.fn(), saveStagePlan: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/stages/template-flow-actions', () => ({
  clearStagePlan: vi.fn(), setPendingTemplate: vi.fn(),
}));
vi.mock('@/lib/organizer-flow-data', () => ({ loadScheduleEditFields: async () => null }));
vi.mock('@/lib/teams/withdrawal', () => ({ listTeamWithdrawals: vi.fn(async () => []) }));
vi.mock('@/lib/teams/roster-confirmation', () => ({ readRosterConfirmations: async () => ({ readable: false }) }));
vi.mock('@/lib/divisions/award-settings', () => ({ listDivisionAwardSettings: async () => [] }));
vi.mock('./manual-rankings', () => ({ listManualRankings: async () => [] }));
vi.mock('./tie-resolutions', () => ({ listTieResolutions: async () => [] }));
vi.mock('./advancement-overrides', () => ({
  listAdvancementOverrides: async () => [], listAdvancementOverrideAudits: async () => [],
}));
vi.mock('./plan-autosave-repository', () => ({
  readPlanRevision: async () => 9,
  readPlanDivisionSnapshot: async () => ({
    published: true, startedCount: 2, stages: [], matchCount: 3, rosterCount: 5, currentDraws: [],
  }),
}));
vi.mock('./repository', async (load) => ({
  ...await load<typeof import('./repository')>(),
  listCurrentDrawRecords: async () => ({}),
  listStageEntriesForDivision: vi.fn(),
  readCurrentAdvancementSnapshot: async () => null,
  readScheduleRevision: async () => 9,
}));
vi.mock('./swiss', async (load) => {
  const swiss = await load<typeof import('./swiss')>();
  return { ...swiss, planSwissNextRound: vi.fn(swiss.planSwissNextRound) };
});

function setup(board = fixtureSwissBoard()) {
  const tournament = {
    ...board.tournament, isPublic: true, publishedAt: board.readAt, createdAt: board.readAt,
    teamCount: board.teams.length, stageCount: board.stages.length,
  };
  const division = { id: 'div-1', name: '公開組', divisionOrder: 1, stageCount: board.stages.length };
  const params = Promise.resolve({ id: tournament.id, divisionId: division.id });
  vi.mocked(resolveDivisionRoute).mockResolvedValue({
    tournament, division, divisions: [division],
    snapshot: {
      tournament, stages: board.stages, teams: board.teams, schedule: board.schedule, revision: 9,
      matches: board.matches.map((match) => ({ ...match, endScores: null })),
    },
  });
  vi.mocked(listStageEntriesForDivision).mockResolvedValue(board.entries);
  return params;
}

beforeEach(() => vi.clearAllMocks());

it('blocks the draw preview if withdrawal reading fails and plans from eligible teams on success', async () => {
  const board = fixtureSwissBoard();
  board.stages = board.stages.slice(0, 1);
  board.matches = board.matches.filter((match) => match.stageId === board.stages[0].id && match.roundNo === 1);
  const params = setup(board);
  const searchParams = Promise.resolve({});
  vi.mocked(listTeamWithdrawals).mockRejectedValueOnce(new Error('offline'));

  const blocked = await DivisionStagesPage({ params, searchParams });
  expect(blocked.props.swissPanels).toMatchObject([
    { nextRound: 2, blockedReason: '無法讀取退賽名單，請重新整理後再抽下一輪。' },
  ]);
  expect(planSwissNextRound).not.toHaveBeenCalled();

  vi.mocked(listTeamWithdrawals).mockResolvedValueOnce([{ teamId: 'team-1', withdrawnAt: board.readAt }]);
  const ready = await DivisionStagesPage({ params, searchParams });
  expect(ready.props.swissPanels).toMatchObject([{ nextRound: 2, blockedReason: null }]);
  expect(planSwissNextRound).toHaveBeenCalledWith(expect.objectContaining({ withdrawnTeamIds: new Set(['team-1']) }));
});

it('moves a withdrawn Swiss leader after all active rows, masking only its displayed rank and labeling the team', async () => {
  const board = fixtureSwissBoard();
  const params = setup(board);
  const leader = board.teams.find((team) => team.id === 'team-1')!.name;
  const firstTableRows = (html: string) => [...(html.split('</table>')[0].matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g))]
    .map(([row]) => row).filter((row) => row.includes('<td'));
  const baseline = firstTableRows(renderToStaticMarkup(await StandingsPage({ params })));
  expect(baseline).toHaveLength(5);
  expect(baseline[0]).toContain(leader);

  vi.mocked(listTeamWithdrawals).mockResolvedValueOnce([{ teamId: 'team-1', withdrawnAt: board.readAt }]);
  const withdrawnRows = firstTableRows(renderToStaticMarkup(await StandingsPage({ params })));
  expect(withdrawnRows).toHaveLength(5);
  expect(withdrawnRows.slice(0, -1)).toEqual(baseline.slice(1));
  const withdrawnLeader = withdrawnRows[4];
  expect(withdrawnLeader.match(/<td\b[^>]*>(.*?)<\/td>/)?.[1]).toContain('>—</span>');
  expect(withdrawnLeader).toContain('>已退賽</span>');
  expect(withdrawnLeader
    .replace('>—</span>', '>1</span>')
    .replace(/<span\b[^>]*>已退賽<\/span>/, '')).toBe(baseline[0]);

  vi.mocked(listTeamWithdrawals).mockResolvedValueOnce([]);
  expect(firstTableRows(renderToStaticMarkup(await StandingsPage({ params })))).toEqual(baseline);
  vi.mocked(listTeamWithdrawals).mockRejectedValueOnce(new Error('offline'));
  expect(firstTableRows(renderToStaticMarkup(await StandingsPage({ params })))).toEqual(baseline);

  expect(toPublicTournamentV1(board, fixtureRules())).toEqual(publicBaseline);
  expect(findChampionDecision(board)).toEqual({
    stageId: 'stage-sw2', stageName: '瑞士制第二階段', teamId: 'team-1',
  });
  expect(confirmationGroups(board.stages[0], board)).toEqual([{
    groupNo: 0, label: board.stages[0].name, complete: true, tied: false,
    submitted: true, confirmed: false, invalid: false,
    ranking: publicBaseline.results.standings[0].rows.map(({ teamId, rank }) => ({ teamId, rank })),
  }]);
});
