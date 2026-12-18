begin;
select no_plan();

create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config('request.jwt.claims', pg_catalog.jsonb_build_object(
    'sub', p_user_id::text, 'role', 'authenticated')::text, true);
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;

create function pg_temp.band_tournament_id(
  p_team_count integer, p_grand_final text, p_tie_mode text
)
returns uuid language sql immutable as $$
  select pg_catalog.md5(
    'de-band:t:' || p_team_count || ':' || p_grand_final || ':' || p_tie_mode
  )::uuid;
$$;

create function pg_temp.band_division_id(p_tournament_id uuid)
returns uuid language sql immutable as $$
  select pg_catalog.md5('de-band:division:' || p_tournament_id::text)::uuid;
$$;

create function pg_temp.band_stage_id(
  p_team_count integer, p_grand_final text, p_tie_mode text
)
returns uuid language sql immutable as $$
  select pg_catalog.md5(
    'de-band:stage:' || p_team_count || ':' || p_grand_final || ':' || p_tie_mode
  )::uuid;
$$;

create function pg_temp.band_team_id(p_stage_id uuid, p_team_no integer)
returns uuid language sql immutable as $$
  select pg_catalog.md5(p_stage_id::text || ':team:' || p_team_no::text)::uuid;
$$;

create function pg_temp.band_match_id(p_stage_id uuid, p_match_key text)
returns uuid language sql immutable as $$
  select pg_catalog.md5(p_stage_id::text || ':' || p_match_key)::uuid;
$$;

create function pg_temp.expected_band_keys(
  p_team_count integer, p_grand_final text, p_tie_mode text
)
returns text[] language plpgsql immutable as $$
declare
  keys text[];
begin
  if p_team_count = 4 then
    keys := array[
      'de:wb:r1:m1', 'de:wb:r1:m2', 'de:wb:r2:m1',
      'de:lb:r1:m1', 'de:lb:r2:m1'
    ]::text[];
  elsif p_team_count = 5 then
    keys := array[
      'de:wb:r1:m1', 'de:wb:r1:m2', 'de:wb:r1:m3', 'de:wb:r1:m4',
      'de:wb:r2:m1', 'de:wb:r2:m2', 'de:wb:r3:m1',
      'de:lb:r1:m1', 'de:lb:r2:m1', 'de:lb:r2:m2',
      'de:lb:r3:m1', 'de:lb:r4:m1'
    ]::text[];
  elsif p_team_count in (6, 8) then
    keys := array[
      'de:wb:r1:m1', 'de:wb:r1:m2', 'de:wb:r1:m3', 'de:wb:r1:m4',
      'de:wb:r2:m1', 'de:wb:r2:m2', 'de:wb:r3:m1',
      'de:lb:r1:m1', 'de:lb:r1:m2', 'de:lb:r2:m1', 'de:lb:r2:m2',
      'de:lb:r3:m1', 'de:lb:r4:m1'
    ]::text[];
  elsif p_team_count = 16 then
    keys := array[
      'de:wb:r1:m1', 'de:wb:r1:m2', 'de:wb:r1:m3', 'de:wb:r1:m4',
      'de:wb:r1:m5', 'de:wb:r1:m6', 'de:wb:r1:m7', 'de:wb:r1:m8',
      'de:wb:r2:m1', 'de:wb:r2:m2', 'de:wb:r2:m3', 'de:wb:r2:m4',
      'de:wb:r3:m1', 'de:wb:r3:m2', 'de:wb:r4:m1',
      'de:lb:r1:m1', 'de:lb:r1:m2', 'de:lb:r1:m3', 'de:lb:r1:m4',
      'de:lb:r2:m1', 'de:lb:r2:m2', 'de:lb:r2:m3', 'de:lb:r2:m4',
      'de:lb:r3:m1', 'de:lb:r3:m2', 'de:lb:r4:m1', 'de:lb:r4:m2',
      'de:lb:r5:m1', 'de:lb:r6:m1'
    ]::text[];
  else
    return array[]::text[];
  end if;

  if p_grand_final in ('single', 'reset') then
    keys := pg_catalog.array_append(keys, 'de:gf:1');
  end if;
  if p_grand_final = 'reset' then
    keys := pg_catalog.array_append(keys, 'de:gf:2');
  end if;
  if p_tie_mode = 'playoff' then
    if p_team_count = 6 then
      keys := pg_catalog.array_append(keys, 'pl:de:p5-6');
    elsif p_team_count = 8 then
      keys := keys || array['pl:de:p5-6', 'pl:de:p7-8']::text[];
    elsif p_team_count = 16 then
      keys := keys || array['pl:de:p5-6', 'pl:de:p7-8']::text[];
    end if;
  end if;

  select pg_catalog.array_agg(item.key order by item.key)
  into keys
  from pg_catalog.unnest(keys) as item(key);
  return keys;
end;
$$;

create function pg_temp.expected_band_feeds(p_team_count integer, p_tie_mode text)
returns jsonb language sql immutable as $$
  select case
    when p_tie_mode = 'tie' or p_team_count = 4 then '{}'::jsonb
    when p_team_count = 5 then '{}'::jsonb
    when p_team_count = 6 then pg_catalog.jsonb_build_object(
      'pl:de:p5-6', pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object(
          'kind', 'band', 'sources', '["de:lb:r2:m1","de:lb:r2:m2"]'::jsonb,
          'seedRank', 1),
        'b', pg_catalog.jsonb_build_object(
          'kind', 'band', 'sources', '["de:lb:r2:m1","de:lb:r2:m2"]'::jsonb,
          'seedRank', 2)))
    when p_team_count = 8 then pg_catalog.jsonb_build_object(
      'pl:de:p5-6', pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object(
          'kind', 'band', 'sources', '["de:lb:r2:m1","de:lb:r2:m2"]'::jsonb,
          'seedRank', 1),
        'b', pg_catalog.jsonb_build_object(
          'kind', 'band', 'sources', '["de:lb:r2:m1","de:lb:r2:m2"]'::jsonb,
          'seedRank', 2)),
      'pl:de:p7-8', pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object(
          'kind', 'band', 'sources', '["de:lb:r1:m1","de:lb:r1:m2"]'::jsonb,
          'seedRank', 1),
        'b', pg_catalog.jsonb_build_object(
          'kind', 'band', 'sources', '["de:lb:r1:m1","de:lb:r1:m2"]'::jsonb,
          'seedRank', 2)))
    else pg_catalog.jsonb_build_object(
      'pl:de:p5-6', pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object(
          'kind', 'band', 'sources', '["de:lb:r4:m1","de:lb:r4:m2"]'::jsonb,
          'seedRank', 1),
        'b', pg_catalog.jsonb_build_object(
          'kind', 'band', 'sources', '["de:lb:r4:m1","de:lb:r4:m2"]'::jsonb,
          'seedRank', 2)),
      'pl:de:p7-8', pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object(
          'kind', 'band', 'sources', '["de:lb:r3:m1","de:lb:r3:m2"]'::jsonb,
          'seedRank', 1),
        'b', pg_catalog.jsonb_build_object(
          'kind', 'band', 'sources', '["de:lb:r3:m1","de:lb:r3:m2"]'::jsonb,
          'seedRank', 2)))
  end;
$$;

create function pg_temp.double_match_round(p_team_count integer, p_match_key text)
returns integer language plpgsql immutable as $$
declare
  bracket_round integer;
  bracket_size integer := 2;
  winner_rounds integer := 1;
begin
  while bracket_size < p_team_count loop
    bracket_size := bracket_size * 2;
    winner_rounds := winner_rounds + 1;
  end loop;
  if p_match_key like 'de:wb:r%' or p_match_key like 'de:lb:r%' then
    bracket_round := pg_catalog.split_part(
      pg_catalog.split_part(p_match_key, ':', 3), 'r', 2
    )::integer;
    if p_match_key like 'de:lb:r%' then return bracket_round + 1; end if;
    return bracket_round;
  elsif p_match_key = 'de:gf:1' then
    return 2 * winner_rounds;
  elsif p_match_key = 'de:gf:2' then
    return 2 * winner_rounds + 1;
  elsif p_match_key = 'pl:de:p5-6' then
    return case when p_team_count = 16 then 6 else 4 end;
  elsif p_match_key = 'pl:de:p7-8' then
    return case when p_team_count = 16 then 5 else 3 end;
  end if;
  return 1;
end;
$$;

create function pg_temp.expected_legacy_keys(p_team_count integer, p_scope integer)
returns text[] language plpgsql immutable as $$
declare
  keys text[];
begin
  if p_team_count = 2 then
    keys := array['de:wb:r1:m1']::text[];
  elsif p_team_count = 4 then
    keys := array[
      'de:wb:r1:m1', 'de:wb:r1:m2', 'de:wb:r2:m1',
      'de:lb:r1:m1', 'de:lb:r2:m1'
    ]::text[];
  else
    keys := array[
      'de:wb:r1:m1', 'de:wb:r1:m2', 'de:wb:r1:m3', 'de:wb:r1:m4',
      'de:wb:r2:m1', 'de:wb:r2:m2', 'de:wb:r3:m1',
      'de:lb:r1:m1', 'de:lb:r1:m2', 'de:lb:r2:m1', 'de:lb:r2:m2',
      'de:lb:r3:m1', 'de:lb:r4:m1'
    ]::text[];
  end if;
  if p_scope >= 4 then keys := pg_catalog.array_append(keys, 'pl:p3-4'); end if;
  if p_scope = 8 then
    keys := keys || array[
      'pl:p5-8:s1', 'pl:p5-8:s2', 'pl:p5-6', 'pl:p7-8'
    ]::text[];
  end if;
  select pg_catalog.array_agg(item.key order by item.key)
  into keys from pg_catalog.unnest(keys) as item(key);
  return keys;
end;
$$;

create function pg_temp.score_payload(
  p_match_id uuid, p_a integer, p_b integer, p_status text
)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'target', pg_catalog.jsonb_build_object(
      'expected', pg_catalog.jsonb_build_object(
        'id', match.id, 'tournament_id', match.tournament_id,
        'division_id', match.division_id, 'stage_id', match.stage_id,
        'match_key', match.match_key, 'team_a_id', match.team_a_id,
        'team_b_id', match.team_b_id, 'score_a', match.score_a,
        'score_b', match.score_b, 'end_scores', match.end_scores,
        'status', match.status),
      'next', pg_catalog.jsonb_build_object(
        'score_a', p_a, 'score_b', p_b, 'end_scores', null,
        'status', p_status)))
  from public.matches as match where match.id = p_match_id;
$$;
revoke execute on function pg_temp.score_payload(uuid,integer,integer,text) from public;
grant execute on function pg_temp.score_payload(uuid,integer,integer,text) to authenticated;

create function pg_temp.safe_function_shape(
  p_signature text,
  p_volatility "char",
  p_security_definer boolean,
  p_authenticated_execute boolean
)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1
    from pg_catalog.pg_proc as procedure
    where procedure.oid = p_signature::pg_catalog.regprocedure
      and procedure.provolatile = p_volatility
      and procedure.prosecdef = p_security_definer
      and procedure.proowner = (
        select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user
      )
      and pg_catalog.array_length(procedure.proconfig, 1) = 1
      and (
        select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
        from pg_catalog.pg_options_to_table(
          coalesce(procedure.proconfig, array[]::text[]))
        where option_name = 'search_path'
      )
      and (
        select pg_catalog.count(*) = case when p_authenticated_execute then 2 else 1 end
          and pg_catalog.bool_and(
            privilege.grantee in (
              procedure.proowner,
              case when p_authenticated_execute then (
                select role.oid from pg_catalog.pg_roles as role
                where role.rolname = 'authenticated'
              ) else procedure.proowner end
            )
            and privilege.privilege_type = 'EXECUTE'
            and privilege.grantor = procedure.proowner
            and not privilege.is_grantable
          )
        from pg_catalog.aclexplode(
          coalesce(procedure.proacl,
            pg_catalog.acldefault('f', procedure.proowner))) as privilege
      )
  );
$$;

create function pg_temp.assert_score_progress(
  p_tournament_id uuid, p_stage_id uuid, p_owner_id uuid,
  p_key_pattern text, p_label text
)
returns void language plpgsql as $$
declare
  target_id uuid;
  revision bigint;
  after_revision bigint;
  outcome jsonb;
begin
  select match.id into target_id
  from public.matches as match
  where match.stage_id = p_stage_id
    and match.match_key like p_key_pattern
    and match.team_a_id is not null and match.team_b_id is not null
    and match.status = 'pending'
  order by match.match_key
  limit 1;
  if target_id is null then
    perform is(null::text, 'found', p_label || ' has a playable first-round target');
    return;
  end if;

  perform pg_temp.begin_request(p_owner_id);
  select tournament.schedule_revision into revision
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  outcome := public.correct_match_score_v1(
    p_tournament_id, revision, pg_temp.score_payload(target_id, 13, 7, 'done'));
  perform is(outcome ->> 'code', 'applied', p_label || ' accepts a new score');
  select tournament.schedule_revision into after_revision
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  perform is(after_revision, revision + 1, p_label || ' bumps revision for the score');

  perform pg_temp.begin_request(p_owner_id);
  select tournament.schedule_revision into revision
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  outcome := public.correct_match_score_v1(
    p_tournament_id, revision, pg_temp.score_payload(target_id, 12, 7, 'done'));
  perform is(outcome ->> 'code', 'applied', p_label || ' accepts a score correction');
  select tournament.schedule_revision into after_revision
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  perform is(after_revision, revision + 1, p_label || ' bumps revision for correction');
end;
$$;
revoke execute on function pg_temp.assert_score_progress(uuid,uuid,uuid,text,text) from public;
grant execute on function pg_temp.assert_score_progress(uuid,uuid,uuid,text,text) to authenticated;

create function pg_temp.score_all_playable(
  p_tournament_id uuid, p_stage_id uuid, p_owner_id uuid, p_label text
)
returns void language plpgsql as $$
declare
  target_id uuid;
  revision bigint;
  outcome jsonb;
  scored integer := 0;
  score_a integer;
  score_b integer;
begin
  loop
    select match.id into target_id
    from public.matches as match
    where match.stage_id = p_stage_id
      and match.status = 'pending'
      and match.team_a_id is not null and match.team_b_id is not null
    order by match.round_no, match.match_key
    limit 1;
    exit when target_id is null;

    perform pg_temp.begin_request(p_owner_id);
    select case when match.match_key = 'de:gf:1'
          and stage.config ->> 'grandFinal' = 'reset' then 7 else 13 end,
      case when match.match_key = 'de:gf:1'
          and stage.config ->> 'grandFinal' = 'reset' then 13 else 7 end
    into score_a, score_b
    from public.matches as match
    join public.stages as stage on stage.id = match.stage_id
    where match.id = target_id;
    select tournament.schedule_revision into revision
    from public.tournaments as tournament where tournament.id = p_tournament_id;
    outcome := public.correct_match_score_v1(
      p_tournament_id, revision,
      pg_temp.score_payload(target_id, score_a, score_b, 'done'));
    perform is(outcome ->> 'code', 'applied',
      p_label || ' propagates the next playable match');
    if outcome ->> 'code' <> 'applied' then return; end if;
    scored := scored + 1;
  end loop;
  -- A legacy two-team bracket has a single match that the first-round helper
  -- already scored; then nothing remains pending and every match is done.
  perform ok(
    scored > 0 or not exists (
      select 1 from public.matches as match
      where match.stage_id = p_stage_id and match.status <> 'done'
        and match.team_a_id is not null and match.team_b_id is not null),
    p_label || ' scores its playable graph');
end;
$$;
revoke execute on function pg_temp.score_all_playable(uuid,uuid,uuid,text) from public;
grant execute on function pg_temp.score_all_playable(uuid,uuid,uuid,text) to authenticated;

create function pg_temp.score_through_lb_round2(
  p_tournament_id uuid, p_stage_id uuid, p_owner_id uuid, p_label text
)
returns void language plpgsql as $$
declare
  target_id uuid;
  revision bigint;
  outcome jsonb;
  scored integer := 0;
begin
  loop
    select match.id into target_id
    from public.matches as match
    where match.stage_id = p_stage_id
      and match.status = 'pending'
      and match.team_a_id is not null and match.team_b_id is not null
      and (match.match_key like 'de:wb:%'
        or match.match_key like 'de:lb:r1:%'
        or match.match_key like 'de:lb:r2:%')
    order by match.round_no, match.match_key
    limit 1;
    exit when target_id is null;

    perform pg_temp.begin_request(p_owner_id);
    select tournament.schedule_revision into revision
    from public.tournaments as tournament where tournament.id = p_tournament_id;
    outcome := public.correct_match_score_v1(
      p_tournament_id, revision, pg_temp.score_payload(target_id, 13, 7, 'done'));
    perform is(outcome ->> 'code', 'applied',
      p_label || ' resolves the lower-bracket round-two sources');
    if outcome ->> 'code' <> 'applied' then return; end if;
    scored := scored + 1;
  end loop;
  perform ok(scored > 0, p_label || ' reaches the band source round');
end;
$$;
revoke execute on function pg_temp.score_through_lb_round2(uuid,uuid,uuid,text) from public;
grant execute on function pg_temp.score_through_lb_round2(uuid,uuid,uuid,text) to authenticated;

create function pg_temp.correct_score_key(
  p_tournament_id uuid, p_stage_id uuid, p_owner_id uuid,
  p_match_key text, p_score_a integer, p_score_b integer
)
returns jsonb language plpgsql as $$
declare
  target_id uuid;
  revision bigint;
  outcome jsonb;
begin
  select match.id into target_id
  from public.matches as match
  where match.stage_id = p_stage_id and match.match_key = p_match_key;
  perform pg_temp.begin_request(p_owner_id);
  select tournament.schedule_revision into revision
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  outcome := public.correct_match_score_v1(
    p_tournament_id, revision,
    pg_temp.score_payload(target_id, p_score_a, p_score_b, 'done'));
  return outcome;
end;
$$;
revoke execute on function pg_temp.correct_score_key(uuid,uuid,uuid,text,integer,integer) from public;
grant execute on function pg_temp.correct_score_key(uuid,uuid,uuid,text,integer,integer) to authenticated;

create function pg_temp.assert_band_fill(
  p_stage_id uuid, p_match_key text, p_source_keys text[], p_label text
)
returns void language plpgsql as $$
declare
  expected_team_ids uuid[];
  actual_team_ids uuid[];
begin
  select pg_catalog.array_agg(team.id order by entry.seed_in_stage asc nulls last,
    team.team_no asc, team.id asc)
  into expected_team_ids
  from public.matches as source_match
  join public.teams as team
    on team.id = case when source_match.score_a > source_match.score_b
      then source_match.team_b_id else source_match.team_a_id end
  left join public.stage_entries as entry
    on entry.stage_id = p_stage_id and entry.team_id = team.id
  where source_match.stage_id = p_stage_id
    and source_match.match_key = any(p_source_keys)
    and source_match.status = 'done';
  select array[match.team_a_id, match.team_b_id]
  into actual_team_ids
  from public.matches as match
  where match.stage_id = p_stage_id and match.match_key = p_match_key;
  perform is(actual_team_ids, expected_team_ids,
    p_label || ' assigns A/B in stage-seed order');
end;
$$;
revoke execute on function pg_temp.assert_band_fill(uuid,text,text[],text) from public;
grant execute on function pg_temp.assert_band_fill(uuid,text,text[],text) to authenticated;

create function pg_temp.assert_blocked_band_reorder(
  p_tournament_id uuid, p_stage_id uuid, p_owner_id uuid
)
returns void language plpgsql as $$
declare
  revision bigint;
  after_revision bigint;
  outcome jsonb;
begin
  select tournament.schedule_revision into revision
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  outcome := pg_temp.correct_score_key(
    p_tournament_id, p_stage_id, p_owner_id, 'de:lb:r2:m1', 7, 13);
  perform is(outcome ->> 'code', 'blocked_dependency',
    'scored band placement blocks a source correction');
  perform ok(exists (
    select 1 from pg_catalog.jsonb_array_elements(outcome -> 'blocked') as item(value)
    where value ->> 'match_key' = 'pl:de:p5-6'
  ), 'blocked response names the scored band match');
  select tournament.schedule_revision into after_revision
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  perform is(after_revision, revision,
    'blocked band correction leaves schedule revision unchanged');
end;
$$;
revoke execute on function pg_temp.assert_blocked_band_reorder(uuid,uuid,uuid) from public;
grant execute on function pg_temp.assert_blocked_band_reorder(uuid,uuid,uuid) to authenticated;

create function pg_temp.assert_unscored_band_reorder(
  p_tournament_id uuid, p_stage_id uuid, p_owner_id uuid
)
returns void language plpgsql as $$
declare
  revision bigint;
  after_revision bigint;
  prior_team_ids uuid[];
  corrected_team_ids uuid[];
  outcome jsonb;
begin
  select array[match.team_a_id, match.team_b_id]
  into prior_team_ids
  from public.matches as match
  where match.stage_id = p_stage_id and match.match_key = 'pl:de:p5-6';
  select tournament.schedule_revision into revision
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  outcome := pg_temp.correct_score_key(
    p_tournament_id, p_stage_id, p_owner_id, 'de:lb:r2:m1', 7, 13);
  perform is(outcome ->> 'code', 'applied',
    'unscored band placement is refilled after source correction');
  select tournament.schedule_revision into after_revision
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  perform is(after_revision, revision + 1,
    'unscored band correction advances revision once');
  select array[match.team_a_id, match.team_b_id]
  into corrected_team_ids
  from public.matches as match
  where match.stage_id = p_stage_id and match.match_key = 'pl:de:p5-6';
  perform isnt(corrected_team_ids, prior_team_ids,
    'source correction changes the p5-6 band membership or order');
  perform pg_temp.assert_band_fill(
    p_stage_id, 'pl:de:p5-6', array['de:lb:r2:m1', 'de:lb:r2:m2'],
    'corrected p5-6 band');
end;
$$;
revoke execute on function pg_temp.assert_unscored_band_reorder(uuid,uuid,uuid) from public;
grant execute on function pg_temp.assert_unscored_band_reorder(uuid,uuid,uuid) to authenticated;

create function pg_temp.assert_band_graph(
  p_team_count integer, p_grand_final text, p_tie_mode text,
  p_stage_id uuid, p_label text
)
returns void language plpgsql as $$
declare
  graph jsonb;
  actual_keys text[];
  actual_band_feeds jsonb;
begin
  graph := private.atomic_score_graph_v1(p_stage_id);
  perform is(graph -> 'ok', 'true'::jsonb, p_label || ' graph is accepted');
  select pg_catalog.array_agg(match.match_key order by match.match_key)
  into actual_keys from public.matches as match where match.stage_id = p_stage_id;
  perform is(actual_keys,
    pg_temp.expected_band_keys(p_team_count, p_grand_final, p_tie_mode),
    p_label || ' has the exact expected key set');
  select coalesce(pg_catalog.jsonb_object_agg(item.key, item.value), '{}'::jsonb)
  into actual_band_feeds
  from pg_catalog.jsonb_each(coalesce(graph -> 'feeds', '{}'::jsonb)) as item(key, value)
  where item.key like 'pl:de:%';
  perform is(actual_band_feeds,
    pg_temp.expected_band_feeds(p_team_count, p_tie_mode),
    p_label || ' uses the exact band sources and seed ranks');
end;
$$;

create function pg_temp.assert_legacy_graph(
  p_team_count integer, p_scope integer, p_stage_id uuid, p_label text
)
returns void language plpgsql as $$
declare
  graph jsonb;
  actual_keys text[];
begin
  graph := private.atomic_score_graph_v1(p_stage_id);
  perform is(graph -> 'ok', 'true'::jsonb, p_label || ' graph is accepted');
  select pg_catalog.array_agg(match.match_key order by match.match_key)
  into actual_keys from public.matches as match where match.stage_id = p_stage_id;
  perform is(actual_keys, pg_temp.expected_legacy_keys(p_team_count, p_scope),
    p_label || ' retains the legacy key set');
  perform ok(not exists (
    select 1 from public.matches as match
    where match.stage_id = p_stage_id and match.match_key like 'pl:de:%'
  ), p_label || ' does not create band keys');
end;
$$;

create function pg_temp.assert_single_tie_graph(p_stage_id uuid)
returns void language plpgsql as $$
declare
  graph jsonb;
  actual_keys text[];
begin
  graph := private.atomic_score_graph_v1(p_stage_id);
  perform is(graph -> 'ok', 'true'::jsonb, 'single-elimination tie graph is accepted');
  select pg_catalog.array_agg(match.match_key order by match.match_key)
  into actual_keys from public.matches as match where match.stage_id = p_stage_id;
  perform is(actual_keys, pg_temp.expected_single_tie_keys(),
    'single-elimination tie keeps only the elimination keys');
  perform ok(not exists (
    select 1 from public.matches as match
    where match.stage_id = p_stage_id and match.match_key like 'pl:%'
  ), 'single-elimination tie has no placement matches');
end;
$$;

create temporary table de_band_cases (
  team_count integer not null,
  placement_scope integer not null,
  grand_final text not null,
  tie_mode text not null,
  tournament_id uuid not null,
  division_id uuid not null,
  stage_id uuid not null,
  primary key (team_count, grand_final, tie_mode)
);
insert into de_band_cases
select
  case_values.team_count,
  case_values.placement_scope,
  case_values.grand_final,
  case_values.tie_mode,
  pg_temp.band_tournament_id(
    case_values.team_count, case_values.grand_final, case_values.tie_mode),
  pg_temp.band_division_id(pg_temp.band_tournament_id(
    case_values.team_count, case_values.grand_final, case_values.tie_mode)),
  pg_temp.band_stage_id(
    case_values.team_count, case_values.grand_final, case_values.tie_mode)
from (values (4,4), (5,5), (6,6), (8,8), (16,8))
  as team_counts(team_count, placement_scope)
cross join (values ('none'), ('single'), ('reset')) as finals(grand_final)
cross join (values ('playoff'), ('tie')) as tie_modes(tie_mode)
cross join lateral (select team_counts.team_count, team_counts.placement_scope,
  finals.grand_final, tie_modes.tie_mode)
  as case_values(team_count, placement_scope, grand_final, tie_mode);
grant select on de_band_cases to authenticated;

create temporary table de_band_legacy_cases (
  team_count integer not null,
  placement_scope integer not null,
  tournament_id uuid not null,
  division_id uuid not null,
  stage_id uuid not null,
  primary key (team_count, placement_scope)
);
insert into de_band_legacy_cases
select
  cases.team_count,
  cases.placement_scope,
  pg_catalog.md5('de-band:legacy:t:' || cases.team_count || ':' || cases.placement_scope)::uuid,
  pg_catalog.md5('de-band:legacy:d:' || cases.team_count || ':' || cases.placement_scope)::uuid,
  pg_catalog.md5('de-band:legacy:s:' || cases.team_count || ':' || cases.placement_scope)::uuid
from (values
  (2,2), (4,2), (4,4), (8,2), (8,4), (8,8)
) as cases(team_count, placement_scope);
grant select on de_band_legacy_cases to authenticated;

create function pg_temp.single_tie_tournament_id()
returns uuid language sql immutable as $$
  select pg_catalog.md5('de-band:single-tie:tournament')::uuid;
$$;
create function pg_temp.single_tie_stage_id()
returns uuid language sql immutable as $$
  select pg_catalog.md5('de-band:single-tie:stage')::uuid;
$$;
create function pg_temp.plan_tournament_id()
returns uuid language sql immutable as $$
  select pg_catalog.md5('de-band:plan:tournament')::uuid;
$$;
create function pg_temp.plan_division_id()
returns uuid language sql immutable as $$
  select pg_catalog.md5('de-band:plan:division')::uuid;
$$;
create function pg_temp.lock_tournament_id()
returns uuid language sql immutable as $$
  select pg_catalog.md5('de-band:lock:tournament')::uuid;
$$;
create function pg_temp.lock_division_id()
returns uuid language sql immutable as $$
  select pg_catalog.md5('de-band:lock:division')::uuid;
$$;
create function pg_temp.lock_legacy_stage_id()
returns uuid language sql immutable as $$
  select pg_catalog.md5('de-band:lock:legacy-stage')::uuid;
$$;
create function pg_temp.lock_band_stage_id()
returns uuid language sql immutable as $$
  select pg_catalog.md5('de-band:lock:band-stage')::uuid;
$$;

create function pg_temp.expected_single_tie_keys()
returns text[] language sql immutable as $$
  select array[
    'se:r1:m1', 'se:r1:m2', 'se:r1:m3', 'se:r1:m4',
    'se:r2:m1', 'se:r2:m2', 'se:r3:m1'
  ]::text[];
$$;

create function pg_temp.single_match_round(p_match_key text)
returns integer language sql immutable as $$
  select pg_catalog.split_part(pg_catalog.split_part(p_match_key, ':', 2), 'r', 2)::integer;
$$;

create function pg_temp.stage_plan_payload(p_first jsonb, p_second jsonb default null)
returns jsonb language sql immutable as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'stages', case when p_second is null then
      pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'existing_stage_id', null, 'name', 'First',
        'format', p_first ->> 'format', 'config', p_first))
    else pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'existing_stage_id', null, 'name', 'First',
        'format', p_first ->> 'format', 'config', p_first),
      pg_catalog.jsonb_build_object(
        'existing_stage_id', null, 'name', 'Final',
        'format', p_second ->> 'format', 'config', p_second))
    end
  );
$$;

create function pg_temp.assert_bad_plan(p_config jsonb, p_label text)
returns void language plpgsql as $$
declare
  revision bigint;
  outcome jsonb;
begin
  perform pg_temp.begin_request('00000000-0000-4000-8000-00000000b902');
  select tournament.schedule_revision into revision
  from public.tournaments as tournament
  where tournament.id = pg_temp.plan_tournament_id();
  outcome := public.replace_division_stage_plan_v1(
    pg_temp.plan_tournament_id(), pg_temp.plan_division_id(), revision,
    pg_temp.stage_plan_payload(p_config));
  perform is(outcome ->> 'code', 'invalid_payload', p_label);
  perform is((select tournament.schedule_revision
    from public.tournaments as tournament
    where tournament.id = pg_temp.plan_tournament_id()),
    revision, p_label || ' does not advance revision');
end;
$$;
revoke execute on function pg_temp.assert_bad_plan(jsonb,text) from public;
grant execute on function pg_temp.assert_bad_plan(jsonb,text) to authenticated;

create function pg_temp.double_config(
  p_scope integer, p_advance integer, p_grand_final text,
  p_placement_rule text default null, p_tie_mode text default null
)
returns jsonb language sql immutable as $$
  select pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
    'format', 'double_elim',
    'grandFinal', p_grand_final,
    'placementScope', p_scope,
    'advanceCount', p_advance,
    'placementRule', p_placement_rule,
    'tieMode', p_tie_mode,
    'pointsToWin', 13,
    'time', pg_catalog.jsonb_build_object(
      'mode', 'open', 'minutes', 45, 'bufferMinutes', 5)
  )) || pg_catalog.jsonb_build_object('advanceCount', p_advance);
$$;

create function pg_temp.single_config(
  p_scope integer, p_advance integer default null, p_tie_mode text default null
)
returns jsonb language sql immutable as $$
  select pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
    'format', 'single_elim',
    'placementScope', p_scope,
    'advanceCount', p_advance,
    'tieMode', p_tie_mode,
    'pointsToWin', 13,
    'time', pg_catalog.jsonb_build_object(
      'mode', 'open', 'minutes', 45, 'bufferMinutes', 5)
  )) || pg_catalog.jsonb_build_object('advanceCount', p_advance);
$$;

create function pg_temp.round_robin_config(p_advance integer default null)
returns jsonb language sql immutable as $$
  select pg_catalog.jsonb_build_object(
    'format', 'round_robin', 'groupCount', 1,
    'advanceCount', p_advance, 'pointsToWin', 13,
    'time', pg_catalog.jsonb_build_object(
      'mode', 'open', 'minutes', 45, 'bufferMinutes', 5)
  );
$$;

select ok(pg_temp.safe_function_shape(
  'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', 'v', true, true),
  'stage-plan replacement retains owner, ACL, SECURITY DEFINER, volatility and empty search_path');
select ok(pg_temp.safe_function_shape(
  'private.stage_structure_change_config_valid_v1(text,jsonb,boolean)', 'i', false, false),
  'stage config validator retains owner-only ACL, invoker mode and empty search_path');
select ok(pg_temp.safe_function_shape(
  'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'v', true, true),
  'structure RPC retains owner, ACL, SECURITY DEFINER, volatility and empty search_path');
select ok(pg_temp.safe_function_shape(
  'private.guard_stage_graph_config_v1()', 'v', true, false),
  'graph guard retains owner-only ACL, SECURITY DEFINER and empty search_path');
select ok(pg_temp.safe_function_shape(
  'private.atomic_score_graph_v1(uuid)', 's', true, false),
  'score graph retains owner-only ACL, STABLE SECURITY DEFINER and empty search_path');
select ok(pg_temp.safe_function_shape(
  'private.atomic_score_resolve_v1(uuid,uuid,integer,integer,jsonb,public.match_status)',
  'v', true, false),
  'resolver retains owner-only ACL, VOLATILE SECURITY DEFINER and empty search_path');
select ok(pg_temp.safe_function_shape(
  'public.correct_match_score_v1(uuid,bigint,jsonb)', 'v', true, true),
  'score RPC keeps its authenticated ACL and security attributes');
select ok(pg_temp.safe_function_shape(
  'private.stage_placement_tie_boundary_valid_v1(text,jsonb,bigint)', 'i', false, false),
  'boundary helper is immutable, invoker-only, owner-only and path-pinned');
select ok(pg_temp.safe_function_shape(
  'private.atomic_score_band_feed_team_v1(uuid,jsonb,jsonb)', 's', false, false),
  'band feed helper is stable, invoker-only, owner-only and path-pinned');

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000b901', 'de-band-score@example.test'),
  ('00000000-0000-4000-8000-00000000b902', 'de-band-config@example.test');

-- Replica mode is limited to fixture bootstrap so the test can model already
-- published tournaments and insert consistent schedule rows without firing
-- publication guards. Restore origin before calling any production RPC.
set local session_replication_role = replica;
insert into public.tournaments (
  id, owner_id, name, public_slug, published_at, is_public
)
select distinct
  cases.tournament_id,
  '00000000-0000-4000-8000-00000000b901'::uuid,
  'DE band ' || cases.tournament_id::text,
  'de-band-' || cases.tournament_id::text,
  pg_catalog.now(), true
from de_band_cases as cases
union
select distinct
  cases.tournament_id,
  '00000000-0000-4000-8000-00000000b901'::uuid,
  'DE legacy ' || cases.tournament_id::text,
  'de-band-legacy-' || cases.tournament_id::text,
  pg_catalog.now(), true
from de_band_legacy_cases as cases
union
select
  pg_temp.single_tie_tournament_id(),
  '00000000-0000-4000-8000-00000000b901'::uuid,
  'Single tie', 'de-band-single-tie', pg_catalog.now(), true
union
select
  pg_temp.plan_tournament_id(),
  '00000000-0000-4000-8000-00000000b902'::uuid,
  'DE band plan validation', 'de-band-plan-validation', null::timestamptz, false
union
select pg_temp.lock_tournament_id(),
  '00000000-0000-4000-8000-00000000b901'::uuid,
  'DE band graph lock', 'de-band-graph-lock', null::timestamptz, false;

insert into public.divisions (id, tournament_id, name, division_order)
select distinct cases.division_id, cases.tournament_id, 'Open', 1
from de_band_cases as cases
union
select distinct cases.division_id, cases.tournament_id, 'Open', 1
from de_band_legacy_cases as cases
union
select pg_catalog.md5('de-band:single-tie:division')::uuid,
  pg_temp.single_tie_tournament_id(), 'Open', 1
union
select pg_temp.plan_division_id(), pg_temp.plan_tournament_id(), 'Open', 1
union
select pg_temp.lock_division_id(), pg_temp.lock_tournament_id(), 'Open', 1;

insert into public.teams (id, tournament_id, division_id, name, team_no)
select
  pg_temp.band_team_id(cases.stage_id, team.team_no),
  cases.tournament_id, cases.division_id,
  'Band team ' || team.team_no::text, team.team_no
from de_band_cases as cases
cross join lateral pg_catalog.generate_series(1, cases.team_count) as team(team_no)
union all
select
  pg_temp.band_team_id(cases.stage_id, team.team_no),
  cases.tournament_id, cases.division_id,
  'Legacy team ' || team.team_no::text, team.team_no
from de_band_legacy_cases as cases
cross join lateral pg_catalog.generate_series(1, cases.team_count) as team(team_no)
union all
select
  pg_temp.band_team_id(pg_temp.single_tie_stage_id(), team.team_no),
  pg_temp.single_tie_tournament_id(),
  pg_catalog.md5('de-band:single-tie:division')::uuid,
  'Single tie team ' || team.team_no::text, team.team_no
from pg_catalog.generate_series(1, 8) as team(team_no)
union all
select
  pg_catalog.md5('de-band:plan:team:' || team.team_no::text)::uuid,
  pg_temp.plan_tournament_id(), pg_temp.plan_division_id(),
  'Plan team ' || team.team_no::text, team.team_no
from pg_catalog.generate_series(1, 6) as team(team_no);

insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
)
select
  cases.stage_id, cases.tournament_id, cases.division_id, 1,
  'Band double elimination', 'double_elim',
  pg_catalog.jsonb_build_object(
    'format', 'double_elim', 'grandFinal', cases.grand_final,
    'placementScope', cases.placement_scope, 'placementRule', 'band',
    'tieMode', cases.tie_mode, 'advanceCount', null, 'pointsToWin', 13,
    'time', pg_catalog.jsonb_build_object(
      'mode', 'open', 'minutes', 45, 'bufferMinutes', 5))
from de_band_cases as cases;

insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
)
select
  cases.stage_id, cases.tournament_id, cases.division_id, 1,
  'Legacy double elimination', 'double_elim',
  pg_catalog.jsonb_build_object(
    'format', 'double_elim', 'grandFinal', 'none',
    'placementScope', cases.placement_scope, 'advanceCount', null,
    'pointsToWin', 13, 'time', pg_catalog.jsonb_build_object(
      'mode', 'open', 'minutes', 45, 'bufferMinutes', 5))
from de_band_legacy_cases as cases;

insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
)
values (
  pg_temp.single_tie_stage_id(), pg_temp.single_tie_tournament_id(),
  pg_catalog.md5('de-band:single-tie:division')::uuid, 1,
  'Single-elimination tie', 'single_elim',
  pg_catalog.jsonb_build_object(
    'format', 'single_elim', 'placementScope', 8, 'tieMode', 'tie',
    'advanceCount', null, 'pointsToWin', 13,
    'time', pg_catalog.jsonb_build_object(
      'mode', 'open', 'minutes', 45, 'bufferMinutes', 5))
);

insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
)
values
  (
    pg_temp.lock_legacy_stage_id(), pg_temp.lock_tournament_id(),
    pg_temp.lock_division_id(), 1, 'Legacy locked graph', 'double_elim',
    pg_catalog.jsonb_build_object(
      'format', 'double_elim', 'grandFinal', 'none', 'placementScope', 8,
      'advanceCount', null, 'pointsToWin', 13,
      'time', pg_catalog.jsonb_build_object(
        'mode', 'open', 'minutes', 45, 'bufferMinutes', 5))
  ),
  (
    pg_temp.lock_band_stage_id(), pg_temp.lock_tournament_id(),
    pg_temp.lock_division_id(), 2, 'Band locked graph', 'double_elim',
    pg_catalog.jsonb_build_object(
      'format', 'double_elim', 'grandFinal', 'none', 'placementScope', 8,
      'placementRule', 'band', 'tieMode', 'playoff', 'advanceCount', null,
      'pointsToWin', 13,
      'time', pg_catalog.jsonb_build_object(
        'mode', 'open', 'minutes', 45, 'bufferMinutes', 5))
  );

insert into public.stage_entries (
  tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
)
select cases.tournament_id, cases.division_id, cases.stage_id,
  pg_temp.band_team_id(cases.stage_id, team.team_no), null::integer, team.team_no
from de_band_cases as cases
cross join lateral pg_catalog.generate_series(1, cases.team_count) as team(team_no)
union all
select cases.tournament_id, cases.division_id, cases.stage_id,
  pg_temp.band_team_id(cases.stage_id, team.team_no), null::integer, team.team_no
from de_band_legacy_cases as cases
cross join lateral pg_catalog.generate_series(1, cases.team_count) as team(team_no)
union all
select pg_temp.single_tie_tournament_id(),
  pg_catalog.md5('de-band:single-tie:division')::uuid,
  pg_temp.single_tie_stage_id(),
  pg_temp.band_team_id(pg_temp.single_tie_stage_id(), team.team_no), null::integer, team.team_no
from pg_catalog.generate_series(1, 8) as team(team_no);

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, status
)
select
  pg_temp.band_match_id(cases.stage_id, wanted.match_key),
  cases.tournament_id, cases.division_id, cases.stage_id,
  wanted.match_key,
  pg_temp.double_match_round(cases.team_count, wanted.match_key),
  case wanted.match_key
    when 'de:wb:r1:m1' then pg_temp.band_team_id(cases.stage_id, 1)
    when 'de:wb:r1:m2' then pg_temp.band_team_id(cases.stage_id,
      case when cases.team_count = 4 then 2
        when cases.team_count = 16 then 8 else 4 end)
    when 'de:wb:r1:m3' then pg_temp.band_team_id(cases.stage_id,
      case when cases.team_count = 16 then 4 else 2 end)
    when 'de:wb:r1:m4' then pg_temp.band_team_id(cases.stage_id,
      case when cases.team_count = 16 then 5 else 3 end)
    when 'de:wb:r1:m5' then pg_temp.band_team_id(cases.stage_id, 2)
    when 'de:wb:r1:m6' then pg_temp.band_team_id(cases.stage_id, 7)
    when 'de:wb:r1:m7' then pg_temp.band_team_id(cases.stage_id, 3)
    when 'de:wb:r1:m8' then pg_temp.band_team_id(cases.stage_id, 6)
    else null
  end,
  case wanted.match_key
    when 'de:wb:r1:m1' then case
      when cases.team_count = 4 then pg_temp.band_team_id(cases.stage_id, 4)
      when cases.team_count = 8 then pg_temp.band_team_id(cases.stage_id, 8)
      when cases.team_count = 16 then pg_temp.band_team_id(cases.stage_id, 16)
      else null end
    when 'de:wb:r1:m2' then pg_temp.band_team_id(cases.stage_id,
      case when cases.team_count = 4 then 3
        when cases.team_count = 16 then 9 else 5 end)
    when 'de:wb:r1:m3' then case
      when cases.team_count = 8 then pg_temp.band_team_id(cases.stage_id, 7)
      when cases.team_count = 16 then pg_temp.band_team_id(cases.stage_id, 13)
      else null end
    when 'de:wb:r1:m4' then case
      when cases.team_count = 4 then pg_temp.band_team_id(cases.stage_id, 3)
      when cases.team_count in (6, 8) then pg_temp.band_team_id(cases.stage_id, 6)
      when cases.team_count = 16 then pg_temp.band_team_id(cases.stage_id, 12)
      else null end
    when 'de:wb:r1:m5' then pg_temp.band_team_id(cases.stage_id, 15)
    when 'de:wb:r1:m6' then pg_temp.band_team_id(cases.stage_id, 10)
    when 'de:wb:r1:m7' then pg_temp.band_team_id(cases.stage_id, 14)
    when 'de:wb:r1:m8' then pg_temp.band_team_id(cases.stage_id, 11)
    else null
  end,
  'pending'
from de_band_cases as cases
cross join lateral pg_catalog.unnest(pg_temp.expected_band_keys(
  cases.team_count, cases.grand_final, cases.tie_mode)) as wanted(match_key);

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, status
)
select
  pg_temp.band_match_id(cases.stage_id, wanted.match_key),
  cases.tournament_id, cases.division_id, cases.stage_id,
  wanted.match_key,
  pg_temp.double_match_round(cases.team_count, wanted.match_key),
  case wanted.match_key
    when 'de:wb:r1:m1' then pg_temp.band_team_id(cases.stage_id, 1)
    when 'de:wb:r1:m2' then pg_temp.band_team_id(cases.stage_id,
      case when cases.team_count = 4 then 2 else 4 end)
    when 'de:wb:r1:m3' then pg_temp.band_team_id(cases.stage_id, 2)
    when 'de:wb:r1:m4' then pg_temp.band_team_id(cases.stage_id, 3)
    else null
  end,
  case wanted.match_key
    when 'de:wb:r1:m1' then case
      when cases.team_count = 2 then pg_temp.band_team_id(cases.stage_id, 2)
      when cases.team_count = 4 then pg_temp.band_team_id(cases.stage_id, 4)
      when cases.team_count = 8 then pg_temp.band_team_id(cases.stage_id, 8)
      else null end
    when 'de:wb:r1:m2' then pg_temp.band_team_id(cases.stage_id,
      case when cases.team_count = 4 then 3 else 5 end)
    when 'de:wb:r1:m3' then case when cases.team_count = 8
      then pg_temp.band_team_id(cases.stage_id, 7) else null end
    when 'de:wb:r1:m4' then pg_temp.band_team_id(cases.stage_id, 6)
    else null
  end,
  'pending'
from de_band_legacy_cases as cases
cross join lateral pg_catalog.unnest(pg_temp.expected_legacy_keys(
  cases.team_count, cases.placement_scope)) as wanted(match_key);

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, status
)
select
  pg_temp.band_match_id(pg_temp.single_tie_stage_id(), wanted.match_key),
  pg_temp.single_tie_tournament_id(),
  pg_catalog.md5('de-band:single-tie:division')::uuid,
  pg_temp.single_tie_stage_id(), wanted.match_key,
  pg_temp.single_match_round(wanted.match_key),
  case wanted.match_key
    when 'se:r1:m1' then pg_temp.band_team_id(pg_temp.single_tie_stage_id(), 1)
    when 'se:r1:m2' then pg_temp.band_team_id(pg_temp.single_tie_stage_id(), 4)
    when 'se:r1:m3' then pg_temp.band_team_id(pg_temp.single_tie_stage_id(), 2)
    when 'se:r1:m4' then pg_temp.band_team_id(pg_temp.single_tie_stage_id(), 3)
    else null
  end,
  case wanted.match_key
    when 'se:r1:m1' then pg_temp.band_team_id(pg_temp.single_tie_stage_id(), 8)
    when 'se:r1:m2' then pg_temp.band_team_id(pg_temp.single_tie_stage_id(), 5)
    when 'se:r1:m3' then pg_temp.band_team_id(pg_temp.single_tie_stage_id(), 7)
    when 'se:r1:m4' then pg_temp.band_team_id(pg_temp.single_tie_stage_id(), 6)
    else null
  end,
  'pending'
from pg_catalog.unnest(pg_temp.expected_single_tie_keys()) as wanted(match_key);

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, status
)
values
  (
    pg_catalog.md5(pg_temp.lock_legacy_stage_id()::text || ':de:wb:r1:m1')::uuid,
    pg_temp.lock_tournament_id(), pg_temp.lock_division_id(),
    pg_temp.lock_legacy_stage_id(), 'de:wb:r1:m1', 1, 'pending'
  ),
  (
    pg_catalog.md5(pg_temp.lock_band_stage_id()::text || ':de:wb:r1:m1')::uuid,
    pg_temp.lock_tournament_id(), pg_temp.lock_division_id(),
    pg_temp.lock_band_stage_id(), 'de:wb:r1:m1', 1, 'pending'
  );

set local session_replication_role = origin;

-- Scope 1–8 is closed and accepted for the new double-elimination rule.
select ok(
  private.stage_structure_change_config_valid_v1(
    'double_elim', pg_temp.double_config(scope.value, null, 'none', 'band', 'tie'), true),
  'band tie config accepts placementScope ' || scope.value::text)
from pg_catalog.generate_series(1, 8) as scope(value);
select ok(
  private.stage_structure_change_config_valid_v1(
    'single_elim', pg_temp.single_config(scope.value, null, 'tie'), true),
  'single tie config accepts placementScope ' || scope.value::text)
from pg_catalog.generate_series(1, 8) as scope(value);

select pg_temp.assert_band_graph(
  cases.team_count, cases.grand_final, cases.tie_mode, cases.stage_id,
  'band ' || cases.team_count::text || '/' || cases.grand_final || '/' || cases.tie_mode)
from de_band_cases as cases
order by cases.team_count, cases.grand_final, cases.tie_mode;

select pg_temp.assert_legacy_graph(
  cases.team_count, cases.placement_scope, cases.stage_id,
  'legacy ' || cases.team_count::text || '/' || cases.placement_scope::text)
from de_band_legacy_cases as cases
order by cases.team_count, cases.placement_scope;

select pg_temp.assert_single_tie_graph(pg_temp.single_tie_stage_id());

-- Malformed band configuration must fail closed even when an old scope of 2
-- would otherwise be inferred; this mutation is fixture-only and is restored.
set local session_replication_role = replica;
update public.stages as stage
set config = stage.config - 'placementScope'
where stage.id = (
  select cases.stage_id from de_band_cases as cases
  where cases.team_count = 6 and cases.grand_final = 'none'
    and cases.tie_mode = 'tie'
);
set local session_replication_role = origin;
select is(
  private.atomic_score_graph_v1(cases.stage_id) -> 'ok', 'false'::jsonb,
  'band graph rejects a missing placementScope')
from de_band_cases as cases
where cases.team_count = 6 and cases.grand_final = 'none'
  and cases.tie_mode = 'tie';
set local session_replication_role = replica;
update public.stages as stage
set config = stage.config || '{"placementScope":6}'::jsonb
where stage.id = (
  select cases.stage_id from de_band_cases as cases
  where cases.team_count = 6 and cases.grand_final = 'none'
    and cases.tie_mode = 'tie'
);
set local session_replication_role = origin;

-- The requested 4/6/8 matrix checks scoring and correction. Two 8-team
-- playoff cases are reserved for explicit reorder checks; 5/16 are graph-only.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000b901');
set local role authenticated;
select pg_temp.assert_score_progress(
  cases.tournament_id, cases.stage_id,
  '00000000-0000-4000-8000-00000000b901', 'de:wb:r1:%',
  'band ' || cases.team_count::text || '/' || cases.grand_final || '/' || cases.tie_mode)
from de_band_cases as cases
where cases.team_count in (4, 6, 8)
order by cases.team_count, cases.grand_final, cases.tie_mode;

select pg_temp.score_all_playable(
  cases.tournament_id, cases.stage_id,
  '00000000-0000-4000-8000-00000000b901',
  'band ' || cases.team_count::text || '/' || cases.grand_final || '/' || cases.tie_mode)
from de_band_cases as cases
where not (cases.team_count = 8 and cases.grand_final = 'none'
  and cases.tie_mode = 'playoff')
  and not (cases.team_count = 8 and cases.grand_final = 'single'
  and cases.tie_mode = 'playoff')
  and cases.team_count in (4, 6, 8)
order by cases.team_count, cases.grand_final, cases.tie_mode;

select pg_temp.assert_band_fill(
  cases.stage_id, 'pl:de:p5-6', array['de:lb:r2:m1', 'de:lb:r2:m2'],
  'band p5-6 ' || cases.grand_final)
from de_band_cases as cases
where cases.team_count = 6 and cases.tie_mode = 'playoff';
select pg_temp.assert_band_fill(
  cases.stage_id, 'pl:de:p5-6', array['de:lb:r2:m1', 'de:lb:r2:m2'],
  'band p5-6 ' || cases.grand_final)
from de_band_cases as cases
where cases.team_count = 8 and cases.tie_mode = 'playoff'
  and cases.grand_final not in ('none', 'single');
select pg_temp.assert_band_fill(
  cases.stage_id, 'pl:de:p7-8', array['de:lb:r1:m1', 'de:lb:r1:m2'],
  'band p7-8 ' || cases.grand_final)
from de_band_cases as cases
where cases.team_count = 8 and cases.tie_mode = 'playoff'
  and cases.grand_final not in ('none', 'single');

-- A scored placement match blocks a correction that changes its source band.
select pg_temp.score_through_lb_round2(
  cases.tournament_id, cases.stage_id,
  '00000000-0000-4000-8000-00000000b901', 'scored-band reorder case')
from de_band_cases as cases
where cases.team_count = 8 and cases.grand_final = 'none'
  and cases.tie_mode = 'playoff';
select pg_temp.assert_band_fill(
  cases.stage_id, 'pl:de:p5-6', array['de:lb:r2:m1', 'de:lb:r2:m2'],
  'pre-correction scored p5-6 band')
from de_band_cases as cases
where cases.team_count = 8 and cases.grand_final = 'none'
  and cases.tie_mode = 'playoff';
select is(
  pg_temp.correct_score_key(cases.tournament_id, cases.stage_id,
    '00000000-0000-4000-8000-00000000b901', 'pl:de:p5-6', 13, 7) ->> 'code',
  'applied', 'seed-ranked p5-6 placement match can be scored')
from de_band_cases as cases
where cases.team_count = 8 and cases.grand_final = 'none'
  and cases.tie_mode = 'playoff';
select pg_temp.assert_blocked_band_reorder(
  cases.tournament_id, cases.stage_id,
  '00000000-0000-4000-8000-00000000b901')
from de_band_cases as cases
where cases.team_count = 8 and cases.grand_final = 'none'
  and cases.tie_mode = 'playoff';
select pg_temp.score_all_playable(
  cases.tournament_id, cases.stage_id,
  '00000000-0000-4000-8000-00000000b901', 'scored-band graph completion')
from de_band_cases as cases
where cases.team_count = 8 and cases.grand_final = 'none'
  and cases.tie_mode = 'playoff';

-- An unscored placement match is recomputed and refilled on the same source
-- correction; complete the remaining matches after checking the new A/B order.
select pg_temp.score_through_lb_round2(
  cases.tournament_id, cases.stage_id,
  '00000000-0000-4000-8000-00000000b901', 'unscored-band reorder case')
from de_band_cases as cases
where cases.team_count = 8 and cases.grand_final = 'single'
  and cases.tie_mode = 'playoff';
select pg_temp.assert_band_fill(
  cases.stage_id, 'pl:de:p5-6', array['de:lb:r2:m1', 'de:lb:r2:m2'],
  'pre-correction unscored p5-6 band')
from de_band_cases as cases
where cases.team_count = 8 and cases.grand_final = 'single'
  and cases.tie_mode = 'playoff';
select pg_temp.assert_unscored_band_reorder(
  cases.tournament_id, cases.stage_id,
  '00000000-0000-4000-8000-00000000b901')
from de_band_cases as cases
where cases.team_count = 8 and cases.grand_final = 'single'
  and cases.tie_mode = 'playoff';
select pg_temp.score_all_playable(
  cases.tournament_id, cases.stage_id,
  '00000000-0000-4000-8000-00000000b901', 'unscored-band graph completion')
from de_band_cases as cases
where cases.team_count = 8 and cases.grand_final = 'single'
  and cases.tie_mode = 'playoff';
select pg_temp.assert_band_fill(
  cases.stage_id, 'pl:de:p7-8', array['de:lb:r1:m1', 'de:lb:r1:m2'],
  'band p7-8 ' || cases.grand_final)
from de_band_cases as cases
where cases.team_count = 8 and cases.tie_mode = 'playoff';

-- The legacy key sets retain their scoring and correction behavior.
select pg_temp.assert_score_progress(
  cases.tournament_id, cases.stage_id,
  '00000000-0000-4000-8000-00000000b901', 'de:wb:r1:%',
  'legacy ' || cases.team_count::text || '/' || cases.placement_scope::text)
from de_band_legacy_cases as cases
order by cases.team_count, cases.placement_scope;
select pg_temp.score_all_playable(
  cases.tournament_id, cases.stage_id,
  '00000000-0000-4000-8000-00000000b901',
  'legacy ' || cases.team_count::text || '/' || cases.placement_scope::text)
from de_band_legacy_cases as cases
order by cases.team_count, cases.placement_scope;

select pg_temp.assert_score_progress(
  pg_temp.single_tie_tournament_id(), pg_temp.single_tie_stage_id(),
  '00000000-0000-4000-8000-00000000b901', 'se:r1:%', 'single-elimination tie') ;
select pg_temp.score_all_playable(
  pg_temp.single_tie_tournament_id(), pg_temp.single_tie_stage_id(),
  '00000000-0000-4000-8000-00000000b901', 'single-elimination tie');
reset role;

-- Closed config compatibility, including the single/double tie pairing rule.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000b902');
set local role authenticated;
select pg_temp.assert_bad_plan(
  pg_temp.single_config(4, null, 'playoff') || '{"placementRule":"band"}'::jsonb,
  'single elimination rejects placementRule');
select pg_temp.assert_bad_plan(
  pg_temp.double_config(6, null, 'none', null, 'tie'),
  'double tie requires placementRule band');
select pg_temp.assert_bad_plan(
  pg_temp.double_config(6, null, 'none'),
  'legacy double elimination rejects scope 6');
select pg_temp.assert_bad_plan(
  pg_temp.double_config(6, null, 'none', 'band', 'draw'),
  'double elimination rejects an unknown tieMode');
select pg_temp.assert_bad_plan(
  pg_temp.round_robin_config() || '{"tieMode":"tie"}'::jsonb,
  'round robin rejects tieMode');
select pg_temp.assert_bad_plan(
  pg_temp.double_config(8, null, 'none', 'band', 'playoff'),
  'band placementScope cannot exceed trusted entrant count');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000b902');
select is(
  public.replace_division_stage_plan_v1(
    pg_temp.plan_tournament_id(), pg_temp.plan_division_id(),
    (select tournament.schedule_revision from public.tournaments as tournament
      where tournament.id = pg_temp.plan_tournament_id()),
    pg_temp.stage_plan_payload(
      pg_temp.double_config(6, 5, 'none', 'band', 'tie'),
      pg_temp.single_config(4))) ->> 'code',
  'invalid_payload', 'tie advancement cannot cut the double-elimination 5–6 band');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000b902');
select is(
  public.replace_division_stage_plan_v1(
    pg_temp.plan_tournament_id(), pg_temp.plan_division_id(),
    (select tournament.schedule_revision from public.tournaments as tournament
      where tournament.id = pg_temp.plan_tournament_id()),
    pg_temp.stage_plan_payload(
      pg_temp.double_config(6, 4, 'none', 'band', 'tie'),
      pg_temp.single_config(4))) ->> 'code',
  'applied', 'a tie advancement at the preceding band boundary is accepted');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000b902');
select is(
  public.change_stage_structure(
    pg_temp.plan_tournament_id(), pg_temp.plan_division_id(),
    (select stage.id from public.stages as stage
      where stage.tournament_id = pg_temp.plan_tournament_id()
        and stage.division_id = pg_temp.plan_division_id()
        and stage.stage_order = 1),
    (select tournament.schedule_revision from public.tournaments as tournament
      where tournament.id = pg_temp.plan_tournament_id()),
    pg_catalog.jsonb_build_object(
      'format', 'double_elim',
      'config', pg_temp.double_config(6, 5, 'none', 'band', 'tie'))) ->> 'code',
  'invalid_payload', 'change-stage RPC rejects the same tie cut before DML');
select is(
  (select tournament.schedule_revision from public.tournaments as tournament
   where tournament.id = pg_temp.plan_tournament_id()),
  1::bigint, 'rejected tie cut leaves the stage-plan revision unchanged');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000b902');
select is(
  public.replace_division_stage_plan_v1(
    pg_temp.plan_tournament_id(), pg_temp.plan_division_id(),
    (select tournament.schedule_revision from public.tournaments as tournament
      where tournament.id = pg_temp.plan_tournament_id()),
    pg_temp.stage_plan_payload(
      pg_temp.single_config(6, 3, 'tie'), pg_temp.single_config(3))) ->> 'code',
  'invalid_payload', 'single-elimination tie advancement cannot cut the semifinal band');
select is(
  (select tournament.schedule_revision from public.tournaments as tournament
   where tournament.id = pg_temp.plan_tournament_id()),
  1::bigint, 'rejected single-elimination tie cut leaves revision unchanged');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000b902');
select is(
  public.replace_division_stage_plan_v1(
    pg_temp.plan_tournament_id(), pg_temp.plan_division_id(),
    (select tournament.schedule_revision from public.tournaments as tournament
      where tournament.id = pg_temp.plan_tournament_id()),
    pg_temp.stage_plan_payload(
      pg_temp.single_config(6, 4, 'tie'), pg_temp.single_config(4))) ->> 'code',
  'applied', 'single-elimination tie advancement at the band boundary is accepted');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000b902');
select is(
  public.replace_division_stage_plan_v1(
    pg_temp.plan_tournament_id(), pg_temp.plan_division_id(),
    (select tournament.schedule_revision from public.tournaments as tournament
      where tournament.id = pg_temp.plan_tournament_id()),
    pg_temp.stage_plan_payload(
      pg_temp.double_config(6, null, 'none', 'band', 'playoff'))) ->> 'code',
  'applied', 'stage plan accepts explicit double band playoff settings');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000b902');
select is(
  public.replace_division_stage_plan_v1(
    pg_temp.plan_tournament_id(), pg_temp.plan_division_id(),
    (select tournament.schedule_revision from public.tournaments as tournament
      where tournament.id = pg_temp.plan_tournament_id()),
    pg_temp.stage_plan_payload(pg_temp.single_config(6, null, 'tie'))) ->> 'code',
  'applied', 'stage plan accepts single-elimination tie settings');
reset role;

-- A fake key, a duplicate key, and a missing expected key all fail closed.
-- Temporarily suppress publication guards only for this deliberate graph
-- corruption fixture; restore normal triggers before invoking production RPCs.
set local session_replication_role = replica;
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, status
)
select
  pg_catalog.md5('de-band:fake:' || cases.stage_id::text)::uuid,
  cases.tournament_id, cases.division_id, cases.stage_id,
  'pl:de:p5-6:fake', 5, 'pending'
from de_band_cases as cases
where cases.team_count = 8 and cases.grand_final = 'none'
  and cases.tie_mode = 'playoff';
set local session_replication_role = origin;
select is(
  private.atomic_score_graph_v1(cases.stage_id) -> 'ok', 'false'::jsonb,
  'an unexpected pl:de key invalidates the graph')
from de_band_cases as cases
where cases.team_count = 8 and cases.grand_final = 'none'
  and cases.tie_mode = 'playoff';
select pg_temp.begin_request('00000000-0000-4000-8000-00000000b901');
set local role authenticated;
select is(
  pg_temp.correct_score_key(cases.tournament_id, cases.stage_id,
    '00000000-0000-4000-8000-00000000b901', 'de:lb:r2:m1', 11, 7) ->> 'code',
  'unsupported_graph', 'score correction rejects an unexpected pl:de key')
from de_band_cases as cases
where cases.team_count = 8 and cases.grand_final = 'none'
  and cases.tie_mode = 'playoff';
reset role;
set local session_replication_role = replica;
delete from public.matches
where match_key = 'pl:de:p5-6:fake'
  and stage_id = (select cases.stage_id from de_band_cases as cases
    where cases.team_count = 8 and cases.grand_final = 'none'
      and cases.tie_mode = 'playoff');
set local session_replication_role = origin;

set local session_replication_role = replica;
select throws_ok(
  pg_catalog.format(
    'insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,status) '
    -- Copy the key as a pending row so only the unique constraint can fail.
    || 'select %L::uuid,tournament_id,division_id,stage_id,match_key,round_no,''pending''::public.match_status '
    || 'from public.matches where stage_id=%L::uuid and match_key=%L',
    pg_catalog.md5('de-band:duplicate-p5-6')::uuid,
    cases.stage_id, 'pl:de:p5-6'),
  '23505',
  'duplicate key value violates unique constraint "matches_stage_id_match_key_key"',
  'duplicate pl:de keys are rejected by the stage-key unique constraint')
from de_band_cases as cases
where cases.team_count = 8 and cases.grand_final = 'none'
  and cases.tie_mode = 'playoff';
set local session_replication_role = origin;

set local session_replication_role = replica;
delete from public.matches
where match_key = 'pl:de:p5-6'
  and stage_id = (select cases.stage_id from de_band_cases as cases
    where cases.team_count = 8 and cases.grand_final = 'none'
      and cases.tie_mode = 'playoff');
set local session_replication_role = origin;
select is(
  private.atomic_score_graph_v1(cases.stage_id) -> 'ok', 'false'::jsonb,
  'a missing expected pl:de key invalidates the graph')
from de_band_cases as cases
where cases.team_count = 8 and cases.grand_final = 'none'
  and cases.tie_mode = 'playoff';
select pg_temp.begin_request('00000000-0000-4000-8000-00000000b901');
set local role authenticated;
select is(
  pg_temp.correct_score_key(cases.tournament_id, cases.stage_id,
    '00000000-0000-4000-8000-00000000b901', 'de:lb:r2:m1', 11, 7) ->> 'code',
  'unsupported_graph', 'score correction rejects a missing pl:de key')
from de_band_cases as cases
where cases.team_count = 8 and cases.grand_final = 'none'
  and cases.tie_mode = 'playoff';
reset role;

-- Graph-affecting settings remain locked after match keys have been stored.
select throws_ok(
  pg_catalog.format(
    'update public.stages set config=config || %L::jsonb where id=%L::uuid',
    '{"placementRule":"band"}', pg_temp.lock_legacy_stage_id()),
  '55000', 'stage_graph_locked',
  'adding placementRule to a legacy stage with matches is locked');
select throws_ok(
  pg_catalog.format(
    'update public.stages set config=pg_catalog.jsonb_set(config,''{tieMode}'',''"tie"''::jsonb) '
    || 'where id=%L::uuid', pg_temp.lock_band_stage_id()),
  '55000', 'stage_graph_locked',
  'changing tieMode on a band stage with matches is locked');
select throws_ok(
  pg_catalog.format(
    'update public.stages set config=config || %L::jsonb where id=%L::uuid',
    '{"tieMode":"playoff"}', pg_temp.lock_legacy_stage_id()),
  '55000', 'stage_graph_locked',
  'adding explicit tieMode to a legacy stage with matches is locked');

select * from finish();
rollback;
