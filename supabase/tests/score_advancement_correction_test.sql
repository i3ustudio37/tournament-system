-- Slice A F1: two groups feeding an already submitted final. No Docker needed
-- to author this suite; execute with the repository's Supabase pgTAP runner.
-- scripts/pgtap-rollback-run.sh \
--   supabase/test-fixtures/manual_ranking_cases.sql \
--   supabase/tests/score_advancement_correction_test.sql
begin;
select plan(124);
create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config('request.jwt.claims', pg_catalog.jsonb_build_object(
    'sub', p_user_id::text, 'role', 'authenticated')::text, true);
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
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

select ok(not has_function_privilege('authenticated',
 'private.atomic_score_stage_resolve_v1(uuid,uuid,integer,integer,jsonb,public.match_status,jsonb)','EXECUTE')
 and not has_function_privilege('anon',
 'private.score_stage_ranking_v1(uuid,uuid,integer,integer,jsonb,public.match_status)','EXECUTE')
 and not has_function_privilege('service_role','private.score_qualifiers_v1(uuid,jsonb)','EXECUTE'),
 'new score helpers remain internal');

insert into auth.users (id,email) values ('00000001-0000-4000-8000-00000000fa01','score-advance@example.test');
insert into public.tournaments (id,owner_id,name,public_slug) values ('00000002-0000-4000-8000-00000000fa01','00000001-0000-4000-8000-00000000fa01','Score advancement','score-advancement');
insert into public.divisions (id,tournament_id,name,division_order) values ('00000003-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','Open',1);
insert into public.teams (id,tournament_id,division_id,name,team_no) values ('00000010-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','A',1);
insert into public.teams (id,tournament_id,division_id,name,team_no) values ('00000011-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','B',2);
insert into public.teams (id,tournament_id,division_id,name,team_no) values ('00000012-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','C',3);
insert into public.teams (id,tournament_id,division_id,name,team_no) values ('00000013-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','D',4);
insert into public.teams (id,tournament_id,division_id,name,team_no) values ('00000014-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','E',5);
insert into public.teams (id,tournament_id,division_id,name,team_no) values ('00000015-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','F',6);
insert into public.stages (id,tournament_id,division_id,stage_order,name,format,config) values ('00000004-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01',1,'分組','round_robin','{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":2,"advanceCount":2,"tiebreakRule":"h2h-ratio-v1"}');
insert into public.stages (id,tournament_id,division_id,stage_order,name,format,config) values ('00000005-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01',2,'決賽','single_elim','{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"placementScope":2}');
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000010-0000-4000-8000-00000000fa01',1,1);
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01',1,2);
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000012-0000-4000-8000-00000000fa01',1,3);
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000013-0000-4000-8000-00000000fa01',2,4);
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01',2,5);
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000015-0000-4000-8000-00000000fa01',2,6);
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','00000010-0000-4000-8000-00000000fa01',null,1);
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','00000013-0000-4000-8000-00000000fa01',null,2);
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000020-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g1:r1:m1',1,1,'00000010-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000021-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g1:r2:m1',2,1,'00000011-0000-4000-8000-00000000fa01','00000012-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000022-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g1:r3:m1',3,1,'00000010-0000-4000-8000-00000000fa01','00000012-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000023-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g2:r1:m1',1,2,'00000013-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000024-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g2:r2:m1',2,2,'00000014-0000-4000-8000-00000000fa01','00000015-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000025-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g2:r3:m1',3,2,'00000013-0000-4000-8000-00000000fa01','00000015-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no) values ('00000030-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','se:r1:m1',1,'00000010-0000-4000-8000-00000000fa01','00000013-0000-4000-8000-00000000fa01','pending',1);
set session_replication_role = replica;
update public.tournaments set published_at=now(),is_public=true where id='00000002-0000-4000-8000-00000000fa01';
set session_replication_role = origin;
create function pg_temp.snapshot() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('revision',(select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fa01'),
 'matches',(select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id='00000002-0000-4000-8000-00000000fa01'),
 'entries',(select jsonb_agg(to_jsonb(e) order by stage_id,team_id) from public.stage_entries e where tournament_id='00000002-0000-4000-8000-00000000fa01'),
 'draws',(select jsonb_agg(to_jsonb(d) order by stage_id,version) from public.stage_draws d where tournament_id='00000002-0000-4000-8000-00000000fa01'),
 'audits',(select jsonb_agg(to_jsonb(a) order by id) from public.stage_draw_audits a where tournament_id='00000002-0000-4000-8000-00000000fa01'));
$$;
-- (a) An unstarted final receives the corrected qualifier in the same call.
savepoint case_a;
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
create temporary table before_a as select pg_temp.snapshot() as snapshot;
set local role authenticated;
select is(public.correct_match_score_v1('00000002-0000-4000-8000-00000000fa01', (select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fa01'), pg_temp.score_payload('00000020-0000-4000-8000-00000000fa01',7,13,'done')) ->> 'code','applied','(a) correcting a group winner succeeds');
reset role;
select is((select score_a from public.matches where id='00000020-0000-4000-8000-00000000fa01'),7,'(a) source score is corrected in the same call');
select is((select team_a_id from public.matches where id='00000030-0000-4000-8000-00000000fa01'),'00000011-0000-4000-8000-00000000fa01'::uuid,'(a) final now contains B');
select is((select array_agg(team_id order by seed_in_stage) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fa01'),array['00000011-0000-4000-8000-00000000fa01'::uuid,'00000013-0000-4000-8000-00000000fa01'::uuid],'(a) final entries agree with its participants');
select is((select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fa01'), (select (snapshot->>'revision')::bigint+1 from before_a),'(a) exactly one revision for score and advancement');
rollback to case_a;
-- (b) Started without scores also blocks, and the entire state is unchanged.
savepoint case_b;
update public.matches set status='playing',actual_started_at=now() where id='00000030-0000-4000-8000-00000000fa01';
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
create temporary table before_b as select pg_temp.snapshot() as snapshot;
set local role authenticated;
select is(public.correct_match_score_v1('00000002-0000-4000-8000-00000000fa01', (select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fa01'), pg_temp.score_payload('00000020-0000-4000-8000-00000000fa01',7,13,'done')), jsonb_build_object('version',1,'ok',false,'code','blocked_dependency','blocked',jsonb_build_array(jsonb_build_object('stage_id','00000005-0000-4000-8000-00000000fa01','match_key','se:r1:m1'))),'(b) names the started final');
reset role;
select is(pg_temp.snapshot(),(select snapshot from before_b),'(b) scores, entries and revision stay unchanged');
rollback to case_b;
-- (c) The winner is unchanged: a started final is not a blanket score lock.
savepoint case_c;
update public.matches set status='playing',actual_started_at=now() where id='00000030-0000-4000-8000-00000000fa01';
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(public.correct_match_score_v1('00000002-0000-4000-8000-00000000fa01', (select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fa01'), pg_temp.score_payload('00000020-0000-4000-8000-00000000fa01',13,6,'done')) ->> 'code','applied','(c) same qualifiers allow score correction after the final starts');
reset role;
select is((select score_b from public.matches where id='00000020-0000-4000-8000-00000000fa01'),6,'(c) corrected source score persists');
select is((select team_a_id from public.matches where id='00000030-0000-4000-8000-00000000fa01'),'00000010-0000-4000-8000-00000000fa01'::uuid,'(c) final participants stay the same');
rollback to case_c;
-- (d) A three-way cycle leaves the qualifying place undecided.
savepoint case_d;
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
create temporary table before_d as select pg_temp.snapshot() as snapshot;
set local role authenticated;
select is(public.correct_match_score_v1('00000002-0000-4000-8000-00000000fa01', (select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fa01'), pg_temp.score_payload('00000022-0000-4000-8000-00000000fa01',7,13,'done')) ->> 'code','advancement_tie','(d) an unresolved qualifying tie is refused');
reset role;
select is(pg_temp.snapshot(),(select snapshot from before_d),'(d) the tie does not save score, entries or revision');
rollback to case_d;
-- A stats-v1 cross-group seat may change groups without changing its draw.
savepoint cross_group_seat;
set session_replication_role = replica;
update public.stages set config=config||'{"advanceCount":3,"crossGroupRule":"stats-v1"}' where id='00000004-0000-4000-8000-00000000fa01';
update public.stages set config=config||'{"pairingRule":"draw-v1","byeRule":"draw"}' where id='00000005-0000-4000-8000-00000000fa01';
update public.matches set score_b=6 where id='00000024-0000-4000-8000-00000000fa01';
delete from public.matches where stage_id='00000005-0000-4000-8000-00000000fa01';
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01',null,3);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no) values
 ('00000030-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','se:r1:m1',1,'00000010-0000-4000-8000-00000000fa01',null,'pending',null),
 ('00000031-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','se:r1:m2',1,'00000013-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01','pending',1),
 ('00000032-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','se:r2:m1',2,'00000010-0000-4000-8000-00000000fa01',null,'pending',1);
insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,created_by) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01',1,'{"version":1,"kind":"advancement","method":"draw-v1","pairingRule":"draw-v1","byeRule":"draw","sourceGroupCount":2,"inputTeamIds":["00000010-0000-4000-8000-00000000fa01","00000013-0000-4000-8000-00000000fa01","00000014-0000-4000-8000-00000000fa01"],"qualified":[{"teamId":"00000010-0000-4000-8000-00000000fa01","group":1,"rank":1},{"teamId":"00000013-0000-4000-8000-00000000fa01","group":2,"rank":1},{"teamId":"00000014-0000-4000-8000-00000000fa01","group":2,"rank":2}],"fillers":[],"seeds":[{"seed":1,"teamId":"00000010-0000-4000-8000-00000000fa01","group":1,"rank":1,"source":"qualified"},{"seed":2,"teamId":"00000013-0000-4000-8000-00000000fa01","group":2,"rank":1,"source":"qualified"},{"seed":3,"teamId":"00000014-0000-4000-8000-00000000fa01","group":2,"rank":2,"source":"qualified"}],"byeTeamIds":["00000010-0000-4000-8000-00000000fa01"],"firstRound":[{"matchKey":"se:r1:m1","teamAId":"00000010-0000-4000-8000-00000000fa01","teamBId":null},{"matchKey":"se:r1:m2","teamAId":"00000013-0000-4000-8000-00000000fa01","teamBId":"00000014-0000-4000-8000-00000000fa01"}]}','00000001-0000-4000-8000-00000000fa01');
set session_replication_role = origin;
savepoint cross_group_pending;
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
create temporary table before_cross as select pg_temp.snapshot() as snapshot;
set local role authenticated;
select is(public.correct_match_score_v1('00000002-0000-4000-8000-00000000fa01',(select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fa01'),pg_temp.score_payload('00000021-0000-4000-8000-00000000fa01',13,5,'done'))->>'code','applied','cross-group slot moves from group B runner-up to group A runner-up');
reset role;
select is((select team_b_id from public.matches where id='00000031-0000-4000-8000-00000000fa01'),'00000011-0000-4000-8000-00000000fa01'::uuid,'cross-group replacement keeps the existing first-round match');
select is((select snapshot->'seeds'->2 from public.stage_draws where stage_id='00000005-0000-4000-8000-00000000fa01' and is_current),'{"seed":3,"teamId":"00000011-0000-4000-8000-00000000fa01","group":1,"rank":2,"source":"qualified"}'::jsonb,'cross-group replacement keeps seed 3 and updates source-seat metadata');
select is((select snapshot->'qualified'->1->>'teamId' from public.stage_draws where stage_id='00000005-0000-4000-8000-00000000fa01' and is_current),'00000011-0000-4000-8000-00000000fa01','rewritten qualifiers keep canonical group/rank order');
select is((select version from public.stage_draws where stage_id='00000005-0000-4000-8000-00000000fa01' and is_current),2,'snapshot version advances once');
select is((select count(*) from public.stage_draw_audits where stage_id='00000005-0000-4000-8000-00000000fa01'),1::bigint,'snapshot replacement appends one audit');
select is((select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fa01'),(select (snapshot->>'revision')::bigint+1 from before_cross),'cross-group score, roster and snapshot use one revision');
rollback to cross_group_pending;
update public.matches set status='playing',actual_started_at=now() where id='00000031-0000-4000-8000-00000000fa01';
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
create temporary table before_cross_started as select pg_temp.snapshot() as snapshot;
set local role authenticated;
select is(public.correct_match_score_v1('00000002-0000-4000-8000-00000000fa01',(select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fa01'),pg_temp.score_payload('00000021-0000-4000-8000-00000000fa01',13,5,'done'))->>'code','blocked_dependency','cross-group replacement refuses a started receiving stage');
reset role;
select is(pg_temp.snapshot(),(select snapshot from before_cross_started),'refused cross-group correction preserves matches, entries, draws, audits and revision');
rollback to cross_group_seat;

-- Same four qualifiers, ranks 1/2 swap: keep the submitted draw's seats.
savepoint same_qualifiers_rank_swap;
set session_replication_role = replica;
update public.stages set config=config||'{"advanceCount":4}' where id='00000004-0000-4000-8000-00000000fa01';
update public.stages set config=config||'{"pairingRule":"draw-v1"}' where id='00000005-0000-4000-8000-00000000fa01';
delete from public.matches where stage_id='00000005-0000-4000-8000-00000000fa01';
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values
 ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01',null,3),('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01',null,4);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no) values
 ('00000030-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','se:r1:m1',1,'00000010-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01','playing',1),
 ('00000031-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','se:r1:m2',1,'00000013-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01','pending',1),
 ('00000032-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','se:r2:m1',2,null,null,'pending',1);
insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,created_by) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01',1,'{"version":1,"kind":"advancement","method":"draw-v1","pairingRule":"draw-v1","byeRule":null,"sourceGroupCount":2,"inputTeamIds":["00000010-0000-4000-8000-00000000fa01","00000011-0000-4000-8000-00000000fa01","00000013-0000-4000-8000-00000000fa01","00000014-0000-4000-8000-00000000fa01"],"qualified":[{"teamId":"00000010-0000-4000-8000-00000000fa01","group":1,"rank":1},{"teamId":"00000011-0000-4000-8000-00000000fa01","group":1,"rank":2},{"teamId":"00000013-0000-4000-8000-00000000fa01","group":2,"rank":1},{"teamId":"00000014-0000-4000-8000-00000000fa01","group":2,"rank":2}],"fillers":[],"seeds":[{"seed":1,"teamId":"00000010-0000-4000-8000-00000000fa01","group":1,"rank":1,"source":"qualified"},{"seed":2,"teamId":"00000013-0000-4000-8000-00000000fa01","group":2,"rank":1,"source":"qualified"},{"seed":3,"teamId":"00000011-0000-4000-8000-00000000fa01","group":1,"rank":2,"source":"qualified"},{"seed":4,"teamId":"00000014-0000-4000-8000-00000000fa01","group":2,"rank":2,"source":"qualified"}],"byeTeamIds":[],"firstRound":[{"matchKey":"se:r1:m1","teamAId":"00000010-0000-4000-8000-00000000fa01","teamBId":"00000014-0000-4000-8000-00000000fa01"},{"matchKey":"se:r1:m2","teamAId":"00000013-0000-4000-8000-00000000fa01","teamBId":"00000011-0000-4000-8000-00000000fa01"}]}','00000001-0000-4000-8000-00000000fa01');
set session_replication_role = origin;
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
create temporary table same_qualifiers_before as select snapshot from public.stage_draws where stage_id='00000005-0000-4000-8000-00000000fa01' and is_current;
set local role authenticated;
select is(public.correct_match_score_v1('00000002-0000-4000-8000-00000000fa01',(select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fa01'),pg_temp.score_payload('00000020-0000-4000-8000-00000000fa01',7,13,'done'))->>'code','applied','(c) swapping ranks of the same four qualifiers succeeds after the receiving stage starts');
reset role;
-- M48 (U2, plan §5a K2): in scope, the started final keeps every seat and team;
-- only the qualified/seeds (group, rank) labels follow the corrected ranks.
select is((select snapshot from public.stage_draws where stage_id='00000005-0000-4000-8000-00000000fa01' and is_current),'{"version":1,"kind":"advancement","method":"draw-v1","pairingRule":"draw-v1","byeRule":null,"sourceGroupCount":2,"inputTeamIds":["00000010-0000-4000-8000-00000000fa01","00000011-0000-4000-8000-00000000fa01","00000013-0000-4000-8000-00000000fa01","00000014-0000-4000-8000-00000000fa01"],"qualified":[{"teamId":"00000011-0000-4000-8000-00000000fa01","group":1,"rank":1},{"teamId":"00000010-0000-4000-8000-00000000fa01","group":1,"rank":2},{"teamId":"00000013-0000-4000-8000-00000000fa01","group":2,"rank":1},{"teamId":"00000014-0000-4000-8000-00000000fa01","group":2,"rank":2}],"fillers":[],"seeds":[{"seed":1,"teamId":"00000010-0000-4000-8000-00000000fa01","group":1,"rank":2,"source":"qualified"},{"seed":2,"teamId":"00000013-0000-4000-8000-00000000fa01","group":2,"rank":1,"source":"qualified"},{"seed":3,"teamId":"00000011-0000-4000-8000-00000000fa01","group":1,"rank":1,"source":"qualified"},{"seed":4,"teamId":"00000014-0000-4000-8000-00000000fa01","group":2,"rank":2,"source":"qualified"}],"byeTeamIds":[],"firstRound":[{"matchKey":"se:r1:m1","teamAId":"00000010-0000-4000-8000-00000000fa01","teamBId":"00000014-0000-4000-8000-00000000fa01"},{"matchKey":"se:r1:m2","teamAId":"00000013-0000-4000-8000-00000000fa01","teamBId":"00000011-0000-4000-8000-00000000fa01"}]}'::jsonb,'(c) preserves original drawn seats for the same four qualifiers; labels follow the corrected ranks (M48)');
select is((select count(*) from public.stage_draw_audits where stage_id='00000005-0000-4000-8000-00000000fa01'),1::bigint,'(c) the relabel appends one draw audit (M48)');
select is((select version from public.stage_draws where stage_id='00000005-0000-4000-8000-00000000fa01' and is_current),2,'(c) the relabel advances the draw version once (M48)');
select is((select array_agg(team_id order by seed_in_stage) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fa01'),array['00000010-0000-4000-8000-00000000fa01','00000013-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01']::uuid[],'(c) receiving entries keep their teams and seeds (M48)');
select is((select array_agg(array[team_a_id::text,team_b_id::text] order by match_key) from public.matches where stage_id='00000005-0000-4000-8000-00000000fa01'),array[array['00000010-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01'],array['00000013-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01'],array[null,null]],'(c) receiving match team fields stay the same (M48)');
rollback to same_qualifiers_rank_swap;

-- Existing chained replacements keep the original seat (ADR 0019).
savepoint override_chain;
insert into public.stage_advancement_overrides(tournament_id,stage_id,team_id,kind,replacement_team_id,created_at,created_by) values
 ('00000002-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000010-0000-4000-8000-00000000fa01','withdrawn','00000011-0000-4000-8000-00000000fa01','2026-10-01','00000001-0000-4000-8000-00000000fa01'),
 ('00000002-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01','withdrawn','00000012-0000-4000-8000-00000000fa01','2026-10-02','00000001-0000-4000-8000-00000000fa01');
select is((select r->>'team_id' from jsonb_array_elements(private.score_qualifiers_v1(
 '00000004-0000-4000-8000-00000000fa01',private.score_stage_ranking_v1(
 '00000004-0000-4000-8000-00000000fa01',null,null,null,null,null)->'ranking')->'qualified') r
 where r->>'group'='1'),'00000012-0000-4000-8000-00000000fa01','chained replacements A to B to C retain the qualifying seat');
rollback to override_chain;

-- Ranking fixtures stay unpublished so stage/team inserts obey the publish guard.
-- Each case has its own division so team names and other division keys stay unique.
insert into public.tournaments (id,owner_id,name,public_slug) values ('00000002-0000-4000-8000-00000000fa02','00000001-0000-4000-8000-00000000fa01','Score ranking regression','score-ranking-regression');
insert into public.divisions (id,tournament_id,name,division_order) values ('00000003-0000-4000-8000-00000000fa02','00000002-0000-4000-8000-00000000fa02','Single elimination ranking',1);

-- Ranking regression: single_elim, 4 per group, scope 3.
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values('f1000000-0000-4000-8000-000000012500','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa02',3,'Ranking source','single_elim','{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"placementScope":3,"tieMode":"playoff","advanceCount":4}');
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values('f1000000-0000-4000-8000-000000012501','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa02',4,'Ranking destination','single_elim','{"format":"single_elim","pointsToWin":13,"placementScope":2,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000012001','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa02','T1',1201);
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000012002','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa02','T2',1202);
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000012003','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa02','T3',1203);
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000012004','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa02','T4',1204);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa02','f1000000-0000-4000-8000-000000012500','f1000000-0000-4000-8000-000000012001',null,1);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa02','f1000000-0000-4000-8000-000000012500','f1000000-0000-4000-8000-000000012002',null,2);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa02','f1000000-0000-4000-8000-000000012500','f1000000-0000-4000-8000-000000012003',null,3);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa02','f1000000-0000-4000-8000-000000012500','f1000000-0000-4000-8000-000000012004',null,4);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000012602','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa02','f1000000-0000-4000-8000-000000012500','pl:p3-4',2,null,'f1000000-0000-4000-8000-000000012004','f1000000-0000-4000-8000-000000012003',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000012600','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa02','f1000000-0000-4000-8000-000000012500','se:r1:m1',1,null,'f1000000-0000-4000-8000-000000012001','f1000000-0000-4000-8000-000000012004',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000012601','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa02','f1000000-0000-4000-8000-000000012500','se:r1:m2',1,null,'f1000000-0000-4000-8000-000000012002','f1000000-0000-4000-8000-000000012003',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000012603','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa02','f1000000-0000-4000-8000-000000012500','se:r2:m1',2,null,'f1000000-0000-4000-8000-000000012001','f1000000-0000-4000-8000-000000012002',13,7,'done',1);
select is((select jsonb_agg(jsonb_build_array(r->>'team_id',r->'group',r->'rank') order by (r->>'rank')::integer,(r->>'group')::integer) from jsonb_array_elements(private.score_stage_ranking_v1('f1000000-0000-4000-8000-000000012500',null,null,null,null,null)->'ranking') r),'[["f1000000-0000-4000-8000-000000012001",null,1],["f1000000-0000-4000-8000-000000012002",null,2],["f1000000-0000-4000-8000-000000012004",null,3],["f1000000-0000-4000-8000-000000012003",null,4]]'::jsonb,'single_elim scope 3 preserves the engine advancement order');

-- Ranking regression: double_elim, 6 per group, scope 6.
insert into public.divisions (id,tournament_id,name,division_order) values ('00000003-0000-4000-8000-00000000fa03','00000002-0000-4000-8000-00000000fa02','Double elimination ranking',2);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values('f1000000-0000-4000-8000-000000204500','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03',5,'Ranking source','double_elim','{"format":"double_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"placementScope":6,"tieMode":"playoff","placementRule":"band","grandFinal":"none","advanceCount":6}');
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values('f1000000-0000-4000-8000-000000204501','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03',6,'Ranking destination','single_elim','{"format":"single_elim","pointsToWin":13,"placementScope":2,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"advanceCount":8}');
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000204001','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','T1',20401);
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000204002','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','T2',20402);
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000204003','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','T3',20403);
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000204004','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','T4',20404);
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000204005','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','T5',20405);
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000204006','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','T6',20406);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','f1000000-0000-4000-8000-000000204001',null,1);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','f1000000-0000-4000-8000-000000204002',null,2);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','f1000000-0000-4000-8000-000000204003',null,3);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','f1000000-0000-4000-8000-000000204004',null,4);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','f1000000-0000-4000-8000-000000204005',null,5);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','f1000000-0000-4000-8000-000000204006',null,6);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000204604','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','de:lb:r1:m1',2,null,null,'f1000000-0000-4000-8000-000000204005',null,null,'pending',null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000204605','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','de:lb:r1:m2',2,null,null,'f1000000-0000-4000-8000-000000204006',null,null,'pending',null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000204608','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','de:lb:r2:m1',3,null,'f1000000-0000-4000-8000-000000204005','f1000000-0000-4000-8000-000000204003',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000204609','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','de:lb:r2:m2',3,null,'f1000000-0000-4000-8000-000000204006','f1000000-0000-4000-8000-000000204004',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000204611','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','de:lb:r3:m1',4,null,'f1000000-0000-4000-8000-000000204005','f1000000-0000-4000-8000-000000204006',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000204613','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','de:lb:r4:m1',5,null,'f1000000-0000-4000-8000-000000204005','f1000000-0000-4000-8000-000000204002',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000204600','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','de:wb:r1:m1',1,null,'f1000000-0000-4000-8000-000000204001',null,null,null,'pending',null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000204601','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','de:wb:r1:m2',1,null,'f1000000-0000-4000-8000-000000204004','f1000000-0000-4000-8000-000000204005',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000204602','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','de:wb:r1:m3',1,null,'f1000000-0000-4000-8000-000000204002',null,null,null,'pending',null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000204603','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','de:wb:r1:m4',1,null,'f1000000-0000-4000-8000-000000204003','f1000000-0000-4000-8000-000000204006',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000204606','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','de:wb:r2:m1',2,null,'f1000000-0000-4000-8000-000000204001','f1000000-0000-4000-8000-000000204004',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000204607','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','de:wb:r2:m2',2,null,'f1000000-0000-4000-8000-000000204002','f1000000-0000-4000-8000-000000204003',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000204610','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','de:wb:r3:m1',3,null,'f1000000-0000-4000-8000-000000204001','f1000000-0000-4000-8000-000000204002',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000204612','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa03','f1000000-0000-4000-8000-000000204500','pl:de:p5-6',4,null,'f1000000-0000-4000-8000-000000204003','f1000000-0000-4000-8000-000000204004',13,7,'done',1);
select is((select jsonb_agg(jsonb_build_array(r->>'team_id',r->'group',r->'rank') order by (r->>'rank')::integer,(r->>'group')::integer) from jsonb_array_elements(private.score_stage_ranking_v1('f1000000-0000-4000-8000-000000204500',null,null,null,null,null)->'ranking') r),'[["f1000000-0000-4000-8000-000000204001",null,1],["f1000000-0000-4000-8000-000000204005",null,2],["f1000000-0000-4000-8000-000000204002",null,3],["f1000000-0000-4000-8000-000000204006",null,4],["f1000000-0000-4000-8000-000000204003",null,5],["f1000000-0000-4000-8000-000000204004",null,6]]'::jsonb,'double_elim scope 6 preserves the engine advancement order');

-- Ranking regression: group_double_elim, 4 per group, scope 4.
-- Use the saved-draw contract from group_double_elim_test.sql's four-team
-- fixture. This is the division's first stage: without a current draw, the
-- score graph cannot infer entrants from a previous stage's advanceCount.
insert into public.divisions (id,tournament_id,name,division_order) values ('00000003-0000-4000-8000-00000000fa04','00000002-0000-4000-8000-00000000fa02','Group double elimination ranking',3);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values('f1000000-0000-4000-8000-000000406500','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04',7,'Ranking source','group_double_elim','{"format":"group_double_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"placementScope":4,"tieMode":"playoff","placementRule":"band","advanceCount":8,"groupCount":2,"groupMethod":"seed","sameUnit":"separate"}');
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values('f1000000-0000-4000-8000-000000406501','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04',8,'Ranking destination','single_elim','{"format":"single_elim","pointsToWin":13,"placementScope":2,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000406001','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','T1',40601);
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000406002','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','T2',40602);
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000406003','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','T3',40603);
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000406004','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','T4',40604);
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000406005','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','T5',40605);
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000406006','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','T6',40606);
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000406007','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','T7',40607);
insert into public.teams(id,tournament_id,division_id,name,team_no) values('f1000000-0000-4000-8000-000000406008','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','T8',40608);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','f1000000-0000-4000-8000-000000406001',1,1);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','f1000000-0000-4000-8000-000000406004',1,2);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','f1000000-0000-4000-8000-000000406005',1,3);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','f1000000-0000-4000-8000-000000406008',1,4);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','f1000000-0000-4000-8000-000000406002',2,5);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','f1000000-0000-4000-8000-000000406003',2,6);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','f1000000-0000-4000-8000-000000406006',2,7);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values('00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','f1000000-0000-4000-8000-000000406007',2,8);
-- bracketOrders contains seed lists, not first-round slot order. Applying
-- seedOrder(4) = [1,4,2,3] gives T1/T8, T4/T5 and T2/T7, T3/T6.
with groups as (
  select group_no, jsonb_agg(team_id order by seed_in_stage) as members
  from public.stage_entries
  where stage_id = 'f1000000-0000-4000-8000-000000406500'
  group by group_no
), snapshot as (
  select jsonb_build_object(
    'version', 1, 'kind', 'group_double_elim', 'method', 'seed',
    'sameUnit', 'separate', 'groupCount', 2,
    'inputTeamIds', (
      select jsonb_agg(team_id order by team_id)
      from public.stage_entries
      where stage_id = 'f1000000-0000-4000-8000-000000406500'
    ),
    'groups', jsonb_agg(members order by group_no),
    'bracketOrders', jsonb_agg(members order by group_no)
  ) as value
  from groups
)
insert into public.stage_draws (
  tournament_id, division_id, stage_id, version, snapshot, created_by
)
select '00000002-0000-4000-8000-00000000fa02',
  '00000003-0000-4000-8000-00000000fa04',
  'f1000000-0000-4000-8000-000000406500', 1, snapshot.value,
  '00000001-0000-4000-8000-00000000fa01'
from snapshot;
-- Each four-team group has exactly three WB and two LB keys. No grand final
-- is used in GDE; the third/fourth-place elimination bands are singletons,
-- so scope 4 with tieMode playoff adds no placement matches either.
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000406604','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','gde:g1:lb:r1:m1',2,1,'f1000000-0000-4000-8000-000000406008','f1000000-0000-4000-8000-000000406005',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000406608','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','gde:g1:lb:r2:m1',3,1,'f1000000-0000-4000-8000-000000406008','f1000000-0000-4000-8000-000000406004',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000406600','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','gde:g1:wb:r1:m1',1,1,'f1000000-0000-4000-8000-000000406001','f1000000-0000-4000-8000-000000406008',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000406601','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','gde:g1:wb:r1:m2',1,1,'f1000000-0000-4000-8000-000000406004','f1000000-0000-4000-8000-000000406005',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000406605','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','gde:g1:wb:r2:m1',2,1,'f1000000-0000-4000-8000-000000406001','f1000000-0000-4000-8000-000000406004',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000406606','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','gde:g2:lb:r1:m1',2,2,'f1000000-0000-4000-8000-000000406007','f1000000-0000-4000-8000-000000406006',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000406609','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','gde:g2:lb:r2:m1',3,2,'f1000000-0000-4000-8000-000000406007','f1000000-0000-4000-8000-000000406003',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000406602','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','gde:g2:wb:r1:m1',1,2,'f1000000-0000-4000-8000-000000406002','f1000000-0000-4000-8000-000000406007',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000406603','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','gde:g2:wb:r1:m2',1,2,'f1000000-0000-4000-8000-000000406003','f1000000-0000-4000-8000-000000406006',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values('f1000000-0000-4000-8000-000000406607','00000002-0000-4000-8000-00000000fa02','00000003-0000-4000-8000-00000000fa04','f1000000-0000-4000-8000-000000406500','gde:g2:wb:r2:m1',2,2,'f1000000-0000-4000-8000-000000406002','f1000000-0000-4000-8000-000000406003',13,7,'done',1);
select is(
  private.atomic_score_graph_v1('f1000000-0000-4000-8000-000000406500')->'ok',
  'true'::jsonb,
  'group_double_elim ranking fixture has a valid saved draw and complete graph'
);
-- All matches finish 13-7 for side A. WB winners T1/T2 are first; LB final
-- winners T8/T7 are second. LB final losers T4/T3 are third and LB round-one
-- losers T5/T6 are fourth. rankAllEntrants interleaves equal group positions.
select is((select jsonb_agg(jsonb_build_array(r->>'team_id',r->'group',r->'rank') order by (r->>'rank')::integer,(r->>'group')::integer) from jsonb_array_elements(private.score_stage_ranking_v1('f1000000-0000-4000-8000-000000406500',null,null,null,null,null)->'ranking') r),'[["f1000000-0000-4000-8000-000000406001",1,1],["f1000000-0000-4000-8000-000000406002",2,1],["f1000000-0000-4000-8000-000000406008",1,2],["f1000000-0000-4000-8000-000000406007",2,2],["f1000000-0000-4000-8000-000000406004",1,3],["f1000000-0000-4000-8000-000000406003",2,3],["f1000000-0000-4000-8000-000000406005",1,4],["f1000000-0000-4000-8000-000000406006",2,4]]'::jsonb,'group_double_elim scope 4 preserves the engine advancement order');


-- A same-group rank block stops the entire cross-group tier, even if another
-- group's singleton has better stats. Mirror advance.test.ts's 4 x 5 fixture.
-- Build everything before publication; only the correction runs after it.
insert into public.tournaments(id,owner_id,name,public_slug) values
 ('00000002-0000-4000-8000-00000000fa03','00000001-0000-4000-8000-00000000fa01','Cross-group tie block','cross-group-tie-block');
insert into public.divisions(id,tournament_id,name,division_order) values
 ('00000003-0000-4000-8000-00000000fa05','00000002-0000-4000-8000-00000000fa03','Open',1);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
 ('00000004-0000-4000-8000-00000000fa03','00000002-0000-4000-8000-00000000fa03','00000003-0000-4000-8000-00000000fa05',1,'Groups','round_robin','{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":4,"advanceCount":9,"tiebreakRule":"h2h-diff-v1","crossGroupRule":"stats-v1"}'),
 ('00000005-0000-4000-8000-00000000fa03','00000002-0000-4000-8000-00000000fa03','00000003-0000-4000-8000-00000000fa05',2,'Finals','round_robin','{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":1}');
insert into public.teams(id,tournament_id,division_id,name,team_no)
select ('f2000000-0000-4000-8000-'||lpad((g*10+n)::text,12,'0'))::uuid,
 '00000002-0000-4000-8000-00000000fa03','00000003-0000-4000-8000-00000000fa05',g::text||chr(64+n),g*10+n
from generate_series(1,4) g cross join generate_series(1,5) n;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select tournament_id,division_id,'00000004-0000-4000-8000-00000000fa03',id,team_no/10,(team_no/10-1)*5+team_no%10
from public.teams where tournament_id='00000002-0000-4000-8000-00000000fa03';
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no)
select ('f2000000-0000-4000-8000-'||lpad((1000+g*100+p.no)::text,12,'0'))::uuid,
 '00000002-0000-4000-8000-00000000fa03','00000003-0000-4000-8000-00000000fa05','00000004-0000-4000-8000-00000000fa03',
 'rr:g'||g||':r'||p.no||':m1',p.no,g,
 ('f2000000-0000-4000-8000-'||lpad((g*10+p.a)::text,12,'0'))::uuid,
 ('f2000000-0000-4000-8000-'||lpad((g*10+p.b)::text,12,'0'))::uuid,
 case when g=1 and p.a=3 and p.b=5 then 10 else 13 end,
 case when g=1 and p.a=3 and p.b=4 then 9
   when g=1 and p.a=3 and p.b=5 then 13
   when g=1 and p.a=4 and p.b=5 then 10
   when g=2 and p.a=3 then 0 else 7 end,'done',1
from generate_series(1,4) g cross join (values
 (1,1,2),(2,1,3),(3,1,4),(4,1,5),(5,2,3),(6,2,4),(7,2,5),(8,3,4),(9,3,5),(10,4,5)
) p(no,a,b);
create temporary table tie_block_before_ranking as select private.score_stage_ranking_v1(
 '00000004-0000-4000-8000-00000000fa03',null,null,null,null,null)->'ranking' as ranking;
create temporary table tie_block_after_ranking as select private.score_stage_ranking_v1(
 '00000004-0000-4000-8000-00000000fa03','f2000000-0000-4000-8000-000000001108',13,10,null,'done')->'ranking' as ranking;
select is(jsonb_array_length(private.score_qualifiers_v1('00000004-0000-4000-8000-00000000fa03',
 (select ranking from tie_block_before_ranking))->'qualified'),9,'cross-group tie block starts with nine automatic qualifiers');
select is((select count(*) from tie_block_after_ranking,jsonb_array_elements(ranking) r
 where r->>'group'='1' and r->>'rank'='3' and r->>'tied'='true'),3::bigint,
 '13:9 to 13:10 creates a three-team same-group third-place block');
select is(private.score_qualifiers_v1('00000004-0000-4000-8000-00000000fa03',
 (select ranking from tie_block_after_ranking)),'{"ok":false,"code":"advancement_tie"}'::jsonb,
 'cross-group stats cannot split a same-group tie block at the cut');
-- If the entire tied tier fits, keep every member without ordering the block.
savepoint whole_tie_block_fits;
set local session_replication_role = replica;
update public.stages set config=config||'{"advanceCount":11}' where id='00000004-0000-4000-8000-00000000fa03';
select is(jsonb_array_length(private.score_qualifiers_v1('00000004-0000-4000-8000-00000000fa03',
 (select jsonb_agg(r) from tie_block_after_ranking,jsonb_array_elements(ranking) r
 where (r->>'rank')::integer<=2 or r->>'group'='1'))->'qualified'),11,
 'cross-group selection takes the whole same-group tied tier when every member fits');
rollback to whole_tie_block_fits;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select '00000002-0000-4000-8000-00000000fa03','00000003-0000-4000-8000-00000000fa05',
 '00000005-0000-4000-8000-00000000fa03',(r->>'team_id')::uuid,null,ordinal::integer
from jsonb_array_elements(private.score_qualifiers_v1('00000004-0000-4000-8000-00000000fa03',
 (select ranking from tie_block_before_ranking))->'qualified') with ordinality q(r,ordinal);
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,status,court_no)
select a.tournament_id,a.division_id,a.stage_id,'rr:g1:r'||a.seed_in_stage||':m'||b.seed_in_stage,a.seed_in_stage,1,a.team_id,b.team_id,'pending',1
from public.stage_entries a join public.stage_entries b on b.stage_id=a.stage_id and b.seed_in_stage>a.seed_in_stage
where a.stage_id='00000005-0000-4000-8000-00000000fa03';
set session_replication_role = replica;
update public.tournaments set published_at=now(),is_public=true where id='00000002-0000-4000-8000-00000000fa03';
set session_replication_role = origin;
create temporary table tie_block_before as select schedule_revision,
 (select jsonb_agg(to_jsonb(e) order by seed_in_stage) from public.stage_entries e
  where stage_id='00000005-0000-4000-8000-00000000fa03') as entries
from public.tournaments where id='00000002-0000-4000-8000-00000000fa03';
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(public.correct_match_score_v1('00000002-0000-4000-8000-00000000fa03',
 (select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fa03'),
 pg_temp.score_payload('f2000000-0000-4000-8000-000000001108',13,10,'done'))->>'code','advancement_tie',
 'submitted score correction refuses a cross-group cut through a same-group tie block');
reset role;
select is((select score_b from public.matches where id='f2000000-0000-4000-8000-000000001108'),9,
 'cross-group tie refusal preserves the submitted score like case (d)');
select is((select jsonb_agg(to_jsonb(e) order by seed_in_stage) from public.stage_entries e
 where stage_id='00000005-0000-4000-8000-00000000fa03'),(select entries from tie_block_before),
 'cross-group tie refusal preserves the submitted advancement roster');
select is((select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fa03'),
 (select schedule_revision from tie_block_before),'cross-group tie refusal preserves the schedule revision');

-- User reproduction: two groups of four, five qualifiers. ABC's entire
-- first-place block fits the remaining three places before G's third place.
-- Keep a separate unpublished fixture; never reconfigure a published stage.
insert into public.tournaments(id,owner_id,name,public_slug) values
 ('00000002-0000-4000-8000-00000000fa04','00000001-0000-4000-8000-00000000fa01','Whole first-place block','whole-first-place-block');
insert into public.divisions(id,tournament_id,name,division_order) values
 ('00000003-0000-4000-8000-00000000fa06','00000002-0000-4000-8000-00000000fa04','Open',1);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
 ('00000004-0000-4000-8000-00000000fa04','00000002-0000-4000-8000-00000000fa04','00000003-0000-4000-8000-00000000fa06',1,'Groups','round_robin','{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":2,"advanceCount":5,"tiebreakRule":"h2h-diff-v1","crossGroupRule":"stats-v1"}'),
 ('00000005-0000-4000-8000-00000000fa04','00000002-0000-4000-8000-00000000fa04','00000003-0000-4000-8000-00000000fa06',2,'Finals','round_robin','{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":1}');
insert into public.teams(id,tournament_id,division_id,name,team_no)
select ('f3000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
 '00000002-0000-4000-8000-00000000fa04','00000003-0000-4000-8000-00000000fa06',chr(64+n),n
from generate_series(1,8) n;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select tournament_id,division_id,'00000004-0000-4000-8000-00000000fa04',id,(team_no-1)/4+1,team_no
from public.teams where tournament_id='00000002-0000-4000-8000-00000000fa04';
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no)
select ('f3000000-0000-4000-8000-'||lpad((1000+p.no)::text,12,'0'))::uuid,
 '00000002-0000-4000-8000-00000000fa04','00000003-0000-4000-8000-00000000fa06','00000004-0000-4000-8000-00000000fa04',
 'rr:g'||p.grp||':r'||((p.no-1)%6+1)||':m1',(p.no-1)%6+1,p.grp,
 ('f3000000-0000-4000-8000-'||lpad(p.a::text,12,'0'))::uuid,
 ('f3000000-0000-4000-8000-'||lpad(p.b::text,12,'0'))::uuid,
 13,p.sb,'done',1
from (values
 (1,1,1,2,10),(2,1,2,3,10),(3,1,3,1,10),
 (4,1,1,4,7),(5,1,2,4,7),(6,1,3,4,7),
 (7,2,5,6,7),(8,2,5,7,7),(9,2,5,8,7),
 (10,2,6,7,7),(11,2,6,8,7),(12,2,7,8,7)
) p(no,grp,a,b,sb);
create temporary table whole_first_ranking as select private.score_stage_ranking_v1(
 '00000004-0000-4000-8000-00000000fa04',null,null,null,null,null)->'ranking' as ranking;
select is((select array_agg(t.name order by t.name)
 from whole_first_ranking,jsonb_array_elements(ranking) r
 join public.teams t on t.id=(r->>'team_id')::uuid
 where r->>'group'='1' and r->>'rank'='1' and r->>'tied'='true'),array['A','B','C'],
 '13:10 ABC cycle and 13:7 wins over D produce three tied group winners');
select is((select array_agg(t.name order by t.name)
 from jsonb_array_elements(private.score_qualifiers_v1('00000004-0000-4000-8000-00000000fa04',
 (select ranking from whole_first_ranking))->'qualified') r
 join public.teams t on t.id=(r->>'team_id')::uuid),array['A','B','C','E','F'],
 'two groups of four advance ABC E F by taking the whole first-place block');

-- Target the rank-first rule independently of the ranking engine: B/C are a
-- rank-two block with worse stats than the G/H rank-three block. With two
-- places left, B/C fill the roster; the later tie must not block them early.
select is((select array_agg(t.name order by t.name)
 from jsonb_array_elements(private.score_qualifiers_v1('00000004-0000-4000-8000-00000000fa04',
 (select jsonb_agg(case
   when r->>'team_id'='f3000000-0000-4000-8000-000000000001' then r||'{"rank":1,"tied":false}'::jsonb
   when r->>'team_id' in ('f3000000-0000-4000-8000-000000000002','f3000000-0000-4000-8000-000000000003')
     then r||'{"rank":2,"tied":true,"won":0,"played":3,"pf":0,"pa":39}'::jsonb
   when r->>'team_id' in ('f3000000-0000-4000-8000-000000000007','f3000000-0000-4000-8000-000000000008')
     then r||'{"rank":3,"tied":true,"won":3,"played":3,"pf":39,"pa":0}'::jsonb
   else r end) from whole_first_ranking,jsonb_array_elements(ranking) r))->'qualified') r
 join public.teams t on t.id=(r->>'team_id')::uuid),array['A','B','C','E','F'],
 'worse-stat rank-two B/C fill the roster before the better-stat rank-three G/H tie can block');

-- Singleton cross-group ties at the cut require the exact recorded team set.
-- Use synthetic ranking lines to isolate cut/resolution behavior, without
-- changing either the saved source scores or its guarded stage config.
savepoint singleton_resolution_cut;
create temporary table singleton_cut_ranking as
select jsonb_agg(r||jsonb_build_object('rank',t.team_no-(t.team_no-1)/4*4,'tied',false,
 'won',1,'played',3,'pf',30,'pa',30)) as ranking
from whole_first_ranking,jsonb_array_elements(ranking) r
join public.teams t on t.id=(r->>'team_id')::uuid;
select is(private.score_qualifiers_v1('00000004-0000-4000-8000-00000000fa04',
 (select ranking from singleton_cut_ranking)),'{"ok":false,"code":"advancement_tie"}'::jsonb,
 'equal-stat singleton C/G at the final cross-group seat remain unresolved');
insert into public.stage_tie_resolutions(tournament_id,stage_id,group_no,scope,team_ids,team_set,method,created_by) values
 ('00000002-0000-4000-8000-00000000fa04','00000004-0000-4000-8000-00000000fa04',null,'cross_group',
 array['f3000000-0000-4000-8000-000000000008','f3000000-0000-4000-8000-000000000003']::uuid[],
 array['f3000000-0000-4000-8000-000000000003','f3000000-0000-4000-8000-000000000008']::uuid[],
 'lot','00000001-0000-4000-8000-00000000fa01');
select is(private.score_qualifiers_v1('00000004-0000-4000-8000-00000000fa04',
 (select ranking from singleton_cut_ranking)),'{"ok":false,"code":"advancement_tie"}'::jsonb,
 'a stale C/H cross-group resolution cannot settle the C/G cut');
insert into public.stage_tie_resolutions(tournament_id,stage_id,group_no,scope,team_ids,team_set,method,created_by) values
 ('00000002-0000-4000-8000-00000000fa04','00000004-0000-4000-8000-00000000fa04',null,'cross_group',
 array['f3000000-0000-4000-8000-000000000007','f3000000-0000-4000-8000-000000000003']::uuid[],
 array['f3000000-0000-4000-8000-000000000003','f3000000-0000-4000-8000-000000000007']::uuid[],
 'lot','00000001-0000-4000-8000-00000000fa01');
select is((select array_agg(t.name order by t.name)
 from jsonb_array_elements(private.score_qualifiers_v1('00000004-0000-4000-8000-00000000fa04',
 (select ranking from singleton_cut_ranking))->'qualified') r
 join public.teams t on t.id=(r->>'team_id')::uuid),array['A','B','E','F','G'],
 'matching C/G resolution awards its recorded first team G at the singleton cut');
rollback to singleton_resolution_cut;

-- Seed the submitted roster explicitly so a broken qualifier helper does not
-- prevent the correction-path assertion from exercising this reproduction.
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select '00000002-0000-4000-8000-00000000fa04','00000003-0000-4000-8000-00000000fa06',
 '00000005-0000-4000-8000-00000000fa04',t.id,1,q.seed
from (values ('A',1),('B',2),('C',3),('E',4),('F',5)) q(name,seed)
join public.teams t on t.name=q.name and t.tournament_id='00000002-0000-4000-8000-00000000fa04';
-- generateRoundRobin's circle-method schedule for seeds [A,B,C,E,F].
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,status,court_no)
select a.tournament_id,a.division_id,a.stage_id,'rr:g1:r'||p.round_no||':m'||p.match_no,
 p.round_no,1,a.team_id,b.team_id,'pending',1
from (values
 (1,1,2,5),(1,2,3,4),(2,1,1,5),(2,2,2,3),(3,1,1,4),
 (3,2,5,3),(4,1,1,3),(4,2,4,2),(5,1,1,2),(5,2,4,5)
) p(round_no,match_no,a,b)
join public.stage_entries a on a.stage_id='00000005-0000-4000-8000-00000000fa04' and a.seed_in_stage=p.a
join public.stage_entries b on b.stage_id=a.stage_id and b.seed_in_stage=p.b;
set local session_replication_role = replica;
update public.tournaments set published_at=now(),is_public=true where id='00000002-0000-4000-8000-00000000fa04';
set local session_replication_role = default;
create temporary table whole_first_before as select schedule_revision,
 (select jsonb_agg(to_jsonb(e) order by seed_in_stage) from public.stage_entries e
  where stage_id='00000005-0000-4000-8000-00000000fa04') as entries,
 (select jsonb_agg(to_jsonb(m) order by match_key) from public.matches m
  where stage_id='00000005-0000-4000-8000-00000000fa04') as matches
from public.tournaments where id='00000002-0000-4000-8000-00000000fa04';
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(public.correct_match_score_v1('00000002-0000-4000-8000-00000000fa04',
 (select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fa04'),
 pg_temp.score_payload('f3000000-0000-4000-8000-000000001012',13,6,'done'))->>'code','applied',
 'submitted G-H correction from 13:7 to 13:6 succeeds with the whole ABC block');
reset role;
select is((select score_b from public.matches where id='f3000000-0000-4000-8000-000000001012'),6,
 'successful G-H correction persists the corrected score');
select ok(
 (select jsonb_agg(to_jsonb(e) order by seed_in_stage) from public.stage_entries e
  where stage_id='00000005-0000-4000-8000-00000000fa04')=(select entries from whole_first_before)
 and (select jsonb_agg(to_jsonb(m) order by match_key) from public.matches m
  where stage_id='00000005-0000-4000-8000-00000000fa04')=(select matches from whole_first_before),
 'G-H correction preserves the submitted ABC E F roster and receiving schedule');
select is((select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fa04'),
 (select schedule_revision+1 from whole_first_before),'successful G-H correction bumps the schedule revision exactly once');

-- Manual three-of-eight advancement: only the guaranteed/contending cut
-- matters. Swapping eliminated G/H must preserve the director's pick B.
-- Separate unpublished fixtures cover explicit manual and the legacy default;
-- all config is inserted before matches, with no published config mutation.
create temporary table manual_cases as
select n,case when n=1 then 'manual' else 'missing rule' end as label,
 ('f4000000-0000-4000-8000-'||lpad((n*10000+1)::text,12,'0'))::uuid as tournament_id,
 ('f4000000-0000-4000-8000-'||lpad((n*10000+2)::text,12,'0'))::uuid as division_id,
 ('f4000000-0000-4000-8000-'||lpad((n*10000+3)::text,12,'0'))::uuid as source_id,
 ('f4000000-0000-4000-8000-'||lpad((n*10000+4)::text,12,'0'))::uuid as destination_id
from generate_series(1,2) n;
grant select on manual_cases to authenticated;
insert into public.tournaments(id,owner_id,name,public_slug)
select tournament_id,'00000001-0000-4000-8000-00000000fa01','Manual cut '||label,'manual-cut-'||n
from manual_cases;
insert into public.divisions(id,tournament_id,name,division_order)
select division_id,tournament_id,'Open',1 from manual_cases;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select source_id,tournament_id,division_id,1,'Groups','round_robin',
 '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":2,"advanceCount":3,"tiebreakRule":"h2h-diff-v1"}'::jsonb
 ||case when n=1 then '{"crossGroupRule":"manual"}'::jsonb else '{}'::jsonb end
from manual_cases;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select destination_id,tournament_id,division_id,2,'Finals','round_robin',
 '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":1}'::jsonb
from manual_cases;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select ('f4000000-0000-4000-8000-'||lpad((c.n*10000+100+t.no)::text,12,'0'))::uuid,
 c.tournament_id,c.division_id,chr(64+t.no),t.no
from manual_cases c cross join generate_series(1,8) t(no);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select c.tournament_id,c.division_id,c.source_id,t.id,(t.team_no-1)/4+1,t.team_no
from manual_cases c join public.teams t on t.tournament_id=c.tournament_id;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no)
select ('f4000000-0000-4000-8000-'||lpad((c.n*10000+1000+p.no)::text,12,'0'))::uuid,
 c.tournament_id,c.division_id,c.source_id,
 'rr:g'||p.grp||':r'||((p.no-1)%6+1)||':m1',(p.no-1)%6+1,p.grp,
 a.id,b.id,13,7,'done',1
from manual_cases c cross join (values
 (1,1,1,2),(2,1,1,3),(3,1,1,4),(4,1,2,3),(5,1,2,4),(6,1,3,4),
 (7,2,5,6),(8,2,5,7),(9,2,5,8),(10,2,6,7),(11,2,6,8),(12,2,7,8)
) p(no,grp,a,b)
join public.teams a on a.tournament_id=c.tournament_id and a.team_no=p.a
join public.teams b on b.tournament_id=c.tournament_id and b.team_no=p.b;
select is((select array_agg(t.name order by (r->>'group')::integer,(r->>'rank')::integer)
 from jsonb_array_elements(private.score_stage_ranking_v1(c.source_id,null,null,null,null,null)->'ranking') r
 join public.teams t on t.id=(r->>'team_id')::uuid),array['A','B','C','D','E','F','G','H'],
 c.label||': source ranks A>B>C>D and E>F>G>H') from manual_cases c;
-- The submitted roster records guaranteed A/E followed by the manual B pick
-- from B/F. Circle-method round robin for seeds [A,E,B].
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select c.tournament_id,c.division_id,c.destination_id,t.id,1,p.seed
from manual_cases c cross join (values ('A',1),('E',2),('B',3)) p(name,seed)
join public.teams t on t.tournament_id=c.tournament_id and t.name=p.name;
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,status,court_no)
select c.tournament_id,c.division_id,c.destination_id,'rr:g1:r'||p.round_no||':m1',p.round_no,1,a.team_id,b.team_id,'pending',1
from manual_cases c cross join (values (1,2,3),(2,1,3),(3,1,2)) p(round_no,a,b)
join public.stage_entries a on a.stage_id=c.destination_id and a.seed_in_stage=p.a
join public.stage_entries b on b.stage_id=c.destination_id and b.seed_in_stage=p.b;
create function pg_temp.manual_snapshot(p_tournament_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
 'revision',(select schedule_revision from public.tournaments where id=p_tournament_id),
 'matches',(select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id=p_tournament_id),
 'entries',(select jsonb_agg(to_jsonb(e) order by stage_id,seed_in_stage) from public.stage_entries e where tournament_id=p_tournament_id),
 'draws',(select jsonb_agg(to_jsonb(d) order by stage_id,version) from public.stage_draws d where tournament_id=p_tournament_id),
 'audits',(select jsonb_agg(to_jsonb(a) order by id) from public.stage_draw_audits a where tournament_id=p_tournament_id));
$$;
-- Exercise the same manual choice after B withdraws and D takes its seat.
-- Prepare this branch while unpublished, then roll it back before publishing
-- the original A/E/B fixtures. No published fixture configuration is changed.
savepoint manual_override_fixture;
insert into public.stage_advancement_overrides(tournament_id,stage_id,team_id,kind,replacement_team_id,created_by)
select c.tournament_id,c.source_id,b.id,'withdrawn',d.id,'00000001-0000-4000-8000-00000000fa01'
from manual_cases c
join public.teams b on b.tournament_id=c.tournament_id and b.name='B'
join public.teams d on d.tournament_id=c.tournament_id and d.name='D';
update public.stage_entries e set team_id=d.id
from manual_cases c,public.teams d
where e.stage_id=c.destination_id and e.seed_in_stage=3
 and d.tournament_id=c.tournament_id and d.name='D';
update public.matches m set
 team_a_id=case when m.team_a_id=b.id then d.id else m.team_a_id end,
 team_b_id=case when m.team_b_id=b.id then d.id else m.team_b_id end
from manual_cases c,public.teams b,public.teams d
where m.stage_id=c.destination_id and b.tournament_id=c.tournament_id and b.name='B'
 and d.tournament_id=c.tournament_id and d.name='D';
select is((select jsonb_build_array(r->>'team_id',r->>'effective_team_id')
 from jsonb_array_elements(private.score_qualifiers_v1(c.source_id,
 private.score_stage_ranking_v1(c.source_id,null,null,null,null,null)->'ranking')->'contenders') r
 where r->>'team_id'=b.id::text),jsonb_build_array(b.id::text,d.id::text),
 c.label||': manual B contender retains its raw identity and effective replacement D')
from manual_cases c
join public.teams b on b.tournament_id=c.tournament_id and b.name='B'
join public.teams d on d.tournament_id=c.tournament_id and d.name='D';
update public.tournaments set published_at=now(),is_public=true
where id in (select tournament_id from manual_cases);
create temporary table manual_override_before as
select c.*,pg_temp.manual_snapshot(c.tournament_id) as snapshot,
 (select jsonb_agg(to_jsonb(m) order by match_key) from public.matches m where stage_id=c.destination_id) as receiving_matches
from manual_cases c;
savepoint manual_override_unrelated;
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(public.correct_match_score_v1(c.tournament_id,
 (select schedule_revision from public.tournaments where id=c.tournament_id),
 pg_temp.score_payload(('f4000000-0000-4000-8000-'||lpad((c.n*10000+1012)::text,12,'0'))::uuid,7,13,'done'))->>'code',
 'applied',c.label||': unrelated G-H reversal accepts the manual B-to-D override') from manual_cases c;
reset role;
select is((select jsonb_build_array(score_a,score_b) from public.matches
 where id=('f4000000-0000-4000-8000-'||lpad((c.n*10000+1012)::text,12,'0'))::uuid),
 '[7,13]'::jsonb,c.label||': G-H reversal persists with the manual override') from manual_cases c;
select ok((pg_temp.manual_snapshot(c.tournament_id)-'revision'-'matches')=(c.snapshot-'revision'-'matches')
 and (select array_agg(t.name order by e.seed_in_stage) from public.stage_entries e
 join public.teams t on t.id=e.team_id where e.stage_id=c.destination_id)=array['A','E','D']
 and (select jsonb_agg(to_jsonb(m) order by match_key) from public.matches m where stage_id=c.destination_id)=c.receiving_matches,
 c.label||': correction preserves A E D and its schedule without resurrecting B') from manual_override_before c;
select is((select schedule_revision from public.tournaments where id=c.tournament_id),
 (c.snapshot->>'revision')::bigint+1,c.label||': correction with a manual override increments revision once') from manual_override_before c;
rollback to manual_override_unrelated;
-- D is eligible only through B's contender seat. Once C displaces B, that
-- recorded manual choice cannot survive merely because an override exists.
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(public.correct_match_score_v1(c.tournament_id,
 (select schedule_revision from public.tournaments where id=c.tournament_id),
 pg_temp.score_payload(('f4000000-0000-4000-8000-'||lpad((c.n*10000+1004)::text,12,'0'))::uuid,7,13,'done'))->>'code',
 'advancement_tie',c.label||': losing B contender eligibility also invalidates its replacement D') from manual_cases c;
reset role;
select is(pg_temp.manual_snapshot(c.tournament_id),c.snapshot,
 c.label||': ineligible overridden choice preserves scores, A E D roster and revision') from manual_override_before c;
rollback to manual_override_fixture;

-- B and F both lead to D through chronological B->F->D overrides. A saved
-- D occupant cannot prove which raw contender the director originally chose.
savepoint manual_ambiguous_override_fixture;
insert into public.stage_advancement_overrides(tournament_id,stage_id,team_id,kind,replacement_team_id,created_at,created_by)
select c.tournament_id,c.source_id,t.id,'withdrawn',r.id,p.created_at,'00000001-0000-4000-8000-00000000fa01'
from manual_cases c cross join (values
 ('B','F','2026-10-01 00:00:00+00'::timestamptz),
 ('F','D','2026-10-02 00:00:00+00'::timestamptz)
) p(removed,replacement,created_at)
join public.teams t on t.tournament_id=c.tournament_id and t.name=p.removed
join public.teams r on r.tournament_id=c.tournament_id and r.name=p.replacement;
update public.stage_entries e set team_id=d.id
from manual_cases c,public.teams d
where e.stage_id=c.destination_id and e.seed_in_stage=3
 and d.tournament_id=c.tournament_id and d.name='D';
update public.matches m set
 team_a_id=case when m.team_a_id=b.id then d.id else m.team_a_id end,
 team_b_id=case when m.team_b_id=b.id then d.id else m.team_b_id end
from manual_cases c,public.teams b,public.teams d
where m.stage_id=c.destination_id and b.tournament_id=c.tournament_id and b.name='B'
 and d.tournament_id=c.tournament_id and d.name='D';
select is((select jsonb_agg(jsonb_build_array(t.name,e.name) order by t.name)
 from jsonb_array_elements(private.score_qualifiers_v1(c.source_id,
 private.score_stage_ranking_v1(c.source_id,null,null,null,null,null)->'ranking')->'contenders') r
 join public.teams t on t.id=(r->>'team_id')::uuid
 join public.teams e on e.id=(r->>'effective_team_id')::uuid),
 '[["B","D"],["F","D"]]'::jsonb,c.label||': chained overrides map both original contenders B/F to D') from manual_cases c;
select is((select jsonb_agg(jsonb_build_array(t.name,e.name) order by t.name)
 from jsonb_array_elements(private.score_qualifiers_v1(c.source_id,
 private.score_stage_ranking_v1(c.source_id,
 ('f4000000-0000-4000-8000-'||lpad((c.n*10000+1004)::text,12,'0'))::uuid,7,13,null,'done')->'ranking')->'contenders') r
 join public.teams t on t.id=(r->>'team_id')::uuid
 join public.teams e on e.id=(r->>'effective_team_id')::uuid),
 '[["C","C"],["F","D"]]'::jsonb,c.label||': B-C reversal removes raw B while raw F still maps to D') from manual_cases c;
update public.tournaments set published_at=now(),is_public=true
where id in (select tournament_id from manual_cases);
create temporary table manual_ambiguous_before as
select c.*,pg_temp.manual_snapshot(c.tournament_id) as snapshot from manual_cases c;
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(public.correct_match_score_v1(c.tournament_id,
 (select schedule_revision from public.tournaments where id=c.tournament_id),
 pg_temp.score_payload(('f4000000-0000-4000-8000-'||lpad((c.n*10000+1004)::text,12,'0'))::uuid,7,13,'done'))->>'code',
 'advancement_tie',c.label||': surviving F-to-D mapping cannot substitute for the ambiguous original manual pick') from manual_cases c;
reset role;
select is(pg_temp.manual_snapshot(c.tournament_id),c.snapshot,
 c.label||': ambiguous override refusal preserves scores, A E D roster and revision') from manual_ambiguous_before c;
rollback to manual_ambiguous_override_fixture;

-- Publish only after both original fixtures are complete. No bypass is needed.
update public.tournaments set published_at=now(),is_public=true
where id in (select tournament_id from manual_cases);
create temporary table manual_before as
select c.*,pg_temp.manual_snapshot(c.tournament_id) as snapshot,
 (select jsonb_agg(to_jsonb(m) order by match_key) from public.matches m where stage_id=c.destination_id) as receiving_matches
from manual_cases c;
-- Every SELECT assertion below emits two tests, one per rule variant.
savepoint manual_eliminated_swap;
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(public.correct_match_score_v1(c.tournament_id,
 (select schedule_revision from public.tournaments where id=c.tournament_id),
 pg_temp.score_payload(('f4000000-0000-4000-8000-'||lpad((c.n*10000+1012)::text,12,'0'))::uuid,7,13,'done'))->>'code',
 'applied',c.label||': reversing eliminated G-H succeeds') from manual_cases c;
reset role;
select is((select jsonb_build_array(score_a,score_b) from public.matches
 where id=('f4000000-0000-4000-8000-'||lpad((c.n*10000+1012)::text,12,'0'))::uuid),
 '[7,13]'::jsonb,c.label||': corrected G-H score persists') from manual_cases c;
select ok((pg_temp.manual_snapshot(c.tournament_id)-'revision'-'matches')=(c.snapshot-'revision'-'matches')
 and (select jsonb_agg(to_jsonb(m) order by match_key) from public.matches m where stage_id=c.destination_id)=c.receiving_matches,
 c.label||': submitted A E B roster and receiving schedule stay unchanged') from manual_before c;
select is((select schedule_revision from public.tournaments where id=c.tournament_id),
 (c.snapshot->>'revision')::bigint+1,c.label||': successful correction increments revision once') from manual_before c;
rollback to manual_eliminated_swap;

-- Reverse B-C: C becomes runner-up, so the saved B pick is no longer eligible.
savepoint manual_invalid_pick;
select is((select (r->>'rank')::integer
 from jsonb_array_elements(private.score_stage_ranking_v1(c.source_id,
 ('f4000000-0000-4000-8000-'||lpad((c.n*10000+1004)::text,12,'0'))::uuid,7,13,null,'done')->'ranking') r
 join public.teams t on t.id=(r->>'team_id')::uuid where t.name='B'),3,
 c.label||': reversing B-C removes B from the runner-up contenders') from manual_cases c;
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(public.correct_match_score_v1(c.tournament_id,
 (select schedule_revision from public.tournaments where id=c.tournament_id),
 pg_temp.score_payload(('f4000000-0000-4000-8000-'||lpad((c.n*10000+1004)::text,12,'0'))::uuid,7,13,'done'))->>'code',
 'advancement_tie',c.label||': invalidating the saved B pick refuses correction') from manual_cases c;
reset role;
select is(pg_temp.manual_snapshot(c.tournament_id),c.snapshot,
 c.label||': invalid pick refusal preserves scores, roster and revision') from manual_before c;
rollback to manual_invalid_pick;

-- Reverse B-D: B stays a contender but now shares rank two with C/D.
-- The new three-team block cannot fit the single recorded manual place.
savepoint manual_selected_cut_tie;
select is((select array_agg(t.name order by t.name)
 from jsonb_array_elements(private.score_stage_ranking_v1(c.source_id,
 ('f4000000-0000-4000-8000-'||lpad((c.n*10000+1005)::text,12,'0'))::uuid,7,13,null,'done')->'ranking') r
 join public.teams t on t.id=(r->>'team_id')::uuid
 where r->>'group'='1' and r->>'rank'='2' and r->>'tied'='true'),array['B','C','D'],
 c.label||': reversing B-D newly ties selected B with C/D at rank two') from manual_cases c;
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(public.correct_match_score_v1(c.tournament_id,
 (select schedule_revision from public.tournaments where id=c.tournament_id),
 pg_temp.score_payload(('f4000000-0000-4000-8000-'||lpad((c.n*10000+1005)::text,12,'0'))::uuid,7,13,'done'))->>'code',
 'advancement_tie',c.label||': selected B remaining a contender cannot bypass a new cut tie') from manual_cases c;
reset role;
select is(pg_temp.manual_snapshot(c.tournament_id),c.snapshot,
 c.label||': selected cut tie refusal preserves scores, A E B roster and revision') from manual_before c;
rollback to manual_selected_cut_tie;

-- Reverse A-C: the equal-score A/B/C cycle newly straddles the cut.
savepoint manual_new_cut_tie;
select is((select count(*)
 from jsonb_array_elements(private.score_stage_ranking_v1(c.source_id,
 ('f4000000-0000-4000-8000-'||lpad((c.n*10000+1002)::text,12,'0'))::uuid,7,13,null,'done')->'ranking') r
 where r->>'group'='1' and r->>'rank'='1' and r->>'tied'='true'),3::bigint,
 c.label||': reversing A-C creates a three-team first-place cut tie') from manual_cases c;
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(public.correct_match_score_v1(c.tournament_id,
 (select schedule_revision from public.tournaments where id=c.tournament_id),
 pg_temp.score_payload(('f4000000-0000-4000-8000-'||lpad((c.n*10000+1002)::text,12,'0'))::uuid,7,13,'done'))->>'code',
 'advancement_tie',c.label||': a new cut tie refuses correction') from manual_cases c;
reset role;
select is(pg_temp.manual_snapshot(c.tournament_id),c.snapshot,
 c.label||': new cut tie preserves scores, roster and revision') from manual_before c;
rollback to manual_new_cut_tie;

-- Two open places do not permit splitting a newly tied two-team block:
-- the submitted manual picks are B/E, so only one place belongs to B/C.
savepoint manual_multiple_open_places;
insert into public.tournaments(id,owner_id,name,public_slug)
values ('f5000000-0000-4000-8000-000000000001','00000001-0000-4000-8000-00000000fa01',
 'Manual two-place cut','manual-two-place-cut');
insert into public.divisions(id,tournament_id,name,division_order)
values ('f5000000-0000-4000-8000-000000000002','f5000000-0000-4000-8000-000000000001','Open',1);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
values
 ('f5000000-0000-4000-8000-000000000003','f5000000-0000-4000-8000-000000000001',
  'f5000000-0000-4000-8000-000000000002',1,'Groups','round_robin',
  '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":4,"advanceCount":6,"tiebreakRule":"h2h-diff-v1","crossGroupRule":"manual"}'),
 ('f5000000-0000-4000-8000-000000000004','f5000000-0000-4000-8000-000000000001',
  'f5000000-0000-4000-8000-000000000002',2,'Finals','round_robin',
  '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":1}');
insert into public.teams(id,tournament_id,division_id,name,team_no)
select ('f5000000-0000-4000-8000-'||lpad((100+n)::text,12,'0'))::uuid,
 'f5000000-0000-4000-8000-000000000001','f5000000-0000-4000-8000-000000000002',chr(64+n),n
from generate_series(1,12) n;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select tournament_id,division_id,'f5000000-0000-4000-8000-000000000003',id,(team_no-1)/3+1,team_no
from public.teams where tournament_id='f5000000-0000-4000-8000-000000000001';
-- Each leader wins four times 13:7. Each runner-up beats third place 13:6,
-- then loses the return match 7:13, retaining a one-point head-to-head edge.
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no)
select ('f5000000-0000-4000-8000-'||lpad((1000+(g.no-1)*6+p.round_no)::text,12,'0'))::uuid,
 'f5000000-0000-4000-8000-000000000001','f5000000-0000-4000-8000-000000000002',
 'f5000000-0000-4000-8000-000000000003','rr:g'||g.no||':r'||p.round_no||':m1',p.round_no,g.no,
 a.id,b.id,13,p.score_b,'done',1
from generate_series(1,4) g(no) cross join (values
 (1,1,2,7),(2,1,3,7),(3,2,3,6),(4,1,2,7),(5,1,3,7),(6,3,2,7)
) p(round_no,a,b,score_b)
join public.teams a on a.tournament_id='f5000000-0000-4000-8000-000000000001' and a.team_no=(g.no-1)*3+p.a
join public.teams b on b.tournament_id=a.tournament_id and b.team_no=(g.no-1)*3+p.b;
-- Four guaranteed group winners plus two distinct manual runner-up picks.
-- Receiving entries suffice; no receiving matches or overrides are needed.
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select t.tournament_id,t.division_id,'f5000000-0000-4000-8000-000000000004',t.id,1,p.seed
from (values ('A',1),('D',2),('G',3),('J',4),('B',5),('E',6)) p(name,seed)
join public.teams t on t.tournament_id='f5000000-0000-4000-8000-000000000001' and t.name=p.name;
update public.tournaments set published_at=now(),is_public=true
where id='f5000000-0000-4000-8000-000000000001';
create temporary table manual_multiple_open_before as
select pg_temp.manual_snapshot('f5000000-0000-4000-8000-000000000001') as snapshot;
select is((select array_agg(t.name order by t.name)
 from jsonb_array_elements(private.score_stage_ranking_v1('f5000000-0000-4000-8000-000000000003',
 'f5000000-0000-4000-8000-000000001003',13,7,null,'done')->'ranking') r
 join public.teams t on t.id=(r->>'team_id')::uuid
 where r->>'group'='1' and r->>'rank'='2' and r->>'tied'='true'),array['B','C'],
 'two open places: changing B-C from 13:6 to 13:7 newly ties B/C at rank two');
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(public.correct_match_score_v1('f5000000-0000-4000-8000-000000000001',
 (select schedule_revision from public.tournaments where id='f5000000-0000-4000-8000-000000000001'),
 pg_temp.score_payload('f5000000-0000-4000-8000-000000001003',13,7,'done'))->>'code',
 'advancement_tie','two open places: saved B/E picks cannot split the new B/C tie');
reset role;
select is(pg_temp.manual_snapshot('f5000000-0000-4000-8000-000000000001'),
 (select snapshot from manual_multiple_open_before),
 'two open places: refusal preserves scores, A D G J B E roster and revision');
rollback to manual_multiple_open_places;

-- Filler refresh keeps the drawn source group/rank instead of drawing again.
-- Both fixtures are built while unpublished; all stage config precedes matches.
create temporary table filler_cases as
select n,case when n=1 then 4 else 5 end as group_size,
 ('f6000000-0000-4000-8000-'||lpad((n*10000+1)::text,12,'0'))::uuid as tournament_id,
 ('f6000000-0000-4000-8000-'||lpad((n*10000+2)::text,12,'0'))::uuid as division_id,
 ('f6000000-0000-4000-8000-'||lpad((n*10000+3)::text,12,'0'))::uuid as source_id,
 ('f6000000-0000-4000-8000-'||lpad((n*10000+4)::text,12,'0'))::uuid as destination_id
from generate_series(1,2) n;
grant select on filler_cases to authenticated;
insert into public.tournaments(id,owner_id,name,public_slug)
select tournament_id,'00000001-0000-4000-8000-00000000fa01',
 'Filler refresh '||n,'filler-refresh-'||n from filler_cases;
insert into public.divisions(id,tournament_id,name,division_order)
select division_id,tournament_id,'Open',1 from filler_cases;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select ('f6000000-0000-4000-8000-'||lpad((c.n*10000+100+g.no*10+t.no)::text,12,'0'))::uuid,
 c.tournament_id,c.division_id,g.no::text||chr(64+t.no),g.no*10+t.no
from filler_cases c cross join generate_series(1,3) g(no)
cross join lateral generate_series(1,c.group_size) t(no);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select source_id,tournament_id,division_id,1,'Groups','round_robin',
 '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":3,"advanceCount":6,"crossGroupRule":"stats-v1"}'::jsonb
 ||jsonb_build_object('tiebreakRule',case when n=1 then 'diff-v1' else 'h2h-diff-v1' end)
from filler_cases;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select destination_id,tournament_id,division_id,2,'Finals','single_elim',
 '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"placementScope":2,"pairingRule":"draw-v1","byeRule":"fill-best-next"}'::jsonb
from filler_cases;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select c.tournament_id,c.division_id,c.source_id,t.id,t.team_no/10,
 (t.team_no/10-1)*c.group_size+t.team_no%10
from filler_cases c join public.teams t on t.tournament_id=c.tournament_id;
-- P1 G1: AB 13:12, AC 13:0, AD 13:12, BC 13:12, BD/CD 13:0.
-- P1 G2/G3 have the deterministic A>B>C>D order. P2 has A>B>C=D=E:
-- A beats everyone, B beats C/D/E, and C>D>E>C is a 13:7 cycle.
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no)
select ('f6000000-0000-4000-8000-'||lpad((c.n*10000+1000+g.no*100+p.no)::text,12,'0'))::uuid,
 c.tournament_id,c.division_id,c.source_id,'rr:g'||g.no||':r'||p.no||':m1',p.no,g.no,
 a.id,b.id,case when c.n=2 and p.a=3 and p.b=5 then 7 else 13 end,
 case when c.n=1 and g.no=1 then
   case when (p.a,p.b) in ((1,2),(1,4),(2,3)) then 12 else 0 end
   when c.n=2 and p.a=3 and p.b=5 then 13 else 7 end,'done',1
from filler_cases c cross join generate_series(1,3) g(no) cross join (values
 (1,1,2),(2,1,3),(3,1,4),(4,1,5),(5,2,3),(6,2,4),(7,2,5),(8,3,4),(9,3,5),(10,4,5)
) p(no,a,b)
join public.teams a on a.tournament_id=c.tournament_id and a.team_no=g.no*10+p.a
join public.teams b on b.tournament_id=c.tournament_id and b.team_no=g.no*10+p.b
where p.b<=c.group_size;
insert into public.stage_advancement_overrides(tournament_id,stage_id,team_id,kind,replacement_team_id,created_by)
select c.tournament_id,c.source_id,a.id,'disqualified',d.id,'00000001-0000-4000-8000-00000000fa01'
from filler_cases c
join public.teams a on a.tournament_id=c.tournament_id and a.name='1A'
join public.teams d on d.tournament_id=c.tournament_id and d.name='1D'
where c.n=1;
-- Six formal seats (P1 has D occupying removed A's original rank-one seat)
-- and two lowest-seeded fillers, drawn from G1/G2 rank three. Every first-round
-- pair uses different source groups; G3 contributes no drawn filler.
create temporary table filler_seats as
select c.*,p.seed,p.grp,p.rank,t.id as team_id
from filler_cases c cross join (values
 (1,1,1),(2,2,1),(3,3,1),(4,3,2),(5,1,2),(6,2,2),(7,1,3),(8,2,3)
) p(seed,grp,rank)
join public.teams t on t.tournament_id=c.tournament_id
 and t.team_no=p.grp*10+case when c.n=1 and p.grp=1 and p.rank=1 then 4 else p.rank end;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select tournament_id,division_id,destination_id,team_id,null,seed from filler_seats;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no)
select ('f6000000-0000-4000-8000-'||lpad((c.n*10000+2000+p.round_no*100+p.no)::text,12,'0'))::uuid,
 c.tournament_id,c.division_id,c.destination_id,'se:r'||p.round_no||':m'||p.no,p.round_no,
 a.team_id,b.team_id,'pending',1
from filler_cases c cross join (values
 (1,1,1,8),(1,2,4,5),(1,3,2,7),(1,4,3,6),
 (2,1,null,null),(2,2,null,null),(3,1,null,null)
) p(round_no,no,a,b)
left join filler_seats a on a.n=c.n and a.seed=p.a
left join filler_seats b on b.n=c.n and b.seed=p.b;
insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,created_by)
select c.tournament_id,c.division_id,c.destination_id,1,jsonb_build_object(
 'version',1,'kind','advancement','method','fill-best-next','pairingRule','draw-v1',
 'byeRule','fill-best-next','sourceGroupCount',3,
 'inputTeamIds',(select jsonb_agg(team_id order by team_id) from filler_seats where n=c.n),
 'qualified',(select jsonb_agg(jsonb_build_object('teamId',team_id,'group',grp,'rank',rank) order by grp,rank)
   from filler_seats where n=c.n and seed<=6),
 'fillers',(select jsonb_agg(jsonb_build_object('teamId',team_id,'group',grp,'rank',rank,'order',seed-6) order by seed)
   from filler_seats where n=c.n and seed>6),
 'seeds',(select jsonb_agg(jsonb_build_object('seed',seed,'teamId',team_id,'group',grp,'rank',rank,
   'source',case when seed<=6 then 'qualified' else 'fill' end) order by seed) from filler_seats where n=c.n),
 'byeTeamIds','[]'::jsonb,
 'firstRound',(select jsonb_agg(jsonb_build_object('matchKey',match_key,'teamAId',team_a_id,'teamBId',team_b_id) order by match_key)
   from public.matches where stage_id=c.destination_id and round_no=1)),
 '00000001-0000-4000-8000-00000000fa01'
from filler_cases c;
create temporary table filler_rankings as
select c.n,
 private.score_stage_ranking_v1(c.source_id,null,null,null,null,null)->'ranking' as before_ranking,
 private.score_stage_ranking_v1(c.source_id,
   case when c.n=1 then 'f6000000-0000-4000-8000-000000011102'::uuid
     else 'f6000000-0000-4000-8000-000000021308'::uuid end,
   case when c.n=1 then 0 else 13 end,case when c.n=1 then 13 else 6 end,null,'done')->'ranking' as after_ranking
from filler_cases c;

update public.tournaments set published_at=now(),is_public=true
where id in (select tournament_id from filler_cases);
create temporary table filler_before as
select c.*,pg_temp.manual_snapshot(c.tournament_id) as snapshot from filler_cases c;
-- P1: correcting A-C flips A>B>C>D to C>B>A>D. A is still disqualified,
-- and the drawn G1 rank-three seat must not move to a fresh G2/G3 filler draw.
select is((select jsonb_build_array(
 (select jsonb_agg(t.name order by (r->>'rank')::integer) from jsonb_array_elements(f.before_ranking) r
  join public.teams t on t.id=(r->>'team_id')::uuid where r->>'group'='1'),
 (select jsonb_agg(t.name order by (r->>'rank')::integer) from jsonb_array_elements(f.after_ranking) r
  join public.teams t on t.id=(r->>'team_id')::uuid where r->>'group'='1'))
 from filler_rankings f where n=1),'[["1A","1B","1C","1D"],["1C","1B","1A","1D"]]'::jsonb,
 'P1: correcting A-C makes disqualified A the occupant of the fixed G1 rank-three filler seat');
select is((select array_agg(t.name order by e.seed_in_stage) from filler_cases c
 join public.stage_entries e on e.stage_id=c.destination_id join public.teams t on t.id=e.team_id where c.n=1),
 array['1D','2A','3A','3B','1B','2B','1C','2C'],
 'P1: submitted roster has replacement D and drawn filler C, with no removed A');
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(public.correct_match_score_v1(c.tournament_id,
 (select schedule_revision from public.tournaments where id=c.tournament_id),
 pg_temp.score_payload('f6000000-0000-4000-8000-000000011102',0,13,'done'))->>'code',
 'advancement_tie','P1: fixed G1 rank-three filler refuses removed A instead of redrawing source groups')
from filler_cases c where n=1;
reset role;
select is((select jsonb_build_array(score_a,score_b) from public.matches
 where id='f6000000-0000-4000-8000-000000011102'),'[13,0]'::jsonb,
 'P1: removed filler refusal preserves the original A-C score');
select is(pg_temp.manual_snapshot(c.tournament_id),c.snapshot,
 'P1: refusal atomically preserves all matches, stage entries, current draw, audits and schedule revision')
from filler_before c where n=1;
select ok(not exists(select 1 from filler_cases c join public.teams a on a.tournament_id=c.tournament_id and a.name='1A'
 join public.stage_entries e on e.stage_id=c.destination_id and e.team_id=a.id where c.n=1)
 and not exists(select 1 from filler_cases c join public.teams a on a.tournament_id=c.tournament_id and a.name='1A'
 join public.matches m on m.stage_id=c.destination_id and a.id in (m.team_a_id,m.team_b_id) where c.n=1)
 and not exists(select 1 from filler_cases c join public.teams a on a.tournament_id=c.tournament_id and a.name='1A'
 join public.stage_draws d on d.stage_id=c.destination_id and d.is_current
 where c.n=1 and d.snapshot->'inputTeamIds' @> jsonb_build_array(a.id)),
 'P1: disqualified A never reappears in the receiving roster, matches or current draw');

-- P2: all three groups start with C/D/E tied at rank three. Only undrawn G3
-- changes, so both drawn G1/G2 tie sets and their eligible fillers survive.
select is((select jsonb_agg(jsonb_build_array(
 (select jsonb_agg(t.name order by t.name) from jsonb_array_elements(f.before_ranking) r
  join public.teams t on t.id=(r->>'team_id')::uuid where (r->>'group')::integer=g.no and r->>'rank'='3'),
 (select jsonb_agg(t.name order by t.name) from jsonb_array_elements(f.after_ranking) r
  join public.teams t on t.id=(r->>'team_id')::uuid where (r->>'group')::integer=g.no and r->>'rank'='3')) order by g.no)
 from filler_rankings f cross join generate_series(1,3) g(no) where f.n=2),
 '[[["1C","1D","1E"],["1C","1D","1E"]],[["2C","2D","2E"],["2C","2D","2E"]],[["3C","3D","3E"],["3C"]]]'::jsonb,
 'P2: only the undrawn third group changes its full rank-three source set');
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(public.correct_match_score_v1(c.tournament_id,
 (select schedule_revision from public.tournaments where id=c.tournament_id),
 pg_temp.score_payload('f6000000-0000-4000-8000-000000021308',13,6,'done'))->>'code',
 'applied','P2: correcting undrawn G3 C-D preserves the eligible drawn G1/G2 tied fillers')
from filler_cases c where n=2;
reset role;
select is((select jsonb_build_array(score_a,score_b) from public.matches
 where id='f6000000-0000-4000-8000-000000021308'),'[13,6]'::jsonb,
 'P2: the undrawn group C-D correction persists');
select is((select d.snapshot->'fillers' from filler_cases c
 join public.stage_draws d on d.stage_id=c.destination_id and d.is_current where c.n=2),
 (select snapshot#>'{draws,0,snapshot,fillers}' from filler_before where n=2),
 'P2: both drawn filler identities, source groups/ranks and orders remain unchanged');
select is(pg_temp.manual_snapshot(c.tournament_id)-'matches'-'revision',c.snapshot-'matches'-'revision',
 'P2: successful correction preserves stage entries, full current draw and draw audits') from filler_before c where n=2;
select is((select schedule_revision from public.tournaments where id=c.tournament_id),
 (c.snapshot->>'revision')::bigint+1,'P2: score correction with unchanged drawn fillers bumps revision exactly once')
from filler_before c where n=2;

-- W1: use the same five-team result and cutoff as the TypeScript cases.
create temporary table w1_advancement_cases as
select case_no, label, replace(data::text,'f4500000-','f57900' || lpad(case_no::text,2,'0') || '-')::jsonb as data,
  ('f5791000-0000-4000-8000-' || lpad(case_no::text,12,'0'))::uuid as division_id,
  ('f5792000-0000-4000-8000-' || lpad(case_no::text,12,'0'))::uuid as stage_id
from manual_ranking_cases where label like 'W1 Swiss%';

set local session_replication_role = replica;
insert into public.divisions(id,tournament_id,name,division_order)
select division_id,'00000002-0000-4000-8000-00000000fa01',label,100+case_no from w1_advancement_cases;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select (t->>'id')::uuid,'00000002-0000-4000-8000-00000000fa01',division_id,t->>'name',ord::integer
from w1_advancement_cases cross join lateral jsonb_array_elements(data->'teams') with ordinality as team(t,ord);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select stage_id,'00000002-0000-4000-8000-00000000fa01',division_id,1,label,'swiss',data#>'{stage,config}'
from w1_advancement_cases;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select '00000002-0000-4000-8000-00000000fa01',division_id,stage_id,(e->>'teamId')::uuid,(e->>'groupNo')::integer,ord::integer
from w1_advancement_cases cross join lateral jsonb_array_elements(data->'entries') with ordinality as entry(e,ord);
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,score_a,score_b,court_no,status)
select '00000002-0000-4000-8000-00000000fa01',division_id,stage_id,m->>'matchKey',(m->>'roundNo')::integer,
  (m->>'teamAId')::uuid,(m->>'teamBId')::uuid,(m->>'scoreA')::integer,(m->>'scoreB')::integer,
  case when m->>'teamAId' is not null and m->>'teamBId' is not null then 1 end,
  (case when m->>'scoreA' is null then 'pending' else 'done' end)::public.match_status
from w1_advancement_cases cross join lateral jsonb_array_elements(data->'matches') as match(m);
set local session_replication_role = origin;

create temporary table w1_advancement_rankings as
select c.*, private.score_stage_ranking_v1(c.stage_id,null,null,null,null,null)->'ranking' as ranking_before,
  private.score_stage_ranking_v1(c.stage_id,m.id,(data#>>'{correction,scoreA}')::integer,
    (data#>>'{correction,scoreB}')::integer,null,'done')->'ranking' as ranking_after
from w1_advancement_cases c join public.matches m
  on m.stage_id=c.stage_id and m.match_key=c.data#>>'{correction,matchKey}';

select is((select jsonb_agg(jsonb_build_object('teamId',r->>'team_id','rank',r->'rank') order by (r->>'rank')::integer)
  from jsonb_array_elements(ranking_before) r), data->'expected', label || ' before correction: rank')
from w1_advancement_rankings;
select is((select jsonb_agg(q->'team_id' order by (q->>'rank')::integer)
  from jsonb_array_elements(private.score_qualifiers_v1(stage_id,ranking_before)->'qualified') q),
  (data#>'{expected,0,teamId}') || (data#>'{expected,1,teamId}')
    || (data#>'{expected,2,teamId}') || (data#>'{expected,3,teamId}'),
  label || ' before correction: top four qualify')
from w1_advancement_rankings;
select is((select jsonb_agg(team.name order by (r->>'rank')::integer)
  from jsonb_array_elements(ranking_after) r join public.teams team on team.id=(r->>'team_id')::uuid),
  data#>'{correction,rankedTeamNames}', label || ' after hypothetical correction: rank')
from w1_advancement_rankings;
select is((select jsonb_agg(team.name order by (q->>'rank')::integer)
  from jsonb_array_elements(private.score_qualifiers_v1(stage_id,ranking_after)->'qualified') q
  join public.teams team on team.id=(q->>'team_id')::uuid),
  (data#>'{correction,rankedTeamNames}')-4, label || ' after hypothetical correction: top four qualify')
from w1_advancement_rankings;

select * from finish();
rollback;
