begin;
select no_plan();
-- M26 (prelaunch slice H-web, web v1.26.0): push reliability.
-- Plan: tmp/hweb-plan.md (H3, H4, H6, H8, H9, F1-F8, C1). The down -> up
-- check is supabase/tests/push_reliability_rollback_test.sql.
-- Runs against the shared DB with M26 applied; everything rolls back:
--   printf 'create extension if not exists pgtap with schema extensions;\n' > $TMPDIR/pgtap-prelude.sql
--   scripts/pgtap-rollback-run.sh $TMPDIR/pgtap-prelude.sql supabase/tests/push_reliability_test.sql
-- When M26 is not applied to the local DB, also pass
-- supabase/migrations/20261031090000_push_reliability.sql right after the
-- prelude. now() is fixed inside the transaction, so "time passes" is
-- simulated by moving created_at / retry_at back. Vault dispatch secrets are
-- created only around the minutely-job calls and removed transaction-locally;
-- queued HTTP rows roll back.

create function pg_temp.pr_id(n integer) returns uuid language sql immutable as $$
  select ('f2620000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;
-- Tournament t (1 = owner A, 2 = owner B, 3 = owner A, H8), match k.
create function pg_temp.tid(t integer) returns uuid language sql immutable as $$ select pg_temp.pr_id(100+t); $$;
create function pg_temp.mid(t integer, k integer) returns uuid language sql immutable as $$
  select pg_temp.pr_id(1000+t*100+k);
$$;
create function pg_temp.team(t integer, k integer, s integer) returns uuid language sql immutable as $$
  select pg_temp.pr_id(10000+t*1000+k*10+s);
$$;
create function pg_temp.row(target uuid) returns public.push_outbox language sql stable as $$
  select o from public.push_outbox as o where o.id=target;
$$;
create function pg_temp.claim(target uuid) returns public.push_outbox language plpgsql as $$
declare r public.push_outbox;
begin
  execute 'set local role service_role';
  select * into r from public.claim_push_outbox_v1(target);
  execute 'reset role'; return r;
end;
$$;
create function pg_temp.complete2(target uuid, token uuid, err text default null) returns boolean language plpgsql as $$
declare ok boolean;
begin
  execute 'set local role service_role';
  ok := public.complete_push_outbox_v2(target,token,err);
  execute 'reset role'; return ok;
end;
$$;
create function pg_temp.defer(target uuid, token uuid, cursor_id uuid, seconds integer) returns boolean language plpgsql as $$
declare ok boolean;
begin
  execute 'set local role service_role';
  ok := public.defer_push_outbox_v1(target,token,cursor_id,seconds);
  execute 'reset role'; return ok;
end;
$$;
create function pg_temp.checkpoint(target uuid, token uuid, cursor_id uuid) returns boolean language plpgsql as $$
declare ok boolean;
begin
  execute 'set local role service_role';
  ok := public.checkpoint_push_outbox_v1(target,token,cursor_id);
  execute 'reset role'; return ok;
end;
$$;
-- Lease end moved into the past ("five minutes passed").
create function pg_temp.expire_lease(target uuid) returns void language sql as $$
  update public.push_outbox set retry_at=now()-interval '1 second' where id=target;
$$;
-- Claim (moving an active lease back first) and complete with the fresh token.
create function pg_temp.deliver(target uuid) returns boolean language plpgsql as $$
declare r public.push_outbox;
begin
  r := pg_temp.claim(target);
  return pg_temp.complete2(target,r.claim_token,null);
end;
$$;
-- HTTP requests queued for one outbox id in this transaction.
create function pg_temp.posts(target uuid) returns integer language sql stable as $$
  select count(*)::int from net.http_request_queue
  where convert_from(body,'UTF8')::jsonb = jsonb_build_object('id',target);
$$;
-- finished-by-this-job / last_error / dispatch_posts / queued POSTs
create function pg_temp.state(target uuid) returns text language sql stable as $$
  select coalesce((sent_at=now())::text,'open')||'/'||coalesce(last_error,'-')||'/'||dispatch_posts||'/'||pg_temp.posts(target)
  from public.push_outbox where id=target;
$$;
create function pg_temp.secrets_on() returns void language plpgsql as $$
begin
  perform vault.create_secret('tap-dispatch','push_dispatch_secret');
  perform vault.create_secret('https://push-reliability.example.test/functions/v1/push-dispatch','push_dispatch_url');
end;
$$;
create function pg_temp.secrets_off() returns void language sql as $$
  delete from vault.secrets where name in ('push_dispatch_secret','push_dispatch_url');
$$;
create function pg_temp.results(t integer, k integer) returns integer language sql stable as $$
  select count(*)::int from public.push_outbox where match_id=pg_temp.mid(t,k) and kind='match_result';
$$;
-- The newest match_result row of a match.
create function pg_temp.result_row(t integer, k integer) returns uuid language sql stable as $$
  select id from public.push_outbox where match_id=pg_temp.mid(t,k) and kind='match_result'
  order by created_at desc, id desc limit 1;
$$;
-- post_announcement_v1 as user u (1 = A, 2 = B).
create function pg_temp.post(u integer, t integer, body text, key uuid) returns jsonb language plpgsql as $$
declare result jsonb;
begin
  perform set_config('request.jwt.claim.sub',pg_temp.pr_id(u)::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.pr_id(u),'role','authenticated')::text,true);
  execute 'set local role authenticated';
  result := public.post_announcement_v1(pg_temp.tid(t),body,key);
  execute 'reset role';
  return result;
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
create function pg_temp.acl(signature text) returns text[] language sql stable as $$
  select array_agg(grantee::regrole::text||':'||privilege_type order by grantee::regrole::text)
  from aclexplode((select proacl from pg_proc where oid=to_regprocedure(signature)));
$$;
create function pg_temp.announcements(t integer) returns integer language sql stable as $$
  select count(*)::int from public.announcements where tournament_id=pg_temp.tid(t);
$$;
create function pg_temp.announcement_rows(t integer) returns integer language sql stable as $$
  select count(*)::int from public.push_outbox where tournament_id=pg_temp.tid(t) and kind='announcement';
$$;

-- Fixture ------------------------------------------------------------------------
-- No dispatch HTTP while rows are inserted (transaction-local).
select pg_temp.secrets_off();
insert into auth.users(id,email) values
  (pg_temp.pr_id(1),'push-reliability-a@example.test'),(pg_temp.pr_id(2),'push-reliability-b@example.test');
insert into public.tournaments(id,owner_id,name,public_slug)
select pg_temp.tid(t),pg_temp.pr_id(case when t=2 then 2 else 1 end),'Reliability '||t,'push-reliability-tap-'||t
from generate_series(1,3) as t;
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.pr_id(200+t),pg_temp.tid(t),'Open',1 from generate_series(1,3) as t;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.pr_id(300+t),pg_temp.tid(t),pg_temp.pr_id(200+t),1,'Round robin','round_robin',
  '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'
from generate_series(1,3) as t;
-- Tournament 1: matches 1..13, tournament 3: matches 1..18. Every match is
-- pending at court 1 with a start time 10 minutes ago.
create temporary table fixture_matches as
select 1 as t, k from generate_series(1,13) as k
union all select 3, k from generate_series(1,18) as k;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.team(f.t,f.k,s),pg_temp.tid(f.t),pg_temp.pr_id(200+f.t),'隊'||f.k||'-'||s,f.k*10+s
from fixture_matches as f cross join generate_series(1,2) as s;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,court_no,scheduled_at)
select pg_temp.mid(f.t,f.k),pg_temp.tid(f.t),pg_temp.pr_id(200+f.t),pg_temp.pr_id(300+f.t),'rr:g1:r1:m'||f.k,1,1,
  pg_temp.team(f.t,f.k,1),pg_temp.team(f.t,f.k,2),1,date_trunc('minute',now())-interval '10 minutes'
from fixture_matches as f;
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where id in (pg_temp.tid(1),pg_temp.tid(2),pg_temp.tid(3));
set local session_replication_role=origin;

-- SCHEMA ----------------------------------------------------------------------------
select is((select array_agg(column_name::text||':'||data_type||':'||is_nullable||':'||coalesce(column_default,'') order by column_name)
  from information_schema.columns where table_schema='public' and table_name='push_outbox'
    and column_name in ('retry_at','claim_token','send_cursor')),
  array['claim_token:uuid:YES:','retry_at:timestamp with time zone:YES:','send_cursor:uuid:YES:'],
  'SCHEMA: push_outbox gains retry_at, claim_token, send_cursor (nullable, no default)');
select is((select data_type||':'||is_nullable from information_schema.columns
  where table_schema='public' and table_name='announcements' and column_name='client_key'),'uuid:YES',
  'SCHEMA: announcements.client_key is a nullable uuid');
select is((select indexdef from pg_indexes where schemaname='public' and indexname='announcements_client_key_idx'),
  'CREATE UNIQUE INDEX announcements_client_key_idx ON public.announcements USING btree (tournament_id, client_key) WHERE (client_key IS NOT NULL)',
  'INDEX: one announcement per (tournament, client_key)');
select ok(to_regclass('public.push_outbox_match_result_idx') is null,'INDEX: the M20 one-result-per-match index is gone');
select is((select indexdef from pg_indexes where schemaname='public' and indexname='push_outbox_match_result_open_idx'),
  'CREATE UNIQUE INDEX push_outbox_match_result_open_idx ON public.push_outbox USING btree (match_id) WHERE ((kind = ''match_result''::text) AND (claimed_at IS NULL) AND (sent_at IS NULL))',
  'INDEX: one unclaimed, unsent match_result row per match');
select is((select pg_get_triggerdef(oid) from pg_trigger where tgrelid='public.matches'::regclass and tgname='matches_enqueue_push'),
  'CREATE TRIGGER matches_enqueue_push AFTER UPDATE OF status, score_a, score_b ON public.matches FOR EACH ROW EXECUTE FUNCTION private.enqueue_match_push_v1()',
  'TRIGGER: matches_enqueue_push also fires on score changes');

-- ACL AND ATTRIBUTES (F7) -------------------------------------------------------------
select ok((select bool_and(p.prosecdef and p.proconfig=array['search_path=""'] and p.proowner='postgres'::regrole)
  from (values ('public.claim_push_outbox_v1(uuid)'),('public.complete_push_outbox_v2(uuid,uuid,text)'),
    ('public.defer_push_outbox_v1(uuid,uuid,uuid,integer)'),('public.checkpoint_push_outbox_v1(uuid,uuid,uuid)'),
    ('private.dispatch_due_push_v1()'),('private.enqueue_match_push_v1()'),
    ('public.post_announcement_v1(uuid,text,uuid)')) as f(signature)
  join pg_proc as p on p.oid=to_regprocedure(f.signature)) and (select count(*) from (values
    ('public.claim_push_outbox_v1(uuid)'),('public.complete_push_outbox_v2(uuid,uuid,text)'),
    ('public.defer_push_outbox_v1(uuid,uuid,uuid,integer)'),('public.checkpoint_push_outbox_v1(uuid,uuid,uuid)'),
    ('private.dispatch_due_push_v1()'),('private.enqueue_match_push_v1()'),
    ('public.post_announcement_v1(uuid,text,uuid)')) as f(signature) where to_regprocedure(f.signature) is not null)=7,
  'ATTR: every new or replaced function exists, is SECURITY DEFINER, search_path empty, owned by postgres');
select is(pg_temp.acl('public.claim_push_outbox_v1(uuid)'),array['postgres:EXECUTE','service_role:EXECUTE'],'ACL: claim is service_role only');
select is(pg_temp.acl('public.complete_push_outbox_v2(uuid,uuid,text)'),array['postgres:EXECUTE','service_role:EXECUTE'],'ACL: complete_v2 is service_role only');
select is(pg_temp.acl('public.defer_push_outbox_v1(uuid,uuid,uuid,integer)'),array['postgres:EXECUTE','service_role:EXECUTE'],'ACL: defer is service_role only');
select is(pg_temp.acl('public.checkpoint_push_outbox_v1(uuid,uuid,uuid)'),array['postgres:EXECUTE','service_role:EXECUTE'],'ACL: checkpoint is service_role only');
select is(pg_temp.acl('public.complete_push_outbox_v1(uuid,text)'),array['postgres:EXECUTE','service_role:EXECUTE'],'ACL: complete v1 kept for the old Edge Function');
select is(pg_temp.acl('private.dispatch_due_push_v1()'),array['postgres:EXECUTE'],'ACL: dispatch_due_push_v1 owner-only');
select is(pg_temp.acl('private.enqueue_match_push_v1()'),array['postgres:EXECUTE'],'ACL: enqueue_match_push_v1 owner-only');
select is(pg_temp.acl('public.post_announcement_v1(uuid,text,uuid)'),array['authenticated:EXECUTE','postgres:EXECUTE'],
  'ACL: post_announcement_v1 is authenticated only');
select ok(to_regprocedure('public.post_announcement_v1(uuid,text)') is null,'ACL: the two-argument post_announcement_v1 is gone');
select is((select count(*)::int from (values ('anon'),('authenticated')) as r(role) cross join (values
    ('public.claim_push_outbox_v1(uuid)'),('public.complete_push_outbox_v2(uuid,uuid,text)'),
    ('public.defer_push_outbox_v1(uuid,uuid,uuid,integer)'),('public.checkpoint_push_outbox_v1(uuid,uuid,uuid)'),
    ('private.dispatch_due_push_v1()'),('private.enqueue_match_push_v1()')) as f(signature)
  where has_function_privilege(r.role,to_regprocedure(f.signature),'EXECUTE')),0,
  'ACL: anon and authenticated execute none of the push service functions');
select is((select array_agg(r.role order by r.role) from (values ('anon'),('service_role')) as r(role)
  where has_function_privilege(r.role,'public.post_announcement_v1(uuid,text,uuid)'::regprocedure,'EXECUTE')),null,
  'ACL: anon and service_role cannot post announcements');
select is(pg_temp.as_role_call('anon',format('select public.post_announcement_v1(%L::uuid,%L,null)',pg_temp.tid(1),'x')),
  'error 42501','ACL: anon call is denied');
select is(pg_temp.as_role_call('authenticated',format('select public.complete_push_outbox_v2(%L::uuid,%L::uuid)',pg_temp.pr_id(9),pg_temp.pr_id(9))),
  'error 42501','ACL: authenticated cannot call complete_v2');

-- H3 LEASE AND TOKENS (F1, F8, C1) ----------------------------------------------------
insert into public.push_outbox(id,kind,tournament_id,match_id) values
  (pg_temp.pr_id(501),'match_started',pg_temp.tid(1),pg_temp.mid(1,1)),
  (pg_temp.pr_id(502),'match_started',pg_temp.tid(1),pg_temp.mid(1,2));
create temporary table claims(n integer primary key, r public.push_outbox);
insert into claims values (1,pg_temp.claim(pg_temp.pr_id(501)));
select ok((select (r).id=pg_temp.pr_id(501) and (r).attempts=1 and (r).claim_token is not null and (r).claimed_at is not null
    and (r).send_cursor is null and (r).retry_at between clock_timestamp()+interval '4 minutes' and clock_timestamp()+interval '5 minutes'
  from claims where n=1),'H3: claim returns the row with a fresh token and a 5-minute lease');
select is((pg_temp.claim(pg_temp.pr_id(501))).id,null,'H3: an active lease is not claimed again');
-- The worker dies: no complete. Five minutes later the lease is due.
select pg_temp.expire_lease(pg_temp.pr_id(501));
insert into claims values (2,pg_temp.claim(pg_temp.pr_id(501)));
select ok((select (b.r).id=pg_temp.pr_id(501) and (b.r).attempts=2 and (b.r).claim_token is not null
    and (b.r).claim_token<>(a.r).claim_token from claims as a, claims as b where a.n=1 and b.n=2),
  'H3: a due lease is claimed again with a new token');
select is(pg_temp.complete2(pg_temp.pr_id(501),(select (r).claim_token from claims where n=1)),false,
  'H3: the stale worker cannot complete (old token)');
select is(pg_temp.checkpoint(pg_temp.pr_id(501),(select (r).claim_token from claims where n=1),pg_temp.pr_id(9001)),false,
  'H3: the stale worker cannot checkpoint');
select is(pg_temp.defer(pg_temp.pr_id(501),(select (r).claim_token from claims where n=1),pg_temp.pr_id(9001),30),false,
  'H3: the stale worker cannot defer');
select is(pg_temp.complete2(pg_temp.pr_id(501),null),false,'F8: a null token never completes');
select ok((pg_temp.row(pg_temp.pr_id(501))).sent_at is null and (pg_temp.row(pg_temp.pr_id(501))).send_cursor is null,
  'H3: the failed calls changed nothing');
-- F1 checkpoint: cursor saved, lease extended.
update public.push_outbox set retry_at=now()+interval '1 minute' where id=pg_temp.pr_id(501);
select is(pg_temp.checkpoint(pg_temp.pr_id(501),(select (r).claim_token from claims where n=2),pg_temp.pr_id(9001)),true,
  'F1: checkpoint with the current token');
select ok((select send_cursor=pg_temp.pr_id(9001) and retry_at>clock_timestamp()+interval '4 minutes' and sent_at is null
    and claim_token=(select (r).claim_token from claims where n=2) from public.push_outbox where id=pg_temp.pr_id(501)),
  'F1: checkpoint saves the cursor and extends the lease; the token stays');
-- H4 defer: keeps the row claimed and unsent, saves the cursor, clamps the delay, drops the token.
select is(pg_temp.defer(pg_temp.pr_id(501),(select (r).claim_token from claims where n=2),pg_temp.pr_id(9002),5),true,
  'H4: defer with the current token');
select ok((select sent_at is null and claimed_at is not null and claim_token is null and send_cursor=pg_temp.pr_id(9002)
    and retry_at-clock_timestamp() between interval '10 seconds' and interval '15 seconds' from public.push_outbox where id=pg_temp.pr_id(501)),
  'H4: defer keeps the row unsent, saves the cursor, clears the token, waits at least 15 s');
select is(pg_temp.defer(pg_temp.pr_id(501),(select (r).claim_token from claims where n=2),pg_temp.pr_id(9003),30),false,
  'H4: the deferring worker gave up its token');
select is(pg_temp.complete2(pg_temp.pr_id(501),(select (r).claim_token from claims where n=2)),false,
  'H4: a deferred row cannot be completed with the old token');
select is(pg_temp.complete2(pg_temp.pr_id(501),null),false,'F8: complete_v2(id, null) on a deferred row -> false');
select is((pg_temp.claim(pg_temp.pr_id(501))).id,null,'H4: a deferred row is not claimed before retry_at');
select pg_temp.expire_lease(pg_temp.pr_id(501));
insert into claims values (3,pg_temp.claim(pg_temp.pr_id(501)));
select ok((select (r).send_cursor=pg_temp.pr_id(9002) and (r).attempts=3 and (r).claim_token is not null from claims where n=3),
  'H4: re-claim returns the saved cursor');
select is(pg_temp.defer(pg_temp.pr_id(501),(select (r).claim_token from claims where n=3),pg_temp.pr_id(9002),100000),true,
  'H4: defer with a huge delay');
select ok((select retry_at-clock_timestamp() between interval '590 seconds' and interval '600 seconds'
  from public.push_outbox where id=pg_temp.pr_id(501)),'H4: the delay is capped at 600 s');
select pg_temp.expire_lease(pg_temp.pr_id(501));
insert into claims values (4,pg_temp.claim(pg_temp.pr_id(501)));
select is(pg_temp.defer(pg_temp.pr_id(501),(select (r).claim_token from claims where n=4),null,null),true,'H4: defer with no cursor and no delay');
select ok((select send_cursor is null and retry_at-clock_timestamp() between interval '10 seconds' and interval '15 seconds'
  from public.push_outbox where id=pg_temp.pr_id(501)),'H4: a null delay waits 15 s; a null cursor restarts from the first recipient');
select pg_temp.expire_lease(pg_temp.pr_id(501));
insert into claims values (5,pg_temp.claim(pg_temp.pr_id(501)));
select is(pg_temp.complete2(pg_temp.pr_id(501),(select (r).claim_token from claims where n=5)),true,'C1: complete_v2 with the current token');
select ok((select sent_at is not null and last_error is null and claim_token is null and attempts=5
  from public.push_outbox where id=pg_temp.pr_id(501)),'C1: complete_v2 sets sent_at, keeps last_error null and clears claim_token');
select is(pg_temp.complete2(pg_temp.pr_id(501),(select (r).claim_token from claims where n=5)),false,'C1: a sent row is not completed twice');
select is((pg_temp.claim(pg_temp.pr_id(501))).id,null,'H3: a sent row is never claimed again');
insert into claims values (6,pg_temp.claim(pg_temp.pr_id(502)));
select is(pg_temp.complete2(pg_temp.pr_id(502),(select (r).claim_token from claims where n=6),'secret token abc'),true,
  'H4: complete_v2 with an unknown error text');
select is((pg_temp.row(pg_temp.pr_id(502))).last_error,'dispatch_failed','H4: an unknown error text is stored as dispatch_failed');

-- MINUTELY JOB (H3, H4, H6, F2) ---------------------------------------------------------
-- Rows inserted directly (no HTTP: secrets are off):
--  511 immediate, unclaimed, 2 min old           -> POSTed again (lost insert POST)
--  512 immediate, unclaimed, 30 s old            -> not yet
--  513 immediate, unclaimed, 2 min old, 6 POSTs  -> cap reached
--  514 immediate, unclaimed, 16 min old, 3 POSTs -> undelivered
--  515 immediate, unclaimed, 16 min old, 1 POST  -> expired
--  516 claimed, lease due, 2 claims              -> POSTed again
--  517 claimed, lease due, 5 claims              -> expo_failed
--  518 claimed, lease due, 6 POSTs               -> cap reached
--  519 claimed, lease active, 61 min old         -> undelivered (F2)
--  520 claimed, lease active, 5 min old          -> untouched
--  521 match_changed, pending match whose time has passed, due -> POSTed (H6)
--  522 match_changed, match already playing      -> expired (H6)
update public.matches set status='playing' where id=pg_temp.mid(1,12);
insert into public.push_outbox(id,kind,tournament_id,match_id,created_at,dispatch_posts) values
  (pg_temp.pr_id(511),'match_started',pg_temp.tid(1),pg_temp.mid(1,3),now()-interval '2 minutes',0),
  (pg_temp.pr_id(512),'match_started',pg_temp.tid(1),pg_temp.mid(1,4),now()-interval '30 seconds',0),
  (pg_temp.pr_id(513),'match_started',pg_temp.tid(1),pg_temp.mid(1,5),now()-interval '2 minutes',6),
  (pg_temp.pr_id(514),'match_started',pg_temp.tid(1),pg_temp.mid(1,6),now()-interval '16 minutes',3),
  (pg_temp.pr_id(515),'match_started',pg_temp.tid(1),pg_temp.mid(1,7),now()-interval '16 minutes',1);
insert into public.push_outbox(id,kind,tournament_id,match_id,created_at,claimed_at,retry_at,claim_token,attempts,dispatch_posts) values
  (pg_temp.pr_id(516),'match_result',pg_temp.tid(1),pg_temp.mid(1,8),now()-interval '7 minutes',now()-interval '6 minutes',now()-interval '1 minute',gen_random_uuid(),2,1),
  (pg_temp.pr_id(517),'match_result',pg_temp.tid(1),pg_temp.mid(1,9),now()-interval '30 minutes',now()-interval '6 minutes',now()-interval '1 minute',gen_random_uuid(),5,4),
  (pg_temp.pr_id(518),'match_result',pg_temp.tid(1),pg_temp.mid(1,10),now()-interval '10 minutes',now()-interval '6 minutes',now()-interval '1 minute',gen_random_uuid(),2,6),
  (pg_temp.pr_id(519),'match_result',pg_temp.tid(1),pg_temp.mid(1,11),now()-interval '61 minutes',now()-interval '1 minute',now()+interval '4 minutes',gen_random_uuid(),1,1),
  (pg_temp.pr_id(520),'match_result',pg_temp.tid(1),pg_temp.mid(1,13),now()-interval '5 minutes',now()-interval '1 minute',now()+interval '4 minutes',gen_random_uuid(),1,1);
insert into public.push_outbox(id,kind,tournament_id,match_id,created_at,not_before,prev_court_no,prev_scheduled_at) values
  (pg_temp.pr_id(521),'match_changed',pg_temp.tid(1),pg_temp.mid(1,1),now()-interval '3 minutes',now()-interval '1 minute',2,now()),
  (pg_temp.pr_id(522),'match_changed',pg_temp.tid(1),pg_temp.mid(1,12),now()-interval '3 minutes',now()-interval '1 minute',2,now());
select pg_temp.secrets_on();
select lives_ok('select private.dispatch_due_push_v1()','JOB: minutely job runs');
select is(pg_temp.state(pg_temp.pr_id(511)),'open/-/1/1','H3: an immediate row whose insert POST was lost is POSTed again after 1 minute');
select is(pg_temp.state(pg_temp.pr_id(512)),'open/-/0/0','H3: an immediate row younger than 1 minute is left to the insert POST');
select is(pg_temp.state(pg_temp.pr_id(513)),'open/-/6/0','F2: an unclaimed row with 6 POSTs is not POSTed again');
select is(pg_temp.state(pg_temp.pr_id(514)),'true/undelivered/3/0','JOB: unclaimed 15 minutes after three POSTs -> undelivered');
select is(pg_temp.state(pg_temp.pr_id(515)),'true/expired/1/0','JOB: unclaimed 15 minutes -> expired');
select is(pg_temp.state(pg_temp.pr_id(516)),'open/-/2/1','H3: a claimed row whose lease is due is POSTed again');
select ok((select claimed_at is not null and sent_at is null from public.push_outbox where id=pg_temp.pr_id(516)),
  'H3: the job does not unclaim; the next claim takes the due lease');
select is(pg_temp.state(pg_temp.pr_id(517)),'true/expo_failed/4/0','H3: lease due after five claims -> expo_failed');
select is((pg_temp.row(pg_temp.pr_id(517))).claim_token,null,'H3: the given-up row has no token');
select is(pg_temp.state(pg_temp.pr_id(518)),'open/-/6/0','F2: a claimed row with 6 POSTs is not POSTed again');
select is(pg_temp.state(pg_temp.pr_id(519)),'true/undelivered/1/0','F2: a claimed row created more than 60 minutes ago -> undelivered');
select is(pg_temp.state(pg_temp.pr_id(520)),'open/-/1/0','H3: an active lease is left alone');
select is(pg_temp.state(pg_temp.pr_id(521)),'open/-/1/1','H6: a pending match whose time has passed is POSTed, not expired');
select is(pg_temp.state(pg_temp.pr_id(522)),'true/expired/0/0','H6: a match that already started -> expired');
-- Time passes: 518 reaches 60 minutes, 513 reaches 15 minutes.
update public.push_outbox set created_at=now()-interval '61 minutes' where id=pg_temp.pr_id(518);
update public.push_outbox set created_at=now()-interval '16 minutes' where id=pg_temp.pr_id(513);
select lives_ok('select private.dispatch_due_push_v1()','JOB: runs again');
select is(pg_temp.state(pg_temp.pr_id(518)),'true/undelivered/6/0','F2: the capped claimed row ends undelivered at 60 minutes');
select is(pg_temp.state(pg_temp.pr_id(513)),'true/undelivered/6/0','F2: the capped unclaimed row ends undelivered at 15 minutes');
select is(pg_temp.state(pg_temp.pr_id(511)),'open/-/2/2','JOB: each run POSTs a still-unclaimed immediate row once');
select pg_temp.secrets_off();

-- H8 RESULT AFTER REOPEN OR CORRECTION (F4) ------------------------------------------------
-- Tournament 3, direct match updates (the trigger fires on any writer).
update public.matches set score_a=13,score_b=5,status='done' where id=pg_temp.mid(3,1);
select is(pg_temp.results(3,1),1,'H8: pending -> done adds one result row');
update public.matches set score_a=13,score_b=7 where id=pg_temp.mid(3,1);
select is(pg_temp.results(3,1),1,'H8: a score change while the row is unsent reuses it');
update public.matches set status='done' where id=pg_temp.mid(3,1);
select is(pg_temp.results(3,1),1,'H8: done -> done without a score change adds nothing');
select is(pg_temp.deliver(pg_temp.result_row(3,1)),true,'H8: first result row sent');
update public.matches set score_a=13,score_b=9 where id=pg_temp.mid(3,1);
select is(pg_temp.results(3,1),2,'H8: a score correction after the result was sent adds a row');
select is(pg_temp.deliver(pg_temp.result_row(3,1)),true,'H8: second result row sent');
update public.matches set score_a=13,score_b=10 where id=pg_temp.mid(3,1);
select is(pg_temp.results(3,1),3,'H8: another correction adds a third row');
select is(pg_temp.deliver(pg_temp.result_row(3,1)),true,'H8: third result row sent');
update public.matches set score_a=13,score_b=11 where id=pg_temp.mid(3,1);
select is(pg_temp.results(3,1),3,'H8: a fourth row on the same Asia/Taipei day is skipped');
update public.matches set score_a=13,score_b=5,status='done' where id=pg_temp.mid(3,2);
select is(pg_temp.deliver(pg_temp.result_row(3,2)),true,'H8: match 2 result sent');
update public.matches set score_a=null,score_b=null,status='playing' where id=pg_temp.mid(3,2);
select is(pg_temp.results(3,2),1,'H8: reopening adds nothing');
update public.matches set score_a=12,score_b=13,status='done' where id=pg_temp.mid(3,2);
select is(pg_temp.results(3,2),2,'H8: done -> playing -> done after the result was sent adds a row');
-- F4: 30 correction rows per tournament per day. Matches 3..17 get three sent
-- rows each (two corrections each, plus the three above).
insert into public.push_outbox(kind,tournament_id,match_id,claimed_at,sent_at,attempts)
select 'match_result',pg_temp.tid(3),pg_temp.mid(3,k),now(),now(),1 from generate_series(3,17) as k cross join generate_series(1,3);
update public.matches set score_a=13,score_b=1,status='done' where id=pg_temp.mid(3,18);
select is(pg_temp.results(3,18),1,'F4: the first result of a match is not a correction and is still added');
select is(pg_temp.deliver(pg_temp.result_row(3,18)),true,'F4: match 18 result sent');
update public.matches set score_a=13,score_b=2 where id=pg_temp.mid(3,18);
select is(pg_temp.results(3,18),1,'F4: a correction above 30 per tournament per day is skipped');
update public.matches set score_a=13,score_b=3 where id=pg_temp.mid(1,2);
select is((select count(*)::int from public.push_outbox where match_id=pg_temp.mid(1,2) and kind='match_result'),0,
  'H8: a score change on a match that is not done adds nothing');

-- H9 ANNOUNCEMENT IDEMPOTENCY (F3) --------------------------------------------------------
create temporary table posted(n integer primary key, r jsonb);
insert into posted values (1,pg_temp.post(1,1,'Hello',pg_temp.pr_id(7001)));
select ok((select r->>'ok'='true' and r ? 'id' and not r ? 'replayed' from posted where n=1),'H9: first post with a key succeeds');
select is((select client_key from public.announcements where id=(select (r->>'id')::uuid from posted where n=1)),pg_temp.pr_id(7001),
  'H9: the key is stored');
insert into posted values (2,pg_temp.post(1,1,'  Hello'||E'\n',pg_temp.pr_id(7001)));
select is((select r from posted where n=2),jsonb_build_object('ok',true,'id',(select r->'id' from posted where n=1),'replayed',true),
  'H9: same key and same (trimmed) body -> replayed with the first id');
select is(pg_temp.announcements(1)||'/'||pg_temp.announcement_rows(1),'1/1','H9: the replay adds no announcement and no outbox row');
select is(pg_temp.post(1,1,'Hello again',pg_temp.pr_id(7001)),'{"ok":false,"code":"client_key_conflict"}'::jsonb,
  'F3: same key and another body -> client_key_conflict');
select is(pg_temp.announcements(1)||'/'||pg_temp.announcement_rows(1),'1/1','F3: the conflict adds nothing');
select ok(pg_temp.post(1,1,'Hello',pg_temp.pr_id(7002))->>'id'<>(select r->>'id' from posted where n=1),
  'H9: another key posts a new announcement');
select ok(pg_temp.post(1,1,'Hello',null)->>'ok'='true' and pg_temp.post(1,1,'Hello',null)->>'ok'='true',
  'H9: no key keeps the old behavior (two posts)');
select is(pg_temp.announcements(1)||'/'||pg_temp.announcement_rows(1),'4/4','H9: one announcement and one outbox row per new post');
select set_config('request.jwt.claim.sub',pg_temp.pr_id(1)::text,true),
  set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.pr_id(1),'role','authenticated')::text,true);
select is(pg_temp.as_role_call('authenticated',format(
    $f$select public.post_announcement_v1(tournament_id => %L::uuid, body => 'Named')$f$,pg_temp.tid(1))),'ok',
  'H9: the old two-argument named call still resolves');
select is(pg_temp.announcements(1),5,'H9: the named call posted');
-- Soft-deleted rows still replay.
update public.announcements set deleted_at=now() where id=(select (r->>'id')::uuid from posted where n=1);
select is(pg_temp.post(1,1,'Hello',pg_temp.pr_id(7001))->>'replayed','true','H9: a soft-deleted announcement still replays');
-- The daily limit (10) counts undeleted posts; a replay works at the limit.
insert into public.announcements(tournament_id,body,created_by)
select pg_temp.tid(1),'Filler '||n,pg_temp.pr_id(1) from generate_series(1,6) as n;
select is(pg_temp.post(1,1,'Eleventh',pg_temp.pr_id(7003)),'{"ok":false,"code":"daily_limit"}'::jsonb,'H9: a new key at the limit -> daily_limit');
select is(pg_temp.post(1,1,'Hello',pg_temp.pr_id(7001))->>'replayed','true','H9: a replay at the limit still succeeds');
select is(pg_temp.announcements(1)||'/'||pg_temp.announcement_rows(1),'11/5','H9: replays never add rows');
-- Another owner's key: owner check first, nothing leaks.
select is(pg_temp.post(2,2,'B note',pg_temp.pr_id(7004))->>'ok','true','H9: owner B posts with a key');
select is(pg_temp.post(1,2,'B note',pg_temp.pr_id(7004)),'{"ok":false,"code":"not_found"}'::jsonb,
  'F3: owner A replaying B''s key on B''s tournament -> not_found, no id');
select is(pg_temp.post(1,2,'Other',null),'{"ok":false,"code":"not_found"}'::jsonb,'H9: another owner''s tournament is still rejected');
select is(pg_temp.announcements(2)||'/'||pg_temp.announcement_rows(2),'1/1','H9: B''s tournament unchanged by A');
select is(pg_temp.post(1,1,'',pg_temp.pr_id(7005)),'{"ok":false,"code":"invalid_body"}'::jsonb,'H9: body validation still applies with a key');

select * from finish();
rollback;
