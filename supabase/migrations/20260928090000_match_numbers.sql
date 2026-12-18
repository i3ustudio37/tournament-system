-- S12a: stable tournament-wide match numbers and Swiss reserved-slot fills.
-- The schedule RPC bodies below are based on the latest definitions at HEAD.
-- Their existing privileges and function attributes are preserved by
-- CREATE OR REPLACE; the backfill helper is executable only by postgres.

alter table public.matches
  add column match_no integer;

create function private.match_numbers_backfill_v1()
returns table (match_id uuid, match_no integer)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    match.id,
    pg_catalog.row_number() over (
      partition by match.tournament_id
      order by
        match.scheduled_at nulls last,
        match.court_no nulls last,
        stage.stage_order,
        match.match_key,
        stage.id
    )::integer
  from public.matches as match
  join public.stages as stage
    on stage.id = match.stage_id
   and stage.tournament_id = match.tournament_id
  where match.court_no is not null
     or match.scheduled_at is not null;
$$;
revoke all on function private.match_numbers_backfill_v1()
  from public, anon, authenticated, service_role;
grant execute on function private.match_numbers_backfill_v1() to postgres;

update public.matches as match
set match_no = backfill.match_no
from private.match_numbers_backfill_v1() as backfill
where backfill.match_id = match.id;

alter table public.matches
  add constraint matches_match_no_positive_check
  check (match_no is null or match_no > 0);

create unique index matches_tournament_match_no_key
  on public.matches (tournament_id, match_no)
  where match_no is not null;

create or replace function public.persist_tournament_schedule(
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
begin
  if not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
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

  if (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_payload)) <> 2
    or not (p_payload ?& array['version', 'stages'])
    or pg_catalog.jsonb_typeof(p_payload -> 'version') <> 'number'
    or pg_catalog.jsonb_typeof(p_payload -> 'stages') <> 'array'
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  if (p_payload ->> 'version')::numeric <> 1
    or pg_catalog.jsonb_array_length(p_payload -> 'stages') > 256
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  select pg_catalog.count(*)::integer
  into stage_count
  from public.stages as stage
  where stage.tournament_id = p_tournament_id;

  if pg_catalog.jsonb_array_length(p_payload -> 'stages') <> stage_count
    or exists (
      select 1
      from public.stages as stage
      where stage.tournament_id = p_tournament_id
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

      if v_division_id is null then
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
        where draw.stage_id = v_stage_id;
        select draw.version, draw.snapshot
        into current_draw
        from public.stage_draws as draw
        where draw.stage_id = v_stage_id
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
        where draw.stage_id = v_stage_id and draw.is_current;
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

  for existing_match in
    select match.stage_id, match.match_key, match.team_a_id, match.team_b_id,
           match.match_no
    from public.matches as match
    where match.tournament_id = p_tournament_id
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

  -- Include still-existing rows from stages omitted from this request in the
  -- complete tournament number set. Their numbers remain reserved by this
  -- partial schedule write.
  if exists (
    select 1
    from public.matches as existing
    where existing.tournament_id = p_tournament_id
      and existing.match_no is not null
      and not exists (
        select 1
        from pg_catalog.jsonb_array_elements(p_payload -> 'stages') as stage(value)
        where (stage.value ->> 'stage_id')::uuid = existing.stage_id
      )
      and exists (
        select 1
        from pg_catalog.jsonb_array_elements(p_payload -> 'stages') as stage(value)
        cross join lateral pg_catalog.jsonb_array_elements(stage.value -> 'matches') as wanted(value)
        where wanted.value -> 'match_no' <> 'null'::jsonb
          and (wanted.value ->> 'match_no')::integer = existing.match_no
      )
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  -- Release only numbers in stages being replaced. Rows outside this payload
  -- retain their assigned numbers; swaps inside the write set are safe with
  -- the immediate unique index.
  update public.matches as match
  set match_no = null
  where match.tournament_id = p_tournament_id
    and match.match_no is not null
    and exists (
      select 1
      from pg_catalog.jsonb_array_elements(p_payload -> 'stages') as affected_stage(value)
      where (affected_stage.value ->> 'stage_id')::uuid = match.stage_id
    )
    and match.score_a is null
    and match.score_b is null
    and match.end_scores is null
    and match.status <> 'done'::public.match_status;

  for stage_json in
    select value from pg_catalog.jsonb_array_elements(p_payload -> 'stages')
  loop
    v_stage_id := (stage_json ->> 'stage_id')::uuid;
    select stage.division_id, stage.name into v_division_id, stage_name
    from public.stages as stage where stage.id = v_stage_id;

    draw_decision := null;
    select item.value into draw_decision
    from pg_catalog.jsonb_array_elements(draw_decisions) as item(value)
    where (item.value ->> 'stage_id')::uuid = v_stage_id;
    if draw_decision is not null and (draw_decision ->> 'write')::boolean then
      if draw_decision -> 'previous_version' <> 'null'::jsonb then
        update public.stage_draws as draw
        set is_current = false
        where draw.stage_id = v_stage_id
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
      where draw.stage_id = v_stage_id and draw.is_current;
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

  -- A valid empty replacement still consumes the expected revision. Non-empty
  -- writes have already marked the transaction, so the helper only returns the
  -- revision in that case; its definer privilege is needed only for the empty
  -- path now that authenticated cannot update this column directly.
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'revision', revision,
    'match_count', match_count,
    'entry_count', entry_count,
    'draws', draw_results
  );
end;
$$;

-- Replace the Swiss RPC using its current owner lock and revision CAS.
create or replace function public.persist_swiss_round_v1(
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid,
  p_expected_revision bigint,
  p_rows jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  stage_row public.stages%rowtype;
  current_revision bigint;
  next_revision bigint;
  marker text;
  rows_count integer;
  inserted_count integer := 0;
  updated_count integer := 0;
  inserted_bye_count integer := 0;
  highest_round numeric;
  next_round integer;
  configured_round_count numeric := 3;
  round_count_value numeric;
  round_count_text text;
  has_reservations boolean := false;
  entrant_count integer := 0;
  expected_match_count integer := 0;
  expected_bye_count integer := 0;
  reserved_round_count integer := 0;
  row_json jsonb;
  key_parts text[];
  tournament_id uuid;
  division_id uuid;
  stage_id uuid;
  v_match_key text;
  round_number numeric;
  match_number numeric;
  match_no_value numeric;
  group_number numeric;
  team_a_id uuid;
  team_b_id uuid;
  court_number numeric;
  scheduled_at_value timestamptz;
  local_date date;
  local_minute integer;
  seen_match_keys text[] := array[]::text[];
  seen_match_numbers integer[] := array[]::integer[];
begin
  -- Check ownership before waiting on the tournament-wide advisory lock.
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  -- Match the trigger/helper's transaction-local marker before any possible
  -- write. Re-entry would make an apparent +1 revision ambiguous.
  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(
    ',' || coalesce(marker, '') || ',',
    ',' || p_tournament_id::text || ','
  ) <> 0 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_transaction_state'
    );
  end if;

  select stage.*
  into stage_row
  from public.stages as stage
  where stage.id = p_stage_id
    and stage.division_id = p_division_id
    and stage.tournament_id = p_tournament_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if stage_row.format <> 'swiss'::public.stage_format then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_swiss'
    );
  end if;

  select tournament.schedule_revision
  into current_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id;

  if current_revision is null then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if p_expected_revision is null or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stale_revision'
    );
  end if;

  if not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_published'
    );
  end if;

  -- Keep the accepted payload within the existing atomic schedule RPC's
  -- established byte and row bounds, and require at least one inserted match.
  if p_rows is null
     or pg_catalog.jsonb_typeof(p_rows) <> 'array'
     or pg_catalog.octet_length(p_rows::text) > 8388608 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  rows_count := pg_catalog.jsonb_array_length(p_rows);
  if rows_count < 1 or rows_count > 20000 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  -- Read the configured round limit before choosing a path. Stages created
  -- before reserved rows exist retain the original max-round insert behavior.
  if pg_catalog.jsonb_typeof(stage_row.config -> 'roundCount') = 'number' then
    round_count_text := stage_row.config ->> 'roundCount';
    if pg_catalog.length(round_count_text) <= 32 then
      begin
        round_count_value := round_count_text::numeric;
        if round_count_value = pg_catalog.trunc(round_count_value)
           and round_count_value > 0
           and round_count_value <= 9007199254740991 then
          configured_round_count := round_count_value;
        end if;
      exception
        when data_exception then
          configured_round_count := 3;
      end;
    end if;
  end if;

  -- An unfilled row with a stable number and full placement is the marker for
  -- the S12a reserved-round path. A legacy Swiss stage has no such row and
  -- continues to append the next round as before.
  select exists (
    select 1
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.division_id = p_division_id
      and match.stage_id = p_stage_id
      and match.match_key ~ '^swiss:r([0-9]+):m([0-9]+)$'
      and (pg_catalog.regexp_match(
        match.match_key, '^swiss:r([0-9]+):m([0-9]+)$'
      ))[1]::numeric = match.round_no
      and match.round_no >= 2
      and match.match_no is not null
      and match.court_no is not null
      and match.scheduled_at is not null
      and match.team_a_id is null
      and match.team_b_id is null
      and match.score_a is null
      and match.score_b is null
      and match.end_scores is null
      and match.status = 'pending'::public.match_status
      and match.conditional = false
  )
  into has_reservations;

  if has_reservations then
    select pg_catalog.min(match.round_no)::integer
    into next_round
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.division_id = p_division_id
      and match.stage_id = p_stage_id
      and match.match_key ~ '^swiss:r([0-9]+):m([0-9]+)$'
      and (pg_catalog.regexp_match(
        match.match_key, '^swiss:r([0-9]+):m([0-9]+)$'
      ))[1]::numeric = match.round_no
      and match.round_no >= 2
      and match.match_no is not null
      and match.court_no is not null
      and match.scheduled_at is not null
      and match.team_a_id is null
      and match.team_b_id is null
      and match.score_a is null
      and match.score_b is null
      and match.end_scores is null
      and match.status = 'pending'::public.match_status
      and match.conditional = false;

    if next_round is null then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;
  else
    -- Keep the pre-S12a behavior for Swiss stages that have no reserved rows.
    select pg_catalog.max(
      (pg_catalog.regexp_match(match.match_key, '^swiss:r([0-9]+):m([0-9]+)$'))[1]::numeric
    )
    into highest_round
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.division_id = p_division_id
      and match.stage_id = p_stage_id
      and match.match_key ~ '^swiss:r([0-9]+):m([0-9]+)$';

    if highest_round is null
       or highest_round < 1
       or highest_round >= 2147483647 then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;
    next_round := (highest_round + 1)::integer;
  end if;

  if next_round > configured_round_count then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  -- Match outstandingSwissMatches/classifyMatch/isDecided in the TypeScript
  -- planner. A playable row needs status=done and both scores; a placed or
  -- unresolved null-slot row remains outstanding; a one-sided unplayed bye is
  -- already decided. Inspect every stored Swiss round, as the planner does.
  if exists (
    select 1
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.division_id = p_division_id
      and match.stage_id = p_stage_id
      and match.match_key ~ '^swiss:r([0-9]+):m([0-9]+)$'
      and (
        not has_reservations
        or (pg_catalog.regexp_match(
          match.match_key, '^swiss:r([0-9]+):m([0-9]+)$'
        ))[1]::numeric < next_round
      )
      and case
        when match.team_a_id is not null and match.team_b_id is not null then
          not (
            match.status = 'done'::public.match_status
            and match.score_a is not null
            and match.score_b is not null
          )
        when match.court_no is null
             and match.scheduled_at is null
             and (match.team_a_id is not null or match.team_b_id is not null) then
          false
        else true
      end
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'previous_round_incomplete'
    );
  end if;

  if has_reservations then
    select pg_catalog.count(*)::integer
    into entrant_count
    from public.stage_entries as entry
    where entry.tournament_id = p_tournament_id
      and entry.division_id = p_division_id
      and entry.stage_id = p_stage_id;

    if entrant_count = 0 then
      select pg_catalog.count(distinct roster.team_id)::integer
      into entrant_count
      from (
        select match.team_a_id as team_id
        from public.matches as match
        where match.tournament_id = p_tournament_id
          and match.division_id = p_division_id
          and match.stage_id = p_stage_id
          and match.round_no = 1
          and match.match_key ~ '^swiss:r1:m[0-9]+$'
        union
        select match.team_b_id as team_id
        from public.matches as match
        where match.tournament_id = p_tournament_id
          and match.division_id = p_division_id
          and match.stage_id = p_stage_id
          and match.round_no = 1
          and match.match_key ~ '^swiss:r1:m[0-9]+$'
      ) as roster
      where roster.team_id is not null;
    end if;

    if entrant_count < 2 then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;
    expected_match_count := entrant_count / 2;
    expected_bye_count := entrant_count % 2;

    select pg_catalog.count(*)::integer
    into reserved_round_count
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.division_id = p_division_id
      and match.stage_id = p_stage_id
      and (
        match.round_no = next_round
        or (
          match.match_key ~ '^swiss:r([0-9]+):m([0-9]+)$'
          and (pg_catalog.regexp_match(
            match.match_key, '^swiss:r([0-9]+):m([0-9]+)$'
          ))[1]::numeric = next_round
        )
      );

    if reserved_round_count <> expected_match_count
      or exists (
        select 1
        from pg_catalog.generate_series(1, expected_match_count) as slot(match_no)
        where not exists (
          select 1
          from public.matches as match
          where match.tournament_id = p_tournament_id
            and match.division_id = p_division_id
            and match.stage_id = p_stage_id
            and match.match_key =
              'swiss:r' || next_round::text || ':m' || slot.match_no::text
            and match.round_no = next_round
            and match.match_no is not null
            and match.court_no is not null
            and match.scheduled_at is not null
            and match.team_a_id is null
            and match.team_b_id is null
            and match.score_a is null
            and match.score_b is null
            and match.end_scores is null
            and match.status = 'pending'::public.match_status
            and match.conditional = false
        )
      )
    then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if rows_count <> expected_match_count + expected_bye_count then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;
  end if;

  -- Validate the full row allowlist, types, scope, next-round key, and all
  -- duplicate conditions before the first DML statement.
  begin
    for row_json in
      select item.value
      from pg_catalog.jsonb_array_elements(p_rows) as item(value)
    loop
      group_number := null;
      team_a_id := null;
      team_b_id := null;
      court_number := null;
      scheduled_at_value := null;
      match_no_value := null;

      if pg_catalog.jsonb_typeof(row_json) <> 'object'
         or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(row_json)) <> 13
         or not (row_json ?& array[
           'tournament_id', 'division_id', 'stage_id', 'match_key', 'round_no',
           'group_no', 'team_a_id', 'team_b_id', 'court_no', 'scheduled_at',
           'exact_time', 'conditional', 'match_no'
         ])
         or pg_catalog.jsonb_typeof(row_json -> 'tournament_id') <> 'string'
         or pg_catalog.jsonb_typeof(row_json -> 'division_id') <> 'string'
         or pg_catalog.jsonb_typeof(row_json -> 'stage_id') <> 'string'
         or pg_catalog.jsonb_typeof(row_json -> 'match_key') <> 'string'
         or pg_catalog.jsonb_typeof(row_json -> 'round_no') <> 'number'
         or pg_catalog.jsonb_typeof(row_json -> 'group_no') not in ('number', 'null')
         or pg_catalog.jsonb_typeof(row_json -> 'team_a_id') not in ('string', 'null')
         or pg_catalog.jsonb_typeof(row_json -> 'team_b_id') not in ('string', 'null')
         or pg_catalog.jsonb_typeof(row_json -> 'court_no') not in ('number', 'null')
         or pg_catalog.jsonb_typeof(row_json -> 'scheduled_at') not in ('string', 'null')
         or pg_catalog.jsonb_typeof(row_json -> 'exact_time') <> 'boolean'
         or pg_catalog.jsonb_typeof(row_json -> 'conditional') <> 'boolean'
         or pg_catalog.jsonb_typeof(row_json -> 'match_no') not in ('number', 'null') then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      tournament_id := (row_json ->> 'tournament_id')::uuid;
      division_id := (row_json ->> 'division_id')::uuid;
      stage_id := (row_json ->> 'stage_id')::uuid;
      v_match_key := row_json ->> 'match_key';
      round_number := (row_json ->> 'round_no')::numeric;
      key_parts := pg_catalog.regexp_match(
        v_match_key,
        '^swiss:r([0-9]+):m([0-9]+)$'
      );

      if tournament_id <> p_tournament_id
         or division_id <> p_division_id
         or stage_id <> p_stage_id
         or pg_catalog.length(v_match_key) not between 1 and 128
         or key_parts is null then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      if v_match_key = any(seen_match_keys)
         or (
           not has_reservations
           and exists (
             select 1
             from public.matches as existing
             where existing.tournament_id = p_tournament_id
               and existing.division_id = p_division_id
               and existing.stage_id = p_stage_id
               and existing.match_key = v_match_key
           )
         ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      seen_match_keys := pg_catalog.array_append(seen_match_keys, v_match_key);

      round_number := (row_json ->> 'round_no')::numeric;
      match_number := key_parts[2]::numeric;
      if round_number <> pg_catalog.trunc(round_number)
         or round_number not between 1 and 2147483647
         or round_number <> next_round
         or key_parts[1]::numeric <> next_round
         or match_number < 1
         or match_number > 2147483647 then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      if row_json -> 'match_no' <> 'null'::jsonb then
        match_no_value := (row_json ->> 'match_no')::numeric;
        if match_no_value <> pg_catalog.trunc(match_no_value)
           or match_no_value < 1
           or match_no_value > 2147483647
           or match_no_value::integer = any(seen_match_numbers) then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;
        seen_match_numbers := pg_catalog.array_append(
          seen_match_numbers, match_no_value::integer
        );
      end if;

      if row_json -> 'group_no' <> 'null'::jsonb then
        group_number := (row_json ->> 'group_no')::numeric;
        if group_number <> pg_catalog.trunc(group_number)
           or group_number < 1
           or group_number > 2147483647 then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;
      end if;

      if row_json -> 'team_a_id' <> 'null'::jsonb then
        team_a_id := (row_json ->> 'team_a_id')::uuid;
      end if;
      if row_json -> 'team_b_id' <> 'null'::jsonb then
        team_b_id := (row_json ->> 'team_b_id')::uuid;
      end if;

      if team_a_id is not null and not exists (
        select 1 from public.teams as team
        where team.id = team_a_id
          and team.tournament_id = p_tournament_id
          and team.division_id = p_division_id
      ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      if team_b_id is not null and not exists (
        select 1 from public.teams as team
        where team.id = team_b_id
          and team.tournament_id = p_tournament_id
          and team.division_id = p_division_id
      ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      if team_a_id is not null and team_a_id = team_b_id then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      -- toMatchRows places a match with both a court and a time, or leaves a
      -- walkover with neither; a half-placed row is never planner output.
      if (row_json -> 'court_no' = 'null'::jsonb)
         <> (row_json -> 'scheduled_at' = 'null'::jsonb)
         or (row_json -> 'match_no' = 'null'::jsonb)
            <> (row_json -> 'court_no' = 'null'::jsonb) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      if row_json -> 'court_no' <> 'null'::jsonb then
        court_number := (row_json ->> 'court_no')::numeric;
        if court_number <> pg_catalog.trunc(court_number)
           or court_number < 1
           or court_number > 2147483647 then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;

        if not exists (
          select 1 from public.division_courts as allocation
          where allocation.tournament_id = p_tournament_id
            and allocation.division_id = p_division_id
            and allocation.court_no = court_number::integer
        ) then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;
      end if;

      if row_json -> 'scheduled_at' <> 'null'::jsonb then
        if (row_json ->> 'scheduled_at') !~
          '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$' then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;

        scheduled_at_value := (row_json ->> 'scheduled_at')::timestamptz;
        if not pg_catalog.isfinite(scheduled_at_value)
           or pg_catalog.date_trunc('minute', scheduled_at_value) <> scheduled_at_value then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;

        local_date := (scheduled_at_value at time zone 'Asia/Taipei')::date;
        local_minute :=
          extract(hour from (scheduled_at_value at time zone 'Asia/Taipei'))::integer * 60
          + extract(minute from (scheduled_at_value at time zone 'Asia/Taipei'))::integer;

        if not exists (
          select 1
          from public.division_days as allocation
          join public.event_days as event_day
            on event_day.id = allocation.event_day_id
           and event_day.tournament_id = allocation.tournament_id
          where allocation.tournament_id = p_tournament_id
            and allocation.division_id = p_division_id
            and event_day.day_date = local_date
            and local_minute >= coalesce(allocation.start_minute, event_day.start_minute)
            and local_minute < coalesce(allocation.end_minute, event_day.end_minute)
        ) then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;
      end if;

      if has_reservations then
        if match_no_value is not null then
          if group_number is not null
             or team_a_id is null
             or team_b_id is null
             or match_number > expected_match_count
             or (row_json -> 'conditional') = 'true'::jsonb
             or not exists (
               select 1
               from public.matches as reserved
               where reserved.tournament_id = p_tournament_id
                 and reserved.division_id = p_division_id
                 and reserved.stage_id = p_stage_id
                 and reserved.match_key = v_match_key
                 and reserved.round_no = next_round
                 and reserved.match_no = match_no_value::integer
                 and reserved.court_no = court_number::integer
                 and reserved.scheduled_at = scheduled_at_value
                 and reserved.exact_time = (row_json ->> 'exact_time')::boolean
                 and reserved.conditional = false
                 and reserved.team_a_id is null
                 and reserved.team_b_id is null
                 and reserved.score_a is null
                 and reserved.score_b is null
                 and reserved.end_scores is null
                 and reserved.status = 'pending'::public.match_status
             )
          then
            return pg_catalog.jsonb_build_object(
              'version', 1, 'ok', false, 'code', 'invalid_payload'
            );
          end if;
        else
          if expected_bye_count <> 1
             or match_number <> expected_match_count + 1
             or group_number is not null
             or (team_a_id is null and team_b_id is null)
             or (team_a_id is not null and team_a_id = team_b_id)
             or (row_json -> 'conditional') = 'true'::jsonb then
            return pg_catalog.jsonb_build_object(
              'version', 1, 'ok', false, 'code', 'invalid_payload'
            );
          end if;
        end if;
      end if;
    end loop;

    if has_reservations
       and (
         coalesce(pg_catalog.array_length(seen_match_numbers, 1), 0)
           <> expected_match_count
         or rows_count - coalesce(
           pg_catalog.array_length(seen_match_numbers, 1), 0
         ) <> expected_bye_count
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;
  exception
    when data_exception then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
  end;

  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_rows) as item(value)
    join public.matches as existing
      on existing.tournament_id = p_tournament_id
     and existing.match_no = (item.value ->> 'match_no')::integer
    where item.value -> 'match_no' <> 'null'::jsonb
      and not (
        has_reservations
        and existing.stage_id = p_stage_id
        and existing.match_key = item.value ->> 'match_key'
      )
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  if has_reservations then
    -- Preserve the reservation row identity, number, placement, and every
    -- non-participant field. A bye has no reservation and is inserted below.
    update public.matches as reserved
    set team_a_id = (item.value ->> 'team_a_id')::uuid,
        team_b_id = (item.value ->> 'team_b_id')::uuid
    from pg_catalog.jsonb_array_elements(p_rows) as item(value)
    where item.value -> 'match_no' <> 'null'::jsonb
      and reserved.tournament_id = p_tournament_id
      and reserved.division_id = p_division_id
      and reserved.stage_id = p_stage_id
      and reserved.match_key = item.value ->> 'match_key'
      and reserved.round_no = next_round
      and reserved.match_no = (item.value ->> 'match_no')::integer
      and reserved.court_no = (item.value ->> 'court_no')::integer
      and reserved.scheduled_at = (item.value ->> 'scheduled_at')::timestamptz
      and reserved.team_a_id is null
      and reserved.team_b_id is null
      and reserved.score_a is null
      and reserved.score_b is null
      and reserved.end_scores is null
      and reserved.status = 'pending'::public.match_status
      and reserved.conditional = false;

    get diagnostics updated_count = row_count;
    if updated_count <> expected_match_count then
      raise exception using errcode = '22023', message = 'invalid_payload';
    end if;

    insert into public.matches (
      tournament_id, division_id, stage_id, match_key, round_no, group_no,
      team_a_id, team_b_id, court_no, scheduled_at, exact_time, conditional,
      match_no
    )
    select
      p_tournament_id,
      p_division_id,
      p_stage_id,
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
    from pg_catalog.jsonb_array_elements(p_rows) with ordinality as item(value, ordinal)
    where item.value -> 'match_no' = 'null'::jsonb
    order by item.ordinal;

    get diagnostics inserted_bye_count = row_count;
    inserted_count := updated_count + inserted_bye_count;
  else
    -- Legacy path: stages generated before S12a have no placeholders, so keep
    -- the established insert-only behavior for their next Swiss round.
    insert into public.matches (
      tournament_id, division_id, stage_id, match_key, round_no, group_no,
      team_a_id, team_b_id, court_no, scheduled_at, exact_time, conditional,
      match_no
    )
    select
      p_tournament_id,
      p_division_id,
      p_stage_id,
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
    from pg_catalog.jsonb_array_elements(p_rows) with ordinality as item(value, ordinal)
    order by item.ordinal;

    get diagnostics inserted_count = row_count;
  end if;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'revision', next_revision,
    'inserted', inserted_count
  );
end;
$$;

-- CREATE OR REPLACE preserves the Swiss RPC's existing ACL and attributes.

-- Accept the S12a 10-key match form while retaining the graph's exact legacy allowlists.
create or replace function private.group_double_elim_graph_v1(
  p_config jsonb,
  p_snapshot jsonb,
  p_matches jsonb
)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  group_count integer;
  group_no integer;
  group_json jsonb;
  bracket_order_json jsonb;
  group_size integer;
  entrant_count integer := 0;
  placement_scope integer;
  tie_mode text;
  last_stage boolean;
  member_json jsonb;
  ordered_member jsonb;
  member_id text;
  input_ids text[] := array[]::text[];
  sorted_input_ids text[];
  group_ids text[];
  seen_group_ids text[] := array[]::text[];
  bracket_ids text[];
  participant_name text;
  participant jsonb;
  match_json jsonb;
  match_object_key_count integer;
  match_number_value numeric;
  seen_match_numbers integer[] := array[]::integer[];
  current_match jsonb;
  actual_match jsonb;
  actual_key text;
  actual_keys text[] := array[]::text[];
  sorted_actual_keys text[];
  expected_keys text[] := array[]::text[];
  sorted_expected_keys text[];
  match_parts text[];
  match_group integer;
  size integer;
  bracket_slots integer;
  seed_order integer[] := array[1]::integer[];
  next_seed_order integer[];
  seed_no integer;
  seed_a integer;
  seed_b integer;
  wb_rounds integer;
  round_no integer;
  match_no integer;
  lb_round integer;
  lb_count integer;
  i integer;
  j integer;
  source_a text;
  source_b text;
  kind_a text;
  kind_b text;
  available_a boolean;
  available_b boolean;
  expected_a jsonb;
  expected_b jsonb;
  actual_a jsonb;
  actual_b jsonb;
  key text;
  group_prefix text;
  feed_a jsonb;
  feed_b jsonb;
  feeds jsonb := '{}'::jsonb;
  produces_winner jsonb := '{}'::jsonb;
  produces_loser jsonb := '{}'::jsonb;
  band_sources text[];
  band_size integer;
  band_start integer;
  band_end integer;
  band_prefix text;
begin
  if p_config is null
     or p_snapshot is null
     or p_matches is null
     or pg_catalog.jsonb_typeof(p_config) <> 'object'
     or pg_catalog.jsonb_typeof(p_snapshot) <> 'object'
     or pg_catalog.jsonb_typeof(p_matches) <> 'array'
     or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_snapshot)) <> 8
     or not (p_snapshot ?& array[
       'version', 'kind', 'method', 'sameUnit', 'groupCount', 'inputTeamIds',
       'groups', 'bracketOrders'
     ])
     or pg_catalog.jsonb_typeof(p_snapshot -> 'version') <> 'number'
     or (p_snapshot ->> 'version')::numeric <> 1
     or pg_catalog.jsonb_typeof(p_snapshot -> 'kind') <> 'string'
     or p_snapshot ->> 'kind' <> 'group_double_elim'
     or pg_catalog.jsonb_typeof(p_snapshot -> 'inputTeamIds') <> 'array'
     or pg_catalog.jsonb_typeof(p_snapshot -> 'groups') <> 'array'
     or pg_catalog.jsonb_typeof(p_snapshot -> 'bracketOrders') <> 'array'
     or pg_catalog.jsonb_typeof(p_snapshot -> 'groupCount') <> 'number'
     or (p_snapshot ->> 'groupCount')::numeric <> pg_catalog.trunc((p_snapshot ->> 'groupCount')::numeric)
     or (p_snapshot ->> 'groupCount')::numeric not between 2 and 32
     or pg_catalog.jsonb_typeof(p_config -> 'format') <> 'string'
     or p_config ->> 'format' <> 'group_double_elim'
     or pg_catalog.jsonb_typeof(p_config -> 'groupCount') <> 'number'
     or (p_config ->> 'groupCount')::numeric <> pg_catalog.trunc((p_config ->> 'groupCount')::numeric)
     or (p_snapshot ->> 'groupCount')::numeric <> (p_config ->> 'groupCount')::numeric
     or pg_catalog.jsonb_typeof(p_snapshot -> 'method') <> 'string'
     or pg_catalog.jsonb_typeof(p_snapshot -> 'sameUnit') <> 'string'
     or p_snapshot ->> 'method' <> p_config ->> 'groupMethod'
     or p_snapshot ->> 'sameUnit' <> p_config ->> 'sameUnit'
     or pg_catalog.jsonb_array_length(p_matches) > 1024 then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  group_count := (p_config ->> 'groupCount')::integer;
  placement_scope := (p_config ->> 'placementScope')::integer;
  tie_mode := p_config ->> 'tieMode';
  last_stage := p_config -> 'advanceCount' = 'null'::jsonb;
  if group_count not between 2 and 32
     or pg_catalog.jsonb_array_length(p_snapshot -> 'groups') <> group_count
     or pg_catalog.jsonb_array_length(p_snapshot -> 'bracketOrders') <> group_count
     or private.stage_structure_change_config_valid_v1(
       'group_double_elim', p_config, last_stage
     ) is distinct from true then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  for member_json in
    select item.value
    from pg_catalog.jsonb_array_elements(p_snapshot -> 'inputTeamIds') as item(value)
  loop
    if pg_catalog.jsonb_typeof(member_json) <> 'string' then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;
    member_id := member_json #>> '{}';
    if member_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or member_id <> member_id::uuid::text
       or member_id = any(input_ids) then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;
    input_ids := pg_catalog.array_append(input_ids, member_id);
  end loop;

  select coalesce(pg_catalog.array_agg(item.team_id order by item.team_id), array[]::text[])
  into sorted_input_ids
  from pg_catalog.unnest(input_ids) as item(team_id);
  if input_ids is distinct from sorted_input_ids then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  for group_no in 1..group_count loop
    group_json := p_snapshot -> 'groups' -> (group_no - 1);
    bracket_order_json := p_snapshot -> 'bracketOrders' -> (group_no - 1);
    if pg_catalog.jsonb_typeof(group_json) <> 'array'
       or pg_catalog.jsonb_array_length(group_json) < 2
       or pg_catalog.jsonb_typeof(bracket_order_json) <> 'array'
       or pg_catalog.jsonb_array_length(bracket_order_json) <> pg_catalog.jsonb_array_length(group_json)
       or placement_scope > pg_catalog.jsonb_array_length(group_json)
       or pg_catalog.jsonb_array_length(group_json) > 256 then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;
    group_size := pg_catalog.jsonb_array_length(group_json);
    entrant_count := entrant_count + group_size;

    group_ids := array[]::text[];
    for member_json in
      select item.value from pg_catalog.jsonb_array_elements(group_json) as item(value)
    loop
      if pg_catalog.jsonb_typeof(member_json) <> 'string' then
        return pg_catalog.jsonb_build_object('ok', false);
      end if;
      member_id := member_json #>> '{}';
      if member_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or member_id <> member_id::uuid::text
         or member_id = any(group_ids)
         or member_id = any(seen_group_ids)
         or not member_id = any(input_ids) then
        return pg_catalog.jsonb_build_object('ok', false);
      end if;
      group_ids := pg_catalog.array_append(group_ids, member_id);
      seen_group_ids := pg_catalog.array_append(seen_group_ids, member_id);
    end loop;

    bracket_ids := array[]::text[];
    for ordered_member in
      select item.value
      from pg_catalog.jsonb_array_elements(bracket_order_json) as item(value)
    loop
      if pg_catalog.jsonb_typeof(ordered_member) <> 'string' then
        return pg_catalog.jsonb_build_object('ok', false);
      end if;
      member_id := ordered_member #>> '{}';
      if member_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or member_id <> member_id::uuid::text
         or member_id = any(bracket_ids)
         or not member_id = any(group_ids) then
        return pg_catalog.jsonb_build_object('ok', false);
      end if;
      bracket_ids := pg_catalog.array_append(bracket_ids, member_id);
    end loop;
    if pg_catalog.cardinality(bracket_ids) <> pg_catalog.cardinality(group_ids) then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;
  end loop;

  if pg_catalog.cardinality(input_ids) < group_count * 2
     or pg_catalog.cardinality(seen_group_ids) <> pg_catalog.cardinality(input_ids)
     or not private.stage_group_double_elim_tie_boundary_valid_v1(
       p_config, pg_catalog.cardinality(input_ids)
     ) then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  for match_json in
    select item.value from pg_catalog.jsonb_array_elements(p_matches) as item(value)
  loop
    if pg_catalog.jsonb_typeof(match_json) <> 'object' then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;

    match_object_key_count := (
      select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(match_json)
    );
    if match_object_key_count not in (4, 9, 10)
       or not (match_json ?& array['match_key', 'group_no', 'team_a_id', 'team_b_id'])
       or (match_object_key_count = 9 and not (match_json ?& array[
         'match_key', 'round_no', 'group_no', 'team_a_id', 'team_b_id',
         'court_no', 'scheduled_at', 'exact_time', 'conditional'
       ]))
       or (match_object_key_count = 10 and not (match_json ?& array[
         'match_key', 'round_no', 'group_no', 'team_a_id', 'team_b_id',
         'court_no', 'scheduled_at', 'exact_time', 'conditional', 'match_no'
       ]))
       or pg_catalog.jsonb_typeof(match_json -> 'match_key') <> 'string'
       or pg_catalog.length(match_json ->> 'match_key') not between 1 and 128
       or pg_catalog.jsonb_typeof(match_json -> 'group_no') <> 'number'
       or (match_json ->> 'group_no')::numeric <> pg_catalog.trunc((match_json ->> 'group_no')::numeric)
       or pg_catalog.jsonb_typeof(match_json -> 'team_a_id') not in ('string', 'null')
       or pg_catalog.jsonb_typeof(match_json -> 'team_b_id') not in ('string', 'null')
       or (match_object_key_count = 10
         and pg_catalog.jsonb_typeof(match_json -> 'match_no') not in ('number', 'null'))
       or (match_object_key_count = 10
         and case
           when pg_catalog.jsonb_typeof(match_json -> 'match_no') = 'number' then
             (match_json ->> 'match_no')::numeric <>
               pg_catalog.trunc((match_json ->> 'match_no')::numeric)
             or (match_json ->> 'match_no')::numeric not between 1 and 2147483647
           else false
         end)
       or (match_object_key_count = 10
         and (match_json -> 'match_no' = 'null'::jsonb) is distinct from (
           (match_json -> 'court_no' = 'null'::jsonb)
           and (match_json -> 'scheduled_at' = 'null'::jsonb)
         )) then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;

    if match_object_key_count = 10
       and match_json -> 'match_no' <> 'null'::jsonb then
      match_number_value := (match_json ->> 'match_no')::numeric;
      if match_number_value::integer = any(seen_match_numbers) then
        return pg_catalog.jsonb_build_object('ok', false);
      end if;
      seen_match_numbers := pg_catalog.array_append(
        seen_match_numbers, match_number_value::integer
      );
    end if;

    actual_key := match_json ->> 'match_key';
    if actual_key = any(actual_keys) then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;
    match_parts := pg_catalog.regexp_match(actual_key, '^gde:g([1-9][0-9]*):');
    if match_parts is null then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;
    match_group := match_parts[1]::integer;
    if match_group not between 1 and group_count
       or (match_json ->> 'group_no')::numeric <> match_group then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;
    group_json := p_snapshot -> 'groups' -> (match_group - 1);

    foreach participant_name in array array['team_a_id', 'team_b_id'] loop
      participant := match_json -> participant_name;
      if pg_catalog.jsonb_typeof(participant) = 'null' then
        continue;
      end if;
      if pg_catalog.jsonb_typeof(participant) <> 'string' then
        return pg_catalog.jsonb_build_object('ok', false);
      end if;
      member_id := participant #>> '{}';
      if member_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or member_id <> member_id::uuid::text
         or not (group_json @> pg_catalog.jsonb_build_array(member_id)) then
        return pg_catalog.jsonb_build_object('ok', false);
      end if;
    end loop;

    if actual_key !~ '^gde:g[1-9][0-9]*:wb:r1:m[1-9][0-9]*$'
       and ((match_json -> 'team_a_id') <> 'null'::jsonb
         or (match_json -> 'team_b_id') <> 'null'::jsonb) then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;

    actual_keys := pg_catalog.array_append(actual_keys, actual_key);
  end loop;

  for group_no in 1..group_count loop
    group_json := p_snapshot -> 'groups' -> (group_no - 1);
    bracket_order_json := p_snapshot -> 'bracketOrders' -> (group_no - 1);
    group_size := pg_catalog.jsonb_array_length(group_json);
    group_prefix := pg_catalog.format('gde:g%s:', group_no);
    size := 1;
    wb_rounds := 0;
    while size < group_size loop
      size := size * 2;
      wb_rounds := wb_rounds + 1;
    end loop;

    bracket_slots := 1;
    seed_order := array[1]::integer[];
    while bracket_slots < size loop
      next_seed_order := array[]::integer[];
      for i in 1..pg_catalog.array_length(seed_order, 1) loop
        next_seed_order := pg_catalog.array_append(next_seed_order, seed_order[i]);
        next_seed_order := pg_catalog.array_append(
          next_seed_order, bracket_slots * 2 + 1 - seed_order[i]
        );
      end loop;
      bracket_slots := bracket_slots * 2;
      seed_order := next_seed_order;
    end loop;

    -- The saved bracket order is the seed list. Apply the existing standard
    -- seedOrder placement before deriving bye reachability.
    for match_no in 1..(size / 2) loop
      key := pg_catalog.format('%swb:r1:m%s', group_prefix, match_no);
      seed_a := seed_order[match_no * 2 - 1];
      seed_b := seed_order[match_no * 2];
      expected_a := case when seed_a <= group_size
        then bracket_order_json -> (seed_a - 1) else 'null'::jsonb end;
      expected_b := case when seed_b <= group_size
        then bracket_order_json -> (seed_b - 1) else 'null'::jsonb end;
      available_a := seed_a <= group_size;
      available_b := seed_b <= group_size;
      if available_a or available_b then
        expected_keys := pg_catalog.array_append(expected_keys, key);
        select item.value into actual_match
        from pg_catalog.jsonb_array_elements(p_matches) as item(value)
        where item.value ->> 'match_key' = key;
        if not found then
          return pg_catalog.jsonb_build_object('ok', false);
        end if;

        actual_a := coalesce(actual_match -> 'team_a_id', 'null'::jsonb);
        actual_b := coalesce(actual_match -> 'team_b_id', 'null'::jsonb);
        if actual_a is distinct from expected_a
           or actual_b is distinct from expected_b then
          return pg_catalog.jsonb_build_object('ok', false);
        end if;
      elsif exists (
        select 1 from pg_catalog.jsonb_array_elements(p_matches) as item(value)
        where item.value ->> 'match_key' = key
      ) then
        -- The TS generator prunes a first-round node when both slots are byes.
        return pg_catalog.jsonb_build_object('ok', false);
      end if;

      produces_winner := pg_catalog.jsonb_set(
        produces_winner, array[key], pg_catalog.to_jsonb(available_a or available_b), true
      );
      produces_loser := pg_catalog.jsonb_set(
        produces_loser, array[key], pg_catalog.to_jsonb(available_a and available_b), true
      );
    end loop;

    -- Winners bracket. A winner always survives a bye; a loser exists only
    -- when both upstream sides can contain a team.
    for round_no in 2..wb_rounds loop
      for match_no in 1..(size / (2::numeric ^ round_no)::integer) loop
        key := pg_catalog.format('%swb:r%s:m%s', group_prefix, round_no, match_no);
        source_a := pg_catalog.format('%swb:r%s:m%s', group_prefix, round_no - 1, match_no * 2 - 1);
        source_b := pg_catalog.format('%swb:r%s:m%s', group_prefix, round_no - 1, match_no * 2);
        available_a := coalesce((produces_winner ->> source_a)::boolean, false);
        available_b := coalesce((produces_winner ->> source_b)::boolean, false);
        if available_a or available_b then
          expected_keys := pg_catalog.array_append(expected_keys, key);
          feed_a := case when available_a
            then pg_catalog.jsonb_build_object('from', source_a, 'kind', 'winner')
            else 'null'::jsonb end;
          feed_b := case when available_b
            then pg_catalog.jsonb_build_object('from', source_b, 'kind', 'winner')
            else 'null'::jsonb end;
          feeds := pg_catalog.jsonb_set(
            feeds, array[key], pg_catalog.jsonb_build_object('a', feed_a, 'b', feed_b), true
          );
        end if;
        produces_winner := pg_catalog.jsonb_set(
          produces_winner, array[key], pg_catalog.to_jsonb(available_a or available_b), true
        );
        produces_loser := pg_catalog.jsonb_set(
          produces_loser, array[key], pg_catalog.to_jsonb(available_a and available_b), true
        );
      end loop;
    end loop;

    -- Losers bracket: round one receives first-round winners' losers; even
    -- rounds cross-feed against the winners bracket; odd rounds merge.
    if wb_rounds >= 2 then
      for lb_round in 1..(2 * (wb_rounds - 1)) loop
        if lb_round = 1 then
          lb_count := size / 4;
        elsif lb_round % 2 = 0 then
          i := lb_round / 2;
          lb_count := (size / (2::numeric ^ (i + 1)))::integer;
        else
          i := (lb_round - 1) / 2;
          lb_count := (size / (2::numeric ^ (i + 2)))::integer;
        end if;

        for match_no in 1..lb_count loop
          key := pg_catalog.format('%slb:r%s:m%s', group_prefix, lb_round, match_no);
          if lb_round = 1 then
            source_a := pg_catalog.format('%swb:r1:m%s', group_prefix, match_no * 2 - 1);
            source_b := pg_catalog.format('%swb:r1:m%s', group_prefix, match_no * 2);
            kind_a := 'loser';
            kind_b := 'loser';
          elsif lb_round % 2 = 0 then
            i := lb_round / 2;
            source_a := pg_catalog.format('%slb:r%s:m%s', group_prefix, lb_round - 1, match_no);
            source_b := pg_catalog.format('%swb:r%s:m%s', group_prefix, i + 1, lb_count + 1 - match_no);
            kind_a := 'winner';
            kind_b := 'loser';
          else
            source_a := pg_catalog.format('%slb:r%s:m%s', group_prefix, lb_round - 1, match_no * 2 - 1);
            source_b := pg_catalog.format('%slb:r%s:m%s', group_prefix, lb_round - 1, match_no * 2);
            kind_a := 'winner';
            kind_b := 'winner';
          end if;

          if kind_a = 'winner' then
            available_a := coalesce((produces_winner ->> source_a)::boolean, false);
          else
            available_a := coalesce((produces_loser ->> source_a)::boolean, false);
          end if;
          if kind_b = 'winner' then
            available_b := coalesce((produces_winner ->> source_b)::boolean, false);
          else
            available_b := coalesce((produces_loser ->> source_b)::boolean, false);
          end if;

          produces_winner := pg_catalog.jsonb_set(
            produces_winner, array[key], pg_catalog.to_jsonb(available_a or available_b), true
          );
          produces_loser := pg_catalog.jsonb_set(
            produces_loser, array[key], pg_catalog.to_jsonb(available_a and available_b), true
          );
          if available_a or available_b then
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feed_a := case when available_a
              then pg_catalog.jsonb_build_object('from', source_a, 'kind', kind_a)
              else 'null'::jsonb end;
            feed_b := case when available_b
              then pg_catalog.jsonb_build_object('from', source_b, 'kind', kind_b)
              else 'null'::jsonb end;
            feeds := pg_catalog.jsonb_set(
              feeds, array[key], pg_catalog.jsonb_build_object('a', feed_a, 'b', feed_b), true
            );
          end if;
        end loop;
      end loop;
    end if;

    -- Band sources are only real eliminations (both sides reachable), ordered
    -- by descending losers round and lexically within the same round.
    if tie_mode = 'playoff' and placement_scope >= 3 and wb_rounds >= 2 then
      band_start := 3;
      for lb_round in reverse (2 * (wb_rounds - 1))..1 loop
        select coalesce(pg_catalog.array_agg(item.key order by item.key), array[]::text[])
        into band_sources
        from pg_catalog.jsonb_each(produces_loser) as item(key, value)
        where item.key ~ pg_catalog.format(
          '^gde:g%s:lb:r%s:m[1-9][0-9]*$', group_no, lb_round
        )
          and item.value = 'true'::jsonb;
        band_size := coalesce(pg_catalog.array_length(band_sources, 1), 0);
        if band_size = 0 then
          continue;
        end if;
        band_end := band_start + band_size - 1;
        band_prefix := pg_catalog.format('%spl:p%s-%s', group_prefix, band_start, band_end);

        if band_start <= placement_scope then
          if band_size = 2 then
            key := band_prefix;
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key], pg_catalog.jsonb_build_object(
              'a', pg_catalog.jsonb_build_object('kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 1),
              'b', pg_catalog.jsonb_build_object('kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 2)
            ), true);
          elsif band_size = 3 then
            key := band_prefix || ':s1';
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key], pg_catalog.jsonb_build_object(
              'a', pg_catalog.jsonb_build_object('kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 2),
              'b', pg_catalog.jsonb_build_object('kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 3)
            ), true);
            key := band_prefix || ':f';
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key], pg_catalog.jsonb_build_object(
              'a', pg_catalog.jsonb_build_object('kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 1),
              'b', pg_catalog.jsonb_build_object('from', band_prefix || ':s1', 'kind', 'winner')
            ), true);
          elsif band_size = 4 then
            key := band_prefix || ':s1';
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key], pg_catalog.jsonb_build_object(
              'a', pg_catalog.jsonb_build_object('kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 1),
              'b', pg_catalog.jsonb_build_object('kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 4)
            ), true);
            key := band_prefix || ':s2';
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key], pg_catalog.jsonb_build_object(
              'a', pg_catalog.jsonb_build_object('kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 2),
              'b', pg_catalog.jsonb_build_object('kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 3)
            ), true);
            key := band_prefix || ':f';
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key], pg_catalog.jsonb_build_object(
              'a', pg_catalog.jsonb_build_object('from', band_prefix || ':s1', 'kind', 'winner'),
              'b', pg_catalog.jsonb_build_object('from', band_prefix || ':s2', 'kind', 'winner')
            ), true);
            key := band_prefix || ':t';
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key], pg_catalog.jsonb_build_object(
              'a', pg_catalog.jsonb_build_object('from', band_prefix || ':s1', 'kind', 'loser'),
              'b', pg_catalog.jsonb_build_object('from', band_prefix || ':s2', 'kind', 'loser')
            ), true);
          end if;
        end if;
        band_start := band_end + 1;
      end loop;
    end if;
  end loop;

  if pg_catalog.cardinality(expected_keys) > 1024 then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;
  select coalesce(pg_catalog.array_agg(item.value order by item.value), array[]::text[])
  into sorted_actual_keys
  from pg_catalog.unnest(actual_keys) as item(value);
  select coalesce(pg_catalog.array_agg(item.value order by item.value), array[]::text[])
  into sorted_expected_keys
  from pg_catalog.unnest(expected_keys) as item(value);
  if sorted_actual_keys is distinct from sorted_expected_keys then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  return pg_catalog.jsonb_build_object('ok', true, 'feeds', feeds);
exception
  when others then
    return pg_catalog.jsonb_build_object('ok', false);
end;
$$;
