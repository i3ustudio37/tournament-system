-- S8b database support for tie and seeded band placements.
-- Existing migrations remain immutable; function bodies below start from their latest definitions.

-- Keep the advancement cut check derived from the same seeded bracket and
-- losers-round wiring as atomic_score_graph_v1.  A tie may advance an entire
-- multi-team band, but never only part of one.
create function private.stage_placement_tie_boundary_valid_v1(
  p_format text,
  p_config jsonb,
  p_entrant_count bigint
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  entrant_count integer;
  placement_scope integer;
  advance_count integer;
  bracket_size integer := 2;
  bracket_slots integer := 2;
  bracket_order integer[] := array[1, 2]::integer[];
  next_order integer[];
  max_round integer := 1;
  final_losers_round integer;
  round_no integer;
  match_no integer;
  count_in_round integer;
  i integer;
  seed_a integer;
  seed_b integer;
  available_a boolean;
  available_b boolean;
  source_a text;
  source_b text;
  kind_a text;
  kind_b text;
  key text;
  played_count integer;
  band_count integer;
  band_start integer := 3;
  band_end integer;
  winner_available jsonb := '{}'::jsonb;
  loser_available jsonb := '{}'::jsonb;
  round_band_counts jsonb := '{}'::jsonb;
begin
  if p_config is null or pg_catalog.jsonb_typeof(p_config) <> 'object'
     or p_format not in ('single_elim', 'double_elim') then
    return false;
  end if;
  if p_config ->> 'tieMode' is distinct from 'tie' then
    return true;
  end if;
  if p_config -> 'advanceCount' = 'null'::jsonb then
    return true;
  end if;
  if p_entrant_count is null or p_entrant_count < 2 or p_entrant_count > 256
     or not private.stage_plan_json_integer_v1(
       p_config -> 'placementScope', 1, 8
     )
     or not private.stage_plan_json_integer_v1(
       p_config -> 'advanceCount', 2, 200
     ) then
    return false;
  end if;

  entrant_count := p_entrant_count::integer;
  placement_scope := (p_config ->> 'placementScope')::integer;
  advance_count := (p_config ->> 'advanceCount')::integer;
  if advance_count > placement_scope then
    return false;
  end if;

  while bracket_size < entrant_count loop
    bracket_size := bracket_size * 2;
    max_round := max_round + 1;
    if bracket_size > 256 or max_round > 8 then
      return false;
    end if;
  end loop;

  while bracket_slots < bracket_size loop
    next_order := array[]::integer[];
    for i in 1..pg_catalog.array_length(bracket_order, 1) loop
      next_order := pg_catalog.array_append(next_order, bracket_order[i]);
      next_order := pg_catalog.array_append(
        next_order, bracket_slots * 2 + 1 - bracket_order[i]
      );
    end loop;
    bracket_order := next_order;
    bracket_slots := bracket_slots * 2;
  end loop;

  -- Simulate the seeded winners bracket. A seed above entrant_count is a bye;
  -- winners remain reachable through a bye, while no loser is produced.
  for round_no in 1..max_round loop
    count_in_round := bracket_size / (2::numeric ^ round_no)::integer;
    played_count := 0;
    for match_no in 1..count_in_round loop
      if p_format = 'single_elim' then
        key := pg_catalog.format('se:r%s:m%s', round_no, match_no);
      else
        key := pg_catalog.format('de:wb:r%s:m%s', round_no, match_no);
      end if;

      if round_no = 1 then
        seed_a := bracket_order[match_no * 2 - 1];
        seed_b := bracket_order[match_no * 2];
        available_a := seed_a <= entrant_count;
        available_b := seed_b <= entrant_count;
      else
        if p_format = 'single_elim' then
          source_a := pg_catalog.format('se:r%s:m%s', round_no - 1, match_no * 2 - 1);
          source_b := pg_catalog.format('se:r%s:m%s', round_no - 1, match_no * 2);
        else
          source_a := pg_catalog.format('de:wb:r%s:m%s', round_no - 1, match_no * 2 - 1);
          source_b := pg_catalog.format('de:wb:r%s:m%s', round_no - 1, match_no * 2);
        end if;
        available_a := coalesce((winner_available ->> source_a)::boolean, false);
        available_b := coalesce((winner_available ->> source_b)::boolean, false);
      end if;

      winner_available := pg_catalog.jsonb_set(
        winner_available, array[key], pg_catalog.to_jsonb(available_a or available_b));
      loser_available := pg_catalog.jsonb_set(
        loser_available, array[key], pg_catalog.to_jsonb(available_a and available_b));
      if available_a and available_b then
        played_count := played_count + 1;
      end if;
    end loop;
    round_band_counts := pg_catalog.jsonb_set(
      round_band_counts, array[round_no::text], pg_catalog.to_jsonb(played_count));
  end loop;

  if p_format = 'single_elim' then
    -- The final decides places one and two. Earlier real rounds form bands,
    -- from the semi-final backwards; a bye-only loss is excluded.
    if max_round > 1 then
      for round_no in reverse (max_round - 1)..1 loop
        band_count := private.atomic_score_int_v1(round_band_counts -> round_no::text);
        if band_count > 0 then
          band_end := band_start + band_count - 1;
          if band_count > 4 and band_start <= placement_scope then
            return false;
          end if;
          if band_start <= placement_scope
             and advance_count >= band_start and advance_count < band_end then
            return false;
          end if;
          band_start := band_end + 1;
        end if;
      end loop;
    end if;
    return true;
  end if;

  final_losers_round := 2 * (max_round - 1);
  if final_losers_round = 0 then
    return true;
  end if;

  -- Reuse the double-elimination minor/major round wiring. Only a match with
  -- both reachable sides creates a band member (an actual eliminated team).
  for round_no in 1..final_losers_round loop
    if round_no = 1 then
      count_in_round := bracket_size / 4;
    elsif round_no % 2 = 0 then
      i := round_no / 2;
      count_in_round := bracket_size / (2::numeric ^ (i + 1))::integer;
    else
      i := (round_no - 1) / 2;
      count_in_round := bracket_size / (2::numeric ^ (i + 2))::integer;
    end if;
    played_count := 0;

    for match_no in 1..count_in_round loop
      key := pg_catalog.format('de:lb:r%s:m%s', round_no, match_no);
      if round_no = 1 then
        source_a := pg_catalog.format('de:wb:r1:m%s', match_no * 2 - 1);
        source_b := pg_catalog.format('de:wb:r1:m%s', match_no * 2);
        kind_a := 'loser';
        kind_b := 'loser';
      elsif round_no % 2 = 0 then
        i := round_no / 2;
        source_a := pg_catalog.format('de:lb:r%s:m%s', round_no - 1, match_no);
        source_b := pg_catalog.format(
          'de:wb:r%s:m%s', i + 1, count_in_round + 1 - match_no
        );
        kind_a := 'winner';
        kind_b := 'loser';
      else
        source_a := pg_catalog.format('de:lb:r%s:m%s', round_no - 1, match_no * 2 - 1);
        source_b := pg_catalog.format('de:lb:r%s:m%s', round_no - 1, match_no * 2);
        kind_a := 'winner';
        kind_b := 'winner';
      end if;

      if kind_a = 'winner' then
        available_a := coalesce((winner_available ->> source_a)::boolean, false);
      else
        available_a := coalesce((loser_available ->> source_a)::boolean, false);
      end if;
      if kind_b = 'winner' then
        available_b := coalesce((winner_available ->> source_b)::boolean, false);
      else
        available_b := coalesce((loser_available ->> source_b)::boolean, false);
      end if;

      winner_available := pg_catalog.jsonb_set(
        winner_available, array[key], pg_catalog.to_jsonb(available_a or available_b));
      loser_available := pg_catalog.jsonb_set(
        loser_available, array[key], pg_catalog.to_jsonb(available_a and available_b));
      if available_a and available_b then
        played_count := played_count + 1;
      end if;
    end loop;
    round_band_counts := pg_catalog.jsonb_set(
      round_band_counts, array[round_no::text], pg_catalog.to_jsonb(played_count));
  end loop;

  for round_no in reverse final_losers_round..1 loop
    band_count := private.atomic_score_int_v1(round_band_counts -> round_no::text);
    if band_count > 0 then
      band_end := band_start + band_count - 1;
      if band_count > 4 and band_start <= placement_scope then
        return false;
      end if;
      if band_start <= placement_scope
         and advance_count >= band_start and advance_count < band_end then
        return false;
      end if;
      band_start := band_end + 1;
    end if;
  end loop;
  return true;
exception
  when others then
    return false;
end;
$$;

revoke all on function private.stage_placement_tie_boundary_valid_v1(text,jsonb,bigint)
  from public, anon, authenticated, service_role;

-- Latest approved base: supabase/migrations/20260925150000_placement_scope_1_to_8.sql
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
  next_stage_entrant_count bigint;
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

  if exists (
       select 1 from pg_catalog.jsonb_object_keys(p_config) as item(key)
       where item.key not in (
         'format', 'pointsToWin', 'time', 'advanceCount', 'groupCount',
         'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode'
       )
     )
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
     or (p_format = 'double_elim'
       and p_config ->> 'tieMode' = 'tie'
       and p_config ->> 'placementRule' is distinct from 'band') then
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
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config))
             <> 5 + case when p_config ? 'tieMode' then 1 else 0 end
        or not private.stage_plan_json_integer_v1(p_config -> 'placementScope', 1, 8)
      ))
     or (p_format = 'double_elim' and (
        not (p_config ?& array['grandFinal', 'placementScope'])
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config))
             <> 6
               + case when p_config ? 'placementRule' then 1 else 0 end
               + case when p_config ? 'tieMode' then 1 else 0 end
        or pg_catalog.jsonb_typeof(p_config -> 'grandFinal') <> 'string'
        or p_config ->> 'grandFinal' not in ('none', 'single', 'reset')
        or not private.stage_plan_json_integer_v1(
          p_config -> 'placementScope',
          case when p_config ->> 'placementRule' = 'band' then 1 else 2 end,
          8
        )
        or (p_config ->> 'placementRule' is distinct from 'band'
          and p_config ->> 'placementScope' not in ('2', '4', '8'))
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

-- Latest approved base: supabase/migrations/20260925150000_placement_scope_1_to_8.sql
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
         'round_robin', 'swiss', 'single_elim', 'double_elim'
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

    if exists (
         select 1 from pg_catalog.jsonb_object_keys(config) as item(key)
         where item.key not in (
           'format', 'pointsToWin', 'time', 'advanceCount', 'groupCount',
           'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode'
         )
       )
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
       or (format_value = 'double_elim'
         and config ->> 'tieMode' = 'tie'
         and config ->> 'placementRule' is distinct from 'band') then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    -- Canonical config keys are format-specific and closed.
    if (format_value = 'round_robin' and (
          not (config ? 'groupCount')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config)) <> 5
          or not private.stage_plan_json_integer_v1(config -> 'groupCount', 1, 32)
       ))
       or (format_value = 'swiss' and (
          not (config ? 'roundCount')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config)) <> 5
          or not private.stage_plan_json_integer_v1(config -> 'roundCount', 1, 32)
       ))
       or (format_value = 'single_elim' and (
          not (config ? 'placementScope')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config))
               <> 5 + case when config ? 'tieMode' then 1 else 0 end
          or not private.stage_plan_json_integer_v1(config -> 'placementScope', 1, 8)
       ))
       or (format_value = 'double_elim' and (
          not (config ?& array['grandFinal', 'placementScope'])
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config))
               <> 6
                 + case when config ? 'placementRule' then 1 else 0 end
                 + case when config ? 'tieMode' then 1 else 0 end
          or pg_catalog.jsonb_typeof(config -> 'grandFinal') <> 'string'
          or config ->> 'grandFinal' not in ('none', 'single', 'reset')
          or not private.stage_plan_json_integer_v1(
            config -> 'placementScope',
            case when config ->> 'placementRule' = 'band' then 1 else 2 end,
            8
          )
          or (config ->> 'placementRule' is distinct from 'band'
            and config ->> 'placementScope' not in ('2', '4', '8'))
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

-- Latest approved base: supabase/migrations/20260926090000_score_graph_scope_1_to_8.sql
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
       'round_robin', 'swiss', 'single_elim', 'double_elim'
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

-- Latest approved base: supabase/migrations/20260921130000_guard_stage_graph_config.sql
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
    case when old.format = 'round_robin'
      then coalesce(old.config -> 'groupCount', '1'::jsonb) else 'null'::jsonb end,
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
    coalesce(old.config -> 'advanceCount', 'null'::jsonb)
  );

  new_signature := pg_catalog.jsonb_build_array(
    new.format::text,
    case when new.format = 'round_robin'
      then coalesce(new.config -> 'groupCount', '1'::jsonb) else 'null'::jsonb end,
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
  ) then
    raise exception using
      errcode = '55000',
      message = 'stage_graph_locked';
  end if;

  return new;
end;
$$;

-- Latest approved base: supabase/migrations/20260926090000_score_graph_scope_1_to_8.sql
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

create function private.atomic_score_band_feed_team_v1(
  p_stage_id uuid,
  p_outcomes jsonb,
  p_feed jsonb
)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  source_keys text[];
  sorted_source_keys text[];
  source_key text;
  loser_id uuid;
  team_ids uuid[] := array[]::uuid[];
  seed_rank integer;
  stage_tournament_id uuid;
  stage_division_id uuid;
  member_count integer;
  selected_team_id uuid;
begin
  if not private.atomic_score_closed_keys_v1(
       p_feed, array['kind', 'sources', 'seedRank']
     )
     or p_feed ->> 'kind' <> 'band'
     or pg_catalog.jsonb_typeof(p_feed -> 'sources') <> 'array'
     or not private.stage_plan_json_integer_v1(p_feed -> 'seedRank', 1, 4)
     or pg_catalog.jsonb_typeof(p_outcomes) <> 'object' then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  select coalesce(
    pg_catalog.array_agg(item.value order by item.ordinality), array[]::text[]
  )
  into source_keys
  from pg_catalog.jsonb_array_elements_text(p_feed -> 'sources')
       with ordinality as item(value, ordinality);
  if pg_catalog.array_length(source_keys, 1) not between 2 and 4 then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;
  select pg_catalog.array_agg(item.value order by item.value)
  into sorted_source_keys
  from pg_catalog.unnest(source_keys) as item(value);
  if source_keys is distinct from sorted_source_keys
     or (select pg_catalog.count(distinct value)
         from pg_catalog.unnest(source_keys) as item(value))
        <> pg_catalog.array_length(source_keys, 1) then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;
  seed_rank := private.atomic_score_int_v1(p_feed -> 'seedRank');
  if seed_rank is null or seed_rank > pg_catalog.array_length(source_keys, 1) then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  select stage.tournament_id, stage.division_id
  into stage_tournament_id, stage_division_id
  from public.stages as stage
  where stage.id = p_stage_id;
  if not found then return pg_catalog.jsonb_build_object('ok', false); end if;

  foreach source_key in array source_keys loop
    if not (p_outcomes ? source_key) then
      return pg_catalog.jsonb_build_object('ok', true, 'ready', false);
    end if;
    loser_id := private.atomic_score_uuid_v1(
      p_outcomes #> array[source_key, 'loser']
    );
    if loser_id is null then
      -- The source match has been visited but is not a completed real
      -- elimination, so keep the whole band entry pending.
      return pg_catalog.jsonb_build_object('ok', true, 'ready', false);
    end if;
    team_ids := pg_catalog.array_append(team_ids, loser_id);
  end loop;

  if (select pg_catalog.count(distinct item.team_id)
      from pg_catalog.unnest(team_ids) as item(team_id))
       <> pg_catalog.array_length(team_ids, 1) then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;
  select pg_catalog.count(*)
  into member_count
  from pg_catalog.unnest(team_ids) as candidate(team_id)
  join public.teams as team
    on team.id = candidate.team_id
   and team.tournament_id = stage_tournament_id
   and team.division_id = stage_division_id;
  if member_count <> pg_catalog.array_length(team_ids, 1) then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  select team.id
  into selected_team_id
  from pg_catalog.unnest(team_ids) as candidate(team_id)
  join public.teams as team
    on team.id = candidate.team_id
   and team.tournament_id = stage_tournament_id
   and team.division_id = stage_division_id
  left join public.stage_entries as entry
    on entry.stage_id = p_stage_id
   and entry.team_id = team.id
  order by entry.seed_in_stage asc nulls last, team.team_no asc, team.id asc
  offset (seed_rank - 1)
  limit 1;
  if selected_team_id is null then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;
  return pg_catalog.jsonb_build_object(
    'ok', true, 'ready', true, 'team_id', selected_team_id
  );
exception
  when others then
    return pg_catalog.jsonb_build_object('ok', false);
end;
$$;

revoke all on function private.atomic_score_band_feed_team_v1(uuid,jsonb,jsonb)
  from public, anon, authenticated, service_role;

-- Latest approved base: supabase/migrations/20260830120000_atomic_score_correction.sql
create or replace function private.atomic_score_resolve_v1(
  p_stage_id uuid,
  p_target_id uuid,
  p_score_a integer,
  p_score_b integer,
  p_end_scores jsonb,
  p_status public.match_status
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  graph jsonb;
  feeds jsonb;
  processed jsonb := '{}'::jsonb;
  outcomes jsonb := '{}'::jsonb;
  slots jsonb := '{}'::jsonb;
  rows jsonb := '[]'::jsonb;
  stage_row public.stages%rowtype;
  row_record public.matches%rowtype;
  source jsonb;
  band_result jsonb;
  source_key text;
  a uuid;
  b uuid;
  winner uuid;
  loser uuid;
  row_score_a integer;
  row_score_b integer;
  row_end_scores jsonb;
  row_status public.match_status;
  remaining integer;
  found_row boolean;
  points_to_win integer;
  ends_limit integer;
  mode text;
begin
  select * into stage_row from public.stages where id = p_stage_id;
  if not found then return pg_catalog.jsonb_build_object('ok', false); end if;
  points_to_win := private.atomic_score_int_v1(stage_row.config -> 'pointsToWin');
  mode := stage_row.config #>> '{time,mode}';
  ends_limit := private.atomic_score_int_v1(stage_row.config #> '{time,endsLimit}');

  graph := private.atomic_score_graph_v1(p_stage_id);
  if graph -> 'ok' <> 'true'::jsonb then return pg_catalog.jsonb_build_object('ok', false); end if;
  feeds := graph -> 'feeds';
  select pg_catalog.count(*) into remaining from public.matches where stage_id = p_stage_id;

  while remaining > 0 loop
    found_row := false;
    for row_record in
      select match.* from public.matches as match
      where match.stage_id = p_stage_id and not (processed ? match.match_key)
      order by match.match_key, match.id
    loop
      source := feeds #> array[row_record.match_key, 'a'];
      if source is not null and source <> 'null'::jsonb then
        if source ->> 'kind' = 'band' then
          if not private.atomic_score_closed_keys_v1(
               source, array['kind', 'sources', 'seedRank']
             )
             or pg_catalog.jsonb_typeof(source -> 'sources') <> 'array'
             or private.atomic_score_int_v1(source -> 'seedRank') is null then
            return pg_catalog.jsonb_build_object('ok', false);
          end if;
          if exists (
            select 1
            from pg_catalog.jsonb_array_elements_text(source -> 'sources') as item(value)
            where not (processed ? item.value)
          ) then
            continue;
          end if;
        else
          if not private.atomic_score_closed_keys_v1(source, array['from', 'kind'])
             or source ->> 'kind' not in ('winner', 'loser')
             or pg_catalog.jsonb_typeof(source -> 'from') <> 'string' then
            return pg_catalog.jsonb_build_object('ok', false);
          end if;
          if not (processed ? (source ->> 'from')) then continue; end if;
        end if;
      end if;
      source := feeds #> array[row_record.match_key, 'b'];
      if source is not null and source <> 'null'::jsonb then
        if source ->> 'kind' = 'band' then
          if not private.atomic_score_closed_keys_v1(
               source, array['kind', 'sources', 'seedRank']
             )
             or pg_catalog.jsonb_typeof(source -> 'sources') <> 'array'
             or private.atomic_score_int_v1(source -> 'seedRank') is null then
            return pg_catalog.jsonb_build_object('ok', false);
          end if;
          if exists (
            select 1
            from pg_catalog.jsonb_array_elements_text(source -> 'sources') as item(value)
            where not (processed ? item.value)
          ) then
            continue;
          end if;
        else
          if not private.atomic_score_closed_keys_v1(source, array['from', 'kind'])
             or source ->> 'kind' not in ('winner', 'loser')
             or pg_catalog.jsonb_typeof(source -> 'from') <> 'string' then
            return pg_catalog.jsonb_build_object('ok', false);
          end if;
          if not (processed ? (source ->> 'from')) then continue; end if;
        end if;
      end if;
      found_row := true;

      source := feeds #> array[row_record.match_key, 'a'];
      if source is null or source = 'null'::jsonb then
        a := row_record.team_a_id;
      elsif source ->> 'kind' = 'band' then
        band_result := private.atomic_score_band_feed_team_v1(p_stage_id, outcomes, source);
        if band_result -> 'ok' is distinct from 'true'::jsonb then
          return pg_catalog.jsonb_build_object('ok', false);
        end if;
        if band_result -> 'ready' = 'true'::jsonb then
          a := private.atomic_score_uuid_v1(band_result -> 'team_id');
        else
          a := null;
        end if;
      else
        a := private.atomic_score_uuid_v1(outcomes #> array[source ->> 'from', source ->> 'kind']);
      end if;
      source := feeds #> array[row_record.match_key, 'b'];
      if source is null or source = 'null'::jsonb then
        b := row_record.team_b_id;
      elsif source ->> 'kind' = 'band' then
        band_result := private.atomic_score_band_feed_team_v1(p_stage_id, outcomes, source);
        if band_result -> 'ok' is distinct from 'true'::jsonb then
          return pg_catalog.jsonb_build_object('ok', false);
        end if;
        if band_result -> 'ready' = 'true'::jsonb then
          b := private.atomic_score_uuid_v1(band_result -> 'team_id');
        else
          b := null;
        end if;
      else
        b := private.atomic_score_uuid_v1(outcomes #> array[source ->> 'from', source ->> 'kind']);
      end if;

      row_score_a := case when row_record.id = p_target_id then p_score_a else row_record.score_a end;
      row_score_b := case when row_record.id = p_target_id then p_score_b else row_record.score_b end;
      row_end_scores := case when row_record.id = p_target_id then p_end_scores else row_record.end_scores end;
      row_status := case when row_record.id = p_target_id then p_status else row_record.status end;

      -- A winners-champion win in reset game one voids game two.
      if row_record.match_key = 'de:gf:2'
         and (outcomes #>> '{de:gf:1,winner}') is not null
         and (slots #>> '{de:gf:1,a}') is not null
         and (outcomes #>> '{de:gf:1,winner}') = (slots #>> '{de:gf:1,a}') then
        a := null; b := null;
      end if;

      slots := pg_catalog.jsonb_set(slots, array[row_record.match_key],
        pg_catalog.jsonb_build_object('a', a, 'b', b));
      winner := null; loser := null;
      if (a is null) <> (b is null)
         and row_record.court_no is null and row_record.scheduled_at is null
         and (
           (a is null and coalesce(
             feeds #> array[row_record.match_key, 'a'], 'null'::jsonb) = 'null'::jsonb)
           or (b is null and coalesce(
             feeds #> array[row_record.match_key, 'b'], 'null'::jsonb) = 'null'::jsonb)
         ) then
        winner := coalesce(a, b);
      elsif a is not null and b is not null
         and row_record.team_a_id is not distinct from a
         and row_record.team_b_id is not distinct from b
         and row_status = 'done'
         and private.atomic_score_state_valid_v1(
           mode, points_to_win, ends_limit, row_score_a, row_score_b,
           row_end_scores, row_status, false
         ) then
        if row_score_a > row_score_b then winner := a; loser := b;
        else winner := b; loser := a; end if;
      end if;
      outcomes := pg_catalog.jsonb_set(outcomes, array[row_record.match_key],
        pg_catalog.jsonb_build_object('winner', winner, 'loser', loser));
      processed := pg_catalog.jsonb_set(processed, array[row_record.match_key], 'true'::jsonb);
      rows := rows || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'stage_id', row_record.stage_id,
        'match_id', row_record.id,
        'match_key', row_record.match_key,
        'old_a', row_record.team_a_id,
        'old_b', row_record.team_b_id,
        'new_a', a,
        'new_b', b));
      remaining := remaining - 1;
      exit;
    end loop;
    if not found_row then return pg_catalog.jsonb_build_object('ok', false); end if;
  end loop;
  return pg_catalog.jsonb_build_object('ok', true, 'rows', rows);
end;
$$;
