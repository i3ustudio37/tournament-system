-- Organizer v2 S07 (TEAM1/TEAM2): per-division roster confirmation.
-- Contract: docs/organizer-setup-impl-plan.md §5f「資料庫（A 部分）」and the
-- 2026-11-21 security review dispositions SR1-SR11.
--
-- Adds, and only adds (plan §2 migration rules 1-2):
--   * table    public.division_roster_confirmations (a row = confirmed)
--   * RPC      public.set_division_roster_confirmation_v1(uuid, uuid, boolean)
--   * trigger  private.clear_division_roster_confirmation() +
--              teams_clear_roster_confirmation on public.teams
--   * a one-time legacy backfill.
-- No existing function, policy, column or trigger is redefined. The public
-- reads (get_public_tournament_v1, get_public_board_v1) are untouched and do
-- not see the new table. The table is not added to supabase_realtime.
--
-- Old code never reads or writes the table; the only effect it can observe is
-- one extra AFTER row trigger on teams, which never raises and touches no
-- other table. Rollback is the commented "down" section at the end.
--
-- Security notes:
--   * The RPC is SECURITY DEFINER (RLS is bypassed), so every read and write
--     carries BOTH p_tournament_id and p_division_id.
--   * Every refusal (no login, not the owner, lock refused, no such tournament,
--     division not in this tournament) returns the same {ok:false, code:
--     'not_found'}, so the call reveals nothing about what exists (SR7).
--   * The trigger function is SECURITY DEFINER so a client-side teams write
--     can clear the row although authenticated holds only SELECT on the table.
--     It does no ownership check and never raises: during a tournament delete
--     cascade the parent row is already invisible (SR2).
--   * The table is not FORCE ROW LEVEL SECURITY: the definer functions are
--     owned by postgres, the table owner, and must bypass RLS (SR2).
set lock_timeout = '5s';

-- 1. Table -----------------------------------------------------------------------
create table public.division_roster_confirmations (
  division_id   uuid primary key,
  tournament_id uuid not null,
  confirmed_by  uuid,
  confirmed_at  timestamptz not null,
  legacy        boolean not null default false,
  -- Target divisions_id_tournament_id_key: a confirmation can only name a
  -- division of its own tournament, and goes away with the division.
  constraint division_roster_confirmations_division_fk
    foreign key (division_id, tournament_id)
    references public.divisions (id, tournament_id) on delete cascade,
  -- A legacy (backfilled) row has no author; an organiser's row always has one.
  constraint division_roster_confirmations_legacy_check
    check ((legacy and confirmed_by is null) or (not legacy and confirmed_by is not null))
);

create index division_roster_confirmations_tournament_idx
  on public.division_roster_confirmations (tournament_id, division_id);

alter table public.division_roster_confirmations owner to postgres;
alter table public.division_roster_confirmations enable row level security;

-- Read only, owner only. Writes go through the two SECURITY DEFINER functions
-- below. Permissions as public.stage_group_confirmations
-- (20261122090000_group_confirmation.sql lines 59-71).
create policy division_roster_confirmations_owner_select
  on public.division_roster_confirmations
  for select to authenticated
  using (private.owns_tournament(tournament_id));

revoke all on table public.division_roster_confirmations
  from public, anon, authenticated, service_role;
grant select on table public.division_roster_confirmations to authenticated;

-- 2. RPC -------------------------------------------------------------------------
-- Check order (SR4, SR7): null parameters -> read-only ownership check ->
-- private.lock_owned_tournament (nothing else before the lock) -> the division
-- belongs to this tournament (both branches) -> confirm only: count teams
-- AFTER the lock -> insert ... on conflict do nothing, or delete.
--
-- Idempotent: confirming an already confirmed division changes nothing (a
-- legacy row stays legacy, SR6); cancelling a division with no row succeeds.
-- Not checked on purpose: the publish state (confirmation is allowed after
-- publication and changes no schedule or public content). schedule_revision is
-- never touched and no other table is written.
--
-- Returns exactly {ok: true, confirmed} or {ok: false, code}.
create function public.set_division_roster_confirmation_v1(
  p_tournament_id uuid,
  p_division_id uuid,
  p_confirmed boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_tournament_id is null or p_division_id is null or p_confirmed is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  -- Read-only ownership check before the blocking lock, so another tenant's
  -- tournament id cannot be used to wait on its lock.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  -- Per-tournament lock; re-checks ownership after acquiring it. Team writes
  -- take the same lock, so the count below sees every committed team.
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  -- The division, scoped to this tournament, for both branches. FOR KEY SHARE
  -- keeps it from being deleted before this transaction ends.
  perform 1
  from public.divisions as division
  where division.id = p_division_id
    and division.tournament_id = p_tournament_id
  for key share;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  if p_confirmed then
    if not exists (
      select 1 from public.teams as team
      where team.division_id = p_division_id
        and team.tournament_id = p_tournament_id
    ) then
      return pg_catalog.jsonb_build_object('ok', false, 'code', 'no_teams');
    end if;

    insert into public.division_roster_confirmations (
      division_id, tournament_id, confirmed_by, confirmed_at, legacy
    ) values (
      p_division_id, p_tournament_id, (select auth.uid()), pg_catalog.now(), false
    )
    on conflict (division_id) do nothing;
  else
    delete from public.division_roster_confirmations as confirmation
    where confirmation.division_id = p_division_id
      and confirmation.tournament_id = p_tournament_id;
  end if;

  return pg_catalog.jsonb_build_object('ok', true, 'confirmed', p_confirmed);
end;
$$;

alter function public.set_division_roster_confirmation_v1(uuid, uuid, boolean) owner to postgres;
revoke all on function public.set_division_roster_confirmation_v1(uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.set_division_roster_confirmation_v1(uuid, uuid, boolean)
  to authenticated;

-- 3. Trigger ---------------------------------------------------------------------
-- Adding or removing a team (one by one, append, paste, replace import) puts
-- the division back to unconfirmed. Editing name, org, seed or staff does not
-- fire (UPDATE OF division_id only); withdrawals live in team_withdrawals.
-- No path moves a team between divisions today; UPDATE OF division_id is
-- defensive and clears both sides (SR3).
--
-- No ownership check and no raise (SR2): the write that fired it has already
-- passed RLS and the teams guards, and during a tournament delete cascade the
-- parent row is no longer visible. Schema-qualified names, no dynamic SQL.
create function private.clear_division_roster_confirmation()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    delete from public.division_roster_confirmations as confirmation
    where confirmation.division_id = new.division_id;
  elsif tg_op = 'DELETE' then
    delete from public.division_roster_confirmations as confirmation
    where confirmation.division_id = old.division_id;
  elsif tg_op = 'UPDATE' then
    delete from public.division_roster_confirmations as confirmation
    where confirmation.division_id = old.division_id
       or confirmation.division_id = new.division_id;
  end if;
  return null;
end;
$$;

alter function private.clear_division_roster_confirmation() owner to postgres;
revoke all on function private.clear_division_roster_confirmation()
  from public, anon, authenticated, service_role;

-- Row level (not statement level), no WHEN clause, TRUNCATE not covered. The
-- existing teams triggers are all BEFORE triggers, so their order is unchanged.
create trigger teams_clear_roster_confirmation
after insert or delete or update of division_id on public.teams
for each row execute function private.clear_division_roster_confirmation();

-- 4. Backfill (user decision 2026-11-21, SR8) ---------------------------------------
-- A division counts as already confirmed when it has at least one team and
-- either has a match or its tournament is published. Re-running this
-- statement is a no-op for divisions that already have a row.
-- roster-confirmation:backfill:begin
insert into public.division_roster_confirmations (
  division_id, tournament_id, confirmed_by, confirmed_at, legacy
)
select division.id, division.tournament_id, null, pg_catalog.now(), true
from public.divisions as division
join public.tournaments as tournament on tournament.id = division.tournament_id
where exists (
    select 1 from public.teams as team
    where team.division_id = division.id
      and team.tournament_id = division.tournament_id
  )
  and (
    exists (
      select 1 from public.matches as m
      where m.division_id = division.id
        and m.tournament_id = division.tournament_id
    )
    or tournament.published_at is not null
  )
on conflict (division_id) do nothing;
-- roster-confirmation:backfill:end

notify pgrst, 'reload schema';

reset lock_timeout;

-- 5. Down (not run by the migration) -----------------------------------------------
-- Drops only what this file created; no other table depends on it.
-- supabase/tests/roster_confirmation_rollback_test.sql executes exactly the
-- lines between the markers with the leading "-- " removed.
-- roster-confirmation:down:begin
-- set lock_timeout = '5s';
-- drop trigger if exists teams_clear_roster_confirmation on public.teams;
-- drop function if exists private.clear_division_roster_confirmation();
-- drop function if exists public.set_division_roster_confirmation_v1(uuid, uuid, boolean);
-- drop table if exists public.division_roster_confirmations;
-- reset lock_timeout;
-- roster-confirmation:down:end
