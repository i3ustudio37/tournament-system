-- W4 (#582): a first-stage Swiss draw stores the order for the opening fold.
-- CREATE OR REPLACE retains the existing five function identities and ACLs.
-- Rollback: docs/rollback/swiss-first-round-draw-down.sql.

create or replace function private.stage_draw_stage_eligible_v1(
  p_tournament_id uuid,
  p_stage_id uuid
)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.stages as stage
    where stage.id = p_stage_id
      and stage.tournament_id = p_tournament_id
      and (
        stage.format::text in ('single_elim', 'double_elim')
        or stage.format::text = 'group_double_elim'
        or (stage.format::text = 'swiss' and stage.stage_order = 1)
        or (stage.format::text = 'round_robin'
          and (stage.config ? 'groupMethod' or stage.config ? 'sameUnit'))
      )
  )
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
  legacy_matches jsonb;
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
  -- An empty entries array can retain the same entries through an existing
  -- schedule RPC. Its post-write validation still reads the actual rows.
  if stage_format = 'swiss' and pg_catalog.jsonb_array_length(p_entries) = 0 then
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'team_id', entry.team_id, 'group_no', entry.group_no, 'seed_in_stage', entry.seed_in_stage
    )), '[]'::jsonb) into p_entries
    from public.stage_entries as entry
    where entry.tournament_id = p_tournament_id and entry.stage_id = p_stage_id;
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

  if stage_format = 'swiss' then
    if (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_snapshot))
       <> 4 + (case when p_snapshot ? 'adjusted' then 1 else 0 end)
       or not (p_snapshot ?& array['version', 'kind', 'inputTeamIds', 'order'])
       or (p_snapshot -> 'version') is distinct from '1'::jsonb
       or (p_snapshot -> 'kind') is distinct from '"swiss"'::jsonb
       or pg_catalog.jsonb_typeof(p_snapshot -> 'order') is distinct from 'array'
       or pg_catalog.jsonb_array_length(p_snapshot -> 'order') <> pg_catalog.cardinality(input_ids)
       or exists (
         select 1 from pg_catalog.jsonb_array_elements(p_entries) as entry(value)
         where (entry.value -> 'group_no') is distinct from 'null'::jsonb
       )
       or (p_snapshot -> 'inputTeamIds') is distinct from pg_catalog.to_jsonb(input_ids)
       or (select pg_catalog.jsonb_agg(member.value order by member.value)
           from pg_catalog.jsonb_array_elements(p_snapshot -> 'order') as member(value))
          is distinct from (p_snapshot -> 'inputTeamIds') then
      return false;
    end if;

    -- A stage with matches and no current draw can adopt its existing round,
    -- including side orientation and the bye. A missing row is not a redraw.
    if not exists (
      select 1 from public.stage_draws as draw
      where draw.tournament_id = p_tournament_id and draw.stage_id = p_stage_id and draw.is_current
    ) then
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'match_key', match.match_key, 'round_no', match.round_no, 'group_no', match.group_no,
        'team_a_id', match.team_a_id, 'team_b_id', match.team_b_id
      )) into legacy_matches
      from public.matches as match
      where match.tournament_id = p_tournament_id and match.stage_id = p_stage_id;
      if legacy_matches is not null and (
         p_snapshot ? 'adjusted' or not private.stage_draw_matches_valid_v1(p_snapshot, legacy_matches)
      ) then
        return false;
      end if;
    end if;
    return true;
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

create or replace function private.stage_draw_matches_valid_v1(
  p_snapshot jsonb,
  p_matches jsonb
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  match_json jsonb;
  participant jsonb;
  team_id text;
  group_number integer;
  member_group integer;
  bracket_size integer := 1;
  seed_order integer[] := array[1];
  next_seed_order integer[];
  seed_number integer;
  match_number integer;
  match_parts text[];
  first_round_count integer := 0;
  expected_a jsonb;
  expected_b jsonb;
  swiss_team_count integer;
begin
  if p_snapshot is null or p_matches is null
     or pg_catalog.jsonb_typeof(p_matches) <> 'array'
     or pg_catalog.jsonb_typeof(p_snapshot -> 'inputTeamIds') <> 'array' then
    return false;
  end if;

  if p_snapshot ->> 'kind' = 'swiss' then
    if pg_catalog.jsonb_typeof(p_snapshot -> 'order') is distinct from 'array' then
      return false;
    end if;
    swiss_team_count := pg_catalog.jsonb_array_length(p_snapshot -> 'order');
    if swiss_team_count < 2 then return false; end if;

    -- The persisted write-back projection omits round_no. Both projections
    -- carry match_key, which identifies the drawn round independently.
    return (
      with first_round as (
        select match.value as row, match.value ->> 'match_key' as key
        from pg_catalog.jsonb_array_elements(p_matches) as match(value)
        where match.value ->> 'match_key' like 'swiss:r1:%'
           or match.value -> 'round_no' = '1'::jsonb
      ), expected as (
        select 'swiss:r1:m' || slot.number as key,
          p_snapshot -> 'order' -> (case when slot.number <= swiss_team_count / 2
            then slot.number - 1 else swiss_team_count - 1 end) as team_a,
          case when slot.number <= swiss_team_count / 2
            then p_snapshot -> 'order' -> (slot.number - 1 + swiss_team_count / 2)
            else 'null'::jsonb end as team_b
        from pg_catalog.generate_series(1, (swiss_team_count + 1) / 2) as slot(number)
      )
      select pg_catalog.count(*) = (swiss_team_count + 1) / 2
        and pg_catalog.count(distinct expected.key) = (swiss_team_count + 1) / 2
        and pg_catalog.bool_and(first_round.key is not null and expected.key is not null
          and (not (first_round.row ? 'round_no') or first_round.row -> 'round_no' = '1'::jsonb)
          and first_round.row -> 'group_no' is not distinct from 'null'::jsonb
          and first_round.row -> 'team_a_id' is not distinct from expected.team_a
          and first_round.row -> 'team_b_id' is not distinct from expected.team_b)
      from expected full join first_round using (key)
    );
  end if;

  if p_snapshot ->> 'kind' = 'bracket' then
    while bracket_size < pg_catalog.jsonb_array_length(p_snapshot -> 'order') loop
      bracket_size := bracket_size * 2;
      next_seed_order := array[]::integer[];
      foreach seed_number in array seed_order loop
        next_seed_order := next_seed_order || seed_number ||
          (bracket_size + 1 - seed_number);
      end loop;
      seed_order := next_seed_order;
    end loop;
  end if;

  for match_json in
    select item.value from pg_catalog.jsonb_array_elements(p_matches) as item(value)
  loop
    if p_snapshot ->> 'kind' = 'groups' then
      if pg_catalog.jsonb_typeof(match_json -> 'group_no') <> 'number'
         or (match_json ->> 'group_no')::numeric <> pg_catalog.trunc((match_json ->> 'group_no')::numeric)
         or (match_json ->> 'group_no')::numeric not between 1 and
            pg_catalog.jsonb_array_length(p_snapshot -> 'groups') then
        return false;
      end if;
      group_number := (match_json ->> 'group_no')::integer;
      if pg_catalog.jsonb_typeof(match_json -> 'team_a_id') <> 'string'
         or pg_catalog.jsonb_typeof(match_json -> 'team_b_id') <> 'string' then
        return false;
      end if;
    elsif p_snapshot ->> 'kind' = 'bracket' then
      match_parts := pg_catalog.regexp_match(
        match_json ->> 'match_key', '^(se|de:wb):r1:m([1-9][0-9]*)$'
      );
      if match_parts is not null then
        if pg_catalog.length(match_parts[2]) > 6 then return false; end if;
        match_number := match_parts[2]::integer;
        if match_number > bracket_size / 2 then return false; end if;
        expected_a := p_snapshot -> 'order' -> (seed_order[match_number * 2 - 1] - 1);
        expected_b := p_snapshot -> 'order' -> (seed_order[match_number * 2] - 1);
        if coalesce(expected_a, 'null'::jsonb) <> match_json -> 'team_a_id'
           or coalesce(expected_b, 'null'::jsonb) <> match_json -> 'team_b_id' then
          return false;
        end if;
        first_round_count := first_round_count + 1;
      end if;
    end if;
    for participant in
      select slot.value
      from (values (match_json -> 'team_a_id'), (match_json -> 'team_b_id')) as slot(value)
    loop
      if pg_catalog.jsonb_typeof(participant) = 'null' then
        continue;
      end if;
      if pg_catalog.jsonb_typeof(participant) <> 'string'
         or participant #>> '{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or not (p_snapshot -> 'inputTeamIds') @> pg_catalog.jsonb_build_array(participant #>> '{}') then
        return false;
      end if;
      if p_snapshot ->> 'kind' = 'groups' then
        select member_group_row.ordinality::integer into member_group
        from pg_catalog.jsonb_array_elements(p_snapshot -> 'groups')
          with ordinality as member_group_row(value, ordinality)
        where member_group_row.value @> pg_catalog.jsonb_build_array(participant #>> '{}');
        if member_group is distinct from group_number then
          return false;
        end if;
      end if;
    end loop;
  end loop;

  if p_snapshot ->> 'kind' = 'bracket'
     and first_round_count <> bracket_size / 2 then
    return false;
  end if;

  for participant in
    select item.value from pg_catalog.jsonb_array_elements(p_snapshot -> 'inputTeamIds') as item(value)
  loop
    team_id := participant #>> '{}';
    if not exists (
      select 1
      from pg_catalog.jsonb_array_elements(p_matches) as item(value)
      where item.value -> 'team_a_id' = participant
         or item.value -> 'team_b_id' = participant
    ) then
      return false;
    end if;
  end loop;
  return true;
exception
  when others then
    return false;
end;
$$;

create or replace function private.stage_draw_adjustment_shape_matches_v1(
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

    when 'bracket', 'swiss' then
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

create or replace function private.stage_draw_output_v1(p_snapshot jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_snapshot ->> 'kind'
    when 'groups' then p_snapshot -> 'groups'
    when 'bracket' then p_snapshot -> 'order'
    when 'swiss' then p_snapshot -> 'order'
    when 'group_double_elim' then pg_catalog.jsonb_build_object(
      'groups', p_snapshot -> 'groups',
      'bracketOrders', p_snapshot -> 'bracketOrders'
    )
    when 'advancement' then p_snapshot
    else null
  end
$$;
