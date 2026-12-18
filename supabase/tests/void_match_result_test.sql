begin;
select no_plan();
-- M47 void_match_result_v1 (plan U1, docs/result-unwind-plan.md §3.2 / §4
-- "U1 驗收" item 1). Run through supabase/tests/void_match_result.sh.
create function pg_temp.id(n integer) returns uuid language sql immutable as $$
 select ('f4700000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.request(n integer default 1) returns void language plpgsql as $$
begin
 perform set_config('request.jwt.claim.sub',pg_temp.id(n)::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.id(n),'role','authenticated')::text,true);
 perform set_config('private.schedule_revision_markers','',true);
end; $$;
create function pg_temp.expected(mid uuid) returns jsonb language sql stable as $$
 select jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,
 'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,
 'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status,'actual_started_at',actual_started_at)
 from public.matches where id=mid;
$$;
create function pg_temp.rev(t uuid default null) returns bigint language sql stable as $$
 select schedule_revision from public.tournaments where id=coalesce(t,pg_temp.id(10));
$$;
create function pg_temp.void(mid uuid,rev bigint default null,exp jsonb default null) returns jsonb language plpgsql as $$
begin
 perform pg_temp.request();
 return public.void_match_result_v1(pg_temp.id(10),mid,coalesce(exp,pg_temp.expected(mid)),coalesce(rev,pg_temp.rev()));
end; $$;
create function pg_temp.code(mid uuid,rev bigint default null,exp jsonb default null) returns text language sql as $$
 select pg_temp.void(mid,rev,exp)->>'code';
$$;
-- Everything a refusal must leave untouched.
create function pg_temp.state() returns jsonb language sql stable as $$
 select jsonb_build_object(
  'matches',(select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id=pg_temp.id(10)),
  'revision',pg_temp.rev(),
  'voids',(select count(*) from public.match_score_voids where tournament_id=pg_temp.id(10)),
  'outbox',(select coalesce(jsonb_agg(to_jsonb(o) order by id),'[]') from public.push_outbox o where tournament_id=pg_temp.id(10)),
  'log',(select count(*) from public.operation_log where tournament_id=pg_temp.id(10)));
$$;
create function pg_temp.fill_stage(sid uuid) returns void language plpgsql as $$declare r jsonb;begin
 perform pg_temp.request();
 for r in select value from jsonb_array_elements(private.atomic_score_stage_plan_v1(sid,null,null,null,null,null,'{}',true)->'rows') loop
  update public.matches set team_a_id=(r->>'new_a')::uuid,team_b_id=(r->>'new_b')::uuid
   where id=(r->>'match_id')::uuid and tournament_id=pg_temp.id(10)
   and (team_a_id is distinct from (r->>'new_a')::uuid or team_b_id is distinct from (r->>'new_b')::uuid);
 end loop;end;$$;
create function pg_temp.finish(mid uuid,a integer default 13,b integer default 2) returns void language plpgsql as $$begin
 perform pg_temp.request();
 update public.matches set score_a=a,score_b=b,status='done' where id=mid and tournament_id=pg_temp.id(10);
end;$$;
create function pg_temp.invariant(sid uuid) returns boolean language sql as $$
 select not exists(select 1 from jsonb_array_elements(private.atomic_score_stage_plan_v1(sid,null,null,null,null,null,'{}',true)->'rows') r
 where r->'old_a' is distinct from r->'new_a' or r->'old_b' is distinct from r->'new_b');
$$;
create function pg_temp.log_count(mid uuid,act text default null) returns bigint language sql stable as $$
 select count(*) from public.operation_log where tournament_id=pg_temp.id(10) and match_id=mid and (act is null or action=act);
$$;

-- == Fixture ===================================================================
insert into auth.users(id,email) values(pg_temp.id(1),'m47-owner@example.test'),(pg_temp.id(2),'m47-other@example.test');
insert into public.tournaments(id,owner_id,name,public_slug) values
 (pg_temp.id(10),pg_temp.id(1),'Void','m47-void'),(pg_temp.id(11),pg_temp.id(1),'Other','m47-other');
insert into public.courts(tournament_id,court_no) select pg_temp.id(10),n from generate_series(1,4)n;
insert into public.divisions(id,tournament_id,name,division_order) values
 (pg_temp.id(20),pg_temp.id(10),'Open',1),(pg_temp.id(21),pg_temp.id(10),'Bye',2),
 (pg_temp.id(22),pg_temp.id(10),'DE',3),(pg_temp.id(23),pg_temp.id(10),'GDE',4),(pg_temp.id(24),pg_temp.id(11),'Other',1);
insert into public.teams(id,tournament_id,division_id,name,team_no) select pg_temp.id(100+n),pg_temp.id(10),pg_temp.id(20),'Open '||n,n from generate_series(1,4)n;
insert into public.teams(id,tournament_id,division_id,name,team_no) select pg_temp.id(110+n),pg_temp.id(10),pg_temp.id(21),'Bye '||n,10+n from generate_series(1,3)n;
insert into public.teams(id,tournament_id,division_id,name,team_no) select pg_temp.id(120+n),pg_temp.id(10),pg_temp.id(22),'DE '||n,20+n from generate_series(1,4)n;
insert into public.teams(id,tournament_id,division_id,name,team_no) select pg_temp.id(130+n),pg_temp.id(10),pg_temp.id(23),'GDE '||n,30+n from generate_series(1,8)n;
insert into public.teams(id,tournament_id,division_id,name,team_no) select pg_temp.id(140+n),pg_temp.id(11),pg_temp.id(24),'Other '||n,n from generate_series(1,2)n;
-- Open: round robin prelim (advance 4) -> 4-team single elimination.
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
 (pg_temp.id(30),pg_temp.id(10),pg_temp.id(20),1,'Prelim','round_robin','{"format":"round_robin","groupCount":1,"advanceCount":4,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
 (pg_temp.id(31),pg_temp.id(10),pg_temp.id(20),2,'Final','single_elim','{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage)
 select pg_temp.id(10),pg_temp.id(20),s,pg_temp.id(100+n),n from generate_series(1,4)n,(values(pg_temp.id(30)),(pg_temp.id(31)))x(s);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values
 (pg_temp.id(301),pg_temp.id(10),pg_temp.id(20),pg_temp.id(30),'rr:g1:r1:m1',1,1,1,pg_temp.id(101),pg_temp.id(102),1,'2026-11-25 09:00+08'),
 (pg_temp.id(311),pg_temp.id(10),pg_temp.id(20),pg_temp.id(31),'se:r1:m1',1,11,null,pg_temp.id(101),pg_temp.id(104),1,'2026-11-25 10:00+08'),
 (pg_temp.id(312),pg_temp.id(10),pg_temp.id(20),pg_temp.id(31),'se:r1:m2',1,12,null,pg_temp.id(102),pg_temp.id(103),2,'2026-11-25 10:00+08'),
 (pg_temp.id(313),pg_temp.id(10),pg_temp.id(20),pg_temp.id(31),'se:r2:m1',2,13,null,null,null,1,'2026-11-25 11:00+08');
-- Bye: 3 entrants, seed 1 has a bye (no court, no time).
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
 (pg_temp.id(40),pg_temp.id(10),pg_temp.id(21),1,'Prelim','round_robin','{"format":"round_robin","groupCount":1,"advanceCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
 (pg_temp.id(41),pg_temp.id(10),pg_temp.id(21),2,'Final','single_elim','{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage)
 select pg_temp.id(10),pg_temp.id(21),s,pg_temp.id(110+n),n from generate_series(1,3)n,(values(pg_temp.id(40)),(pg_temp.id(41)))x(s);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values
 (pg_temp.id(411),pg_temp.id(10),pg_temp.id(21),pg_temp.id(41),'se:r1:m1',1,41,pg_temp.id(111),null,null,null),
 (pg_temp.id(412),pg_temp.id(10),pg_temp.id(21),pg_temp.id(41),'se:r1:m2',1,42,pg_temp.id(112),pg_temp.id(113),3,'2026-11-25 10:00+08'),
 (pg_temp.id(413),pg_temp.id(10),pg_temp.id(21),pg_temp.id(41),'se:r2:m1',2,43,null,null,3,'2026-11-25 11:00+08');
-- DE: one 4-team double elimination stage.
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
 (pg_temp.id(50),pg_temp.id(10),pg_temp.id(22),1,'DE','double_elim','{"format":"double_elim","placementScope":2,"advanceCount":null,"grandFinal":"single","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage)
 select pg_temp.id(10),pg_temp.id(22),pg_temp.id(50),pg_temp.id(120+n),n from generate_series(1,4)n;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at)
 select pg_temp.id(500+n),pg_temp.id(10),pg_temp.id(22),pg_temp.id(50),k,1,50+n,
 case n when 1 then pg_temp.id(121) when 2 then pg_temp.id(122) end,
 case n when 1 then pg_temp.id(124) when 2 then pg_temp.id(123) end,4,'2026-11-25 12:00+08'
 from (values(1,'de:wb:r1:m1'),(2,'de:wb:r1:m2'),(3,'de:wb:r2:m1'),(4,'de:lb:r1:m1'),(5,'de:lb:r2:m1'),(6,'de:gf:1')) x(n,k);
-- GDE: RR prior (advance 8) -> 2 groups of group double elimination -> SE.
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
 (pg_temp.id(60),pg_temp.id(10),pg_temp.id(23),1,'Prior','round_robin','{"format":"round_robin","groupCount":1,"advanceCount":8,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
 (pg_temp.id(61),pg_temp.id(10),pg_temp.id(23),2,'Groups','group_double_elim','{"format":"group_double_elim","groupCount":2,"groupMethod":"seed","sameUnit":"separate","placementScope":2,"placementRule":"band","tieMode":"playoff","advanceCount":4,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
 (pg_temp.id(62),pg_temp.id(10),pg_temp.id(23),3,'Next','single_elim','{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
 select pg_temp.id(10),pg_temp.id(23),pg_temp.id(61),pg_temp.id(130+n),1+(n-1)/4,n from generate_series(1,8)n;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at)
 select pg_temp.id(600+g*10+n),pg_temp.id(10),pg_temp.id(23),pg_temp.id(61),'gde:g'||g||':'||k,1,60+g*10+n,g,
 case n when 1 then pg_temp.id(130+(g-1)*4+1) when 2 then pg_temp.id(130+(g-1)*4+2) end,
 case n when 1 then pg_temp.id(130+(g-1)*4+4) when 2 then pg_temp.id(130+(g-1)*4+3) end,2,'2026-11-25 13:00+08'
 from generate_series(1,2)g cross join (values(1,'wb:r1:m1'),(2,'wb:r1:m2'),(3,'wb:r2:m1'),(4,'lb:r1:m1'),(5,'lb:r2:m1'))x(n,k);
-- Another tournament of the same owner.
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
 (pg_temp.id(70),pg_temp.id(11),pg_temp.id(24),1,'Other','single_elim','{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,score_a,score_b,status)
 values(pg_temp.id(701),pg_temp.id(11),pg_temp.id(24),pg_temp.id(70),'se:r1:m1',1,1,pg_temp.id(141),pg_temp.id(142),13,2,'done');
set local session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id in(pg_temp.id(10),pg_temp.id(11));
set local session_replication_role=origin;

-- Results: Open semifinal 1 normal, semifinal 2 by forfeit (existing RPC), final played.
select pg_temp.finish(pg_temp.id(301),13,5);
select pg_temp.finish(pg_temp.id(311));
select pg_temp.request();
select is(public.forfeit_match_v1(pg_temp.id(10),jsonb_build_object('version',1,'target',jsonb_build_object(
 'expected',pg_temp.expected(pg_temp.id(312)),'next',jsonb_build_object('score_a',13,'score_b',0,'end_scores',null,'status','done'))),'b')->>'code',
 'applied','fixture: semifinal 2 is a forfeit result');
select pg_temp.fill_stage(pg_temp.id(31));
select ok(team_a_id=pg_temp.id(101) and team_b_id=pg_temp.id(102),'fixture: final seated from both semifinals') from public.matches where id=pg_temp.id(313);
select pg_temp.request();
update public.matches set score_a=13,score_b=7,status='done',actual_started_at='2026-11-25 11:02+08' where id=pg_temp.id(313);
-- Bye division: bye seats seed 1 in the final; semifinal 2 played; final played.
select pg_temp.fill_stage(pg_temp.id(41));
select pg_temp.finish(pg_temp.id(412));
select pg_temp.fill_stage(pg_temp.id(41));
select ok(team_a_id=pg_temp.id(111) and team_b_id=pg_temp.id(112),'fixture: bye final seated') from public.matches where id=pg_temp.id(413);
select pg_temp.finish(pg_temp.id(413));
-- DE: winners round 1 played.
select pg_temp.finish(pg_temp.id(501)); select pg_temp.finish(pg_temp.id(502));
select pg_temp.fill_stage(pg_temp.id(50));
-- GDE: group 1 winners round 1, winners final and losers round 1 played.
select pg_temp.finish(pg_temp.id(611)); select pg_temp.finish(pg_temp.id(612));
select pg_temp.fill_stage(pg_temp.id(61));
select pg_temp.finish(pg_temp.id(613)); select pg_temp.finish(pg_temp.id(614));
select pg_temp.fill_stage(pg_temp.id(61));
select ok(pg_temp.invariant(s),'fixture: stage graph consistent '||s) from (values(pg_temp.id(31)),(pg_temp.id(41)),(pg_temp.id(50)),(pg_temp.id(61)))x(s);

-- == Privileges and attributes =================================================
select ok(not has_function_privilege(r,'public.void_match_result_v1(uuid,uuid,jsonb,bigint)','EXECUTE'),r||' cannot execute the RPC')
 from (values('anon'),('service_role'))x(r);
select ok(has_function_privilege('authenticated','public.void_match_result_v1(uuid,uuid,jsonb,bigint)','EXECUTE'),'authenticated can execute the RPC');
select ok(not has_function_privilege(r,'private.void_match_result_plan_v1(uuid,uuid,uuid)','EXECUTE'),r||' cannot execute the helper')
 from (values('anon'),('authenticated'),('service_role'))x(r);
select ok(p.prosecdef and pg_get_userbyid(p.proowner)='postgres' and 'search_path=""'=any(p.proconfig),p.proname||' definer, postgres-owned, empty search_path')
 from pg_proc p where oid in('public.void_match_result_v1(uuid,uuid,jsonb,bigint)'::regprocedure,'private.void_match_result_plan_v1(uuid,uuid,uuid)'::regprocedure);
select ok(not exists(select 1 from pg_proc p cross join lateral aclexplode(p.proacl)a
 where p.oid in('public.void_match_result_v1(uuid,uuid,jsonb,bigint)'::regprocedure,'private.void_match_result_plan_v1(uuid,uuid,uuid)'::regprocedure)
 and a.grantee=0),'PUBLIC has no grant on either function');
select ok(not has_table_privilege('authenticated','public.match_score_voids','INSERT'),'M47 adds no insert grant on match_score_voids');
select is((select count(*)::integer from pg_policy where polrelid='public.match_score_voids'::regclass),1,'M47 adds no policy on match_score_voids');
set local role anon;
select throws_ok($$select public.void_match_result_v1(null,null,null,null)$$,'42501',null,'anon RPC call refused');
reset role;

-- == Refusals: every one leaves the database byte-for-byte unchanged =========
create temporary table refusal_before as select pg_temp.state() s;
-- invalid_payload (validation precedes ownership and locks)
select is(pg_temp.code(pg_temp.id(313),null,pg_temp.expected(pg_temp.id(313))-'actual_started_at'),'invalid_payload','missing expected key');
select is(pg_temp.code(pg_temp.id(313),null,pg_temp.expected(pg_temp.id(313))||'{"surprise":1}'),'invalid_payload','extra expected key');
select is(pg_temp.code(pg_temp.id(313),null,jsonb_set(pg_temp.expected(pg_temp.id(313)),'{id}',to_jsonb(pg_temp.id(311)))),'invalid_payload','p_match_id must equal expected id');
select is(pg_temp.code(pg_temp.id(313),null,jsonb_set(pg_temp.expected(pg_temp.id(313)),'{tournament_id}',to_jsonb(pg_temp.id(11)))),'invalid_payload','expected tournament must equal p_tournament_id');
select is(pg_temp.code(pg_temp.id(313),null,jsonb_set(pg_temp.expected(pg_temp.id(313)),'{actual_started_at}','"now"')),'invalid_payload','relative timestamp rejected');
select is(pg_temp.code(pg_temp.id(313),null,jsonb_set(pg_temp.expected(pg_temp.id(313)),'{score_a}','"13"')),'invalid_payload','string score rejected');
select is(pg_temp.code(pg_temp.id(313),null,jsonb_set(pg_temp.expected(pg_temp.id(313)),'{team_a_id}','"bad"')),'invalid_payload','malformed team id rejected');
select is(pg_temp.code(pg_temp.id(313),null,jsonb_set(pg_temp.expected(pg_temp.id(313)),'{end_scores}',to_jsonb(repeat('x',70000)))),'invalid_payload','oversized expected rejected');
select is(pg_temp.code(pg_temp.id(313),-1),'invalid_payload','negative revision rejected');
select is(pg_temp.code(pg_temp.id(313),9007199254740992),'invalid_payload','revision above 2^53-1 rejected');
select is(public.void_match_result_v1(pg_temp.id(10),pg_temp.id(313),pg_temp.expected(pg_temp.id(313)),null)->>'code','invalid_payload','null revision rejected');
select is(public.void_match_result_v1(pg_temp.id(10),pg_temp.id(313),null,pg_temp.rev())->>'code','invalid_payload','null expected rejected');
-- not_owner, as the API role
create temporary table own_expected as select pg_temp.expected(pg_temp.id(313)) e,pg_temp.rev() r;
grant select on own_expected to authenticated;
select pg_temp.request(2);
set local role authenticated;
select is(public.void_match_result_v1(pg_temp.id(10),pg_temp.id(313),(select e from own_expected),(select r from own_expected))->>'code','not_owner','non-owner refused');
reset role;
select pg_temp.request();
set local role authenticated;
select is(public.void_match_result_v1(pg_temp.id(10),pg_temp.id(313),(select e from own_expected),(select r from own_expected)+1)->>'code','stale_revision','owner through API role reaches the revision check');
reset role;
-- invalid_transaction_state, version_exhausted, not_published
select pg_temp.request();
select set_config('private.schedule_revision_markers',pg_temp.id(10)::text,true);
select is(public.void_match_result_v1(pg_temp.id(10),pg_temp.id(313),pg_temp.expected(pg_temp.id(313)),pg_temp.rev())->>'code','invalid_transaction_state','nested call rejected');
create temporary table saved_revision as select pg_temp.rev() r;
set local session_replication_role=replica;
update public.tournaments set schedule_revision=9007199254740991 where id=pg_temp.id(10);
set local session_replication_role=origin;
select is(pg_temp.code(pg_temp.id(313),9007199254740991),'version_exhausted','exhausted revision refused');
set local session_replication_role=replica;
update public.tournaments set schedule_revision=(select r from saved_revision),published_at=null where id=pg_temp.id(10);
set local session_replication_role=origin;
select is(pg_temp.code(pg_temp.id(313)),'not_published','unpublished tournament refused');
set local session_replication_role=replica;
update public.tournaments set published_at=now() where id=pg_temp.id(10);
set local session_replication_role=origin;
-- stale_revision / stale_target
select is(pg_temp.code(pg_temp.id(313),pg_temp.rev()-1),'stale_revision','older revision refused');
select ok((pg_temp.void(pg_temp.id(313),pg_temp.rev()-1)->>'revision')::bigint=pg_temp.rev(),'stale_revision returns the current revision');
select is(pg_temp.code(pg_temp.id(313),null,jsonb_set(pg_temp.expected(pg_temp.id(313)),'{score_b}','8')),'stale_target','score differing from the screen refused');
select is(pg_temp.code(pg_temp.id(313),null,jsonb_set(pg_temp.expected(pg_temp.id(313)),'{status}','"playing"')),'stale_target','status differing from the screen refused');
select is(pg_temp.code(pg_temp.id(313),null,jsonb_set(pg_temp.expected(pg_temp.id(313)),'{actual_started_at}','null')),'stale_target','start time differing from the screen refused');
select is(pg_temp.code(pg_temp.id(701),null,jsonb_set(pg_temp.expected(pg_temp.id(701)),'{tournament_id}',to_jsonb(pg_temp.id(10)))),'stale_target','other tournament match id refused as stale_target');
select is(pg_temp.code(pg_temp.id(313),null,jsonb_set(pg_temp.expected(pg_temp.id(313)),'{stage_id}',to_jsonb(pg_temp.id(30)))),'stale_target','forged stage refused');
-- not_done: a bye row (one team, pending) and a pending row
select is(pg_temp.code(pg_temp.id(411)),'not_done','bye row is never done');
select is(pg_temp.code(pg_temp.id(503)),'not_done','pending row refused');
-- unsupported_format: round robin
select is(pg_temp.code(pg_temp.id(301)),'unsupported_format','round robin result refused');
-- blocked_dependency: semifinal while the final has a result
create temporary table blocked as select pg_temp.void(pg_temp.id(311)) p;
select is((select p->>'code' from blocked),'blocked_dependency','semifinal blocked by played final');
select is((select p->'blocked' from blocked),jsonb_build_array(jsonb_build_object('match_id',pg_temp.id(313),'match_no',13,'stage_id',pg_temp.id(31))),'blocked list carries only id, number and stage');
select is((select p->'truncated' from blocked),'false'::jsonb,'blocked list not truncated');
-- GDE: deepest dependant first
create temporary table gde_blocked as select pg_temp.void(pg_temp.id(611)) p;
select is((select p->>'code' from gde_blocked),'blocked_dependency','GDE group match blocked by group dependants');
select is((select jsonb_agg(v->'match_id' order by v->>'match_id') from gde_blocked,jsonb_array_elements(p->'blocked')v),jsonb_build_array(pg_temp.id(613),pg_temp.id(614)),'GDE blocked list names both played group dependants');
-- team_withdrawn
set local session_replication_role=replica;
insert into public.team_withdrawals(tournament_id,team_id,withdrawn_by) values(pg_temp.id(10),pg_temp.id(102),pg_temp.id(1));
set local session_replication_role=origin;
select is(pg_temp.code(pg_temp.id(313)),'team_withdrawn','match with a withdrawn team refused');
set local session_replication_role=replica;
delete from public.team_withdrawals where tournament_id=pg_temp.id(10);
set local session_replication_role=origin;
-- advancement_submitted: later stage has entries / a current advancement draw
set local session_replication_role=replica;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
 (pg_temp.id(32),pg_temp.id(10),pg_temp.id(20),3,'Later','single_elim','{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage) values(pg_temp.id(10),pg_temp.id(20),pg_temp.id(32),pg_temp.id(101),1);
set local session_replication_role=origin;
select is(pg_temp.code(pg_temp.id(313)),'advancement_submitted','later stage entries refuse');
select is(pg_temp.code(pg_temp.id(311)),'advancement_submitted','advancement is reported before same-stage dependants');
set local session_replication_role=replica;
delete from public.stage_entries where stage_id=pg_temp.id(32);
insert into public.stage_draws(id,tournament_id,division_id,stage_id,version,is_current,snapshot)
 values(pg_temp.id(80),pg_temp.id(10),pg_temp.id(20),pg_temp.id(32),1,true,'{"kind":"advancement"}');
set local session_replication_role=origin;
select is(pg_temp.code(pg_temp.id(313)),'advancement_submitted','current advancement draw without entries refuses');
set local session_replication_role=replica;
update public.stage_draws set is_current=false where id=pg_temp.id(80);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage) values(pg_temp.id(10),pg_temp.id(23),pg_temp.id(62),pg_temp.id(131),1);
set local session_replication_role=origin;
select is(pg_temp.code(pg_temp.id(614)),'advancement_submitted','GDE group with submitted next stage refuses');
set local session_replication_role=replica;
delete from public.stage_entries where stage_id=pg_temp.id(62);
set local session_replication_role=origin;
select is(pg_temp.state(),(select s from refusal_before),'all refusals: matches, revision, voids, outbox and log unchanged');

-- == Concurrent write on the target: CAS failure is 40001, fully rolled back ==
create function pg_temp.fail_cas() returns trigger language plpgsql as $$
begin if old.id=nullif(current_setting('m47.fail',true),'')::uuid then return null; end if; return new; end; $$;
create trigger m47_test_cas before update on public.matches for each row execute function pg_temp.fail_cas();
select set_config('m47.fail',pg_temp.id(313)::text,true);
select throws_ok($$select pg_temp.void(pg_temp.id(313))$$,'40001','void target CAS failed','target changed mid-call aborts with 40001');
select is(pg_temp.state(),(select s from refusal_before),'target CAS failure leaves no audit, no revision bump, no change');
select set_config('m47.fail','',true);

-- == Success: cancel the final (no dependants) ================================
create temporary table final_before as select to_jsonb(m) m,pg_temp.rev() r,pg_temp.log_count(m.id) logs,
 (select count(*) from public.push_outbox o where o.match_id=m.id and o.kind='match_result' and o.sent_at is null and o.claimed_at is null) unsent
 from public.matches m where id=pg_temp.id(313);
select ok((select unsent from final_before)>0,'fixture: final has an unsent result notification');
create temporary table final_void as select pg_temp.void(pg_temp.id(313)) p;
select is((select p->>'code' from final_void),'applied','final result cancelled');
select is((select p->'cleared_count' from final_void),'0'::jsonb,'final has no dependants');
select ok(status='pending' and score_a is null and score_b is null and end_scores is null and actual_started_at is null,'final back to pending, score and start cleared')
 from public.matches where id=pg_temp.id(313);
select ok(court_no=1 and scheduled_at='2026-11-25 11:00+08' and team_a_id=pg_temp.id(101) and team_b_id=pg_temp.id(102),'final keeps court, time and teams')
 from public.matches where id=pg_temp.id(313);
select is(pg_temp.rev(),(select r+1 from final_before),'revision plus one');
select is((select p->'revision' from final_void),to_jsonb(pg_temp.rev()),'result reports the new revision');
select ok(count(*)=1 and bool_and(batch_id is not null and cause_match_id=pg_temp.id(313) and team_a_id=pg_temp.id(101) and team_b_id=pg_temp.id(102)
 and team_a_name='Open 1' and team_b_name='Open 2' and score_a=13 and score_b=7 and prev_status='done' and court_no=1
 and actual_started_at='2026-11-25 11:02+08' and voided_by=pg_temp.id(1) and match_key='se:r2:m1' and match_no=13),'one audit row with pre-cancel data')
 from public.match_score_voids where match_id=pg_temp.id(313);
select is(pg_temp.log_count(pg_temp.id(313)),(select logs+1 from final_before),'exactly one operation log row added');
select is(pg_temp.log_count(pg_temp.id(313),'void'),1::bigint,'the row is a void');
select is(pg_temp.log_count(pg_temp.id(313),'correct'),0::bigint,'no correct row');
select ok(not exists(select 1 from public.push_outbox where match_id=pg_temp.id(313) and kind in('match_result','match_started','match_advanced','match_changed')
 and sent_at is null and claimed_at is null),'unsent notifications of the final cancelled');
select ok(exists(select 1 from public.push_outbox where match_id=pg_temp.id(313) and kind='match_result' and last_error='cancelled'),'result notification marked cancelled');
select ok(pg_temp.invariant(pg_temp.id(31)),'graph matches re-derivation after cancel');
-- Resending is refused, never a second void.
create temporary table resend as select (select m from final_before) m;
select is(pg_temp.code(pg_temp.id(313),(select r from final_before),(select jsonb_build_object('id',m->'id','tournament_id',m->'tournament_id','division_id',m->'division_id',
 'stage_id',m->'stage_id','match_key',m->'match_key','team_a_id',m->'team_a_id','team_b_id',m->'team_b_id','score_a',m->'score_a','score_b',m->'score_b',
 'end_scores',m->'end_scores','status',m->'status','actual_started_at',m->'actual_started_at') from resend)),'stale_revision','identical resend refused as stale_revision');
select is(pg_temp.code(pg_temp.id(313),null,(select jsonb_build_object('id',m->'id','tournament_id',m->'tournament_id','division_id',m->'division_id',
 'stage_id',m->'stage_id','match_key',m->'match_key','team_a_id',m->'team_a_id','team_b_id',m->'team_b_id','score_a',m->'score_a','score_b',m->'score_b',
 'end_scores',m->'end_scores','status',m->'status','actual_started_at',m->'actual_started_at') from resend)),'stale_target','resend with current revision refused as stale_target');
select is(pg_temp.code(pg_temp.id(313)),'not_done','cancelled final is not done');
select is((select count(*) from public.match_score_voids where match_id=pg_temp.id(313)),1::bigint,'still exactly one audit row');

-- == Concurrent write on a dependant: 40001, fully rolled back ================
insert into public.match_calls(match_id,tournament_id,division_id,court_no,original_court_no,batch_id,called_by)
 values(pg_temp.id(313),pg_temp.id(10),pg_temp.id(20),1,1,gen_random_uuid(),pg_temp.id(1));
insert into public.push_outbox(kind,tournament_id,match_id,team_id,not_before)
 values('match_advanced',pg_temp.id(10),pg_temp.id(313),pg_temp.id(101),now())
 on conflict (match_id,team_id) where kind='match_advanced' and claimed_at is null and sent_at is null do nothing;
insert into public.push_outbox(kind,tournament_id,match_id,claimed_at,claim_token) values('match_started',pg_temp.id(10),pg_temp.id(313),now(),gen_random_uuid());
create temporary table claimed_before as select id,to_jsonb(o) row from public.push_outbox o where match_id=pg_temp.id(313) and claimed_at is not null;
create temporary table dep_before as select pg_temp.state() s;
select set_config('m47.fail',pg_temp.id(313)::text,true);
select throws_ok($$select pg_temp.void(pg_temp.id(311))$$,'40001','void dependency CAS failed','dependant changed mid-call aborts with 40001');
select is(pg_temp.state(),(select s from dep_before),'dependency CAS failure rolls back the audit row and target update');
select set_config('m47.fail','',true);
drop trigger m47_test_cas on public.matches;

-- == Success with a dependant: cancel semifinal 1 =============================
create temporary table semi_before as select pg_temp.rev() r,pg_temp.log_count(pg_temp.id(311)) logs,pg_temp.log_count(pg_temp.id(313)) final_logs;
create temporary table semi_void as select pg_temp.void(pg_temp.id(311)) p;
select is((select p->>'code' from semi_void),'applied','semifinal cancelled after the final');
select is((select p->'cleared_count' from semi_void),'1'::jsonb,'one dependant slot cleared');
select ok(status='pending' and score_a is null and score_b is null and team_a_id=pg_temp.id(101) and team_b_id=pg_temp.id(104) and court_no=1,'semifinal pending, teams and court kept')
 from public.matches where id=pg_temp.id(311);
select ok(team_a_id is null and team_b_id=pg_temp.id(102) and status='pending' and court_no=1,'final slot fed by the semifinal cleared, other slot kept')
 from public.matches where id=pg_temp.id(313);
select is((select count(*) from public.match_calls where match_id=pg_temp.id(313)),0::bigint,'call of the cleared final removed by the existing trigger');
select ok(not exists(select 1 from public.push_outbox where match_id=pg_temp.id(313) and kind='match_advanced' and sent_at is null and claimed_at is null),'unsent advanced notification on the cleared final cancelled');
select ok(not exists(select 1 from claimed_before b join public.push_outbox o on o.id=b.id where to_jsonb(o) is distinct from b.row),'claimed notification untouched');
select is(pg_temp.rev(),(select r+1 from semi_before),'revision plus one');
select is(pg_temp.log_count(pg_temp.id(311),'void')-0,1::bigint,'semifinal logged as one void');
select is(pg_temp.log_count(pg_temp.id(311)),(select logs+1 from semi_before),'semifinal: exactly one log row added');
select is((select count(*) from public.match_score_voids where match_id=pg_temp.id(313)),1::bigint,'no audit row for the dependant whose slot was cleared');
select ok(pg_temp.invariant(pg_temp.id(31)),'graph matches re-derivation');
-- Forfeit result is cancellable like any result.
select is(pg_temp.code(pg_temp.id(312)),'applied','forfeit result cancelled');
select ok(team_a_id is null and team_b_id is null,'final now has no teams') from public.matches where id=pg_temp.id(313);
select ok(status='pending' and score_a is null,'forfeit semifinal pending') from public.matches where id=pg_temp.id(312);
-- Full unwind: no result left in the receiving stage, withdraw succeeds.
select pg_temp.request();
create temporary table withdraw_open as select public.withdraw_advancement_v1(pg_temp.id(10),pg_temp.id(31),pg_temp.rev()) p;
select is((select p->'ok' from withdraw_open),'true'::jsonb,'withdraw_advancement_v1 succeeds after a full unwind');
select is((select count(*) from public.stage_entries where stage_id=pg_temp.id(31)),0::bigint,'receiving stage entries deleted');
select ok(not exists(select 1 from public.matches where stage_id=pg_temp.id(31) and (team_a_id is not null or team_b_id is not null)),'receiving stage slots cleared');

-- == Bye variant ===============================================================
select is(pg_temp.code(pg_temp.id(412)),'blocked_dependency','bye division: semifinal blocked by the final');
select is(pg_temp.code(pg_temp.id(413)),'applied','bye division: final cancelled');
select is(pg_temp.code(pg_temp.id(412)),'applied','bye division: semifinal cancelled');
select ok(team_a_id=pg_temp.id(111) and team_b_id is null,'bye winner stays seated; played slot cleared') from public.matches where id=pg_temp.id(413);
select pg_temp.request();
select is(public.withdraw_advancement_v1(pg_temp.id(10),pg_temp.id(41),pg_temp.rev())->'ok','true'::jsonb,'bye division: withdraw succeeds');
select ok(not exists(select 1 from public.matches where stage_id=pg_temp.id(41) and (team_a_id is not null or team_b_id is not null)),'bye division: all slots incl. the bye row cleared');
select is((select count(*) from public.stage_entries where stage_id=pg_temp.id(41)),0::bigint,'bye division: entries deleted');

-- == Double elimination: winner and loser edges ===============================
create temporary table de_void as select pg_temp.void(pg_temp.id(501)) p;
select is((select p->>'code' from de_void),'applied','DE winners round 1 cancelled');
select is((select p->'cleared_count' from de_void),'2'::jsonb,'winner and loser destinations cleared');
select ok((select team_a_id is null from public.matches where id=pg_temp.id(503)) and (select team_a_id is null from public.matches where id=pg_temp.id(504))
 and (select team_b_id is not null from public.matches where id=pg_temp.id(503)) and (select team_b_id is not null from public.matches where id=pg_temp.id(504)),'only the slots fed by the cancelled match cleared');
select ok(pg_temp.invariant(pg_temp.id(50)),'DE graph matches re-derivation');

-- == Group double elimination: back out deepest first ==========================
select is(pg_temp.code(pg_temp.id(614)),'applied','GDE losers round 1 cancelled');
select is(pg_temp.code(pg_temp.id(613)),'applied','GDE winners final cancelled');
select is(pg_temp.code(pg_temp.id(611)),'applied','GDE winners round 1 cancelled last');
select ok(pg_temp.invariant(pg_temp.id(61)),'GDE graph matches re-derivation');
select ok(team_a_id is null and team_b_id is not null,'GDE winners final keeps the other semifinal winner') from public.matches where id=pg_temp.id(613);

-- == Withdrawn team: refused, then cancellable after reinstatement ============
select pg_temp.finish(pg_temp.id(501));
select pg_temp.fill_stage(pg_temp.id(50));
set local session_replication_role=replica;
insert into public.team_withdrawals(tournament_id,team_id,withdrawn_by) values(pg_temp.id(10),pg_temp.id(124),pg_temp.id(1));
set local session_replication_role=origin;
select is(pg_temp.code(pg_temp.id(501)),'team_withdrawn','withdrawn team refused');
set local session_replication_role=replica;
delete from public.team_withdrawals where tournament_id=pg_temp.id(10) and team_id=pg_temp.id(124);
set local session_replication_role=origin;
select is(pg_temp.code(pg_temp.id(501)),'applied','cancellable after reinstatement');

-- == Other tournament untouched ===============================================
select ok(status='done' and score_a=13,'other tournament match unchanged') from public.matches where id=pg_temp.id(701);
select is((select count(*) from public.match_score_voids where tournament_id=pg_temp.id(11)),0::bigint,'other tournament has no audit row');
select * from finish();
rollback;
