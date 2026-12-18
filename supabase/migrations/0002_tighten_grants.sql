-- ===========================================================================
-- Tighten table privileges
--
-- Why this exists
-- ---------------
-- `0001_init.sql` grants a deliberately small privilege set: `anon` gets SELECT
-- on a column list of `tournaments` and SELECT on the child tables;
-- `authenticated` gets SELECT/INSERT/UPDATE/DELETE and nothing more.
--
-- That file was written and reviewed without a database to run it against, and
-- the assumption underneath it was wrong. Supabase ships default privileges on
-- the `public` schema:
--
--     alter default privileges in schema public
--       grant all on tables to anon, authenticated, service_role;
--
-- Those fire at CREATE TABLE time, before any statement in 0001's grants
-- section runs. So every table came into existence with ALL already granted to
-- `anon`, and 0001's grants were additive on top of that — they widened
-- nothing, but they restricted nothing either.
--
-- Confirmed against the live database rather than inferred: an anonymous
-- INSERT into `tournaments` returns
--
--     42501  new row violates row-level security policy for table "tournaments"
--
-- and not `permission denied for table tournaments`. The first error means the
-- grant was present and RLS refused the row; the second is what a missing grant
-- looks like. `anon` therefore held INSERT, UPDATE and DELETE on all five
-- tables.
--
-- What was actually at risk
-- -------------------------
-- Writes were never open: RLS has no permissive INSERT/UPDATE/DELETE policy for
-- `anon`, so every attempt was refused. Two things were wrong anyway.
--
--   1. `tournaments.owner_id` was readable by anonymous visitors. RLS filters
--      rows, never columns, and a table-level SELECT satisfies the per-column
--      check on its own — which is exactly why 0001 grants a column list rather
--      than granting the table and revoking one column. The column list only
--      binds if no table-level grant is present, and one was.
--      `GET /rest/v1/tournaments?select=owner_id&is_public=eq.true` would have
--      returned the auth.users id of every owner who published anything.
--
--   2. The write barrier was one layer deep instead of two. Grants and RLS are
--      meant to be independent: a mistake in a policy should still meet a role
--      that was never granted INSERT. With ALL granted, a single bad policy —
--      or `alter table ... disable row level security` typed in the wrong SQL
--      Editor tab — is the whole boundary.
--
-- REVOKE first, then re-grant. Granting alone cannot narrow an existing
-- privilege set; only a revoke can.
--
-- This file IS re-runnable: revoke and grant are both idempotent.
-- ===========================================================================

-- `service_role` is deliberately untouched. It carries BYPASSRLS and is the
-- role Supabase's own internals use; narrowing it here would break things this
-- migration has no business touching. It must never reach the browser.
revoke all on public.tournaments   from anon, authenticated;
revoke all on public.teams         from anon, authenticated;
revoke all on public.stages        from anon, authenticated;
revoke all on public.stage_entries from anon, authenticated;
revoke all on public.matches       from anon, authenticated;

-- Re-grant exactly the set 0001 describes. Kept identical to that file on
-- purpose: if the two ever disagree, this one is the state of the database.

grant usage on schema public to anon, authenticated;

-- Column list, not the whole table. `owner_id`, and only `owner_id`, is absent.
grant select (id, name, event_date, venue, public_slug, is_public, created_at)
  on public.tournaments to anon;

grant select
  on public.teams, public.stages, public.stage_entries, public.matches
  to anon;

-- Not `all`: that also carries TRUNCATE, which RLS does not apply to, so a
-- single authenticated call could empty a table across every tenant. It would
-- likewise hand out REFERENCES and TRIGGER, which no API client needs.
grant select, insert, update, delete
  on public.tournaments, public.teams, public.stages,
     public.stage_entries, public.matches
  to authenticated;

-- ---------------------------------------------------------------------------
-- Stop the same thing happening to the next table
--
-- The default privileges that caused this are attached to the role that creates
-- the objects. Dropping them means a table added by a later migration does not
-- silently arrive with ALL granted to `anon`; it arrives unreachable until
-- someone writes a grant, which is the failure direction we want.
-- ---------------------------------------------------------------------------

alter default privileges in schema public
  revoke all on tables from anon, authenticated;

alter default privileges in schema public
  revoke all on sequences from anon, authenticated;

alter default privileges in schema public
  revoke all on functions from anon, authenticated;
