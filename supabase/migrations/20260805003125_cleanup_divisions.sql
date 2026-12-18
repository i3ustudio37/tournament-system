-- Retire the two compatibility surfaces left by 0004 without changing RLS.
--
-- Supabase CLI applies one migration file and its schema_migrations history
-- record in one transaction. Do not add an embedded COMMIT here: doing so
-- would split that atomic unit. The bounded timeouts and explicit table locks
-- below therefore remain transaction-local and are released on either success
-- or failure.

set local lock_timeout = '10s';
set local statement_timeout = '60s';

-- Stable parent/resource order. ACCESS EXCLUSIVE prevents the preflight,
-- compatibility cleanup, trigger replacement, ACL rewrite and column drop
-- from observing or exposing a mixed schema state.
lock table public.tournaments in access exclusive mode;
lock table public.event_days in access exclusive mode;
lock table public.stages in access exclusive mode;

-- Fail closed rather than discarding a legacy date that was not copied to the
-- canonical day-one row by 0003.
do $preflight$
begin
  if exists (
    select 1
    from public.tournaments as tournament
    where tournament.event_date is not null
      and not exists (
        select 1
        from public.event_days as event_day
        where event_day.tournament_id = tournament.id
          and event_day.day_order = 1
          and event_day.day_date = tournament.event_date
      )
  ) then
    raise exception using
      errcode = '23514',
      message = 'cannot retire tournaments.event_date: canonical day one is missing';
  end if;
end
$preflight$;

-- This intentionally remains an ordinary UPDATE. The existing stage revision
-- trigger serializes each affected tournament and bumps its revision once per
-- transaction, even when several legacy stages are cleaned together.
update public.stages
set config = config - 'schedule'
where config ? 'schedule';

do $postcondition$
begin
  if exists (select 1 from public.stages where config ? 'schedule') then
    raise exception using
      errcode = '23514',
      message = 'cannot retire stages.config.schedule: cleanup postcondition failed';
  end if;
end
$postcondition$;

-- event_date was the UPDATE arm of this trigger. Replace the trigger function
-- with the exact DELETE-only guard while keeping the unchanged RLS policy as
-- the first, blocking advisory-lock layer.
drop trigger tournaments_schedule_change_guard on public.tournaments;

create or replace function private.guard_tournament_schedule_change()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  marker text;
begin
  if tg_op <> 'DELETE' then
    raise exception using
      errcode = 'XX000',
      message = 'guard_tournament_schedule_change is DELETE-only';
  end if;

  if (select auth.uid()) is not null then
    if not private.owns_tournament(old.id) then
      raise exception using
        errcode = '42501',
        message = 'tournament ownership required';
    end if;

    if not pg_catalog.pg_try_advisory_xact_lock(
      pg_catalog.hashtextextended(
        old.id::text,
        684033561924879125::bigint
      )
    ) then
      raise exception using
        errcode = '40001',
        message = 'tournament schedule is being changed concurrently';
    end if;
  else
    if not pg_catalog.pg_try_advisory_xact_lock(
      pg_catalog.hashtextextended(
        old.id::text,
        684033561924879125::bigint
      )
    ) then
      raise exception using
        errcode = '40001',
        message = 'tournament schedule is being changed concurrently';
    end if;
  end if;

  marker := pg_catalog.current_setting(
    'private.schedule_revision_markers',
    true
  );

  if pg_catalog.strpos(
    ',' || coalesce(marker, '') || ',',
    ',' || old.id::text || ','
  ) = 0 then
    perform pg_catalog.set_config(
      'private.schedule_revision_markers',
      case
        when marker is null or marker = '' then old.id::text
        else marker || ',' || old.id::text
      end,
      true
    );
  end if;

  return old;
end;
$function$;

revoke execute on function private.guard_tournament_schedule_change()
  from public, anon, authenticated, service_role;

create trigger tournaments_schedule_change_guard
before delete on public.tournaments
for each row execute function private.guard_tournament_schedule_change();

-- Rebuild the tournaments ACL from a closed state. Explicit column revokes are
-- done while event_date still exists so both the old and new surfaces are
-- cleared before the exact post-cleanup grants are installed. service_role and
-- default privileges are deliberately untouched.
revoke all on public.tournaments from anon;
revoke select (
  id, owner_id, name, event_date, venue, public_slug, is_public, created_at,
  schedule_revision
) on public.tournaments from anon;
revoke insert (
  id, owner_id, name, event_date, venue, public_slug, is_public, created_at,
  schedule_revision
) on public.tournaments from anon;
revoke update (
  id, owner_id, name, event_date, venue, public_slug, is_public, created_at,
  schedule_revision
) on public.tournaments from anon;

revoke insert, update, truncate, references, trigger
  on public.tournaments from authenticated;
revoke insert (
  id, owner_id, name, event_date, venue, public_slug, is_public, created_at,
  schedule_revision
) on public.tournaments from authenticated;
revoke update (
  id, owner_id, name, event_date, venue, public_slug, is_public, created_at,
  schedule_revision
) on public.tournaments from authenticated;

alter table public.tournaments drop column event_date;

grant select (id, name, venue, public_slug, is_public, created_at)
  on public.tournaments to anon;

grant select, delete on public.tournaments to authenticated;
grant insert (owner_id, name, venue, public_slug, is_public)
  on public.tournaments to authenticated;
grant update (name, venue, public_slug, is_public)
  on public.tournaments to authenticated;
