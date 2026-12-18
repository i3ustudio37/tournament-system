-- S13b: accept hand-adjusted known-entrant draw snapshots while keeping
-- input identity, graph validation, redraw guards, and RPC ACLs unchanged.
-- Replaced functions are copied from their latest definitions in:
--   20260928110000_advancement_pairing_fix.sql (snapshot validator)
--   20260928100000_advancement_pairing.sql (inputs projection)
--   20260928090000_match_numbers.sql (GDE graph validator)
--   20260927110000_group_double_elim.sql (redraw RPC)

create or replace function private.stage_draw_inputs_v1(p_snapshot jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_snapshot ->> 'kind'
    when 'group_double_elim' then (p_snapshot - 'groups') - 'bracketOrders'
    when 'advancement' then ((p_snapshot - 'seeds') - 'byeTeamIds') - 'firstRound'
    else (p_snapshot - 'groups') - 'order'
  end - 'adjusted'
$$;

create or replace function private.stage_draw_snapshot_valid_v1(
  p_tournament_id uuid,
  p_stage_id uuid,
  p_snapshot jsonb,
  p_entries jsonb
)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  stage_format text;
  stage_config jsonb;
  stage_division_id uuid;
  v_stage_order integer;
  previous_format text;
  previous_config jsonb;
  expected_entrant_count integer;
  entry_json jsonb;
  group_json jsonb;
  member_json jsonb;
  entry_ids uuid[] := array[]::uuid[];
  input_ids uuid[] := array[]::uuid[];
  seen_ids uuid[] := array[]::uuid[];
  sorted_entry_ids uuid[];
  team_id uuid;
  group_index integer := 0;
  configured_group_count integer;
  bracket_order_json jsonb;
  group_ids uuid[];
  bracket_ids uuid[];
  seed_index integer := 0;
  ordered_member record;
begin
  if p_snapshot ->> 'kind' = 'advancement' then
    if p_tournament_id is null or p_stage_id is null then
      return false;
    end if;
    select stage.format::text, stage.config, stage.division_id, stage.stage_order
    into stage_format, stage_config, stage_division_id, v_stage_order
    from public.stages as stage
    where stage.id = p_stage_id
      and stage.tournament_id = p_tournament_id;
    if not found or v_stage_order <= 1 then
      return false;
    end if;
    select earlier.format::text, earlier.config
    into previous_format, previous_config
    from public.stages as earlier
    where earlier.tournament_id = p_tournament_id
      and earlier.division_id = stage_division_id
      and earlier.stage_order = v_stage_order - 1;
    if not found or not private.stage_pairing_config_valid_v1(
      previous_format, previous_config, stage_format, stage_config,
      (
        select pg_catalog.count(*)::bigint
        from public.stage_entries as source_entry
        join public.stages as source_stage on source_stage.id = source_entry.stage_id
        where source_entry.tournament_id = p_tournament_id
          and source_entry.division_id = stage_division_id
          and source_stage.tournament_id = p_tournament_id
          and source_stage.division_id = stage_division_id
          and source_stage.stage_order = v_stage_order - 1
      )
    ) then
      return false;
    end if;
    return private.advancement_snapshot_valid_v1(
      p_tournament_id, p_stage_id, p_entries, '[]'::jsonb, p_snapshot
    );
  end if;

  if p_tournament_id is null or p_stage_id is null
     or p_snapshot is null or p_entries is null
     or pg_catalog.jsonb_typeof(p_snapshot) <> 'object'
     or pg_catalog.jsonb_typeof(p_entries) <> 'array'
     or pg_catalog.jsonb_typeof(p_snapshot -> 'version') <> 'number'
     or (p_snapshot ->> 'version')::numeric <> 1
     or pg_catalog.jsonb_typeof(p_snapshot -> 'inputTeamIds') <> 'array'
     or (p_snapshot ? 'adjusted'
       and (p_snapshot -> 'adjusted') is distinct from 'true'::jsonb) then
    return false;
  end if;

  select stage.format::text, stage.config, stage.division_id, stage.stage_order
  into stage_format, stage_config, stage_division_id, v_stage_order
  from public.stages as stage
  where stage.id = p_stage_id
    and stage.tournament_id = p_tournament_id;
  if not found then
    return false;
  end if;
  select earlier.format::text, earlier.config
  into previous_format, previous_config
  from public.stages as earlier
  where earlier.tournament_id = p_tournament_id
    and earlier.division_id = stage_division_id
    and earlier.stage_order = v_stage_order - 1;
  if not private.stage_pairing_config_valid_v1(
    previous_format, previous_config, stage_format, stage_config,
    (
      select pg_catalog.count(*)::bigint
      from public.stage_entries as source_entry
      join public.stages as source_stage on source_stage.id = source_entry.stage_id
      where source_entry.tournament_id = p_tournament_id
        and source_entry.division_id = stage_division_id
        and source_stage.tournament_id = p_tournament_id
        and source_stage.division_id = stage_division_id
        and source_stage.stage_order = v_stage_order - 1
    )
  ) then
    return false;
  end if;
  select (earlier.config ->> 'advanceCount')::integer
  into expected_entrant_count
  from public.stages as earlier
  where earlier.tournament_id = p_tournament_id
    and earlier.division_id = stage_division_id
    and earlier.stage_order < v_stage_order
  order by earlier.stage_order desc
  limit 1;
  if expected_entrant_count is null then
    select pg_catalog.count(*)::integer into expected_entrant_count
    from public.teams as team
    where team.tournament_id = p_tournament_id
      and team.division_id = stage_division_id;
  end if;
  -- A partial downstream roster still contains advancement placeholders. It
  -- must never acquire a draw, even if its known UUIDs form a valid subset.
  if not private.stage_draw_stage_eligible_v1(p_tournament_id, p_stage_id)
     or expected_entrant_count < 2
     or pg_catalog.jsonb_array_length(p_entries) <> expected_entrant_count then
    return false;
  end if;

  for entry_json in
    select item.value from pg_catalog.jsonb_array_elements(p_entries) as item(value)
  loop
    if pg_catalog.jsonb_typeof(entry_json) <> 'object'
       or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(entry_json)) <> 3
       or not (entry_json ?& array['team_id', 'group_no', 'seed_in_stage'])
       or pg_catalog.jsonb_typeof(entry_json -> 'team_id') <> 'string'
       or pg_catalog.jsonb_typeof(entry_json -> 'group_no') not in ('number', 'null')
       or pg_catalog.jsonb_typeof(entry_json -> 'seed_in_stage') not in ('number', 'null') then
      return false;
    end if;
    team_id := (entry_json ->> 'team_id')::uuid;
    if team_id = any(entry_ids)
       or not exists (
         select 1 from public.teams as team
         where team.id = team_id
           and team.tournament_id = p_tournament_id
           and team.division_id = stage_division_id
       ) then
      return false;
    end if;
    entry_ids := pg_catalog.array_append(entry_ids, team_id);
  end loop;

  for member_json in
    select item.value from pg_catalog.jsonb_array_elements(p_snapshot -> 'inputTeamIds') as item(value)
  loop
    if pg_catalog.jsonb_typeof(member_json) <> 'string'
       or member_json #>> '{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return false;
    end if;
    team_id := (member_json #>> '{}')::uuid;
    if team_id = any(input_ids) then
      return false;
    end if;
    input_ids := pg_catalog.array_append(input_ids, team_id);
  end loop;

  select coalesce(pg_catalog.array_agg(item.team_id order by item.team_id), array[]::uuid[])
  into sorted_entry_ids
  from pg_catalog.unnest(entry_ids) as item(team_id);
  -- inputTeamIds is part of the closed contract and must itself be sorted,
  -- while the separately stored bracket order may be any permutation.
  if input_ids is distinct from sorted_entry_ids then
    return false;
  end if;

  if stage_format = 'round_robin' then
    if (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_snapshot))
       <> 7 + (case when p_snapshot ? 'adjusted' then 1 else 0 end)
       or not (p_snapshot ?& array[
         'version', 'kind', 'method', 'sameUnit', 'groupCount', 'inputTeamIds', 'groups'
       ])
       or pg_catalog.jsonb_typeof(p_snapshot -> 'kind') <> 'string'
       or p_snapshot ->> 'kind' <> 'groups'
       or pg_catalog.jsonb_typeof(p_snapshot -> 'method') <> 'string'
       or p_snapshot ->> 'method' not in ('random', 'seed')
       or pg_catalog.jsonb_typeof(p_snapshot -> 'sameUnit') <> 'string'
       or p_snapshot ->> 'sameUnit' not in ('separate', 'allow')
       or pg_catalog.jsonb_typeof(p_snapshot -> 'groupCount') <> 'number'
       or (p_snapshot ->> 'groupCount')::numeric <> pg_catalog.trunc((p_snapshot ->> 'groupCount')::numeric)
       or (p_snapshot ->> 'groupCount')::numeric not between 1 and 32
       or pg_catalog.jsonb_typeof(p_snapshot -> 'groups') <> 'array'
       or not (stage_config ? 'groupCount')
       or pg_catalog.jsonb_typeof(stage_config -> 'groupCount') <> 'number'
       or (stage_config ->> 'groupCount')::numeric <> pg_catalog.trunc((stage_config ->> 'groupCount')::numeric)
       or (stage_config ->> 'groupCount')::numeric not between 1 and 32
       or (p_snapshot ->> 'groupCount')::numeric <> (stage_config ->> 'groupCount')::numeric
       or (stage_config ? 'groupMethod' and (
         pg_catalog.jsonb_typeof(stage_config -> 'groupMethod') <> 'string'
         or stage_config ->> 'groupMethod' not in ('random', 'seed')
       ))
       or (stage_config ? 'sameUnit' and (
         pg_catalog.jsonb_typeof(stage_config -> 'sameUnit') <> 'string'
         or stage_config ->> 'sameUnit' not in ('separate', 'allow')
       ))
       or p_snapshot ->> 'method' <> coalesce(stage_config ->> 'groupMethod', 'random')
       or p_snapshot ->> 'sameUnit' <> coalesce(stage_config ->> 'sameUnit', 'separate') then
      return false;
    end if;

    configured_group_count := (stage_config ->> 'groupCount')::integer;
    if pg_catalog.jsonb_array_length(p_snapshot -> 'groups') <> configured_group_count
       or configured_group_count < 1
       or configured_group_count::bigint * 2 > pg_catalog.cardinality(entry_ids) then
      return false;
    end if;

    for group_json in
      select item.value from pg_catalog.jsonb_array_elements(p_snapshot -> 'groups') as item(value)
    loop
      group_index := group_index + 1;
      if pg_catalog.jsonb_typeof(group_json) <> 'array'
         or pg_catalog.jsonb_array_length(group_json) < 2 then
        return false;
      end if;
      for member_json in
        select member.value from pg_catalog.jsonb_array_elements(group_json) as member(value)
      loop
        if pg_catalog.jsonb_typeof(member_json) <> 'string'
           or member_json #>> '{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          return false;
        end if;
        team_id := (member_json #>> '{}')::uuid;
        if team_id = any(seen_ids) or not team_id = any(input_ids)
           or not exists (
             select 1 from pg_catalog.jsonb_array_elements(p_entries) as entry(value)
             where (entry.value ->> 'team_id')::uuid = team_id
               and entry.value -> 'group_no' = pg_catalog.to_jsonb(group_index)
           ) then
          return false;
        end if;
        seen_ids := pg_catalog.array_append(seen_ids, team_id);
      end loop;
    end loop;
    if pg_catalog.cardinality(seen_ids) <> pg_catalog.cardinality(input_ids) then
      return false;
    end if;
    return true;
  end if;

  if stage_format = 'group_double_elim' then
    for member_json in
      select item.value from pg_catalog.jsonb_array_elements(p_snapshot -> 'inputTeamIds') as item(value)
    loop
      if pg_catalog.jsonb_typeof(member_json) <> 'string'
         or member_json #>> '{}' <> (member_json #>> '{}')::uuid::text then
        return false;
      end if;
    end loop;

    if (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_snapshot))
       <> 8 + (case when p_snapshot ? 'adjusted' then 1 else 0 end)
       or not (p_snapshot ?& array[
         'version', 'kind', 'method', 'sameUnit', 'groupCount', 'inputTeamIds',
         'groups', 'bracketOrders'
       ])
       or pg_catalog.jsonb_typeof(p_snapshot -> 'kind') <> 'string'
       or p_snapshot ->> 'kind' <> 'group_double_elim'
       or pg_catalog.jsonb_typeof(p_snapshot -> 'method') <> 'string'
       or p_snapshot ->> 'method' not in ('random', 'seed')
       or pg_catalog.jsonb_typeof(p_snapshot -> 'sameUnit') <> 'string'
       or p_snapshot ->> 'sameUnit' not in ('separate', 'allow')
       or pg_catalog.jsonb_typeof(p_snapshot -> 'groupCount') <> 'number'
       or (p_snapshot ->> 'groupCount')::numeric <> pg_catalog.trunc((p_snapshot ->> 'groupCount')::numeric)
       or (p_snapshot ->> 'groupCount')::numeric not between 2 and 32
       or pg_catalog.jsonb_typeof(p_snapshot -> 'groups') <> 'array'
       or pg_catalog.jsonb_typeof(p_snapshot -> 'bracketOrders') <> 'array'
       or pg_catalog.jsonb_array_length(p_snapshot -> 'groups') <> (p_snapshot ->> 'groupCount')::integer
       or pg_catalog.jsonb_array_length(p_snapshot -> 'bracketOrders') <> (p_snapshot ->> 'groupCount')::integer
       or pg_catalog.jsonb_typeof(stage_config) <> 'object'
       or not (stage_config ?& array[
         'groupCount', 'groupMethod', 'sameUnit', 'placementScope',
         'placementRule', 'tieMode'
       ])
       or stage_config ? 'grandFinal'
       or pg_catalog.jsonb_typeof(stage_config -> 'groupCount') <> 'number'
       or (stage_config ->> 'groupCount')::numeric <> pg_catalog.trunc((stage_config ->> 'groupCount')::numeric)
       or (stage_config ->> 'groupCount')::numeric not between 2 and 32
       or (stage_config ->> 'groupCount')::numeric <> (p_snapshot ->> 'groupCount')::numeric
       or pg_catalog.jsonb_typeof(stage_config -> 'groupMethod') <> 'string'
       or stage_config ->> 'groupMethod' not in ('random', 'seed')
       or pg_catalog.jsonb_typeof(stage_config -> 'sameUnit') <> 'string'
       or stage_config ->> 'sameUnit' not in ('separate', 'allow')
       or p_snapshot ->> 'method' <> stage_config ->> 'groupMethod'
       or p_snapshot ->> 'sameUnit' <> stage_config ->> 'sameUnit'
       or pg_catalog.jsonb_typeof(stage_config -> 'placementRule') <> 'string'
       or stage_config ->> 'placementRule' <> 'band'
       or pg_catalog.jsonb_typeof(stage_config -> 'tieMode') <> 'string'
       or stage_config ->> 'tieMode' not in ('playoff', 'tie')
       or not private.stage_plan_json_integer_v1(stage_config -> 'placementScope', 1, 8)
       or (stage_config ? 'pairingRule' and (
         pg_catalog.jsonb_typeof(stage_config -> 'pairingRule') <> 'string'
         or stage_config ->> 'pairingRule' <> 'avoid-v1'
       )) then
      return false;
    end if;

    configured_group_count := (stage_config ->> 'groupCount')::integer;
    if configured_group_count::bigint * 2 > pg_catalog.cardinality(entry_ids) then
      return false;
    end if;

    seed_index := 0;
    for group_json in
      select item.value from pg_catalog.jsonb_array_elements(p_snapshot -> 'groups') as item(value)
    loop
      group_index := group_index + 1;
      bracket_order_json := p_snapshot -> 'bracketOrders' -> (group_index - 1);
      if pg_catalog.jsonb_typeof(group_json) <> 'array'
         or pg_catalog.jsonb_array_length(group_json) < 2
         or pg_catalog.jsonb_typeof(bracket_order_json) <> 'array'
         or pg_catalog.jsonb_array_length(bracket_order_json) <> pg_catalog.jsonb_array_length(group_json)
         or (stage_config ->> 'placementScope')::integer > pg_catalog.jsonb_array_length(group_json) then
        return false;
      end if;

      group_ids := array[]::uuid[];
      for member_json in
        select member.value from pg_catalog.jsonb_array_elements(group_json) as member(value)
      loop
        if pg_catalog.jsonb_typeof(member_json) <> 'string'
           or member_json #>> '{}' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          return false;
        end if;
        team_id := (member_json #>> '{}')::uuid;
        if member_json #>> '{}' <> team_id::text
           or team_id = any(seen_ids) or not team_id = any(input_ids)
           or not exists (
             select 1 from pg_catalog.jsonb_array_elements(p_entries) as entry(value)
             where (entry.value ->> 'team_id')::uuid = team_id
               and entry.value -> 'group_no' = pg_catalog.to_jsonb(group_index)
           ) then
          return false;
        end if;
        seen_ids := pg_catalog.array_append(seen_ids, team_id);
        group_ids := pg_catalog.array_append(group_ids, team_id);
      end loop;

      bracket_ids := array[]::uuid[];
      for ordered_member in
        select member.value, member.ordinality
        from pg_catalog.jsonb_array_elements(bracket_order_json)
          with ordinality as member(value, ordinality)
      loop
        if pg_catalog.jsonb_typeof(ordered_member.value) <> 'string'
           or ordered_member.value #>> '{}' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          return false;
        end if;
        team_id := (ordered_member.value #>> '{}')::uuid;
        if ordered_member.value #>> '{}' <> team_id::text
           or team_id = any(bracket_ids) or not team_id = any(group_ids)
           or not exists (
             select 1 from pg_catalog.jsonb_array_elements(p_entries) as entry(value)
             where (entry.value ->> 'team_id')::uuid = team_id
               and entry.value -> 'group_no' = pg_catalog.to_jsonb(group_index)
               and entry.value -> 'seed_in_stage' = pg_catalog.to_jsonb(seed_index + ordered_member.ordinality)
           ) then
          return false;
        end if;
        bracket_ids := pg_catalog.array_append(bracket_ids, team_id);
      end loop;
      if pg_catalog.cardinality(bracket_ids) <> pg_catalog.cardinality(group_ids) then
        return false;
      end if;
      seed_index := seed_index + pg_catalog.cardinality(bracket_ids);
    end loop;

    if pg_catalog.cardinality(seen_ids) <> pg_catalog.cardinality(input_ids) then
      return false;
    end if;
    return true;
  end if;

  if stage_format in ('single_elim', 'double_elim') then
    if (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_snapshot))
       <> 4 + (case when p_snapshot ? 'adjusted' then 1 else 0 end)
       or not (p_snapshot ?& array['version', 'kind', 'inputTeamIds', 'order'])
       or pg_catalog.jsonb_typeof(p_snapshot -> 'kind') <> 'string'
       or p_snapshot ->> 'kind' <> 'bracket'
       or pg_catalog.jsonb_typeof(p_snapshot -> 'order') <> 'array'
       or pg_catalog.jsonb_array_length(p_snapshot -> 'order') <> pg_catalog.cardinality(input_ids) then
      return false;
    end if;
    for entry_json in
      select item.value from pg_catalog.jsonb_array_elements(p_entries) as item(value)
    loop
      if entry_json -> 'group_no' <> 'null'::jsonb then
        return false;
      end if;
    end loop;
    for member_json in
      select item.value from pg_catalog.jsonb_array_elements(p_snapshot -> 'order') as item(value)
    loop
      if pg_catalog.jsonb_typeof(member_json) <> 'string'
         or member_json #>> '{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        return false;
      end if;
      team_id := (member_json #>> '{}')::uuid;
      if team_id = any(seen_ids) or not team_id = any(input_ids) then
        return false;
      end if;
      seen_ids := pg_catalog.array_append(seen_ids, team_id);
    end loop;
    return pg_catalog.cardinality(seen_ids) = pg_catalog.cardinality(input_ids);
  end if;

  return false;
exception
  when others then
    return false;
end;
$$;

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

create function private.stage_draw_adjustment_shape_matches_v1(
  p_previous_snapshot jsonb,
  p_snapshot jsonb
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  group_index integer;
  group_count integer;
begin
  if p_previous_snapshot is null or p_snapshot is null
     or pg_catalog.jsonb_typeof(p_previous_snapshot) is distinct from 'object'
     or pg_catalog.jsonb_typeof(p_snapshot) is distinct from 'object'
     or (p_snapshot -> 'adjusted') is distinct from 'true'::jsonb
     or p_previous_snapshot ->> 'kind' is distinct from p_snapshot ->> 'kind' then
    return false;
  end if;

  case p_snapshot ->> 'kind'
    when 'groups' then
      if pg_catalog.jsonb_typeof(p_previous_snapshot -> 'groups') is distinct from 'array'
         or pg_catalog.jsonb_typeof(p_snapshot -> 'groups') is distinct from 'array'
         or pg_catalog.jsonb_array_length(p_previous_snapshot -> 'groups')
              <> pg_catalog.jsonb_array_length(p_snapshot -> 'groups') then
        return false;
      end if;
      group_count := pg_catalog.jsonb_array_length(p_snapshot -> 'groups');
      if group_count < 1 then
        return false;
      end if;
      for group_index in 0..group_count - 1 loop
        if pg_catalog.jsonb_typeof(p_previous_snapshot -> 'groups' -> group_index)
             is distinct from 'array'
           or pg_catalog.jsonb_typeof(p_snapshot -> 'groups' -> group_index)
             is distinct from 'array'
           or pg_catalog.jsonb_array_length(
                p_previous_snapshot -> 'groups' -> group_index
              ) <> pg_catalog.jsonb_array_length(
                p_snapshot -> 'groups' -> group_index
              ) then
          return false;
        end if;
      end loop;
      return true;

    when 'bracket' then
      if pg_catalog.jsonb_typeof(p_previous_snapshot -> 'order') is distinct from 'array'
         or pg_catalog.jsonb_typeof(p_snapshot -> 'order') is distinct from 'array' then
        return false;
      end if;
      return pg_catalog.jsonb_array_length(p_previous_snapshot -> 'order')
        = pg_catalog.jsonb_array_length(p_snapshot -> 'order');

    when 'group_double_elim' then
      if pg_catalog.jsonb_typeof(p_previous_snapshot -> 'groups') is distinct from 'array'
         or pg_catalog.jsonb_typeof(p_snapshot -> 'groups') is distinct from 'array'
         or pg_catalog.jsonb_typeof(p_previous_snapshot -> 'bracketOrders') is distinct from 'array'
         or pg_catalog.jsonb_typeof(p_snapshot -> 'bracketOrders') is distinct from 'array'
         or pg_catalog.jsonb_array_length(p_previous_snapshot -> 'groups')
              <> pg_catalog.jsonb_array_length(p_snapshot -> 'groups')
         or pg_catalog.jsonb_array_length(p_previous_snapshot -> 'bracketOrders')
              <> pg_catalog.jsonb_array_length(p_snapshot -> 'bracketOrders')
         or pg_catalog.jsonb_array_length(p_previous_snapshot -> 'groups')
              <> pg_catalog.jsonb_array_length(p_previous_snapshot -> 'bracketOrders')
         or pg_catalog.jsonb_array_length(p_snapshot -> 'groups')
              <> pg_catalog.jsonb_array_length(p_snapshot -> 'bracketOrders') then
        return false;
      end if;
      group_count := pg_catalog.jsonb_array_length(p_snapshot -> 'groups');
      if group_count < 1 then
        return false;
      end if;
      for group_index in 0..group_count - 1 loop
        if pg_catalog.jsonb_typeof(p_previous_snapshot -> 'groups' -> group_index)
             is distinct from 'array'
           or pg_catalog.jsonb_typeof(p_snapshot -> 'groups' -> group_index)
             is distinct from 'array'
           or pg_catalog.jsonb_array_length(
                p_previous_snapshot -> 'groups' -> group_index
              ) <> pg_catalog.jsonb_array_length(
                p_snapshot -> 'groups' -> group_index
              )
           or pg_catalog.jsonb_typeof(
                p_previous_snapshot -> 'bracketOrders' -> group_index
              ) is distinct from 'array'
           or pg_catalog.jsonb_typeof(
                p_snapshot -> 'bracketOrders' -> group_index
              ) is distinct from 'array'
           or pg_catalog.jsonb_array_length(
                p_previous_snapshot -> 'bracketOrders' -> group_index
              ) <> pg_catalog.jsonb_array_length(
                p_snapshot -> 'bracketOrders' -> group_index
              ) then
          return false;
        end if;
      end loop;
      return true;

    else
      return false;
  end case;
exception
  when others then
    return false;
end;
$$;

revoke all on function private.stage_draw_adjustment_shape_matches_v1(jsonb,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.stage_draw_adjustment_shape_matches_v1(jsonb,jsonb)
  to postgres;

create or replace function public.redraw_stage_v1(
  p_tournament_id uuid,
  p_stage_id uuid,
  p_expected_revision bigint,
  p_reason text,
  p_snapshot jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  current_revision bigint;
  next_revision bigint;
  marker text;
  target_division_id uuid;
  target_stage_order integer;
  target_stage_name text;
  affected_stage_ids uuid[];
  previous_version integer;
  next_version integer;
  previous_snapshot jsonb;
  target_entries jsonb;
  next_entries jsonb;
  trimmed_reason text;
begin
  -- Reject a non-owner before it can queue behind an owner's advisory lock.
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

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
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
  where tournament.id = p_tournament_id
    and tournament.owner_id = (select auth.uid());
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
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and (tournament.is_public or tournament.published_at is not null)
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'tournament_published'
    );
  end if;

  trimmed_reason := case
    when p_reason is null then null
    else pg_catalog.btrim(p_reason, E' \t\n\r\f\013')
  end;
  if trimmed_reason is null
     or pg_catalog.char_length(trimmed_reason) not between 1 and 200 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_reason'
    );
  end if;

  if p_snapshot is null
     or pg_catalog.jsonb_typeof(p_snapshot) <> 'object'
     or pg_catalog.octet_length(p_snapshot::text) > 1048576 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  select stage.division_id, stage.stage_order, stage.name
  into target_division_id, target_stage_order, target_stage_name
  from public.stages as stage
  where stage.id = p_stage_id
    and stage.tournament_id = p_tournament_id;
  if not found then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;
  if not private.stage_draw_stage_eligible_v1(p_tournament_id, p_stage_id) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  select pg_catalog.array_agg(stage.id order by stage.stage_order)
  into affected_stage_ids
  from public.stages as stage
  where stage.tournament_id = p_tournament_id
    and stage.division_id = target_division_id
    and stage.stage_order >= target_stage_order;

  if exists (
    select 1
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.stage_id = any(affected_stage_ids)
      and (
        match.score_a is not null
        or match.score_b is not null
        or match.end_scores is not null
        or match.status in (
          'playing'::public.match_status,
          'done'::public.match_status
        )
      )
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'affected_results'
    );
  end if;

  select draw.version, draw.snapshot
  into previous_version, previous_snapshot
  from public.stage_draws as draw
  where draw.stage_id = p_stage_id
    and draw.is_current;
  if not found then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'draw_not_found'
    );
  end if;

  if previous_version = 2147483647 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'version_exhausted'
    );
  end if;
  next_version := previous_version + 1;

  if private.stage_draw_inputs_v1(previous_snapshot)
       is distinct from private.stage_draw_inputs_v1(p_snapshot) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'team_id', entry.team_id,
        'group_no', entry.group_no,
        'seed_in_stage', entry.seed_in_stage
      ) order by entry.team_id
    ),
    '[]'::jsonb
  )
  into target_entries
  from public.stage_entries as entry
  where entry.tournament_id = p_tournament_id
    and entry.division_id = target_division_id
    and entry.stage_id = p_stage_id;

  -- Cancellation deliberately removes stage_entries. The current committed
  -- snapshot remains the trusted entrant set for an immediate post-cancel
  -- redraw; the redraw changes only the result, never its declared inputs.
  if pg_catalog.jsonb_array_length(target_entries) = 0 then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'team_id', member.value,
          'group_no', null,
          'seed_in_stage', null
        ) order by member.value
      ),
      '[]'::jsonb
    )
    into target_entries
    from pg_catalog.jsonb_array_elements_text(previous_snapshot -> 'inputTeamIds')
      as member(value);
  end if;

  begin
    if pg_catalog.jsonb_typeof(p_snapshot) = 'object'
       and p_snapshot ->> 'kind' = 'groups' then
      select coalesce(
        pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'team_id', entry.value ->> 'team_id',
            'group_no', (
              select group_row.ordinality::integer
              from pg_catalog.jsonb_array_elements(p_snapshot -> 'groups')
                with ordinality as group_row(value, ordinality)
              cross join lateral pg_catalog.jsonb_array_elements_text(group_row.value)
                as member(team_id)
              where member.team_id = entry.value ->> 'team_id'
            ),
            'seed_in_stage', entry.value -> 'seed_in_stage'
          ) order by entry.value ->> 'team_id'
        ),
        '[]'::jsonb
      )
      into next_entries
      from pg_catalog.jsonb_array_elements(target_entries) as entry(value);
    elsif pg_catalog.jsonb_typeof(p_snapshot) = 'object'
       and p_snapshot ->> 'kind' = 'group_double_elim' then
      select coalesce(
        pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'team_id', entry.value ->> 'team_id',
            'group_no', group_row.ordinality,
            'seed_in_stage',
              coalesce((
                select pg_catalog.sum(pg_catalog.jsonb_array_length(previous_order.value))
                from pg_catalog.jsonb_array_elements(p_snapshot -> 'bracketOrders')
                  with ordinality as previous_order(value, ordinality)
                where previous_order.ordinality < group_row.ordinality
              ), 0)
              + (
                select ordered_member.ordinality
                from pg_catalog.jsonb_array_elements_text(
                  p_snapshot -> 'bracketOrders' -> (group_row.ordinality::integer - 1)
                ) with ordinality as ordered_member(team_id, ordinality)
                where ordered_member.team_id = entry.value ->> 'team_id'
              )
          ) order by group_row.ordinality
        ),
        '[]'::jsonb
      )
      into next_entries
      from pg_catalog.jsonb_array_elements(target_entries) as entry(value)
      cross join lateral pg_catalog.jsonb_array_elements(p_snapshot -> 'groups')
        with ordinality as group_row(value, ordinality)
      cross join lateral pg_catalog.jsonb_array_elements_text(group_row.value)
        as group_member(team_id)
      where group_member.team_id = entry.value ->> 'team_id';
    else
      next_entries := target_entries;
    end if;
  exception
    when others then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
  end;

  if not private.stage_draw_snapshot_valid_v1(
    p_tournament_id, p_stage_id, p_snapshot, next_entries
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  if p_snapshot -> 'adjusted' = 'true'::jsonb
     and not private.stage_draw_adjustment_shape_matches_v1(
       previous_snapshot, p_snapshot
     ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  delete from public.matches as match
  where match.tournament_id = p_tournament_id
    and match.stage_id = any(affected_stage_ids);

  delete from public.stage_entries as entry
  where entry.tournament_id = p_tournament_id
    and entry.stage_id = any(affected_stage_ids);

  update public.stage_draws as draw
  set is_current = false
  where draw.stage_id = p_stage_id
    and draw.is_current;

  -- A downstream draw may have been saved after its winners became known.
  -- Once this upstream draw changes, its entrants are no longer established.
  with invalidated as (
    update public.stage_draws as draw
    set is_current = false
    where draw.tournament_id = p_tournament_id
      and draw.stage_id = any(affected_stage_ids)
      and draw.stage_id <> p_stage_id
      and draw.is_current
    returning draw.stage_id, draw.version, draw.snapshot
  )
  insert into public.stage_draw_audits (
    stage_id, tournament_id, stage_name, actor, reason, prev_version, next_version,
    prev_groups, next_groups
  )
  select
    invalidated.stage_id, p_tournament_id, stage.name, (select auth.uid()),
    trimmed_reason, invalidated.version, null,
    private.stage_draw_output_v1(invalidated.snapshot), null
  from invalidated
  join public.stages as stage on stage.id = invalidated.stage_id;

  insert into public.stage_draws (
    tournament_id, division_id, stage_id, version, is_current,
    snapshot, created_by
  ) values (
    p_tournament_id, target_division_id, p_stage_id, next_version, true,
    p_snapshot, (select auth.uid())
  );

  insert into public.stage_draw_audits (
    stage_id, tournament_id, stage_name, actor, reason, prev_version, next_version,
    prev_groups, next_groups
  ) values (
    p_stage_id,
    p_tournament_id,
    target_stage_name,
    (select auth.uid()),
    trimmed_reason,
    previous_version,
    next_version,
    private.stage_draw_output_v1(previous_snapshot),
    private.stage_draw_output_v1(p_snapshot)
  );

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'code', 'redrawn',
    'revision', next_revision,
    'stage_id', p_stage_id,
    'draw_version', next_version,
    'snapshot', p_snapshot
  );
end;
$$;
