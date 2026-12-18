import 'server-only';

import { listCourtDisables, listMatchCalls } from '@/lib/calls/repository';
import { loadTournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { readScheduleRevision } from '@/lib/stages/repository';
import type { Json } from '@/lib/supabase/database.types';
import { createClient } from '@/lib/supabase/server';
import { readAllRows } from '@/lib/supabase/read-all-rows';
import { buildBoardData, type BoardData } from './model';
import type { LiveFinishedMatch } from './live-buffer';

const FINISHED_COLUMNS = 'id,stage_id,match_no,team_a_id,team_b_id,actual_finished_at,stage:stages!matches_stage_id_division_id_fkey(config)' as const;

function jsonObject(value: Json | undefined) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

interface LiveBufferContext {
  board: BoardData;
  finished: LiveFinishedMatch[];
  teamNames: ReadonlyMap<string, string>;
}

/** Finish timestamps are read only for the authenticated organizer's board. */
export async function readLiveBufferContext(tournamentId: string, ownerId: string): Promise<LiveBufferContext> {
  const snapshot = await loadTournamentRenderSnapshot(tournamentId, ownerId);
  if (snapshot === null) throw new Error('Board snapshot unavailable');
  const client = await createClient();
  const [calls, disabledCourts, finishedRows] = await Promise.all([
    listMatchCalls(tournamentId),
    listCourtDisables(tournamentId),
    readAllRows(async (from, to) => {
      const { data, error } = await client.from('matches').select(FINISHED_COLUMNS)
        .eq('tournament_id', tournamentId).eq('status', 'done')
        .not('actual_finished_at', 'is', null).order('id').range(from, to);
      if (error || !Array.isArray(data)) throw new Error('Finished matches unavailable');
      return data;
    }),
  ]);
  if (await readScheduleRevision(tournamentId) !== snapshot.revision) throw new Error('Board snapshot changed');
  const finished = finishedRows.map((row): LiveFinishedMatch => {
    const bufferMinutes = jsonObject(jsonObject(row.stage?.config)?.time)?.bufferMinutes;
    if (typeof bufferMinutes !== 'number' || !Number.isSafeInteger(bufferMinutes) || bufferMinutes < 0
      || typeof row.actual_finished_at !== 'string' || !Number.isFinite(Date.parse(row.actual_finished_at))
      || typeof row.id !== 'string' || typeof row.stage_id !== 'string'
      || (row.team_a_id !== null && typeof row.team_a_id !== 'string')
      || (row.team_b_id !== null && typeof row.team_b_id !== 'string')
      || (row.match_no !== null && !Number.isSafeInteger(row.match_no))) {
      throw new Error('Invalid finished match record');
    }
    return { id: row.id, stageId: row.stage_id, matchNo: row.match_no, teamAId: row.team_a_id,
      teamBId: row.team_b_id, actualFinishedAt: row.actual_finished_at, bufferMinutes };
  });
  return {
    board: buildBoardData(snapshot, calls, Date.now(), new Set(disabledCourts)),
    finished,
    teamNames: new Map(snapshot.teams.map(({ id, name }) => [id, name])),
  };
}
