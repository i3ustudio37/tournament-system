import type { ManualRankingRecord } from '@/lib/stages/manual-ranking-records';
/**
 * The public scoreboard's read model — the I/O half.
 *
 * Server modules only. Everything here runs as `anon` — for a spectator and
 * for a signed-in director who opened their own link alike — through the
 * cookieless client (`@/lib/supabase/public`): the request's session cookies
 * are never read, and no `Set-Cookie` can come out of a public read (#54,
 * ADR 0015). Three more things keep the page honest, and all three are
 * load-bearing:
 *
 *   1. **One exact code, through `get_public_tournament_v1` (M16a, #173).**
 *      The tournament row is never selected from the table: the RPC takes one
 *      scalar code, refuses anything that cannot be a code, and returns only
 *      the `PUBLIC_TOURNAMENT_COLUMNS` columns — never `owner_id`,
 *      `listed_in_directory` or `published_at`. A table read would let a
 *      visitor list every public code, including the ones left out of the
 *      directory; one code per call does not.
 *
 *   2. **`is_public` is decided in the database, not just by RLS.** The RPC's
 *      predicate is `public_slug = p_slug and is_public`, the same question the
 *      URL asks — *is this published?* — whoever calls it, so a director who
 *      opens their own draft at `/p/<slug>` gets the same 404 a stranger does.
 *
 *   3. **One `null` for every miss.** No such slug, a slug that is not
 *      published, and a slug that cannot be a slug all return the same `null`,
 *      which the route turns into the same 404. Distinguishing them tells
 *      whoever guessed the slug that the tournament exists — the one fact
 *      `is_public = false` is there to hide.
 *
 * The child tables go the same way since #181 (M18a): one exact-code call to
 * `get_public_board_v1` returns every array of the board — the same columns
 * and the same total order the repository readers select — or `null` on any
 * miss, so no public read selects a child table any more and a later
 * migration can revoke their anon grants. The arrays are converted with the
 * repository readers' own row mappers (`toTeamRecord`, `stageFromRow`, …),
 * which is what keeps the public page from drifting away from the private
 * ones. Announcements stay on their own RPC (`public_announcements_v1`).
 * Since M18c (#181) anon holds no grant on the child tables at all, so this
 * RPC is the only way the public board reaches them.
 */

import 'server-only';
import { readManualRanking } from '@/lib/stages/manual-ranking-records';
import { readGroupConfirmation } from '@/lib/stages/group-confirmation-records';
import type { GroupConfirmationRecord } from '@/lib/stages/group-confirmation';

import { PUBLIC_SECONDARY_READ_TIMEOUT_MS, withAbortTimeout } from './timeout';

import {
  courtFromRow,
  divisionFromRow,
  eventDayFromRow,
  type CourtRow,
  type DivisionRow,
  type EventDayRow,
} from '@/lib/divisions/repository';
import type { EventSchedule } from '@/lib/divisions/types';
import {
  matchFromRow,
  stageEntryFromRow,
  stageFromRow,
  type MatchRow,
  type StageEntryRow,
  type StageRow,
} from '@/lib/stages/repository';
import type { StageEntryRecord } from '@/lib/stages/repository';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { createPublicClient } from '@/lib/supabase/public';
import type { DatabaseClient } from '@/lib/supabase/server';
import { toTeamRecord, type TeamRecord } from '@/lib/teams/repository';
import type { AdvancementOverride } from '@/lib/stages/advance';
import { readAdvancementOverrideRow } from '@/lib/stages/advancement-override-records';
import { readAwardSettingRow, type DivisionAwardSetting } from '@/lib/divisions/award-places';
import { readTieResolutionRow, type TieResolutionRecord } from '@/lib/stages/tie-resolution-records';
import { readTournamentUnits, type TournamentUnits } from '@/lib/tournaments/units';

import { isPublicSlug } from './board';
import { listPublicAnnouncements } from './announcements';
import type { PublicAnnouncementV1 } from './contract/v1';

/** A published tournament, in the columns a spectator is allowed to see. */
export interface PublicTournament {
  id: string;
  name: string;
  venue: string | null;
  publicSlug: string;
  /** 賽事單位（M4），依顯示順序整理；沒有就是 `{}`。 */
  units: TournamentUnits;
}

export interface PublicBoard {
  manualRankings?: ManualRankingRecord[];
  groupConfirmations?: GroupConfirmationRecord[];
  announcements?: PublicAnnouncementV1[];
  tournament: PublicTournament;
  teams: TeamRecord[];
  stages: StageRecord[];
  matches: MatchRecord[];
  entries: StageEntryRecord[];
  /** #19: recorded play-offs (no notes on the public read). */
  tieResolutions?: TieResolutionRecord[];
  /** 主辦方調整: removed teams (no reasons on the public read). */
  advancementOverrides?: AdvancementOverride[];
  /** 頒獎名額 (M17): per division, only those that are set. */
  awardSettings?: DivisionAwardSetting[];
  /** 這場賽事的組別、比賽日與場地。看板用它排出球場欄位與日期分頁。 */
  schedule: EventSchedule;
  /** When this snapshot was read, so the page can say how fresh it is. */
  readAt: string;
}

/**
 * The published tournament behind a slug, or `null`.
 *
 * Throws on a database error rather than returning `null`: a failed query and an
 * unpublished tournament are different things, and rendering the second for the
 * first would quietly turn a broken grant into a 404 on every public link —
 * exactly the failure this file's header exists to prevent.
 */
export async function getPublicTournament(slug: string): Promise<PublicTournament | null> {
  if (!isPublicSlug(slug)) return null;

  return readPublishedTournament(createPublicClient(), slug);
}

async function readPublishedTournament(
  supabase: DatabaseClient,
  slug: string,
): Promise<PublicTournament | null> {
  // #173: one exact code through the RPC, never a select on `tournaments`.
  // The RPC returns exactly PUBLIC_TOURNAMENT_COLUMNS (pinned by
  // supabase/tests/public_tournament_rpc_test.sql), so the mapping below and
  // the anon contract stay as they were.
  const { data, error } = await supabase
    .rpc('get_public_tournament_v1', { p_slug: slug })
    .maybeSingle();

  if (error) {
    console.error('[public] tournament lookup failed:', error.code, error.message);
    throw new Error('無法載入賽事資料。');
  }

  if (!data) return null;

  return {
    id: data.id,
    name: data.name,
    venue: data.venue,
    publicSlug: data.public_slug,
    units: readTournamentUnits(data.units),
  };
}

/** Everything `/p/[slug]` renders, in one pass, or `null` for a 404. */
export async function readPublicBoard(slug: string): Promise<PublicBoard | null> {
  if (!isPublicSlug(slug)) return null;

  // One anon client for the whole snapshot, so no part of the board falls back
  // to the cookie client.
  const supabase = createPublicClient();
  const tournament = await readPublishedTournament(supabase, slug);

  if (tournament === null) return null;

  const [board, announcements] = await Promise.all([
    readBoardRows(supabase, slug),
    withAbortTimeout(
      (signal) => listPublicAnnouncements(tournament.id, supabase, signal),
      PUBLIC_SECONDARY_READ_TIMEOUT_MS,
      'announcements',
    ).catch(() => {
      console.error('[public] announcements unavailable: timed out');
      return undefined;
    }),
  ]);

  // Unpublished between the two calls: the same 404 as any other miss.
  if (board === null) return null;

  const days = board.event_days.map(eventDayFromRow);
  const indexByDayId = new Map(days.map((day, index) => [day.id, index]));

  return {
    tournament,
    ...(board.group_manual_rankings === undefined ? {} : { manualRankings: board.group_manual_rankings.flatMap(row => { const r = readManualRanking(row); return r ? [r] : []; }) }),
    groupConfirmations: (board.group_confirmations ?? []).flatMap(row => { const r = readGroupConfirmation(row); return r ? [r] : []; }),
    ...(announcements === undefined ? {} : { announcements }),
    teams: board.teams.map(toTeamRecord),
    stages: board.stages.map(stageFromRow),
    matches: board.matches.map(matchFromRow),
    entries: board.stage_entries.map(stageEntryFromRow),
    tieResolutions: board.tie_resolutions.flatMap((row) => {
      const record = readTieResolutionRow(row);
      return record ? [record] : [];
    }),
    advancementOverrides: board.advancement_overrides.flatMap((row) => {
      const record = readAdvancementOverrideRow(row);
      return record ? [record] : [];
    }),
    awardSettings: board.award_settings.flatMap((row) => {
      const setting = readAwardSettingRow(row);
      return setting ? [setting] : [];
    }),
    schedule: {
      days,
      courts: board.courts.map(courtFromRow),
      divisions: board.divisions.map((row) => divisionFromRow(row, indexByDayId)),
    },
    readAt: new Date().toISOString(),
  };
}

/**
 * What `get_public_board_v1` (M18a) returns: the public read columns of each
 * child table, in the readers' order. The element shapes are the repository
 * readers' row types, because the RPC selects exactly their column lists
 * (pinned by `supabase/tests/public_board_rpc_test.sql`).
 */
interface PublicBoardRows {
  group_confirmations?: unknown[];
  group_manual_rankings?: unknown[];
  teams: Parameters<typeof toTeamRecord>[0][];
  stages: StageRow[];
  stage_entries: StageEntryRow[];
  matches: MatchRow[];
  divisions: DivisionRow[];
  event_days: EventDayRow[];
  courts: CourtRow[];
  tie_resolutions: unknown[];
  advancement_overrides: unknown[];
  award_settings: unknown[];
}

const BOARD_KEYS = [
  'teams', 'stages', 'stage_entries', 'matches', 'divisions', 'event_days', 'courts',
  'tie_resolutions', 'advancement_overrides', 'award_settings',
] as const satisfies readonly (keyof PublicBoardRows)[];

/**
 * The board arrays behind one code, or `null` when the RPC finds no public
 * tournament. Throws on a database error or a malformed answer, for the same
 * reason `readPublishedTournament` does: a broken read is not a 404.
 */
async function readBoardRows(
  supabase: DatabaseClient,
  slug: string,
): Promise<PublicBoardRows | null> {
  const { data, error } = await supabase.rpc('get_public_board_v1', { p_slug: slug });

  if (error) {
    console.error('[public] board read failed:', error.code, error.message);
    throw new Error('無法載入賽事資料。');
  }

  if (data === null || data === undefined) return null;

  if (
    typeof data !== 'object' ||
    Array.isArray(data) ||
    !BOARD_KEYS.every((key) => Array.isArray((data as Record<string, unknown>)[key]))
  ) {
    console.error('[public] board read returned an unexpected shape');
    throw new Error('無法載入賽事資料。');
  }

  if ('group_manual_rankings' in data && !Array.isArray(data.group_manual_rankings)) throw new Error('無法載入賽事資料。');
  if ('group_confirmations' in data && !Array.isArray(data.group_confirmations)) throw new Error('無法載入賽事資料。');
  return data as unknown as PublicBoardRows;
}
