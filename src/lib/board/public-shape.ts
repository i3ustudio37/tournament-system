import type { TournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import type { PublicBoard } from '@/lib/public/read';
import { toPublicTournamentV1 } from '@/lib/public/contract/to-v1';
import type { OpsData } from './ops-model';

/** Organizer data goes through the public serializer's existing whitelist, even before publication. */
export function toBoardPublicSnapshot(snapshot: TournamentRenderSnapshot, opsData: OpsData, readAt = opsData.readAt) {
  const { id, name, venue, publicSlug, units } = snapshot.tournament;
  const board: PublicBoard = {
    tournament: { id, name, venue, publicSlug, units },
    teams: snapshot.teams, stages: snapshot.stages, matches: snapshot.matches,
    manualRankings: opsData.manualRankings,
    groupConfirmations: opsData.groupConfirmations,
    entries: opsData.entries, schedule: snapshot.schedule, readAt,
    tieResolutions: opsData.tieResolutions, announcements: opsData.announcements,
    advancementOverrides: opsData.overrides, awardSettings: opsData.awardSettings,
  };
  return toPublicTournamentV1(board);
}
