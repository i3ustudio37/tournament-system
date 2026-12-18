-- W5 (#583): keep historical ranking inputs and exclude withdrawn entrants from Swiss pairing.
set lock_timeout = '5s';

create table public.swiss_round_snapshots (
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  division_id uuid not null,
  stage_id uuid not null,
  round_no integer not null check (round_no >= 2),
  path text not null check (path in ('reserved', 'insert')),
  original_reservations jsonb not null,
  filled_matches jsonb not null,
  bye_match jsonb,
  deleted_reservation_ids uuid[] not null,
  pairing_inputs jsonb not null,
  tiebreak_rule text,
  primary key (stage_id, round_no),
  foreign key (division_id, tournament_id)
    references public.divisions (id, tournament_id) on delete cascade,
  foreign key (stage_id, division_id)
    references public.stages (id, division_id) on delete cascade
);

alter table public.swiss_round_snapshots owner to postgres;
alter table public.swiss_round_snapshots enable row level security;
revoke all on table public.swiss_round_snapshots from public, anon, authenticated, service_role;
grant select on table public.swiss_round_snapshots to authenticated;
create policy swiss_round_snapshots_owner_select on public.swiss_round_snapshots
  for select to authenticated using (private.owns_tournament(tournament_id));

-- The original public RPC keeps its signature, owner and authenticated-only ACL.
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
  affected_count integer;
  expected_insert_count integer;
  highest_round numeric;
  next_round integer;
  configured_round_count numeric := 3;
  round_count_value numeric;
  round_count_text text;
  has_reservations boolean := false;
  field_ids uuid[];
  active_ids uuid[];
  seen_team_ids uuid[] := array[]::uuid[];
  original_slot_count integer;
  match_limit integer := private.schedule_match_limit_v1();
  expected_match_count integer := 0;
  expected_bye_count integer := 0;
  reserved_round_count integer := 0;
  original_reservations jsonb := '[]'::jsonb;
  pairing_inputs jsonb;
  planned_rows jsonb;
  filled_matches jsonb;
  bye_match jsonb;
  deleted_reservation_ids uuid[] := array[]::uuid[];
  tiebreak_rule text;
  row_json jsonb;
  key_parts text[];
  row_tournament_id uuid;
  row_division_id uuid;
  row_stage_id uuid;
  v_match_key text;
  round_number numeric;
  match_number numeric;
  match_no_value numeric;
  group_number numeric;
  row_team_a_id uuid;
  row_team_b_id uuid;
  court_number numeric;
  scheduled_at_value timestamptz;
  local_date date;
  local_minute integer;
  seen_match_keys text[] := array[]::text[];
  seen_match_numbers integer[] := array[]::integer[];
begin
  -- Check ownership before waiting on the tournament-wide advisory lock.
  if (select auth.uid()) is null then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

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

  if p_expected_revision >= 9007199254740991 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'version_exhausted'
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
  if rows_count < 1 or rows_count > match_limit then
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

  -- The earliest empty reservation must immediately follow the latest drawn
  -- round. Stages generated before S12a have no such slots and append instead.
  with swiss_rows as (
    select match.*,
      (pg_catalog.regexp_match(match.match_key, '^swiss:r([0-9]+):m([0-9]+)$'))[1]::numeric as key_round
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.division_id = p_division_id
      and match.stage_id = p_stage_id
      and match.match_key ~ '^swiss:r([0-9]+):m([0-9]+)$'
  ), classified as (
    select key_round, round_no,
      (key_round = round_no
        and round_no >= 2
        and match_no is not null
        and court_no is not null
        and scheduled_at is not null
        and team_a_id is null
        and team_b_id is null
        and score_a is null
        and score_b is null
        and end_scores is null
        and actual_started_at is null
        and status = 'pending'::public.match_status
        and conditional = false) as reserved
    from swiss_rows
  )
  select pg_catalog.max(key_round) filter (where not reserved),
         pg_catalog.min(round_no) filter (where reserved)
  into highest_round, next_round
  from classified;

  if highest_round is null
    or highest_round < 1
    or highest_round >= 2147483647
    or (next_round is not null and next_round <> highest_round + 1) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  has_reservations := next_round is not null;
  next_round := (highest_round + 1)::integer;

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

  -- Rebuild the same field as swissStageField. Later-round participants
  -- cannot expand the roster of an old stage that has no stage_entries.
  select coalesce(pg_catalog.array_agg(entry.team_id), array[]::uuid[])
  into field_ids
  from public.stage_entries as entry
  where entry.tournament_id = p_tournament_id
    and entry.division_id = p_division_id
    and entry.stage_id = p_stage_id;

  if pg_catalog.cardinality(field_ids) = 0 then
    select coalesce(pg_catalog.array_agg(distinct side.team_id), array[]::uuid[])
    into field_ids
    from public.matches as match
    cross join lateral (values (match.team_a_id), (match.team_b_id)) as side(team_id)
    where match.tournament_id = p_tournament_id
      and match.division_id = p_division_id
      and match.stage_id = p_stage_id
      and match.round_no = 1
      and match.match_key ~ '^swiss:r1:m[0-9]+$'
      and side.team_id is not null;
  end if;

  select coalesce(pg_catalog.array_agg(entrant.team_id), array[]::uuid[])
  into active_ids
  from pg_catalog.unnest(field_ids) as entrant(team_id)
  where not exists (
    select 1
    from public.team_withdrawals as withdrawal
    where withdrawal.tournament_id = p_tournament_id
      and withdrawal.team_id = entrant.team_id
  );

  if pg_catalog.cardinality(active_ids) < 2 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'insufficient_active_teams'
    );
  end if;

  original_slot_count := pg_catalog.cardinality(field_ids) / 2;
  expected_match_count := pg_catalog.cardinality(active_ids) / 2;
  expected_bye_count := pg_catalog.cardinality(active_ids) % 2;

  if rows_count <> expected_match_count + expected_bye_count
    or original_slot_count > match_limit then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  if has_reservations then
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

    if reserved_round_count <> original_slot_count
      or exists (
        select 1
        from pg_catalog.generate_series(1, original_slot_count) as slot(match_no)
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
            and match.actual_started_at is null
            and match.status = 'pending'::public.match_status
            and match.conditional = false
        )
      )
    then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match) order by match.match_no),
           coalesce(pg_catalog.array_agg(match.id order by match.match_no) filter (
             where pg_catalog.split_part(match.match_key, ':m', 2)::integer > expected_match_count
           ), array[]::uuid[])
    into original_reservations, deleted_reservation_ids
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.division_id = p_division_id
      and match.stage_id = p_stage_id
      and match.round_no = next_round;
  end if;

  -- Validate the full row allowlist, types, scope, next-round key, and all
  -- duplicate conditions before the first DML statement.
  begin
    for row_json in
      select item.value
      from pg_catalog.jsonb_array_elements(p_rows) as item(value)
    loop
      group_number := null;
      row_team_a_id := null;
      row_team_b_id := null;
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

      row_tournament_id := (row_json ->> 'tournament_id')::uuid;
      row_division_id := (row_json ->> 'division_id')::uuid;
      row_stage_id := (row_json ->> 'stage_id')::uuid;
      v_match_key := row_json ->> 'match_key';
      round_number := (row_json ->> 'round_no')::numeric;
      key_parts := pg_catalog.regexp_match(
        v_match_key,
        '^swiss:r([0-9]+):m([0-9]+)$'
      );

      if row_tournament_id <> p_tournament_id
         or row_division_id <> p_division_id
         or row_stage_id <> p_stage_id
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
        row_team_a_id := (row_json ->> 'team_a_id')::uuid;
      end if;
      if row_json -> 'team_b_id' <> 'null'::jsonb then
        row_team_b_id := (row_json ->> 'team_b_id')::uuid;
      end if;

      if (row_team_a_id is not null and (
            not (row_team_a_id = any(active_ids)) or row_team_a_id = any(seen_team_ids)
          ))
        or (row_team_b_id is not null and (
            not (row_team_b_id = any(active_ids)) or row_team_b_id = any(seen_team_ids)
          ))
        or (row_team_a_id is not null and row_team_a_id = row_team_b_id) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      seen_team_ids := seen_team_ids || pg_catalog.array_remove(array[row_team_a_id, row_team_b_id], null);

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

      if group_number is not null or (row_json -> 'conditional') = 'true'::jsonb
        or (match_no_value is not null and (row_team_a_id is null or row_team_b_id is null))
        or (match_no_value is null and (
          (row_team_a_id is null) = (row_team_b_id is null)
          or expected_bye_count <> 1
          or v_match_key <> 'swiss:r' || next_round::text || ':m' || (expected_match_count + 1)::text
        )) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      if has_reservations and match_no_value is not null and (
        match_number > expected_match_count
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
        )
      ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
    end loop;

    if pg_catalog.cardinality(seen_team_ids) <> pg_catalog.cardinality(active_ids)
       or pg_catalog.cardinality(seen_match_numbers) <> expected_match_count then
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
        and existing.division_id = p_division_id
        and existing.stage_id = p_stage_id
        and existing.match_key = item.value ->> 'match_key'
      )
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  -- Keep only the raw inputs W6 needs to replay the ranking, including byes.
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(input)
    order by input.round_no, input.match_key), '[]'::jsonb)
  into pairing_inputs
  from (
    select match.id, match.round_no, match.match_key, match.team_a_id, match.team_b_id,
           match.score_a, match.score_b, match.status
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.division_id = p_division_id
      and match.stage_id = p_stage_id
      and match.round_no < next_round
    limit match_limit + 1
  ) as input;

  if pg_catalog.jsonb_array_length(pairing_inputs) + greatest(
    pg_catalog.jsonb_array_length(original_reservations), rows_count
  ) > match_limit then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  if pg_catalog.jsonb_typeof(stage_row.config -> 'tiebreakRule') = 'string' then
    tiebreak_rule := stage_row.config ->> 'tiebreakRule';
  end if;

  -- Allocate the insert IDs before writing the snapshot. Reserved games use
  -- their original IDs; a bye is a new row even if its key matches a tail slot.
  select pg_catalog.jsonb_agg(item.value || pg_catalog.jsonb_build_object(
           'id', coalesce(reserved.id, pg_catalog.gen_random_uuid())
         ) order by item.ordinal)
  into planned_rows
  from pg_catalog.jsonb_array_elements(p_rows) with ordinality as item(value, ordinal)
  left join public.matches as reserved
    on has_reservations
    and item.value -> 'match_no' <> 'null'::jsonb
    and reserved.tournament_id = p_tournament_id
    and reserved.division_id = p_division_id
    and reserved.stage_id = p_stage_id
    and reserved.round_no = next_round
    and reserved.match_key = item.value ->> 'match_key';

  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', item.value -> 'id', 'match_key', item.value -> 'match_key',
           'team_a_id', item.value -> 'team_a_id', 'team_b_id', item.value -> 'team_b_id'
         ) order by item.value ->> 'match_key')
  into filled_matches
  from pg_catalog.jsonb_array_elements(planned_rows) as item(value)
  where item.value -> 'match_no' <> 'null'::jsonb;

  select pg_catalog.jsonb_build_object(
           'match_key', item.value -> 'match_key',
           'team_id', coalesce(item.value ->> 'team_a_id', item.value ->> 'team_b_id')::uuid
         )
  into bye_match
  from pg_catalog.jsonb_array_elements(planned_rows) as item(value)
  where item.value -> 'match_no' = 'null'::jsonb;

  -- A valid undrawn round can only have an obsolete snapshot for this key.
  -- Replace it in this transaction. All subsequent failures must raise.
  insert into public.swiss_round_snapshots as snapshot (
    tournament_id, division_id, stage_id, round_no, path, original_reservations,
    filled_matches, bye_match, deleted_reservation_ids, pairing_inputs, tiebreak_rule
  ) values (
    p_tournament_id, p_division_id, p_stage_id, next_round,
    case when has_reservations then 'reserved' else 'insert' end,
    original_reservations, filled_matches, bye_match, deleted_reservation_ids,
    pairing_inputs, tiebreak_rule
  )
  on conflict (stage_id, round_no) do update set
    path = excluded.path,
    original_reservations = excluded.original_reservations,
    filled_matches = excluded.filled_matches,
    bye_match = excluded.bye_match,
    deleted_reservation_ids = excluded.deleted_reservation_ids,
    pairing_inputs = excluded.pairing_inputs,
    tiebreak_rule = excluded.tiebreak_rule
  where snapshot.tournament_id = p_tournament_id and snapshot.division_id = p_division_id;

  get diagnostics affected_count = row_count;
  if affected_count <> 1 then
    raise exception using errcode = '40001', message = 'Swiss round snapshot changed';
  end if;

  if has_reservations then
    update public.matches as reserved
    set team_a_id = (item.value ->> 'team_a_id')::uuid,
        team_b_id = (item.value ->> 'team_b_id')::uuid
    from pg_catalog.jsonb_array_elements(planned_rows) as item(value)
    where item.value -> 'match_no' <> 'null'::jsonb
      and reserved.tournament_id = p_tournament_id
      and reserved.division_id = p_division_id
      and reserved.stage_id = p_stage_id
      and reserved.round_no = next_round
      and reserved.id = (item.value ->> 'id')::uuid;

    get diagnostics affected_count = row_count;
    if affected_count <> expected_match_count then
      raise exception using errcode = '40001', message = 'Swiss round reservations changed';
    end if;

    delete from public.matches as reserved
    where reserved.tournament_id = p_tournament_id
      and reserved.division_id = p_division_id
      and reserved.stage_id = p_stage_id
      and reserved.round_no = next_round
      and reserved.id = any(deleted_reservation_ids);

    get diagnostics affected_count = row_count;
    if affected_count <> original_slot_count - expected_match_count then
      raise exception using errcode = '40001', message = 'Swiss round tail reservations changed';
    end if;
  end if;

  -- Delete tail slots before inserting the bye that can reuse a tail key.
  expected_insert_count := case when has_reservations then expected_bye_count else rows_count end;
  insert into public.matches (
    id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
    team_a_id, team_b_id, court_no, scheduled_at, exact_time, conditional, match_no
  )
  select
    (item.value ->> 'id')::uuid, p_tournament_id, p_division_id, p_stage_id,
    item.value ->> 'match_key', next_round, null,
    (item.value ->> 'team_a_id')::uuid, (item.value ->> 'team_b_id')::uuid,
    (item.value ->> 'court_no')::integer, (item.value ->> 'scheduled_at')::timestamptz,
    (item.value ->> 'exact_time')::boolean, false, (item.value ->> 'match_no')::integer
  from pg_catalog.jsonb_array_elements(planned_rows) with ordinality as item(value, ordinal)
  where not has_reservations or item.value -> 'match_no' = 'null'::jsonb
  order by item.ordinal;

  get diagnostics affected_count = row_count;
  if affected_count <> expected_insert_count then
    raise exception using errcode = '40001', message = 'Swiss round inserts changed';
  end if;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision is distinct from p_expected_revision + 1 then
    raise exception using errcode = '40001', message = 'Swiss round revision changed';
  end if;

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'revision', next_revision,
    'inserted', rows_count
  );
end;
$$;
