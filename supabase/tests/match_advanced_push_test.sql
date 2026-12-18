begin;
select plan(219);
-- M23 (push B P5b, web v1.24.0): next match notifications ('match_advanced').
-- Plan: docs/push-p5b-next-match-plan.md §3.7 items 2-7.
-- The down -> up check is supabase/tests/match_advanced_rollback_test.sql and
-- the two-transaction limit check is supabase/tests/match_advanced_concurrency.sh.
-- Runs against a local test DB with W7 applied; everything rolls back:
--   printf 'create extension if not exists pgtap with schema extensions;\n' > $TMPDIR/pgtap-prelude.sql
--   scripts/pgtap-rollback-run.sh $TMPDIR/pgtap-prelude.sql supabase/tests/match_advanced_push_test.sql
-- now() is fixed inside the transaction, so "time passes" is simulated by
-- moving created_at / not_before back.
--
-- Tournaments: 1 apply/override/revert (real RPCs, lock probe), 2 redraw,
-- 3 score correction, 4 direct slot writes, 5 private, 6 unpublished,
-- 7 per-team limit, 8 per-tournament limit, 9 Swiss reserved round (UPDATE path),
-- 10 Swiss new round (INSERT path).

create function pg_temp.ma_id(n integer) returns uuid language sql immutable as $$
  select ('f2300000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.tid(t integer) returns uuid language sql immutable as $$ select pg_temp.ma_id(100+t); $$;
create function pg_temp.did(t integer) returns uuid language sql immutable as $$ select pg_temp.ma_id(200+t); $$;
create function pg_temp.sid(t integer, s integer) returns uuid language sql immutable as $$ select pg_temp.ma_id(300+t*10+s); $$;
create function pg_temp.mid(t integer, k integer) returns uuid language sql immutable as $$
  select pg_temp.ma_id(1000+t*100+k);
$$;
create function pg_temp.team(t integer, n integer) returns uuid language sql immutable as $$
  select pg_temp.ma_id(10000+t*100+n);
$$;
create function pg_temp.dev(t integer, n integer) returns uuid language sql immutable as $$
  select pg_temp.ma_id(90000+t*100+n);
$$;
-- The team number n back from a team id (team(t,n)).
create function pg_temp.team_no(id uuid) returns integer language sql immutable as $$
  select (right(id::text,12)::integer - 10000) % 100;
$$;
-- The test event day: Taipei today + 30 (so no seeded time is in the past).
create function pg_temp.day() returns date language sql stable as $$
  select (now() at time zone 'Asia/Taipei')::date + 30;
$$;
create function pg_temp.at(h integer, mi integer) returns timestamptz language sql stable as $$
  select (pg_temp.day()::timestamp + make_interval(hours=>h, mins=>mi)) at time zone 'Asia/Taipei';
$$;
create function pg_temp.today_start() returns timestamptz language sql stable as $$
  select ((now() at time zone 'Asia/Taipei')::date)::timestamp at time zone 'Asia/Taipei';
$$;
create function pg_temp.begin_request(p_user_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',p_user_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_user_id,'role','authenticated')::text,true);
  perform set_config('private.schedule_revision_markers','',true);
end;
$$;
create function pg_temp.request() returns void language sql as $$ select pg_temp.begin_request(pg_temp.ma_id(1)); $$;
-- A direct slot write (as the table owner, organiser claims set).
create function pg_temp.set_slots(t integer, k integer, a integer, b integer) returns void language plpgsql as $$
begin
  perform pg_temp.request();
  update public.matches set team_a_id=pg_temp.team(t,a), team_b_id=pg_temp.team(t,b) where id=pg_temp.mid(t,k);
end;
$$;
-- Team numbers of every match_advanced row of one match (any status), sorted.
create function pg_temp.adv(t integer, k integer) returns integer[] language sql stable as $$
  select coalesce(array_agg(pg_temp.team_no(o.team_id) order by pg_temp.team_no(o.team_id)),'{}')
  from public.push_outbox as o where o.match_id=pg_temp.mid(t,k) and o.kind='match_advanced';
$$;
create function pg_temp.open_adv(t integer, k integer, n integer) returns public.push_outbox language sql stable as $$
  select o from public.push_outbox as o where o.match_id=pg_temp.mid(t,k) and o.team_id=pg_temp.team(t,n)
    and o.kind='match_advanced' and o.claimed_at is null and o.sent_at is null;
$$;
create function pg_temp.open_id(t integer, k integer, n integer) returns uuid language sql stable as $$
  select (pg_temp.open_adv(t,k,n)).id;
$$;
-- Simulate "time passed": the open row becomes due.
create function pg_temp.make_due(target uuid) returns void language sql as $$
  update public.push_outbox set created_at=now()-interval '3 minutes', not_before=now()-interval '1 minute' where id=target;
$$;
create function pg_temp.claim(target uuid) returns integer language plpgsql as $$
declare n integer;
begin
  execute 'set local role service_role';
  select count(*)::int into n from public.claim_push_outbox_v1(target);
  execute 'reset role'; return n;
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
create function pg_temp.recipient_teams(target uuid) returns text language plpgsql as $$
declare value text;
begin
  execute 'set local role service_role';
  select string_agg(r.team_ids::text,';' order by r.install_id) into value from public.push_recipients_v1(target) as r;
  execute 'reset role'; return value;
end;
$$;
create function pg_temp.message(target uuid) returns jsonb language plpgsql as $$
declare msg jsonb;
begin
  execute 'set local role service_role';
  select to_jsonb(r) into msg from public.push_message_v1(target) as r;
  execute 'reset role'; return msg;
end;
$$;
-- The decision-carrying message fields as one string (team numbers, not ids).
create function pg_temp.msg_shape(target uuid) returns text language sql as $$
  select m->>'kind'||'|'||coalesce(m->>'round_no','-')||'|'||coalesce(m->>'court_no','-')||'|'
    ||coalesce(pg_temp.team_no((m->>'team_a_id')::uuid)::text,'-')||':'||coalesce(m->>'team_a_name','-')||'|'
    ||coalesce(pg_temp.team_no((m->>'team_b_id')::uuid)::text,'-')||':'||coalesce(m->>'team_b_name','-')||'|'
    ||coalesce(pg_temp.team_no((m->>'subject_team_id')::uuid)::text,'-')
  from (select pg_temp.message(target) as m) as x;
$$;
create function pg_temp.as_role_call(r text, sql text) returns text language plpgsql as $$
begin
  execute format('set local role %I', r);
  execute sql;
  execute 'reset role';
  return 'ok';
exception when others then
  execute 'reset role';
  return 'error ' || sqlstate;
end;
$$;
create function pg_temp.posts(target uuid) returns integer language sql stable as $$
  select count(*)::int from net.http_request_queue
  where convert_from(body,'UTF8')::jsonb = jsonb_build_object('id',target);
$$;
create function pg_temp.bad_row(sql text) returns text language plpgsql as $$
begin
  execute sql; return 'inserted';
exception when check_violation then return 'check';
end;
$$;
-- Is the tournament advisory lock (private.lock_owned_tournament key) held by
-- this backend? Transaction locks stay until the end of the test transaction.
create function pg_temp.holds_lock(p_id uuid) returns boolean language sql stable as $$
  select exists (
    select 1 from pg_catalog.pg_locks as held,
      lateral (select pg_catalog.hashtextextended(p_id::text, 684033561924879125::bigint) as key) as k
    where held.locktype='advisory' and held.pid=pg_catalog.pg_backend_pid() and held.granted
      and held.objsubid=1 and held.classid::bigint=((k.key >> 32) & 4294967295)
      and held.objid::bigint=(k.key & 4294967295));
$$;

delete from vault.secrets where name in ('push_dispatch_secret','push_dispatch_url');
insert into auth.users(id,email) values
  (pg_temp.ma_id(1),'match-advanced-owner@example.test'),
  (pg_temp.ma_id(2),'match-advanced-other@example.test');

-- Direct-write tournaments 4-8 ---------------------------------------------------
create temporary table direct_fixture(t integer, teams integer);
insert into direct_fixture values (4,50),(5,2),(6,2),(7,5),(8,40);
insert into public.tournaments(id,owner_id,name,public_slug)
select pg_temp.tid(t),pg_temp.ma_id(1),'Advanced '||t,'match-advanced-tap-'||t from direct_fixture;
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.did(t),pg_temp.tid(t),'Open',1 from direct_fixture;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.sid(t,1),pg_temp.tid(t),pg_temp.did(t),1,'Final','single_elim',
  '{"format":"single_elim","placementScope":4,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'
from direct_fixture;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.team(f.t,n),pg_temp.tid(f.t),pg_temp.did(f.t),'隊'||f.t||'-'||n,n
from direct_fixture as f cross join lateral generate_series(1,f.teams) as n;
-- Matches: (t, k, key, a, b, court, time, status, scores).
create temporary table direct_matches(t integer, k integer, match_key text, a integer, b integer,
  court integer, at_time timestamptz, status public.match_status, score_a integer, score_b integer);
insert into direct_matches values
  (4,1,'se:r2:m1',null,null,1,pg_temp.at(10,0),'pending',null,null),
  (4,2,'de:w:r2:m1',null,null,1,pg_temp.at(10,0),'pending',null,null),
  (4,3,'gde:g1:w:r2:m1',null,null,1,pg_temp.at(10,0),'pending',null,null),
  (4,4,'pl:p3-4',null,null,2,pg_temp.at(10,0),'pending',null,null),
  (4,5,'rr:g1:r1:m5',null,null,1,pg_temp.at(10,0),'pending',null,null),
  (4,6,'swiss:r2:m1',null,null,1,pg_temp.at(10,0),'pending',null,null),
  (4,7,'xx:r1:m1',null,null,1,pg_temp.at(10,0),'pending',null,null),
  (4,8,'sex:r1:m1',null,null,1,pg_temp.at(10,0),'pending',null,null),
  (4,9,'se:r1:m9',8,null,1,pg_temp.at(10,0),'playing',null,null),
  (4,10,'se:r1:m10',8,9,1,pg_temp.at(10,0),'done',13,7),
  (4,11,'se:r3:m1',10,11,1,pg_temp.at(10,0),'pending',null,null),
  (4,12,'se:r3:m2',12,13,1,pg_temp.at(10,0),'pending',null,null),
  (4,13,'se:r3:m3',14,null,1,pg_temp.at(10,0),'pending',null,null),
  (4,14,'se:r3:m4',15,16,1,pg_temp.at(10,0),'pending',null,null),
  (4,15,'se:r3:m5',17,null,1,pg_temp.at(10,0),'pending',null,null),
  (4,16,'se:r3:m6',19,20,1,pg_temp.at(10,0),'pending',null,null),
  (4,20,'se:r4:m1',null,null,null,null,'pending',null,null),
  (4,21,'se:r4:m2',null,null,2,null,'pending',null,null),
  (4,22,'se:r4:m3',null,null,null,pg_temp.at(11,0),'pending',null,null),
  (4,23,'se:r4:m4',25,null,1,pg_temp.at(11,0),'pending',null,null),
  (4,24,'se:r4:m5',28,null,1,pg_temp.at(11,0),'pending',null,null),
  (4,25,'se:r4:m6',30,null,1,pg_temp.at(11,0),'pending',null,null),
  (4,30,'se:r5:m1',null,null,1,pg_temp.at(12,0),'pending',null,null),
  (4,40,'se:r6:m1',41,42,1,now()-interval '1 hour','pending',null,null),
  (5,1,'se:r2:m1',null,null,1,pg_temp.at(10,0),'pending',null,null),
  (6,1,'se:r2:m1',null,null,1,pg_temp.at(10,0),'pending',null,null),
  (7,1,'se:r2:m1',null,null,1,pg_temp.at(10,0),'pending',null,null),
  (7,2,'se:r2:m2',null,null,1,pg_temp.at(10,0),'pending',null,null),
  (7,20,'se:r9:m1',null,null,1,pg_temp.at(10,0),'pending',null,null),
  (8,1,'se:r2:m1',null,null,1,pg_temp.at(10,0),'pending',null,null),
  (8,2,'se:r2:m2',null,null,1,pg_temp.at(10,0),'pending',null,null),
  (8,20,'se:r9:m1',null,null,1,pg_temp.at(10,0),'pending',null,null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,
  team_a_id,team_b_id,court_no,scheduled_at,exact_time,status,score_a,score_b)
select pg_temp.mid(t,k),pg_temp.tid(t),pg_temp.did(t),pg_temp.sid(t,1),match_key,
  coalesce(nullif(substring(match_key from ':r([0-9]+)'),''),'1')::integer,
  pg_temp.team(t,a),pg_temp.team(t,b),court,at_time,true,status,score_a,score_b
from direct_matches;
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where id in (select pg_temp.tid(t) from direct_fixture);
update public.tournaments set is_public=false where id=pg_temp.tid(5);
update public.tournaments set published_at=null where id=pg_temp.tid(6);
set local session_replication_role=origin;
-- One device per team of tournament 4 following that team, plus one device
-- following tournament 4 without a team.
insert into public.push_devices(install_id,secret_hash,expo_token)
select pg_temp.dev(4,n),sha256(convert_to(repeat('A',43),'UTF8')),'ExpoPushToken[ma-4-'||n||']'
from generate_series(1,50) as n
union all select pg_temp.dev(4,99),sha256(convert_to(repeat('A',43),'UTF8')),'ExpoPushToken[ma-4-99]';
insert into public.push_subscriptions(install_id,tournament_id,team_id)
select pg_temp.dev(4,n),pg_temp.tid(4),pg_temp.team(4,n) from generate_series(1,50) as n
union all select pg_temp.dev(4,99),pg_temp.tid(4),null;

-- SCHEMA (§3.2) -------------------------------------------------------------------
select is((select data_type||':'||is_nullable from information_schema.columns
  where table_schema='public' and table_name='push_outbox' and column_name='team_id'),'uuid:YES',
  'SCHEMA: push_outbox.team_id uuid, nullable');
select is((select pg_get_constraintdef(oid) from pg_constraint where conname='push_outbox_team_fkey'),
  'FOREIGN KEY (tournament_id, team_id) REFERENCES teams(tournament_id, id) ON DELETE CASCADE',
  'SCHEMA: team_id belongs to the row''s tournament and cascades with the team');
select ok((select pg_get_constraintdef(oid) like '%''match_advanced''%' from pg_constraint
  where conrelid='public.push_outbox'::regclass and conname='push_outbox_kind_allowed_check'),'CHECK: match_advanced is an allowed kind');
select is((select indexdef from pg_indexes where indexname='push_outbox_match_advanced_open_idx'),
  'CREATE UNIQUE INDEX push_outbox_match_advanced_open_idx ON public.push_outbox USING btree (match_id, team_id) WHERE ((kind = ''match_advanced''::text) AND (claimed_at IS NULL) AND (sent_at IS NULL))',
  'INDEX: one open match_advanced row per (match, team)');
select is((select indexdef from pg_indexes where indexname='push_outbox_team_idx'),
  'CREATE INDEX push_outbox_team_idx ON public.push_outbox USING btree (tournament_id, team_id, created_at) WHERE (team_id IS NOT NULL)',
  'INDEX: per-team limit / FK index');
select is(pg_temp.bad_row(format($f$insert into public.push_outbox(kind,tournament_id,match_id,not_before) values ('match_advanced',%L,%L,now())$f$,
  pg_temp.tid(4),pg_temp.mid(4,30))),'check','CHECK: match_advanced needs team_id');
select is(pg_temp.bad_row(format($f$insert into public.push_outbox(kind,tournament_id,match_id,team_id) values ('match_advanced',%L,%L,%L)$f$,
  pg_temp.tid(4),pg_temp.mid(4,30),pg_temp.team(4,1))),'check','CHECK: match_advanced needs not_before');
select is(pg_temp.bad_row(format($f$insert into public.push_outbox(kind,tournament_id,team_id,not_before) values ('match_advanced',%L,%L,now())$f$,
  pg_temp.tid(4),pg_temp.team(4,1))),'check','CHECK: match_advanced needs a match');
select is(pg_temp.bad_row(format($f$insert into public.push_outbox(kind,tournament_id,match_id,team_id,not_before,prev_court_no)
  values ('match_advanced',%L,%L,%L,now(),1)$f$,pg_temp.tid(4),pg_temp.mid(4,30),pg_temp.team(4,1))),'check',
  'CHECK: match_advanced carries no prev_court_no');
select is(pg_temp.bad_row(format($f$insert into public.push_outbox(kind,tournament_id,match_id,team_id,not_before,prev_scheduled_at)
  values ('match_advanced',%L,%L,%L,now(),now())$f$,pg_temp.tid(4),pg_temp.mid(4,30),pg_temp.team(4,1))),'check',
  'CHECK: match_advanced carries no prev_scheduled_at');
select is(pg_temp.bad_row(format($f$insert into public.push_outbox(kind,tournament_id,match_id,team_id,not_before,announcement_id)
  values ('match_advanced',%L,%L,%L,now(),gen_random_uuid())$f$,pg_temp.tid(4),pg_temp.mid(4,30),pg_temp.team(4,1))),'check',
  'CHECK: match_advanced carries no announcement');
select is(pg_temp.bad_row(format($f$insert into public.push_outbox(kind,tournament_id,match_id,team_id,not_before) values ('match_changed',%L,%L,%L,now())$f$,
  pg_temp.tid(4),pg_temp.mid(4,30),pg_temp.team(4,1))),'check','CHECK: match_changed carries no team_id');
select is(pg_temp.bad_row(format($f$insert into public.push_outbox(kind,tournament_id,match_id,team_id) values ('match_started',%L,%L,%L)$f$,
  pg_temp.tid(4),pg_temp.mid(4,30),pg_temp.team(4,1))),'check','CHECK: match_started carries no team_id');
select is(pg_temp.bad_row(format($f$insert into public.push_outbox(kind,tournament_id,match_id,team_id) values ('match_result',%L,%L,%L)$f$,
  pg_temp.tid(4),pg_temp.mid(4,30),pg_temp.team(4,1))),'check','CHECK: match_result carries no team_id');
select is(pg_temp.bad_row(format($f$insert into public.push_outbox(kind,tournament_id,announcement_id,team_id) values ('announcement',%L,gen_random_uuid(),%L)$f$,
  pg_temp.tid(4),pg_temp.team(4,1))),'check','CHECK: announcement carries no team_id');
select throws_ok(format($f$insert into public.push_outbox(kind,tournament_id,match_id,team_id,not_before) values ('match_advanced',%L,%L,%L,now())$f$,
  pg_temp.tid(4),pg_temp.mid(4,30),pg_temp.team(5,1)),'23503',null,'FK: team_id must be a team of the same tournament');
insert into public.push_outbox(kind,tournament_id,match_id,team_id,not_before,sent_at)
values ('match_advanced',pg_temp.tid(4),pg_temp.mid(4,30),pg_temp.team(4,50),now(),now());
-- Published tournaments refuse team deletes; unpublish for the cascade check only.
set local session_replication_role=replica;
update public.tournaments set published_at=null where id=pg_temp.tid(4);
set local session_replication_role=origin;
delete from public.teams where id=pg_temp.team(4,50);
set local session_replication_role=replica;
update public.tournaments set published_at=now() where id=pg_temp.tid(4);
set local session_replication_role=origin;
select is((select count(*)::int from public.push_outbox where team_id=pg_temp.team(4,50)),0,'FK: deleting the team deletes its rows');
select is((select pg_get_triggerdef(oid) from pg_trigger where tgname='matches_enqueue_advanced_push'),
  'CREATE TRIGGER matches_enqueue_advanced_push AFTER UPDATE OF team_a_id, team_b_id ON public.matches FOR EACH ROW WHEN ((((old.team_a_id IS DISTINCT FROM new.team_a_id) OR (old.team_b_id IS DISTINCT FROM new.team_b_id)) AND (new.status = ''pending''::match_status) AND (new.match_key ~ ''^(se|de|gde|pl):''::text) AND (new.team_a_id IS DISTINCT FROM new.team_b_id))) EXECUTE FUNCTION private.enqueue_match_advanced_push_v1()',
  'TRIGGER: M23 retains its original AFTER UPDATE and allow-list WHEN clause');
select is((select count(*)::int from pg_trigger where tgrelid='public.matches'::regclass
  and tgfoid='private.enqueue_match_advanced_push_v1()'::regprocedure),1,'TRIGGER: M23 enqueue keeps its single trigger');
select is((select array_agg(tgname::text order by tgname) from pg_trigger
  where tgrelid='public.matches'::regclass and not tgisinternal and tgenabled='O'
    and tgfoid=to_regprocedure('private.enqueue_swiss_match_advanced_push_v1()')),
  array['matches_enqueue_swiss_advanced_push_insert','matches_enqueue_swiss_advanced_push_update'],
  'TRIGGER W7: the Swiss enqueue function has two enabled matches triggers');

-- ENQUEUE: allow-list prefixes and candidates (§3.3) ------------------------------
select pg_temp.set_slots(4,1,1,null);
select is(pg_temp.adv(4,1),array[1],'ENQUEUE se: a team entering an empty match gets a row');
select is((select (r).not_before=now()+interval '2 minutes' and (r).created_at>=now() and (r).tournament_id=pg_temp.tid(4)
  and (r).dispatch_posts=0 and (r).attempts=0 from (select pg_temp.open_adv(4,1,1) as r) as x),true,
  'ENQUEUE: not_before = now()+2min, nothing claimed or posted');
select pg_temp.set_slots(4,1,1,2);
select is(pg_temp.adv(4,1),array[1,2],'ENQUEUE (Q2=A): the arriving team and the team already there; still one row each');
select pg_temp.set_slots(4,2,4,null);
select is(pg_temp.adv(4,2),array[4],'ENQUEUE de: allowed');
select pg_temp.set_slots(4,3,5,null);
select is(pg_temp.adv(4,3),array[5],'ENQUEUE gde: allowed');
select pg_temp.set_slots(4,4,null,6);
select is(pg_temp.adv(4,4),array[6],'ENQUEUE pl: allowed (slot B)');
select pg_temp.set_slots(4,5,7,8);
select is(pg_temp.adv(4,5),'{}'::integer[],'EXCLUDE rr: never enqueues');
select pg_temp.set_slots(4,6,7,8);
select is(pg_temp.adv(4,6),array[7,8],'ENQUEUE swiss r2: filling a scheduled pairing queues both teams');
select pg_temp.set_slots(4,7,7,null);
select is(pg_temp.adv(4,7),'{}'::integer[],'EXCLUDE unknown prefix xx: never enqueues');
select pg_temp.set_slots(4,8,7,null);
select is(pg_temp.adv(4,8),'{}'::integer[],'EXCLUDE sex: (prefix needs the colon) never enqueues');
select pg_temp.set_slots(4,9,8,9);
select is(pg_temp.adv(4,9),'{}'::integer[],'EXCLUDE playing match never enqueues');
select pg_temp.set_slots(4,10,8,10);
select is(pg_temp.adv(4,10),'{}'::integer[],'EXCLUDE done match never enqueues');
select pg_temp.set_slots(4,11,11,10);
select is(pg_temp.adv(4,11),'{}'::integer[],'EXCLUDE A/B swap inside the match never enqueues');
select pg_temp.set_slots(4,12,12,13);
select pg_temp.request();
update public.matches set court_no=2 where id=pg_temp.mid(4,12);
select is(pg_temp.adv(4,12),'{}'::integer[],'EXCLUDE old = new and non-slot updates never enqueue');
select throws_ok($$select pg_temp.set_slots(4,13,14,14)$$,'23514',null,
  'EXCLUDE same team in both slots is rejected by matches_distinct_teams (the trigger never sees it)');
select is(pg_temp.adv(4,13),'{}'::integer[],'EXCLUDE same team: no row');
select pg_temp.set_slots(4,14,15,null);
select is(pg_temp.adv(4,14),'{}'::integer[],'EXCLUDE clearing a slot never enqueues');
select pg_temp.set_slots(4,14,null,null);
select is(pg_temp.adv(4,14),'{}'::integer[],'EXCLUDE clearing both slots never enqueues');
select pg_temp.set_slots(4,15,18,17);
select is(pg_temp.adv(4,15),array[17,18],'ENQUEUE: present team moved to slot B with a new opponent, both get a row');
select pg_temp.set_slots(4,16,19,21);
select is(pg_temp.adv(4,16),array[19,21],'ENQUEUE: opponent replaced -> new opponent and the team still there; the replaced team gets none');

-- DEBOUNCE (§3.3) ------------------------------------------------------------------
update public.push_outbox set created_at=now()-interval '9 minutes',not_before=now()-interval '7 minutes'
where id=pg_temp.open_id(4,1,1);
select pg_temp.set_slots(4,1,1,3);
select is(pg_temp.adv(4,1),array[1,2,3],'DEBOUNCE: a repeat for team 1 merges, the new opponent gets a row');
select is((select (r).not_before=(r).created_at+interval '10 minutes' from (select pg_temp.open_adv(4,1,1) as r) as x),true,
  'DEBOUNCE: a merge moves not_before later but never past created_at + 10 minutes');
update public.push_outbox set dispatch_posts=1,not_before=now()-interval '1 minute' where id=pg_temp.open_id(4,1,1);
select pg_temp.set_slots(4,1,1,2);
select is((select (r).not_before=now()-interval '1 minute' and (r).dispatch_posts=1 from (select pg_temp.open_adv(4,1,1) as r) as x),true,
  'DEBOUNCE: once the job has POSTed the row (posts>0) not_before is frozen');
select is(pg_temp.adv(4,1),array[1,2,3],'DEBOUNCE: team 2 merges into its still-open row');
select is((select count(*)::int from public.push_outbox where match_id=pg_temp.mid(4,1) and kind='match_advanced'
  and not_before>created_at+interval '10 minutes'),0,'DEBOUNCE: no row has not_before past created_at + 10 minutes');
select is(pg_temp.claim(pg_temp.open_id(4,1,3)),0,'DEBOUNCE: a row cannot be claimed before not_before');
create temporary table claimed_1 as select pg_temp.open_id(4,1,1) as id;
select is(pg_temp.claim((select id from claimed_1)),1,'DEBOUNCE: a due row can be claimed');
select pg_temp.set_slots(4,1,1,3);
select is(pg_temp.adv(4,1),array[1,1,2,3],'DEBOUNCE: after a claim the next change makes a new row; team 3 merges');
select is(pg_temp.recipients((select id from claimed_1)),array[pg_temp.dev(4,1)],
  'SEND: recipients are only the devices following the row''s team');
select is(pg_temp.recipient_teams((select id from claimed_1)),'{'||pg_temp.team(4,1)||'}','SEND: team_ids is the row''s team');
select is(pg_temp.msg_shape((select id from claimed_1)),'match_advanced|2|1|1:隊4-1|3:隊4-3|1',
  'SEND: message is the live match with subject_team_id = the row''s team');

-- SEND-TIME RECHECK (§3.5) -------------------------------------------------------------
-- Bye shape: no opponent, no court, no time.
select pg_temp.set_slots(4,20,22,null);
select is(pg_temp.adv(4,20),array[22],'SEND bye shape: enqueue does not look at court/time');
select pg_temp.make_due(pg_temp.open_id(4,20,22));
create temporary table bye_row as select pg_temp.open_id(4,20,22) as id;
select is(pg_temp.claim((select id from bye_row)),1,'SEND bye shape: claimed');
select is(pg_temp.recipients((select id from bye_row)),'{}'::uuid[],'SEND bye shape: no recipients');
select is(pg_temp.message((select id from bye_row)),null,'SEND bye shape: no message');
-- No opponent but a court -> "對手待定".
select pg_temp.set_slots(4,21,23,null);
create temporary table pending_court_row as select pg_temp.open_id(4,21,23) as id;
select pg_temp.make_due((select id from pending_court_row));
select is(pg_temp.claim((select id from pending_court_row)),1,'SEND 對手待定 (court): claimed');
select is(pg_temp.recipients((select id from pending_court_row)),array[pg_temp.dev(4,23)],'SEND 對手待定 (court): the team''s device');
select is(pg_temp.msg_shape((select id from pending_court_row)),'match_advanced|4|2|23:隊4-23|-:-|23',
  'SEND 對手待定 (court): opponent empty, court kept');
-- No opponent, no court, but a time (slot B).
select pg_temp.set_slots(4,22,null,24);
create temporary table pending_time_row as select pg_temp.open_id(4,22,24) as id;
select pg_temp.make_due((select id from pending_time_row));
select is(pg_temp.claim((select id from pending_time_row)),1,'SEND 對手待定 (time): claimed');
select is(pg_temp.recipients((select id from pending_time_row)),array[pg_temp.dev(4,24)],'SEND 對手待定 (time): the team''s device');
select is(pg_temp.msg_shape((select id from pending_time_row)),'match_advanced|4|-|-:-|24:隊4-24|24',
  'SEND 對手待定 (time): the team may sit in slot B, slot A empty');
select is((pg_temp.message((select id from pending_time_row))->>'scheduled_at')::timestamptz,pg_temp.at(11,0),
  'SEND: the message carries the live scheduled_at');
-- A team no longer in the match.
select pg_temp.set_slots(4,23,25,26);
select is(pg_temp.adv(4,23),array[25,26],'SEND: opponent arrives');
create temporary table gone_rows as select pg_temp.open_id(4,23,25) as gone, pg_temp.open_id(4,23,26) as stays;
select pg_temp.set_slots(4,23,27,26);
select is(pg_temp.adv(4,23),array[25,26,27],'SEND: replacement team gets a row, team 26 merges');
select pg_temp.make_due((select gone from gone_rows));
select pg_temp.make_due((select stays from gone_rows));
select is(pg_temp.claim((select gone from gone_rows)),1,'SEND replaced team: claimed');
select is(pg_temp.recipients((select gone from gone_rows)),'{}'::uuid[],'SEND replaced team: no recipients (skipped)');
select is(pg_temp.message((select gone from gone_rows)),null,'SEND replaced team: no message');
select is(pg_temp.claim((select stays from gone_rows)),1,'SEND remaining team: claimed');
select is(pg_temp.recipients((select stays from gone_rows)),array[pg_temp.dev(4,26)],
  'SEND remaining team: only its own device (not the opponent''s, not the team-less follower)');
select is(pg_temp.msg_shape((select stays from gone_rows)),'match_advanced|4|1|27:隊4-27|26:隊4-26|26',
  'SEND remaining team: message names the current opponent');
-- The match started before the send.
select pg_temp.set_slots(4,24,28,29);
create temporary table started_row as select pg_temp.open_id(4,24,28) as id;
select pg_temp.request();
update public.matches set status='playing' where id=pg_temp.mid(4,24);
select pg_temp.make_due((select id from started_row));
select is(pg_temp.claim((select id from started_row)),1,'SEND started: claimed');
select is(pg_temp.recipients((select id from started_row)),'{}'::uuid[],'SEND started: no recipients');
select is(pg_temp.message((select id from started_row)),null,'SEND started: no message');
-- Private / unpublished at send time.
select pg_temp.set_slots(4,25,30,31);
create temporary table switch_rows as select pg_temp.open_id(4,25,30) as private_row, pg_temp.open_id(4,25,31) as unpublished_row;
select pg_temp.make_due((select private_row from switch_rows));
select pg_temp.make_due((select unpublished_row from switch_rows));
set local session_replication_role=replica;
update public.tournaments set is_public=false where id=pg_temp.tid(4);
set local session_replication_role=origin;
select is(pg_temp.claim((select private_row from switch_rows)),1,'SEND private: claimed');
select is(pg_temp.recipients((select private_row from switch_rows)),'{}'::uuid[],'SEND private: no recipients');
select is(pg_temp.message((select private_row from switch_rows)),null,'SEND private: no message');
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=null where id=pg_temp.tid(4);
set local session_replication_role=origin;
select is(pg_temp.claim((select unpublished_row from switch_rows)),1,'SEND unpublished: claimed');
select is(pg_temp.recipients((select unpublished_row from switch_rows)),'{}'::uuid[],'SEND unpublished: no recipients');
select is(pg_temp.message((select unpublished_row from switch_rows)),null,'SEND unpublished: no message');
set local session_replication_role=replica;
update public.tournaments set published_at=now() where id=pg_temp.tid(4);
set local session_replication_role=origin;

-- PRIVATE / UNPUBLISHED at enqueue time -----------------------------------------------
select pg_temp.set_slots(5,1,1,2);
select is(pg_temp.adv(5,1),'{}'::integer[],'EXCLUDE private tournament never enqueues');
select pg_temp.set_slots(6,1,1,2);
select is(pg_temp.adv(6,1),'{}'::integer[],'EXCLUDE unpublished tournament never enqueues');

-- LIMITS (§3.3, Q3=A) ------------------------------------------------------------------
-- Tournament 7, team 1: 9 rows today (one exactly at the Taipei day start, any
-- status) and 5 rows just before it.
insert into public.push_outbox(kind,tournament_id,match_id,team_id,not_before,created_at,sent_at,last_error)
select 'match_advanced',pg_temp.tid(7),pg_temp.mid(7,20),pg_temp.team(7,1),
  c+interval '2 minutes',c,c+interval '3 minutes',case when n%2=0 then 'expired' end
from (select n, case when n=1 then pg_temp.today_start() when n<=9 then now()-make_interval(secs=>n)
  else pg_temp.today_start()-make_interval(secs=>n-9)/1000000.0 end as c from generate_series(1,14) as n) as s;
select is((select count(*)::int from public.push_outbox where team_id=pg_temp.team(7,1) and created_at>=pg_temp.today_start()),9,
  'LIMIT team: 9 rows today seeded');
select pg_temp.set_slots(7,1,1,null);
select is(pg_temp.adv(7,1),array[1],'LIMIT team: the 10th row of the Taipei day is enqueued (earlier days do not count)');
select pg_temp.set_slots(7,2,1,null);
select is(pg_temp.adv(7,2),'{}'::integer[],'LIMIT team: the 11th row is not enqueued (the row at the day start counts)');
select pg_temp.set_slots(7,2,1,2);
select is(pg_temp.adv(7,2),array[2],'LIMIT team: per team only; the opponent still gets a row');
update public.push_outbox set created_at=now()-interval '5 minutes',not_before=now()-interval '1 minute' where id=pg_temp.open_id(7,1,1);
select pg_temp.set_slots(7,1,1,3);
select is(pg_temp.adv(7,1),array[1,3],'LIMIT team: a merge into the open row is not a new row');
select is((select (r).not_before=now()+interval '2 minutes' from (select pg_temp.open_adv(7,1,1) as r) as x),true,
  'LIMIT team: the merge still moves not_before (exempt from the limit)');
-- Tournament 8: 299 rows today over teams 1-34 (any status), plus team-less
-- 'match_changed' rows and rows from the previous Taipei day that do not count.
insert into public.push_outbox(kind,tournament_id,match_id,team_id,not_before,created_at,sent_at,last_error)
select 'match_advanced',pg_temp.tid(8),pg_temp.mid(8,20),pg_temp.team(8,(n-1)/9+1),now(),now()-make_interval(secs=>n),
  now(),case when n%3=0 then 'expired' end
from generate_series(1,299) as n;
insert into public.push_outbox(kind,tournament_id,match_id,not_before,created_at,sent_at)
select 'match_changed',pg_temp.tid(8),pg_temp.mid(8,20),now(),now()-make_interval(secs=>n),now() from generate_series(1,20) as n;
insert into public.push_outbox(kind,tournament_id,match_id,team_id,not_before,created_at,sent_at)
select 'match_advanced',pg_temp.tid(8),pg_temp.mid(8,20),pg_temp.team(8,38),now(),
  pg_temp.today_start()-make_interval(mins=>n),now() from generate_series(1,10) as n;
select is((select count(*)::int from public.push_outbox where tournament_id=pg_temp.tid(8) and kind='match_advanced'
  and created_at>=pg_temp.today_start()),299,'LIMIT tournament: 299 rows today seeded');
select pg_temp.set_slots(8,1,35,null);
select is(pg_temp.adv(8,1),array[35],'LIMIT tournament: the 300th row of the Taipei day is enqueued');
select pg_temp.set_slots(8,2,36,null);
select is(pg_temp.adv(8,2),'{}'::integer[],'LIMIT tournament: the 301st row is not enqueued');
update public.push_outbox set created_at=now()-interval '5 minutes',not_before=now()-interval '1 minute' where id=pg_temp.open_id(8,1,35);
select pg_temp.set_slots(8,1,35,37);
select is(pg_temp.adv(8,1),array[35],'LIMIT tournament: the arriving team is over the limit; team 35 merges');
select is((select (r).not_before=now()+interval '2 minutes' from (select pg_temp.open_adv(8,1,35) as r) as x),true,
  'LIMIT tournament: a merge is exempt from the limit');

-- WRITE PATHS through the real RPCs (plan §3.7 item 2) --------------------------------
-- Lock probe: every match_advanced row written from inside the matches trigger
-- (trigger depth > 1) records whether this backend holds the tournament
-- advisory lock at that moment. Dropped again before FAILSOFT.
create temporary table lock_probe(tournament_id uuid, match_id uuid, team_id uuid, held boolean);
create function pg_temp.lock_probe_fn() returns trigger language plpgsql as $$
begin
  if new.kind='match_advanced' and pg_catalog.pg_trigger_depth()>1 then
    insert into pg_temp.lock_probe values (new.tournament_id,new.match_id,new.team_id,pg_temp.holds_lock(new.tournament_id));
  end if;
  return null;
end;
$$;
create trigger zz_tap_lock_probe after insert or update on public.push_outbox
  for each row execute function pg_temp.lock_probe_fn();
create function pg_temp.probe(p_t integer) returns text language sql stable as $$
  select count(*)||'/'||coalesce(bool_and(held)::text,'-') from pg_temp.lock_probe where tournament_id=pg_temp.tid(p_t);
$$;

-- Advancement snapshots (advancement_overrides_test.sql ao_snapshot / ao_swap /
-- ao_entries / ao_fills), with team numbers of tournament p_t.
create function pg_temp.ma_snap(p_t integer, p_group_count integer, p_bye_rule text, p_seeds jsonb, p_order integer[])
returns jsonb language sql stable set search_path = '' as $$
  with seed as (
    select listed.ord::integer as seed_no, pg_temp.team(p_t,(listed.v ->> 't')::integer) as team_id,
           (listed.v ->> 'g')::integer as g, (listed.v ->> 'r')::integer as r
    from pg_catalog.jsonb_array_elements(p_seeds) with ordinality as listed(v, ord)
  ),
  slot as (
    select k, p_order[2 * k - 1] as sa, p_order[2 * k] as sb
    from pg_catalog.generate_series(1, pg_catalog.cardinality(p_order) / 2) as k
  ),
  paired as (
    select slot.k, a.team_id as team_a, b.team_id as team_b
    from slot left join seed as a on a.seed_no = slot.sa left join seed as b on b.seed_no = slot.sb
  )
  select pg_catalog.jsonb_build_object(
    'version', 1, 'kind', 'advancement', 'method', 'draw-v1', 'pairingRule', 'draw-v1',
    'byeRule', p_bye_rule, 'sourceGroupCount', p_group_count,
    'inputTeamIds', (select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(team_id) order by team_id) from seed),
    'qualified', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('teamId', team_id, 'group', g, 'rank', r) order by g, r) from seed),
    'fillers', '[]'::jsonb,
    'seeds', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'seed', seed_no, 'teamId', team_id, 'group', g, 'rank', r, 'source', 'qualified') order by seed_no) from seed),
    'byeTeamIds', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(coalesce(team_a, team_b)) order by k)
      from paired where team_a is null or team_b is null), '[]'::jsonb),
    'firstRound', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'matchKey', 'se:r1:m' || k, 'teamAId', team_a, 'teamBId', team_b) order by k) from paired)
  )
$$;
create function pg_temp.ma_swap(p_snapshot jsonb, p_from uuid, p_to uuid)
returns jsonb language sql immutable set search_path = '' as $$
  select p_snapshot || pg_catalog.jsonb_build_object(
    'inputTeamIds', (select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(id) order by id) from (
        select case when (item.value #>> '{}')::uuid = p_from then p_to else (item.value #>> '{}')::uuid end as id
        from pg_catalog.jsonb_array_elements(p_snapshot -> 'inputTeamIds') as item(value)) as ids),
    'qualified', (select pg_catalog.jsonb_agg(case when (item.value ->> 'teamId')::uuid = p_from
          then item.value || pg_catalog.jsonb_build_object('teamId', p_to) else item.value end order by item.ord)
      from pg_catalog.jsonb_array_elements(p_snapshot -> 'qualified') with ordinality as item(value, ord)),
    'seeds', (select pg_catalog.jsonb_agg(case when (item.value ->> 'teamId')::uuid = p_from
          then item.value || pg_catalog.jsonb_build_object('teamId', p_to) else item.value end order by item.ord)
      from pg_catalog.jsonb_array_elements(p_snapshot -> 'seeds') with ordinality as item(value, ord)),
    'byeTeamIds', coalesce((select pg_catalog.jsonb_agg(case when (item.value #>> '{}')::uuid = p_from
          then pg_catalog.to_jsonb(p_to) else item.value end order by item.ord)
      from pg_catalog.jsonb_array_elements(p_snapshot -> 'byeTeamIds') with ordinality as item(value, ord)), '[]'::jsonb),
    'firstRound', (select pg_catalog.jsonb_agg(item.value || pg_catalog.jsonb_build_object(
          'teamAId', case when (item.value ->> 'teamAId')::uuid = p_from then pg_catalog.to_jsonb(p_to) else item.value -> 'teamAId' end,
          'teamBId', case when (item.value ->> 'teamBId')::uuid = p_from then pg_catalog.to_jsonb(p_to) else item.value -> 'teamBId' end
        ) order by item.ord)
      from pg_catalog.jsonb_array_elements(p_snapshot -> 'firstRound') with ordinality as item(value, ord))
  )
$$;
create function pg_temp.ma_entries(p_snapshot jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', seed.value -> 'teamId', 'group_no', null, 'seed_in_stage', (seed.value ->> 'seed')::integer
  ) order by (seed.value ->> 'seed')::integer), '[]'::jsonb)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'seeds') as seed(value)
$$;
create function pg_temp.ma_fills(p_tournament_id uuid, p_stage_id uuid, p_snapshot jsonb)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'match_id', match.id, 'team_a_id', first_round.value -> 'teamAId', 'team_b_id', first_round.value -> 'teamBId'
  ) order by match.match_key), '[]'::jsonb)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'firstRound') as first_round(value)
  join public.matches as match on match.tournament_id = p_tournament_id and match.stage_id = p_stage_id
   and match.match_key = first_round.value ->> 'matchKey'
$$;
create function pg_temp.rev(p_t integer) returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id=pg_temp.tid(p_t);
$$;
-- atomic_score_correction_test.sql score_payload.
create function pg_temp.score_payload(p_match_id uuid, p_a integer, p_b integer, p_status text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object('version', 1,'target', pg_catalog.jsonb_build_object(
      'expected', pg_catalog.jsonb_build_object('id', match.id, 'tournament_id', match.tournament_id,
        'division_id', match.division_id, 'stage_id', match.stage_id,'match_key', match.match_key, 'team_a_id', match.team_a_id,
        'team_b_id', match.team_b_id, 'score_a', match.score_a,'score_b', match.score_b, 'end_scores', match.end_scores,'status', match.status),
      'next', pg_catalog.jsonb_build_object('score_a', p_a, 'score_b', p_b, 'end_scores', null,'status', p_status)))
  from public.matches as match where match.id = p_match_id;
$$;
-- Swiss round 2 payload: 1 v 2 on court 1, 3 v 4 on court 2 (persist_swiss_round_test.sql).
create function pg_temp.swiss_rows(p_t integer) returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'tournament_id', pg_temp.tid(p_t), 'division_id', pg_temp.did(p_t), 'stage_id', pg_temp.sid(p_t,1),
    'match_key', 'swiss:r2:m' || m, 'round_no', 2, 'group_no', null,
    'team_a_id', pg_temp.team(p_t, 2*m-1), 'team_b_id', pg_temp.team(p_t, 2*m),
    'court_no', m, 'scheduled_at', pg_temp.at(10,0), 'exact_time', true, 'conditional', false, 'match_no', m+2) order by m)
  from pg_catalog.generate_series(1,2) as m
$$;
create temporary table ma_saved(label text primary key, value jsonb not null);
grant select on ma_saved to authenticated;
grant execute on all functions in schema pg_temp to authenticated;

-- Fixtures: 1 (TA-like apply/override/revert), 2 (redraw), 3 (score correction,
-- placementScope 4), 9 and 10 (Swiss). Team names 隊t-n.
create temporary table rpc_fixture(t integer, teams integer);
insert into rpc_fixture values (1,7),(2,9),(3,4),(9,4),(10,4);
insert into public.tournaments(id,owner_id,name,public_slug)
select pg_temp.tid(t),pg_temp.ma_id(1),'Advanced '||t,'match-advanced-tap-'||t from rpc_fixture;
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.did(t),pg_temp.tid(t),'Open',1 from rpc_fixture;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.team(f.t,n),pg_temp.tid(f.t),pg_temp.did(f.t),'隊'||f.t||'-'||n,n
from rpc_fixture as f cross join lateral generate_series(1,f.teams) as n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
  (pg_temp.sid(1,1),pg_temp.tid(1),pg_temp.did(1),1,'Groups','round_robin',
   '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":4,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  (pg_temp.sid(1,2),pg_temp.tid(1),pg_temp.did(1),2,'Final','single_elim',
   '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"pairingRule":"draw-v1"}'),
  (pg_temp.sid(2,1),pg_temp.tid(2),pg_temp.did(2),1,'Groups','round_robin',
   '{"format":"round_robin","groupCount":3,"groupMethod":"random","sameUnit":"separate","advanceCount":6,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  (pg_temp.sid(2,2),pg_temp.tid(2),pg_temp.did(2),2,'Receiving','single_elim',
   '{"format":"single_elim","placementScope":2,"pairingRule":"draw-v1","byeRule":"draw","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  (pg_temp.sid(3,1),pg_temp.tid(3),pg_temp.did(3),1,'Placement final','single_elim',
   '{"format":"single_elim","placementScope":4,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  (pg_temp.sid(9,1),pg_temp.tid(9),pg_temp.did(9),1,'Swiss','swiss',
   '{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  (pg_temp.sid(10,1),pg_temp.tid(10),pg_temp.did(10),1,'Swiss','swiss',
   '{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.tid(1),pg_temp.did(1),pg_temp.sid(1,1),pg_temp.team(1,n),(n-1)/3+1,n from generate_series(1,6) as n
union all
select pg_temp.tid(2),pg_temp.did(2),pg_temp.sid(2,1),pg_temp.team(2,n),(n-1)/3+1,n from generate_series(1,9) as n;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no)
select pg_temp.mid(1,k),pg_temp.tid(1),pg_temp.did(1),pg_temp.sid(1,2),key,round
from (values (1,'se:r1:m1',1),(2,'se:r1:m2',1),(3,'se:r2:m1',2)) as v(k,key,round)
union all
select pg_temp.mid(2,k),pg_temp.tid(2),pg_temp.did(2),pg_temp.sid(2,2),key,round
from (values (1,'se:r1:m1',1),(2,'se:r1:m2',1),(3,'se:r1:m3',1),(4,'se:r1:m4',1),
  (5,'se:r2:m1',2),(6,'se:r2:m2',2),(7,'se:r3:m1',3)) as v(k,key,round);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,court_no,scheduled_at,status)
select pg_temp.mid(3,k),pg_temp.tid(3),pg_temp.did(3),pg_temp.sid(3,1),key,round,pg_temp.team(3,a),pg_temp.team(3,b),court,
  pg_temp.at(h,0),'pending'
from (values (1,'se:r1:m1',1,1,2,1,14),(2,'se:r1:m2',1,3,4,2,14),(3,'se:r2:m1',2,null,null,1,15),
  (4,'pl:p3-4',2,null,null,2,15)) as v(k,key,round,a,b,court,h);
-- Swiss: courts, one event day (08:00-20:00 Taipei on day()), round 1 done.
insert into public.courts(id,tournament_id,court_no)
select pg_temp.ma_id(500+t*10+c),pg_temp.tid(t),c from unnest(array[9,10]) as t cross join generate_series(1,2) as c;
insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute)
select pg_temp.ma_id(700+t),pg_temp.tid(t),pg_temp.day(),1,480,1200 from unnest(array[9,10]) as t;
insert into public.division_courts(tournament_id,division_id,court_id,court_no)
select pg_temp.tid(t),pg_temp.did(t),pg_temp.ma_id(500+t*10+c),c from unnest(array[9,10]) as t cross join generate_series(1,2) as c;
insert into public.division_days(tournament_id,division_id,event_day_id)
select pg_temp.tid(t),pg_temp.did(t),pg_temp.ma_id(700+t) from unnest(array[9,10]) as t;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,score_a,score_b,
  court_no,scheduled_at,exact_time,status,match_no)
select pg_temp.mid(t,k),pg_temp.tid(t),pg_temp.did(t),pg_temp.sid(t,1),key,1,pg_temp.team(t,a),pg_temp.team(t,b),sa,sb,
  k,pg_temp.at(9,0),true,'done',k
from unnest(array[9,10]) as t
cross join (values (1,'swiss:r1:m1',1,4,13,5),(2,'swiss:r1:m2',2,3,13,8)) as v(k,key,a,b,sa,sb);
-- Tournament 9 has round 2 reserved (both slots null): persist fills them by UPDATE.
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,court_no,scheduled_at,exact_time,status,match_no)
select pg_temp.mid(9,k+2),pg_temp.tid(9),pg_temp.did(9),pg_temp.sid(9,1),'swiss:r2:m'||k,2,k,pg_temp.at(10,0),true,'pending',k+2
from generate_series(1,2) as k;
-- One device per team following that team.
insert into public.push_devices(install_id,secret_hash,expo_token)
select pg_temp.dev(f.t,n),sha256(convert_to(repeat('A',43),'UTF8')),'ExpoPushToken[ma-'||f.t||'-'||n||']'
from rpc_fixture as f cross join lateral generate_series(1,f.teams) as n;
insert into public.push_subscriptions(install_id,tournament_id,team_id)
select pg_temp.dev(f.t,n),pg_temp.tid(f.t),pg_temp.team(f.t,n)
from rpc_fixture as f cross join lateral generate_series(1,f.teams) as n;
-- Publish 1, 3, 9, 10 (2 stays unpublished until after apply).
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where id in (pg_temp.tid(1),pg_temp.tid(3),pg_temp.tid(9),pg_temp.tid(10));
set local session_replication_role=origin;

insert into ma_saved values
  ('a_base', pg_temp.ma_snap(1,2,null,
    '[{"t":1,"g":1,"r":1},{"t":4,"g":2,"r":1},{"t":2,"g":1,"r":2},{"t":5,"g":2,"r":2}]',array[1,4,2,3])),
  ('r_base', pg_temp.ma_snap(2,3,'draw',
    '[{"t":1,"g":1,"r":1},{"t":4,"g":2,"r":1},{"t":7,"g":3,"r":1},{"t":2,"g":1,"r":2},{"t":5,"g":2,"r":2},{"t":8,"g":3,"r":2}]',
    array[1,8,4,5,2,7,3,6])),
  ('r_swap', pg_temp.ma_snap(2,3,'draw',
    '[{"t":7,"g":3,"r":1},{"t":4,"g":2,"r":1},{"t":1,"g":1,"r":1},{"t":2,"g":1,"r":2},{"t":5,"g":2,"r":2},{"t":8,"g":3,"r":2}]',
    array[1,8,4,5,2,7,3,6]));
insert into ma_saved select 'a_1', pg_temp.ma_swap(value,pg_temp.team(1,2),pg_temp.team(1,3)) from ma_saved where label='a_base';

-- T1: apply / override / revert ---------------------------------------------------------
-- Fixture writes in this transaction already took the tournament locks (schedule
-- revision triggers), so the probe proves the lock is held at the moment the row
-- is written, and this control proves the probe is not trivially true.
select is(pg_temp.holds_lock(pg_temp.ma_id(999)),false,'LOCK control: the probe reports false for a tournament lock nobody took');
select pg_temp.request();
set local role authenticated;
select is((select public.apply_advancement_v1(pg_temp.tid(1),pg_temp.sid(1,2),pg_temp.rev(1),pg_temp.ma_entries(value),
  pg_temp.ma_fills(pg_temp.tid(1),pg_temp.sid(1,2),value),value)->>'ok' from ma_saved where label='a_base'),'true',
  'WRITE apply: apply_advancement_v1 fills round 1 (1 v 5, 4 v 2)');
reset role;
select is(pg_temp.adv(1,1),array[1,5],'WRITE apply: both slots filled at once -> one row per team');
select is(pg_temp.adv(1,2),array[2,4],'WRITE apply: second match, one row per team');
select is(pg_temp.adv(1,3),'{}'::integer[],'WRITE apply: round 2 untouched');
select pg_temp.request();
set local role authenticated;
select is((select public.override_advancement_v1(pg_temp.tid(1),pg_temp.rev(1),pg_temp.sid(1,2),pg_temp.team(1,2),'disqualified',
  'tap override',pg_temp.team(1,3),pg_temp.ma_entries(value),pg_temp.ma_fills(pg_temp.tid(1),pg_temp.sid(1,2),value),value)->>'ok'
  from ma_saved where label='a_1'),'true','WRITE override: team 2 replaced by team 3');
reset role;
select is(pg_temp.adv(1,2),array[2,3,4],'WRITE override: the incoming team 3 gets a row; team 4 merges; team 2 keeps its open row');
select is(pg_temp.adv(1,1),array[1,5],'WRITE override: the other match is untouched');
create temporary table override_rows as select pg_temp.open_id(1,2,2) as replaced, pg_temp.open_id(1,2,3) as incoming;
select pg_temp.make_due((select replaced from override_rows));
select is(pg_temp.claim((select replaced from override_rows)),1,'WRITE override: the replaced team''s open row is claimed');
select is(pg_temp.recipients((select replaced from override_rows)),'{}'::uuid[],'WRITE override: the replaced team''s row is skipped at send');
select is(pg_temp.message((select replaced from override_rows)),null,'WRITE override: no message for the replaced team');
select pg_temp.request();
set local role authenticated;
select is((select public.revert_advancement_override_v1(pg_temp.tid(1),pg_temp.rev(1),pg_temp.sid(1,2),pg_temp.team(1,2),
  'tap revert',pg_temp.ma_entries(value),pg_temp.ma_fills(pg_temp.tid(1),pg_temp.sid(1,2),value),value)->>'ok'
  from ma_saved where label='a_base'),'true','WRITE revert: team 2 back in its seat');
reset role;
select is(pg_temp.adv(1,2),array[2,2,3,4],'WRITE revert: the returning team 2 gets a new row; team 4 merges');
select pg_temp.make_due((select incoming from override_rows));
select is(pg_temp.claim((select incoming from override_rows)),1,'WRITE revert: the reverted-out team 3 open row is claimed');
select is(pg_temp.recipients((select incoming from override_rows)),'{}'::uuid[],'WRITE revert: the reverted-out team 3 row is skipped at send');
select pg_temp.make_due(pg_temp.open_id(1,2,2));
create temporary table revert_row as select pg_temp.open_id(1,2,2) as id;
select is(pg_temp.claim((select id from revert_row)),1,'WRITE revert: the returning team''s row is claimed');
select is(pg_temp.recipients((select id from revert_row)),array[pg_temp.dev(1,2)],'WRITE revert: the returning team''s device');
select is(pg_temp.msg_shape((select id from revert_row)),'match_advanced|1|-|4:隊1-4|2:隊1-2|2',
  'WRITE revert: message names the current opponent');
select is(pg_temp.probe(1),'8/true','LOCK apply/override/revert: every row was written with the tournament lock held');

-- T2: redraw ------------------------------------------------------------------------------
select pg_temp.request();
set local role authenticated;
select is((select public.apply_advancement_v1(pg_temp.tid(2),pg_temp.sid(2,2),pg_temp.rev(2),pg_temp.ma_entries(value),
  pg_temp.ma_fills(pg_temp.tid(2),pg_temp.sid(2,2),value),value)->>'ok' from ma_saved where label='r_base'),'true',
  'WRITE redraw: receiving draw applied while unpublished');
reset role;
select is((select count(*)::int from public.push_outbox where tournament_id=pg_temp.tid(2)),0,
  'WRITE redraw: nothing enqueued while unpublished');
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where id=pg_temp.tid(2);
set local session_replication_role=origin;
select pg_temp.request();
set local role authenticated;
select is((select public.redraw_advancement_v1(pg_temp.tid(2),pg_temp.sid(2,2),pg_temp.rev(2),'tap redraw',pg_temp.ma_entries(value),
  pg_temp.ma_fills(pg_temp.tid(2),pg_temp.sid(2,2),value),value)->>'code' from ma_saved where label='r_swap'),'redrawn',
  'WRITE redraw: redraw_advancement_v1 swaps seeds 1 and 3');
reset role;
select is(pg_temp.adv(2,1),array[7],'WRITE redraw: the new team in a bye match gets a row');
select is(pg_temp.adv(2,4),array[1,8],'WRITE redraw: the new team and the team still there both get a row');
select is(pg_temp.adv(2,2)||pg_temp.adv(2,3),'{}'::integer[],'WRITE redraw: unchanged first-round matches get none');
select is(pg_temp.adv(2,5)||pg_temp.adv(2,6)||pg_temp.adv(2,7),'{}'::integer[],'WRITE redraw: later rounds get none');
select is(pg_temp.probe(2),'3/true','LOCK redraw: every row was written with the tournament lock held');

-- T3: score correction (placementScope 4) ----------------------------------------------------
select pg_temp.request();
set local role authenticated;
select is(public.correct_match_score_v1(pg_temp.tid(3),pg_temp.rev(3),pg_temp.score_payload(pg_temp.mid(3,2),13,6,'done'))->>'code',
  'applied','WRITE correct: second semi done first');
reset role;
select is(pg_temp.adv(3,3),array[3],'WRITE correct: slot B filled while slot A is null -> the winner gets a row');
select is(pg_temp.adv(3,4),array[4],'WRITE correct pl: the loser gets a placement-match row');
create temporary table b_only_row as select pg_temp.open_id(3,3,3) as id;
select pg_temp.make_due((select id from b_only_row));
select is(pg_temp.claim((select id from b_only_row)),1,'WRITE correct B-only: claimed');
select is(pg_temp.recipients((select id from b_only_row)),array[pg_temp.dev(3,3)],'WRITE correct B-only: the team''s device');
select is(pg_temp.msg_shape((select id from b_only_row)),'match_advanced|2|1|-:-|3:隊3-3|3',
  'WRITE correct B-only: a valid 對手待定 message (slot A empty, court kept)');
select pg_temp.request();
set local role authenticated;
select is(public.correct_match_score_v1(pg_temp.tid(3),pg_temp.rev(3),pg_temp.score_payload(pg_temp.mid(3,1),13,7,'done'))->>'code',
  'applied','WRITE correct: first semi done');
reset role;
select is(pg_temp.adv(3,3),array[1,3,3],'WRITE correct downstream fill: the winner gets a row; team 3 (row already sent) gets a new one');
select is(pg_temp.adv(3,4),array[2,4],'WRITE correct pl: the loser gets a row; team 4 merges');
select pg_temp.request();
set local role authenticated;
select is(public.correct_match_score_v1(pg_temp.tid(3),pg_temp.rev(3),pg_temp.score_payload(pg_temp.mid(3,1),7,13,'done'))->>'code',
  'applied','WRITE correct: first semi winner flipped');
reset role;
select is(pg_temp.adv(3,3),array[1,2,3,3],'WRITE correct flip: the new winner gets a row; team 3 merges');
select is(pg_temp.adv(3,4),array[1,2,4],'WRITE correct flip pl: the new loser gets a row; team 4 merges');
create temporary table flip_rows as select pg_temp.open_id(3,3,1) as old_winner, pg_temp.open_id(3,4,1) as pl_row,
  pg_temp.open_id(3,4,2) as old_loser;
select pg_temp.make_due((select old_winner from flip_rows));
select pg_temp.make_due((select pl_row from flip_rows));
select pg_temp.make_due((select old_loser from flip_rows));
select is(pg_temp.claim((select old_winner from flip_rows)),1,'WRITE correct flip: the old winner''s open row is claimed');
select is(pg_temp.recipients((select old_winner from flip_rows)),'{}'::uuid[],'WRITE correct flip: the old winner''s row is skipped');
select is(pg_temp.claim((select old_loser from flip_rows)),1,'WRITE correct flip pl: the old loser''s open row is claimed');
select is(pg_temp.recipients((select old_loser from flip_rows)),'{}'::uuid[],'WRITE correct flip pl: the old loser''s row is skipped');
select is(pg_temp.claim((select pl_row from flip_rows)),1,'WRITE correct pl: the placement row is claimed');
select is(pg_temp.recipients((select pl_row from flip_rows)),array[pg_temp.dev(3,1)],'WRITE correct pl: the team''s device');
select is(pg_temp.msg_shape((select pl_row from flip_rows)),'match_advanced|2|2|1:隊3-1|4:隊3-4|1',
  'WRITE correct pl: the same neutral next-match message (no placement wording in the data)');
create temporary table before_clear as select count(*)::int as n from public.push_outbox where tournament_id=pg_temp.tid(3);
select pg_temp.request();
set local role authenticated;
select is(public.correct_match_score_v1(pg_temp.tid(3),pg_temp.rev(3),pg_temp.score_payload(pg_temp.mid(3,1),7,13,'playing'))->>'code',
  'applied','WRITE correct: first semi reopened (back to playing)');
reset role;
select is((select pg_temp.team_no(team_b_id)::text||'/'||coalesce(team_a_id::text,'null') from public.matches where id=pg_temp.mid(3,3)),
  '3/null','WRITE correct clear: the downstream slot A is cleared');
select is((select count(*)::int from public.push_outbox where tournament_id=pg_temp.tid(3)),(select n from before_clear),
  'WRITE correct clear: clearing slots enqueues nothing');
select ok((select substring(pg_temp.probe(3) from '/(.*)$')='true' and split_part(pg_temp.probe(3),'/',1)::int>0),
  'LOCK correct: every row was written with the tournament lock held');

-- W7: real Swiss RPCs, both storage paths -----------------------------------------------
select pg_temp.begin_request(pg_temp.ma_id(2));
set local role authenticated;
select is(public.persist_swiss_round_v1(pg_temp.tid(9),pg_temp.did(9),pg_temp.sid(9,1),pg_temp.rev(9),pg_temp.swiss_rows(9))->>'code',
  'not_found','WRITE swiss: a non-owner cannot draw the round');
reset role;
select is(pg_temp.adv(9,3)||pg_temp.adv(9,4),'{}'::integer[],'WRITE swiss: the denied RPC enqueues nothing');

select pg_temp.request();
set local role authenticated;
select is(public.persist_swiss_round_v1(pg_temp.tid(9),pg_temp.did(9),pg_temp.sid(9,1),pg_temp.rev(9),pg_temp.swiss_rows(9))->>'ok',
  'true','WRITE swiss reserved: persist_swiss_round_v1 fills the reserved round');
select is(public.persist_swiss_round_v1(pg_temp.tid(10),pg_temp.did(10),pg_temp.sid(10,1),pg_temp.rev(10),pg_temp.swiss_rows(10))->>'ok',
  'true','WRITE swiss insert: persist_swiss_round_v1 inserts the round');
reset role;
select is((select string_agg(pg_temp.team_no(team_a_id)||'v'||pg_temp.team_no(team_b_id),',' order by match_key)
  from public.matches where id in (pg_temp.mid(9,3),pg_temp.mid(9,4))),'1v2,3v4',
  'WRITE swiss reserved: the reserved rows were filled in place (UPDATE path)');
select is((select count(*)::int from public.matches where tournament_id=pg_temp.tid(10) and match_key like 'swiss:r2:%'
  and team_a_id is not null and team_b_id is not null),2,'WRITE swiss insert: round 2 inserted (INSERT path)');
select is(pg_temp.adv(9,3)||pg_temp.adv(9,4),array[1,2,3,4],
  'ENQUEUE swiss reserved: the UPDATE path queues one row for each team');
select is((select array_agg(pg_temp.team_no(o.team_id) order by o.team_id) from public.push_outbox as o
  join public.matches as m on m.id=o.match_id where o.tournament_id=pg_temp.tid(10) and o.kind='match_advanced'
    and m.match_key like 'swiss:r2:%'),array[1,2,3,4],
  'ENQUEUE swiss legacy: the INSERT path queues one row for each team');
select is(array[pg_temp.probe(9),pg_temp.probe(10)],array['4/true','4/true'],
  'LOCK swiss: both write paths hold the tournament lock while enqueuing');

-- A no-op and a slot swap leave the opponent set unchanged. Replacements merge
-- into the open row for the team that stays, using the original row id.
create temporary table swiss_before as select pg_temp.open_id(4,6,7) as staying_team_row;
select pg_temp.set_slots(4,6,7,8);
select pg_temp.set_slots(4,6,8,7);
select is(pg_temp.adv(4,6),array[7,8],'ENQUEUE swiss: no-op and slot swap create no rows');
select pg_temp.set_slots(4,6,7,9);
select is(pg_temp.adv(4,6),array[7,8,9],'DEBOUNCE swiss: a replacement adds only the new opponent row');
select is(pg_temp.open_id(4,6,7),(select staying_team_row from swiss_before),
  'DEBOUNCE swiss: the team that stays keeps its single open row');

create temporary table swiss_before_score as
select jsonb_agg(to_jsonb(o) order by o.id) as rows from public.push_outbox as o
where tournament_id=pg_temp.tid(9) and kind='match_advanced';
select pg_temp.request();
set local role authenticated;
select is(public.correct_match_score_v1(pg_temp.tid(9),pg_temp.rev(9),pg_temp.score_payload(pg_temp.mid(9,1),13,6,'done'))->>'code',
  'applied','WRITE swiss: an owner can correct round 1 after round 2 is drawn');
reset role;
select is((select jsonb_agg(to_jsonb(o) order by o.id) from public.push_outbox as o
  where tournament_id=pg_temp.tid(9) and kind='match_advanced'),(select rows from swiss_before_score),
  'WRITE swiss: correcting round 1 creates or changes no next-match rows');
create temporary table swiss_round_two_claim as select pg_temp.open_id(9,3,1) as id;
select pg_temp.make_due((select id from swiss_round_two_claim));
select is(pg_temp.claim((select id from swiss_round_two_claim)),1,'CLAIM swiss r2: the row is eligible after the debounce window');
select is(pg_temp.recipients((select id from swiss_round_two_claim)),array[pg_temp.dev(9,1)],
  'RECIPIENTS swiss r2: only the device following the subject team receives the row');
select is(pg_temp.msg_shape((select id from swiss_round_two_claim)),'match_advanced|2|1|1:隊9-1|2:隊9-2|1',
  'MESSAGE swiss r2: the message has the current opposing team and court');

-- Target the trigger gates independently from the draw RPC's input validation.
select pg_temp.request();
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,court_no,scheduled_at,status)
select pg_temp.mid(t,k),pg_temp.tid(t),pg_temp.did(t),pg_temp.sid(t,1),match_key,round_no,
  pg_temp.team(t,a),pg_temp.team(t,b),court_no,scheduled_at,status::public.match_status
from (values
  (4,60,'swiss:r1:m60',1,7,8,1,pg_temp.at(12,0),'pending'),
  (4,61,'swiss:r10:m61',10,7,8,1,pg_temp.at(12,0),'pending'),
  (4,62,'rr:g1:r2:m62',2,7,8,1,pg_temp.at(12,0),'pending'),
  (4,63,'swiss:r2:m63',2,7,null,null,null,'pending'),
  (4,64,'swiss:r2:m64',2,7,8,null,pg_temp.at(12,0),'pending'),
  (4,65,'swiss:r2:m65',2,7,8,1,null,'pending'),
  (4,66,'swiss:r2:m66',2,7,8,1,pg_temp.at(12,0),'playing'),
  (5,60,'swiss:r2:m60',2,1,2,1,pg_temp.at(12,0),'pending'),
  (6,60,'swiss:r2:m60',2,1,2,1,pg_temp.at(12,0),'pending')
) as fixtures(t,k,match_key,round_no,a,b,court_no,scheduled_at,status);
select is(pg_temp.adv(4,60)||pg_temp.adv(4,62),'{}'::integer[],'EXCLUDE swiss r1 and rr: INSERT queues no rows');
select is(pg_temp.adv(4,61),array[7,8],'ENQUEUE swiss r10: INSERT queues both teams');
select is(pg_temp.adv(4,63),'{}'::integer[],'EXCLUDE swiss: an inserted bye has no row');
select is(pg_temp.adv(4,64)||pg_temp.adv(4,65)||pg_temp.adv(4,66),'{}'::integer[],
  'EXCLUDE swiss: rows missing court or time, or already playing, have no rows');
select is(pg_temp.adv(5,60)||pg_temp.adv(6,60),'{}'::integer[],'EXCLUDE swiss: private and unpublished tournaments queue nothing');

select pg_temp.set_slots(4,6,7,null);
select is(pg_temp.adv(4,6),array[7,8,9],'EXCLUDE swiss: clearing an opponent adds nothing');
select pg_temp.make_due(pg_temp.open_id(4,61,7));
create temporary table swiss_claim as select pg_temp.open_id(4,61,7) as id;
select is(pg_temp.claim((select id from swiss_claim)),1,'CLAIM swiss r10: the row is eligible after the debounce window');
select is(pg_temp.recipients((select id from swiss_claim)),array[pg_temp.dev(4,7)],
  'RECIPIENTS swiss r10: only the device following the subject team receives the row');
select is(pg_temp.msg_shape((select id from swiss_claim)),'match_advanced|10|1|7:隊4-7|8:隊4-8|7',
  'MESSAGE swiss r10: the message has the current opposing team and court');

-- Probe the send-time allow-list separately, with otherwise deliverable rows.
create temporary table swiss_dispatch_excluded(id uuid);
with inserted as (
  insert into public.push_outbox(kind,tournament_id,match_id,team_id,not_before,claimed_at)
  select 'match_advanced',pg_temp.tid(4),pg_temp.mid(4,k),pg_temp.team(4,7),now(),now()
  from unnest(array[60,62,63]) as k returning id
)
insert into swiss_dispatch_excluded select id from inserted;
select ok(count(*)=3 and bool_and(pg_temp.recipients(id)='{}'::uuid[] and pg_temp.message(id) is null),
  'DISPATCH swiss: round 1, round robin and bye rows have no recipients or message') from swiss_dispatch_excluded;

-- F3: simulate only the legacy withdrawal DELETE. The real withdrawal RPC
-- and cancellation of the reserved path are covered when W6 lands.
create temporary table swiss_legacy as
select id from public.matches where tournament_id=pg_temp.tid(10) and match_key='swiss:r2:m1';
update public.push_outbox set sent_at=now(), last_error=case when team_id=pg_temp.team(10,2) then 'cancelled' end
where match_id=(select id from swiss_legacy) and kind='match_advanced';
select is((select count(*)::int from public.push_outbox where match_id=(select id from swiss_legacy)
  and kind='match_advanced' and sent_at is not null and created_at>=pg_temp.today_start()),2,
  'F3 swiss legacy: sent and cancelled rows both count toward today''s caps');
select pg_temp.request();
delete from public.matches where id=(select id from swiss_legacy);
select is((select count(*)::int from public.push_outbox where match_id=(select id from swiss_legacy)),0,
  'F3 swiss legacy: the match cascade removes both historical rows');
select is((select count(*)::int from public.push_outbox where tournament_id=pg_temp.tid(10)
  and kind='match_advanced' and created_at>=pg_temp.today_start()),2,
  'F3 swiss legacy: the match cascade frees the deleted match''s two quota entries');

drop trigger zz_tap_lock_probe on public.push_outbox;

-- FAILSOFT (ADR 0018) -------------------------------------------------------------------
savepoint failing_enqueue;
alter table public.push_outbox add constraint push_outbox_tap_fail check (kind <> 'match_advanced') not valid;
select lives_ok($$select pg_temp.set_slots(4,30,32,33)$$,'FAILSOFT: the slot write succeeds when the push insert fails');
select is((select pg_temp.team_no(team_a_id)||'/'||pg_temp.team_no(team_b_id) from public.matches where id=pg_temp.mid(4,30)),'32/33',
  'FAILSOFT: the slots are written');
select is(pg_temp.adv(4,30),'{}'::integer[],'FAILSOFT: no row from the failing enqueue');
rollback to failing_enqueue;

-- MINUTELY JOB (§3.6, plan P5B-SR-06) ---------------------------------------------------
-- Tournament 4, k40: the match time (scheduled_at) passed an hour ago.
create temporary table job_rows(k integer, id uuid);
with inserted as (
  insert into public.push_outbox(kind,tournament_id,match_id,team_id,not_before,created_at,dispatch_posts,prev_court_no)
  select kind,pg_temp.tid(4),pg_temp.mid(4,40),case when kind='match_advanced' then pg_temp.team(4,team) end,
    now()+make_interval(mins=>due),now()+make_interval(mins=>due-2),posts,case when kind='match_changed' then 2 end
  from (values (1,'match_advanced',41,-1,0),(2,'match_changed',null,-1,0),(3,'match_advanced',42,-16,0),
    (4,'match_advanced',43,-16,3),(5,'match_advanced',44,-14,3),(6,'match_advanced',45,1,0)) as v(k,kind,team,due,posts)
  returning id,kind,team_id,match_id
)
insert into job_rows select case when i.kind='match_changed' then 2 else
  case pg_temp.team_no(i.team_id) when 41 then 1 when 42 then 3 when 43 then 4 when 44 then 5 else 6 end end,i.id
from inserted as i;
create function pg_temp.job(k integer) returns uuid language sql stable as $$ select id from job_rows where job_rows.k=$1; $$;
create function pg_temp.row_state(k integer) returns text language sql stable as $$
  select coalesce((sent_at=now())::text,'open')||'/'||coalesce(last_error,'-')||'/'||dispatch_posts
  from public.push_outbox where id=pg_temp.job(k);
$$;
select is((select count(*)::int from job_rows),6,'JOB: six job fixtures');
savepoint no_secrets;
select lives_ok('select private.dispatch_due_push_v1()','JOB: runs without Vault dispatch settings');
select is(pg_temp.row_state(1),'open/-/0','JOB: without Vault settings no POST is counted');
select is(pg_temp.row_state(3),'true/expired/0','JOB: without Vault settings rows are still finished');
rollback to no_secrets;
select vault.create_secret('tap-dispatch','push_dispatch_secret');
select vault.create_secret('https://match-advanced.example.test/functions/v1/push-dispatch','push_dispatch_url');
select lives_ok('select private.dispatch_due_push_v1()','JOB: minutely job runs');
select is(pg_temp.row_state(1),'open/-/1','JOB: a due match_advanced row is POSTed and NOT expired although the match time has passed');
-- H6 (M26): match_changed for a still-pending match is no longer expired by match time.
select is(pg_temp.row_state(2),'open/-/1','JOB: match_changed for a pending match is POSTed although the match time passed (H6)');
select is(pg_temp.row_state(3),'true/expired/0','JOB: match_advanced unclaimed 15 minutes after not_before -> expired');
select is(pg_temp.row_state(4),'true/undelivered/3','JOB: three POSTs and 15 minutes after not_before -> undelivered');
select is(pg_temp.row_state(5),'open/-/3','JOB: dispatch_posts=3 within 15 minutes is neither POSTed nor finished');
select is(pg_temp.row_state(6),'open/-/0','JOB: a not-yet-due row is not POSTed');
select is(array[pg_temp.posts(pg_temp.job(1)),pg_temp.posts(pg_temp.job(2)),pg_temp.posts(pg_temp.job(3)),
  pg_temp.posts(pg_temp.job(4)),pg_temp.posts(pg_temp.job(5)),pg_temp.posts(pg_temp.job(6))],
  array[1,1,0,0,0,0],'JOB: an HTTP request only for the due rows');
select ok((select url='https://match-advanced.example.test/functions/v1/push-dispatch'
  and headers->>'x-push-dispatch-secret'='tap-dispatch' and headers->>'Content-Type'='application/json'
  from net.http_request_queue where convert_from(body,'UTF8')::jsonb=jsonb_build_object('id',pg_temp.job(1))),
  'JOB: Vault URL/header and id-only body');
select is((select claimed_at from public.push_outbox where id=pg_temp.job(1)),null,'JOB: the job never claims rows itself');
select is((select count(*)::int from public.push_outbox where kind='match_advanced' and dispatch_posts=0 and claimed_at is null
  and sent_at is null and not_before<=now() and tournament_id in (select pg_temp.tid(t) from direct_fixture)),0,
  'JOB: every due open match_advanced row of the fixtures was POSTed');
delete from vault.secrets where name in ('push_dispatch_secret','push_dispatch_url');
-- Rows are created without a POST: the push_outbox webhook skips rows with not_before.
select is((select count(*)::int from net.http_request_queue as q join public.push_outbox as o
  on convert_from(q.body,'UTF8')::jsonb=jsonb_build_object('id',o.id)
  where o.kind='match_advanced' and o.dispatch_posts=0),0,'JOB: no row is POSTed at insert');

-- ACL (§3.4, plan item 6) ---------------------------------------------------------------
select is((select proacl::text from pg_proc where oid=to_regprocedure('private.enqueue_swiss_match_advanced_push_v1()')),
  '{postgres=X/postgres}','ACL W7: the Swiss trigger function has only the postgres grant');
select is((select has_function_privilege('service_role',oid,'execute') from pg_proc
  where oid=to_regprocedure('private.enqueue_swiss_match_advanced_push_v1()')),false,
  'ACL W7: service_role cannot execute the Swiss trigger function');
select is((select count(*)::int from pg_proc where oid in (
  to_regprocedure('private.enqueue_swiss_match_advanced_push_v1()'),
  'public.push_recipients_v1(uuid,uuid,integer)'::regprocedure,'public.push_message_v1(uuid)'::regprocedure)
  and proowner='postgres'::regrole and prosecdef and proconfig=array['search_path=""']),3,
  'ACL W7: all three functions are postgres SECURITY DEFINER with an empty search_path');
select is((select proacl::text from pg_proc where oid='private.enqueue_match_advanced_push_v1()'::regprocedure),'{postgres=X/postgres}',
  'ACL: the trigger function has no grants');
select is((select array_agg(r order by r) from unnest(array['anon','authenticated','service_role']) as r
  where has_function_privilege(r,'private.enqueue_match_advanced_push_v1()','execute')),null,
  'ACL: anon/authenticated/service_role cannot execute the trigger function');
select is((select proacl::text from pg_proc where oid='private.dispatch_due_push_v1()'::regprocedure),'{postgres=X/postgres}',
  'ACL: dispatch_due_push_v1 stays owner-only');
select is((select proacl::text from pg_proc where oid='public.push_recipients_v1(uuid,uuid,integer)'::regprocedure),
  '{postgres=X/postgres,service_role=X/postgres}','ACL: push_recipients_v1 is service_role only');
select is((select proacl::text from pg_proc where oid='public.push_message_v1(uuid)'::regprocedure),
  '{postgres=X/postgres,service_role=X/postgres}','ACL: push_message_v1 is service_role only');
select is((select proacl::text from pg_proc where oid='public.claim_push_outbox_v1(uuid)'::regprocedure),
  '{postgres=X/postgres,service_role=X/postgres}','ACL: claim_push_outbox_v1 unchanged');
select is((select pg_get_function_result('public.claim_push_outbox_v1(uuid)'::regprocedure)),'SETOF push_outbox',
  'ACL: claim_push_outbox_v1 signature unchanged');
select is((select pg_get_function_result('public.push_message_v1(uuid)'::regprocedure)),
  'TABLE(kind text, tournament_code text, tournament_name text, match_id uuid, round_no integer, court_no integer, team_a_id uuid, team_a_name text, team_b_id uuid, team_b_name text, announcement_id uuid, announcement_body text, score_a integer, score_b integer, scheduled_at timestamp with time zone, exact_time boolean, court_changed boolean, time_changed boolean, subject_team_id uuid)',
  'ACL: push_message_v1 keeps the 18 M22 columns in order and adds subject_team_id last');
select ok((select bool_and(prosecdef and proconfig=array['search_path=""']) from pg_proc where oid in (
  'private.enqueue_match_advanced_push_v1()'::regprocedure,'private.dispatch_due_push_v1()'::regprocedure,
  'public.push_recipients_v1(uuid,uuid,integer)'::regprocedure,'public.push_message_v1(uuid)'::regprocedure)),
  'ACL: changed functions are SECURITY DEFINER with an empty search_path');
select ok((select bool_and(regexp_replace(prosrc,'--[^\n]*','','g') !~* 'sqlerrm|get stacked diagnostics|raise') from pg_proc where oid in (
  'private.enqueue_match_advanced_push_v1()'::regprocedure,'private.dispatch_due_push_v1()'::regprocedure)),
  'ACL: no SQLERRM, diagnostics or raise in the trigger or the job');
select is(pg_temp.as_role_call('anon','select count(*) from public.push_outbox'),'error 42501','ACL: anon cannot read push_outbox');
select is(pg_temp.as_role_call('authenticated','select count(*) from public.push_outbox'),'error 42501','ACL: authenticated cannot read push_outbox');
select is(pg_temp.as_role_call('anon',format($f$insert into public.push_outbox(kind,tournament_id,match_id,team_id,not_before)
  values ('match_advanced',%L,%L,%L,now())$f$,pg_temp.tid(4),pg_temp.mid(4,30),pg_temp.team(4,1))),'error 42501',
  'ACL: anon cannot insert into push_outbox');
select is(pg_temp.as_role_call('authenticated',format($f$insert into public.push_outbox(kind,tournament_id,match_id,team_id,not_before)
  values ('match_advanced',%L,%L,%L,now())$f$,pg_temp.tid(4),pg_temp.mid(4,30),pg_temp.team(4,1))),'error 42501',
  'ACL: authenticated cannot insert into push_outbox');
select is(pg_temp.as_role_call('authenticated',format('update public.push_outbox set not_before=now() where id=%L',pg_temp.job(6))),
  'error 42501','ACL: authenticated cannot update push_outbox');
select is(pg_temp.as_role_call('anon',format('select * from public.push_message_v1(%L)',pg_temp.job(1))),'error 42501',
  'ACL: anon cannot read a next-match message');
select is(pg_temp.as_role_call('authenticated',format('select * from public.push_message_v1(%L)',pg_temp.job(1))),'error 42501',
  'ACL: authenticated cannot read a next-match message');
select is(pg_temp.as_role_call('anon',format('select * from public.push_recipients_v1(%L)',pg_temp.job(1))),'error 42501',
  'ACL: anon cannot read next-match recipients');
select is(pg_temp.as_role_call('authenticated',format('select * from public.push_recipients_v1(%L)',pg_temp.job(1))),'error 42501',
  'ACL: authenticated cannot read next-match recipients');
select is(pg_temp.as_role_call('anon',format('select * from public.claim_push_outbox_v1(%L)',pg_temp.job(6))),'error 42501',
  'ACL: anon cannot claim a next-match row');
select is(pg_temp.as_role_call('authenticated',format('select * from public.claim_push_outbox_v1(%L)',pg_temp.job(6))),'error 42501',
  'ACL: authenticated cannot claim a next-match row');
select is(pg_temp.as_role_call('authenticated','select private.enqueue_match_advanced_push_v1()'),'error 42501',
  'ACL: authenticated cannot call the trigger function');
select is(pg_temp.as_role_call('service_role','select private.dispatch_due_push_v1()'),'error 42501','ACL: service_role cannot run the job');

-- CRON (unchanged) ----------------------------------------------------------------------
select is((select schedule||'|'||command||'|'||username||'|'||active::text from cron.job where jobname='push-due-minutely'),
  '* * * * *|select private.dispatch_due_push_v1();|postgres|true','CRON: push-due-minutely every minute, fixed command');
select is((select count(*)::int from cron.job where jobname='push-cleanup-daily'),1,'CRON: push-cleanup-daily kept');

select * from finish();
rollback;
