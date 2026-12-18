begin;
select no_plan();
-- S5 contract: exercise the installed v2 RPC, with transaction-local fixtures only.
create function pg_temp.s5id(n integer) returns uuid language sql immutable as $$
  select ('f5500000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;
insert into auth.users(id,email) values(pg_temp.s5id(1),'s5-owner@example.test');
insert into public.tournaments(id,owner_id,name,public_slug)
values(pg_temp.s5id(2),pg_temp.s5id(1),'S5 test','s5-playing-test');
insert into public.divisions(id,tournament_id,name,division_order)
values(pg_temp.s5id(3),pg_temp.s5id(2),'Open',1);
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.s5id(10+n),pg_temp.s5id(2),pg_temp.s5id(3),'Team '||n,n from generate_series(1,4) n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
values(pg_temp.s5id(20),pg_temp.s5id(2),pg_temp.s5id(3),1,'Groups','round_robin',
'{"format":"round_robin","pointsToWin":11,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
(pg_temp.s5id(21),pg_temp.s5id(2),pg_temp.s5id(3),2,'Final','single_elim',
'{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.s5id(2),pg_temp.s5id(3),pg_temp.s5id(20),pg_temp.s5id(10+n),1,n from generate_series(1,4) n;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,score_a,score_b,status,actual_started_at)
values(pg_temp.s5id(30),pg_temp.s5id(2),pg_temp.s5id(3),pg_temp.s5id(20),'rr:g1:r1:m1',1,pg_temp.s5id(11),pg_temp.s5id(12),5,3,'playing','2026-11-11T09:00:00Z'),
(pg_temp.s5id(31),pg_temp.s5id(2),pg_temp.s5id(3),pg_temp.s5id(21),'se:r1:m1',1,pg_temp.s5id(11),pg_temp.s5id(12),5,3,'playing','2026-11-11T09:00:00Z'),
(pg_temp.s5id(32),pg_temp.s5id(2),pg_temp.s5id(3),pg_temp.s5id(21),'se:r1:m2',1,pg_temp.s5id(13),pg_temp.s5id(14),null,null,'pending',null),
(pg_temp.s5id(33),pg_temp.s5id(2),pg_temp.s5id(3),pg_temp.s5id(21),'se:r2:m1',2,null,null,null,null,'pending',null);
-- Publication fixture follows the established atomic-score test convention.
set local session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id=pg_temp.s5id(2);
set local session_replication_role=origin;
create function pg_temp.s5score(n integer,a integer,b integer,state text) returns jsonb language plpgsql as $$
declare payload jsonb; result jsonb;
begin
  select jsonb_build_object('version',1,'target',jsonb_build_object('expected',jsonb_build_object(
    'id',m.id,'tournament_id',m.tournament_id,'division_id',m.division_id,'stage_id',m.stage_id,
    'match_key',m.match_key,'team_a_id',m.team_a_id,'team_b_id',m.team_b_id,
    'score_a',m.score_a,'score_b',m.score_b,'end_scores',m.end_scores,'status',m.status,
    'actual_started_at',m.actual_started_at),'next',jsonb_build_object(
    'score_a',a,'score_b',b,'end_scores',null,'status',state))) into payload
  from public.matches m where id=pg_temp.s5id(n);
  perform set_config('request.jwt.claim.sub',pg_temp.s5id(1)::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.s5id(1),'role','authenticated')::text,true);
  perform set_config('private.schedule_revision_markers','',true);
  execute 'set local role authenticated';
  result:=public.correct_match_score_v2(pg_temp.s5id(2),payload);
  execute 'reset role';
  return result;
end;
$$;
create temporary table s5_before as select schedule_revision from public.tournaments where id=pg_temp.s5id(2);
-- Finish the other five fixtures: target 30 is the group's final unplayed match.
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status)
select pg_temp.s5id(40+n),pg_temp.s5id(2),pg_temp.s5id(3),pg_temp.s5id(20),k,r,1,
pg_temp.s5id(a),pg_temp.s5id(b),sa,sb,'done'
from (values (1,'rr:g1:r1:m2',1,13,14,11,5),(2,'rr:g1:r2:m1',2,11,13,11,4),
(3,'rr:g1:r2:m2',2,12,14,11,3),(4,'rr:g1:r3:m1',3,11,14,11,2),
(5,'rr:g1:r3:m2',3,12,13,11,6)) fixtures(n,k,r,a,b,sa,sb);
update public.matches set group_no=1 where id=pg_temp.s5id(30);
-- Compare the final ranking/tiebreak result with an ordinary 11:0 score witness.
create temporary table s5_ordinary_rank as select private.score_stage_ranking_v1(
pg_temp.s5id(20),pg_temp.s5id(30),11,0,null,'done') as ranking;
-- Fixture setup changed revision; measure only the actual RPC from this point.
update s5_before set schedule_revision=(select schedule_revision from public.tournaments where id=pg_temp.s5id(2));
select is(pg_temp.s5score(30,13,0,'done')->>'code','invalid_payload','11-point stage rejects 13:0');
select is(pg_temp.s5score(30,11,0,'done')->>'code','applied','playing 5:3 forfeits to 11:0');
select is((select jsonb_build_array(score_a,score_b,end_scores,status,actual_started_at) from public.matches where id=pg_temp.s5id(30)),
jsonb_build_array(11,0,null,'done','2026-11-11T09:00:00+00:00'::timestamptz),'final score replaces playing score and retains start');
select is((select schedule_revision from public.tournaments where id=pg_temp.s5id(2)),(select schedule_revision+1 from s5_before),'forfeit increments revision once');
select is(private.score_stage_ranking_v1(pg_temp.s5id(20),null,null,null,null,null),
(select ranking from s5_ordinary_rank),'final playing forfeit ranking and tiebreak equal ordinary score');
select is(private.score_stage_ranking_v1(pg_temp.s5id(20),null,null,null,null,null)->'ok','true'::jsonb,'completed group ranking succeeds');
select is((select count(*)::integer from public.push_outbox where match_id=pg_temp.s5id(30) and kind='match_result'),1,'forfeit enqueues one result');
update public.push_outbox set sent_at=now() where match_id=pg_temp.s5id(30) and kind='match_result';
select is(pg_temp.s5score(30,11,0,'playing')->>'code','applied','reopen retains final score');
select is((select count(*)::integer from public.push_outbox where match_id=pg_temp.s5id(30) and kind='match_result'),1,'reopen enqueues no result');
select is(pg_temp.s5score(30,11,0,'done')->>'code','applied','reopened match saves again');
select is((select count(*)::integer from public.push_outbox where match_id=pg_temp.s5id(30) and kind='match_result'),2,'save after delivered result enqueues second result');
select is(pg_temp.s5score(31,13,0,'done')->>'code','applied','elimination playing forfeit accepted');
select is((select team_a_id from public.matches where id=pg_temp.s5id(33)),pg_temp.s5id(11),'winner advances');
select is(pg_temp.s5score(31,13,0,'playing')->>'code','applied','elimination score reopens');
select is((select team_a_id from public.matches where id=pg_temp.s5id(33)),null::uuid,'reopen clears propagated winner');
select is(pg_temp.s5score(31,13,0,'done')->>'code','applied','elimination saves again');
select is(pg_temp.s5score(32,13,0,'done')->>'code','applied','other feeder completes');
update public.matches set status='playing',score_a=0,score_b=0,actual_started_at='2026-11-11T10:00:00Z' where id=pg_temp.s5id(33);
create temporary table s5_blocked_before as select jsonb_agg(to_jsonb(m) order by id) as rows from public.matches m where tournament_id=pg_temp.s5id(2);
select is(pg_temp.s5score(31,13,0,'playing')->>'code','blocked_dependency','started downstream blocks reopen');
select is((select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id=pg_temp.s5id(2)),(select rows from s5_blocked_before),'blocked reopen changes no matches');
select * from finish();
rollback;
