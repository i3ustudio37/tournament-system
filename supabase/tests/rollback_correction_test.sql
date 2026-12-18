begin;
select no_plan();
create function pg_temp.id(n integer) returns uuid language sql immutable as $$
 select ('f3600000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.request(n integer default 1) returns void language plpgsql as $$
begin
 perform set_config('request.jwt.claim.sub',pg_temp.id(n)::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.id(n),'role','authenticated')::text,true);
 perform set_config('private.schedule_revision_markers','',true);
end; $$;
create function pg_temp.payload(k text default 'se:r1:m1',a integer default 1,b integer default 13) returns jsonb language sql stable as $$
 select jsonb_build_object('version',1,'preview',true,'target',jsonb_build_object(
 'expected',jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,
 'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,
 'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status,'actual_started_at',actual_started_at),
 'next',jsonb_build_object('score_a',a,'score_b',b,'end_scores',null,'status','done')))
 from public.matches where tournament_id=pg_temp.id(10) and match_key=k;
$$;
create function pg_temp.run(p jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.request(); return public.rollback_correct_match_score_v1(pg_temp.id(10),p); end; $$;
insert into auth.users(id,email) values(pg_temp.id(1),'m36-owner@example.test'),(pg_temp.id(2),'m36-other@example.test');
insert into public.tournaments(id,owner_id,name,public_slug) values(pg_temp.id(10),pg_temp.id(1),'Rollback','m36-rollback');
insert into public.courts(tournament_id,court_no) select pg_temp.id(10),n from generate_series(1,4)n;
insert into public.divisions(id,tournament_id,name,division_order) values(pg_temp.id(20),pg_temp.id(10),'Open',1);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
 values(pg_temp.id(30),pg_temp.id(10),pg_temp.id(20),1,'Final','single_elim',
 '{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.teams(id,tournament_id,division_id,name,team_no)
 select pg_temp.id(100+n),pg_temp.id(10),pg_temp.id(20),'Team '||n,n from generate_series(1,8)n;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage)
 select pg_temp.id(10),pg_temp.id(20),pg_temp.id(30),pg_temp.id(100+n),n from generate_series(1,8)n;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,
 score_a,score_b,status,court_no,scheduled_at)
 select pg_temp.id(200+n),pg_temp.id(10),pg_temp.id(20),pg_temp.id(30),'se:r1:m'||n,1,n,
 pg_temp.id(99+n*2),pg_temp.id(100+n*2),13,1,'done',n,'2026-11-11 09:00+08' from generate_series(1,4)n;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,
 score_a,score_b,status,court_no,scheduled_at) values
 (pg_temp.id(205),pg_temp.id(10),pg_temp.id(20),pg_temp.id(30),'se:r2:m1',2,5,pg_temp.id(101),pg_temp.id(103),13,2,'done',1,'2026-11-11 10:00+08'),
 (pg_temp.id(206),pg_temp.id(10),pg_temp.id(20),pg_temp.id(30),'se:r2:m2',2,6,pg_temp.id(105),pg_temp.id(107),null,null,'pending',2,'2026-11-11 10:00+08'),
 (pg_temp.id(207),pg_temp.id(10),pg_temp.id(20),pg_temp.id(30),'se:r3:m1',3,7,pg_temp.id(101),null,null,null,'pending',1,'2026-11-11 11:00+08');
set local session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id=pg_temp.id(10);
set local session_replication_role=origin;
create temporary table before_state as select
 (select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id=pg_temp.id(10)) matches,
 (select schedule_revision from public.tournaments where id=pg_temp.id(10)) revision;
create temporary table preview as select pg_temp.run(pg_temp.payload()) p;
select is((select p->>'code' from preview),'preview','(d) main eight-team preview succeeds');
select is((select jsonb_array_length(p->'voids') from preview),1,'(d) only R2 first match voided');
select is((select p#>>'{voids,0,match_id}' from preview),pg_temp.id(205)::text,'(d) preview selects R2 first match');
select is((select p#>'{moved,0,changed}' from preview),'["a"]'::jsonb,'(d) final only changes a; unchanged null b allowed');
select ok((select not (p#>'{moved,0}' ? 'next_a') from preview),'moved rows omit next slots');
select is((select schedule_revision from public.tournaments where id=pg_temp.id(10)),(select revision from before_state),'preview leaves revision unchanged');
select is((select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id=pg_temp.id(10)),(select matches from before_state),'preview leaves all matches unchanged');
select is((select count(*) from public.match_score_voids),0::bigint,'preview leaves no audit');
select is(pg_temp.run(pg_temp.payload()||jsonb_build_object('preview',false,'confirm','[]'::jsonb,'expected_revision',(select p->'revision' from preview)))->>'code','stale_cascade','missing confirmation stale');
select is(pg_temp.run(pg_temp.payload()||jsonb_build_object('preview',false,'confirm',jsonb_build_array(pg_temp.id(205),pg_temp.id(206)),'expected_revision',(select p->'revision' from preview)))->>'code','stale_cascade','extra confirmation stale');
select is(pg_temp.run(pg_temp.payload()||jsonb_build_object('preview',false,'confirm',jsonb_build_array(pg_temp.id(206)),'expected_revision',(select p->'revision' from preview)))->>'code','stale_cascade','different confirmation stale');
select is(pg_temp.run(pg_temp.payload()||jsonb_build_object('preview',false,'confirm',jsonb_build_array(pg_temp.id(205)),'expected_revision',0))->>'code','stale_cascade','old revision same void set stale');
select is((select count(*) from public.match_score_voids),0::bigint,'all stale paths leave no audit');
-- Exact main scenario apply.

create temporary table applied as select pg_temp.run(pg_temp.payload()||jsonb_build_object('preview',false,
 'confirm',jsonb_build_array(pg_temp.id(205)),'expected_revision',(select p->'revision' from preview))) p;
select is((select p->>'code' from applied),'applied','(d) main apply succeeds');
select is((select schedule_revision from public.tournaments where id=pg_temp.id(10)),(select revision+1 from before_state),'apply revision exactly plus one');
select ok(score_a=1 and score_b=13 and status='done','target new score saved') from public.matches where id=pg_temp.id(201);
select ok(team_a_id=pg_temp.id(102) and team_b_id=pg_temp.id(103) and score_a is null and score_b is null
 and end_scores is null and status='pending' and actual_started_at is null and court_no=1
 and scheduled_at='2026-11-11 10:00+08','single-level void has new participants and preserves schedule') from public.matches where id=pg_temp.id(205);
select ok(team_a_id is null and team_b_id is null,'(d) final both positions null') from public.matches where id=pg_temp.id(207);
select ok(score_a=13 and score_b=2 and team_a_name='Team 1' and team_b_name='Team 3' and prev_status='done'
 and court_no=1 and cause_match_id=pg_temp.id(201) and voided_by=pg_temp.id(1),'audit has score names status court actor and cause') from public.match_score_voids where tournament_id=pg_temp.id(10);
select ok(not exists(select 1 from jsonb_array_elements(private.atomic_score_stage_plan_v1(pg_temp.id(30),null,null,null,null,null,'{}',true)->'rows') r
 where r->'old_a' is distinct from r->'new_a' or r->'old_b' is distinct from r->'new_b'),'graph invariant after main apply');
select is(pg_temp.run(pg_temp.payload('se:r1:m1',0,13))->>'code','no_cascade','same winner no cascade');
select is(pg_temp.run(pg_temp.payload('se:r1:m1',13,0))->>'code','no_cascade','unstarted downstream no cascade');
select is(pg_temp.run(jsonb_set(pg_temp.payload(),'{target,next,status}','"playing"'))->>'code','invalid_payload','reopening rejected');
select is(pg_temp.run(pg_temp.payload()||p)->>'code','invalid_payload','invalid rollback payload '||p::text)
 from (values('{"preview":"true"}'::jsonb),('{"surprise":1}'),('{"confirm":{}}'),('{"confirm":["bad"]}'),
 (jsonb_build_object('confirm',jsonb_build_array(pg_temp.id(205),pg_temp.id(205)))),
 ('{"preview":false,"confirm":[],"expected_revision":1.5}'),('{"version":null}'),('{"version":"1"}')) x(p);
select ok(not has_table_privilege(role_name,'public.match_score_voids',privilege),role_name||' has no '||privilege)
 from (values('anon'),('service_role'))r(role_name) cross join (values('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER'))p(privilege);
select ok(not has_table_privilege('authenticated','public.match_score_voids',privilege),'authenticated no direct '||privilege)
 from (values('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER'))p(privilege);
select ok(has_table_privilege('authenticated','public.match_score_voids','SELECT'),'authenticated select grant');
select ok(not exists(select 1 from pg_publication_tables where schemaname='public' and tablename='match_score_voids'),'audit unpublished');
select ok(relrowsecurity and (select count(*)=1 from pg_policy where polrelid=c.oid),'RLS and exactly one policy') from pg_class c where oid='public.match_score_voids'::regclass;
select ok(p.prosecdef and pg_get_userbyid(p.proowner)='postgres' and 'search_path=""'=any(p.proconfig),p.proname||' security attributes')
 from pg_proc p where oid in ('public.rollback_correct_match_score_v1(uuid,jsonb)'::regprocedure,'private.rollback_correction_plan_v1(uuid,uuid,uuid,integer,integer,jsonb)'::regprocedure);
select ok(not has_function_privilege(role_name,'private.rollback_correction_plan_v1(uuid,uuid,uuid,integer,integer,jsonb)','EXECUTE'),role_name||' no helper execute') from (values('anon'),('authenticated'),('service_role'))r(role_name);
select ok(not has_function_privilege(role_name,'public.rollback_correct_match_score_v1(uuid,jsonb)','EXECUTE'),role_name||' no RPC execute') from (values('anon'),('service_role'))r(role_name);
select pg_temp.request(2);
set local role authenticated;
select is(public.rollback_correct_match_score_v1(pg_temp.id(10),'{"version":1,"preview":true,"target":{}}')->>'code','invalid_payload','payload validation before owner');
select is((select count(*) from public.match_score_voids),0::bigint,'nonowner audit invisible');
reset role;
select pg_temp.request();
set local role authenticated;
select is((select count(*) from public.match_score_voids where tournament_id=pg_temp.id(10)),1::bigint,'owner sees audit');
select throws_ok($$delete from public.match_score_voids$$,'42501',null,'authenticated direct delete refused');
select throws_ok($$update public.match_score_voids set score_a=0$$,'42501',null,'authenticated direct update refused');
select throws_ok($$insert into public.match_score_voids(tournament_id) values(null)$$,'42501',null,'authenticated direct insert refused');
reset role;

-- Restore pre-apply fixture without changing any existing data outside transaction.
set local session_replication_role=replica;
 delete from public.match_calls where tournament_id=pg_temp.id(10);
 delete from public.push_outbox where tournament_id=pg_temp.id(10);
 delete from public.match_score_voids where tournament_id=pg_temp.id(10);
 delete from public.stage_entries where stage_id=pg_temp.id(31) and tournament_id=pg_temp.id(10);
 delete from public.stages where id=pg_temp.id(31) and tournament_id=pg_temp.id(10);
 update public.stages set config=jsonb_set(config,'{advanceCount}','null') where id=pg_temp.id(30);
 update public.matches m set team_a_id=b.team_a_id,team_b_id=b.team_b_id,score_a=b.score_a,score_b=b.score_b,
 end_scores=b.end_scores,status=b.status,actual_started_at=b.actual_started_at
 from before_state s,jsonb_populate_recordset(null::public.matches,s.matches) b where m.id=b.id and m.tournament_id=pg_temp.id(10);
 update public.tournaments set schedule_revision=(select revision from before_state) where id=pg_temp.id(10);
set local session_replication_role=origin;
select pg_temp.request();

-- Multilevel: the other semifinal completed, final is playing.
select pg_temp.request();
update public.matches set score_a=13,score_b=3,status='done' where id=pg_temp.id(206);
update public.matches set team_b_id=pg_temp.id(105),score_a=2,score_b=3,status='playing',actual_started_at=now()
 where id=pg_temp.id(207);
create temporary table multilevel as select pg_temp.run(pg_temp.payload()) p;
select is((select jsonb_array_length(p->'voids') from multilevel),2,'multilevel includes playing final');
select is((select p#>>'{voids,1,depth}' from multilevel),'2','multilevel depth two');
select is((select p#>'{voids,1,next_a}' from multilevel),'{"kind":"winner_of","match_no":5}'::jsonb,'final slot refers to void semifinal winner');
select is((select p#>>'{voids,1,next_b,kind}' from multilevel),'team','unchanged known slot is team');
select ok(not exists(select 1 from multilevel,jsonb_array_elements(p->'voids') v,
 lateral (values(v->'next_a'),(v->'next_b')) n(slot)
 where slot->>'kind' not in ('team','winner_of','loser_of')
 or (slot->>'kind'<>'team' and not exists(select 1 from jsonb_array_elements(p->'voids') x where x->'match_no'=slot->'match_no'))),
 'all void slots supported and outcome sources in void set');
-- Older unclaimed notifications must cancel even when an enqueue reuses a row.
insert into public.push_outbox(kind,tournament_id,match_id,team_id,not_before)
 values('match_advanced',pg_temp.id(10),pg_temp.id(205),pg_temp.id(103),now());
insert into public.push_outbox(kind,tournament_id,match_id)
 values('match_result',pg_temp.id(10),pg_temp.id(201));
update public.push_outbox set claimed_at=now(),claim_token=gen_random_uuid() where kind='match_started' and tournament_id=pg_temp.id(10) and match_id=pg_temp.id(207);
create temporary table claimed_before as select to_jsonb(o) row from public.push_outbox o
 where tournament_id=pg_temp.id(10) and claimed_at is not null;
create temporary table untouched_before as select id,to_jsonb(o) row from public.push_outbox o
 where tournament_id=pg_temp.id(10) and match_id not in(pg_temp.id(201),pg_temp.id(205),pg_temp.id(207));
-- Separate tournament outbox row must be byte-for-byte unchanged.
insert into public.tournaments(id,owner_id,name,public_slug) values(pg_temp.id(11),pg_temp.id(1),'Other','m36-other');
insert into public.divisions(id,tournament_id,name,division_order) values(pg_temp.id(21),pg_temp.id(11),'Other',1);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
 values(pg_temp.id(32),pg_temp.id(11),pg_temp.id(21),1,'Other','round_robin','{"format":"round_robin","groupCount":1,"pointsToWin":13}');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no)
 values(pg_temp.id(208),pg_temp.id(11),pg_temp.id(21),pg_temp.id(32),'rr:g1:r1:m1',1);
insert into public.push_outbox(kind,tournament_id,match_id) values('match_result',pg_temp.id(11),pg_temp.id(208));
create temporary table other_outbox_before as select id,to_jsonb(o) row from public.push_outbox o where tournament_id=pg_temp.id(11);
-- CAS failure injected on the final AFTER preceding writes and audit inserts.
create function pg_temp.fail_cas() returns trigger language plpgsql as $$
begin if old.id=pg_temp.id(207) then return null; end if; return new; end; $$;
create trigger m36_test_cas before update on public.matches for each row execute function pg_temp.fail_cas();
create temporary table cas_before as select
 (select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id=pg_temp.id(10)) matches,
 (select schedule_revision from public.tournaments where id=pg_temp.id(10)) revision;
select throws_ok($$select pg_temp.run(pg_temp.payload()||jsonb_build_object('preview',false,
 'confirm',jsonb_build_array(pg_temp.id(205),pg_temp.id(207)),
 'expected_revision',(select p->'revision' from multilevel)))$$,'40001','rollback dependency CAS failed','CAS failure aborts entire operation');
select is((select count(*) from public.match_score_voids),0::bigint,'CAS failure leaves no audit');
select is((select schedule_revision from public.tournaments where id=pg_temp.id(10)),(select revision from cas_before),'CAS failure restores revision');
select is((select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id=pg_temp.id(10)),(select matches from cas_before),'CAS failure restores all matches');
drop trigger m36_test_cas on public.matches;
select is(pg_temp.run(pg_temp.payload()||jsonb_build_object('preview',false,
 'confirm',jsonb_build_array(pg_temp.id(205),pg_temp.id(207)),
 'expected_revision',(select p->'revision' from multilevel)))->>'code','applied','multilevel apply succeeds');
select ok((select count(distinct batch_id)=1 and count(*)=2 from public.match_score_voids where tournament_id=pg_temp.id(10)),'multilevel voids share one batch');
select ok(team_a_id is null and team_b_id=pg_temp.id(105) and status='pending'
 and actual_started_at is null and score_a is null and score_b is null,'playing final reset atomically, frees court')
 from public.matches where id=pg_temp.id(207);
select ok(not exists(select 1 from jsonb_array_elements(private.atomic_score_stage_plan_v1(pg_temp.id(30),null,null,null,null,null,'{}',true)->'rows') r
 where r->'old_a' is distinct from r->'new_a' or r->'old_b' is distinct from r->'new_b'),'graph invariant after multilevel');
select ok(not exists(select 1 from public.push_outbox where tournament_id=pg_temp.id(10)
 and match_id in(pg_temp.id(201),pg_temp.id(205),pg_temp.id(207)) and kind in('match_result','match_started','match_advanced','match_changed')
 and claimed_at is null and sent_at is null),'all affected unsent unclaimed notifications cancelled');
select ok(exists(select 1 from public.push_outbox where tournament_id=pg_temp.id(10) and match_id=pg_temp.id(201)
 and kind='match_result' and last_error='cancelled' and sent_at is not null),'preexisting result cancelled');
select ok(exists(select 1 from public.push_outbox where tournament_id=pg_temp.id(10) and match_id=pg_temp.id(205)
 and kind='match_advanced' and last_error='cancelled' and sent_at is not null),'preexisting advanced cancelled');
select is((select to_jsonb(o) from public.push_outbox o where tournament_id=pg_temp.id(10) and claimed_at is not null),
 (select row from claimed_before),'claimed notification unchanged');
select ok(not exists(select 1 from untouched_before b left join public.push_outbox o on o.id=b.id where to_jsonb(o) is distinct from b.row),'other matches notifications unchanged');
select ok(not exists(select 1 from other_outbox_before b left join public.push_outbox o on o.id=b.id where to_jsonb(o) is distinct from b.row),'other tournament notification unchanged');

set local session_replication_role=replica;
 delete from public.match_calls where tournament_id=pg_temp.id(10);
 delete from public.push_outbox where tournament_id=pg_temp.id(10);
 delete from public.match_score_voids where tournament_id=pg_temp.id(10);
 delete from public.stage_entries where stage_id=pg_temp.id(31) and tournament_id=pg_temp.id(10);
 delete from public.stages where id=pg_temp.id(31) and tournament_id=pg_temp.id(10);
 update public.stages set config=jsonb_set(config,'{advanceCount}','null') where id=pg_temp.id(30);
 update public.matches m set team_a_id=b.team_a_id,team_b_id=b.team_b_id,score_a=b.score_a,score_b=b.score_b,
 end_scores=b.end_scores,status=b.status,actual_started_at=b.actual_started_at
 from before_state s,jsonb_populate_recordset(null::public.matches,s.matches) b where m.id=b.id and m.tournament_id=pg_temp.id(10);
 update public.tournaments set schedule_revision=(select revision from before_state) where id=pg_temp.id(10);
set local session_replication_role=origin;
select pg_temp.request();

-- Pending called final gets a participant change; existing M32/M35 clear call.
insert into public.match_calls(match_id,tournament_id,division_id,court_no,original_court_no,batch_id,called_by)
 values(pg_temp.id(207),pg_temp.id(10),pg_temp.id(20),1,1,gen_random_uuid(),pg_temp.id(1));
select is(pg_temp.run(pg_temp.payload()||jsonb_build_object('preview',false,'confirm',jsonb_build_array(pg_temp.id(205)),
 'expected_revision',(select schedule_revision from public.tournaments where id=pg_temp.id(10))))->>'code','applied','called pending descendant moves');
select is((select count(*) from public.match_calls where match_id=pg_temp.id(207)),0::bigint,'M32 clears called moved row');
select ok(not exists(select 1 from public.push_outbox where tournament_id=pg_temp.id(10) and kind='match_called' and sent_at is null and claimed_at is null),'M35 cancels cleared call notification');
set local session_replication_role=replica;
 delete from public.match_calls where tournament_id=pg_temp.id(10);
 delete from public.push_outbox where tournament_id=pg_temp.id(10);
 delete from public.match_score_voids where tournament_id=pg_temp.id(10);
 delete from public.stage_entries where stage_id=pg_temp.id(31) and tournament_id=pg_temp.id(10);
 delete from public.stages where id=pg_temp.id(31) and tournament_id=pg_temp.id(10);
 update public.stages set config=jsonb_set(config,'{advanceCount}','null') where id=pg_temp.id(30);
 update public.matches m set team_a_id=b.team_a_id,team_b_id=b.team_b_id,score_a=b.score_a,score_b=b.score_b,
 end_scores=b.end_scores,status=b.status,actual_started_at=b.actual_started_at
 from before_state s,jsonb_populate_recordset(null::public.matches,s.matches) b where m.id=b.id and m.tournament_id=pg_temp.id(10);
 update public.tournaments set schedule_revision=(select revision from before_state) where id=pg_temp.id(10);
set local session_replication_role=origin;
select pg_temp.request();

-- Another match updated after preview, same void set: revision must reject.
select pg_temp.request();
update public.matches set score_b=4 where id=pg_temp.id(202);
select is(pg_temp.run(pg_temp.payload()||jsonb_build_object('preview',false,'confirm',jsonb_build_array(pg_temp.id(205)),
 'expected_revision',(select p->'revision' from preview)))->>'code','stale_cascade','score change since preview rejects unchanged void set');
select is((select count(*) from public.match_score_voids),0::bigint,'revision failure no audit');
select is((select schedule_revision from public.tournaments where id=pg_temp.id(10)),(select (p->>'revision')::bigint+1 from preview),'stale apply adds no revision after concurrent write');
set local session_replication_role=replica;
 delete from public.match_calls where tournament_id=pg_temp.id(10);
 delete from public.push_outbox where tournament_id=pg_temp.id(10);
 delete from public.match_score_voids where tournament_id=pg_temp.id(10);
 delete from public.stage_entries where stage_id=pg_temp.id(31) and tournament_id=pg_temp.id(10);
 delete from public.stages where id=pg_temp.id(31) and tournament_id=pg_temp.id(10);
 update public.stages set config=jsonb_set(config,'{advanceCount}','null') where id=pg_temp.id(30);
 update public.matches m set team_a_id=b.team_a_id,team_b_id=b.team_b_id,score_a=b.score_a,score_b=b.score_b,
 end_scores=b.end_scores,status=b.status,actual_started_at=b.actual_started_at
 from before_state s,jsonb_populate_recordset(null::public.matches,s.matches) b where m.id=b.id and m.tournament_id=pg_temp.id(10);
 update public.tournaments set schedule_revision=(select revision from before_state) where id=pg_temp.id(10);
set local session_replication_role=origin;
select pg_temp.request();

-- Capture a valid payload while owner, then exercise ownership under API role.
create temporary table own_payload as select pg_temp.payload() p;
grant select on own_payload to authenticated;
select pg_temp.request(2);
set local role authenticated;
select is(public.rollback_correct_match_score_v1(pg_temp.id(10),(select p from own_payload))->>'code','not_owner','valid nonowner request rejected');
reset role;
select is((select count(*) from public.match_score_voids),0::bigint,'owner failure no audit');
select is(pg_temp.run(pg_temp.payload()||jsonb_build_object('confirm',(select jsonb_agg(gen_random_uuid()) from generate_series(1,20001))))->>'code','invalid_payload','oversized confirmation rejected');
select ok(not exists(select 1 from pg_class c cross join lateral aclexplode(c.relacl)a
 where c.oid='public.match_score_voids'::regclass and a.grantee=0),'PUBLIC table has no grants');
select ok(not exists(select 1 from pg_proc p cross join lateral aclexplode(p.proacl)a
 where p.oid in ('public.rollback_correct_match_score_v1(uuid,jsonb)'::regprocedure,'private.rollback_correction_plan_v1(uuid,uuid,uuid,integer,integer,jsonb)'::regprocedure)
 and a.grantee=0),'PUBLIC functions have no grants');
-- Shared source-stage rule applies before any ranking, including unstarted receiver.
set local session_replication_role=replica;
update public.stages set config=jsonb_set(config,'{advanceCount}','2') where id=pg_temp.id(30);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
 values(pg_temp.id(31),pg_temp.id(10),pg_temp.id(20),2,'Next','single_elim',
 '{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage)
 values(pg_temp.id(10),pg_temp.id(20),pg_temp.id(31),pg_temp.id(101),1);
set local session_replication_role=origin;
select is(pg_temp.run(pg_temp.payload())->>'code','blocked_next_stage','submitted next stage blocks even unstarted');
select is((select count(*) from public.match_score_voids),0::bigint,'next stage refusal no audit');
set local session_replication_role=replica;
 delete from public.match_calls where tournament_id=pg_temp.id(10);
 delete from public.push_outbox where tournament_id=pg_temp.id(10);
 delete from public.match_score_voids where tournament_id=pg_temp.id(10);
 delete from public.stage_entries where stage_id=pg_temp.id(31) and tournament_id=pg_temp.id(10);
 delete from public.stages where id=pg_temp.id(31) and tournament_id=pg_temp.id(10);
 update public.stages set config=jsonb_set(config,'{advanceCount}','null') where id=pg_temp.id(30);
 update public.matches m set team_a_id=b.team_a_id,team_b_id=b.team_b_id,score_a=b.score_a,score_b=b.score_b,
 end_scores=b.end_scores,status=b.status,actual_started_at=b.actual_started_at
 from before_state s,jsonb_populate_recordset(null::public.matches,s.matches) b where m.id=b.id and m.tournament_id=pg_temp.id(10);
 update public.tournaments set schedule_revision=(select revision from before_state) where id=pg_temp.id(10);
set local session_replication_role=origin;
select pg_temp.request();



-- Zero-write refusal matrix, all starting from a pristine main scenario.
create temporary table refusal_revision as select schedule_revision rev from public.tournaments where id=pg_temp.id(10);
select is(pg_temp.run(pg_temp.payload()||jsonb_build_object('preview',false,'confirm',jsonb_build_array(pg_temp.id(205))))->>'code','invalid_payload','apply requires revision');
select is(pg_temp.run(pg_temp.payload()||jsonb_build_object('preview',false,'confirm','[]'::jsonb,'expected_revision',-1))->>'code','invalid_payload','negative revision rejected');
select is(pg_temp.run(pg_temp.payload()||jsonb_build_object('preview',false,'confirm','[]'::jsonb,'expected_revision','3'))->>'code','invalid_payload','string revision rejected');
select is(pg_temp.run(pg_temp.payload()||jsonb_build_object('preview',false,'confirm','[]'::jsonb,'expected_revision',9007199254740992))->>'code','invalid_payload','unsafe revision rejected');
select is(pg_temp.run(jsonb_set(pg_temp.payload(),'{target,next,score_a}','null'))->>'code','invalid_payload','null next score rejected');
select is(pg_temp.run(jsonb_set(pg_temp.payload(),'{target,expected,actual_started_at}','"now"'))->>'code','invalid_payload','relative timestamp rejected');
select is(pg_temp.run(jsonb_set(pg_temp.payload(),'{target,expected,score_b}','5'))->>'code','stale_target','stale expected score rejected');
select is(pg_temp.run(jsonb_set(pg_temp.payload(),'{target,expected,tournament_id}',to_jsonb(gen_random_uuid())))->>'code','invalid_payload','foreign expected tournament rejected');
select is((select count(*) from public.match_score_voids),0::bigint,'all payload and stale target failures leave zero audit');
select is((select schedule_revision from public.tournaments where id=pg_temp.id(10)),(select rev from refusal_revision),'all payload refusals leave revision unchanged');
select pg_temp.request();
select set_config('private.schedule_revision_markers',pg_temp.id(10)::text,true);
select is(public.rollback_correct_match_score_v1(pg_temp.id(10),pg_temp.payload())->>'code','invalid_transaction_state','existing transaction marker rejected');
select pg_temp.request();
set local session_replication_role=replica;
update public.tournaments set published_at=null where id=pg_temp.id(10);
set local session_replication_role=origin;
select is(pg_temp.run(pg_temp.payload())->>'code','not_published','unpublished refused');
set local session_replication_role=replica;
update public.tournaments set published_at=now(),schedule_revision=9007199254740991 where id=pg_temp.id(10);
set local session_replication_role=origin;
select is(pg_temp.run(pg_temp.payload())->>'code','version_exhausted','exhausted revision refused');
set local session_replication_role=replica;
update public.tournaments set schedule_revision=(select rev from refusal_revision) where id=pg_temp.id(10);
set local session_replication_role=origin;
select is(pg_temp.run(pg_temp.payload('se:r1:m1',13,1))->>'code','no_change','unchanged target refused');
select is((select count(*) from public.match_score_voids),0::bigint,'transaction/publish/exhausted/no change leave zero audit');
-- No-cascade is zero write, and v2 still performs same-winner correction.
select is(pg_temp.run(pg_temp.payload('se:r1:m1',13,2))->>'code','no_cascade','same winner zero write');
select is((select schedule_revision from public.tournaments where id=pg_temp.id(10)),(select rev from refusal_revision),'no cascade revision unchanged');
select pg_temp.request();
select is(public.correct_match_score_v2(pg_temp.id(10),pg_temp.payload('se:r1:m1',13,2)-'preview')->>'code','applied','v2 same winner remains supported');
select pg_temp.request();
update public.matches set score_b=1 where id=pg_temp.id(201);
-- Snapshot replay with changed target gets revision refusal before target CAS.
create temporary table old_expected as select pg_temp.payload() p,
 (select schedule_revision from public.tournaments where id=pg_temp.id(10)) rev;
select pg_temp.request();
update public.matches set score_b=4 where id=pg_temp.id(201);
select is(pg_temp.run((select p from old_expected)||jsonb_build_object('preview',false,'confirm',jsonb_build_array(pg_temp.id(205)),
 'expected_revision',(select rev from old_expected)))->>'code','stale_cascade','target score change gets stale cascade before target CAS');
select is((select count(*) from public.match_score_voids),0::bigint,'target revision refusal no audit');

-- Preview then start a downstream match: same void IDs still require new revision.
select pg_temp.request();
update public.matches set score_b=1 where id=pg_temp.id(201);
create temporary table before_start as select pg_temp.payload() p,
 (select schedule_revision from public.tournaments where id=pg_temp.id(10)) rev;
select pg_temp.request();
update public.matches set status='playing',score_a=1,score_b=1,actual_started_at=now() where id=pg_temp.id(205);
select is(pg_temp.run((select p from before_start)||jsonb_build_object('preview',false,'confirm',jsonb_build_array(pg_temp.id(205)),
 'expected_revision',(select rev from before_start)))->>'code','stale_cascade','start after preview with same void set rejected');
select is((select count(*) from public.match_score_voids),0::bigint,'start after preview leaves zero audit');
select pg_temp.request();
update public.matches set status='done',score_a=13,score_b=2,actual_started_at=null where id=pg_temp.id(205);
-- Canonical UUID parsing prevents case variants bypassing uniqueness.
select is(pg_temp.run(pg_temp.payload()||jsonb_build_object('confirm',jsonb_build_array('abcdef00-0000-4000-8000-000000000001','ABCDEF00-0000-4000-8000-000000000001')))->>'code',
 'invalid_payload','UUID case variants cannot duplicate confirmation');
-- Four-team DE has both winner and loser edges; fill with the authoritative
-- planner before each result, never manufacture downstream outcomes.
set local session_replication_role=replica;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
 values(pg_temp.id(40),pg_temp.id(10),pg_temp.id(20),2,'DE','double_elim',
 '{"format":"double_elim","placementScope":2,"advanceCount":null,"grandFinal":"reset","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage)
 select pg_temp.id(10),pg_temp.id(20),pg_temp.id(40),pg_temp.id(100+n),n from generate_series(1,4)n;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at)
 select pg_temp.id(300+n),pg_temp.id(10),pg_temp.id(20),pg_temp.id(40),k,1,10+n,
 case n when 1 then pg_temp.id(101) when 2 then pg_temp.id(102) end,
 case n when 1 then pg_temp.id(104) when 2 then pg_temp.id(103) end,1,'2026-11-11 12:00+08'
 from (values(1,'de:wb:r1:m1'),(2,'de:wb:r1:m2'),(3,'de:wb:r2:m1'),(4,'de:lb:r1:m1'),(5,'de:lb:r2:m1'),(6,'de:gf:1'),(7,'de:gf:2')) x(n,k);
set local session_replication_role=origin;
create function pg_temp.fill_de() returns void language plpgsql as $$
declare r jsonb;
begin
 for r in select value from jsonb_array_elements(private.atomic_score_stage_plan_v1(pg_temp.id(40),null,null,null,null,null,'{}',true)->'rows') loop
  update public.matches set team_a_id=(r->>'new_a')::uuid,team_b_id=(r->>'new_b')::uuid
   where id=(r->>'match_id')::uuid and tournament_id=pg_temp.id(10);
 end loop;
end; $$;
select pg_temp.request();
update public.matches set score_a=13,score_b=1,status='done' where id in(pg_temp.id(301),pg_temp.id(302));
select pg_temp.fill_de();
update public.matches set score_a=13,score_b=2,status='done' where id in(pg_temp.id(303),pg_temp.id(304));
select pg_temp.fill_de();
create temporary table de_preview as select pg_temp.run(pg_temp.payload('de:wb:r1:m1')) p;
select is((select p->>'code' from de_preview),'preview','DE winner and loser destinations supported');
select is((select jsonb_array_length(p->'voids') from de_preview),2,'DE voids winner bracket and loser bracket');
select is(pg_temp.run(pg_temp.payload('de:wb:r1:m1')||jsonb_build_object('preview',false,'confirm',jsonb_build_array(pg_temp.id(303),pg_temp.id(304)),
 'expected_revision',(select p->'revision' from de_preview)))->>'code','applied','DE apply succeeds');
select ok(not exists(select 1 from jsonb_array_elements(private.atomic_score_stage_plan_v1(pg_temp.id(40),null,null,null,null,null,'{}',true)->'rows') r
 where r->'old_a' is distinct from r->'new_a' or r->'old_b' is distinct from r->'new_b'),'DE graph invariant');
-- Refill after voids, finish losers final and reset first final (B wins).
select pg_temp.request();
update public.matches set score_a=13,score_b=2,status='done' where id in(pg_temp.id(303),pg_temp.id(304));
select pg_temp.fill_de();
update public.matches set score_a=13,score_b=2,status='done' where id=pg_temp.id(305);
select pg_temp.fill_de();
update public.matches set score_a=2,score_b=13,status='done' where id=pg_temp.id(306);
select pg_temp.fill_de();
update public.matches set score_a=13,score_b=2,status='done' where id=pg_temp.id(307);
create temporary table gf_before as select (select schedule_revision from public.tournaments where id=pg_temp.id(10)) rev,
 (select count(*) from public.match_score_voids) audits;
select is(pg_temp.run(pg_temp.payload('de:gf:1',13,2))->>'code','unsupported_cascade','played gf2 becoming unnecessary rejected');
select is((select schedule_revision from public.tournaments where id=pg_temp.id(10)),(select rev from gf_before),'unsupported gf2 unchanged revision');
select is((select count(*) from public.match_score_voids),(select audits from gf_before),'unsupported gf2 unchanged audit');
select pg_temp.request();
update public.matches set score_a=null,score_b=null,status='pending' where id=pg_temp.id(307);
select pg_temp.request();
select is(public.correct_match_score_v2(pg_temp.id(10),pg_temp.payload('de:gf:1',13,2)-'preview')->>'code','applied','v2 still clears unstarted gf2');
select ok(team_a_id is null and team_b_id is null,'v2 unstarted gf2 becomes empty') from public.matches where id=pg_temp.id(307);

-- GDE uses the legacy next-stage snapshot reconstruction, with an RR source.
set local session_replication_role=replica;
insert into public.divisions(id,tournament_id,name,division_order) values(pg_temp.id(50),pg_temp.id(10),'GDE',2);
update public.teams set division_id=pg_temp.id(50) where tournament_id=pg_temp.id(10);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
(pg_temp.id(51),pg_temp.id(10),pg_temp.id(50),1,'Prior','round_robin','{"format":"round_robin","groupCount":1,"advanceCount":8,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
(pg_temp.id(52),pg_temp.id(10),pg_temp.id(50),2,'Groups','group_double_elim','{"format":"group_double_elim","groupCount":2,"groupMethod":"seed","sameUnit":"separate","placementScope":2,"placementRule":"band","tieMode":"playoff","advanceCount":4,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
(pg_temp.id(53),pg_temp.id(10),pg_temp.id(50),3,'Next','single_elim','{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
 select pg_temp.id(10),pg_temp.id(50),pg_temp.id(52),pg_temp.id(100+n),1+(n-1)/4,n from generate_series(1,8)n;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at)
 select pg_temp.id(400+g*10+n),pg_temp.id(10),pg_temp.id(50),pg_temp.id(52),'gde:g'||g||':'||k,1,40+g*10+n,g,
 case n when 1 then pg_temp.id(100+(g-1)*4+1) when 2 then pg_temp.id(100+(g-1)*4+2) end,
 case n when 1 then pg_temp.id(100+(g-1)*4+4) when 2 then pg_temp.id(100+(g-1)*4+3) end,1,'2026-11-11 13:00+08'
 from generate_series(1,2)g cross join (values(1,'wb:r1:m1'),(2,'wb:r1:m2'),(3,'wb:r2:m1'),(4,'lb:r1:m1'),(5,'lb:r2:m1'))x(n,k);
set local session_replication_role=origin;
create function pg_temp.fill_gde() returns void language plpgsql as $$declare r jsonb;begin
 for r in select value from jsonb_array_elements(private.atomic_score_stage_plan_v1(pg_temp.id(52),null,null,null,null,null,'{}',true)->'rows') loop
 update public.matches set team_a_id=(r->>'new_a')::uuid,team_b_id=(r->>'new_b')::uuid where id=(r->>'match_id')::uuid and tournament_id=pg_temp.id(10);
 end loop;end;$$;
select pg_temp.request();
update public.matches set score_a=13,score_b=2,status='done' where id in(pg_temp.id(411),pg_temp.id(412),pg_temp.id(421),pg_temp.id(422));
select pg_temp.fill_gde();
update public.matches set score_a=13,score_b=2,status='done' where id in(pg_temp.id(413),pg_temp.id(414));
select pg_temp.fill_gde();
create temporary table gde_preview as select pg_temp.run(pg_temp.payload('gde:g1:wb:r1:m1')) p;
select is((select p->>'code' from gde_preview),'preview','GDE not submitted supports rollback');
-- Submitted receiver, regardless of whether its match has started.
set local session_replication_role=replica;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage)
 values(pg_temp.id(10),pg_temp.id(50),pg_temp.id(53),pg_temp.id(101),1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,status)
 values(pg_temp.id(499),pg_temp.id(10),pg_temp.id(50),pg_temp.id(53),'se:r1:m1',1,99,pg_temp.id(101),pg_temp.id(102),1,'pending');
set local session_replication_role=origin;
select is(pg_temp.run(pg_temp.payload('gde:g1:wb:r1:m1'))->>'code','blocked_next_stage','GDE submitted unstarted next stage rejected');
select pg_temp.request();
update public.matches set status='playing',score_a=0,score_b=0,actual_started_at=now() where id=pg_temp.id(499);
select is(pg_temp.run(pg_temp.payload('gde:g1:wb:r1:m1'))->>'code','blocked_next_stage','GDE submitted started next stage rejected');
set local session_replication_role=replica;
delete from public.stage_entries where stage_id=pg_temp.id(53) and tournament_id=pg_temp.id(10);
set local session_replication_role=origin;
select is(pg_temp.run(pg_temp.payload('gde:g1:wb:r1:m1')||jsonb_build_object('preview',false,'confirm',jsonb_build_array(pg_temp.id(413),pg_temp.id(414)),
 'expected_revision',(select schedule_revision from public.tournaments where id=pg_temp.id(10))))->>'code','applied','GDE unsubmitted apply succeeds');
select ok(not exists(select 1 from jsonb_array_elements(private.atomic_score_stage_plan_v1(pg_temp.id(52),null,null,null,null,null,'{}',true)->'rows') r
 where r->'old_a' is distinct from r->'new_a' or r->'old_b' is distinct from r->'new_b'),'GDE invariant');
set local session_replication_role=replica;
-- Generated from the existing engine; frozen keys and initial slots only.
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values('f3600000-0000-4000-8000-000000000060','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050',10,'graph','double_elim','{"format":"double_elim","placementScope":8,"placementRule":"band","tieMode":"playoff","grandFinal":"single","advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage) select 'f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060',id,team_no from public.teams where tournament_id='f3600000-0000-4000-8000-000000000010';
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006000','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','de:wb:r1:m1',1,6000,null,'f3600000-0000-4000-8000-000000000101','f3600000-0000-4000-8000-000000000108',1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006001','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','de:wb:r1:m2',1,6001,null,'f3600000-0000-4000-8000-000000000104','f3600000-0000-4000-8000-000000000105',1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006002','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','de:wb:r1:m3',1,6002,null,'f3600000-0000-4000-8000-000000000102','f3600000-0000-4000-8000-000000000107',1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006003','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','de:wb:r1:m4',1,6003,null,'f3600000-0000-4000-8000-000000000103','f3600000-0000-4000-8000-000000000106',1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006004','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','de:wb:r2:m1',2,6004,null,null,null,1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006005','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','de:wb:r2:m2',2,6005,null,null,null,1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006006','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','de:wb:r3:m1',3,6006,null,null,null,1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006007','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','de:lb:r1:m1',2,6007,null,null,null,1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006008','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','de:lb:r1:m2',2,6008,null,null,null,1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006009','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','de:lb:r2:m1',3,6009,null,null,null,1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006010','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','de:lb:r2:m2',3,6010,null,null,null,1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006011','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','de:lb:r3:m1',4,6011,null,null,null,1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006012','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','de:lb:r4:m1',5,6012,null,null,null,1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006013','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','de:gf:1',6,6013,null,null,null,1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006014','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','pl:de:p5-6',4,6014,null,null,null,1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006015','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000060','pl:de:p7-8',3,6015,null,null,null,1,'2026-11-11 14:00+08');
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values('f3600000-0000-4000-8000-000000000061','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050',11,'graph','single_elim','{"format":"single_elim","placementScope":4,"tieMode":"playoff","advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage) select 'f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000061',id,team_no from public.teams where tournament_id='f3600000-0000-4000-8000-000000000010';
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006100','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000061','se:r1:m1',1,6100,null,'f3600000-0000-4000-8000-000000000101','f3600000-0000-4000-8000-000000000108',1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006101','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000061','se:r1:m2',1,6101,null,'f3600000-0000-4000-8000-000000000104','f3600000-0000-4000-8000-000000000105',1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006102','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000061','se:r1:m3',1,6102,null,'f3600000-0000-4000-8000-000000000102','f3600000-0000-4000-8000-000000000107',1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006103','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000061','se:r1:m4',1,6103,null,'f3600000-0000-4000-8000-000000000103','f3600000-0000-4000-8000-000000000106',1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006104','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000061','se:r2:m1',2,6104,null,null,null,1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006105','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000061','se:r2:m2',2,6105,null,null,null,1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006106','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000061','se:r3:m1',3,6106,null,null,null,1,'2026-11-11 14:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000006107','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000061','pl:p3-4',3,6107,null,null,null,1,'2026-11-11 14:00+08');

set local session_replication_role=origin;
create function pg_temp.fill_stage(sid uuid) returns void language plpgsql as $$declare r jsonb;begin
 for r in select value from jsonb_array_elements(private.atomic_score_stage_plan_v1(sid,null,null,null,null,null,'{}',true)->'rows') loop
 update public.matches set team_a_id=(r->>'new_a')::uuid,team_b_id=(r->>'new_b')::uuid where id=(r->>'match_id')::uuid and tournament_id=pg_temp.id(10);
 end loop;end;$$;
create function pg_temp.finish_stage(sid uuid, include_placement boolean default true) returns void language plpgsql as $$
declare n integer;begin
 for n in 1..15 loop
  perform pg_temp.fill_stage(sid);
  update public.matches set score_a=13,score_b=2,status='done' where stage_id=sid and tournament_id=pg_temp.id(10)
   and status='pending' and team_a_id is not null and team_b_id is not null and (include_placement or match_key not like 'pl:%');
 end loop;
end;$$;
select pg_temp.request();
create function pg_temp.stage_payload(sid uuid,k text) returns jsonb language sql stable as $$
 select jsonb_build_object('version',1,'preview',true,'target',jsonb_build_object(
 'expected',jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,
 'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,
 'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status,'actual_started_at',actual_started_at),
 'next',jsonb_build_object('score_a',1,'score_b',13,'end_scores',null,'status','done')))
 from public.matches where stage_id=sid and tournament_id=pg_temp.id(10) and match_key=k;
$$;
select pg_temp.finish_stage(pg_temp.id(60));
-- first-round loser change voids LB round one, which makes band places unknown.
create temporary table band_before as select schedule_revision rev from public.tournaments where id=pg_temp.id(10);
select is(pg_temp.run(pg_temp.stage_payload(pg_temp.id(60),'de:wb:r1:m3'))->>'code','unsupported_cascade','band played placement becoming unknown rejected');
select is((select schedule_revision from public.tournaments where id=pg_temp.id(10)),(select rev from band_before),'band rejection revision unchanged');
select pg_temp.request();
update public.matches set status='pending',score_a=null,score_b=null where stage_id=pg_temp.id(60) and match_key like 'pl:%';
select is(pg_temp.run(pg_temp.stage_payload(pg_temp.id(60),'de:wb:r1:m3'))->>'code','unsupported_cascade','band unstarted placement becoming unknown also rejected');
-- Single elimination bronze match has a single loser source, hence supported.
select pg_temp.request();
select pg_temp.finish_stage(pg_temp.id(61));
-- payload helper restricted by stage because keys can recur within a tournament.
create temporary table pl_preview as select pg_temp.run(pg_temp.stage_payload(pg_temp.id(61),'se:r1:m1')) p;
select is((select p->>'code' from pl_preview),'preview','single elimination placement chain supported');
select ok(exists(select 1 from pl_preview,jsonb_array_elements(p->'voids')v where v->>'match_key'='pl:p3-4'
 and (v#>>'{next_a,kind}'='loser_of' or v#>>'{next_b,kind}'='loser_of')),'placement uses void semifinal loser source');
select is(pg_temp.run(pg_temp.stage_payload(pg_temp.id(61),'se:r1:m1')||jsonb_build_object('preview',false,
 'confirm',(select jsonb_agg(v->'match_id') from pl_preview,jsonb_array_elements(p->'voids')v),
 'expected_revision',(select p->'revision' from pl_preview)))->>'code','applied','placement apply succeeds');
select ok(not exists(select 1 from jsonb_array_elements(private.atomic_score_stage_plan_v1(pg_temp.id(61),null,null,null,null,null,'{}',true)->'rows') r
 where r->'old_a' is distinct from r->'new_a' or r->'old_b' is distinct from r->'new_b'),'placement invariant');

-- Reachable bye handoffs are generated by the existing engine.
set local session_replication_role=replica;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values('f3600000-0000-4000-8000-000000000083','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050',83,'Byes','double_elim','{"format":"double_elim","placementScope":2,"grandFinal":"single","advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage) select 'f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000083',id,team_no from public.teams where tournament_id='f3600000-0000-4000-8000-000000000010' and team_no<=3;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008300','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000083','de:wb:r1:m1',1,8300,'f3600000-0000-4000-8000-000000000101',null,null,null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008301','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000083','de:wb:r1:m2',1,8301,'f3600000-0000-4000-8000-000000000102','f3600000-0000-4000-8000-000000000103',1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008302','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000083','de:wb:r2:m1',2,8302,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008303','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000083','de:lb:r1:m1',2,8303,null,null,null,null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008304','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000083','de:lb:r2:m1',3,8304,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008305','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000083','de:gf:1',4,8305,null,null,1,'2026-11-11 15:00+08');
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values('f3600000-0000-4000-8000-000000000084','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050',84,'Byes','double_elim','{"format":"double_elim","placementScope":2,"grandFinal":"single","advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage) select 'f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000084',id,team_no from public.teams where tournament_id='f3600000-0000-4000-8000-000000000010' and team_no<=4;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008400','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000084','de:wb:r1:m1',1,8400,'f3600000-0000-4000-8000-000000000101','f3600000-0000-4000-8000-000000000104',1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008401','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000084','de:wb:r1:m2',1,8401,'f3600000-0000-4000-8000-000000000102','f3600000-0000-4000-8000-000000000103',1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008402','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000084','de:wb:r2:m1',2,8402,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008403','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000084','de:lb:r1:m1',2,8403,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008404','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000084','de:lb:r2:m1',3,8404,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008405','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000084','de:gf:1',4,8405,null,null,1,'2026-11-11 15:00+08');
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values('f3600000-0000-4000-8000-000000000085','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050',85,'Byes','double_elim','{"format":"double_elim","placementScope":2,"grandFinal":"single","advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage) select 'f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000085',id,team_no from public.teams where tournament_id='f3600000-0000-4000-8000-000000000010' and team_no<=5;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008500','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000085','de:wb:r1:m1',1,8500,'f3600000-0000-4000-8000-000000000101',null,null,null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008501','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000085','de:wb:r1:m2',1,8501,'f3600000-0000-4000-8000-000000000104','f3600000-0000-4000-8000-000000000105',1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008502','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000085','de:wb:r1:m3',1,8502,'f3600000-0000-4000-8000-000000000102',null,null,null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008503','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000085','de:wb:r1:m4',1,8503,'f3600000-0000-4000-8000-000000000103',null,null,null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008504','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000085','de:wb:r2:m1',2,8504,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008505','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000085','de:wb:r2:m2',2,8505,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008506','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000085','de:wb:r3:m1',3,8506,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008507','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000085','de:lb:r1:m1',2,8507,null,null,null,null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008508','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000085','de:lb:r2:m1',3,8508,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008509','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000085','de:lb:r2:m2',3,8509,null,null,null,null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008510','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000085','de:lb:r3:m1',4,8510,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008511','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000085','de:lb:r4:m1',5,8511,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008512','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000085','de:gf:1',6,8512,null,null,1,'2026-11-11 15:00+08');
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values('f3600000-0000-4000-8000-000000000086','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050',86,'Byes','double_elim','{"format":"double_elim","placementScope":2,"grandFinal":"single","advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage) select 'f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000086',id,team_no from public.teams where tournament_id='f3600000-0000-4000-8000-000000000010' and team_no<=6;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008600','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000086','de:wb:r1:m1',1,8600,'f3600000-0000-4000-8000-000000000101',null,null,null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008601','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000086','de:wb:r1:m2',1,8601,'f3600000-0000-4000-8000-000000000104','f3600000-0000-4000-8000-000000000105',1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008602','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000086','de:wb:r1:m3',1,8602,'f3600000-0000-4000-8000-000000000102',null,null,null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008603','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000086','de:wb:r1:m4',1,8603,'f3600000-0000-4000-8000-000000000103','f3600000-0000-4000-8000-000000000106',1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008604','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000086','de:wb:r2:m1',2,8604,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008605','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000086','de:wb:r2:m2',2,8605,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008606','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000086','de:wb:r3:m1',3,8606,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008607','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000086','de:lb:r1:m1',2,8607,null,null,null,null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008608','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000086','de:lb:r1:m2',2,8608,null,null,null,null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008609','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000086','de:lb:r2:m1',3,8609,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008610','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000086','de:lb:r2:m2',3,8610,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008611','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000086','de:lb:r3:m1',4,8611,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008612','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000086','de:lb:r4:m1',5,8612,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008613','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000086','de:gf:1',6,8613,null,null,1,'2026-11-11 15:00+08');
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values('f3600000-0000-4000-8000-000000000087','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050',87,'Byes','double_elim','{"format":"double_elim","placementScope":2,"grandFinal":"single","advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage) select 'f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000087',id,team_no from public.teams where tournament_id='f3600000-0000-4000-8000-000000000010' and team_no<=7;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008700','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000087','de:wb:r1:m1',1,8700,'f3600000-0000-4000-8000-000000000101',null,null,null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008701','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000087','de:wb:r1:m2',1,8701,'f3600000-0000-4000-8000-000000000104','f3600000-0000-4000-8000-000000000105',1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008702','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000087','de:wb:r1:m3',1,8702,'f3600000-0000-4000-8000-000000000102','f3600000-0000-4000-8000-000000000107',1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008703','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000087','de:wb:r1:m4',1,8703,'f3600000-0000-4000-8000-000000000103','f3600000-0000-4000-8000-000000000106',1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008704','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000087','de:wb:r2:m1',2,8704,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008705','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000087','de:wb:r2:m2',2,8705,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008706','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000087','de:wb:r3:m1',3,8706,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008707','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000087','de:lb:r1:m1',2,8707,null,null,null,null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008708','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000087','de:lb:r1:m2',2,8708,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008709','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000087','de:lb:r2:m1',3,8709,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008710','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000087','de:lb:r2:m2',3,8710,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008711','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000087','de:lb:r3:m1',4,8711,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008712','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000087','de:lb:r4:m1',5,8712,null,null,1,'2026-11-11 15:00+08');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,court_no,scheduled_at) values('f3600000-0000-4000-8000-000000008713','f3600000-0000-4000-8000-000000000010','f3600000-0000-4000-8000-000000000050','f3600000-0000-4000-8000-000000000087','de:gf:1',6,8713,null,null,1,'2026-11-11 15:00+08');

set local session_replication_role=origin;
select pg_temp.request();
select pg_temp.finish_stage(pg_temp.id(n)) from generate_series(83,87)n;
create temporary table bye_probes as
 select m.stage_id,m.match_key,pg_temp.run(pg_temp.stage_payload(m.stage_id,m.match_key)) p
 from public.matches m where m.stage_id in(select pg_temp.id(n) from generate_series(83,87)n)
 and m.status='done' and m.tournament_id=pg_temp.id(10);
select ok(exists(select 1 from bye_probes where p->>'code'='unsupported_cascade'),'bye handoff null outside void set rejected');
-- Public read sees only reset live rows, never audit data.
set local role anon;
create temporary table public_board as select public.get_public_board_v1('m36-rollback') b;
select ok(not (b ? 'match_score_voids') and b::text not like '%voided_by%' and b::text not like '%cause_match_id%' and b::text not like '%batch_id%',
 'public board excludes all audit-specific fields') from public_board;
select ok(exists(select 1 from public_board,jsonb_array_elements(b->'matches')m where m->>'id'=pg_temp.id(6104)::text
 and m->>'status'='pending' and m->'score_a'='null'::jsonb and m->'score_b'='null'::jsonb),
 'public board voided semifinal score null and pending');
select throws_ok($$select * from public.match_score_voids$$,'42501',null,'anon audit read rejected');
select throws_ok($$select public.rollback_correct_match_score_v1(null,'{}')$$,'42501',null,'anon RPC rejected');
reset role;
-- Every malformed nested type is rejected without SQL errors.
select is(pg_temp.run(p)->>'code','invalid_payload','malformed nested payload '||p::text)
 from (values('{"version":1,"preview":true,"target":[]}'::jsonb),
 ('{"version":1,"preview":true,"target":{"expected":1,"next":{}}}'),
 ('{"version":1,"preview":true,"target":{"expected":{},"next":null}}')) x(p);
-- A target expected record from another tournament never discloses its data.
select is(pg_temp.run(jsonb_set(pg_temp.stage_payload(pg_temp.id(61),'se:r1:m2'),'{target,expected,id}',to_jsonb(gen_random_uuid())))->>'code',
 'stale_target','foreign/unknown target rejected without data');
-- Valid target but foreign confirmation is compared only to the server set.
select is(pg_temp.run(pg_temp.stage_payload(pg_temp.id(60),'de:wb:r2:m2')||jsonb_build_object('preview',false,
 'confirm',jsonb_build_array(gen_random_uuid()),'expected_revision',0))->>'code',
 'stale_cascade','foreign confirmation cannot select foreign rows');
-- Enforce graph bound without overriding the existing private limit helper.
set local session_replication_role=replica;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
 values(pg_temp.id(70),pg_temp.id(10),pg_temp.id(50),30,'Oversized','single_elim',
 '{"format":"single_elim","placementScope":2,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,score_a,score_b,status)
 select pg_temp.id(100000+n),pg_temp.id(10),pg_temp.id(50),pg_temp.id(70),'se:r1:m'||n,1,pg_temp.id(101),pg_temp.id(102),13,2,'done'
 from generate_series(1,20001)n;
set local session_replication_role=origin;
select is(pg_temp.run(pg_temp.stage_payload(pg_temp.id(70),'se:r1:m1'))->>'code','unsupported_graph','graph over schedule limit rejected');
select * from finish();
rollback;
