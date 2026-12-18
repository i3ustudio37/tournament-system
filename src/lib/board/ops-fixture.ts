import type { TournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import type { PublicBoardSnapshot } from '@/lib/public/contract/to-v1';
import type { OpsData } from './ops-model';

/** Adapt shared contract fixtures to the organizer repository's richer records. */
export function organizerFixture(board: PublicBoardSnapshot): { snapshot: TournamentRenderSnapshot; ops: OpsData } {
  return {
    snapshot: {
      tournament: { ...board.tournament, isPublic: false, publishedAt: null, createdAt: board.readAt, teamCount: board.teams.length, stageCount: board.stages.length },
      teams: board.teams, stages: board.stages, matches: board.matches.map((match) => ({ ...match, endScores: null })),
      schedule: board.schedule, revision: 1,
    },
    ops: { manualRankings: board.manualRankings, readAt: board.readAt, entries: board.entries, tieResolutions: board.tieResolutions ?? [], overrides: board.advancementOverrides ?? [], awardSettings: board.awardSettings ?? [], announcements: board.announcements, draws: {} },
  };
}
