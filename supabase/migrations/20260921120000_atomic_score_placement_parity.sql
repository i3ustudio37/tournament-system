-- Extend atomic score graph reconstruction to the accepted placement path.
-- Historical migrations stay immutable; the v1 RPC contract and generic
-- resolver continue to consume the same closed { ok, feeds } graph shape.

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
  required_sources integer;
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

  if stage_row.config ? 'placementScope' then
    placement_scope := private.atomic_score_int_v1(stage_row.config -> 'placementScope');
  else
    placement_scope := 2;
  end if;
  if placement_scope is null or placement_scope not in (2, 4, 8) then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  if placement_scope > 2 then
    select coalesce(pg_catalog.array_agg(item.key order by
      (item.value #>> '{}')::integer desc, item.key), array[]::text[])
    into frontier_keys
    from pg_catalog.jsonb_each(frontier_depths) as item(key, value);
    required_sources := case when placement_scope = 8 then 6 else 2 end;

    -- buildPlacementPath emits nothing unless the complete requested frontier
    -- is reachable after pruning.
    if coalesce(pg_catalog.array_length(frontier_keys, 1), 0) >= required_sources then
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
    else
      -- A stored scope that the bracket cannot satisfy is malformed.  Do not
      -- silently reinterpret it as scope 2 and allow a score write through.
      return pg_catalog.jsonb_build_object('ok', false);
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

revoke execute on function private.atomic_score_graph_v1(uuid)
  from public, anon, authenticated, service_role;
