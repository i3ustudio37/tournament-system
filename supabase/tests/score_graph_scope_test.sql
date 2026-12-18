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

create function pg_temp.score_tournament_id(p_team_count integer)
returns uuid language sql immutable as $$
  select pg_catalog.md5('score-graph:tournament:' || p_team_count::text)::uuid;
$$;

create function pg_temp.score_division_id(p_team_count integer)
returns uuid language sql immutable as $$
  select pg_catalog.md5('score-graph:division:' || p_team_count::text)::uuid;
$$;

create function pg_temp.score_team_id(p_namespace text, p_team_count integer, p_team_no integer)
returns uuid language sql immutable as $$
  select pg_catalog.md5(p_namespace || ':team:' || p_team_count::text || ':' || p_team_no::text)::uuid;
$$;

create function pg_temp.score_stage_id(p_team_count integer, p_scope integer)
returns uuid language sql immutable as $$
  select pg_catalog.md5('score-graph:stage:' || p_team_count::text || ':' || p_scope::text)::uuid;
$$;

create function pg_temp.score_match_id(p_stage_id uuid, p_match_key text)
returns uuid language sql immutable as $$
  select pg_catalog.md5(p_stage_id::text || ':' || p_match_key)::uuid;
$$;

create function pg_temp.expected_score_graph_keys(p_team_count integer, p_scope integer)
returns text[] language plpgsql immutable as $$
declare
  result_keys text[] := array[]::text[];
begin
  if p_team_count = 2 then
    result_keys := array['se:r1:m1']::text[];
  elsif p_team_count between 3 and 4 then
    result_keys := array['se:r1:m1', 'se:r1:m2', 'se:r2:m1']::text[];
  elsif p_team_count between 5 and 8 then
    result_keys := array[
      'se:r1:m1', 'se:r1:m2', 'se:r1:m3', 'se:r1:m4',
      'se:r2:m1', 'se:r2:m2', 'se:r3:m1'
    ]::text[];
  end if;

  if p_scope >= 3 and p_team_count >= 4 then
    result_keys := result_keys || array['pl:p3-4']::text[];
  end if;
  if p_scope >= 5 and p_team_count = 6 then
    result_keys := result_keys || array['pl:p5-6']::text[];
  elsif p_scope >= 5 and p_team_count = 7 then
    result_keys := result_keys || array[
      'pl:p5-8:s1', 'pl:p5-8:s2', 'pl:p5-6'
    ]::text[];
  elsif p_scope >= 5 and p_team_count >= 8 then
    result_keys := result_keys || array[
      'pl:p5-8:s1', 'pl:p5-8:s2', 'pl:p5-6', 'pl:p7-8'
    ]::text[];
  end if;

  select coalesce(pg_catalog.array_agg(item.key order by item.key), array[]::text[])
  into result_keys
  from pg_catalog.unnest(result_keys) as item(key);
  return result_keys;
end;
$$;

create function pg_temp.expected_placement_feeds(p_team_count integer, p_scope integer)
returns jsonb language plpgsql immutable as $$
declare
  result_feeds jsonb := '{}'::jsonb;
  semifinal_a text;
  semifinal_b text;
begin
  if p_scope >= 3 and p_team_count >= 4 then
    if p_team_count = 4 then
      semifinal_a := 'se:r1:m1';
      semifinal_b := 'se:r1:m2';
    else
      semifinal_a := 'se:r2:m1';
      semifinal_b := 'se:r2:m2';
    end if;
    result_feeds := pg_catalog.jsonb_build_object(
      'pl:p3-4', pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object('from', semifinal_a, 'kind', 'loser'),
        'b', pg_catalog.jsonb_build_object('from', semifinal_b, 'kind', 'loser')));
  end if;

  if p_scope >= 5 and p_team_count = 6 then
    result_feeds := result_feeds || pg_catalog.jsonb_build_object(
      'pl:p5-6', pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object('from', 'se:r1:m2', 'kind', 'loser'),
        'b', pg_catalog.jsonb_build_object('from', 'se:r1:m4', 'kind', 'loser')));
  elsif p_scope >= 5 and p_team_count = 7 then
    result_feeds := result_feeds || pg_catalog.jsonb_build_object(
      'pl:p5-8:s1', pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object('from', 'se:r1:m3', 'kind', 'loser'),
        'b', pg_catalog.jsonb_build_object('from', 'se:r1:m4', 'kind', 'loser')),
      'pl:p5-8:s2', pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object('from', 'se:r1:m2', 'kind', 'loser'),
        'b', 'null'::jsonb),
      'pl:p5-6', pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s1', 'kind', 'winner'),
        'b', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s2', 'kind', 'winner')));
  elsif p_scope >= 5 and p_team_count >= 8 then
    result_feeds := result_feeds || pg_catalog.jsonb_build_object(
      'pl:p5-8:s1', pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object('from', 'se:r1:m1', 'kind', 'loser'),
        'b', pg_catalog.jsonb_build_object('from', 'se:r1:m4', 'kind', 'loser')),
      'pl:p5-8:s2', pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object('from', 'se:r1:m2', 'kind', 'loser'),
        'b', pg_catalog.jsonb_build_object('from', 'se:r1:m3', 'kind', 'loser')),
      'pl:p5-6', pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s1', 'kind', 'winner'),
        'b', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s2', 'kind', 'winner')),
      'pl:p7-8', pg_catalog.jsonb_build_object(
        'a', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s1', 'kind', 'loser'),
        'b', pg_catalog.jsonb_build_object('from', 'pl:p5-8:s2', 'kind', 'loser')));
  end if;

  return result_feeds;
end;
$$;

create function pg_temp.score_match_round(p_team_count integer, p_match_key text)
returns integer language plpgsql immutable as $$
begin
  if p_match_key like 'se:r%' then
    return pg_catalog.split_part(pg_catalog.split_part(p_match_key, ':', 2), 'r', 2)::integer;
  elsif p_match_key = 'pl:p3-4' then
    return case when p_team_count = 4 then 2 else 3 end;
  elsif p_match_key in ('pl:p5-8:s1', 'pl:p5-8:s2') then
    return 2;
  elsif p_match_key = 'pl:p5-6' and p_team_count = 6 then
    return 2;
  else
    return 3;
  end if;
end;
$$;

create function pg_temp.double_match_round(p_team_count integer, p_match_key text)
returns integer language plpgsql immutable as $$
declare
  bracket_round integer;
begin
  if p_match_key like 'de:wb:r%'
     or p_match_key like 'de:lb:r%' then
    bracket_round := pg_catalog.split_part(
      pg_catalog.split_part(p_match_key, ':', 3), 'r', 2
    )::integer;
    if p_match_key like 'de:lb:r%' then
      return bracket_round + 1;
    end if;
    return bracket_round;
  elsif p_match_key = 'pl:p3-4' then
    return case when p_team_count = 4 then 4 else 6 end;
  elsif p_match_key in ('pl:p5-8:s1', 'pl:p5-8:s2') then
    return 4;
  else
    return 5;
  end if;
end;
$$;

create function pg_temp.score_payload(p_match_id uuid, p_a integer, p_b integer, p_status text)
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

create function pg_temp.assert_score_case(
  p_tournament_id uuid, p_stage_id uuid, p_target_key text, p_label text
)
returns void language plpgsql as $$
declare
  target_id uuid := pg_temp.score_match_id(p_stage_id, p_target_key);
  revision bigint;
  revision_after bigint;
  outcome jsonb;
begin
  perform pg_temp.begin_request('00000000-0000-4000-8000-00000000b901');
  select tournament.schedule_revision into revision
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  outcome := public.correct_match_score_v1(
    p_tournament_id, revision,
    pg_temp.score_payload(target_id, 13, 7, 'done'));
  perform is(
    outcome ->> 'code',
    'applied', p_label || ' adds a score');
  select tournament.schedule_revision into revision_after
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  perform ok(
    outcome ->> 'revision' = (revision + 1)::text
    and revision_after = revision + 1,
    p_label || ' advances the schedule revision once after adding a score');

  perform pg_temp.begin_request('00000000-0000-4000-8000-00000000b901');
  select tournament.schedule_revision into revision
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  outcome := public.correct_match_score_v1(
    p_tournament_id, revision,
    pg_temp.score_payload(target_id, 12, 7, 'done'));
  perform is(
    outcome ->> 'code',
    'applied', p_label || ' corrects a score');
  select tournament.schedule_revision into revision_after
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  perform ok(
    outcome ->> 'revision' = (revision + 1)::text
    and revision_after = revision + 1,
    p_label || ' advances the schedule revision once after correction');
end;
$$;
revoke execute on function pg_temp.assert_score_case(uuid,uuid,text,text) from public;
grant execute on function pg_temp.assert_score_case(uuid,uuid,text,text) to authenticated;

create function pg_temp.assert_unsupported_score(
  p_tournament_id uuid, p_stage_id uuid, p_target_key text, p_label text
)
returns void language plpgsql as $$
declare
  target_id uuid := pg_temp.score_match_id(p_stage_id, p_target_key);
  revision bigint;
  revision_after bigint;
  outcome jsonb;
begin
  perform pg_temp.begin_request('00000000-0000-4000-8000-00000000b901');
  select tournament.schedule_revision into revision
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  outcome := public.correct_match_score_v1(
    p_tournament_id, revision,
    pg_temp.score_payload(target_id, 11, 7, 'done'));
  perform is(
    outcome ->> 'code',
    'unsupported_graph', p_label || ' rejects score writes');
  select tournament.schedule_revision into revision_after
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  perform is(
    revision_after, revision,
    p_label || ' rejection leaves the schedule revision unchanged');
end;
$$;
revoke execute on function pg_temp.assert_unsupported_score(uuid,uuid,text,text) from public;
grant execute on function pg_temp.assert_unsupported_score(uuid,uuid,text,text) to authenticated;

create temporary table score_graph_cases (
  team_count integer not null,
  placement_scope integer not null,
  stage_id uuid not null unique,
  target_key text not null
);
insert into score_graph_cases (team_count, placement_scope, stage_id, target_key) values
  (2,2,pg_temp.score_stage_id(2,2),'se:r1:m1'),
  (3,1,pg_temp.score_stage_id(3,1),'se:r1:m2'),
  (3,3,pg_temp.score_stage_id(3,3),'se:r1:m2'),
  (4,1,pg_temp.score_stage_id(4,1),'se:r1:m1'),
  (4,2,pg_temp.score_stage_id(4,2),'se:r1:m1'),
  (4,3,pg_temp.score_stage_id(4,3),'se:r1:m1'),
  (4,4,pg_temp.score_stage_id(4,4),'se:r1:m1'),
  (5,1,pg_temp.score_stage_id(5,1),'se:r1:m2'),
  (5,3,pg_temp.score_stage_id(5,3),'se:r1:m2'),
  (5,5,pg_temp.score_stage_id(5,5),'se:r1:m2'),
  (6,1,pg_temp.score_stage_id(6,1),'se:r1:m2'),
  (6,3,pg_temp.score_stage_id(6,3),'se:r1:m2'),
  (6,5,pg_temp.score_stage_id(6,5),'se:r1:m2'),
  (6,6,pg_temp.score_stage_id(6,6),'se:r1:m2'),
  (7,5,pg_temp.score_stage_id(7,5),'se:r1:m2'),
  (7,6,pg_temp.score_stage_id(7,6),'se:r1:m2'),
  (7,7,pg_temp.score_stage_id(7,7),'se:r1:m2'),
  (8,1,pg_temp.score_stage_id(8,1),'se:r1:m1'),
  (8,2,pg_temp.score_stage_id(8,2),'se:r1:m1'),
  (8,3,pg_temp.score_stage_id(8,3),'se:r1:m1'),
  (8,4,pg_temp.score_stage_id(8,4),'se:r1:m1'),
  (8,5,pg_temp.score_stage_id(8,5),'se:r1:m1'),
  (8,6,pg_temp.score_stage_id(8,6),'se:r1:m1'),
  (8,7,pg_temp.score_stage_id(8,7),'se:r1:m1'),
  (8,8,pg_temp.score_stage_id(8,8),'se:r1:m1');

grant select on score_graph_cases to authenticated;

-- Scoring RPCs require a published tournament. Build deterministic fixtures
-- already published while replica role suppresses fixture triggers (including
-- publication guards); references are inserted consistently, then origin is
-- restored before invoking any RPC.
set local session_replication_role = replica;
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000b901', 'score-graph@example.test');
insert into public.tournaments (id, owner_id, name, public_slug, published_at, is_public)
select
  pg_temp.score_tournament_id(roster.team_count),
  '00000000-0000-4000-8000-00000000b901',
  'Score graph ' || roster.team_count::text,
  'score-graph-' || roster.team_count::text,
  pg_catalog.now(), true
from (select distinct team_count from score_graph_cases) as roster;
insert into public.divisions (id, tournament_id, name, division_order)
select
  pg_temp.score_division_id(roster.team_count),
  pg_temp.score_tournament_id(roster.team_count),
  'Open', 1
from (select distinct team_count from score_graph_cases) as roster;
insert into public.teams (id, tournament_id, division_id, name, team_no)
select
  pg_temp.score_team_id('score', roster.team_count, team.team_no),
  pg_temp.score_tournament_id(roster.team_count),
  pg_temp.score_division_id(roster.team_count),
  'Team ' || team.team_no::text,
  team.team_no
from (select distinct team_count from score_graph_cases) as roster
cross join lateral pg_catalog.generate_series(1, roster.team_count) as team(team_no);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
select
  cases.stage_id,
  pg_temp.score_tournament_id(cases.team_count),
  pg_temp.score_division_id(cases.team_count),
  pg_catalog.row_number() over (partition by cases.team_count order by cases.placement_scope)::integer,
  'Scope ' || cases.placement_scope::text,
  'single_elim',
  pg_catalog.jsonb_build_object(
    'format', 'single_elim',
    'placementScope', cases.placement_scope,
    'pointsToWin', 13,
    'time', pg_catalog.jsonb_build_object(
      'mode', 'open', 'minutes', 45, 'bufferMinutes', 5))
from score_graph_cases as cases;
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, status
)
select
  pg_temp.score_match_id(cases.stage_id, wanted.match_key),
  pg_temp.score_tournament_id(cases.team_count),
  pg_temp.score_division_id(cases.team_count),
  cases.stage_id,
  wanted.match_key,
  pg_temp.score_match_round(cases.team_count, wanted.match_key),
  case wanted.match_key
    when 'se:r1:m1' then pg_temp.score_team_id('score', cases.team_count, 1)
    when 'se:r1:m2' then case when cases.team_count <= 4
      then pg_temp.score_team_id('score', cases.team_count, 2)
      else pg_temp.score_team_id('score', cases.team_count, 4) end
    when 'se:r1:m3' then pg_temp.score_team_id('score', cases.team_count, 2)
    when 'se:r1:m4' then pg_temp.score_team_id('score', cases.team_count, 3)
    else null
  end,
  case wanted.match_key
    when 'se:r1:m1' then case when cases.team_count = 2
      then pg_temp.score_team_id('score', cases.team_count, 2)
      when cases.team_count = 4
      then pg_temp.score_team_id('score', cases.team_count, 4)
      when cases.team_count = 8
      then pg_temp.score_team_id('score', cases.team_count, 8)
      else null end
    when 'se:r1:m2' then case when cases.team_count <= 4
      then pg_temp.score_team_id('score', cases.team_count, 3)
      else pg_temp.score_team_id('score', cases.team_count, 5) end
    when 'se:r1:m3' then case when cases.team_count >= 7
      then pg_temp.score_team_id('score', cases.team_count, 7)
      else null end
    when 'se:r1:m4' then case when cases.team_count >= 6
      then pg_temp.score_team_id('score', cases.team_count, 6)
      else null end
    else null
  end,
  'pending'
from score_graph_cases as cases
cross join lateral pg_catalog.unnest(
  pg_temp.expected_score_graph_keys(cases.team_count, cases.placement_scope)
) as wanted(match_key);

-- P2 fixture: this tournament stays unpublished because structure changes are
-- prohibited after publication. Its four-team roster has a corrupt earlier
-- advanceCount=8 which must invalidate a later stage change.
insert into public.tournaments (id, owner_id, name, public_slug, published_at, is_public)
values (
  pg_catalog.md5('score-graph:chain:tournament')::uuid,
  '00000000-0000-4000-8000-00000000b901',
  'Invalid advancement chain', 'score-graph-invalid-chain', null, false
);
insert into public.divisions (id, tournament_id, name, division_order)
values (
  pg_catalog.md5('score-graph:chain:division')::uuid,
  pg_catalog.md5('score-graph:chain:tournament')::uuid,
  'Open', 1
);
insert into public.teams (id, tournament_id, division_id, name, team_no)
select
  pg_temp.score_team_id('chain', 4, team.team_no),
  pg_catalog.md5('score-graph:chain:tournament')::uuid,
  pg_catalog.md5('score-graph:chain:division')::uuid,
  'Chain team ' || team.team_no::text,
  team.team_no
from pg_catalog.generate_series(1, 4) as team(team_no);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
values
  (
    pg_catalog.md5('score-graph:chain:stage:1')::uuid,
    pg_catalog.md5('score-graph:chain:tournament')::uuid,
    pg_catalog.md5('score-graph:chain:division')::uuid,
    1, 'Corrupt qualifier', 'round_robin',
    '{"format":"round_robin","groupCount":1,"advanceCount":8,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}'::jsonb
  ),
  (
    pg_catalog.md5('score-graph:chain:stage:2')::uuid,
    pg_catalog.md5('score-graph:chain:tournament')::uuid,
    pg_catalog.md5('score-graph:chain:division')::uuid,
    2, 'Target final', 'single_elim',
    '{"format":"single_elim","placementScope":4,"advanceCount":null,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}'::jsonb
  );

-- Double elimination retains its previous supported scope set. These exact
-- four-team graphs use the engine's WB/LB keys; scope 4 adds its one p3-4 row.
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
select
  pg_catalog.md5('score-graph:double:stage:' || scope.placement_scope::text)::uuid,
  pg_temp.score_tournament_id(4),
  pg_temp.score_division_id(4),
  50 + scope.placement_scope,
  'Double scope ' || scope.placement_scope::text,
  'double_elim',
  pg_catalog.jsonb_build_object(
    'format', 'double_elim', 'grandFinal', 'none',
    'placementScope', scope.placement_scope, 'pointsToWin', 13,
    'time', pg_catalog.jsonb_build_object(
      'mode', 'open', 'minutes', 45, 'bufferMinutes', 5))
from (values (2), (3), (4)) as scope(placement_scope);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
values (
  pg_catalog.md5('score-graph:double:stage:8')::uuid,
  pg_temp.score_tournament_id(8),
  pg_temp.score_division_id(8),
  58,
  'Double scope 8',
  'double_elim',
  '{"format":"double_elim","grandFinal":"none","placementScope":8,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}'::jsonb
);
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, status
)
select
  pg_catalog.md5(stage.id::text || ':' || wanted.match_key)::uuid,
  stage.tournament_id, stage.division_id, stage.id,
  wanted.match_key,
  pg_temp.double_match_round(4, wanted.match_key),
  case wanted.match_key
    when 'de:wb:r1:m1' then pg_temp.score_team_id('score',4,1)
    when 'de:wb:r1:m2' then pg_temp.score_team_id('score',4,2)
    else null end,
  case wanted.match_key
    when 'de:wb:r1:m1' then pg_temp.score_team_id('score',4,4)
    when 'de:wb:r1:m2' then pg_temp.score_team_id('score',4,3)
    else null end,
  'pending'
from public.stages as stage
cross join lateral pg_catalog.unnest(
  array[
    'de:wb:r1:m1', 'de:wb:r1:m2', 'de:wb:r2:m1',
    'de:lb:r1:m1', 'de:lb:r2:m1'
  ]::text[] || case when stage.config ->> 'placementScope' = '4'
    then array['pl:p3-4']::text[] else array[]::text[] end
) as wanted(match_key)
where stage.id = pg_catalog.md5('score-graph:double:stage:' || (stage.config ->> 'placementScope'))::uuid
  -- The 8-team scope-8 bracket is inserted separately below.
  and stage.config ->> 'placementScope' in ('2', '4');
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, status
)
select
  pg_catalog.md5(stage.id::text || ':' || wanted.match_key)::uuid,
  stage.tournament_id, stage.division_id, stage.id,
  wanted.match_key,
  pg_temp.double_match_round(8, wanted.match_key),
  case wanted.match_key
    when 'de:wb:r1:m1' then pg_temp.score_team_id('score',8,1)
    when 'de:wb:r1:m2' then pg_temp.score_team_id('score',8,4)
    when 'de:wb:r1:m3' then pg_temp.score_team_id('score',8,2)
    when 'de:wb:r1:m4' then pg_temp.score_team_id('score',8,3)
    else null end,
  case wanted.match_key
    when 'de:wb:r1:m1' then pg_temp.score_team_id('score',8,8)
    when 'de:wb:r1:m2' then pg_temp.score_team_id('score',8,5)
    when 'de:wb:r1:m3' then pg_temp.score_team_id('score',8,7)
    when 'de:wb:r1:m4' then pg_temp.score_team_id('score',8,6)
    else null end,
  'pending'
from public.stages as stage
cross join lateral pg_catalog.unnest(array[
  'de:wb:r1:m1', 'de:wb:r1:m2', 'de:wb:r1:m3', 'de:wb:r1:m4',
  'de:wb:r2:m1', 'de:wb:r2:m2', 'de:wb:r3:m1',
  'de:lb:r1:m1', 'de:lb:r1:m2', 'de:lb:r2:m1', 'de:lb:r2:m2',
  'de:lb:r3:m1', 'de:lb:r4:m1', 'pl:p3-4', 'pl:p5-8:s1',
  'pl:p5-8:s2', 'pl:p5-6', 'pl:p7-8'
]::text[]) as wanted(match_key)
where stage.id = pg_catalog.md5('score-graph:double:stage:8')::uuid;
set local session_replication_role = origin;

select ok(
  procedure.provolatile = 's'
  and procedure.prosecdef
  and procedure.proowner = (
    select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user
  )
  and pg_catalog.array_length(procedure.proconfig, 1) = 1
  and (
    select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(coalesce(procedure.proconfig, array[]::text[]))
    where option_name = 'search_path'
  )
  and not pg_catalog.has_function_privilege('authenticated', 'private.atomic_score_graph_v1(uuid)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'private.atomic_score_graph_v1(uuid)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'private.atomic_score_graph_v1(uuid)', 'EXECUTE')
  and (
    select pg_catalog.count(*) = 1
      and pg_catalog.bool_and(
        privilege.grantee = procedure.proowner
        and privilege.privilege_type = 'EXECUTE'
        and privilege.grantor = procedure.proowner
        and not privilege.is_grantable)
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))) as privilege
    where procedure.oid = 'private.atomic_score_graph_v1(uuid)'::pg_catalog.regprocedure
  ),
  'atomic_score_graph_v1 keeps its owner-only ACL, STABLE SECURITY DEFINER and empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid = 'private.atomic_score_graph_v1(uuid)'::pg_catalog.regprocedure;

select ok(
  procedure.provolatile = 'v'
  and procedure.prosecdef
  and procedure.proowner = (
    select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user
  )
  and pg_catalog.array_length(procedure.proconfig, 1) = 1
  and (
    select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(coalesce(procedure.proconfig, array[]::text[]))
    where option_name = 'search_path'
  )
  and pg_catalog.has_function_privilege(
    'authenticated', 'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege(
    'anon', 'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege(
    'service_role', 'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'EXECUTE')
  and (
    select pg_catalog.count(*) = 2
      and pg_catalog.bool_and(
        privilege.grantee in (
          procedure.proowner,
          (select role.oid from pg_catalog.pg_roles as role where role.rolname = 'authenticated'))
        and privilege.privilege_type = 'EXECUTE'
        and privilege.grantor = procedure.proowner
        and not privilege.is_grantable)
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))) as privilege
    where procedure.oid =
      'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure
  ),
  'change_stage_structure keeps its owner/authenticated ACL, SECURITY DEFINER and empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure;

select ok(
  procedure.provolatile = 'v'
  and procedure.prosecdef
  and pg_catalog.array_length(procedure.proconfig, 1) = 1
  and (
    select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(coalesce(procedure.proconfig, array[]::text[]))
    where option_name = 'search_path'
  )
  and not pg_catalog.has_function_privilege(
    'authenticated', 'private.atomic_score_resolve_v1(uuid,uuid,integer,integer,jsonb,public.match_status)', 'EXECUTE')
  and not pg_catalog.has_function_privilege(
    'anon', 'private.atomic_score_resolve_v1(uuid,uuid,integer,integer,jsonb,public.match_status)', 'EXECUTE')
  and not pg_catalog.has_function_privilege(
    'service_role', 'private.atomic_score_resolve_v1(uuid,uuid,integer,integer,jsonb,public.match_status)', 'EXECUTE'),
  'the unchanged generic resolver retains its VOLATILE SECURITY DEFINER and empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'private.atomic_score_resolve_v1(uuid,uuid,integer,integer,jsonb,public.match_status)'::pg_catalog.regprocedure;

select is(
  (select pg_catalog.array_agg(match.match_key order by match.match_key)
   from public.matches as match
   where match.stage_id = pg_temp.score_stage_id(3,3)),
  pg_temp.expected_score_graph_keys(3,3),
  'three teams at scope 3 have the engine key set and no pl:p3-4');
select ok(
  not exists (
    select 1 from public.matches as match
    where match.stage_id = pg_temp.score_stage_id(3,3)
      and match.match_key = 'pl:p3-4'),
  'three-team scope 3 scores without a pl:p3-4 match');

select is(
  (select pg_catalog.array_agg(match.match_key order by match.match_key)
   from public.matches as match where match.stage_id = cases.stage_id),
  pg_temp.expected_score_graph_keys(cases.team_count, cases.placement_scope),
  pg_catalog.format('%s teams scope %s uses the engine match-key set', cases.team_count, cases.placement_scope)
)
from score_graph_cases as cases;

select is(
  private.atomic_score_graph_v1(cases.stage_id) -> 'ok',
  'true'::jsonb,
  pg_catalog.format('%s teams scope %s builds a complete score graph', cases.team_count, cases.placement_scope)
)
from score_graph_cases as cases;

select is(
  coalesce((
    select pg_catalog.jsonb_object_agg(feed.key, feed.value)
    from pg_catalog.jsonb_each(private.atomic_score_graph_v1(cases.stage_id) -> 'feeds') as feed(key, value)
    where feed.key like 'pl:%'
  ), '{}'::jsonb),
  pg_temp.expected_placement_feeds(cases.team_count, cases.placement_scope),
  pg_catalog.format('%s teams scope %s reconstructs the engine placement feeds', cases.team_count, cases.placement_scope)
)
from score_graph_cases as cases;

-- Run the scoring cases as authenticated. Repeatedly correcting the same
-- target verifies both first-write and score-correction resolution paths.
set local role authenticated;
select pg_temp.assert_score_case(
  pg_temp.score_tournament_id(cases.team_count), cases.stage_id,
  cases.target_key,
  pg_catalog.format('%s teams scope %s', cases.team_count, cases.placement_scope))
from score_graph_cases as cases
order by cases.team_count, cases.placement_scope;
select pg_temp.assert_score_case(
  pg_temp.score_tournament_id(8),
  pg_catalog.md5('score-graph:double:stage:8')::uuid,
  'de:wb:r1:m1', 'double elimination scope 8');
reset role;

select is(
  private.atomic_score_graph_v1(
    pg_catalog.md5('score-graph:double:stage:2')::uuid) -> 'ok',
  'true'::jsonb,
  'double elimination scope 2 retains its existing graph');
select is(
  private.atomic_score_graph_v1(
    pg_catalog.md5('score-graph:double:stage:4')::uuid) -> 'ok',
  'true'::jsonb,
  'double elimination scope 4 retains its existing p3-4 graph');
select is(
  private.atomic_score_graph_v1(
    pg_catalog.md5('score-graph:double:stage:3')::uuid) -> 'ok',
  'false'::jsonb,
  'double elimination still rejects scope 3');
select is(
  (select pg_catalog.array_agg(match.match_key order by match.match_key)
   from public.matches as match
   where match.stage_id = pg_catalog.md5('score-graph:double:stage:8')::uuid),
  array[
    'de:lb:r1:m1', 'de:lb:r1:m2', 'de:lb:r2:m1', 'de:lb:r2:m2',
    'de:lb:r3:m1', 'de:lb:r4:m1', 'de:wb:r1:m1', 'de:wb:r1:m2',
    'de:wb:r1:m3', 'de:wb:r1:m4', 'de:wb:r2:m1', 'de:wb:r2:m2',
    'de:wb:r3:m1', 'pl:p3-4', 'pl:p5-6', 'pl:p5-8:s1',
    'pl:p5-8:s2', 'pl:p7-8'
  ]::text[],
  'double elimination scope 8 uses the engine match-key set');
select is(
  private.atomic_score_graph_v1(
    pg_catalog.md5('score-graph:double:stage:8')::uuid) -> 'ok',
  'true'::jsonb,
  'double elimination scope 8 builds a complete graph');
select is(
  coalesce((
    select pg_catalog.jsonb_object_agg(feed.key, feed.value)
    from pg_catalog.jsonb_each(private.atomic_score_graph_v1(
      pg_catalog.md5('score-graph:double:stage:8')::uuid) -> 'feeds') as feed(key, value)
    where feed.key like 'pl:%'
  ), '{}'::jsonb),
  '{"pl:p3-4":{"a":{"from":"de:lb:r4:m1","kind":"loser"},"b":{"from":"de:lb:r3:m1","kind":"loser"}},"pl:p5-8:s1":{"a":{"from":"de:lb:r2:m1","kind":"loser"},"b":{"from":"de:lb:r1:m2","kind":"loser"}},"pl:p5-8:s2":{"a":{"from":"de:lb:r2:m2","kind":"loser"},"b":{"from":"de:lb:r1:m1","kind":"loser"}},"pl:p5-6":{"a":{"from":"pl:p5-8:s1","kind":"winner"},"b":{"from":"pl:p5-8:s2","kind":"winner"}},"pl:p7-8":{"a":{"from":"pl:p5-8:s1","kind":"loser"},"b":{"from":"pl:p5-8:s2","kind":"loser"}}}'::jsonb,
  'double elimination scope 8 reconstructs the engine placement feeds');

-- Mutate only malformed graph fixtures with triggers bypassed. A missing key,
-- extra key, or replacement by a non-generated key must fail the full-set check.
set local session_replication_role = replica;
delete from public.matches
where stage_id = pg_temp.score_stage_id(8,8) and match_key = 'pl:p7-8';
delete from public.matches
where stage_id = pg_catalog.md5('score-graph:double:stage:8')::uuid
  and match_key = 'pl:p7-8';
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, status
) values (
  pg_temp.score_match_id(pg_temp.score_stage_id(3,3), 'pl:p7-8'),
  pg_temp.score_tournament_id(3), pg_temp.score_division_id(3),
  pg_temp.score_stage_id(3,3), 'pl:p7-8', 1, 'pending'
);
delete from public.matches
where stage_id = pg_temp.score_stage_id(7,5) and match_key = 'pl:p5-8:s2';
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, status
) values (
  pg_temp.score_match_id(pg_temp.score_stage_id(7,5), 'pl:p7-8'),
  pg_temp.score_tournament_id(7), pg_temp.score_division_id(7),
  pg_temp.score_stage_id(7,5), 'pl:p7-8', 1, 'pending'
);
set local session_replication_role = origin;

select is(
  private.atomic_score_graph_v1(pg_temp.score_stage_id(8,8)) -> 'ok',
  'false'::jsonb,
  'a missing generated placement key is rejected');
select is(
  private.atomic_score_graph_v1(
    pg_catalog.md5('score-graph:double:stage:8')::uuid) -> 'ok',
  'false'::jsonb,
  'double elimination scope 8 rejects a missing generated placement key');
select is(
  private.atomic_score_graph_v1(pg_temp.score_stage_id(3,3)) -> 'ok',
  'false'::jsonb,
  'an extra placement key is rejected');
select is(
  private.atomic_score_graph_v1(pg_temp.score_stage_id(7,5)) -> 'ok',
  'false'::jsonb,
  'a non-generated replacement placement key is rejected');
set local role authenticated;
select pg_temp.assert_unsupported_score(
  pg_temp.score_tournament_id(8), pg_temp.score_stage_id(8,8), 'se:r1:m1',
  'missing key');
select pg_temp.assert_unsupported_score(
  pg_temp.score_tournament_id(8),
  pg_catalog.md5('score-graph:double:stage:8')::uuid,
  'de:wb:r1:m1', 'double scope 8 missing key');
select pg_temp.assert_unsupported_score(
  pg_temp.score_tournament_id(3), pg_temp.score_stage_id(3,3), 'se:r1:m2',
  'extra key');
select pg_temp.assert_unsupported_score(
  pg_temp.score_tournament_id(7), pg_temp.score_stage_id(7,5), 'se:r1:m2',
  'wrong placement key');
reset role;

-- P2: the trusted roster has four entrants, so the earlier advanceCount=8 is
-- inconsistent and any subsequent structural change must return invalid_payload.
create temporary table chain_revision_baseline as
select tournament.schedule_revision
from public.tournaments as tournament
where tournament.id = pg_catalog.md5('score-graph:chain:tournament')::uuid;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000b901');
set local role authenticated;
select is(
  public.change_stage_structure(
    pg_catalog.md5('score-graph:chain:tournament')::uuid,
    pg_catalog.md5('score-graph:chain:division')::uuid,
    pg_catalog.md5('score-graph:chain:stage:2')::uuid,
    (select tournament.schedule_revision
     from public.tournaments as tournament
     where tournament.id = pg_catalog.md5('score-graph:chain:tournament')::uuid),
    '{"format":"single_elim","config":{"format":"single_elim","placementScope":4,"advanceCount":null,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'a later change rejects a four-team prior stage with advanceCount 8');
reset role;
select is(
  (select stage.config ->> 'placementScope'
   from public.stages as stage
   where stage.id = pg_catalog.md5('score-graph:chain:stage:2')::uuid),
  '4',
  'the rejected chain change leaves the target stage unchanged');
select is(
  (select stage.config ->> 'advanceCount'
   from public.stages as stage
   where stage.id = pg_catalog.md5('score-graph:chain:stage:1')::uuid),
  '8',
  'the rejected chain change does not rewrite the corrupt prior stage');
select is(
  (select tournament.schedule_revision
   from public.tournaments as tournament
   where tournament.id = pg_catalog.md5('score-graph:chain:tournament')::uuid),
  (select baseline.schedule_revision from chain_revision_baseline as baseline),
  'the rejected chain change leaves the schedule revision unchanged');

-- A valid prior advanceCount can still be inconsistent when the stored
-- round-robin group count requires more entrants than the current frontier.
set local session_replication_role = replica;
update public.stages as stage
set config = pg_catalog.jsonb_set(
  pg_catalog.jsonb_set(stage.config, '{groupCount}', '3'::jsonb),
  '{advanceCount}', '2'::jsonb)
where stage.id = pg_catalog.md5('score-graph:chain:stage:1')::uuid;
set local session_replication_role = origin;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000b901');
set local role authenticated;
select is(
  public.change_stage_structure(
    pg_catalog.md5('score-graph:chain:tournament')::uuid,
    pg_catalog.md5('score-graph:chain:division')::uuid,
    pg_catalog.md5('score-graph:chain:stage:2')::uuid,
    (select tournament.schedule_revision
     from public.tournaments as tournament
     where tournament.id = pg_catalog.md5('score-graph:chain:tournament')::uuid),
    '{"format":"single_elim","config":{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'a later change rejects a prior round-robin group count exceeding its entrant frontier');
reset role;
select is(
  (select stage.config ->> 'placementScope'
   from public.stages as stage
   where stage.id = pg_catalog.md5('score-graph:chain:stage:2')::uuid),
  '4',
  'the rejected group-count chain does not change the later-stage scope');
select is(
  (select stage.config ->> 'groupCount'
   from public.stages as stage
   where stage.id = pg_catalog.md5('score-graph:chain:stage:1')::uuid),
  '3',
  'the rejected group-count chain leaves the prior group count unchanged');
select is(
  (select tournament.schedule_revision
   from public.tournaments as tournament
   where tournament.id = pg_catalog.md5('score-graph:chain:tournament')::uuid),
  (select baseline.schedule_revision from chain_revision_baseline as baseline),
  'the invalid group-count chain leaves the schedule revision unchanged');

select * from finish();
rollback;
