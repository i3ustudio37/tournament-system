import type { TablesInsert } from '@/lib/supabase/database.types';

import type { SlotUpdate } from './propagate';

/** The only columns accepted by apply_advancement_v1's JSON arrays. */
export function buildAdvancementPayload(
  entryRows: readonly TablesInsert<'stage_entries'>[],
  directFills: readonly SlotUpdate[],
  downstreamUpdates: readonly SlotUpdate[],
) {
  const combined = new Map([...directFills, ...downstreamUpdates]
    .map((fill) => [fill.matchId, fill]));

  return {
    entries: entryRows.map((row) => ({
      team_id: row.team_id,
      group_no: row.group_no ?? null,
      seed_in_stage: row.seed_in_stage ?? null,
    })),
    fills: [...combined.values()].map((fill) => ({
      match_id: fill.matchId,
      team_a_id: fill.teamAId,
      team_b_id: fill.teamBId,
    })),
  };
}
