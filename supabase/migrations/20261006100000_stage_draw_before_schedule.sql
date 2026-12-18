-- #16 draw before schedule (round 2, M2). A first stage can be drawn, adjusted,
-- redrawn and cleared from the stage page before any match exists; the draw is
-- then reused by persist_tournament_schedule. Stage plan replacement clears
-- affected draws instead of rejecting them, the structure guard locks only the
-- draw inputs of a stage that has a draw but no matches, and a deferred guard
-- keeps every match-free draw on stage 1.
--
-- Function bodies start from their latest definitions:
--   replace_division_stage_plan_v1: 20261006090000_full_advancement.sql (M1)
--   guard_stage_graph_config_v1:    20260928100000_advancement_pairing.sql
-- Every rewritten SECURITY DEFINER function restates SECURITY DEFINER and
-- search_path = ''.

-- 1. Draw input signature ---------------------------------------------------
-- Every config key the draw eligibility and draw snapshot validators read,
-- with key presence encoded: a round robin stage is drawable only when
-- groupMethod or sameUnit is present, and a missing key reads as a default.
-- pairingRule and byeRule are encoded for every format because the snapshot
-- validator checks the stage's own pairing config for every format.
create function private.stage_draw_input_signature_v1(
  p_format text,
  p_config jsonb
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_array(
    p_format,
    case when p_config ? 'groupCount'
      then pg_catalog.jsonb_build_array(true, p_config -> 'groupCount')
      else pg_catalog.jsonb_build_array(false) end,
    case when p_config ? 'groupMethod'
      then pg_catalog.jsonb_build_array(true, p_config -> 'groupMethod')
      else pg_catalog.jsonb_build_array(false) end,
    case when p_config ? 'sameUnit'
      then pg_catalog.jsonb_build_array(true, p_config -> 'sameUnit')
      else pg_catalog.jsonb_build_array(false) end,
    case when p_config ? 'pairingRule'
      then pg_catalog.jsonb_build_array(true, p_config -> 'pairingRule')
      else pg_catalog.jsonb_build_array(false) end,
    case when p_config ? 'byeRule'
      then pg_catalog.jsonb_build_array(true, p_config -> 'byeRule')
      else pg_catalog.jsonb_build_array(false) end,
    case when p_format = 'group_double_elim' then
      case when p_config ? 'placementScope'
        then pg_catalog.jsonb_build_array(true, p_config -> 'placementScope')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when p_format = 'group_double_elim' then
      case when p_config ? 'placementRule'
        then pg_catalog.jsonb_build_array(true, p_config -> 'placementRule')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when p_format = 'group_double_elim' then
      case when p_config ? 'tieMode'
        then pg_catalog.jsonb_build_array(true, p_config -> 'tieMode')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end,
    case when p_format = 'group_double_elim' then
      case when p_config ? 'grandFinal'
        then pg_catalog.jsonb_build_array(true, p_config -> 'grandFinal')
        else pg_catalog.jsonb_build_array(false) end
      else 'null'::jsonb end
  )
$$;

revoke execute on function private.stage_draw_input_signature_v1(text,jsonb)
  from public, anon, authenticated, service_role;

-- 2. Structure guard --------------------------------------------------------
-- Latest: 20260928100000_advancement_pairing.sql (M1 did not change it).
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

-- create or replace keeps the existing ACL; restate the revoke anyway.
revoke execute on function private.guard_stage_graph_config_v1()
  from public, anon, authenticated, service_role;

-- 3. Deferred first-stage guard ---------------------------------------------
-- Checked at commit, after replace_division_stage_plan_v1 has parked and
-- restored stage_order:
--   * a division with matches may not change stage_order at all;
--   * in a division without matches, every current draw belongs to the stage
--     whose stage_order is 1. Draws on later stages (advancement draws) only
--     exist legitimately in divisions with matches.
-- Separate requests (moveStage, deleteStage) each commit on their own, so the
-- caller must clear a first-stage draw before moving or deleting that stage.
create function private.guard_stage_draw_first_stage_v1()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  checked_division_id uuid;
begin
  foreach checked_division_id in array array[old.division_id, new.division_id] loop
    if exists (
      select 1
      from public.matches as match
      where match.division_id = checked_division_id
    ) then
      raise exception using
        errcode = '55000',
        message = 'stage_graph_locked';
    end if;

    if exists (
      select 1
      from public.stage_draws as draw
      join public.stages as stage on stage.id = draw.stage_id
      where draw.division_id = checked_division_id
        and draw.is_current
        and stage.stage_order <> 1
    ) then
      raise exception using
        errcode = '55000',
        message = 'stage_graph_locked';
    end if;
  end loop;

  return null;
end;
$$;

revoke execute on function private.guard_stage_draw_first_stage_v1()
  from public, anon, authenticated, service_role;

create constraint trigger stages_draw_first_stage_guard
after update of stage_order on public.stages
deferrable initially deferred
for each row
when (old.stage_order is distinct from new.stage_order)
execute function private.guard_stage_draw_first_stage_v1();

-- 4. Stage plan replacement -------------------------------------------------
-- Latest: 20261006090000_full_advancement.sql (M1).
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

-- create or replace keeps the existing ACL; restate it anyway.
revoke all on function public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)
  to authenticated;

-- 5. Save a first-stage draw before any match exists ------------------------
-- p_action is draw (no current draw yet), redraw (replace the current draw,
-- whose inputs may differ when the roster changed) or adjust (a hand swap of
-- the current draw with identical inputs). The audit reason is composed here;
-- p_detail is accepted only for adjust. Entries handed to the snapshot
-- validator are built from public.teams, never from the client. No
-- stage_entries or matches are written: persist_tournament_schedule reuses the
-- current draw when it generates the schedule.
create function public.save_stage_draw_v1(
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid,
  p_expected_revision bigint,
  p_action text,
  p_detail text,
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
  target_stage_order integer;
  target_stage_name text;
  trimmed_detail text;
  audit_reason text;
  roster_ids text[];
  input_ids text[];
  draw_entries jsonb;
  previous_version integer;
  previous_snapshot jsonb;
  max_version integer;
  next_version integer;
begin
  -- Reject a non-owner before it can queue behind an owner's advisory lock.
  if (select auth.uid()) is null or not exists (
    select 1
    from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_owner'
    );
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_owner'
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
      'version', 1, 'ok', false, 'code', 'not_owner'
    );
  end if;
  if p_expected_revision is null or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stale_revision'
    );
  end if;
  if current_revision = 9223372036854775807 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'version_exhausted'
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

  -- The audit reason is fixed text chosen by the action; only adjust adds an
  -- optional single-line description of at most 150 characters.
  trimmed_detail := case
    when p_detail is null then null
    else pg_catalog.btrim(p_detail, E' \t\n\r\f\013')
  end;
  if p_action is null or p_action not in ('draw', 'redraw', 'adjust')
     or (p_action <> 'adjust' and p_detail is not null)
     or (trimmed_detail is not null and (
       pg_catalog.char_length(trimmed_detail) > 150
       or trimmed_detail ~ '[[:cntrl:]]'
     )) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_action'
    );
  end if;
  audit_reason := case p_action
    when 'draw' then '賽制頁抽籤'
    when 'redraw' then '賽制頁重新抽籤'
    else case
      when trimmed_detail is null or trimmed_detail = '' then '賽制頁手動調整'
      else '賽制頁手動調整：' || trimmed_detail
    end
  end;

  -- Bound the payload before any JSON walk (same 64 KiB as stage plans).
  if p_snapshot is null
     or pg_catalog.octet_length(p_snapshot::text) > 65536
     or pg_catalog.jsonb_typeof(p_snapshot) <> 'object' then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_snapshot'
    );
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

  select stage.stage_order, stage.name
  into target_stage_order, target_stage_name
  from public.stages as stage
  where stage.id = p_stage_id
    and stage.tournament_id = p_tournament_id
    and stage.division_id = p_division_id;
  if not found then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'wrong_division'
    );
  end if;

  if target_stage_order <> 1 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stage_not_first'
    );
  end if;

  if not private.stage_draw_stage_eligible_v1(p_tournament_id, p_stage_id) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stage_not_drawable'
    );
  end if;

  if exists (
    select 1
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.division_id = p_division_id
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'existing_matches'
    );
  end if;

  select draw.version, draw.snapshot
  into previous_version, previous_snapshot
  from public.stage_draws as draw
  where draw.stage_id = p_stage_id
    and draw.tournament_id = p_tournament_id
    and draw.is_current;
  if p_action = 'draw' and previous_version is not null then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'draw_exists'
    );
  end if;
  if p_action in ('redraw', 'adjust') and previous_version is null then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'draw_not_found'
    );
  end if;

  -- The trusted roster. Compare its size with inputTeamIds before the
  -- validator loops so a large hostile list costs no validation work.
  select coalesce(pg_catalog.array_agg(team.id::text order by team.id), array[]::text[])
  into roster_ids
  from public.teams as team
  where team.tournament_id = p_tournament_id
    and team.division_id = p_division_id;

  if pg_catalog.jsonb_typeof(p_snapshot -> 'inputTeamIds') is distinct from 'array'
     or pg_catalog.jsonb_array_length(p_snapshot -> 'inputTeamIds')
        <> pg_catalog.cardinality(roster_ids) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_snapshot'
    );
  end if;

  begin
    select coalesce(pg_catalog.array_agg(member.value order by member.ordinality), array[]::text[])
    into input_ids
    from pg_catalog.jsonb_array_elements_text(p_snapshot -> 'inputTeamIds')
      with ordinality as member(value, ordinality);
  exception
    when others then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_snapshot'
      );
  end;
  if input_ids is distinct from roster_ids then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_snapshot'
    );
  end if;

  -- A draw or redraw is never a hand adjustment; an adjust always is, and it
  -- keeps the current draw's inputs and group shape.
  if (p_action in ('draw', 'redraw') and p_snapshot ? 'adjusted')
     or (p_action = 'adjust' and (
       (p_snapshot -> 'adjusted') is distinct from 'true'::jsonb
       or private.stage_draw_inputs_v1(previous_snapshot)
          is distinct from private.stage_draw_inputs_v1(p_snapshot)
       or not private.stage_draw_adjustment_shape_matches_v1(
         previous_snapshot, p_snapshot
       )
     )) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_snapshot'
    );
  end if;

  -- Entries for the validator: every roster team, with group_no and seed
  -- derived from the snapshot as redraw_stage_v1 does.
  begin
    if p_snapshot ->> 'kind' = 'groups' then
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'team_id', roster.team_id,
          'group_no', (
            select group_row.ordinality::integer
            from pg_catalog.jsonb_array_elements(p_snapshot -> 'groups')
              with ordinality as group_row(value, ordinality)
            cross join lateral pg_catalog.jsonb_array_elements_text(group_row.value)
              as member(team_id)
            where member.team_id = roster.team_id
          ),
          'seed_in_stage', null
        ) order by roster.team_id
      )
      into draw_entries
      from pg_catalog.unnest(roster_ids) as roster(team_id);
    elsif p_snapshot ->> 'kind' = 'group_double_elim' then
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'team_id', roster.team_id,
          'group_no', (
            select group_row.ordinality::integer
            from pg_catalog.jsonb_array_elements(p_snapshot -> 'groups')
              with ordinality as group_row(value, ordinality)
            cross join lateral pg_catalog.jsonb_array_elements_text(group_row.value)
              as member(team_id)
            where member.team_id = roster.team_id
          ),
          'seed_in_stage', (
            select coalesce((
                select pg_catalog.sum(pg_catalog.jsonb_array_length(previous_order.value))
                from pg_catalog.jsonb_array_elements(p_snapshot -> 'bracketOrders')
                  with ordinality as previous_order(value, ordinality)
                where previous_order.ordinality < order_row.ordinality
              ), 0) + ordered_member.ordinality
            from pg_catalog.jsonb_array_elements(p_snapshot -> 'bracketOrders')
              with ordinality as order_row(value, ordinality)
            cross join lateral pg_catalog.jsonb_array_elements_text(order_row.value)
              with ordinality as ordered_member(team_id, ordinality)
            where ordered_member.team_id = roster.team_id
          )
        ) order by roster.team_id
      )
      into draw_entries
      from pg_catalog.unnest(roster_ids) as roster(team_id);
    else
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'team_id', roster.team_id,
          'group_no', null,
          'seed_in_stage', null
        ) order by roster.team_id
      )
      into draw_entries
      from pg_catalog.unnest(roster_ids) as roster(team_id);
    end if;
  exception
    when others then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_snapshot'
      );
  end;

  if draw_entries is null
     or not private.stage_draw_snapshot_valid_v1(
       p_tournament_id, p_stage_id, p_snapshot, draw_entries
     ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_snapshot'
    );
  end if;

  -- Versions are unique per stage across current and retired rows; after a
  -- clear there is no current row, so the next version is max + 1.
  select pg_catalog.max(draw.version)
  into max_version
  from public.stage_draws as draw
  where draw.stage_id = p_stage_id;
  if max_version = 2147483647 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'version_exhausted'
    );
  end if;
  next_version := coalesce(max_version, 0) + 1;

  update public.stage_draws as draw
  set is_current = false
  where draw.stage_id = p_stage_id
    and draw.tournament_id = p_tournament_id
    and draw.is_current;

  insert into public.stage_draws (
    tournament_id, division_id, stage_id, version, is_current,
    snapshot, created_by
  ) values (
    p_tournament_id, p_division_id, p_stage_id, next_version, true,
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
    audit_reason,
    previous_version,
    next_version,
    private.stage_draw_output_v1(previous_snapshot),
    private.stage_draw_output_v1(p_snapshot)
  );

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001', message = 'save_stage_draw_v1 revision invariant failed';
  end if;

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'code', 'saved',
    'revision', next_revision,
    'stage_id', p_stage_id,
    'draw_version', next_version,
    'snapshot', p_snapshot
  );
end;
$$;

revoke all on function public.save_stage_draw_v1(uuid,uuid,uuid,bigint,text,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.save_stage_draw_v1(uuid,uuid,uuid,bigint,text,text,jsonb)
  to authenticated;

-- 6. Clear a draw before any match exists -----------------------------------
create function public.clear_stage_draw_v1(
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid,
  p_expected_revision bigint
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
  cleared_version integer;
begin
  -- Reject a non-owner before it can queue behind an owner's advisory lock.
  if (select auth.uid()) is null or not exists (
    select 1
    from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_owner'
    );
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_owner'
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
      'version', 1, 'ok', false, 'code', 'not_owner'
    );
  end if;
  if p_expected_revision is null or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stale_revision'
    );
  end if;
  if current_revision = 9223372036854775807 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'version_exhausted'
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

  if not exists (
    select 1
    from public.divisions as division
    where division.id = p_division_id
      and division.tournament_id = p_tournament_id
  ) or not exists (
    select 1
    from public.stages as stage
    where stage.id = p_stage_id
      and stage.tournament_id = p_tournament_id
      and stage.division_id = p_division_id
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'wrong_division'
    );
  end if;

  if exists (
    select 1
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.division_id = p_division_id
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'existing_matches'
    );
  end if;

  with invalidated as (
    update public.stage_draws as draw
    set is_current = false
    from public.stages as stage
    where draw.stage_id = p_stage_id
      and draw.tournament_id = p_tournament_id
      and draw.division_id = p_division_id
      and draw.is_current
      and stage.id = draw.stage_id
      and stage.tournament_id = p_tournament_id
    returning draw.stage_id, draw.tournament_id, draw.version, draw.snapshot,
      stage.name as stage_name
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
      '賽制頁清除抽籤',
      invalidated.version,
      null,
      private.stage_draw_output_v1(invalidated.snapshot),
      null
    from invalidated
  )
  select invalidated.version
  into cleared_version
  from invalidated;

  if cleared_version is null then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'draw_not_found'
    );
  end if;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001', message = 'clear_stage_draw_v1 revision invariant failed';
  end if;

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'code', 'cleared',
    'revision', next_revision,
    'stage_id', p_stage_id,
    'cleared_version', cleared_version
  );
end;
$$;

revoke all on function public.clear_stage_draw_v1(uuid,uuid,uuid,bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.clear_stage_draw_v1(uuid,uuid,uuid,bigint)
  to authenticated;
