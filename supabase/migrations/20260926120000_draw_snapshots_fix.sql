-- Fix for 20260926110000: the snapshot validator declared a PL/pgSQL
-- variable named stage_order, which collides with stages.stage_order in its
-- own query (42702 ambiguous column); the EXCEPTION handler turned that into
-- "invalid", so every drawn schedule was rejected. Rename the variable only.
-- Signature, attributes (SECURITY INVOKER, empty search_path) and ACL are
-- unchanged (C-11); REVOKE is restated to keep the owner-only ACL explicit.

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
begin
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
