-- Reject group double-elimination stages that have become the actual last stage.
-- Function bodies are based on the latest definitions from the 20260927110000
-- and 20260927120000 migrations; only the actual stage-order guards are added.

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
  seen_entry_ids uuid[];
  match_key text;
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
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(match_json)) <> 9
          or not (match_json ?& array[
            'match_key', 'round_no', 'group_no', 'team_a_id', 'team_b_id',
            'court_no', 'scheduled_at', 'exact_time', 'conditional'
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
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;

        match_key := match_json ->> 'match_key';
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

  for existing_match in
    select match.stage_id, match.match_key, match.team_a_id, match.team_b_id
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
  end loop;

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
      team_a_id, team_b_id, court_no, scheduled_at, exact_time, conditional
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
      (item.value ->> 'conditional')::boolean
    from pg_catalog.jsonb_array_elements(stage_json -> 'matches') as item(value)
    on conflict on constraint matches_stage_id_match_key_key do update
    set round_no = excluded.round_no,
        group_no = excluded.group_no,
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

create or replace function private.atomic_score_graph_v1(p_stage_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  stage_row public.stages%rowtype;
  actual_keys text[];
  expected_keys text[] := array[]::text[];
  feeds jsonb := '{}'::jsonb;
  produces_winner jsonb := '{}'::jsonb;
  produces_loser jsonb := '{}'::jsonb;
  frontier_depths jsonb := '{}'::jsonb;
  frontier_keys text[] := array[]::text[];
  key text;
  source_a text;
  source_b text;
  kind_a text;
  kind_b text;
  max_round integer := 0;
  round_no integer;
  match_no integer;
  count_in_round integer;
  size integer;
  i integer;
  available_a boolean;
  available_b boolean;
  grand_final text;
  placement_scope integer;
  placement_rule text;
  tie_mode text;
  required_sources integer;
  classification_count integer;
  stage_entrant_count bigint;
  band_sources text[];
  band_source_count integer;
  band_round integer;
  band_start integer := 3;
  band_prefix text;
  first_row record;
  current_snapshot jsonb;
  current_entries jsonb;
  current_matches jsonb;
  previous_stage_config jsonb;
  first_stage_order integer;
  expected_entry_count integer;
  has_current_snapshot boolean;
begin
  select * into stage_row from public.stages where id = p_stage_id;
  if not found then return pg_catalog.jsonb_build_object('ok', false); end if;

  select pg_catalog.array_agg(match_key order by match_key), pg_catalog.count(*)
  into actual_keys, count_in_round
  from public.matches where stage_id = p_stage_id;
  actual_keys := coalesce(actual_keys, array[]::text[]);
  if count_in_round > 1024 then return pg_catalog.jsonb_build_object('ok', false); end if;

  if stage_row.format in ('round_robin', 'swiss') then
    return pg_catalog.jsonb_build_object('ok', true, 'feeds', feeds);
  end if;
  if stage_row.format = 'group_double_elim' then
    if not exists (
      select 1
      from public.stages as later_stage
      where later_stage.tournament_id = stage_row.tournament_id
        and later_stage.division_id = stage_row.division_id
        and later_stage.stage_order > stage_row.stage_order
    ) then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;

    select draw.snapshot into current_snapshot
    from public.stage_draws as draw
    where draw.stage_id = p_stage_id and draw.is_current;
    has_current_snapshot := found;

    select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'team_id', entry.team_id,
      'group_no', entry.group_no,
      'seed_in_stage', entry.seed_in_stage
    )), '[]'::jsonb)
    into current_entries
    from public.stage_entries as entry
    where entry.stage_id = p_stage_id;

    if has_current_snapshot then
      if not private.stage_draw_snapshot_valid_v1(
        stage_row.tournament_id, p_stage_id, current_snapshot, current_entries
      ) then
        return pg_catalog.jsonb_build_object('ok', false);
      end if;
    else
      select pg_catalog.min(stage.stage_order)::integer
      into first_stage_order
      from public.stages as stage
      where stage.tournament_id = stage_row.tournament_id
        and stage.division_id = stage_row.division_id;
      if stage_row.stage_order = first_stage_order then
        return pg_catalog.jsonb_build_object('ok', false);
      end if;

      select previous_stage.config
      into previous_stage_config
      from public.stages as previous_stage
      where previous_stage.tournament_id = stage_row.tournament_id
        and previous_stage.division_id = stage_row.division_id
        and previous_stage.stage_order = stage_row.stage_order - 1;
      if not found
         or pg_catalog.jsonb_typeof(previous_stage_config) <> 'object'
         or not private.stage_plan_json_integer_v1(
           previous_stage_config -> 'advanceCount', 2, 200
         ) then
        return pg_catalog.jsonb_build_object('ok', false);
      end if;

      expected_entry_count := (previous_stage_config ->> 'advanceCount')::integer;
      current_snapshot := private.group_double_elim_entries_snapshot_v1(
        stage_row.config, current_entries, expected_entry_count
      );
      if current_snapshot is null then
        return pg_catalog.jsonb_build_object('ok', false);
      end if;
    end if;

    -- Score propagation fills downstream teams; the graph derives them from feeds.
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'match_key', match.match_key,
      'group_no', match.group_no,
      'team_a_id', case when match.match_key ~ '^gde:g[1-9][0-9]*:wb:r1:m[1-9][0-9]*$' then match.team_a_id else null end,
      'team_b_id', case when match.match_key ~ '^gde:g[1-9][0-9]*:wb:r1:m[1-9][0-9]*$' then match.team_b_id else null end
    )), '[]'::jsonb)
    into current_matches
    from public.matches as match
    where match.stage_id = p_stage_id;
    return private.group_double_elim_graph_v1(
      stage_row.config, current_snapshot, current_matches
    );
  end if;
  if stage_row.format not in ('single_elim', 'double_elim') or count_in_round = 0 then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  -- Parse only the stable namespaces emitted by the TypeScript generator.
  -- Placement keys are a closed allowlist, not a general pl:* pattern.
  foreach key in array actual_keys loop
    if pg_catalog.length(key) not between 1 and 128 then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;
    if key = any(array[
      'pl:p3-4', 'pl:p5-8:s1', 'pl:p5-8:s2', 'pl:p5-6', 'pl:p7-8'
    ]::text[]) then
      round_no := 1;
      match_no := 1;
    elsif stage_row.format = 'double_elim'
       and key ~ '^pl:de:p[3-9][0-9]*-[4-9][0-9]*(:s[12]|:f|:t)?$' then
      round_no := 1;
      match_no := 1;
    elsif stage_row.format = 'single_elim' then
      if key !~ '^se:r[1-9][0-9]*:m[1-9][0-9]*$' then
        return pg_catalog.jsonb_build_object('ok', false);
      end if;
      round_no := (pg_catalog.regexp_match(key, '^se:r([1-9][0-9]*):m([1-9][0-9]*)$'))[1]::integer;
      match_no := (pg_catalog.regexp_match(key, '^se:r([1-9][0-9]*):m([1-9][0-9]*)$'))[2]::integer;
    else
      if key ~ '^de:wb:r[1-9][0-9]*:m[1-9][0-9]*$' then
        round_no := (pg_catalog.regexp_match(key, '^de:wb:r([1-9][0-9]*):m([1-9][0-9]*)$'))[1]::integer;
        match_no := (pg_catalog.regexp_match(key, '^de:wb:r([1-9][0-9]*):m([1-9][0-9]*)$'))[2]::integer;
      elsif key ~ '^de:lb:r[1-9][0-9]*:m[1-9][0-9]*$' then
        round_no := (pg_catalog.regexp_match(key, '^de:lb:r([1-9][0-9]*):m([1-9][0-9]*)$'))[1]::integer;
        match_no := (pg_catalog.regexp_match(key, '^de:lb:r([1-9][0-9]*):m([1-9][0-9]*)$'))[2]::integer;
      elsif key ~ '^de:gf:[12]$' then
        round_no := (pg_catalog.regexp_match(key, '^de:gf:([12])$'))[1]::integer;
        match_no := 1;
      else
        return pg_catalog.jsonb_build_object('ok', false);
      end if;
    end if;
    if round_no > 512 or match_no > 512 then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;
  end loop;

  if stage_row.format = 'single_elim' then
    select pg_catalog.max((pg_catalog.regexp_match(match_key, '^se:r([1-9][0-9]*):'))[1]::integer)
    into max_round from public.matches
    where stage_id = p_stage_id and match_key ~ '^se:r';
  else
    select pg_catalog.max((pg_catalog.regexp_match(match_key, '^de:wb:r([1-9][0-9]*):'))[1]::integer)
    into max_round from public.matches
    where stage_id = p_stage_id and match_key ~ '^de:wb:r';
  end if;
  if max_round is null or max_round not between 1 and 8 then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;
  size := (2::numeric ^ max_round)::integer;
  if size not between 2 and 256 then return pg_catalog.jsonb_build_object('ok', false); end if;

  -- Winners bracket / single-elimination bracket, including the same bye
  -- availability inference used by pruneUnplayable in the engine.
  for round_no in 1..max_round loop
    count_in_round := size / (2::numeric ^ round_no)::integer;
    for match_no in 1..count_in_round loop
      key := case when stage_row.format = 'single_elim'
        then pg_catalog.format('se:r%s:m%s', round_no, match_no)
        else pg_catalog.format('de:wb:r%s:m%s', round_no, match_no) end;
      expected_keys := pg_catalog.array_append(expected_keys, key);
      if round_no = 1 then
        select team_a_id, team_b_id, court_no, scheduled_at into first_row
        from public.matches where stage_id = p_stage_id and match_key = key;
        if not found then return pg_catalog.jsonb_build_object('ok', false); end if;
        available_a := first_row.team_a_id is not null
          or first_row.court_no is not null or first_row.scheduled_at is not null;
        available_b := first_row.team_b_id is not null
          or first_row.court_no is not null or first_row.scheduled_at is not null;
      else
        source_a := case when stage_row.format = 'single_elim'
          then pg_catalog.format('se:r%s:m%s', round_no - 1, match_no * 2 - 1)
          else pg_catalog.format('de:wb:r%s:m%s', round_no - 1, match_no * 2 - 1) end;
        source_b := case when stage_row.format = 'single_elim'
          then pg_catalog.format('se:r%s:m%s', round_no - 1, match_no * 2)
          else pg_catalog.format('de:wb:r%s:m%s', round_no - 1, match_no * 2) end;
        available_a := coalesce((produces_winner ->> source_a)::boolean, false);
        available_b := coalesce((produces_winner ->> source_b)::boolean, false);
        feeds := pg_catalog.jsonb_set(feeds, array[key],
          pg_catalog.jsonb_build_object(
            'a', case when available_a then pg_catalog.jsonb_build_object('from', source_a, 'kind', 'winner') else 'null'::jsonb end,
            'b', case when available_b then pg_catalog.jsonb_build_object('from', source_b, 'kind', 'winner') else 'null'::jsonb end));
      end if;
      produces_winner := pg_catalog.jsonb_set(
        produces_winner, array[key], pg_catalog.to_jsonb(available_a or available_b));
      produces_loser := pg_catalog.jsonb_set(
        produces_loser, array[key], pg_catalog.to_jsonb(available_a and available_b));

      -- Single-elimination frontier excludes the final and every walkover.
      if stage_row.format = 'single_elim'
         and round_no < max_round and available_a and available_b then
        frontier_depths := pg_catalog.jsonb_set(
          frontier_depths, array[key], pg_catalog.to_jsonb(round_no));
      end if;
    end loop;
  end loop;

  if stage_row.format = 'double_elim' then
    -- Losers bracket.  Only rows with two reachable sides produce a loser and
    -- therefore belong to the placement frontier.
    if max_round >= 2 then
      for round_no in 1..(2 * (max_round - 1)) loop
        if round_no = 1 then
          count_in_round := size / 4;
        elsif round_no % 2 = 0 then
          i := round_no / 2;
          count_in_round := size / (2::numeric ^ (i + 1))::integer;
        else
          i := (round_no - 1) / 2;
          count_in_round := size / (2::numeric ^ (i + 2))::integer;
        end if;
        for match_no in 1..count_in_round loop
          key := pg_catalog.format('de:lb:r%s:m%s', round_no, match_no);
          if round_no = 1 then
            source_a := pg_catalog.format('de:wb:r1:m%s', match_no * 2 - 1); kind_a := 'loser';
            source_b := pg_catalog.format('de:wb:r1:m%s', match_no * 2); kind_b := 'loser';
          elsif round_no % 2 = 0 then
            i := round_no / 2;
            source_a := pg_catalog.format('de:lb:r%s:m%s', round_no - 1, match_no); kind_a := 'winner';
            source_b := pg_catalog.format('de:wb:r%s:m%s', i + 1, count_in_round + 1 - match_no); kind_b := 'loser';
          else
            source_a := pg_catalog.format('de:lb:r%s:m%s', round_no - 1, match_no * 2 - 1); kind_a := 'winner';
            source_b := pg_catalog.format('de:lb:r%s:m%s', round_no - 1, match_no * 2); kind_b := 'winner';
          end if;
          available_a := coalesce(((case when kind_a = 'winner' then produces_winner else produces_loser end) ->> source_a)::boolean, false);
          available_b := coalesce(((case when kind_b = 'winner' then produces_winner else produces_loser end) ->> source_b)::boolean, false);
          produces_winner := pg_catalog.jsonb_set(
            produces_winner, array[key], pg_catalog.to_jsonb(available_a or available_b));
          produces_loser := pg_catalog.jsonb_set(
            produces_loser, array[key], pg_catalog.to_jsonb(available_a and available_b));
          if available_a or available_b then
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key],
              pg_catalog.jsonb_build_object(
                'a', case when available_a then pg_catalog.jsonb_build_object('from', source_a, 'kind', kind_a) else 'null'::jsonb end,
                'b', case when available_b then pg_catalog.jsonb_build_object('from', source_b, 'kind', kind_b) else 'null'::jsonb end));
          end if;
          if available_a and available_b then
            -- applyGlobalRounds gives every surviving losers round r depth r+1.
            frontier_depths := pg_catalog.jsonb_set(
              frontier_depths, array[key], pg_catalog.to_jsonb(round_no + 1));
          end if;
        end loop;
      end loop;
    end if;

    grand_final := stage_row.config ->> 'grandFinal';
    if grand_final is null then grand_final := 'none'; end if;
    if grand_final not in ('none', 'single', 'reset') then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;
    if grand_final <> 'none' and max_round >= 2 then
      key := 'de:gf:1';
      source_a := pg_catalog.format('de:wb:r%s:m1', max_round);
      source_b := pg_catalog.format('de:lb:r%s:m1', 2 * (max_round - 1));
      available_a := coalesce((produces_winner ->> source_a)::boolean, false);
      available_b := coalesce((produces_winner ->> source_b)::boolean, false);
      if not (available_a or available_b) then
        return pg_catalog.jsonb_build_object('ok', false);
      end if;
      expected_keys := pg_catalog.array_append(expected_keys, key);
      feeds := pg_catalog.jsonb_set(feeds, array[key], pg_catalog.jsonb_build_object(
        'a', case when available_a then pg_catalog.jsonb_build_object('from', source_a, 'kind', 'winner') else 'null'::jsonb end,
        'b', case when available_b then pg_catalog.jsonb_build_object('from', source_b, 'kind', 'winner') else 'null'::jsonb end));
      produces_winner := pg_catalog.jsonb_set(produces_winner, array[key], 'true'::jsonb);
      produces_loser := pg_catalog.jsonb_set(
        produces_loser, array[key], pg_catalog.to_jsonb(available_a and available_b));
      if grand_final = 'reset' then
        expected_keys := pg_catalog.array_append(expected_keys, 'de:gf:2');
        feeds := pg_catalog.jsonb_set(feeds, array['de:gf:2'], pg_catalog.jsonb_build_object(
          'a', pg_catalog.jsonb_build_object('from', key, 'kind', 'winner'),
          'b', pg_catalog.jsonb_build_object('from', key, 'kind', 'loser')));
      end if;
    end if;
  end if;

  if stage_row.config is null or pg_catalog.jsonb_typeof(stage_row.config) <> 'object' then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;
  if stage_row.config ? 'placementScope' then
    placement_scope := private.atomic_score_int_v1(stage_row.config -> 'placementScope');
  else
    placement_scope := 2;
  end if;
  placement_rule := stage_row.config ->> 'placementRule';
  tie_mode := coalesce(stage_row.config ->> 'tieMode', 'playoff');

  if placement_scope is null
     or tie_mode not in ('playoff', 'tie')
     or (stage_row.config ? 'tieMode'
       and pg_catalog.jsonb_typeof(stage_row.config -> 'tieMode') <> 'string')
     or (stage_row.config ? 'placementRule'
       and placement_rule is distinct from 'band')
     or (stage_row.format <> 'double_elim'
       and stage_row.config ? 'placementRule')
     or (stage_row.format = 'double_elim'
       and tie_mode = 'tie'
       and placement_rule is distinct from 'band')
     or (stage_row.format = 'single_elim' and placement_scope not between 1 and 8)
     or (stage_row.format = 'double_elim' and placement_rule = 'band'
       and placement_scope not between 1 and 8)
     or (stage_row.format = 'double_elim' and placement_rule = 'band'
       and not (stage_row.config ? 'placementScope'))
     or (stage_row.format = 'double_elim' and placement_rule is null
       and placement_scope not in (2, 4, 8)) then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  if stage_row.format = 'double_elim' and placement_rule = 'band' then
    select pg_catalog.count(*)
    into stage_entrant_count
    from public.stage_entries as entry
    where entry.stage_id = p_stage_id;
    if stage_entrant_count < 2 or placement_scope > stage_entrant_count then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;

    if tie_mode = 'playoff' and placement_scope >= 3 and max_round >= 2 then
      -- Bands run from the losers' final toward round one. frontier_depths was
      -- built from the same reachable-side simulation used for the old graph;
      -- grouping by local round excludes every walkover loser.
      for band_round in reverse (2 * (max_round - 1))..1 loop
        select coalesce(
          pg_catalog.array_agg(item.key order by item.key), array[]::text[]
        )
        into band_sources
        from pg_catalog.jsonb_each(frontier_depths) as item(key, value)
        where item.key ~ pg_catalog.format(
          '^de:lb:r%s:m[1-9][0-9]*$', band_round
        );
        band_source_count := coalesce(pg_catalog.array_length(band_sources, 1), 0);
        if band_source_count = 0 then
          continue;
        end if;

        band_prefix := pg_catalog.format(
          'pl:de:p%s-%s', band_start, band_start + band_source_count - 1
        );
        if band_start <= placement_scope then
          if band_source_count > 4 then
            return pg_catalog.jsonb_build_object('ok', false);
          elsif band_source_count = 2 then
            key := band_prefix;
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key],
              pg_catalog.jsonb_build_object(
                'a', pg_catalog.jsonb_build_object(
                  'kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 1),
                'b', pg_catalog.jsonb_build_object(
                  'kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 2)));
            produces_winner := pg_catalog.jsonb_set(produces_winner, array[key], 'true'::jsonb);
            produces_loser := pg_catalog.jsonb_set(produces_loser, array[key], 'true'::jsonb);
          elsif band_source_count = 3 then
            key := band_prefix || ':s1';
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key],
              pg_catalog.jsonb_build_object(
                'a', pg_catalog.jsonb_build_object(
                  'kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 2),
                'b', pg_catalog.jsonb_build_object(
                  'kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 3)));
            produces_winner := pg_catalog.jsonb_set(produces_winner, array[key], 'true'::jsonb);
            produces_loser := pg_catalog.jsonb_set(produces_loser, array[key], 'true'::jsonb);

            key := band_prefix || ':f';
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key],
              pg_catalog.jsonb_build_object(
                'a', pg_catalog.jsonb_build_object(
                  'kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 1),
                'b', pg_catalog.jsonb_build_object(
                  'from', band_prefix || ':s1', 'kind', 'winner')));
            produces_winner := pg_catalog.jsonb_set(produces_winner, array[key], 'true'::jsonb);
            produces_loser := pg_catalog.jsonb_set(produces_loser, array[key], 'true'::jsonb);
          elsif band_source_count = 4 then
            key := band_prefix || ':s1';
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key],
              pg_catalog.jsonb_build_object(
                'a', pg_catalog.jsonb_build_object(
                  'kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 1),
                'b', pg_catalog.jsonb_build_object(
                  'kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 4)));
            produces_winner := pg_catalog.jsonb_set(produces_winner, array[key], 'true'::jsonb);
            produces_loser := pg_catalog.jsonb_set(produces_loser, array[key], 'true'::jsonb);

            key := band_prefix || ':s2';
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key],
              pg_catalog.jsonb_build_object(
                'a', pg_catalog.jsonb_build_object(
                  'kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 2),
                'b', pg_catalog.jsonb_build_object(
                  'kind', 'band', 'sources', pg_catalog.to_jsonb(band_sources), 'seedRank', 3)));
            produces_winner := pg_catalog.jsonb_set(produces_winner, array[key], 'true'::jsonb);
            produces_loser := pg_catalog.jsonb_set(produces_loser, array[key], 'true'::jsonb);

            key := band_prefix || ':f';
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key],
              pg_catalog.jsonb_build_object(
                'a', pg_catalog.jsonb_build_object('from', band_prefix || ':s1', 'kind', 'winner'),
                'b', pg_catalog.jsonb_build_object('from', band_prefix || ':s2', 'kind', 'winner')));
            produces_winner := pg_catalog.jsonb_set(produces_winner, array[key], 'true'::jsonb);
            produces_loser := pg_catalog.jsonb_set(produces_loser, array[key], 'true'::jsonb);

            key := band_prefix || ':t';
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key],
              pg_catalog.jsonb_build_object(
                'a', pg_catalog.jsonb_build_object('from', band_prefix || ':s1', 'kind', 'loser'),
                'b', pg_catalog.jsonb_build_object('from', band_prefix || ':s2', 'kind', 'loser')));
            produces_winner := pg_catalog.jsonb_set(produces_winner, array[key], 'true'::jsonb);
            produces_loser := pg_catalog.jsonb_set(produces_loser, array[key], 'true'::jsonb);
          end if;
        end if;
        band_start := band_start + band_source_count;
      end loop;
    end if;
  elsif stage_row.format = 'double_elim'
     and placement_rule is null and tie_mode = 'playoff'
     and placement_scope > 2 then
    select coalesce(pg_catalog.array_agg(item.key order by
      (item.value #>> '{}')::integer desc, item.key), array[]::text[])
    into frontier_keys
    from pg_catalog.jsonb_each(frontier_depths) as item(key, value);

    required_sources := case when placement_scope = 8 then 6 else 2 end;
    if coalesce(pg_catalog.array_length(frontier_keys, 1), 0) < required_sources then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;

    expected_keys := pg_catalog.array_append(expected_keys, 'pl:p3-4');
    feeds := pg_catalog.jsonb_set(feeds, array['pl:p3-4'], pg_catalog.jsonb_build_object(
      'a', pg_catalog.jsonb_build_object('from', frontier_keys[1], 'kind', 'loser'),
      'b', pg_catalog.jsonb_build_object('from', frontier_keys[2], 'kind', 'loser')));
    produces_winner := pg_catalog.jsonb_set(produces_winner, array['pl:p3-4'], 'true'::jsonb);
    produces_loser := pg_catalog.jsonb_set(produces_loser, array['pl:p3-4'], 'true'::jsonb);

    if placement_scope = 8 then
      expected_keys := expected_keys || array[
        'pl:p5-8:s1', 'pl:p5-8:s2', 'pl:p5-6', 'pl:p7-8'
      ]::text[];
      feeds := pg_catalog.jsonb_set(feeds, array['pl:p5-8:s1'], pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object('from', frontier_keys[3], 'kind', 'loser'),
        'b', pg_catalog.jsonb_build_object('from', frontier_keys[6], 'kind', 'loser')));
      feeds := pg_catalog.jsonb_set(feeds, array['pl:p5-8:s2'], pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object('from', frontier_keys[4], 'kind', 'loser'),
        'b', pg_catalog.jsonb_build_object('from', frontier_keys[5], 'kind', 'loser')));
      feeds := pg_catalog.jsonb_set(feeds, array['pl:p5-6'], pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s1', 'kind', 'winner'),
        'b', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s2', 'kind', 'winner')));
      feeds := pg_catalog.jsonb_set(feeds, array['pl:p7-8'], pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s1', 'kind', 'loser'),
        'b', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s2', 'kind', 'loser')));
    end if;
  elsif stage_row.format = 'single_elim' and tie_mode = 'playoff'
     and placement_scope > 2 then
    select coalesce(pg_catalog.array_agg(item.key order by
      (item.value #>> '{}')::integer desc, item.key), array[]::text[])
    into frontier_keys
    from pg_catalog.jsonb_each(frontier_depths) as item(key, value);

    if placement_scope > coalesce(pg_catalog.array_length(frontier_keys, 1), 0) + 2 then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;

    if coalesce(pg_catalog.array_length(frontier_keys, 1), 0) >= 2 then
      expected_keys := pg_catalog.array_append(expected_keys, 'pl:p3-4');
      feeds := pg_catalog.jsonb_set(feeds, array['pl:p3-4'], pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object('from', frontier_keys[1], 'kind', 'loser'),
        'b', pg_catalog.jsonb_build_object('from', frontier_keys[2], 'kind', 'loser')));
      produces_winner := pg_catalog.jsonb_set(produces_winner, array['pl:p3-4'], 'true'::jsonb);
      produces_loser := pg_catalog.jsonb_set(produces_loser, array['pl:p3-4'], 'true'::jsonb);

      if placement_scope >= 5 then
        classification_count := coalesce(pg_catalog.array_length(frontier_keys, 1), 0) - 2;
        if classification_count < 0 then classification_count := 0; end if;
        if classification_count > 4 then classification_count := 4; end if;

        if classification_count = 2 then
          expected_keys := pg_catalog.array_append(expected_keys, 'pl:p5-6');
          feeds := pg_catalog.jsonb_set(feeds, array['pl:p5-6'], pg_catalog.jsonb_build_object(
            'a', pg_catalog.jsonb_build_object('from', frontier_keys[3], 'kind', 'loser'),
            'b', pg_catalog.jsonb_build_object('from', frontier_keys[4], 'kind', 'loser')));
        elsif classification_count = 3 then
          expected_keys := expected_keys || array[
            'pl:p5-8:s1', 'pl:p5-8:s2', 'pl:p5-6'
          ]::text[];
          feeds := pg_catalog.jsonb_set(feeds, array['pl:p5-8:s1'], pg_catalog.jsonb_build_object(
            'a', pg_catalog.jsonb_build_object('from', frontier_keys[4], 'kind', 'loser'),
            'b', pg_catalog.jsonb_build_object('from', frontier_keys[5], 'kind', 'loser')));
          feeds := pg_catalog.jsonb_set(feeds, array['pl:p5-8:s2'], pg_catalog.jsonb_build_object(
            'a', pg_catalog.jsonb_build_object('from', frontier_keys[3], 'kind', 'loser'),
            'b', 'null'::jsonb));
          feeds := pg_catalog.jsonb_set(feeds, array['pl:p5-6'], pg_catalog.jsonb_build_object(
            'a', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s1', 'kind', 'winner'),
            'b', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s2', 'kind', 'winner')));
        elsif classification_count >= 4 then
          expected_keys := expected_keys || array[
            'pl:p5-8:s1', 'pl:p5-8:s2', 'pl:p5-6', 'pl:p7-8'
          ]::text[];
          feeds := pg_catalog.jsonb_set(feeds, array['pl:p5-8:s1'], pg_catalog.jsonb_build_object(
            'a', pg_catalog.jsonb_build_object('from', frontier_keys[3], 'kind', 'loser'),
            'b', pg_catalog.jsonb_build_object('from', frontier_keys[6], 'kind', 'loser')));
          feeds := pg_catalog.jsonb_set(feeds, array['pl:p5-8:s2'], pg_catalog.jsonb_build_object(
            'a', pg_catalog.jsonb_build_object('from', frontier_keys[4], 'kind', 'loser'),
            'b', pg_catalog.jsonb_build_object('from', frontier_keys[5], 'kind', 'loser')));
          feeds := pg_catalog.jsonb_set(feeds, array['pl:p5-6'], pg_catalog.jsonb_build_object(
            'a', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s1', 'kind', 'winner'),
            'b', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s2', 'kind', 'winner')));
          feeds := pg_catalog.jsonb_set(feeds, array['pl:p7-8'], pg_catalog.jsonb_build_object(
            'a', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s1', 'kind', 'loser'),
            'b', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s2', 'kind', 'loser')));
        end if;
      end if;
    end if;
  end if;

  select pg_catalog.array_agg(value order by value) into expected_keys
  from pg_catalog.unnest(expected_keys) as item(value);
  if expected_keys is distinct from actual_keys then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;
  if pg_catalog.array_length(expected_keys, 1) > 1024 then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;
  return pg_catalog.jsonb_build_object('ok', true, 'feeds', feeds);
exception when invalid_text_representation or numeric_value_out_of_range then
  return pg_catalog.jsonb_build_object('ok', false);
end;
$$;
