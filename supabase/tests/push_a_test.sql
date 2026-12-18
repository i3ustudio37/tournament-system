begin;
select plan(246);
-- M13 and the later push migrations (through M23) are applied to the shared
-- DB, so this runs against it directly; everything rolls back (#219):
--   printf 'create extension if not exists pgtap with schema extensions;\n' > /tmp/pgtap-prelude.sql
--   scripts/pgtap-rollback-run.sh /tmp/pgtap-prelude.sql supabase/tests/push_a_test.sql
-- The M13 down -> up round trip is push_a_rollback_test.sql.
-- Vault secrets and net queue writes below all roll back. No real HTTP sends.

create function pg_temp.push_id(n integer) returns uuid language sql immutable as $$
  select ('f1300000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.team_id(t integer, n integer) returns uuid language sql immutable as $$
  select pg_temp.push_id(10000+t*100+n);
$$;
create function pg_temp.sub(t integer, team integer default null) returns jsonb language sql immutable as $$
  select jsonb_build_array(jsonb_build_object('tournament_id',pg_temp.push_id(100+t),
    'team_id',case when team is null then null else pg_temp.team_id(t,team) end));
$$;
create function pg_temp.request(u integer default 1) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',pg_temp.push_id(u)::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.push_id(u),'role','authenticated')::text,true);
  perform set_config('private.schedule_revision_markers','',true);
end;
$$;
create function pg_temp.reg(n integer, subs jsonb default '[]', gateway text default 'tap-gateway',
  secret text default repeat('A',43), token text default null)
returns jsonb language plpgsql as $$
declare result jsonb;
begin
  execute 'set local role anon';
  result := public.register_push_v1(gateway,pg_temp.push_id(n),secret,
    coalesce(token,'ExpoPushToken[tap' || n || ']'),subs);
  execute 'reset role';
  return result;
end;
$$;
create function pg_temp.unreg(n integer, gateway text default 'tap-gateway',secret text default repeat('A',43))
returns jsonb language plpgsql as $$
declare result jsonb;
begin
  execute 'set local role anon';
  result := public.unregister_push_v1(gateway,pg_temp.push_id(n),secret);
  execute 'reset role';
  return result;
end;
$$;
create function pg_temp.start_payload(n integer, action text) returns jsonb language sql stable as $$
  select jsonb_build_object('version',1,'action',action,'expected',jsonb_build_object(
    'id',m.id,'tournament_id',m.tournament_id,'division_id',m.division_id,'stage_id',m.stage_id,
    'match_key',m.match_key,'team_a_id',m.team_a_id,'team_b_id',m.team_b_id,
    'score_a',m.score_a,'score_b',m.score_b,'end_scores',m.end_scores,'status',m.status,
    'actual_started_at',m.actual_started_at)) from public.matches as m where id=pg_temp.push_id(500+n);
$$;
create function pg_temp.start(n integer, action text default 'start', scoring boolean default false)
returns jsonb language plpgsql as $$
declare revision bigint; payload jsonb; result jsonb;
begin
  perform pg_temp.request();
  select schedule_revision into revision from public.tournaments where id=pg_temp.push_id(100+n);
  payload := pg_temp.start_payload(n,action);
  if scoring then
    payload := jsonb_build_object('version',1,'target',jsonb_build_object('expected',
      (payload->'expected')-'actual_started_at','next',jsonb_build_object(
      'score_a',1,'score_b',0,'end_scores',null,'status','playing')));
  end if;
  execute 'set local role authenticated';
  if scoring then result := public.correct_match_score_v1(pg_temp.push_id(100+n),revision,payload);
  else result := public.set_match_start_v1(pg_temp.push_id(100+n),revision,payload); end if;
  execute 'reset role';
  return result;
end;
$$;
create function pg_temp.announce(n integer, content text, u integer default 1)
returns jsonb language plpgsql as $$
declare result jsonb;
begin
  perform pg_temp.request(u);
  execute 'set local role authenticated';
  result := public.post_announcement_v1(pg_temp.push_id(100+n),content);
  execute 'reset role';
  return result;
end;
$$;

-- Test-only names and values; replacing existing names is transaction-local.
delete from vault.secrets where name in ('push_gateway_secret','push_dispatch_secret','push_dispatch_url');
select vault.create_secret('tap-gateway','push_gateway_secret');
insert into auth.users(id,email) values (pg_temp.push_id(1),'push-owner@example.test'),(pg_temp.push_id(2),'push-other@example.test');
insert into public.tournaments(id,owner_id,name,public_slug)
select pg_temp.push_id(100+n),pg_temp.push_id(1),'Push '||n,'push-a-tap-'||n from generate_series(1,35) as n;
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.push_id(200+n),pg_temp.push_id(100+n),'Open',1 from generate_series(1,35) as n;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.team_id(t,n),pg_temp.push_id(100+t),pg_temp.push_id(200+t),'Team '||n,n
from generate_series(1,35) as t cross join generate_series(1,21) as n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.push_id(300+n),pg_temp.push_id(100+n),pg_temp.push_id(200+n),1,'Round robin','round_robin',
  '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'
from generate_series(1,35) as n;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.push_id(100+t),pg_temp.push_id(200+t),pg_temp.push_id(300+t),pg_temp.team_id(t,n),1,n
from generate_series(1,35) as t cross join generate_series(1,2) as n;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id)
select pg_temp.push_id(500+n),pg_temp.push_id(100+n),pg_temp.push_id(200+n),pg_temp.push_id(300+n),
  'rr:g1:r1:m1',1,1,pg_temp.team_id(n,1),case when n=7 then null else pg_temp.team_id(n,2) end
from generate_series(1,35) as n;
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where owner_id=pg_temp.push_id(1);
update public.tournaments set is_public=false where id=pg_temp.push_id(105);
update public.tournaments set published_at=null where id=pg_temp.push_id(106);
set local session_replication_role=origin;

-- ACL: enumerate every M13 function, including private trigger/gate helpers.
create temporary table push_functions(signature text primary key, audience text);
insert into push_functions values
 ('public.register_push_v1(text,uuid,text,text,jsonb)','anon'),
 ('public.unregister_push_v1(text,uuid,text)','anon'),
 ('public.public_announcements_v1(uuid)','both'),
 ('public.post_announcement_v1(uuid,text,uuid)','authenticated'),
 ('public.claim_push_outbox_v1(uuid)','service_role'),
 ('public.push_recipients_v1(uuid,uuid,integer)','service_role'),
 ('public.push_message_v1(uuid)','service_role'),
 ('public.complete_push_outbox_v1(uuid,text)','service_role'),
 ('public.prune_push_device_v1(uuid,text)','service_role'),
 ('public.cleanup_push_v1()','postgres'),
 ('private.push_gateway_valid_v1(text)','postgres'),
 ('private.enqueue_match_push_v1()','postgres'),
 ('private.dispatch_push_outbox_v1()','postgres'),
 ('private.push_http_post_v1(text,jsonb,jsonb)','postgres'),
 ('private.dispatch_due_push_v1()','postgres'),
 ('private.enqueue_match_advanced_push_v1()','postgres');
select is(has_function_privilege('anon',signature,'EXECUTE'),audience in ('anon','both'),'ACL anon: '||signature) from push_functions;
select is(has_function_privilege('authenticated',signature,'EXECUTE'),audience in ('authenticated','both'),'ACL authenticated: '||signature) from push_functions;
select is(has_function_privilege('service_role',signature,'EXECUTE'),audience='service_role','ACL service: '||signature) from push_functions;
select is((select count(*)::int from push_functions where has_function_privilege('anon',signature,'EXECUTE')),3,'ACL: exactly three anonymous functions');
select ok(p.prosecdef and exists(select 1 from pg_options_to_table(p.proconfig) where option_name='search_path' and option_value in ('','""'))
  and not exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) where grantee=0 and privilege_type='EXECUTE'),
  'ACL: SECURITY DEFINER, empty search_path, no PUBLIC execute: '||f.signature)
from push_functions as f join pg_proc as p on p.oid=to_regprocedure(f.signature);
select ok(not has_table_privilege(r.role,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') and c.relrowsecurity,
  'ACL: RLS and no direct privileges '||r.role||' '||c.oid::regclass)
from pg_class as c cross join (values ('anon'),('authenticated')) as r(role)
where c.oid in ('public.push_devices'::regclass,'public.push_subscriptions'::regclass,'public.announcements'::regclass,
  'public.push_outbox'::regclass,'private.push_registration_events'::regclass);
-- GraphQL contributes exactly one assertion, including when unavailable.
create function pg_temp.graphql_http_hidden() returns setof text language plpgsql as $$
declare response jsonb;
begin
  if not exists(select 1 from pg_extension where extname='pg_graphql') then
    return query select * from skip('pg_graphql is not installed; anon mutation introspection unavailable',1);
    return;
  end if;
  execute 'set local role anon';
  execute $query$select graphql.resolve('{ __schema { mutationType { fields { name } } } }')$query$ into response;
  execute 'reset role';
  return next ok(response ? 'data' and not (response ? 'errors') and not exists(
    select 1 from jsonb_array_elements(coalesce(response #> '{data,__schema,mutationType,fields}','[]'::jsonb)) as field
    where field->>'name' ~* 'http_?post|http_?get'),
    'ACL: anon GraphQL mutations expose no HTTP post/get functions');
end;
$$;
savepoint graphql_visibility;
select * from pg_temp.graphql_http_hidden();
reset role;
rollback to graphql_visibility;
select is((select count(*)::int from cron.job where jobname='push-cleanup-daily' and command='select public.cleanup_push_v1();'),1,'ACL: daily cleanup job');
select is((select count(*)::int from pg_publication_tables where pubname='supabase_realtime'
  and tablename in ('push_devices','push_subscriptions','announcements','push_outbox','push_registration_events')),0,'ACL: no new realtime tables');

-- REG: all these calls really execute as anon.
select is(pg_temp.reg(900,pg_temp.sub(1),null),'{"ok":false,"code":"rejected"}'::jsonb,'REG: missing gateway rejected');
select is(pg_temp.reg(900,pg_temp.sub(1),'wrong'),'{"ok":false,"code":"rejected"}'::jsonb,'REG: wrong gateway rejected');
select is(pg_temp.reg(900,pg_temp.sub(1),'tap-gateway','short'),'{"ok":false,"code":"rejected"}'::jsonb,'REG: malformed install secret rejected');
select is(pg_temp.reg(900,pg_temp.sub(1)),'{"ok":true}'::jsonb,'REG: first registration');
select is((select octet_length(secret_hash) from public.push_devices where install_id=pg_temp.push_id(900)),32,'REG: SHA256 only');
create temporary table original_device as select * from public.push_devices where install_id=pg_temp.push_id(900);
select is(pg_temp.reg(900,pg_temp.sub(2),'tap-gateway',repeat('B',42)||'A'),'{"ok":false,"code":"rejected"}'::jsonb,'REG: wrong secret cannot modify');
select is((select to_jsonb(d) from public.push_devices as d where install_id=pg_temp.push_id(900)),(select to_jsonb(d) from original_device as d),'REG: wrong secret preserves device');
select is(pg_temp.unreg(900,'tap-gateway',repeat('B',42)||'A'),'{"ok":false,"code":"rejected"}'::jsonb,'REG: wrong secret cannot unregister');
select is(pg_temp.reg(900,pg_temp.sub(2)||pg_temp.sub(5)||pg_temp.sub(6)||pg_temp.sub(1,1)||pg_temp.sub(1,1)||
  jsonb_build_array(jsonb_build_object('tournament_id',pg_temp.push_id(9999)),
    jsonb_build_object('tournament_id',pg_temp.push_id(101),'team_id',pg_temp.team_id(2,1)),
    jsonb_build_object('tournament_id','bad-uuid'),null,42)),
  '{"ok":true}'::jsonb,'REG: invalid, hidden, unpublished and foreign-team items skipped');
select is((select count(*)::int from public.push_subscriptions where install_id=pg_temp.push_id(900)),2,'REG: valid subset deduplicated and replaces old list');
select is(pg_temp.reg(901,pg_temp.sub(1),'tap-gateway',repeat('A',43),'ExpoPushToken[tap900]'),'{"ok":true}'::jsonb,'REG: last token registrant wins');
select ok(not exists(select 1 from public.push_devices where install_id=pg_temp.push_id(900))
  and not exists(select 1 from public.push_subscriptions where install_id=pg_temp.push_id(900)),'REG: token takeover deletes old device and subscriptions');
select is(pg_temp.reg(901,pg_temp.sub(1,1)||pg_temp.sub(1,2)),'{"ok":true}'::jsonb,'REG: owned install can rotate token and replace subscriptions');
select is(pg_temp.unreg(901),'{"ok":true}'::jsonb,'REG: unregister succeeds');
select is((select count(*)::int from public.push_subscriptions where install_id=pg_temp.push_id(901)),0,'REG: unregister cascades');

savepoint hourly_cap;
insert into private.push_registration_events(created_at)
select clock_timestamp() from generate_series(1,499-(select count(*)::int from private.push_registration_events));
select is(pg_temp.reg(910),'{"ok":true}'::jsonb,'CAP: 500th rolling-hour device allowed');
select is(pg_temp.reg(911),'{"ok":false,"code":"rejected"}'::jsonb,'CAP: 501st rolling-hour device denied to anon');
select is(pg_temp.reg(910),'{"ok":true}'::jsonb,'CAP: existing install refresh allowed at hourly cap');
select is(pg_temp.unreg(910),'{"ok":true}'::jsonb,'CAP: unregister at hourly cap');
select is(pg_temp.reg(911),'{"ok":false,"code":"rejected"}'::jsonb,'CAP: deleting device cannot reset hourly ledger');
update private.push_registration_events set created_at=clock_timestamp()-interval '61 minutes';
select is(pg_temp.reg(911),'{"ok":true}'::jsonb,'CAP: rolling-hour slots expire');
rollback to hourly_cap;

savepoint total_cap;
insert into public.push_devices(install_id,secret_hash,expo_token)
select pg_temp.push_id(100000+n),sha256(convert_to(repeat('A',43),'UTF8')),'ExpoPushToken[bulk'||n||']'
from generate_series(1,19999-(select count(*)::int from public.push_devices)) as n;
select is(pg_temp.reg(920),'{"ok":true}'::jsonb,'CAP: 20000th device allowed');
select is(pg_temp.reg(921),'{"ok":false,"code":"rejected"}'::jsonb,'CAP: 20001st device denied to anon');
select is(pg_temp.reg(920),'{"ok":true}'::jsonb,'CAP: existing install refresh allowed at total cap');
select ok(not exists(select 1 from public.push_devices where install_id=pg_temp.push_id(921)),'CAP: total rejection writes no device');
rollback to total_cap;

savepoint subscription_cap;
insert into public.push_devices(install_id,secret_hash,expo_token)
select pg_temp.push_id(100000+n),sha256(convert_to(repeat('A',43),'UTF8')),'ExpoPushToken[sub'||n||']'
from generate_series(1,4999) as n;
insert into public.push_subscriptions(install_id,tournament_id)
select pg_temp.push_id(100000+n),pg_temp.push_id(101) from generate_series(1,4999) as n;
select is(pg_temp.reg(930,pg_temp.sub(1)),'{"ok":true}'::jsonb,'CAP: 5000th tournament subscription allowed');
select is(pg_temp.reg(931,pg_temp.sub(1)),'{"ok":false,"code":"rejected"}'::jsonb,'CAP: 5001st tournament subscription rejected');
select is(pg_temp.reg(930,pg_temp.sub(1)),'{"ok":true}'::jsonb,'CAP: full replacement at 5000 allowed');
select ok(not exists(select 1 from public.push_devices where install_id=pg_temp.push_id(931)),'CAP: subscription cap writes no partial device');
rollback to subscription_cap;

-- 5 and 6 are deliberately non-public/unpublished; use other tournaments.
select is(pg_temp.reg(940,(select jsonb_agg(jsonb_build_object('tournament_id',pg_temp.push_id(100+n)))
  from generate_series(1,32) as n where n not in (5,6))),'{"ok":true}'::jsonb,'CAP: 30 tournaments allowed');
select is(pg_temp.reg(940,(select jsonb_agg(jsonb_build_object('tournament_id',pg_temp.push_id(100+n)))
  from generate_series(1,33) as n where n not in (5,6))),'{"ok":false,"code":"rejected"}'::jsonb,'CAP: 31 tournaments rejected');
select is((select count(*)::int from public.push_subscriptions where install_id=pg_temp.push_id(940)),30,'CAP: failed replacement preserves old subscriptions');
select is(pg_temp.reg(941,(select jsonb_agg(jsonb_build_object('tournament_id',pg_temp.push_id(101),'team_id',pg_temp.team_id(1,n)))
  from generate_series(1,20) as n)), '{"ok":true}'::jsonb,'CAP: 20 teams allowed');
select is(pg_temp.reg(941,(select jsonb_agg(jsonb_build_object('tournament_id',pg_temp.push_id(101),'team_id',pg_temp.team_id(1,n)))
  from generate_series(1,21) as n)), '{"ok":false,"code":"rejected"}'::jsonb,'CAP: 21 teams rejected');
select is((select count(*)::int from public.push_subscriptions where install_id=pg_temp.push_id(941)),20,'CAP: team cap preserves old subscriptions');

-- TRIGGER / DISPATCH: queue snapshots scoped to this transaction.
create temporary table queue_count as select count(*)::bigint as n from net.http_request_queue;
select vault.create_secret('tap-dispatch','push_dispatch_secret');
select vault.create_secret('https://push-a.example.test/functions/v1/push-dispatch','push_dispatch_url');
select is(pg_temp.start(1)->'ok','true'::jsonb,'TRIGGER: real start RPC succeeds');
select is((select count(*)::bigint from net.http_request_queue),(select n+1 from queue_count),'DISPATCH: one insert queues exactly one HTTP request');
select ok((select url='https://push-a.example.test/functions/v1/push-dispatch'
  and headers->>'x-push-dispatch-secret'='tap-dispatch'
  and convert_from(body,'UTF8')::jsonb=jsonb_build_object('id',(select id from public.push_outbox where match_id=pg_temp.push_id(501)))
  and convert_from(body,'UTF8') not like '%expo_token%'
  from net.http_request_queue order by id desc limit 1),'DISPATCH: Vault URL/header and id-only body');
select is(pg_temp.start(1,'undo')->'ok','true'::jsonb,'TRIGGER: undo succeeds');
select is(pg_temp.start(1)->'ok','true'::jsonb,'TRIGGER: restart succeeds');
select is((select count(*)::int from public.push_outbox where match_id=pg_temp.push_id(501)),1,'TRIGGER: start undo restart stays one outbox row');
select is((select count(*)::bigint from net.http_request_queue),(select n+1 from queue_count),'TRIGGER: duplicate start dispatches no second request');
select is(pg_temp.start(10,'start',true)->'ok','true'::jsonb,'TRIGGER: real scoring RPC starts pending match');
select is((select count(*)::int from public.push_outbox where match_id=pg_temp.push_id(510)),1,'TRIGGER: score RPC creates outbox');
update public.matches set status='playing' where id in (pg_temp.push_id(505),pg_temp.push_id(506),pg_temp.push_id(507));
select is((select count(*)::int from public.push_outbox where match_id in (pg_temp.push_id(505),pg_temp.push_id(506),pg_temp.push_id(507))),0,
  'TRIGGER: private, unpublished and bye matches do not enqueue');
select ok((select pg_get_triggerdef(oid) like '%AFTER UPDATE OF status%' from pg_trigger
  where tgname='matches_enqueue_push' and tgrelid='public.matches'::regclass),'TRIGGER: AFTER UPDATE OF status only');

-- Each missing setting is tested with BOTH real main-flow RPCs.
create function pg_temp.missing_dispatch(setting text, n integer, score_n integer) returns setof text language plpgsql as $$
declare before_queue bigint;
begin
  delete from vault.secrets where name=setting;
  select count(*) into before_queue from net.http_request_queue;
  return next is(pg_temp.start(n)->'ok','true'::jsonb,'FAILSOFT: start succeeds without '||setting);
  return next is(pg_temp.start(score_n,'start',true)->'ok','true'::jsonb,'FAILSOFT: scoring succeeds without '||setting);
  return next is((select count(*)::int from public.push_outbox where match_id in (pg_temp.push_id(500+n),pg_temp.push_id(500+score_n))),2,
    'FAILSOFT: outbox retained without '||setting);
  return next is((select count(*)::bigint from net.http_request_queue),before_queue,'FAILSOFT: no HTTP without '||setting);
  perform vault.create_secret(case setting when 'push_dispatch_secret' then 'tap-dispatch'
    else 'https://push-a.example.test/functions/v1/push-dispatch' end,setting);
end;
$$;
select * from pg_temp.missing_dispatch('push_dispatch_secret',2,3);
select * from pg_temp.missing_dispatch('push_dispatch_url',4,8);
-- Transaction-local wrapper stubs leave extension-owned net objects untouched.
savepoint broken_dispatch;
create or replace function private.push_http_post_v1(url text, headers jsonb, body jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
begin raise exception 'test dispatch failure'; end;
$$;
select is(pg_temp.start(11)->'ok','true'::jsonb,'FAILSOFT: HTTP exception cannot fail start');
select is(pg_temp.start(12,'start',true)->'ok','true'::jsonb,'FAILSOFT: HTTP exception cannot fail scoring');
select is(pg_temp.announce(11,'Dispatch unavailable')->'ok','true'::jsonb,'FAILSOFT: HTTP exception cannot fail announcement');
select is((select count(*)::int from public.push_outbox where tournament_id in (pg_temp.push_id(111),pg_temp.push_id(112))
  and sent_at is null and claimed_at is null),3,'FAILSOFT: HTTP exception retains pending rows');
rollback to broken_dispatch;

savepoint missing_http_function;
create or replace function private.push_http_post_v1(url text, headers jsonb, body jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
begin raise exception using errcode='42883',message='test undefined net.http_post'; end;
$$;
select is(pg_temp.start(11)->'ok','true'::jsonb,'FAILSOFT: undefined HTTP function cannot fail start');
select is(pg_temp.start(12,'start',true)->'ok','true'::jsonb,'FAILSOFT: undefined HTTP function cannot fail scoring');
select is(pg_temp.announce(11,'Dispatch unavailable')->'ok','true'::jsonb,'FAILSOFT: undefined HTTP function cannot fail announcement');
select is((select count(*)::int from public.push_outbox where tournament_id in (pg_temp.push_id(111),pg_temp.push_id(112))
  and sent_at is null and claimed_at is null),3,'FAILSOFT: undefined HTTP function retains pending rows');
rollback to missing_http_function;

savepoint missing_net_schema;
create or replace function private.push_http_post_v1(url text, headers jsonb, body jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
begin raise exception using errcode='3F000',message='test missing net schema'; end;
$$;
select is(pg_temp.start(11)->'ok','true'::jsonb,'FAILSOFT: missing net schema cannot fail start');
select is(pg_temp.start(12,'start',true)->'ok','true'::jsonb,'FAILSOFT: missing net schema cannot fail scoring');
select is(pg_temp.announce(11,'Dispatch unavailable')->'ok','true'::jsonb,'FAILSOFT: missing net schema cannot fail announcement');
select is((select count(*)::int from public.push_outbox where tournament_id in (pg_temp.push_id(111),pg_temp.push_id(112))
  and sent_at is null and claimed_at is null),3,'FAILSOFT: missing net schema retains pending rows');
rollback to missing_net_schema;

savepoint no_gateway;
delete from vault.secrets where name='push_gateway_secret';
select is(pg_temp.reg(950),'{"ok":false,"code":"rejected"}'::jsonb,'FAILCLOSED: register denied without Vault gateway');
select is(pg_temp.unreg(940),'{"ok":false,"code":"rejected"}'::jsonb,'FAILCLOSED: unregister denied without Vault gateway');
select ok(exists(select 1 from public.push_devices where install_id=pg_temp.push_id(940)),'FAILCLOSED: device preserved');
rollback to no_gateway;

-- ANNOUNCEMENT / PUBLIC: database input validation and owner authorization.
select is(pg_temp.announce(1,'Other owner',2)->>'code','not_found','ANN: non-owner rejected');
select is(pg_temp.announce(5,'Private')->>'code','not_published','ANN: private rejected');
select is(pg_temp.announce(6,'Unpublished')->>'code','not_published','ANN: unpublished rejected');
select is(pg_temp.announce(1,content)->>'code','invalid_body','ANN: reject '||label)
from (values ('blank','   '),('overlong',repeat('字',201)),('tab',E'bad\ttext'),('CR',E'bad\rtext'),
  ('C0',E'bad\001text'),('DEL',U&'bad\007Ftext'),('C1',U&'bad\0085text'),('override',U&'bad\202Etext'),
  ('isolate',U&'bad\2066text'),('null',null)) as invalid(label,content);
select is(pg_temp.announce(1,'  公告'||E'\n'||'第二行  ')->'ok','true'::jsonb,'ANN: trim, Unicode and newline allowed');
select is((select body from public.announcements where tournament_id=pg_temp.push_id(101)),'公告'||E'\n'||'第二行','ANN: stored trimmed plain text');
select is(pg_temp.announce(1,'公告 '||n)->'ok','true'::jsonb,'ANN: daily allowed #'||(n+1)) from generate_series(1,9) as n;
select is(pg_temp.announce(1,'11th')->>'code','daily_limit','ANN: daily 11th rejected');
select is((select count(*)::int from public.announcements where tournament_id=pg_temp.push_id(101)),10,'ANN: daily limit writes no partial row');
select is((select count(*)::int from public.push_outbox where kind='announcement' and tournament_id=pg_temp.push_id(101)),10,'ANN: each announcement enqueued');
select is((select pg_get_function_result('public.public_announcements_v1(uuid)'::regprocedure)),
  'TABLE(id uuid, body text, created_at timestamp with time zone)','PUBLIC: no created_by output');
set local role anon;
select is((select count(*)::int from public.public_announcements_v1(pg_temp.push_id(101))),10,'PUBLIC: anon reads published announcements');
reset role;
insert into public.announcements(tournament_id,body,created_by,created_at)
select pg_temp.push_id(101),'History '||n,pg_temp.push_id(1),now()-n*interval '1 day' from generate_series(1,15) as n;
select is((select count(*)::int from public.public_announcements_v1(pg_temp.push_id(101))),20,'PUBLIC: newest 20 only');
select ok(not exists(select 1 from public.public_announcements_v1(pg_temp.push_id(101)) where body in ('History 11','History 12','History 13','History 14','History 15')),'PUBLIC: oldest announcements excluded');
update public.tournaments set is_public=false where id=pg_temp.push_id(101);
set local role anon;
select is((select count(*)::int from public.public_announcements_v1(pg_temp.push_id(101))),0,'PUBLIC: unpublishing hides all announcements');
reset role;
set local session_replication_role=replica;
update public.tournaments set is_public=true where id=pg_temp.push_id(101);
set local session_replication_role=origin;

-- SERVICE: single-winner claim, recipient filtering, closed error vocabulary.
select is(pg_temp.reg(960,pg_temp.sub(1,1)||pg_temp.sub(1,2)),'{"ok":true}'::jsonb,'SERVICE: team subscriber fixture');
select is(pg_temp.reg(961,pg_temp.sub(1)),'{"ok":true}'::jsonb,'SERVICE: announcements-only fixture');
create temporary table claimed_id as select id from public.push_outbox where match_id=pg_temp.push_id(501);
-- The helper resolves the temp fixture as postgres and calls as service_role.
create function pg_temp.claim_once() returns integer language plpgsql as $$
declare n integer; target uuid := (select id from claimed_id);
begin
  execute 'set local role service_role';
  select count(*)::int into n from public.claim_push_outbox_v1(target);
  execute 'reset role'; return n;
end;$$;
select is(pg_temp.claim_once(),1,'SERVICE: first claimant wins');
select is(pg_temp.claim_once(),0,'SERVICE: repeated claimant gets no row');
select is((select count(*)::int from public.push_recipients_v1((select id from claimed_id)) where install_id=pg_temp.push_id(960)),1,'SERVICE: two followed teams deduplicate recipient');
select is((select count(*)::int from public.push_recipients_v1((select id from claimed_id)) where install_id=pg_temp.push_id(961)),0,'SERVICE: announcement-only device gets no match push');
select is((select team_ids from public.push_recipients_v1((select id from claimed_id)) where install_id=pg_temp.push_id(960)),
  array[pg_temp.team_id(1,1),pg_temp.team_id(1,2)],'RECIPIENTS: both followed teams in one row, sorted');
select is((select to_jsonb(r) from public.push_message_v1((select id from claimed_id)) as r),
  jsonb_build_object('kind','match_started','tournament_code','push-a-tap-1','tournament_name','Push 1',
    'match_id',pg_temp.push_id(501),'round_no',1,'court_no',null,'team_a_id',pg_temp.team_id(1,1),'team_a_name','Team 1',
    'team_b_id',pg_temp.team_id(1,2),'team_b_name','Team 2','announcement_id',null,'announcement_body',null,
    'score_a',0,'score_b',0,'scheduled_at',null,'exact_time',false,'court_changed',null,'time_changed',null,'subject_team_id',null),
  'MESSAGE: claimed match returns public content only');
select is((select count(*)::int from public.push_message_v1((select id from public.push_outbox where match_id=pg_temp.push_id(510)))),0,
  'MESSAGE: unclaimed item returns no row');
select ok(public.complete_push_outbox_v1((select id from claimed_id),'ExpoPushToken[never-store-this]'),'SERVICE: completion succeeds');
select is((select last_error from public.push_outbox where id=(select id from claimed_id)),'dispatch_failed','SERVICE: untrusted error text cannot persist token');
select ok(not public.complete_push_outbox_v1((select id from claimed_id)),'SERVICE: completion cannot repeat');
select is((select count(*)::int from public.push_message_v1((select id from claimed_id))),0,'MESSAGE: sent item returns no row');
select ok(not public.prune_push_device_v1(pg_temp.push_id(960),'ExpoPushToken[stale]'),'SERVICE: stale token cannot prune rotated device');
select ok(public.prune_push_device_v1(pg_temp.push_id(960),'ExpoPushToken[tap960]'),'SERVICE: current token can prune device');

-- MESSAGE / RECIPIENTS: visibility rechecks and paging (S2).
create function pg_temp.claim_outbox(target uuid) returns integer language plpgsql as $$
declare n integer;
begin
  execute 'set local role service_role';
  select count(*)::int into n from public.claim_push_outbox_v1(target);
  execute 'reset role'; return n;
end;$$;
create function pg_temp.match_outbox(n integer) returns uuid language sql stable as $$
  select id from public.push_outbox where match_id=pg_temp.push_id(500+n);
$$;
select is(pg_temp.start(14)->'ok','true'::jsonb,'MESSAGE: undo fixture start');
select is(pg_temp.claim_outbox(pg_temp.match_outbox(14)),1,'MESSAGE: undo fixture claimed');
select is((select count(*)::int from public.push_message_v1(pg_temp.match_outbox(14))),1,'MESSAGE: playing match returns one row');
select is(pg_temp.start(14,'undo')->'ok','true'::jsonb,'MESSAGE: undo fixture undo');
select is((select count(*)::int from public.push_message_v1(pg_temp.match_outbox(14))),0,'MESSAGE: start then undo returns no row');
select is(pg_temp.start(15)->'ok','true'::jsonb,'MESSAGE: unpublish fixture start');
select is(pg_temp.claim_outbox(pg_temp.match_outbox(15)),1,'MESSAGE: unpublish fixture claimed');
select is((select count(*)::int from public.push_message_v1(pg_temp.match_outbox(15))),1,'MESSAGE: published tournament returns one row');
update public.tournaments set is_public=false where id=pg_temp.push_id(115);
select is((select count(*)::int from public.push_message_v1(pg_temp.match_outbox(15))),0,'MESSAGE: unpublished tournament returns no row');
select is(pg_temp.announce(16,'Gone soon')->'ok','true'::jsonb,'MESSAGE: announcement fixture');
select is(pg_temp.reg(962,pg_temp.sub(16)||pg_temp.sub(16,1)),'{"ok":true}'::jsonb,'RECIPIENTS: announcement subscriber fixture');
create temporary table announcement_outbox as select id from public.push_outbox where kind='announcement' and tournament_id=pg_temp.push_id(116);
select is(pg_temp.claim_outbox((select id from announcement_outbox)),1,'MESSAGE: announcement claimed');
select is((select jsonb_build_object('kind',kind,'code',tournament_code,'name',tournament_name,'body',announcement_body,'match_id',match_id)
  from public.push_message_v1((select id from announcement_outbox))),
  jsonb_build_object('kind','announcement','code','push-a-tap-16','name','Push 16','body','Gone soon','match_id',null),
  'MESSAGE: announcement content');
select is((select count(*)::int from public.push_recipients_v1((select id from announcement_outbox)) where install_id=pg_temp.push_id(962)),1,
  'RECIPIENTS: tournament and team subscriptions collapse to one announcement row');
select is((select team_ids from public.push_recipients_v1((select id from announcement_outbox)) where install_id=pg_temp.push_id(962)),'{}'::uuid[],
  'RECIPIENTS: announcement team_ids is empty array, not null');
delete from public.announcements where tournament_id=pg_temp.push_id(116);
select is((select count(*)::int from public.push_message_v1((select id from announcement_outbox))),0,'MESSAGE: deleted announcement returns no row');
-- Paging: 7 devices inserted out of order, read 3 at a time by install_id.
select is(pg_temp.start(17)->'ok','true'::jsonb,'PAGING: start fixture');
select is(pg_temp.claim_outbox(pg_temp.match_outbox(17)),1,'PAGING: claim fixture');
insert into public.push_devices(install_id,secret_hash,expo_token)
select pg_temp.push_id(1100+n),sha256(convert_to(repeat('A',43),'UTF8')),'ExpoPushToken[page'||n||']' from unnest(array[5,2,7,1,4,6,3]) as n;
insert into public.push_subscriptions(install_id,tournament_id,team_id)
select pg_temp.push_id(1100+n),pg_temp.push_id(117),pg_temp.team_id(17,1) from unnest(array[5,2,7,1,4,6,3]) as n;
create temporary table recipient_pages(page integer, ord bigint, install_id uuid);
insert into recipient_pages select 1,r.ord,r.install_id
  from public.push_recipients_v1(pg_temp.match_outbox(17),null,3) with ordinality as r(install_id,expo_token,team_ids,ord);
insert into recipient_pages select 2,r.ord,r.install_id
  from public.push_recipients_v1(pg_temp.match_outbox(17),(select install_id from recipient_pages where page=1 order by ord desc limit 1),3)
  with ordinality as r(install_id,expo_token,team_ids,ord);
insert into recipient_pages select 3,r.ord,r.install_id
  from public.push_recipients_v1(pg_temp.match_outbox(17),(select install_id from recipient_pages where page=2 order by ord desc limit 1),3)
  with ordinality as r(install_id,expo_token,team_ids,ord);
select is((select array_agg(c order by page) from (select page,count(*)::int as c from recipient_pages group by page) as p),
  array[3,3,1],'PAGING: p_limit 3 yields pages of 3, 3, 1');
select is((select array_agg(install_id order by page,ord) from recipient_pages),
  (select array_agg(pg_temp.push_id(1100+n) order by n) from generate_series(1,7) as n),'PAGING: concatenated pages are all 7 in install_id order');
select is((select count(distinct install_id)::int from recipient_pages),7,'PAGING: no duplicates across pages');
savepoint paging_clamp;
insert into public.push_devices(install_id,secret_hash,expo_token)
select pg_temp.push_id(200000+n),sha256(convert_to(repeat('A',43),'UTF8')),'ExpoPushToken[clamp'||n||']' from generate_series(1,600) as n;
insert into public.push_subscriptions(install_id,tournament_id,team_id)
select pg_temp.push_id(200000+n),pg_temp.push_id(117),pg_temp.team_id(17,1) from generate_series(1,600) as n;
select is((select count(*)::int from public.push_recipients_v1(pg_temp.match_outbox(17),null,0)),500,'PAGING: p_limit 0 treated as 500');
select is((select count(*)::int from public.push_recipients_v1(pg_temp.match_outbox(17),null,1000)),500,'PAGING: p_limit 1000 treated as 500');
select is((select count(*)::int from public.push_recipients_v1(pg_temp.match_outbox(17))),500,'PAGING: default page is 500');
rollback to paging_clamp;

-- CANCEL: use real start and cancellation RPC, then all three tables empty.
select is(pg_temp.start(9)->'ok','true'::jsonb,'CASCADE: start before cancellation');
select is(pg_temp.reg(970,pg_temp.sub(9)),'{"ok":true}'::jsonb,'CASCADE: subscription fixture');
select is(pg_temp.announce(9,'Cancel me')->'ok','true'::jsonb,'CASCADE: announcement fixture');
select pg_temp.request();
set local role authenticated;
select is(public.cancel_tournament(pg_temp.push_id(109),(select schedule_revision from public.tournaments where id=pg_temp.push_id(109)),'Push 9')->'ok',
  'true'::jsonb,'CASCADE: real cancel_tournament succeeds');
reset role;
select is((select count(*)::int from public.push_subscriptions where tournament_id=pg_temp.push_id(109))+
  (select count(*)::int from public.announcements where tournament_id=pg_temp.push_id(109))+
  (select count(*)::int from public.push_outbox where tournament_id=pg_temp.push_id(109)),0,'CASCADE: cancel clears subscriptions announcements outbox');
select is(pg_temp.reg(971,pg_temp.sub(9)),'{"ok":true}'::jsonb,'CASCADE: cancelled subscription skipped');
select is((select count(*)::int from public.push_subscriptions where install_id=pg_temp.push_id(971)),0,'CASCADE: cancelled tournament never subscribed');

-- CLEANUP: calendar days use max(event_days), not tournament creation date.
-- Seed dates as postgres with the established publication-fixture bypass.
set local session_replication_role=replica;
insert into public.event_days(tournament_id,day_date,day_order,start_minute,end_minute)
values (pg_temp.push_id(120),(now() at time zone 'Asia/Taipei')::date-31,1,540,1080),
  (pg_temp.push_id(121),(now() at time zone 'Asia/Taipei')::date-60,1,540,1080),
  (pg_temp.push_id(121),(now() at time zone 'Asia/Taipei')::date-29,2,540,1080);
set local session_replication_role=origin;
select is(pg_temp.reg(980,pg_temp.sub(20)||pg_temp.sub(21)||pg_temp.sub(22)||pg_temp.sub(23)||pg_temp.sub(24)||pg_temp.sub(25)||pg_temp.sub(26)),
  '{"ok":true}'::jsonb,'CLEANUP: retention fixture');
update public.tournaments set is_public=false where id=pg_temp.push_id(122);
set local session_replication_role=replica;
update public.tournaments set published_at=null where id=pg_temp.push_id(123);
update public.tournaments set created_at=now()-interval '31 days' where id=pg_temp.push_id(124);
update public.tournaments set created_at=now()-interval '29 days' where id=pg_temp.push_id(125);
set local session_replication_role=origin;
select is(pg_temp.reg(981),'{"ok":true}'::jsonb,'CLEANUP: old device fixture');
select is(pg_temp.reg(982),'{"ok":true}'::jsonb,'CLEANUP: recent device fixture');
update public.push_devices set last_seen_at=now()-interval '91 days' where install_id=pg_temp.push_id(981);
update public.push_devices set last_seen_at=now()-interval '89 days' where install_id=pg_temp.push_id(982);
insert into public.push_outbox(kind,tournament_id,match_id,created_at)
values ('match_started',pg_temp.push_id(120),pg_temp.push_id(520),now()-interval '31 days'),
  ('match_started',pg_temp.push_id(121),pg_temp.push_id(521),now()-interval '29 days');
select lives_ok($$select public.cleanup_push_v1()$$,'CLEANUP: scheduled function succeeds');
select ok(not exists(select 1 from public.push_subscriptions where install_id=pg_temp.push_id(980) and tournament_id=pg_temp.push_id(120)),'CLEANUP: ended 31 days ago removed');
select ok(exists(select 1 from public.push_subscriptions where install_id=pg_temp.push_id(980) and tournament_id=pg_temp.push_id(121)),'CLEANUP: max day 29 days ago retained');
select is((select count(*)::int from public.push_subscriptions where install_id=pg_temp.push_id(980) and tournament_id in (pg_temp.push_id(122),pg_temp.push_id(123))),0,'CLEANUP: private and unpublished removed');
select ok(not exists(select 1 from public.push_subscriptions where install_id=pg_temp.push_id(980) and tournament_id=pg_temp.push_id(124))
  and exists(select 1 from public.push_subscriptions where install_id=pg_temp.push_id(980) and tournament_id=pg_temp.push_id(125)),'CLEANUP: no-days fallback uses creation date');
select ok(not exists(select 1 from public.push_devices where install_id=pg_temp.push_id(981))
  and exists(select 1 from public.push_devices where install_id=pg_temp.push_id(982)),'CLEANUP: 91-day device deleted; 89-day retained');
select ok(not exists(select 1 from public.push_outbox where match_id=pg_temp.push_id(520))
  and exists(select 1 from public.push_outbox where match_id=pg_temp.push_id(521)),'CLEANUP: 31-day outbox deleted; 29-day retained');

-- REDRAW: stage redraw deletes matches; ON DELETE CASCADE must clear outbox.
-- A redraw is legal only while unpublished, so retain a pending stale outbox
-- row to represent a previously queued notification after undo/unpublication.
set local session_replication_role=replica;
update public.tournaments set is_public=false,published_at=null where id=pg_temp.push_id(134);
set local session_replication_role=origin;
-- Fixture reshaping of a stage that already has matches would trip the
-- stage-graph lock, so bypass triggers for this setup statement only.
set local session_replication_role=replica;
update public.stages set format='single_elim',config=
  '{"format":"single_elim","placementScope":2,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'
where id=pg_temp.push_id(334);
set local session_replication_role=origin;
-- Stage redraw requires all roster entrants to match the committed snapshot.
delete from public.teams where tournament_id=pg_temp.push_id(134) and team_no>2;
update public.stage_entries set group_no=null where stage_id=pg_temp.push_id(334);
update public.matches set match_key='se:r1:m1',group_no=null where id=pg_temp.push_id(534);
create function pg_temp.bracket_snapshot(swapped boolean) returns jsonb language sql as $$
  select jsonb_build_object('version',1,'kind','bracket','inputTeamIds',jsonb_build_array(pg_temp.team_id(34,1),pg_temp.team_id(34,2)),
    'order',case when swapped then jsonb_build_array(pg_temp.team_id(34,2),pg_temp.team_id(34,1))
      else jsonb_build_array(pg_temp.team_id(34,1),pg_temp.team_id(34,2)) end);
$$;
-- Draw fixtures use the existing persisted shape; the operation under test is
-- the real authenticated redraw RPC, not a replacement of an existing RPC.
insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,is_current,created_by)
values (pg_temp.push_id(134),pg_temp.push_id(234),pg_temp.push_id(334),1,pg_temp.bracket_snapshot(false),true,pg_temp.push_id(1));
insert into public.push_outbox(kind,tournament_id,match_id) values ('match_started',pg_temp.push_id(134),pg_temp.push_id(534));
select pg_temp.request();
set local role authenticated;
select is(public.redraw_stage_v1(pg_temp.push_id(134),pg_temp.push_id(334),
  (select schedule_revision from public.tournaments where id=pg_temp.push_id(134)),'Push outbox FK regression',pg_temp.bracket_snapshot(true))->>'code',
  'redrawn','REDRAW: redraw_stage_v1 succeeds with pending outbox');
reset role;
select is((select count(*)::int from public.push_outbox where tournament_id=pg_temp.push_id(134)),0,'REDRAW: match deletion cascades pending outbox');

-- Advancement uses the established six-qualifier / three-group fixture from
-- match_start_test.sql, with fixture ids scoped to this file.
create function pg_temp.push_advancement_snapshot(p_swap boolean)
returns jsonb language sql immutable set search_path = '' as $$
  with qualified(g,r,n) as (values (1,1,441),(1,2,442),(2,1,444),(2,2,445),(3,1,447),(3,2,448)),
  seeds(seed,n) as (values (1,case when p_swap then 447 else 441 end),
    (2,444),(3,case when p_swap then 441 else 447 end),(4,442),(5,445),(6,448))
  select pg_catalog.jsonb_build_object('version',1,'kind','advancement','method','draw-v1',
    'pairingRule','draw-v1','byeRule','draw','sourceGroupCount',3,
    'inputTeamIds',(select pg_catalog.jsonb_agg(pg_temp.push_id(13060+n) order by n) from qualified),
    'qualified',(select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'teamId',pg_temp.push_id(13060+n),'group',g,'rank',r) order by g,r) from qualified),
    'fillers','[]'::jsonb,
    'seeds',(select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('seed',s.seed,
      'teamId',pg_temp.push_id(13060+s.n),'group',q.g,'rank',q.r,'source','qualified') order by s.seed)
      from seeds as s join qualified as q on q.n=s.n),
    'byeTeamIds',(select pg_catalog.jsonb_agg(pg_temp.push_id(13060+n) order by seed) from seeds where seed in (1,2)),
    'firstRound',(select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('matchKey','se:r1:m' || m,
      'teamAId',(select pg_temp.push_id(13060+n) from seeds where seed=a),
      'teamBId',(select pg_temp.push_id(13060+n) from seeds where seed=b)) order by m)
      from (values (1,1,null::integer),(2,4,5),(3,2,null),(4,3,6)) as first_round(m,a,b)));
$$;
create function pg_temp.push_advancement_entries(p_snapshot jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('team_id',value -> 'teamId',
    'group_no',null,'seed_in_stage',value -> 'seed') order by (value ->> 'seed')::integer)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'seeds') as seed(value);
$$;
create function pg_temp.push_advancement_fills(p_snapshot jsonb)
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('match_id',m.id,
    'team_a_id',value -> 'teamAId','team_b_id',value -> 'teamBId') order by m.match_key)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'firstRound') as first_round(value)
  join public.matches as m on m.stage_id=pg_temp.push_id(399) and m.match_key=value ->> 'matchKey';
$$;
-- Source has nine entrants in three groups; receiving stage has six seeds.
set local session_replication_role=replica;
update public.tournaments set is_public=false,published_at=null where id=pg_temp.push_id(135);
set local session_replication_role=origin;
set local session_replication_role=replica;
update public.stages set config=
  '{"format":"round_robin","groupCount":3,"groupMethod":"random","sameUnit":"separate","advanceCount":6,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'
where id=pg_temp.push_id(335);
set local session_replication_role=origin;
delete from public.stage_entries where stage_id=pg_temp.push_id(335);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.push_id(135),pg_temp.push_id(235),pg_temp.push_id(335),pg_temp.team_id(35,n),(n-1)/3+1,n from generate_series(1,9) as n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
values (pg_temp.push_id(399),pg_temp.push_id(135),pg_temp.push_id(235),2,'Receiving','single_elim',
  '{"format":"single_elim","placementScope":2,"pairingRule":"draw-v1","byeRule":"draw","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no)
select pg_temp.push_id(850+n),pg_temp.push_id(135),pg_temp.push_id(235),pg_temp.push_id(399),key,round
from (values (1,'se:r1:m1',1),(2,'se:r1:m2',1),(3,'se:r1:m3',1),(4,'se:r1:m4',1),
  (5,'se:r2:m1',2),(6,'se:r2:m2',2),(7,'se:r3:m1',3)) as bracket(n,key,round);
select pg_temp.request();
set local role authenticated;
select is(public.apply_advancement_v1(pg_temp.push_id(135),pg_temp.push_id(399),
  (select schedule_revision from public.tournaments where id=pg_temp.push_id(135)),
  pg_temp.push_advancement_entries(pg_temp.push_advancement_snapshot(false)),
  pg_temp.push_advancement_fills(pg_temp.push_advancement_snapshot(false)),pg_temp.push_advancement_snapshot(false))->'ok',
  'true'::jsonb,'REDRAW: valid receiving draw fixture applied');
reset role;
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where id=pg_temp.push_id(135);
set local session_replication_role=origin;
insert into public.push_outbox(kind,tournament_id,match_id) values ('match_started',pg_temp.push_id(135),pg_temp.push_id(852));
select pg_temp.request();
set local role authenticated;
select is(public.redraw_advancement_v1(pg_temp.push_id(135),pg_temp.push_id(399),
  (select schedule_revision from public.tournaments where id=pg_temp.push_id(135)),'Push outbox FK regression',
  pg_temp.push_advancement_entries(pg_temp.push_advancement_snapshot(true)),
  pg_temp.push_advancement_fills(pg_temp.push_advancement_snapshot(true)),pg_temp.push_advancement_snapshot(true))->>'code',
  'redrawn','REDRAW: redraw_advancement_v1 succeeds with pending outbox');
reset role;

-- Direct parent deletion must also honor all specified cascade edges.
select is(pg_temp.reg(990,pg_temp.sub(33,1)),'{"ok":true}'::jsonb,'FK: team deletion fixture');
set local session_replication_role=replica;
update public.tournaments set is_public=false,published_at=null where id=pg_temp.push_id(133);
set local session_replication_role=origin;
delete from public.teams where id=pg_temp.team_id(33,1);
select is((select count(*)::int from public.push_subscriptions where install_id=pg_temp.push_id(990)),0,'FK: team deletion cascades subscriptions');
select is(pg_temp.reg(991,pg_temp.sub(32)),'{"ok":true}'::jsonb,'FK: tournament deletion fixture');
select is(pg_temp.announce(32,'Delete parent')->'ok','true'::jsonb,'FK: tournament announcement fixture');
set local session_replication_role=replica;
update public.tournaments set is_public=false,published_at=null where id=pg_temp.push_id(132);
set local session_replication_role=origin;
delete from public.tournaments where id=pg_temp.push_id(132);
select is((select count(*)::int from public.push_subscriptions where tournament_id=pg_temp.push_id(132))+
  (select count(*)::int from public.announcements where tournament_id=pg_temp.push_id(132))+
  (select count(*)::int from public.push_outbox where tournament_id=pg_temp.push_id(132)),0,'FK: tournament deletion cascades all push state');

select is(pg_temp.announce(13,repeat('字',200))->'ok','true'::jsonb,'ANN: exactly 200 Unicode characters allowed');
delete from public.announcements where tournament_id=pg_temp.push_id(113);
select is((select count(*)::int from public.push_outbox where tournament_id=pg_temp.push_id(113)),0,'FK: announcement deletion cascades outbox');

select * from finish();
rollback;
