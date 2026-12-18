-- #614: Resolve first-stage elimination byes when persisting a schedule.
create or replace function private.persist_division_schedules_v2_core(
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
  first_round_key_pattern constant text := '^(se|de:wb|gde:g[1-9][0-9]*:wb):r1:m[1-9][0-9]*$';
  old_bye_slots jsonb;
  bye_slots_cleared integer;
  bye_plan jsonb;
  planned_match record;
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
  pending_swiss_state text;
  pending_swiss_entrant_count integer;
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
  active_overlap jsonb;
  next_revision bigint;
  affected integer;
  target_division_ids uuid[] := array[]::uuid[];
  expected_rows integer;
  locked_match_id uuid;
  locked_keys text[];
  w_stage_format text;
  w_stage_order integer;
  draw_slot_keys text[];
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

  -- Read the old first-round byes from the locked rows, even when the
  -- current roster no longer matches the old draw or entries.
  with bye_teams as (
    select stage.id as stage_id,
      pg_catalog.array_agg(coalesce(opener.team_a_id, opener.team_b_id)) as team_ids
    from public.stages as stage
    join public.matches as opener on opener.stage_id = stage.id
    where stage.tournament_id = p_tournament_id
      and stage.division_id = any(target_division_ids)
      and stage.stage_order = 1
      and stage.format in ('single_elim', 'double_elim', 'group_double_elim')
      and opener.match_key ~ first_round_key_pattern
      and (opener.team_a_id is null) <> (opener.team_b_id is null)
      and opener.court_no is null and opener.scheduled_at is null
    group by stage.id
  )
  select coalesce(pg_catalog.jsonb_object_agg(match.id, pg_catalog.jsonb_build_object(
    'a', case when match.team_a_id = any(bye.team_ids) then match.team_a_id end,
    'b', case when match.team_b_id = any(bye.team_ids) then match.team_b_id end
  )), '{}'::jsonb)
  into old_bye_slots
  from public.matches as match
  join bye_teams as bye on bye.stage_id = match.stage_id
  where match.match_key !~ first_round_key_pattern
    and match.score_a is null and match.score_b is null and match.end_scores is null
    and match.status = 'pending'::public.match_status and match.actual_started_at is null
    and (match.team_a_id = any(bye.team_ids) or match.team_b_id = any(bye.team_ids));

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
      or ((wanted.value ->> 'team_a_id')::uuid is distinct from match.team_a_id
          and ((wanted.value ->> 'team_a_id') is not null
            or old_bye_slots #>> array[match.id::text, 'a'] is null))
      or ((wanted.value ->> 'team_b_id')::uuid is distinct from match.team_b_id
          and ((wanted.value ->> 'team_b_id') is not null
            or old_bye_slots #>> array[match.id::text, 'b'] is null))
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

      -- W8: classify under the tournament lock before reading payload entrants.
      pending_swiss_state := 'not_pending';
      if stage_format = 'swiss' then
        select validation.state, validation.entrant_count
        into pending_swiss_state, pending_swiss_entrant_count
        from private.validate_pending_swiss_schedule_v1(
          p_tournament_id, v_division_id, v_stage_id, stage_json
        ) as validation;
        if pending_swiss_state = 'invalid' then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
      end if;

      if stage_format = 'swiss' and pending_swiss_state = 'not_pending' then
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
      select case when pending_swiss_state = 'valid' then pending_swiss_entrant_count
                  else (earlier.config ->> 'advanceCount')::integer end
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

  active_overlap := private.manual_schedule_payload_overlap_v1(p_tournament_id, p_payload, seen_stage_ids);
  if active_overlap is not null then
    return active_overlap;
  end if;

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
    select stage.division_id, stage.name, stage.format::text, stage.stage_order
    into v_division_id, stage_name, w_stage_format, w_stage_order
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

    draw_slot_keys := array[]::text[];
    if w_stage_order = 1 and draw_decision is not null and draw_decision ? 'snapshot' then
      select coalesce(pg_catalog.array_agg(item.value ->> 'match_key'), array[]::text[])
      into draw_slot_keys
      from pg_catalog.jsonb_array_elements(stage_json -> 'matches') as item(value)
      where (draw_decision -> 'snapshot' ->> 'kind' = 'bracket'
             and item.value ->> 'match_key' ~ '^(se|de:wb):r1:m[1-9][0-9]*$')
         or (draw_decision -> 'snapshot' ->> 'kind' = 'swiss'
             and item.value ->> 'match_key' ~ '^swiss:r1:m[1-9][0-9]*$')
         or (w_stage_format = 'group_double_elim'
             and item.value ->> 'match_key' ~ '^gde:g[1-9][0-9]*:wb:r1:m[1-9][0-9]*$');
    end if;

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
          when matches.match_key = any(draw_slot_keys)
            and matches.score_a is null and matches.score_b is null
            and matches.end_scores is null
            and matches.status not in ('playing'::public.match_status, 'done'::public.match_status)
            and matches.actual_started_at is null
          then excluded.team_a_id
          when excluded.team_a_id is null then matches.team_a_id
          else excluded.team_a_id
        end,
        team_b_id = case
          when matches.match_key = any(draw_slot_keys)
            and matches.score_a is null and matches.score_b is null
            and matches.end_scores is null
            and matches.status not in ('playing'::public.match_status, 'done'::public.match_status)
            and matches.actual_started_at is null
          then excluded.team_b_id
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

    if w_stage_order = 1 and w_stage_format in ('single_elim', 'double_elim', 'group_double_elim') then
      -- The graph validator expects the drawn slots before advancement.
      -- Release only old bye winners whose submitted side is still empty.
      with cleared as (
        select match.id,
          (old_bye_slots #>> array[match.id::text, 'a'])::uuid = match.team_a_id
            and (wanted.value ->> 'team_a_id') is null as clear_a,
          (old_bye_slots #>> array[match.id::text, 'b'])::uuid = match.team_b_id
            and (wanted.value ->> 'team_b_id') is null as clear_b
        from public.matches as match
        join pg_catalog.jsonb_array_elements(stage_json -> 'matches') as wanted(value)
          on wanted.value ->> 'match_key' = match.match_key
        where match.stage_id = v_stage_id and match.tournament_id = p_tournament_id
          and old_bye_slots ? match.id::text
      )
      update public.matches as match
      set team_a_id = case when cleared.clear_a then null else match.team_a_id end,
          team_b_id = case when cleared.clear_b then null else match.team_b_id end
      from cleared
      where match.id = cleared.id and (cleared.clear_a or cleared.clear_b);
      get diagnostics bye_slots_cleared = row_count;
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

    if w_stage_order = 1 and w_stage_format in ('single_elim', 'double_elim', 'group_double_elim') then
      bye_plan := private.atomic_score_stage_plan_v1(v_stage_id, null, null, null, null, null, '{}'::jsonb, true);
      if bye_plan -> 'ok' is distinct from 'true'::jsonb then
        if bye_slots_cleared > 0 then
          raise exception using errcode = '22023', message = 'invalid_payload';
        end if;
        continue;
      end if;

      for planned_match in
        select planned.*, (match.score_a is null and match.score_b is null and match.end_scores is null
          and match.status = 'pending'::public.match_status and match.actual_started_at is null) as unplayed
        from pg_catalog.jsonb_to_recordset(bye_plan -> 'rows') as planned(
          match_id uuid, match_key text, old_a uuid, old_b uuid, new_a uuid, new_b uuid
        )
        join public.matches as match on match.id = planned.match_id
        where planned.match_key !~ first_round_key_pattern
      loop
        if not planned_match.unplayed then
          if (planned_match.old_a is not null and planned_match.old_a is distinct from planned_match.new_a)
             or (planned_match.old_b is not null and planned_match.old_b is distinct from planned_match.new_b) then
            raise exception using errcode = '22023', message = 'invalid_payload';
          end if;
        elsif (planned_match.old_a is null and planned_match.new_a is not null)
           or (planned_match.old_b is null and planned_match.new_b is not null) then
          update public.matches as match
          set team_a_id = coalesce(planned_match.old_a, planned_match.new_a),
              team_b_id = coalesce(planned_match.old_b, planned_match.new_b)
          where match.id = planned_match.match_id and match.stage_id = v_stage_id
            and match.tournament_id = p_tournament_id and match.division_id = v_division_id
            and match.team_a_id is not distinct from planned_match.old_a
            and match.team_b_id is not distinct from planned_match.old_b
            and match.score_a is null and match.score_b is null and match.end_scores is null
            and match.status = 'pending'::public.match_status and match.actual_started_at is null;
          get diagnostics affected = row_count;
          if affected <> 1 then
            raise exception using errcode = '40001', message = 'persist_division_schedules_v2 bye fill CAS failed';
          end if;
        end if;
      end loop;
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

alter function private.persist_division_schedules_v2_core(uuid, bigint, jsonb, boolean) owner to postgres;

notify pgrst, 'reload schema';
