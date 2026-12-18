begin;
-- Run: scripts/pgtap-rollback-run.sh supabase/tests/support/shared-local-db-prelude.sql supabase/tests/match_called_push_test.sql
select no_plan();
create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('f3200000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.tid(t integer) returns uuid language sql immutable as $$ select pg_temp.id(100+t); $$;
create function pg_temp.did(t integer) returns uuid language sql immutable as $$ select pg_temp.id(200+t); $$;
create function pg_temp.mid(t integer,k integer) returns uuid language sql immutable as $$ select pg_temp.id(1000+t*100+k); $$;
create function pg_temp.team(t integer,k integer,s integer) returns uuid language sql immutable as $$ select pg_temp.id(10000+t*1000+k*10+s); $$;
create function pg_temp.request(u integer default 1) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',coalesce(pg_temp.id(u)::text,''),true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.id(u),'role','authenticated')::text,true);
  perform set_config('private.schedule_revision_markers','',true);
end;
$$;
create function pg_temp.payload(t integer,k integer,c integer) returns jsonb language sql immutable as $$
  select jsonb_build_array(jsonb_build_object('match_id',pg_temp.mid(t,k),'court_no',c));
$$;
create function pg_temp.rev(t integer) returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id=pg_temp.tid(t);
$$;
create function pg_temp.state() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'calls',(select coalesce(jsonb_agg(to_jsonb(c) order by c.match_id),'[]') from public.match_calls c),
    'matches',(select jsonb_agg(to_jsonb(m) order by m.id) from public.matches m where tournament_id in (select pg_temp.tid(n) from generate_series(1,5)n)),
    'revisions',(select jsonb_agg(jsonb_build_array(id,schedule_revision) order by id) from public.tournaments where id in (select pg_temp.tid(n) from generate_series(1,5)n)),
    'outbox',(select coalesce(jsonb_agg(to_jsonb(o) order by o.id),'[]') from public.push_outbox o));
$$;
-- Invoke as the actual caller, not as postgres. Capture SQL errors as failed
-- response codes so a removed owner gate fails 12a assertions, not the harness.
create function pg_temp.rpc(op text,t integer default 1,k integer default 1,c integer default 1,
  payload jsonb default null,u integer default 1,delta bigint default 0,marked boolean default false)
returns jsonb language plpgsql as $$
declare r jsonb; revision bigint := pg_temp.rev(t);
begin
  perform pg_temp.request(u);
  if marked then perform set_config('private.schedule_revision_markers',pg_temp.tid(t)::text,true); end if;
  execute 'set local role authenticated';
  if op='call' then r:=public.call_matches_v1(pg_temp.tid(t),revision+delta,payload);
  elsif op='cancel' then r:=public.cancel_match_call_v1(pg_temp.tid(t),revision+delta,pg_temp.mid(t,k));
  else r:=public.move_match_call_v1(pg_temp.tid(t),revision+delta,pg_temp.mid(t,k),c);
  end if;
  execute 'reset role';
  return r;
exception when others then
  execute 'reset role';
  return jsonb_build_object('version',1,'ok',false,'code','sqlstate_'||sqlstate);
end;
$$;
create function pg_temp.reject(op text,code text,label text,t integer default 1,k integer default 1,c integer default 1,
  payload jsonb default null,u integer default 1,delta bigint default 0,marked boolean default false)
returns setof text language plpgsql as $$
declare before_state jsonb:=pg_temp.state(); r jsonb;
begin
  r:=pg_temp.rpc(op,t,k,c,payload,u,delta,marked);
  return next is(r->>'code',code,label||': code');
  return next is(r->'ok','false'::jsonb,label||': rejected');
  return next is(pg_temp.state(),before_state,label||': calls, matches, revision and push unchanged');
end;
$$;
create function pg_temp.conflict(reason text,label text,k integer default 1,c integer default 1,payload jsonb default null)
returns setof text language plpgsql as $$
declare before_state jsonb:=pg_temp.state(); r jsonb;
begin
  r:=pg_temp.rpc('call',payload=>coalesce(payload,pg_temp.payload(1,k,c)));
  return next is(r->>'code','conflicts',label||': conflicts envelope');
  return next ok(exists(select 1 from jsonb_array_elements(r->'conflicts')x where x->'reasons' ? reason),label||': '||reason);
  return next is(pg_temp.state(),before_state,label||': atomic rejection');
end;
$$;
create function pg_temp.as_role(r text,statement text) returns text language plpgsql as $$
begin
  execute format('set local role %I',r);
  execute statement;
  execute 'reset role'; return 'ok';
exception when others then execute 'reset role'; return sqlstate;
end;
$$;
create function pg_temp.visible(u integer) returns bigint language plpgsql as $$
declare n bigint;
begin
  perform pg_temp.request(u);
  execute 'set local role authenticated';
  select count(*) into n from public.match_calls;
  execute 'reset role'; return n;
end;
$$;

insert into auth.users(id,email) values (pg_temp.id(1),'s1-owner-a@example.test'),(pg_temp.id(2),'s1-owner-b@example.test');
insert into public.tournaments(id,owner_id,name,public_slug)
select pg_temp.tid(t),pg_temp.id(case when t=2 then 2 else 1 end),'Calls '||t,'s1-calls-'||t from generate_series(1,5)t;
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.did(t),pg_temp.tid(t),'Open',1 from generate_series(1,5)t;
insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute,breaks)
select pg_temp.id(400+t),pg_temp.tid(t),(now() at time zone 'Asia/Taipei')::date+30,1,480,1320,'[]' from generate_series(1,5)t;
insert into public.division_days(tournament_id,division_id,event_day_id)
select pg_temp.tid(t),pg_temp.did(t),pg_temp.id(400+t) from generate_series(1,5)t;
insert into public.courts(id,tournament_id,court_no,name)
select pg_temp.id(600+t*10+c),pg_temp.tid(t),c,c||' 號場' from generate_series(1,5)t cross join generate_series(1,8)c;
insert into public.division_courts(tournament_id,division_id,court_id,court_no)
select pg_temp.tid(t),pg_temp.did(t),pg_temp.id(600+t*10+c),c from generate_series(1,5)t cross join generate_series(1,6)c;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.id(300+t),pg_temp.tid(t),pg_temp.did(t),1,'Round robin','round_robin',
 '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'
from generate_series(1,5)t;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.team(t,k,s),pg_temp.tid(t),pg_temp.did(t),'Team '||k||'-'||s,k*10+s
from generate_series(1,5)t cross join generate_series(1,6)k cross join generate_series(1,2)s;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.tid(t),pg_temp.did(t),pg_temp.id(300+t),pg_temp.team(t,k,s),1,k*10+s
from generate_series(1,5)t cross join generate_series(1,6)k cross join generate_series(1,2)s;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,court_no,scheduled_at,exact_time,status)
select pg_temp.mid(t,k),pg_temp.tid(t),pg_temp.did(t),pg_temp.id(300+t),'rr:g1:r1:m'||k,1,1,pg_temp.team(t,k,1),pg_temp.team(t,k,2),k,
 (((now() at time zone 'Asia/Taipei')::date+30)::timestamp+interval '10 hours') at time zone 'Asia/Taipei',true,'pending'
from generate_series(1,5)t cross join generate_series(1,6)k;
set local session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id in (select pg_temp.tid(t) from generate_series(1,5)t);
set local session_replication_role=origin;

-- Reset only fixture state, bypassing triggers only for test arrangement.
create function pg_temp.reset() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform pg_temp.request(null);
  delete from public.match_calls where tournament_id in (pg_temp.tid(1),pg_temp.tid(2));
  delete from public.push_outbox where kind='match_called' and tournament_id in (pg_temp.tid(1),pg_temp.tid(2));
  execute 'set local session_replication_role=replica';
  update public.matches m set status='pending',score_a=null,score_b=null,end_scores=null,actual_started_at=null,
    court_no=k,team_a_id=pg_temp.team(t,k,1),team_b_id=pg_temp.team(t,k,2)
    from generate_series(1,2)t cross join generate_series(1,6)k where m.id=pg_temp.mid(t,k);
  update public.tournaments set published_at=now(),is_public=true,schedule_revision=10 where id in (pg_temp.tid(1),pg_temp.tid(2));
  execute 'set local session_replication_role=origin';
  perform pg_temp.request();
end;
$$;
create function pg_temp.apply(calls jsonb default '[]', moves jsonb default '[]',
  u integer default 1, delta bigint default 0, marked boolean default false)
returns jsonb language plpgsql as $$
declare r jsonb; revision bigint:=pg_temp.rev(1);
begin
  perform pg_temp.request(u);
  if marked then perform set_config('private.schedule_revision_markers',pg_temp.tid(1)::text,true); end if;
  execute 'set local role authenticated';
  r:=public.apply_match_calls_v1(pg_temp.tid(1),revision+delta,calls,moves);
  execute 'reset role';
  return r;
exception when others then execute 'reset role'; raise;
end;
$$;

create function pg_temp.n(k integer default 1) returns bigint language sql stable as $$
 select count(*) from public.push_outbox where kind='match_called' and match_id=pg_temp.mid(1,k);
$$;
create function pg_temp.outid(k integer default 1) returns uuid language sql stable as $$
 select id from public.push_outbox where kind='match_called' and match_id=pg_temp.mid(1,k) and sent_at is null order by created_at desc limit 1;
$$;
select pg_temp.reset();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1))->>'code','applied','call RPC succeeds');
select is(pg_temp.n(),1::bigint,'call RPC positively enqueues');
select is((select prev_court_no from public.push_outbox where id=pg_temp.outid()),null::integer,'same court has null previous');
select is(pg_temp.apply(pg_temp.payload(1,2,3))->>'code','applied','apply RPC succeeds');
select is(pg_temp.n(2),1::bigint,'apply RPC positively enqueues');
select is((select prev_court_no from public.push_outbox where id=pg_temp.outid(2)),2,'move and call stores original court');
select pg_temp.rpc('move',k=>1,c=>4);
select is(pg_temp.n(),1::bigint,'move adds no called notification');
update public.push_outbox set claimed_at=now(),claim_token=gen_random_uuid() where id=pg_temp.outid();
create temporary table old_call as select id,claim_token from public.push_outbox where id=pg_temp.outid();
select pg_temp.rpc('cancel');
select ok((select sent_at is not null and last_error='cancelled' and claim_token is null from public.push_outbox where id=(select id from old_call)),'cancel closes claimed row and revokes token');
select is((select count(*) from public.push_message_v1((select id from old_call))),0::bigint,'cancelled message unavailable');
select is((select count(*) from public.push_recipients_v1((select id from old_call))),0::bigint,'cancelled recipients unavailable');
select pg_temp.rpc('call',payload=>pg_temp.payload(1,1,4));
select is(pg_temp.n(),2::bigint,'recall creates new row');
select pg_temp.rpc('cancel');
select pg_temp.rpc('call',payload=>pg_temp.payload(1,1,4));
select is(pg_temp.n(),3::bigint,'third call permitted');
select pg_temp.rpc('cancel');
select pg_temp.rpc('call',payload=>pg_temp.payload(1,1,4));
select is(pg_temp.n(),3::bigint,'fourth call capped including cancelled rows');
select pg_temp.rpc('call',payload=>pg_temp.payload(1,3,5));
select is(pg_temp.n(3),1::bigint,'other match quota independent');

-- A preexisting open outbox row, not a duplicate match_calls primary key.
select pg_temp.reset();
insert into public.push_outbox(kind,tournament_id,match_id) values ('match_called',pg_temp.tid(1),pg_temp.mid(1,1));
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1))->>'code','applied','call succeeds against preexisting open row');
select is(pg_temp.n(),1::bigint,'on conflict keeps exactly one open row');

-- Eligibility uses real INSERT trigger with otherwise invalid call fixtures.
select pg_temp.reset();
set local session_replication_role=replica;
update public.tournaments set published_at=null where id=pg_temp.tid(1);
set local session_replication_role=origin;
select pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1));
select is(pg_temp.n(),0::bigint,'unpublished not enqueued');
select pg_temp.reset();
set local session_replication_role=replica;
update public.tournaments set is_public=false where id=pg_temp.tid(1);
set local session_replication_role=origin;
select pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1));
select is(pg_temp.n(),0::bigint,'private not enqueued');
select pg_temp.reset();
set local session_replication_role=replica;
update public.matches set status='playing' where id=pg_temp.mid(1,1);
update public.matches set team_b_id=null where id=pg_temp.mid(1,2);
set local session_replication_role=origin;
insert into public.match_calls(match_id,tournament_id,division_id,court_no,batch_id,called_by)
select pg_temp.mid(1,k),pg_temp.tid(1),pg_temp.did(1),k,gen_random_uuid(),pg_temp.id(1) from generate_series(1,2)k;
select is(pg_temp.n(),0::bigint,'nonpending not enqueued');
select is(pg_temp.n(2),0::bigint,'missing team not enqueued');

-- Real service_role queries bypass owner-only match_calls RLS through definer.
select pg_temp.reset();
insert into public.push_devices(install_id,secret_hash,expo_token)
select pg_temp.id(80000+n),sha256(convert_to(repeat('A',43),'UTF8')),'ExpoPushToken[s8a-'||n||']' from generate_series(1,3)n;
insert into public.push_subscriptions(install_id,tournament_id,team_id)
values (pg_temp.id(80001),pg_temp.tid(1),pg_temp.team(1,1,1)),
(pg_temp.id(80001),pg_temp.tid(1),pg_temp.team(1,1,2)),
(pg_temp.id(80002),pg_temp.tid(1),null),
(pg_temp.id(80003),pg_temp.tid(1),pg_temp.team(1,2,1));
select pg_temp.rpc('call',payload=>pg_temp.payload(1,1,2));
update public.push_outbox set claimed_at=now(),claim_token=gen_random_uuid() where id=pg_temp.outid();
create temporary table query_id as select pg_temp.outid() id;
grant select on query_id to service_role;
set local role service_role;
select is((select count(*) from public.push_recipients_v1((select id from query_id))),1::bigint,'service_role recipients deduplicate both teams, exclude switch-off and other teams');
select is((select court_no from public.push_message_v1((select id from query_id))),2,'service_role gets current court');
select is((select court_changed from public.push_message_v1((select id from query_id))),true,'changed court message flag');
reset role;
select pg_temp.rpc('move',c=>3);
select is((select court_no from public.push_message_v1(pg_temp.outid())),3,'message follows latest court without new push');
select is(pg_temp.n(),1::bigint,'post-call move never inserts');
update public.matches set status='playing' where id=pg_temp.mid(1,1);
select ok((select sent_at is not null and last_error='cancelled' and claim_token is null from public.push_outbox where id=(select id from query_id)),'start cancels claimed notification');
select is((select count(*) from public.push_message_v1((select id from query_id))),0::bigint,'started message unavailable');
select is((select count(*) from public.push_recipients_v1((select id from query_id))),0::bigint,'started recipients unavailable');
select pg_temp.reset();
select pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1));
update public.push_outbox set claimed_at=now() where id=pg_temp.outid();
select is((select court_changed from public.push_message_v1(pg_temp.outid())),false,'same court flag false');
set local session_replication_role=replica;
delete from public.match_calls where match_id=pg_temp.mid(1,1);
set local session_replication_role=origin;
select is((select count(*) from public.push_message_v1(pg_temp.outid())),0::bigint,'missing call suppresses message even with open outbox');
select is((select count(*) from public.push_recipients_v1(pg_temp.outid())),0::bigint,'missing call suppresses recipients');

-- Fail soft is exercised by a deliberate outbox INSERT failure.
select pg_temp.reset();
create function pg_temp.fail_called() returns trigger language plpgsql as $$ begin
 if new.kind='match_called' then raise exception 'test enqueue failure'; end if; return new; end; $$;
create trigger s8a_fail_called before insert on public.push_outbox for each row execute function pg_temp.fail_called();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1))->>'code','applied','enqueue failure does not fail call');
select is((select count(*) from public.match_calls where match_id=pg_temp.mid(1,1)),1::bigint,'call persists despite enqueue failure');
select is(pg_temp.n(),0::bigint,'forced enqueue failure really occurred');
drop trigger s8a_fail_called on public.push_outbox;

-- Atomic rollback includes actual enqueued rows, not only call state.
select pg_temp.reset();
create temporary table atomic_before as select pg_temp.state() state;
create function pg_temp.corrupt_call() returns trigger language plpgsql as $$ begin
 if new.id=pg_temp.mid(1,1) then update public.match_calls set court_no=6 where match_id=new.id; end if;
 return new; end; $$;
create trigger zz_test_corrupt after update of court_no on public.matches for each row execute function pg_temp.corrupt_call();
select throws_ok($$select pg_temp.apply(pg_temp.payload(1,1,2))$$,'40001','apply_match_calls_v1 final state invariant failed','apply final check aborts after enqueue');
select is(pg_temp.state(),(select state from atomic_before),'apply final failure leaves zero call/outbox/revision changes');
select is(pg_temp.n(),0::bigint,'apply final failure leaves no called outbox');
drop trigger zz_test_corrupt on public.matches;
-- The deferred check and the preceding RPC are in ONE subtransaction.
create function pg_temp.deferred_failure() returns void language plpgsql as $$ begin
 perform pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1)||pg_temp.payload(1,2,2));
 update public.matches set court_no=2 where id=pg_temp.mid(1,1);
 set constraints all immediate;
end; $$;
select throws_ok($$select pg_temp.deferred_failure()$$,'23505',null,'deferred court uniqueness aborts transaction containing call enqueue');
select is(pg_temp.state(),(select state from atomic_before),'deferred failure restores calls matches revisions and outbox');
select is(pg_temp.n(),0::bigint,'deferred failure leaves no called outbox');

-- Parent cleanup paths with genuine pending called notifications.
select pg_temp.reset();
select pg_temp.rpc('call',t=>3,payload=>pg_temp.payload(3,1,1));
select is((select count(*) from public.push_outbox where kind='match_called' and match_id=pg_temp.mid(3,1) and sent_at is null),1::bigint,'cancel tournament has pending called row');
select pg_temp.request();
select is(public.cancel_tournament(pg_temp.tid(3),pg_temp.rev(3),'Calls 3')->>'ok','true','cancel_tournament succeeds with pending called');
select is((select count(*) from public.push_outbox where tournament_id=pg_temp.tid(3)),0::bigint,'cancel_tournament clears outbox');
select is((select count(*) from public.match_calls where tournament_id=pg_temp.tid(3)),0::bigint,'cancel_tournament clears calls');
select pg_temp.rpc('call',t=>4,payload=>pg_temp.payload(4,1,1));
select is((select count(*) from public.push_outbox where kind='match_called' and match_id=pg_temp.mid(4,1) and sent_at is null),1::bigint,'delete court has pending called row');
set local session_replication_role=replica;
update public.tournaments set published_at=null where id=pg_temp.tid(4);
set local session_replication_role=origin;
select pg_temp.request();
select is(public.delete_court(pg_temp.tid(4),pg_temp.id(641),pg_temp.rev(4))->>'ok','true','delete_court succeeds after fixture unpublish');
select is((select count(*) from public.match_calls where tournament_id=pg_temp.tid(4)),0::bigint,'delete_court cascades calls');
select is((select count(*) from public.push_outbox where tournament_id=pg_temp.tid(4)),0::bigint,'delete_court cascades outbox');
select pg_temp.rpc('call',t=>5,payload=>pg_temp.payload(5,1,1));
select is((select count(*) from public.push_outbox where kind='match_called' and match_id=pg_temp.mid(5,1) and sent_at is null),1::bigint,'reschedule has pending called row');
select lives_ok($$delete from public.matches where tournament_id=pg_temp.tid(5)$$,'reschedule delete matches succeeds with called rows');
select is((select count(*) from public.match_calls where tournament_id=pg_temp.tid(5)),0::bigint,'reschedule cascades calls');
select is((select count(*) from public.push_outbox where tournament_id=pg_temp.tid(5)),0::bigint,'reschedule cascades outbox');

-- Definer settings and privileges.
select ok(prosecdef and proconfig=array['search_path=""'] and pg_get_userbyid(proowner)='postgres','trigger definer owner and empty search_path: '||proname)
from pg_proc where oid in ('private.enqueue_match_called_push_v1()'::regprocedure,'private.cancel_match_called_push_v1()'::regprocedure);
select ok(not has_function_privilege(r, f, 'execute'),r||' cannot directly execute '||f)
from unnest(array['anon','authenticated','service_role'])r cross join unnest(array['private.enqueue_match_called_push_v1()','private.cancel_match_called_push_v1()'])f;
select ok(not exists(select 1 from aclexplode(proacl) where grantee=0 and privilege_type='EXECUTE'),'PUBLIC has no execute: '||proname)
from pg_proc where oid in ('private.enqueue_match_called_push_v1()'::regprocedure,'private.cancel_match_called_push_v1()'::regprocedure);
select * from finish();
rollback;
