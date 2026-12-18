-- Slice B (F7/F8). Compatible with the existing RPC payloads and slice A.
-- Source definitions are identified in the matching down script. All existing
-- function replacements retain their ACLs; new private helpers are revoked.
set lock_timeout = '5s';

-- The existing generation envelope remains 20,000 matches. Scoring has no
-- independent, smaller graph cap. Entry counts are a separate existing limit.
create or replace function private.schedule_match_limit_v1()
returns integer language sql immutable set search_path = '' as $$
  select 20000;
$$;
revoke all on function private.schedule_match_limit_v1() from public,anon,authenticated,service_role;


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
  group_sizes integer[] := array[]::integer[];
begin
  if p_config is null
     or p_snapshot is null
     or p_matches is null
     or pg_catalog.jsonb_typeof(p_config) <> 'object'
     or pg_catalog.jsonb_typeof(p_snapshot) <> 'object'
     or pg_catalog.jsonb_typeof(p_matches) <> 'array'
     or (p_snapshot ? 'adjusted'
       and (p_snapshot -> 'adjusted') is distinct from 'true'::jsonb)
     or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_snapshot))
       <> 8 + (case when p_snapshot ? 'adjusted' then 1 else 0 end)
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
     or pg_catalog.jsonb_array_length(p_matches) > private.schedule_match_limit_v1() then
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
       'group_double_elim', p_config, last_stage,
       pg_catalog.jsonb_array_length(p_snapshot -> 'inputTeamIds')::bigint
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
    group_sizes := pg_catalog.array_append(group_sizes, group_size);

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
     or not private.stage_group_double_elim_tie_boundary_valid_v2(
       p_config, pg_catalog.cardinality(input_ids)
     ) then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  -- M3: each groupAdvanceCounts entry against the size of its own group.
  if not private.group_advance_counts_fit_groups_v1(p_config, group_sizes) then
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

  if pg_catalog.cardinality(expected_keys) > private.schedule_match_limit_v1() then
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

create or replace function private.atomic_score_graph_rows_v1(p_stage_id uuid, p_stage_matches public.matches[])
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
  match_lookup jsonb;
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

  -- RR/Swiss do not have elimination feeds, regardless of stage size.
  if stage_row.format in ('round_robin', 'swiss') then
    return pg_catalog.jsonb_build_object('ok', true, 'feeds', feeds);
  end if;
  select coalesce(pg_catalog.jsonb_object_agg(m.match_key, pg_catalog.to_jsonb(m)), '{}'::jsonb)
  into match_lookup from pg_catalog.unnest(p_stage_matches) as m;

  select pg_catalog.array_agg(match_key order by match_key), pg_catalog.count(*)
  into actual_keys, count_in_round
  from pg_catalog.unnest(p_stage_matches) where stage_id = p_stage_id;
  actual_keys := coalesce(actual_keys, array[]::text[]);
  if count_in_round > private.schedule_match_limit_v1() then return pg_catalog.jsonb_build_object('ok', false); end if;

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
    from pg_catalog.unnest(p_stage_matches) as match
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
    into max_round from pg_catalog.unnest(p_stage_matches)
    where stage_id = p_stage_id and match_key ~ '^se:r';
  else
    select pg_catalog.max((pg_catalog.regexp_match(match_key, '^de:wb:r([1-9][0-9]*):'))[1]::integer)
    into max_round from pg_catalog.unnest(p_stage_matches)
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
        if not (match_lookup ? key) then return pg_catalog.jsonb_build_object('ok', false); end if;
        select * into first_row from pg_catalog.jsonb_to_record(match_lookup -> key)
          as slot(team_a_id uuid, team_b_id uuid, court_no integer, scheduled_at timestamptz);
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
  if pg_catalog.array_length(expected_keys, 1) > private.schedule_match_limit_v1() then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;
  return pg_catalog.jsonb_build_object('ok', true, 'feeds', feeds);
exception when invalid_text_representation or numeric_value_out_of_range then
  return pg_catalog.jsonb_build_object('ok', false);
end;
$$;

create or replace function private.atomic_score_graph_v1(p_stage_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  stage_format public.stage_format;
  stage_matches public.matches[];
begin
  select format into stage_format from public.stages where id=p_stage_id;
  if not found then return pg_catalog.jsonb_build_object('ok',false); end if;
  if stage_format in ('round_robin','swiss') then
    return pg_catalog.jsonb_build_object('ok',true,'feeds','{}'::jsonb);
  end if;
  select coalesce(pg_catalog.array_agg(m order by m.match_key,m.id),array[]::public.matches[])
    into stage_matches from public.matches m where m.stage_id=p_stage_id;
  return private.atomic_score_graph_rows_v1(p_stage_id,stage_matches);
end;
$$;

-- Kahn's algorithm over the validated feeds: each dependency is counted
-- once, including every member of a placement band. Missing sources/cycles
-- fail closed. Only in-memory rows/feeds are consulted here.
create or replace function private.atomic_score_topological_order_v1(
  p_matches public.matches[], p_feeds jsonb
) returns integer[] language plpgsql immutable set search_path = '' as $$
declare
  key_indices jsonb;
  outgoing jsonb := '{}'::jsonb;
  degrees integer[];
  ready integer[] := array[]::integer[];
  ordered integer[] := array[]::integer[];
  dependencies text[];
  dependency text;
  source_index integer;
  child integer;
  idx integer;
  head integer := 1;
  total integer := pg_catalog.cardinality(p_matches);
begin
  if total=0 then return ordered; end if;
  select pg_catalog.jsonb_object_agg(m.match_key, m.ordinality::integer)
    into key_indices from pg_catalog.unnest(p_matches) with ordinality as m;
  degrees := pg_catalog.array_fill(0,array[total]);
  for idx in 1..total loop
    select coalesce(pg_catalog.array_agg(distinct dep.key),array[]::text[])
    into dependencies
    from pg_catalog.jsonb_each(coalesce(p_feeds -> (p_matches[idx]).match_key,'{}'::jsonb)) side
    cross join lateral (
      select side.value ->> 'from' as key where side.value ->> 'kind' in ('winner','loser')
      union all
      select value from pg_catalog.jsonb_array_elements_text(
        case when side.value ->> 'kind'='band' then side.value -> 'sources' else '[]'::jsonb end)
    ) dep where dep.key is not null;
    degrees[idx] := pg_catalog.cardinality(dependencies);
    if degrees[idx]=0 then ready := pg_catalog.array_append(ready,idx); end if;
    foreach dependency in array dependencies loop
      source_index := (key_indices ->> dependency)::integer;
      if source_index is null then return null; end if;
      outgoing := pg_catalog.jsonb_set(outgoing,array[source_index::text],
        coalesce(outgoing -> source_index::text,'[]'::jsonb) || pg_catalog.to_jsonb(idx));
    end loop;
  end loop;
  while head<=pg_catalog.cardinality(ready) loop
    idx := ready[head]; head := head+1;
    ordered := pg_catalog.array_append(ordered,idx);
    for child in select value::integer from pg_catalog.jsonb_array_elements_text(
      coalesce(outgoing -> idx::text,'[]'::jsonb)) loop
      degrees[child] := degrees[child]-1;
      if degrees[child]=0 then ready := pg_catalog.array_append(ready,child); end if;
    end loop;
  end loop;
  if pg_catalog.cardinality(ordered)<>total then return null; end if;
  return ordered;
end;
$$;

create or replace function private.atomic_score_stage_plan_v1(
  p_stage_id uuid,
  p_target_id uuid,
  p_score_a integer,
  p_score_b integer,
  p_end_scores jsonb,
  p_status public.match_status,
  p_swaps jsonb,
  p_full_stage boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  graph jsonb;
  stage_matches public.matches[];
  ordered integer[];
  row_index integer;
  feeds jsonb;
  outcomes jsonb := '{}'::jsonb;
  slots jsonb := '{}'::jsonb;
  rows jsonb := '[]'::jsonb;
  stage_row public.stages%rowtype;
  row_record public.matches%rowtype;
  source jsonb;
  band_result jsonb;
  source_key text;
  a uuid;
  b uuid;
  winner uuid;
  loser uuid;
  row_score_a integer;
  row_score_b integer;
  row_end_scores jsonb;
  row_status public.match_status;
  points_to_win integer;
  ends_limit integer;
  mode text;
begin
  select * into stage_row from public.stages where id = p_stage_id;
  if not found then return pg_catalog.jsonb_build_object('ok', false); end if;
  points_to_win := private.atomic_score_int_v1(stage_row.config -> 'pointsToWin');
  mode := stage_row.config #>> '{time,mode}';
  ends_limit := private.atomic_score_int_v1(stage_row.config #> '{time,endsLimit}');

  -- A normal RR/Swiss save has no dependent slots: fetch just its target.
  -- Full ranking (submitted advancement) and a roster swap must still inspect
  -- all results/slots, as in slice A. They opt in explicitly and load once.
  if stage_row.format in ('round_robin','swiss')
     and p_target_id is not null and not p_full_stage and p_swaps='{}'::jsonb then
    select coalesce(pg_catalog.array_agg(m),array[]::public.matches[]) into stage_matches
      from public.matches m where m.stage_id=p_stage_id and m.id=p_target_id;
    feeds := '{}'::jsonb;
  else
    select coalesce(pg_catalog.array_agg(m order by m.match_key,m.id),array[]::public.matches[])
      into stage_matches from public.matches m where m.stage_id=p_stage_id;
    graph := private.atomic_score_graph_rows_v1(p_stage_id,stage_matches);
    if graph -> 'ok' is distinct from 'true'::jsonb then return pg_catalog.jsonb_build_object('ok',false); end if;
    feeds := graph -> 'feeds';
  end if;
  ordered := private.atomic_score_topological_order_v1(stage_matches,feeds);
  if ordered is null then return pg_catalog.jsonb_build_object('ok',false); end if;
  foreach row_index in array ordered loop
      row_record := stage_matches[row_index];
      source := feeds #> array[row_record.match_key, 'a'];
      if source is null or source = 'null'::jsonb then
        a := coalesce(private.atomic_score_uuid_v1(p_swaps -> row_record.team_a_id::text), row_record.team_a_id);
      elsif source ->> 'kind' = 'band' then
        band_result := private.atomic_score_band_feed_team_v1(p_stage_id, outcomes, source);
        if band_result -> 'ok' is distinct from 'true'::jsonb then
          return pg_catalog.jsonb_build_object('ok', false);
        end if;
        if band_result -> 'ready' = 'true'::jsonb then
          a := private.atomic_score_uuid_v1(band_result -> 'team_id');
        else
          a := null;
        end if;
      else
        a := private.atomic_score_uuid_v1(outcomes #> array[source ->> 'from', source ->> 'kind']);
      end if;
      source := feeds #> array[row_record.match_key, 'b'];
      if source is null or source = 'null'::jsonb then
        b := coalesce(private.atomic_score_uuid_v1(p_swaps -> row_record.team_b_id::text), row_record.team_b_id);
      elsif source ->> 'kind' = 'band' then
        band_result := private.atomic_score_band_feed_team_v1(p_stage_id, outcomes, source);
        if band_result -> 'ok' is distinct from 'true'::jsonb then
          return pg_catalog.jsonb_build_object('ok', false);
        end if;
        if band_result -> 'ready' = 'true'::jsonb then
          b := private.atomic_score_uuid_v1(band_result -> 'team_id');
        else
          b := null;
        end if;
      else
        b := private.atomic_score_uuid_v1(outcomes #> array[source ->> 'from', source ->> 'kind']);
      end if;

      row_score_a := case when row_record.id = p_target_id then p_score_a else row_record.score_a end;
      row_score_b := case when row_record.id = p_target_id then p_score_b else row_record.score_b end;
      row_end_scores := case when row_record.id = p_target_id then p_end_scores else row_record.end_scores end;
      row_status := case when row_record.id = p_target_id then p_status else row_record.status end;

      -- A winners-champion win in reset game one voids game two.
      if row_record.match_key = 'de:gf:2'
         and (outcomes #>> '{de:gf:1,winner}') is not null
         and (slots #>> '{de:gf:1,a}') is not null
         and (outcomes #>> '{de:gf:1,winner}') = (slots #>> '{de:gf:1,a}') then
        a := null; b := null;
      end if;

      slots := pg_catalog.jsonb_set(slots, array[row_record.match_key],
        pg_catalog.jsonb_build_object('a', a, 'b', b));
      winner := null; loser := null;
      if (a is null) <> (b is null)
         and row_record.court_no is null and row_record.scheduled_at is null
         and (
           (a is null and coalesce(
             feeds #> array[row_record.match_key, 'a'], 'null'::jsonb) = 'null'::jsonb)
           or (b is null and coalesce(
             feeds #> array[row_record.match_key, 'b'], 'null'::jsonb) = 'null'::jsonb)
         ) then
        winner := coalesce(a, b);
      elsif a is not null and b is not null
         and row_record.team_a_id is not distinct from a
         and row_record.team_b_id is not distinct from b
         and row_status = 'done'
         and private.atomic_score_state_valid_v1(
           mode, points_to_win, ends_limit, row_score_a, row_score_b,
           row_end_scores, row_status, false
         ) then
        if row_score_a > row_score_b then winner := a; loser := b;
        else winner := b; loser := a; end if;
      end if;
      outcomes := pg_catalog.jsonb_set(outcomes, array[row_record.match_key],
        pg_catalog.jsonb_build_object('winner', winner, 'loser', loser));
      rows := rows || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'stage_id', row_record.stage_id,
        'match_id', row_record.id,
        'match_key', row_record.match_key,
        'old_a', row_record.team_a_id,
        'old_b', row_record.team_b_id,
        'new_a', a,
        'new_b', b));
  end loop;
  return pg_catalog.jsonb_build_object('ok', true, 'rows', rows, 'outcomes', outcomes);
end;
$$;

create or replace function private.atomic_score_stage_resolve_v1(
  p_stage_id uuid, p_target_id uuid, p_score_a integer, p_score_b integer,
  p_end_scores jsonb, p_status public.match_status, p_swaps jsonb default '{}'::jsonb
) returns jsonb language sql volatile security definer set search_path = '' as $$
  select private.atomic_score_stage_plan_v1(
    p_stage_id,p_target_id,p_score_a,p_score_b,p_end_scores,p_status,p_swaps,false);
$$;

create or replace function private.score_stage_ranking_v1(
  p_stage_id uuid, p_target_id uuid, p_score_a integer, p_score_b integer,
  p_end_scores jsonb, p_status public.match_status
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  stage public.stages%rowtype;
  resolved jsonb;
  results jsonb;
  ranking jsonb := '[]'::jsonb;
  grouped record;
  blocks jsonb;
  block jsonb;
  member jsonb;
  line jsonb;
  position integer;
  rule text;
begin
  select * into stage from public.stages where id=p_stage_id;
  resolved := private.atomic_score_stage_plan_v1(p_stage_id,p_target_id,p_score_a,p_score_b,p_end_scores,p_status,'{}'::jsonb,true);
  if resolved->'ok' is distinct from 'true'::jsonb then return jsonb_build_object('ok',false,'code','unsupported_graph'); end if;
  -- Reopening a source after advancement cannot leave a stale submitted roster.
  if exists (
    select 1 from public.matches m
    where m.stage_id=p_stage_id
      and resolved->'outcomes'->m.match_key->>'winner' is null
      -- The reset's second game is void after a winners-bracket champion win.
      and not (m.match_key='de:gf:2'
        and resolved#>>'{outcomes,de:gf:1,winner}' is not null
        and exists(select 1 from jsonb_array_elements(resolved->'rows') r
          where r->>'match_id'=m.id::text and r->'new_a'='null'::jsonb and r->'new_b'='null'::jsonb))
  ) then return jsonb_build_object('ok',false,'code','advancement_incomplete'); end if;
  if stage.format='swiss' and (select coalesce(max(round_no),0) from public.matches where stage_id=p_stage_id)
    < coalesce((stage.config->>'roundCount')::integer,1) then
    return jsonb_build_object('ok',false,'code','advancement_incomplete');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('key',m.match_key,'round',m.round_no,
    'a',m.team_a_id,'b',m.team_b_id,
    'sa',coalesce(case when m.id=p_target_id then p_score_a else m.score_a end,0),
    'sb',coalesce(case when m.id=p_target_id then p_score_b else m.score_b end,0),
    'winner',resolved->'outcomes'->m.match_key->'winner',
    'loser',resolved->'outcomes'->m.match_key->'loser') order by m.match_key),'[]'::jsonb)
  into results from public.matches m where m.stage_id=p_stage_id
    and resolved->'outcomes'->m.match_key->>'winner' is not null;
  rule := coalesce(stage.config->>'tiebreakRule','diff-v1');
  if stage.format in ('round_robin','swiss') then
    for grouped in select group_no, array_agg(team_id order by team_id) ids
      from public.stage_entries where stage_id=p_stage_id group by group_no order by group_no
    loop
      blocks := private.score_rank_block_v1(p_stage_id,grouped.group_no,grouped.ids,results,rule,0);
      position := 1;
      for block in select value from jsonb_array_elements(blocks) loop
        for member in select value from jsonb_array_elements(block) loop
          select jsonb_build_object('won',count(*) filter(where r->>'winner'=member#>>'{}'),
            'played',count(*),'pf',coalesce(sum(case when r->'a'=member then (r->>'sa')::integer else (r->>'sb')::integer end),0),
            'pa',coalesce(sum(case when r->'a'=member then (r->>'sb')::integer else (r->>'sa')::integer end),0))
          into line from jsonb_array_elements(results) r where r->'a'=member or r->'b'=member;
          ranking := ranking || jsonb_build_array(line || jsonb_build_object('team_id',member,'group',grouped.group_no,'rank',position,'tied',jsonb_array_length(block)>1));
        end loop;
        position := position + jsonb_array_length(block);
      end loop;
    end loop;
  else
    -- Read official places from the resolved graph, normalizing each GDE
    -- group to the same local double-elimination key namespace as the engine.
    with normalized as (
      select r,case when r->>'key' like 'gde:%' then substring(r->>'key' from '^gde:g([0-9]+):')::integer end as grp,
        case when r->>'key' ~ '^gde:g[0-9]+:pl:' then regexp_replace(r->>'key','^gde:g[0-9]+:pl:','pl:de:')
          when r->>'key' like 'gde:%' then regexp_replace(r->>'key','^gde:g[0-9]+:','de:') else r->>'key' end as key
      from jsonb_array_elements(results) r
    ), championship_keys as (
      select grp,
        max(key) filter(where key ~ '^de:gf:[12]$') as gf,
        (array_agg(key order by substring(key from ':r([0-9]+):')::integer desc)
          filter(where key ~ '^de:wb:r[0-9]+:m1$'))[1] as wb,
        (array_agg(key order by substring(key from ':r([0-9]+):')::integer desc)
          filter(where key ~ '^de:lb:r[0-9]+:m1$'))[1] as lb,
        (array_agg(key order by substring(key from ':r([0-9]+):')::integer desc)
          filter(where key ~ '^se:r[0-9]+:m1$'))[1] as se
      from normalized group by grp
    ), championship as (
      select n.r->>'winner' as id,1 as place from championship_keys c join normalized n
        on n.grp is not distinct from c.grp and n.key=coalesce(c.gf,c.wb,c.se)
      union all
      select case when c.gf is null and c.lb is not null then n.r->>'winner' else n.r->>'loser' end,2
        from championship_keys c join normalized n on n.grp is not distinct from c.grp
          and n.key=coalesce(c.gf,c.lb,c.wb,c.se)
    ), eliminated as (
      select n.*,substring(key from ':r([0-9]+):')::integer as elimination_round
      from normalized n join championship_keys c on n.grp is not distinct from c.grp
      where n.r->>'loser' is not null and (key ~ '^de:lb:r' or (key ~ '^se:r' and key<>c.se))
    ), band_sizes as (
      select grp,elimination_round,count(*)::integer as size from eliminated group by grp,elimination_round
    ), bands as (
      select *,3+coalesce(sum(size) over(partition by grp order by elimination_round desc rows between unbounded preceding and 1 preceding),0)::integer as first
      from band_sizes
    ), band_members as (
      select e.r->>'loser' as id,b.*,b.first+b.size-1 as last from eliminated e join bands b
        on e.grp is not distinct from b.grp and e.elimination_round=b.elimination_round
    ), playoff_pairs as (
      select n.*,substring(key from 'p([0-9]+)-')::integer as first,
        substring(key from '-([0-9]+)')::integer as last
      from normalized n where key ~ '^pl:(de:)?p[0-9]+-[0-9]+(:[ft])?$'
    ), explicit_places as (
      select r->>'winner' as id,case when key ~ ':t$' then first+2 else first end as place from playoff_pairs
      union all
      select r->>'loser',case when key ~ ':f$' then first+1 when key ~ ':t$' then first+3 else last end from playoff_pairs
      union all
      -- A three-member band uses one semifinal; its loser is the last place.
      select n.r->>'loser',b.first+2 from normalized n join bands b on n.grp is not distinct from b.grp
        and b.size=3 and n.key=format('pl:de:p%s-%s:s1',b.first,b.first+2)
      union all
      -- Seven entrants: the only classification semifinal loser is seventh.
      select n.r->>'loser',7 from normalized n where n.key='pl:p5-8:s1'
        and not exists(select 1 from normalized x where x.grp is not distinct from n.grp and x.key='pl:p7-8')
    ), raw_places as (
      select * from championship
      union all
      select id,place from explicit_places where place<=coalesce((stage.config->>'placementScope')::integer,2)
        or (place<=8 and coalesce((stage.config->>'placementScope')::integer,2)>=5)
      union all
      select id,first from band_members b where first<=coalesce((stage.config->>'placementScope')::integer,2)
        and (stage.config->>'tieMode'='tie'
          or ((stage.config->>'placementRule'='band' or stage.format='group_double_elim') and size=1)
          or (stage.format='single_elim' and size=1 and not exists(select 1 from explicit_places x where x.id=b.id)))
    ), placements as (
      select id,min(place) as place from raw_places where id is not null group by id
    ), lines as (
      select e.team_id,e.group_no,e.seed_in_stage,t.team_no,
        -- Scope 1 still ranks the runner-up immediately after the champion.
        p.place,
        max(el.elimination_round) as eliminated,
        count(n.r)::integer as played,
        count(n.r) filter(where n.r->>'winner'=e.team_id::text)::integer as won,
        coalesce(sum(case when n.r->>'a'=e.team_id::text then (n.r->>'sa')::integer else (n.r->>'sb')::integer end),0) as pf,
        coalesce(sum(case when n.r->>'a'=e.team_id::text then (n.r->>'sb')::integer else (n.r->>'sa')::integer end),0) as pa
      from public.stage_entries e join public.teams t on t.id=e.team_id
      left join placements p on p.id=e.team_id::text
      left join eliminated el on el.r->>'loser'=e.team_id::text
      left join normalized n on n.r->>'a'=e.team_id::text or n.r->>'b'=e.team_id::text
      where e.stage_id=p_stage_id group by e.team_id,e.group_no,e.seed_in_stage,t.team_no,p.place
    ), ordered as (
      select *,row_number() over(partition by group_no order by place nulls last,eliminated desc nulls last,seed_in_stage nulls last,team_no,team_id) as ordinal from lines
    ) select coalesce(jsonb_agg(jsonb_build_object('team_id',team_id,'group',group_no,
      'rank',case when coalesce(stage.config->>'advanceCount','0')::integer=(select count(*) from public.stage_entries where stage_id=p_stage_id)
          or stage.config ? 'groupAdvanceCounts' then ordinal else coalesce(place,ordinal) end,
      'tied',false,'won',won,'played',played,'pf',pf,'pa',pa) order by ordinal,group_no),'[]'::jsonb)
    into ranking from ordered;
  end if;
  return jsonb_build_object('ok',true,'ranking',ranking);
end;
$$;

create or replace function public.correct_match_score_v1(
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
  expected jsonb;
  next_state jsonb;
  target_id uuid;
  expected_tournament_id uuid;
  expected_division_id uuid;
  expected_stage_id uuid;
  expected_match_key text;
  expected_team_a uuid;
  expected_team_b uuid;
  expected_score_a integer;
  expected_score_b integer;
  expected_end_scores jsonb;
  expected_status public.match_status;
  next_score_a integer;
  next_score_b integer;
  next_end_scores jsonb;
  next_status public.match_status;
  target public.matches%rowtype;
  stage_row public.stages%rowtype;
  revision bigint;
  marker text;
  mode text;
  points_to_win integer;
  ends_limit integer;
  resolution jsonb;
  changed jsonb;
  blocked jsonb;
  update_row jsonb;
  affected integer;
  updated_count integer := 1;
  allow_reopen boolean := false;
  entry_plan jsonb;
  draw_plan jsonb;
  draw_version integer;
begin
  -- Cheap, non-blocking root validation.
  if p_expected_revision is null or p_expected_revision < 0
     or p_payload is null
     or pg_catalog.octet_length(p_payload::text) > 65536
     or not private.atomic_score_closed_keys_v1(p_payload, array['version','target'])
     or private.atomic_score_int_v1(p_payload -> 'version') <> 1
     or not private.atomic_score_closed_keys_v1(p_payload -> 'target', array['expected','next'])
     or not private.atomic_score_closed_keys_v1(p_payload #> '{target,expected}', array[
       'id','tournament_id','division_id','stage_id','match_key','team_a_id','team_b_id',
       'score_a','score_b','end_scores','status'])
     or not private.atomic_score_closed_keys_v1(p_payload #> '{target,next}', array[
       'score_a','score_b','end_scores','status']) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;

  expected := p_payload #> '{target,expected}';
  next_state := p_payload #> '{target,next}';
  target_id := private.atomic_score_uuid_v1(expected -> 'id');
  expected_tournament_id := private.atomic_score_uuid_v1(expected -> 'tournament_id');
  expected_division_id := private.atomic_score_uuid_v1(expected -> 'division_id');
  expected_stage_id := private.atomic_score_uuid_v1(expected -> 'stage_id');
  expected_team_a := private.atomic_score_uuid_v1(expected -> 'team_a_id');
  expected_team_b := private.atomic_score_uuid_v1(expected -> 'team_b_id');
  expected_match_key := expected ->> 'match_key';
  if pg_catalog.jsonb_typeof(expected -> 'score_a') = 'null' then expected_score_a := null;
  else expected_score_a := private.atomic_score_int_v1(expected -> 'score_a'); end if;
  if pg_catalog.jsonb_typeof(expected -> 'score_b') = 'null' then expected_score_b := null;
  else expected_score_b := private.atomic_score_int_v1(expected -> 'score_b'); end if;
  expected_end_scores := case when pg_catalog.jsonb_typeof(expected -> 'end_scores') = 'null'
    then null else expected -> 'end_scores' end;
  next_score_a := private.atomic_score_int_v1(next_state -> 'score_a');
  next_score_b := private.atomic_score_int_v1(next_state -> 'score_b');
  next_end_scores := case when pg_catalog.jsonb_typeof(next_state -> 'end_scores') = 'null'
    then null else next_state -> 'end_scores' end;

  if target_id is null or expected_tournament_id is null or expected_tournament_id <> p_tournament_id
     or expected_division_id is null or expected_stage_id is null
     or expected_team_a is null or expected_team_b is null or expected_team_a = expected_team_b
     or pg_catalog.jsonb_typeof(expected -> 'match_key') <> 'string'
     or pg_catalog.length(expected_match_key) not between 1 and 128
     or next_score_a is null or next_score_b is null
     or pg_catalog.jsonb_typeof(expected -> 'status') <> 'string'
     or (expected ->> 'status') not in ('pending','playing','done')
     or pg_catalog.jsonb_typeof(next_state -> 'status') <> 'string'
     or (next_state ->> 'status') not in ('playing','done')
     or not (
       pg_catalog.jsonb_typeof(expected -> 'score_a') = 'null'
       or (pg_catalog.jsonb_typeof(expected -> 'score_a') = 'number' and expected_score_a is not null)
     )
     or not (
       pg_catalog.jsonb_typeof(expected -> 'score_b') = 'null'
       or (pg_catalog.jsonb_typeof(expected -> 'score_b') = 'number' and expected_score_b is not null)
     )
     or pg_catalog.jsonb_typeof(expected -> 'end_scores') not in ('null','array')
     or pg_catalog.jsonb_typeof(next_state -> 'end_scores') not in ('null','array') then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  expected_status := (expected ->> 'status')::public.match_status;
  next_status := (next_state ->> 'status')::public.match_status;

  -- Owner-before-lock avoids turning another tenant's UUID into a wait handle.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_owner');
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_owner');
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(',' || coalesce(marker,'') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_transaction_state');
  end if;
  select schedule_revision into revision from public.tournaments where id = p_tournament_id;
  if revision is distinct from p_expected_revision then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_revision');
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

  select * into target from public.matches
  where id = target_id and tournament_id = p_tournament_id;
  if not found
     or target.division_id is distinct from expected_division_id
     or target.stage_id is distinct from expected_stage_id
     or target.match_key is distinct from expected_match_key
     or target.team_a_id is distinct from expected_team_a
     or target.team_b_id is distinct from expected_team_b
     or target.score_a is distinct from expected_score_a
     or target.score_b is distinct from expected_score_b
     or target.end_scores is distinct from expected_end_scores
     or target.status is distinct from expected_status then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_target');
  end if;

  select * into stage_row from public.stages
  where id = target.stage_id and tournament_id = p_tournament_id
    and division_id = target.division_id;
  if not found then return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_target'); end if;
  mode := stage_row.config #>> '{time,mode}';
  points_to_win := private.atomic_score_int_v1(stage_row.config -> 'pointsToWin');
  ends_limit := private.atomic_score_int_v1(stage_row.config #> '{time,endsLimit}');

  -- The stored expected state must itself be a closed state.  Pending is the
  -- only state allowed to carry no score; playing/done carry both totals.
  if expected_status = 'pending' then
    if expected_score_a is not null or expected_score_b is not null or expected_end_scores is not null then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
    end if;
  elsif not private.atomic_score_state_valid_v1(
    mode, points_to_win, ends_limit, expected_score_a, expected_score_b,
    expected_end_scores, expected_status, expected_status = 'playing'
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;

  allow_reopen := expected_status = 'done' and next_status = 'playing'
    and next_score_a is not distinct from expected_score_a
    and next_score_b is not distinct from expected_score_b
    and next_end_scores is not distinct from expected_end_scores;
  if expected_status = 'done' and next_status = 'playing' and not allow_reopen then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  if not private.atomic_score_state_valid_v1(
    mode, points_to_win, ends_limit, next_score_a, next_score_b,
    next_end_scores, next_status, allow_reopen
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  if next_score_a is not distinct from expected_score_a
     and next_score_b is not distinct from expected_score_b
     and next_end_scores is not distinct from expected_end_scores
     and next_status is not distinct from expected_status then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','no_change');
  end if;

  resolution := private.atomic_score_resolve_v1(
    target.stage_id, target.id, next_score_a, next_score_b, next_end_scores, next_status
  );
  if resolution -> 'ok' is distinct from 'true'::jsonb then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code',
      case when resolution->>'code' in ('advancement_tie','advancement_incomplete') then resolution->>'code' else 'unsupported_graph' end);
  end if;
  select coalesce(pg_catalog.jsonb_agg(value order by value ->> 'stage_id', value ->> 'match_key'), '[]'::jsonb)
  into changed from pg_catalog.jsonb_array_elements(resolution -> 'rows') as item(value)
  where private.atomic_score_uuid_v1(value -> 'match_id') <> target.id
    and ((value -> 'old_a') is distinct from (value -> 'new_a')
      or (value -> 'old_b') is distinct from (value -> 'new_b')
      or value -> 'blocked' = 'true'::jsonb);
  if pg_catalog.jsonb_array_length(changed) > private.schedule_match_limit_v1() then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','unsupported_graph');
  end if;

  select coalesce(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object('stage_id', value ->> 'stage_id', 'match_key', value ->> 'match_key')
    order by value ->> 'stage_id', value ->> 'match_key'), '[]'::jsonb)
  into blocked
  from (select distinct value->>'stage_id' as stage_id,value->>'match_key' as match_key,value->>'match_id' as match_id from pg_catalog.jsonb_array_elements(changed) as item(value)) refs
  cross join lateral (select pg_catalog.jsonb_build_object('stage_id',refs.stage_id,'match_key',refs.match_key,'match_id',refs.match_id) as value) item
  join public.matches as match on match.id = private.atomic_score_uuid_v1(value -> 'match_id')
  where match.score_a is not null or match.score_b is not null
     or match.end_scores is not null or match.status <> 'pending' or match.actual_started_at is not null;
  if pg_catalog.jsonb_array_length(blocked) > 0 then
    return pg_catalog.jsonb_build_object(
      'version',1,'ok',false,'code','blocked_dependency',
      'blocked',(select pg_catalog.jsonb_agg(value) from (
        select value from pg_catalog.jsonb_array_elements(blocked) as item(value) limit 8
      ) as bounded));
  end if;

  -- First DML.  Every rejection above this line leaves revision unchanged.
  update public.matches as match set
    score_a = next_score_a, score_b = next_score_b,
    end_scores = next_end_scores, status = next_status
  where match.id = target.id and match.tournament_id = p_tournament_id
    and match.division_id is not distinct from target.division_id
    and match.stage_id is not distinct from target.stage_id
    and match.match_key is not distinct from target.match_key
    and match.team_a_id is not distinct from target.team_a_id
    and match.team_b_id is not distinct from target.team_b_id
    and match.score_a is not distinct from target.score_a
    and match.score_b is not distinct from target.score_b
    and match.end_scores is not distinct from target.end_scores
    and match.status is not distinct from target.status;
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception using errcode='40001', message='atomic score target CAS failed'; end if;

  for update_row in select value from pg_catalog.jsonb_array_elements(changed) as item(value)
    order by value ->> 'stage_id', value ->> 'match_key', value ->> 'match_id'
  loop
    update public.matches as match set
      team_a_id = private.atomic_score_uuid_v1(update_row -> 'new_a'),
      team_b_id = private.atomic_score_uuid_v1(update_row -> 'new_b')
    where match.id = private.atomic_score_uuid_v1(update_row -> 'match_id')
      and match.tournament_id = p_tournament_id
      and match.stage_id = private.atomic_score_uuid_v1(update_row -> 'stage_id')
      and match.match_key = update_row ->> 'match_key'
      and match.team_a_id is not distinct from private.atomic_score_uuid_v1(update_row -> 'old_a')
      and match.team_b_id is not distinct from private.atomic_score_uuid_v1(update_row -> 'old_b')
      and match.score_a is null and match.score_b is null
      and match.end_scores is null and match.status = 'pending';
    get diagnostics affected = row_count;
    if affected <> 1 then raise exception using errcode='40001', message='atomic score dependency CAS failed'; end if;
    updated_count := updated_count + 1;
  end loop;

  for entry_plan in select value from pg_catalog.jsonb_array_elements(resolution -> 'entries') loop
    delete from public.stage_entries where stage_id=(entry_plan->>'stage_id')::uuid and tournament_id=p_tournament_id;
    insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
      select p_tournament_id,target.division_id,(entry_plan->>'stage_id')::uuid,
        (e->>'team_id')::uuid,(e->>'group_no')::integer,(e->>'seed_in_stage')::integer
      from pg_catalog.jsonb_array_elements(entry_plan->'rows') e;
  end loop;
  for draw_plan in select value from pg_catalog.jsonb_array_elements(resolution -> 'draws') loop
    select coalesce(max(version),0)+1 into draw_version from public.stage_draws where stage_id=(draw_plan->>'stage_id')::uuid;
    update public.stage_draws set is_current=false where id=(draw_plan->>'id')::uuid and is_current;
    insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,created_by)
      values(p_tournament_id,target.division_id,(draw_plan->>'stage_id')::uuid,draw_version,draw_plan->'snapshot',auth.uid());
    insert into public.stage_draw_audits(tournament_id,stage_id,stage_name,actor,reason,prev_version,next_version,prev_groups,next_groups)
      select p_tournament_id,d.stage_id,s.name,auth.uid(),'比分更正更新晉級隊伍',d.version,draw_version,d.snapshot,draw_plan->'snapshot'
      from public.stage_draws d join public.stages s on s.id=d.stage_id where d.id=(draw_plan->>'id')::uuid;
  end loop;

  select schedule_revision into revision from public.tournaments where id = p_tournament_id;
  if revision <> p_expected_revision + 1 then
    raise exception using errcode='40001', message='atomic score revision invariant failed';
  end if;
  if not exists (
    select 1 from public.matches as match where match.id = target.id
      and match.score_a is not distinct from next_score_a
      and match.score_b is not distinct from next_score_b
      and match.end_scores is not distinct from next_end_scores
      and match.status is not distinct from next_status
  ) then raise exception using errcode='40001', message='atomic score poststate failed'; end if;

  return pg_catalog.jsonb_build_object(
    'version',1,'ok',true,'code','applied','revision',revision,
    'updated_match_count',updated_count);
end;
$$;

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
      if match_count > private.schedule_match_limit_v1() or entry_count > 20000 then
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
    or pg_catalog.jsonb_array_length(p_payload -> 'renumber') > private.schedule_match_limit_v1()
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
      if match_count > private.schedule_match_limit_v1() or entry_count > 20000 then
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
  if rows_count < 1 or rows_count > private.schedule_match_limit_v1() then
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

create or replace function public.publish_tournament(
  p_tournament_id uuid,
  p_expected_revision bigint
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  marker text;
  current_revision bigint;
  next_revision bigint;
  published_at_value timestamptz;
begin
  -- Do not let a non-owner use another tournament UUID to queue behind its
  -- advisory lock. lock_owned_tournament repeats this check after acquiring it.
  if (select auth.uid()) is null or not exists (
    select 1
    from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  marker := pg_catalog.current_setting(
    'private.schedule_revision_markers', true
  );
  if pg_catalog.strpos(
    ',' || coalesce(marker, '') || ',',
    ',' || p_tournament_id::text || ','
  ) <> 0 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_transaction_state'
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

  if exists (
    select 1
    from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and (tournament.published_at is not null or tournament.is_public)
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'already_published'
    );
  end if;

  if not exists (
    select 1
    from public.matches as match_row
    where match_row.tournament_id = p_tournament_id
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'no_schedule'
    );
  end if;

  -- A stage cannot exceed the generation envelope. Division batches may
  -- legitimately leave more than one batch of matches in the tournament, so
  -- do not impose a new tournament-wide cap on those existing workflows.
  if exists (select 1 from public.matches where tournament_id=p_tournament_id
    group by stage_id having pg_catalog.count(*) > private.schedule_match_limit_v1()) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;

  -- Match the stored-row rule in classifyMatch: round-robin rows are never
  -- byes; an unplayed non-round-robin row is a walkover only when exactly one
  -- team is present and neither court nor time is assigned. Null/null
  -- placeholders are exempt only in elimination namespaces and only with no
  -- placement or match number, pending status, and no score. Half-placed rows
  -- remain unplaced matches.
  if exists (
    select 1
    from public.matches as match_row
    where match_row.tournament_id = p_tournament_id
      and not (
        match_row.match_key !~ '^rr:'
        and (
          (match_row.team_a_id is null and match_row.team_b_id is not null)
          or (match_row.team_a_id is not null and match_row.team_b_id is null)
        )
        and match_row.court_no is null
        and match_row.scheduled_at is null
        or (
          (
            match_row.match_key ~ '^se:'
            or match_row.match_key ~ '^de:'
            or match_row.match_key ~ '^gde:g[1-9][0-9]*:'
            or match_row.match_key ~ '^pl:'
          )
          and (
            match_row.team_a_id is null
            or match_row.team_b_id is null
          )
          and match_row.court_no is null
          and match_row.scheduled_at is null
          and match_row.match_no is null
          and match_row.status = 'pending'
          and match_row.score_a is null
          and match_row.score_b is null
        )
      )
      and (match_row.court_no is null or match_row.scheduled_at is null)
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'unplaced_matches'
    );
  end if;

  if exists (
    select 1
    from public.matches as match_row
    where match_row.tournament_id = p_tournament_id
      and match_row.court_no is not null
      and match_row.scheduled_at is not null
    group by match_row.court_no, match_row.scheduled_at
    having pg_catalog.count(*) > 1
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'court_time_clash'
    );
  end if;

  update public.tournaments as tournament
  set published_at = pg_catalog.now(),
      is_public = true
  where tournament.id = p_tournament_id
  returning tournament.published_at into published_at_value;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'revision', next_revision,
    'publishedAt', published_at_value
  );
end;
$$;

revoke all on function private.atomic_score_graph_rows_v1(uuid,public.matches[]) from public,anon,authenticated,service_role;
revoke all on function private.atomic_score_topological_order_v1(public.matches[],jsonb) from public,anon,authenticated,service_role;
revoke all on function private.atomic_score_stage_plan_v1(uuid,uuid,integer,integer,jsonb,public.match_status,jsonb,boolean) from public,anon,authenticated,service_role;


reset lock_timeout;
