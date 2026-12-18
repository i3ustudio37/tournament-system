-- M15 (#172): tie-resolution notes, override authors and tournament owner ids
-- are for the owning organiser only. Policies only: no table, column, grant or
-- function changes. Plan: docs/tie-note-privacy-plan.md (v5).
-- Rollback: docs/rollback/tie-note-privacy-down-m15.sql.
--
-- Before M15 each of the three tables had one SELECT policy shared by anon and
-- authenticated, and authenticated holds a whole-table SELECT grant, so any
-- signed-in account could read every column of a public tournament's rows:
-- stage_tie_resolutions.note / created_by, stage_advancement_overrides.created_by
-- and tournaments.owner_id (and the other organiser-only columns). Public
-- readers use the anon client, whose column grants stay as they are.
--
-- After M15:
--   anon           reads public tournaments' rows (unchanged column grants);
--   authenticated  reads only the tournaments it owns (and their child rows).
--
-- Other child tables keep `*_public_read to anon, authenticated`: signed-in
-- viewers subscribe to Realtime (matches, stages) on public pages.
--
-- `supabase db push` runs each migration file in one transaction, so there is
-- no intermediate state in production. The statements are still ordered so
-- that any intermediate state would only be the old behaviour: tournaments
-- first (same lock order as the organiser RPCs: parent, then children), and
-- each child table gets its new policies before the old one is dropped.
set lock_timeout = '5s';

-- 1. tournaments: the public-read policy becomes anon only. authenticated
--    keeps tournaments_owner_select (owner_id = auth.uid()). Same name and
--    predicate, one statement.
alter policy tournaments_public_read on public.tournaments to anon;

-- 2. stage_tie_resolutions (M7): split the shared policy.
create policy stage_tie_resolutions_read_public on public.stage_tie_resolutions
  for select to anon
  using (private.tournament_is_public(tournament_id));
create policy stage_tie_resolutions_read_owner on public.stage_tie_resolutions
  for select to authenticated
  using (private.owns_tournament(tournament_id));
drop policy stage_tie_resolutions_read on public.stage_tie_resolutions;

-- 3. stage_advancement_overrides (M14): the same split.
create policy stage_advancement_overrides_read_public on public.stage_advancement_overrides
  for select to anon
  using (private.tournament_is_public(tournament_id));
create policy stage_advancement_overrides_read_owner on public.stage_advancement_overrides
  for select to authenticated
  using (private.owns_tournament(tournament_id));
drop policy stage_advancement_overrides_read on public.stage_advancement_overrides;

reset lock_timeout;
