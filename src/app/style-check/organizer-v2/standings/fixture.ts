import type { OrganizerFlowSnapshot } from '@/lib/organizer-flow';
import type { TournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import type { StageRecord } from '@/lib/stages/types';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

const time = { mode: 'timed', minutes: 30, bufferMinutes: 10 } as const;
const day = { id: 'day-one', date: '2026-12-12', dayOrder: 1, startMinute: 480, endMinute: 1020, breaks: [] };

export const divisions = [
  ['open', '公開組'],
  ['masters', '全國社區交流長青混合三人組暨跨縣市友誼邀請組'],
  ['women', '女子組'],
  ['senior', '樂齡組'],
  ['youth', '青少年組'],
  ['u13', 'U13'],
  ['u10', 'U10'],
  ['empty', '體驗組'],
].map(([id, name], index) => ({ id, name, divisionOrder: index + 1, stageCount: id === 'open' ? 2 : id === 'empty' ? 0 : 1 }));

// A three-way tie straddles the two qualifying places in the open division.
const results = [
  [1, 2, 1, 13, 7], [1, 1, 3, 13, 7],
  [2, 3, 2, 13, 7], [2, 4, 1, 6, 13],
  [3, 3, 4, 13, 6], [3, 2, 4, 13, 6],
] as const;

const teams = divisions.filter(division => division.stageCount > 0).flatMap(division =>
  ['星風滾球社', '星藍滾球俱樂部', '松山運動中心', '海風滾球隊'].map((name, index) => ({
    ...EMPTY_TEAM_STAFF, id: `${division.id}-${index + 1}`, divisionId: division.id,
    name: division.id === 'masters' && index === 0 ? '星風滾球社年度友誼交流賽長青三人代表隊' : name,
    org: null, seed: null, teamNo: index + 1,
  })),
);
const stages = divisions.filter(division => division.stageCount > 0).flatMap((division): StageRecord[] => {
  const qualifying: StageRecord = {
    id: `${division.id}-rr`, divisionId: division.id, stageOrder: 1, name: '循環預賽',
    format: 'round_robin', status: 'complete',
    config: { format: 'round_robin', time, pointsToWin: 13, allowDraws: true,
      tiebreakRule: 'h2h-ratio-v1', advanceCount: division.id === 'open' ? 2 : null },
  };
  if (division.id !== 'open') return [qualifying];
  return [qualifying, {
    id: 'open-final', divisionId: division.id, stageOrder: 2, name: '決賽',
    format: 'single_elim', status: 'draft', config: { format: 'single_elim', time, pointsToWin: 13 },
  }];
});
const matches = stages.filter(stage => stage.format === 'round_robin').flatMap(stage =>
  results.map(([roundNo, teamA, teamB, scoreA, scoreB], index): TournamentRenderSnapshot['matches'][number] => ({
    id: `${stage.id}-m${index + 1}`, stageId: stage.id,
    matchKey: `rr:g1:r${roundNo}:m${index % 2 + 1}`, roundNo, groupNo: null,
    teamAId: `${stage.divisionId}-${teamA}`, teamBId: `${stage.divisionId}-${teamB}`,
    scoreA, scoreB,
    matchNo: index + 1, courtNo: index % 2 + 1,
    scheduledAt: null, exactTime: true, conditional: false, status: 'done', endScores: null,
  })),
);

export const entries = teams.map(team => ({
  stageId: `${team.divisionId}-rr`, teamId: team.id, groupNo: null, seedInStage: team.teamNo,
}));

export const tournament = {
  id: 'standings-specimen', name: '星芽盃滾球錦標賽', venue: '河濱滾球場',
  publicSlug: 'standings-specimen', isPublic: true, publishedAt: '2026-12-10T00:00:00Z',
  createdAt: '2026-11-01T00:00:00Z', units: {}, stageCount: stages.length, teamCount: teams.length,
};

export const snapshot: TournamentRenderSnapshot = {
  tournament, revision: 1, teams, stages, matches,
  schedule: {
    days: [day],
    courts: [1, 2].map(courtNo => ({ id: `court-${courtNo}`, courtNo, name: null })),
    divisions: divisions.map(division => ({ ...division, courtNos: [1, 2], dayIndexes: [0], dayWindows: [] })),
  },
};

export const flow: OrganizerFlowSnapshot = {
  tournamentId: tournament.id, isPublic: tournament.isPublic, eventDayCount: 1, courtCount: 2,
  matchCount: matches.length, completedMatchCount: matches.length,
  divisions: divisions.map(division => {
    const hasMatches = division.stageCount > 0;
    const matchCount = hasMatches ? results.length : 0;
    return { ...division, teamCount: hasMatches ? 4 : 0, matchCount, completedMatchCount: matchCount,
      resourcesReady: true, scheduleGenerated: hasMatches };
  }),
};
