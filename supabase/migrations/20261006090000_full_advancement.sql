-- Full advancement: a stage may advance every one of its own entrants
-- (advanceCount = this stage's entrant count). Fixes the round robin / Swiss
-- rejection from replace_division_stage_plan_v1 and change_stage_structure
-- (2 <= next < current became 2 <= next <= current) and extends the same rule
-- to elimination and group double-elimination stages. The validators only
-- relax; no stored row changes. Function bodies below start from their latest
-- definitions (cited per function).

-- Latest: 20260928100000_advancement_pairing.sql (3-arg version).
-- The 4-arg version knows the stage's entrant count so it can recognise full
-- advancement; a null count keeps the old behaviour exactly.
create function private.stage_structure_change_config_valid_v1(
  p_format text,
  p_config jsonb,
  p_is_last_stage boolean,
  p_stage_entrant_count bigint
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  time_config jsonb;
  time_mode text;
  advance_count integer;
  group_count integer;
  next_stage_entrant_count bigint;
  full_advancement boolean := false;
begin
  if p_format is null
     or p_format not in ('round_robin', 'swiss', 'single_elim', 'double_elim', 'group_double_elim')
     or p_is_last_stage is null
     or p_config is null
     or pg_catalog.jsonb_typeof(p_config) <> 'object' then
    return false;
  end if;

  if not (p_config ?& array['format', 'pointsToWin', 'time', 'advanceCount'])
     or pg_catalog.jsonb_typeof(p_config -> 'format') <> 'string'
     or p_config ->> 'format' <> p_format
     or not private.stage_plan_json_integer_v1(p_config -> 'pointsToWin', 1, 99)
     or pg_catalog.jsonb_typeof(p_config -> 'time') <> 'object'
     or not (p_config -> 'time' ?& array['mode', 'bufferMinutes'])
     or not private.stage_plan_json_integer_v1(
       p_config -> 'time' -> 'bufferMinutes', 0, 120
     ) then
    return false;
  end if;

  if p_format = 'group_double_elim' then
    if exists (
         select 1 from pg_catalog.jsonb_object_keys(p_config) as item(key)
         where item.key not in (
           'format', 'pointsToWin', 'time', 'advanceCount', 'groupCount',
           'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule'
         )
       )
       or p_config ? 'grandFinal'
       or (p_config ? 'pairingRule' and (
         pg_catalog.jsonb_typeof(p_config -> 'pairingRule') <> 'string'
         or p_config ->> 'pairingRule' <> 'avoid-v1'
         or p_config ? 'byeRule'
       )) then
      return false;
    end if;
  else
  if exists (
       select 1 from pg_catalog.jsonb_object_keys(p_config) as item(key)
       where item.key not in (
         'format', 'pointsToWin', 'time', 'advanceCount', 'groupCount',
         'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule'
       )
     )
     or (p_config ? 'pairingRule' and (
       pg_catalog.jsonb_typeof(p_config -> 'pairingRule') <> 'string'
       or p_config ->> 'pairingRule' not in ('avoid-v1', 'crossover-v1', 'draw-v1')
       or (p_config ->> 'pairingRule' in ('crossover-v1', 'draw-v1')
         and p_format not in ('single_elim', 'double_elim'))
     ))
     or (p_config ? 'byeRule' and (
       pg_catalog.jsonb_typeof(p_config -> 'byeRule') <> 'string'
       or p_config ->> 'byeRule' not in ('draw', 'fill-best-next')
       or p_config ->> 'pairingRule' is distinct from 'draw-v1'
     ))
     or (p_config ? 'placementRule' and (
       p_format <> 'double_elim'
       or pg_catalog.jsonb_typeof(p_config -> 'placementRule') <> 'string'
       or p_config ->> 'placementRule' <> 'band'
     ))
     or (p_config ? 'tieMode' and (
       p_format not in ('single_elim', 'double_elim')
       or pg_catalog.jsonb_typeof(p_config -> 'tieMode') <> 'string'
       or p_config ->> 'tieMode' not in ('playoff', 'tie')
     ))
     or (p_config ? 'groupMethod' and (
       p_format <> 'round_robin'
       or pg_catalog.jsonb_typeof(p_config -> 'groupMethod') <> 'string'
       or p_config ->> 'groupMethod' not in ('random', 'seed')
     ))
     or (p_config ? 'sameUnit' and (
       p_format <> 'round_robin'
       or pg_catalog.jsonb_typeof(p_config -> 'sameUnit') <> 'string'
       or p_config ->> 'sameUnit' not in ('separate', 'allow')
     ))
     or (p_format = 'double_elim'
       and p_config ->> 'tieMode' = 'tie'
       and p_config ->> 'placementRule' is distinct from 'band') then
    return false;
  end if;
  end if;

  if (p_format = 'round_robin' and (
        not (p_config ? 'groupCount')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config)) <> 5
            + (case when p_config ? 'pairingRule' then 1 else 0 end)
            + (case when p_config ? 'groupMethod' then 1 else 0 end)
            + (case when p_config ? 'sameUnit' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'groupCount', 1, 32)
      ))
     or (p_format = 'swiss' and (
        not (p_config ? 'roundCount')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config))
             <> 5 + (case when p_config ? 'pairingRule' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'roundCount', 1, 32)
      ))
     or (p_format = 'single_elim' and (
        not (p_config ? 'placementScope')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config))
         <> 5
               + (case when p_config ? 'pairingRule' then 1 else 0 end)
               + (case when p_config ? 'byeRule' then 1 else 0 end)
               + (case when p_config ? 'tieMode' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'placementScope', 1, 8)
      ))
     or (p_format = 'double_elim' and (
        not (p_config ?& array['grandFinal', 'placementScope'])
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config))
         <> 6
               + (case when p_config ? 'placementRule' then 1 else 0 end)
               + (case when p_config ? 'pairingRule' then 1 else 0 end)
               + (case when p_config ? 'byeRule' then 1 else 0 end)
               + (case when p_config ? 'tieMode' then 1 else 0 end)
        or pg_catalog.jsonb_typeof(p_config -> 'grandFinal') <> 'string'
        or p_config ->> 'grandFinal' not in ('none', 'single', 'reset')
        or not private.stage_plan_json_integer_v1(
          p_config -> 'placementScope',
          case when p_config ->> 'placementRule' = 'band' then 1 else 2 end,
          8
        )
        or (p_config ->> 'placementRule' is distinct from 'band'
          and p_config ->> 'placementScope' not in ('2', '4', '8'))
      ))
     or (p_format = 'group_double_elim' and (
        not (p_config ?& array[
          'groupCount', 'groupMethod', 'sameUnit', 'placementScope',
          'placementRule', 'tieMode'
        ])
        or p_config ? 'grandFinal'
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config))
             <> 10 + (case when p_config ? 'pairingRule' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'groupCount', 2, 32)
        or not private.stage_plan_json_integer_v1(p_config -> 'placementScope', 1, 8)
        or pg_catalog.jsonb_typeof(p_config -> 'placementRule') <> 'string'
        or p_config ->> 'placementRule' <> 'band'
        or pg_catalog.jsonb_typeof(p_config -> 'tieMode') <> 'string'
        or p_config ->> 'tieMode' not in ('playoff', 'tie')
        or pg_catalog.jsonb_typeof(p_config -> 'groupMethod') <> 'string'
        or p_config ->> 'groupMethod' not in ('random', 'seed')
        or pg_catalog.jsonb_typeof(p_config -> 'sameUnit') <> 'string'
        or p_config ->> 'sameUnit' not in ('separate', 'allow')
      )) then
    return false;
  end if;

  if p_config -> 'advanceCount' <> 'null'::jsonb
     and not private.stage_plan_json_integer_v1(
       p_config -> 'advanceCount',
       2,
       200
     ) then
    return false;
  end if;

  -- Every entrant advances. Needs no cut: elimination skips the placementScope
  -- cap (double elimination needs band placements to rank every loser) and
  -- group double elimination skips the equal-per-group split.
  if p_stage_entrant_count is not null
     and p_config -> 'advanceCount' <> 'null'::jsonb
     and (p_config ->> 'advanceCount')::integer = p_stage_entrant_count then
    full_advancement := true;
  end if;

  if full_advancement
     and p_format = 'double_elim'
     and p_config ->> 'placementRule' is distinct from 'band' then
    return false;
  end if;

  if p_format = 'group_double_elim' then
    group_count := (p_config ->> 'groupCount')::integer;
    if p_config -> 'advanceCount' <> 'null'::jsonb and not full_advancement then
      advance_count := (p_config ->> 'advanceCount')::integer;
      if advance_count % group_count <> 0
         or advance_count / group_count > (p_config ->> 'placementScope')::integer then
        return false;
      end if;
    end if;
  end if;

  if (p_is_last_stage and p_config -> 'advanceCount' <> 'null'::jsonb)
     or (p_format = 'group_double_elim' and p_is_last_stage)
     or (not p_is_last_stage and p_config -> 'advanceCount' = 'null'::jsonb)
     or (
       p_format = 'single_elim'
       and (p_config ->> 'placementScope')::numeric::integer = 1
       and not p_is_last_stage
     )
     or (
       p_format in ('single_elim', 'double_elim')
       and not full_advancement
       and p_config -> 'advanceCount' <> 'null'::jsonb
       and (p_config ->> 'advanceCount')::numeric::integer
           > (p_config ->> 'placementScope')::numeric::integer
     ) then
    return false;
  end if;

  if not p_is_last_stage then
    advance_count := (p_config ->> 'advanceCount')::numeric::integer;
    next_stage_entrant_count := advance_count;

    if next_stage_entrant_count < 2 then
      return false;
    end if;
  end if;

  time_config := p_config -> 'time';
  if pg_catalog.jsonb_typeof(time_config -> 'mode') <> 'string'
     or time_config ->> 'mode' not in ('timed', 'ends', 'open') then
    return false;
  end if;

  time_mode := time_config ->> 'mode';
  if (time_mode in ('timed', 'open') and (
        not (time_config ? 'minutes')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(time_config)) <> 3
        or not private.stage_plan_json_integer_v1(time_config -> 'minutes', 1, 600)
      ))
     or (time_mode = 'ends' and (
        not (time_config ?& array['endsLimit', 'minutesPerEnd'])
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(time_config)) <> 4
        or not private.stage_plan_json_integer_v1(time_config -> 'endsLimit', 1, 21)
        or not private.stage_plan_json_integer_v1(time_config -> 'minutesPerEnd', 1, 60)
      )) then
    return false;
  end if;

  return true;
exception
  when others then
    return false;
end;
$$;

-- The 3-arg signature stays (pgTAP files and older callers pin it) and keeps
-- today's behaviour: without an entrant count full advancement is not known.
create or replace function private.stage_structure_change_config_valid_v1(
  p_format text,
  p_config jsonb,
  p_is_last_stage boolean
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  return private.stage_structure_change_config_valid_v1(
    p_format, p_config, p_is_last_stage, null::bigint
  );
end;
$$;

revoke execute on function private.stage_structure_change_config_valid_v1(text,jsonb,boolean,bigint)
  from public, anon, authenticated, service_role;

-- Tie boundary v2. v1 stays untouched. Full advancement never cuts a tie band,
-- so only the group shape is checked; everything else is v1.
create function private.stage_group_double_elim_tie_boundary_valid_v2(
  p_config jsonb,
  p_entrant_count bigint
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  group_count integer;
  placement_scope integer;
begin
  if p_config is null
     or pg_catalog.jsonb_typeof(p_config) <> 'object'
     or p_entrant_count is null
     or p_entrant_count < 4 then
    return false;
  end if;

  if p_config -> 'advanceCount' <> 'null'::jsonb
     and private.stage_plan_json_integer_v1(p_config -> 'advanceCount', 2, 200)
     and (p_config ->> 'advanceCount')::integer = p_entrant_count then
    if private.stage_structure_change_config_valid_v1(
         'group_double_elim', p_config, false, p_entrant_count
       ) is distinct from true then
      return false;
    end if;
    group_count := (p_config ->> 'groupCount')::integer;
    placement_scope := (p_config ->> 'placementScope')::integer;
    return group_count between 2 and 32
      and group_count::bigint * 2 <= p_entrant_count
      and placement_scope <= (p_entrant_count / group_count)::integer;
  end if;

  return private.stage_group_double_elim_tie_boundary_valid_v1(
    p_config, p_entrant_count
  );
exception
  when others then
    return false;
end;
$$;

revoke execute on function private.stage_group_double_elim_tie_boundary_valid_v2(jsonb,bigint)
  from public, anon, authenticated, service_role;

-- Latest: 20260927120000_group_double_elim_later_stage.sql.
create or replace function private.group_double_elim_entries_snapshot_v1(
  p_config jsonb,
  p_entries jsonb,
  p_expected_entrant_count bigint
)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  group_count integer;
  entrant_count integer;
  group_no integer;
  seed_no integer;
  member_id text;
  group_sizes integer[];
  group_members jsonb[];
  team_ids text[] := array[]::text[];
  seed_numbers integer[] := array[]::integer[];
  sorted_seed_numbers integer[];
  expected_seed_numbers integer[];
  input_team_ids jsonb;
  groups_json jsonb := '[]'::jsonb;
  group_json jsonb;
  entry_json jsonb;
  remainder integer;
begin
  if p_config is null
     or p_entries is null
     or pg_catalog.jsonb_typeof(p_config) <> 'object'
     or pg_catalog.jsonb_typeof(p_entries) <> 'array'
     or p_expected_entrant_count is null
     or p_expected_entrant_count < 4
     or p_expected_entrant_count > 8192
     or not private.stage_plan_json_integer_v1(p_config -> 'groupCount', 2, 32)
     or private.stage_structure_change_config_valid_v1(
       'group_double_elim', p_config, false, p_expected_entrant_count
     ) is distinct from true
     or not private.stage_group_double_elim_tie_boundary_valid_v2(
       p_config, p_expected_entrant_count
     ) then
    return null;
  end if;

  group_count := (p_config ->> 'groupCount')::integer;
  entrant_count := p_expected_entrant_count::integer;
  if entrant_count < group_count * 2
     or entrant_count > group_count * 256
     or pg_catalog.jsonb_array_length(p_entries) <> entrant_count then
    return null;
  end if;

  group_sizes := pg_catalog.array_fill(0, array[group_count]);
  group_members := pg_catalog.array_fill('[]'::jsonb, array[group_count]);

  for entry_json in
    select item.value
    from pg_catalog.jsonb_array_elements(p_entries) as item(value)
  loop
    if pg_catalog.jsonb_typeof(entry_json) <> 'object'
       or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(entry_json)) <> 3
       or not (entry_json ?& array['team_id', 'group_no', 'seed_in_stage'])
       or pg_catalog.jsonb_typeof(entry_json -> 'team_id') <> 'string'
       or pg_catalog.jsonb_typeof(entry_json -> 'group_no') <> 'number'
       or pg_catalog.jsonb_typeof(entry_json -> 'seed_in_stage') <> 'number'
       or (entry_json ->> 'group_no')::numeric <> pg_catalog.trunc(
         (entry_json ->> 'group_no')::numeric
       )
       or (entry_json ->> 'group_no')::numeric not between 1 and group_count
       or (entry_json ->> 'seed_in_stage')::numeric <> pg_catalog.trunc(
         (entry_json ->> 'seed_in_stage')::numeric
       )
       or (entry_json ->> 'seed_in_stage')::numeric not between 1 and entrant_count then
      return null;
    end if;

    member_id := entry_json ->> 'team_id';
    if member_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or member_id <> member_id::uuid::text
       or member_id = any(team_ids) then
      return null;
    end if;

    group_no := (entry_json ->> 'group_no')::integer;
    seed_no := (entry_json ->> 'seed_in_stage')::integer;
    if seed_no = any(seed_numbers) then
      return null;
    end if;

    team_ids := pg_catalog.array_append(team_ids, member_id);
    seed_numbers := pg_catalog.array_append(seed_numbers, seed_no);
    group_sizes[group_no] := group_sizes[group_no] + 1;
  end loop;

  select pg_catalog.array_agg(item.seed_no order by item.seed_no)
  into sorted_seed_numbers
  from pg_catalog.unnest(seed_numbers) as item(seed_no);
  select pg_catalog.array_agg(item.seed_no order by item.seed_no)
  into expected_seed_numbers
  from pg_catalog.generate_series(1, entrant_count) as item(seed_no);
  if sorted_seed_numbers is distinct from expected_seed_numbers then
    return null;
  end if;

  remainder := entrant_count % group_count;
  for group_no in 1..group_count loop
    if group_sizes[group_no] <> entrant_count / group_count
       and group_sizes[group_no] <> (entrant_count / group_count) + 1 then
      return null;
    end if;
  end loop;
  if (select pg_catalog.count(*)
      from pg_catalog.unnest(group_sizes) as item(group_size)
      where item.group_size = (entrant_count / group_count) + 1) <> remainder then
    return null;
  end if;

  for entry_json in
    select item.value
    from pg_catalog.jsonb_array_elements(p_entries) as item(value)
    order by (item.value ->> 'group_no')::integer,
             (item.value ->> 'seed_in_stage')::integer
  loop
    group_no := (entry_json ->> 'group_no')::integer;
    group_members[group_no] := group_members[group_no]
      || pg_catalog.jsonb_build_array(entry_json -> 'team_id');
  end loop;

  for group_no in 1..group_count loop
    groups_json := groups_json || pg_catalog.jsonb_build_array(group_members[group_no]);
  end loop;

  select coalesce(
    pg_catalog.jsonb_agg(pg_catalog.to_jsonb(item.team_id) order by item.team_id),
    '[]'::jsonb
  )
  into input_team_ids
  from pg_catalog.unnest(team_ids) as item(team_id);

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'kind', 'group_double_elim',
    'method', p_config -> 'groupMethod',
    'sameUnit', p_config -> 'sameUnit',
    'groupCount', group_count,
    'inputTeamIds', input_team_ids,
    'groups', groups_json,
    'bracketOrders', groups_json
  );
exception
  when others then
    return null;
end;
$$;

-- Latest: 20260929090000_manual_draw_adjustment.sql.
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

-- Latest: 20260927120000_group_double_elim_later_stage.sql.
create or replace function public.change_stage_structure(
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid,
  p_expected_revision bigint,
  p_change jsonb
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
  downstream_stage record;
  target_stage_id uuid;
  target_stage_order integer;
  affected_stage_ids uuid[];
  affected_stages jsonb;
  clear_match_count bigint;
  blocked_match_keys jsonb;
  blocked_count bigint;
  started_count bigint;
  format_value text;
  config_value jsonb;
  is_last_stage boolean;
  cleared_match_count bigint;
  prior_stage record;
  prior_stage_found boolean := false;
  entrant_count bigint;
  next_stage_entrant_count bigint;
  previous_advance_count integer;
  group_count integer;
  placement_scope integer;
  advance_count integer;
  downstream_is_last_stage boolean;
  downstream_entrant_count bigint;
  downstream_group_count integer;
  downstream_placement_scope integer;
  downstream_advance_count integer;
begin
  -- Reject unauthorized callers before they can wait behind another owner's lock.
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

  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    raise exception using errcode = '55000', message = 'tournament_published';
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if marker is not null and marker <> '' then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_transaction_state'
    );
  end if;

  select stage.stage_order
  into target_stage_order
  from public.stages as stage
  where stage.id = p_stage_id
    and stage.division_id = p_division_id
    and stage.tournament_id = p_tournament_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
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

  select pg_catalog.count(*)
  into started_count
  from public.matches as match
  where match.tournament_id = p_tournament_id
    and (
      match.status in ('playing'::public.match_status, 'done'::public.match_status)
      or match.score_a is not null
      or match.score_b is not null
      or match.end_scores is not null
    );

  if started_count > 0 then
    return pg_catalog.jsonb_build_object(
      'version', 1,
      'ok', false,
      'code', 'event_started',
      'startedCount', started_count
    );
  end if;

  if p_change is null
     or pg_catalog.octet_length(p_change::text) > 65536
     or pg_catalog.jsonb_typeof(p_change) <> 'object' then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  if not (p_change ?& array['format', 'config'])
     or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_change)) <> 2
     or pg_catalog.jsonb_typeof(p_change -> 'format') <> 'string'
     or p_change ->> 'format' not in (
       'round_robin', 'swiss', 'single_elim', 'double_elim', 'group_double_elim'
     )
     or pg_catalog.jsonb_typeof(p_change -> 'config') <> 'object' then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  format_value := p_change ->> 'format';
  config_value := p_change -> 'config';

  select pg_catalog.count(*)
  into entrant_count
  from public.teams as team
  where team.tournament_id = p_tournament_id
    and team.division_id = p_division_id;

  if target_stage_order > 1 then
    -- Rebuild the complete prior advancement chain from the trusted roster.
    -- Checking only the immediately preceding stage would accept a corrupt
    -- earlier count such as four entrants advancing eight teams.
    for prior_stage in
      select stage.stage_order, stage.format::text as format, stage.config
      from public.stages as stage
      where stage.tournament_id = p_tournament_id
        and stage.division_id = p_division_id
        and stage.stage_order < target_stage_order
      order by stage.stage_order
    loop
      prior_stage_found := true;

      if prior_stage.config is null
         or pg_catalog.jsonb_typeof(prior_stage.config) <> 'object' then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      if not private.stage_structure_change_config_valid_v1(
        prior_stage.format,
        prior_stage.config,
        false,
        entrant_count
      ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      if prior_stage.format in ('single_elim', 'double_elim') then
        placement_scope :=
          (prior_stage.config ->> 'placementScope')::numeric::integer;
        if placement_scope > entrant_count then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;
      end if;

      if prior_stage.format = 'round_robin' then
        group_count := (prior_stage.config ->> 'groupCount')::numeric::integer;
        if group_count::bigint * 2 > entrant_count then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;
      end if;

      if prior_stage.format = 'group_double_elim'
         and not private.stage_group_double_elim_tie_boundary_valid_v2(
           prior_stage.config, entrant_count
         ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      previous_advance_count :=
        (prior_stage.config ->> 'advanceCount')::numeric::integer;
      if prior_stage.format in ('single_elim', 'double_elim')
         and previous_advance_count <> entrant_count
         and not private.stage_placement_tie_boundary_valid_v1(
           prior_stage.format, prior_stage.config, entrant_count
         ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      if previous_advance_count > entrant_count then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      entrant_count := previous_advance_count;
    end loop;

    if not prior_stage_found or entrant_count < 2 then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;
  end if;

  select not exists (
    select 1
    from public.stages as stage
    where stage.tournament_id = p_tournament_id
      and stage.division_id = p_division_id
      and stage.stage_order > target_stage_order
  )
  into is_last_stage;

  if format_value = 'group_double_elim' and is_last_stage then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  if not private.stage_structure_change_config_valid_v1(
    format_value,
    config_value,
    is_last_stage,
    entrant_count
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  if format_value in ('single_elim', 'double_elim') then
    placement_scope := (config_value ->> 'placementScope')::numeric::integer;
    if placement_scope > entrant_count then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;
  end if;

  if format_value = 'group_double_elim'
     and not private.stage_group_double_elim_tie_boundary_valid_v2(
       config_value, entrant_count
     ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  if format_value = 'round_robin' then
    group_count := (config_value ->> 'groupCount')::numeric::integer;
    if group_count::bigint * 2 > entrant_count then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;
  end if;

  if not is_last_stage then
    advance_count := (config_value ->> 'advanceCount')::numeric::integer;
    if format_value in ('single_elim', 'double_elim')
       and advance_count <> entrant_count
       and not private.stage_placement_tie_boundary_valid_v1(
         format_value, config_value, entrant_count
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;
    if format_value = 'group_double_elim'
       and not private.stage_group_double_elim_tie_boundary_valid_v2(
         config_value, entrant_count
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;
    next_stage_entrant_count := advance_count;
    if next_stage_entrant_count < 2
       or next_stage_entrant_count > entrant_count then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    -- Recheck the stored downstream chain against its newly derived entrant
    -- counts before deleting dependent data or changing the target stage.
    for downstream_stage in
      select stage.stage_order, stage.format::text as format, stage.config
      from public.stages as stage
      where stage.tournament_id = p_tournament_id
        and stage.division_id = p_division_id
        and stage.stage_order > target_stage_order
      order by stage.stage_order
    loop
      downstream_entrant_count := next_stage_entrant_count;

      select not exists (
        select 1
        from public.stages as stage
        where stage.tournament_id = p_tournament_id
          and stage.division_id = p_division_id
          and stage.stage_order > downstream_stage.stage_order
      )
      into downstream_is_last_stage;

      if downstream_stage.format = 'group_double_elim'
         and downstream_is_last_stage then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      if not private.stage_structure_change_config_valid_v1(
        downstream_stage.format,
        downstream_stage.config,
        downstream_is_last_stage,
        downstream_entrant_count
      ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      if downstream_stage.format in ('single_elim', 'double_elim') then
        downstream_placement_scope :=
          (downstream_stage.config ->> 'placementScope')::numeric::integer;
        if downstream_placement_scope > downstream_entrant_count then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;
      end if;

      if downstream_stage.format = 'round_robin' then
        downstream_group_count :=
          (downstream_stage.config ->> 'groupCount')::numeric::integer;
        if downstream_group_count::bigint * 2 > downstream_entrant_count then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;
      end if;

      if downstream_stage.format in ('single_elim', 'double_elim')
         and (downstream_stage.config ->> 'advanceCount')::numeric
           is distinct from downstream_entrant_count::numeric
         and not private.stage_placement_tie_boundary_valid_v1(
           downstream_stage.format,
           downstream_stage.config,
           downstream_entrant_count
         ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      if downstream_stage.format = 'group_double_elim'
         and not private.stage_group_double_elim_tie_boundary_valid_v2(
           downstream_stage.config, downstream_entrant_count
         ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      if not downstream_is_last_stage then
        downstream_advance_count :=
          (downstream_stage.config ->> 'advanceCount')::numeric::integer;
        next_stage_entrant_count := downstream_advance_count;
        if next_stage_entrant_count < 2
           or next_stage_entrant_count > downstream_entrant_count then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;
      end if;
    end loop;
  end if;

  -- Reuse the same complete stage / match decision as preview only after CAS
  -- and payload validation have passed.
  select
    state.target_stage_id,
    state.target_stage_order,
    state.affected_stage_ids,
    state.stages,
    state.clear_match_count,
    state.blocked_match_keys,
    state.blocked_count
  into
    target_stage_id,
    target_stage_order,
    affected_stage_ids,
    affected_stages,
    clear_match_count,
    blocked_match_keys,
    blocked_count
  from private.stage_structure_change_state_v1(
    p_tournament_id,
    p_division_id,
    p_stage_id
  ) as state;

  if not found then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if blocked_count > 0 then
    return pg_catalog.jsonb_build_object(
      'version', 1,
      'ok', false,
      'code', 'blocked',
      'blockedMatchKeys', blocked_match_keys,
      'blockedCount', blocked_count
    );
  end if;

  -- Delete dependents before changing the stage, allowing the existing graph
  -- guard to pass naturally after its complete affected range is empty.
  delete from public.matches as match
  where match.tournament_id = p_tournament_id
    and match.division_id = p_division_id
    and match.stage_id = any(affected_stage_ids);
  get diagnostics cleared_match_count = row_count;

  delete from public.stage_entries as entry
  where entry.tournament_id = p_tournament_id
    and entry.division_id = p_division_id
    and entry.stage_id = any(affected_stage_ids);

  with invalidated as (
    update public.stage_draws as draw
    set is_current = false
    where draw.tournament_id = p_tournament_id
      and draw.stage_id = any(affected_stage_ids)
      and draw.is_current
    returning draw.stage_id, draw.tournament_id, draw.version, draw.snapshot
  )
  insert into public.stage_draw_audits (
    stage_id, tournament_id, stage_name, actor, reason, prev_version, next_version,
    prev_groups, next_groups
  )
  select
    invalidated.stage_id,
    invalidated.tournament_id,
    stage.name,
    (select auth.uid()),
    '賽制變更',
    invalidated.version,
    null,
    private.stage_draw_output_v1(invalidated.snapshot),
    null
  from invalidated
  join public.stages as stage
    on stage.id = invalidated.stage_id
   and stage.tournament_id = invalidated.tournament_id;

  update public.stages as stage
  set format = format_value::public.stage_format,
      config = config_value
  where stage.id = target_stage_id
    and stage.division_id = p_division_id
    and stage.tournament_id = p_tournament_id;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'revision', next_revision,
    'clearedMatchCount', cleared_match_count,
    'stages', affected_stages
  );
end;
$$;

-- Latest: 20260928110000_advancement_pairing_fix.sql.
create or replace function public.replace_division_stage_plan_v1(
  p_tournament_id uuid,
  p_division_id uuid,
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
  current_revision bigint;
  next_revision bigint;
  stage_count integer;
  item jsonb;
  config jsonb;
  time_config jsonb;
  format_value text;
  time_mode text;
  existing_stage_id uuid;
  existing_stage_ids uuid[] := array[]::uuid[];
  item_index integer := 0;
  max_stage_order integer;
  parking_offset integer;
  stage_entrant_count bigint;
  stage_input_entrant_count bigint;
  previous_stage_entrant_count bigint;
  next_stage_entrant_count bigint;
  placement_scope integer;
  advance_count integer;
  group_count integer;
  previous_format text;
  previous_config jsonb;
begin
  -- Reject before blocking on another tenant's advisory lock.
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_owner'
    );
  end if;

  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    raise exception using errcode = '55000', message = 'tournament_published';
  end if;

  if not exists (
    select 1
    from public.divisions as division
    where division.id = p_division_id
      and division.tournament_id = p_tournament_id
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'wrong_division'
    );
  end if;

  select tournament.schedule_revision
  into current_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id
    and tournament.owner_id = (select auth.uid());

  if p_expected_revision is null
     or current_revision is null
     or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stale_revision'
    );
  end if;

  -- Match the server wire parser's 64 KiB / 16-stage bounds.  Check bytes
  -- before walking JSON so hostile payload cost is bounded.
  if p_payload is null
     or pg_catalog.octet_length(p_payload::text) > 65536
     or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  if not (p_payload ?& array['version', 'stages'])
     or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_payload)) <> 2
     or not private.stage_plan_json_integer_v1(p_payload -> 'version', 1, 1)
     or pg_catalog.jsonb_typeof(p_payload -> 'stages') <> 'array' then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  stage_count := pg_catalog.jsonb_array_length(p_payload -> 'stages');
  if stage_count < 1 or stage_count > 16 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  select pg_catalog.count(*)
  into stage_entrant_count
  from public.teams as team
  where team.tournament_id = p_tournament_id
    and team.division_id = p_division_id;

  -- Validate the closed payload contract before any write.  Config values are
  -- already domain-validated by the server, but SQL still requires canonical
  -- storage shape, exact fields, matching formats, and bounded scalar values.
  for item in
    select value
    from pg_catalog.jsonb_array_elements(p_payload -> 'stages')
  loop
    item_index := item_index + 1;
    stage_input_entrant_count := stage_entrant_count;

    if pg_catalog.jsonb_typeof(item) <> 'object' then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if not (item ?& array['existing_stage_id', 'name', 'format', 'config'])
       or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(item)) <> 4
       or pg_catalog.jsonb_typeof(item -> 'name') <> 'string'
       or pg_catalog.length(pg_catalog.btrim(item ->> 'name')) < 1
       or pg_catalog.length(item ->> 'name') > 80
       or pg_catalog.jsonb_typeof(item -> 'format') <> 'string'
       or item ->> 'format' not in (
         'round_robin', 'swiss', 'single_elim', 'double_elim', 'group_double_elim'
       )
       or pg_catalog.jsonb_typeof(item -> 'config') <> 'object' then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    format_value := item ->> 'format';
    config := item -> 'config';

    if not private.stage_pairing_config_valid_v1(
      previous_format, previous_config, format_value, config,
      previous_stage_entrant_count
    ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if not (config ?& array['format', 'pointsToWin', 'time', 'advanceCount'])
       or pg_catalog.jsonb_typeof(config -> 'format') <> 'string'
       or config ->> 'format' <> format_value
       or not private.stage_plan_json_integer_v1(config -> 'pointsToWin', 1, 99)
       or pg_catalog.jsonb_typeof(config -> 'time') <> 'object'
       or not (config -> 'time' ?& array['mode', 'bufferMinutes'])
       or not private.stage_plan_json_integer_v1(
         config -> 'time' -> 'bufferMinutes', 0, 120
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if format_value = 'group_double_elim' then
      if exists (
           select 1 from pg_catalog.jsonb_object_keys(config) as item(key)
           where item.key not in (
             'format', 'pointsToWin', 'time', 'advanceCount', 'groupCount',
             'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule'
           )
         )
         or (config ? 'pairingRule' and (
           pg_catalog.jsonb_typeof(config -> 'pairingRule') <> 'string'
           or config ->> 'pairingRule' <> 'avoid-v1'
         ))
         or config ? 'byeRule' then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
    else
    if exists (
         select 1 from pg_catalog.jsonb_object_keys(config) as item(key)
         where item.key not in (
           'format', 'pointsToWin', 'time', 'advanceCount', 'groupCount',
           'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule'
         )
       )
       or (config ? 'pairingRule' and (
         pg_catalog.jsonb_typeof(config -> 'pairingRule') <> 'string'
         or config ->> 'pairingRule' not in ('avoid-v1', 'crossover-v1', 'draw-v1')
         or (config ->> 'pairingRule' in ('crossover-v1', 'draw-v1')
           and format_value not in ('single_elim', 'double_elim'))
       ))
       or (config ? 'byeRule' and (
         pg_catalog.jsonb_typeof(config -> 'byeRule') <> 'string'
         or config ->> 'byeRule' not in ('draw', 'fill-best-next')
         or config ->> 'pairingRule' is distinct from 'draw-v1'
       ))
       or (config ? 'placementRule' and (
         format_value <> 'double_elim'
         or pg_catalog.jsonb_typeof(config -> 'placementRule') <> 'string'
         or config ->> 'placementRule' <> 'band'
       ))
       or (config ? 'tieMode' and (
         format_value not in ('single_elim', 'double_elim')
         or pg_catalog.jsonb_typeof(config -> 'tieMode') <> 'string'
         or config ->> 'tieMode' not in ('playoff', 'tie')
       ))
       or (config ? 'groupMethod' and (
         format_value <> 'round_robin'
         or pg_catalog.jsonb_typeof(config -> 'groupMethod') <> 'string'
         or config ->> 'groupMethod' not in ('random', 'seed')
       ))
       or (config ? 'sameUnit' and (
         format_value <> 'round_robin'
         or pg_catalog.jsonb_typeof(config -> 'sameUnit') <> 'string'
         or config ->> 'sameUnit' not in ('separate', 'allow')
       ))
       or (format_value = 'double_elim'
         and config ->> 'tieMode' = 'tie'
         and config ->> 'placementRule' is distinct from 'band') then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;
    end if;

    -- Canonical config keys are format-specific and closed.
    if (format_value = 'round_robin' and (
          not (config ? 'groupCount')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config)) <> 5
            + (case when config ? 'pairingRule' then 1 else 0 end)
            + (case when config ? 'groupMethod' then 1 else 0 end)
            + (case when config ? 'sameUnit' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'groupCount', 1, 32)
       ))
       or (format_value = 'swiss' and (
          not (config ? 'roundCount')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config))
               <> 5 + (case when config ? 'pairingRule' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'roundCount', 1, 32)
       ))
       or (format_value = 'single_elim' and (
          not (config ? 'placementScope')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config))
             <> 5
                 + (case when config ? 'pairingRule' then 1 else 0 end)
                 + (case when config ? 'byeRule' then 1 else 0 end)
                 + (case when config ? 'tieMode' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'placementScope', 1, 8)
       ))
       or (format_value = 'double_elim' and (
          not (config ?& array['grandFinal', 'placementScope'])
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config))
             <> 6
                 + (case when config ? 'placementRule' then 1 else 0 end)
                 + (case when config ? 'pairingRule' then 1 else 0 end)
                 + (case when config ? 'byeRule' then 1 else 0 end)
                 + (case when config ? 'tieMode' then 1 else 0 end)
          or pg_catalog.jsonb_typeof(config -> 'grandFinal') <> 'string'
          or config ->> 'grandFinal' not in ('none', 'single', 'reset')
          or not private.stage_plan_json_integer_v1(
            config -> 'placementScope',
            case when config ->> 'placementRule' = 'band' then 1 else 2 end,
            8
          )
          or (config ->> 'placementRule' is distinct from 'band'
            and config ->> 'placementScope' not in ('2', '4', '8'))
       ))
       or (format_value = 'group_double_elim' and (
          not (config ?& array[
            'groupCount', 'groupMethod', 'sameUnit', 'placementScope',
            'placementRule', 'tieMode'
          ])
          or config ? 'grandFinal'
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config))
               <> 10 + (case when config ? 'pairingRule' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'groupCount', 2, 32)
          or not private.stage_plan_json_integer_v1(config -> 'placementScope', 1, 8)
          or pg_catalog.jsonb_typeof(config -> 'placementRule') <> 'string'
          or config ->> 'placementRule' <> 'band'
          or pg_catalog.jsonb_typeof(config -> 'tieMode') <> 'string'
          or config ->> 'tieMode' not in ('playoff', 'tie')
          or pg_catalog.jsonb_typeof(config -> 'groupMethod') <> 'string'
          or config ->> 'groupMethod' not in ('random', 'seed')
          or pg_catalog.jsonb_typeof(config -> 'sameUnit') <> 'string'
          or config ->> 'sameUnit' not in ('separate', 'allow')
       )) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if config -> 'advanceCount' <> 'null'::jsonb
       and not private.stage_plan_json_integer_v1(
         config -> 'advanceCount',
         2,
         200
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if (format_value = 'group_double_elim' and item_index = stage_count)
       or (item_index = stage_count and config -> 'advanceCount' <> 'null'::jsonb)
       or (item_index < stage_count and config -> 'advanceCount' = 'null'::jsonb)
       or (
         format_value = 'single_elim'
         and (config ->> 'placementScope')::numeric::integer = 1
         and item_index < stage_count
       )
       or (
         format_value in ('single_elim', 'double_elim')
         and config -> 'advanceCount' <> 'null'::jsonb
         and (config ->> 'advanceCount')::numeric::integer
             > (config ->> 'placementScope')::numeric::integer
         and (config ->> 'advanceCount')::numeric::integer
             <> stage_entrant_count
       )
       or (
         -- Full advancement of a double elimination needs band placements.
         format_value = 'double_elim'
         and config -> 'advanceCount' <> 'null'::jsonb
         and (config ->> 'advanceCount')::numeric::integer = stage_entrant_count
         and config ->> 'placementRule' is distinct from 'band'
       )
       or (
         format_value = 'group_double_elim'
         and config -> 'advanceCount' <> 'null'::jsonb
         and (config ->> 'advanceCount')::numeric::integer
             <> stage_entrant_count
         and (
           (config ->> 'advanceCount')::numeric::integer
             % (config ->> 'groupCount')::numeric::integer <> 0
           or (config ->> 'advanceCount')::numeric::integer
             / (config ->> 'groupCount')::numeric::integer
             > (config ->> 'placementScope')::numeric::integer
         )
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if format_value in ('single_elim', 'double_elim') then
      placement_scope := (config ->> 'placementScope')::numeric::integer;
      if placement_scope > stage_entrant_count then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
    end if;

    if format_value = 'group_double_elim' then
      group_count := (config ->> 'groupCount')::numeric::integer;
      placement_scope := (config ->> 'placementScope')::numeric::integer;
      if group_count::bigint * 2 > stage_entrant_count
         or placement_scope > stage_entrant_count / group_count then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
    end if;

    if format_value = 'round_robin' then
      group_count := (config ->> 'groupCount')::numeric::integer;
      if group_count::bigint * 2 > stage_entrant_count then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
    end if;

    if item_index < stage_count then
      advance_count := (config ->> 'advanceCount')::numeric::integer;
      if format_value in ('single_elim', 'double_elim')
         and advance_count <> stage_entrant_count
         and not private.stage_placement_tie_boundary_valid_v1(
           format_value, config, stage_entrant_count
         ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      if format_value = 'group_double_elim'
         and not private.stage_group_double_elim_tie_boundary_valid_v2(
           config, stage_entrant_count
         ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      next_stage_entrant_count := advance_count;

      if next_stage_entrant_count < 2
         or next_stage_entrant_count > stage_entrant_count then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      stage_entrant_count := next_stage_entrant_count;
    end if;

    time_config := config -> 'time';
    if pg_catalog.jsonb_typeof(time_config -> 'mode') <> 'string'
       or time_config ->> 'mode' not in ('timed', 'ends', 'open') then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    time_mode := time_config ->> 'mode';
    if (time_mode in ('timed', 'open') and (
          not (time_config ? 'minutes')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(time_config)) <> 3
          or not private.stage_plan_json_integer_v1(time_config -> 'minutes', 1, 600)
       ))
       or (time_mode = 'ends' and (
          not (time_config ?& array['endsLimit', 'minutesPerEnd'])
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(time_config)) <> 4
          or not private.stage_plan_json_integer_v1(time_config -> 'endsLimit', 1, 21)
          or not private.stage_plan_json_integer_v1(
            time_config -> 'minutesPerEnd', 1, 60
          )
       )) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if item -> 'existing_stage_id' <> 'null'::jsonb then
      if pg_catalog.jsonb_typeof(item -> 'existing_stage_id') <> 'string'
         or item ->> 'existing_stage_id' !~*
           '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      existing_stage_id := (item ->> 'existing_stage_id')::uuid;
      if existing_stage_id = any(existing_stage_ids) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      existing_stage_ids := pg_catalog.array_append(
        existing_stage_ids, existing_stage_id
      );

      if not exists (
        select 1
        from public.stages as stage
        where stage.id = existing_stage_id
          and stage.division_id = p_division_id
          and stage.tournament_id = p_tournament_id
      ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'wrong_division'
        );
      end if;
    end if;

    previous_format := format_value;
    previous_config := config;
    previous_stage_entrant_count := stage_input_entrant_count;
  end loop;

  -- This check is intentionally division-wide and precedes every delete.  It
  -- prevents an omitted stage from silently cascading away scheduled rows.
  if exists (
    select 1
    from public.matches as match
    where match.division_id = p_division_id
      and match.tournament_id = p_tournament_id
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'existing_matches'
    );
  end if;

  if exists (
    select 1
    from public.stage_draws as draw
    join public.stages as stage on stage.id = draw.stage_id
    where draw.tournament_id = p_tournament_id
      and stage.division_id = p_division_id
      and draw.is_current
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'existing_draws'
    );
  end if;

  select coalesce(pg_catalog.max(stage.stage_order), 0)
  into max_stage_order
  from public.stages as stage
  where stage.division_id = p_division_id;

  if max_stage_order > 1073741815 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;
  parking_offset := max_stage_order + 17;

  delete from public.stages as stage
  where stage.division_id = p_division_id
    and stage.tournament_id = p_tournament_id
    and not (stage.id = any(existing_stage_ids));

  update public.stages as stage
  set stage_order = stage.stage_order + parking_offset
  where stage.division_id = p_division_id
    and stage.tournament_id = p_tournament_id;

  item_index := 0;
  for item in
    select value
    from pg_catalog.jsonb_array_elements(p_payload -> 'stages')
  loop
    item_index := item_index + 1;
    format_value := item ->> 'format';

    if item -> 'existing_stage_id' = 'null'::jsonb then
      insert into public.stages (
        tournament_id, division_id, stage_order, name, format, config
      ) values (
        p_tournament_id,
        p_division_id,
        item_index,
        item ->> 'name',
        format_value::public.stage_format,
        item -> 'config'
      );
    else
      existing_stage_id := (item ->> 'existing_stage_id')::uuid;
      update public.stages as stage
      set stage_order = item_index,
          name = item ->> 'name',
          format = format_value::public.stage_format,
          config = item -> 'config'
      where stage.id = existing_stage_id
        and stage.division_id = p_division_id
        and stage.tournament_id = p_tournament_id;
    end if;
  end loop;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'code', 'applied',
    'revision', next_revision,
    'stage_count', stage_count
  );
end;
$$;

-- Latest: 20260928110000_advancement_pairing_fix.sql (5-arg version).
create or replace function private.stage_pairing_config_valid_v1(
  p_source_format text,
  p_source_config jsonb,
  p_target_format text,
  p_target_config jsonb,
  p_source_entrant_count bigint
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  pairing_rule text;
  bye_rule text;
  group_count integer;
  advance_count integer;
  bracket_size integer := 1;
  bye_count integer;
  next_rank integer;
  placement_scope integer;
begin
  if p_target_config is null
     or pg_catalog.jsonb_typeof(p_target_config) <> 'object' then
    return false;
  end if;

  if p_target_config ? 'pairingRule' then
    if pg_catalog.jsonb_typeof(p_target_config -> 'pairingRule') <> 'string'
       or p_target_config ->> 'pairingRule'
          not in ('crossover-v1', 'draw-v1', 'avoid-v1') then
      return false;
    end if;
    pairing_rule := p_target_config ->> 'pairingRule';
  else
    pairing_rule := null;
  end if;

  if p_target_config ? 'byeRule' then
    if pg_catalog.jsonb_typeof(p_target_config -> 'byeRule') <> 'string'
       or p_target_config ->> 'byeRule' not in ('draw', 'fill-best-next') then
      return false;
    end if;
    bye_rule := p_target_config ->> 'byeRule';
  else
    bye_rule := null;
  end if;

  if pairing_rule is null or pairing_rule = 'avoid-v1' then
    return bye_rule is null;
  end if;

  -- A group double-elimination source that advances every entrant has no
  -- unique per-group rank beyond placementScope, so crossover-v1 and draw-v1
  -- (which need ranks 1..per-group count without repeats) do not apply.
  if p_source_format = 'group_double_elim'
     and p_source_entrant_count is not null
     and p_source_config is not null
     and pg_catalog.jsonb_typeof(p_source_config) = 'object'
     and private.stage_plan_json_integer_v1(
       p_source_config -> 'advanceCount', 2, 200
     )
     and (p_source_config ->> 'advanceCount')::integer = p_source_entrant_count then
    return false;
  end if;

  if pairing_rule not in ('crossover-v1', 'draw-v1')
     or p_target_format not in ('single_elim', 'double_elim')
     or p_source_format not in ('round_robin', 'group_double_elim')
     or p_source_config is null
     or pg_catalog.jsonb_typeof(p_source_config) <> 'object' then
    return false;
  end if;

  if not private.stage_plan_json_integer_v1(
       p_source_config -> 'groupCount', 2, 32
     )
     or not private.stage_plan_json_integer_v1(
       p_source_config -> 'advanceCount', 2, 200
     ) then
    return false;
  end if;

  group_count := (p_source_config ->> 'groupCount')::integer;
  advance_count := (p_source_config ->> 'advanceCount')::integer;
  if advance_count % group_count <> 0 then
    return false;
  end if;

  while bracket_size < advance_count loop
    bracket_size := bracket_size * 2;
  end loop;
  bye_count := bracket_size - advance_count;

  if pairing_rule = 'crossover-v1' then
    return bye_count = 0 and bye_rule is null;
  end if;

  if bye_count = 0 then
    return bye_rule is null;
  end if;

  if bye_rule is null
     or bye_rule not in ('draw', 'fill-best-next')
     or bye_count > group_count then
    return false;
  end if;

  if bye_rule = 'fill-best-next' then
    next_rank := advance_count / group_count + 1;
    if p_source_format = 'group_double_elim' then
      if p_source_config ? 'placementScope'
         and p_source_config -> 'placementScope' <> 'null'::jsonb then
        if not private.stage_plan_json_integer_v1(
          p_source_config -> 'placementScope', 1, 8
        ) then
          return false;
        end if;
        placement_scope := (p_source_config ->> 'placementScope')::integer;
      else
        placement_scope := 2;
      end if;
      if placement_scope < next_rank then
        return false;
      end if;
    elsif p_source_format = 'round_robin' then
      if p_source_entrant_count is null
         or p_source_entrant_count / group_count < next_rank then
        return false;
      end if;
    else
      return false;
    end if;
  end if;

  return true;
exception
  when others then
    return false;
end;
$$;
