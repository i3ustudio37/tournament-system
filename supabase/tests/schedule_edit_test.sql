-- S12a integration coverage. Run against a local database with the migration
-- applied. Each pg_temp.request call models a separate PostgREST transaction.
begin;
select plan(155);

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('a5120000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

create function pg_temp.at_time(v text) returns timestamptz language sql stable as $$
  select ('2026-08-15T' || v || ':00Z')::timestamptz;
$$;

create function pg_temp.revision(t integer default 101) returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.id(t);
$$;

create function pg_temp.request(actor integer default 1, role_name text default 'authenticated')
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(pg_temp.id(actor)::text, ''), true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', pg_temp.id(actor), 'role', role_name)::text, true);
  perform set_config('private.schedule_revision_markers', '', true);
  execute format('set local role %I', role_name);
end;
$$;

create function pg_temp.state(t integer default 101) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'revision', pg_temp.revision(t),
    'matches', (select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id = pg_temp.id(t)),
    'entries', (select jsonb_agg(to_jsonb(e) order by stage_id, team_id) from public.stage_entries e where tournament_id = pg_temp.id(t)),
    'draws', (select jsonb_agg(to_jsonb(d) order by stage_id, version) from public.stage_draws d where tournament_id = pg_temp.id(t)),
    'audits', (select jsonb_agg(to_jsonb(a) order by id) from public.stage_draw_audits a where tournament_id = pg_temp.id(t))
  );
$$;

create function pg_temp.lock_flags() returns jsonb language sql stable as $$
  select jsonb_object_agg(id, schedule_locked) from public.matches where tournament_id = pg_temp.id(101);
$$;

create function pg_temp.lock_placement() returns jsonb language sql stable as $$
  select jsonb_object_agg(id, jsonb_build_array(court_no, scheduled_at, match_no))
  from public.matches where tournament_id = pg_temp.id(101) and schedule_locked;
$$;

create function pg_temp.wire_match(m public.matches) returns jsonb language sql stable as $$
  select jsonb_build_object('match_key', m.match_key, 'round_no', m.round_no,
    'group_no', m.group_no, 'team_a_id', m.team_a_id, 'team_b_id', m.team_b_id,
    'court_no', m.court_no, 'scheduled_at', m.scheduled_at, 'exact_time', m.exact_time,
    'conditional', m.conditional, 'match_no', m.match_no);
$$;

create function pg_temp.payload(divisions integer[], numbers jsonb default '{}', omit integer default null)
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'version', 1,
    'division_ids', (select jsonb_agg(pg_temp.id(d) order by d) from unnest(divisions) as d),
    'renumber', '[]'::jsonb,
    'stages', (select jsonb_agg(jsonb_build_object(
      'stage_id', s.id, 'replace_entries', false, 'entries', '[]'::jsonb,
      'matches', coalesce((
        select jsonb_agg(
          case when numbers ? m.match_key
            then pg_temp.wire_match(m) || jsonb_build_object('match_no', numbers -> m.match_key)
            else pg_temp.wire_match(m)
          end order by m.id)
        from public.matches m where m.stage_id = s.id and m.id is distinct from pg_temp.id(omit)
      ), '[]'::jsonb)
    ) order by s.stage_order, s.id)
    from public.stages s where s.division_id in (select pg_temp.id(d) from unnest(divisions) as d))
  );
$$;

create function pg_temp.run_rpc(sql text, actor integer default 1) returns jsonb language plpgsql as $$
declare response jsonb;
begin
  perform pg_temp.request(actor);
  execute sql into response;
  reset role;
  return response;
end;
$$;

create temporary table schedule_edit_checkpoints(label text primary key, snapshot jsonb);
create temporary table schedule_edit_lock_input(label text, ids uuid[], expected text);
insert into schedule_edit_lock_input
select label, array_agg(pg_temp.id(50000+n)), expected
from (values
 ('exact single-division limit is accepted by input validation',0,'not_found'),
 ('one above the single-division limit is rejected',1,'invalid_payload')
) cases(label, extra, expected)
cross join lateral generate_series(1, private.schedule_match_limit_v1() + extra) n
group by label, expected;
grant select on schedule_edit_lock_input to authenticated;

-- Catalog and lexical checks. These two positive controls are never executed.
create function pg_temp.schedule_lock_update_control() returns void language sql as $$
  update public.matches as match set schedule_locked = true where match.id is null;
$$;
create function pg_temp.schedule_lock_insert_control() returns void language sql as $$
  insert into public.matches (id, schedule_locked) select id, true from public.matches where false
  on conflict (id) do update set schedule_locked = excluded.schedule_locked;
$$;

create temporary table schedule_edit_functions(signature regprocedure, rpc boolean);
insert into schedule_edit_functions values
 ('private.guard_match_schedule_lock_v1()', false),
 ('public.persist_division_schedules_v2(uuid,bigint,jsonb)', true),
 ('public.renumber_matches_by_time_v1(uuid,bigint)', true),
 ('public.set_match_locks_v1(uuid,bigint,uuid[],boolean)', true),
 ('public.swap_matches_v1(uuid,bigint,uuid,uuid)', true);

select ok(p.prosecdef and pg_get_userbyid(p.proowner) = 'postgres'
  and p.proconfig = array['search_path=""'], 'owner, definer, search path for ' || f.signature)
from schedule_edit_functions f join pg_proc p on p.oid = f.signature;
select is(
  (select array_agg(jsonb_build_array(a.grantor, a.grantee, a.privilege_type, a.is_grantable)
    order by (a.grantee <> p.proowner), a.grantee)
   from aclexplode(p.proacl) a),
  case when f.rpc then array[
    jsonb_build_array(p.proowner, p.proowner, 'EXECUTE', false),
    jsonb_build_array(p.proowner, 'authenticated'::regrole::oid, 'EXECUTE', false)
  ] else array[jsonb_build_array(p.proowner, p.proowner, 'EXECUTE', false)] end,
  'exact ACL for ' || f.signature)
from schedule_edit_functions f join pg_proc p on p.oid = f.signature;
select is(has_function_privilege(r.name, f.signature, 'EXECUTE'),
  f.rpc and r.name = 'authenticated', r.name || ' execution for ' || f.signature)
from schedule_edit_functions f cross join (values ('anon'), ('authenticated'), ('service_role')) r(name);
select ok(not exists (
  select 1 from schedule_edit_functions f join pg_proc p on p.oid = f.signature
  cross join lateral aclexplode(p.proacl) a where a.grantee = 0
), 'PUBLIC has no execute grant for any new function');
select ok(not has_column_privilege(r.name, 'public.matches', 'schedule_locked', 'INSERT,UPDATE'),
  r.name || ' cannot write the lock bit directly')
from (values ('anon'), ('authenticated'), ('service_role')) r(name);
select is((select pg_get_triggerdef(oid) from pg_trigger where tgname = 'matches_schedule_lock_guard'
  and tgrelid = 'public.matches'::regclass) like
  '%BEFORE UPDATE OF court_no, scheduled_at, match_no ON public.matches FOR EACH ROW%', true,
  'guard is an update row trigger on the three schedule columns');

create temporary view schedule_lock_rules as
select signature::text as signature,
  pg_get_functiondef(signature) ~* '\yschedule_locked\s*=' as rule_a,
  pg_get_functiondef(signature) ~* 'insert\s+into\s+public\.matches[^;]*\yschedule_locked\y' as rule_b
from (
  select signature from schedule_edit_functions where rpc
  union all values ('pg_temp.schedule_lock_update_control()'::regprocedure),
                   ('pg_temp.schedule_lock_insert_control()'::regprocedure)
) as definitions;
select diag(format('%s (A)=%s (B)=%s', signature, rule_a::text, rule_b::text))
from schedule_lock_rules order by signature;
select is(rule_a, signature like '%set_match_locks_v1(%',
  'rule A checks the lock setter for ' || signature)
from schedule_lock_rules where signature not like '%control()%';
select ok(not rule_b, 'rule B checks upserts for ' || signature)
from schedule_lock_rules where signature not like '%control()%';
select ok(rule_a and not rule_b, 'rule A catches a write in UPDATE')
from schedule_lock_rules where signature like '%update_control()%';
select ok(rule_a and rule_b, 'both rules catch the lock write in ON CONFLICT')
from schedule_lock_rules where signature like '%insert_control()%';

-- Two owners, two unpublished tournaments. Only the test harness seeds
-- privileged fixtures. Every RPC below runs with the specified API role.
insert into auth.users(id, email) values
 (pg_temp.id(1), 'schedule-edit-owner@example.test'), (pg_temp.id(2), 'schedule-edit-other@example.test');
insert into public.tournaments(id, owner_id, name, public_slug) values
 (pg_temp.id(101), pg_temp.id(1), 'Schedule edit', 'tap-schedule-edit'),
 (pg_temp.id(102), pg_temp.id(2), 'Schedule edit other', 'tap-schedule-edit-other');
insert into public.divisions(id, tournament_id, name, division_order)
select pg_temp.id(d), pg_temp.id(t), 'S12a ' || d, division_order
from (values (201,101,1),(202,101,2),(203,102,1)) v(d,t,division_order);
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.id(s), pg_temp.id(t), pg_temp.id(d), stage_order, 'S12a ' || s,
  'round_robin', jsonb_build_object('format','round_robin','groupCount',1,
    'pointsToWin',13,'time',jsonb_build_object('mode',mode,'minutes',20))
from (values (301,101,201,1,'minutes'),(302,101,201,2,'open'),
             (303,101,202,1,'minutes'),(304,102,203,1,'minutes')) v(s,t,d,stage_order,mode);
insert into public.teams(id, tournament_id, division_id, team_no, name)
select pg_temp.id(team), pg_temp.id(101), pg_temp.id(201), team-600, 'Team ' || team
from generate_series(601,603) as team;
insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute)
values (pg_temp.id(401),pg_temp.id(101),'2026-08-15',1,480,1320),
       (pg_temp.id(402),pg_temp.id(102),'2026-08-15',1,480,1320);
insert into public.courts(id,tournament_id,court_no)
select pg_temp.id(c), pg_temp.id(t), court from (values (501,101,1),(502,101,2),(503,101,3),(504,102,1)) v(c,t,court);
insert into public.division_courts(tournament_id,division_id,court_id,court_no)
select pg_temp.id(t), pg_temp.id(d), pg_temp.id(c), court
from (values (101,201,501,1),(101,201,502,2),(101,202,501,1),(101,202,503,3),(102,203,504,1)) v(t,d,c,court);
insert into public.division_days(tournament_id,division_id,event_day_id,start_minute)
select pg_temp.id(t),pg_temp.id(d),pg_temp.id(day),start_minute
from (values (101,201,401,null::integer),(101,202,401,600),(102,203,402,null)) v(t,d,day,start_minute);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,
  court_no,scheduled_at,exact_time,match_no,team_a_id,team_b_id)
select pg_temp.id(m),pg_temp.id(t),pg_temp.id(d),pg_temp.id(s),match_key,1,
  court,pg_temp.at_time(at),exact,number,pg_temp.id(team_a),pg_temp.id(team_b)
from (values
 (701,101,201,301,'lock',1,'01:00',true,12,601,602),
 (702,101,201,301,'a',1,'01:30',true,7,601,602),
 (703,101,201,302,'b',2,'02:00',false,3,null,null),
 (704,101,202,303,'other',3,'03:30',true,15,null,null),
 (705,101,201,301,'score',1,'04:00',true,2,601,602),
 (706,101,201,301,'bye',null,null,false,null,null,null),
 (707,102,203,304,'foreign',1,'01:00',true,1,null,null)
) as v(m,t,d,s,match_key,court,at,exact,number,team_a,team_b);
update public.matches set score_a = 13, score_b = 7, status = 'done' where id = pg_temp.id(705);

-- Error paths are indistinguishable for missing and foreign match IDs.
insert into schedule_edit_checkpoints values ('initial',pg_temp.state());
select is(pg_temp.run_rpc(format(call, pg_temp.revision(), pg_temp.payload(array[201])), 2) ->> 'code',
  'not_owner', 'non-owner denied by ' || routine)
from (values
 ('set locks','select public.set_match_locks_v1(pg_temp.id(101),%s,array[pg_temp.id(701)],true)'),
 ('swap','select public.swap_matches_v1(pg_temp.id(101),%s,pg_temp.id(702),pg_temp.id(703))'),
 ('renumber','select public.renumber_matches_by_time_v1(pg_temp.id(101),%s)'),
 ('persist','select public.persist_division_schedules_v2(pg_temp.id(101),%s,%L)')
) r(routine,call);

-- v2 checks top-level shape, then ownership, then individual matches.
create temporary table schedule_edit_persist_input (
  label text primary key,
  revision bigint not null default pg_temp.revision(),
  payload jsonb not null
);
insert into schedule_edit_persist_input (label, payload) values
  ('bad scheduled_at', jsonb_set(pg_temp.payload(array[201]),
    '{stages,0,matches,1,scheduled_at}', '"invalid"')),
  ('bad version', jsonb_set(pg_temp.payload(array[201]), '{version}', '2'));
insert into schedule_edit_persist_input (label, payload)
select 'duplicate last match key', jsonb_build_object(
  'version', 1, 'division_ids', jsonb_build_array(pg_temp.id(201)), 'renumber', '[]'::jsonb,
  'stages', jsonb_build_array(jsonb_build_object(
    'stage_id', pg_temp.id(301), 'replace_entries', false, 'entries', '[]'::jsonb,
    'matches', jsonb_agg(jsonb_build_object(
      'match_key', 'm' || case when n = 20000 then 1 else n end,
      'round_no', 1, 'group_no', null, 'team_a_id', null, 'team_b_id', null,
      'court_no', null, 'scheduled_at', null, 'exact_time', false, 'conditional', false,
      'match_no', null
    ) order by n)
  ))
)
from generate_series(1, 20000) as n;
grant select on schedule_edit_persist_input to authenticated;

select pg_temp.request(2);
select is(public.persist_division_schedules_v2(pg_temp.id(101),revision,payload)->>'code',
  'not_owner', 'v2 denies non-owner before validating scheduled_at')
from schedule_edit_persist_input where label = 'bad scheduled_at';
select is(public.persist_division_schedules_v2(pg_temp.id(101),revision,payload)->>'code',
  'not_owner', format('v2 denies non-owner before checking duplicate last match key (%s matches, %s bytes)',
    jsonb_array_length(payload #> '{stages,0,matches}'), octet_length(payload::text)))
from schedule_edit_persist_input where label = 'duplicate last match key';
select is(public.persist_division_schedules_v2(pg_temp.id(101),revision,payload)->>'code',
  'invalid_payload', 'v2 rejects invalid version before checking ownership')
from schedule_edit_persist_input where label = 'bad version';
reset role;

select pg_temp.request();
select is(public.persist_division_schedules_v2(pg_temp.id(101),revision,payload)->>'code',
  'invalid_payload', 'v2 rejects the same invalid scheduled_at for the owner')
from schedule_edit_persist_input where label = 'bad scheduled_at';
reset role;

-- An owner submitting the next revision reaches stale_revision only after
-- the payload checks pass. Capture the full state around each request.
create function pg_temp.duplicate_check_stage(stage integer, match_keys text[],
  entry_teams text[] default array[]::text[])
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'stage_id', pg_temp.id(stage), 'replace_entries', cardinality(entry_teams) > 0,
    'matches', coalesce((
      select jsonb_agg(jsonb_build_object(
        'match_key', key, 'round_no', 1, 'group_no', null, 'team_a_id', null, 'team_b_id', null,
        'court_no', null, 'scheduled_at', null, 'exact_time', false, 'conditional', false,
        'match_no', null
      ) order by position)
      from unnest(match_keys) with ordinality as matches(key, position)
    ), '[]'::jsonb),
    'entries', coalesce((
      select jsonb_agg(jsonb_build_object('team_id', team, 'group_no', null, 'seed_in_stage', null)
        order by position)
      from unnest(entry_teams) with ordinality as entries(team, position)
    ), '[]'::jsonb)
  );
$$;

create function pg_temp.check_duplicate_payload(label text, stages jsonb, expected text)
returns setof text language plpgsql as $$
declare
  snapshot jsonb := pg_temp.state();
  payload jsonb := jsonb_build_object('version', 1, 'division_ids', jsonb_build_array(pg_temp.id(201)),
    'renumber', '[]'::jsonb, 'stages', stages);
  response jsonb;
begin
  response := pg_temp.run_rpc(format('select public.persist_division_schedules_v2(pg_temp.id(101),%s,%L)',
    pg_temp.revision() + 1, payload));
  return next is(response ->> 'code', expected, label);
  return next is(pg_temp.state(), snapshot, label || ' preserves the complete schedule');
end;
$$;

select checks.*
from (values
  ('(a) duplicate match key at the first pair', 'invalid_payload', jsonb_build_array(
    pg_temp.duplicate_check_stage(301, array['a','a','b','c','d']))),
  ('(a) duplicate match key in the middle', 'invalid_payload', jsonb_build_array(
    pg_temp.duplicate_check_stage(301, array['a','b','b','c','d']))),
  ('(a) duplicate match key at the last position', 'invalid_payload', jsonb_build_array(
    pg_temp.duplicate_check_stage(301, array['a','b','c','d','a']))),
  ('(b) identical match key across stages', 'stale_revision', jsonb_build_array(
    pg_temp.duplicate_check_stage(301, array['a']),
    pg_temp.duplicate_check_stage(302, array['a']))),
  ('(b) identical match key within a stage', 'invalid_payload', jsonb_build_array(
    pg_temp.duplicate_check_stage(301, array['a','a']))),
  ('(c) identical entry team ID within a stage', 'invalid_payload', jsonb_build_array(
    pg_temp.duplicate_check_stage(301, array['a'], array[pg_temp.id(601)::text,pg_temp.id(601)::text]))),
  ('(c) entry team ID with different letter case within a stage', 'invalid_payload', jsonb_build_array(
    pg_temp.duplicate_check_stage(301, array['a'], array[pg_temp.id(601)::text,upper(pg_temp.id(601)::text)]))),
  ('(d) identical entry team ID across stages', 'stale_revision', jsonb_build_array(
    pg_temp.duplicate_check_stage(301, array['a'], array[pg_temp.id(601)::text]),
    pg_temp.duplicate_check_stage(302, array['b'], array[pg_temp.id(601)::text]))),
  ('(d) entries combined within a stage', 'invalid_payload', jsonb_build_array(
    pg_temp.duplicate_check_stage(301, array['a'], array[pg_temp.id(601)::text,pg_temp.id(601)::text]),
    pg_temp.duplicate_check_stage(302, array['b']))),
  ('(e) match keys with different letter case within a stage', 'stale_revision', jsonb_build_array(
    pg_temp.duplicate_check_stage(301, array['a','A']))),
  ('(e) match keys with identical letter case within a stage', 'invalid_payload', jsonb_build_array(
    pg_temp.duplicate_check_stage(301, array['a','a'])))
) as cases(label, expected, stages)
cross join lateral pg_temp.check_duplicate_payload(label, stages, expected) as checks;

select pg_temp.request(1, 'anon');
select throws_ok('select public.set_match_locks_v1(pg_temp.id(101),0,array[pg_temp.id(701)],true)', '42501', null, 'anon cannot lock');
select throws_ok('select public.swap_matches_v1(pg_temp.id(101),0,pg_temp.id(701),pg_temp.id(702))', '42501', null, 'anon cannot swap');
select throws_ok('select public.renumber_matches_by_time_v1(pg_temp.id(101),0)', '42501', null, 'anon cannot renumber');
select throws_ok('select public.persist_division_schedules_v2(pg_temp.id(101),0,''{}'')', '42501', null, 'anon cannot persist');
reset role;

select pg_temp.request();
select is(public.set_match_locks_v1(pg_temp.id(101),pg_temp.revision(),ids,locked)->>'code', expected, label)
from (values
 ('null array',null::uuid[],true,'invalid_payload'),
 ('empty array',array[]::uuid[],true,'invalid_payload'),
 ('null id',array[pg_temp.id(701),null],true,'invalid_payload'),
 ('duplicate id',array[pg_temp.id(701),pg_temp.id(701)],true,'invalid_payload'),
 ('nonvector',array[array[pg_temp.id(701)],array[pg_temp.id(702)]],true,'invalid_payload'),
 ('null boolean',array[pg_temp.id(701)],null,'invalid_payload'),
 ('unplaced match',array[pg_temp.id(706)],true,'invalid_payload'),
 ('missing match',array[pg_temp.id(701),pg_temp.id(999)],true,'not_found'),
 ('foreign match',array[pg_temp.id(701),pg_temp.id(707)],true,'not_found')
) v(label,ids,locked,expected);
select is(public.set_match_locks_v1(pg_temp.id(101),pg_temp.revision(),ids,true)->>'code', expected, label)
from schedule_edit_lock_input;
select is(public.swap_matches_v1(pg_temp.id(101),pg_temp.revision(),pg_temp.id(a),pg_temp.id(b))->>'code',
  expected,label)
from (values ('swap scored match',702,705,'invalid_payload'),('swap bye',702,706,'invalid_payload'),
 ('swap same id',702,702,'invalid_payload'),('swap wrong court',702,704,'invalid_payload'),
 ('swap foreign id',702,707,'not_found'),('swap missing id',702,999,'not_found')
) v(label,a,b,expected);
select is(public.set_match_locks_v1(pg_temp.id(101),pg_temp.revision()-1,array[pg_temp.id(701)],true)->>'code','stale_revision','stale lock');
select is(public.swap_matches_v1(pg_temp.id(101),pg_temp.revision()-1,pg_temp.id(702),pg_temp.id(703))->>'code','stale_revision','stale swap');
select is(public.renumber_matches_by_time_v1(pg_temp.id(101),pg_temp.revision()-1)->>'code','stale_revision','stale renumber');
select is(public.persist_division_schedules_v2(pg_temp.id(101),pg_temp.revision()-1,pg_temp.payload(array[201]))->>'code','stale_revision','stale v2');
reset role;
select is(pg_temp.state(),(select snapshot from schedule_edit_checkpoints where label='initial'),'validation failures preserve the complete schedule');

insert into public.division_courts(tournament_id,division_id,court_id,court_no)
values (pg_temp.id(101),pg_temp.id(201),pg_temp.id(503),3);
select pg_temp.request();
select is(public.swap_matches_v1(pg_temp.id(101),pg_temp.revision(),pg_temp.id(702),pg_temp.id(704))->>'code',
  'invalid_payload','swap destination time outside second division window');
reset role;
update public.matches set status='playing', actual_started_at=pg_temp.at_time('01:30') where id=pg_temp.id(702);
select pg_temp.request();
select is(public.swap_matches_v1(pg_temp.id(101),pg_temp.revision(),pg_temp.id(702),pg_temp.id(703))->>'code',
  'invalid_payload','swap of a started match rejected');
reset role;
update public.matches set status='pending', actual_started_at=null where id=pg_temp.id(702);

select pg_temp.request();
select is(public.set_match_locks_v1(pg_temp.id(101),pg_temp.revision(),array[pg_temp.id(701)],true)->>'changed_count',
  '1','lock a placed match and report one change');
reset role;
insert into schedule_edit_checkpoints values ('flags',pg_temp.lock_flags()),('locked position',pg_temp.lock_placement());
select pg_temp.request();
select is(public.set_match_locks_v1(pg_temp.id(101),pg_temp.revision(),array[pg_temp.id(701)],true)->>'changed_count',
  '0','locking an already locked match reports no change');
reset role;
select pg_temp.request();
select is(public.swap_matches_v1(pg_temp.id(101),pg_temp.revision(),pg_temp.id(701),pg_temp.id(703))->>'code','schedule_locked','swap with locked match rejected');
select is(public.swap_matches_v1(pg_temp.id(101),pg_temp.revision(),pg_temp.id(702),pg_temp.id(703))->>'ok','true','swap across time modes succeeds');
reset role;
select results_eq(
  $$select court_no,scheduled_at,exact_time,match_no from public.matches where id in (pg_temp.id(702),pg_temp.id(703)) order by id$$,
  $$values (2,pg_temp.at_time('02:00'),true,7),(1,pg_temp.at_time('01:30'),false,3)$$,
  'swap exchanges positions and retains exact_time and original numbers');
select is(pg_temp.lock_flags(),(select snapshot from schedule_edit_checkpoints where label='flags'),'swap preserves every lock bit');

select pg_temp.request();
select is(public.renumber_matches_by_time_v1(pg_temp.id(101),pg_temp.revision())->>'changed_count','3','renumber reports actual changes');
reset role;
select results_eq(
  $$select match_key,match_no from public.matches where tournament_id=pg_temp.id(101) order by id$$,
  $$values ('lock'::text,12),('a',3),('b',1),('other',4),('score',2),('bye',null::integer)$$,
  'time renumber skips both the locked and scored numbers and leaves the bye alone');
select is(pg_temp.lock_flags(),(select snapshot from schedule_edit_checkpoints where label='flags'),'renumber preserves every lock bit');

-- Keep original generated placement on the locked row. The payload carries
-- the current placement, and only SQL derives generated values on other rows.
update public.matches set generated_court_no=2, generated_scheduled_at=pg_temp.at_time('00:45') where id=pg_temp.id(701);
insert into schedule_edit_checkpoints values ('v2 before',pg_temp.state());
select pg_temp.request();
select is(public.persist_division_schedules_v2(pg_temp.id(101),pg_temp.revision(),pg_temp.payload(array[201],'{"a":15,"b":13}'))->>'code',
  'invalid_payload','v2 rejects one incorrect new number');
select is(public.persist_division_schedules_v2(pg_temp.id(101),pg_temp.revision(),
  pg_temp.payload(array[201],'{"a":14,"b":13}') || '{"renumber":[{"match_id":"a5120000-0000-4000-8000-000000000704","match_no":4}]}')->>'code',
  'invalid_payload','v2 refuses nonempty renumber');
select is(public.persist_division_schedules_v2(pg_temp.id(101),pg_temp.revision(),
  pg_temp.payload(array[201],'{"a":14,"b":13}',701)),
  jsonb_build_object('ok',false,'code','locked_match_changed','match_id',pg_temp.id(701)),
  'v2 reports the exact locked match missing from the payload');
select is(public.persist_division_schedules_v2(pg_temp.id(101),pg_temp.revision(),
  pg_temp.payload(array[201],'{"a":14,"b":13}') #- '{stages,0}'),
  jsonb_build_object('ok',false,'code','locked_match_changed','match_id',pg_temp.id(701)),
  'v2 reports the locked match when its entire stage is omitted');
select is(public.persist_division_schedules_v2(pg_temp.id(101),pg_temp.revision(),
  jsonb_set(pg_temp.payload(array[201],'{"a":14,"b":13}'),array['stages','0','matches','0',key],value)),
  jsonb_build_object('ok',false,'code','locked_match_changed','match_id',pg_temp.id(701)),
  'v2 refuses a change to locked ' || key)
from (values ('court_no','2'::jsonb),('scheduled_at',to_jsonb(pg_temp.at_time('01:15'))),
 ('exact_time','false'),('match_no','14'),('match_no','null'),('team_a_id',to_jsonb(pg_temp.id(603))),
 ('team_b_id','null'),('round_no','2'),('group_no','1'),('conditional','true')
) v(key,value);
select is(public.persist_division_schedules_v2(pg_temp.id(101),pg_temp.revision(),
  jsonb_set(pg_temp.payload(array[201],'{"a":14,"b":13}'),'{stages,0,matches,1,generated_court_no}','1'))->>'code',
  'invalid_payload','v2 cannot be given a generated placement');
reset role;
select is(pg_temp.state(),(select snapshot from schedule_edit_checkpoints where label='v2 before'),'v2 rejections leave the complete schedule unchanged');

select pg_temp.request();
select is(public.persist_division_schedules_v2(pg_temp.id(101),pg_temp.revision(),pg_temp.payload(array[201],'{"a":14,"b":13}'))->>'ok',
  'true','v2 assigns max fixed number plus one even with an unlisted renumberable match and empty renumber');
reset role;
select results_eq(
  $$select match_key,match_no from public.matches where tournament_id=pg_temp.id(101) order by id$$,
  $$values ('lock'::text,12),('a',14),('b',13),('other',4),('score',2),('bye',null::integer)$$,
  'v2 assigns increasing numbers in time order and preserves fixed numbers across divisions');
select is(pg_temp.lock_flags(),(select snapshot from schedule_edit_checkpoints where label='flags'),'v2 preserves every lock bit');
select is(pg_temp.lock_placement(),(select snapshot from schedule_edit_checkpoints where label='locked position'),'v2 preserves locked position and number');
select ok(generated_court_no = 2 and generated_scheduled_at = pg_temp.at_time('00:45'),
 'v2 preserves the original generated placement of the locked row') from public.matches where id=pg_temp.id(701);
select ok(generated_court_no = court_no and generated_scheduled_at = scheduled_at,
 'v2 derives generated placement for ' || match_key) from public.matches where id in (pg_temp.id(702),pg_temp.id(703));
select ok(generated_court_no is null and generated_scheduled_at is null,
 'v2 leaves generated placement empty for the unlisted division') from public.matches where id=pg_temp.id(704);

-- P3-1. v1's own numbering must pass validation before the trigger is tested.
insert into schedule_edit_checkpoints values ('legacy failure',pg_temp.state());
select pg_temp.request();
select throws_ok(
  format('select public.persist_division_schedules_v1(pg_temp.id(101),%s,%L)',
    pg_temp.revision(),pg_temp.payload(array[201,202],'{"lock":1,"a":4,"b":3,"other":5}')),
  'P1210','schedule_locked','division v1 cannot release a locked match number');
select throws_ok(
  format('select public.persist_tournament_schedule(pg_temp.id(101),%s,%L)',
    pg_temp.revision(),pg_temp.payload(array[201,202]) - 'division_ids' - 'renumber'),
  'P1210','schedule_locked','tournament persist cannot release a locked match number');
select throws_ok(
  format('select public.adjust_match_v1(pg_temp.id(101),pg_temp.id(201),pg_temp.id(701),%s,2,pg_temp.at_time(''01:15''),true)',pg_temp.revision()),
  'P1210','schedule_locked','adjust cannot move a locked match');
reset role;
select is(pg_temp.state(),(select snapshot from schedule_edit_checkpoints where label='legacy failure'),'legacy blocked writes preserve complete state');

update public.matches set score_a=13,score_b=8,status='done' where id=pg_temp.id(701);
select pg_temp.request();
select is(public.persist_division_schedules_v1(pg_temp.id(101),pg_temp.revision(),pg_temp.payload(array[201,202],'{"a":3,"b":1,"other":4}'))->>'ok',
  'true','division v1 may write around a scored locked row');
reset role;
select is(pg_temp.lock_placement(),(select snapshot from schedule_edit_checkpoints where label='locked position'),'division v1 preserved locked placement and number');
select pg_temp.request();
select is(public.persist_tournament_schedule(pg_temp.id(101),pg_temp.revision(),pg_temp.payload(array[201,202])-'division_ids'-'renumber')->>'ok',
  'true','tournament persist may write around a scored locked row');
reset role;
select is(pg_temp.lock_placement(),(select snapshot from schedule_edit_checkpoints where label='locked position'),'tournament persist preserved locked placement and number');
select pg_temp.request();
select is(public.adjust_match_v1(pg_temp.id(101),pg_temp.id(201),pg_temp.id(702),pg_temp.revision(),2,pg_temp.at_time('02:30'),true)->>'ok',
  'true','adjust may still move an unlocked match');
reset role;
select is(pg_temp.lock_placement(),(select snapshot from schedule_edit_checkpoints where label='locked position'),'unlocked adjustment preserved locked placement and number');

-- Publication bypass is only for the trigger; new editing RPCs remain gated.
update public.tournaments set published_at=now(),is_public=true where id=pg_temp.id(101);
insert into schedule_edit_checkpoints values ('published',pg_temp.state());
select pg_temp.request();
select is(public.set_match_locks_v1(pg_temp.id(101),pg_temp.revision(),array[pg_temp.id(701)],false)->>'code','tournament_published','published lock denied');
select is(public.swap_matches_v1(pg_temp.id(101),pg_temp.revision(),pg_temp.id(702),pg_temp.id(703))->>'code','tournament_published','published swap denied');
select is(public.renumber_matches_by_time_v1(pg_temp.id(101),pg_temp.revision())->>'code','tournament_published','published renumber denied');
select is(public.persist_division_schedules_v2(pg_temp.id(101),pg_temp.revision(),pg_temp.payload(array[201]))->>'code','tournament_published','published v2 denied');
reset role;
select is(pg_temp.state(),(select snapshot from schedule_edit_checkpoints where label='published'),'published RPC failures preserve the complete schedule');
update public.matches set score_a=null,score_b=null,status='pending' where id=pg_temp.id(701);
select pg_temp.request();
select is(public.call_matches_v1(pg_temp.id(101),pg_temp.revision(),
  jsonb_build_array(jsonb_build_object('match_id',pg_temp.id(701),'court_no',2)))->>'ok',
  'true','published board call reassigns the court for a locked match');
reset role;
select ok(court_no=2 and schedule_locked,'published call updates court while retaining the lock bit')
from public.matches where id=pg_temp.id(701);
select is((select court_no from public.match_calls where match_id=pg_temp.id(701)),2,'board call is recorded on the new court');

-- Same ASCII time/court/key fixture as the first assignMatchNumbers vitest.
-- The SQL ids stand in for stage-b and stage-other.
select set_config('request.jwt.claim.sub',pg_temp.id(2)::text,true);
select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.id(2),'role','authenticated')::text,true);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
values (pg_temp.id(305),pg_temp.id(102),pg_temp.id(203),2,'Second stage','round_robin',
  '{"format":"round_robin","groupCount":1,"pointsToWin":13}');
insert into public.courts(id,tournament_id,court_no) values (pg_temp.id(505),pg_temp.id(102),2);
insert into public.division_courts(tournament_id,division_id,court_id,court_no)
values (pg_temp.id(102),pg_temp.id(203),pg_temp.id(505),2);
delete from public.matches where id=pg_temp.id(707);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,
  court_no,scheduled_at,match_no,score_a)
select pg_temp.id(m),pg_temp.id(102),pg_temp.id(203),pg_temp.id(s),key,1,
  court,pg_temp.at_time(at),number,score
from (values (711,304,'rr:m2',1,'01:00',null::integer,null::integer),
 (712,304,'rr:m1',1,'01:00',null,null),(713,304,'rr:m3',2,'01:00',null,null),
 (714,304,'rr:m4',1,'02:00',null,null),(715,304,'bye',null,null,null,null),
 (716,305,'x',2,'00:30',7,null),(717,305,'y',1,'01:00',2,13),
 (718,305,'z',1,'03:00',1,null)
) v(m,s,key,court,at,number,score);
select pg_temp.request(2);
select is(public.renumber_matches_by_time_v1(pg_temp.id(102),pg_temp.revision(102))->>'ok','true',
  'renumber consumes the same ASCII fixture as assignMatchNumbers');
reset role;
select is((select array_agg(match_no order by id) from public.matches where tournament_id=pg_temp.id(102)),
  array[4,3,5,6,null,1,2,7], 'SQL and TS produce the same sequence including ties and gaps');

-- No fixed numbers. Keep the ranked order while replacing a removed key and
-- an unplaced bye, and check generated placement on the inserted rows.
delete from public.matches where id=pg_temp.id(717);
select pg_temp.request(2);
select is(public.persist_division_schedules_v2(pg_temp.id(102),pg_temp.revision(102),
  jsonb_set(jsonb_set(pg_temp.payload(array[203], '{"rr:m2":3,"rr:m1":2,"rr:m3":4,"rr:m4":5,"x":1,"z":6}'),
    '{stages,0,matches,3,match_key}', '"rr:new"'),'{stages,0,matches,4,match_key}','"new-bye"'))->>'ok',
  'true','v2 starts at one with no fixed numbers');
reset role;
select ok(not exists (
  select 1 from public.matches where tournament_id=pg_temp.id(102) and match_key in ('rr:m4','bye')
), 'v2 removes omitted unlocked rows');
select ok(generated_court_no=1 and generated_scheduled_at=pg_temp.at_time('02:00') and not schedule_locked,
  'v2 inserts unlocked matches with generated placement from SQL')
from public.matches where tournament_id=pg_temp.id(102) and match_key='rr:new';
select ok(generated_court_no is null and generated_scheduled_at is null and match_no is null and not schedule_locked,
  'v2 leaves an inserted unplaced bye unnumbered')
from public.matches where tournament_id=pg_temp.id(102) and match_key='new-bye';

select * from finish();
rollback;
