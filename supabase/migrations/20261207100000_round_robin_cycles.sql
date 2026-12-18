-- Validate optional round-robin cycle counts and lock them once a graph exists.
-- Down: docs/rollback/round-robin-cycles-down.sql.
set lock_timeout = '5s';

-- Refuse to overwrite a definition other than the three reviewed bodies.
do $round_robin_cycles_precheck$
begin
  if exists (
    select 1
    from (values
        ('private.stage_structure_change_config_valid_v1(text,jsonb,boolean,bigint)', '14652b13071444a55a632101c522edd4'),
        ('public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', '26ec3f165e6fbcb6c3a4a7376a4f68e0'),
        ('private.guard_stage_graph_config_v1()', '947e8a8091430b1a1863218839e20ce9')
    ) as expected(signature, source_md5)
    left join pg_catalog.pg_proc as proc
      on proc.oid = pg_catalog.to_regprocedure(expected.signature)
    where pg_catalog.md5(proc.prosrc) is distinct from expected.source_md5
  ) then
    raise exception using errcode = '55000', message = 'round_robin_cycles_precheck_failed',
      detail = 'A function replaced by this migration does not match its expected body.';
  end if;
end;
$round_robin_cycles_precheck$;

-- One upper bound shared by both config validators and the row trigger.
create function private.stage_cycle_count_max_v1()
returns integer
language sql
immutable
set search_path = ''
as $$ select 4 $$;

revoke all on function private.stage_cycle_count_max_v1()
  from public, anon, authenticated, service_role;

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

  if p_config ? 'cycleCount' and (
    p_format <> 'round_robin'
    or not private.stage_plan_json_integer_v1(
      p_config -> 'cycleCount', 1, private.stage_cycle_count_max_v1()
    )
  ) then
    return false;
  end if;

  if p_format = 'group_double_elim' then
    if exists (
         select 1 from pg_catalog.jsonb_object_keys(p_config) as item(key)
         where item.key not in (
           'format', 'pointsToWin', 'time', 'advanceCount', 'groupCount',
           'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule',
           'groupAdvanceCounts', 'tiebreakRule', 'crossGroupRule', 'finalRankingRule'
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
           'groupAdvanceCounts', 'tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'allowDraws', 'cycleCount'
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

  if p_config ? 'allowDraws' and (
    p_format <> 'round_robin'
    or pg_catalog.jsonb_typeof(p_config -> 'allowDraws') <> 'boolean'
    or (p_config -> 'allowDraws' = 'true'::jsonb
      and coalesce(p_config #>> '{time,mode}', '') not in ('timed', 'ends'))
  ) then
    return false;
  end if;

  -- M7 (#19): the three optional ranking keys. The key counts below leave
  -- them out, so a stage without them validates exactly as before.
  if not private.stage_tiebreak_config_valid_v1(p_format, p_config, p_is_last_stage) then
    return false;
  end if;

  if (p_format = 'round_robin' and (
        not (p_config ? 'groupCount')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[])) <> 5
            + (case when p_config ? 'pairingRule' then 1 else 0 end)
            + (case when p_config ? 'groupMethod' then 1 else 0 end)
            + (case when p_config ? 'sameUnit' then 1 else 0 end)
            + (case when p_config ? 'allowDraws' then 1 else 0 end)
            + (case when p_config ? 'cycleCount' then 1 else 0 end)
            + (case when p_config ? 'groupAdvanceCounts' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'groupCount', 1, 32)
      ))
     or (p_format = 'swiss' and (
        not (p_config ? 'roundCount')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
             <> 5 + (case when p_config ? 'pairingRule' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'roundCount', 1, 32)
      ))
     or (p_format = 'single_elim' and (
        not (p_config ? 'placementScope')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
         <> 5
               + (case when p_config ? 'pairingRule' then 1 else 0 end)
               + (case when p_config ? 'byeRule' then 1 else 0 end)
               + (case when p_config ? 'tieMode' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'placementScope', 1, 8)
      ))
     or (p_format = 'double_elim' and (
        not (p_config ?& array['grandFinal', 'placementScope'])
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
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
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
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
  if time_config ? 'extraEnds' and (
    time_mode <> 'timed'
    or not private.stage_plan_json_integer_v1(time_config -> 'extraEnds', 0, 2)
  ) then
    return false;
  end if;
  if (time_mode in ('timed', 'open') and (
        not (time_config ? 'minutes')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(time_config)) <> 3
        + (case when time_mode = 'timed' and time_config ? 'extraEnds' then 1 else 0 end)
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

    if config ? 'cycleCount' and (
      format_value <> 'round_robin'
      or not private.stage_plan_json_integer_v1(
        config -> 'cycleCount', 1, private.stage_cycle_count_max_v1()
      )
    ) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
    end if;

    if format_value = 'group_double_elim' then
      if exists (
           select 1 from pg_catalog.jsonb_object_keys(config) as item(key)
           where item.key not in (
             'format', 'pointsToWin', 'time', 'advanceCount', 'groupCount',
             'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule',
             'groupAdvanceCounts', 'tiebreakRule', 'crossGroupRule', 'finalRankingRule'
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
             'groupAdvanceCounts', 'tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'allowDraws', 'cycleCount'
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

    if config ? 'allowDraws' and (
      format_value <> 'round_robin'
      or pg_catalog.jsonb_typeof(config -> 'allowDraws') <> 'boolean'
      or (config -> 'allowDraws' = 'true'::jsonb
        and coalesce(config #>> '{time,mode}', '') not in ('timed', 'ends'))
    ) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
    end if;

    -- M7 (#19): the three optional ranking keys; the key counts below leave
    -- them out.
    if not private.stage_tiebreak_config_valid_v1(
      format_value, config, item_index = stage_count
    ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    -- Canonical config keys are format-specific and closed.
    if (format_value = 'round_robin' and (
          not (config ? 'groupCount')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[])) <> 5
            + (case when config ? 'pairingRule' then 1 else 0 end)
            + (case when config ? 'groupMethod' then 1 else 0 end)
            + (case when config ? 'sameUnit' then 1 else 0 end)
            + (case when config ? 'allowDraws' then 1 else 0 end)
            + (case when config ? 'cycleCount' then 1 else 0 end)
            + (case when config ? 'groupAdvanceCounts' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'groupCount', 1, 32)
       ))
       or (format_value = 'swiss' and (
          not (config ? 'roundCount')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
               <> 5 + (case when config ? 'pairingRule' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'roundCount', 1, 32)
       ))
       or (format_value = 'single_elim' and (
          not (config ? 'placementScope')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
             <> 5
                 + (case when config ? 'pairingRule' then 1 else 0 end)
                 + (case when config ? 'byeRule' then 1 else 0 end)
                 + (case when config ? 'tieMode' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'placementScope', 1, 8)
       ))
       or (format_value = 'double_elim' and (
          not (config ?& array['grandFinal', 'placementScope'])
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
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
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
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
    if time_config ? 'extraEnds' and (
      time_mode <> 'timed'
      or not private.stage_plan_json_integer_v1(time_config -> 'extraEnds', 0, 2)
    ) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
    end if;
    if (time_mode in ('timed', 'open') and (
          not (time_config ? 'minutes')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(time_config)) <> 3
          + (case when time_mode = 'timed' and time_config ? 'extraEnds' then 1 else 0 end)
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
    case when old.format = 'round_robin'
      then coalesce(old.config -> 'cycleCount', '1'::jsonb) else 'null'::jsonb end,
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
    case when new.format = 'round_robin'
      then coalesce(new.config -> 'cycleCount', '1'::jsonb) else 'null'::jsonb end,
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

-- Direct INSERT runs as authenticated, which cannot execute the private validators.
create function private.guard_stage_cycle_count_v1()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.config ? 'cycleCount' and (
    new.format <> 'round_robin'
    or not private.stage_plan_json_integer_v1(
      new.config -> 'cycleCount', 1, private.stage_cycle_count_max_v1()
    )
  ) then
    raise exception using errcode = '22023', message = 'invalid stage cycle count';
  end if;
  return new;
end;
$$;

revoke all on function private.guard_stage_cycle_count_v1()
  from public, anon, authenticated, service_role;

create trigger stages_cycle_count_guard
  before insert or update of config, format on public.stages
  for each row execute function private.guard_stage_cycle_count_v1();

reset lock_timeout;
