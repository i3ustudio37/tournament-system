/**
 * Reads for the tournament list.
 *
 * Server modules only. `server-only` makes a mistaken client import a build
 * error rather than a runtime one, which matters because the alternative — a
 * client-side fetch of this data — is exactly what the list must not do.
 */

import 'server-only';

import { createClient } from '@/lib/supabase/server';
import { organizerListProgress } from './organizer-list';

/**
 * The columns of `tournaments` this app ever selects, plus the team count.
 *
 * Never `*`. `anon` holds a column-level grant on this table (see
 * the named grant in `supabase/migrations/0002_tighten_grants.sql`)
 * and PostgREST expands `*` into every column, `owner_id` included, so a `*`
 * here would work while signed in and fail the moment the same query shape is
 * reused on a public path. Naming the columns keeps the two paths identical.
 *
 * `teams(count)` is an embedded aggregate: one round-trip instead of a second
 * query per row. It resolves through the `teams.tournament_id` foreign key, so
 * RLS on `teams` still applies — a row this operator may not read is not
 * counted.
 */
const LIST_TOURNAMENT_COLUMNS = 'id, name, venue, public_slug, is_public, created_at' as const;
const LIST_COLUMNS = `${LIST_TOURNAMENT_COLUMNS}, teams(count), event_days(day_date, day_order)` as const;
const SETUP_LIST_COLUMNS = `${LIST_TOURNAMENT_COLUMNS}, teams(count), event_days(id, day_date, day_order), courts(court_no), divisions(
  id, name, division_order, division_courts(court_no), division_days(event_day_id),
  division_roster_confirmations(division_id), teams(count), stages(matches(count))
)` as const;

type Count = { count: number };
type TournamentListRow = {
  id: string;
  name: string;
  venue: string | null;
  public_slug: string;
  is_public: boolean;
  created_at: string;
  teams: Count[];
  event_days: { day_date: string; day_order: number; id?: string }[];
  courts?: { court_no: number }[];
  divisions?: {
    id: string;
    name: string;
    division_order: number;
    division_courts: { court_no: number }[];
    division_days: { event_day_id: string }[];
    // The roster confirmation migration has not been added to the generated database types.
    division_roster_confirmations: { division_id: string }[];
    teams: Count[];
    stages: { matches: Count[] }[];
  }[];
};

/** One row of the list, with the count already flattened. */
export interface TournamentSummary {
  id: string;
  name: string;
  /** First trusted event day, when the schedule has been configured. */
  eventDate: string | null;
  /** Last calendar date in the configured event days. */
  eventEndDate: string | null;
  venue: string | null;
  publicSlug: string;
  isPublic: boolean;
  createdAt: string;
  teamCount: number;
  setupProgress?: ReturnType<typeof organizerListProgress>;
}

/**
 * The signed-in operator's tournaments, newest first.
 *
 * `owner_id` is filtered explicitly even though the RLS policy already scopes
 * this to the caller. The redundancy is the point: RLS is one edit away from
 * being widened — a policy rewritten for the public scoreboard, a `using
 * (true)` typed while debugging — and on that day this query still returns one
 * operator's rows instead of everyone's. It costs nothing; the index is
 * `(owner_id, created_at desc)`.
 *
 * Throws on a database error rather than returning an empty list: an empty list
 * is a real state with its own first-run message, and rendering it after a
 * failed query would tell an operator their tournaments are gone.
 */
export async function listTournaments(ownerId: string, includeSetup = false): Promise<TournamentSummary[]> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('tournaments')
    .select(includeSetup ? SETUP_LIST_COLUMNS : LIST_COLUMNS)
    .eq('owner_id', ownerId)
    .order('created_at', { ascending: false })
    .overrideTypes<TournamentListRow[], { merge: false }>();

  if (error) {
    console.error('[tournaments] list failed:', error.code, error.message);
    throw new Error('無法載入賽事列表。');
  }

  return (data ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    eventDate:
      [...row.event_days]
        .sort((left, right) => left.day_date.localeCompare(right.day_date))[0]?.day_date ?? null,
    eventEndDate:
      [...row.event_days]
        .sort((left, right) => right.day_date.localeCompare(left.day_date))[0]?.day_date ?? null,
    venue: row.venue,
    publicSlug: row.public_slug,
    isPublic: row.is_public,
    createdAt: row.created_at,
    // PostgREST returns an embedded aggregate as a one-element array; it is
    // empty for a tournament with no teams.
    teamCount: row.teams[0]?.count ?? 0,
    ...(includeSetup && !row.is_public ? { setupProgress: setupProgressFromRow(row) } : {}),
  }));
}

function setupProgressFromRow(row: TournamentListRow) {
  const courtNos = new Set(row.courts?.map((court) => court.court_no));
  const dayIds = new Set(row.event_days.map((day) => day.id));
  // Aggregate counts keep large stages from sending the match rows to the homepage.
  const divisions = (row.divisions ?? []).map((division) => {
    const matchCounts = division.stages.map((stage) => stage.matches[0]?.count ?? 0);
    return {
      id: division.id,
      name: division.name,
      divisionOrder: division.division_order,
      resourcesReady: division.division_courts.some((court) => courtNos.has(court.court_no))
        && division.division_days.some((day) => dayIds.has(day.event_day_id)),
      rosterConfirmed: division.division_roster_confirmations.length > 0,
      teamCount: division.teams[0]?.count ?? 0,
      stageCount: division.stages.length,
      scheduleGenerated: matchCounts.length > 0 && matchCounts.every((count) => count > 0),
      matchCount: matchCounts.reduce((sum, count) => sum + count, 0),
      completedMatchCount: 0,
    };
  });
  return organizerListProgress({
    tournamentId: row.id,
    isPublic: row.is_public,
    hasTournamentName: row.name.trim().length > 0,
    eventDayCount: row.event_days.length,
    courtCount: courtNos.size,
    matchCount: divisions.reduce((sum, division) => sum + division.matchCount, 0),
    completedMatchCount: 0,
    divisions,
  });
}
