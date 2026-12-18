-- Organizer v2 S12a: schedule locks, placement swaps, and match numbers.
-- Contract: docs/organizer-setup-impl-plan.md §5o.
set lock_timeout = '5s';

alter table public.matches
  add column schedule_locked boolean not null default false,
  add column generated_court_no integer,
  add column generated_scheduled_at timestamptz;

create function private.guard_match_schedule_lock_v1()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = old.tournament_id and tournament.published_at is null
  ) then
    raise exception using errcode = 'P1210', message = 'schedule_locked';
  end if;
  return new;
end;
$$;

alter function private.guard_match_schedule_lock_v1() owner to postgres;
revoke all on function private.guard_match_schedule_lock_v1()
  from public, anon, authenticated, service_role;

create trigger matches_schedule_lock_guard
before update of court_no, scheduled_at, match_no on public.matches
for each row
when (
  old.schedule_locked and new.schedule_locked
  and (old.court_no is distinct from new.court_no
    or old.scheduled_at is distinct from new.scheduled_at
    or old.match_no is distinct from new.match_no)
)
execute function private.guard_match_schedule_lock_v1();

create function public.set_match_locks_v1(
  p_tournament_id uuid, p_expected_revision bigint, p_match_ids uuid[], p_locked boolean
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  marker text;
  revision bigint;
  next_revision bigint;
  targets integer;
  unplaced integer;
  changed_ids uuid[];
  affected integer;
begin
  if p_tournament_id is null or p_expected_revision is null
    or p_expected_revision not between 0 and 9223372036854775806
    or p_locked is null or p_match_ids is null
    or pg_catalog.cardinality(p_match_ids) not between 1 and private.schedule_match_limit_v1()
    or pg_catalog.array_ndims(p_match_ids) <> 1
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;
  if (select pg_catalog.count(distinct id) from pg_catalog.unnest(p_match_ids) as requested(id))
     <> pg_catalog.cardinality(p_match_ids) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;
  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(',' || coalesce(marker, '') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_transaction_state');
  end if;
  select tournament.schedule_revision into revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid());
  if revision is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;
  if p_expected_revision <> revision then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_revision');
  end if;
  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.published_at is not null
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'tournament_published');
  end if;

  select pg_catalog.count(*),
         pg_catalog.count(*) filter (where match.court_no is null or match.scheduled_at is null),
         coalesce(pg_catalog.array_agg(match.id) filter (where match.schedule_locked is distinct from p_locked),
                  array[]::uuid[])
  into targets, unplaced, changed_ids
  from public.matches as match
  where match.tournament_id = p_tournament_id and match.id = any(p_match_ids);

  if targets <> pg_catalog.cardinality(p_match_ids) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if p_locked and unplaced > 0 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  update public.matches as match
  set schedule_locked = p_locked
  where match.tournament_id = p_tournament_id and match.id = any(changed_ids)
    and match.schedule_locked is distinct from p_locked
    and (not p_locked or (match.court_no is not null and match.scheduled_at is not null));
  get diagnostics affected = row_count;
  if affected <> pg_catalog.cardinality(changed_ids) then
    raise exception using errcode = '40001', message = 'set_match_locks_v1 target CAS failed';
  end if;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001', message = 'set_match_locks_v1 revision invariant failed';
  end if;
  return pg_catalog.jsonb_build_object('ok', true, 'revision', next_revision, 'changed_count', affected);
end;
$$;

create function public.swap_matches_v1(
  p_tournament_id uuid, p_expected_revision bigint, p_match_a uuid, p_match_b uuid
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  marker text;
  revision bigint;
  next_revision bigint;
  a public.matches%rowtype;
  b public.matches%rowtype;
  affected integer;
begin
  if p_tournament_id is null or p_expected_revision is null
    or p_expected_revision not between 0 and 9223372036854775806
    or p_match_a is null or p_match_b is null or p_match_a = p_match_b
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;
  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(',' || coalesce(marker, '') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_transaction_state');
  end if;
  select tournament.schedule_revision into revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid());
  if revision is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;
  if p_expected_revision <> revision then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_revision');
  end if;
  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.published_at is not null
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'tournament_published');
  end if;

  select match.* into a from public.matches as match
  where match.tournament_id = p_tournament_id and match.id = p_match_a;
  select match.* into b from public.matches as match
  where match.tournament_id = p_tournament_id and match.id = p_match_b;
  if a.id is null or b.id is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if a.schedule_locked or b.schedule_locked then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'schedule_locked');
  end if;

  if exists (
    select 1
    from (values
      (a.status, a.score_a, a.score_b, a.end_scores, a.actual_started_at, a.court_no, a.scheduled_at),
      (b.status, b.score_a, b.score_b, b.end_scores, b.actual_started_at, b.court_no, b.scheduled_at)
    ) as target(status, score_a, score_b, end_scores, actual_started_at, court_no, scheduled_at)
    where target.status <> 'pending'::public.match_status
      or target.score_a is not null or target.score_b is not null or target.end_scores is not null
      or target.actual_started_at is not null or target.court_no is null
      or target.scheduled_at is null or not pg_catalog.isfinite(target.scheduled_at)
      or pg_catalog.date_trunc('minute', target.scheduled_at) <> target.scheduled_at
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  -- Same allocations and half-open local time window as adjust_match_v1.
  if exists (
    select 1
    from (values
      (a.division_id, a.stage_id, b.court_no, b.scheduled_at at time zone 'Asia/Taipei'),
      (b.division_id, b.stage_id, a.court_no, a.scheduled_at at time zone 'Asia/Taipei')
    ) as destination(division_id, stage_id, court_no, local_start)
    where not exists (
      select 1 from public.stages as stage
      where stage.id = destination.stage_id and stage.tournament_id = p_tournament_id
        and stage.division_id = destination.division_id
    ) or not exists (
      select 1 from public.division_courts as allocation
      where allocation.tournament_id = p_tournament_id
        and allocation.division_id = destination.division_id
        and allocation.court_no = destination.court_no
    ) or not exists (
      select 1 from public.division_days as allocation
      join public.event_days as event_day
        on event_day.id = allocation.event_day_id and event_day.tournament_id = allocation.tournament_id
      cross join lateral (
        select extract(hour from destination.local_start)::integer * 60
          + extract(minute from destination.local_start)::integer as minute
      ) as start_time
      where allocation.tournament_id = p_tournament_id
        and allocation.division_id = destination.division_id
        and event_day.day_date = destination.local_start::date
        and start_time.minute >= coalesce(allocation.start_minute, event_day.start_minute)
        and start_time.minute < coalesce(allocation.end_minute, event_day.end_minute)
    )
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  update public.matches as match
  set court_no = placement.next_court, scheduled_at = placement.next_time
  from (values
    (a.id, a.division_id, a.stage_id, a.court_no, a.scheduled_at, b.court_no, b.scheduled_at),
    (b.id, b.division_id, b.stage_id, b.court_no, b.scheduled_at, a.court_no, a.scheduled_at)
  ) as placement(id, division_id, stage_id, old_court, old_time, next_court, next_time)
  where match.tournament_id = p_tournament_id and match.id = placement.id
    and match.division_id = placement.division_id and match.stage_id = placement.stage_id
    and not match.schedule_locked and match.status = 'pending'::public.match_status
    and match.score_a is null and match.score_b is null and match.end_scores is null
    and match.actual_started_at is null
    and match.court_no = placement.old_court and match.scheduled_at = placement.old_time;
  get diagnostics affected = row_count;
  if affected <> 2 then
    raise exception using errcode = '40001', message = 'swap_matches_v1 target CAS failed';
  end if;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001', message = 'swap_matches_v1 revision invariant failed';
  end if;
  return pg_catalog.jsonb_build_object('ok', true, 'revision', next_revision);
end;
$$;

create function public.renumber_matches_by_time_v1(p_tournament_id uuid, p_expected_revision bigint)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  marker text;
  revision bigint;
  next_revision bigint;
  target_count integer;
  changed_count integer;
  affected integer;
  target_ids uuid[];
  old_numbers integer[];
  new_numbers integer[];
begin
  if p_tournament_id is null or p_expected_revision is null
    or p_expected_revision not between 0 and 9223372036854775806
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;
  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(',' || coalesce(marker, '') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_transaction_state');
  end if;
  select tournament.schedule_revision into revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid());
  if revision is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;
  if p_expected_revision <> revision then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_revision');
  end if;
  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.published_at is not null
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'tournament_published');
  end if;

  with candidates as (
    select match.id, match.match_no, pg_catalog.row_number() over (
      order by match.scheduled_at nulls last, match.court_no nulls last, stage.stage_order,
               match.match_key collate "C", stage.id
    ) as slot
    from public.matches as match
    join public.stages as stage on stage.id = match.stage_id and stage.tournament_id = match.tournament_id
    where match.tournament_id = p_tournament_id and not match.schedule_locked
      and match.status = 'pending'::public.match_status
      and match.score_a is null and match.score_b is null and match.end_scores is null
      and match.actual_started_at is null and match.court_no is not null
      and match.scheduled_at is not null and pg_catalog.isfinite(match.scheduled_at)
  ), fixed_numbers as (
    select match.match_no from public.matches as match
    where match.tournament_id = p_tournament_id and match.match_no is not null
      and not exists (select 1 from candidates where candidates.id = match.id)
  ), free_numbers as (
    select available.number, pg_catalog.row_number() over (order by available.number) as slot
    from pg_catalog.generate_series(1, (
      (select pg_catalog.count(*) from candidates) + (select pg_catalog.count(*) from fixed_numbers)
    )::integer) as available(number)
    where not exists (select 1 from fixed_numbers where fixed_numbers.match_no = available.number)
  )
  select pg_catalog.count(*),
    pg_catalog.count(*) filter (where candidates.match_no is distinct from free_numbers.number),
    pg_catalog.array_agg(candidates.id order by candidates.slot),
    pg_catalog.array_agg(candidates.match_no order by candidates.slot),
    pg_catalog.array_agg(free_numbers.number order by candidates.slot)
  into target_count, changed_count, target_ids, old_numbers, new_numbers
  from candidates join free_numbers using (slot);

  update public.matches as match
  set match_no = null
  from unnest(target_ids, old_numbers) as target(id, match_no)
  where match.tournament_id = p_tournament_id and match.id = target.id
    and not match.schedule_locked and match.status = 'pending'::public.match_status
    and match.score_a is null and match.score_b is null and match.end_scores is null
    and match.actual_started_at is null and match.court_no is not null
    and match.scheduled_at is not null and pg_catalog.isfinite(match.scheduled_at)
    and match.match_no is not distinct from target.match_no;
  get diagnostics affected = row_count;
  if affected <> target_count then
    raise exception using errcode = '40001', message = 'renumber_matches_by_time_v1 release CAS failed';
  end if;

  update public.matches as match
  set match_no = target.match_no
  from unnest(target_ids, new_numbers) as target(id, match_no)
  where match.tournament_id = p_tournament_id and match.id = target.id
    and not match.schedule_locked and match.status = 'pending'::public.match_status
    and match.score_a is null and match.score_b is null and match.end_scores is null
    and match.actual_started_at is null and match.court_no is not null
    and match.scheduled_at is not null and pg_catalog.isfinite(match.scheduled_at)
    and match.match_no is null;
  get diagnostics affected = row_count;
  if affected <> target_count then
    raise exception using errcode = '40001', message = 'renumber_matches_by_time_v1 number CAS failed';
  end if;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001', message = 'renumber_matches_by_time_v1 revision invariant failed';
  end if;
  return pg_catalog.jsonb_build_object('ok', true, 'revision', next_revision, 'changed_count', changed_count);
end;
$$;

alter function public.set_match_locks_v1(uuid, bigint, uuid[], boolean) owner to postgres;
revoke all on function public.set_match_locks_v1(uuid, bigint, uuid[], boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.set_match_locks_v1(uuid, bigint, uuid[], boolean) to authenticated;

alter function public.swap_matches_v1(uuid, bigint, uuid, uuid) owner to postgres;
revoke all on function public.swap_matches_v1(uuid, bigint, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.swap_matches_v1(uuid, bigint, uuid, uuid) to authenticated;

alter function public.renumber_matches_by_time_v1(uuid, bigint) owner to postgres;
revoke all on function public.renumber_matches_by_time_v1(uuid, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.renumber_matches_by_time_v1(uuid, bigint) to authenticated;

-- The v2 batch persists the v1 wire format and preserves its draw validation.
create function public.persist_division_schedules_v2(
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_payload jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  stage_json jsonb;
  match_json jsonb;
  entry_json jsonb;
  existing_match record;
  payload_match jsonb;
  v_stage_id uuid;
  v_division_id uuid;
  v_stage_order integer;
  team_a_id uuid;
  team_b_id uuid;
  entry_team_id uuid;
  scheduled_at timestamptz;
  local_date date;
  local_minute integer;
  stage_count integer;
  match_count integer := 0;
  entry_count integer := 0;
  revision bigint;
  seen_stage_ids uuid[] := array[]::uuid[];
  match_key text;
  match_no numeric;
  match_key_parts text[];
  swiss_round_count numeric;
  swiss_entrant_count integer;
  swiss_reserved_match_count integer;
  reserved_round integer;
  reserved_match integer;
  stage_format text;
  stage_config jsonb;
  stage_name text;
  snapshot_required boolean;
  expected_entrant_count integer;
  submitted_snapshot jsonb;
  effective_snapshot jsonb;
  previous_snapshot jsonb;
  current_draw record;
  draw_decision jsonb;
  draw_decisions jsonb := '[]'::jsonb;
  draw_results jsonb := '[]'::jsonb;
  draw_version integer;
  latest_draw_version integer;
  previous_draw_version integer;
  write_draw boolean;
  has_current_draw boolean;
  draw_reason text;
  stored_matches jsonb;
  stored_entries jsonb;
  marker text;
  next_revision bigint;
  affected integer;
  item_json jsonb;
  item_uuid uuid;
  target_division_ids uuid[] := array[]::uuid[];
  expected_rows integer;
  locked_match_id uuid;
  locked_keys text[];
begin
  if p_tournament_id is null or p_expected_revision is null
    or p_expected_revision not between 0 and 9223372036854775806
    or p_payload is null
    or pg_catalog.octet_length(p_payload::text) > 8388608
    or pg_catalog.jsonb_typeof(p_payload) <> 'object'
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  if (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_payload)) <> 4
    or not (p_payload ?& array['version', 'division_ids', 'stages', 'renumber'])
    or pg_catalog.jsonb_typeof(p_payload -> 'version') <> 'number'
    or pg_catalog.jsonb_typeof(p_payload -> 'division_ids') <> 'array'
    or pg_catalog.jsonb_typeof(p_payload -> 'stages') <> 'array'
    or pg_catalog.jsonb_typeof(p_payload -> 'renumber') <> 'array'
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  if (p_payload ->> 'version')::numeric <> 1
    or pg_catalog.jsonb_array_length(p_payload -> 'division_ids') not between 1 and 64
    or pg_catalog.jsonb_array_length(p_payload -> 'stages') > 256
    or pg_catalog.jsonb_array_length(p_payload -> 'renumber') <> 0
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  -- Do not let an unauthorised caller queue behind another tournament's lock.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;

  begin
    -- division_ids: distinct, non-null uuid strings of this tournament.
    for item_json in
      select value from pg_catalog.jsonb_array_elements(p_payload -> 'division_ids')
    loop
      if pg_catalog.jsonb_typeof(item_json) <> 'string' then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
      item_uuid := (item_json #>> '{}')::uuid;
      if item_uuid = any(target_division_ids) then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
      target_division_ids := pg_catalog.array_append(target_division_ids, item_uuid);
    end loop;

    -- Validate the bounded payload before a request can wait on the tournament lock.
    for stage_json in
      select value from pg_catalog.jsonb_array_elements(p_payload -> 'stages')
    loop
      if pg_catalog.jsonb_typeof(stage_json) <> 'object'
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(stage_json))
             <> 4 + (case when stage_json ? 'draw_snapshot' then 1 else 0 end)
        or not (stage_json ?& array['stage_id', 'matches', 'replace_entries', 'entries'])
        or (stage_json ? 'draw_snapshot'
            and pg_catalog.jsonb_typeof(stage_json -> 'draw_snapshot') is distinct from 'object')
        or pg_catalog.jsonb_typeof(stage_json -> 'stage_id') <> 'string'
        or pg_catalog.jsonb_typeof(stage_json -> 'matches') <> 'array'
        or pg_catalog.jsonb_typeof(stage_json -> 'replace_entries') <> 'boolean'
        or pg_catalog.jsonb_typeof(stage_json -> 'entries') <> 'array'
      then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      v_stage_id := (stage_json ->> 'stage_id')::uuid;
      if v_stage_id = any(seen_stage_ids) then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
      seen_stage_ids := pg_catalog.array_append(seen_stage_ids, v_stage_id);

      match_count := match_count + pg_catalog.jsonb_array_length(stage_json -> 'matches');
      entry_count := entry_count + pg_catalog.jsonb_array_length(stage_json -> 'entries');
      if match_count > private.schedule_match_limit_v1() or entry_count > 20000 then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      for match_json in
        select value from pg_catalog.jsonb_array_elements(stage_json -> 'matches')
      loop
        if pg_catalog.jsonb_typeof(match_json) <> 'object'
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(match_json)) <> 10
          or not (match_json ?& array[
            'match_key', 'round_no', 'group_no', 'team_a_id', 'team_b_id',
            'court_no', 'scheduled_at', 'exact_time', 'conditional', 'match_no'
          ])
          or pg_catalog.jsonb_typeof(match_json -> 'match_key') <> 'string'
          or pg_catalog.length(match_json ->> 'match_key') not between 1 and 128
          or pg_catalog.jsonb_typeof(match_json -> 'round_no') <> 'number'
          or (match_json ->> 'round_no')::numeric <> pg_catalog.trunc((match_json ->> 'round_no')::numeric)
          or (match_json ->> 'round_no')::numeric not between 1 and 2147483647
          or pg_catalog.jsonb_typeof(match_json -> 'group_no') not in ('number', 'null')
          or pg_catalog.jsonb_typeof(match_json -> 'team_a_id') not in ('string', 'null')
          or pg_catalog.jsonb_typeof(match_json -> 'team_b_id') not in ('string', 'null')
          or pg_catalog.jsonb_typeof(match_json -> 'court_no') not in ('number', 'null')
          or pg_catalog.jsonb_typeof(match_json -> 'scheduled_at') not in ('string', 'null')
          or pg_catalog.jsonb_typeof(match_json -> 'exact_time') <> 'boolean'
          or pg_catalog.jsonb_typeof(match_json -> 'conditional') <> 'boolean'
          or pg_catalog.jsonb_typeof(match_json -> 'match_no') not in ('number', 'null')
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;

        if pg_catalog.jsonb_typeof(match_json -> 'group_no') = 'number'
          and (
            (match_json ->> 'group_no')::numeric <> pg_catalog.trunc((match_json ->> 'group_no')::numeric)
            or (match_json ->> 'group_no')::numeric not between 1 and 2147483647
          )
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;

        if pg_catalog.jsonb_typeof(match_json -> 'court_no') = 'number'
          and (
            (match_json ->> 'court_no')::numeric <> pg_catalog.trunc((match_json ->> 'court_no')::numeric)
            or (match_json ->> 'court_no')::numeric not between 1 and 2147483647
          )
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;

        if pg_catalog.jsonb_typeof(match_json -> 'match_no') = 'number' then
          match_no := (match_json ->> 'match_no')::numeric;
          if match_no <> pg_catalog.trunc(match_no)
            or match_no not between 1 and 2147483647
          then
            return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
          end if;
        end if;

        perform (match_json ->> 'team_a_id')::uuid, (match_json ->> 'team_b_id')::uuid;

        if pg_catalog.jsonb_typeof(match_json -> 'scheduled_at') = 'string' then
          if (match_json ->> 'scheduled_at') !~
            '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$'
          then
            return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
          end if;

          scheduled_at := (match_json ->> 'scheduled_at')::timestamptz;
          if not pg_catalog.isfinite(scheduled_at)
            or pg_catalog.date_trunc('minute', scheduled_at) <> scheduled_at
          then
            return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
          end if;
        end if;

      end loop;

      if exists (
        select 1 from pg_catalog.jsonb_array_elements(stage_json -> 'matches') as candidate(value)
        group by candidate.value ->> 'match_key'
        having pg_catalog.count(*) > 1
      ) then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      if not (stage_json ->> 'replace_entries')::boolean
        and pg_catalog.jsonb_array_length(stage_json -> 'entries') <> 0
      then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      for entry_json in
        select value from pg_catalog.jsonb_array_elements(stage_json -> 'entries')
      loop
        if pg_catalog.jsonb_typeof(entry_json) <> 'object'
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(entry_json)) <> 3
          or not (entry_json ?& array['team_id', 'group_no', 'seed_in_stage'])
          or pg_catalog.jsonb_typeof(entry_json -> 'team_id') <> 'string'
          or pg_catalog.jsonb_typeof(entry_json -> 'group_no') not in ('number', 'null')
          or pg_catalog.jsonb_typeof(entry_json -> 'seed_in_stage') not in ('number', 'null')
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;

        entry_team_id := (entry_json ->> 'team_id')::uuid;

        if pg_catalog.jsonb_typeof(entry_json -> 'group_no') = 'number'
          and (
            (entry_json ->> 'group_no')::numeric <> pg_catalog.trunc((entry_json ->> 'group_no')::numeric)
            or (entry_json ->> 'group_no')::numeric not between 1 and 2147483647
          )
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
        if pg_catalog.jsonb_typeof(entry_json -> 'seed_in_stage') = 'number'
          and (
            (entry_json ->> 'seed_in_stage')::numeric <> pg_catalog.trunc((entry_json ->> 'seed_in_stage')::numeric)
            or (entry_json ->> 'seed_in_stage')::numeric not between 1 and 2147483647
          )
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
      end loop;

      if exists (
        select 1 from pg_catalog.jsonb_array_elements(stage_json -> 'entries') as candidate(value)
        group by (candidate.value ->> 'team_id')::uuid
        having pg_catalog.count(*) > 1
      ) then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
    end loop;
  exception when data_exception then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;

  -- An earlier write in this transaction already consumed the revision; the
  -- invariant below (expected + 1) could not hold.
  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(
    ',' || coalesce(marker, '') || ',',
    ',' || p_tournament_id::text || ','
  ) <> 0 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_transaction_state');
  end if;

  select tournament.schedule_revision
  into revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id
    and tournament.owner_id = (select auth.uid());

  if revision is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;

  if p_expected_revision <> revision then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_revision');
  end if;

  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    return pg_catalog.jsonb_build_object(
      'ok', false, 'code', 'tournament_published'
    );
  end if;

  if (
    select pg_catalog.count(*)
    from public.divisions as division
    where division.tournament_id = p_tournament_id
      and division.id = any(target_division_ids)
  ) <> pg_catalog.cardinality(target_division_ids) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  -- `stages` must be exactly every stage of the listed divisions: same count
  -- and every stage must belong to a listed division and appear once. Check
  -- scope before the lock comparison, and completeness after it so an
  -- omitted stage containing a locked match still reports the match id.
  select pg_catalog.count(*)::integer
  into stage_count
  from public.stages as stage
  where stage.tournament_id = p_tournament_id
    and stage.division_id = any(target_division_ids);

  if exists (
      select 1
      from pg_catalog.unnest(seen_stage_ids) as requested(id)
      where not exists (
        select 1 from public.stages as stage
        where stage.id = requested.id and stage.tournament_id = p_tournament_id
          and stage.division_id = any(target_division_ids)
      )
    )
    or exists (
      select 1
      from public.divisions as division
      where division.tournament_id = p_tournament_id
        and division.id = any(target_division_ids)
        and not exists (
          select 1 from public.stages as stage
          where stage.tournament_id = p_tournament_id
            and stage.division_id = division.id
        )
    )
    or exists (
      select 1
      from public.stages as stage
      where stage.tournament_id = p_tournament_id
        and stage.division_id = any(target_division_ids)
      group by stage.division_id
      having pg_catalog.min(stage.stage_order) <> 1
        or pg_catalog.max(stage.stage_order) <> pg_catalog.count(*)
        or pg_catalog.count(distinct stage.stage_order) <> pg_catalog.count(*)
    )
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  -- Pin the target match rows while validating and applying the replacement.
  -- All ordinary writers take the tournament lock first.
  perform 1 from public.matches as match
  where match.tournament_id = p_tournament_id and match.division_id = any(target_division_ids)
  order by match.id
  for update;

  -- Report the first lock mismatch by id, including a match omitted from the
  -- replacement. Use null-safe comparisons for both team slots and group.
  with submitted as materialized (
    select (stage.value ->> 'stage_id')::uuid as stage_id,
           candidate.value ->> 'match_key' as match_key, candidate.value
    from pg_catalog.jsonb_array_elements(p_payload -> 'stages') as stage(value)
    cross join lateral pg_catalog.jsonb_array_elements(stage.value -> 'matches') as candidate(value)
  )
  select match.id into locked_match_id
  from public.matches as match
  left join submitted as wanted on wanted.stage_id = match.stage_id and wanted.match_key = match.match_key
  where match.tournament_id = p_tournament_id
    and match.division_id = any(target_division_ids) and match.schedule_locked
    and (
      wanted.value is null
      or (wanted.value ->> 'court_no')::integer is distinct from match.court_no
      or (wanted.value ->> 'scheduled_at')::timestamptz is distinct from match.scheduled_at
      or (wanted.value ->> 'exact_time')::boolean is distinct from match.exact_time
      or (wanted.value ->> 'match_no')::integer is distinct from match.match_no
      or (wanted.value ->> 'team_a_id')::uuid is distinct from match.team_a_id
      or (wanted.value ->> 'team_b_id')::uuid is distinct from match.team_b_id
      or (wanted.value ->> 'round_no')::integer is distinct from match.round_no
      or (wanted.value ->> 'group_no')::integer is distinct from match.group_no
      or (wanted.value ->> 'conditional')::boolean is distinct from match.conditional
    )
  order by match.id
  limit 1;
  if found then
    return pg_catalog.jsonb_build_object(
      'ok', false, 'code', 'locked_match_changed', 'match_id', locked_match_id
    );
  end if;

  if pg_catalog.jsonb_array_length(p_payload -> 'stages') <> stage_count then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_payload -> 'stages') as stage(value)
    cross join lateral pg_catalog.jsonb_array_elements(stage.value -> 'matches') as match(value)
    where match.value -> 'match_no' <> 'null'::jsonb
    group by (match.value ->> 'match_no')::integer
    having pg_catalog.count(*) > 1
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  begin
    for stage_json in
      select value from pg_catalog.jsonb_array_elements(p_payload -> 'stages')
    loop
      v_stage_id := (stage_json ->> 'stage_id')::uuid;

      select stage.division_id
      into v_division_id
      from public.stages as stage
      where stage.id = v_stage_id
        and stage.tournament_id = p_tournament_id;

      if v_division_id is null or not (v_division_id = any(target_division_ids)) then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      for match_json in
        select value from pg_catalog.jsonb_array_elements(stage_json -> 'matches')
      loop
        team_a_id := case
          when pg_catalog.jsonb_typeof(match_json -> 'team_a_id') = 'null' then null
          else (match_json ->> 'team_a_id')::uuid
        end;
        team_b_id := case
          when pg_catalog.jsonb_typeof(match_json -> 'team_b_id') = 'null' then null
          else (match_json ->> 'team_b_id')::uuid
        end;

        if team_a_id is not null and not exists (
          select 1 from public.teams as team
          where team.id = team_a_id
            and team.tournament_id = p_tournament_id
            and team.division_id = v_division_id
        ) then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
        if team_b_id is not null and not exists (
          select 1 from public.teams as team
          where team.id = team_b_id
            and team.tournament_id = p_tournament_id
            and team.division_id = v_division_id
        ) then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
        if team_a_id is not null and team_a_id = team_b_id then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;

        if pg_catalog.jsonb_typeof(match_json -> 'court_no') = 'number'
          and not exists (
            select 1 from public.division_courts as allocation
            where allocation.tournament_id = p_tournament_id
              and allocation.division_id = v_division_id
              and allocation.court_no = (match_json ->> 'court_no')::integer
          )
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;

        if pg_catalog.jsonb_typeof(match_json -> 'scheduled_at') = 'string' then
          scheduled_at := (match_json ->> 'scheduled_at')::timestamptz;
          local_date := (scheduled_at at time zone 'Asia/Taipei')::date;
          local_minute :=
            extract(hour from (scheduled_at at time zone 'Asia/Taipei'))::integer * 60
            + extract(minute from (scheduled_at at time zone 'Asia/Taipei'))::integer;

          if not exists (
            select 1
            from public.division_days as allocation
            join public.event_days as event_day
              on event_day.id = allocation.event_day_id
             and event_day.tournament_id = allocation.tournament_id
            where allocation.tournament_id = p_tournament_id
              and allocation.division_id = v_division_id
              and event_day.day_date = local_date
              and local_minute >= coalesce(allocation.start_minute, event_day.start_minute)
              and local_minute < coalesce(allocation.end_minute, event_day.end_minute)
          ) then
            return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
          end if;
        end if;

        if (match_json -> 'match_no' = 'null'::jsonb)
          is distinct from (
            match_json -> 'court_no' = 'null'::jsonb
            and match_json -> 'scheduled_at' = 'null'::jsonb
          )
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
      end loop;

      if exists (
        select 1
        from pg_catalog.jsonb_array_elements(stage_json -> 'entries') as submitted(value)
        where not exists (
          select 1 from public.teams as team
          where team.id = (submitted.value ->> 'team_id')::uuid
            and team.tournament_id = p_tournament_id
            and team.division_id = v_division_id
        )
      ) then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      select stage.format::text, stage.config, stage.name, stage.stage_order
      into stage_format, stage_config, stage_name, v_stage_order
      from public.stages as stage
      where stage.id = v_stage_id
        and stage.tournament_id = p_tournament_id;

      if stage_format is null then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      if stage_format = 'swiss' then
        swiss_round_count := 3;
        if pg_catalog.jsonb_typeof(stage_config -> 'roundCount') = 'number' then
          begin
            swiss_round_count := (stage_config ->> 'roundCount')::numeric;
          exception
            when data_exception then
              return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
          end;
          if swiss_round_count <> pg_catalog.trunc(swiss_round_count)
             or swiss_round_count < 1
             or swiss_round_count > 2147483647 then
            return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
          end if;
        end if;

        if (stage_json ->> 'replace_entries')::boolean then
          swiss_entrant_count := pg_catalog.jsonb_array_length(stage_json -> 'entries');
        else
          select pg_catalog.count(*)::integer
          into swiss_entrant_count
          from public.stage_entries as entry
          where entry.tournament_id = p_tournament_id
            and entry.division_id = v_division_id
            and entry.stage_id = v_stage_id;
        end if;

        if swiss_entrant_count = 0 then
          select pg_catalog.count(distinct participant.team_id)::integer
          into swiss_entrant_count
          from (
            select (item.value ->> 'team_a_id')::uuid as team_id
            from pg_catalog.jsonb_array_elements(stage_json -> 'matches') as item(value)
            where (item.value ->> 'round_no')::integer = 1
            union
            select (item.value ->> 'team_b_id')::uuid as team_id
            from pg_catalog.jsonb_array_elements(stage_json -> 'matches') as item(value)
            where (item.value ->> 'round_no')::integer = 1
          ) as participant
          where participant.team_id is not null;
        end if;
        swiss_reserved_match_count := swiss_entrant_count / 2;

        if swiss_entrant_count >= 2
           and (swiss_round_count - 1) * swiss_reserved_match_count
             > pg_catalog.jsonb_array_length(stage_json -> 'matches') then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;

        for match_json in
          select value from pg_catalog.jsonb_array_elements(stage_json -> 'matches')
        loop
          match_key := match_json ->> 'match_key';
          if match_key like 'swiss:r%' then
            match_key_parts := pg_catalog.regexp_match(
              match_key, '^swiss:r([0-9]+):m([0-9]+)$'
            );
            if match_key_parts is null then
              return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
            end if;

            if match_key_parts[1]::numeric <> (match_json ->> 'round_no')::numeric then
              return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
            end if;

            if match_key_parts[1]::numeric >= 2 then
              if match_key <> (
                   'swiss:r' || match_key_parts[1]::numeric::text || ':m'
                   || match_key_parts[2]::numeric::text
                 )
                 or match_key_parts[1]::numeric > swiss_round_count
                 or swiss_entrant_count < 2
                 or match_key_parts[2]::numeric < 1
                 or match_key_parts[2]::numeric > swiss_reserved_match_count
                 or match_json -> 'team_a_id' <> 'null'::jsonb
                 or match_json -> 'team_b_id' <> 'null'::jsonb
                 or match_json -> 'court_no' = 'null'::jsonb
                 or match_json -> 'scheduled_at' = 'null'::jsonb
                 or match_json -> 'match_no' = 'null'::jsonb
                 or match_json -> 'conditional' = 'true'::jsonb then
                return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
              end if;
            end if;
          end if;
        end loop;

        if swiss_entrant_count >= 2 then
          for reserved_round in 2..swiss_round_count::integer loop
            for reserved_match in 1..swiss_reserved_match_count loop
              if not exists (
                select 1
                from pg_catalog.jsonb_array_elements(stage_json -> 'matches') as item(value)
                where item.value ->> 'match_key' =
                    'swiss:r' || reserved_round::text || ':m' || reserved_match::text
                  and (item.value ->> 'round_no')::integer = reserved_round
                  and item.value -> 'team_a_id' = 'null'::jsonb
                  and item.value -> 'team_b_id' = 'null'::jsonb
                  and item.value -> 'court_no' <> 'null'::jsonb
                  and item.value -> 'scheduled_at' <> 'null'::jsonb
                  and item.value -> 'match_no' <> 'null'::jsonb
                  and item.value -> 'conditional' = 'false'::jsonb
              ) then
                return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
              end if;
            end loop;
          end loop;
        end if;
      end if;

      if stage_format = 'group_double_elim' and not exists (
        select 1
        from public.stages as later_stage
        where later_stage.tournament_id = p_tournament_id
          and later_stage.division_id = v_division_id
          and later_stage.stage_order > v_stage_order
      ) then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
      select (earlier.config ->> 'advanceCount')::integer
      into expected_entrant_count
      from public.stages as earlier
      where earlier.division_id = v_division_id
        and earlier.tournament_id = p_tournament_id
        and earlier.stage_order < v_stage_order
      order by earlier.stage_order desc
      limit 1;
      if expected_entrant_count is null then
        select pg_catalog.count(*)::integer into expected_entrant_count
        from public.teams as team
        where team.tournament_id = p_tournament_id
          and team.division_id = v_division_id;
      end if;
      snapshot_required :=
        private.stage_draw_stage_eligible_v1(p_tournament_id, v_stage_id)
        and expected_entrant_count >= 2
        and (v_stage_order = 1 or
          pg_catalog.jsonb_array_length(stage_json -> 'entries') = expected_entrant_count);

      if snapshot_required then
        if not (stage_json ? 'draw_snapshot') then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
        submitted_snapshot := stage_json -> 'draw_snapshot';
        if not private.stage_draw_snapshot_valid_v1(
          p_tournament_id, v_stage_id, submitted_snapshot, stage_json -> 'entries'
        ) or not private.stage_draw_matches_valid_v1(
          submitted_snapshot, stage_json -> 'matches'
        ) or (
          stage_format = 'group_double_elim'
          and private.group_double_elim_graph_v1(
            stage_config, submitted_snapshot, stage_json -> 'matches'
          ) -> 'ok' is distinct from 'true'::jsonb
        ) then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;

        select coalesce(pg_catalog.max(draw.version), 0)
        into latest_draw_version
        from public.stage_draws as draw
        where draw.stage_id = v_stage_id and draw.tournament_id = p_tournament_id;
        select draw.version, draw.snapshot
        into current_draw
        from public.stage_draws as draw
        where draw.stage_id = v_stage_id and draw.tournament_id = p_tournament_id
          and draw.is_current;
        has_current_draw := found;
        previous_snapshot := null;
        previous_draw_version := null;
        write_draw := false;

        if has_current_draw then
          previous_snapshot := current_draw.snapshot;
          previous_draw_version := current_draw.version;
          if private.stage_draw_inputs_v1(current_draw.snapshot)
               = private.stage_draw_inputs_v1(submitted_snapshot) then
            -- Same declared inputs must reuse the exact committed result/version.
            if submitted_snapshot <> current_draw.snapshot
               or not private.stage_draw_snapshot_valid_v1(
                 p_tournament_id, v_stage_id, current_draw.snapshot,
                 stage_json -> 'entries'
               ) then
              return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
            end if;
            effective_snapshot := current_draw.snapshot;
            draw_version := current_draw.version;
          else
            if latest_draw_version = 2147483647 then
              return pg_catalog.jsonb_build_object('ok', false, 'code', 'version_exhausted');
            end if;
            effective_snapshot := submitted_snapshot;
            draw_version := latest_draw_version + 1;
            write_draw := true;
            draw_reason := '名單或分組設定變更';
          end if;
        else
          if latest_draw_version = 2147483647 then
            return pg_catalog.jsonb_build_object('ok', false, 'code', 'version_exhausted');
          end if;
          effective_snapshot := submitted_snapshot;
          draw_version := latest_draw_version + 1;
          write_draw := true;
          draw_reason := case
            when latest_draw_version = 0 then '首次抽籤'
            else '名單或分組設定變更'
          end;
        end if;

        draw_decisions := draw_decisions || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'stage_id', v_stage_id,
            'version', draw_version,
            'write', write_draw,
            'reason', case when write_draw then draw_reason else null end,
            'previous_version', previous_draw_version,
            'previous_snapshot', previous_snapshot,
            'snapshot', effective_snapshot
          )
        );
        draw_results := draw_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'stage_id', v_stage_id,
            'version', draw_version,
            'snapshot', effective_snapshot
          )
        );
      else
        -- A downstream stage may still contain adv:* positions. The wire
        -- payload represents these as null match participants and omits their
        -- stage_entries; no partial roster can be frozen as a draw.
        if stage_json ? 'draw_snapshot' then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
        select draw.version, draw.snapshot into current_draw
        from public.stage_draws as draw
        where draw.stage_id = v_stage_id and draw.tournament_id = p_tournament_id and draw.is_current;
        if found then
          if exists (
            select 1 from public.matches as match
            where match.tournament_id = p_tournament_id
              and match.stage_id = v_stage_id
              and (match.score_a is not null or match.score_b is not null
                or match.end_scores is not null
                or match.status in (
                  'playing'::public.match_status, 'done'::public.match_status
                ))
          ) then
            return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
          end if;
          draw_decisions := draw_decisions || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'stage_id', v_stage_id, 'write', false, 'invalidate', true,
              'previous_version', current_draw.version,
              'previous_snapshot', current_draw.snapshot
            )
          );
        end if;
      end if;
    end loop;
  exception when others then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end;

  if exists (
    select 1 from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.status = 'playing'::public.match_status
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'playing_matches');
  end if;

  if exists (
    select 1
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and (
        ((match.court_no is not null or match.scheduled_at is not null)
          and match.match_no is null)
        or ((match.court_no is null and match.scheduled_at is null)
          and match.match_no is not null)
      )
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  -- Result protection, limited to the listed divisions (the others are not
  -- written at all). After the playing check above, and because a pending
  -- match never has actual_started_at, this set is exactly the listed
  -- divisions' matches that cannot be renumbered (plan §12.1).
  for existing_match in
    select match.stage_id, match.match_key, match.team_a_id, match.team_b_id,
           match.match_no
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.division_id = any(target_division_ids)
      and (
        match.score_a is not null
        or match.score_b is not null
        -- Per-end input can exist before aggregate scores/status are committed.
        -- It is result data and receives the same participant protection.
        or match.end_scores is not null
        or match.status = 'done'::public.match_status
      )
  loop
    select candidate.value
    into payload_match
    from pg_catalog.jsonb_array_elements(p_payload -> 'stages') as stage(value)
    cross join lateral pg_catalog.jsonb_array_elements(stage.value -> 'matches') as candidate(value)
    where (stage.value ->> 'stage_id')::uuid = existing_match.stage_id
      and candidate.value ->> 'match_key' = existing_match.match_key
    limit 1;

    if payload_match is null then
      return pg_catalog.jsonb_build_object('ok', false, 'code', 'scored_match_removed');
    end if;

    if (payload_match ->> 'team_a_id') is not null
      and (payload_match ->> 'team_a_id')::uuid is distinct from existing_match.team_a_id
    then
      return pg_catalog.jsonb_build_object('ok', false, 'code', 'scored_match_teams_changed');
    end if;
    if (payload_match ->> 'team_b_id') is not null
      and (payload_match ->> 'team_b_id')::uuid is distinct from existing_match.team_b_id
    then
      return pg_catalog.jsonb_build_object('ok', false, 'code', 'scored_match_teams_changed');
    end if;
    if (payload_match ->> 'match_no')::integer is distinct from existing_match.match_no then
      return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
    end if;
  end loop;

  -- Court overlap with the divisions that are not listed (plan §6.1). Payload
  -- values against committed rows; half-open intervals; rows without a court
  -- or a start time (byes, unplaced) take no part. Every relation is bound to
  -- this tournament.
  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_payload -> 'stages') as wanted_stage(value)
    join public.stages as stage
      on stage.id = (wanted_stage.value ->> 'stage_id')::uuid
     and stage.tournament_id = p_tournament_id
    cross join lateral pg_catalog.jsonb_array_elements(wanted_stage.value -> 'matches') as wanted(value)
    join public.matches as other
      on other.tournament_id = p_tournament_id
     and other.court_no = (wanted.value ->> 'court_no')::integer
     and other.scheduled_at is not null
     and not (other.division_id = any(target_division_ids))
    join public.stages as other_stage
      on other_stage.id = other.stage_id
     and other_stage.tournament_id = p_tournament_id
    where wanted.value -> 'court_no' <> 'null'::jsonb
      and wanted.value -> 'scheduled_at' <> 'null'::jsonb
      and (wanted.value ->> 'scheduled_at')::timestamptz
        < other.scheduled_at
          + pg_catalog.make_interval(mins => private.stage_occupancy_minutes_v1(other_stage.config))
      and other.scheduled_at
        < (wanted.value ->> 'scheduled_at')::timestamptz
          + pg_catalog.make_interval(mins => private.stage_occupancy_minutes_v1(stage.config))
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'court_overlap');
  end if;

  -- The release set and the fixed numbers are complements. Start above
  -- the largest fixed number; bigint arithmetic covers the int4 boundary.
  if exists (
    with fixed as (
      select match.stage_id, match.match_key, match.match_no
      from public.matches as match
      where match.tournament_id = p_tournament_id
        and (
          not (match.division_id = any(target_division_ids))
          or match.schedule_locked or match.score_a is not null
          or match.score_b is not null or match.end_scores is not null
          or match.status = 'done'::public.match_status
        )
    ), candidate as (
      select
        (wanted.value ->> 'scheduled_at')::timestamptz as scheduled_at,
        (wanted.value ->> 'court_no')::integer as court_no,
        stage.stage_order,
        wanted.value ->> 'match_key' as match_key,
        stage.id as stage_id,
        (wanted.value ->> 'match_no')::integer as submitted_no
      from pg_catalog.jsonb_array_elements(p_payload -> 'stages') as wanted_stage(value)
      join public.stages as stage
        on stage.id = (wanted_stage.value ->> 'stage_id')::uuid
       and stage.tournament_id = p_tournament_id
      cross join lateral pg_catalog.jsonb_array_elements(wanted_stage.value -> 'matches') as wanted(value)
      where wanted.value -> 'match_no' <> 'null'::jsonb
        and not exists (
          select 1 from fixed
          where fixed.stage_id = stage.id and fixed.match_key = wanted.value ->> 'match_key'
        )
    ), ordered as (
      select candidate.submitted_no, pg_catalog.row_number() over (
        order by candidate.scheduled_at nulls last, candidate.court_no nulls last,
                 candidate.stage_order, candidate.match_key collate "C", candidate.stage_id
      ) as slot
      from candidate
    )
    select 1 from ordered
    where ordered.submitted_no <> coalesce((select pg_catalog.max(fixed.match_no) from fixed), 0) + ordered.slot
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  -- DML starts here. Release only the numbers of unprotected target rows.
  with release as materialized (
    select match.id, match.match_no from public.matches as match
    where match.tournament_id = p_tournament_id and match.division_id = any(target_division_ids)
      and match.match_no is not null and not match.schedule_locked
      and match.score_a is null and match.score_b is null and match.end_scores is null
      and match.status <> 'done'::public.match_status
  ), written as (
    update public.matches as match
    set match_no = null
    from release
    where match.tournament_id = p_tournament_id and match.id = release.id
      and match.match_no = release.match_no and not match.schedule_locked
      and match.score_a is null and match.score_b is null and match.end_scores is null
      and match.status <> 'done'::public.match_status
    returning match.id
  )
  select (select pg_catalog.count(*) from release), (select pg_catalog.count(*) from written)
  into expected_rows, affected;
  if affected <> expected_rows then
    raise exception using errcode = '40001', message = 'persist_division_schedules_v2 release CAS failed';
  end if;

  for stage_json in
    select value from pg_catalog.jsonb_array_elements(p_payload -> 'stages')
  loop
    v_stage_id := (stage_json ->> 'stage_id')::uuid;
    select stage.division_id, stage.name into v_division_id, stage_name
    from public.stages as stage
    where stage.id = v_stage_id and stage.tournament_id = p_tournament_id;

    draw_decision := null;
    select item.value into draw_decision
    from pg_catalog.jsonb_array_elements(draw_decisions) as item(value)
    where (item.value ->> 'stage_id')::uuid = v_stage_id;
    if draw_decision is not null and (draw_decision ->> 'write')::boolean then
      if draw_decision -> 'previous_version' <> 'null'::jsonb then
        update public.stage_draws as draw
        set is_current = false
        where draw.stage_id = v_stage_id and draw.tournament_id = p_tournament_id
          and draw.is_current;
      end if;

      insert into public.stage_draws (
        tournament_id, division_id, stage_id, version, is_current,
        snapshot, created_by
      ) values (
        p_tournament_id, v_division_id, v_stage_id,
        (draw_decision ->> 'version')::integer, true,
        draw_decision -> 'snapshot', (select auth.uid())
      );

      insert into public.stage_draw_audits (
        stage_id, tournament_id, stage_name, actor, reason, prev_version, next_version,
        prev_groups, next_groups
      ) values (
        v_stage_id, p_tournament_id, stage_name, (select auth.uid()),
        draw_decision ->> 'reason',
        nullif(draw_decision ->> 'previous_version', '')::integer,
        (draw_decision ->> 'version')::integer,
        case when draw_decision -> 'previous_snapshot' = 'null'::jsonb then null
          else private.stage_draw_output_v1(draw_decision -> 'previous_snapshot') end,
        private.stage_draw_output_v1(draw_decision -> 'snapshot')
      );
    elsif draw_decision is not null
          and (draw_decision ->> 'invalidate')::boolean then
      update public.stage_draws as draw
      set is_current = false
      where draw.stage_id = v_stage_id and draw.tournament_id = p_tournament_id and draw.is_current;
      insert into public.stage_draw_audits (
        stage_id, tournament_id, stage_name, actor, reason, prev_version, next_version,
        prev_groups, next_groups
      ) values (
        v_stage_id, p_tournament_id, stage_name, (select auth.uid()),
        '名單或分組設定變更',
        (draw_decision ->> 'previous_version')::integer, null,
        private.stage_draw_output_v1(draw_decision -> 'previous_snapshot'), null
      );
      delete from public.stage_entries as entry
      where entry.tournament_id = p_tournament_id
        and entry.stage_id = v_stage_id;
    end if;

    delete from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.stage_id = v_stage_id
      and not match.schedule_locked
      and match.score_a is null
      and match.score_b is null
      and match.end_scores is null
      and match.status <> 'done'::public.match_status
      and not exists (
        select 1
        from pg_catalog.jsonb_array_elements(stage_json -> 'matches') as wanted(value)
        where wanted.value ->> 'match_key' = match.match_key
      );

    select coalesce(pg_catalog.array_agg(match.match_key), array[]::text[])
    into locked_keys
    from public.matches as match
    where match.tournament_id = p_tournament_id and match.stage_id = v_stage_id and match.schedule_locked;

    insert into public.matches (
      tournament_id, division_id, stage_id, match_key, round_no, group_no,
      team_a_id, team_b_id, court_no, scheduled_at, exact_time, conditional,
      match_no, generated_court_no, generated_scheduled_at
    )
    select
      p_tournament_id,
      v_division_id,
      v_stage_id,
      item.value ->> 'match_key',
      (item.value ->> 'round_no')::integer,
      (item.value ->> 'group_no')::integer,
      (item.value ->> 'team_a_id')::uuid,
      (item.value ->> 'team_b_id')::uuid,
      (item.value ->> 'court_no')::integer,
      (item.value ->> 'scheduled_at')::timestamptz,
      (item.value ->> 'exact_time')::boolean,
      (item.value ->> 'conditional')::boolean,
      (item.value ->> 'match_no')::integer,
      (item.value ->> 'court_no')::integer,
      (item.value ->> 'scheduled_at')::timestamptz
    from pg_catalog.jsonb_array_elements(stage_json -> 'matches') as item(value)
    where not (item.value ->> 'match_key' = any(locked_keys))
    on conflict on constraint matches_stage_id_match_key_key do update
    set round_no = excluded.round_no,
        group_no = excluded.group_no,
        match_no = excluded.match_no,
        team_a_id = case
          when excluded.team_a_id is null then matches.team_a_id
          else excluded.team_a_id
        end,
        team_b_id = case
          when excluded.team_b_id is null then matches.team_b_id
          else excluded.team_b_id
        end,
        court_no = excluded.court_no,
        scheduled_at = excluded.scheduled_at,
        exact_time = excluded.exact_time,
        conditional = excluded.conditional,
        generated_court_no = excluded.generated_court_no,
        generated_scheduled_at = excluded.generated_scheduled_at
    where matches.tournament_id = p_tournament_id and matches.division_id = v_division_id;
    get diagnostics affected = row_count;
    if affected <> pg_catalog.jsonb_array_length(stage_json -> 'matches') - pg_catalog.cardinality(locked_keys) then
      raise exception using errcode = '40001', message = 'persist_division_schedules_v2 upsert CAS failed';
    end if;

    if (stage_json ->> 'replace_entries')::boolean then
      delete from public.stage_entries as entry
      where entry.tournament_id = p_tournament_id
        and entry.stage_id = v_stage_id;

      insert into public.stage_entries (
        tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
      )
      select
        p_tournament_id,
        v_division_id,
        v_stage_id,
        (item.value ->> 'team_id')::uuid,
        (item.value ->> 'group_no')::integer,
        (item.value ->> 'seed_in_stage')::integer
      from pg_catalog.jsonb_array_elements(stage_json -> 'entries') as item(value);
    end if;

    if draw_decision is not null and draw_decision ? 'snapshot' then
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'match_key', match.match_key,
        'group_no', match.group_no,
        'team_a_id', match.team_a_id,
        'team_b_id', match.team_b_id
      )), '[]'::jsonb)
      into stored_matches
      from public.matches as match
      where match.tournament_id = p_tournament_id
        and match.stage_id = v_stage_id;

      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'team_id', entry.team_id,
        'group_no', entry.group_no,
        'seed_in_stage', entry.seed_in_stage
      )), '[]'::jsonb)
      into stored_entries
      from public.stage_entries as entry
      where entry.tournament_id = p_tournament_id
        and entry.stage_id = v_stage_id;

      if not private.stage_draw_snapshot_valid_v1(
        p_tournament_id, v_stage_id, draw_decision -> 'snapshot', stored_entries
      ) or not private.stage_draw_matches_valid_v1(
        draw_decision -> 'snapshot', stored_matches
      ) or exists (
        select 1
        from public.stages as graph_stage
        where graph_stage.id = v_stage_id
          and graph_stage.format::text = 'group_double_elim'
          and private.group_double_elim_graph_v1(
            graph_stage.config, draw_decision -> 'snapshot', stored_matches
          ) -> 'ok' is distinct from 'true'::jsonb
      ) then
        -- A failed invariant after DML must abort the transaction; returning
        -- an error object here would commit the partial schedule replacement.
        raise exception using errcode = '22023', message = 'invalid_payload';
      end if;
    end if;
  end loop;

  -- A valid empty replacement still consumes the expected revision. Non-empty
  -- writes have already marked the transaction, so the helper only returns the
  -- revision in that case.
  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001',
      message = 'persist_division_schedules_v2 revision invariant failed';
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'revision', next_revision,
    'match_count', match_count,
    'entry_count', entry_count,
    'draws', draw_results
  );
end;
$$;

alter function public.persist_division_schedules_v2(uuid, bigint, jsonb) owner to postgres;
revoke all on function public.persist_division_schedules_v2(uuid, bigint, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.persist_division_schedules_v2(uuid, bigint, jsonb) to authenticated;

reset lock_timeout;
notify pgrst, 'reload schema';

-- Rollback (run by hand only).
-- schedule-edit:down:begin
-- set lock_timeout = '5s';
-- drop trigger if exists matches_schedule_lock_guard on public.matches;
-- drop function if exists private.guard_match_schedule_lock_v1();
-- drop function if exists public.persist_division_schedules_v2(uuid, bigint, jsonb);
-- drop function if exists public.renumber_matches_by_time_v1(uuid, bigint);
-- drop function if exists public.swap_matches_v1(uuid, bigint, uuid, uuid);
-- drop function if exists public.set_match_locks_v1(uuid, bigint, uuid[], boolean);
-- alter table public.matches
--   drop column if exists generated_scheduled_at,
--   drop column if exists generated_court_no,
--   drop column if exists schedule_locked;
-- reset lock_timeout;
-- notify pgrst, 'reload schema';
-- schedule-edit:down:end
