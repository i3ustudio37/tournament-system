-- S12c advancement pairing database contract. This migration is intentionally additive.

create function private.stage_pairing_config_valid_v1(
  p_source_format text,
  p_source_config jsonb,
  p_target_format text,
  p_target_config jsonb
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

  return bye_rule is not null
    and bye_rule in ('draw', 'fill-best-next')
    and bye_count <= group_count;
exception
  when others then
    return false;
end;
$$;

revoke all on function private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb)
  to postgres;

create function private.advancement_snapshot_valid_v1(
  p_tournament_id uuid,
  p_stage_id uuid,
  p_entries jsonb,
  p_fills jsonb,
  p_snapshot jsonb
)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  target_division_id uuid;
  target_stage_order integer;
  target_format text;
  target_config jsonb;
  source_stage_id uuid;
  source_format text;
  source_config jsonb;
  target_stage_name text;
  group_count integer;
  advance_count integer;
  per_group_count integer;
  bracket_size integer := 1;
  entrant_count integer;
  filler_count integer;
  expected_bye_count integer;
  pairing_rule text;
  bye_rule text;
  item jsonb;
  fill_item jsonb;
  entry_item jsonb;
  seed_item jsonb;
  match_item jsonb;
  team_id uuid;
  team_a_id uuid;
  team_b_id uuid;
  expected_team_a_id uuid;
  expected_team_b_id uuid;
  match_row public.matches%rowtype;
  fill_match_id uuid;
  seed_index integer := 0;
  match_index integer;
  group_no integer;
  rank_no integer;
  fill_order integer;
  seed_no integer;
  seed_a integer;
  seed_b integer;
  seed_order integer[] := array[1]::integer[];
  next_seed_order integer[];
  input_team_ids uuid[] := array[]::uuid[];
  qualified_team_ids uuid[] := array[]::uuid[];
  filler_team_ids uuid[] := array[]::uuid[];
  seed_team_ids uuid[] := array[]::uuid[];
  bye_team_ids uuid[] := array[]::uuid[];
  expected_bye_team_ids uuid[] := array[]::uuid[];
  seen_group_ranks text[] := array[]::text[];
  seen_filler_groups integer[] := array[]::integer[];
  seen_fill_ids uuid[] := array[]::uuid[];
  entry_team_ids uuid[] := array[]::uuid[];
  seen_fill_match_ids uuid[] := array[]::uuid[];
  input_ids_sorted uuid[];
  seed_ids_sorted uuid[];
  entry_ids_sorted uuid[];
  bye_ids_sorted uuid[];
  expected_bye_ids_sorted uuid[];
  fill_was_submitted boolean;
begin
  if p_tournament_id is null or p_stage_id is null
     or p_entries is null or pg_catalog.jsonb_typeof(p_entries) <> 'array'
     or p_fills is null or pg_catalog.jsonb_typeof(p_fills) <> 'array'
     or p_snapshot is null or pg_catalog.jsonb_typeof(p_snapshot) <> 'object'
     or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_snapshot)) <> 12
     or not (p_snapshot ?& array[
       'version', 'kind', 'method', 'pairingRule', 'byeRule',
       'sourceGroupCount', 'inputTeamIds', 'qualified', 'fillers',
       'seeds', 'byeTeamIds', 'firstRound'
     ])
     or not private.stage_plan_json_integer_v1(p_snapshot -> 'version', 1, 1)
     or pg_catalog.jsonb_typeof(p_snapshot -> 'kind') <> 'string'
     or p_snapshot ->> 'kind' is distinct from 'advancement'
     or pg_catalog.jsonb_typeof(p_snapshot -> 'pairingRule') <> 'string'
     or p_snapshot ->> 'pairingRule' is distinct from 'draw-v1'
     or pg_catalog.jsonb_typeof(p_snapshot -> 'method') <> 'string'
     or p_snapshot ->> 'method' not in ('draw-v1', 'fill-best-next')
     or pg_catalog.jsonb_typeof(p_snapshot -> 'inputTeamIds') <> 'array'
     or pg_catalog.jsonb_typeof(p_snapshot -> 'qualified') <> 'array'
     or pg_catalog.jsonb_typeof(p_snapshot -> 'fillers') <> 'array'
     or pg_catalog.jsonb_typeof(p_snapshot -> 'seeds') <> 'array'
     or pg_catalog.jsonb_typeof(p_snapshot -> 'byeTeamIds') <> 'array'
     or pg_catalog.jsonb_typeof(p_snapshot -> 'firstRound') <> 'array' then
    return false;
  end if;

  select stage.division_id, stage.stage_order, stage.format::text, stage.config
  into target_division_id, target_stage_order, target_format, target_config
  from public.stages as stage
  where stage.id = p_stage_id
    and stage.tournament_id = p_tournament_id;
  if target_division_id is null or target_stage_order <= 1
     or target_format not in ('single_elim', 'double_elim') then
    return false;
  end if;

  select stage.id, stage.format::text, stage.config
  into source_stage_id, source_format, source_config
  from public.stages as stage
  where stage.tournament_id = p_tournament_id
    and stage.division_id = target_division_id
    and stage.stage_order = target_stage_order - 1;
  if not found or source_format not in ('round_robin', 'group_double_elim') then
    return false;
  end if;

  if not private.stage_plan_json_integer_v1(source_config -> 'groupCount', 2, 32)
     or not private.stage_plan_json_integer_v1(source_config -> 'advanceCount', 2, 200) then
    return false;
  end if;
  group_count := (source_config ->> 'groupCount')::integer;
  advance_count := (source_config ->> 'advanceCount')::integer;
  if advance_count % group_count <> 0
     or pg_catalog.jsonb_typeof(target_config -> 'pairingRule') <> 'string'
     or target_config ->> 'pairingRule' is distinct from 'draw-v1' then
    return false;
  end if;
  pairing_rule := target_config ->> 'pairingRule';
  per_group_count := advance_count / group_count;

  if target_config ? 'byeRule' then
    if pg_catalog.jsonb_typeof(target_config -> 'byeRule') <> 'string'
       or target_config ->> 'byeRule' not in ('draw', 'fill-best-next') then
      return false;
    end if;
    bye_rule := target_config ->> 'byeRule';
  else
    bye_rule := null;
  end if;
  if pg_catalog.jsonb_typeof(p_snapshot -> 'sourceGroupCount') <> 'number'
     or not private.stage_plan_json_integer_v1(
       p_snapshot -> 'sourceGroupCount', group_count, group_count
     )
     or (p_snapshot ->> 'byeRule') is distinct from bye_rule then
    return false;
  end if;

  while bracket_size < advance_count loop
    bracket_size := bracket_size * 2;
  end loop;
  if advance_count = bracket_size then
    if bye_rule is not null or p_snapshot ->> 'method' <> 'draw-v1' then
      return false;
    end if;
    filler_count := 0;
  else
    if bye_rule is null then
      return false;
    end if;
    if bye_rule = 'draw' then
      if p_snapshot ->> 'method' <> 'draw-v1' then
        return false;
      end if;
      filler_count := 0;
    else
      if p_snapshot ->> 'method' <> 'fill-best-next' then
        return false;
      end if;
      filler_count := bracket_size - advance_count;
    end if;
    if bracket_size - advance_count > group_count then
      return false;
    end if;
  end if;

  entrant_count := advance_count + filler_count;
  if pg_catalog.jsonb_array_length(p_snapshot -> 'qualified') <> advance_count
     or pg_catalog.jsonb_array_length(p_snapshot -> 'fillers') <> filler_count
     or pg_catalog.jsonb_array_length(p_snapshot -> 'inputTeamIds') <> entrant_count
     or pg_catalog.jsonb_array_length(p_snapshot -> 'seeds') <> entrant_count
     or pg_catalog.jsonb_array_length(p_entries) <> entrant_count then
    return false;
  end if;

  for item in select value from pg_catalog.jsonb_array_elements(p_snapshot -> 'inputTeamIds')
  loop
    if pg_catalog.jsonb_typeof(item) <> 'string'
       or item #>> '{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return false;
    end if;
    team_id := (item #>> '{}')::uuid;
    if item #>> '{}' <> team_id::text
       or team_id = any(input_team_ids)
       or not exists (
         select 1 from public.teams as team
         where team.id = team_id
           and team.tournament_id = p_tournament_id
           and team.division_id = target_division_id
       ) then
      return false;
    end if;
    input_team_ids := pg_catalog.array_append(input_team_ids, team_id);
  end loop;

  select coalesce(pg_catalog.array_agg(id order by id), array[]::uuid[])
  into input_ids_sorted from pg_catalog.unnest(input_team_ids) as ids(id);
  if input_team_ids is distinct from input_ids_sorted then
    return false;
  end if;

  for item in select value from pg_catalog.jsonb_array_elements(p_snapshot -> 'qualified')
  loop
    if pg_catalog.jsonb_typeof(item) <> 'object'
       or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(item)) <> 3
       or not (item ?& array['teamId', 'group', 'rank'])
       or pg_catalog.jsonb_typeof(item -> 'teamId') <> 'string'
       or item ->> 'teamId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or not private.stage_plan_json_integer_v1(item -> 'group', 1, group_count)
       or not private.stage_plan_json_integer_v1(item -> 'rank', 1, per_group_count) then
      return false;
    end if;
    team_id := (item ->> 'teamId')::uuid;
    group_no := (item ->> 'group')::integer;
    rank_no := (item ->> 'rank')::integer;
    if item ->> 'teamId' <> team_id::text
       or team_id = any(qualified_team_ids)
       or not (team_id = any(input_team_ids))
       or not exists (
         select 1 from public.teams as team
         where team.id = team_id
           and team.tournament_id = p_tournament_id
           and team.division_id = target_division_id
       )
       or not exists (
         select 1 from public.stage_entries as source_entry
         where source_entry.tournament_id = p_tournament_id
           and source_entry.division_id = target_division_id
           and source_entry.stage_id = source_stage_id
           and source_entry.team_id = (item ->> 'teamId')::uuid
           and source_entry.group_no = (item ->> 'group')::integer
       )
       or (group_no::text || ':' || rank_no::text) = any(seen_group_ranks) then
      return false;
    end if;
    qualified_team_ids := pg_catalog.array_append(qualified_team_ids, team_id);
    seen_group_ranks := pg_catalog.array_append(
      seen_group_ranks, group_no::text || ':' || rank_no::text
    );
  end loop;

  for item in select value from pg_catalog.jsonb_array_elements(p_snapshot -> 'fillers')
  loop
    if pg_catalog.jsonb_typeof(item) <> 'object'
       or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(item)) <> 4
       or not (item ?& array['teamId', 'group', 'rank', 'order'])
       or pg_catalog.jsonb_typeof(item -> 'teamId') <> 'string'
       or item ->> 'teamId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or not private.stage_plan_json_integer_v1(item -> 'group', 1, group_count)
       or not private.stage_plan_json_integer_v1(item -> 'rank', per_group_count + 1, per_group_count + 1)
       or not private.stage_plan_json_integer_v1(item -> 'order', 1, filler_count) then
      return false;
    end if;
    team_id := (item ->> 'teamId')::uuid;
    group_no := (item ->> 'group')::integer;
    rank_no := (item ->> 'rank')::integer;
    fill_order := (item ->> 'order')::integer;
    if item ->> 'teamId' <> team_id::text
       or fill_order <> pg_catalog.cardinality(filler_team_ids) + 1
       or not (team_id = any(input_team_ids))
       or team_id = any(seen_fill_ids)
       or group_no = any(seen_filler_groups)
       or not exists (
         select 1 from public.teams as team
         where team.id = team_id
           and team.tournament_id = p_tournament_id
           and team.division_id = target_division_id
       )
       or not exists (
         select 1 from public.stage_entries as source_entry
         where source_entry.tournament_id = p_tournament_id
           and source_entry.division_id = target_division_id
           and source_entry.stage_id = source_stage_id
           and source_entry.team_id = (item ->> 'teamId')::uuid
           and source_entry.group_no = (item ->> 'group')::integer
       ) then
      return false;
    end if;
    filler_team_ids := pg_catalog.array_append(filler_team_ids, team_id);
    seen_fill_ids := pg_catalog.array_append(seen_fill_ids, team_id);
    seen_filler_groups := pg_catalog.array_append(seen_filler_groups, group_no);
  end loop;

  if pg_catalog.cardinality(input_team_ids) <> entrant_count
     or exists (
       select 1 from pg_catalog.unnest(qualified_team_ids) as ids(team_id)
       where ids.team_id = any(filler_team_ids)
     ) then
    return false;
  end if;

  for entry_item in select value from pg_catalog.jsonb_array_elements(p_entries)
  loop
    if pg_catalog.jsonb_typeof(entry_item) <> 'object'
       or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(entry_item)) <> 3
       or not (entry_item ?& array['team_id', 'group_no', 'seed_in_stage'])
       or pg_catalog.jsonb_typeof(entry_item -> 'team_id') <> 'string'
       or entry_item ->> 'team_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or pg_catalog.jsonb_typeof(entry_item -> 'group_no') <> 'null'
       or not private.stage_plan_json_integer_v1(entry_item -> 'seed_in_stage', 1, entrant_count) then
      return false;
    end if;
    team_id := (entry_item ->> 'team_id')::uuid;
    if entry_item ->> 'team_id' <> team_id::text
       or team_id = any(entry_team_ids)
       or not (team_id = any(input_team_ids)) then
      return false;
    end if;
    entry_team_ids := pg_catalog.array_append(entry_team_ids, team_id);
  end loop;

  for seed_item in select value from pg_catalog.jsonb_array_elements(p_snapshot -> 'seeds')
  loop
    seed_index := seed_index + 1;
    if pg_catalog.jsonb_typeof(seed_item) <> 'object'
       or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(seed_item)) <> 5
       or not (seed_item ?& array['seed', 'teamId', 'group', 'rank', 'source'])
       or not private.stage_plan_json_integer_v1(seed_item -> 'seed', seed_index, seed_index)
       or pg_catalog.jsonb_typeof(seed_item -> 'teamId') <> 'string'
       or seed_item ->> 'teamId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or not private.stage_plan_json_integer_v1(seed_item -> 'group', 1, group_count)
       or not private.stage_plan_json_integer_v1(seed_item -> 'rank', 1, per_group_count + 1)
       or pg_catalog.jsonb_typeof(seed_item -> 'source') <> 'string'
       or seed_item ->> 'source' not in ('qualified', 'fill') then
      return false;
    end if;
    team_id := (seed_item ->> 'teamId')::uuid;
    group_no := (seed_item ->> 'group')::integer;
    rank_no := (seed_item ->> 'rank')::integer;
    seed_no := (seed_item ->> 'seed')::integer;
    if seed_item ->> 'teamId' <> team_id::text
       or team_id = any(seed_team_ids)
       or not (team_id = any(input_team_ids)) then
      return false;
    end if;
    if seed_item ->> 'source' = 'qualified' then
      if not exists (
        select 1 from pg_catalog.jsonb_array_elements(p_snapshot -> 'qualified') as q(value)
        where q.value ->> 'teamId' = team_id::text
          and (q.value ->> 'group')::integer = group_no
          and (q.value ->> 'rank')::integer = rank_no
      ) then
        return false;
      end if;
    else
      if not exists (
        select 1 from pg_catalog.jsonb_array_elements(p_snapshot -> 'fillers') as f(value)
        where f.value ->> 'teamId' = team_id::text
          and (f.value ->> 'group')::integer = group_no
          and (f.value ->> 'rank')::integer = rank_no
          and (f.value ->> 'order')::integer = seed_no - advance_count
      ) then
        return false;
      end if;
    end if;
    if not exists (
      select 1 from pg_catalog.jsonb_array_elements(p_entries) as e(value)
      where e.value ->> 'team_id' = team_id::text
        and e.value ->> 'seed_in_stage' = seed_no::text
        and e.value -> 'group_no' = 'null'::jsonb
    ) then
      return false;
    end if;
    seed_team_ids := pg_catalog.array_append(seed_team_ids, team_id);
  end loop;

  select coalesce(pg_catalog.array_agg(id order by id), array[]::uuid[])
  into input_ids_sorted from pg_catalog.unnest(input_team_ids) as ids(id);
  select coalesce(pg_catalog.array_agg(id order by id), array[]::uuid[])
  into seed_ids_sorted from pg_catalog.unnest(seed_team_ids) as ids(id);
  select coalesce(pg_catalog.array_agg(id order by id), array[]::uuid[])
  into entry_ids_sorted from pg_catalog.unnest(entry_team_ids) as ids(id);
  if input_ids_sorted is distinct from seed_ids_sorted
     or input_ids_sorted is distinct from entry_ids_sorted then
    return false;
  end if;

  for item in select value from pg_catalog.jsonb_array_elements(p_snapshot -> 'byeTeamIds')
  loop
    if pg_catalog.jsonb_typeof(item) <> 'string'
       or item #>> '{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return false;
    end if;
    team_id := (item #>> '{}')::uuid;
    if item #>> '{}' <> team_id::text
       or team_id = any(bye_team_ids)
       or not exists (
         select 1 from pg_catalog.jsonb_array_elements(p_snapshot -> 'qualified') as q(value)
         where q.value ->> 'teamId' = team_id::text
           and q.value ->> 'rank' = '1'
       ) then
      return false;
    end if;
    bye_team_ids := pg_catalog.array_append(bye_team_ids, team_id);
  end loop;

  expected_bye_count := case when bye_rule = 'fill-best-next'
    then 0 else bracket_size - entrant_count end;
  if pg_catalog.cardinality(bye_team_ids) <> expected_bye_count then
    return false;
  end if;

  while pg_catalog.cardinality(seed_order) < bracket_size loop
    next_seed_order := array[]::integer[];
    foreach seed_no in array seed_order
    loop
      next_seed_order := pg_catalog.array_append(next_seed_order, seed_no);
      next_seed_order := pg_catalog.array_append(
        next_seed_order, pg_catalog.cardinality(seed_order) * 2 + 1 - seed_no
      );
    end loop;
    seed_order := next_seed_order;
  end loop;

  if pg_catalog.jsonb_array_length(p_snapshot -> 'firstRound') <> bracket_size / 2 then
    return false;
  end if;

  for match_index in 1..(bracket_size / 2)
  loop
    seed_a := seed_order[(match_index * 2) - 1];
    seed_b := seed_order[match_index * 2];
    expected_team_a_id := case when seed_a <= entrant_count then seed_team_ids[seed_a] else null end;
    expected_team_b_id := case when seed_b <= entrant_count then seed_team_ids[seed_b] else null end;
    if seed_a > entrant_count and seed_b <= entrant_count then
      expected_bye_team_ids := pg_catalog.array_append(expected_bye_team_ids, expected_team_b_id);
    elsif seed_b > entrant_count and seed_a <= entrant_count then
      expected_bye_team_ids := pg_catalog.array_append(expected_bye_team_ids, expected_team_a_id);
    elsif seed_a > entrant_count or seed_b > entrant_count then
      return false;
    end if;

    match_item := p_snapshot -> 'firstRound' -> (match_index - 1);
    if pg_catalog.jsonb_typeof(match_item) <> 'object'
       or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(match_item)) <> 3
       or not (match_item ?& array['matchKey', 'teamAId', 'teamBId'])
       or pg_catalog.jsonb_typeof(match_item -> 'matchKey') <> 'string'
       or match_item ->> 'matchKey' <> (case when target_format = 'single_elim'
            then 'se:r1:m' || match_index::text
            else 'de:wb:r1:m' || match_index::text end)
       or (pg_catalog.jsonb_typeof(match_item -> 'teamAId') not in ('string', 'null'))
       or (pg_catalog.jsonb_typeof(match_item -> 'teamBId') not in ('string', 'null')) then
      return false;
    end if;
    team_a_id := case when pg_catalog.jsonb_typeof(match_item -> 'teamAId') = 'null'
      then null else (match_item ->> 'teamAId')::uuid end;
    team_b_id := case when pg_catalog.jsonb_typeof(match_item -> 'teamBId') = 'null'
      then null else (match_item ->> 'teamBId')::uuid end;
    if (team_a_id is not null and match_item ->> 'teamAId' <> team_a_id::text)
       or (team_b_id is not null and match_item ->> 'teamBId' <> team_b_id::text)
       or team_a_id is distinct from expected_team_a_id
       or team_b_id is distinct from expected_team_b_id then
      return false;
    end if;

    select match.* into match_row
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.division_id = target_division_id
      and match.stage_id = p_stage_id
      and match.match_key = match_item ->> 'matchKey'
      and match.round_no = 1;
    if not found then
      return false;
    end if;
    select value into fill_item
    from pg_catalog.jsonb_array_elements(p_fills) as fill(value)
    where fill.value ->> 'match_id' = match_row.id::text;
    fill_was_submitted := found;
    if fill_was_submitted then
      team_a_id := case when pg_catalog.jsonb_typeof(fill_item -> 'team_a_id') = 'null'
        then null else (fill_item ->> 'team_a_id')::uuid end;
      team_b_id := case when pg_catalog.jsonb_typeof(fill_item -> 'team_b_id') = 'null'
        then null else (fill_item ->> 'team_b_id')::uuid end;
    else
      team_a_id := match_row.team_a_id;
      team_b_id := match_row.team_b_id;
    end if;
    if team_a_id is distinct from expected_team_a_id
       or team_b_id is distinct from expected_team_b_id then
      return false;
    end if;
  end loop;

  select pg_catalog.count(*)::integer into match_index
  from public.matches as match
  where match.tournament_id = p_tournament_id
    and match.division_id = target_division_id
    and match.stage_id = p_stage_id
    and match.round_no = 1
    and match.match_key ~ case when target_format = 'single_elim'
      then '^se:r1:m[1-9][0-9]*$' else '^de:wb:r1:m[1-9][0-9]*$' end;
  if match_index <> bracket_size / 2 then
    return false;
  end if;

  select coalesce(pg_catalog.array_agg(id order by id), array[]::uuid[])
  into bye_ids_sorted from pg_catalog.unnest(bye_team_ids) as ids(id);
  select coalesce(pg_catalog.array_agg(id order by id), array[]::uuid[])
  into expected_bye_ids_sorted from pg_catalog.unnest(expected_bye_team_ids) as ids(id);
  if bye_ids_sorted is distinct from expected_bye_ids_sorted then
    return false;
  end if;

  return true;
exception
  when others then
    return false;
end;
$$;

revoke all on function private.advancement_snapshot_valid_v1(uuid,uuid,jsonb,jsonb,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.advancement_snapshot_valid_v1(uuid,uuid,jsonb,jsonb,jsonb)
  to postgres;

create function private.guard_stage_pairing_config_v1()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  previous_format text;
  previous_config jsonb;
  next_format text;
  next_config jsonb;
begin
  if new.config is null or pg_catalog.jsonb_typeof(new.config) <> 'object' then
    raise exception using errcode = '22023', message = 'invalid_pairing_config';
  end if;

  if (new.config ? 'pairingRule' and (
        pg_catalog.jsonb_typeof(new.config -> 'pairingRule') <> 'string'
        or new.config ->> 'pairingRule'
           not in ('crossover-v1', 'draw-v1', 'avoid-v1')
      ))
     or (new.config ? 'byeRule' and (
        pg_catalog.jsonb_typeof(new.config -> 'byeRule') <> 'string'
        or new.config ->> 'byeRule' not in ('draw', 'fill-best-next')
        or new.config ->> 'pairingRule' is distinct from 'draw-v1'
      )) then
    raise exception using errcode = '22023', message = 'invalid_pairing_config';
  end if;

  if new.config ? 'pairingRule'
     and new.config ->> 'pairingRule' in ('crossover-v1', 'draw-v1') then
    select stage.format::text, stage.config
    into previous_format, previous_config
    from public.stages as stage
    where stage.tournament_id = new.tournament_id
      and stage.division_id = new.division_id
      and stage.id is distinct from new.id
      and stage.stage_order < new.stage_order
    order by stage.stage_order desc
    limit 1;

    if not private.stage_pairing_config_valid_v1(
      previous_format, previous_config, new.format::text, new.config
    ) then
      raise exception using errcode = '22023', message = 'invalid_pairing_config';
    end if;
  elsif new.config ? 'byeRule'
        and not private.stage_pairing_config_valid_v1(
          null, null, new.format::text, new.config
        ) then
    raise exception using errcode = '22023', message = 'invalid_pairing_config';
  end if;

  select stage.format::text, stage.config
  into next_format, next_config
  from public.stages as stage
  where stage.tournament_id = new.tournament_id
    and stage.division_id = new.division_id
    and stage.id is distinct from new.id
    and stage.stage_order = new.stage_order + 1;
  if found and not private.stage_pairing_config_valid_v1(
    new.format::text, new.config, next_format, next_config
  ) then
    raise exception using errcode = '22023', message = 'invalid_pairing_config';
  end if;

  return new;
end;
$$;

revoke all on function private.guard_stage_pairing_config_v1()
  from public, anon, authenticated, service_role;
grant execute on function private.guard_stage_pairing_config_v1() to postgres;

create trigger stages_pairing_config_insert
before insert on public.stages
for each row execute function private.guard_stage_pairing_config_v1();

create trigger stages_pairing_config_update
before update of format, config on public.stages
for each row execute function private.guard_stage_pairing_config_v1();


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
declare
  time_config jsonb;
  time_mode text;
  advance_count integer;
  group_count integer;
  next_stage_entrant_count bigint;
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

  if p_format = 'group_double_elim' then
    group_count := (p_config ->> 'groupCount')::integer;
    if p_config -> 'advanceCount' <> 'null'::jsonb then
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
      previous_format, previous_config, format_value, config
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
       )
       or (
         format_value = 'group_double_elim'
         and config -> 'advanceCount' <> 'null'::jsonb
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
         and not private.stage_placement_tie_boundary_valid_v1(
           format_value, config, stage_entrant_count
         ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      if format_value = 'group_double_elim'
         and not private.stage_group_double_elim_tie_boundary_valid_v1(
           config, stage_entrant_count
         ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      next_stage_entrant_count := advance_count;

      if next_stage_entrant_count < 2
         or next_stage_entrant_count >= stage_entrant_count then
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

create or replace function private.guard_stage_graph_config_v1()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  old_signature jsonb;
  new_signature jsonb;
  successor_id uuid;
begin
  old_signature := pg_catalog.jsonb_build_array(
    old.format::text,
    case when old.format = 'round_robin' then
      case when old.config ? 'groupCount'
        then pg_catalog.jsonb_build_array(true, old.config -> 'groupCount')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when old.format = 'round_robin' then
      case when old.config ? 'groupMethod'
        then pg_catalog.jsonb_build_array(true, old.config -> 'groupMethod')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when old.format = 'round_robin' then
      case when old.config ? 'sameUnit'
        then pg_catalog.jsonb_build_array(true, old.config -> 'sameUnit')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when old.format = 'swiss'
      then coalesce(old.config -> 'roundCount', '3'::jsonb) else 'null'::jsonb end,
    case when old.format = 'double_elim'
      then coalesce(old.config -> 'grandFinal', '"none"'::jsonb) else 'null'::jsonb end,
    case when old.format in ('single_elim', 'double_elim')
      then coalesce(old.config -> 'placementScope', '2'::jsonb) else 'null'::jsonb end,
    case when old.format = 'double_elim' then
      case when old.config ? 'placementRule'
        then pg_catalog.jsonb_build_array(true, old.config -> 'placementRule')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when old.format in ('single_elim', 'double_elim') then
      case when old.config ? 'tieMode'
        then pg_catalog.jsonb_build_array(true, old.config -> 'tieMode')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when old.format = 'group_double_elim' then
      case when old.config ? 'groupCount'
        then pg_catalog.jsonb_build_array(true, old.config -> 'groupCount')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when old.format = 'group_double_elim' then
      case when old.config ? 'groupMethod'
        then pg_catalog.jsonb_build_array(true, old.config -> 'groupMethod')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when old.format = 'group_double_elim' then
      case when old.config ? 'sameUnit'
        then pg_catalog.jsonb_build_array(true, old.config -> 'sameUnit')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when old.format = 'group_double_elim' then
      case when old.config ? 'placementRule'
        then pg_catalog.jsonb_build_array(true, old.config -> 'placementRule')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when old.format = 'group_double_elim' then
      case when old.config ? 'placementScope'
        then pg_catalog.jsonb_build_array(true, old.config -> 'placementScope')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when old.format = 'group_double_elim' then
      case when old.config ? 'tieMode'
        then pg_catalog.jsonb_build_array(true, old.config -> 'tieMode')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when old.config ? 'pairingRule'
      then pg_catalog.jsonb_build_array(true, old.config -> 'pairingRule')
      else pg_catalog.jsonb_build_array(false) end,
    case when old.config ? 'byeRule'
      then pg_catalog.jsonb_build_array(true, old.config -> 'byeRule')
      else pg_catalog.jsonb_build_array(false) end,
    coalesce(old.config -> 'advanceCount', 'null'::jsonb)
  );

  new_signature := pg_catalog.jsonb_build_array(
    new.format::text,
    case when new.format = 'round_robin' then
      case when new.config ? 'groupCount'
        then pg_catalog.jsonb_build_array(true, new.config -> 'groupCount')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when new.format = 'round_robin' then
      case when new.config ? 'groupMethod'
        then pg_catalog.jsonb_build_array(true, new.config -> 'groupMethod')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when new.format = 'round_robin' then
      case when new.config ? 'sameUnit'
        then pg_catalog.jsonb_build_array(true, new.config -> 'sameUnit')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when new.format = 'swiss'
      then coalesce(new.config -> 'roundCount', '3'::jsonb) else 'null'::jsonb end,
    case when new.format = 'double_elim'
      then coalesce(new.config -> 'grandFinal', '"none"'::jsonb) else 'null'::jsonb end,
    case when new.format in ('single_elim', 'double_elim')
      then coalesce(new.config -> 'placementScope', '2'::jsonb) else 'null'::jsonb end,
    case when new.format = 'double_elim' then
      case when new.config ? 'placementRule'
        then pg_catalog.jsonb_build_array(true, new.config -> 'placementRule')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when new.format in ('single_elim', 'double_elim') then
      case when new.config ? 'tieMode'
        then pg_catalog.jsonb_build_array(true, new.config -> 'tieMode')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when new.format = 'group_double_elim' then
      case when new.config ? 'groupCount'
        then pg_catalog.jsonb_build_array(true, new.config -> 'groupCount')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when new.format = 'group_double_elim' then
      case when new.config ? 'groupMethod'
        then pg_catalog.jsonb_build_array(true, new.config -> 'groupMethod')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when new.format = 'group_double_elim' then
      case when new.config ? 'sameUnit'
        then pg_catalog.jsonb_build_array(true, new.config -> 'sameUnit')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when new.format = 'group_double_elim' then
      case when new.config ? 'placementRule'
        then pg_catalog.jsonb_build_array(true, new.config -> 'placementRule')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when new.format = 'group_double_elim' then
      case when new.config ? 'placementScope'
        then pg_catalog.jsonb_build_array(true, new.config -> 'placementScope')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when new.format = 'group_double_elim' then
      case when new.config ? 'tieMode'
        then pg_catalog.jsonb_build_array(true, new.config -> 'tieMode')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when new.config ? 'pairingRule'
      then pg_catalog.jsonb_build_array(true, new.config -> 'pairingRule')
      else pg_catalog.jsonb_build_array(false) end,
    case when new.config ? 'byeRule'
      then pg_catalog.jsonb_build_array(true, new.config -> 'byeRule')
      else pg_catalog.jsonb_build_array(false) end,
    coalesce(new.config -> 'advanceCount', 'null'::jsonb)
  );

  if old_signature = new_signature then
    return new;
  end if;

  -- This is the same tournament-scoped lock used by schedule persistence and
  -- the schedule-revision triggers.  It makes the subsequent existence check
  -- and this UPDATE indivisible from a concurrent match insert/replacement.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      old.tournament_id::text,
      684033561924879125::bigint
    )
  );

  select stage.id
  into successor_id
  from public.stages as stage
  where stage.division_id = old.division_id
    and stage.stage_order > old.stage_order
  order by stage.stage_order
  limit 1;

  if exists (
    select 1
    from public.matches as match
    where match.stage_id = old.id
       or match.stage_id = successor_id
  ) or exists (
    select 1
    from public.stage_draws as draw
    where draw.stage_id in (old.id, successor_id)
      and draw.is_current
  ) then
    raise exception using
      errcode = '55000',
      message = 'stage_graph_locked';
  end if;

  return new;
end;
$$;

drop function public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb);

create function public.apply_advancement_v1(
  p_tournament_id uuid,
  p_target_stage_id uuid,
  p_expected_revision bigint,
  p_entries jsonb,
  p_fills jsonb,
  p_advancement_snapshot jsonb default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  target_stage_name text;
  current_revision bigint;
  next_revision bigint;
  marker text;
  target_division_id uuid;
  target_stage_order integer;
  target_format text;
  target_config jsonb;
  source_format text;
  source_config jsonb;
  entry_json jsonb;
  fill_json jsonb;
  entry_team_id uuid;
  match_id uuid;
  next_team_a_id uuid;
  next_team_b_id uuid;
  match_row public.matches%rowtype;
  seen_entry_teams uuid[] := array[]::uuid[];
  seen_match_ids uuid[] := array[]::uuid[];
  group_number numeric;
  seed_number numeric;
  changed integer;
  entries_changed boolean := false;
  entry_count integer;
  fill_count integer;
  current_draw_version integer;
  current_draw_snapshot jsonb;
  current_draw_id uuid;
  latest_draw_version integer;
  next_draw_version integer;
  has_current_draw boolean := false;
  write_draw boolean := false;
  draw_reason text;
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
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
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;
  if p_expected_revision is null or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stale_revision'
    );
  end if;
  if p_expected_revision >= 9223372036854775807
     or p_target_stage_id is null
     or p_entries is null or pg_catalog.jsonb_typeof(p_entries) <> 'array'
     or p_fills is null or pg_catalog.jsonb_typeof(p_fills) <> 'array'
     or pg_catalog.octet_length(p_entries::text) > 8388608
     or pg_catalog.octet_length(p_fills::text) > 8388608
     or (p_advancement_snapshot is not null and (
       pg_catalog.jsonb_typeof(p_advancement_snapshot) <> 'object'
       or pg_catalog.octet_length(p_advancement_snapshot::text) > 8388608
     )) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  entry_count := pg_catalog.jsonb_array_length(p_entries);
  fill_count := pg_catalog.jsonb_array_length(p_fills);
  if entry_count < 2 or entry_count > 20000 or fill_count > 20000 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  select stage.division_id, stage.stage_order, stage.format::text, stage.config
  into target_division_id, target_stage_order, target_format, target_config
  from public.stages as stage
  where stage.id = p_target_stage_id
    and stage.tournament_id = p_tournament_id;
  if target_division_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;
  if target_stage_order <= 1 or not exists (
    select 1
    from public.stages as previous_stage
    where previous_stage.tournament_id = p_tournament_id
      and previous_stage.division_id = target_division_id
      and previous_stage.stage_order = target_stage_order - 1
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;
  select previous_stage.format::text, previous_stage.config
  into source_format, source_config
  from public.stages as previous_stage
  where previous_stage.tournament_id = p_tournament_id
    and previous_stage.division_id = target_division_id
    and previous_stage.stage_order = target_stage_order - 1;
  if not private.stage_pairing_config_valid_v1(
    source_format, source_config, target_format, target_config
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  -- Validate both closed payloads completely before the first DML. Slot fills
  -- belong to this target stage; that includes its later rounds, where legal
  -- bracket re-propagation can replace or clear unscored downstream slots.
  begin
    for entry_json in
      select item.value from pg_catalog.jsonb_array_elements(p_entries) as item(value)
    loop
      if pg_catalog.jsonb_typeof(entry_json) <> 'object'
         or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(entry_json)) <> 3
         or not (entry_json ?& array['team_id', 'group_no', 'seed_in_stage'])
         or pg_catalog.jsonb_typeof(entry_json -> 'team_id') <> 'string'
         or (entry_json ->> 'team_id') !~*
           '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or pg_catalog.jsonb_typeof(entry_json -> 'group_no') not in ('number', 'null')
         or pg_catalog.jsonb_typeof(entry_json -> 'seed_in_stage') not in ('number', 'null') then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;

      entry_team_id := (entry_json ->> 'team_id')::uuid;
      if entry_team_id = any(seen_entry_teams)
         or not exists (
           select 1 from public.teams as team
           where team.id = entry_team_id
             and team.tournament_id = p_tournament_id
             and team.division_id = target_division_id
         ) then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;
      seen_entry_teams := pg_catalog.array_append(seen_entry_teams, entry_team_id);

      if pg_catalog.jsonb_typeof(entry_json -> 'group_no') = 'number' then
        group_number := (entry_json ->> 'group_no')::numeric;
        if group_number <> pg_catalog.trunc(group_number)
           or group_number not between 1 and 2147483647 then
          return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
        end if;
      end if;
      if pg_catalog.jsonb_typeof(entry_json -> 'seed_in_stage') = 'number' then
        seed_number := (entry_json ->> 'seed_in_stage')::numeric;
        if seed_number <> pg_catalog.trunc(seed_number)
           or seed_number not between 1 and 2147483647 then
          return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
        end if;
      end if;
    end loop;

    with requested_entries as (
      select
        (item.value ->> 'team_id')::uuid as team_id,
        (item.value ->> 'group_no')::integer as group_no,
        (item.value ->> 'seed_in_stage')::integer as seed_in_stage
      from pg_catalog.jsonb_array_elements(p_entries) as item(value)
    ),
    current_entries as (
      select entry.team_id, entry.group_no, entry.seed_in_stage
      from public.stage_entries as entry
      where entry.tournament_id = p_tournament_id
        and entry.division_id = target_division_id
        and entry.stage_id = p_target_stage_id
    )
    select exists (
      (select * from current_entries except select * from requested_entries)
    ) or exists (
      (select * from requested_entries except select * from current_entries)
    )
    into entries_changed;

    if entries_changed and exists (
      select 1
      from public.matches as target_match
      where target_match.tournament_id = p_tournament_id
        and target_match.division_id = target_division_id
        and target_match.stage_id = p_target_stage_id
        and (target_match.score_a is not null
          or target_match.score_b is not null
          or target_match.end_scores is not null
          or target_match.status in (
            'playing'::public.match_status,
            'done'::public.match_status
          ))
    ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'blocked_dependency'
      );
    end if;

    for fill_json in
      select item.value from pg_catalog.jsonb_array_elements(p_fills) as item(value)
    loop
      if pg_catalog.jsonb_typeof(fill_json) <> 'object'
         or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(fill_json)) <> 3
         or not (fill_json ?& array['match_id', 'team_a_id', 'team_b_id'])
         or pg_catalog.jsonb_typeof(fill_json -> 'match_id') <> 'string'
         or (fill_json ->> 'match_id') !~*
           '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or pg_catalog.jsonb_typeof(fill_json -> 'team_a_id') not in ('string', 'null')
         or pg_catalog.jsonb_typeof(fill_json -> 'team_b_id') not in ('string', 'null')
         or (pg_catalog.jsonb_typeof(fill_json -> 'team_a_id') = 'string'
           and (fill_json ->> 'team_a_id') !~*
             '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
         or (pg_catalog.jsonb_typeof(fill_json -> 'team_b_id') = 'string'
           and (fill_json ->> 'team_b_id') !~*
             '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;

      match_id := (fill_json ->> 'match_id')::uuid;
      next_team_a_id := case when pg_catalog.jsonb_typeof(fill_json -> 'team_a_id') = 'null'
        then null else (fill_json ->> 'team_a_id')::uuid end;
      next_team_b_id := case when pg_catalog.jsonb_typeof(fill_json -> 'team_b_id') = 'null'
        then null else (fill_json ->> 'team_b_id')::uuid end;

      if match_id = any(seen_match_ids)
         or (next_team_a_id is not null and next_team_a_id = next_team_b_id)
         or not exists (
           select 1
           from public.matches as match
           join public.stages as stage
             on stage.id = match.stage_id
            and stage.tournament_id = match.tournament_id
            and stage.division_id = match.division_id
           where match.id = match_id
             and match.tournament_id = p_tournament_id
             and match.division_id = target_division_id
             and match.stage_id = p_target_stage_id
             and stage.id = p_target_stage_id
         ) then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;
      seen_match_ids := pg_catalog.array_append(seen_match_ids, match_id);

      if (next_team_a_id is not null and (
            not exists (
              select 1 from public.teams as team
              where team.id = next_team_a_id
                and team.tournament_id = p_tournament_id
                and team.division_id = target_division_id
            ) or not (next_team_a_id = any(seen_entry_teams))
          ))
         or (next_team_b_id is not null and (
            not exists (
              select 1 from public.teams as team
              where team.id = next_team_b_id
                and team.tournament_id = p_tournament_id
                and team.division_id = target_division_id
            ) or not (next_team_b_id = any(seen_entry_teams))
          )) then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;

      select match.*
      into match_row
      from public.matches as match
      where match.id = match_id
        and match.tournament_id = p_tournament_id
        and match.stage_id = p_target_stage_id
        and match.division_id = target_division_id;

      if not found then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;
      if (match_row.team_a_id is distinct from next_team_a_id
          or match_row.team_b_id is distinct from next_team_b_id)
         and (match_row.score_a is not null
           or match_row.score_b is not null
           or match_row.end_scores is not null
           or match_row.status in ('playing'::public.match_status, 'done'::public.match_status)) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'blocked_dependency'
        );
      end if;
    end loop;

    -- A roster replacement cannot leave an old, non-member team in a match
    -- whose fill was omitted from the payload. Treat omitted fills as the
    -- current slot values and validate the complete effective target-stage
    -- bracket before either entries or matches are written.
    if exists (
      with effective_matches as (
        select
          case when submitted.value is null then target_match.team_a_id
            else (submitted.value ->> 'team_a_id')::uuid end as team_a_id,
          case when submitted.value is null then target_match.team_b_id
            else (submitted.value ->> 'team_b_id')::uuid end as team_b_id
        from public.matches as target_match
        left join lateral (
          select item.value
          from pg_catalog.jsonb_array_elements(p_fills) as item(value)
          where item.value ->> 'match_id' = target_match.id::text
        ) as submitted on true
        where target_match.tournament_id = p_tournament_id
          and target_match.division_id = target_division_id
          and target_match.stage_id = p_target_stage_id
      )
      select 1
      from effective_matches
      where (team_a_id is not null and not (team_a_id = any(seen_entry_teams)))
         or (team_b_id is not null and not (team_b_id = any(seen_entry_teams)))
    ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    select draw.id, draw.version, draw.snapshot
    into current_draw_id, current_draw_version, current_draw_snapshot
    from public.stage_draws as draw
    where draw.tournament_id = p_tournament_id
      and draw.stage_id = p_target_stage_id
      and draw.is_current
    for update;
    has_current_draw := found;

    if p_advancement_snapshot is null then
      if target_config ->> 'pairingRule' = 'draw-v1'
         or target_config ? 'byeRule'
         or (has_current_draw and current_draw_snapshot ->> 'kind' = 'advancement') then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
    else
      if not private.advancement_snapshot_valid_v1(
        p_tournament_id, p_target_stage_id, p_entries, p_fills,
        p_advancement_snapshot
      ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      select coalesce(pg_catalog.max(draw.version), 0)
      into latest_draw_version
      from public.stage_draws as draw
      where draw.tournament_id = p_tournament_id
        and draw.stage_id = p_target_stage_id;

      if has_current_draw
         and current_draw_snapshot ->> 'kind' = 'advancement'
         and current_draw_snapshot = p_advancement_snapshot then
        write_draw := false;
      elsif has_current_draw
            and current_draw_snapshot ->> 'kind' = 'advancement'
            and not entries_changed then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      else
        write_draw := true;
        draw_reason := case
          when has_current_draw
            and current_draw_snapshot ->> 'kind' = 'advancement'
            then '晉級名單或名次變更'
          else '晉級時建立抽籤快照'
        end;
      end if;

      if write_draw then
        if latest_draw_version >= 2147483647 then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'version_exhausted'
          );
        end if;
        if exists (
          select 1 from public.matches as match
          where match.tournament_id = p_tournament_id
            and match.division_id = target_division_id
            and match.stage_id = p_target_stage_id
            and (match.score_a is not null
              or match.score_b is not null
              or match.end_scores is not null
              or match.status in (
                'playing'::public.match_status,
                'done'::public.match_status
              ))
        ) then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'blocked_dependency'
          );
        end if;
        next_draw_version := latest_draw_version + 1;
      end if;
    end if;
  exception when others then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end;

  if entries_changed then
    delete from public.stage_entries as entry
    where entry.tournament_id = p_tournament_id
      and entry.division_id = target_division_id
      and entry.stage_id = p_target_stage_id;

    insert into public.stage_entries (
      tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
    )
    select
      p_tournament_id,
      target_division_id,
      p_target_stage_id,
      (item.value ->> 'team_id')::uuid,
      (item.value ->> 'group_no')::integer,
      (item.value ->> 'seed_in_stage')::integer
    from pg_catalog.jsonb_array_elements(p_entries) as item(value);
  end if;

  for fill_json in
    select item.value from pg_catalog.jsonb_array_elements(p_fills) as item(value)
  loop
    match_id := (fill_json ->> 'match_id')::uuid;
    next_team_a_id := case when pg_catalog.jsonb_typeof(fill_json -> 'team_a_id') = 'null'
      then null else (fill_json ->> 'team_a_id')::uuid end;
    next_team_b_id := case when pg_catalog.jsonb_typeof(fill_json -> 'team_b_id') = 'null'
      then null else (fill_json ->> 'team_b_id')::uuid end;

    select match.*
    into match_row
    from public.matches as match
    where match.id = match_id
      and match.tournament_id = p_tournament_id
      and match.division_id = target_division_id
      and match.stage_id = p_target_stage_id;

    if match_row.team_a_id is distinct from next_team_a_id
       or match_row.team_b_id is distinct from next_team_b_id then
      update public.matches as match
      set team_a_id = next_team_a_id,
          team_b_id = next_team_b_id
      where match.id = match_id
        and match.tournament_id = p_tournament_id
        and match.stage_id = p_target_stage_id
        and match.division_id = target_division_id
        and match.team_a_id is not distinct from match_row.team_a_id
        and match.team_b_id is not distinct from match_row.team_b_id
        and match.score_a is null
        and match.score_b is null
        and match.end_scores is null
        and match.status = 'pending'::public.match_status;
      get diagnostics changed = row_count;
      if changed <> 1 then
        raise exception using errcode = '40001', message = 'apply_advancement_v1 match CAS failed';
      end if;
    end if;
  end loop;

  if write_draw then
    if has_current_draw then
      update public.stage_draws as draw
      set is_current = false
      where draw.tournament_id = p_tournament_id
        and draw.stage_id = p_target_stage_id
        and draw.is_current;
    end if;

    select stage.name into target_stage_name
    from public.stages as stage
    where stage.id = p_target_stage_id
      and stage.tournament_id = p_tournament_id;

    insert into public.stage_draws (
      tournament_id, division_id, stage_id, version, is_current,
      snapshot, created_by
    ) values (
      p_tournament_id, target_division_id, p_target_stage_id,
      next_draw_version, true, p_advancement_snapshot, (select auth.uid())
    );

    insert into public.stage_draw_audits (
      stage_id, tournament_id, stage_name, actor, reason,
      prev_version, next_version, prev_groups, next_groups
    ) values (
      p_target_stage_id, p_tournament_id, target_stage_name, (select auth.uid()),
      draw_reason,
      case when has_current_draw then current_draw_version else null end,
      next_draw_version,
      case when has_current_draw then current_draw_snapshot else null end,
      p_advancement_snapshot
    );
  end if;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001', message = 'apply_advancement_v1 revision invariant failed';
  end if;

  return pg_catalog.jsonb_build_object(
    'version', 1, 'ok', true, 'revision', next_revision
  );
end;
$$;

revoke all on function public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)
  to authenticated;

create function public.redraw_advancement_v1(
  p_tournament_id uuid,
  p_target_stage_id uuid,
  p_expected_revision bigint,
  p_reason text,
  p_entries jsonb,
  p_fills jsonb,
  p_advancement_snapshot jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_revision bigint;
  v_next_revision bigint;
  v_marker text;
  v_division_id uuid;
  v_stage_order integer;
  v_format text;
  v_config jsonb;
  v_stage_name text;
  v_source_format text;
  v_source_config jsonb;
  v_draw_version integer;
  v_current_snapshot jsonb;
  v_latest_version integer;
  v_next_version integer;
  v_current_entries jsonb;
  v_entry jsonb;
  v_fill jsonb;
  v_match public.matches%rowtype;
  v_team_id uuid;
  v_team_a_id uuid;
  v_team_b_id uuid;
  v_match_id uuid;
  v_seen_teams uuid[] := array[]::uuid[];
  v_seen_matches uuid[] := array[]::uuid[];
  v_changed integer;
  v_fill_count integer;
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  v_marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(',' || coalesce(v_marker, '') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_transaction_state');
  end if;
  select tournament.schedule_revision into v_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id
    and tournament.owner_id = (select auth.uid());
  if v_revision is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;
  if p_expected_revision is null or p_expected_revision <> v_revision then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'stale_revision');
  end if;
  if p_reason is null
     or pg_catalog.char_length(p_reason) > 200
     or pg_catalog.char_length(pg_catalog.btrim(p_reason, E' \t\n\r\f\013')) not between 1 and 200 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_reason');
  end if;
  if p_expected_revision >= 9223372036854775807
     or p_target_stage_id is null
     or p_entries is null or pg_catalog.jsonb_typeof(p_entries) <> 'array'
     or p_fills is null or pg_catalog.jsonb_typeof(p_fills) <> 'array'
     or p_advancement_snapshot is null
     or pg_catalog.jsonb_typeof(p_advancement_snapshot) <> 'object'
     or pg_catalog.octet_length(p_entries::text) > 8388608
     or pg_catalog.octet_length(p_fills::text) > 8388608
     or pg_catalog.octet_length(p_advancement_snapshot::text) > 8388608 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;
  if pg_catalog.jsonb_array_length(p_entries) < 2
     or pg_catalog.jsonb_array_length(p_entries) > 20000 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;
  if pg_catalog.jsonb_array_length(p_fills) < 1
     or pg_catalog.jsonb_array_length(p_fills) > 20000 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  select stage.division_id, stage.stage_order, stage.format::text, stage.config, stage.name
  into v_division_id, v_stage_order, v_format, v_config, v_stage_name
  from public.stages as stage
  where stage.id = p_target_stage_id
    and stage.tournament_id = p_tournament_id;
  if v_division_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;
  if v_stage_order <= 1 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'tournament_published');
  end if;
  select source.format::text, source.config
  into v_source_format, v_source_config
  from public.stages as source
  where source.tournament_id = p_tournament_id
    and source.division_id = v_division_id
    and source.stage_order = v_stage_order - 1;
  if not found
     or v_config ->> 'pairingRule' is distinct from 'draw-v1'
     or not private.stage_pairing_config_valid_v1(
       v_source_format, v_source_config, v_format, v_config
     ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  select draw.version, draw.snapshot
  into v_draw_version, v_current_snapshot
  from public.stage_draws as draw
  where draw.tournament_id = p_tournament_id
    and draw.stage_id = p_target_stage_id
    and draw.is_current
  for update;
  if not found or v_current_snapshot ->> 'kind' is distinct from 'advancement' then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'draw_not_found');
  end if;
  select coalesce(pg_catalog.max(draw.version), 0) into v_latest_version
  from public.stage_draws as draw
  where draw.tournament_id = p_tournament_id
    and draw.stage_id = p_target_stage_id;
  if v_latest_version >= 2147483647 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'version_exhausted');
  end if;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', entry.team_id, 'group_no', entry.group_no,
    'seed_in_stage', entry.seed_in_stage
  ) order by entry.seed_in_stage), '[]'::jsonb)
  into v_current_entries
  from public.stage_entries as entry
  where entry.tournament_id = p_tournament_id
    and entry.division_id = v_division_id
    and entry.stage_id = p_target_stage_id;
  if not private.advancement_snapshot_valid_v1(
    p_tournament_id, p_target_stage_id, v_current_entries, '[]'::jsonb,
    v_current_snapshot
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'draw_not_found');
  end if;

  if exists (
    select 1 from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.division_id = v_division_id
      and match.stage_id = p_target_stage_id
      and (match.score_a is not null or match.score_b is not null
        or match.end_scores is not null
        or match.status in ('playing'::public.match_status, 'done'::public.match_status))
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'affected_results');
  end if;
  if not private.advancement_snapshot_valid_v1(
    p_tournament_id, p_target_stage_id, p_entries, p_fills,
    p_advancement_snapshot
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  v_fill_count := pg_catalog.jsonb_array_length(p_fills);
  if v_fill_count <> pg_catalog.jsonb_array_length(
    p_advancement_snapshot -> 'firstRound'
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;
  begin
    for v_entry in select value from pg_catalog.jsonb_array_elements(p_entries)
    loop
      v_team_id := (v_entry ->> 'team_id')::uuid;
      if v_team_id = any(v_seen_teams) then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;
      v_seen_teams := pg_catalog.array_append(v_seen_teams, v_team_id);
    end loop;

    for v_fill in select value from pg_catalog.jsonb_array_elements(p_fills)
    loop
      if pg_catalog.jsonb_typeof(v_fill) <> 'object'
         or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(v_fill)) <> 3
         or not (v_fill ?& array['match_id', 'team_a_id', 'team_b_id'])
         or pg_catalog.jsonb_typeof(v_fill -> 'match_id') <> 'string'
         or v_fill ->> 'match_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or pg_catalog.jsonb_typeof(v_fill -> 'team_a_id') not in ('string', 'null')
         or pg_catalog.jsonb_typeof(v_fill -> 'team_b_id') not in ('string', 'null')
         or (pg_catalog.jsonb_typeof(v_fill -> 'team_a_id') = 'string'
           and v_fill ->> 'team_a_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
         or (pg_catalog.jsonb_typeof(v_fill -> 'team_b_id') = 'string'
           and v_fill ->> 'team_b_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;
      v_match_id := (v_fill ->> 'match_id')::uuid;
      v_team_a_id := case when pg_catalog.jsonb_typeof(v_fill -> 'team_a_id') = 'null'
        then null else (v_fill ->> 'team_a_id')::uuid end;
      v_team_b_id := case when pg_catalog.jsonb_typeof(v_fill -> 'team_b_id') = 'null'
        then null else (v_fill ->> 'team_b_id')::uuid end;
      if v_match_id = any(v_seen_matches)
         or (v_team_a_id is not null and not (v_team_a_id = any(v_seen_teams)))
         or (v_team_b_id is not null and not (v_team_b_id = any(v_seen_teams))) then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;
      v_seen_matches := pg_catalog.array_append(v_seen_matches, v_match_id);
      select match.* into v_match
      from public.matches as match
      where match.id = v_match_id
        and match.tournament_id = p_tournament_id
        and match.division_id = v_division_id
        and match.stage_id = p_target_stage_id;
      if not found or v_match.round_no <> 1
         or v_match.match_key !~ (case when v_format = 'single_elim'
           then '^se:r1:m[1-9][0-9]*$' else '^de:wb:r1:m[1-9][0-9]*$' end)
         or not exists (
           select 1 from pg_catalog.jsonb_array_elements(
             p_advancement_snapshot -> 'firstRound'
           ) as first_round(value)
           where first_round.value ->> 'matchKey' = v_match.match_key
         ) then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;
    end loop;
    if v_fill_count <> pg_catalog.jsonb_array_length(
      p_advancement_snapshot -> 'firstRound'
    ) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
    end if;
  exception when others then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end;

  delete from public.stage_entries as entry
  where entry.tournament_id = p_tournament_id
    and entry.division_id = v_division_id
    and entry.stage_id = p_target_stage_id;
  insert into public.stage_entries (
    tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
  )
  select p_tournament_id, v_division_id, p_target_stage_id,
    (item.value ->> 'team_id')::uuid,
    (item.value ->> 'group_no')::integer,
    (item.value ->> 'seed_in_stage')::integer
  from pg_catalog.jsonb_array_elements(p_entries) as item(value);

  for v_fill in select value from pg_catalog.jsonb_array_elements(p_fills)
  loop
    v_match_id := (v_fill ->> 'match_id')::uuid;
    v_team_a_id := case when pg_catalog.jsonb_typeof(v_fill -> 'team_a_id') = 'null'
      then null else (v_fill ->> 'team_a_id')::uuid end;
    v_team_b_id := case when pg_catalog.jsonb_typeof(v_fill -> 'team_b_id') = 'null'
      then null else (v_fill ->> 'team_b_id')::uuid end;
    select match.* into v_match
    from public.matches as match
    where match.id = v_match_id
      and match.tournament_id = p_tournament_id
      and match.division_id = v_division_id
      and match.stage_id = p_target_stage_id;
    update public.matches as match
    set team_a_id = v_team_a_id, team_b_id = v_team_b_id
    where match.id = v_match_id
      and match.tournament_id = p_tournament_id
      and match.division_id = v_division_id
      and match.stage_id = p_target_stage_id
      and match.round_no = 1
      and match.match_key ~ case when v_format = 'single_elim'
        then '^se:r1:m[1-9][0-9]*$' else '^de:wb:r1:m[1-9][0-9]*$' end
      and match.team_a_id is not distinct from v_match.team_a_id
      and match.team_b_id is not distinct from v_match.team_b_id
      and match.score_a is null and match.score_b is null
      and match.end_scores is null
      and match.status = 'pending'::public.match_status;
    get diagnostics v_changed = row_count;
    if v_changed <> 1 then
      raise exception using errcode = '40001', message = 'redraw_advancement_v1 match CAS failed';
    end if;
  end loop;

  update public.stage_draws as draw
  set is_current = false
  where draw.tournament_id = p_tournament_id
    and draw.stage_id = p_target_stage_id
    and draw.is_current;
  v_next_version := v_latest_version + 1;
  insert into public.stage_draws (
    tournament_id, division_id, stage_id, version, is_current, snapshot, created_by
  ) values (
    p_tournament_id, v_division_id, p_target_stage_id,
    v_next_version, true, p_advancement_snapshot, (select auth.uid())
  );
  insert into public.stage_draw_audits (
    stage_id, tournament_id, stage_name, actor, reason,
    prev_version, next_version, prev_groups, next_groups
  ) values (
    p_target_stage_id, p_tournament_id, v_stage_name, (select auth.uid()),
    pg_catalog.btrim(p_reason, E' \t\n\r\f\013'),
    v_draw_version, v_next_version, v_current_snapshot, p_advancement_snapshot
  );

  v_next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if v_next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001', message = 'redraw_advancement_v1 revision invariant failed';
  end if;
  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'code', 'redrawn',
    'revision', v_next_revision,
    'stage_id', p_target_stage_id,
    'draw_version', v_next_version,
    'snapshot', p_advancement_snapshot
  );
end;
$$;

revoke all on function public.redraw_advancement_v1(uuid,uuid,bigint,text,jsonb,jsonb,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.redraw_advancement_v1(uuid,uuid,bigint,text,jsonb,jsonb,jsonb)
  to authenticated;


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
     or pg_catalog.jsonb_typeof(p_snapshot -> 'inputTeamIds') <> 'array' then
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
    previous_format, previous_config, stage_format, stage_config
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
    if (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_snapshot)) <> 7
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

    if (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_snapshot)) <> 8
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
    if (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_snapshot)) <> 4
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
revoke execute on function private.stage_draw_snapshot_valid_v1(uuid,uuid,jsonb,jsonb)
  from public, anon, authenticated, service_role;

create or replace function private.stage_draw_output_v1(p_snapshot jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_snapshot ->> 'kind'
    when 'groups' then p_snapshot -> 'groups'
    when 'bracket' then p_snapshot -> 'order'
    when 'group_double_elim' then pg_catalog.jsonb_build_object(
      'groups', p_snapshot -> 'groups',
      'bracketOrders', p_snapshot -> 'bracketOrders'
    )
    when 'advancement' then p_snapshot
    else null
  end
$$;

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
  end
$$;

revoke execute on function private.stage_draw_output_v1(jsonb)
  from public, anon, authenticated, service_role;
revoke execute on function private.stage_draw_inputs_v1(jsonb)
  from public, anon, authenticated, service_role;
