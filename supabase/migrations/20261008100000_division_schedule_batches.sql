-- M6: write the schedule of SOME divisions only (#10, issue #43).
--
-- New RPC public.persist_division_schedules_v1. Its body is a copy of the
-- latest public.persist_tournament_schedule (20260928090000_match_numbers.sql
-- lines 51-991), which is NOT changed: the old app and the whole-tournament
-- path keep calling it. Differences (plan §6.1, §6.1.1, §6.1.2):
--
--   * payload {version: 1, division_ids: [uuid], stages: [...], renumber: [...]}
--     with exactly these four keys; `stages` has the old format and must be
--     exactly every stage of the listed divisions (checked both ways);
--   * divisions that are not listed are never written: their matches,
--     entries and draws stay as they are, except match_no of their
--     renumberable matches, which `renumber` sets (plan §6.1.2);
--   * a new match may not share a court in time with any match of an
--     unlisted division (half-open [start, start + occupancy) intervals,
--     occupancy from private.stage_occupancy_minutes_v1); `court_overlap`;
--   * every match number written is re-derived on the server ("time, court,
--     stage order, match_key collate C, stage id", from 1, skipping numbers
--     that cannot change) and must equal the payload;
--   * fixed order: owner pre-check -> private.lock_owned_tournament ->
--     schedule_revision_markers -> revision CAS -> published -> ALL payload
--     checks -> DML -> revision invariant (raise 40001). Every refusal happens
--     before the first DML, because PostgREST commits a returned {ok:false}.
--
-- Compatible with code that predates M6: nothing calls the new function.
set lock_timeout = '5s';

-- 1. Court occupancy of one match, from stages.config ----------------------
-- Mirrors readStageConfig (src/lib/stages/config.ts) + occupancyMinutes
-- (src/lib/engine/scheduler.ts) rule by rule:
--   * config / config.time that is not an object reads as {};
--   * time.mode other than "ends" / "timed" / "open" reads as "open";
--   * a positive integer is a JSON number, integral, 1 .. 2^53-1 (a
--     non-negative one 0 .. 2^53-1); anything else falls back to the default;
--   * bufferMinutes default 10; "ends": endsLimit (5) x minutesPerEnd (8) +
--     buffer; "timed" / "open": minutes (45) + buffer.
-- Computed in numeric and capped at 10080 (one week) so an owner-edited
-- config cannot overflow. The engine does NOT cap; above the cap this check
-- is only looser than the engine, which already avoided the overlap.
-- Shared cases: src/lib/stages/occupancy.cases.json (vitest + pgTAP).
create or replace function private.stage_occupancy_minutes_v1(p_config jsonb)
returns integer
language sql
immutable
set search_path = ''
as $$
  select least(
    case
      when shape.mode = 'ends'
        then coalesce(shape.ends_limit, 5) * coalesce(shape.minutes_per_end, 8)
      else coalesce(shape.minutes, 45)
    end + coalesce(shape.buffer_minutes, 10),
    10080
  )::integer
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
$$;

-- Called only inside the SECURITY DEFINER RPC below (as its owner).
revoke all on function private.stage_occupancy_minutes_v1(jsonb)
  from public, anon, authenticated, service_role;

-- 2. persist_division_schedules_v1 ------------------------------------------
create or replace function public.persist_division_schedules_v1(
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
  stage_index integer := 0;
  stage_count integer;
  match_count integer := 0;
  entry_count integer := 0;
  revision bigint;
  seen_stage_ids uuid[] := array[]::uuid[];
  seen_match_keys text[];
  seen_match_numbers integer[] := array[]::integer[];
  seen_entry_ids uuid[];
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
  -- M6 additions
  marker text;
  next_revision bigint;
  affected integer;
  item_json jsonb;
  item_uuid uuid;
  target_division_ids uuid[] := array[]::uuid[];
  renumber_ids uuid[] := array[]::uuid[];
  renumber_numbers integer[] := array[]::integer[];
begin
  -- Do not let an unauthorised caller queue behind another tournament's lock.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;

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

  if p_expected_revision is null or p_expected_revision <> revision then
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

  if p_payload is null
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
    or pg_catalog.jsonb_array_length(p_payload -> 'renumber') > 20000
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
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

    if (
      select pg_catalog.count(*)
      from public.divisions as division
      where division.tournament_id = p_tournament_id
        and division.id = any(target_division_ids)
    ) <> pg_catalog.cardinality(target_division_ids) then
      return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
    end if;

    -- renumber: [{match_id, match_no}], distinct ids, numbers 1..2^31-1.
    -- Which matches may (and must) be listed is checked after the stage loop.
    for item_json in
      select value from pg_catalog.jsonb_array_elements(p_payload -> 'renumber')
    loop
      if pg_catalog.jsonb_typeof(item_json) <> 'object'
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(item_json)) <> 2
        or not (item_json ?& array['match_id', 'match_no'])
        or pg_catalog.jsonb_typeof(item_json -> 'match_id') <> 'string'
        or pg_catalog.jsonb_typeof(item_json -> 'match_no') <> 'number'
      then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
      item_uuid := (item_json ->> 'match_id')::uuid;
      match_no := (item_json ->> 'match_no')::numeric;
      if item_uuid = any(renumber_ids)
        or match_no <> pg_catalog.trunc(match_no)
        or match_no not between 1 and 2147483647
      then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
      renumber_ids := pg_catalog.array_append(renumber_ids, item_uuid);
      renumber_numbers := pg_catalog.array_append(renumber_numbers, match_no::integer);
    end loop;
  exception when others then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end;

  -- `stages` must be exactly every stage of the listed divisions: same count
  -- here, and inside the loop every stage must belong to a listed division
  -- and appear once. Every listed division has at least one stage, and its
  -- stage_order runs 1..n.
  select pg_catalog.count(*)::integer
  into stage_count
  from public.stages as stage
  where stage.tournament_id = p_tournament_id
    and stage.division_id = any(target_division_ids);

  if pg_catalog.jsonb_array_length(p_payload -> 'stages') <> stage_count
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

  begin
    for stage_json in
      select value from pg_catalog.jsonb_array_elements(p_payload -> 'stages')
    loop
      stage_index := stage_index + 1;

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

      select stage.division_id
      into v_division_id
      from public.stages as stage
      where stage.id = v_stage_id
        and stage.tournament_id = p_tournament_id;

      if v_division_id is null or not (v_division_id = any(target_division_ids)) then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      match_count := match_count + pg_catalog.jsonb_array_length(stage_json -> 'matches');
      entry_count := entry_count + pg_catalog.jsonb_array_length(stage_json -> 'entries');
      if match_count > 20000 or entry_count > 20000 then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      seen_match_keys := array[]::text[];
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

        match_key := match_json ->> 'match_key';
        match_no := null;
        if match_key = any(seen_match_keys) then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
        seen_match_keys := pg_catalog.array_append(seen_match_keys, match_key);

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
            or match_no::integer = any(seen_match_numbers)
          then
            return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
          end if;
          seen_match_numbers := pg_catalog.array_append(
            seen_match_numbers, match_no::integer
          );
        end if;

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

      if not (stage_json ->> 'replace_entries')::boolean
        and pg_catalog.jsonb_array_length(stage_json -> 'entries') <> 0
      then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      seen_entry_ids := array[]::uuid[];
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
        if entry_team_id = any(seen_entry_ids) or not exists (
          select 1 from public.teams as team
          where team.id = entry_team_id
            and team.tournament_id = p_tournament_id
            and team.division_id = v_division_id
        ) then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
        seen_entry_ids := pg_catalog.array_append(seen_entry_ids, entry_team_id);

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

  -- renumber (plan §6.1.2). A renumberable match has a court and a start
  -- time, is pending, has no score, per-end score or actual start.
  -- 1. Every listed id is a renumberable match of an unlisted division of
  --    this tournament (ids are already distinct).
  if (
    select pg_catalog.count(*)
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.id = any(renumber_ids)
      and not (match.division_id = any(target_division_ids))
      and match.court_no is not null
      and match.scheduled_at is not null
      and match.status = 'pending'::public.match_status
      and match.score_a is null
      and match.score_b is null
      and match.end_scores is null
      and match.actual_started_at is null
  ) <> pg_catalog.cardinality(renumber_ids) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  -- 2. Completeness: every renumberable match of the unlisted divisions is
  --    listed.
  if exists (
    select 1
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and not (match.division_id = any(target_division_ids))
      and match.court_no is not null
      and match.scheduled_at is not null
      and match.status = 'pending'::public.match_status
      and match.score_a is null
      and match.score_b is null
      and match.end_scores is null
      and match.actual_started_at is null
      and not (match.id = any(renumber_ids))
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  -- 3 + 4. Re-derive every number this call writes and compare. Numbers that
  -- cannot change: unlisted divisions' numbered matches that are not
  -- renumberable, and the listed divisions' protected matches (checked above
  -- to keep their number in the payload). Candidates: payload rows with a
  -- number that are not such a protected match ("target new rows") plus the
  -- renumber rows. Sorted by time, court, stage order, match_key (collate
  -- "C", i.e. code-unit order as in TS), stage id, they take the free
  -- numbers 1, 2, ... in order, skipping the fixed ones
  -- (src/lib/stages/generate.ts assignMatchNumbers). Any difference from the
  -- submitted number is refused, which also proves the final set unique.
  if exists (
    with fixed_number as (
      select match.match_no
      from public.matches as match
      where match.tournament_id = p_tournament_id
        and match.match_no is not null
        and (
          (match.division_id = any(target_division_ids)
            and (
              match.score_a is not null
              or match.score_b is not null
              or match.end_scores is not null
              or match.status = 'done'::public.match_status
            ))
          or (not (match.division_id = any(target_division_ids))
            and not (match.id = any(renumber_ids)))
        )
    ),
    candidate as (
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
          select 1
          from public.matches as kept
          where kept.tournament_id = p_tournament_id
            and kept.stage_id = stage.id
            and kept.match_key = wanted.value ->> 'match_key'
            and (
              kept.score_a is not null
              or kept.score_b is not null
              or kept.end_scores is not null
              or kept.status = 'done'::public.match_status
            )
        )
      union all
      select
        match.scheduled_at,
        match.court_no,
        stage.stage_order,
        match.match_key,
        stage.id,
        listed.match_no
      from unnest(renumber_ids, renumber_numbers) as listed(match_id, match_no)
      join public.matches as match
        on match.id = listed.match_id
       and match.tournament_id = p_tournament_id
      join public.stages as stage
        on stage.id = match.stage_id
       and stage.tournament_id = p_tournament_id
    ),
    ordered as (
      select
        candidate.submitted_no,
        pg_catalog.row_number() over (
          order by
            candidate.scheduled_at nulls last,
            candidate.court_no nulls last,
            candidate.stage_order,
            candidate.match_key collate "C",
            candidate.stage_id
        ) as slot
      from candidate
    ),
    free_number as (
      select
        series.value as match_no,
        pg_catalog.row_number() over (order by series.value) as slot
      from pg_catalog.generate_series(
        1,
        ((select pg_catalog.count(*) from candidate)
          + (select pg_catalog.count(*) from fixed_number))::integer
      ) as series(value)
      where not exists (
        select 1 from fixed_number where fixed_number.match_no = series.value
      )
    )
    select 1
    from ordered
    left join free_number on free_number.slot = ordered.slot
    where free_number.match_no is distinct from ordered.submitted_no
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  -- DML starts here: nothing below returns {ok:false}.
  -- Release the numbers of every unprotected match of the stages being
  -- replaced (including rows about to be deleted) and of the renumber rows,
  -- so that no row still holds a number another row is about to take.
  update public.matches as match
  set match_no = null
  where match.tournament_id = p_tournament_id
    and match.match_no is not null
    and (
      (match.division_id = any(target_division_ids)
        and exists (
          select 1
          from pg_catalog.jsonb_array_elements(p_payload -> 'stages') as affected_stage(value)
          where (affected_stage.value ->> 'stage_id')::uuid = match.stage_id
        )
        and match.score_a is null
        and match.score_b is null
        and match.end_scores is null
        and match.status <> 'done'::public.match_status)
      or (not (match.division_id = any(target_division_ids))
        and match.id = any(renumber_ids))
    );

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
      and match.score_a is null
      and match.score_b is null
      and match.end_scores is null
      and match.status <> 'done'::public.match_status
      and not exists (
        select 1
        from pg_catalog.jsonb_array_elements(stage_json -> 'matches') as wanted(value)
        where wanted.value ->> 'match_key' = match.match_key
      );

    insert into public.matches (
      tournament_id, division_id, stage_id, match_key, round_no, group_no,
      team_a_id, team_b_id, court_no, scheduled_at, exact_time, conditional,
      match_no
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
      (item.value ->> 'match_no')::integer
    from pg_catalog.jsonb_array_elements(stage_json -> 'matches') as item(value)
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
        conditional = excluded.conditional;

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

  -- New numbers of the unlisted divisions' renumberable matches. Only
  -- match_no changes: time, court and teams stay. Uniqueness was proven
  -- above, so this cannot hit the unique index.
  update public.matches as match
  set match_no = listed.match_no
  from unnest(renumber_ids, renumber_numbers) as listed(match_id, match_no)
  where match.id = listed.match_id
    and match.tournament_id = p_tournament_id
    and not (match.division_id = any(target_division_ids));
  get diagnostics affected = row_count;
  if affected <> pg_catalog.cardinality(renumber_ids) then
    raise exception using errcode = '40001',
      message = 'persist_division_schedules_v1 renumber target changed';
  end if;

  -- A valid empty replacement still consumes the expected revision. Non-empty
  -- writes have already marked the transaction, so the helper only returns the
  -- revision in that case.
  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001',
      message = 'persist_division_schedules_v1 revision invariant failed';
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

revoke all on function public.persist_division_schedules_v1(uuid, bigint, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.persist_division_schedules_v1(uuid, bigint, jsonb)
  to authenticated;

reset lock_timeout;
