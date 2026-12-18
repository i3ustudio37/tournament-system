begin;
select no_plan();
create function pg_temp.cid(n integer) returns uuid language sql immutable as $$
 select ('97000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.req() returns void language plpgsql as $$ begin
 perform set_config('request.jwt.claim.sub',pg_temp.cid(1)::text,true);
 perform set_config('private.schedule_revision_markers','',true);
end $$;
create function pg_temp.payload(n integer, kind text) returns jsonb language sql as $$
 select case when kind='score' then jsonb_build_object('version',1,'target',jsonb_build_object(
 'expected', jsonb_build_object('id',m.id,'tournament_id',m.tournament_id,'division_id',m.division_id,'stage_id',m.stage_id,'match_key',m.match_key,'team_a_id',m.team_a_id,'team_b_id',m.team_b_id,'score_a',m.score_a,'score_b',m.score_b,'end_scores',m.end_scores,'status',m.status,'actual_started_at',m.actual_started_at),
 'next',jsonb_build_object('score_a',5,'score_b',2,'end_scores',null,'status','playing')))
 else jsonb_build_object('version',1,'action','start','expected',jsonb_build_object(
 'id',m.id,'tournament_id',m.tournament_id,'division_id',m.division_id,'stage_id',m.stage_id,
 'match_key',m.match_key,'team_a_id',m.team_a_id,'team_b_id',m.team_b_id,
 'score_a',m.score_a,'score_b',m.score_b,'end_scores',m.end_scores,'status',m.status,
 'actual_started_at',m.actual_started_at)) end from public.matches m where id=pg_temp.cid(n) $$;
insert into auth.users(id,email) values(pg_temp.cid(1),'c-owner@example.test'),(pg_temp.cid(2),'c-other@example.test');
insert into public.tournaments(id,owner_id,name,public_slug) values(pg_temp.cid(100),pg_temp.cid(1),'C concurrency','c-concurrency');
insert into public.divisions(id,tournament_id,name,division_order) values(pg_temp.cid(200),pg_temp.cid(100),'Open',1);
insert into public.teams(id,tournament_id,division_id,name,team_no)
 select pg_temp.cid(400+n),pg_temp.cid(100),pg_temp.cid(200),'Team '||n,n from generate_series(1,4) n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
 values(pg_temp.cid(300),pg_temp.cid(100),pg_temp.cid(200),1,'Round robin','round_robin',
 '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id)
 select pg_temp.cid(500+n),pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),'rr:r1:m'||n,1,pg_temp.cid(401),pg_temp.cid(402)
 from generate_series(1,4) n;
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where id=pg_temp.cid(100);
set local session_replication_role=origin;
create temp table old_screens as select n,pg_temp.payload(500+n,case when n<=2 then 'score' else 'start' end) payload,
 (select schedule_revision from public.tournaments where id=pg_temp.cid(100)) revision from generate_series(1,4) n;
select pg_temp.req();
select is(public.correct_match_score_v2(pg_temp.cid(100),(select payload from old_screens where n=1))->>'code','applied','A score succeeds');
select pg_temp.req();
select is(public.correct_match_score_v2(pg_temp.cid(100),(select payload from old_screens where n=2))->>'code','applied','B old screen succeeds after A advances revision');
select pg_temp.req();
select is(public.correct_match_score_v2(pg_temp.cid(100),(select payload from old_screens where n=1))->>'code','stale_target','same target old screen rejected');
select is((select score_a from public.matches where id=pg_temp.cid(501)),5,'first score preserved');
select pg_temp.req();
select is(public.correct_match_score_v1(pg_temp.cid(100),(select revision from old_screens where n=1),
 (select jsonb_set(payload,'{target,expected}',(payload#>'{target,expected}')-'actual_started_at') from old_screens where n=1))->>'code','stale_revision','v1 global CAS remains');
select pg_temp.req();
select is(public.set_match_start_v2(pg_temp.cid(100),(select payload from old_screens where n=3))->>'code','applied','start A succeeds');
select pg_temp.req();
select is(public.set_match_start_v2(pg_temp.cid(100),(select payload from old_screens where n=4))->>'code','applied','start B old screen succeeds');
select pg_temp.req();
select is(public.set_match_start_v2(pg_temp.cid(100),(select payload from old_screens where n=3))->>'code','stale_target','same start old screen rejected');
select is((select schedule_revision from public.tournaments where id=pg_temp.cid(100)),(select revision+4 from old_screens where n=1),'each successful call increments exactly once');
select * from finish();
rollback;
