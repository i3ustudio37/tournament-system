-- Persist one Swiss round only when the revision used to plan it is current.
-- Pairing stays in the server action; this RPC closes the read/plan/write race.

create function public.persist_swiss_round_v1(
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
  highest_round numeric;
  next_round integer;
  configured_round_count numeric := 3;
  round_count_value numeric;
  round_count_text text;
  row_json jsonb;
  key_parts text[];
  tournament_id uuid;
  division_id uuid;
  stage_id uuid;
  v_match_key text;
  round_number numeric;
  match_number numeric;
  group_number numeric;
  team_a_id uuid;
  team_b_id uuid;
  court_number numeric;
  scheduled_at_value timestamptz;
  local_date date;
  local_minute integer;
  seen_match_keys text[] := array[]::text[];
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

  -- Use the same Swiss key grammar as swissRoundOf in src/lib/stages/swiss.ts.
  -- The stored round_no is checked too, so a row cannot claim a different
  -- round from the key used by the pairing engine.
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

      if pg_catalog.jsonb_typeof(row_json) <> 'object'
         or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(row_json)) <> 12
         or not (row_json ?& array[
           'tournament_id', 'division_id', 'stage_id', 'match_key', 'round_no',
           'group_no', 'team_a_id', 'team_b_id', 'court_no', 'scheduled_at',
           'exact_time', 'conditional'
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
         or pg_catalog.jsonb_typeof(row_json -> 'conditional') <> 'boolean' then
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
         or exists (
           select 1
           from public.matches as existing
           where existing.tournament_id = p_tournament_id
             and existing.division_id = p_division_id
             and existing.stage_id = p_stage_id
             and existing.match_key = v_match_key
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
         <> (row_json -> 'scheduled_at' = 'null'::jsonb) then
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
    end loop;
  exception
    when data_exception then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
  end;

  -- Insert-only: an existing match is never updated or removed by this RPC.
  insert into public.matches (
    tournament_id, division_id, stage_id, match_key, round_no, group_no,
    team_a_id, team_b_id, court_no, scheduled_at, exact_time, conditional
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
    (item.value ->> 'conditional')::boolean
  from pg_catalog.jsonb_array_elements(p_rows) with ordinality as item(value, ordinal)
  order by item.ordinal;

  get diagnostics inserted_count = row_count;
  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'revision', next_revision,
    'inserted', inserted_count
  );
end;
$$;

revoke execute on function public.persist_swiss_round_v1(uuid,uuid,uuid,bigint,jsonb)
  from public, anon, service_role;
grant execute on function public.persist_swiss_round_v1(uuid,uuid,uuid,bigint,jsonb)
  to authenticated;
