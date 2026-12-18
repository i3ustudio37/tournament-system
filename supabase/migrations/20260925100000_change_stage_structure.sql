-- Change one stage's format after generation has locked its match graph.
-- Both RPCs serialize on the tournament schedule lock and share one exact
-- affected-stage / blocked-match calculation.

create function private.stage_structure_change_state_v1(
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid
)
returns table (
  target_stage_id uuid,
  target_stage_order integer,
  affected_stage_ids uuid[],
  stages jsonb,
  clear_match_count bigint,
  blocked_match_keys jsonb,
  blocked_count bigint
)
language plpgsql
stable
set search_path = ''
as $$
begin
  select stage.id, stage.stage_order
  into target_stage_id, target_stage_order
  from public.stages as stage
  where stage.id = p_stage_id
    and stage.division_id = p_division_id
    and stage.tournament_id = p_tournament_id;

  if not found then
    return;
  end if;

  select
    coalesce(
      pg_catalog.array_agg(stage.id order by stage.stage_order, stage.id),
      array[]::uuid[]
    ),
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', stage.id,
          'stageOrder', stage.stage_order
        ) order by stage.stage_order, stage.id
      ),
      '[]'::jsonb
    )
  into affected_stage_ids, stages
  from public.stages as stage
  where stage.tournament_id = p_tournament_id
    and stage.division_id = p_division_id
    and stage.stage_order >= target_stage_order;

  select pg_catalog.count(*)
  into clear_match_count
  from public.matches as match
  where match.tournament_id = p_tournament_id
    and match.division_id = p_division_id
    and match.stage_id = any(affected_stage_ids);

  select pg_catalog.count(*)
  into blocked_count
  from public.matches as match
  where match.tournament_id = p_tournament_id
    and match.division_id = p_division_id
    and match.stage_id = any(affected_stage_ids)
    and (
      match.status in ('playing'::public.match_status, 'done'::public.match_status)
      or match.score_a is not null
      or match.score_b is not null
      or match.end_scores is not null
    );

  select coalesce(
    pg_catalog.jsonb_agg(sample.match_key order by sample.stage_order, sample.match_key, sample.match_id),
    '[]'::jsonb
  )
  into blocked_match_keys
  from (
    select stage.stage_order, match.match_key, match.id as match_id
    from public.matches as match
    join public.stages as stage
      on stage.id = match.stage_id
     and stage.tournament_id = match.tournament_id
     and stage.division_id = match.division_id
    where match.tournament_id = p_tournament_id
      and match.division_id = p_division_id
      and match.stage_id = any(affected_stage_ids)
      and (
        match.status in ('playing'::public.match_status, 'done'::public.match_status)
        or match.score_a is not null
        or match.score_b is not null
        or match.end_scores is not null
      )
    order by stage.stage_order, match.match_key, match.id
    limit 8
  ) as sample;

  return next;
end;
$$;

revoke execute on function private.stage_structure_change_state_v1(uuid,uuid,uuid)
  from public, anon, authenticated, service_role;

-- Reuse the integer primitive from replace_division_stage_plan_v1. That RPC
-- does not expose a whole-config validator, so this helper mirrors its closed
-- per-format and time-mode checks for a single target stage.
create function private.stage_structure_change_config_valid_v1(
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
begin
  if p_format is null
     or p_format not in ('round_robin', 'swiss', 'single_elim', 'double_elim')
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

  if (p_format = 'round_robin' and (
        not (p_config ? 'groupCount')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config)) <> 5
        or not private.stage_plan_json_integer_v1(p_config -> 'groupCount', 1, 32)
      ))
     or (p_format = 'swiss' and (
        not (p_config ? 'roundCount')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config)) <> 5
        or not private.stage_plan_json_integer_v1(p_config -> 'roundCount', 1, 32)
      ))
     or (p_format = 'single_elim' and (
        not (p_config ? 'placementScope')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config)) <> 5
        or not private.stage_plan_json_integer_v1(p_config -> 'placementScope', 2, 8)
        or p_config ->> 'placementScope' not in ('2', '4', '8')
      ))
     or (p_format = 'double_elim' and (
        not (p_config ?& array['grandFinal', 'placementScope'])
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config)) <> 6
        or pg_catalog.jsonb_typeof(p_config -> 'grandFinal') <> 'string'
        or p_config ->> 'grandFinal' not in ('none', 'single', 'reset')
        or not private.stage_plan_json_integer_v1(p_config -> 'placementScope', 2, 8)
        or p_config ->> 'placementScope' not in ('2', '4', '8')
      )) then
    return false;
  end if;

  if p_config -> 'advanceCount' <> 'null'::jsonb
     and not private.stage_plan_json_integer_v1(p_config -> 'advanceCount', 2, 200) then
    return false;
  end if;

  if (p_is_last_stage and p_config -> 'advanceCount' <> 'null'::jsonb)
     or (not p_is_last_stage and p_config -> 'advanceCount' = 'null'::jsonb)
     or (
       p_format in ('single_elim', 'double_elim')
       and p_config -> 'advanceCount' <> 'null'::jsonb
       and (p_config ->> 'advanceCount')::integer
           > (p_config ->> 'placementScope')::integer
     ) then
    return false;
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

revoke execute on function private.stage_structure_change_config_valid_v1(text,jsonb,boolean)
  from public, anon, authenticated, service_role;

create function public.preview_stage_structure_change(
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  current_revision bigint;
  target_stage_id uuid;
  target_stage_order integer;
  affected_stage_ids uuid[];
  affected_stages jsonb;
  clear_match_count bigint;
  blocked_match_keys jsonb;
  blocked_count bigint;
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

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'revision', current_revision,
    'stages', affected_stages,
    'clearMatchCount', clear_match_count,
    'blockedMatchKeys', blocked_match_keys,
    'blockedCount', blocked_count
  );
end;
$$;

revoke execute on function public.preview_stage_structure_change(uuid,uuid,uuid)
  from public, anon, service_role;
grant execute on function public.preview_stage_structure_change(uuid,uuid,uuid)
  to authenticated;

create function public.change_stage_structure(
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
  target_stage_id uuid;
  target_stage_order integer;
  affected_stage_ids uuid[];
  affected_stages jsonb;
  clear_match_count bigint;
  blocked_match_keys jsonb;
  blocked_count bigint;
  format_value text;
  config_value jsonb;
  is_last_stage boolean;
  cleared_match_count bigint;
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
       'round_robin', 'swiss', 'single_elim', 'double_elim'
     )
     or pg_catalog.jsonb_typeof(p_change -> 'config') <> 'object' then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  format_value := p_change ->> 'format';
  config_value := p_change -> 'config';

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

revoke execute on function public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)
  from public, anon, service_role;
grant execute on function public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)
  to authenticated;
