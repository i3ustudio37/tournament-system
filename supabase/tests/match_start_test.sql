begin;
select no_plan();

-- T1-1..T1-13 from docs/ui-v11-scoring-start-plan.md. All fixtures, helpers
-- and role changes are transaction-local; no existing RPC is replaced.
create function pg_temp.start_id(p_number integer)
returns uuid language sql immutable set search_path = '' as $$
  select ('98000000-0000-4000-8000-' || pg_catalog.lpad(p_number::text, 12, '0'))::uuid;
$$;

create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', coalesce(p_user_id::text, ''), true);
  perform pg_catalog.set_config('request.jwt.claims', pg_catalog.jsonb_build_object(
    'sub', p_user_id, 'role', 'authenticated')::text, true);
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;

create function pg_temp.start_payload(p_match_id uuid, p_action text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'version', 1, 'action', p_action,
    'expected', pg_catalog.jsonb_build_object(
      'id', m.id, 'tournament_id', m.tournament_id,
      'division_id', m.division_id, 'stage_id', m.stage_id,
      'match_key', m.match_key, 'team_a_id', m.team_a_id,
      'team_b_id', m.team_b_id, 'score_a', m.score_a,
      'score_b', m.score_b, 'end_scores', m.end_scores,
      'status', m.status, 'actual_started_at', m.actual_started_at))
  from public.matches as m where m.id = p_match_id;
$$;
revoke execute on function pg_temp.start_payload(uuid,text) from public;
grant execute on function pg_temp.start_payload(uuid,text) to authenticated;

create function pg_temp.score_payload(p_match_id uuid, p_a integer, p_b integer, p_status text)
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object('version', 1, 'target', pg_catalog.jsonb_build_object(
    'expected', (pg_temp.start_payload(p_match_id, 'start') -> 'expected') - 'actual_started_at',
    'next', pg_catalog.jsonb_build_object(
      'score_a', p_a, 'score_b', p_b, 'end_scores', null, 'status', p_status)));
$$;

-- Snapshot every match, including actual timestamps, plus revision and the
-- related structures which an erroneous resolver/advancement write could alter.
create function pg_temp.start_state()
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'tournaments', (select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(t) order by t.id)
      from public.tournaments as t where t.owner_id = pg_temp.start_id(1)),
    'stages', (select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(s) order by s.id)
      from public.stages as s where s.tournament_id in
        (select id from public.tournaments where owner_id = pg_temp.start_id(1))),
    'entries', (select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(e) order by e.stage_id,e.team_id)
      from public.stage_entries as e where e.tournament_id in
        (select id from public.tournaments where owner_id = pg_temp.start_id(1))),
    'matches', (select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(m) order by m.id)
      from public.matches as m where m.tournament_id in
        (select id from public.tournaments where owner_id = pg_temp.start_id(1))),
    'draws', (select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(d) order by d.stage_id,d.version)
      from public.stage_draws as d where d.tournament_id in
        (select id from public.tournaments where owner_id = pg_temp.start_id(1))),
    'audits', (select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a) order by a.stage_id,a.next_version)
      from public.stage_draw_audits as a where a.tournament_id in
        (select id from public.tournaments where owner_id = pg_temp.start_id(1))));
$$;

create function pg_temp.other_matches(p_match_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(m) order by m.id), '[]'::jsonb)
  from public.matches as m where m.id <> p_match_id;
$$;

-- Helpers are SECURITY INVOKER, called by the postgres test runner. Only the
-- RPC invocation runs as authenticated; snapshots/assertions run after RESET.
create function pg_temp.reject_start(
  p_tournament_id uuid, p_payload jsonb, p_code text, p_label text,
  p_user_id uuid default pg_temp.start_id(1),
  p_revision_delta bigint default 0, p_marker boolean default false
)
returns setof text language plpgsql volatile as $$
declare
  before_state jsonb := pg_temp.start_state();
  revision bigint;
  response jsonb;
begin
  select schedule_revision into revision from public.tournaments where id = p_tournament_id;
  perform pg_temp.begin_request(p_user_id);
  if p_marker then
    perform pg_catalog.set_config('private.schedule_revision_markers', p_tournament_id::text, true);
  end if;
  execute 'set local role authenticated';
  response := public.set_match_start_v1(p_tournament_id, revision + p_revision_delta, p_payload);
  execute 'reset role';
  return next is(response ->> 'code', p_code, p_label || ': rejection code');
  return next is(response -> 'ok', 'false'::jsonb, p_label || ': ok is false');
  return next is(pg_temp.start_state(), before_state,
    p_label || ': every match, timestamp, revision and related row is unchanged');
end;
$$;

create function pg_temp.apply_start(p_match_id uuid, p_action text, p_label text)
returns setof text language plpgsql volatile as $$
declare
  target public.matches%rowtype;
  revision bigint;
  before_others jsonb := pg_temp.other_matches(p_match_id);
  response jsonb;
  started_at timestamptz;
  after_target public.matches%rowtype;
begin
  select * into strict target from public.matches where id = p_match_id;
  select schedule_revision into revision from public.tournaments where id = target.tournament_id;
  perform pg_temp.begin_request(pg_temp.start_id(1));
  execute 'set local role authenticated';
  response := public.set_match_start_v1(target.tournament_id, revision,
    pg_temp.start_payload(p_match_id, p_action));
  execute 'reset role';
  started_at := case when p_action = 'start' then pg_catalog.date_trunc('second', now()) else null end;
  return next is(response, pg_catalog.jsonb_build_object(
    'version', 1, 'ok', true, 'code', 'applied', 'action', p_action,
    'revision', revision + 1, 'actual_started_at', started_at),
    p_label || ': exact success response uses server transaction time truncated to seconds');
  select * into strict after_target from public.matches where id = p_match_id;
  return next is(pg_catalog.jsonb_build_array(after_target.status, after_target.score_a,
    after_target.score_b, after_target.end_scores, after_target.actual_started_at),
    case when p_action = 'start' then pg_catalog.jsonb_build_array('playing', 0, 0, null, started_at)
      else '["pending",null,null,null,null]'::jsonb end,
    p_label || ': status, both scores, end scores and actual timestamp are atomic');
  return next is((select schedule_revision from public.tournaments where id = target.tournament_id),
    revision + 1, p_label || ': revision increments exactly once');
  return next is(pg_temp.other_matches(p_match_id), before_others,
    p_label || ': all other matches remain byte-for-byte equal as JSONB');
  return next is(pg_catalog.to_jsonb(after_target) - array['status','score_a','score_b','end_scores','actual_started_at'],
    pg_catalog.to_jsonb(target) - array['status','score_a','score_b','end_scores','actual_started_at'],
    p_label || ': target identity, participants and schedule metadata are preserved');
end;
$$;

insert into auth.users(id,email) values
  (pg_temp.start_id(1), 'match-start-owner@example.test'),
  (pg_temp.start_id(2), 'match-start-intruder@example.test');
insert into public.tournaments(id,owner_id,name,public_slug)
select pg_temp.start_id(100+n), pg_temp.start_id(1), 'Match start ' || n,
  'match-start-tap-' || n from generate_series(1,6) as n;
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.start_id(200+n), pg_temp.start_id(100+n), 'Open', 1 from generate_series(1,6) as n;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.start_id(base+n), pg_temp.start_id(t), pg_temp.start_id(t+100),
  'Team ' || n, n from (values (101,400,4),(102,410,2),(103,420,2),
    (104,430,3),(105,440,9),(106,460,4)) as roster(t,base,total)
cross join lateral generate_series(1,total) as n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
  (pg_temp.start_id(301),pg_temp.start_id(101),pg_temp.start_id(201),1,'Timed','round_robin',
    '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  (pg_temp.start_id(302),pg_temp.start_id(101),pg_temp.start_id(201),2,'Ends','round_robin',
    '{"format":"round_robin","pointsToWin":13,"time":{"mode":"ends","endsLimit":3,"bufferMinutes":5}}'),
  (pg_temp.start_id(303),pg_temp.start_id(101),pg_temp.start_id(201),3,'Open','round_robin',
    '{"format":"round_robin","pointsToWin":13,"time":{"mode":"open","bufferMinutes":5}}'),
  (pg_temp.start_id(304),pg_temp.start_id(101),pg_temp.start_id(201),4,'Elimination','single_elim',
    '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  (pg_temp.start_id(306),pg_temp.start_id(101),pg_temp.start_id(201),5,'Legacy invalid config','round_robin',
    '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  (pg_temp.start_id(311),pg_temp.start_id(102),pg_temp.start_id(202),1,'Unpublished','round_robin',
    '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  (pg_temp.start_id(321),pg_temp.start_id(103),pg_temp.start_id(203),1,'Incomplete graph','single_elim',
    '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  (pg_temp.start_id(331),pg_temp.start_id(104),pg_temp.start_id(204),1,'Three entrants','single_elim',
    '{"format":"single_elim","placementScope":2,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  (pg_temp.start_id(341),pg_temp.start_id(105),pg_temp.start_id(205),1,'Source groups','round_robin',
    '{"format":"round_robin","groupCount":3,"groupMethod":"random","sameUnit":"separate","advanceCount":6,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  (pg_temp.start_id(342),pg_temp.start_id(105),pg_temp.start_id(205),2,'Receiving draw','single_elim',
    '{"format":"single_elim","placementScope":2,"pairingRule":"draw-v1","byeRule":"draw","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  (pg_temp.start_id(351),pg_temp.start_id(106),pg_temp.start_id(206),1,'Reset final','double_elim',
    '{"format":"double_elim","grandFinal":"reset","placementScope":2,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');

-- Rules fixtures deliberately include legal legacy rows with partial scores.
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,
  team_a_id,team_b_id,score_a,score_b,end_scores,status,actual_started_at,conditional)
select pg_temp.start_id(n),pg_temp.start_id(101),pg_temp.start_id(201),pg_temp.start_id(301),
  'rr:g1:r1:m' || (n-500),1,
  case when n=504 then null else pg_temp.start_id(401) end,
  case when n=505 then null else pg_temp.start_id(402) end,
  a,b,ends,state::public.match_status,
  case when recorded then '2026-10-03T09:00:00+08:00'::timestamptz else null end,n=510
from (values
  (501,null::integer,null::integer,null::jsonb,'pending',false),
  (502,0,0,null,'playing',true),(503,13,7,null,'done',true),
  (504,null,null,null,'pending',false),(505,null,null,null,'pending',false),
  (507,0,null,null,'pending',false),
  (508,null,0,null,'pending',false),(509,null,null,'[]','pending',false),
  (510,null,null,null,'pending',false),(511,1,0,null,'playing',true),
  (512,0,1,null,'playing',true),(513,0,0,'[]','playing',true),
  (514,0,0,null,'playing',false),(515,null,null,null,'playing',true),
  (516,0,0,'[[1,0]]','playing',true)) as rules(n,a,b,ends,state,recorded);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id)
values
  (pg_temp.start_id(517),pg_temp.start_id(101),pg_temp.start_id(201),pg_temp.start_id(302),'rr:g1:r1:m1',1,pg_temp.start_id(401),pg_temp.start_id(402)),
  (pg_temp.start_id(518),pg_temp.start_id(101),pg_temp.start_id(201),pg_temp.start_id(303),'rr:g1:r1:m1',1,pg_temp.start_id(401),pg_temp.start_id(402)),
  (pg_temp.start_id(519),pg_temp.start_id(101),pg_temp.start_id(201),pg_temp.start_id(304),'se:r1:m1',1,pg_temp.start_id(401),pg_temp.start_id(402)),
  (pg_temp.start_id(520),pg_temp.start_id(101),pg_temp.start_id(201),pg_temp.start_id(304),'se:r1:m2',1,pg_temp.start_id(403),pg_temp.start_id(404)),
  (pg_temp.start_id(524),pg_temp.start_id(101),pg_temp.start_id(201),pg_temp.start_id(304),'se:r2:m1',2,null,null),
  (pg_temp.start_id(521),pg_temp.start_id(103),pg_temp.start_id(203),pg_temp.start_id(321),'se:r1:m1',1,pg_temp.start_id(421),pg_temp.start_id(422)),
  (pg_temp.start_id(522),pg_temp.start_id(103),pg_temp.start_id(203),pg_temp.start_id(321),'se:r2:m1',2,null,null),
  (pg_temp.start_id(523),pg_temp.start_id(101),pg_temp.start_id(201),pg_temp.start_id(306),'rr:g1:r1:m1',1,pg_temp.start_id(401),pg_temp.start_id(402)),
  (pg_temp.start_id(531),pg_temp.start_id(102),pg_temp.start_id(202),pg_temp.start_id(311),'rr:g1:r1:m1',1,pg_temp.start_id(411),pg_temp.start_id(412));
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,
  team_a_id,team_b_id,score_a,score_b,status,actual_started_at)
values (pg_temp.start_id(532),pg_temp.start_id(102),pg_temp.start_id(202),pg_temp.start_id(311),
  'rr:g1:r1:m2',1,pg_temp.start_id(411),pg_temp.start_id(412),0,0,'playing','2026-10-03T09:00:00+08:00');

-- Only the ordinary/legacy fixtures use the established replication-role
-- publication helper. T1-13 below uses real persistence and publication RPCs.
set local session_replication_role = replica;
update public.tournaments set is_public=true,published_at=now()
where id in (pg_temp.start_id(101),pg_temp.start_id(103));
update public.stages set config=jsonb_set(config,'{time,mode}','"invalid-mode"')
where id=pg_temp.start_id(306);
set local session_replication_role = origin;

-- T1-3: exact RPC shape, ACLs, real denied invocations and direct DML.
select ok(p.provolatile='v' and p.prosecdef and (
  select count(*)=1 and min(option_value) in ('','""')
  from pg_catalog.pg_options_to_table(coalesce(p.proconfig,array[]::text[]))
  where option_name='search_path'), 'T1-3: VOLATILE SECURITY DEFINER with empty search_path')
from pg_catalog.pg_proc as p
where p.oid='public.set_match_start_v1(uuid,bigint,jsonb)'::regprocedure;
select ok(has_function_privilege('authenticated','public.set_match_start_v1(uuid,bigint,jsonb)','EXECUTE')
  and not has_function_privilege('anon','public.set_match_start_v1(uuid,bigint,jsonb)','EXECUTE')
  and not has_function_privilege('service_role','public.set_match_start_v1(uuid,bigint,jsonb)','EXECUTE')
  and not exists (select 1 from pg_catalog.pg_proc as p
    cross join lateral pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) as acl
    where p.oid='public.set_match_start_v1(uuid,bigint,jsonb)'::regprocedure
      and acl.grantee=0 and acl.privilege_type='EXECUTE'),
  'T1-3: only authenticated has external EXECUTE; PUBLIC grant is absent');
set local role anon;
select throws_ok($$select public.set_match_start_v1('98000000-0000-4000-8000-000000000101',0,'{}')$$,
  '42501','permission denied for function set_match_start_v1','T1-3: anon cannot execute');
reset role;
set local role service_role;
select throws_ok($$select public.set_match_start_v1('98000000-0000-4000-8000-000000000101',0,'{}')$$,
  '42501','permission denied for function set_match_start_v1','T1-3: service_role cannot execute');
reset role;
select pg_temp.begin_request(pg_temp.start_id(1));
set local role authenticated;
select throws_ok($$update public.matches set actual_started_at=now()
  where id='98000000-0000-4000-8000-000000000502'$$,
  '42501','permission denied for table matches','T1-3: authenticated cannot directly UPDATE matches');
reset role;
select * from pg_temp.reject_start(pg_temp.start_id(101),pg_temp.start_payload(pg_temp.start_id(501),'start'),
  'not_owner','T1-3: other owner start',pg_temp.start_id(2));
select * from pg_temp.reject_start(pg_temp.start_id(101),pg_temp.start_payload(pg_temp.start_id(502),'undo'),
  'not_owner','T1-3: other owner undo',pg_temp.start_id(2));
select * from pg_temp.reject_start(pg_temp.start_id(101),pg_temp.start_payload(pg_temp.start_id(501),'start'),
  'not_owner','T1-3: no auth.uid()',null);

-- T1-1 and T1-5: CAS is tested while the target has a recorded timestamp.
select * from pg_temp.apply_start(pg_temp.start_id(501),'start','T1-1: start');
select test.* from (values
  ('id',to_jsonb(pg_temp.start_id(999))),
  ('tournament_id',to_jsonb(pg_temp.start_id(102))),
  ('division_id',to_jsonb(pg_temp.start_id(202))),
  ('stage_id',to_jsonb(pg_temp.start_id(302))),
  ('match_key','"rr:g1:r1:m99"'::jsonb),
  ('team_a_id',to_jsonb(pg_temp.start_id(403))),
  ('team_b_id',to_jsonb(pg_temp.start_id(404))),
  ('score_a','1'::jsonb),('score_b','1'::jsonb),
  ('end_scores','[]'::jsonb),('status','"pending"'::jsonb),
  ('actual_started_at',to_jsonb(date_trunc('second',now())+interval '1 second')),
  ('team_a_id','null'::jsonb),('team_b_id','null'::jsonb),
  ('score_a','null'::jsonb),('score_b','null'::jsonb),
  ('actual_started_at','null'::jsonb)
) as cas(field,value)
cross join lateral pg_temp.reject_start(pg_temp.start_id(101),
  jsonb_set(pg_temp.start_payload(pg_temp.start_id(501),'undo'),array['expected',cas.field],cas.value),
  'stale_target','T1-5: CAS ' || cas.field || '=' || cas.value::text) as test;
select * from pg_temp.apply_start(pg_temp.start_id(501),'undo','T1-2: undo');
select * from pg_temp.reject_start(pg_temp.start_id(101),
  jsonb_set(pg_temp.start_payload(pg_temp.start_id(501),'start'),'{expected,actual_started_at}',to_jsonb(now())),
  'stale_target','T1-5: NULL stored timestamp cannot be supplied as a client start time');

-- T1-8: every malformed payload is independently checked for zero side effects.
create temporary table bad_start_payloads(label text primary key,payload jsonb);
insert into bad_start_payloads values
  ('SQL NULL',null),('JSON null','null'),('array','[]'),('string','"start"'),
  ('extra root key',pg_temp.start_payload(pg_temp.start_id(501),'start') || '{"extra":true}'),
  ('client supplied timestamp',pg_temp.start_payload(pg_temp.start_id(501),'start') || '{"actual_started_at":"2000-01-01T00:00:00Z"}'),
  ('extra expected key',jsonb_set(pg_temp.start_payload(pg_temp.start_id(501),'start'),'{expected,extra}','true')),
  -- Keep every key/type valid: without the size guard this becomes stale_target,
  -- so closed-key rejection cannot accidentally make the size test pass.
  ('oversized',jsonb_set(pg_temp.start_payload(pg_temp.start_id(501),'start'),'{expected,end_scores}',
    ('[' || repeat('[0,0],',11000) || '[0,0]]')::jsonb));
insert into bad_start_payloads
select 'missing root ' || field,pg_temp.start_payload(pg_temp.start_id(501),'start') - field
from unnest(array['version','action','expected']) as field;
insert into bad_start_payloads
select 'missing expected ' || field,jsonb_set(pg_temp.start_payload(pg_temp.start_id(501),'start'),
  '{expected}',(pg_temp.start_payload(pg_temp.start_id(501),'start') -> 'expected') - field)
from jsonb_object_keys(pg_temp.start_payload(pg_temp.start_id(501),'start') -> 'expected') as field;
insert into bad_start_payloads
select 'version ' || value::text,jsonb_set(pg_temp.start_payload(pg_temp.start_id(501),'start'),'{version}',value)
from (values ('null'::jsonb),('"1"'::jsonb),('2'::jsonb),('true'::jsonb),('1.5'::jsonb),('[]'::jsonb),('{}'::jsonb)) as versions(value);
insert into bad_start_payloads
select 'action ' || value::text,jsonb_set(pg_temp.start_payload(pg_temp.start_id(501),'start'),'{action}',value)
from (values ('null'::jsonb),('1'::jsonb),('true'::jsonb),('"other"'::jsonb),('""'::jsonb),('[]'::jsonb),('{}'::jsonb)) as actions(value);
insert into bad_start_payloads
select 'expected ' || value::text,jsonb_set(pg_temp.start_payload(pg_temp.start_id(501),'start'),'{expected}',value)
from (values ('null'::jsonb),('[]'::jsonb),('1'::jsonb),('"expected"'::jsonb)) as expected(value);
insert into bad_start_payloads
select field || '=' || value::text,jsonb_set(pg_temp.start_payload(pg_temp.start_id(501),'start'),array['expected',field],value)
from (values
  ('id','null'::jsonb),('id','"not-a-uuid"'::jsonb),('id','1'::jsonb),
  ('tournament_id','null'::jsonb),('tournament_id','"bad"'::jsonb),
  ('division_id','null'::jsonb),('division_id','"bad"'::jsonb),
  ('stage_id','null'::jsonb),('stage_id','"bad"'::jsonb),
  ('team_a_id','"bad"'::jsonb),('team_b_id','1'::jsonb),
  ('match_key','null'::jsonb),('match_key','1'::jsonb),('match_key','""'::jsonb),
  ('score_a','"0"'::jsonb),('score_a','true'::jsonb),('score_a','1.5'::jsonb),
  ('score_b','"0"'::jsonb),('score_b','{}'::jsonb),('score_b','2147483648'::jsonb),
  ('end_scores','{}'::jsonb),('end_scores','0'::jsonb),
  ('status','null'::jsonb),('status','1'::jsonb),('status','"unknown"'::jsonb),
  ('actual_started_at','"not-a-timestamp"'::jsonb),('actual_started_at','"2026-99-99T00:00:00Z"'::jsonb),
  ('actual_started_at','"now"'::jsonb),('actual_started_at','"2026-10-03"'::jsonb),
  ('actual_started_at','"infinity"'::jsonb),('actual_started_at','"2026-02-30T00:00:00Z"'::jsonb),
  ('actual_started_at','0'::jsonb),('actual_started_at','[]'::jsonb),('actual_started_at','{}'::jsonb)
) as malformed(field,value);
insert into bad_start_payloads values
  ('overlong match key',jsonb_set(pg_temp.start_payload(pg_temp.start_id(501),'start'),
    '{expected,match_key}',to_jsonb(repeat('x',129))));
select test.* from bad_start_payloads as bad
cross join lateral pg_temp.reject_start(pg_temp.start_id(101),bad.payload,'invalid_payload','T1-8: ' || bad.label) as test;

-- T1-4 fences and T1-11 unpublished start/undo both preserve all state.
select * from pg_temp.reject_start(pg_temp.start_id(102),pg_temp.start_payload(pg_temp.start_id(531),'start'),
  'not_published','T1-4/T1-11: unpublished start');
select * from pg_temp.reject_start(pg_temp.start_id(102),pg_temp.start_payload(pg_temp.start_id(532),'undo'),
  'not_published','T1-11: unpublished undo');
select * from pg_temp.reject_start(pg_temp.start_id(101),pg_temp.start_payload(pg_temp.start_id(501),'start'),
  'stale_revision','T1-4: stale revision',pg_temp.start_id(1),-1);
select * from pg_temp.reject_start(pg_temp.start_id(101),pg_temp.start_payload(pg_temp.start_id(502),'undo'),
  'stale_revision','T1-4: future revision',pg_temp.start_id(1),1);
select * from pg_temp.reject_start(pg_temp.start_id(101),pg_temp.start_payload(pg_temp.start_id(501),'start'),
  'invalid_transaction_state','T1-4: existing same-tournament marker',pg_temp.start_id(1),0,true);

-- T1-6: historical final-score-only helper makes 0:0/NULL/playing legal in
-- ALL current modes (20260921083047_final_score_only.sql), including ends.
select ok(private.atomic_score_state_valid_v1(mode,13,3,0,0,null,'playing',false),
  'T1-6: current ' || mode || ' mode permits start at 0:0 with SQL NULL ends')
from unnest(array['timed','open','ends']) as mode;
select * from pg_temp.apply_start(pg_temp.start_id(517),'start','T1-6: ends start');
select * from pg_temp.apply_start(pg_temp.start_id(517),'undo','T1-6: ends undo');
select * from pg_temp.apply_start(pg_temp.start_id(518),'start','T1-6: open start');
select * from pg_temp.apply_start(pg_temp.start_id(518),'undo','T1-6: open undo');
select test.* from (values (502,'already playing'),(503,'already done'),(504,'NULL team A'),
  (505,'NULL team B'),(507,'non-NULL score A'),
  (508,'non-NULL score B'),(509,'non-NULL end scores')) as rule(n,label)
cross join lateral pg_temp.reject_start(pg_temp.start_id(101),pg_temp.start_payload(pg_temp.start_id(n),'start'),
  'not_startable','T1-6: ' || rule.label) as test;
select * from pg_temp.reject_start(pg_temp.start_id(101),pg_temp.start_payload(pg_temp.start_id(523),'start'),
  'unsupported_config','T1-6: restored invalid scoring configuration');
select * from pg_temp.reject_start(pg_temp.start_id(103),pg_temp.start_payload(pg_temp.start_id(521),'start'),
  'unsupported_graph','T1-6: missing generated graph key');
-- A conditional flag alone does not imply a void match: the resolver proves
-- this target's participants and returns it in rows, so start remains legal.
select * from pg_temp.apply_start(pg_temp.start_id(510),'start','T1-6: resolver-proven conditional target start');
select * from pg_temp.apply_start(pg_temp.start_id(510),'undo','T1-6: resolver-proven conditional target undo');
-- The existing distinct-teams CHECK prevents a stored identical-team target.
select throws_ok($$update public.matches set team_b_id=team_a_id
  where id='98000000-0000-4000-8000-000000000501'$$,
  '23514','new row for relation "matches" violates check constraint "matches_distinct_teams"',
  'T1-6: identical teams cannot form a stored startable target');

-- T1-7: no legacy/partial/scored state can be erased by undo.
select test.* from (values (511,'1:0'),(512,'0:1'),(503,'done'),(501,'pending'),
  (513,'legacy empty end array'),(516,'legacy populated end array'),
  (514,'legacy playing with NULL timestamp'),(515,'playing with NULL scores')) as rule(n,label)
cross join lateral pg_temp.reject_start(pg_temp.start_id(101),pg_temp.start_payload(pg_temp.start_id(n),'undo'),
  'not_undoable','T1-7: ' || rule.label) as test;

-- T1-9: an actual elimination graph, with all downstream rows snapshotted.
select * from pg_temp.apply_start(pg_temp.start_id(519),'start','T1-9: elimination start');
select * from pg_temp.apply_start(pg_temp.start_id(519),'undo','T1-9: elimination undo');

-- T1-10: postgres cannot bypass the CHECK, and the failed statement rolls back.
create temporary table check_before as select pg_temp.start_state() as state;
select throws_ok($$update public.matches set actual_started_at=now()
  where id='98000000-0000-4000-8000-000000000501'$$,
  '23514','new row for relation "matches" violates check constraint "matches_actual_started_requires_start"',
  'T1-10: pending cannot retain an actual start timestamp even as postgres');
select is(pg_temp.start_state(),(select state from check_before),'T1-10: failed CHECK changes no row or revision');

-- T1-11: keep real start timestamps through every existing score transition.
select * from pg_temp.apply_start(pg_temp.start_id(501),'start','T1-11: start before score regression');
create function pg_temp.score_preserves_start(p_a integer,p_b integer,p_status text)
returns setof text language plpgsql volatile as $$
declare
  revision bigint;
  timestamp_before timestamptz;
  response jsonb;
begin
  select schedule_revision into revision from public.tournaments where id=pg_temp.start_id(101);
  select actual_started_at into timestamp_before from public.matches where id=pg_temp.start_id(501);
  perform pg_temp.begin_request(pg_temp.start_id(1));
  execute 'set local role authenticated';
  response := public.correct_match_score_v1(pg_temp.start_id(101),revision,
    pg_temp.score_payload(pg_temp.start_id(501),p_a,p_b,p_status));
  execute 'reset role';
  return next is(response ->> 'code','applied','T1-11: score transition ' || p_status || ' applied');
  return next is((select actual_started_at from public.matches where id=pg_temp.start_id(501)),timestamp_before,
    'T1-11: score transition ' || p_status || ' preserves actual timestamp');
  return next is((select schedule_revision from public.tournaments where id=pg_temp.start_id(101)),revision+1,
    'T1-11: score transition ' || p_status || ' uses current revision and bumps once');
  return next is((select jsonb_build_array(score_a,score_b,status) from public.matches where id=pg_temp.start_id(501)),
    jsonb_build_array(p_a,p_b,p_status),'T1-11: requested score transition committed');
end;
$$;
select * from pg_temp.score_preserves_start(1,0,'playing');
select * from pg_temp.score_preserves_start(13,7,'done');
-- Existing allow_reopen requires the done scores/end_scores to be retained.
select * from pg_temp.score_preserves_start(13,7,'playing');
select * from pg_temp.score_preserves_start(0,0,'playing');
select * from pg_temp.apply_start(pg_temp.start_id(501),'undo','T1-11: undo after reopened zero score');

create function pg_temp.published_settings_locked(p_label text)
returns setof text language plpgsql volatile as $$
declare
  before_state jsonb := pg_temp.start_state();
  revision bigint;
  response jsonb;
  caught_state text;
  caught_message text;
begin
  perform pg_temp.begin_request(pg_temp.start_id(1));
  select schedule_revision into revision from public.tournaments where id=pg_temp.start_id(101);
  execute 'set local role authenticated';
  response := public.persist_tournament_schedule(pg_temp.start_id(101),revision,'{"version":1,"stages":[]}');
  execute 'reset role';
  return next is(response ->> 'code','tournament_published','T1-11: persist locked ' || p_label);
  return next is(pg_temp.start_state(),before_state,'T1-11: persist preserves all timestamps and revision ' || p_label);
  perform pg_temp.begin_request(pg_temp.start_id(1));
  select schedule_revision into revision from public.tournaments where id=pg_temp.start_id(101);
  execute 'set local role authenticated';
  begin
    perform public.change_stage_structure(pg_temp.start_id(101),pg_temp.start_id(201),pg_temp.start_id(301),
      revision,'{}');
  exception when others then
    get stacked diagnostics caught_state=returned_sqlstate,caught_message=message_text;
  end;
  execute 'reset role';
  return next is(caught_state,'55000','T1-11: structure published lock SQLSTATE ' || p_label);
  return next is(caught_message,'tournament_published','T1-11: structure published lock reason ' || p_label);
  return next is(pg_temp.start_state(),before_state,'T1-11: structure preserves all timestamps and revision ' || p_label);
end;
$$;
select * from pg_temp.published_settings_locked('before start');
select * from pg_temp.apply_start(pg_temp.start_id(501),'start','T1-11: start for publication lock');
select * from pg_temp.published_settings_locked('after start');
select * from pg_temp.apply_start(pg_temp.start_id(501),'undo','T1-11: undo for publication lock');
select * from pg_temp.published_settings_locked('after undo');

-- T1-12: winners-bracket champion has already won GF1. First test the normal
-- void row; then deliberately retain two teams as postgres, as required by S1.
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,
  team_a_id,team_b_id,score_a,score_b,status,conditional)
select pg_temp.start_id(n),pg_temp.start_id(106),pg_temp.start_id(206),pg_temp.start_id(351),key,round,
  case when a is null then null else pg_temp.start_id(a) end,
  case when b is null then null else pg_temp.start_id(b) end,
  sa,sb,state::public.match_status,conditional
from (values
  (561,'de:wb:r1:m1',1,461,462,13,7,'done',false),
  (562,'de:wb:r1:m2',1,463,464,13,7,'done',false),
  (563,'de:wb:r2:m1',2,461,463,13,7,'done',false),
  (564,'de:lb:r1:m1',2,462,464,13,7,'done',false),
  (565,'de:lb:r2:m1',3,462,463,13,7,'done',false),
  (566,'de:gf:1',4,461,462,13,7,'done',false),
  (567,'de:gf:2',5,null,null,null,null,'pending',true)
) as reset_final(n,key,round,a,b,sa,sb,state,conditional);
set local session_replication_role = replica;
update public.tournaments set is_public=true,published_at=now() where id=pg_temp.start_id(106);
set local session_replication_role = origin;
select * from pg_temp.reject_start(pg_temp.start_id(106),pg_temp.start_payload(pg_temp.start_id(567),'start'),
  'not_startable','T1-12: normally void GF2');
update public.matches set team_a_id=pg_temp.start_id(461),team_b_id=pg_temp.start_id(462)
where id=pg_temp.start_id(567);
select is((select jsonb_build_array(team_a_id,team_b_id) from public.matches where id=pg_temp.start_id(567)),
  jsonb_build_array(pg_temp.start_id(461),pg_temp.start_id(462)),
  'T1-12: retained GF2 fixture really stores two distinct teams');
select is((select jsonb_build_array(value -> 'new_a',value -> 'new_b')
  from jsonb_array_elements(private.atomic_score_resolve_v1(
    pg_temp.start_id(351),pg_temp.start_id(567),0,0,null,'playing') -> 'rows') as resolved(value)
  where value ->> 'match_id'=pg_temp.start_id(567)::text),
  '[null,null]'::jsonb,'T1-12: resolver proves retained GF2 does not need to be played');
select * from pg_temp.reject_start(pg_temp.start_id(106),pg_temp.start_payload(pg_temp.start_id(567),'start'),
  'not_startable','T1-12: retained two-team GF2 still rejected by direct RPC');

-- T1-13: send the current bracket draw/schedule wire contract through
-- persist_tournament_schedule, then publish_tournament. Never insert these
-- match rows directly or prefill the bye winner into the final.
insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute)
values (pg_temp.start_id(371),pg_temp.start_id(104),'2026-10-03',1,540,1080);
insert into public.division_days(tournament_id,division_id,event_day_id)
values (pg_temp.start_id(104),pg_temp.start_id(204),pg_temp.start_id(371));
insert into public.courts(id,tournament_id,court_no)
values (pg_temp.start_id(372),pg_temp.start_id(104),1);
insert into public.division_courts(tournament_id,division_id,court_id,court_no)
values (pg_temp.start_id(104),pg_temp.start_id(204),pg_temp.start_id(372),1);
create temporary table bye_schedule(payload jsonb);
insert into bye_schedule
select jsonb_build_object('version',1,'stages',jsonb_build_array(jsonb_build_object(
  'stage_id',pg_temp.start_id(331),'replace_entries',true,
  'entries',(select jsonb_agg(jsonb_build_object('team_id',pg_temp.start_id(430+n),
    'group_no',null,'seed_in_stage',n) order by n) from generate_series(1,3) as n),
  'draw_snapshot',jsonb_build_object('version',1,'kind','bracket',
    'inputTeamIds',jsonb_build_array(pg_temp.start_id(431),pg_temp.start_id(432),pg_temp.start_id(433)),
    'order',jsonb_build_array(pg_temp.start_id(431),pg_temp.start_id(432),pg_temp.start_id(433))),
  'matches',(select jsonb_agg(jsonb_build_object('match_key',key,'round_no',round,'group_no',null,
    'team_a_id',case when a is null then null else pg_temp.start_id(a) end,
    'team_b_id',case when b is null then null else pg_temp.start_id(b) end,
    'court_no',court,'scheduled_at',scheduled,'exact_time',true,'conditional',false,'match_no',number) order by key)
    from (values
      ('se:r1:m1',1,431,null,null::integer,null::text,null::integer),
      ('se:r1:m2',1,432,433,1,'2026-10-03T09:00:00+08:00',1),
      ('se:r2:m1',2,null,null,1,'2026-10-03T10:00:00+08:00',2)
    ) as bracket(key,round,a,b,court,scheduled,number)))));
grant select on pg_temp.bye_schedule to authenticated;
select pg_temp.begin_request(pg_temp.start_id(1));
set local role authenticated;
select is(public.persist_tournament_schedule(pg_temp.start_id(104),
  (select schedule_revision from public.tournaments where id=pg_temp.start_id(104)),
  (select payload from pg_temp.bye_schedule)) -> 'ok','true'::jsonb,
  'T1-13: current schedule persistence accepts the three-team bracket and draw');
reset role;
select pg_temp.begin_request(pg_temp.start_id(1));
set local role authenticated;
select is(public.publish_tournament(pg_temp.start_id(104),
  (select schedule_revision from public.tournaments where id=pg_temp.start_id(104))) -> 'ok',
  'true'::jsonb,'T1-13: real publication accepts the generated three-team bye schedule');
reset role;
select is((select count(*)::integer from public.matches where stage_id=pg_temp.start_id(331)),3,
  'T1-13: persistence generated exactly three bracket rows');
select is((select jsonb_build_array(team_a_id,team_b_id,court_no,scheduled_at,match_no)
  from public.matches where stage_id=pg_temp.start_id(331) and match_key='se:r1:m1'),
  jsonb_build_array(pg_temp.start_id(431),null,null,null,null),
  'T1-13: first round has one literal unplaced bye');
select is((select jsonb_build_array(team_a_id,team_b_id) from public.matches
  where stage_id=pg_temp.start_id(331) and match_key='se:r2:m1'),
  '[null,null]'::jsonb,'T1-13: stored final starts with both teams NULL');
select ok((select published_at is not null from public.tournaments where id=pg_temp.start_id(104)),
  'T1-13: fixture really is published');
select * from pg_temp.apply_start((select id from public.matches
  where stage_id=pg_temp.start_id(331) and match_key='se:r1:m2'),'start','T1-13: known first-round teams start');
select is((select jsonb_build_array(team_a_id,team_b_id) from public.matches
  where stage_id=pg_temp.start_id(331) and match_key='se:r2:m1'),
  '[null,null]'::jsonb,'T1-13: start does not materialize the resolved bye winner in the final');
select * from pg_temp.apply_start((select id from public.matches
  where stage_id=pg_temp.start_id(331) and match_key='se:r1:m2'),'undo','T1-13: known first-round teams undo');
select is((select jsonb_build_array(team_a_id,team_b_id) from public.matches
  where stage_id=pg_temp.start_id(331) and match_key='se:r2:m1'),
  '[null,null]'::jsonb,'T1-13: undo leaves the stored final NULL');

-- T1-11 advancement redraw fixture: same six-qualifier, three-source-group
-- draw shape as advancement_pairing_test.sql, built via apply_advancement_v1.
create function pg_temp.start_advancement_snapshot(p_swap boolean)
returns jsonb language sql immutable set search_path = '' as $$
  with qualified(g,r,n) as (values (1,1,441),(1,2,442),(2,1,444),(2,2,445),(3,1,447),(3,2,448)),
  seeds(seed,n) as (values (1,case when p_swap then 447 else 441 end),
    (2,444),(3,case when p_swap then 441 else 447 end),(4,442),(5,445),(6,448))
  select pg_catalog.jsonb_build_object('version',1,'kind','advancement','method','draw-v1',
    'pairingRule','draw-v1','byeRule','draw','sourceGroupCount',3,
    'inputTeamIds',(select pg_catalog.jsonb_agg(pg_temp.start_id(n) order by n) from qualified),
    'qualified',(select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'teamId',pg_temp.start_id(n),'group',g,'rank',r) order by g,r) from qualified),
    'fillers','[]'::jsonb,
    'seeds',(select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('seed',s.seed,
      'teamId',pg_temp.start_id(s.n),'group',q.g,'rank',q.r,'source','qualified') order by s.seed)
      from seeds as s join qualified as q on q.n=s.n),
    'byeTeamIds',(select pg_catalog.jsonb_agg(pg_temp.start_id(n) order by seed) from seeds where seed in (1,2)),
    'firstRound',(select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('matchKey','se:r1:m' || m,
      'teamAId',(select pg_temp.start_id(n) from seeds where seed=a),
      'teamBId',(select pg_temp.start_id(n) from seeds where seed=b)) order by m)
      from (values (1,1,null::integer),(2,4,5),(3,2,null),(4,3,6)) as first_round(m,a,b)));
$$;
create function pg_temp.start_advancement_entries(p_snapshot jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('team_id',value -> 'teamId',
    'group_no',null,'seed_in_stage',value -> 'seed') order by (value ->> 'seed')::integer)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'seeds') as seed(value);
$$;
create function pg_temp.start_advancement_fills(p_snapshot jsonb)
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('match_id',m.id,
    'team_a_id',value -> 'teamAId','team_b_id',value -> 'teamBId') order by m.match_key)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'firstRound') as first_round(value)
  join public.matches as m on m.stage_id=pg_temp.start_id(342) and m.match_key=value ->> 'matchKey';
$$;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.start_id(105),pg_temp.start_id(205),pg_temp.start_id(341),pg_temp.start_id(440+n),
  (n-1)/3+1,n from generate_series(1,9) as n;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no)
select pg_temp.start_id(580+n),pg_temp.start_id(105),pg_temp.start_id(205),pg_temp.start_id(342),key,round
from (values (1,'se:r1:m1',1),(2,'se:r1:m2',1),(3,'se:r1:m3',1),(4,'se:r1:m4',1),
  (5,'se:r2:m1',2),(6,'se:r2:m2',2),(7,'se:r3:m1',3)) as bracket(n,key,round);
select pg_temp.begin_request(pg_temp.start_id(1));
set local role authenticated;
select is(public.apply_advancement_v1(pg_temp.start_id(105),pg_temp.start_id(342),
  (select schedule_revision from public.tournaments where id=pg_temp.start_id(105)),
  pg_temp.start_advancement_entries(pg_temp.start_advancement_snapshot(false)),
  pg_temp.start_advancement_fills(pg_temp.start_advancement_snapshot(false)),
  pg_temp.start_advancement_snapshot(false)) -> 'ok','true'::jsonb,
  'T1-11: receiving stage obtains a valid current advancement draw');
reset role;
set local session_replication_role = replica;
update public.tournaments set is_public=true,published_at=now() where id=pg_temp.start_id(105);
set local session_replication_role = origin;

create function pg_temp.start_redraw(p_expect_code text,p_label text)
returns setof text language plpgsql volatile as $$
declare
  before_state jsonb := pg_temp.start_state();
  before_times jsonb;
  revision bigint;
  response jsonb;
begin
  select jsonb_agg(jsonb_build_array(id,actual_started_at) order by id) into before_times
  from public.matches where tournament_id=pg_temp.start_id(105);
  select schedule_revision into revision from public.tournaments where id=pg_temp.start_id(105);
  perform pg_temp.begin_request(pg_temp.start_id(1));
  execute 'set local role authenticated';
  response := public.redraw_advancement_v1(pg_temp.start_id(105),pg_temp.start_id(342),revision,
    '開始與復原迴歸測試',pg_temp.start_advancement_entries(pg_temp.start_advancement_snapshot(true)),
    pg_temp.start_advancement_fills(pg_temp.start_advancement_snapshot(true)),pg_temp.start_advancement_snapshot(true));
  execute 'reset role';
  return next is(response ->> 'code',p_expect_code,p_label || ': redraw result');
  return next is((select jsonb_agg(jsonb_build_array(id,actual_started_at) order by id)
    from public.matches where tournament_id=pg_temp.start_id(105)),before_times,
    p_label || ': redraw preserves every actual timestamp');
  if p_expect_code='affected_results' then
    return next is(pg_temp.start_state(),before_state,p_label || ': rejected redraw changes no row or revision');
  else
    return next is((select schedule_revision from public.tournaments where id=pg_temp.start_id(105)),revision+1,
      p_label || ': successful redraw increments revision once');
  end if;
end;
$$;
select * from pg_temp.apply_start(pg_temp.start_id(582),'start','T1-11: receiving first round start');
select * from pg_temp.start_redraw('affected_results','T1-11: redraw blocked by started receiving match');
select * from pg_temp.apply_start(pg_temp.start_id(582),'undo','T1-11: receiving first round undo');
select * from pg_temp.start_redraw('redrawn','T1-11: same redraw succeeds after undo');

select * from finish();
rollback;
