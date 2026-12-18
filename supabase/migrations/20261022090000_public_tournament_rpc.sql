-- M16a (#173, slice A1): read one public tournament by its exact code.
-- Plan: docs/directory-enumeration-173-plan.md §3.
-- Rollback: docs/rollback/public-tournament-rpc-down-m16a.sql.
--
-- The public page and the App API (`src/lib/public/read.ts`) read the
-- tournament behind `/p/<code>` through this function instead of selecting
-- `public.tournaments` as anon. That is what lets M16b later revoke anon's
-- table access: today anon can list every public tournament's code over
-- PostgREST, including the ones the organiser left out of the directory.
--
-- Additive only: no table, grant or policy changes, so the current website
-- (which still selects the table) keeps working while this is applied.
--
-- Shape of the function, on purpose:
--   * exactly one scalar text argument: no arrays, no patterns, so a caller
--     can only test one code per call;
--   * a code that cannot be a code (null, > 64 chars, anything outside
--     [a-z0-9-], uppercase, LIKE/regex wildcards) returns no row before the
--     table is read;
--   * the same predicate as the old read: `public_slug = p_slug and is_public`
--     (no published_at condition, plan §6 Q2 = A);
--   * exactly the anon column list of `PUBLIC_TOURNAMENT_COLUMNS`
--     (src/lib/supabase/database.types.ts); never owner_id,
--     listed_in_directory, published_at or any organiser-only column;
--   * no row for a miss of any kind, so the caller cannot tell "no such code"
--     from "not public" (the website turns both into the same 404).
--
-- Safe to re-run: create or replace; the revoke/grant pair is idempotent.
create or replace function public.get_public_tournament_v1(p_slug text)
returns table (
  id uuid,
  name text,
  venue text,
  public_slug text,
  is_public boolean,
  created_at timestamptz,
  units jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_slug is null or pg_catalog.length(p_slug) > 64 or p_slug !~ '^[a-z0-9-]{6,64}$' then
    return;
  end if;

  return query
    select tournament.id, tournament.name, tournament.venue, tournament.public_slug,
           tournament.is_public, tournament.created_at, tournament.units
    from public.tournaments as tournament
    where tournament.public_slug = p_slug
      and tournament.is_public;
end;
$$;

revoke all on function public.get_public_tournament_v1(text)
  from public, anon, authenticated, service_role;
grant execute on function public.get_public_tournament_v1(text)
  to anon, authenticated;
