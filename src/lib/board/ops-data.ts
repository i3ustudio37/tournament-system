import { listManualRankings } from '@/lib/stages/manual-rankings';
import { listGroupConfirmations } from '@/lib/stages/group-confirmations';
import 'server-only';

import type { TournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { listStageEntriesForDivision, readCurrentAdvancementSnapshot } from '@/lib/stages/repository';
import { listAdvancementOverrides } from '@/lib/stages/advancement-overrides';
import { listTieResolutions } from '@/lib/stages/tie-resolutions';
import { listDivisionAwardSettings } from '@/lib/divisions/award-settings';
import { listPublicAnnouncements } from '@/lib/public/announcements';
import { createClient } from '@/lib/supabase/server';
import type { OpsData } from './ops-model';

/** Reads only after the route has resolved the owner's tournament snapshot. */
export async function loadOpsData(tournamentId: string, userId: string, snapshot: TournamentRenderSnapshot): Promise<OpsData> {
  if (!userId || snapshot.tournament.id !== tournamentId) throw new Error('Invalid board snapshot');
  const divisions = snapshot.schedule.divisions;
  const targets = divisions.flatMap((division) => snapshot.stages.filter((stage) => stage.divisionId === division.id).sort((a, b) => a.stageOrder - b.stageOrder).slice(1));
  const [entries, overrides, tieResolutions, awardSettings, draws, announcements, groupConfirmations, manualRankings] = await Promise.all([
    Promise.all(divisions.map((division) => listStageEntriesForDivision(tournamentId, division.id))),
    Promise.all(divisions.map((division) => listAdvancementOverrides(tournamentId, snapshot.stages.filter((stage) => stage.divisionId === division.id).map((stage) => stage.id)))),
    listTieResolutions(tournamentId, snapshot.stages.map((stage) => stage.id)),
    listDivisionAwardSettings(tournamentId),
    Promise.all(targets.map(async (target) => [target.id, await readCurrentAdvancementSnapshot(tournamentId, target.id).catch(() => undefined)] as const)),
    snapshot.tournament.publishedAt === null ? Promise.resolve(undefined) : createClient().then((client) => listPublicAnnouncements(tournamentId, client)),
    listGroupConfirmations(tournamentId),
    listManualRankings(tournamentId),
  ]);
  return { readAt: new Date().toISOString(), entries: entries.flat(), manualRankings, groupConfirmations, overrides: overrides.flat(), tieResolutions, awardSettings, draws: Object.fromEntries(draws), announcements };
}
