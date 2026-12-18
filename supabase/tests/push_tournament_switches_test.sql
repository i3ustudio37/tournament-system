begin;
select plan(54);
-- M21 (push B P4, web v1.22.0): per-tournament announcement switch.
-- Plan: docs/push-p4-tournament-switches-plan.md §3.2 item 1. The down -> up
-- round trip is supabase/tests/push_tournament_switches_rollback_test.sql.
-- KEEP THIS FILE: the recipient cases guard against a later migration
-- rewriting push_recipients_v1 from older text and dropping `s.announcements`.
-- Runs against the shared DB with M21 applied; everything rolls back:
--   printf 'create extension if not exists pgtap with schema extensions;\n' > /tmp/pgtap-prelude.sql
--   scripts/pgtap-rollback-run.sh /tmp/pgtap-prelude.sql supabase/tests/push_tournament_switches_test.sql
-- When M21 is not applied to the local DB, also pass
-- supabase/migrations/20261026090000_push_tournament_switches.sql right after
-- the prelude. Vault secrets are replaced transaction-locally; no HTTP sends.

create function pg_temp.sw_id(n integer) returns uuid language sql immutable as $$
  select ('f2100000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.tid(t integer) returns uuid language sql immutable as $$
  select pg_temp.sw_id(100+t);
$$;
create function pg_temp.team(t integer, n integer) returns uuid language sql immutable as $$
  select pg_temp.sw_id(10000+t*100+n);
$$;
-- One subscription item. ann = SQL NULL omits the key; jsonb 'null' sends JSON null.
create function pg_temp.item(t integer, team integer default null, ann jsonb default null) returns jsonb
language sql immutable as $$
  select jsonb_build_object('tournament_id',pg_temp.tid(t),
    'team_id',case when team is null then null else pg_temp.team(t,team) end)
    || case when ann is null then '{}'::jsonb else jsonb_build_object('announcements',ann) end;
$$;
-- register_push_v1 as anon, through the real gateway check. An exception
-- (for example 23505) comes back as {"error": sqlstate} instead of aborting.
create function pg_temp.reg(n integer, subs jsonb) returns jsonb language plpgsql as $$
declare result jsonb;
begin
  begin
    execute 'set local role anon';
    result := public.register_push_v1('tap-switch',pg_temp.sw_id(n),repeat('A',43),'ExpoPushToken[sw' || n || ']',subs);
    execute 'reset role';
  exception when others then
    execute 'reset role';
    return jsonb_build_object('error',sqlstate);
  end;
  return result;
end;
$$;
-- Stored subscriptions of one device, in a stable order.
create function pg_temp.subs_of(n integer) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_array(s.tournament_id,s.team_id,s.announcements)
    order by s.tournament_id, s.team_id nulls first),'[]'::jsonb)
  from public.push_subscriptions as s where s.install_id=pg_temp.sw_id(n);
$$;
create function pg_temp.claim(target uuid) returns void language plpgsql as $$
begin
  execute 'set local role service_role';
  perform public.claim_push_outbox_v1(target);
  execute 'reset role';
end;
$$;
create function pg_temp.recipients(target uuid) returns uuid[] language plpgsql as $$
declare ids uuid[];
begin
  execute 'set local role service_role';
  select coalesce(array_agg(r.install_id order by r.install_id),'{}') into ids from public.push_recipients_v1(target) as r;
  execute 'reset role'; return ids;
end;
$$;
create function pg_temp.announce(t integer, n integer) returns uuid language plpgsql as $$
declare outbox uuid;
begin
  insert into public.announcements(id,tournament_id,body,created_by) values (pg_temp.sw_id(700+n),pg_temp.tid(t),'Switch '||n,pg_temp.sw_id(1));
  insert into public.push_outbox(kind,tournament_id,announcement_id) values ('announcement',pg_temp.tid(t),pg_temp.sw_id(700+n))
  returning id into outbox;
  perform pg_temp.claim(outbox);
  return outbox;
end;
$$;
create function pg_temp.match_outbox(n integer, k text) returns uuid language plpgsql as $$
declare outbox uuid;
begin
  select id into outbox from public.push_outbox where match_id=pg_temp.sw_id(500+n) and kind=k;
  perform pg_temp.claim(outbox);
  return outbox;
end;
$$;
-- Payload of `teams(t)` team rows plus one null row per tournament 1..30.
create function pg_temp.payload(ann jsonb, small integer, big integer, big_until integer) returns jsonb
language sql immutable as $$
  select jsonb_agg(x.item order by x.t, x.n) from (
    select t, n, pg_temp.item(t,n,ann) as item
    from generate_series(1,30) as t cross join lateral generate_series(1,case when t<=big_until then big else small end) as n
    union all
    select t, 0, pg_temp.item(t,null,ann) from generate_series(1,30) as t) as x;
$$;

-- Fixtures: tournaments 1..32 published, 20 teams each. 31 has two matches.
delete from vault.secrets where name in ('push_gateway_secret','push_dispatch_secret','push_dispatch_url');
select vault.create_secret('tap-switch','push_gateway_secret');
insert into auth.users(id,email) values (pg_temp.sw_id(1),'push-switch@example.test');
insert into public.tournaments(id,owner_id,name,public_slug)
select pg_temp.tid(t),pg_temp.sw_id(1),'Switch '||t,'push-switch-tap-'||t from generate_series(1,32) as t;
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.sw_id(200+t),pg_temp.tid(t),'Open',1 from generate_series(1,32) as t;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.team(t,n),pg_temp.tid(t),pg_temp.sw_id(200+t),'Team '||n,n
from generate_series(1,32) as t cross join generate_series(1,20) as n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
  (pg_temp.sw_id(331),pg_temp.tid(31),pg_temp.sw_id(231),1,'Round robin','round_robin',
   '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.tid(31),pg_temp.sw_id(231),pg_temp.sw_id(331),pg_temp.team(31,n),1,n from generate_series(1,2) as n;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id)
select pg_temp.sw_id(500+n),pg_temp.tid(31),pg_temp.sw_id(231),pg_temp.sw_id(331),'rr:g1:r1:m'||n,1,1,pg_temp.team(31,1),pg_temp.team(31,2)
from generate_series(1,2) as n;
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where owner_id=pg_temp.sw_id(1);
set local session_replication_role=origin;

-- SCHEMA: new column; both RPC signatures unchanged (no new overload).
select is((select format_type(a.atttypid,a.atttypmod)||'|'||a.attnotnull||'|'||pg_get_expr(d.adbin,d.adrelid)
  from pg_attribute as a join pg_attrdef as d on d.adrelid=a.attrelid and d.adnum=a.attnum
  where a.attrelid='public.push_subscriptions'::regclass and a.attname='announcements' and not a.attisdropped),
  'boolean|true|true','SCHEMA: announcements boolean not null default true');
select is((select array_agg(n.nspname||'.'||p.proname||'('||oidvectortypes(p.proargtypes)||') -> '||pg_get_function_result(p.oid))
  from pg_proc as p join pg_namespace as n on n.oid=p.pronamespace where p.proname='register_push_v1'),
  array['public.register_push_v1(text, uuid, text, text, jsonb) -> jsonb'],'SCHEMA: register_push_v1 signature unchanged, one overload');
select is((select array_agg(n.nspname||'.'||p.proname||'('||oidvectortypes(p.proargtypes)||') -> '||pg_get_function_result(p.oid))
  from pg_proc as p join pg_namespace as n on n.oid=p.pronamespace where p.proname='push_recipients_v1'),
  array['public.push_recipients_v1(uuid, uuid, integer) -> TABLE(install_id uuid, expo_token text, team_ids uuid[])'],
  'SCHEMA: push_recipients_v1 signature unchanged, one overload');

-- ACL: EXECUTE identical to before M21; no table or column access for clients.
select is((select array_agg(grantee::regrole::text||':'||privilege_type order by grantee::regrole::text)
  from pg_proc as p, aclexplode(p.proacl) where p.oid='public.register_push_v1(text,uuid,text,text,jsonb)'::regprocedure),
  array['anon:EXECUTE','postgres:EXECUTE'],'ACL: register_push_v1 EXECUTE is anon + postgres only (as before M21)');
select is((select array_agg(grantee::regrole::text||':'||privilege_type order by grantee::regrole::text)
  from pg_proc as p, aclexplode(p.proacl) where p.oid='public.push_recipients_v1(uuid,uuid,integer)'::regprocedure),
  array['postgres:EXECUTE','service_role:EXECUTE'],'ACL: push_recipients_v1 EXECUTE is postgres + service_role only (as before M21)');
select ok((select bool_and(prosecdef and proconfig=array['search_path=""'] and pg_get_userbyid(proowner)='postgres')
  from pg_proc where oid in ('public.register_push_v1(text,uuid,text,text,jsonb)'::regprocedure,
    'public.push_recipients_v1(uuid,uuid,integer)'::regprocedure)),
  'ACL: both RPCs SECURITY DEFINER, empty search_path, owned by postgres');
select ok(not has_table_privilege(r,'public.push_subscriptions','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  and not has_any_column_privilege(r,'public.push_subscriptions','SELECT,INSERT,UPDATE,REFERENCES'),
  'ACL: '||r||' has no table or column privilege on push_subscriptions')
from unnest(array['anon','authenticated']) as r;
select is((select count(*)::int from pg_attribute where attrelid='public.push_subscriptions'::regclass and attacl is not null),
  0,'ACL: push_subscriptions has no column-level grants');
select is((select count(*)::int from unnest(array['anon','authenticated']) as r
  cross join unnest(array['SELECT','INSERT','UPDATE','REFERENCES']) as priv
  where has_column_privilege(r,'public.push_subscriptions','announcements',priv)),
  0,'ACL: announcements column not readable or writable by anon/authenticated');

-- STORE: omitted -> true, false -> false, re-registration replaces the value.
select is(pg_temp.reg(1,jsonb_build_array(pg_temp.item(1,1),pg_temp.item(2))),'{"ok":true}'::jsonb,'STORE: omitted field accepted');
select is(pg_temp.subs_of(1),jsonb_build_array(jsonb_build_array(pg_temp.tid(1),pg_temp.team(1,1),true),
  jsonb_build_array(pg_temp.tid(2),null,true)),'STORE: omitted field stored as true');
select is(pg_temp.reg(2,jsonb_build_array(pg_temp.item(1,1,'false'),pg_temp.item(1,null,'false'),pg_temp.item(2,null,'true'))),
  '{"ok":true}'::jsonb,'STORE: explicit false and true accepted');
select is(pg_temp.subs_of(2),jsonb_build_array(jsonb_build_array(pg_temp.tid(1),null,false),
  jsonb_build_array(pg_temp.tid(1),pg_temp.team(1,1),false),jsonb_build_array(pg_temp.tid(2),null,true)),
  'STORE: false stored as false, true as true, per tournament');
select is(pg_temp.reg(2,jsonb_build_array(pg_temp.item(1,1))),'{"ok":true}'::jsonb,'STORE: re-registration without the field accepted');
select is(pg_temp.subs_of(2),jsonb_build_array(jsonb_build_array(pg_temp.tid(1),pg_temp.team(1,1),true)),
  'STORE: re-registration replaces the list and the stored value');

-- REJECT: bad values and mixed values return the existing rejected jsonb (no
-- raise, no 23505) and leave the device's subscriptions untouched.
select is(pg_temp.reg(3,jsonb_build_array(pg_temp.item(1,1,'false'),pg_temp.item(1,null,'false'),pg_temp.item(2))),
  '{"ok":true}'::jsonb,'REJECT: baseline registration');
create temporary table baseline as select pg_temp.subs_of(3) as subs;
create temporary table bad(label text, subs jsonb, ord integer);
insert into bad values
  ('string "false"',jsonb_build_array(pg_temp.item(1,1,'"false"')),1),
  ('number 0',jsonb_build_array(pg_temp.item(1,1,'0')),2),
  ('number 1',jsonb_build_array(pg_temp.item(1,1,'1')),3),
  ('JSON null',jsonb_build_array(pg_temp.item(1,1,'null')),4),
  ('mixed false/omitted in one tournament',jsonb_build_array(pg_temp.item(1,1,'false'),pg_temp.item(1,2)),5),
  ('mixed true/false in one tournament',jsonb_build_array(pg_temp.item(1,1,'true'),pg_temp.item(1,null,'false')),6),
  ('mixed values, ids differ only in case',jsonb_build_array(pg_temp.item(1,1,'false'),
    jsonb_build_object('tournament_id',upper(pg_temp.tid(1)::text),'team_id',pg_temp.team(1,2))),7),
  ('same team, ids differ only in case (23505 path)',jsonb_build_array(pg_temp.item(1,1,'false'),
    jsonb_build_object('tournament_id',upper(pg_temp.tid(1)::text),'team_id',upper(pg_temp.team(1,1)::text))),8);
create temporary table bad_results as
  select label, ord, pg_temp.reg(3,subs) as result, pg_temp.subs_of(3) as after from bad;
select is(result,'{"ok":false,"code":"rejected"}'::jsonb,'REJECT: '||label||' returns rejected') from bad_results order by ord;
select is(after,(select subs from baseline),'REJECT: '||label||' leaves subscriptions unchanged') from bad_results order by ord;
select is(pg_temp.reg(3,jsonb_build_array(pg_temp.item(1,1,'false'),
    jsonb_build_object('tournament_id',upper(pg_temp.tid(1)::text),'team_id',upper(pg_temp.team(1,1)::text),'announcements',false))),
  '{"ok":true}'::jsonb,'REJECT control: same value, ids differ only in case -> accepted');
select is(pg_temp.subs_of(3),jsonb_build_array(jsonb_build_array(pg_temp.tid(1),pg_temp.team(1,1),false)),
  'REJECT control: case-only duplicates deduplicated to one row');

-- SIZE: server limits (65,536 bytes, 630 rows) unchanged.
create temporary table sizes as select label, payload, octet_length(payload::text) as bytes from (values
  ('new',pg_temp.payload('false',15,16,10)),
  ('old',pg_temp.payload(null,18,19,10)),
  ('over',pg_temp.payload('false',15,16,20))) as v(label,payload);
select is(jsonb_array_length(payload),490,'SIZE: 460 teams + 30 null rows, all false') from sizes where label='new';
select ok(bytes<=65536,'SIZE: 460 + 30 all-false payload is '||bytes||' bytes (<= 65536)') from sizes where label='new';
select is(pg_temp.reg(10,(select payload from sizes where label='new')),'{"ok":true}'::jsonb,'SIZE: 460 + 30 all-false accepted');
select is((select count(*)::int||'|'||bool_and(not announcements) from public.push_subscriptions where install_id=pg_temp.sw_id(10)),
  '490|true','SIZE: 490 rows stored, all false');
select is(jsonb_array_length(payload),580,'SIZE: old format 550 teams + 30 null rows') from sizes where label='old';
select ok(bytes<=65536,'SIZE: old-format 550 + 30 payload is '||bytes||' bytes (<= 65536)') from sizes where label='old';
select is(pg_temp.reg(11,(select payload from sizes where label='old')),'{"ok":true}'::jsonb,'SIZE: old format 550 + 30 accepted');
select is((select count(*)::int||'|'||bool_and(announcements) from public.push_subscriptions where install_id=pg_temp.sw_id(11)),
  '580|true','SIZE: 580 rows stored, all true');
select ok(bytes>65536,'SIZE: 470 + 30 all-false payload is '||bytes||' bytes (> 65536)') from sizes where label='over';
select is(pg_temp.reg(12,(select payload from sizes where label='over')),'{"ok":false,"code":"rejected"}'::jsonb,
  'SIZE: 470 + 30 all-false still rejected by the unchanged byte limit');

-- RECIPIENTS: A has announcements off for 31 (on for 32); B on for 31.
select is(pg_temp.reg(820,jsonb_build_array(pg_temp.item(31,1,'false'),pg_temp.item(31,null,'false'),pg_temp.item(32))),
  '{"ok":true}'::jsonb,'RECIPIENTS: device A registered (31 off, 32 on)');
select is(pg_temp.reg(821,jsonb_build_array(pg_temp.item(31,1),pg_temp.item(31))),
  '{"ok":true}'::jsonb,'RECIPIENTS: device B registered (31 on)');
select is(pg_temp.recipients(pg_temp.announce(31,1)),array[pg_temp.sw_id(821)],'RECIPIENTS: announcement in 31 goes to B only');
select is(pg_temp.recipients(pg_temp.announce(32,2)),array[pg_temp.sw_id(820)],'RECIPIENTS: announcement in 32 goes to A (per-tournament switch)');
update public.matches set status='playing' where id in (pg_temp.sw_id(501),pg_temp.sw_id(502));
select is(pg_temp.recipients(pg_temp.match_outbox(1,'match_started')),array[pg_temp.sw_id(820),pg_temp.sw_id(821)],
  'RECIPIENTS: match_started goes to both A and B');
update public.matches set status='done',score_a=13,score_b=7 where id=pg_temp.sw_id(502);
select is(pg_temp.recipients(pg_temp.match_outbox(2,'match_result')),array[pg_temp.sw_id(820),pg_temp.sw_id(821)],
  'RECIPIENTS: match_result goes to both A and B');
select is((select r.team_ids from public.push_recipients_v1((select id from public.push_outbox where match_id=pg_temp.sw_id(502)
    and kind='match_result')) as r where r.install_id=pg_temp.sw_id(820)),array[pg_temp.team(31,1)],
  'RECIPIENTS: announcements=false does not change team_ids for match pushes');
select is((select r.team_ids from public.push_recipients_v1(pg_temp.sw_id(0)) as r limit 1),null,
  'RECIPIENTS: unknown outbox id returns no rows');
select is(pg_temp.recipients(pg_temp.announce(31,3)),array[pg_temp.sw_id(821)],
  'RECIPIENTS: a second announcement in 31 still skips A');

select * from finish();
rollback;
