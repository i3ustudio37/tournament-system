begin;
select plan(81);
-- M20 (push B P3, web v1.21.0): match result notifications.
-- Plan: docs/match-result-push-p3-plan.md §4 item 1. Item 2 (down -> up) is
-- supabase/tests/match_result_rollback_test.sql.
-- Runs against the shared DB with M20 applied; everything rolls back:
--   printf 'create extension if not exists pgtap with schema extensions;\n' > /tmp/pgtap-prelude.sql
--   scripts/pgtap-rollback-run.sh /tmp/pgtap-prelude.sql supabase/tests/match_result_push_test.sql
-- When M20 is not applied to the local DB, also pass
-- supabase/migrations/20261025090000_match_result_push.sql right after the
-- prelude. Vault dispatch secrets are removed transaction-locally, so no
-- dispatch HTTP request is queued.
-- M26 (prelaunch H, H8) replaces Q2=A "never resend": a result row is added
-- again after a reopen or score correction once the earlier row is claimed
-- or sent (3 per match, 30 corrections per tournament per Asia/Taipei day);
-- an unclaimed, unsent row is reused. The assertions below marked H8 follow
-- M26; supabase/tests/push_reliability_test.sql covers the caps.

create function pg_temp.mr_id(n integer) returns uuid language sql immutable as $$
  select ('f2000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.team(t integer, n integer) returns uuid language sql immutable as $$
  select pg_temp.mr_id(10000+t*100+n);
$$;
create function pg_temp.match(t integer) returns uuid language sql immutable as $$
  select pg_temp.mr_id(500+t);
$$;
create function pg_temp.request() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',pg_temp.mr_id(1)::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.mr_id(1),'role','authenticated')::text,true);
  perform set_config('private.schedule_revision_markers','',true);
end;
$$;
create function pg_temp.expected(t integer) returns jsonb language sql stable as $$
  select jsonb_build_object('id',m.id,'tournament_id',m.tournament_id,'division_id',m.division_id,'stage_id',m.stage_id,
    'match_key',m.match_key,'team_a_id',m.team_a_id,'team_b_id',m.team_b_id,
    'score_a',m.score_a,'score_b',m.score_b,'end_scores',m.end_scores,'status',m.status,
    'actual_started_at',m.actual_started_at) from public.matches as m where m.id=pg_temp.match(t);
$$;
-- The real organiser start RPC (pending -> playing, no score).
create function pg_temp.start(t integer) returns jsonb language plpgsql as $$
declare revision bigint; result jsonb;
begin
  perform pg_temp.request();
  select schedule_revision into revision from public.tournaments where id=pg_temp.mr_id(100+t);
  execute 'set local role authenticated';
  result := public.set_match_start_v1(pg_temp.mr_id(100+t),revision,
    jsonb_build_object('version',1,'action','start','expected',pg_temp.expected(t)));
  execute 'reset role';
  return result;
end;
$$;
-- The real scoring RPC used by saveScore and forfeitMatch (the only path to done).
create function pg_temp.score(t integer, a integer, b integer, status text) returns jsonb language plpgsql as $$
declare revision bigint; result jsonb;
begin
  perform pg_temp.request();
  select schedule_revision into revision from public.tournaments where id=pg_temp.mr_id(100+t);
  execute 'set local role authenticated';
  result := public.correct_match_score_v1(pg_temp.mr_id(100+t),revision,jsonb_build_object('version',1,'target',
    jsonb_build_object('expected',pg_temp.expected(t)-'actual_started_at','next',
      jsonb_build_object('score_a',a,'score_b',b,'end_scores',null,'status',status))));
  execute 'reset role';
  return result;
end;
$$;
-- Same, but an exception becomes text instead of aborting the test run.
create function pg_temp.try_score(t integer, a integer, b integer, status text) returns text language plpgsql as $$
begin
  return pg_temp.score(t,a,b,status)->>'code';
exception when others then
  return 'error ' || sqlstate;
end;
$$;
create function pg_temp.results(t integer) returns integer language sql stable as $$
  select count(*)::int from public.push_outbox where match_id=pg_temp.match(t) and kind='match_result';
$$;
create function pg_temp.starts(t integer) returns integer language sql stable as $$
  select count(*)::int from public.push_outbox where match_id=pg_temp.match(t) and kind='match_started';
$$;
create function pg_temp.outbox(t integer, k text) returns uuid language sql stable as $$
  -- H8: a match can have several result rows; the claimed (oldest) one first.
  select id from public.push_outbox where match_id=pg_temp.match(t) and kind=k
  order by claimed_at is null, created_at, id limit 1;
$$;
create function pg_temp.claim(target uuid) returns integer language plpgsql as $$
declare n integer;
begin
  execute 'set local role service_role';
  select count(*)::int into n from public.claim_push_outbox_v1(target);
  execute 'reset role'; return n;
end;
$$;
create function pg_temp.recipients(target uuid, after uuid default null, lim integer default 500) returns uuid[] language plpgsql as $$
declare ids uuid[];
begin
  execute 'set local role service_role';
  select coalesce(array_agg(r.install_id order by r.install_id),'{}') into ids from public.push_recipients_v1(target,after,lim) as r;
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

-- No dispatch HTTP from this test (transaction-local).
delete from vault.secrets where name in ('push_dispatch_secret','push_dispatch_url');
insert into auth.users(id,email) values (pg_temp.mr_id(1),'match-result-owner@example.test');
-- 1 playing->done, 2 forfeit, 3 done->done, 4 done->playing->done, 5 start only,
-- 6 private, 7 unpublished, 8 team B empty, 9 team A empty, 10 recipients and
-- message, 11 fail-soft, 12 CHECK fixture.
insert into public.tournaments(id,owner_id,name,public_slug)
select pg_temp.mr_id(100+n),pg_temp.mr_id(1),'Result '||n,'match-result-tap-'||n from generate_series(1,12) as n;
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.mr_id(200+n),pg_temp.mr_id(100+n),'Open',1 from generate_series(1,12) as n;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.team(t,n),pg_temp.mr_id(100+t),pg_temp.mr_id(200+t),'Team '||n,n
from generate_series(1,12) as t cross join generate_series(1,3) as n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.mr_id(300+n),pg_temp.mr_id(100+n),pg_temp.mr_id(200+n),1,'Round robin','round_robin',
  '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'
from generate_series(1,12) as n;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.mr_id(100+t),pg_temp.mr_id(200+t),pg_temp.mr_id(300+t),pg_temp.team(t,n),1,n
from generate_series(1,12) as t cross join generate_series(1,2) as n;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,court_no,team_a_id,team_b_id)
select pg_temp.match(n),pg_temp.mr_id(100+n),pg_temp.mr_id(200+n),pg_temp.mr_id(300+n),'rr:g1:r1:m1',2,1,
  case when n=10 then 3 end,
  case when n=9 then null else pg_temp.team(n,1) end,
  case when n=8 then null else pg_temp.team(n,2) end
from generate_series(1,12) as n;
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where owner_id=pg_temp.mr_id(1);
update public.tournaments set is_public=false where id=pg_temp.mr_id(106);
update public.tournaments set published_at=null where id=pg_temp.mr_id(107);
set local session_replication_role=origin;

-- CHECK / INDEX ------------------------------------------------------------------
select is((select array_agg(conname::text order by conname) from pg_constraint
  where conrelid='public.push_outbox'::regclass and contype='c'),
  array['push_outbox_attempts_check','push_outbox_kind_allowed_check','push_outbox_kind_target_check'],
  'CHECK: new named constraints present, M13 push_outbox_kind_check / push_outbox_check gone');
select ok((select pg_get_constraintdef(oid) like '%match_result%' from pg_constraint
  where conrelid='public.push_outbox'::regclass and conname='push_outbox_kind_allowed_check'),'CHECK: kind allows match_result');
savepoint check_fixture;
select lives_ok($$insert into public.push_outbox(kind,tournament_id,match_id) values ('match_result',pg_temp.mr_id(112),pg_temp.match(12))$$,
  'CHECK: match_result with match_id accepted');
select throws_ok($$insert into public.push_outbox(kind,tournament_id,match_id) values ('match_result',pg_temp.mr_id(112),pg_temp.match(12))$$,
  '23505',null,'INDEX: second match_result for the same match rejected');
rollback to check_fixture;
insert into public.announcements(id,tournament_id,body,created_by) values (pg_temp.mr_id(700),pg_temp.mr_id(112),'Fixture',pg_temp.mr_id(1));
select throws_ok($$insert into public.push_outbox(kind,tournament_id,match_id,announcement_id)
  values ('match_result',pg_temp.mr_id(112),pg_temp.match(12),pg_temp.mr_id(700))$$,'23514',null,'CHECK: match_result with announcement_id rejected');
select throws_ok($$insert into public.push_outbox(kind,tournament_id) values ('match_result',pg_temp.mr_id(112))$$,
  '23514',null,'CHECK: match_result without match_id rejected');
select throws_ok($$insert into public.push_outbox(kind,tournament_id,match_id) values ('match_corrected',pg_temp.mr_id(112),pg_temp.match(12))$$,
  '23514',null,'CHECK: unknown kind still rejected');
select throws_ok($$insert into public.push_outbox(kind,tournament_id,announcement_id) values ('match_started',pg_temp.mr_id(112),pg_temp.mr_id(700))$$,
  '23514',null,'CHECK: match_started binding unchanged');
delete from public.push_outbox where tournament_id=pg_temp.mr_id(112);
delete from public.announcements where id=pg_temp.mr_id(700);
select ok((select i.indisunique and pg_get_expr(i.indpred,i.indrelid)='((kind = ''match_result''::text) AND (claimed_at IS NULL) AND (sent_at IS NULL))'
  and pg_get_indexdef(i.indexrelid) like '%(match_id)%'
  from pg_index as i where i.indexrelid='public.push_outbox_match_result_open_idx'::regclass),
  'INDEX: unique on match_id for an unclaimed, unsent match_result row (H8)');
select ok(to_regclass('public.push_outbox_match_started_idx') is not null,'INDEX: match_started index kept');

-- TRIGGER --------------------------------------------------------------------------
select is(pg_temp.score(1,1,0,'playing')->>'code','applied','TRIGGER: fixture 1 started by scoring');
select is(pg_temp.score(1,13,7,'done')->>'code','applied','TRIGGER: playing -> done via correct_match_score_v1');
select is(pg_temp.results(1),1,'TRIGGER: playing -> done writes one match_result row');
select is(pg_temp.starts(1),1,'TRIGGER: playing -> done keeps the single match_started row');
select is((select jsonb_build_object('t',tournament_id,'a',announcement_id,'claimed',claimed_at,'sent',sent_at,'attempts',attempts)
  from public.push_outbox where id=pg_temp.outbox(1,'match_result')),
  jsonb_build_object('t',pg_temp.mr_id(101),'a',null,'claimed',null,'sent',null,'attempts',0),'TRIGGER: result row is a fresh unclaimed row');

select is(pg_temp.score(2,13,0,'done')->>'code','applied','TRIGGER: forfeit pending -> done via correct_match_score_v1');
select is(pg_temp.results(2),1,'TRIGGER: forfeit (pending -> done) writes one match_result row');
select is(pg_temp.starts(2),0,'TRIGGER: forfeit writes no match_started row');

select is(pg_temp.score(3,13,7,'done')->>'code','applied','TRIGGER: fixture 3 done');
delete from public.push_outbox where match_id=pg_temp.match(3);
select is(pg_temp.score(3,13,9,'done')->>'code','applied','TRIGGER: done -> done score correction applied');
select is(pg_temp.results(3),1,'TRIGGER: done -> done score correction writes a match_result row (H8)');
select is((select array[score_a,score_b] from public.matches where id=pg_temp.match(3)),array[13,9],'TRIGGER: corrected score saved');

select is(pg_temp.score(4,13,7,'done')->>'code','applied','TRIGGER: fixture 4 done');
select is(pg_temp.score(4,13,7,'playing')->>'code','applied','TRIGGER: done -> playing (reopen)');
select is(pg_temp.score(4,13,5,'done')->>'code','applied','TRIGGER: playing -> done again');
select is(pg_temp.results(4),1,'TRIGGER: done -> playing -> done stays one match_result row');

select is(pg_temp.start(5)->>'code','applied','TRIGGER: pending -> playing via set_match_start_v1');
select is(pg_temp.starts(5),1,'TRIGGER: pending -> playing writes the match_started row');
select is(pg_temp.results(5),0,'TRIGGER: pending -> playing writes no match_result row');

select is(pg_temp.score(6,13,7,'done')->>'code','applied','TRIGGER: private tournament scored');
select is(pg_temp.results(6),0,'TRIGGER: private tournament writes no match_result row');
update public.matches set score_a=13,score_b=7,status='done' where id in (pg_temp.match(7),pg_temp.match(8),pg_temp.match(9));
select is((select count(*)::int from public.matches where id in (pg_temp.match(7),pg_temp.match(8),pg_temp.match(9)) and status='done'),3,
  'TRIGGER: unpublished and one-team fixtures done');
select is(pg_temp.results(7),0,'TRIGGER: unpublished tournament writes no match_result row');
select is(pg_temp.results(8)+pg_temp.results(9),0,'TRIGGER: match with an empty team writes no match_result row');
select throws_ok($$update public.matches set team_a_id=team_b_id where id=pg_temp.match(12)$$,'23514',null,
  'TRIGGER: same team twice cannot exist (matches_distinct_teams), so it can never enqueue');
select ok((select pg_get_triggerdef(oid) like '%AFTER UPDATE OF status%' from pg_trigger
  where tgname='matches_enqueue_push' and tgrelid='public.matches'::regclass),'TRIGGER: trigger itself unchanged');

-- RECIPIENTS / MESSAGE (fixture 10: court 3, round 2) -------------------------------
insert into public.push_devices(install_id,secret_hash,expo_token)
select pg_temp.mr_id(900+n),sha256(convert_to(repeat('A',43),'UTF8')),'ExpoPushToken[mr'||n||']' from generate_series(1,6) as n;
insert into public.push_subscriptions(install_id,tournament_id,team_id) values
  (pg_temp.mr_id(901),pg_temp.mr_id(110),pg_temp.team(10,1)),
  (pg_temp.mr_id(902),pg_temp.mr_id(110),pg_temp.team(10,2)),
  (pg_temp.mr_id(903),pg_temp.mr_id(110),pg_temp.team(10,1)),
  (pg_temp.mr_id(903),pg_temp.mr_id(110),pg_temp.team(10,2)),
  (pg_temp.mr_id(904),pg_temp.mr_id(110),null),
  (pg_temp.mr_id(905),pg_temp.mr_id(110),pg_temp.team(10,3)),
  (pg_temp.mr_id(906),pg_temp.mr_id(105),pg_temp.team(5,1));
select is(pg_temp.score(10,1,0,'playing')->>'code','applied','MESSAGE: fixture 10 started');
select is(pg_temp.score(10,13,7,'done')->>'code','applied','MESSAGE: fixture 10 done');
select is(pg_temp.message(pg_temp.outbox(10,'match_result')),null,'MESSAGE: unclaimed result returns no row');
select is(pg_temp.claim(pg_temp.outbox(10,'match_result')),1,'MESSAGE: result row claimed');
select is(pg_temp.recipients(pg_temp.outbox(10,'match_result')),array[pg_temp.mr_id(901),pg_temp.mr_id(902),pg_temp.mr_id(903)],
  'RECIPIENTS: only devices following team A or B (not tournament-only, not team 3)');
select is((select r.team_ids from public.push_recipients_v1(pg_temp.outbox(10,'match_result')) as r where r.install_id=pg_temp.mr_id(903)),
  array[pg_temp.team(10,1),pg_temp.team(10,2)],'RECIPIENTS: both followed teams in one row, sorted');
select is(pg_temp.recipients(pg_temp.outbox(10,'match_result'),null,2),array[pg_temp.mr_id(901),pg_temp.mr_id(902)],'RECIPIENTS: p_limit pages');
select is(pg_temp.recipients(pg_temp.outbox(10,'match_result'),pg_temp.mr_id(902),2),array[pg_temp.mr_id(903)],'RECIPIENTS: p_after continues');
select is(pg_temp.recipients(pg_temp.outbox(10,'match_result'),null,0),array[pg_temp.mr_id(901),pg_temp.mr_id(902),pg_temp.mr_id(903)],
  'RECIPIENTS: p_limit 0 still treated as 500');
select is(pg_temp.message(pg_temp.outbox(10,'match_result')),
  jsonb_build_object('kind','match_result','tournament_code','match-result-tap-10','tournament_name','Result 10',
    'match_id',pg_temp.match(10),'round_no',2,'court_no',3,'team_a_id',pg_temp.team(10,1),'team_a_name','Team 1',
    'team_b_id',pg_temp.team(10,2),'team_b_name','Team 2','announcement_id',null,'announcement_body',null,
    'score_a',13,'score_b',7,'scheduled_at',null,'exact_time',false,'court_changed',null,'time_changed',null,'subject_team_id',null),
  'MESSAGE: match_result returns public content and the final score');
select is(pg_temp.score(10,13,9,'done')->>'code','applied','MESSAGE: score corrected before sending');
select is((select array[(m->>'score_a')::int,(m->>'score_b')::int] from pg_temp.message(pg_temp.outbox(10,'match_result')) as m),array[13,9],
  'MESSAGE: corrected score is what gets sent');
select is(pg_temp.results(10),2,'MESSAGE: correction after the claim adds a row (H8)');
select is(pg_temp.score(10,13,9,'playing')->>'code','applied','MESSAGE: match moved back to playing');
select is(pg_temp.message(pg_temp.outbox(10,'match_result')),null,'MESSAGE: match_result for a match not done returns no row');
select is(pg_temp.recipients(pg_temp.outbox(10,'match_result')),'{}'::uuid[],'RECIPIENTS: match back in playing returns no device');
-- The start row of fixture 10 is now playing again: match_started rules unchanged.
select is(pg_temp.claim(pg_temp.outbox(10,'match_started')),1,'MESSAGE: start row of fixture 10 claimed');
select is(pg_temp.recipients(pg_temp.outbox(10,'match_started')),array[pg_temp.mr_id(901),pg_temp.mr_id(902),pg_temp.mr_id(903)],
  'RECIPIENTS: match_started recipients unchanged');
select is(pg_temp.message(pg_temp.outbox(10,'match_started'))->>'kind','match_started','MESSAGE: match_started returns its row while playing');
select is(pg_temp.score(10,13,9,'done')->>'code','applied','MESSAGE: fixture 10 done again');
select is(pg_temp.results(10),2,'MESSAGE: second completion reuses the unclaimed row (H8)');
select is(pg_temp.message(pg_temp.outbox(10,'match_started')),null,'MESSAGE: match_started for a done match still returns no row');
select is(pg_temp.recipients(pg_temp.outbox(10,'match_started')),'{}'::uuid[],'RECIPIENTS: match_started for a done match still returns no device');
select is(pg_temp.claim(pg_temp.outbox(5,'match_started')),1,'MESSAGE: fixture 5 start claimed');
select is(pg_temp.message(pg_temp.outbox(5,'match_started')),
  jsonb_build_object('kind','match_started','tournament_code','match-result-tap-5','tournament_name','Result 5',
    'match_id',pg_temp.match(5),'round_no',2,'court_no',null,'team_a_id',pg_temp.team(5,1),'team_a_name','Team 1',
    'team_b_id',pg_temp.team(5,2),'team_b_name','Team 2','announcement_id',null,'announcement_body',null,
    'score_a',0,'score_b',0,'scheduled_at',null,'exact_time',false,'court_changed',null,'time_changed',null,'subject_team_id',null),
  'MESSAGE: match_started content unchanged (score columns appended; the start RPC sets 0:0)');
select is(pg_temp.recipients(pg_temp.outbox(5,'match_started')),array[pg_temp.mr_id(906)],'RECIPIENTS: match_started team follower');

-- ACL / ATTRIBUTES -------------------------------------------------------------------
create temporary table m20_functions(signature text primary key, service boolean, volatility "char");
insert into m20_functions values
  ('private.enqueue_match_push_v1()',false,'v'),
  ('public.push_recipients_v1(uuid,uuid,integer)',true,'s'),
  ('public.push_message_v1(uuid)',true,'s');
select ok(not has_function_privilege('anon',signature,'EXECUTE'),'ACL: anon cannot execute '||signature) from m20_functions;
select ok(not has_function_privilege('authenticated',signature,'EXECUTE'),'ACL: authenticated cannot execute '||signature) from m20_functions;
select is(has_function_privilege('service_role',signature,'EXECUTE'),service,'ACL: service_role execute '||signature) from m20_functions;
select ok(p.prosecdef and p.proconfig=array['search_path=""'] and p.provolatile=f.volatility
  and pg_get_userbyid(p.proowner)='postgres'
  and not exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) where grantee=0 and privilege_type='EXECUTE'),
  'ATTR: SECURITY DEFINER, search_path="", volatility, owner postgres, no PUBLIC execute: '||f.signature)
from m20_functions as f join pg_proc as p on p.oid=to_regprocedure(f.signature);
select is((select array_agg(grantee::regrole::text order by grantee::regrole::text) from pg_proc as p,
  aclexplode(p.proacl) where p.oid='public.push_message_v1(uuid)'::regprocedure and privilege_type='EXECUTE'),
  array['postgres','service_role'],'ACL: push_message_v1 execute is exactly postgres and service_role');
select is(pg_get_function_result('public.push_message_v1(uuid)'::regprocedure),
  'TABLE(kind text, tournament_code text, tournament_name text, match_id uuid, round_no integer, court_no integer, team_a_id uuid, team_a_name text, team_b_id uuid, team_b_name text, announcement_id uuid, announcement_body text, score_a integer, score_b integer, scheduled_at timestamp with time zone, exact_time boolean, court_changed boolean, time_changed boolean, subject_team_id uuid)',
  'ATTR: push_message_v1 keeps the M19 columns in order, scores then M22 change columns appended');

-- FAIL-SOFT: a failing result insert must never fail scoring ---------------------------
select is(pg_temp.score(11,1,0,'playing')->>'code','applied','FAILSOFT: fixture 11 started');
alter table public.push_outbox add constraint tap_block_match_result check (kind <> 'match_result') not valid;
select is(pg_temp.try_score(11,13,7,'done'),'applied','FAILSOFT: completing a match succeeds while the result insert fails');
select is((select jsonb_build_object('status',status,'a',score_a,'b',score_b) from public.matches where id=pg_temp.match(11)),
  jsonb_build_object('status','done','a',13,'b',7),'FAILSOFT: score and status saved');
select is(pg_temp.results(11),0,'FAILSOFT: no result row written');
select is(pg_temp.starts(11),1,'FAILSOFT: start row untouched');
alter table public.push_outbox drop constraint tap_block_match_result;

select * from finish();
rollback;
