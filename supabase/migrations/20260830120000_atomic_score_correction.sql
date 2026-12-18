-- Atomic score correction and DB-authoritative bracket propagation (v1).
--
-- This forward-only migration deliberately does not change the table ACL for
-- public.matches.  It closes the application scoring path over one versioned
-- RPC while preserving the compatibility writers documented in the runbook.

create function private.atomic_score_closed_keys_v1(value jsonb, expected text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_typeof(value) = 'object'
    and (select pg_catalog.array_agg(key order by key)
         from pg_catalog.jsonb_object_keys(value) as actual(key))
        is not distinct from
        (select pg_catalog.array_agg(key order by key)
         from pg_catalog.unnest(expected) as wanted(key));
$$;

create function private.atomic_score_int_v1(value jsonb)
returns integer
language plpgsql
immutable
set search_path = ''
as $$
declare
  parsed numeric;
begin
  if value is null or pg_catalog.jsonb_typeof(value) <> 'number' then
    return null;
  end if;
  parsed := value::numeric;
  if parsed <> pg_catalog.trunc(parsed) or parsed < -2147483648 or parsed > 2147483647 then
    return null;
  end if;
  return parsed::integer;
exception when invalid_text_representation or numeric_value_out_of_range then
  return null;
end;
$$;

create function private.atomic_score_uuid_v1(value jsonb)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
begin
  if value is null or pg_catalog.jsonb_typeof(value) <> 'string' then
    return null;
  end if;
  if (value #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return null;
  end if;
  return (value #>> '{}')::uuid;
exception when invalid_text_representation then
  return null;
end;
$$;

-- Validate the complete state of one playable score.  SQL NULL and JSON []
-- are intentionally different: non-ends modes require SQL NULL, while ends
-- mode requires an array (which may be empty while a match is playing).
create function private.atomic_score_state_valid_v1(
  mode text,
  points_to_win integer,
  ends_limit integer,
  score_a integer,
  score_b integer,
  end_scores jsonb,
  match_status public.match_status,
  allow_complete_playing boolean default false
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  item jsonb;
  a integer;
  b integer;
  total_a integer := 0;
  total_b integer := 0;
  count_ends integer := 0;
begin
  if mode not in ('timed', 'open', 'ends')
     or points_to_win is null or points_to_win <= 0
     or score_a is null or score_b is null
     or score_a < 0 or score_b < 0
     or score_a > points_to_win or score_b > points_to_win
     or match_status not in ('playing', 'done') then
    return false;
  end if;

  if mode <> 'ends' then
    if end_scores is not null then return false; end if;
    return match_status = 'playing' or score_a <> score_b;
  end if;

  if ends_limit is null or ends_limit <= 0
     or end_scores is null
     or pg_catalog.jsonb_typeof(end_scores) <> 'array'
     or pg_catalog.jsonb_array_length(end_scores) > 1024 then
    return false;
  end if;

  for item in select value from pg_catalog.jsonb_array_elements(end_scores) as entry(value) loop
    count_ends := count_ends + 1;
    if pg_catalog.jsonb_typeof(item) <> 'array'
       or pg_catalog.jsonb_array_length(item) <> 2 then
      return false;
    end if;
    a := private.atomic_score_int_v1(item -> 0);
    b := private.atomic_score_int_v1(item -> 1);
    if a is null or b is null
       or not ((a between 1 and 6 and b = 0) or (b between 1 and 6 and a = 0)) then
      return false;
    end if;
    -- Extra ends exist only to break a tie after the configured limit.
    if count_ends > ends_limit and total_a <> total_b then return false; end if;
    total_a := total_a + a;
    total_b := total_b + b;
    if total_a > points_to_win or total_b > points_to_win then return false; end if;
  end loop;

  if total_a <> score_a or total_b <> score_b then return false; end if;

  if count_ends < ends_limit or total_a = total_b then
    return match_status = 'playing';
  end if;
  if match_status = 'done' then return true; end if;
  return allow_complete_playing;
end;
$$;

-- Return the complete v1 feed map for one stage.  Presence is derived from the
-- generator's structural rules, including pruned double-elimination byes; the
-- stored key set must equal that derived set exactly.
create function private.atomic_score_graph_v1(p_stage_id uuid)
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

  foreach key in array actual_keys loop
    if pg_catalog.length(key) not between 1 and 128 then
      return pg_catalog.jsonb_build_object('ok', false);
    end if;
    if stage_row.format = 'single_elim' then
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
    if round_no > 512 or match_no > 512 then return pg_catalog.jsonb_build_object('ok', false); end if;
  end loop;

  if stage_row.format = 'single_elim' then
    select pg_catalog.max((pg_catalog.regexp_match(match_key, '^se:r([1-9][0-9]*):'))[1]::integer)
    into max_round from public.matches where stage_id = p_stage_id;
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

  -- Winners bracket / single-elimination bracket.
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
      produces_winner := pg_catalog.jsonb_set(produces_winner, array[key], pg_catalog.to_jsonb(available_a or available_b));
      produces_loser := pg_catalog.jsonb_set(produces_loser, array[key], pg_catalog.to_jsonb(available_a and available_b));
    end loop;
  end loop;

  if stage_row.format = 'double_elim' then
    -- Losers bracket. Candidates with neither possible side are precisely the
    -- rows pruneUnplayable removes from the TypeScript generator.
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
          produces_winner := pg_catalog.jsonb_set(produces_winner, array[key], pg_catalog.to_jsonb(available_a or available_b));
          produces_loser := pg_catalog.jsonb_set(produces_loser, array[key], pg_catalog.to_jsonb(available_a and available_b));
          if available_a or available_b then
            expected_keys := pg_catalog.array_append(expected_keys, key);
            feeds := pg_catalog.jsonb_set(feeds, array[key],
              pg_catalog.jsonb_build_object(
                'a', case when available_a then pg_catalog.jsonb_build_object('from', source_a, 'kind', kind_a) else 'null'::jsonb end,
                'b', case when available_b then pg_catalog.jsonb_build_object('from', source_b, 'kind', kind_b) else 'null'::jsonb end));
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
      if not (available_a or available_b) then return pg_catalog.jsonb_build_object('ok', false); end if;
      expected_keys := pg_catalog.array_append(expected_keys, key);
      feeds := pg_catalog.jsonb_set(feeds, array[key], pg_catalog.jsonb_build_object(
        'a', case when available_a then pg_catalog.jsonb_build_object('from', source_a, 'kind', 'winner') else 'null'::jsonb end,
        'b', case when available_b then pg_catalog.jsonb_build_object('from', source_b, 'kind', 'winner') else 'null'::jsonb end));
      produces_winner := pg_catalog.jsonb_set(produces_winner, array[key], 'true'::jsonb);
      produces_loser := pg_catalog.jsonb_set(produces_loser, array[key], pg_catalog.to_jsonb(available_a and available_b));
      if grand_final = 'reset' then
        expected_keys := pg_catalog.array_append(expected_keys, 'de:gf:2');
        feeds := pg_catalog.jsonb_set(feeds, array['de:gf:2'], pg_catalog.jsonb_build_object(
          'a', pg_catalog.jsonb_build_object('from', key, 'kind', 'winner'),
          'b', pg_catalog.jsonb_build_object('from', key, 'kind', 'loser')));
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

-- Resolve every participant slot and outcome from the locked database state,
-- replacing only the target's score state in memory.  The returned rows include
-- exact old/new participants for the caller's CAS updates.
create function private.atomic_score_resolve_v1(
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
      if source is not null and source <> 'null'::jsonb and not (processed ? (source ->> 'from')) then continue; end if;
      source := feeds #> array[row_record.match_key, 'b'];
      if source is not null and source <> 'null'::jsonb and not (processed ? (source ->> 'from')) then continue; end if;
      found_row := true;

      source := feeds #> array[row_record.match_key, 'a'];
      if source is null or source = 'null'::jsonb then
        a := row_record.team_a_id;
      else
        a := private.atomic_score_uuid_v1(outcomes #> array[source ->> 'from', source ->> 'kind']);
      end if;
      source := feeds #> array[row_record.match_key, 'b'];
      if source is null or source = 'null'::jsonb then
        b := row_record.team_b_id;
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

create function public.correct_match_score_v1(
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
  expected jsonb;
  next_state jsonb;
  target_id uuid;
  expected_tournament_id uuid;
  expected_division_id uuid;
  expected_stage_id uuid;
  expected_match_key text;
  expected_team_a uuid;
  expected_team_b uuid;
  expected_score_a integer;
  expected_score_b integer;
  expected_end_scores jsonb;
  expected_status public.match_status;
  next_score_a integer;
  next_score_b integer;
  next_end_scores jsonb;
  next_status public.match_status;
  target public.matches%rowtype;
  stage_row public.stages%rowtype;
  revision bigint;
  marker text;
  mode text;
  points_to_win integer;
  ends_limit integer;
  resolution jsonb;
  changed jsonb;
  blocked jsonb;
  update_row jsonb;
  affected integer;
  updated_count integer := 1;
  allow_reopen boolean := false;
begin
  -- Cheap, non-blocking root validation.
  if p_expected_revision is null or p_expected_revision < 0
     or p_payload is null
     or pg_catalog.octet_length(p_payload::text) > 65536
     or not private.atomic_score_closed_keys_v1(p_payload, array['version','target'])
     or private.atomic_score_int_v1(p_payload -> 'version') <> 1
     or not private.atomic_score_closed_keys_v1(p_payload -> 'target', array['expected','next'])
     or not private.atomic_score_closed_keys_v1(p_payload #> '{target,expected}', array[
       'id','tournament_id','division_id','stage_id','match_key','team_a_id','team_b_id',
       'score_a','score_b','end_scores','status'])
     or not private.atomic_score_closed_keys_v1(p_payload #> '{target,next}', array[
       'score_a','score_b','end_scores','status']) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;

  expected := p_payload #> '{target,expected}';
  next_state := p_payload #> '{target,next}';
  target_id := private.atomic_score_uuid_v1(expected -> 'id');
  expected_tournament_id := private.atomic_score_uuid_v1(expected -> 'tournament_id');
  expected_division_id := private.atomic_score_uuid_v1(expected -> 'division_id');
  expected_stage_id := private.atomic_score_uuid_v1(expected -> 'stage_id');
  expected_team_a := private.atomic_score_uuid_v1(expected -> 'team_a_id');
  expected_team_b := private.atomic_score_uuid_v1(expected -> 'team_b_id');
  expected_match_key := expected ->> 'match_key';
  if pg_catalog.jsonb_typeof(expected -> 'score_a') = 'null' then expected_score_a := null;
  else expected_score_a := private.atomic_score_int_v1(expected -> 'score_a'); end if;
  if pg_catalog.jsonb_typeof(expected -> 'score_b') = 'null' then expected_score_b := null;
  else expected_score_b := private.atomic_score_int_v1(expected -> 'score_b'); end if;
  expected_end_scores := case when pg_catalog.jsonb_typeof(expected -> 'end_scores') = 'null'
    then null else expected -> 'end_scores' end;
  next_score_a := private.atomic_score_int_v1(next_state -> 'score_a');
  next_score_b := private.atomic_score_int_v1(next_state -> 'score_b');
  next_end_scores := case when pg_catalog.jsonb_typeof(next_state -> 'end_scores') = 'null'
    then null else next_state -> 'end_scores' end;

  if target_id is null or expected_tournament_id is null or expected_tournament_id <> p_tournament_id
     or expected_division_id is null or expected_stage_id is null
     or expected_team_a is null or expected_team_b is null or expected_team_a = expected_team_b
     or pg_catalog.jsonb_typeof(expected -> 'match_key') <> 'string'
     or pg_catalog.length(expected_match_key) not between 1 and 128
     or next_score_a is null or next_score_b is null
     or pg_catalog.jsonb_typeof(expected -> 'status') <> 'string'
     or (expected ->> 'status') not in ('pending','playing','done')
     or pg_catalog.jsonb_typeof(next_state -> 'status') <> 'string'
     or (next_state ->> 'status') not in ('playing','done')
     or not (
       pg_catalog.jsonb_typeof(expected -> 'score_a') = 'null'
       or (pg_catalog.jsonb_typeof(expected -> 'score_a') = 'number' and expected_score_a is not null)
     )
     or not (
       pg_catalog.jsonb_typeof(expected -> 'score_b') = 'null'
       or (pg_catalog.jsonb_typeof(expected -> 'score_b') = 'number' and expected_score_b is not null)
     )
     or pg_catalog.jsonb_typeof(expected -> 'end_scores') not in ('null','array')
     or pg_catalog.jsonb_typeof(next_state -> 'end_scores') not in ('null','array') then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  expected_status := (expected ->> 'status')::public.match_status;
  next_status := (next_state ->> 'status')::public.match_status;

  -- Owner-before-lock avoids turning another tenant's UUID into a wait handle.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_owner');
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_owner');
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(',' || coalesce(marker,'') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_transaction_state');
  end if;
  select schedule_revision into revision from public.tournaments where id = p_tournament_id;
  if revision is distinct from p_expected_revision then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_revision');
  end if;

  select * into target from public.matches
  where id = target_id and tournament_id = p_tournament_id;
  if not found
     or target.division_id is distinct from expected_division_id
     or target.stage_id is distinct from expected_stage_id
     or target.match_key is distinct from expected_match_key
     or target.team_a_id is distinct from expected_team_a
     or target.team_b_id is distinct from expected_team_b
     or target.score_a is distinct from expected_score_a
     or target.score_b is distinct from expected_score_b
     or target.end_scores is distinct from expected_end_scores
     or target.status is distinct from expected_status then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_target');
  end if;

  select * into stage_row from public.stages
  where id = target.stage_id and tournament_id = p_tournament_id
    and division_id = target.division_id;
  if not found then return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_target'); end if;
  mode := stage_row.config #>> '{time,mode}';
  points_to_win := private.atomic_score_int_v1(stage_row.config -> 'pointsToWin');
  ends_limit := private.atomic_score_int_v1(stage_row.config #> '{time,endsLimit}');

  -- The stored expected state must itself be a closed state.  Pending is the
  -- only state allowed to carry no score; playing/done carry both totals.
  if expected_status = 'pending' then
    if expected_score_a is not null or expected_score_b is not null or expected_end_scores is not null then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
    end if;
  elsif not private.atomic_score_state_valid_v1(
    mode, points_to_win, ends_limit, expected_score_a, expected_score_b,
    expected_end_scores, expected_status, expected_status = 'playing'
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;

  allow_reopen := expected_status = 'done' and next_status = 'playing'
    and next_score_a is not distinct from expected_score_a
    and next_score_b is not distinct from expected_score_b
    and next_end_scores is not distinct from expected_end_scores;
  if expected_status = 'done' and next_status = 'playing' and not allow_reopen then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  if not private.atomic_score_state_valid_v1(
    mode, points_to_win, ends_limit, next_score_a, next_score_b,
    next_end_scores, next_status, allow_reopen
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  if next_score_a is not distinct from expected_score_a
     and next_score_b is not distinct from expected_score_b
     and next_end_scores is not distinct from expected_end_scores
     and next_status is not distinct from expected_status then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','no_change');
  end if;

  resolution := private.atomic_score_resolve_v1(
    target.stage_id, target.id, next_score_a, next_score_b, next_end_scores, next_status
  );
  if resolution -> 'ok' <> 'true'::jsonb then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','unsupported_graph');
  end if;
  select coalesce(pg_catalog.jsonb_agg(value order by value ->> 'match_key'), '[]'::jsonb)
  into changed from pg_catalog.jsonb_array_elements(resolution -> 'rows') as item(value)
  where private.atomic_score_uuid_v1(value -> 'match_id') <> target.id
    and ((value -> 'old_a') is distinct from (value -> 'new_a')
      or (value -> 'old_b') is distinct from (value -> 'new_b'));
  if pg_catalog.jsonb_array_length(changed) > 1024 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','unsupported_graph');
  end if;

  select coalesce(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object('stage_id', value ->> 'stage_id', 'match_key', value ->> 'match_key')
    order by value ->> 'stage_id', value ->> 'match_key'), '[]'::jsonb)
  into blocked
  from pg_catalog.jsonb_array_elements(changed) as item(value)
  join public.matches as match on match.id = private.atomic_score_uuid_v1(value -> 'match_id')
  where match.score_a is not null or match.score_b is not null
     or match.end_scores is not null or match.status <> 'pending';
  if pg_catalog.jsonb_array_length(blocked) > 0 then
    return pg_catalog.jsonb_build_object(
      'version',1,'ok',false,'code','blocked_dependency',
      'blocked',(select pg_catalog.jsonb_agg(value) from (
        select value from pg_catalog.jsonb_array_elements(blocked) as item(value) limit 8
      ) as bounded));
  end if;

  -- First DML.  Every rejection above this line leaves revision unchanged.
  update public.matches as match set
    score_a = next_score_a, score_b = next_score_b,
    end_scores = next_end_scores, status = next_status
  where match.id = target.id and match.tournament_id = p_tournament_id
    and match.division_id is not distinct from target.division_id
    and match.stage_id is not distinct from target.stage_id
    and match.match_key is not distinct from target.match_key
    and match.team_a_id is not distinct from target.team_a_id
    and match.team_b_id is not distinct from target.team_b_id
    and match.score_a is not distinct from target.score_a
    and match.score_b is not distinct from target.score_b
    and match.end_scores is not distinct from target.end_scores
    and match.status is not distinct from target.status;
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception using errcode='40001', message='atomic score target CAS failed'; end if;

  for update_row in select value from pg_catalog.jsonb_array_elements(changed) as item(value)
    order by value ->> 'stage_id', value ->> 'match_key', value ->> 'match_id'
  loop
    update public.matches as match set
      team_a_id = private.atomic_score_uuid_v1(update_row -> 'new_a'),
      team_b_id = private.atomic_score_uuid_v1(update_row -> 'new_b')
    where match.id = private.atomic_score_uuid_v1(update_row -> 'match_id')
      and match.tournament_id = p_tournament_id
      and match.stage_id = private.atomic_score_uuid_v1(update_row -> 'stage_id')
      and match.match_key = update_row ->> 'match_key'
      and match.team_a_id is not distinct from private.atomic_score_uuid_v1(update_row -> 'old_a')
      and match.team_b_id is not distinct from private.atomic_score_uuid_v1(update_row -> 'old_b')
      and match.score_a is null and match.score_b is null
      and match.end_scores is null and match.status = 'pending';
    get diagnostics affected = row_count;
    if affected <> 1 then raise exception using errcode='40001', message='atomic score dependency CAS failed'; end if;
    updated_count := updated_count + 1;
  end loop;

  select schedule_revision into revision from public.tournaments where id = p_tournament_id;
  if revision <> p_expected_revision + 1 then
    raise exception using errcode='40001', message='atomic score revision invariant failed';
  end if;
  if not exists (
    select 1 from public.matches as match where match.id = target.id
      and match.score_a is not distinct from next_score_a
      and match.score_b is not distinct from next_score_b
      and match.end_scores is not distinct from next_end_scores
      and match.status is not distinct from next_status
  ) then raise exception using errcode='40001', message='atomic score poststate failed'; end if;

  return pg_catalog.jsonb_build_object(
    'version',1,'ok',true,'code','applied','revision',revision,
    'updated_match_count',updated_count);
end;
$$;

revoke execute on function private.atomic_score_closed_keys_v1(jsonb,text[])
  from public, anon, authenticated, service_role;
revoke execute on function private.atomic_score_int_v1(jsonb)
  from public, anon, authenticated, service_role;
revoke execute on function private.atomic_score_uuid_v1(jsonb)
  from public, anon, authenticated, service_role;
revoke execute on function private.atomic_score_state_valid_v1(text,integer,integer,integer,integer,jsonb,public.match_status,boolean)
  from public, anon, authenticated, service_role;
revoke execute on function private.atomic_score_graph_v1(uuid)
  from public, anon, authenticated, service_role;
revoke execute on function private.atomic_score_resolve_v1(uuid,uuid,integer,integer,jsonb,public.match_status)
  from public, anon, authenticated, service_role;

revoke execute on function public.correct_match_score_v1(uuid,bigint,jsonb)
  from public, anon, service_role;
grant execute on function public.correct_match_score_v1(uuid,bigint,jsonb)
  to authenticated;
