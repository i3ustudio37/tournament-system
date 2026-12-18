begin;
-- S4 court disable, docs/control-board-s4-plan.md v6.1 §5 item 1 (and item 2).
-- Always run transactionally. The pgTAP prelude is ALWAYS the first input:
--   P="$TMPDIR/pgtap-prelude.sql"; printf 'create extension if not exists pgtap with schema extensions;\n' > "$P"
-- Local DB already has M32 and M33:
--   scripts/pgtap-rollback-run.sh "$P" supabase/tests/court_disable_test.sql
-- Local DB has M32 but not M33:
--   scripts/pgtap-rollback-run.sh "$P" supabase/migrations/20261111090000_court_disables.sql supabase/tests/court_disable_test.sql
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('f3300000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.tid(t integer) returns uuid language sql immutable as $$ select pg_temp.id(100+t); $$;
create function pg_temp.did(t integer) returns uuid language sql immutable as $$ select pg_temp.id(200+t); $$;
create function pg_temp.cid(t integer,c integer) returns uuid language sql immutable as $$ select pg_temp.id(600+t*10+c); $$;
create function pg_temp.mid(t integer,k integer) returns uuid language sql immutable as $$ select pg_temp.id(1000+t*100+k); $$;
create function pg_temp.team(t integer,k integer,s integer) returns uuid language sql immutable as $$ select pg_temp.id(10000+t*1000+k*10+s); $$;
create function pg_temp.request(u integer default 1) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',coalesce(pg_temp.id(u)::text,''),true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.id(u),'role','authenticated')::text,true);
  perform set_config('private.schedule_revision_markers','',true);
end;
$$;
create function pg_temp.rev(t integer) returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id=pg_temp.tid(t);
$$;
create function pg_temp.state() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'disables',(select coalesce(jsonb_agg(to_jsonb(d) order by d.tournament_id,d.court_no),'[]') from public.court_disables d
      where d.tournament_id in (select pg_temp.tid(n) from generate_series(1,3)n)),
    'calls',(select coalesce(jsonb_agg(to_jsonb(c) order by c.match_id),'[]') from public.match_calls c
      where c.tournament_id in (select pg_temp.tid(n) from generate_series(1,3)n)),
    'matches',(select jsonb_agg(to_jsonb(m) order by m.id) from public.matches m
      where m.tournament_id in (select pg_temp.tid(n) from generate_series(1,3)n)),
    'revisions',(select jsonb_agg(jsonb_build_array(id,schedule_revision) order by id) from public.tournaments
      where id in (select pg_temp.tid(n) from generate_series(1,3)n)),
    'outbox',(select coalesce(jsonb_agg(to_jsonb(o) order by o.id),'[]') from public.push_outbox o));
$$;
-- Run as the real caller (role authenticated + JWT). SQL errors become
-- {sqlstate,message,detail,hint}; the failed statement is rolled back.
create function pg_temp.as_user(u integer, statement text, marked integer default null)
returns jsonb language plpgsql as $$
declare r jsonb; st text; msg text; det text; hin text;
begin
  perform pg_temp.request(u);
  if marked is not null then perform set_config('private.schedule_revision_markers',pg_temp.tid(marked)::text,true); end if;
  execute 'set local role authenticated';
  execute statement into r;
  execute 'reset role';
  return r;
exception when others then
  get stacked diagnostics st=returned_sqlstate, msg=message_text, det=pg_exception_detail, hin=pg_exception_hint;
  execute 'reset role';
  return jsonb_build_object('sqlstate',st,'message',msg,'detail',det,'hint',hin);
end;
$$;
create function pg_temp.disable(t integer,c integer,d boolean default true,u integer default 1,
  delta bigint default 0,marked boolean default false) returns jsonb language plpgsql as $$
begin
  return pg_temp.as_user(u,format('select public.set_court_disabled_v1(%L::uuid,%L::bigint,%L::integer,%L::boolean)',
    pg_temp.tid(t),pg_temp.rev(t)+delta,c,d),case when marked then t end);
end;
$$;
create function pg_temp.ok_response(revision bigint) returns jsonb language sql immutable as $$
  select jsonb_build_object('version',1,'ok',true,'code','ok','revision',revision);
$$;
-- Capture the revision BEFORE the write; argument order is not relied upon.
create function pg_temp.applies(label text,t integer,c integer,d boolean default true) returns setof text language plpgsql as $$
declare before_revision bigint:=pg_temp.rev(t); r jsonb;
begin
  r:=pg_temp.disable(t,c,d);
  return next is(r,pg_temp.ok_response(before_revision+1),label||': ok, revision exactly +1');
end;
$$;
create function pg_temp.reject(code text,label text,t integer default 1,c integer default 2,d boolean default true,
  u integer default 1,delta bigint default 0,marked boolean default false) returns setof text language plpgsql as $$
declare before_state jsonb:=pg_temp.state(); r jsonb;
begin
  r:=pg_temp.disable(t,c,d,u,delta,marked);
  return next is(r,jsonb_build_object('version',1,'ok',false,'code',code),label||': exact response');
  return next is(pg_temp.state(),before_state,label||': disables, calls, matches, revisions and push unchanged');
end;
$$;
create function pg_temp.raw_reject(statement text,label text) returns setof text language plpgsql as $$
declare before_state jsonb:=pg_temp.state(); r jsonb;
begin
  r:=pg_temp.as_user(1,statement);
  return next is(r,jsonb_build_object('version',1,'ok',false,'code','invalid_payload'),label||': invalid_payload');
  return next is(pg_temp.state(),before_state,label||': nothing written');
end;
$$;
create function pg_temp.payload(t integer,k integer,c integer) returns jsonb language sql immutable as $$
  select jsonb_build_array(jsonb_build_object('match_id',pg_temp.mid(t,k),'court_no',c));
$$;
create function pg_temp.call(t integer,calls jsonb,u integer default 1) returns jsonb language plpgsql as $$
begin
  return pg_temp.as_user(u,format('select public.call_matches_v1(%L::uuid,%s::bigint,%L::jsonb)',pg_temp.tid(t),pg_temp.rev(t),calls));
end;
$$;
create function pg_temp.move(k integer,c integer) returns jsonb language plpgsql as $$
begin
  return pg_temp.as_user(1,format('select public.move_match_call_v1(%L::uuid,%s::bigint,%L::uuid,%s::integer)',pg_temp.tid(1),pg_temp.rev(1),pg_temp.mid(1,k),c));
end;
$$;
create function pg_temp.apply(calls jsonb,moves jsonb) returns jsonb language plpgsql as $$
begin
  return pg_temp.as_user(1,format('select public.apply_match_calls_v1(%L::uuid,%s::bigint,%L::jsonb,%L::jsonb)',pg_temp.tid(1),pg_temp.rev(1),calls,moves));
end;
$$;
create function pg_temp.expected(k integer) returns jsonb language sql stable as $$
  select jsonb_build_object('id',m.id,'tournament_id',m.tournament_id,'division_id',m.division_id,'stage_id',m.stage_id,
    'match_key',m.match_key,'team_a_id',m.team_a_id,'team_b_id',m.team_b_id,'score_a',m.score_a,'score_b',m.score_b,
    'end_scores',m.end_scores,'status',m.status,'actual_started_at',m.actual_started_at) from public.matches m where id=pg_temp.mid(1,k);
$$;
create function pg_temp.start(k integer) returns jsonb language plpgsql as $$
begin
  return pg_temp.as_user(1,format('select public.set_match_start_v2(%L::uuid,%L::jsonb)',pg_temp.tid(1),
    jsonb_build_object('version',1,'action','start','expected',pg_temp.expected(k))));
end;
$$;
create function pg_temp.correct(k integer,a integer,b integer,status text) returns jsonb language plpgsql as $$
begin
  return pg_temp.as_user(1,format('select public.correct_match_score_v2(%L::uuid,%L::jsonb)',pg_temp.tid(1),
    jsonb_build_object('version',1,'target',jsonb_build_object('expected',pg_temp.expected(k),
      'next',jsonb_build_object('score_a',a,'score_b',b,'end_scores',null,'status',status)))));
end;
$$;
create function pg_temp.adjust(k integer,c integer) returns jsonb language plpgsql as $$
declare stamp timestamptz;
begin
  select scheduled_at into stamp from public.matches where id=pg_temp.mid(1,k);
  return pg_temp.as_user(1,format('select public.adjust_match_v1(%L::uuid,%L::uuid,%L::uuid,%s::bigint,%s::integer,%L::timestamptz,true)',
    pg_temp.tid(1),pg_temp.did(1),pg_temp.mid(1,k),pg_temp.rev(1),c,stamp));
end;
$$;
-- Expect exactly ZC001/court_disabled with no DETAIL or HINT, and no write.
create function pg_temp.blocked(r jsonb,before_state jsonb,label text) returns setof text language plpgsql as $$
begin
  return next is(r,jsonb_build_object('sqlstate','ZC001','message','court_disabled','detail','','hint',''),label||': ZC001 court_disabled, no detail/hint');
  return next is(pg_temp.state(),before_state,label||': nothing written');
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
  select count(*) into n from public.court_disables where tournament_id=pg_temp.tid(1);
  execute 'reset role'; return n;
end;
$$;
create function pg_temp.callable(t integer,c integer) returns boolean language sql stable as $$
  select private.court_is_callable_v1(pg_temp.tid(t),c);
$$;

-- Fixture: T1 (owner 1) and T2 (owner 2) published, six courts, six pending
-- matches k on court k; T3 (owner 1) unpublished with three courts only.
insert into auth.users(id,email) values (pg_temp.id(1),'s4-owner-a@example.test'),(pg_temp.id(2),'s4-owner-b@example.test');
insert into public.tournaments(id,owner_id,name,public_slug)
select pg_temp.tid(t),pg_temp.id(case when t=2 then 2 else 1 end),'Disable '||t,'s4-disable-'||t from generate_series(1,3)t;
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.did(t),pg_temp.tid(t),'Open',1 from generate_series(1,2)t;
insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute,breaks)
select pg_temp.id(400+t),pg_temp.tid(t),(now() at time zone 'Asia/Taipei')::date+30,1,480,1320,'[]' from generate_series(1,2)t;
insert into public.division_days(tournament_id,division_id,event_day_id)
select pg_temp.tid(t),pg_temp.did(t),pg_temp.id(400+t) from generate_series(1,2)t;
insert into public.courts(id,tournament_id,court_no,name)
select pg_temp.cid(t,c),pg_temp.tid(t),c,c||' 號場' from generate_series(1,2)t cross join generate_series(1,6)c;
insert into public.courts(id,tournament_id,court_no,name)
select pg_temp.cid(3,c),pg_temp.tid(3),c,c||' 號場' from generate_series(1,3)c;
insert into public.division_courts(tournament_id,division_id,court_id,court_no)
select pg_temp.tid(t),pg_temp.did(t),pg_temp.cid(t,c),c from generate_series(1,2)t cross join generate_series(1,6)c;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.id(300+t),pg_temp.tid(t),pg_temp.did(t),1,'Round robin','round_robin',
 '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'
from generate_series(1,2)t;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.team(t,k,s),pg_temp.tid(t),pg_temp.did(t),'Team '||k||'-'||s,k*10+s
from generate_series(1,2)t cross join generate_series(1,6)k cross join generate_series(1,2)s;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.tid(t),pg_temp.did(t),pg_temp.id(300+t),pg_temp.team(t,k,s),1,k*10+s
from generate_series(1,2)t cross join generate_series(1,6)k cross join generate_series(1,2)s;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,court_no,scheduled_at,exact_time,status)
select pg_temp.mid(t,k),pg_temp.tid(t),pg_temp.did(t),pg_temp.id(300+t),'rr:g1:r1:m'||k,1,1,pg_temp.team(t,k,1),pg_temp.team(t,k,2),k,
 (((now() at time zone 'Asia/Taipei')::date+30)::timestamp+interval '10 hours') at time zone 'Asia/Taipei',true,'pending'
from generate_series(1,2)t cross join generate_series(1,6)k;
set local session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id in (pg_temp.tid(1),pg_temp.tid(2));
set local session_replication_role=origin;

-- Reset only fixture state of T1/T2, bypassing triggers only for arrangement.
create function pg_temp.reset() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform pg_temp.request(null);
  execute 'set local session_replication_role=replica';
  delete from public.match_calls where tournament_id in (pg_temp.tid(1),pg_temp.tid(2));
  delete from public.court_disables where tournament_id in (pg_temp.tid(1),pg_temp.tid(2));
  update public.matches m set status='pending',score_a=null,score_b=null,end_scores=null,actual_started_at=null,
    court_no=k,team_a_id=pg_temp.team(t,k,1),team_b_id=pg_temp.team(t,k,2)
    from generate_series(1,2)t cross join generate_series(1,6)k where m.id=pg_temp.mid(t,k);
  update public.tournaments set published_at=now(),is_public=true,schedule_revision=10 where id in (pg_temp.tid(1),pg_temp.tid(2));
  execute 'set local session_replication_role=origin';
  perform pg_temp.request();
end;
$$;
create temporary table saved(label text primary key,state jsonb);

-- Structure and ACL (§3.1, §3.3, §3.4, §5 item 1 permission bullets).
select ok(not has_table_privilege(r,'public.court_disables',p),'ACL '||r||' lacks '||p)
from (values('anon'),('authenticated'),('service_role'))roles(r)
cross join (values('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER'))privs(p);
select ok(not has_table_privilege(r,'public.court_disables','SELECT'),'ACL '||r||' lacks SELECT') from (values('anon'),('service_role'))roles(r);
select ok(has_table_privilege('authenticated','public.court_disables','SELECT'),'ACL authenticated SELECT grant');
select ok((select pg_get_userbyid(relowner)='postgres' and relrowsecurity and not relforcerowsecurity
  from pg_class where oid='public.court_disables'::regclass),'table owned by postgres, RLS on, no FORCE RLS');
select ok(not exists(select 1 from pg_publication_tables where schemaname='public' and tablename='court_disables'),'never in realtime publication');
select is((select array_agg(conname::text order by conname) from pg_constraint where conrelid='public.court_disables'::regclass),
  array['court_disables_court_fk','court_disables_court_no_check','court_disables_pkey'],'PK, court FK and court_no check');
select ok((select pg_get_constraintdef(oid) from pg_constraint where conname='court_disables_court_fk' and conrelid='public.court_disables'::regclass)
  ~ '^FOREIGN KEY \(tournament_id, court_no\) REFERENCES (public\.)?courts\(tournament_id, court_no\) ON UPDATE CASCADE ON DELETE CASCADE$','FK follows renumbering and deletion');
select ok(not has_function_privilege(r,f,'EXECUTE'),'ACL '||r||' cannot execute '||f)
from (values('anon'),('authenticated'),('service_role'))roles(r) cross join (values
 ('private.court_is_callable_v1(uuid,integer)'),('private.guard_match_court_enabled_v1()'),('private.guard_match_call_court_enabled_v1()'))fns(f);
select ok(not has_function_privilege(r,'public.set_court_disabled_v1(uuid,bigint,integer,boolean)','EXECUTE'),'ACL '||r||' cannot disable courts')
from (values('anon'),('service_role'))roles(r);
select ok(has_function_privilege('authenticated','public.set_court_disabled_v1(uuid,bigint,integer,boolean)','EXECUTE'),'ACL authenticated can call RPC');
select ok(pg_get_userbyid(p.proowner)='postgres' and p.prosecdef and p.proconfig=array['search_path=""']::text[]
 and not exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner)))a where a.grantee=0 and a.privilege_type='EXECUTE'),
 'postgres definer with empty path, PUBLIC denied: '||p.proname)
from pg_proc p where p.oid in (to_regprocedure('public.set_court_disabled_v1(uuid,bigint,integer,boolean)'),
 to_regprocedure('private.court_is_callable_v1(uuid,integer)'),to_regprocedure('private.guard_match_court_enabled_v1()'),
 to_regprocedure('private.guard_match_call_court_enabled_v1()'));
select is((select provolatile from pg_proc where oid='private.court_is_callable_v1(uuid,integer)'::regprocedure),'s'::"char",'callable stays STABLE');
select is((select jsonb_agg(jsonb_build_array(tgrelid::regclass::text,tgname,tgfoid::regprocedure::text,tgtype) order by tgname)
  from pg_trigger where tgname in ('matches_zz_court_disabled_guard','match_calls_zz_court_disabled_guard')),
  jsonb_build_array(jsonb_build_array('match_calls','match_calls_zz_court_disabled_guard','private.guard_match_call_court_enabled_v1()',23),
    jsonb_build_array('matches','matches_zz_court_disabled_guard','private.guard_match_court_enabled_v1()',23)),
  'two BEFORE INSERT/UPDATE row triggers on the right tables');
select ok('matches_schedule_revision' collate "C" < 'matches_zz_court_disabled_guard' collate "C"
  and exists(select 1 from pg_trigger where tgrelid='public.matches'::regclass and tgname='matches_schedule_revision'),
  'matches guard fires after the locking revision trigger');
select is((select array_agg(a.attname::text order by a.attname) from pg_trigger t cross join lateral unnest(t.tgattr::int2[]) k(attnum)
  join pg_attribute a on a.attrelid=t.tgrelid and a.attnum=k.attnum where t.tgname='matches_zz_court_disabled_guard'),
  array['court_no','status'],'matches guard limited to status and court_no updates');

-- Direct DML is denied even to the owner (RPC only).
select pg_temp.reset();
select is(pg_temp.as_role('anon',format('select count(*) from public.court_disables where tournament_id=%L',pg_temp.tid(1))),'42501','anon SELECT denied');
select is(pg_temp.as_role('anon',format('insert into public.court_disables(tournament_id,court_no,disabled_by) values(%L,1,%L)',pg_temp.tid(1),pg_temp.id(1))),'42501','anon INSERT denied');
select is(pg_temp.as_role('anon','delete from public.court_disables'),'42501','anon DELETE denied');
select is(pg_temp.as_role('authenticated',format('insert into public.court_disables(tournament_id,court_no,disabled_by) values(%L,1,%L)',pg_temp.tid(1),pg_temp.id(1))),'42501','authenticated INSERT denied');
select is(pg_temp.as_role('authenticated','update public.court_disables set court_no=1'),'42501','authenticated UPDATE denied');
select is(pg_temp.as_role('authenticated','delete from public.court_disables'),'42501','authenticated DELETE denied');
select is(pg_temp.as_role('authenticated','truncate public.court_disables'),'42501','authenticated TRUNCATE denied');
select is(pg_temp.as_role('anon',format('select public.set_court_disabled_v1(%L,10,1,true)',pg_temp.tid(1))),'42501','anon cannot call RPC');
select is(pg_temp.as_role('authenticated',format('select private.court_is_callable_v1(%L,1)',pg_temp.tid(1))),'42501','authenticated cannot call callable directly');

-- Disable succeeds: revision exactly +1, trusted metadata, public board and push unchanged (§5 item 2).
select pg_temp.reset();
insert into saved values ('board',public.get_public_board_v1('s4-disable-1'));
insert into saved values ('before-disable',pg_temp.state());
select is(pg_temp.disable(1,2),pg_temp.ok_response(11),'disable succeeds with revision +1');
select ok((select disabled_by=pg_temp.id(1) and disabled_at=now() from public.court_disables
  where tournament_id=pg_temp.tid(1) and court_no=2),'trusted disable metadata');
select is(pg_temp.rev(1),11::bigint,'revision exactly +1');
select is(public.get_public_board_v1('s4-disable-1'),(select state from saved where label='board'),'public board identical after disable');
select is(pg_temp.state()->'outbox',(select state->'outbox' from saved where label='before-disable'),'disable never pushes');
select is(pg_temp.state()->'matches',(select state->'matches' from saved where label='before-disable'),'disable never touches matches');
select ok(not pg_temp.callable(1,2),'callable false for disabled court');
select ok(pg_temp.callable(1,3),'callable true for other court');
select ok(pg_temp.callable(2,2),'callable true for same number in another tournament');
-- No JWT: the definer still sees the row (owner postgres, no FORCE RLS).
select set_config('request.jwt.claim.sub','',true), set_config('request.jwt.claims','',true);
select is(private.court_is_callable_v1(pg_temp.tid(1),2),false,'callable false without JWT claims');
select pg_temp.request();
select is(pg_temp.visible(1),1::bigint,'owner can read disable row');
select is(pg_temp.visible(2),0::bigint,'non-owner reads 0 rows');
select is(pg_temp.visible(null),0::bigint,'authenticated without uid reads 0 rows');

-- Every call RPC refuses the disabled court with court_unavailable and writes nothing.
insert into saved values ('unavailable-1',pg_temp.state());
select is(pg_temp.call(1,pg_temp.payload(1,1,2)),jsonb_build_object('version',1,'ok',false,'code','conflicts','conflicts',
  jsonb_build_array(jsonb_build_object('match_id',pg_temp.mid(1,1),'court_no',2,'reasons',jsonb_build_array('court_unavailable')))),
  'call_matches_v1 to disabled court: court_unavailable');
select is(pg_temp.state(),(select state from saved where label='unavailable-1'),'call_matches_v1 refusal writes nothing');
select is(pg_temp.call(1,pg_temp.payload(1,2,2))->'conflicts'->0->'reasons',jsonb_build_array('court_unavailable'),
  'D49 match scheduled on disabled court cannot be called there');
select is(pg_temp.call(1,pg_temp.payload(1,1,1))->>'code','applied','arrange: call match 1 on court 1');
insert into saved values ('unavailable-2',pg_temp.state());
select is(pg_temp.move(1,2),jsonb_build_object('version',1,'ok',false,'code','court_unavailable'),'move_match_call_v1 to disabled court: court_unavailable');
select is(pg_temp.state(),(select state from saved where label='unavailable-2'),'move refusal writes nothing');
select is(pg_temp.apply(pg_temp.payload(1,3,2),'[]'),jsonb_build_object('version',1,'ok',false,'code','conflicts','conflicts',
  jsonb_build_array(jsonb_build_object('match_id',pg_temp.mid(1,3),'court_no',2,'kind','call','reasons',jsonb_build_array('court_unavailable')))),
  'apply_match_calls_v1 call to disabled court: court_unavailable');
select is(pg_temp.state(),(select state from saved where label='unavailable-2'),'apply call refusal writes nothing');
select is(pg_temp.apply('[]',pg_temp.payload(1,1,2)),jsonb_build_object('version',1,'ok',false,'code','conflicts','conflicts',
  jsonb_build_array(jsonb_build_object('match_id',pg_temp.mid(1,1),'court_no',2,'kind','move','reasons',jsonb_build_array('court_unavailable')))),
  'apply_match_calls_v1 move to disabled court: court_unavailable');
select is(pg_temp.state(),(select state from saved where label='unavailable-2'),'apply move refusal writes nothing');

-- Gates in order; no_change never bumps the revision.
select * from pg_temp.reject('no_change','repeat disable');
select * from pg_temp.reject('stale_revision','stale revision',c=>3,delta=>-1);
select * from pg_temp.reject('stale_revision','stale revision checked before court existence',c=>7,delta=>-1);
select * from pg_temp.reject('not_found','other owner',c=>3,u=>2);
select * from pg_temp.reject('not_found','missing uid',c=>3,u=>null);
select * from pg_temp.reject('not_found','other owner on missing court',c=>99,u=>2);
select * from pg_temp.reject('not_found','owner of T1 against T2',t=>2,c=>3);
select * from pg_temp.reject('court_not_found','missing court',c=>7);
select * from pg_temp.reject('invalid_transaction_state','marked transaction',c=>3,marked=>true);
select * from pg_temp.reject('invalid_payload','null disabled',c=>3,d=>null);
select * from pg_temp.reject('invalid_payload','zero court',c=>0);
select * from pg_temp.reject('invalid_payload','negative court',c=>-1);
select * from pg_temp.reject('invalid_payload','null court',c=>null);
select * from pg_temp.raw_reject(format('select public.set_court_disabled_v1(%L,null,3,true)',pg_temp.tid(1)),'null revision');
select * from pg_temp.raw_reject(format('select public.set_court_disabled_v1(%L,9223372036854775807,3,true)',pg_temp.tid(1)),'bigint maximum revision');

-- Enable: revision +1, row removed; repeat enable is no_change.
select * from pg_temp.applies('enable',1,2,false);
select is((select count(*) from public.court_disables where tournament_id=pg_temp.tid(1)),0::bigint,'enable deletes the row');
select ok(pg_temp.callable(1,2),'callable true after enable');
select * from pg_temp.reject('no_change','repeat enable',d=>false);

-- After enabling, all three call RPCs work on that court again.
select pg_temp.reset();
select is(pg_temp.disable(1,2),pg_temp.ok_response(11),'arrange: disable 2');
select is(pg_temp.disable(1,2,false),pg_temp.ok_response(12),'arrange: enable 2');
select is(pg_temp.call(1,pg_temp.payload(1,1,2))->>'code','applied','enabled: call_matches_v1 to court 2');
select is(pg_temp.move(1,3)->>'code','applied','enabled: move away');
select is(pg_temp.move(1,2)->>'code','applied','enabled: move_match_call_v1 into court 2');
select is(pg_temp.apply(pg_temp.payload(1,2,2),pg_temp.payload(1,1,4))->>'code','applied','enabled: apply_match_calls_v1 call into court 2');
select is((select court_no from public.match_calls where match_id=pg_temp.mid(1,2)),2,'enabled: call recorded on court 2');

-- court_occupied: called or playing occupant, exact match_id, nothing written.
select pg_temp.reset();
select is(pg_temp.call(1,pg_temp.payload(1,1,1))->>'code','applied','arrange: call on court 1');
insert into saved values ('occupied-call',pg_temp.state());
select is(pg_temp.disable(1,1),jsonb_build_object('version',1,'ok',false,'code','court_occupied','match_id',pg_temp.mid(1,1)),'called court: court_occupied with match_id');
select is(pg_temp.state(),(select state from saved where label='occupied-call'),'court_occupied (call) writes nothing, revision unchanged');
select pg_temp.reset();
update public.matches set status='playing',score_a=0,score_b=0 where id=pg_temp.mid(1,3);
insert into saved values ('occupied-playing',pg_temp.state());
select is(pg_temp.disable(1,3),jsonb_build_object('version',1,'ok',false,'code','court_occupied','match_id',pg_temp.mid(1,3)),'playing court: court_occupied with match_id');
select is(pg_temp.state(),(select state from saved where label='occupied-playing'),'court_occupied (playing) writes nothing, revision unchanged');
-- Playing beats called even with a larger id; same kind orders by match_id.
select pg_temp.reset();
update public.matches set court_no=4,status='playing',score_a=0,score_b=0 where id=pg_temp.mid(1,5);
insert into public.match_calls(match_id,tournament_id,division_id,court_no,batch_id,called_by)
 values(pg_temp.mid(1,4),pg_temp.tid(1),pg_temp.did(1),4,gen_random_uuid(),pg_temp.id(1));
select is(pg_temp.disable(1,4)->>'match_id',pg_temp.mid(1,5)::text,'playing occupant preferred over called');
select pg_temp.reset();
update public.matches set court_no=6,status='playing',score_a=0,score_b=0 where id in (pg_temp.mid(1,6),pg_temp.mid(1,5));
select is(pg_temp.disable(1,6)->>'match_id',pg_temp.mid(1,5)::text,'smallest match_id among playing occupants');
-- A finished match does not occupy its court.
select pg_temp.reset();
update public.matches set status='done',score_a=13,score_b=5 where id=pg_temp.mid(1,1);
select * from pg_temp.applies('done match does not occupy',1,1);

-- Tenant isolation: T2 court 2 stays callable while T1 court 2 is disabled.
select pg_temp.reset();
select is(pg_temp.disable(1,2),pg_temp.ok_response(11),'arrange: disable T1 court 2');
select is(pg_temp.call(2,pg_temp.payload(2,1,2),2)->>'code','applied','T2 same court number still callable');
select is((select count(*) from public.court_disables where tournament_id=pg_temp.tid(2)),0::bigint,'T2 has no disable rows');
select is(pg_temp.rev(1),11::bigint,'T2 write leaves T1 revision');

-- Renumbering by delete_court (unpublished T3): the disable follows its court.
select * from pg_temp.applies('arrange: disable T3 court 3',3,3);
select is(pg_temp.as_user(1,format('select public.delete_court(%L,%L,%s)',pg_temp.tid(3),pg_temp.cid(3,1),pg_temp.rev(3)))->'ok','true'::jsonb,'delete smaller court renumbers');
select is((select jsonb_agg(jsonb_build_array(d.court_no,c.id) order by d.court_no) from public.court_disables d
  join public.courts c on c.tournament_id=d.tournament_id and c.court_no=d.court_no where d.tournament_id=pg_temp.tid(3)),
  jsonb_build_array(jsonb_build_array(2,pg_temp.cid(3,3))),'disable moved with the same court (now number 2)');
select ok(not pg_temp.callable(3,2) and pg_temp.callable(3,1),'callable follows renumbered court');
select is(pg_temp.as_user(1,format('select public.delete_court(%L,%L,%s)',pg_temp.tid(3),pg_temp.cid(3,3),pg_temp.rev(3)))->'ok','true'::jsonb,'delete the disabled court');
select is((select count(*) from public.court_disables where tournament_id=pg_temp.tid(3)),0::bigint,'disable deleted with its court');

-- §3.4 database guarantee through the real RPCs.
-- m1 done on 1, m2 pending on 2, m3 playing on 3, m4 called on 4, m5/m6 pending.
select pg_temp.reset();
update public.matches set status='done',score_a=13,score_b=5 where id=pg_temp.mid(1,1);
update public.matches set status='playing',score_a=0,score_b=0 where id=pg_temp.mid(1,3);
select is(pg_temp.call(1,pg_temp.payload(1,4,4))->>'code','applied','arrange: call m4 on court 4');
select is(pg_temp.disable(1,1)->>'code','ok','arrange: disable 1 (finished match)');
select is(pg_temp.disable(1,2)->>'code','ok','arrange: disable 2 (scheduled, uncalled)');
select is(pg_temp.disable(1,5)->>'code','ok','arrange: disable 5');
select is(pg_temp.disable(1,6)->>'code','ok','arrange: disable 6');
insert into saved values ('guard',pg_temp.state());
select * from pg_temp.blocked(pg_temp.start(2),(select state from saved where label='guard'),'set_match_start_v2 on disabled scheduled court');
select * from pg_temp.blocked(pg_temp.adjust(3,5),(select state from saved where label='guard'),'adjust_match_v1 playing match onto disabled court');
select * from pg_temp.blocked(pg_temp.adjust(4,6),(select state from saved where label='guard'),'adjust_match_v1 called match onto disabled court');
select is((select court_no from public.match_calls where match_id=pg_temp.mid(1,4)),4,'called match keeps its call on court 4');
select * from pg_temp.blocked(pg_temp.correct(1,13,5,'playing'),(select state from saved where label='guard'),'correct_match_score_v2 reopen on disabled court');
select is(pg_temp.adjust(5,6)->'ok','true'::jsonb,'D49: uncalled pending match may be placed on a disabled court');
select is((select court_no from public.matches where id=pg_temp.mid(1,5)),6,'D49: placement stored');
select is(pg_temp.correct(1,13,7,'done')->>'code','applied','finished match on disabled court: done -> done correction allowed');
select is((select array[score_a,score_b] from public.matches where id=pg_temp.mid(1,1)),array[13,7],'done -> done correction stored');
-- Direct writes hit the same triggers.
select throws_ok(format('update public.matches set status=%L,score_a=0,score_b=0 where id=%L','playing',pg_temp.mid(1,6)),'ZC001','court_disabled','direct start on disabled court refused');
select throws_ok(format('insert into public.match_calls(match_id,tournament_id,division_id,court_no,batch_id,called_by) values(%L,%L,%L,6,gen_random_uuid(),%L)',
  pg_temp.mid(1,6),pg_temp.tid(1),pg_temp.did(1),pg_temp.id(1)),'ZC001','court_disabled','direct call insert on disabled court refused');
select throws_ok(format('update public.match_calls set court_no=5 where match_id=%L',pg_temp.mid(1,4)),'ZC001','court_disabled','direct call move onto disabled court refused');
-- A playing match whose court is disabled underneath (fixture only) may still change its score.
insert into public.court_disables(tournament_id,court_no,disabled_by) values(pg_temp.tid(1),3,pg_temp.id(1));
select lives_ok(format('update public.matches set score_a=1 where id=%L',pg_temp.mid(1,3)),'score-only change on a playing match does not trigger');
select lives_ok(format('update public.matches set status=%L where id=%L','playing',pg_temp.mid(1,3)),'playing -> playing on same court does not trigger');
delete from public.court_disables where tournament_id=pg_temp.tid(1) and court_no=3;
-- After enabling, the blocked operations succeed.
select is(pg_temp.disable(1,1,false)->>'code','ok','enable 1');
select is(pg_temp.disable(1,2,false)->>'code','ok','enable 2');
select is(pg_temp.disable(1,5,false)->>'code','ok','enable 5');
select is(pg_temp.disable(1,6,false)->>'code','ok','enable 6');
-- Keep the original overlap in the disabled-court assertions above. Move
-- the two pending fixtures on court 6 away before testing enabled movement.
update public.matches set scheduled_at=scheduled_at+interval '1 hour'
where id in (pg_temp.mid(1,5),pg_temp.mid(1,6));
select is(pg_temp.start(2)->>'code','applied','enabled: set_match_start_v2 succeeds');
select is(pg_temp.adjust(3,5)->'ok','true'::jsonb,'enabled: playing match moves');
select is(pg_temp.adjust(4,6)->'ok','true'::jsonb,'enabled: called match moves');
select is((select court_no from public.match_calls where match_id=pg_temp.mid(1,4)),6,'enabled: call follows the move');
select is(pg_temp.correct(1,13,7,'playing')->>'code','applied','enabled: reopen succeeds');
select is((select status::text from public.matches where id=pg_temp.mid(1,1)),'playing','enabled: reopened match is playing');

select * from finish();
rollback;
