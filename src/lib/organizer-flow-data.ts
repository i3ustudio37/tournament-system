import 'server-only';

import { cache } from 'react';

import { readEventSchedule, readSchedulePolicy } from '@/lib/divisions/repository';
import { readRevisionConsistentSnapshot } from '@/lib/revision-snapshot';
import { readRules } from '@/lib/rules/repository';
import {
  listScoredMatches,
  listStages,
  readScheduleRevision,
} from '@/lib/stages/repository';
import { getTournamentDetail, listTeams } from '@/lib/teams/repository';
import type { ScheduleEditFields } from '@/lib/stages/schedule-edit-model';
import { readAllRows } from '@/lib/supabase/read-all-rows';
import { createClient } from '@/lib/supabase/server';

export interface TournamentRenderSnapshot {
  tournament: NonNullable<Awaited<ReturnType<typeof getTournamentDetail>>>;
  revision: number;
  schedule: Awaited<ReturnType<typeof readEventSchedule>>;
  teams: Awaited<ReturnType<typeof listTeams>>;
  stages: Awaited<ReturnType<typeof listStages>>;
  matches: Awaited<ReturnType<typeof listScoredMatches>>;
  rules?: Awaited<ReturnType<typeof readRules>>;
}

async function loadTournamentRenderSnapshotUncached(
  tournamentId: string,
  ownerId: string,
  includeRules = false,
): Promise<TournamentRenderSnapshot | null> {
  const tournament = await getTournamentDetail(tournamentId, ownerId);

  if (tournament === null) return null;

  const { revision, data } = await readRevisionConsistentSnapshot(
    () => readScheduleRevision(tournament.id),
    async () => {
      const [eventSchedule, courtSharing, teams, stages, matches, rules] = await Promise.all([
        readEventSchedule(tournament.id),
        // 共用場地排法（#44）：試排、預計結束時間、瑞士制預覽都從這份快照取。
        readSchedulePolicy(tournament.id),
        listTeams(tournament.id),
        listStages(tournament.id),
        listScoredMatches(tournament.id),
        includeRules ? readRules(tournament.id, ownerId).catch((error: unknown) => {
          console.error('[board] rules read failed:', error);
          return null;
        }) : undefined,
      ]);

      return { schedule: { ...eventSchedule, courtSharing }, teams, stages, matches, rules };
    },
  );

  return { tournament, revision, ...data };
}

/**
 * One request-render snapshot shared by the tournament layout and its page.
 * Only the complete revision-verified result is memoized; reads inside a retry
 * always hit the repositories again, so old rows cannot be paired with a new
 * revision.
 */
export const loadTournamentRenderSnapshot = cache(loadTournamentRenderSnapshotUncached);

export const loadScheduleEditFields = cache(async (snapshot: TournamentRenderSnapshot): Promise<ScheduleEditFields[] | null> => {
  if (snapshot.matches.length === 0) return [];
  const { id } = snapshot.tournament;
  const client = await createClient();
  try {
    const { revision, data } = await readRevisionConsistentSnapshot(
      () => readScheduleRevision(id),
      () => readAllRows(async (from, to) => {
        const { data, error } = await client.from('matches')
          .select('id,schedule_locked,generated_court_no,generated_scheduled_at')
          .eq('tournament_id', id).order('id').range(from, to)
          .overrideTypes<ScheduleEditFields[], { merge: false }>();
        if (error) throw error;
        return data ?? [];
      }),
    );
    return revision === snapshot.revision ? data : null;
  } catch {
    return null;
  }
});
