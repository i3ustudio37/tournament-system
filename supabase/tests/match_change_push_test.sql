begin;
select plan(127);
-- M22 (push B P5a, web v1.23.0): court/time change notifications.
-- Plan: docs/push-p5-change-notifications-plan.md §3.6 items 1, 2, 7 and 8.
-- The down -> up check is supabase/tests/match_change_rollback_test.sql and
-- the two-transaction check is supabase/tests/match_change_concurrency.sh.
-- Runs against the shared DB with M22 applied; everything rolls back:
--   printf 'create extension if not exists pgtap with schema extensions;\n' > $TMPDIR/pgtap-prelude.sql
--   scripts/pgtap-rollback-run.sh $TMPDIR/pgtap-prelude.sql supabase/tests/match_change_push_test.sql
-- When M22 is not applied to the local DB, also pass
-- supabase/migrations/20261027090000_match_change_push.sql right after the
-- prelude. now() is fixed inside the transaction, so "time passes" is
-- simulated by moving created_at / not_before back. Vault dispatch secrets
-- are created and removed transaction-locally; queued HTTP rows roll back.

create function pg_temp.mc_id(n integer) returns uuid language sql immutable as $$
  select ('f2200000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.tid(t integer) returns uuid language sql immutable as $$ select pg_temp.mc_id(100+t); $$;
create function pg_temp.did(t integer) returns uuid language sql immutable as $$ select pg_temp.mc_id(200+t); $$;
create function pg_temp.mid(t integer, k integer) returns uuid language sql immutable as $$
  select pg_temp.mc_id(1000+t*100+k);
$$;
create function pg_temp.team(t integer, k integer, s integer) returns uuid language sql immutable as $$
  select pg_temp.mc_id(10000+t*1000+k*10+s);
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
create function pg_temp.request() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',pg_temp.mc_id(1)::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.mc_id(1),'role','authenticated')::text,true);
  perform set_config('private.schedule_revision_markers','',true);
end;
$$;
-- The real organiser RPC (7 parameters), keeping the match's exact_time.
create function pg_temp.adjust_at(t integer, k integer, court integer, ts timestamptz) returns jsonb language plpgsql as $$
declare revision bigint; exact boolean; result jsonb;
begin
  perform pg_temp.request();
  select schedule_revision into revision from public.tournaments where id=pg_temp.tid(t);
  select exact_time into exact from public.matches where id=pg_temp.mid(t,k);
  execute 'set local role authenticated';
  result := public.adjust_match_v1(pg_temp.tid(t),pg_temp.did(t),pg_temp.mid(t,k),revision,court,ts,coalesce(exact,true));
  execute 'reset role';
  return result;
end;
$$;
create function pg_temp.adjust(t integer, k integer, court integer, h integer, mi integer) returns jsonb language sql as $$
  select pg_temp.adjust_at(t,k,court,pg_temp.at(h,mi));
$$;
create function pg_temp.changes(t integer, k integer) returns integer language sql stable as $$
  select count(*)::int from public.push_outbox where match_id=pg_temp.mid(t,k) and kind='match_changed';
$$;
create function pg_temp.open_row(t integer, k integer) returns public.push_outbox language sql stable as $$
  select o from public.push_outbox as o where o.match_id=pg_temp.mid(t,k) and o.kind='match_changed'
    and o.claimed_at is null and o.sent_at is null;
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
create function pg_temp.message(target uuid) returns jsonb language plpgsql as $$
declare msg jsonb;
begin
  execute 'set local role service_role';
  select to_jsonb(r) into msg from public.push_message_v1(target) as r;
  execute 'reset role'; return msg;
end;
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
-- HTTP requests queued for one outbox id in this transaction.
create function pg_temp.posts(target uuid) returns integer language sql stable as $$
  select count(*)::int from net.http_request_queue
  where convert_from(body,'UTF8')::jsonb = jsonb_build_object('id',target);
$$;
create function pg_temp.post_change_row(t integer, k integer, created timestamptz, finished boolean, err text default null)
returns void language sql as $$
  insert into public.push_outbox(kind,tournament_id,match_id,not_before,prev_court_no,prev_scheduled_at,created_at,sent_at,last_error)
  values ('match_changed',pg_temp.tid(t),pg_temp.mid(t,k),created+interval '2 minutes',1,pg_temp.at(10,0),created,
    case when finished then created+interval '3 minutes' end,err);
$$;

delete from vault.secrets where name in ('push_dispatch_secret','push_dispatch_url');
insert into auth.users(id,email) values (pg_temp.mc_id(1),'match-change-owner@example.test');
-- 1 main published, 2 private, 3 unpublished, 4 tournament limit.
insert into public.tournaments(id,owner_id,name,public_slug)
select pg_temp.tid(n),pg_temp.mc_id(1),'Change '||n,'match-change-tap-'||n from generate_series(1,4) as n;
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.did(n),pg_temp.tid(n),'Open',1 from generate_series(1,4) as n;
insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute,breaks)
select pg_temp.mc_id(400+n),pg_temp.tid(n),pg_temp.day(),1,480,1320,'[]' from generate_series(1,4) as n;
insert into public.division_days(tournament_id,division_id,event_day_id)
select pg_temp.tid(n),pg_temp.did(n),pg_temp.mc_id(400+n) from generate_series(1,4) as n;
insert into public.courts(id,tournament_id,court_no,name)
select pg_temp.mc_id(600+n*10+c),pg_temp.tid(n),c,c||' 號場' from generate_series(1,4) as n cross join generate_series(1,3) as c;
insert into public.division_courts(tournament_id,division_id,court_id,court_no)
select pg_temp.tid(n),pg_temp.did(n),pg_temp.mc_id(600+n*10+c),c from generate_series(1,4) as n cross join generate_series(1,3) as c;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.mc_id(300+n),pg_temp.tid(n),pg_temp.did(n),1,'Round robin','round_robin',
  '{"format":"round_robin","groupCount":1,"advanceCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'
from generate_series(1,4) as n;
-- Tournament 1 has matches 1..21, the others 1..3; two own teams per match.
create temporary table fixture_matches as
select 1 as t, k from generate_series(1,21) as k
union all select t, k from generate_series(2,4) as t cross join generate_series(1,3) as k;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.team(f.t,f.k,s),pg_temp.tid(f.t),pg_temp.did(f.t),'隊'||f.k||'-'||s,f.k*10+s
from fixture_matches as f cross join generate_series(1,2) as s;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.tid(f.t),pg_temp.did(f.t),pg_temp.mc_id(300+f.t),pg_temp.team(f.t,f.k,s),1,f.k*10+s
from fixture_matches as f cross join generate_series(1,2) as s;
-- Seeded at court 1, 10:00 on the test day; match 1/13 has no placement,
-- 1/16 is an estimated ("約") time.
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,
  team_a_id,team_b_id,court_no,scheduled_at,exact_time,status)
select pg_temp.mid(f.t,f.k),pg_temp.tid(f.t),pg_temp.did(f.t),pg_temp.mc_id(300+f.t),'rr:g1:r1:m'||f.k,1,1,
  pg_temp.team(f.t,f.k,1),pg_temp.team(f.t,f.k,2),
  case when (f.t,f.k)=(1,13) then null else 1 end,
  case when (f.t,f.k)=(1,13) then null else pg_temp.at(10,0) end,
  (f.t,f.k)<>(1,16),'pending'
from fixture_matches as f;
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where owner_id=pg_temp.mc_id(1);
update public.tournaments set is_public=false where id=pg_temp.tid(2);
update public.tournaments set published_at=null where id=pg_temp.tid(3);
set local session_replication_role=origin;
-- Devices: 1 follows team A of 1/15, 2 follows team B of 1/15, 3 follows
-- 1/2 team A, 4 follows tournament 1 only (no team).
insert into public.push_devices(install_id,secret_hash,expo_token)
select pg_temp.mc_id(90000+n),sha256(convert_to(repeat('A',43),'UTF8')),'ExpoPushToken[mc-'||n||']'
from generate_series(1,4) as n;
insert into public.push_subscriptions(install_id,tournament_id,team_id) values
  (pg_temp.mc_id(90001),pg_temp.tid(1),pg_temp.team(1,15,1)),
  (pg_temp.mc_id(90002),pg_temp.tid(1),pg_temp.team(1,15,2)),
  (pg_temp.mc_id(90003),pg_temp.tid(1),pg_temp.team(1,2,1)),
  (pg_temp.mc_id(90004),pg_temp.tid(1),null);

-- SCHEMA (§3.2 columns, CHECK, open-row index) -----------------------------------
select is((select array_agg(column_name::text||':'||data_type||':'||is_nullable||':'||coalesce(column_default,'') order by column_name)
  from information_schema.columns where table_schema='public' and table_name='push_outbox'
    and column_name in ('not_before','prev_court_no','prev_scheduled_at','dispatch_posts')),
  array['dispatch_posts:smallint:NO:0','not_before:timestamp with time zone:YES:',
    'prev_court_no:integer:YES:','prev_scheduled_at:timestamp with time zone:YES:'],
  'SCHEMA: four new push_outbox columns with matching types');
select is((select data_type from information_schema.columns where table_schema='public' and table_name='matches' and column_name='court_no')
  ||'/'||(select data_type from information_schema.columns where table_schema='public' and table_name='matches' and column_name='scheduled_at'),
  'integer/timestamp with time zone','SCHEMA: prev_* types follow matches.court_no/scheduled_at');
select ok((select pg_get_constraintdef(oid) like '%match_changed%' from pg_constraint
  where conrelid='public.push_outbox'::regclass and conname='push_outbox_kind_allowed_check'),'CHECK: match_changed is an allowed kind');
select ok((select indexdef like '%UNIQUE%(match_id)%match_changed%claimed_at IS NULL%sent_at IS NULL%' from pg_indexes
  where indexname='push_outbox_match_changed_open_idx'),'INDEX: one open match_changed row per match');
create function pg_temp.bad_row(sql text) returns text language plpgsql as $$
begin
  execute sql; return 'inserted';
exception when check_violation then return 'check';
end;
$$;
select is(pg_temp.bad_row(format($f$insert into public.push_outbox(kind,tournament_id,match_id) values ('match_changed',%L,%L)$f$,
  pg_temp.tid(1),pg_temp.mid(1,21))),'check','CHECK: match_changed needs not_before');
select is(pg_temp.bad_row(format($f$insert into public.push_outbox(kind,tournament_id,match_id,not_before) values ('match_started',%L,%L,now())$f$,
  pg_temp.tid(1),pg_temp.mid(1,21))),'check','CHECK: not_before only on match_changed');
select is(pg_temp.bad_row(format($f$insert into public.push_outbox(kind,tournament_id,match_id,prev_court_no) values ('match_result',%L,%L,1)$f$,
  pg_temp.tid(1),pg_temp.mid(1,21))),'check','CHECK: prev_court_no only on match_changed');
select is(pg_temp.bad_row(format($f$insert into public.push_outbox(kind,tournament_id,match_id,announcement_id,not_before)
  values ('match_changed',%L,%L,gen_random_uuid(),now())$f$,pg_temp.tid(1),pg_temp.mid(1,21))),'check',
  'CHECK: match_changed cannot carry an announcement');
select is(pg_temp.bad_row(format($f$insert into public.push_outbox(kind,tournament_id,not_before) values ('match_changed',%L,now())$f$,
  pg_temp.tid(1))),'check','CHECK: match_changed needs a match');

-- INVALID PAYLOAD (§3.6 item 8) -----------------------------------------------
create temporary table outbox_before as select count(*)::bigint as n from public.push_outbox;
select is(pg_temp.adjust_at(1,1,null,pg_temp.at(11,0))->>'code','invalid_payload','PAYLOAD: empty court is invalid_payload');
select is(pg_temp.adjust_at(1,1,2,null)->>'code','invalid_payload','PAYLOAD: empty time is invalid_payload');
select is(pg_temp.adjust(1,13,2,11,0)->>'code','invalid_payload','PAYLOAD: match without a placement is invalid_payload');
select is((select count(*)::bigint from public.push_outbox),(select n from outbox_before),'PAYLOAD: invalid_payload adds no push_outbox row');
select is((select court_no::text||'/'||scheduled_at::text from public.matches where id=pg_temp.mid(1,1)),
  '1/'||pg_temp.at(10,0)::text,'PAYLOAD: invalid_payload leaves the match unchanged');

-- ENQUEUE / DEBOUNCE (§3.6 item 1) --------------------------------------------
select is(pg_temp.adjust(1,1,2,10,0)->'ok','true'::jsonb,'ENQUEUE: court change succeeds');
select is(pg_temp.changes(1,1),1,'ENQUEUE: court change enqueues one row');
select is((select (r).not_before from (select pg_temp.open_row(1,1) as r) as x),now()+interval '2 minutes',
  'ENQUEUE: not_before is now() + 2 minutes');
select is((select (r).prev_court_no::text||'/'||(r).prev_scheduled_at::text||'/'||(r).dispatch_posts::text
  from (select pg_temp.open_row(1,1) as r) as x),'1/'||pg_temp.at(10,0)::text||'/0','ENQUEUE: prev_* are the old values');
select ok((select (r).created_at between now() and clock_timestamp() from (select pg_temp.open_row(1,1) as r) as x),
  'ENQUEUE: created_at is the insert time');
-- One simulated minute later, two more changes within the 2 minutes.
update public.push_outbox set created_at=created_at-interval '1 minute',not_before=not_before-interval '1 minute'
where match_id=pg_temp.mid(1,1) and kind='match_changed';
select is(pg_temp.adjust(1,1,3,10,30)->'ok','true'::jsonb,'DEBOUNCE: second change succeeds');
select is(pg_temp.adjust(1,1,3,11,0)->'ok','true'::jsonb,'DEBOUNCE: third change succeeds');
select is(pg_temp.changes(1,1),1,'DEBOUNCE: three changes within 2 minutes stay one row');
select is((select (r).prev_court_no::text||'/'||(r).prev_scheduled_at::text from (select pg_temp.open_row(1,1) as r) as x),
  '1/'||pg_temp.at(10,0)::text,'DEBOUNCE: prev_* keep the first old values');
select is((select (r).not_before from (select pg_temp.open_row(1,1) as r) as x),now()+interval '2 minutes',
  'DEBOUNCE: a later change moves not_before to now() + 2 minutes');
select is((select court_no::text||'/'||scheduled_at::text from public.matches where id=pg_temp.mid(1,1)),
  '3/'||pg_temp.at(11,0)::text,'DEBOUNCE: the match has the latest placement');
-- Same court and time: no change.
select is(pg_temp.adjust(1,3,1,10,0)->'ok','true'::jsonb,'ENQUEUE: unchanged placement still succeeds');
select is(pg_temp.changes(1,3),0,'ENQUEUE: unchanged court and time enqueue nothing');
-- Not pending.
update public.matches set status='playing' where id=pg_temp.mid(1,4);
select is(pg_temp.adjust(1,4,2,15,0)->'ok','true'::jsonb,'ENQUEUE: moving a playing match succeeds');
select is(pg_temp.changes(1,4),0,'ENQUEUE: playing match enqueues nothing');
-- Private and unpublished tournaments.
select is(pg_temp.adjust(2,1,2,10,0)->'ok','true'::jsonb,'ENQUEUE: private tournament adjust succeeds');
select is(pg_temp.changes(2,1),0,'ENQUEUE: private tournament enqueues nothing');
select is(pg_temp.adjust(3,1,2,10,0)->'ok','true'::jsonb,'ENQUEUE: unpublished tournament adjust succeeds');
select is(pg_temp.changes(3,1),0,'ENQUEUE: unpublished tournament enqueues nothing');
-- No webhook POST for a row that has a not_before (even with secrets set).
select vault.create_secret('tap-dispatch','push_dispatch_secret');
select vault.create_secret('https://match-change.example.test/functions/v1/push-dispatch','push_dispatch_url');
select is(pg_temp.adjust(1,21,2,10,0)->'ok','true'::jsonb,'WEBHOOK: change with dispatch secrets succeeds');
select is(pg_temp.posts((pg_temp.open_row(1,21)).id),0,'WEBHOOK: match_changed insert is not POSTed immediately');
delete from vault.secrets where name in ('push_dispatch_secret','push_dispatch_url');

-- MAX DELAY: a change every minute for 15 minutes ------------------------------
select is(pg_temp.adjust(1,7,2,10,0)->'ok','true'::jsonb,'MAXDELAY: first change succeeds');
create function pg_temp.max_delay() returns setof text language plpgsql as $$
declare i integer; r public.push_outbox; worst interval := interval '-1 day';
begin
  for i in 1..15 loop
    update public.push_outbox set created_at=created_at-interval '1 minute',not_before=not_before-interval '1 minute'
    where match_id=pg_temp.mid(1,7) and kind='match_changed';
    if (pg_temp.adjust(1,7,2+(i%2),10,0)->>'ok') <> 'true' then
      return next fail('MAXDELAY: change '||i||' failed');
    end if;
    r := pg_temp.open_row(1,7);
    if r.not_before - r.created_at > worst then worst := r.not_before - r.created_at; end if;
  end loop;
  return next is(pg_temp.changes(1,7),1,'MAXDELAY: fifteen changes stay one row');
  return next ok(worst <= interval '10 minutes','MAXDELAY: not_before never exceeds created_at + 10 minutes');
  r := pg_temp.open_row(1,7);
  return next ok(r.created_at between now()-interval '15 minutes' and clock_timestamp()-interval '15 minutes',
    'MAXDELAY: created_at stays the first change');
  return next is(r.not_before,r.created_at+interval '10 minutes','MAXDELAY: not_before capped at created_at + 10 minutes');
  return next is(r.prev_court_no::text||'/'||r.prev_scheduled_at::text,'1/'||pg_temp.at(10,0)::text,
    'MAXDELAY: prev_* keep the first old values');
end;
$$;
select * from pg_temp.max_delay();

-- PV1-c: a POSTed row keeps not_before; an un-POSTed row moves per least() -------
select is(pg_temp.adjust(1,8,2,10,0)->'ok','true'::jsonb,'PV1-c: first change succeeds');
update public.push_outbox set dispatch_posts=1,not_before=now()-interval '1 minute'
where match_id=pg_temp.mid(1,8) and kind='match_changed';
select is(pg_temp.adjust(1,8,3,10,0)->'ok','true'::jsonb,'PV1-c: change after a POST succeeds');
select is((select (r).not_before::text||'/'||(r).prev_court_no::text||'/'||(r).prev_scheduled_at::text
  from (select pg_temp.open_row(1,8) as r) as x),
  (now()-interval '1 minute')::text||'/1/'||pg_temp.at(10,0)::text,'PV1-c: dispatch_posts=1 keeps not_before and prev_*');
select is(pg_temp.changes(1,8),1,'PV1-c: still one row');
update public.push_outbox set dispatch_posts=0,created_at=now()-interval '9 minutes',not_before=now()-interval '1 minute'
where match_id=pg_temp.mid(1,8) and kind='match_changed';
select is(pg_temp.adjust(1,8,2,10,0)->'ok','true'::jsonb,'PV1-c: change of an un-POSTed row succeeds');
select is((select (r).not_before from (select pg_temp.open_row(1,8) as r) as x),now()+interval '1 minute',
  'PV1-c: dispatch_posts=0 moves to least(now()+2min, created_at+10min)');

-- LIMITS (per match 3 a Taipei day of any status, per tournament 60) -------------
select pg_temp.post_change_row(1,5,now()-interval '3 hours',true,'expired');
select pg_temp.post_change_row(1,5,now()-interval '2 hours',true,'undelivered');
select pg_temp.post_change_row(1,5,now()-interval '1 hour',true);
update public.push_outbox set created_at=greatest(created_at,pg_temp.today_start())
where match_id=pg_temp.mid(1,5) and kind='match_changed';
select is(pg_temp.adjust(1,5,2,10,0)->'ok','true'::jsonb,'LIMIT: 4th change of a match still adjusts');
select is(pg_temp.changes(1,5),3,'LIMIT: 4th change a day (skipped rows count) enqueues nothing');
select is((select court_no from public.matches where id=pg_temp.mid(1,5)),2,'LIMIT: the over-limit adjustment is applied');
-- Taipei day rollover: rows before Taipei midnight do not count.
select pg_temp.post_change_row(1,6,pg_temp.today_start()-interval '1 second',true) from generate_series(1,3);
select pg_temp.post_change_row(1,6,pg_temp.today_start(),true) from generate_series(1,2);
select is(pg_temp.adjust(1,6,2,10,0)->'ok','true'::jsonb,'ROLLOVER: change succeeds');
select is((select count(*)::int from public.push_outbox where match_id=pg_temp.mid(1,6) and kind='match_changed'
  and claimed_at is null and sent_at is null),1,'ROLLOVER: yesterday (Taipei) rows do not count; 3rd today enqueues');
update public.push_outbox set sent_at=now() where match_id=pg_temp.mid(1,6) and kind='match_changed' and sent_at is null;
select is(pg_temp.adjust(1,6,3,10,0)->'ok','true'::jsonb,'ROLLOVER: 4th change today succeeds');
select is(pg_temp.changes(1,6),6,'ROLLOVER: rows from Taipei midnight count; 4th today enqueues nothing');
-- Per tournament: 59 today plus 5 from yesterday on match 4/1.
select pg_temp.post_change_row(4,1,now()-interval '1 minute',true) from generate_series(1,59);
update public.push_outbox set created_at=greatest(created_at,pg_temp.today_start())
where match_id=pg_temp.mid(4,1) and kind='match_changed';
select pg_temp.post_change_row(4,1,pg_temp.today_start()-interval '1 hour',true) from generate_series(1,5);
select is(pg_temp.adjust(4,2,2,10,0)->'ok','true'::jsonb,'LIMIT: 60th change of the tournament succeeds');
select is(pg_temp.changes(4,2),1,'LIMIT: 60th change of the tournament today enqueues');
select is(pg_temp.adjust(4,3,2,10,0)->'ok','true'::jsonb,'LIMIT: 61st change of the tournament still adjusts');
select is(pg_temp.changes(4,3),0,'LIMIT: 61st change of the tournament today enqueues nothing');

-- FAIL-SOFT: a failing enqueue never fails adjust_match_v1 ----------------------
savepoint failing_enqueue;
alter table public.push_outbox add constraint tap_block_match_changed check (kind <> 'match_changed') not valid;
create temporary table revision_before as select schedule_revision as r from public.tournaments where id=pg_temp.tid(1);
select is(pg_temp.adjust(1,12,2,10,0),jsonb_build_object('version',1,'ok',true,'revision',(select r+1 from revision_before)),
  'FAILSOFT: adjust_match_v1 returns ok and the next revision when the enqueue fails');
select is((select court_no from public.matches where id=pg_temp.mid(1,12)),2,'FAILSOFT: the adjustment is applied');
select is(pg_temp.changes(1,12),0,'FAILSOFT: no row from the failing enqueue');
rollback to failing_enqueue;

-- CLAIM / RECIPIENTS / MESSAGE ----------------------------------------------------
select is(pg_temp.adjust(1,15,2,10,0)->'ok','true'::jsonb,'CLAIM: court-only change succeeds');
select is(pg_temp.claim((pg_temp.open_row(1,15)).id),0,'CLAIM: a row before not_before cannot be claimed');
create temporary table claim_target as select (pg_temp.open_row(1,15)).id as id;
update public.push_outbox set not_before=now()-interval '1 second' where id=(select id from claim_target);
select is(pg_temp.claim((select id from claim_target)),1,'CLAIM: a due row can be claimed');
select is(pg_temp.recipients((select id from claim_target)),array[pg_temp.mc_id(90001),pg_temp.mc_id(90002)],
  'RECIPIENTS: followers of either team; not tournament-only or other teams');
select is(pg_temp.message((select id from claim_target)),jsonb_build_object(
  'kind','match_changed','tournament_code','match-change-tap-1','tournament_name','Change 1','match_id',pg_temp.mid(1,15),
  'round_no',1,'court_no',2,'team_a_id',pg_temp.team(1,15,1),'team_a_name','隊15-1','team_b_id',pg_temp.team(1,15,2),
  'team_b_name','隊15-2','announcement_id',null,'announcement_body',null,'score_a',null,'score_b',null,
  'scheduled_at',pg_temp.at(10,0),'exact_time',true,'court_changed',true,'time_changed',false,'subject_team_id',null),
  'MESSAGE: current court/time, court_changed only, no prev_*');
select is(pg_temp.adjust(1,16,1,14,30)->'ok','true'::jsonb,'MESSAGE: time-only change of an estimated time succeeds');
update public.push_outbox set not_before=now()-interval '1 second' where match_id=pg_temp.mid(1,16) and kind='match_changed';
select is(pg_temp.claim((pg_temp.open_row(1,16)).id),1,'MESSAGE: time-only row can be claimed when due');
select is((select m->>'court_changed'||'/'||(m->>'time_changed')||'/'||(m->>'exact_time')||'/'||((m->>'scheduled_at')::timestamptz)::text
  from (select pg_temp.message(id) as m from public.push_outbox where match_id=pg_temp.mid(1,16) and kind='match_changed') as x),
  'false/true/false/'||pg_temp.at(14,30)::text,'MESSAGE: time_changed only, exact_time false, new time');
-- Changed back to the original placement: no recipients, no message.
select is(pg_temp.adjust(1,2,2,10,0)->'ok','true'::jsonb,'BACK: change succeeds');
select is(pg_temp.adjust(1,2,1,10,0)->'ok','true'::jsonb,'BACK: change back succeeds');
update public.push_outbox set not_before=now()-interval '1 second' where match_id=pg_temp.mid(1,2) and kind='match_changed';
create temporary table back_target as select (pg_temp.open_row(1,2)).id as id;
select is(pg_temp.claim((select id from back_target)),1,'BACK: row can be claimed when due');
select is(pg_temp.recipients((select id from back_target)),'{}'::uuid[],'BACK: changed back -> no recipients');
select is(pg_temp.message((select id from back_target)),null,'BACK: changed back -> no message');
-- A match that started after the change: no recipients.
update public.matches set status='playing' where id=pg_temp.mid(1,15);
select is(pg_temp.recipients((select id from claim_target)),'{}'::uuid[],'RECIPIENTS: no longer pending -> none');
select is(pg_temp.message((select id from claim_target)),null,'MESSAGE: no longer pending -> none');

update public.matches set scheduled_at=pg_temp.at(16,0) where id=pg_temp.mid(1,15);

-- MINUTELY JOB (§3.6 item 7) -------------------------------------------------------
-- 1/9 expired (PV1-a), 1/10 undelivered (PV1-b), 1/19 posted three times but
-- recent, 1/11 match time passed but still pending (due, H6), 1/14 and 1/20 due,
-- 1/17 not yet due.
select is((select count(*)::int from unnest(array[9,10,11,14,17,19,20]) as k where pg_temp.adjust(1,k,2,10,0)->>'ok'='true'),7,
  'JOB: seven job fixtures adjusted');
update public.push_outbox set not_before=now()-interval '16 minutes',created_at=now()-interval '18 minutes'
where match_id=pg_temp.mid(1,9) and kind='match_changed';
update public.push_outbox set not_before=now()-interval '16 minutes',created_at=now()-interval '18 minutes',dispatch_posts=3
where match_id=pg_temp.mid(1,10) and kind='match_changed';
update public.push_outbox set not_before=now()-interval '5 minutes',dispatch_posts=3
where match_id=pg_temp.mid(1,19) and kind='match_changed';
update public.push_outbox set not_before=now()-interval '1 minute' where match_id=pg_temp.mid(1,11) and kind='match_changed';
update public.matches set scheduled_at=date_trunc('minute',now())-interval '1 minute' where id=pg_temp.mid(1,11);
update public.push_outbox set not_before=now()-interval '1 minute'
where match_id in (pg_temp.mid(1,14),pg_temp.mid(1,20)) and kind='match_changed';
update public.push_outbox set not_before=now()+interval '1 minute' where match_id=pg_temp.mid(1,17) and kind='match_changed';
create temporary table job_rows as
select k, o.id from unnest(array[9,10,11,14,17,19,20]) as k
join public.push_outbox as o on o.match_id=pg_temp.mid(1,k) and o.kind='match_changed' and o.sent_at is null;
create function pg_temp.job(k integer) returns uuid language sql stable as $$ select id from job_rows where job_rows.k=$1; $$;
create function pg_temp.row_state(k integer) returns text language sql stable as $$
  select coalesce((sent_at=now())::text,'open')||'/'||coalesce(last_error,'-')||'/'||dispatch_posts
  from public.push_outbox where id=pg_temp.job(k);
$$;
-- Without dispatch secrets: rows are finished, nothing is POSTed.
savepoint no_secrets;
select lives_ok('select private.dispatch_due_push_v1()','JOB: runs without Vault dispatch settings');
select is(pg_temp.row_state(14),'open/-/0','JOB: without Vault settings no POST is counted');
select is(pg_temp.row_state(9),'true/expired/0','JOB: without Vault settings rows are still finished');
rollback to no_secrets;
select vault.create_secret('tap-dispatch','push_dispatch_secret');
select vault.create_secret('https://match-change.example.test/functions/v1/push-dispatch','push_dispatch_url');
select lives_ok('select private.dispatch_due_push_v1()','JOB: minutely job runs');
select is(pg_temp.row_state(9),'true/expired/0','JOB: unclaimed 15 minutes after not_before -> expired');
select is(pg_temp.row_state(10),'true/undelivered/3','JOB: three POSTs and unclaimed 15 minutes -> undelivered');
select is(pg_temp.row_state(19),'open/-/3','JOB: dispatch_posts=3 not selected again');
-- H6 (M26): a pending match whose time passed is no longer expired; it is POSTed.
select is(pg_temp.row_state(11),'open/-/1','JOB: pending match with a passed match time is still POSTed (H6)');
select is(pg_temp.row_state(14)||' '||pg_temp.row_state(20),'open/-/1 open/-/1','JOB: due rows POSTed once each');
select is(pg_temp.row_state(17),'open/-/0','JOB: not-yet-due row is not POSTed');
select is(array[pg_temp.posts(pg_temp.job(9)),pg_temp.posts(pg_temp.job(10)),pg_temp.posts(pg_temp.job(11)),
  pg_temp.posts(pg_temp.job(14)),pg_temp.posts(pg_temp.job(17)),pg_temp.posts(pg_temp.job(19)),pg_temp.posts(pg_temp.job(20))],
  array[0,0,1,1,0,0,1],'JOB: HTTP requests only for the due rows');
select ok((select url='https://match-change.example.test/functions/v1/push-dispatch'
  and headers->>'x-push-dispatch-secret'='tap-dispatch' and headers->>'Content-Type'='application/json'
  and convert_from(body,'UTF8')::jsonb=jsonb_build_object('id',pg_temp.job(14))
  from net.http_request_queue where convert_from(body,'UTF8')::jsonb=jsonb_build_object('id',pg_temp.job(14))),
  'JOB: Vault URL/header and id-only body');
select is((select count(*)::int from public.push_outbox where id in (pg_temp.job(14),pg_temp.job(20)) and claimed_at is null),2,
  'JOB: the job never claims rows itself');
-- One failing POST does not stop the others and the job does not throw.
savepoint failing_post;
do $do$
begin
  execute format($f$create or replace function private.push_http_post_v1(url text, headers jsonb, body jsonb)
    returns bigint language plpgsql security definer set search_path = '' as $b$
    begin
      if body->>'id' = %L then raise exception 'test dispatch failure'; end if;
      return net.http_post(url := url, headers := headers, body := body);
    end; $b$;$f$,pg_temp.job(14));
end;
$do$;
select lives_ok('select private.dispatch_due_push_v1()','FAILSOFT: job survives a throwing POST');
select is(pg_temp.posts(pg_temp.job(14))||'/'||pg_temp.posts(pg_temp.job(20)),'1/2','FAILSOFT: other rows still POST');
select is(pg_temp.row_state(14)||' '||pg_temp.row_state(20),'open/-/2 open/-/2','FAILSOFT: a failed POST still counts');
rollback to failing_post;
savepoint broken_job;
create or replace function private.push_http_post_v1(url text, headers jsonb, body jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
begin raise exception using errcode='3F000',message='test missing net schema'; end;
$$;
select lives_ok('select private.dispatch_due_push_v1()','FAILSOFT: job survives every POST failing');
rollback to broken_job;
-- PV1-a: after 'expired' the next change creates a NEW sendable row.
create temporary table expired_before as select sent_at,last_error,dispatch_posts,not_before,prev_court_no,prev_scheduled_at
from public.push_outbox where id=pg_temp.job(9);
select is(pg_temp.adjust(1,9,3,11,0)->'ok','true'::jsonb,'PV1-a: change after expired succeeds');
select is(pg_temp.changes(1,9),2,'PV1-a: a new row is created');
select ok((pg_temp.open_row(1,9)).id<>pg_temp.job(9),'PV1-a: the open row is the new one');
select is((select (r).prev_court_no::text||'/'||(r).prev_scheduled_at::text||'/'||((r).not_before=now()+interval '2 minutes')::text
  from (select pg_temp.open_row(1,9) as r) as x),'2/'||pg_temp.at(10,0)::text||'/true',
  'PV1-a: new prev_* are the values before this change, not_before now()+2min');
update public.push_outbox set not_before=now()-interval '1 second' where id=(pg_temp.open_row(1,9)).id;
create temporary table pv1a_new as select (pg_temp.open_row(1,9)).id as id;
select lives_ok('select private.dispatch_due_push_v1()','PV1-a: job runs again');
select is((select dispatch_posts from public.push_outbox where id=(select id from pv1a_new))::int,1,'PV1-a: the job selects the new row');
select is(pg_temp.posts((select id from pv1a_new)),1,'PV1-a: the new row is POSTed');
select ok((select o.sent_at=b.sent_at and o.last_error=b.last_error and o.dispatch_posts=b.dispatch_posts
  and o.not_before=b.not_before and o.prev_court_no=b.prev_court_no and o.prev_scheduled_at=b.prev_scheduled_at
  from public.push_outbox as o, expired_before as b where o.id=pg_temp.job(9)),'PV1-a: the expired row is untouched');
-- PV1-b: after 'undelivered' the next change creates a new sendable row.
select is(pg_temp.adjust(1,10,3,10,0)->'ok','true'::jsonb,'PV1-b: change after undelivered succeeds');
select is((select (r).dispatch_posts::text||'/'||((r).not_before=now()+interval '2 minutes')::text||'/'||(r).prev_court_no::text
  from (select pg_temp.open_row(1,10) as r) as x),'0/true/2','PV1-b: a new sendable row');
select is((select last_error from public.push_outbox where id=pg_temp.job(10)),'undelivered','PV1-b: the old row stays undelivered');
delete from vault.secrets where name in ('push_dispatch_secret','push_dispatch_url');

-- TRIGGERS of the other kinds still POST immediately (§3.6 item 2) ---------------
select vault.create_secret('tap-dispatch','push_dispatch_secret');
select vault.create_secret('https://match-change.example.test/functions/v1/push-dispatch','push_dispatch_url');
update public.matches set status='playing' where id=pg_temp.mid(1,17);
select is(pg_temp.posts((select id from public.push_outbox where match_id=pg_temp.mid(1,17) and kind='match_started')),1,
  'TRIGGER: match_started still POSTs at insert');
update public.matches set status='done',score_a=13,score_b=5 where id=pg_temp.mid(1,18);
select is(pg_temp.posts((select id from public.push_outbox where match_id=pg_temp.mid(1,18) and kind='match_result')),1,
  'TRIGGER: match_result still POSTs at insert');
select pg_temp.request();
set local role authenticated;
select is(public.post_announcement_v1(pg_temp.tid(1),'場地調整')->'ok','true'::jsonb,'TRIGGER: announcement posts');
reset role;
select is(pg_temp.posts((select id from public.push_outbox where tournament_id=pg_temp.tid(1) and kind='announcement')),1,
  'TRIGGER: announcement still POSTs at insert');
select is((select not_before from public.push_outbox where match_id=pg_temp.mid(1,17) and kind='match_started'),null,
  'TRIGGER: other kinds have no not_before');
delete from vault.secrets where name in ('push_dispatch_secret','push_dispatch_url');

-- ACL / CRON (§3.6 item 7) -----------------------------------------------------
select is((select array_agg(r order by r) from unnest(array['public','anon','authenticated','service_role']) as r
  where case when r='public' then exists (select 1 from aclexplode((select proacl from pg_proc where oid='private.dispatch_due_push_v1()'::regprocedure)) as a where a.grantee=0)
    else has_function_privilege(r,'private.dispatch_due_push_v1()','execute') end),null,
  'ACL: dispatch_due_push_v1 has no EXECUTE for public/anon/authenticated/service_role');
select is((select proacl::text from pg_proc where oid='private.dispatch_due_push_v1()'::regprocedure),'{postgres=X/postgres}',
  'ACL: dispatch_due_push_v1 is owner-only');
select is((select proacl::text from pg_proc where oid='public.push_message_v1(uuid)'::regprocedure),
  '{postgres=X/postgres,service_role=X/postgres}','ACL: push_message_v1 is service_role only');
select is((select proacl::text from pg_proc where oid='public.adjust_match_v1(uuid,uuid,uuid,bigint,integer,timestamptz,boolean)'::regprocedure),
  '{postgres=X/postgres,authenticated=X/postgres}','ACL: 7-parameter adjust_match_v1 is authenticated only');
select is((select proacl::text from pg_proc where oid='public.adjust_match_v1(uuid,uuid,bigint,integer,timestamptz,boolean)'::regprocedure),
  '{postgres=X/postgres}','ACL: 6-parameter adjust_match_v1 stays empty');
select is((select proacl::text from pg_proc where oid='public.claim_push_outbox_v1(uuid)'::regprocedure),
  '{postgres=X/postgres,service_role=X/postgres}','ACL: claim_push_outbox_v1 unchanged');
select is((select pg_get_function_result('public.claim_push_outbox_v1(uuid)'::regprocedure)),'SETOF push_outbox',
  'ACL: claim_push_outbox_v1 signature unchanged');
select is(pg_temp.as_role_call('anon','select private.dispatch_due_push_v1()'),'error 42501','ACL: anon cannot run the job');
select is(pg_temp.as_role_call('authenticated','select private.dispatch_due_push_v1()'),'error 42501','ACL: authenticated cannot run the job');
select is(pg_temp.as_role_call('service_role','select private.dispatch_due_push_v1()'),'error 42501','ACL: service_role cannot run the job');
select is(pg_temp.as_role_call('anon',format('select * from public.push_message_v1(%L)',pg_temp.job(14))),'error 42501',
  'ACL: anon cannot read a change message');
select is(pg_temp.as_role_call('authenticated',format('select * from public.push_message_v1(%L)',pg_temp.job(14))),'error 42501',
  'ACL: authenticated cannot read a change message');
select is(pg_temp.as_role_call('anon',format('select * from public.push_recipients_v1(%L)',pg_temp.job(14))),'error 42501',
  'ACL: anon cannot read change recipients');
select is(pg_temp.as_role_call('authenticated',format('select * from public.claim_push_outbox_v1(%L)',pg_temp.job(14))),'error 42501',
  'ACL: authenticated cannot claim a change row');
select is(pg_temp.as_role_call('anon',format('select public.adjust_match_v1(%L,%L,%L,1,2,%L,true)',
  pg_temp.tid(1),pg_temp.did(1),pg_temp.mid(1,20),pg_temp.at(10,0))),'error 42501','ACL: anon cannot adjust');
select is((select schedule||'|'||command||'|'||username||'|'||active::text from cron.job where jobname='push-due-minutely'),
  '* * * * *|select private.dispatch_due_push_v1();|postgres|true','CRON: push-due-minutely every minute, fixed command');
select is((select count(*)::int from cron.job where jobname='push-cleanup-daily'),1,'CRON: push-cleanup-daily kept');

select * from finish();
rollback;
