-- F3c: atomic manual draw adjustment, time-mode synchronization, and lock occupancy.
set lock_timeout = '5s';


create function private.stage_match_minutes_v1(p_config jsonb)
returns table (play_minutes integer, occupancy_minutes integer)
language sql
immutable
set search_path = ''
as $$
  select least(length.play, 10080)::integer,
         least(length.play + coalesce(shape.buffer_minutes, 10), 10080)::integer
  from (
    select
      case
        when normalized.time_config -> 'mode' in ('"ends"'::jsonb, '"timed"'::jsonb)
          then normalized.time_config ->> 'mode'
        else 'open'
      end as mode,
      case when pg_catalog.jsonb_typeof(normalized.time_config -> 'bufferMinutes') = 'number' then
        case
          when (normalized.time_config -> 'bufferMinutes')::numeric
                 = pg_catalog.trunc((normalized.time_config -> 'bufferMinutes')::numeric)
            and (normalized.time_config -> 'bufferMinutes')::numeric between 0 and 9007199254740991
            then (normalized.time_config -> 'bufferMinutes')::numeric
        end
      end as buffer_minutes,
      case when pg_catalog.jsonb_typeof(normalized.time_config -> 'endsLimit') = 'number' then
        case
          when (normalized.time_config -> 'endsLimit')::numeric
                 = pg_catalog.trunc((normalized.time_config -> 'endsLimit')::numeric)
            and (normalized.time_config -> 'endsLimit')::numeric between 1 and 9007199254740991
            then (normalized.time_config -> 'endsLimit')::numeric
        end
      end as ends_limit,
      case when pg_catalog.jsonb_typeof(normalized.time_config -> 'minutesPerEnd') = 'number' then
        case
          when (normalized.time_config -> 'minutesPerEnd')::numeric
                 = pg_catalog.trunc((normalized.time_config -> 'minutesPerEnd')::numeric)
            and (normalized.time_config -> 'minutesPerEnd')::numeric between 1 and 9007199254740991
            then (normalized.time_config -> 'minutesPerEnd')::numeric
        end
      end as minutes_per_end,
      case when pg_catalog.jsonb_typeof(normalized.time_config -> 'minutes') = 'number' then
        case
          when (normalized.time_config -> 'minutes')::numeric
                 = pg_catalog.trunc((normalized.time_config -> 'minutes')::numeric)
            and (normalized.time_config -> 'minutes')::numeric between 1 and 9007199254740991
            then (normalized.time_config -> 'minutes')::numeric
        end
      end as minutes
    from (
      select case
        when pg_catalog.jsonb_typeof(source.config -> 'time') = 'object' then source.config -> 'time'
        else '{}'::jsonb
      end as time_config
      from (
        select case
          when pg_catalog.jsonb_typeof(p_config) = 'object' then p_config
          else '{}'::jsonb
        end as config
      ) as source
    ) as normalized
  ) as shape
  cross join lateral (
    select case when shape.mode = 'ends'
      then coalesce(shape.ends_limit, 5) * coalesce(shape.minutes_per_end, 8)
      else coalesce(shape.minutes, 45)
    end as play
  ) as length
$$;

create or replace function private.stage_occupancy_minutes_v1(p_config jsonb)
returns integer language sql immutable set search_path = '' as $$
  select occupancy_minutes from private.stage_match_minutes_v1(p_config);
$$;

create function private.schedule_ranges_overlap_v1(
  p_start timestamptz, p_minutes integer, p_other_start timestamptz, p_other_minutes integer
)
returns boolean language sql immutable strict set search_path = '' as $$
  select p_other_start < p_start + pg_catalog.make_interval(mins => p_minutes)
    and p_start < p_other_start + pg_catalog.make_interval(mins => p_other_minutes);
$$;

create function private.match_can_sync_exact_time_v1(p_match public.matches)
returns boolean language sql immutable strict set search_path = '' as $$
  select p_match.court_no is not null
    and p_match.scheduled_at is not null and pg_catalog.isfinite(p_match.scheduled_at)
    and p_match.status = 'pending'::public.match_status
    and p_match.score_a is null and p_match.score_b is null
    and p_match.end_scores is null and p_match.actual_started_at is null;
$$;

create function private.repair_f3c_exact_time_v1()
returns bigint language plpgsql volatile security invoker set search_path = '' as $$
declare
  affected bigint;
begin
  -- Keep this predicate in sync with scripts/organizer-v2/backup-f3c-exact-time.sh.
  update public.matches as match
  set exact_time = coalesce(stage.config #>> '{time,mode}' = 'timed', false)
  from public.stages as stage, public.tournaments as tournament
  where tournament.id = match.tournament_id
    and tournament.published_at is null and not tournament.is_public
    and stage.id = match.stage_id and stage.tournament_id = match.tournament_id
    and stage.division_id = match.division_id
    and private.match_can_sync_exact_time_v1(match)
    and match.exact_time is distinct from coalesce(stage.config #>> '{time,mode}' = 'timed', false);
  get diagnostics affected = row_count;
  return affected;
end;
$$;

create or replace function public.update_stage_v1(
  p_tournament_id uuid, p_division_id uuid, p_stage_id uuid,
  p_expected_revision bigint, p_name text, p_format text, p_config jsonb
)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  locked_revision bigint;
  revision bigint;
  marker text;
  old_is_timed boolean;
  new_is_timed boolean;
  is_published boolean;
  mode_changed boolean;
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as t where t.id = p_tournament_id and t.owner_id = (select auth.uid())
  ) then return pg_catalog.jsonb_build_object('ok',false,'code','not_owner'); end if;
  if p_name is null or pg_catalog.char_length(pg_catalog.btrim(p_name)) not between 1 and 80
     or p_format is null or not exists (select 1 from pg_catalog.pg_enum as e where e.enumtypid = 'public.stage_format'::pg_catalog.regtype and e.enumlabel = p_format)
     or p_config is null or pg_catalog.jsonb_typeof(p_config) <> 'object' or pg_catalog.octet_length(p_config::text) > 65536 then
    return pg_catalog.jsonb_build_object('ok',false,'code','invalid_payload');
  end if;
  if p_expected_revision is not null and p_expected_revision not between 0 and 9223372036854775807 then
    return pg_catalog.jsonb_build_object('ok',false,'code','stale_revision');
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok',false,'code','not_owner');
  end if;
  marker := pg_catalog.current_setting('private.schedule_revision_markers',true);
  if pg_catalog.strpos(',' || coalesce(marker,'') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('ok',false,'code','invalid_transaction_state');
  end if;
  select t.schedule_revision, t.is_public or t.published_at is not null
  into locked_revision, is_published
  from public.tournaments as t where t.id = p_tournament_id and t.owner_id = (select auth.uid());
  if p_expected_revision is null or p_expected_revision is distinct from locked_revision then
    return pg_catalog.jsonb_build_object('ok',false,'code','stale_revision');
  end if;
  if locked_revision >= 9223372036854775807 then
    return pg_catalog.jsonb_build_object('ok',false,'code','version_exhausted');
  end if;
  if not exists (select 1 from public.divisions as d where d.id = p_division_id and d.tournament_id = p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok',false,'code','wrong_division');
  end if;
  select coalesce(s.config #>> '{time,mode}' = 'timed', false)
  into old_is_timed
  from public.stages as s
  where s.id = p_stage_id and s.tournament_id = p_tournament_id and s.division_id = p_division_id
  for update;
  if not found then
    return pg_catalog.jsonb_build_object('ok',false,'code','not_found');
  end if;

  new_is_timed := coalesce(p_config #>> '{time,mode}' = 'timed', false);
  mode_changed := new_is_timed is distinct from old_is_timed;
  if mode_changed then
    if is_published then
      return pg_catalog.jsonb_build_object('ok',false,'code','tournament_published');
    end if;
    if exists (
      select 1 from public.matches as match
      where match.tournament_id = p_tournament_id
        and (match.status in ('playing'::public.match_status, 'done'::public.match_status)
          or match.score_a is not null or match.score_b is not null or match.end_scores is not null
          or match.actual_started_at is not null)
    ) then
      return pg_catalog.jsonb_build_object('ok',false,'code','event_started');
    end if;
  end if;
  update public.stages as s set name = pg_catalog.btrim(p_name), format = p_format::public.stage_format, config = p_config
  where s.id = p_stage_id and s.tournament_id = p_tournament_id and s.division_id = p_division_id;
  if mode_changed then
    update public.matches as match set exact_time = new_is_timed
    where match.tournament_id = p_tournament_id and match.division_id = p_division_id
      and match.stage_id = p_stage_id and private.match_can_sync_exact_time_v1(match)
      and match.exact_time is distinct from new_is_timed;
  end if;
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if revision is distinct from locked_revision + 1 then
    raise exception using errcode = '40001', message = 'update_stage_v1 revision invariant failed';
  end if;
  return pg_catalog.jsonb_build_object('ok',true,'revision',revision);
end;
$$;

create or replace function public.set_match_locks_v1(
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
  conflict record;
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

  -- An already-locked row can be submitted again without validating historical
  -- placements. Unlocking is available even when the placement conflicts.
  if pg_catalog.cardinality(changed_ids) = 0 then
    return pg_catalog.jsonb_build_object('ok', true, 'revision', revision, 'changed_count', 0);
  end if;

  perform 1 from public.matches as match
  where match.tournament_id = p_tournament_id and match.id = any(changed_ids)
  order by match.id for update;

  if p_locked then
    with targets as materialized (
      select match.*, length.play_minutes, length.occupancy_minutes
      from public.matches as match
      join public.stages as stage on stage.id = match.stage_id
        and stage.tournament_id = match.tournament_id and stage.division_id = match.division_id
      cross join lateral private.stage_match_minutes_v1(stage.config) as length
      where match.tournament_id = p_tournament_id and match.id = any(changed_ids)
        and pg_catalog.isfinite(match.scheduled_at)
    ), candidates as (
      select target.id as match_id, other.id as other_match_id, target.court_no,
        target.scheduled_at as target_start, other.scheduled_at as other_start,
        target.occupancy_minutes, target.play_minutes, length.occupancy_minutes as other_occupancy,
        length.play_minutes as other_play,
        target.court_no = other.court_no as same_court, team.id as team_id
      from targets as target
      join public.matches as other
        on other.tournament_id = p_tournament_id and other.id <> target.id
        and other.court_no is not null
        and other.scheduled_at > target.scheduled_at - interval '10080 minutes'
        and other.scheduled_at < target.scheduled_at
          + pg_catalog.make_interval(mins => target.occupancy_minutes)
      join public.stages as other_stage on other_stage.id = other.stage_id
        and other_stage.tournament_id = other.tournament_id and other_stage.division_id = other.division_id
      cross join lateral private.stage_match_minutes_v1(other_stage.config) as length
      left join lateral (
        select candidate.id
        from pg_catalog.unnest(array[target.team_a_id, target.team_b_id]) as candidate(id)
        where candidate.id in (other.team_a_id, other.team_b_id) order by candidate.id limit 1
      ) as team on true
      where target.court_no = other.court_no or team.id is not null
    ), conflicts as (
      select candidate.*,
        case when candidate.same_court and private.schedule_ranges_overlap_v1(
          target_start, occupancy_minutes, other_start, other_occupancy
        ) then 'court_overlap'
        when candidate.team_id is not null and private.schedule_ranges_overlap_v1(
          target_start, play_minutes, other_start, other_play
        ) then 'team_overlap' end as code
      from candidates as candidate
    )
    select code, match_id, other_match_id, team_id into conflict
    from conflicts where code is not null
    order by code, match_id, other_match_id limit 1;

    if found then
      return pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
        'ok', false, 'code', conflict.code, 'match_id', conflict.match_id,
        'other_match_id', conflict.other_match_id,
        'team_id', case when conflict.code = 'team_overlap' then conflict.team_id end
      ));
    end if;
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

-- Shared wire validation runs before either entry point can acquire the event lock.
create function private.read_schedule_v2_payload_v1(p_payload jsonb)
returns table (target_division_ids uuid[], seen_stage_ids uuid[], match_count integer, entry_count integer)
language plpgsql stable security invoker set search_path = '' as $$
declare
  stage_json jsonb;
  match_json jsonb;
  entry_json jsonb;
  item_json jsonb;
  item_uuid uuid;
  v_stage_id uuid;
  scheduled_at timestamptz;
  match_no numeric;
begin
  target_division_ids := array[]::uuid[];
  seen_stage_ids := array[]::uuid[];
  match_count := 0;
  entry_count := 0;
  begin
    -- division_ids: distinct, non-null uuid strings of this tournament.
    for item_json in
      select value from pg_catalog.jsonb_array_elements(p_payload -> 'division_ids')
    loop
      if pg_catalog.jsonb_typeof(item_json) <> 'string' then
        return;
      end if;
      item_uuid := (item_json #>> '{}')::uuid;
      if item_uuid = any(target_division_ids) then
        return;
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
        return;
      end if;

      v_stage_id := (stage_json ->> 'stage_id')::uuid;
      if v_stage_id = any(seen_stage_ids) then
        return;
      end if;
      seen_stage_ids := pg_catalog.array_append(seen_stage_ids, v_stage_id);

      match_count := match_count + pg_catalog.jsonb_array_length(stage_json -> 'matches');
      entry_count := entry_count + pg_catalog.jsonb_array_length(stage_json -> 'entries');
      if match_count > private.schedule_match_limit_v1() or entry_count > 20000 then
        return;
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
          return;
        end if;

        if pg_catalog.jsonb_typeof(match_json -> 'group_no') = 'number'
          and (
            (match_json ->> 'group_no')::numeric <> pg_catalog.trunc((match_json ->> 'group_no')::numeric)
            or (match_json ->> 'group_no')::numeric not between 1 and 2147483647
          )
        then
          return;
        end if;

        if pg_catalog.jsonb_typeof(match_json -> 'court_no') = 'number'
          and (
            (match_json ->> 'court_no')::numeric <> pg_catalog.trunc((match_json ->> 'court_no')::numeric)
            or (match_json ->> 'court_no')::numeric not between 1 and 2147483647
          )
        then
          return;
        end if;

        if pg_catalog.jsonb_typeof(match_json -> 'match_no') = 'number' then
          match_no := (match_json ->> 'match_no')::numeric;
          if match_no <> pg_catalog.trunc(match_no)
            or match_no not between 1 and 2147483647
          then
            return;
          end if;
        end if;

        perform (match_json ->> 'team_a_id')::uuid, (match_json ->> 'team_b_id')::uuid;

        if pg_catalog.jsonb_typeof(match_json -> 'scheduled_at') = 'string' then
          if (match_json ->> 'scheduled_at') !~
            '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$'
          then
            return;
          end if;

          scheduled_at := (match_json ->> 'scheduled_at')::timestamptz;
          if not pg_catalog.isfinite(scheduled_at)
            or pg_catalog.date_trunc('minute', scheduled_at) <> scheduled_at
          then
            return;
          end if;
        end if;

      end loop;

      if exists (
        select 1 from pg_catalog.jsonb_array_elements(stage_json -> 'matches') as candidate(value)
        group by candidate.value ->> 'match_key'
        having pg_catalog.count(*) > 1
      ) then
        return;
      end if;

      if not (stage_json ->> 'replace_entries')::boolean
        and pg_catalog.jsonb_array_length(stage_json -> 'entries') <> 0
      then
        return;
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
          return;
        end if;

        perform (entry_json ->> 'team_id')::uuid;

        if pg_catalog.jsonb_typeof(entry_json -> 'group_no') = 'number'
          and (
            (entry_json ->> 'group_no')::numeric <> pg_catalog.trunc((entry_json ->> 'group_no')::numeric)
            or (entry_json ->> 'group_no')::numeric not between 1 and 2147483647
          )
        then
          return;
        end if;
        if pg_catalog.jsonb_typeof(entry_json -> 'seed_in_stage') = 'number'
          and (
            (entry_json ->> 'seed_in_stage')::numeric <> pg_catalog.trunc((entry_json ->> 'seed_in_stage')::numeric)
            or (entry_json ->> 'seed_in_stage')::numeric not between 1 and 2147483647
          )
        then
          return;
        end if;
      end loop;

      if exists (
        select 1 from pg_catalog.jsonb_array_elements(stage_json -> 'entries') as candidate(value)
        group by (candidate.value ->> 'team_id')::uuid
        having pg_catalog.count(*) > 1
      ) then
        return;
      end if;
    end loop;
  exception when data_exception then
    return;
  end;

  return next;
end;
$$;

create function private.schedule_v2_header_valid_v1(p_payload jsonb)
returns boolean language plpgsql immutable security invoker set search_path = '' as $$
begin
  if p_payload is null
    or pg_catalog.octet_length(p_payload::text) > 8388608
    or pg_catalog.jsonb_typeof(p_payload) <> 'object'
  then
    return false;
  end if;

  if (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_payload)) <> 4
    or not (p_payload ?& array['version', 'division_ids', 'stages', 'renumber'])
    or pg_catalog.jsonb_typeof(p_payload -> 'version') <> 'number'
    or pg_catalog.jsonb_typeof(p_payload -> 'division_ids') <> 'array'
    or pg_catalog.jsonb_typeof(p_payload -> 'stages') <> 'array'
    or pg_catalog.jsonb_typeof(p_payload -> 'renumber') <> 'array'
  then
    return false;
  end if;

  if (p_payload ->> 'version')::numeric <> 1
    or pg_catalog.jsonb_array_length(p_payload -> 'division_ids') not between 1 and 64
    or pg_catalog.jsonb_array_length(p_payload -> 'stages') > 256
    or pg_catalog.jsonb_array_length(p_payload -> 'renumber') <> 0
  then
    return false;
  end if;

  return true;
end;
$$;

create function private.persist_division_schedules_v2_core(
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_payload jsonb,
  p_continuation boolean
)
returns jsonb
language plpgsql
volatile
security invoker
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
  has_marker boolean;
  overlap record;
  next_revision bigint;
  affected integer;
  target_division_ids uuid[] := array[]::uuid[];
  expected_rows integer;
  locked_match_id uuid;
  locked_keys text[];
begin
  if p_tournament_id is null or p_expected_revision is null
    or p_expected_revision not between 0 and 9223372036854775806
    or not private.schedule_v2_header_valid_v1(p_payload) then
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

  select input.target_division_ids, input.seen_stage_ids, input.match_count, input.entry_count
  into target_division_ids, seen_stage_ids, match_count, entry_count
  from private.read_schedule_v2_payload_v1(p_payload) as input;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;

  -- An earlier write in this transaction already consumed the revision; the
  -- invariant below (expected + 1) could not hold.
  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  has_marker := pg_catalog.strpos(
    ',' || coalesce(marker, '') || ',',
    ',' || p_tournament_id::text || ','
  ) <> 0;
  if has_marker is distinct from p_continuation then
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

  if revision <> p_expected_revision + (case when p_continuation then 1 else 0 end) then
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

  -- Cross-division checks use existing committed rows. Within the write scope,
  -- check any retained lock against the final payload (including new matches).
  with placed as materialized (
    select stage.id as stage_id, wanted.value ->> 'match_key' as match_key,
      (wanted.value ->> 'court_no')::integer as court_no,
      (wanted.value ->> 'scheduled_at')::timestamptz as starts_at,
      private.stage_occupancy_minutes_v1(stage.config) as minutes,
      current_match.id as match_id, coalesce(current_match.schedule_locked, false) as locked
    from pg_catalog.jsonb_array_elements(p_payload -> 'stages') as wanted_stage(value)
    join public.stages as stage on stage.id = (wanted_stage.value ->> 'stage_id')::uuid
      and stage.tournament_id = p_tournament_id
    cross join lateral pg_catalog.jsonb_array_elements(wanted_stage.value -> 'matches') as wanted(value)
    left join public.matches as current_match on current_match.tournament_id = p_tournament_id
      and current_match.stage_id = stage.id and current_match.match_key = wanted.value ->> 'match_key'
    where wanted.value ->> 'court_no' is not null and wanted.value ->> 'scheduled_at' is not null
  ), conflicts as (
    select wanted.stage_id, wanted.match_key, wanted.match_id, other.id as other_match_id,
           other.stage_id as other_stage_id, other.match_key as other_match_key
    from placed as wanted
    join public.matches as other on other.tournament_id = p_tournament_id
      and other.court_no = wanted.court_no
      and other.scheduled_at > wanted.starts_at - interval '10080 minutes'
      and other.scheduled_at < wanted.starts_at + pg_catalog.make_interval(mins => wanted.minutes)
      and not (other.division_id = any(target_division_ids))
    join public.stages as other_stage on other_stage.id = other.stage_id
      and other_stage.tournament_id = p_tournament_id and other_stage.division_id = other.division_id
    where private.schedule_ranges_overlap_v1(wanted.starts_at, wanted.minutes,
      other.scheduled_at, private.stage_occupancy_minutes_v1(other_stage.config))
    union all
    select wanted.stage_id, wanted.match_key, wanted.match_id, other.match_id,
           other.stage_id, other.match_key
    from placed as wanted
    join placed as other on wanted.court_no = other.court_no
      and other.starts_at > wanted.starts_at - interval '10080 minutes'
      and other.starts_at < wanted.starts_at + pg_catalog.make_interval(mins => wanted.minutes)
      and (other.stage_id, other.match_key) <> (wanted.stage_id, wanted.match_key)
    where wanted.locked
      and private.schedule_ranges_overlap_v1(wanted.starts_at, wanted.minutes, other.starts_at, other.minutes)
  )
  select pair.* into overlap from conflicts as pair
  order by pair.stage_id, pair.match_key collate "C", pair.other_stage_id, pair.other_match_key collate "C"
  limit 1;
  if found then
    return pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'ok', false, 'code', 'court_overlap', 'stage_id', overlap.stage_id,
      'match_key', overlap.match_key, 'match_id', overlap.match_id, 'other_match_id', overlap.other_match_id,
      'other_stage_id', overlap.other_stage_id, 'other_match_key', overlap.other_match_key
    ));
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

create or replace function public.persist_division_schedules_v2(
  p_tournament_id uuid, p_expected_revision bigint, p_payload jsonb
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  return private.persist_division_schedules_v2_core(p_tournament_id, p_expected_revision, p_payload, false);
end;
$$;

create function public.adjust_stage_and_schedule_v1(
  p_tournament_id uuid,
  p_stage_id uuid,
  p_expected_revision bigint,
  p_expected_draw_version integer,
  p_reason text,
  p_snapshot jsonb,
  p_acknowledged_locked_match_ids uuid[],
  p_payload jsonb
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  target_tournament public.tournaments%rowtype;
  target_stage public.stages%rowtype;
  draw_version integer;
  affected_stage_ids uuid[];
  locked_match_ids uuid[];
  requested_ids uuid[];
  payload_division_ids uuid[];
  rejection jsonb;
  redraw jsonb;
  persisted jsonb;
  trimmed_reason text := pg_catalog.btrim(p_reason, E' \t\n\r\f\013');
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if trimmed_reason is null or pg_catalog.char_length(trimmed_reason) not between 1 and 200 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_reason');
  end if;
  if p_stage_id is null or p_expected_revision is null
    or p_expected_revision not between 0 and 9223372036854775806
    or p_expected_draw_version is null or p_expected_draw_version < 1
    or p_snapshot is null or pg_catalog.jsonb_typeof(p_snapshot) <> 'object'
    or pg_catalog.octet_length(p_snapshot::text) > 1048576
    or p_snapshot -> 'adjusted' is distinct from 'true'::jsonb
    or p_acknowledged_locked_match_ids is null
    or coalesce(pg_catalog.array_ndims(p_acknowledged_locked_match_ids), 1) <> 1
    or pg_catalog.cardinality(p_acknowledged_locked_match_ids) > private.schedule_match_limit_v1()
    or not private.schedule_v2_header_valid_v1(p_payload)
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;
  select coalesce(pg_catalog.array_agg(distinct id order by id) filter (where id is not null), '{}'::uuid[])
  into requested_ids
  from pg_catalog.unnest(p_acknowledged_locked_match_ids) as requested(id);
  if pg_catalog.cardinality(requested_ids) <> pg_catalog.cardinality(p_acknowledged_locked_match_ids) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;
  select input.target_division_ids into payload_division_ids
  from private.read_schedule_v2_payload_v1(p_payload) as input;
  if not found or pg_catalog.cardinality(payload_division_ids) <> 1 or not exists (
    select 1 from pg_catalog.jsonb_array_elements(p_payload -> 'stages') as stage(value)
    where (stage.value ->> 'stage_id')::uuid = p_stage_id
      and stage.value -> 'draw_snapshot' = p_snapshot
      and exists (
        select 1 from pg_catalog.jsonb_array_elements(stage.value -> 'matches') as match(value)
        where match.value ->> 'court_no' is not null and match.value ->> 'scheduled_at' is not null
      )
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if pg_catalog.strpos(
    ',' || coalesce(pg_catalog.current_setting('private.schedule_revision_markers', true), '') || ',',
    ',' || p_tournament_id::text || ','
  ) <> 0 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_transaction_state');
  end if;
  select tournament.* into target_tournament from public.tournaments as tournament
  where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid());
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if target_tournament.schedule_revision <> p_expected_revision then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_revision');
  end if;
  select stage.* into target_stage from public.stages as stage
  where stage.id = p_stage_id and stage.tournament_id = p_tournament_id for update;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if target_stage.stage_order <> 1 or payload_division_ids is distinct from array[target_stage.division_id] then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;
  select draw.version into draw_version from public.stage_draws as draw
  where draw.tournament_id = p_tournament_id and draw.division_id = target_stage.division_id
    and draw.stage_id = p_stage_id and draw.is_current for update;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'draw_not_found');
  end if;
  if draw_version <> p_expected_draw_version then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_revision');
  end if;
  if target_tournament.is_public or target_tournament.published_at is not null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'tournament_published');
  end if;

  select pg_catalog.array_agg(stage.id order by stage.stage_order)
  into affected_stage_ids
  from public.stages as stage
  where stage.tournament_id = p_tournament_id and stage.division_id = target_stage.division_id
    and stage.stage_order >= target_stage.stage_order;

  perform 1 from public.matches as match
  where match.tournament_id = p_tournament_id and match.stage_id = any(affected_stage_ids)
  order by match.id for update;

  if exists (
    select 1 from public.matches as match
    where match.tournament_id = p_tournament_id and match.stage_id = any(affected_stage_ids)
      and (match.score_a is not null or match.score_b is not null or match.end_scores is not null
        or match.status in ('playing'::public.match_status, 'done'::public.match_status))
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'affected_results');
  end if;
  if exists (
    select 1 from public.matches as match
    where match.tournament_id = p_tournament_id and match.status = 'playing'::public.match_status
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'playing_matches');
  end if;

  select coalesce(pg_catalog.array_agg(match.id order by match.id), '{}'::uuid[])
  into locked_match_ids
  from public.matches as match
  where match.tournament_id = p_tournament_id and match.stage_id = any(affected_stage_ids)
    and match.schedule_locked;
  if locked_match_ids is distinct from requested_ids then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'lock_impact_changed');
  end if;

  -- A structured rejection is returned only after this subtransaction rolls
  -- back both writes and its transaction-local revision marker.
  begin
    redraw := public.redraw_stage_v1(
      p_tournament_id, p_stage_id, p_expected_revision, trimmed_reason, p_snapshot
    );
    if redraw -> 'ok' is distinct from 'true'::jsonb then
      rejection := redraw - 'version';
      raise exception using errcode = 'P1236', message = 'schedule adjustment rejected';
    end if;
    if (redraw ->> 'revision')::bigint is distinct from p_expected_revision + 1
      or (redraw ->> 'draw_version')::bigint is distinct from p_expected_draw_version::bigint + 1
      or redraw -> 'snapshot' is distinct from p_snapshot
      or (select pg_catalog.count(*) from pg_catalog.unnest(locked_match_ids) as old_lock(id)
          where not exists (
            select 1 from public.matches as match
            where match.tournament_id = p_tournament_id and match.id = old_lock.id
          )) <> pg_catalog.cardinality(requested_ids)
    then
      raise exception using errcode = '40001', message = 'schedule adjustment redraw invariant failed';
    end if;
    persisted := private.persist_division_schedules_v2_core(
      p_tournament_id, p_expected_revision, p_payload, true
    );
    if persisted -> 'ok' is distinct from 'true'::jsonb then
      rejection := persisted;
      raise exception using errcode = 'P1236', message = 'schedule adjustment rejected';
    end if;
    if (persisted ->> 'revision')::bigint is distinct from p_expected_revision + 1 then
      raise exception using errcode = '40001', message = 'schedule adjustment revision invariant failed';
    end if;

    return pg_catalog.jsonb_build_object('ok', true, 'revision', persisted -> 'revision',
      'stage_id', p_stage_id, 'draw_version', redraw -> 'draw_version',
      'match_count', persisted -> 'match_count');
  exception when sqlstate 'P1236' then
    if rejection is null then raise; end if;
    return rejection;
  end;
end;
$$;

alter function private.stage_match_minutes_v1(jsonb) owner to postgres;
revoke all on function private.stage_match_minutes_v1(jsonb)
  from public, anon, authenticated, service_role;

alter function private.stage_occupancy_minutes_v1(jsonb) owner to postgres;
revoke all on function private.stage_occupancy_minutes_v1(jsonb)
  from public, anon, authenticated, service_role;

alter function private.schedule_ranges_overlap_v1(timestamptz, integer, timestamptz, integer) owner to postgres;
revoke all on function private.schedule_ranges_overlap_v1(timestamptz, integer, timestamptz, integer)
  from public, anon, authenticated, service_role;

alter function private.match_can_sync_exact_time_v1(public.matches) owner to postgres;
revoke all on function private.match_can_sync_exact_time_v1(public.matches)
  from public, anon, authenticated, service_role;

alter function private.repair_f3c_exact_time_v1() owner to postgres;
revoke all on function private.repair_f3c_exact_time_v1()
  from public, anon, authenticated, service_role;

alter function private.schedule_v2_header_valid_v1(jsonb) owner to postgres;
revoke all on function private.schedule_v2_header_valid_v1(jsonb)
  from public, anon, authenticated, service_role;

alter function private.read_schedule_v2_payload_v1(jsonb) owner to postgres;
revoke all on function private.read_schedule_v2_payload_v1(jsonb)
  from public, anon, authenticated, service_role;

alter function private.persist_division_schedules_v2_core(uuid, bigint, jsonb, boolean) owner to postgres;
revoke all on function private.persist_division_schedules_v2_core(uuid, bigint, jsonb, boolean)
  from public, anon, authenticated, service_role;

alter function public.update_stage_v1(uuid, uuid, uuid, bigint, text, text, jsonb) owner to postgres;
revoke all on function public.update_stage_v1(uuid, uuid, uuid, bigint, text, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.update_stage_v1(uuid, uuid, uuid, bigint, text, text, jsonb) to authenticated;

alter function public.set_match_locks_v1(uuid, bigint, uuid[], boolean) owner to postgres;
revoke all on function public.set_match_locks_v1(uuid, bigint, uuid[], boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.set_match_locks_v1(uuid, bigint, uuid[], boolean) to authenticated;

alter function public.persist_division_schedules_v2(uuid, bigint, jsonb) owner to postgres;
revoke all on function public.persist_division_schedules_v2(uuid, bigint, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.persist_division_schedules_v2(uuid, bigint, jsonb) to authenticated;

alter function public.adjust_stage_and_schedule_v1(uuid, uuid, bigint, integer, text, jsonb, uuid[], jsonb) owner to postgres;
revoke all on function public.adjust_stage_and_schedule_v1(uuid, uuid, bigint, integer, text, jsonb, uuid[], jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.adjust_stage_and_schedule_v1(uuid, uuid, bigint, integer, text, jsonb, uuid[], jsonb) to authenticated;

select private.repair_f3c_exact_time_v1();

reset lock_timeout;
notify pgrst, 'reload schema';

-- Function and data rollback commands are documented in docs/v20-review-fix/F3c.md.
