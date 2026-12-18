begin;
create extension if not exists pgtap with schema extensions;
select plan(234);

create function pg_temp.fixture_id(n integer) returns uuid language sql immutable as $$
  select ('f6200000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

create function pg_temp.set_user(n integer) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.fixture_id(n)::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', pg_temp.fixture_id(n), 'role', 'authenticated')::text, true);
  perform set_config('private.schedule_revision_markers', '', true);
end;
$$;

insert into auth.users(id, email) values
  (pg_temp.fixture_id(1), 'forfeit-lose-owner@example.test'),
  (pg_temp.fixture_id(2), 'forfeit-lose-other@example.test');
insert into public.tournaments(id, owner_id, name, public_slug)
values
  (pg_temp.fixture_id(10), pg_temp.fixture_id(1), 'Stage plan', 'forfeit-lose-plan'),
  (pg_temp.fixture_id(20), pg_temp.fixture_id(1), 'Match scores', 'forfeit-lose-scores'),
  (pg_temp.fixture_id(30), pg_temp.fixture_id(1), 'Public rules', 'forfeit-lose-rules');
insert into public.divisions(id, tournament_id, name, division_order)
select pg_temp.fixture_id(n + 1), pg_temp.fixture_id(n), 'Open', 1 from unnest(array[10, 20, 30]) n;
insert into public.teams(id, tournament_id, division_id, name, team_no)
select pg_temp.fixture_id(100 + n), pg_temp.fixture_id(10), pg_temp.fixture_id(11), 'Team ' || n, n
from generate_series(1, 8) n;

create function pg_temp.stage_config(fmt text, settings jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('format', fmt, 'pointsToWin', 13, 'advanceCount', 2,
    'time', '{"mode":"timed","minutes":30,"bufferMinutes":5}'::jsonb) || settings;
$$;

insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
values
  (pg_temp.fixture_id(12), pg_temp.fixture_id(10), pg_temp.fixture_id(11), 1, 'Group', 'round_robin',
    pg_temp.stage_config('round_robin', '{"groupCount":1}')),
  (pg_temp.fixture_id(13), pg_temp.fixture_id(10), pg_temp.fixture_id(11), 2, 'Final', 'single_elim',
    pg_temp.stage_config('single_elim', '{"placementScope":2,"advanceCount":null}'));

-- D2: both config validators use the same table of boundaries and JSON types.
create temporary table config_cases as
select fmt, format_order, label, case_order, pg_temp.stage_config(fmt, settings || extra) as config, valid
from (values
  ('round_robin', 1, '{"groupCount":1}'::jsonb),
  ('swiss', 2, '{"roundCount":3}'),
  ('single_elim', 3, '{"placementScope":2}'),
  ('double_elim', 4, '{"grandFinal":"reset","placementScope":2}'),
  ('group_double_elim', 5, '{"groupCount":2,"groupMethod":"seed","sameUnit":"allow",
    "placementRule":"band","placementScope":2,"tieMode":"playoff"}')
) formats(fmt, format_order, settings)
cross join (values
  (1, 'missing key', '{}'::jsonb, true),
  (2, 'zero', '{"forfeitLoseScore":0}', true),
  (3, 'one below target with no win override', '{"forfeitLoseScore":12}', true),
  (4, 'equal to target with no win override', '{"forfeitLoseScore":13}', false),
  (5, 'above target', '{"forfeitLoseScore":14}', false),
  (6, 'negative', '{"forfeitLoseScore":-1}', false),
  (7, 'fractional', '{"forfeitLoseScore":2.5}', false),
  (8, 'string', '{"forfeitLoseScore":"3"}', false),
  (9, 'null', '{"forfeitLoseScore":null}', false),
  (10, 'boolean', '{"forfeitLoseScore":true}', false),
  (11, 'one below configured win', '{"forfeitWinScore":7,"forfeitLoseScore":6}', true),
  (12, 'equal to configured win', '{"forfeitWinScore":7,"forfeitLoseScore":7}', false),
  (13, 'one below integral decimal win', '{"forfeitWinScore":7.0,"forfeitLoseScore":6}', true),
  (14, 'equal to integral decimal win', '{"forfeitWinScore":7.0,"forfeitLoseScore":7}', false)
) scores(case_order, label, extra, valid);

select is(private.stage_structure_change_config_valid_v1(fmt, config, false, 8), valid,
  'D2 structure validator: ' || fmt || ' / ' || label)
from config_cases order by format_order, case_order;

create function pg_temp.replace_plan(fmt text, config jsonb) returns text language plpgsql as $$
begin
  perform set_config('private.schedule_revision_markers', '', true);
  return public.replace_division_stage_plan_v1(
    pg_temp.fixture_id(10), pg_temp.fixture_id(11),
    (select schedule_revision from public.tournaments where id = pg_temp.fixture_id(10)),
    jsonb_build_object('version', 1, 'stages', jsonb_build_array(
      jsonb_build_object('existing_stage_id', pg_temp.fixture_id(12), 'name', 'Group', 'format', fmt, 'config', config),
      jsonb_build_object('existing_stage_id', pg_temp.fixture_id(13), 'name', 'Final', 'format', 'single_elim',
        'config', pg_temp.stage_config('single_elim', '{"placementScope":2,"advanceCount":null}'))
    ))
  )->>'code';
end;
$$;

select pg_temp.set_user(1);
grant select on config_cases to authenticated;
set local role authenticated;
select is(pg_temp.replace_plan(fmt, config), case when valid then 'applied' else 'invalid_payload' end,
  'D2 replace stage plan: ' || fmt || ' / ' || label)
from config_cases order by format_order, case_order;
reset role;

create function pg_temp.update_config(config jsonb) returns jsonb language plpgsql as $$
begin
  perform set_config('private.schedule_revision_markers', '', true);
  return public.update_stage_v1(
    pg_temp.fixture_id(10), pg_temp.fixture_id(11), pg_temp.fixture_id(12),
    (select schedule_revision from public.tournaments where id = pg_temp.fixture_id(10)),
    'Group', 'round_robin', config
  );
end;
$$;

set local role authenticated;
select is(pg_temp.update_config(pg_temp.stage_config('round_robin',
  '{"groupCount":1,"forfeitWinScore":7.0,"forfeitLoseScore":6}')) -> 'ok', 'true'::jsonb,
  'D2 update_stage_v1 accepts a legal score with an integral decimal win override');
select is((select config -> 'forfeitLoseScore' from public.stages where id = pg_temp.fixture_id(12)),
  '6'::jsonb, 'D2 RPC write can be read back');
reset role;

update public.stages
set config = pg_temp.stage_config('round_robin', '{"groupCount":1,"forfeitLoseScore":12}')
where id = pg_temp.fixture_id(12);
select is((select config -> 'forfeitLoseScore' from public.stages where id = pg_temp.fixture_id(12)),
  '12'::jsonb, 'D2 direct UPDATE writes a legal value with the target as the bound');

create temporary table bad_stage_configs as
select case_order, label, ('{"format":"round_robin","groupCount":1,
  "time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'::jsonb || settings) as config
from (values
  (1, 'negative loser', '{"pointsToWin":13,"forfeitLoseScore":-1}'::jsonb),
  (2, 'fractional loser', '{"pointsToWin":13,"forfeitLoseScore":2.5}'),
  (3, 'string loser', '{"pointsToWin":13,"forfeitLoseScore":"x"}'),
  (4, 'loser equals win', '{"pointsToWin":13,"forfeitWinScore":7,"forfeitLoseScore":7}'),
  (5, 'missing target', '{"forfeitLoseScore":0}'),
  (6, 'zero target', '{"pointsToWin":0,"forfeitLoseScore":0}'),
  (7, 'string target', '{"pointsToWin":"13","forfeitLoseScore":0}'),
  (8, 'above maximum target', '{"pointsToWin":100,"forfeitLoseScore":0}'),
  (9, 'zero win', '{"pointsToWin":13,"forfeitWinScore":0,"forfeitLoseScore":0}'),
  (10, 'fractional win', '{"pointsToWin":13,"forfeitWinScore":2.5,"forfeitLoseScore":0}'),
  (11, 'win above target', '{"pointsToWin":13,"forfeitWinScore":14,"forfeitLoseScore":0}')
) as cases(case_order, label, settings);

grant select on bad_stage_configs to authenticated;
set local role authenticated;
select throws_ok(format('select pg_temp.update_config(%L::jsonb)', config),
  '22023', 'invalid stage forfeit lose score', 'D2 update_stage_v1 rejects ' || label)
from bad_stage_configs order by case_order;
reset role;

select throws_ok(format('update public.stages set config = %L::jsonb where id = pg_temp.fixture_id(12)', config),
  '22023', 'invalid stage forfeit lose score', 'D2 direct UPDATE rejects ' || label)
from bad_stage_configs order by case_order;

set local role authenticated;
select throws_ok($$
  insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
  values (pg_temp.fixture_id(14), pg_temp.fixture_id(10), pg_temp.fixture_id(11), 3, 'Guarded', 'round_robin',
    pg_temp.stage_config('round_robin', '{"groupCount":1,"forfeitLoseScore":-1}'))
$$, '22023', 'invalid stage forfeit lose score', 'D2 guard rejects direct INSERT from authenticated');
select lives_ok($$
  insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
  values (pg_temp.fixture_id(14), pg_temp.fixture_id(10), pg_temp.fixture_id(11), 3, 'Guarded', 'round_robin',
    pg_temp.stage_config('round_robin', '{"groupCount":1,"forfeitLoseScore":4}'))
$$, 'D2 guard accepts direct INSERT with a legal value');
select is(pg_temp.update_config(pg_temp.stage_config('round_robin',
  '{"groupCount":1,"forfeitWinScore":0}')) -> 'ok', 'true'::jsonb,
  'D2 RPC write without the new key retains existing behavior');
reset role;

select lives_ok($$
  update public.stages set config = config - 'pointsToWin' where id = pg_temp.fixture_id(12)
$$, 'D2 direct UPDATE without the new key retains existing behavior');

-- D3: run each table row on its own pending match in the published tournament.
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
values (pg_temp.fixture_id(22), pg_temp.fixture_id(20), pg_temp.fixture_id(21), 1, 'Pools', 'round_robin',
  pg_temp.stage_config('round_robin', '{"groupCount":1,"advanceCount":null}'));
insert into public.teams(id, tournament_id, division_id, name, team_no)
select pg_temp.fixture_id(200 + n), pg_temp.fixture_id(20), pg_temp.fixture_id(21), 'Team ' || n, n
from generate_series(1, 40) n;
insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select pg_temp.fixture_id(20), pg_temp.fixture_id(21), pg_temp.fixture_id(22), pg_temp.fixture_id(200 + n), 1, n
from generate_series(1, 40) n;
insert into public.matches(id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, status)
select pg_temp.fixture_id(300 + n), pg_temp.fixture_id(20), pg_temp.fixture_id(21), pg_temp.fixture_id(22),
  'rr:g1:r1:m' || n, 1, 1, pg_temp.fixture_id(199 + 2 * n), pg_temp.fixture_id(200 + 2 * n), 'pending'
from generate_series(1, 20) n;

-- The fixtures model an already published event without using the scheduling UI.
set local session_replication_role = replica;
update public.tournaments set published_at = now(), is_public = true where id = pg_temp.fixture_id(20);
set local session_replication_role = origin;

create function pg_temp.score_payload(n integer, score jsonb) returns jsonb language sql stable as $$
  select jsonb_build_object('version', 1, 'target', jsonb_build_object(
    'expected', jsonb_build_object('id', id, 'tournament_id', tournament_id, 'division_id', division_id,
      'stage_id', stage_id, 'match_key', match_key, 'team_a_id', team_a_id, 'team_b_id', team_b_id,
      'score_a', score_a, 'score_b', score_b, 'end_scores', end_scores,
      'status', status, 'actual_started_at', actual_started_at),
    'next', jsonb_build_object('status', 'done', 'end_scores', null) || score))
  from public.matches where id = pg_temp.fixture_id(300 + n);
$$;

create temporary table score_cases(n, label, side, score, expected_score) as values
  (1, 'legacy 0:13', 'a', '{"score_a":0,"score_b":13}'::jsonb, '0:13'),
  (2, 'A forfeits 3:7', 'a', '{"score_a":3,"score_b":7}', '3:7'),
  (3, 'B forfeits 7:3', 'b', '{"score_a":7,"score_b":3}', '7:3'),
  (4, 'integral decimal winner', 'a', '{"score_a":3,"score_b":7.0}', '3:7'),
  (5, 'tied score', 'a', '{"score_a":7,"score_b":7}', null),
  (6, 'side has the larger score', 'a', '{"score_a":8,"score_b":7}', null),
  (7, 'integral decimal tie', 'a', '{"score_a":7.0,"score_b":7}', null),
  (8, 'fractional loser', 'a', '{"score_a":2.5,"score_b":7}', null),
  (9, 'string loser', 'a', '{"score_a":"3","score_b":7}', null),
  (10, 'winner outside integer range', 'a', '{"score_a":3,"score_b":1e400}', null),
  (11, 'null loser', 'a', '{"score_a":null,"score_b":7}', null),
  (12, 'missing loser', 'a', '{"score_b":7}', null),
  (13, 'object loser', 'a', '{"score_a":{},"score_b":7}', null),
  (14, 'array root', 'a', null, null),
  (15, 'invalid side', 'c', '{"score_a":3,"score_b":7}', null),
  (16, 'negative loser rejected by v2', 'a', '{"score_a":-1,"score_b":7}', null);

create temporary table score_inputs as
select n, side, case when n = 14 then '[]'::jsonb else pg_temp.score_payload(n, score) end as payload
from score_cases
union all
select 17, 'b', pg_temp.score_payload(17, '{"score_a":7,"score_b":3}')
union all
select 18, 'b', pg_temp.score_payload(18, '{"score_a":7,"score_b":3}')
union all
select 19, 'a', jsonb_set(pg_temp.score_payload(19, '{"score_a":3,"score_b":7}'),
  '{target,expected,match_key}', '"stale-key"')
union all
select 20, 'b', pg_temp.score_payload(20, '{"score_a":7,"score_b":3}');

create temporary table score_results(n integer primary key, result jsonb);
grant select on score_inputs to authenticated;
grant insert on score_results to authenticated;
select pg_temp.set_user(1);
set local role authenticated;
do $$
declare
  input record;
begin
  for input in select * from score_inputs where n <= 16 order by n loop
    perform set_config('private.schedule_revision_markers', '', true);
    insert into score_results values
      (input.n, public.forfeit_match_v1(pg_temp.fixture_id(20), input.payload, input.side));
  end loop;

  perform set_config('private.schedule_revision_markers', '', true);
  insert into score_results
  select n, public.correct_match_score_v2(pg_temp.fixture_id(20), payload)
  from score_inputs where n = 17;

  perform pg_temp.set_user(2);
  insert into score_results
  select n, public.forfeit_match_v1(pg_temp.fixture_id(20), payload, side)
  from score_inputs where n = 18;

  perform pg_temp.set_user(1);
  insert into score_results
  select n, public.forfeit_match_v1(pg_temp.fixture_id(20), payload, side)
  from score_inputs where n = 19;
  -- This deliberately remains in the same SQL statement and transaction as the stale call.
  insert into score_results
  select n, public.correct_match_score_v2(pg_temp.fixture_id(20), payload)
  from score_inputs where n = 20;
end;
$$;
reset role;

select is(result ->> 'code', case when expected_score is null then 'invalid_payload' else 'applied' end,
  format('D3 row %s: %s', n, label))
from score_cases join score_results using (n) order by n;
select is((select result -> 'ok' from score_results where n = 16), 'false'::jsonb,
  'D3 row 16: negative losing score reports ok:false');

select is(
  (select jsonb_build_array(score_a, score_b, status) from public.matches where id = pg_temp.fixture_id(300 + n)),
  case when expected_score is null then '[null,null,"pending"]'::jsonb
    else jsonb_build_array(split_part(expected_score, ':', 1)::int, split_part(expected_score, ':', 2)::int, 'done') end,
  format('D3 row %s: stored match state', n))
from score_cases order by n;
select is(
  (select coalesce(jsonb_agg(jsonb_build_array(action, detail ->> 'side') order by id), '[]'::jsonb)
   from public.operation_log where match_id = pg_temp.fixture_id(300 + n)),
  case when expected_score is null then '[]'::jsonb else jsonb_build_array(jsonb_build_array('forfeit', side)) end,
  format('D3 row %s: exact operation log', n))
from score_cases order by n;

select is(result ->> 'code', expected, 'D3 ' || label)
from score_results join (values
  (17, 'applied', 'ordinary 7:3 score is accepted by v2'),
  (18, 'not_owner', 'authenticated non-owner cannot record a forfeit'),
  (19, 'stale_target', 'stale expected state is rejected by v2'),
  (20, 'applied', 'ordinary score immediately after the stale target is accepted')
) as special(n, expected, label) using (n)
order by n;
select is(
  (select jsonb_agg(jsonb_build_array(score_a, score_b, status) order by id) from public.matches
   where id in (pg_temp.fixture_id(318), pg_temp.fixture_id(319))),
  '[[null,null,"pending"],[null,null,"pending"]]'::jsonb, 'D3 non-owner and stale calls leave matches unchanged');
select is(
  (select jsonb_agg(jsonb_build_array(match_id, action, detail ->> 'side') order by match_id, id)
   from public.operation_log where match_id between pg_temp.fixture_id(317) and pg_temp.fixture_id(320)),
  jsonb_build_array(jsonb_build_array(pg_temp.fixture_id(317), 'score', null),
    jsonb_build_array(pg_temp.fixture_id(320), 'score', null)),
  'D3 only the two ordinary scores are logged, without a side');
select ok(not has_function_privilege('anon', 'public.forfeit_match_v1(uuid,jsonb,text)', 'EXECUTE'),
  'D3 anon cannot execute the forfeit RPC');

-- D4: test the read boundary with synthetic legacy and malformed configs.
insert into public.tournament_rules(tournament_id) values (pg_temp.fixture_id(30));
set local session_replication_role = replica;
update public.tournaments set published_at = now(), is_public = true where id = pg_temp.fixture_id(30);
insert into public.stages(tournament_id, division_id, stage_order, name, format, config)
select pg_temp.fixture_id(30), pg_temp.fixture_id(31), stage_order, label, 'round_robin',
  pg_temp.stage_config('round_robin', '{"groupCount":1,"advanceCount":null,"forfeitWinScore":7,
    "internalValue":{"nested":1}}'::jsonb || extra)
from (values
  (1, 'Absent', '{}'::jsonb),
  (2, 'Numeric', '{"forfeitLoseScore":3}'),
  (3, 'String', '{"forfeitLoseScore":"3"}'),
  (4, 'Null', '{"forfeitLoseScore":null}'),
  (5, 'Object', '{"forfeitLoseScore":{"nested":3}}'),
  (6, 'Out of range', '{"forfeitLoseScore":99}')
) as rules_cases(stage_order, label, extra);
set local session_replication_role = origin;
update public.tournament_rules set published_at = now() where tournament_id = pg_temp.fixture_id(30);

set local role anon;
select is(public.get_public_rules_v1('forfeit-lose-rules') #> '{divisions,0,stages,0,config}',
  '{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":null,"forfeitWinScore":7,
    "time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'::jsonb,
  'D4 absent key keeps the legacy config projection');
select is(stage -> 'config' -> 'forfeitLoseScore', expected,
  'D4 public projection: ' || (stage ->> 'name'))
from jsonb_array_elements(public.get_public_rules_v1('forfeit-lose-rules') #> '{divisions,0,stages}')
  as stages(stage)
join (values (2, '3'::jsonb), (3, null), (4, null), (5, null), (6, '99')) as projected(stage_order, expected)
  on (stage ->> 'stageOrder')::integer = projected.stage_order
order by projected.stage_order;
reset role;
select ok(has_function_privilege(role, 'public.get_public_rules_v1(text)', 'EXECUTE'),
  'D4 ' || role || ' can execute the public rules RPC')
from unnest(array['anon', 'authenticated']) as roles(role);

update public.tournament_rules set published_at = null where tournament_id = pg_temp.fixture_id(30);
set local role anon;
select is(public.get_public_rules_v1('forfeit-lose-rules'), null::jsonb,
  'D4 anon cannot see stages or other rules while the rules are unpublished');
reset role;

select * from finish();
rollback;
