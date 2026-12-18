begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.cycle_id(n integer) returns uuid language sql immutable as $$
  select ('cc120000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

create function pg_temp.cycle_config(stage_format text, settings jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('format', stage_format, 'pointsToWin', 13, 'advanceCount', null,
    'time', '{"mode":"timed","minutes":30,"bufferMinutes":5}'::jsonb) || settings;
$$;

create function pg_temp.cycle_request() returns void language sql as $$
  select set_config('request.jwt.claims',
    jsonb_build_object('sub', pg_temp.cycle_id(1), 'role', 'authenticated')::text, true);
$$;

insert into auth.users(id, email) values (pg_temp.cycle_id(1), 'rr-cycles@example.test');
insert into public.tournaments(id, owner_id, name, public_slug)
values (pg_temp.cycle_id(2), pg_temp.cycle_id(1), 'Cycle writes', 'rr-cycle-writes');
insert into public.divisions(id, tournament_id, name, division_order)
select pg_temp.cycle_id(10+n), pg_temp.cycle_id(2), 'Write path ' || n, n
from generate_series(1,5) n;
insert into public.teams(id, tournament_id, division_id, name, team_no)
select pg_temp.cycle_id(100+d*10+n), pg_temp.cycle_id(2), pg_temp.cycle_id(10+d), 'Team ' || n, n
from generate_series(4,5) d cross join generate_series(1,6) n;
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.cycle_id(20+n), pg_temp.cycle_id(2), pg_temp.cycle_id(10+n), 1, 'Group', 'round_robin',
  pg_temp.cycle_config('round_robin', '{"groupCount":1,"advanceCount":2}')
from (values (1),(3),(4),(5)) d(n);
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.cycle_id(30+n), pg_temp.cycle_id(2), pg_temp.cycle_id(10+n), 2, 'Final', 'single_elim',
  pg_temp.cycle_config('single_elim', '{"placementScope":2}')
from (values (4),(5)) d(n);

-- E1. The expected upper bound is independent of the function under test.
create temporary table cycle_limits as select 4 as max_count;
-- JSONB preserves numeric scale but normalizes exponent notation on input.
create temporary table cycle_spellings as
select spelling.*
from (values (1, '2.0', '2.0', 2), (2, '2e0', '2', 2), (3, '4.000', '4.000', 4))
  spelling(id, literal, stored_text, canonical)
cross join cycle_limits
where spelling.canonical <= cycle_limits.max_count;
create temporary table cycle_formats as
select fmt::public.stage_format as fmt, pg_temp.cycle_config(fmt, settings) as config
from (values
  ('round_robin', '{"groupCount":1,"advanceCount":2,"allowDraws":false,"tiebreakRule":"diff-v1","groupMethod":"random","sameUnit":"allow"}'::jsonb),
  ('swiss', '{"roundCount":3,"advanceCount":2,"pairingRule":"avoid-v1"}'),
  ('single_elim', '{"placementScope":2,"advanceCount":2,"tieMode":"playoff"}'),
  ('double_elim', '{"grandFinal":"reset","placementScope":2,"advanceCount":2}'),
  ('group_double_elim', '{"groupCount":2,"groupMethod":"seed","sameUnit":"allow","placementRule":"band","placementScope":2,"tieMode":"playoff","advanceCount":2}')
) formats(fmt, settings);
create temporary table cycle_cases (
  id integer generated always as identity, fmt public.stage_format, label text,
  config jsonb, valid boolean, direct_validator boolean,
  rpc_update text, direct_insert text, direct_update text, stage_plan text, structure_rpc text
);
insert into cycle_cases(fmt, label, config, valid)
select fmt, fmt || ' missing key', config, true from cycle_formats order by fmt;
insert into cycle_cases(fmt, label, config, valid)
select fmt, fmt || ' ' || candidate::text,
  config || jsonb_build_object('cycleCount', candidate),
  fmt = 'round_robin' and valid
from cycle_formats
cross join (
  select to_jsonb(n) as candidate, true as valid
  from cycle_limits cross join lateral generate_series(1, max_count) n
  union all
  select to_jsonb(max_count + 1), false from cycle_limits
  union all
  select candidate, false from (values ('0'::jsonb), ('-1'), ('2.5'), ('"2"'), ('null'), ('true'), ('[2]')) bad(candidate)
) inputs
where fmt = 'round_robin' or candidate in ('1'::jsonb, '2'::jsonb)
order by fmt, candidate;
insert into cycle_cases(fmt, label, config, valid)
select fmt, 'round_robin spelling ' || literal,
  config || ('{"cycleCount":' || literal || '}')::jsonb, true
from cycle_formats cross join cycle_spellings
where fmt = 'round_robin'
order by cycle_spellings.id;

create function pg_temp.cycle_try(statement text) returns text language plpgsql as $$
declare result text;
begin
  execute statement into result;
  return coalesce(result, 'no result');
exception when sqlstate '22023' then
  return sqlstate || ' ' || sqlerrm;
end;
$$;

create function pg_temp.cycle_revision() returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.cycle_id(2);
$$;

create function pg_temp.cycle_update(fmt text, config jsonb, p_stage integer default 21) returns jsonb language plpgsql as $$
begin
  -- Each call represents a separate request within the rollback test.
  perform set_config('private.schedule_revision_markers', '', true);
  return public.update_stage_v1(pg_temp.cycle_id(2), pg_temp.cycle_id(11), pg_temp.cycle_id(p_stage),
    pg_temp.cycle_revision(), 'Group', fmt, config);
end;
$$;

create function pg_temp.cycle_replace(fmt text, config jsonb) returns jsonb language plpgsql as $$
begin
  perform set_config('private.schedule_revision_markers', '', true);
  return public.replace_division_stage_plan_v1(pg_temp.cycle_id(2), pg_temp.cycle_id(14), pg_temp.cycle_revision(),
    jsonb_build_object('version', 1, 'stages', jsonb_build_array(
      jsonb_build_object('existing_stage_id', pg_temp.cycle_id(24), 'name', 'Group', 'format', fmt, 'config', config),
      jsonb_build_object('existing_stage_id', pg_temp.cycle_id(34), 'name', 'Final', 'format', 'single_elim',
        'config', pg_temp.cycle_config('single_elim', '{"placementScope":2}')))));
end;
$$;

create function pg_temp.cycle_change(fmt text, config jsonb) returns jsonb language plpgsql as $$
begin
  perform set_config('private.schedule_revision_markers', '', true);
  return public.change_stage_structure(pg_temp.cycle_id(2), pg_temp.cycle_id(15), pg_temp.cycle_id(25),
    pg_temp.cycle_revision(), jsonb_build_object('format', fmt, 'config', config));
end;
$$;

select ok(prosecdef and proconfig @> array['search_path=""'], 'E1 trigger is SECURITY DEFINER with empty search_path')
from pg_proc where oid = 'private.guard_stage_cycle_count_v1()'::regprocedure;
select ok(case when role_name = 'PUBLIC' then not exists (
    select 1 from aclexplode(coalesce(proc.proacl, acldefault('f', proc.proowner))) acl
    where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
  ) else not has_function_privilege(role_name, proc.oid, 'EXECUTE') end,
  'F4 ' || signature::text || ' has no EXECUTE for ' || role_name)
from (values ('private.guard_stage_cycle_count_v1()'::regprocedure),
             ('private.stage_cycle_count_max_v1()'::regprocedure)) functions(signature)
join pg_proc proc on proc.oid = signature
cross join (values ('PUBLIC'), ('anon'), ('authenticated'), ('service_role')) roles(role_name)
order by signature::text, role_name;
select ok(not has_table_privilege('authenticated', 'public.stages', 'UPDATE')
  and not has_column_privilege('authenticated', 'public.stages', 'config', 'UPDATE'),
  'E1 direct UPDATE requires privileged test role');
update cycle_cases
set direct_validator = private.stage_structure_change_config_valid_v1(fmt::text, config, false, 6);

-- Direct UPDATE runs as postgres because authenticated has no UPDATE grant.
update cycle_cases set direct_update = pg_temp.cycle_try(format(
  'update public.stages set format = %L, config = %L where id = pg_temp.cycle_id(23) returning ''applied''', fmt, config));

select pg_temp.cycle_request();
grant select, update on cycle_cases to authenticated;
grant select on cycle_limits, cycle_spellings to authenticated;
set local role authenticated;
update cycle_cases set rpc_update = pg_temp.cycle_try(format(
  'select coalesce(result->>''code'', result->>''ok'', ''missing result'') from pg_temp.cycle_update(%L, %L) result', fmt, config));
update cycle_cases set direct_insert = pg_temp.cycle_try(format(
  'insert into public.stages(tournament_id, division_id, stage_order, name, format, config)
   values (pg_temp.cycle_id(2), pg_temp.cycle_id(12), %s, ''Direct'', %L, %L) returning ''applied''', id, fmt, config));
update cycle_cases set stage_plan = pg_temp.cycle_try(format(
  'select result->>''code'' from pg_temp.cycle_replace(%L, %L) result', fmt, config));
update cycle_cases set structure_rpc = pg_temp.cycle_try(format(
  'select coalesce(result->>''code'', result->>''ok'', ''missing result'') from pg_temp.cycle_change(%L, %L) result', fmt, config));
reset role;

select is(direct_validator, valid, 'E1 structure validator ' || label) from cycle_cases order by id;
select is(stage_plan, case when valid then 'applied' else 'invalid_payload' end,
  'E1 replace plan ' || label) from cycle_cases order by id;
select is(structure_rpc, case when valid then 'true' else 'invalid_payload' end,
  'E1 change structure ' || label) from cycle_cases order by id;
select is(stage_plan = 'applied', direct_validator, 'E1 whitelist parity ' || label) from cycle_cases order by id;
select is(rpc_update, case when valid then 'true' else '22023 invalid stage cycle count' end,
  'E1 update RPC ' || label) from cycle_cases order by id;
select is(direct_insert, case when valid then 'applied' else '22023 invalid stage cycle count' end,
  'E1 direct INSERT ' || label) from cycle_cases order by id;
select is(direct_update, case when valid then 'applied' else '22023 invalid stage cycle count' end,
  'E1 direct UPDATE ' || label) from cycle_cases order by id;
select is(stage.config ->> 'cycleCount', spelling.stored_text,
  'F4 INSERT persists JSONB representation of ' || spelling.literal)
from cycle_spellings spelling
join cycle_cases cases on cases.label = 'round_robin spelling ' || spelling.literal
left join public.stages stage on stage.division_id = pg_temp.cycle_id(12) and stage.stage_order = cases.id
order by spelling.id;

-- E2. Use two stages with different starting configurations. The scheduled
-- stage with a missing key also proves both directions of the default equivalence.
create function pg_temp.cycle_set(p_stage integer, p_count integer) returns jsonb language sql as $$
  select pg_temp.cycle_update('round_robin', pg_temp.cycle_config('round_robin',
      '{"groupCount":1,"advanceCount":2}'::jsonb ||
      case when p_count is null then '{}'::jsonb else jsonb_build_object('cycleCount', p_count) end), p_stage);
$$;
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
values (pg_temp.cycle_id(26), pg_temp.cycle_id(2), pg_temp.cycle_id(11), 2, 'Graph', 'round_robin',
  pg_temp.cycle_config('round_robin', '{"groupCount":1,"advanceCount":2}'));
set local role authenticated;
select is(pg_temp.cycle_set(21,null)->>'ok', 'true', 'E2 initialize missing cycleCount with no matches');
select is(pg_temp.cycle_set(26,2)->>'ok', 'true', 'E2 can add cycleCount before matches exist');
reset role;
insert into public.matches(tournament_id, division_id, stage_id, match_key, round_no, group_no)
select pg_temp.cycle_id(2), pg_temp.cycle_id(11), pg_temp.cycle_id(stage_id), 'rr:g1:r1:m1', 1, 1
from (values (21), (26)) stages(stage_id);
set local role authenticated;
select throws_ok('select pg_temp.cycle_set(21,2)', '55000', 'stage_graph_locked', 'E2 missing to 2 locks after schedule');
select throws_ok('select pg_temp.cycle_set(26,3)', '55000', 'stage_graph_locked', 'E2 2 to 3 locks after schedule')
from cycle_limits where max_count >= 3;
select throws_ok('select pg_temp.cycle_set(26,null)', '55000', 'stage_graph_locked', 'E2 2 to missing locks after schedule');
select is(pg_temp.cycle_set(21,1)->>'ok', 'true', 'E2 missing to 1 preserves the graph');
select is(pg_temp.cycle_set(21,null)->>'ok', 'true', 'E2 1 to missing preserves the graph');
reset role;

insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.cycle_id(50+id), pg_temp.cycle_id(2), pg_temp.cycle_id(11), 2+id, 'Numeric spelling', 'round_robin',
  pg_temp.cycle_config('round_robin', jsonb_build_object('groupCount',1,'advanceCount',2,'cycleCount',canonical))
from cycle_spellings;
insert into public.matches(tournament_id, division_id, stage_id, match_key, round_no, group_no)
select pg_temp.cycle_id(2), pg_temp.cycle_id(11), pg_temp.cycle_id(50+id), 'rr:g1:r1:m1', 1, 1
from cycle_spellings;
set local role authenticated;
select is(pg_temp.cycle_update('round_robin', pg_temp.cycle_config('round_robin',
    '{"groupCount":1,"advanceCount":2}'::jsonb || ('{"cycleCount":' || literal || '}')::jsonb), 50+id)->>'ok',
  'true', format('F4 %s is graph-equivalent to %s after scheduling', literal, canonical))
from cycle_spellings order by id;
reset role;
select is(stage.config ->> 'cycleCount', spelling.stored_text,
  'F4 scheduled stage persists JSONB representation of ' || spelling.literal)
from cycle_spellings spelling
left join public.stages stage on stage.id = pg_temp.cycle_id(50+spelling.id)
order by spelling.id;

-- E5. A scheduled three-team event uses an actual first-stage draw snapshot.
insert into public.tournaments(id, owner_id, name, public_slug)
values (pg_temp.cycle_id(500), pg_temp.cycle_id(1), 'Two-cycle event', 'rr-two-cycle-event');
insert into public.divisions(id, tournament_id, name, division_order)
values (pg_temp.cycle_id(501), pg_temp.cycle_id(500), 'Open', 1);
insert into public.event_days(id, tournament_id, day_date, day_order, start_minute, end_minute, breaks)
values (pg_temp.cycle_id(502), pg_temp.cycle_id(500), '2030-01-01', 1, 480, 1320, '[]');
insert into public.division_days(tournament_id, division_id, event_day_id)
values (pg_temp.cycle_id(500), pg_temp.cycle_id(501), pg_temp.cycle_id(502));
insert into public.courts(id, tournament_id, court_no, name)
values (pg_temp.cycle_id(503), pg_temp.cycle_id(500), 1, 'Court');
insert into public.division_courts(tournament_id, division_id, court_id, court_no)
values (pg_temp.cycle_id(500), pg_temp.cycle_id(501), pg_temp.cycle_id(503), 1);
insert into public.teams(id, tournament_id, division_id, name, team_no)
select pg_temp.cycle_id(510+n), pg_temp.cycle_id(500), pg_temp.cycle_id(501), chr(64+n), n
from generate_series(1,3) n;
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config) values
  (pg_temp.cycle_id(504), pg_temp.cycle_id(500), pg_temp.cycle_id(501), 1, 'Group', 'round_robin',
    pg_temp.cycle_config('round_robin', '{"groupCount":1,"groupMethod":"random","sameUnit":"allow","cycleCount":2,"advanceCount":2}')),
  (pg_temp.cycle_id(505), pg_temp.cycle_id(500), pg_temp.cycle_id(501), 2, 'Final', 'single_elim',
    pg_temp.cycle_config('single_elim', '{"placementScope":2}'));

create function pg_temp.event_rev() returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.cycle_id(500);
$$;
create function pg_temp.event_match(round_no integer, team_a integer, team_b integer) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'match_key', case when team_a is null then 'se:r1:m1' else 'rr:g1:r' || round_no || ':m1' end,
    'round_no', round_no, 'group_no', case when team_a is not null then 1 end,
    'team_a_id', case when team_a is not null then pg_temp.cycle_id(510+team_a) end,
    'team_b_id', case when team_b is not null then pg_temp.cycle_id(510+team_b) end,
    'court_no', 1, 'exact_time', true, 'conditional', false,
    'scheduled_at', to_char(timestamp '2030-01-01 08:00' +
      make_interval(mins => 35 * case when team_a is null then 6 else round_no - 1 end),
      'YYYY-MM-DD"T"HH24:MI:SS') || '+08:00',
    'match_no', case when team_a is null then 7 else round_no end);
$$;
create function pg_temp.event_schedule() returns jsonb language sql stable as $$
  select jsonb_build_object('version',1,'stages',jsonb_build_array(
    jsonb_build_object('stage_id', pg_temp.cycle_id(504), 'replace_entries',true,
      'entries',(select jsonb_agg(jsonb_build_object('team_id',pg_temp.cycle_id(510+n),'group_no',1,'seed_in_stage',n) order by n)
        from generate_series(1,3) n),
      'matches',(select jsonb_agg(pg_temp.event_match(n,a,b) order by n)
        from (values (1,2,3),(2,1,3),(3,1,2),(4,3,2),(5,3,1),(6,2,1)) seats(n,a,b)),
      'draw_snapshot',jsonb_build_object('version',1,'kind','groups','groupCount',1,'method','random','sameUnit','allow',
        'inputTeamIds',teams,'groups',jsonb_build_array(teams))),
    jsonb_build_object('stage_id',pg_temp.cycle_id(505),'replace_entries',false,
      'entries','[]'::jsonb,'matches',jsonb_build_array(pg_temp.event_match(1,null,null)))))
  from (select jsonb_agg(pg_temp.cycle_id(510+n) order by n) as teams from generate_series(1,3) n) input;
$$;
create function pg_temp.event_score(p_round integer, p_a integer, p_b integer, forfeiting text default null)
returns jsonb language plpgsql as $$
declare payload jsonb;
begin
  perform set_config('private.schedule_revision_markers', '', true);
  select jsonb_build_object('version',1,'target',jsonb_build_object(
    'expected',jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,
      'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,
      'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status,'actual_started_at',actual_started_at),
    'next',jsonb_build_object('score_a',p_a,'score_b',p_b,'end_scores',null,'status','done')))
  into strict payload from public.matches where stage_id = pg_temp.cycle_id(504) and round_no = p_round;
  if forfeiting is not null then
    return public.forfeit_match_v1(pg_temp.cycle_id(500), payload, forfeiting);
  end if;
  return public.correct_match_score_v2(pg_temp.cycle_id(500), payload);
end;
$$;
create function pg_temp.event_advance() returns jsonb language sql as $$
  select public.apply_advancement_v1(pg_temp.cycle_id(500), pg_temp.cycle_id(505), pg_temp.event_rev(),
    jsonb_build_array(jsonb_build_object('team_id',pg_temp.cycle_id(511),'group_no',null,'seed_in_stage',1),
      jsonb_build_object('team_id',pg_temp.cycle_id(512),'group_no',null,'seed_in_stage',2)),
    jsonb_build_array(jsonb_build_object('match_id', id,'team_a_id',pg_temp.cycle_id(511),'team_b_id',pg_temp.cycle_id(512))),null)
  from public.matches where stage_id = pg_temp.cycle_id(505);
$$;
select set_config('private.schedule_revision_markers', '', true);
set local role authenticated;
select is(public.persist_tournament_schedule(pg_temp.cycle_id(500), pg_temp.event_rev(), pg_temp.event_schedule())->>'ok',
  'true', 'E5 persisted a draw snapshot and a two-cycle schedule');
reset role;
select is((select snapshot from public.stage_draws where stage_id = pg_temp.cycle_id(504) and is_current),
  pg_temp.event_schedule() #> '{stages,0,draw_snapshot}', 'E5 stored draw snapshot matches input exactly');
select results_eq(
  $$select match_key from public.matches where stage_id = pg_temp.cycle_id(504) order by round_no$$,
  $$select 'rr:g1:r' || n || ':m1' from generate_series(1,6) n$$,
  'E5 each cycle retains distinct match keys');
select is((select array_agg(pair_matches order by pair_matches)
  from (select count(*) as pair_matches from public.matches where stage_id = pg_temp.cycle_id(504)
    group by least(team_a_id,team_b_id), greatest(team_a_id,team_b_id)) pairs), array[2,2,2]::bigint[],
  'E5 all three unordered pairs play twice');
select set_config('private.schedule_revision_markers', '', true);
set local role authenticated;
select is(public.publish_tournament(pg_temp.cycle_id(500), pg_temp.event_rev())->>'ok',
  'true', 'E5 published the scheduled tournament');
select is(pg_temp.event_score(1,13,7)->>'ok','true','E5 scored B-C in cycle one');
select is(pg_temp.event_score(3,13,9)->>'ok','true','E5 scored A-B in cycle one');
select is(pg_temp.event_score(4,7,13)->>'ok','true','E5 scored B-C in cycle two');
select is(pg_temp.event_score(6,9,13)->>'ok','true','E5 scored A-B in cycle two');
reset role;
set local role anon;
select results_eq(
  $$select match->>'match_key' from jsonb_array_elements(public.get_public_board_v1('rr-two-cycle-event')->'matches') match
    where match->>'stage_id' = pg_temp.cycle_id(504)::text order by (match->>'round_no')::integer$$,
  $$select 'rr:g1:r' || n || ':m1' from generate_series(1,6) n$$,
  'E5 anonymous public board returns all six round-robin matches');
reset role;
select set_config('private.schedule_revision_markers', '', true);
set local role authenticated;
select is(public.withdraw_team_v1(pg_temp.cycle_id(500), pg_temp.cycle_id(513), pg_temp.event_rev(), 2)->>'code',
  'ok', 'E5 withdrew C with two pending matches');
select is(pg_temp.event_score(2,13,0,'b')->>'ok','true','E5 applied C forfeit in cycle one');
select is(pg_temp.event_score(5,0,13,'a')->>'ok','true','E5 applied C forfeit in cycle two');
reset role;
select is((select count(*) from public.matches where stage_id = pg_temp.cycle_id(504) and status = 'done'),
  6::bigint, 'E5 all six results, including both forfeits, were retained');
select set_config('private.schedule_revision_markers', '', true);
set local role authenticated;
select is(pg_temp.event_advance()->>'ok','true','E5 submitted advancement from the two-cycle stage');
reset role;
select ok((select team_a_id = pg_temp.cycle_id(511) and team_b_id = pg_temp.cycle_id(512)
  from public.matches where stage_id = pg_temp.cycle_id(505)), 'E5 A and B occupy the final');

-- E6. The six scores per case are from plan section 13, in alphabetical
-- pair order within each cycle. The second cycle reverses the two seats.
create temporary table cycle_rank_scores(case_name text, scores integer[][]);
insert into cycle_rank_scores values
  ('K1', array[[13,5], [13,0], [13,0], [10,13], [13,0], [13,0]]),
  ('K2', array[[13,5], [13,10], [13,0], [10,13], [13,11], [13,0]]),
  ('K3', array[[13,8], [13,5], [13,5], [8,13], [13,5], [13,5]]),
  ('K4', array[[13,5], [10,13], [13,8], [13,5], [10,13], [13,8]]),
  ('K5', array[[13,5], [13,0], [13,0], [10,10], [12,13], [13,0]]);
create temporary table cycle_rank_cases as
select pg_temp.cycle_id(400 + row_number() over ()::integer) as stage_id,
  row_number() over ()::integer as stage_order, case_name, rule, scores,
  case case_name
    when 'K2' then case when rule like 'h2h-%' then '1:A;2:B;3:C' else '1:B;2:A;3:C' end
    when 'K3' then '1:A=B;3:C'
    when 'K4' then '1:A;2:C;3:B'
    when 'K5' then case when rule = 'ratio-v1' then '1:B;2:A;3:C' else '1:A;2:B;3:C' end
    else '1:A;2:B;3:C'
  end as expected
from cycle_rank_scores
cross join (values (null), ('diff-v1'), ('ratio-v1'), ('h2h-ratio-v1'), ('h2h-diff-v1')) rules(rule);

insert into public.divisions(id, tournament_id, name, division_order)
values (pg_temp.cycle_id(19), pg_temp.cycle_id(2), 'Rankings', 9);
insert into public.teams(id, tournament_id, division_id, name, team_no)
select pg_temp.cycle_id(900+n), pg_temp.cycle_id(2), pg_temp.cycle_id(19), chr(64+n), n
from generate_series(1,3) n;
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
select stage_id, pg_temp.cycle_id(2), pg_temp.cycle_id(19), stage_order, case_name, 'round_robin',
  pg_temp.cycle_config('round_robin', jsonb_build_object('groupCount', 1, 'cycleCount', 2, 'allowDraws', case_name = 'K5')
    || case when rule is null then '{}'::jsonb else jsonb_build_object('tiebreakRule',rule) end)
from cycle_rank_cases;
insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select pg_temp.cycle_id(2), pg_temp.cycle_id(19), stage_id, pg_temp.cycle_id(900+n), 1, n
from cycle_rank_cases cross join generate_series(1,3) n;
insert into public.matches(tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, score_a, score_b, court_no, status)
select pg_temp.cycle_id(2), pg_temp.cycle_id(19), stage_id, 'rr:g1:r' || n || ':m1', n, 1,
  pg_temp.cycle_id(900 + team_a), pg_temp.cycle_id(900 + team_b),
  scores[n][score_a_index], scores[n][score_b_index], 1, 'done'
from cycle_rank_cases
cross join (values (1,1,2,1,2), (2,1,3,1,2), (3,2,3,1,2),
                   (4,2,1,2,1), (5,3,1,2,1), (6,3,2,2,1)) seats(n,team_a,team_b,score_a_index,score_b_index);

create temporary table cycle_rank_results as
select case_name, rule, expected,
  private.score_stage_ranking_v1(stage_id, null, null, null, null, null) as result
from cycle_rank_cases;
create temporary table cycle_rank_actual as
select case_name, rule, expected, result->>'ok' as ok,
  (select string_agg(rank || ':' || teams, ';' order by rank)
   from (
     select (line->>'rank')::integer as rank, string_agg(team.name, '=' order by team.name) as teams
     from jsonb_array_elements(result->'ranking') line
     join public.teams team on team.id = (line->>'team_id')::uuid
     group by (line->>'rank')::integer
   ) blocks) as ranking,
  (select count(*) filter (where (line->>'tied')::boolean)
   from jsonb_array_elements(result->'ranking') line) as tied
from cycle_rank_results;
select is(ranking, expected,
  'E6 ' || case_name || ' ' || coalesce(rule, 'omitted (SQL diff-v1 default)'))
from cycle_rank_actual order by case_name, rule nulls first;
select ok(ok = 'true' and tied = case when case_name = 'K3' then 2 else 0 end,
  'E6 ties ' || case_name || ' ' || coalesce(rule, 'omitted'))
from cycle_rank_actual order by case_name, rule nulls first;

select * from finish();
rollback;
