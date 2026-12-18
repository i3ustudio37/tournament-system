-- #18 per-group advance counts (round 2, M3). A grouped stage that is not the
-- last stage may carry groupAdvanceCounts: one integer per group (in drawn
-- group order) whose sum is advanceCount. Without the key every rule is
-- unchanged. With unequal counts the next stage accepts only avoid-v1 (or no
-- pairingRule) and never a byeRule.
--
-- Function bodies start from their latest definitions:
--   replace_division_stage_plan_v1:            20261006100000_stage_draw_before_schedule.sql (M2)
--   guard_stage_graph_config_v1:               20261006100000_stage_draw_before_schedule.sql (M2)
--   stage_structure_change_config_valid_v1(4): 20261006090000_full_advancement.sql (M1)
--   stage_group_double_elim_tie_boundary_valid_v2: M1
--   group_double_elim_entries_snapshot_v1:     M1
--   group_double_elim_graph_v1:                M1
--   stage_pairing_config_valid_v1 (5-arg):     M1
--   guard_stage_pairing_config_v1:             20260928110000_advancement_pairing_fix.sql
-- change_stage_structure is not rewritten: every config rule it applies comes
-- from the 4-arg validator and tie boundary v2, which M3 extends.
-- advancement_snapshot_valid_v1 is not changed (draw-v1 only; unequal counts
-- never reach draw-v1).
-- Every rewritten SECURITY DEFINER function restates SECURITY DEFINER and
-- search_path = ''; every ACL is restated.
--
-- Group sizes. The TS draw (src/lib/engine/draw.ts drawGroups) always balances
-- the groups (sizes differ by at most one, N mod G groups get the extra team),
-- but WHICH groups are larger depends on the draw: round-robin index order
-- (random, allow) puts them first, the snake order (seed, allow; also the
-- undrawn default) puts them last when the final row is reversed, and the
-- same-unit split (separate) picks them at random. So:
--   * config rules (no draw known) check that some balanced layout fits the
--     counts: every count <= ceil(N/G), at most N mod G counts above
--     floor(N/G), and for group double elimination a count above
--     placementScope must be a whole group (N mod G of size ceil, the rest of
--     size floor);
--   * where the actual groups are known (group_double_elim_graph_v1 and
--     group_double_elim_entries_snapshot_v1) each count is checked against its
--     own group.

-- 1. Helpers -----------------------------------------------------------------

-- Balanced group sizes in canonical order: the first N mod G groups have one
-- extra team. Null outside 1..32 groups or 0..8192 entrants.
create function private.group_sizes_v1(
  p_entrant_count bigint,
  p_group_count integer
)
returns integer[]
language sql
immutable
set search_path = ''
as $$
  select case
    when p_entrant_count is null or p_group_count is null
         or p_group_count not between 1 and 32
         or p_entrant_count not between 0 and 8192 then null
    else (
      select pg_catalog.array_agg(
        (p_entrant_count / p_group_count)::integer
          + case when item.group_no <= p_entrant_count % p_group_count then 1 else 0 end
        order by item.group_no
      )
      from pg_catalog.generate_series(1, p_group_count) as item(group_no)
    )
  end
$$;

revoke execute on function private.group_sizes_v1(bigint,integer)
  from public, anon, authenticated, service_role;

-- Shape of groupAdvanceCounts: a JSON array with one element per group
-- (groupCount 2..32), every element an integer 1..200 and the sum equal to
-- advanceCount (an integer 2..200). False when the key is missing.
create function private.group_advance_counts_shape_valid_v1(p_config jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  counts jsonb;
  element jsonb;
  total integer := 0;
begin
  if p_config is null
     or pg_catalog.jsonb_typeof(p_config) <> 'object'
     or not (p_config ? 'groupAdvanceCounts')
     or not private.stage_plan_json_integer_v1(p_config -> 'groupCount', 2, 32)
     or not private.stage_plan_json_integer_v1(p_config -> 'advanceCount', 2, 200) then
    return false;
  end if;

  counts := p_config -> 'groupAdvanceCounts';
  if pg_catalog.jsonb_typeof(counts) <> 'array'
     or pg_catalog.jsonb_array_length(counts)
        <> (p_config ->> 'groupCount')::numeric::integer then
    return false;
  end if;

  for element in
    select item.value from pg_catalog.jsonb_array_elements(counts) as item(value)
  loop
    if not private.stage_plan_json_integer_v1(element, 1, 200) then
      return false;
    end if;
    total := total + (element #>> '{}')::numeric::integer;
  end loop;

  return total = (p_config ->> 'advanceCount')::numeric::integer;
exception
  when others then
    return false;
end;
$$;

revoke execute on function private.group_advance_counts_shape_valid_v1(jsonb)
  from public, anon, authenticated, service_role;

-- True when groupAdvanceCounts is present, well formed and not all equal.
-- Callers that must fail closed on a malformed key check the shape first.
create function private.group_advance_counts_unequal_v1(p_config jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  if not private.group_advance_counts_shape_valid_v1(p_config) then
    return false;
  end if;
  return (
    select pg_catalog.count(distinct (item.value #>> '{}')::numeric) > 1
    from pg_catalog.jsonb_array_elements(p_config -> 'groupAdvanceCounts') as item(value)
  );
exception
  when others then
    return false;
end;
$$;

revoke execute on function private.group_advance_counts_unequal_v1(jsonb)
  from public, anon, authenticated, service_role;

-- Config-level rules for groupAdvanceCounts (no draw known). True when the
-- key is absent. p_stage_entrant_count null (the 3-arg validator) accepts
-- only equal counts, which are the even split.
create function private.group_advance_counts_valid_v1(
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
  group_count integer;
  placement_scope integer;
  sizes integer[];
  smallest_group integer;
  largest_group integer;
  larger_groups integer;
  count_value integer;
  above_smallest integer := 0;
  whole_smallest integer := 0;
  equal_counts boolean;
begin
  if p_config is null or pg_catalog.jsonb_typeof(p_config) <> 'object' then
    return false;
  end if;
  if not (p_config ? 'groupAdvanceCounts') then
    return true;
  end if;
  if p_format is null
     or p_format not in ('round_robin', 'group_double_elim')
     or p_is_last_stage is distinct from false
     or not private.group_advance_counts_shape_valid_v1(p_config) then
    return false;
  end if;

  group_count := (p_config ->> 'groupCount')::numeric::integer;
  if p_format = 'group_double_elim' then
    if not private.stage_plan_json_integer_v1(p_config -> 'placementScope', 1, 8) then
      return false;
    end if;
    placement_scope := (p_config ->> 'placementScope')::numeric::integer;
  end if;
  equal_counts := not private.group_advance_counts_unequal_v1(p_config);

  if p_stage_entrant_count is null then
    if not equal_counts then
      return false;
    end if;
    return p_format <> 'group_double_elim'
      or (p_config -> 'groupAdvanceCounts' ->> 0)::numeric::integer <= placement_scope;
  end if;

  sizes := private.group_sizes_v1(p_stage_entrant_count, group_count);
  if sizes is null or sizes[group_count] < 1 then
    return false;
  end if;
  largest_group := sizes[1];
  smallest_group := sizes[group_count];
  larger_groups := (p_stage_entrant_count % group_count)::integer;

  for count_value in
    select (item.value #>> '{}')::numeric::integer
    from pg_catalog.jsonb_array_elements(p_config -> 'groupAdvanceCounts') as item(value)
  loop
    if count_value > largest_group then
      return false;
    end if;
    if count_value > smallest_group then
      above_smallest := above_smallest + 1;
    end if;
    if p_format = 'group_double_elim' and count_value > placement_scope then
      -- Beyond placementScope only a whole group may advance.
      if count_value = smallest_group and smallest_group < largest_group then
        whole_smallest := whole_smallest + 1;
      elsif count_value = smallest_group then
        null;
      elsif count_value <> largest_group then
        return false;
      end if;
    end if;
  end loop;

  return above_smallest <= larger_groups
    and whole_smallest <= group_count - larger_groups;
exception
  when others then
    return false;
end;
$$;

revoke execute on function private.group_advance_counts_valid_v1(text,jsonb,boolean,bigint)
  from public, anon, authenticated, service_role;

-- Each count against its own drawn group (group double elimination): at most
-- the group's size, at most placementScope unless the whole group advances,
-- and with tieMode tie the cut must not split a tie band of that group.
-- True when the key is absent.
create function private.group_advance_counts_fit_groups_v1(
  p_config jsonb,
  p_group_sizes integer[]
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  group_count integer;
  placement_scope integer;
  group_no integer;
  count_value integer;
  group_size integer;
begin
  if p_config is null or pg_catalog.jsonb_typeof(p_config) <> 'object' then
    return false;
  end if;
  if not (p_config ? 'groupAdvanceCounts') then
    return true;
  end if;
  if not private.group_advance_counts_shape_valid_v1(p_config)
     or not private.stage_plan_json_integer_v1(p_config -> 'placementScope', 1, 8)
     or p_group_sizes is null then
    return false;
  end if;

  group_count := (p_config ->> 'groupCount')::numeric::integer;
  placement_scope := (p_config ->> 'placementScope')::numeric::integer;
  if pg_catalog.cardinality(p_group_sizes) <> group_count
     or pg_catalog.jsonb_array_length(p_config -> 'groupAdvanceCounts') <> group_count then
    return false;
  end if;

  for group_no in 1..group_count loop
    count_value := (p_config -> 'groupAdvanceCounts' ->> (group_no - 1))::numeric::integer;
    group_size := p_group_sizes[group_no];
    if group_size is null
       or count_value > group_size
       or (count_value > placement_scope and count_value <> group_size) then
      return false;
    end if;
    if count_value < group_size
       and count_value > 2
       and p_config ->> 'tieMode' = 'tie'
       and not private.stage_placement_tie_boundary_valid_v1(
         'double_elim',
         pg_catalog.jsonb_set(p_config, '{advanceCount}', pg_catalog.to_jsonb(count_value), true),
         group_size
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

revoke execute on function private.group_advance_counts_fit_groups_v1(jsonb,integer[])
  from public, anon, authenticated, service_role;

-- 2. Structure validator (4-arg) ---------------------------------------------
-- Latest: 20261006090000_full_advancement.sql (M1). The 3-arg wrapper is
-- unchanged and passes a null entrant count (equal counts only).
create or replace function private.stage_structure_change_config_valid_v1(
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
           'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule',
           'groupAdvanceCounts'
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
         'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule',
           'groupAdvanceCounts'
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
     or (p_config ? 'groupAdvanceCounts' and p_format <> 'round_robin')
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
            + (case when p_config ? 'groupAdvanceCounts' then 1 else 0 end)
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
                + (case when p_config ? 'groupAdvanceCounts' then 1 else 0 end)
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
    -- M3: groupAdvanceCounts replaces the equal split (checked below).
    if p_config -> 'advanceCount' <> 'null'::jsonb and not full_advancement
       and not (p_config ? 'groupAdvanceCounts') then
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

  -- M3: per-group advance counts (shape, sum, last stage, group size caps,
  -- placementScope unless a whole group advances).
  if not private.group_advance_counts_valid_v1(
       p_format, p_config, p_is_last_stage, p_stage_entrant_count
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

revoke execute on function private.stage_structure_change_config_valid_v1(text,jsonb,boolean,bigint)
  from public, anon, authenticated, service_role;

-- 3. Tie boundary v2 ----------------------------------------------------------
-- Latest: 20261006090000_full_advancement.sql (M1). Unequal groupAdvanceCounts
-- are checked group by group; the layout is not known here, so a count is
-- checked against both balanced group sizes it could land in (as v1 does for
-- the even split). Equal counts are the even split and go to v1 unchanged.
create or replace function private.stage_group_double_elim_tie_boundary_valid_v2(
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
  smallest_group integer;
  largest_group integer;
  count_value integer;
  group_size integer;
begin
  if p_config is null
     or pg_catalog.jsonb_typeof(p_config) <> 'object'
     or p_entrant_count is null
     or p_entrant_count < 4 then
    return false;
  end if;

  -- M3: a malformed groupAdvanceCounts fails closed before any other path.
  if p_config ? 'groupAdvanceCounts'
     and not private.group_advance_counts_shape_valid_v1(p_config) then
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

  if private.group_advance_counts_unequal_v1(p_config) then
    if private.stage_structure_change_config_valid_v1(
         'group_double_elim', p_config, false, p_entrant_count
       ) is distinct from true then
      return false;
    end if;
    group_count := (p_config ->> 'groupCount')::numeric::integer;
    placement_scope := (p_config ->> 'placementScope')::numeric::integer;
    if group_count not between 2 and 32
       or group_count::bigint * 2 > p_entrant_count
       or pg_catalog.jsonb_array_length(p_config -> 'groupAdvanceCounts') <> group_count then
      return false;
    end if;
    smallest_group := (p_entrant_count / group_count)::integer;
    largest_group := smallest_group
      + case when p_entrant_count % group_count > 0 then 1 else 0 end;
    if placement_scope > smallest_group then
      return false;
    end if;
    if p_config ->> 'tieMode' <> 'tie' then
      return true;
    end if;

    for count_value in
      select (item.value #>> '{}')::numeric::integer
      from pg_catalog.jsonb_array_elements(p_config -> 'groupAdvanceCounts') as item(value)
    loop
      -- A count above placementScope is a whole group and cuts nothing; one or
      -- two per group cannot split a band (no band starts before rank 3).
      if count_value <= 2 or count_value > placement_scope then
        continue;
      end if;
      foreach group_size in array array[smallest_group, largest_group] loop
        if count_value < group_size
           and not private.stage_placement_tie_boundary_valid_v1(
             'double_elim',
             pg_catalog.jsonb_set(
               p_config, '{advanceCount}', pg_catalog.to_jsonb(count_value), true
             ),
             group_size
           ) then
          return false;
        end if;
      end loop;
    end loop;
    return true;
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

-- 4. Entries snapshot (later-stage group double elimination scoring) -----------
-- Latest: 20261006090000_full_advancement.sql (M1).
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

  -- M3: each groupAdvanceCounts entry against the size of its own group.
  if not private.group_advance_counts_fit_groups_v1(p_config, group_sizes) then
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

revoke all on function private.group_double_elim_entries_snapshot_v1(jsonb,jsonb,bigint)
  from public, anon, authenticated, service_role;

-- 5. Group double elimination graph (schedule generation and scoring) ---------
-- Latest: 20261006090000_full_advancement.sql (M1).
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

revoke all on function private.group_double_elim_graph_v1(jsonb,jsonb,jsonb)
  from public, anon, authenticated, service_role;

-- 6. Pairing validator (5-arg) -----------------------------------------------
-- Latest: 20261006090000_full_advancement.sql (M1). The 4-arg wrapper is
-- unchanged.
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

  -- M3: a source with groupAdvanceCounts must be well formed (fail closed for
  -- every rule), and unequal counts allow only avoid-v1 (or no rule) with no
  -- byeRule: crossover-v1 and draw-v1 need the same count in every group.
  if p_source_config is not null
     and pg_catalog.jsonb_typeof(p_source_config) = 'object'
     and p_source_config ? 'groupAdvanceCounts' then
    if p_source_format is null
       or p_source_format not in ('round_robin', 'group_double_elim')
       or not private.group_advance_counts_shape_valid_v1(p_source_config) then
      return false;
    end if;
    if private.group_advance_counts_unequal_v1(p_source_config)
       and (pairing_rule is distinct from 'avoid-v1' and pairing_rule is not null
         or bye_rule is not null) then
      return false;
    end if;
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

revoke all on function private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb,bigint)
  from public, anon, authenticated, service_role;

-- 7. Pairing guard (INSERT and UPDATE of format/config) ----------------------
-- Latest: 20260928110000_advancement_pairing_fix.sql.
create or replace function private.guard_stage_pairing_config_v1()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  previous_format text;
  previous_config jsonb;
  previous_entrant_count bigint;
  next_format text;
  next_config jsonb;
  downstream_format text;
  downstream_config jsonb;
begin
  if new.config is null or pg_catalog.jsonb_typeof(new.config) <> 'object' then
    raise exception using errcode = '22023', message = 'invalid_pairing_config';
  end if;

  -- M3: groupAdvanceCounts is checked on every write (editStage writes config
  -- directly): only grouped formats, a JSON array with one integer 1..200 per
  -- group (groupCount 2..32) and a sum equal to advanceCount.
  if new.config ? 'groupAdvanceCounts'
     and (
       new.format::text not in ('round_robin', 'group_double_elim')
       or not private.group_advance_counts_shape_valid_v1(new.config)
     ) then
    raise exception using errcode = '22023', message = 'invalid_group_advance_counts';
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
    select stage.format::text, stage.config,
      case when stage.stage_order = 1 then (
        select pg_catalog.count(*)::bigint
        from public.teams as team
        where team.tournament_id = stage.tournament_id
          and team.division_id = stage.division_id
      ) else (
        select case
          when private.stage_plan_json_integer_v1(parent_stage.config -> 'advanceCount', 2, 200)
            then (parent_stage.config ->> 'advanceCount')::bigint
          else null::bigint
        end
        from public.stages as parent_stage
        where parent_stage.tournament_id = stage.tournament_id
          and parent_stage.division_id = stage.division_id
          and parent_stage.stage_order = stage.stage_order - 1
      ) end
    into previous_format, previous_config, previous_entrant_count
    from public.stages as stage
    where stage.tournament_id = new.tournament_id
      and stage.division_id = new.division_id
      and stage.id is distinct from new.id
      and stage.stage_order < new.stage_order
    order by stage.stage_order desc
    limit 1;

    if not private.stage_pairing_config_valid_v1(
      previous_format, previous_config, new.format::text, new.config,
      previous_entrant_count
    ) then
      raise exception using errcode = '22023', message = 'invalid_pairing_config';
    end if;
  elsif new.config ? 'byeRule'
        and not private.stage_pairing_config_valid_v1(
          null, null, new.format::text, new.config, null::bigint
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
    new.format::text, new.config, next_format, next_config,
    case when new.stage_order = 1 then (
      select pg_catalog.count(*)::bigint
      from public.teams as team
      where team.tournament_id = new.tournament_id
        and team.division_id = new.division_id
    ) else (
      select case
        when private.stage_plan_json_integer_v1(parent_stage.config -> 'advanceCount', 2, 200)
          then (parent_stage.config ->> 'advanceCount')::bigint
        else null::bigint
      end
      from public.stages as parent_stage
      where parent_stage.tournament_id = new.tournament_id
        and parent_stage.division_id = new.division_id
        and parent_stage.stage_order = new.stage_order - 1
    ) end
  ) then
    raise exception using errcode = '22023', message = 'invalid_pairing_config';
  end if;

  select stage.format::text, stage.config
  into downstream_format, downstream_config
  from public.stages as stage
  where stage.tournament_id = new.tournament_id
    and stage.division_id = new.division_id
    and stage.id is distinct from new.id
    and stage.stage_order = new.stage_order + 2;
  if found and not private.stage_pairing_config_valid_v1(
    next_format, next_config, downstream_format, downstream_config,
    case when private.stage_plan_json_integer_v1(new.config -> 'advanceCount', 2, 200)
      then (new.config ->> 'advanceCount')::bigint
      else null::bigint
    end
  ) then
    raise exception using errcode = '22023', message = 'invalid_pairing_config';
  end if;

  return new;
end;
$$;

revoke all on function private.guard_stage_pairing_config_v1()
  from public, anon, authenticated, service_role;

-- 8. Structure guard ----------------------------------------------------------
-- Latest: 20261006100000_stage_draw_before_schedule.sql (M2).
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
  old_draw_signature jsonb;
  new_draw_signature jsonb;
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
    coalesce(old.config -> 'advanceCount', 'null'::jsonb),
    -- M3: per-group advance counts are structure (locked once matches exist).
    case when old.config ? 'groupAdvanceCounts'
      then pg_catalog.jsonb_build_array(true, old.config -> 'groupAdvanceCounts')
      else pg_catalog.jsonb_build_array(false) end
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
    coalesce(new.config -> 'advanceCount', 'null'::jsonb),
    -- M3: per-group advance counts are structure (locked once matches exist).
    case when new.config ? 'groupAdvanceCounts'
      then pg_catalog.jsonb_build_array(true, new.config -> 'groupAdvanceCounts')
      else pg_catalog.jsonb_build_array(false) end
  );

  -- M2: the draw input signature covers every key the draw validators read,
  -- including keys that the structure signature ignores for some formats.
  old_draw_signature := private.stage_draw_input_signature_v1(
    old.format::text, old.config
  );
  new_draw_signature := private.stage_draw_input_signature_v1(
    new.format::text, new.config
  );

  if old_signature = new_signature
     and old_draw_signature is not distinct from new_draw_signature then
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

  if old_signature is distinct from new_signature then
    select stage.id
    into successor_id
    from public.stages as stage
    where stage.division_id = old.division_id
      and stage.stage_order > old.stage_order
    order by stage.stage_order
    limit 1;

    -- Matches on this or the next stage, or a current draw on the next stage,
    -- lock the structure exactly as before M2.
    if exists (
      select 1
      from public.matches as match
      where match.stage_id = old.id
         or match.stage_id = successor_id
    ) or exists (
      select 1
      from public.stage_draws as draw
      where draw.stage_id = successor_id
        and draw.is_current
    ) then
      raise exception using
        errcode = '55000',
        message = 'stage_graph_locked';
    end if;
  end if;

  -- A current draw on this stage alone locks only its draw inputs; other
  -- fields such as advanceCount, pointsToWin or time stay editable.
  if old_draw_signature is distinct from new_draw_signature
     and exists (
       select 1
       from public.stage_draws as draw
       where draw.stage_id = old.id
         and draw.is_current
     ) then
    raise exception using
      errcode = '55000',
      message = 'stage_graph_locked';
  end if;

  return new;
end;
$$;

revoke execute on function private.guard_stage_graph_config_v1()
  from public, anon, authenticated, service_role;

-- 9. Stage plan replacement ---------------------------------------------------
-- Latest: 20261006100000_stage_draw_before_schedule.sql (M2).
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
  cleared_draw_stage_ids uuid[];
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
             'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule',
             'groupAdvanceCounts'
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
           'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule',
             'groupAdvanceCounts'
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
       or (config ? 'groupAdvanceCounts' and format_value <> 'round_robin')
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
            + (case when config ? 'groupAdvanceCounts' then 1 else 0 end)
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
                  + (case when config ? 'groupAdvanceCounts' then 1 else 0 end)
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
         -- M3: groupAdvanceCounts replaces the equal split (checked below).
         format_value = 'group_double_elim'
         and config -> 'advanceCount' <> 'null'::jsonb
         and (config ->> 'advanceCount')::numeric::integer
             <> stage_entrant_count
         and not (config ? 'groupAdvanceCounts')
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

    -- M3: per-group advance counts against this stage's entrant count.
    if not private.group_advance_counts_valid_v1(
         format_value, config, item_index = stage_count, stage_entrant_count
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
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

  -- M2: a draw without matches no longer locks the whole plan. Every current
  -- draw of this division is cleared unless its stage stays the first stage,
  -- keeps its id and keeps the same draw input signature. That covers a
  -- changed, deleted or moved stage together with every later stage, and every
  -- draw that would not stay on stage 1 (for example draws left behind by
  -- cancel_tournament or apply_advancement_v1). It runs after every rejection
  -- above, so a rejected call never clears anything, and before the delete and
  -- update below, which the delete guard and the graph guard would otherwise
  -- block. One statement invalidates and audits, as change_stage_structure.
  with planned as (
    select
      (planned_item.value ->> 'existing_stage_id')::uuid as stage_id,
      planned_item.ordinality::integer as next_stage_order,
      planned_item.value ->> 'format' as next_format,
      planned_item.value -> 'config' as next_config
    from pg_catalog.jsonb_array_elements(p_payload -> 'stages')
      with ordinality as planned_item(value, ordinality)
    where planned_item.value -> 'existing_stage_id' <> 'null'::jsonb
  ), invalidated as (
    update public.stage_draws as draw
    set is_current = false
    from public.stages as stage
    left join planned on planned.stage_id = stage.id
    where draw.stage_id = stage.id
      and draw.tournament_id = p_tournament_id
      and draw.is_current
      and stage.division_id = p_division_id
      and stage.tournament_id = p_tournament_id
      and not (
        planned.stage_id is not null
        and stage.stage_order = 1
        and planned.next_stage_order = 1
        and private.stage_draw_input_signature_v1(stage.format::text, stage.config)
          is not distinct from private.stage_draw_input_signature_v1(
            planned.next_format, planned.next_config
          )
      )
    returning draw.stage_id, draw.tournament_id, draw.version, draw.snapshot,
      stage.name as stage_name, stage.stage_order
  ), audited as (
    insert into public.stage_draw_audits (
      stage_id, tournament_id, stage_name, actor, reason, prev_version, next_version,
      prev_groups, next_groups
    )
    select
      invalidated.stage_id,
      invalidated.tournament_id,
      invalidated.stage_name,
      (select auth.uid()),
      '賽制變更',
      invalidated.version,
      null,
      private.stage_draw_output_v1(invalidated.snapshot),
      null
    from invalidated
  )
  select pg_catalog.array_agg(invalidated.stage_id order by invalidated.stage_order)
  into cleared_draw_stage_ids
  from invalidated;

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
  -- clearedDrawStageIds is present only when a draw was cleared, so a call
  -- that clears nothing keeps the pre-M2 response shape for older readers.
  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'code', 'applied',
    'revision', next_revision,
    'stage_count', stage_count
  ) || case
    when cleared_draw_stage_ids is null then '{}'::jsonb
    else pg_catalog.jsonb_build_object(
      'clearedDrawStageIds', pg_catalog.to_jsonb(cleared_draw_stage_ids)
    )
  end;
end;
$$;

revoke all on function public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)
  to authenticated;
