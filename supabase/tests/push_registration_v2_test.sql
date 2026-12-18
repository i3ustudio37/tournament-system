begin;
select plan(69);
-- M27 (prelaunch slice D-server, web v1.27.0): register_push_v2 abuse limits.
-- Plan: tmp/plan-d-server.md §4 items 1-10 (item 11 = rerun
-- supabase/tests/push_tournament_switches_test.sql unchanged). The
-- down -> up round trip is supabase/tests/push_registration_v2_rollback_test.sql.
-- Runs against the shared DB with M27 applied; everything rolls back:
--   printf 'create extension if not exists pgtap with schema extensions;\n' > /tmp/pgtap-prelude.sql
--   scripts/pgtap-rollback-run.sh /tmp/pgtap-prelude.sql supabase/tests/push_registration_v2_test.sql
-- When M27 is not applied to the local DB, also pass
-- supabase/migrations/20261101090000_push_registration_v2.sql right after
-- the prelude. Vault secrets are replaced transaction-locally; no HTTP sends.
-- Volume is simulated by inserting directly into private.push_ip_events,
-- private.push_registration_events and public.push_devices (as postgres).
-- The salt is read only to compute expected hashes; no assertion prints it.

create function pg_temp.rv_id(n integer) returns uuid language sql immutable as $$
  select ('f2700000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.tid(t integer) returns uuid language sql immutable as $$
  select pg_temp.rv_id(100+t);
$$;
create function pg_temp.team(t integer, n integer) returns uuid language sql immutable as $$
  select pg_temp.rv_id(10000+t*100+n);
$$;
create function pg_temp.tok(n integer) returns text language sql immutable as $$
  select 'ExpoPushToken[rv' || n || ']';
$$;
create function pg_temp.item(t integer, team integer default null) returns jsonb language sql immutable as $$
  select jsonb_build_object('tournament_id',pg_temp.tid(t),'team_id',case when team is null then null else pg_temp.team(t,team) end);
$$;
-- 21 items: the tournament's 20 teams plus the announcements-only row.
create function pg_temp.full_list(t integer) returns jsonb language sql immutable as $$
  select jsonb_agg(pg_temp.item(t,case when n=0 then null else n end) order by n) from generate_series(0,20) as n;
$$;
-- Expected stored hash for an IP: sha256(salt || ip).
create function pg_temp.iph(ip text) returns bytea language sql stable as $$
  select sha256((select s.salt from private.push_ip_salt as s where s.id) || convert_to(ip,'UTF8'));
$$;
-- register_push_v2 as anon, through the real gateway check. An exception
-- comes back as {"error": sqlstate} instead of aborting the test.
create function pg_temp.reg2(n integer, secret text, token text, subs jsonb, contract integer, ip text,
  prev_id uuid default null, prev_secret text default null, gw text default 'tap-v2') returns jsonb
language plpgsql as $$
declare result jsonb;
begin
  begin
    execute 'set local role anon';
    result := public.register_push_v2(gw,pg_temp.rv_id(n),secret,token,subs,contract,ip,prev_id,prev_secret);
    execute 'reset role';
  exception when others then
    execute 'reset role';
    return jsonb_build_object('error',sqlstate);
  end;
  return result;
end;
$$;
-- register_push_v1 (M21, unchanged) as anon.
create function pg_temp.reg1(n integer, subs jsonb) returns jsonb language plpgsql as $$
declare result jsonb;
begin
  begin
    execute 'set local role anon';
    result := public.register_push_v1('tap-v2',pg_temp.rv_id(n),repeat('A',43),pg_temp.tok(n),subs);
    execute 'reset role';
  exception when others then
    execute 'reset role';
    return jsonb_build_object('error',sqlstate);
  end;
  return result;
end;
$$;
-- Device n with its own token and the default secret.
create function pg_temp.dev(n integer, ip text, subs jsonb, contract integer default 2) returns jsonb language sql as $$
  select pg_temp.reg2(n,repeat('A',43),pg_temp.tok(n),subs,contract,ip);
$$;
-- cnt new devices from one IP, one announcements-only row on tournament t; returns how many got ok.
create function pg_temp.bulk(first integer, cnt integer, ip text, t integer) returns integer language plpgsql as $$
declare ok_count integer := 0;
begin
  for i in 0..cnt-1 loop
    if pg_temp.dev(first+i,ip,jsonb_build_array(pg_temp.item(t))) = '{"ok":true}'::jsonb then ok_count := ok_count+1; end if;
  end loop;
  return ok_count;
end;
$$;
create function pg_temp.has_device(n integer) returns boolean language sql stable as $$
  select exists (select 1 from public.push_devices where install_id=pg_temp.rv_id(n));
$$;
create function pg_temp.token_owner(n integer) returns uuid language sql stable as $$
  select install_id from public.push_devices where expo_token=pg_temp.tok(n);
$$;
-- A quota answer with exactly {ok:false, code:"quota", retry_after_seconds in lo..hi}.
create function pg_temp.is_quota(r jsonb, lo integer, hi integer) returns boolean language sql immutable as $$
  select (select array_agg(k order by k) from jsonb_object_keys(r) as k)=array['code','ok','retry_after_seconds']
    and r->'ok'='false'::jsonb and r->>'code'='quota'
    and jsonb_typeof(r->'retry_after_seconds')='number'
    and (r->>'retry_after_seconds')::numeric between lo and hi
    and (r->>'retry_after_seconds')::numeric=trunc((r->>'retry_after_seconds')::numeric);
$$;
create temporary table res(k text primary key, r jsonb);
create function pg_temp.r(key text) returns jsonb language sql stable as $$
  select r from res where k=key;
$$;

-- Fixtures: tournaments 1..8 published with 20 teams each; 9 unpublished.
delete from vault.secrets where name in ('push_gateway_secret','push_dispatch_secret','push_dispatch_url');
select vault.create_secret('tap-v2','push_gateway_secret');
insert into auth.users(id,email) values (pg_temp.rv_id(1),'push-v2@example.test');
insert into public.tournaments(id,owner_id,name,public_slug)
select pg_temp.tid(t),pg_temp.rv_id(1),'V2 '||t,'push-v2-tap-'||t from generate_series(1,9) as t;
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.rv_id(200+t),pg_temp.tid(t),'Open',1 from generate_series(1,9) as t;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.team(t,n),pg_temp.tid(t),pg_temp.rv_id(200+t),'Team '||n,n
from generate_series(1,9) as t cross join generate_series(1,20) as n;
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where owner_id=pg_temp.rv_id(1) and id<>pg_temp.tid(9);
set local session_replication_role=origin;

-- 1. SCHEMA / ACL ------------------------------------------------------------------
select is((select array_agg(n.nspname||'.'||p.proname||'('||oidvectortypes(p.proargtypes)||') -> '||pg_get_function_result(p.oid)||' defaults '||p.pronargdefaults)
  from pg_proc as p join pg_namespace as n on n.oid=p.pronamespace where p.proname='register_push_v2'),
  array['public.register_push_v2(text, uuid, text, text, jsonb, integer, text, uuid, text) -> jsonb defaults 0'],
  'SCHEMA: one register_push_v2 overload, 9 arguments, no defaults (no PGRST203)');
select is((select array_agg(grantee::regrole::text||':'||privilege_type order by grantee::regrole::text)
  from pg_proc as p, aclexplode(p.proacl) where p.oid='public.register_push_v2(text,uuid,text,text,jsonb,integer,text,uuid,text)'::regprocedure),
  array['anon:EXECUTE','postgres:EXECUTE'],'ACL: register_push_v2 EXECUTE is anon + postgres only (as v1)');
select ok((select prosecdef and proconfig=array['search_path=""'] and pg_get_userbyid(proowner)='postgres'
  from pg_proc where oid='public.register_push_v2(text,uuid,text,text,jsonb,integer,text,uuid,text)'::regprocedure),
  'ACL: register_push_v2 SECURITY DEFINER, empty search_path, owned by postgres');
select ok(not has_table_privilege(r,'private.push_ip_events','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  and not has_table_privilege(r,'private.push_ip_salt','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  and not has_any_column_privilege(r,'private.push_ip_events','SELECT,INSERT,UPDATE,REFERENCES')
  and not has_any_column_privilege(r,'private.push_ip_salt','SELECT,INSERT,UPDATE,REFERENCES'),
  'ACL: '||r||' has no table or column privilege on push_ip_events or push_ip_salt')
from unnest(array['anon','authenticated','service_role']) as r;
select ok((select bool_and(relrowsecurity) and count(*)=2 from pg_class
  where oid in ('private.push_ip_events'::regclass,'private.push_ip_salt'::regclass)),
  'ACL: row level security enabled on both private tables');
select ok((select count(*)=1 and bool_and(octet_length(salt)=64) and bool_and(id) from private.push_ip_salt),
  'SALT: exactly one 64-byte salt row');
select is((select array_agg(grantee::regrole::text||':'||privilege_type order by grantee::regrole::text)
  from pg_proc as p, aclexplode(p.proacl) where p.oid='public.register_push_v1(text,uuid,text,text,jsonb)'::regprocedure),
  array['anon:EXECUTE','postgres:EXECUTE'],'ACL: register_push_v1 EXECUTE unchanged (anon + postgres)');

-- GATEWAY / ARGUMENTS: rejected before any lock or write.
select is(pg_temp.reg2(1,repeat('A',43),pg_temp.tok(1),jsonb_build_array(pg_temp.item(5)),2,'192.0.2.1',null,null,'not-the-secret'),
  '{"ok":false,"code":"rejected"}'::jsonb,'GATEWAY: wrong gateway secret -> rejected');
select is(pg_temp.dev(2,'192.0.2.1',jsonb_build_array(pg_temp.item(5)),3),
  '{"ok":false,"code":"rejected"}'::jsonb,'ARGS: contract_version 3 -> rejected');
select is(pg_temp.dev(3,'2001:db8:'||repeat('a',56),jsonb_build_array(pg_temp.item(5))),
  '{"ok":false,"code":"rejected"}'::jsonb,'ARGS: 65-character client_ip -> rejected');
select is(pg_temp.reg2(4,repeat('A',43),pg_temp.tok(4),jsonb_build_array(pg_temp.item(5)),2,'192.0.2.1',pg_temp.rv_id(9),'too-short'),
  '{"ok":false,"code":"rejected"}'::jsonb,'ARGS: malformed previous_install_secret -> rejected');
select ok(not (pg_temp.has_device(1) or pg_temp.has_device(2) or pg_temp.has_device(3) or pg_temp.has_device(4)),
  'ARGS: rejected calls wrote no device');
select is(pg_temp.dev(5,'2001:db8:'||repeat('a',55),jsonb_build_array(pg_temp.item(5))),
  '{"ok":true}'::jsonb,'ARGS: 64-character client_ip accepted');

-- 2. PER-IP NEW DEVICES: 150 per hash per hour, then quota; other IPs unaffected.
select is(pg_temp.bulk(1000,150,'203.0.113.7',1),150,'IP: 150 new devices from one IP all ok');
select is((select count(*)::int from private.push_ip_events where ip_hash=pg_temp.iph('203.0.113.7') and kind='device'),
  150,'IP: 150 device events stored under sha256(salt || ip)');
insert into res values ('ip151',pg_temp.dev(1150,'203.0.113.7',jsonb_build_array(pg_temp.item(1))));
select ok(pg_temp.is_quota(pg_temp.r('ip151'),3000,3600),'IP: 151st new device -> quota, retry_after_seconds from the oldest event (3000..3600)');
select ok(not pg_temp.has_device(1150),'IP: the refused device was not written');
select is(pg_temp.dev(1151,'198.51.100.9',jsonb_build_array(pg_temp.item(1))),'{"ok":true}'::jsonb,'IP: a device from another IP is ok (per-IP bucket)');
select is(pg_temp.dev(1000,'203.0.113.7',jsonb_build_array(pg_temp.item(1),pg_temp.item(2))),'{"ok":true}'::jsonb,
  'IP: an existing device behind the blocked IP still re-registers');

-- 3. GLOBAL WINDOW: 3,000 new devices per hour; resets when the events age out.
insert into private.push_ip_events(created_at,ip_hash,kind) values (clock_timestamp()-interval '2 hours',pg_temp.iph('192.0.2.99'),'device');
delete from private.push_registration_events;
insert into private.push_registration_events(created_at) select clock_timestamp()-interval '10 minutes' from generate_series(1,2999);
select is(pg_temp.dev(2000,'192.0.2.11',jsonb_build_array(pg_temp.item(2))),'{"ok":true}'::jsonb,'GLOBAL: 3,000th new device of the hour ok');
insert into res values ('g3001',pg_temp.dev(2001,'192.0.2.12',jsonb_build_array(pg_temp.item(2))));
select ok(pg_temp.is_quota(pg_temp.r('g3001'),2800,3000),'GLOBAL: 3,001st -> quota, retry when the oldest event is an hour old (2800..3000)');
update private.push_registration_events set created_at=created_at-interval '1 hour';
select is(pg_temp.dev(2001,'192.0.2.12',jsonb_build_array(pg_temp.item(2))),'{"ok":true}'::jsonb,'GLOBAL: same device ok once the window has passed');
select is((select count(*)::int from private.push_registration_events where created_at<=clock_timestamp()-interval '1 hour'),
  0,'GLOBAL: registration events older than an hour purged');
select is((select count(*)::int from private.push_ip_events where ip_hash=pg_temp.iph('192.0.2.99')),
  0,'RETENTION: IP hash events older than an hour purged');

-- 4. EMPTY: a new device must subscribe to something valid; existing devices may clear.
select is(pg_temp.dev(3000,'192.0.2.21','[]'::jsonb),'{"ok":false,"code":"rejected"}'::jsonb,'EMPTY: new device with no subscriptions -> rejected');
select is(pg_temp.dev(3001,'192.0.2.21',jsonb_build_array(pg_temp.item(9),jsonb_build_object('tournament_id','nope'))),
  '{"ok":false,"code":"rejected"}'::jsonb,'EMPTY: new device with only invalid subscriptions -> rejected');
select ok(not (pg_temp.has_device(3000) or pg_temp.has_device(3001)),'EMPTY: rejected new devices not written');
select is(pg_temp.dev(1151,'198.51.100.9','[]'::jsonb),'{"ok":true}'::jsonb,'EMPTY: existing device switching to no subscriptions ok');
select is((select count(*)::int from public.push_subscriptions where install_id=pg_temp.rv_id(1151)),0,'EMPTY: its subscriptions cleared');

-- 5. ROWS: 1,500 new rows per IP hash per tournament per hour.
insert into private.push_ip_events(created_at,ip_hash,kind,tournament_id,n)
values (clock_timestamp()-interval '5 minutes',pg_temp.iph('192.0.2.31'),'rows',pg_temp.tid(3),1479);
select is(pg_temp.dev(300,'192.0.2.31',pg_temp.full_list(3)),'{"ok":true}'::jsonb,'ROWS: 1,479 + 21 = 1,500 rows ok');
select is((select sum(n)::int from private.push_ip_events where ip_hash=pg_temp.iph('192.0.2.31') and kind='rows' and tournament_id=pg_temp.tid(3)),
  1500,'ROWS: the 21 new rows were counted');
insert into res values ('rows1501',pg_temp.dev(301,'192.0.2.31',jsonb_build_array(pg_temp.item(3,1))));
select ok(pg_temp.is_quota(pg_temp.r('rows1501'),3200,3300),'ROWS: one more row -> quota, retry from the oldest rows event (3200..3300)');
select is(pg_temp.dev(300,'192.0.2.31',pg_temp.full_list(3)),'{"ok":true}'::jsonb,'ROWS: re-sending the same subscriptions adds no rows -> ok');
select is(pg_temp.dev(301,'192.0.2.32',jsonb_build_array(pg_temp.item(3,1))),'{"ok":true}'::jsonb,'ROWS: same tournament from another IP ok');

-- 6 is at the end (it fills the device table).
-- 7. V2 TRANSFER: needs the previous install's secret unless it is 72h+ stale.
select is(pg_temp.reg2(400,repeat('V',42)||'Q',pg_temp.tok(400),jsonb_build_array(pg_temp.item(4)),2,'192.0.2.40'),
  '{"ok":true}'::jsonb,'TRANSFER v2: victim registered');
select is(pg_temp.reg2(401,repeat('A',43),pg_temp.tok(400),jsonb_build_array(pg_temp.item(4)),2,'2001:db8::41'),
  '{"ok":false,"code":"transfer_secret_required"}'::jsonb,'TRANSFER v2: no previous secret -> transfer_secret_required');
select is(pg_temp.reg2(401,repeat('A',43),pg_temp.tok(400),jsonb_build_array(pg_temp.item(4)),2,'2001:db8::41',pg_temp.rv_id(400),repeat('W',42)||'Q'),
  '{"ok":false,"code":"transfer_secret_required"}'::jsonb,'TRANSFER v2: wrong previous secret -> transfer_secret_required');
select is(pg_temp.reg2(401,repeat('A',43),pg_temp.tok(400),jsonb_build_array(pg_temp.item(4)),2,'2001:db8::41',pg_temp.rv_id(399),repeat('V',42)||'Q'),
  '{"ok":false,"code":"transfer_secret_required"}'::jsonb,'TRANSFER v2: right secret, wrong previous id -> transfer_secret_required');
select ok(pg_temp.has_device(400) and pg_temp.token_owner(400)=pg_temp.rv_id(400) and not pg_temp.has_device(401)
  and (select count(*) from public.push_subscriptions where install_id=pg_temp.rv_id(400))=1,
  'TRANSFER v2: refusals left the victim, its token and its subscriptions unchanged');
select is(pg_temp.reg2(401,repeat('A',43),pg_temp.tok(400),jsonb_build_array(pg_temp.item(4)),2,'2001:db8::41',pg_temp.rv_id(400),repeat('V',42)||'Q'),
  '{"ok":true}'::jsonb,'TRANSFER v2: correct previous id and secret -> ok');
select ok(not pg_temp.has_device(400) and pg_temp.token_owner(400)=pg_temp.rv_id(401),'TRANSFER v2: victim deleted, token moved');
select is(pg_temp.reg2(410,repeat('V',42)||'Q',pg_temp.tok(410),jsonb_build_array(pg_temp.item(4)),2,'192.0.2.40'),
  '{"ok":true}'::jsonb,'TRANSFER v2: second victim registered');
update public.push_devices set last_seen_at=clock_timestamp()-interval '71 hours' where install_id=pg_temp.rv_id(410);
select is(pg_temp.reg2(411,repeat('A',43),pg_temp.tok(410),jsonb_build_array(pg_temp.item(4)),2,'2001:db8::41'),
  '{"ok":false,"code":"transfer_secret_required"}'::jsonb,'TRANSFER v2: victim seen 71h ago still needs the secret');
update public.push_devices set last_seen_at=clock_timestamp()-interval '73 hours' where install_id=pg_temp.rv_id(410);
select is(pg_temp.reg2(411,repeat('A',43),pg_temp.tok(410),jsonb_build_array(pg_temp.item(4)),2,'2001:db8::41'),
  '{"ok":true}'::jsonb,'TRANSFER v2: victim unseen for 73h -> ok without the secret');
select ok(not pg_temp.has_device(410) and pg_temp.token_owner(410)=pg_temp.rv_id(411),'TRANSFER v2: stale victim deleted, token moved');

-- 8. LEGACY TRANSFER (contract null / 1): M21 takeover, capped at 30 per IP hash per hour.
select is(pg_temp.reg2(420,repeat('V',42)||'Q',pg_temp.tok(420),jsonb_build_array(pg_temp.item(5)),null,'192.0.2.40'),'{"ok":true}'::jsonb,'LEGACY: victim A registered');
select is(pg_temp.reg2(422,repeat('V',42)||'Q',pg_temp.tok(422),jsonb_build_array(pg_temp.item(5)),1,'192.0.2.40'),'{"ok":true}'::jsonb,'LEGACY: victim B registered');
select is(pg_temp.reg2(421,repeat('A',43),pg_temp.tok(420),jsonb_build_array(pg_temp.item(5)),null,'192.0.2.42'),
  '{"ok":true}'::jsonb,'LEGACY: contract null takes the token over without a secret');
select is(pg_temp.reg2(423,repeat('A',43),pg_temp.tok(422),jsonb_build_array(pg_temp.item(5)),1,'192.0.2.42'),
  '{"ok":true}'::jsonb,'LEGACY: contract 1 takes the token over without a secret');
select ok(not pg_temp.has_device(420) and not pg_temp.has_device(422)
  and pg_temp.token_owner(420)=pg_temp.rv_id(421) and pg_temp.token_owner(422)=pg_temp.rv_id(423),
  'LEGACY: both victims deleted, tokens moved');
insert into private.push_ip_events(created_at,ip_hash,kind)
select clock_timestamp()-interval '15 minutes',pg_temp.iph('192.0.2.43'),'transfer' from generate_series(1,29);
select is(pg_temp.reg2(450,repeat('V',42)||'Q',pg_temp.tok(450),jsonb_build_array(pg_temp.item(5)),null,'192.0.2.40'),'{"ok":true}'::jsonb,'LEGACY: victim C registered');
select is(pg_temp.reg2(452,repeat('V',42)||'Q',pg_temp.tok(452),jsonb_build_array(pg_temp.item(5)),null,'192.0.2.40'),'{"ok":true}'::jsonb,'LEGACY: victim D registered');
select is(pg_temp.reg2(451,repeat('A',43),pg_temp.tok(450),jsonb_build_array(pg_temp.item(5)),null,'192.0.2.43'),
  '{"ok":true}'::jsonb,'LEGACY: 30th transfer from one IP ok');
insert into res values ('t31',pg_temp.reg2(453,repeat('A',43),pg_temp.tok(452),jsonb_build_array(pg_temp.item(5)),1,'192.0.2.43'));
select ok(pg_temp.is_quota(pg_temp.r('t31'),2600,2700),'LEGACY: 31st transfer from one IP -> quota (2600..2700)');
select ok(pg_temp.has_device(452) and pg_temp.token_owner(452)=pg_temp.rv_id(452) and not pg_temp.has_device(453),
  'LEGACY: the refused transfer left the victim unchanged');

-- 9. QUOTA SHAPE for every contract (the route maps it to 429).
insert into private.push_ip_events(created_at,ip_hash,kind)
select clock_timestamp()-interval '20 minutes',pg_temp.iph('192.0.2.51'),'device' from generate_series(1,150);
select ok(pg_temp.is_quota(pg_temp.dev(5000,'192.0.2.51',jsonb_build_array(pg_temp.item(5)),null),2300,2400),
  'QUOTA: contract null gets {ok:false, code:quota, retry_after_seconds}');
select ok(pg_temp.is_quota(pg_temp.dev(5001,'192.0.2.51',jsonb_build_array(pg_temp.item(5)),1),2300,2400),
  'QUOTA: contract 1 gets the same quota answer');
select ok(pg_temp.is_quota(pg_temp.dev(5002,'192.0.2.51',jsonb_build_array(pg_temp.item(5)),2),2300,2400),
  'QUOTA: contract 2 gets the same quota answer');

-- 10. RAW IP: only salted hashes are stored; a missing IP shares the 'unknown' bucket.
select is(pg_temp.dev(5100,null,jsonb_build_array(pg_temp.item(5))),'{"ok":true}'::jsonb,'RAW IP: registration without client_ip ok');
select ok(exists (select 1 from private.push_ip_events where ip_hash=pg_temp.iph('unknown') and kind='device'),
  'RAW IP: a missing client_ip is hashed as the shared unknown bucket');
select is((select array_agg(attname||' '||format_type(atttypid,atttypmod) order by attnum) from pg_attribute
  where attrelid='private.push_ip_events'::regclass and attnum>0 and not attisdropped),
  array['created_at timestamp with time zone','ip_hash bytea','kind text','tournament_id uuid','n integer'],
  'RAW IP: push_ip_events has no column that could hold the address');
select ok((select bool_and(octet_length(ip_hash)=32) and count(*)>0 from private.push_ip_events),
  'RAW IP: every stored ip_hash is a 32-byte digest');
select ok(not exists (
  select 1 from unnest(array['203.0.113.7','198.51.100.9','192.0.2.11','192.0.2.12','192.0.2.21','192.0.2.31','192.0.2.32',
    '192.0.2.40','2001:db8::41','192.0.2.42','192.0.2.43','192.0.2.51']) as ip,
  (select e::text as t from private.push_ip_events as e
   union all select d::text from public.push_devices as d
   union all select s::text from public.push_subscriptions as s
   union all select r::text from private.push_registration_events as r) as stored
  where strpos(stored.t,ip)>0 or strpos(stored.t,encode(convert_to(ip,'UTF8'),'hex'))>0),
  'RAW IP: no client_ip appears as text or bytes in any push table');

-- v1 is untouched and still callable.
select is(pg_temp.reg1(7000,jsonb_build_array(pg_temp.item(5))),
  '{"ok":true}'::jsonb,'V1: register_push_v1 still accepts a registration');

-- 6. HARD CAPS (last: they fill the device table): 20,000 per tournament, 50,000 devices.
insert into public.push_devices(install_id,secret_hash,expo_token)
select pg_temp.rv_id(100000+g),sha256('bulk'::bytea),'ExpoPushToken[bulk'||g||']' from generate_series(1,20000) as g;
insert into public.push_subscriptions(install_id,tournament_id,team_id)
select pg_temp.rv_id(100000+g),pg_temp.tid(6),null from generate_series(1,20000) as g;
insert into res values ('t20001',pg_temp.dev(6000,'192.0.2.61',jsonb_build_array(pg_temp.item(6))));
select ok(pg_temp.is_quota(pg_temp.r('t20001'),3600,3600) and not pg_temp.has_device(6000),
  'CAPS: 20,001st row in one tournament -> quota with retry 3600, nothing written');
insert into public.push_devices(install_id,secret_hash,expo_token)
select pg_temp.rv_id(200000+g),sha256('bulk'::bytea),'ExpoPushToken[bulk2-'||g||']'
from generate_series(1,49999-(select count(*)::int from public.push_devices)) as g;
select is(pg_temp.dev(6001,'192.0.2.62',jsonb_build_array(pg_temp.item(7))),'{"ok":true}'::jsonb,'CAPS: 50,000th device ok');
insert into res values ('d50001',pg_temp.dev(6002,'192.0.2.63',jsonb_build_array(pg_temp.item(7))));
select ok(pg_temp.is_quota(pg_temp.r('d50001'),3600,3600) and not pg_temp.has_device(6002),
  'CAPS: 50,001st device -> quota with retry 3600, nothing written');

select * from finish();
rollback;
