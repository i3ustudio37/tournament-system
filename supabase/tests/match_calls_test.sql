begin;
-- S1 v4.2 §4 items 1–15. Always run transactionally:
--   P=tmp-s1/pgtap-prelude.sql
--   scripts/pgtap-rollback-run.sh "$P" supabase/migrations/20261110100000_match_calls.sql supabase/tests/match_calls_test.sql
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
create temporary table saved(label text primary key,state jsonb);

-- 1, 6, 10: same-court call is private, owner metadata, revision +1.
select pg_temp.reset();
insert into saved values ('board',public.get_public_board_v1('s1-calls-1'));
insert into saved values ('match', (select to_jsonb(m) from public.matches m where id=pg_temp.mid(1,1)));
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1)),jsonb_build_object('version',1,'ok',true,'code','applied','revision',11),'1 owner single call succeeds, revision +1');
select is((select to_jsonb(m) from public.matches m where id=pg_temp.mid(1,1)),(select state from saved where label='match'),'1 same-court call never updates matches');
select is(public.get_public_board_v1('s1-calls-1'),(select state from saved where label='board'),'10 public board output identical');
select ok((select tournament_id=pg_temp.tid(1) and division_id=pg_temp.did(1) and court_no=1 and original_court_no is null
 and called_by=pg_temp.id(1) and called_at=now() and batch_id is not null from public.match_calls where match_id=pg_temp.mid(1,1)),'1 trusted call metadata');
select * from pg_temp.reject('call','not_found','1 non-owner',payload=>pg_temp.payload(1,2,2),u=>2);
select is(pg_temp.as_role('anon',format('select public.call_matches_v1(%L,11,%L)',pg_temp.tid(1),pg_temp.payload(1,2,2))),'42501','1 anon cannot call');

-- 2: direct DML denied even to the owner; row visibility is owner-only.
select pg_temp.request();
select is(pg_temp.as_role('authenticated',format('insert into public.match_calls select * from public.match_calls where match_id=%L',pg_temp.mid(1,1))),'42501','2 INSERT denied');
select is(pg_temp.as_role('authenticated','update public.match_calls set court_no=2'),'42501','2 UPDATE denied');
select is(pg_temp.as_role('authenticated','delete from public.match_calls'),'42501','2 DELETE denied');
select is(pg_temp.visible(1),1::bigint,'2 owner can read call');
select is(pg_temp.visible(2),0::bigint,'2 non-owner cannot read call');
select is(pg_temp.visible(null),0::bigint,'2 unauthenticated authenticated sees no call');

-- 3, 4: eligibility and every conflict source.
select pg_temp.reset();
update public.matches set status='playing',score_a=0,score_b=0 where id=pg_temp.mid(1,1);
select * from pg_temp.conflict('not_pending','3 playing cannot be called');
select pg_temp.reset();
update public.matches set status='done',score_a=13,score_b=0 where id=pg_temp.mid(1,1);
select * from pg_temp.conflict('not_pending','3 done cannot be called');
select pg_temp.reset();
update public.matches set team_b_id=null where id=pg_temp.mid(1,1);
select * from pg_temp.conflict('teams_not_ready','3 bye cannot be called');
update public.matches set team_a_id=null where id=pg_temp.mid(1,1);
select * from pg_temp.conflict('teams_not_ready','3 unresolved cannot be called');
select pg_temp.reset();
set local session_replication_role=replica;
update public.tournaments set published_at=null where id=pg_temp.tid(1);
set local session_replication_role=origin;
select * from pg_temp.conflict('not_published','3 unpublished');
select pg_temp.reset();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1))->>'code','applied','3 arrange existing call');
select * from pg_temp.conflict('already_called','3 already called');
select * from pg_temp.conflict('court_busy','4 court called by another',k=>2,c=>1);
select * from pg_temp.conflict('court_not_allocated','3 court outside allocation',k=>2,c=>7);
select pg_temp.reset();
update public.matches set status='playing',score_a=0,score_b=0 where id=pg_temp.mid(1,2);
select * from pg_temp.conflict('court_busy','4 playing occupies court',c=>2);
update public.matches set team_a_id=pg_temp.team(1,1,1) where id=pg_temp.mid(1,2);
select * from pg_temp.conflict('team_busy','4 team playing elsewhere');
select pg_temp.reset();
update public.matches set team_b_id=pg_temp.team(1,1,2) where id=pg_temp.mid(1,2);
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,2,2))->>'code','applied','4 arrange team called elsewhere');
select * from pg_temp.conflict('team_busy','4 team already called elsewhere');

-- 5: a valid requested relocation is rolled back with ALL conflicting matches.
select pg_temp.reset();
update public.matches set status='playing',score_a=0,score_b=0 where id in (pg_temp.mid(1,4),pg_temp.mid(1,5));
insert into saved values ('batch-before',pg_temp.state());
insert into saved values ('batch-response',pg_temp.rpc('call',payload=>pg_temp.payload(1,1,4)||pg_temp.payload(1,2,5)||pg_temp.payload(1,3,6)));
select is((select state->>'code' from saved where label='batch-response'),'conflicts','5 batch rejected');
select is((select jsonb_array_length(state->'conflicts') from saved where label='batch-response'),2,'5 returns both conflicts, omits valid request');
select is(pg_temp.state(),(select state from saved where label='batch-before'),'5 no inserted calls, relocation, revision or push');

-- 6, 7: relocation keeps schedule time and avoids the push pipeline.
select pg_temp.reset();
insert into saved values ('relocate-time',(select to_jsonb(scheduled_at) from public.matches where id=pg_temp.mid(1,1)));
insert into saved values ('relocate-push',(select coalesce(jsonb_agg(to_jsonb(o) order by id),'[]') from public.push_outbox o));
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,3)||pg_temp.payload(1,2,4))->>'code','applied','6 batch relocation succeeds');
select is((select array_agg(court_no order by id) from public.matches where id in (pg_temp.mid(1,1),pg_temp.mid(1,2))),array[3,4],'6 matches move together');
select is((select array_agg(original_court_no order by match_id) from public.match_calls),array[1,2],'6 first scheduled courts recorded');
select is((select count(distinct batch_id) from public.match_calls),1::bigint,'6 one batch id');
select is((select to_jsonb(scheduled_at) from public.matches where id=pg_temp.mid(1,1)),(select state from saved where label='relocate-time'),'6 scheduled_at unchanged');
select is((select coalesce(jsonb_agg(to_jsonb(o) order by id),'[]') from public.push_outbox o where kind <> 'match_called'),(select state from saved where label='relocate-push'),'6 other push unchanged');
select is((select jsonb_agg(jsonb_build_array(match_id,prev_court_no) order by match_id) from public.push_outbox where kind='match_called'),
 jsonb_build_array(jsonb_build_array(pg_temp.mid(1,1),1),jsonb_build_array(pg_temp.mid(1,2),2)),'6 exactly two called pushes with original courts');
select is(pg_temp.rev(1),11::bigint,'6 batch revision exactly +1');
select * from pg_temp.reject('call','stale_revision','7 stale call',payload=>pg_temp.payload(1,3,5),delta=>-1);
select * from pg_temp.reject('call','invalid_transaction_state','7 marked transaction',payload=>pg_temp.payload(1,3,5),marked=>true);

-- 8, 12b: cancel does not restore the original court and rejects stale CAS.
select * from pg_temp.reject('cancel','stale_revision','12b stale cancel keeps record',delta=>-1);
select is(pg_temp.rpc('cancel')->>'code','applied','8 cancel succeeds');
select is((select count(*) from public.match_calls where match_id=pg_temp.mid(1,1)),0::bigint,'8 call removed');
select is((select court_no from public.matches where id=pg_temp.mid(1,1)),3,'8 relocated court stays');
select is(pg_temp.rev(1),12::bigint,'8 cancel revision +1');
select * from pg_temp.reject('cancel','not_called','8 cancel missing');

-- 9a: move preconditions, explicit busy responses and unchanged no-op.
select pg_temp.reset();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1)||pg_temp.payload(1,2,2))->>'code','applied','9a arrange called matches');
insert into saved values ('move-before',pg_temp.state());
select is(pg_temp.rpc('move',c=>3),jsonb_build_object('version',1,'ok',true,'code','applied','revision',12),'9a move revision +1');
select is((select court_no from public.matches where id=pg_temp.mid(1,1)),3,'9a match follows move');
select is((select court_no from public.match_calls where match_id=pg_temp.mid(1,1)),3,'9a call follows move');
select is((select original_court_no from public.match_calls where match_id=pg_temp.mid(1,1)),1,'9a fills original court after initial same-court call');
select is((select coalesce(jsonb_agg(to_jsonb(o) order by id),'[]') from public.push_outbox o),(select state->'outbox' from saved where label='move-before'),'9a move never pushes');
insert into saved values ('noop',pg_temp.state());
select is(pg_temp.rpc('move',c=>3),jsonb_build_object('version',1,'ok',true,'code','applied','revision',12),'9a same-court succeeds at current revision');
select is(pg_temp.state(),(select state from saved where label='noop'),'9a no-op writes nothing');
select * from pg_temp.reject('move','court_busy','9a target called elsewhere',c=>2);
update public.matches set status='playing',score_a=0,score_b=0 where id=pg_temp.mid(1,4);
select * from pg_temp.reject('move','court_busy','9a target playing',c=>4);
select * from pg_temp.reject('move','not_called','9a uncalled match',k=>5,c=>6);
select * from pg_temp.reject('move','court_not_allocated','9a unallocated',c=>7);
select * from pg_temp.reject('move','stale_revision','9a stale move',c=>5,delta=>-1);
select * from pg_temp.reject('move','invalid_payload','9a zero court',c=>0);
select * from pg_temp.reject('move','invalid_payload','9a negative court',c=>-1);
select * from pg_temp.reject('move','invalid_payload','9a null court',c=>null);
select * from pg_temp.reject('move','invalid_payload','9a null match',k=>null,c=>5);
select is(pg_temp.rpc('move',c=>5)->>'code','applied','9a move again');
select is((select original_court_no from public.match_calls where match_id=pg_temp.mid(1,1)),1,'9a preserves first original court');

-- 12a: both other owner and missing auth.uid, using A's real called match.
-- The target is free and allocated so removing both owner checks is observable.
select * from pg_temp.reject('cancel','not_found','12a B cannot cancel A',u=>2);
select * from pg_temp.reject('move','not_found','12a B cannot move A',c=>6,u=>2);
select * from pg_temp.reject('cancel','not_found','12a missing uid cannot cancel A',u=>null);
select * from pg_temp.reject('move','not_found','12a missing uid cannot move A',c=>6,u=>null);

-- 12 and 9a: B has a real call and an empty allocated target.
select is(pg_temp.rpc('call',t=>2,payload=>pg_temp.payload(2,1,1),u=>2)->>'code','applied','12 arrange B real called match');
select * from pg_temp.reject('cancel','not_called','12 A cannot cancel B with own tournament',k=>101);
-- Explicit B match identifier with A tournament (mid(1,101) = mid(2,1)).
select * from pg_temp.reject('call','not_found','12 cross-tenant batch discloses no conflicts',payload=>pg_temp.payload(1,1,1)||pg_temp.payload(2,1,2));
select * from pg_temp.reject('move','not_found','9a A tournament cannot move called B',k=>101,c=>2);
select * from pg_temp.reject('move','not_found','9a A user cannot move B tournament',t=>2,c=>2);

-- 13: JSON validation never leaks parsing exceptions.
select pg_temp.reset();
select * from pg_temp.reject('call','invalid_payload','13 oversized',payload=>jsonb_build_array(jsonb_build_object('match_id',repeat('x',17000),'court_no',1)));
select * from pg_temp.reject('call','invalid_payload','13 object',payload=>'{}');
select * from pg_temp.reject('call','invalid_payload','13 scalar',payload=>'1');
select * from pg_temp.reject('call','invalid_payload','13 SQL null');
select * from pg_temp.reject('call','invalid_payload','13 JSON null',payload=>'null');
select * from pg_temp.reject('call','invalid_payload','13 empty',payload=>'[]');
select * from pg_temp.reject('call','invalid_payload','13 65 entries',payload=>(select jsonb_agg(jsonb_build_object('match_id',pg_temp.id(n),'court_no',n)) from generate_series(1,65)n));
select * from pg_temp.reject('call','invalid_payload','13 extra key',payload=>jsonb_build_array(jsonb_build_object('match_id',pg_temp.mid(1,1),'court_no',1,'extra',true)));
select * from pg_temp.reject('call','invalid_payload','13 missing key',payload=>jsonb_build_array(jsonb_build_object('match_id',pg_temp.mid(1,1))));
select * from pg_temp.reject('call','invalid_payload','13 fractional court',payload=>jsonb_build_array(jsonb_build_object('match_id',pg_temp.mid(1,1),'court_no',1.5)));
select * from pg_temp.reject('call','invalid_payload','13 overflowing court',payload=>jsonb_build_array(jsonb_build_object('match_id',pg_temp.mid(1,1),'court_no',1e10)));
select * from pg_temp.reject('call','invalid_payload','13 bad uuid',payload=>'[{"match_id":"bad","court_no":1}]');
select * from pg_temp.reject('call','invalid_payload','13 scalar element',payload=>'[1]');
select * from pg_temp.reject('call','invalid_payload','4 duplicate court',payload=>pg_temp.payload(1,1,1)||pg_temp.payload(1,2,1));
select * from pg_temp.reject('call','invalid_payload','13 duplicate match',payload=>pg_temp.payload(1,1,1)||pg_temp.payload(1,1,2));
update public.matches set team_a_id=pg_temp.team(1,1,1) where id=pg_temp.mid(1,2);
select * from pg_temp.conflict('team_busy','13 same team twice in batch',payload=>pg_temp.payload(1,1,1)||pg_temp.payload(1,2,2));

-- 9: exercise actual start-v2 and forfeit-v2; trigger paths never bump twice.
create function pg_temp.start_payload(k integer,action text) returns jsonb language sql stable as $$
  select jsonb_build_object('version',1,'action',action,'expected',jsonb_build_object(
    'id',m.id,'tournament_id',m.tournament_id,'division_id',m.division_id,'stage_id',m.stage_id,
    'match_key',m.match_key,'team_a_id',m.team_a_id,'team_b_id',m.team_b_id,'score_a',m.score_a,'score_b',m.score_b,
    'end_scores',m.end_scores,'status',m.status,'actual_started_at',m.actual_started_at)) from public.matches m where id=pg_temp.mid(1,k);
$$;
create function pg_temp.start(k integer,action text) returns jsonb language plpgsql as $$
declare r jsonb; payload jsonb:=pg_temp.start_payload(k,action);
begin
  perform pg_temp.request(); execute 'set local role authenticated';
  r:=public.set_match_start_v2(pg_temp.tid(1),payload);
  execute 'reset role'; return r;
end;
$$;
create function pg_temp.adjust(k integer,c integer) returns jsonb language plpgsql as $$
declare r jsonb; revision bigint:=pg_temp.rev(1); stamp timestamptz;
begin
  select scheduled_at into stamp from public.matches where id=pg_temp.mid(1,k);
  perform pg_temp.request(); execute 'set local role authenticated';
  r:=public.adjust_match_v1(pg_temp.tid(1),pg_temp.did(1),pg_temp.mid(1,k),revision,c,stamp,true);
  execute 'reset role'; return r;
end;
$$;
select pg_temp.reset();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1))->>'code','applied','9 arrange start');
select is(pg_temp.start(1,'start')->>'code','applied','9 actual start-v2 succeeds');
select is((select count(*) from public.match_calls where match_id=pg_temp.mid(1,1)),0::bigint,'9 start clears call');
select is(pg_temp.rev(1),12::bigint,'9 start revision exactly +1');
select is(pg_temp.start(1,'undo')->>'code','applied','9 undo actual start');
select is((select count(*) from public.match_calls where match_id=pg_temp.mid(1,1)),0::bigint,'9 undo never restores call');
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1))->>'code','applied','9 recall before direct done');
create function pg_temp.forfeit() returns jsonb language plpgsql as $$
declare r jsonb; payload jsonb;
begin
  payload:=jsonb_build_object('version',1,'target',jsonb_build_object('expected',(pg_temp.start_payload(1,'start')->'expected'),
    'next',jsonb_build_object('score_a',0,'score_b',13,'end_scores',null,'status','done')));
  perform pg_temp.request(); execute 'set local role authenticated';
  r:=public.correct_match_score_v2(pg_temp.tid(1),payload);
  execute 'reset role'; return r;
end;
$$;
select is(pg_temp.forfeit()->>'code','applied','9 actual forfeit-v2 succeeds');
select is((select count(*) from public.match_calls where match_id=pg_temp.mid(1,1)),0::bigint,'9 forfeit clears call');
select pg_temp.reset();
update public.matches set scheduled_at=scheduled_at+interval '1 hour' where id=pg_temp.mid(1,3);
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1))->>'code','applied','9 arrange adjust');
select is(pg_temp.adjust(1,3)->'ok','true'::jsonb,'9 legacy adjust succeeds');
select is((select court_no from public.match_calls where match_id=pg_temp.mid(1,1)),3,'9 legacy adjust synchronizes call');
update public.matches set team_a_id=pg_temp.team(1,2,1) where id=pg_temp.mid(1,1);
select is((select count(*) from public.match_calls where match_id=pg_temp.mid(1,1)),0::bigint,'9 team change invalidates call');
update public.matches set scheduled_at=scheduled_at-interval '1 hour' where id=pg_temp.mid(1,3);

-- 11: ACL, definer configuration and no publication membership.
select ok(not has_table_privilege(r,'public.match_calls',p),'11 '||r||' lacks '||p)
from (values('anon'),('authenticated'),('service_role'))roles(r)
cross join (values('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER'))privs(p);
select ok(not has_table_privilege('anon','public.match_calls','SELECT'),'11 anon lacks SELECT');
select ok(has_table_privilege('authenticated','public.match_calls','SELECT'),'11 authenticated SELECT grant');
select ok(not has_function_privilege(r,f,'EXECUTE'),'11 '||r||' cannot execute '||f)
from (values('anon'),('service_role'))roles(r) cross join (values
 ('public.call_matches_v1(uuid,bigint,jsonb)'),('public.cancel_match_call_v1(uuid,bigint,uuid)'),('public.move_match_call_v1(uuid,bigint,uuid,integer)'))fns(f);
select ok(has_function_privilege('authenticated',f,'EXECUTE') and not exists (
 select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
 where p.oid=to_regprocedure(f) and a.grantee=0 and a.privilege_type='EXECUTE'),'11 authenticated only; PUBLIC denied '||f)
from (values('public.call_matches_v1(uuid,bigint,jsonb)'),('public.cancel_match_call_v1(uuid,bigint,uuid)'),('public.move_match_call_v1(uuid,bigint,uuid,integer)'))fns(f);
select ok(not has_function_privilege(r,f,'EXECUTE'),'11 internal denied '||r||' '||f)
from (values('anon'),('authenticated'),('service_role'))roles(r) cross join (values
 ('private.court_is_callable_v1(uuid,integer)'),('private.clear_match_call_on_status_v1()'),('private.sync_match_call_court_v1()'),('private.clear_match_call_on_teams_v1()'))fns(f);
select ok(pg_get_userbyid(p.proowner)='postgres' and p.prosecdef and p.proconfig=array['search_path=""']::text[]
 and not exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner)))a where a.grantee=0 and a.privilege_type='EXECUTE'),
 '11 postgres definer with empty path, PUBLIC denied: '||p.proname)
from pg_proc p where p.oid in (to_regprocedure('public.call_matches_v1(uuid,bigint,jsonb)'),to_regprocedure('public.cancel_match_call_v1(uuid,bigint,uuid)'),
 to_regprocedure('public.move_match_call_v1(uuid,bigint,uuid,integer)'),to_regprocedure('private.court_is_callable_v1(uuid,integer)'),
 to_regprocedure('private.clear_match_call_on_status_v1()'),to_regprocedure('private.sync_match_call_court_v1()'),to_regprocedure('private.clear_match_call_on_teams_v1()'));
select ok(not exists(select 1 from pg_publication_tables where schemaname='public' and tablename='match_calls'),'11 never in realtime publication');
select ok(private.court_is_callable_v1(pg_temp.tid(1),1),'11 S1 callable stub true');

-- 14: null court, deferred swap, published-persist guards, cascade without uid.
select pg_temp.reset();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1))->>'code','applied','14 arrange null court');
update public.matches set court_no=null where id=pg_temp.mid(1,1);
select is((select count(*) from public.match_calls),0::bigint,'14 null court clears call');
select pg_temp.reset();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1)||pg_temp.payload(1,2,2))->>'code','applied','14 arrange swap');
select lives_ok($$update public.matches set court_no=case court_no when 1 then 2 else 1 end where id in (pg_temp.mid(1,1),pg_temp.mid(1,2))$$,'14 single UPDATE swaps called courts');
select lives_ok('set constraints all immediate','14 swapped deferred uniqueness holds');
select is((select array_agg(court_no order by match_id) from public.match_calls),array[2,1],'14 both calls follow swap');
set constraints all deferred;
insert into saved values ('persist',pg_temp.state());
select pg_temp.request();
select is(public.persist_tournament_schedule(pg_temp.tid(1),pg_temp.rev(1),'{}')->>'code','tournament_published','14 tournament persist rejected while published');
select pg_temp.request();
select is(public.persist_division_schedules_v1(pg_temp.tid(1),pg_temp.rev(1),'{}')->>'code','tournament_published','14 division persist rejected while published');
select is(pg_temp.state(),(select state from saved where label='persist'),'14 persist rejection preserves calls and all state');
select is(pg_temp.rpc('call',t=>3,payload=>pg_temp.payload(3,1,1))->>'code','applied','14 arrange cancel tournament');
select pg_temp.request();
select is(public.cancel_tournament(pg_temp.tid(3),pg_temp.rev(3),'Calls 3')->'ok','true'::jsonb,'14 cancel_tournament succeeds');
select is((select count(*) from public.match_calls where tournament_id=pg_temp.tid(3)),0::bigint,'14 cancel_tournament cascades calls');
select is(pg_temp.rpc('call',t=>4,payload=>pg_temp.payload(4,1,1))->>'code','applied','14 arrange team cascade');
-- Unpublish fixture before administrative deletion: existing publication
-- guards intentionally forbid deleting published teams/tournaments. Keep the
-- call to exercise the new triggers without auth.uid, not those existing guards.
set local session_replication_role=replica;
update public.tournaments set published_at=null,is_public=false where id=pg_temp.tid(4);
set local session_replication_role=origin;
select pg_temp.request(null);
select lives_ok($$delete from public.teams where id=pg_temp.team(4,1,1)$$,'14 team deletion without auth.uid succeeds');
select is((select count(*) from public.match_calls where tournament_id=pg_temp.tid(4)),0::bigint,'14 team cascade clears call');
select is(pg_temp.rpc('call',t=>5,payload=>pg_temp.payload(5,1,1))->>'code','applied','14 arrange tournament cascade');
-- Unpublish fixture before administrative deletion: existing publication
-- guards intentionally forbid deleting published teams/tournaments. Keep the
-- call to exercise the new triggers without auth.uid, not those existing guards.
set local session_replication_role=replica;
update public.tournaments set published_at=null,is_public=false where id=pg_temp.tid(5);
set local session_replication_role=origin;
select pg_temp.request(null);
select lives_ok($$delete from public.tournaments where id=pg_temp.tid(5)$$,'14 tournament deletion without auth.uid succeeds');
select is((select count(*) from public.match_calls where tournament_id=pg_temp.tid(5)),0::bigint,'14 tournament cascade clears calls');

-- v5 §9.4: preserve the legacy assertions above and the deferred-failure
-- legacy case below. All failure snapshots include both tenants and outbox.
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
create function pg_temp.apply_reject(code text,label text,calls jsonb default '[]',moves jsonb default '[]',
  expected_conflicts jsonb default null,u integer default 1,delta bigint default 0,marked boolean default false)
returns setof text language plpgsql as $$
declare before_state jsonb:=pg_temp.state(); r jsonb;
begin
  r:=pg_temp.apply(calls,moves,u,delta,marked);
  return next is(r->>'code',code,'v5 '||label||': code');
  return next is(r->'ok','false'::jsonb,'v5 '||label||': rejected');
  if expected_conflicts is not null then
    return next is(r->'conflicts',expected_conflicts,'v5 '||label||': exact conflicts and kind');
  else
    return next ok(not (r ? 'conflicts'),'v5 '||label||': no match information');
  end if;
  return next is(pg_temp.state(),before_state,'v5 '||label||': all calls, matches, revisions and push unchanged');
end;
$$;
create function pg_temp.detail(k integer,c integer,kind text,reason text) returns jsonb language sql immutable as $$
  select jsonb_build_array(jsonb_build_object('match_id',pg_temp.mid(1,k),'court_no',c,'kind',kind,'reasons',jsonb_build_array(reason)));
$$;
create function pg_temp.applied(label text,calls jsonb default '[]',moves jsonb default '[]')
returns setof text language plpgsql as $$
declare before_state jsonb:=pg_temp.state(); revision bigint:=pg_temp.rev(1); r jsonb;
begin
  r:=pg_temp.apply(calls,moves);
  return next is(r,jsonb_build_object('version',1,'ok',true,'code','applied','revision',revision+1),'v5 '||label||': applied revision +1');
  if jsonb_array_length(calls)=0 then
    return next is((pg_temp.state())->'outbox',before_state->'outbox','v5 '||label||': no push');
  else
    return next is((select coalesce(jsonb_agg(o order by o->>'id'),'[]') from jsonb_array_elements((pg_temp.state())->'outbox')o
      where exists(select 1 from jsonb_array_elements(before_state->'outbox')b where b->>'id'=o->>'id')),
      before_state->'outbox','v5 '||label||': existing push unchanged');
    return next is((select jsonb_agg(jsonb_build_array(o->'match_id',o->'prev_court_no') order by o->>'match_id')
      from jsonb_array_elements((pg_temp.state())->'outbox')o
      where not exists(select 1 from jsonb_array_elements(before_state->'outbox')b where b->>'id'=o->>'id')
        and o->>'kind'='match_called'),
      (select jsonb_agg(jsonb_build_array(x->'match_id',case when m->'court_no' is distinct from x->'court_no' then m->'court_no' else 'null'::jsonb end) order by x->>'match_id')
        from jsonb_array_elements(calls)x join jsonb_array_elements(before_state->'matches')m on m->>'id'=x->>'match_id'),
      'v5 '||label||': exact called matches and original courts');
    return next is(jsonb_array_length((pg_temp.state())->'outbox')-jsonb_array_length(before_state->'outbox'),jsonb_array_length(calls),
      'v5 '||label||': exactly one new push per call');
  end if;
  return next is((select jsonb_agg(jsonb_build_array(id,scheduled_at) order by id) from public.matches where tournament_id=pg_temp.tid(1)),
    (select jsonb_agg(jsonb_build_array(m->'id',m->'scheduled_at') order by m->>'id') from jsonb_array_elements(before_state->'matches')m where m->>'tournament_id'=pg_temp.tid(1)::text),
    'v5 '||label||': scheduled_at unchanged');
  return next is((select jsonb_agg(jsonb_build_array(m.id,m.court_no,c.court_no) order by m.id)
    from jsonb_array_elements(calls||moves)x join public.matches m on m.id=(x->>'match_id')::uuid
    join public.match_calls c on c.match_id=m.id),
    (select jsonb_agg(jsonb_build_array(x->'match_id',x->'court_no',x->'court_no') order by x->>'match_id') from jsonb_array_elements(calls||moves)x),
    'v5 '||label||': all match and call courts match targets');
end;
$$;

-- 1: call enters a court vacated in the same batch; old call metadata survives.
select pg_temp.reset();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,5,5))->>'code','applied','v5 1 arrange Y at 5');
insert into saved values('v5-y',(select to_jsonb(c) from public.match_calls c where match_id=pg_temp.mid(1,5)));
select * from pg_temp.applied('1 call + departing move',pg_temp.payload(1,1,5),pg_temp.payload(1,5,3));
select is((select to_jsonb(c)-'court_no'-'original_court_no' from public.match_calls c where match_id=pg_temp.mid(1,5)),
 (select state-'court_no'-'original_court_no' from saved where label='v5-y'),'v5 1 Y batch, called_at, called_by preserved');
select is((select original_court_no from public.match_calls where match_id=pg_temp.mid(1,5)),5,'v5 1 Y original court is 5');
select ok((select batch_id<>(select (state->>'batch_id')::uuid from saved where label='v5-y') from public.match_calls where match_id=pg_temp.mid(1,1)), 'v5 1 new calls have new batch');

-- 2: two-way swap, three-way rotation and moving to an empty court.
select pg_temp.reset();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1)||pg_temp.payload(1,2,2)||pg_temp.payload(1,3,3))->>'code','applied','v5 2 arrange three calls');
insert into saved values('v5-rotation',(select jsonb_agg(to_jsonb(c)-'court_no'-'original_court_no' order by match_id) from public.match_calls c));
select * from pg_temp.applied('2 swap',moves=>pg_temp.payload(1,1,2)||pg_temp.payload(1,2,1));
select * from pg_temp.applied('2 rotation',moves=>pg_temp.payload(1,1,1)||pg_temp.payload(1,2,3)||pg_temp.payload(1,3,2));
select * from pg_temp.applied('2 empty court',moves=>pg_temp.payload(1,1,4));
select is((select jsonb_agg(to_jsonb(c)-'court_no'-'original_court_no' order by match_id) from public.match_calls c),
 (select state from saved where label='v5-rotation'),'v5 2 every move preserves metadata');
select lives_ok('set constraints all immediate','v5 2 swapped unique constraint holds');
set constraints all deferred;

-- 3 / 13: calls-only matches legacy behavior and does not change public board.
select pg_temp.reset();
insert into saved values('v5-board',public.get_public_board_v1('s1-calls-1'));
select * from pg_temp.applied('13 same-court calls',pg_temp.payload(1,1,1)||pg_temp.payload(1,2,2));
select is(public.get_public_board_v1('s1-calls-1'),(select state from saved where label='v5-board'),'v5 13 public output unchanged');
select pg_temp.reset();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,3)||pg_temp.payload(1,2,4))->>'code','applied','v5 3 legacy reference');
insert into saved values('v5-legacy',(select jsonb_agg(to_jsonb(c)-'batch_id' order by match_id) from public.match_calls c));
select pg_temp.reset();
select * from pg_temp.applied('3 calls only',pg_temp.payload(1,1,3)||pg_temp.payload(1,2,4));
select is((select jsonb_agg(to_jsonb(c)-'batch_id' order by match_id) from public.match_calls c),
 (select state from saved where label='v5-legacy'),'v5 3 matches legacy including original court and caller');
select is((select count(distinct batch_id) from public.match_calls),1::bigint,'v5 3 one new batch');
select pg_temp.reset();
update public.matches set court_no=null where id=pg_temp.mid(1,1);
select * from pg_temp.applied('3 null initial court',pg_temp.payload(1,1,5));
select is((select original_court_no from public.match_calls where match_id=pg_temp.mid(1,1)),null::integer,'v5 3 null original court preserved');

-- 3a: B occupies the exact target courts with both a call and a playing match.
select pg_temp.reset();
select is(pg_temp.rpc('call',t=>2,payload=>pg_temp.payload(2,5,5),u=>2)->>'code','applied','v5 3a B called at 5');
update public.matches set status='playing',score_a=0,score_b=0 where id=pg_temp.mid(2,3);
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,5,5))->>'code','applied','v5 3a A called at 5');
insert into saved values('v5-b',pg_temp.state());
select * from pg_temp.applied('3a tenant isolation',pg_temp.payload(1,1,5),pg_temp.payload(1,5,3));
select is((select jsonb_agg(to_jsonb(c) order by match_id) from public.match_calls c where tournament_id=pg_temp.tid(2)),
 (select jsonb_agg(c order by c->>'match_id') from saved,jsonb_array_elements(state->'calls')c where label='v5-b' and c->>'tournament_id'=pg_temp.tid(2)::text),'v5 3a B calls unchanged');
select is((select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id=pg_temp.tid(2)),
 (select jsonb_agg(m order by m->>'id') from saved,jsonb_array_elements(state->'matches')m where label='v5-b' and m->>'tournament_id'=pg_temp.tid(2)::text),'v5 3a B matches unchanged');
select is(pg_temp.rev(2),11::bigint,'v5 3a B revision unchanged');

-- 4a / 5c: an invalid departure must roll back a call that could enter its court.
select pg_temp.reset();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,5,5))->>'code','applied','v5 4a arrange departure');
update public.matches set status='playing',score_a=0,score_b=0 where id=pg_temp.mid(1,3);
select * from pg_temp.apply_reject('conflicts','4a/5c departure target playing',pg_temp.payload(1,1,5),pg_temp.payload(1,5,3),pg_temp.detail(5,3,'move','court_busy'));
-- 4b: valid move and team-busy call fail together.
select pg_temp.reset();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,5,5))->>'code','applied','v5 4b arrange move');
update public.matches set status='playing',score_a=0,score_b=0,team_a_id=pg_temp.team(1,1,1) where id=pg_temp.mid(1,4);
select * from pg_temp.apply_reject('conflicts','4b team busy call',pg_temp.payload(1,1,1),pg_temp.payload(1,5,3),pg_temp.detail(1,1,'call','team_busy'));
-- 4c: one side of a swap lacks the target allocation.
select pg_temp.reset();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1)||pg_temp.payload(1,2,2))->>'code','applied','v5 4c arrange swap');
-- Arrange allocation only; published configuration is otherwise immutable.
set local session_replication_role=replica;
delete from public.division_courts where tournament_id=pg_temp.tid(1) and court_no=2;
set local session_replication_role=origin;
select * from pg_temp.apply_reject('conflicts','4c swap allocation',moves=>pg_temp.payload(1,1,2)||pg_temp.payload(1,2,1),expected_conflicts=>pg_temp.detail(1,2,'move','court_not_allocated'));
-- Arrange allocation only; published configuration is otherwise immutable.
set local session_replication_role=replica;
insert into public.division_courts(tournament_id,division_id,court_id,court_no) values(pg_temp.tid(1),pg_temp.did(1),pg_temp.id(612),2);
set local session_replication_role=origin;
-- 5: the occupant stays, or the payload duplicates a noop occupant's court.
select * from pg_temp.apply_reject('conflicts','5 occupant not moving',calls=>pg_temp.payload(1,3,1),expected_conflicts=>pg_temp.detail(3,1,'call','court_busy'));
select * from pg_temp.apply_reject('invalid_payload','5 no-op occupant',pg_temp.payload(1,3,1),pg_temp.payload(1,1,1));
-- Collect every conflict, retaining each kind rather than stopping at the first.
select * from pg_temp.apply_reject('conflicts','4 every conflict',pg_temp.payload(1,3,1),pg_temp.payload(1,4,4),
 pg_temp.detail(3,1,'call','court_busy')||pg_temp.detail(4,4,'move','not_called'));

-- 6: the failure occurs after inserts AND the departure's trigger synchronization.
select pg_temp.reset();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,2,2))->>'code','applied','v5 6 arrange departure');
create function pg_temp.raise_second_call() returns trigger language plpgsql as $$
begin
  if new.id=pg_temp.mid(1,3) then
    if (select count(*) from public.match_calls where tournament_id=pg_temp.tid(1))<>3
      or (select court_no from public.match_calls where match_id=pg_temp.mid(1,2))<>3 then
      raise exception 'test did not observe inserts and departure sync';
    end if;
    raise exception 'v5 injected second call failure';
  end if;
  return new;
end;
$$;
create trigger zz_test_raise after update of court_no on public.matches for each row execute function pg_temp.raise_second_call();
insert into saved values('v5-midwrite',pg_temp.state());
-- Force a merge scan by match UUID so the departure sync precedes the
-- second call's injected failure; the trigger asserts that precondition.
set local enable_nestloop=off;
set local enable_hashjoin=off;
select throws_ok($$select pg_temp.apply(pg_temp.payload(1,1,2)||pg_temp.payload(1,3,6),pg_temp.payload(1,2,3))$$,'P0001','v5 injected second call failure','v5 6 second call throws after inserts and departure sync');
reset enable_nestloop;
reset enable_hashjoin;
select is(pg_temp.state(),(select state from saved where label='v5-midwrite'),'v5 6 inserts, departure sync, revision and push rolled back');
drop trigger zz_test_raise on public.matches;
create function pg_temp.corrupt_call() returns trigger language plpgsql as $$
begin
  if new.id=pg_temp.mid(1,1) then
    update public.match_calls set court_no=6 where tournament_id=pg_temp.tid(1) and match_id=new.id;
  end if;
  return new;
end;
$$;
create trigger zz_test_corrupt after update of court_no on public.matches for each row execute function pg_temp.corrupt_call();
select throws_ok($$select pg_temp.apply(pg_temp.payload(1,1,2),pg_temp.payload(1,2,3))$$,'40001','apply_match_calls_v1 final state invariant failed','v5 6 self-check catches corrupt call court');
select is(pg_temp.state(),(select state from saved where label='v5-midwrite'),'v5 6 self-check failure rolls back entire batch');
drop trigger zz_test_corrupt on public.matches;

-- 7: uncalled or started move is a conflict (not a top-level not_called).
select pg_temp.reset();
select * from pg_temp.apply_reject('conflicts','7 no call',moves=>pg_temp.payload(1,1,3),expected_conflicts=>pg_temp.detail(1,3,'move','not_called'));
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1))->>'code','applied','v5 7 arrange start');
update public.matches set status='playing',score_a=0,score_b=0 where id=pg_temp.mid(1,1);
select * from pg_temp.apply_reject('conflicts','7 started',moves=>pg_temp.payload(1,1,3),expected_conflicts=>pg_temp.detail(1,3,'move','not_called'));
-- Even an anomalously retained call cannot bypass the explicit pending check.
insert into public.match_calls(match_id,tournament_id,division_id,court_no,batch_id,called_by)
 values(pg_temp.mid(1,1),pg_temp.tid(1),pg_temp.did(1),1,gen_random_uuid(),pg_temp.id(1));
select * from pg_temp.apply_reject('conflicts','7 started with retained call',moves=>pg_temp.payload(1,1,1),expected_conflicts=>pg_temp.detail(1,1,'move','not_called'));

-- 8 / 9: real legal batch for A; foreign IDs and unauthorized callers see nothing.
select pg_temp.reset();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,5,5))->>'code','applied','v5 8 arrange A');
select is(pg_temp.rpc('call',t=>2,payload=>pg_temp.payload(2,5,5),u=>2)->>'code','applied','v5 8 arrange B');
select * from pg_temp.apply_reject('not_found','8 foreign call',pg_temp.payload(2,1,5),pg_temp.payload(1,5,3));
select * from pg_temp.apply_reject('not_found','8 foreign move',pg_temp.payload(1,1,5),pg_temp.payload(2,5,3));
select * from pg_temp.apply_reject('not_found','9 other owner',pg_temp.payload(1,1,5),pg_temp.payload(1,5,3),u=>2);
select * from pg_temp.apply_reject('not_found','9 missing uid',pg_temp.payload(1,1,5),pg_temp.payload(1,5,3),u=>null);
select * from pg_temp.applied('9 owner legal control',pg_temp.payload(1,1,5),pg_temp.payload(1,5,3));
select ok(not has_function_privilege(r,'public.apply_match_calls_v1(uuid,bigint,jsonb,jsonb)','EXECUTE'),'v5 9 '||r||' denied') from (values('anon'),('service_role'))roles(r);
select ok(has_function_privilege('authenticated','public.apply_match_calls_v1(uuid,bigint,jsonb,jsonb)','EXECUTE'),'v5 9 authenticated execute');
select ok(not exists(select 1 from pg_proc p cross join lateral aclexplode(p.proacl)a
 where p.oid='public.apply_match_calls_v1(uuid,bigint,jsonb,jsonb)'::regprocedure and a.grantee=0 and a.privilege_type='EXECUTE'),'v5 9 PUBLIC denied');
select ok(pg_get_userbyid(proowner)='postgres' and prosecdef and proconfig=array['search_path=""']::text[], 'v5 9 postgres definer empty path')
 from pg_proc where oid='public.apply_match_calls_v1(uuid,bigint,jsonb,jsonb)'::regprocedure;

-- 10: validate both arrays, combined bounds, and parsed-value duplicates.
select pg_temp.reset();
select r.* from (values(null::jsonb),('null'::jsonb),('{}'::jsonb),('1'::jsonb))bad(x)
 cross join lateral pg_temp.apply_reject('invalid_payload','10 bad calls '||coalesce(x::text,'SQL NULL'),calls=>x,moves=>pg_temp.payload(1,2,2))r;
select r.* from (values(null::jsonb),('null'::jsonb),('{}'::jsonb),('1'::jsonb))bad(x)
 cross join lateral pg_temp.apply_reject('invalid_payload','10 bad moves '||coalesce(x::text,'SQL NULL'),calls=>pg_temp.payload(1,1,1),moves=>x)r;
select * from pg_temp.apply_reject('invalid_payload','10 both empty');
select * from pg_temp.apply_reject('invalid_payload','10 combined 65',calls=>(select jsonb_agg(jsonb_build_object('match_id',pg_temp.id(n),'court_no',n)) from generate_series(1,32)n),
 moves=>(select jsonb_agg(jsonb_build_object('match_id',pg_temp.id(n),'court_no',n)) from generate_series(33,65)n));
select * from pg_temp.apply_reject('invalid_payload','10 combined size',calls=>jsonb_build_array(jsonb_build_object('match_id',repeat('x',8200),'court_no',1)),
 moves=>jsonb_build_array(jsonb_build_object('match_id',repeat('x',8200),'court_no',2)));
select * from pg_temp.apply_reject('invalid_payload','10 duplicate match across arrays',pg_temp.payload(1,1,1),pg_temp.payload(1,1,2));
select * from pg_temp.apply_reject('invalid_payload','10 parsed UUID duplicate',pg_temp.payload(1,1,1),jsonb_build_array(jsonb_build_object('match_id',upper(pg_temp.mid(1,1)::text),'court_no',2)));
select * from pg_temp.apply_reject('invalid_payload','10 parsed court duplicate',pg_temp.payload(1,1,1),jsonb_build_array(jsonb_build_object('match_id',pg_temp.mid(1,2),'court_no',1.0)));
select r.* from (values
 (jsonb_build_object('match_id',pg_temp.mid(1,1),'court_no',0)),
 (jsonb_build_object('match_id',pg_temp.mid(1,1),'court_no',1.5)),
 (jsonb_build_object('match_id',pg_temp.mid(1,1),'court_no',1e10)),
 (jsonb_build_object('match_id',pg_temp.mid(1,1),'court_no',1,'extra',true)),
 (jsonb_build_object('match_id',pg_temp.mid(1,1))),
 ('{"match_id":"bad","court_no":1}'::jsonb),('1'::jsonb))bad(x)
 cross join (values('calls'),('moves'))sides(side)
 cross join lateral pg_temp.apply_reject('invalid_payload','10 invalid entry in '||side||': '||x::text,
 calls=>case when side='calls' then jsonb_build_array(x) else '[]'::jsonb end,
 moves=>case when side='moves' then jsonb_build_array(x) else '[]'::jsonb end)r;

-- 11: revision gates; no-op must still reject stale/marked transactions.
select * from pg_temp.apply_reject('stale_revision','11 stale',calls=>pg_temp.payload(1,1,1),delta=>-1);
select * from pg_temp.apply_reject('invalid_transaction_state','11 marked',calls=>pg_temp.payload(1,1,1),marked=>true);
set local session_replication_role=replica;
update public.tournaments set schedule_revision=9223372036854775807 where id=pg_temp.tid(1);
set local session_replication_role=origin;
select * from pg_temp.apply_reject('invalid_payload','11 bigint maximum',calls=>pg_temp.payload(1,1,1));
-- 12: a noop must perform no INSERT/UPDATE, even when later rules disallow court.
select pg_temp.reset();
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1))->>'code','applied','v5 12 arrange noop');
-- Arrange allocation only; published configuration is otherwise immutable.
set local session_replication_role=replica;
delete from public.division_courts where tournament_id=pg_temp.tid(1) and court_no=1;
set local session_replication_role=origin;
insert into saved values('v5-noop',pg_temp.state());
create function pg_temp.forbid_write() returns trigger language plpgsql as $$ begin raise exception 'v5 noop wrote'; end; $$;
create trigger zz_test_noop before insert or update on public.match_calls for each statement execute function pg_temp.forbid_write();
create trigger zz_test_noop before update on public.matches for each statement execute function pg_temp.forbid_write();
select is(pg_temp.apply(moves=>pg_temp.payload(1,1,1)),jsonb_build_object('version',1,'ok',true,'code','applied','revision',11),'v5 12 noop applied without revision bump or writes');
select is(pg_temp.state(),(select state from saved where label='v5-noop'),'v5 12 complete state unchanged');
drop trigger zz_test_noop on public.match_calls;
drop trigger zz_test_noop on public.matches;
-- Arrange allocation only; published configuration is otherwise immutable.
set local session_replication_role=replica;
insert into public.division_courts(tournament_id,division_id,court_id,court_no) values(pg_temp.tid(1),pg_temp.did(1),pg_temp.id(611),1);
set local session_replication_role=origin;

-- 14: the 23505 case is deliberately LAST. throws_ok rolls back its own
-- failing SET CONSTRAINTS, leaving the outer constraint mode deferred until
-- the runner rolls back everything. Nothing else asserts on this dirty state.
select pg_temp.reset();
-- Separate planned times to reach the independently deferred live constraint.
update public.matches set scheduled_at=scheduled_at+interval '1 hour' where id=pg_temp.mid(1,2);
select is(pg_temp.rpc('call',payload=>pg_temp.payload(1,1,1)||pg_temp.payload(1,2,2))->>'code','applied','14 arrange occupied legacy adjustment');
create temp table occupied_adjust_guard as
select position('''court_busy''' in prosrc) > 0 as enabled from pg_proc
where oid = 'public.adjust_match_v1(uuid,uuid,uuid,bigint,integer,timestamptz,boolean)'::regprocedure;
select is(pg_temp.adjust(1,2)->'ok','true'::jsonb,'14 legacy adjust defers occupied call conflict')
from occupied_adjust_guard where not enabled;
select throws_ok('set constraints all immediate','23505',null,'14 legacy adjust to another called court violates deferred unique')
from occupied_adjust_guard where not enabled;
insert into saved select 'occupied-adjust',pg_temp.state() from occupied_adjust_guard where enabled;
select is(pg_temp.adjust(1,2)->>'code','court_busy','14 adjust rejects an occupied called court before writing')
from occupied_adjust_guard where enabled;
select is(pg_temp.state(),state,'14 occupied adjust leaves matches, calls, revision and outbox unchanged')
from saved where label='occupied-adjust';
select lives_ok('set constraints all immediate','14 occupied adjust leaves no deferred unique violation')
from occupied_adjust_guard where enabled;
select * from finish();
rollback;
