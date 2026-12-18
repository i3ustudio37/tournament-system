-- M18c (#181, slice S3 / PR-B): the anon key can no longer read the public
-- child tables directly, and a signed-in non-owner can no longer read other
-- organisers' published child rows either.
-- Plan: docs/public-board-181-plan.md §3 S3, §5 (rollback order), §8 (stops).
-- Rollback: docs/rollback/revoke-public-child-reads-down-m18c.sql. Run it
-- BEFORE rolling the website back to a version that reads the child tables
-- (plan §5); the other order breaks every /p/* page and the App API.
--
-- Why: the anon key ships with the website, and with the table grants plus the
-- `*_public_read` policies anyone could
--   GET /rest/v1/teams?select=*
-- and page through every published tournament's teams, matches, schedule and
-- records without knowing a single tournament code (and, with `tournament_id`,
-- correlate them). Public pages only ever need one tournament by its exact
-- code, which `get_public_board_v1` (M18a, SECURITY DEFINER) now serves.
--
-- Prerequisite: M18a (20261023090000_public_board_rpc.sql) and M18b
-- (20261023091000_public_board_broadcast.sql) are applied, and the website
-- that reads /p/<code> through `get_public_tournament_v1` +
-- `get_public_board_v1` and listens on the private `board:<code>` broadcast
-- is live. Nothing in the website, the App API or the App reads these tables
-- with the anon key any more, or subscribes to `postgres_changes` on them.
--
-- What it removes (nothing else is changed):
--   1. every anon read grant on the 12 tables, listed exactly as granted:
--      table-level SELECT on 10 tables (0001_init / 0002_tighten_grants,
--      0003_divisions, M17 division_award_settings) and the column grants on
--      stage_tie_resolutions (M7, 9 columns) and stage_advancement_overrides
--      (M14, 7 columns). anon held nothing else on these tables.
--   2. the 12 public-read policies. Nine (0001_init, 0003_divisions) were
--      `to anon, authenticated`, so dropping them also ends a signed-in
--      non-owner's read of other organisers' published rows; three (M15 and
--      M17) were already anon-only.
--   3. matches and stages from the `supabase_realtime` publication: with no
--      anon read and no public policy, nobody but the owner could receive
--      `postgres_changes` on them, and nothing subscribes any more. The
--      publication's own flags (`publish`) are left as they are.
--
-- Not touched: authenticated's grants and every `*_owner_*` / `*_read_owner`
-- policy (organisers keep reading and writing their own rows through the
-- cookie client), service_role, every function and trigger (the M18b
-- broadcast triggers keep running), tournaments (M16b), and
-- `supabase_realtime_messages_publication`.
--
-- Single transaction (`supabase db push` runs each file in one), so
-- `set local` scopes the lock timeout to it. Each group alone already closes
-- the anon read (no grant -> 42501; no policy -> 0 rows), so no intermediate
-- state reopens anything. Safe to re-run: revokes are idempotent, policies use
-- `if exists`, and only tables still in the publication are dropped from it.
set local lock_timeout = '5s';

-- 1. anon grants --------------------------------------------------------------
--    Column grants first (they are separate ACL entries that a table-level
--    revoke would not clear by name), then the table-level SELECT on every one
--    of the 12 tables, which also clears any column SELECT grant on them that
--    the lists above do not name.
revoke select (id, tournament_id, stage_id, group_no, scope, team_ids, team_set, method, created_at)
  on public.stage_tie_resolutions from anon;
revoke select (id, tournament_id, stage_id, team_id, kind, replacement_team_id, created_at)
  on public.stage_advancement_overrides from anon;

revoke select on public.teams from anon;
revoke select on public.stages from anon;
revoke select on public.stage_entries from anon;
revoke select on public.matches from anon;
revoke select on public.divisions from anon;
revoke select on public.event_days from anon;
revoke select on public.courts from anon;
revoke select on public.division_courts from anon;
revoke select on public.division_days from anon;
revoke select on public.division_award_settings from anon;
revoke select on public.stage_tie_resolutions from anon;
revoke select on public.stage_advancement_overrides from anon;

-- 2. public-read policies -----------------------------------------------------
--    `to anon, authenticated` (0001_init, 0003_divisions):
drop policy if exists teams_public_read on public.teams;
drop policy if exists stages_public_read on public.stages;
drop policy if exists stage_entries_public_read on public.stage_entries;
drop policy if exists matches_public_read on public.matches;
drop policy if exists divisions_public_read on public.divisions;
drop policy if exists event_days_public_read on public.event_days;
drop policy if exists courts_public_read on public.courts;
drop policy if exists division_courts_public_read on public.division_courts;
drop policy if exists division_days_public_read on public.division_days;
--    `to anon` (M15 tie_note_privacy, M17 division_award_settings):
drop policy if exists stage_tie_resolutions_read_public on public.stage_tie_resolutions;
drop policy if exists stage_advancement_overrides_read_public on public.stage_advancement_overrides;
drop policy if exists division_award_settings_read_public on public.division_award_settings;

-- 3. Realtime publication -----------------------------------------------------
--    Equivalent to
--      alter publication supabase_realtime drop table public.matches, public.stages;
--    but only for the tables still in it, so a re-run does not fail.
do $$
declare
  v_tables text;
begin
  select pg_catalog.string_agg(pg_catalog.format('%I.%I', schemaname, tablename), ', '
                               order by tablename)
    into v_tables
  from pg_catalog.pg_publication_tables
  where pubname = 'supabase_realtime'
    and schemaname = 'public'
    and tablename in ('matches', 'stages');

  if v_tables is not null then
    execute 'alter publication supabase_realtime drop table ' || v_tables;
  end if;
end;
$$;
