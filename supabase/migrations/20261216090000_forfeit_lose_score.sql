-- Support the optional forfeit lose score.
-- Down: docs/rollback/forfeit-lose-score-down.sql
set lock_timeout = '5s';

do $forfeit_lose_score_precheck_failed$
begin
  if exists (
    select 1
    from (values
      ('private.stage_structure_change_config_valid_v1(text,jsonb,boolean,bigint)', 'a2281a39e394013c5a5611a6f13e1198'),
      ('public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', '0a61fb0339597e36dff307d6fdae55a3'),
      ('public.forfeit_match_v1(uuid,jsonb,text)', '1ed3845eea339827414ccf7b473db4fb'),
      ('private.operation_log_match_score_v1()', '862a75a09bbc4f1ddb7e2bfc7d779661'),
      ('public.get_public_rules_v1(text)', '5eabcfacdf79c871bdcf903256f574dc'),
      ('public.correct_match_score_v2(uuid,jsonb)', 'fdd3f4a90f212b96d08d545c345a4196')
    ) as expected(signature, source_md5)
    left join pg_catalog.pg_proc as proc
      on proc.oid = pg_catalog.to_regprocedure(expected.signature)
    where pg_catalog.md5(proc.prosrc) is distinct from expected.source_md5
  ) then
    raise exception using errcode = '55000', message = 'forfeit_lose_score_precheck_failed',
      detail = 'A function body does not match its expected definition.';
  end if;

  if exists (
    select 1
    from (values
      ('private.stage_structure_change_config_valid_v1(text,jsonb,boolean,bigint)', false, '{"search_path=\"\""}', 'postgres', '{postgres=X/postgres}', 'i'),
      ('public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', true, '{"search_path=\"\""}', 'postgres', '{postgres=X/postgres,authenticated=X/postgres}', 'v'),
      ('public.forfeit_match_v1(uuid,jsonb,text)', true, '{"search_path=\"\""}', 'postgres', '{postgres=X/postgres,authenticated=X/postgres}', 'v'),
      ('private.operation_log_match_score_v1()', true, '{"search_path=\"\""}', 'postgres', '{postgres=X/postgres}', 'v'),
      ('public.get_public_rules_v1(text)', true, '{"search_path=\"\""}', 'postgres', '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres}', 's')
    ) as expected(signature, security_definer, configuration, owner, acl, volatility)
    left join pg_catalog.pg_proc as proc
      on proc.oid = pg_catalog.to_regprocedure(expected.signature)
    where (proc.prosecdef, proc.proconfig, pg_catalog.pg_get_userbyid(proc.proowner), proc.proacl, proc.provolatile)
      is distinct from
      (expected.security_definer, expected.configuration::text[], expected.owner::name,
       expected.acl::aclitem[], expected.volatility::"char")
  ) then
    raise exception using errcode = '55000', message = 'forfeit_lose_score_precheck_failed',
      detail = 'A replaced function does not match its expected attributes.';
  end if;
end;
$forfeit_lose_score_precheck_failed$;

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

  if p_config ? 'forfeitWinScore' and not private.stage_plan_json_integer_v1(
    p_config -> 'forfeitWinScore', 1, (p_config -> 'pointsToWin')::integer
  ) then
    return false;
  end if;

  if p_config ? 'forfeitLoseScore' and not private.stage_plan_json_integer_v1(
    p_config -> 'forfeitLoseScore', 0,
    coalesce((p_config -> 'forfeitWinScore')::integer, (p_config -> 'pointsToWin')::integer) - 1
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
           'format', 'pointsToWin', 'forfeitWinScore', 'forfeitLoseScore', 'time', 'advanceCount', 'groupCount',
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
         'format', 'pointsToWin', 'forfeitWinScore', 'forfeitLoseScore', 'time', 'advanceCount', 'groupCount',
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
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[])) <> 5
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
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[]))
             <> 5 + (case when p_config ? 'pairingRule' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'roundCount', 1, 32)
      ))
     or (p_format = 'single_elim' and (
        not (p_config ? 'placementScope')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[]))
         <> 5
               + (case when p_config ? 'pairingRule' then 1 else 0 end)
               + (case when p_config ? 'byeRule' then 1 else 0 end)
               + (case when p_config ? 'tieMode' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'placementScope', 1, 8)
      ))
     or (p_format = 'double_elim' and (
        not (p_config ?& array['grandFinal', 'placementScope'])
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[]))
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
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[]))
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

    if config ? 'forfeitWinScore' and not private.stage_plan_json_integer_v1(
      config -> 'forfeitWinScore', 1, (config -> 'pointsToWin')::integer
    ) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
    end if;

    if config ? 'forfeitLoseScore' and not private.stage_plan_json_integer_v1(
      config -> 'forfeitLoseScore', 0,
      coalesce((config -> 'forfeitWinScore')::integer, (config -> 'pointsToWin')::integer) - 1
    ) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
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
             'format', 'pointsToWin', 'forfeitWinScore', 'forfeitLoseScore', 'time', 'advanceCount', 'groupCount',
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
           'format', 'pointsToWin', 'forfeitWinScore', 'forfeitLoseScore', 'time', 'advanceCount', 'groupCount',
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
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[])) <> 5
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
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[]))
               <> 5 + (case when config ? 'pairingRule' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'roundCount', 1, 32)
       ))
       or (format_value = 'single_elim' and (
          not (config ? 'placementScope')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[]))
             <> 5
                 + (case when config ? 'pairingRule' then 1 else 0 end)
                 + (case when config ? 'byeRule' then 1 else 0 end)
                 + (case when config ? 'tieMode' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'placementScope', 1, 8)
       ))
       or (format_value = 'double_elim' and (
          not (config ?& array['grandFinal', 'placementScope'])
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[]))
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
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[]))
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

create or replace function public.forfeit_match_v1(p_tournament_id uuid,p_payload jsonb,p_side text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 lose integer;
 win integer;
begin
 if p_side is null or p_side not in ('a','b')
 or pg_catalog.jsonb_typeof(p_payload) is distinct from 'object'
 or p_payload#>>'{target,next,status}' is distinct from 'done' then
  return jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
 end if;
 lose := private.atomic_score_int_v1(
   p_payload#>array['target','next',case p_side when 'a' then 'score_a' else 'score_b' end]);
 win := private.atomic_score_int_v1(
   p_payload#>array['target','next',case p_side when 'a' then 'score_b' else 'score_a' end]);
 if lose is null or win is null or lose >= win then
  return jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
 end if;
 perform set_config('private.operation_log_forfeit',jsonb_build_object('stamp',statement_timestamp()::text,'match_id',p_payload#>>'{target,expected,id}','side',p_side)::text,true);
 return public.correct_match_score_v2(p_tournament_id,p_payload);
end; $$;

alter function public.forfeit_match_v1(uuid,jsonb,text) owner to postgres;
revoke all on function public.forfeit_match_v1(uuid,jsonb,text) from public, anon, authenticated, service_role;
grant execute on function public.forfeit_match_v1(uuid,jsonb,text) to authenticated;

create or replace function private.operation_log_match_score_v1() returns trigger
language plpgsql security definer set search_path='' as $$
declare a text; mark jsonb; d jsonb; side text;
begin
 if (old.status,old.score_a,old.score_b) is not distinct from (new.status,new.score_a,new.score_b)
 or not exists(select 1 from public.tournaments where id=new.tournament_id and published_at is not null) then return new; end if;
 begin
  mark:=nullif(current_setting('private.operation_log_void',true),'')::jsonb;
  if mark->>'stamp'=statement_timestamp()::text and mark->>'match_id'=new.id::text and new.status='pending' then
   perform set_config('private.operation_log_void','',true); return new;
  end if;
  if old.status='done' and new.status='playing' then a:='undo_score';
  elsif old.status='done' then a:='correct';
  elsif new.status='done' then a:='score';
  elsif old.status='pending' and new.status='playing' then a:='start';
  elsif old.status='playing' and new.status='pending' then a:='undo_start';
  else return new; end if;
  if a in ('score','correct','undo_score') then perform private.operation_log_collect_v1('score','true'); end if;
  mark:=nullif(current_setting('private.operation_log_forfeit',true),'')::jsonb;
  if a='score' and mark->>'stamp'=statement_timestamp()::text and mark->>'match_id'=new.id::text then
   side:=mark->>'side';
   if (side='a' and new.score_a < new.score_b) or (side='b' and new.score_b < new.score_a) then a:='forfeit'; end if;
   perform set_config('private.operation_log_forfeit','',true);
  end if;
  d:=jsonb_build_object('score_a',new.score_a,'score_b',new.score_b,'old_score_a',old.score_a,'old_score_b',old.score_b,'side',side,
   'team_a_name',(select name from public.teams where id=new.team_a_id),'team_b_name',(select name from public.teams where id=new.team_b_id));
  perform private.log_operation_v1(new.tournament_id,a,new.division_id,new.stage_id,new.id,null,new.match_no,new.court_no,d);
 exception when others then raise warning 'operation_log SQLSTATE %',SQLSTATE; end;
 return new;
end; $$;

create or replace function public.get_public_rules_v1(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  target_tournament_id uuid;
  tournament_slug text;
  tournament_name text;
  tournament_venue text;
  tournament_units jsonb;
  tournament_public boolean;
  rules_row public.tournament_rules%rowtype;
  visible jsonb;
  visible_keys text[];
  show_venue boolean;
  show_days boolean;
  show_eligibility boolean;
  show_competition boolean;
  unit_keys text[] := '{}';
  units_out jsonb;
  registration_out jsonb := null;
  award_out jsonb := null;
  event_days_out jsonb := null;
  divisions_out jsonb := null;
  sections_out jsonb;
begin
  if p_slug is null or pg_catalog.length(p_slug) > 64 or p_slug !~ '^[a-z0-9-]{6,64}$' then
    return null;
  end if;

  select tournament.id, tournament.public_slug, tournament.name, tournament.venue,
         tournament.units, tournament.is_public
  into target_tournament_id, tournament_slug, tournament_name, tournament_venue,
       tournament_units, tournament_public
  from public.tournaments as tournament
  join public.tournament_rules as rules on rules.tournament_id = tournament.id
  where tournament.public_slug = p_slug
    and rules.published_at is not null;

  if not found then
    return null;
  end if;

  select * into rules_row
  from public.tournament_rules as rules
  where rules.tournament_id = target_tournament_id;

  visible := private.rules_visible_sections_v1(rules_row.sections);

  select coalesce(pg_catalog.array_agg(section.value ->> 'key'), '{}')
  into visible_keys
  from pg_catalog.jsonb_array_elements(visible) as section(value);

  show_venue := 'venue' = any (visible_keys);
  show_days := 'dates' = any (visible_keys) or 'times' = any (visible_keys);
  show_eligibility := 'eligibility' = any (visible_keys);
  show_competition := 'competition' = any (visible_keys);

  if 'organizers' = any (visible_keys) then
    unit_keys := unit_keys || array['supervisor', 'host', 'executor'];
  end if;
  if 'coHosts' = any (visible_keys) then
    unit_keys := unit_keys || array['coHost', 'sponsor'];
  end if;

  -- units are validated (tournament_units_valid_v1): arrays of strings only.
  select coalesce(pg_catalog.jsonb_object_agg(unit.key, unit.value), '{}'::jsonb)
  into units_out
  from pg_catalog.jsonb_each(tournament_units) as unit(key, value)
  where unit.key = any (unit_keys);

  if 'registration' = any (visible_keys) then
    registration_out := pg_catalog.jsonb_build_object(
      'deadline', pg_catalog.to_char(rules_row.registration_deadline, 'YYYY-MM-DD'),
      'url', rules_row.registration_url,
      'contacts', (
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'name', contact.value ->> 'name',
          'phone', case when pg_catalog.jsonb_typeof(contact.value -> 'phone') = 'string'
            then contact.value ->> 'phone' end,
          'email', case when pg_catalog.jsonb_typeof(contact.value -> 'email') = 'string'
            then contact.value ->> 'email' end
        ) order by contact.ordinality), '[]'::jsonb)
        from pg_catalog.jsonb_array_elements(rules_row.contacts) with ordinality as contact(value, ordinality)
      ),
      'entryFee', rules_row.entry_fee
    );
  end if;

  if 'awards' = any (visible_keys) and rules_row.award_rule is not null then
    select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'minTeams', (tier.value -> 'minTeams')::numeric::integer,
      'places', (tier.value -> 'places')::numeric::integer
    ) order by tier.ordinality)
    into award_out
    from pg_catalog.jsonb_array_elements(rules_row.award_rule) with ordinality as tier(value, ordinality);
  end if;

  if show_days then
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'date', pg_catalog.to_char(day.day_date, 'YYYY-MM-DD'),
      'startMinute', day.start_minute,
      'endMinute', day.end_minute
    ) order by day.day_date), '[]'::jsonb)
    into event_days_out
    from public.event_days as day
    where day.tournament_id = target_tournament_id;
  end if;

  if show_days or show_eligibility or show_competition then
    select coalesce(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('order', division.division_order, 'name', division.name)
      || case when show_eligibility then pg_catalog.jsonb_build_object(
           'teamCap', division.team_cap,
           'playFormat', division.play_format,
           'playFormatCustom', division.play_format_custom,
           'targetDistanceMin', division.target_distance_min,
           'targetDistanceMax', division.target_distance_max
         ) else '{}'::jsonb end
      || case when show_days then pg_catalog.jsonb_build_object('days', (
           select coalesce(pg_catalog.jsonb_agg(division_day.value order by division_day.day_date), '[]'::jsonb)
           from (
             select day.day_date,
                    pg_catalog.jsonb_build_object(
                      'date', pg_catalog.to_char(day.day_date, 'YYYY-MM-DD'),
                      'windows', pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                        -- null = the venue's time that day (divisionDayWindows in TS)
                        'start', coalesce(window_row.start_minute, day.start_minute),
                        'end', coalesce(window_row.end_minute, day.end_minute)
                      ) order by window_row.window_no)
                    ) as value
             from public.division_days as window_row
             join public.event_days as day
               on day.id = window_row.event_day_id
              and day.tournament_id = window_row.tournament_id
             where window_row.tournament_id = target_tournament_id
               and window_row.division_id = division.id
             group by day.id, day.day_date
           ) as division_day
         )) else '{}'::jsonb end
      || case when show_competition then pg_catalog.jsonb_build_object('stages', (
           select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'stageOrder', stage.stage_order,
             'name', stage.name,
             -- Whitelisted keys with scalar values only; time whitelisted per key.
             'config', (
               select coalesce(pg_catalog.jsonb_object_agg(entry.key,
                 case when entry.key = 'time' then (
                   select coalesce(pg_catalog.jsonb_object_agg(time_entry.key, time_entry.value), '{}'::jsonb)
                   from pg_catalog.jsonb_each(entry.value) as time_entry(key, value)
                   where time_entry.key in ('mode', 'minutes', 'endsLimit', 'minutesPerEnd', 'bufferMinutes')
                     and pg_catalog.jsonb_typeof(time_entry.value) in ('string', 'number')
                 ) else entry.value end
               ), '{}'::jsonb)
               from pg_catalog.jsonb_each(
                 case when pg_catalog.jsonb_typeof(stage.config) = 'object' then stage.config else '{}'::jsonb end
               ) as entry(key, value)
               where (entry.key = 'time' and pg_catalog.jsonb_typeof(entry.value) = 'object')
                  or (entry.key in ('format', 'pointsToWin', 'groupCount', 'roundCount', 'advanceCount', 'grandFinal')
                      and pg_catalog.jsonb_typeof(entry.value) in ('string', 'number', 'null'))
                  or (entry.key = 'forfeitWinScore' and pg_catalog.jsonb_typeof(entry.value) = 'number')
                  or (entry.key = 'cycleCount' and stage.format = 'round_robin'
                      and entry.value in ('1'::jsonb, '2'::jsonb, '3'::jsonb, '4'::jsonb))
                  or (entry.key = 'forfeitLoseScore' and pg_catalog.jsonb_typeof(entry.value) = 'number')
             )
           ) order by stage.stage_order), '[]'::jsonb)
           from public.stages as stage
           where stage.tournament_id = target_tournament_id
             and stage.division_id = division.id
         )) else '{}'::jsonb end
      order by division.division_order), '[]'::jsonb)
    into divisions_out
    from public.divisions as division
    where division.tournament_id = target_tournament_id;
  end if;

  -- title null = the built-in default title (the app fills it in).
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'key', section.value ->> 'key',
    'title', section.value -> 'title',
    'body', section.value ->> 'body'
  ) order by section.ordinality), '[]'::jsonb)
  into sections_out
  from pg_catalog.jsonb_array_elements(visible) with ordinality as section(value, ordinality);

  return pg_catalog.jsonb_build_object(
    'tournament', pg_catalog.jsonb_build_object(
      'code', tournament_slug,
      'name', tournament_name,
      'venue', case when show_venue then tournament_venue end,
      'units', units_out
    ),
    'registration', registration_out,
    'awardRule', award_out,
    'eventDays', event_days_out,
    'divisions', divisions_out,
    'rules', pg_catalog.jsonb_build_object(
      'sections', sections_out,
      'updatedAt', rules_row.content_updated_at
    ),
    'published', tournament_public
  );
end;
$$;

-- Direct stage writes can run as authenticated without access to private validators.
create function private.guard_stage_forfeit_lose_score_v1()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  effective_win_score integer;
begin
  if pg_catalog.jsonb_typeof(new.config) = 'object' and new.config ? 'forfeitLoseScore' then
    if private.stage_plan_json_integer_v1(new.config -> 'pointsToWin', 1, 99) is not true then
      raise exception using errcode = '22023', message = 'invalid stage forfeit lose score';
    end if;

    if new.config ? 'forfeitWinScore' and private.stage_plan_json_integer_v1(
      new.config -> 'forfeitWinScore', 1, (new.config -> 'pointsToWin')::integer
    ) is not true then
      raise exception using errcode = '22023', message = 'invalid stage forfeit lose score';
    end if;

    effective_win_score := coalesce((new.config -> 'forfeitWinScore')::integer, (new.config -> 'pointsToWin')::integer);
    if private.stage_plan_json_integer_v1(new.config -> 'forfeitLoseScore', 0, effective_win_score - 1) is not true then
      raise exception using errcode = '22023', message = 'invalid stage forfeit lose score';
    end if;
  end if;
  return new;
end;
$$;

alter function private.guard_stage_forfeit_lose_score_v1() owner to postgres;
revoke all on function private.guard_stage_forfeit_lose_score_v1()
  from public, anon, authenticated, service_role;

create trigger stages_forfeit_lose_score_guard
  before insert or update of config on public.stages
  for each row execute function private.guard_stage_forfeit_lose_score_v1();

notify pgrst, 'reload schema';
reset lock_timeout;
