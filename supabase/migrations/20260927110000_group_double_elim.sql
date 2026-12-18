-- S9c group double-elimination support. Existing formats retain their prior branches.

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
           'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule'
         )
       )
       or p_config ? 'grandFinal'
       or (p_config ? 'pairingRule' and (
         pg_catalog.jsonb_typeof(p_config -> 'pairingRule') <> 'string'
         or p_config ->> 'pairingRule' <> 'avoid-v1'
       )) then
      return false;
    end if;
  else
  if exists (
       select 1 from pg_catalog.jsonb_object_keys(p_config) as item(key)
       where item.key not in (
         'format', 'pointsToWin', 'time', 'advanceCount', 'groupCount',
         'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule'
       )
     )
     or (p_config ? 'pairingRule' and (
       pg_catalog.jsonb_typeof(p_config -> 'pairingRule') <> 'string'
       or p_config ->> 'pairingRule' <> 'avoid-v1'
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
               + (case when p_config ? 'tieMode' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'placementScope', 1, 8)
      ))
     or (p_format = 'double_elim' and (
        not (p_config ?& array['grandFinal', 'placementScope'])
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config))
             <> 6
               + (case when p_config ? 'placementRule' then 1 else 0 end)
               + (case when p_config ? 'pairingRule' then 1 else 0 end)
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
             'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule'
           )
         )
         or (config ? 'pairingRule' and (
           pg_catalog.jsonb_typeof(config -> 'pairingRule') <> 'string'
           or config ->> 'pairingRule' <> 'avoid-v1'
         )) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
    else
    if exists (
         select 1 from pg_catalog.jsonb_object_keys(config) as item(key)
         where item.key not in (
           'format', 'pointsToWin', 'time', 'advanceCount', 'groupCount',
           'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule'
         )
       )
       or (config ? 'pairingRule' and (
         pg_catalog.jsonb_typeof(config -> 'pairingRule') <> 'string'
         or config ->> 'pairingRule' <> 'avoid-v1'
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
                 + (case when config ? 'tieMode' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'placementScope', 1, 8)
       ))
       or (format_value = 'double_elim' and (
          not (config ?& array['grandFinal', 'placementScope'])
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config))
               <> 6
                 + (case when config ? 'placementRule' then 1 else 0 end)
                 + (case when config ? 'pairingRule' then 1 else 0 end)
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

    if (item_index = stage_count and config -> 'advanceCount' <> 'null'::jsonb)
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
    else (p_snapshot - 'groups') - 'order'
  end
$$;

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
    select draw.snapshot into current_snapshot
    from public.stage_draws as draw
    where draw.stage_id = p_stage_id and draw.is_current;
    if not found then return pg_catalog.jsonb_build_object('ok', false); end if;

    select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'team_id', entry.team_id,
      'group_no', entry.group_no,
      'seed_in_stage', entry.seed_in_stage
    )), '[]'::jsonb)
    into current_entries
    from public.stage_entries as entry
    where entry.stage_id = p_stage_id;
    if not private.stage_draw_snapshot_valid_v1(
      stage_row.tournament_id, p_stage_id, current_snapshot, current_entries
    ) then
      return pg_catalog.jsonb_build_object('ok', false);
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
        false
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
         and not private.stage_group_double_elim_tie_boundary_valid_v1(
           prior_stage.config, entrant_count
         ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      previous_advance_count :=
        (prior_stage.config ->> 'advanceCount')::numeric::integer;
      if prior_stage.format in ('single_elim', 'double_elim')
         and not private.stage_placement_tie_boundary_valid_v1(
           prior_stage.format, prior_stage.config, entrant_count
         ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      if previous_advance_count >= entrant_count then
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

  if not private.stage_structure_change_config_valid_v1(
    format_value,
    config_value,
    is_last_stage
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
     and not private.stage_group_double_elim_tie_boundary_valid_v1(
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
       and not private.stage_placement_tie_boundary_valid_v1(
         format_value, config_value, entrant_count
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;
    if format_value = 'group_double_elim'
       and not private.stage_group_double_elim_tie_boundary_valid_v1(
         config_value, entrant_count
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;
    next_stage_entrant_count := advance_count;
    if next_stage_entrant_count < 2
       or next_stage_entrant_count >= entrant_count then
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

      if not private.stage_structure_change_config_valid_v1(
        downstream_stage.format,
        downstream_stage.config,
        downstream_is_last_stage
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
         and not private.stage_group_double_elim_tie_boundary_valid_v1(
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
           or next_stage_entrant_count >= downstream_entrant_count then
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

create function private.stage_group_double_elim_tie_boundary_valid_v1(
  p_config jsonb,
  p_entrant_count bigint
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  last_stage boolean;
  group_count integer;
  placement_scope integer;
  advance_total integer;
  advance_per_group integer;
  smallest_group integer;
  largest_group integer;
  group_remainder integer;
  group_config jsonb;
begin
  if p_config is null
     or pg_catalog.jsonb_typeof(p_config) <> 'object'
     or p_entrant_count is null
     or p_entrant_count < 4 then
    return false;
  end if;

  last_stage := p_config -> 'advanceCount' = 'null'::jsonb;
  if last_stage is null
     or private.stage_structure_change_config_valid_v1(
       'group_double_elim', p_config, last_stage
     ) is distinct from true then
    return false;
  end if;

  group_count := (p_config ->> 'groupCount')::integer;
  placement_scope := (p_config ->> 'placementScope')::integer;
  if group_count < 2
     or group_count > 32
     or group_count::bigint * 2 > p_entrant_count then
    return false;
  end if;

  smallest_group := (p_entrant_count / group_count)::integer;
  group_remainder := (p_entrant_count % group_count)::integer;
  largest_group := smallest_group + case when group_remainder > 0 then 1 else 0 end;
  if placement_scope > smallest_group then
    return false;
  end if;

  if last_stage then
    return true;
  end if;

  advance_total := (p_config ->> 'advanceCount')::integer;
  if advance_total % group_count <> 0 then
    return false;
  end if;
  advance_per_group := advance_total / group_count;
  if advance_per_group > placement_scope then
    return false;
  end if;

  -- No multi-team band begins before rank 3, so advancing one or two from
  -- each group cannot split a tie band.
  if p_config ->> 'tieMode' <> 'tie' or advance_per_group <= 2 then
    return true;
  end if;

  -- The existing double-elimination tie validator already simulates the
  -- seeded bracket and bye pruning. Reuse it for both possible group sizes.
  group_config := pg_catalog.jsonb_set(
    p_config, '{advanceCount}', pg_catalog.to_jsonb(advance_per_group), true
  );
  if not private.stage_placement_tie_boundary_valid_v1(
    'double_elim', group_config, smallest_group
  ) then
    return false;
  end if;
  if group_remainder > 0 and not private.stage_placement_tie_boundary_valid_v1(
    'double_elim', group_config, largest_group
  ) then
    return false;
  end if;

  return true;
exception
  when others then
    return false;
end;
$$;

create function private.group_double_elim_graph_v1(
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
     or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_snapshot)) <> 8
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
    if pg_catalog.jsonb_typeof(match_json) <> 'object'
       or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(match_json)) not in (4, 9)
       or not (match_json ?& array['match_key', 'group_no', 'team_a_id', 'team_b_id'])
       or ((select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(match_json)) = 9
         and not (match_json ?& array[
           'match_key', 'round_no', 'group_no', 'team_a_id', 'team_b_id',
           'court_no', 'scheduled_at', 'exact_time', 'conditional'
         ]))
       or pg_catalog.jsonb_typeof(match_json -> 'match_key') <> 'string'
       or pg_catalog.length(match_json ->> 'match_key') not between 1 and 128
       or pg_catalog.jsonb_typeof(match_json -> 'group_no') <> 'number'
       or (match_json ->> 'group_no')::numeric <> pg_catalog.trunc((match_json ->> 'group_no')::numeric)
       or pg_catalog.jsonb_typeof(match_json -> 'team_a_id') not in ('string', 'null')
       or pg_catalog.jsonb_typeof(match_json -> 'team_b_id') not in ('string', 'null') then
      return pg_catalog.jsonb_build_object('ok', false);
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

revoke all on function private.stage_group_double_elim_tie_boundary_valid_v1(jsonb,bigint)
  from public, anon, authenticated, service_role;
revoke all on function private.group_double_elim_graph_v1(jsonb,jsonb,jsonb)
  from public, anon, authenticated, service_role;
