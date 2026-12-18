-- M16b (#173, slice A2): anon can no longer read public.tournaments directly.
-- Plan: docs/directory-enumeration-173-plan.md §4.
-- Rollback: docs/rollback/revoke-anon-tournaments-down-m16b.sql (plan §4.1:
-- run it BEFORE reverting the website or running the M16a down script).
--
-- Why: the anon key ships with the website, and with anon's column grants plus
-- `tournaments_public_read` anyone could
--   GET /rest/v1/tournaments?select=public_slug,name,...
-- and list every public tournament's code, including the ones the organiser
-- left out of the directory (subtract the directory RPC and the rest are the
-- "unlisted" ones). Unlisted means "not discoverable", so the table-wide read
-- has to go.
--
-- Prerequisite: M16a (20261022090000_public_tournament_rpc.sql) is applied and
-- the website that reads `/p/<code>` through `get_public_tournament_v1` is
-- live. Every other anon reader already goes through SECURITY DEFINER
-- functions (directory, rules, push registration, announcements), and the
-- child-table policies call private.tournament_is_public(), which is
-- SECURITY DEFINER, so public pages, the App API and Realtime on the child
-- tables keep working.
--
-- Not touched: authenticated grants and the four tournaments_owner_* policies
-- (organisers keep reading their own rows through the cookie client), the
-- child tables, and every function.
--
-- After M16b anon holds no privilege of any kind on public.tournaments and
-- the table has no policy for anon. `supabase db push` runs this file in one
-- transaction, so `set local` scopes the lock timeout to it. Either statement
-- group alone already closes the read (no grant -> 42501; no policy -> 0
-- rows), so no intermediate state reopens anything. Safe to re-run.
set local lock_timeout = '5s';

-- 1. The exact pre-M16b anon column grants (0001_init, cleanup_divisions and
--    M4 `units`), then the table-level revoke, which also clears any column
--    SELECT grant on this table that the list above does not name.
revoke select (id, name, venue, public_slug, is_public, created_at, units)
  on public.tournaments from anon;
revoke select on public.tournaments from anon;

-- 2. The anon-only read policy (M15 narrowed it to anon). The owner policies
--    stay as they are.
drop policy if exists tournaments_public_read on public.tournaments;
