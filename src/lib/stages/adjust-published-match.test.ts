import { beforeEach, expect, it, vi } from 'vitest';
import * as actions from '@/app/(app)/t/[id]/schedule/actions';
import { defaultStageConfig } from './config';
import type { MatchRecord, StageRecord } from './types';
import type { EventSchedule } from '@/lib/divisions/types';

const repo = vi.hoisted(() => ({
  tournament: vi.fn(), calls: vi.fn(), revision: vi.fn(), matches: vi.fn(), write: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: async () => ({ id: 'owner' }) }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: repo.tournament, listTeams: async () => [],
}));
vi.mock('@/lib/calls/repository', () => ({ listMatchCalls: repo.calls }));
vi.mock('@/lib/stages/repository', () => ({
  readScheduleRevision: repo.revision, listStages: async () => [stage],
  listMatches: repo.matches, adjustMatchAtomically: repo.write,
}));
vi.mock('@/lib/divisions/repository', () => ({ readEventSchedule: async () => schedule }));

const tournamentId = '10000000-0000-4000-8000-000000000001';
const matchId = '70000000-0000-4000-8000-000000000001';
const revision = 7;
const stage: StageRecord = {
  id: 'stage', divisionId: 'division', stageOrder: 1, name: '預賽',
  format: 'round_robin', config: defaultStageConfig('round_robin'), status: 'active',
};
const match: MatchRecord = {
  id: matchId, stageId: stage.id, matchKey: 'rr:g1:r1:m1', roundNo: 1, groupNo: 1,
  teamAId: 'a', teamBId: 'b', scoreA: null, scoreB: null, matchNo: 12,
  courtNo: 1, scheduledAt: '2026-08-01T09:00:00+08:00', exactTime: true,
  conditional: false, status: 'pending', actualStartedAt: null,
};
const schedule: EventSchedule = {
  courts: [1, 2, 3].map(courtNo => ({ id: String(courtNo), courtNo, name: null })),
  days: [{ id: 'day', date: '2026-08-01', dayOrder: 1, startMinute: 480, endMinute: 1200, breaks: [] }],
  divisions: [{
    id: stage.divisionId, name: '一般組', divisionOrder: 1, courtNos: [1, 2],
    dayIndexes: [0], dayWindows: [{ eventDayId: 'day', startMinute: 540, endMinute: 720 }],
  }],
};
const initial: actions.AdjustState = { error: null, conflicts: [], savedAt: null, pendingPlacement: null };

function form() {
  const data = new FormData();
  for (const [name, value] of Object.entries({
    tournamentId, matchId, courtNo: '2', startTime: '10:00',
    expectedCourtNo: String(match.courtNo), expectedScheduledAt: match.scheduledAt!,
  })) data.set(name, value);
  return data;
}

beforeEach(() => {
  vi.resetAllMocks();
  repo.tournament.mockResolvedValue({ id: tournamentId, isPublic: true, publishedAt: null });
  repo.calls.mockResolvedValue([]);
  repo.revision.mockResolvedValue(revision);
  repo.matches.mockResolvedValue([match]);
  repo.write.mockResolvedValue({ ok: true, revision: revision + 1 });
});

it.each(['called', 'playing'] as const)('A-9 adjustMatch still saves a %s match', async (status) => {
  if (status === 'called') repo.calls.mockResolvedValue([{ matchId }]);
  else repo.matches.mockResolvedValue([{ ...match, status }]);

  expect(await actions.adjustMatch(initial, form())).toMatchObject({ error: null, savedAt: expect.any(Number) });
  expect(repo.write).toHaveBeenCalledOnce();
});
