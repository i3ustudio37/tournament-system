-- M33: control-board S4 court disable, docs/control-board-s4-plan.md v6.1 §3.
-- Owner-only state; the public board, App and push pipeline never see it.
-- Rollback: docs/rollback/court-disable-down-m33.sql, which MUST run before
-- docs/rollback/match-calls-down-m32.sql (§3.5).
set lock_timeout = '5s';

-- §3.1 One row = disabled; enabling deletes the row. Kept out of public.courts
-- so no existing reader of courts (including public reads) gains a column.
create table public.court_disables (
  tournament_id uuid not null,
  court_no integer not null check (court_no > 0),
  disabled_at timestamptz not null default now(),
  disabled_by uuid not null,
  constraint court_disables_pkey primary key (tournament_id, court_no),
  -- Same FK as match_calls (M32): follows court renumbering and deletion.
  constraint court_disables_court_fk foreign key (tournament_id, court_no)
    references public.courts(tournament_id, court_no) on update cascade on delete cascade
);
-- Owner postgres without FORCE RLS: court_is_callable_v1 (definer postgres)
-- must see every row regardless of the caller's JWT.
alter table public.court_disables owner to postgres;
alter table public.court_disables enable row level security;
create policy court_disables_owner_select on public.court_disables for select to authenticated
  using (private.owns_tournament(tournament_id));
-- M32 :19-24: SELECT only, never direct DML; writes go through the RPC below.
-- Not added to any realtime publication.
revoke all on table public.court_disables from public, anon, authenticated, service_role;
grant select on table public.court_disables to authenticated;

-- §3.2 Replace the S1 stub in place (create or replace keeps owner and ACL);
-- signature, STABLE SECURITY DEFINER and empty search_path are unchanged.
create or replace function private.court_is_callable_v1(p_tournament_id uuid, p_court_no integer)
returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (
    select 1 from public.court_disables as d
    where d.tournament_id = p_tournament_id and d.court_no = p_court_no
  );
$$;
alter function private.court_is_callable_v1(uuid,integer) owner to postgres;
revoke all on function private.court_is_callable_v1(uuid,integer) from public, anon, authenticated, service_role;

-- §3.4 Database guarantee: no playing or called match on a disabled court.
-- Only reads NEW/OLD and calls court_is_callable_v1; no external input.
-- Fixed SQLSTATE ZC001 (implementation-defined class), message only: no
-- DETAIL, HINT or identifiers.
--
-- Premise (§3.4): public.delete_court renumbers courts only in unpublished
-- tournaments and deletes every match first, so the courts FK cascade never
-- moves a playing or called match through these guards. Any future path that
-- renumbers courts while calls or playing matches exist must revisit this.
create function private.guard_match_court_enabled_v1()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status is distinct from 'playing' or new.court_no is null then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    -- A playing match that keeps its court (e.g. a score-only change) passes.
    if old.status is not distinct from 'playing' and new.court_no is not distinct from old.court_no then
      return new;
    end if;
  end if;
  if private.court_is_callable_v1(new.tournament_id, new.court_no) is distinct from true then
    raise exception using errcode = 'ZC001', message = 'court_disabled';
  end if;
  return new;
end;
$$;
-- Named to sort after matches_schedule_revision (same BEFORE timing, fired in
-- name order), so every write has already taken the tournament lock.
create trigger matches_zz_court_disabled_guard
  before insert or update of status, court_no on public.matches for each row
  execute function private.guard_match_court_enabled_v1();

create function private.guard_match_call_court_enabled_v1()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.court_no is not distinct from old.court_no then
      return new;
    end if;
  end if;
  if private.court_is_callable_v1(new.tournament_id, new.court_no) is distinct from true then
    raise exception using errcode = 'ZC001', message = 'court_disabled';
  end if;
  return new;
end;
$$;
-- Covers matches_sync_call_court (M32) carrying a call along with adjust_match_v1.
create trigger match_calls_zz_court_disabled_guard
  before insert or update of court_no on public.match_calls for each row
  execute function private.guard_match_call_court_enabled_v1();

-- 20261023091000_public_board_broadcast.sql:162-165: trigger execution does
-- not require EXECUTE for any role.
alter function private.guard_match_court_enabled_v1() owner to postgres;
revoke all on function private.guard_match_court_enabled_v1() from public, anon, authenticated, service_role;
alter function private.guard_match_call_court_enabled_v1() owner to postgres;
revoke all on function private.guard_match_call_court_enabled_v1() from public, anon, authenticated, service_role;

-- §3.3 Skeleton follows move_match_call_v1 (M32): same owner gate, advisory
-- lock, marker check, revision CAS and revision invariant.
create function public.set_court_disabled_v1(
  p_tournament_id uuid, p_expected_revision bigint, p_court_no integer, p_disabled boolean
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare marker text; revision bigint; occupant uuid;
begin
  if p_disabled is null or p_court_no is null or p_expected_revision is null
     or p_court_no < 1 or p_expected_revision >= 9223372036854775807 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  -- adjust_match_v1: 20261027090000_match_change_push.sql:116-161.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as t
    where t.id = p_tournament_id and t.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_found');
  end if;
  if private.lock_owned_tournament(p_tournament_id) is distinct from true then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_found');
  end if;
  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(',' || coalesce(marker,'') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_transaction_state');
  end if;
  select t.schedule_revision into revision from public.tournaments as t where t.id = p_tournament_id;
  if p_expected_revision <> revision then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_revision');
  end if;
  if not exists (select 1 from public.courts as c
      where c.tournament_id = p_tournament_id and c.court_no = p_court_no) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','court_not_found');
  end if;

  if p_disabled then
    if exists (select 1 from public.court_disables as d
        where d.tournament_id = p_tournament_id and d.court_no = p_court_no) then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','no_change');
    end if;
    -- Playing first, then called; ties by match_id.
    select o.match_id into occupant from (
      select m.id as match_id, 0 as priority from public.matches as m
        where m.tournament_id = p_tournament_id and m.court_no = p_court_no and m.status = 'playing'
      union all
      select c.match_id, 1 from public.match_calls as c
        where c.tournament_id = p_tournament_id and c.court_no = p_court_no
    ) as o order by o.priority, o.match_id limit 1;
    if occupant is not null then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','court_occupied','match_id',occupant);
    end if;
    insert into public.court_disables(tournament_id, court_no, disabled_by)
      values (p_tournament_id, p_court_no, (select auth.uid()));
  else
    delete from public.court_disables as d
      where d.tournament_id = p_tournament_id and d.court_no = p_court_no;
    if not found then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','no_change');
    end if;
  end if;

  -- adjust_match_v1: 20261027090000_match_change_push.sql:246-249.
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if revision is distinct from p_expected_revision + 1 then
    raise exception using errcode='40001', message='court disable revision invariant failed';
  end if;
  return pg_catalog.jsonb_build_object('version',1,'ok',true,'code','ok','revision',revision);
end;
$$;
alter function public.set_court_disabled_v1(uuid,bigint,integer,boolean) owner to postgres;
revoke all on function public.set_court_disabled_v1(uuid,bigint,integer,boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_court_disabled_v1(uuid,bigint,integer,boolean) to authenticated;

notify pgrst, 'reload schema';
reset lock_timeout;
