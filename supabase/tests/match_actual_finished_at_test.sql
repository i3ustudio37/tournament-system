begin;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('f511c000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

-- As in the scoring tests, each call represents a separate request.
create function pg_temp.request() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.id(1)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.id(1), 'role', 'authenticated')::text, true);
  perform set_config('private.schedule_revision_markers', '', true);
end;
$$;

create function pg_temp.expected(n integer) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', id, 'tournament_id', tournament_id, 'division_id', division_id, 'stage_id', stage_id,
    'match_key', match_key, 'team_a_id', team_a_id, 'team_b_id', team_b_id,
    'score_a', score_a, 'score_b', score_b, 'end_scores', end_scores,
    'status', status, 'actual_started_at', actual_started_at)
  from public.matches where id = pg_temp.id(n);
$$;

create function pg_temp.score(n integer, a integer, b integer, next_status text default 'done') returns jsonb language sql stable as $$
  select jsonb_build_object('version', 1, 'target', jsonb_build_object(
    'expected', pg_temp.expected(n),
    'next', jsonb_build_object('score_a', a, 'score_b', b, 'end_scores', null, 'status', next_status)));
$$;

create function pg_temp.revision() returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.id(10);
$$;

insert into auth.users(id, email) values (pg_temp.id(1), 's1c-owner@example.test');
insert into public.tournaments(id, owner_id, name, public_slug)
values (pg_temp.id(10), pg_temp.id(1), 'S1c fixture', 's1c-finish-test');
insert into public.divisions(id, tournament_id, name, division_order)
values (pg_temp.id(20), pg_temp.id(10), 'Open', 1);
insert into public.teams(id, tournament_id, division_id, name, team_no)
select pg_temp.id(100+n), pg_temp.id(10), pg_temp.id(20), 'Team '||n, n from generate_series(1,6)n;
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
values (pg_temp.id(30), pg_temp.id(10), pg_temp.id(20), 1, 'Round robin', 'round_robin',
  '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
values (pg_temp.id(31), pg_temp.id(10), pg_temp.id(20), 2, 'Final', 'single_elim',
  '{"format":"single_elim","placementScope":2,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, seed_in_stage)
values (pg_temp.id(10),pg_temp.id(20),pg_temp.id(31),pg_temp.id(105),1),
       (pg_temp.id(10),pg_temp.id(20),pg_temp.id(31),pg_temp.id(106),2);
insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select pg_temp.id(10), pg_temp.id(20), pg_temp.id(30), pg_temp.id(100+n), 1, n from generate_series(1,6)n;
insert into public.courts(tournament_id, court_no) values (pg_temp.id(10), 1);
insert into public.matches(id, tournament_id, division_id, stage_id, match_key, round_no, group_no, match_no,
  team_a_id, team_b_id, court_no, score_a, score_b, status, actual_started_at)
select pg_temp.id(200+n), pg_temp.id(10), pg_temp.id(20), pg_temp.id(30), 'rr:g1:r'||n||':m1', n, 1, n,
  pg_temp.id(a), pg_temp.id(b), 1, sa, sb, state::public.match_status,
  case when started then now()-interval '30 minutes' end
from (values (1,101,102,null::integer,null::integer,'pending',false),
 (2,103,104,0,0,'playing',true), (3,105,106,null,null,'pending',false),
 (4,101,103,null,null,'pending',false), (5,102,104,13,7,'done',true),
 (6,101,104,0,0,'playing',true)) fixture(n,a,b,sa,sb,state,started);

insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,
  court_no,score_a,score_b,status,actual_started_at)
values(pg_temp.id(207),pg_temp.id(10),pg_temp.id(20),pg_temp.id(31),'se:r1:m1',1,7,pg_temp.id(105),pg_temp.id(106),
  1,0,0,'playing',now()-interval '30 minutes');
set local session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id=pg_temp.id(10);
set local session_replication_role=origin;

select col_type_is('public','matches','actual_finished_at','timestamp with time zone','finish time is a timestamptz');
select col_is_null('public','matches','actual_finished_at','finish time is nullable');
select col_hasnt_default('public','matches','actual_finished_at','finish time has no default');
select has_trigger('public','matches','matches_actual_finished_at','row trigger is installed');
select ok((select not prosecdef and pg_get_userbyid(proowner)='postgres' and proconfig=array['search_path=""']
  from pg_proc where oid='private.set_match_actual_finished_at()'::regprocedure),
  'private trigger uses invoker rights, postgres ownership and an empty search path');
select ok(not has_function_privilege(r,'private.set_match_actual_finished_at()','execute'), r||' has no direct EXECUTE')
from (values ('anon'),('authenticated'),('service_role')) roles(r);
select ok(not exists(select from pg_proc p cross join lateral aclexplode(p.proacl) acl
  where p.oid='private.set_match_actual_finished_at()'::regprocedure and acl.grantee=0), 'PUBLIC has no EXECUTE');
select ok(not has_column_privilege('anon','public.matches','actual_finished_at','select'), 'anon cannot read the new column');
select ok(has_column_privilege('authenticated','public.matches','actual_finished_at','select'), 'authenticated can SELECT subject to owner RLS');
select ok(not has_column_privilege('authenticated','public.matches','actual_finished_at','insert,update'), 'authenticated cannot write the new column');
set local role authenticated;
select throws_ok('select private.set_match_actual_finished_at()', '42501', null, 'authenticated cannot invoke the trigger directly');
reset role;

create function pg_temp.finished(n integer) returns timestamptz language sql stable as $$
  select actual_finished_at from public.matches where id=pg_temp.id(n);
$$;
select is(pg_temp.finished(205), null::timestamptz, 'a pre-existing finished match has no backfill');
select pg_temp.request();
select is(public.set_match_start_v2(pg_temp.id(10),jsonb_build_object('version',1,'action','start','expected',pg_temp.expected(201)))->>'code',
  'applied', 'start via normal scoring RPC');
select is(pg_temp.finished(201), null::timestamptz, 'starting does not set the finish time');

select pg_temp.request();
select is(public.correct_match_score_v2(pg_temp.id(10),pg_temp.score(201,13,5))->>'code','applied','normal score RPC finalizes');
select is(pg_temp.finished(201), now(), 'first score after start records the transaction clock');
select pg_temp.request();
select is(public.correct_match_score_v2(pg_temp.id(10),pg_temp.score(201,13,6))->>'code','applied','score RPC corrects a finished result');
update public.matches set actual_finished_at='2000-01-01 UTC' where id=pg_temp.id(201);
select is(pg_temp.finished(201), now(), 'done to done ignores a supplied replacement timestamp');
update public.matches set actual_finished_at=null where id=pg_temp.id(201);
select is(pg_temp.finished(201), now(), 'done to done retains the original timestamp even when supplied null');

select pg_temp.request();
select is(public.forfeit_match_v1(pg_temp.id(10),pg_temp.score(202,13,0),'b')->>'code','applied','playing forfeit accepted');
select is(pg_temp.finished(202), now(), 'forfeit after start records finish time');
select pg_temp.request();
select is(public.forfeit_match_v1(pg_temp.id(10),pg_temp.score(203,13,0),'b')->>'code','applied','unstarted forfeit accepted');
select is(pg_temp.finished(203), null::timestamptz, 'unstarted forfeit has no finish time');
select pg_temp.request();
select is(public.correct_match_score_v2(pg_temp.id(10),pg_temp.score(204,13,7))->>'code','applied','backfilled score accepted');
select is(pg_temp.finished(204), null::timestamptz, 'backfilled score without a start has no finish time');
update public.matches set actual_finished_at='2000-01-01 UTC' where id=pg_temp.id(204);
select is(pg_temp.finished(204), null::timestamptz, 'a custom finish cannot turn backfill into a recorded finish');

select pg_temp.request();
select is(public.correct_match_score_v2(pg_temp.id(10),pg_temp.score(201,13,6,'playing'))->>'code','applied','undo_score reopens a match');
select ok(exists(select from public.operation_log where match_id=pg_temp.id(201) and action='undo_score'), 'the RPC logged undo_score');
select is(pg_temp.finished(201), null::timestamptz, 'reopening clears finish time');
update public.matches set status='done', score_a=13, score_b=6, actual_finished_at='2000-01-01 UTC' where id=pg_temp.id(201);
select is(pg_temp.finished(201), now(), 'finishing again uses the clock and discards the supplied time');

update public.matches set status='done',score_a=13,score_b=5 where id=pg_temp.id(207);
select is(pg_temp.finished(207), now(), 'elimination result records a finish before voiding');
select pg_temp.request();
select is(public.void_match_result_v1(pg_temp.id(10),pg_temp.id(207),pg_temp.expected(207),pg_temp.revision())->>'code',
  'applied', 'void_match_result RPC applied');
select is(pg_temp.finished(207), null::timestamptz, 'voiding clears finish time');

create function pg_temp.finish_then_rollback() returns timestamptz language plpgsql as $$
declare written timestamptz;
begin
  update public.matches set status='done', score_a=13, score_b=5
    where id=pg_temp.id(206) returning actual_finished_at into written;
  raise sqlstate 'J0001';
exception when sqlstate 'J0001' then
  return written;
end; $$;
select is(pg_temp.finish_then_rollback(), now(), 'finish time is visible before rolling back');
select is(pg_temp.finished(206), null::timestamptz, 'rolling back a finish leaves no timestamp');
update public.matches set actual_finished_at=now() where id=pg_temp.id(206);
select is(pg_temp.finished(206), null::timestamptz, 'direct edits while playing do not set finish time');
select * from finish();
rollback;
