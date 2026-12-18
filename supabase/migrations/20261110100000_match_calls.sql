-- M32: control-board S1, docs/control-board-s1-plan.md v4.2 §3–4.
-- Calls stay private until S8; only a court change touches matches/public boards.
set lock_timeout = '5s';

create table public.match_calls (
  match_id uuid primary key references public.matches(id) on delete cascade,
  tournament_id uuid not null references public.tournaments(id) on delete cascade,
  division_id uuid not null,
  court_no integer not null check (court_no > 0),
  original_court_no integer,
  batch_id uuid not null,
  called_at timestamptz not null default now(),
  called_by uuid not null,
  constraint match_calls_tournament_court_unique unique (tournament_id, court_no)
    deferrable initially deferred,
  constraint match_calls_court_fk foreign key (tournament_id, court_no)
    references public.courts(tournament_id, court_no) on update cascade on delete cascade
);
alter table public.match_calls enable row level security;
create policy match_calls_owner_select on public.match_calls for select to authenticated
  using (private.owns_tournament(tournament_id));
-- 20261021090000_advancement_overrides.sql:96-103: SELECT only, never direct DML.
revoke all on table public.match_calls from public, anon, authenticated, service_role;
grant select on table public.match_calls to authenticated;

create function private.court_is_callable_v1(p_tournament_id uuid, p_court_no integer)
returns boolean language sql stable security definer set search_path = '' as $$
  select true;
$$;

create function private.clear_match_call_on_status_v1()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.match_calls where match_id = new.id;
  return new;
end;
$$;
create trigger matches_clear_call_on_status
  after update of status on public.matches for each row
  when (old.status = 'pending' and new.status <> 'pending')
  execute function private.clear_match_call_on_status_v1();

create function private.sync_match_call_court_v1()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.court_no is null then
    delete from public.match_calls where match_id = new.id;
  else
    update public.match_calls set court_no = new.court_no,
      original_court_no = coalesce(original_court_no, old.court_no)
    where match_id = new.id;
  end if;
  return new;
end;
$$;
create trigger matches_sync_call_court
  after update of court_no on public.matches for each row
  when (old.court_no is distinct from new.court_no)
  execute function private.sync_match_call_court_v1();

create function private.clear_match_call_on_teams_v1()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.match_calls where match_id = new.id;
  return new;
end;
$$;
create trigger matches_clear_call_on_teams
  after update of team_a_id, team_b_id on public.matches for each row
  when (old.team_a_id is distinct from new.team_a_id or old.team_b_id is distinct from new.team_b_id)
  execute function private.clear_match_call_on_teams_v1();

-- 20261023091000_public_board_broadcast.sql:162-165: trigger execution does
-- not require writer EXECUTE. No locks/revision helpers on these cascade paths.
alter function private.court_is_callable_v1(uuid,integer) owner to postgres;
revoke all on function private.court_is_callable_v1(uuid,integer) from public, anon, authenticated, service_role;
alter function private.clear_match_call_on_status_v1() owner to postgres;
revoke all on function private.clear_match_call_on_status_v1() from public, anon, authenticated, service_role;
alter function private.sync_match_call_court_v1() owner to postgres;
revoke all on function private.sync_match_call_court_v1() from public, anon, authenticated, service_role;
alter function private.clear_match_call_on_teams_v1() owner to postgres;
revoke all on function private.clear_match_call_on_teams_v1() from public, anon, authenticated, service_role;

create function public.call_matches_v1(
  p_tournament_id uuid, p_expected_revision bigint, p_calls jsonb
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  marker text;
  revision bigint;
  item jsonb;
  match_ids uuid[] := '{}';
  court_nos integer[] := '{}';
  match_id uuid;
  court_no integer;
  target record;
  reasons text[];
  conflicts jsonb := '[]';
  batch uuid := pg_catalog.gen_random_uuid();
  published boolean;
begin
  -- Validate before locking, guarding JSON types before the closed-key helper:
  -- set_match_start_v2, 20261102090000_concurrent_write_guards.sql:367-378.
  if p_calls is null or pg_catalog.octet_length(p_calls::text) > 16384
     or pg_catalog.jsonb_typeof(p_calls) is distinct from 'array' then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  if pg_catalog.jsonb_array_length(p_calls) not between 1 and 64 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  for item in select value from pg_catalog.jsonb_array_elements(p_calls) loop
    if pg_catalog.jsonb_typeof(item) is distinct from 'object' then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
    end if;
    if private.atomic_score_closed_keys_v1(item, array['match_id','court_no']) is distinct from true then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
    end if;
    match_id := private.atomic_score_uuid_v1(item -> 'match_id');
    court_no := private.atomic_score_int_v1(item -> 'court_no');
    if match_id is null or court_no is null or court_no < 1
       or match_id = any(match_ids) or court_no = any(court_nos) then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
    end if;
    match_ids := pg_catalog.array_append(match_ids, match_id);
    court_nos := pg_catalog.array_append(court_nos, court_no);
  end loop;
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
  if p_expected_revision is null or p_expected_revision <> revision then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_revision');
  end if;
  if p_expected_revision >= 9223372036854775807 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;

  -- Resolve and lock the entire tenant-scoped set before exposing any conflicts.
  perform m.id from public.matches as m
    where m.tournament_id = p_tournament_id and m.id = any(match_ids)
    order by m.id for update;
  if (select count(*) from public.matches as m
      where m.tournament_id = p_tournament_id and m.id = any(match_ids)) <> pg_catalog.cardinality(match_ids) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_found');
  end if;
  select t.published_at is not null into published from public.tournaments as t where t.id = p_tournament_id;
  for target in
    select m.*, requested.court_no as requested_court_no
    from rows from (pg_catalog.unnest(match_ids), pg_catalog.unnest(court_nos)) as requested(match_id, court_no)
    join public.matches as m on m.id = requested.match_id and m.tournament_id = p_tournament_id
  loop
    reasons := '{}';
    if target.status <> 'pending' then reasons := pg_catalog.array_append(reasons,'not_pending'); end if;
    if target.team_a_id is null or target.team_b_id is null then
      reasons := pg_catalog.array_append(reasons,'teams_not_ready');
    end if;
    if not published then reasons := pg_catalog.array_append(reasons,'not_published'); end if;
    if exists (select 1 from public.match_calls as c where c.match_id = target.id) then
      reasons := pg_catalog.array_append(reasons,'already_called');
    end if;
    if not exists (select 1 from public.division_courts as d
      where d.tournament_id = p_tournament_id and d.division_id = target.division_id
        and d.court_no = target.requested_court_no) then
      reasons := pg_catalog.array_append(reasons,'court_not_allocated');
    end if;
    if exists (select 1 from public.matches as m where m.tournament_id = p_tournament_id
      and m.court_no = target.requested_court_no and m.status = 'playing')
      or exists (select 1 from public.match_calls as c where c.tournament_id = p_tournament_id
        and c.court_no = target.requested_court_no and c.match_id <> target.id) then
      reasons := pg_catalog.array_append(reasons,'court_busy');
    end if;
    if exists (select 1 from public.matches as m
      where m.tournament_id = p_tournament_id and m.id <> target.id
        and (m.team_a_id in (target.team_a_id,target.team_b_id) or m.team_b_id in (target.team_a_id,target.team_b_id))
        and (m.status = 'playing' or m.id = any(match_ids)
          or exists (select 1 from public.match_calls as c where c.match_id = m.id))) then
      reasons := pg_catalog.array_append(reasons,'team_busy');
    end if;
    if private.court_is_callable_v1(p_tournament_id, target.requested_court_no) is distinct from true then
      reasons := pg_catalog.array_append(reasons,'court_unavailable');
    end if;
    if pg_catalog.cardinality(reasons) > 0 then
      conflicts := conflicts || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'match_id',target.id,'court_no',target.requested_court_no,'reasons',reasons));
    end if;
  end loop;
  if pg_catalog.jsonb_array_length(conflicts) > 0 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','conflicts','conflicts',conflicts);
  end if;

  insert into public.match_calls(match_id,tournament_id,division_id,court_no,original_court_no,batch_id,called_by)
    select m.id, m.tournament_id, m.division_id, requested.court_no,
      case when m.court_no is distinct from requested.court_no then m.court_no end,
      batch, (select auth.uid())
    from rows from (pg_catalog.unnest(match_ids), pg_catalog.unnest(court_nos)) as requested(match_id, court_no)
    join public.matches as m on m.id = requested.match_id and m.tournament_id = p_tournament_id;
  -- One statement => one statement-level public board notification. Never enqueue push.
  update public.matches as m set court_no = requested.court_no
    from rows from (pg_catalog.unnest(match_ids), pg_catalog.unnest(court_nos)) as requested(match_id, court_no)
    where m.id = requested.match_id and m.tournament_id = p_tournament_id
      and m.court_no is distinct from requested.court_no;
  -- adjust_match_v1: 20261027090000_match_change_push.sql:246-249.
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if revision is distinct from p_expected_revision + 1 then
    raise exception using errcode='40001', message='match call revision invariant failed';
  end if;
  return pg_catalog.jsonb_build_object('version',1,'ok',true,'code','applied','revision',revision);
end;
$$;

create function public.cancel_match_call_v1(
  p_tournament_id uuid, p_expected_revision bigint, p_match_id uuid
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare marker text; revision bigint;
begin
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
  if p_expected_revision is null or p_expected_revision <> revision then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_revision');
  end if;
  if p_match_id is null or p_expected_revision >= 9223372036854775807 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  delete from public.match_calls as c where c.match_id = p_match_id and c.tournament_id = p_tournament_id;
  if not found then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_called');
  end if;
  -- adjust_match_v1: 20261027090000_match_change_push.sql:246-249.
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if revision is distinct from p_expected_revision + 1 then
    raise exception using errcode='40001', message='match call revision invariant failed';
  end if;
  return pg_catalog.jsonb_build_object('version',1,'ok',true,'code','applied','revision',revision);
end;
$$;

create function public.move_match_call_v1(
  p_tournament_id uuid, p_expected_revision bigint, p_match_id uuid, p_court_no integer
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare marker text; revision bigint; target public.matches%rowtype; affected integer;
begin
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
  if p_expected_revision is null or p_expected_revision <> revision then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_revision');
  end if;
  if p_court_no is null or p_court_no < 1 or p_match_id is null
     or p_expected_revision >= 9223372036854775807 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  select m.* into target from public.matches as m
    where m.id = p_match_id and m.tournament_id = p_tournament_id for update;
  if not found then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_found');
  end if;
  if not exists (select 1 from public.match_calls as c
      where c.match_id = p_match_id and c.tournament_id = p_tournament_id)
     or target.status <> 'pending' then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_called');
  end if;
  if p_court_no = target.court_no then
    return pg_catalog.jsonb_build_object('version',1,'ok',true,'code','applied','revision',revision);
  end if;
  if not exists (select 1 from public.division_courts as d
    where d.tournament_id = p_tournament_id and d.division_id = target.division_id and d.court_no = p_court_no) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','court_not_allocated');
  end if;
  if private.court_is_callable_v1(p_tournament_id,p_court_no) is distinct from true then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','court_unavailable');
  end if;
  if exists (select 1 from public.matches as m where m.tournament_id = p_tournament_id
      and m.court_no = p_court_no and m.status = 'playing')
     or exists (select 1 from public.match_calls as c where c.tournament_id = p_tournament_id
       and c.court_no = p_court_no and c.match_id <> p_match_id) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','court_busy');
  end if;
  -- Row CAS, 20261027090000_match_change_push.sql:234-244, tightened to the
  -- locked pending state and original court required by the S1 contract.
  update public.matches as m set court_no = p_court_no
    where m.id = p_match_id and m.tournament_id = p_tournament_id and m.status = 'pending'
      and m.court_no = target.court_no;
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception using errcode='40001', message='move_match_call_v1 target CAS failed';
  end if;
  -- adjust_match_v1: 20261027090000_match_change_push.sql:246-249.
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if revision is distinct from p_expected_revision + 1 then
    raise exception using errcode='40001', message='match call revision invariant failed';
  end if;
  return pg_catalog.jsonb_build_object('version',1,'ok',true,'code','applied','revision',revision);
end;
$$;
alter function public.call_matches_v1(uuid,bigint,jsonb) owner to postgres;
revoke all on function public.call_matches_v1(uuid,bigint,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.call_matches_v1(uuid,bigint,jsonb) to authenticated;
alter function public.cancel_match_call_v1(uuid,bigint,uuid) owner to postgres;
revoke all on function public.cancel_match_call_v1(uuid,bigint,uuid) from public, anon, authenticated, service_role;
grant execute on function public.cancel_match_call_v1(uuid,bigint,uuid) to authenticated;
alter function public.move_match_call_v1(uuid,bigint,uuid,integer) owner to postgres;
revoke all on function public.move_match_call_v1(uuid,bigint,uuid,integer) from public, anon, authenticated, service_role;
grant execute on function public.move_match_call_v1(uuid,bigint,uuid,integer) to authenticated;

-- S1 v5: validate the final batch state before any write; swaps use the
-- existing deferred court uniqueness and matches_sync_call_court trigger.
create function public.apply_match_calls_v1(
  p_tournament_id uuid, p_expected_revision bigint, p_calls jsonb, p_moves jsonb
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  marker text;
  revision bigint;
  item jsonb;
  match_ids uuid[] := '{}';
  court_nos integer[] := '{}';
  leaving_ids uuid[] := '{}';
  call_ids uuid[];
  match_id uuid;
  court_no integer;
  call_count integer;
  target record;
  reasons text[];
  conflicts jsonb := '[]';
  batch uuid := pg_catalog.gen_random_uuid();
  published boolean;
  expected_updates integer;
  affected integer;
begin
  -- Guard types before lengths/helpers. Compare parsed UUIDs and integers.
  if p_calls is null or p_moves is null
     or pg_catalog.jsonb_typeof(p_calls) is distinct from 'array'
     or pg_catalog.jsonb_typeof(p_moves) is distinct from 'array' then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  call_count := pg_catalog.jsonb_array_length(p_calls);
  if pg_catalog.octet_length(p_calls::text) + pg_catalog.octet_length(p_moves::text) > 16384
     or call_count + pg_catalog.jsonb_array_length(p_moves) not between 1 and 64 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  for item in select value from pg_catalog.jsonb_array_elements(p_calls || p_moves) loop
    if pg_catalog.jsonb_typeof(item) is distinct from 'object' then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
    end if;
    if private.atomic_score_closed_keys_v1(item, array['match_id','court_no']) is distinct from true then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
    end if;
    match_id := private.atomic_score_uuid_v1(item -> 'match_id');
    court_no := private.atomic_score_int_v1(item -> 'court_no');
    if match_id is null or court_no is null or court_no < 1
       or match_id = any(match_ids) or court_no = any(court_nos) then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
    end if;
    match_ids := pg_catalog.array_append(match_ids, match_id);
    court_nos := pg_catalog.array_append(court_nos, court_no);
  end loop;
  call_ids := match_ids[1:call_count];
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
  if p_expected_revision is null or p_expected_revision <> revision then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_revision');
  end if;
  if p_expected_revision >= 9223372036854775807 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;

  perform m.id from public.matches as m
    where m.tournament_id = p_tournament_id and m.id = any(match_ids)
    order by m.id for update;
  if (select count(*) from public.matches as m
      where m.tournament_id = p_tournament_id and m.id = any(match_ids)) <> pg_catalog.cardinality(match_ids) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_found');
  end if;
  select coalesce(pg_catalog.array_agg(c.match_id),'{}'::uuid[]) into leaving_ids
    from rows from (pg_catalog.unnest(match_ids), pg_catalog.unnest(court_nos))
      with ordinality as requested(match_id,court_no,position)
    join public.match_calls as c on c.match_id = requested.match_id and c.tournament_id = p_tournament_id
    where requested.position > call_count and c.court_no is distinct from requested.court_no;
  select t.published_at is not null into published from public.tournaments as t where t.id = p_tournament_id;
  for target in
    select m.*, requested.court_no as requested_court_no,
      requested.position <= call_count as is_call, c.court_no as called_court_no
    from rows from (pg_catalog.unnest(match_ids), pg_catalog.unnest(court_nos))
      with ordinality as requested(match_id,court_no,position)
    join public.matches as m on m.id = requested.match_id and m.tournament_id = p_tournament_id
    left join public.match_calls as c on c.match_id = m.id and c.tournament_id = p_tournament_id
    order by requested.position
  loop
    reasons := '{}';
    if target.is_call then
      if target.status <> 'pending' then reasons := pg_catalog.array_append(reasons,'not_pending'); end if;
      if target.team_a_id is null or target.team_b_id is null then
        reasons := pg_catalog.array_append(reasons,'teams_not_ready');
      end if;
      if not published then reasons := pg_catalog.array_append(reasons,'not_published'); end if;
      if target.called_court_no is not null then reasons := pg_catalog.array_append(reasons,'already_called'); end if;
      if exists (select 1 from public.matches as m
        where m.tournament_id = p_tournament_id and m.id <> target.id
          and (m.team_a_id in (target.team_a_id,target.team_b_id) or m.team_b_id in (target.team_a_id,target.team_b_id))
          and (m.status = 'playing' or m.id = any(call_ids)
            or exists (select 1 from public.match_calls as c
              where c.tournament_id = p_tournament_id and c.match_id = m.id))) then
        reasons := pg_catalog.array_append(reasons,'team_busy');
      end if;
    elsif target.called_court_no is null or target.status <> 'pending' then
      conflicts := conflicts || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'match_id',target.id,'court_no',target.requested_court_no,'kind','move','reasons',array['not_called']));
      continue;
    elsif target.called_court_no = target.requested_court_no then
      continue;
    end if;
    if not exists (select 1 from public.division_courts as d
      where d.tournament_id = p_tournament_id and d.division_id = target.division_id
        and d.court_no = target.requested_court_no) then
      reasons := pg_catalog.array_append(reasons,'court_not_allocated');
    end if;
    if exists (select 1 from public.matches as m where m.tournament_id = p_tournament_id
      and m.court_no = target.requested_court_no and m.status = 'playing')
      or exists (select 1 from public.match_calls as c where c.tournament_id = p_tournament_id
        and c.court_no = target.requested_court_no and c.match_id <> target.id
        and not (c.match_id = any(leaving_ids))) then
      reasons := pg_catalog.array_append(reasons,'court_busy');
    end if;
    if private.court_is_callable_v1(p_tournament_id,target.requested_court_no) is distinct from true then
      reasons := pg_catalog.array_append(reasons,'court_unavailable');
    end if;
    if pg_catalog.cardinality(reasons) > 0 then
      conflicts := conflicts || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'match_id',target.id,'court_no',target.requested_court_no,
        'kind',case when target.is_call then 'call' else 'move' end,'reasons',reasons));
    end if;
  end loop;
  if pg_catalog.jsonb_array_length(conflicts) > 0 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','conflicts','conflicts',conflicts);
  end if;
  if call_count = 0 and pg_catalog.cardinality(leaving_ids) = 0 then
    return pg_catalog.jsonb_build_object('version',1,'ok',true,'code','applied','revision',revision);
  end if;
  select count(*) + pg_catalog.cardinality(leaving_ids) into expected_updates
    from rows from (pg_catalog.unnest(match_ids), pg_catalog.unnest(court_nos)) as requested(match_id,court_no)
    join public.matches as m on m.id = requested.match_id and m.tournament_id = p_tournament_id
    where m.id = any(call_ids) and m.court_no is distinct from requested.court_no;

  -- From the first INSERT onward, invariant failures must abort, never return.
  insert into public.match_calls(match_id,tournament_id,division_id,court_no,original_court_no,batch_id,called_by)
    select m.id, m.tournament_id, m.division_id, requested.court_no,
      case when m.court_no is distinct from requested.court_no then m.court_no end,
      batch, (select auth.uid())
    from rows from (pg_catalog.unnest(match_ids), pg_catalog.unnest(court_nos)) as requested(match_id,court_no)
    join public.matches as m on m.id = requested.match_id and m.tournament_id = p_tournament_id
    where m.id = any(call_ids);
  update public.matches as m set court_no = requested.court_no
    from rows from (pg_catalog.unnest(match_ids), pg_catalog.unnest(court_nos)) as requested(match_id,court_no)
    where m.tournament_id = p_tournament_id and m.id = requested.match_id and m.status = 'pending'
      and (m.id = any(call_ids) or m.id = any(leaving_ids))
      and m.court_no is distinct from requested.court_no;
  get diagnostics affected = row_count;
  if affected <> expected_updates then
    raise exception using errcode='40001', message='apply_match_calls_v1 target CAS failed';
  end if;
  if exists (select 1 from public.match_calls as c where c.tournament_id = p_tournament_id
      group by c.court_no having count(*) > 1)
    or exists (select 1 from public.matches as m
      left join public.match_calls as c on c.match_id = m.id and c.tournament_id = p_tournament_id
      where m.tournament_id = p_tournament_id and m.id = any(match_ids)
        and (c.match_id is null or c.court_no is distinct from m.court_no))
    or exists (select 1 from public.matches as m where m.tournament_id = p_tournament_id
      and m.status = 'playing' and m.court_no = any(court_nos)) then
    raise exception using errcode='40001', message='apply_match_calls_v1 final state invariant failed';
  end if;
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if revision is distinct from p_expected_revision + 1 then
    raise exception using errcode='40001', message='match call revision invariant failed';
  end if;
  return pg_catalog.jsonb_build_object('version',1,'ok',true,'code','applied','revision',revision);
end;
$$;
alter function public.apply_match_calls_v1(uuid,bigint,jsonb,jsonb) owner to postgres;
revoke all on function public.apply_match_calls_v1(uuid,bigint,jsonb,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.apply_match_calls_v1(uuid,bigint,jsonb,jsonb) to authenticated;

notify pgrst, 'reload schema';
reset lock_timeout;
