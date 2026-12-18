-- scripts/pgtap-rollback-run.sh supabase/test-fixtures/f3c_occupancy_cases.sql supabase/tests/f3c_schedule_transactions_test.sql
begin;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('f3c00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

create function pg_temp.revision(t integer default 100) returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.id(t);
$$;

create function pg_temp.state(tournaments integer[] default array[100,200]) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'events', (select jsonb_agg(to_jsonb(t) order by t.id) from public.tournaments t
      where t.id in (select pg_temp.id(target) from unnest(tournaments) as target)),
    'stages', (select jsonb_agg(to_jsonb(s) order by s.id) from public.stages s
      where s.tournament_id in (select pg_temp.id(target) from unnest(tournaments) as target)),
    'matches', (select jsonb_agg(to_jsonb(m) order by m.id) from public.matches m
      where m.tournament_id in (select pg_temp.id(target) from unnest(tournaments) as target)),
    'entries', (select jsonb_agg(to_jsonb(e) order by e.stage_id, e.team_id) from public.stage_entries e
      where e.tournament_id in (select pg_temp.id(target) from unnest(tournaments) as target)),
    'draws', (select jsonb_agg(to_jsonb(d) order by d.stage_id, d.version) from public.stage_draws d
      where d.tournament_id in (select pg_temp.id(target) from unnest(tournaments) as target)),
    'audits', (select jsonb_agg(to_jsonb(a) order by a.id) from public.stage_draw_audits a
      where a.tournament_id in (select pg_temp.id(target) from unnest(tournaments) as target))
  );
$$;

create function pg_temp.request(command text, actor integer default 1) returns jsonb language plpgsql as $$
declare result jsonb;
begin
  perform set_config('private.schedule_revision_markers', '', true);
  perform set_config('request.jwt.claim.sub', pg_temp.id(actor)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.id(actor), 'role','authenticated')::text, true);
  set local role authenticated;
  execute command into result;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('private.schedule_revision_markers', '', true);
  return result;
end;
$$;

create function pg_temp.check_rejection(
  label text, command text, code text, actor integer default 1
) returns setof text language plpgsql as $$
declare before_state jsonb := pg_temp.state();
declare response jsonb;
begin
  response := pg_temp.request(command, actor);
  return next is(response ->> 'code', code, label);
  return next is(pg_temp.state(), before_state, label || ' preserves complete state');
end;
$$;

insert into auth.users(id, email) values
  (pg_temp.id(1), 'f3c-owner@example.test'), (pg_temp.id(2), 'f3c-other@example.test');
insert into public.tournaments(id, owner_id, public_slug, name)
values (pg_temp.id(100), pg_temp.id(1), 'f3c-main', 'F3c'),
       (pg_temp.id(200), pg_temp.id(2), 'f3c-other', 'F3c other');
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.id(d),pg_temp.id(t),'Division ' || d,division_order
from (values (110,100,1),(120,100,2),(210,200,1)) v(d,t,division_order);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.id(s),pg_temp.id(t),pg_temp.id(d),stage_order,'Stage ' || s,'round_robin',
  '{"format":"round_robin","groupCount":1,"groupMethod":"random","time":{"mode":"timed","minutes":40,"bufferMinutes":10}}'
from (values (111,100,110,1),(112,100,110,2),(121,100,120,1),(211,200,210,1)) v(s,t,d,stage_order);
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.id(d*10+n), pg_temp.id(t), pg_temp.id(d), 'Team ' || d || '-' || n, n
from (values (110,100),(120,100),(210,200)) v(d,t) cross join generate_series(1,4) n;
insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute)
select pg_temp.id(t+5),pg_temp.id(t),'2026-12-05',1,480,1320 from (values(100),(200)) v(t);
insert into public.courts(id,tournament_id,court_no)
select pg_temp.id(t+6+n),pg_temp.id(t),n from (values(100),(200)) v(t) cross join generate_series(1,2) n;
insert into public.division_days(tournament_id,division_id,event_day_id)
select tournament_id,id,pg_temp.id(case when tournament_id=pg_temp.id(100) then 105 else 205 end)
from public.divisions where id in (pg_temp.id(110),pg_temp.id(120),pg_temp.id(210));
insert into public.division_courts(tournament_id,division_id,court_id,court_no)
select d.tournament_id,d.id,c.id,c.court_no from public.divisions d
join public.courts c on c.tournament_id=d.tournament_id
where d.id in (pg_temp.id(110),pg_temp.id(120),pg_temp.id(210));

create function pg_temp.at_time(v text) returns timestamptz language sql stable as $$
  select ('2026-12-05T' || v || ':00+08:00')::timestamptz;
$$;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,
  court_no,scheduled_at,exact_time,match_no,team_a_id,team_b_id,schedule_locked)
select pg_temp.id(m),pg_temp.id(t),pg_temp.id(d),pg_temp.id(s),match_key,1,1,
  court,pg_temp.at_time(start_time),exact,number,pg_temp.id(team_a),pg_temp.id(team_b),locked
from (values
 (501,100,110,111,'a',1,'08:00',true,1,1101,1102,false),
 (502,100,110,111,'b',1,'08:45',true,2,1103,1104,false),
 (503,100,110,111,'c',2,'10:00',true,3,1101,1103,true),
 (504,100,110,112,'d',2,'11:00',true,4,1102,1104,true),
 (505,100,120,121,'e',1,'10:30',true,5,1201,1202,true),
 (506,100,110,111,'bye',null,null,false,null,1101,null,false),
 (507,200,210,211,'other',1,'08:00',true,1,2101,2102,false)
) v(m,t,d,s,match_key,court,start_time,exact,number,team_a,team_b,locked);

create function pg_temp.lock_call(p_ids uuid[], p_locked boolean default true) returns text language sql stable as $$
  select format('select public.set_match_locks_v1(%L,%s,%L,%L)',pg_temp.id(100),pg_temp.revision(),p_ids,p_locked);
$$;

select * from pg_temp.check_rejection('buffer overlap rejects entire batch',
  pg_temp.lock_call(array[pg_temp.id(502),pg_temp.id(505)]), 'court_overlap');
select * from pg_temp.check_rejection('both selected matches overlap',
  pg_temp.lock_call(array[pg_temp.id(501),pg_temp.id(502)]), 'court_overlap');

create function pg_temp.mode_call(p_mode text, p_tournament integer default 100, p_division integer default 110,
  p_stage integer default 111, p_name text default 'Stage 111', p_revision bigint default null)
returns text language sql stable as $$
  select format('select public.update_stage_v1(%L,%L,%L,%s,%L,%L,%L)',
    pg_temp.id(p_tournament), pg_temp.id(p_division), pg_temp.id(p_stage),
    coalesce(p_revision,pg_temp.revision(p_tournament)), p_name, 'round_robin',
    jsonb_build_object('format','round_robin','groupCount',1,'groupMethod','random',
      'time',jsonb_build_object('mode',p_mode,'minutes',40,'bufferMinutes',10)));
$$;

select is(pg_temp.request(pg_temp.mode_call('open'))->>'ok','true','timed to open succeeds');
select is((select count(*) from public.matches where stage_id=pg_temp.id(111) and exact_time),
  0::bigint,'open syncs locked and unlocked matches');
select is(pg_temp.request(pg_temp.mode_call('timed'))->>'ok','true','open to timed succeeds');
select is((select count(*) from public.matches where stage_id=pg_temp.id(111) and exact_time),
  3::bigint,'timed syncs placed matches only');


select is(length.play_minutes, test.expected, test.label)
from f3c_play_minutes as test
cross join lateral private.stage_match_minutes_v1(test.config) as length;
select is(private.schedule_ranges_overlap_v1(anchor, length.occupancy_minutes, other_start, length.occupancy_minutes),
          test.court, test.label || ' (court)')
from f3c_occupancy_pairs as test
cross join lateral private.stage_match_minutes_v1(jsonb_build_object(
  'time',jsonb_build_object('mode','timed','minutes',test.minutes,'bufferMinutes',test.buffer)
)) as length
cross join lateral (select pg_temp.at_time('23:30') as anchor,
  pg_temp.at_time('23:30') + make_interval(mins => test.start_offset) as other_start) as times;
select is(private.schedule_ranges_overlap_v1(anchor, length.play_minutes, other_start, length.play_minutes),
          test.team, test.label || ' (team)')
from f3c_occupancy_pairs as test
cross join lateral private.stage_match_minutes_v1(jsonb_build_object(
  'time',jsonb_build_object('mode','timed','minutes',test.minutes,'bufferMinutes',test.buffer)
)) as length
cross join lateral (select pg_temp.at_time('23:30') as anchor,
  pg_temp.at_time('23:30') + make_interval(mins => test.start_offset) as other_start) as times;

create temporary table f3c_functions(signature regprocedure, rpc boolean);
insert into f3c_functions values
 ('public.adjust_stage_and_schedule_v1(uuid,uuid,bigint,integer,text,jsonb,uuid[],jsonb)',true),
 ('public.update_stage_v1(uuid,uuid,uuid,bigint,text,text,jsonb)',true),
 ('public.set_match_locks_v1(uuid,bigint,uuid[],boolean)',true),
 ('public.persist_division_schedules_v2(uuid,bigint,jsonb)',true),
 ('private.persist_division_schedules_v2_core(uuid,bigint,jsonb,boolean)',false),
 ('private.repair_f3c_exact_time_v1()',false),
 ('private.match_can_sync_exact_time_v1(public.matches)',false),
 ('private.stage_match_minutes_v1(jsonb)',false),
 ('private.stage_occupancy_minutes_v1(jsonb)',false),
 ('private.schedule_ranges_overlap_v1(timestamptz,integer,timestamptz,integer)',false),
 ('private.schedule_v2_header_valid_v1(jsonb)',false),
 ('private.read_schedule_v2_payload_v1(jsonb)',false);
select ok(p.prosecdef = f.rpc and pg_get_userbyid(p.proowner) = 'postgres'
  and p.proconfig = array['search_path=""'] and (not f.rpc or p.provolatile = 'v'),
  'owner and attributes for ' || f.signature::text)
from f3c_functions f join pg_proc p on p.oid=f.signature;
select is(has_function_privilege(r.name,f.signature,'EXECUTE'),
  f.rpc and r.name = 'authenticated', r.name || ' execute ' || f.signature::text)
from f3c_functions f cross join (values ('anon'),('authenticated'),('service_role')) r(name);
select is((select tgenabled::text from pg_trigger
  where tgname='matches_schedule_lock_guard' and tgrelid='public.matches'::regclass),
  'O','match lock trigger remains enabled');

update public.matches set scheduled_at=pg_temp.at_time('08:39') where id=pg_temp.id(502);
select * from pg_temp.check_rejection('overlap during play',
  pg_temp.lock_call(array[pg_temp.id(502)]), 'court_overlap');
select is(pg_temp.request(pg_temp.lock_call(array[pg_temp.id(502)])) ->> 'other_match_id',
  pg_temp.id(501)::text, 'lock response names other match');
update public.matches set court_no=2, team_a_id=pg_temp.id(1101) where id=pg_temp.id(502);
select * from pg_temp.check_rejection('team plays twice on different courts',
  pg_temp.lock_call(array[pg_temp.id(502)]), 'team_overlap');
select is(pg_temp.request(pg_temp.lock_call(array[pg_temp.id(502)])) ->> 'team_id',
  pg_temp.id(1101)::text, 'team overlap identifies shared team');
update public.matches set scheduled_at=pg_temp.at_time('08:40') where id=pg_temp.id(502);
select is(pg_temp.request(pg_temp.lock_call(array[pg_temp.id(502)]))->>'ok','true',
  'same team can play during previous court changeover on another court');
select is(pg_temp.request(pg_temp.lock_call(array[pg_temp.id(502)],false))->>'ok','true','unlock placed row');
update public.matches set court_no=1, scheduled_at=pg_temp.at_time('08:50') where id=pg_temp.id(502);
select is(pg_temp.request(pg_temp.lock_call(array[pg_temp.id(501),pg_temp.id(502)]))->>'changed_count','2',
  'exact court boundary and foreign tournament same court and time allow lock');
create temp table f3c_checkpoints(test text primary key, state jsonb);
insert into f3c_checkpoints values ('repeat',pg_temp.state());
select is(pg_temp.request(pg_temp.lock_call(array[pg_temp.id(501)]))->>'changed_count','0','repeat lock returns no-op');
select is(pg_temp.state(),(select state from f3c_checkpoints where test='repeat'),'repeat lock retains revision and rows');
select is(pg_temp.request(pg_temp.lock_call(array[pg_temp.id(502)],false))->>'ok','true','unlock boundary case');
update public.matches set scheduled_at=pg_temp.at_time('08:45') where id=pg_temp.id(502);
select is(pg_temp.request(pg_temp.lock_call(array[pg_temp.id(501)],false))->>'ok','true','unlock a historical conflicting lock');

select * from pg_temp.check_rejection('wrong division',pg_temp.mode_call('open',100,210),'wrong_division');
select * from pg_temp.check_rejection('foreign stage',pg_temp.mode_call('open',100,110,211),'not_found');
select * from pg_temp.check_rejection('stale mode revision',pg_temp.mode_call('open',p_revision=>0),'stale_revision');
insert into f3c_checkpoints values ('mode outside',
  (select jsonb_agg(to_jsonb(m) order by id) from public.matches m where stage_id <> pg_temp.id(111)));
select is(pg_temp.request(pg_temp.mode_call('open'))->>'ok','true','open switch with unrelated fixtures');
select is((select jsonb_agg(to_jsonb(m) order by id) from public.matches m where stage_id <> pg_temp.id(111)),
  (select state from f3c_checkpoints where test='mode outside'),'another stage, division and tournament stay equal');
select is(pg_temp.request(pg_temp.mode_call('timed'))->>'ok','true','switch back to timed');

create function pg_temp.result_gate(label text, setter text, resetter text, code text, command text)
returns setof text language plpgsql as $$
begin
  perform set_config('private.schedule_revision_markers', '', true);
  execute 'update public.matches set ' || setter || ' where id = ' || quote_literal(pg_temp.id(501));
  return query select * from pg_temp.check_rejection(label,command,code);
  execute 'update public.matches set ' || resetter || ' where id = ' || quote_literal(pg_temp.id(501));
end;
$$;
select * from pg_temp.result_gate('mode with playing','status=''playing''','status=''pending''','event_started',pg_temp.mode_call('open',p_revision=>pg_temp.revision()+1));
select * from pg_temp.result_gate('mode with done','status=''done'',score_a=13,score_b=7','status=''pending'',score_a=null,score_b=null','event_started',pg_temp.mode_call('open',p_revision=>pg_temp.revision()+1));
select * from pg_temp.result_gate('mode with score A','score_a=1','score_a=null','event_started',pg_temp.mode_call('open',p_revision=>pg_temp.revision()+1));
select * from pg_temp.result_gate('mode with end scores','end_scores=''[[1,0]]''','end_scores=null','event_started',pg_temp.mode_call('open',p_revision=>pg_temp.revision()+1));
update public.tournaments set is_public=true where id=pg_temp.id(100);
select * from pg_temp.check_rejection('is_public-only mode change',pg_temp.mode_call('open'),'tournament_published');
select is(pg_temp.request(pg_temp.mode_call('timed',p_name=>'Renamed while published'))->>'ok','true','published rename still works');
update public.tournaments set is_public=false where id=pg_temp.id(100);

create function pg_temp.draw(p_swapped boolean default true) returns jsonb language sql stable as $$
  select jsonb_build_object('version',1,'kind','groups','method','random','sameUnit','separate',
    'groupCount',1,'inputTeamIds',to_jsonb(array[pg_temp.id(1101),pg_temp.id(1102),pg_temp.id(1103),pg_temp.id(1104)]),
    'groups',jsonb_build_array(to_jsonb(array[pg_temp.id(case when p_swapped then 1102 else 1101 end),
      pg_temp.id(case when p_swapped then 1101 else 1102 end),pg_temp.id(1103),pg_temp.id(1104)])))
    || case when p_swapped then '{"adjusted":true}'::jsonb else '{}'::jsonb end;
$$;

create function pg_temp.payload(p_snapshot jsonb default pg_temp.draw(), p_day text default 'normal',
  p_timed boolean default true, p_number integer default 5)
returns jsonb language sql stable as $$
  with entries as (
    select jsonb_agg(jsonb_build_object('team_id',team.id,'group_no',1,'seed_in_stage',team.n) order by team.n) as wire
    from jsonb_array_elements(p_snapshot #> '{groups,0}') with ordinality as team(id,n)
  ), matches as (
    select jsonb_agg(jsonb_build_object('match_key','rr:g1:r'||r||':m'||m,'round_no',r,'group_no',1,
       'team_a_id',p_snapshot #> array['groups','0',a::text],'team_b_id',p_snapshot #> array['groups','0',b::text],
       'court_no',1,'scheduled_at',pg_temp.at_time(case when p_day='conflict' and n=1 then '10:40' else start_time end),
       'exact_time',p_timed,'conditional',false,'match_no',p_number+n) order by n) as wire
    from (values (1,1,1,0,3,'12:00'),(2,1,2,1,2,'12:50'),(3,2,1,0,2,'13:40'),
      (4,2,2,3,1,'14:30'),(5,3,1,0,1,'15:20'),(6,3,2,2,3,'16:10')) v(n,r,m,a,b,start_time)
  )
  select jsonb_build_object('version',1,'division_ids',jsonb_build_array(pg_temp.id(110)),'renumber','[]'::jsonb,
    'stages',jsonb_build_array(
      jsonb_build_object('stage_id',pg_temp.id(111),'entries',entries.wire,'matches',matches.wire,
        'draw_snapshot',p_snapshot,'replace_entries',true),
      jsonb_build_object('stage_id',pg_temp.id(112),'entries','[]'::jsonb,'matches','[]'::jsonb,'replace_entries',false)
    ))
  from entries,matches;
$$;

create function pg_temp.adjust_call(p_locks uuid[] default array[pg_temp.id(503),pg_temp.id(504)],
  p_payload jsonb default pg_temp.payload(), p_snapshot jsonb default pg_temp.draw(),
  p_reason text default 'Swap one pair', p_draw_version integer default 1,
  p_revision bigint default null, p_tournament integer default 100, p_stage integer default 111)
returns text language sql stable as $$
  select format('select public.adjust_stage_and_schedule_v1(%L,%L,%s,%L,%L,%L,%L,%L)',
    pg_temp.id(p_tournament),pg_temp.id(p_stage),coalesce(p_revision,pg_temp.revision(p_tournament)),
    p_draw_version,p_reason,p_snapshot,p_locks,p_payload);
$$;

insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.id(100),pg_temp.id(110),pg_temp.id(111),pg_temp.id(1100+n),1,n from generate_series(1,4) n;
insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,created_by,is_current)
values (pg_temp.id(100),pg_temp.id(110),pg_temp.id(111),1,pg_temp.draw(false),pg_temp.id(1),true),
       (pg_temp.id(100),pg_temp.id(110),pg_temp.id(112),1,pg_temp.draw(false),pg_temp.id(1),true);

select * from pg_temp.check_rejection('not owner',pg_temp.adjust_call(),'not_found',2);
select * from pg_temp.check_rejection('other event id',pg_temp.adjust_call(p_tournament=>200),'not_found');
select * from pg_temp.check_rejection('foreign stage id',pg_temp.adjust_call(p_stage=>211,
  p_payload=>jsonb_set(pg_temp.payload(),'{stages,0,stage_id}',to_jsonb(pg_temp.id(211)))),'not_found');
select * from pg_temp.check_rejection('later stage unsupported',pg_temp.adjust_call(p_stage=>112,
  p_payload=>jsonb_set(pg_temp.payload(),'{stages,1,draw_snapshot}',pg_temp.draw())),'invalid_payload');
select * from pg_temp.check_rejection('stale revision',pg_temp.adjust_call(p_revision=>0),'stale_revision');
select * from pg_temp.check_rejection('stale draw version',pg_temp.adjust_call(p_draw_version=>2),'stale_revision');
select * from pg_temp.check_rejection('null draw version',pg_temp.adjust_call(p_draw_version=>null),'invalid_payload');
select * from pg_temp.check_rejection('negative draw version',pg_temp.adjust_call(p_draw_version=>-1),'invalid_payload');

select checks.* from (values
 ('missing same stage',array[pg_temp.id(504)],'lock_impact_changed'),
 ('missing later stage',array[pg_temp.id(503)],'lock_impact_changed'),
 ('other division lock',array[pg_temp.id(503),pg_temp.id(504),pg_temp.id(505)],'lock_impact_changed'),
 ('foreign match',array[pg_temp.id(503),pg_temp.id(504),pg_temp.id(507)],'lock_impact_changed'),
 ('empty with impacted locks','{}'::uuid[],'lock_impact_changed'),
 ('null list',null::uuid[],'invalid_payload'),
 ('null element',array[pg_temp.id(503),null],'invalid_payload'),
 ('duplicate',array[pg_temp.id(503),pg_temp.id(503)],'invalid_payload'),
 ('2-D',array[[pg_temp.id(503)],[pg_temp.id(504)]],'invalid_payload'),
 ('above max',array(select pg_temp.id(n) from generate_series(30000,50000) n),'invalid_payload')
) v(label,ids,code)
cross join lateral pg_temp.check_rejection(v.label,pg_temp.adjust_call(p_locks=>v.ids),v.code) as checks;

select checks.* from (values
 ('wrong division list',jsonb_set(pg_temp.payload(),'{division_ids}',jsonb_build_array(pg_temp.id(120)))),
 ('foreign division list',jsonb_set(pg_temp.payload(),'{division_ids}',jsonb_build_array(pg_temp.id(210)))),
 ('more than one division',jsonb_set(pg_temp.payload(),'{division_ids}',jsonb_build_array(pg_temp.id(110),pg_temp.id(120)))),
 ('foreign payload stage',jsonb_set(pg_temp.payload(),'{stages,1,stage_id}',to_jsonb(pg_temp.id(211)))),
 ('other division payload stage',jsonb_set(pg_temp.payload(),'{stages,1,stage_id}',to_jsonb(pg_temp.id(121)))),
 ('foreign team',jsonb_set(pg_temp.payload(),'{stages,0,matches,0,team_a_id}',to_jsonb(pg_temp.id(2101)))),
 ('other division team',jsonb_set(pg_temp.payload(),'{stages,0,matches,0,team_a_id}',to_jsonb(pg_temp.id(1201)))),
 ('unknown court',jsonb_set(pg_temp.payload(),'{stages,0,matches,0,court_no}','3')),
 ('empty replacement schedule',jsonb_set(pg_temp.payload(),'{stages,0,matches}','[]')),
 ('different snapshot',jsonb_set(pg_temp.payload(),'{stages,0,draw_snapshot}',pg_temp.draw(false))),
 ('renumber provided',pg_temp.payload() || '{"renumber":[{}]}'),
 ('payload array','[]'::jsonb),('payload string','"text"'::jsonb),('payload null',null::jsonb)
) input(label,payload)
cross join lateral pg_temp.check_rejection(input.label,pg_temp.adjust_call(p_payload=>input.payload),'invalid_payload') as checks;
-- Large inputs are called directly, so the SQL test wrapper never interpolates an 8 MB query.
create temp table f3c_large_checkpoint as select pg_temp.state() as value;
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.id(1)::text,true);
select set_config('private.schedule_revision_markers','',true);
select is(public.adjust_stage_and_schedule_v1(pg_temp.id(100),pg_temp.id(111),pg_temp.revision(),1,'reason',
  pg_temp.draw(),array[pg_temp.id(503),pg_temp.id(504)],
  pg_temp.payload() || jsonb_build_object('extra',repeat('x',8388608)))->>'code',
  'invalid_payload','payload size limit');
reset role;
select set_config('request.jwt.claim.sub','',true);
select is(pg_temp.state(),(select value from f3c_large_checkpoint),'oversize payload preserves complete state');
select * from pg_temp.check_rejection('snapshot size limit',
  pg_temp.adjust_call(p_snapshot=>pg_temp.draw() || jsonb_build_object('extra',repeat('x',1048576))),'invalid_payload');
select * from pg_temp.check_rejection('array snapshot',pg_temp.adjust_call(p_snapshot=>'[]'),'invalid_payload');
select * from pg_temp.check_rejection('adjusted absent',pg_temp.adjust_call(p_snapshot=>pg_temp.draw(false)),'invalid_payload');
select * from pg_temp.check_rejection('adjusted string',pg_temp.adjust_call(p_snapshot=>pg_temp.draw() || '{"adjusted":"true"}'),'invalid_payload');
select * from pg_temp.check_rejection('blank reason',pg_temp.adjust_call(p_reason=>E' \n\t'),'invalid_reason');
select * from pg_temp.check_rejection('long reason',pg_temp.adjust_call(p_reason=>repeat('字',201)),'invalid_reason');

insert into f3c_checkpoints values ('anon',pg_temp.state());
set local role anon;
select throws_ok('select public.adjust_stage_and_schedule_v1(null,null,null,null,null,null,null,null)',
  '42501',null,'anonymous call denied');
reset role;
select is(pg_temp.state(),(select state from f3c_checkpoints where test='anon'),'anonymous denial preserves complete state');

update public.tournaments set is_public=true where id=pg_temp.id(100);
select * from pg_temp.check_rejection('public-only adjust',pg_temp.adjust_call(),'tournament_published');
update public.tournaments set is_public=false,published_at=now() where id=pg_temp.id(100);
select * from pg_temp.check_rejection('published_at-only adjust',pg_temp.adjust_call(),'tournament_published');
update public.tournaments set published_at=null where id=pg_temp.id(100);
select * from pg_temp.result_gate('adjust with score A','score_a=1','score_a=null','affected_results',
  pg_temp.adjust_call(p_revision=>pg_temp.revision()+1));
select * from pg_temp.result_gate('adjust with ends','end_scores=''[[1,0]]''','end_scores=null','affected_results',
  pg_temp.adjust_call(p_revision=>pg_temp.revision()+1));
select * from pg_temp.result_gate('adjust playing','status=''playing''','status=''pending''','affected_results',
  pg_temp.adjust_call(p_revision=>pg_temp.revision()+1));
select * from pg_temp.result_gate('adjust done','status=''done'',score_a=13,score_b=7','status=''pending'',score_a=null,score_b=null','affected_results',
  pg_temp.adjust_call(p_revision=>pg_temp.revision()+1));
update public.matches set status='playing' where id=pg_temp.id(505);
select * from pg_temp.check_rejection('other division playing',pg_temp.adjust_call(),'playing_matches');
update public.matches set status='pending' where id=pg_temp.id(505);

select * from pg_temp.check_rejection('write-back court rejection rolls back redraw',
  pg_temp.adjust_call(p_payload=>pg_temp.payload(p_day=>'conflict')), 'court_overlap');
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.id(1)::text,true);
select set_config('private.schedule_revision_markers','',true);
select is(public.adjust_stage_and_schedule_v1(
  pg_temp.id(100),pg_temp.id(111),pg_temp.revision(),1,'marker test',pg_temp.draw(),
  array[pg_temp.id(503),pg_temp.id(504)],pg_temp.payload(p_day=>'conflict')
)->>'code','court_overlap','same structured conflict through direct RPC');
select is(current_setting('private.schedule_revision_markers',true),'','rollback also removes the marker');
reset role;
select set_config('request.jwt.claim.sub','',true);

insert into f3c_checkpoints values ('dml',pg_temp.state());
create function pg_temp.test_insert_failure() returns trigger language plpgsql as $$
begin
  if new.tournament_id=pg_temp.id(100) then raise exception using errcode='22000', message='fixture insert rejected'; end if;
  return new;
end;
$$;
create trigger f3c_test_insert_failure before insert on public.matches
for each row execute function pg_temp.test_insert_failure();
select throws_ok(format('select pg_temp.request(%L)',pg_temp.adjust_call()),'22000','fixture insert rejected',
  'DML exception escapes and rolls back redraw');
drop trigger f3c_test_insert_failure on public.matches;
select is(pg_temp.state(),(select state from f3c_checkpoints where test='dml'),'DML failure preserves complete state');

create temporary table f3c_before_success as
select pg_temp.revision() as revision,(select to_jsonb(m) from public.matches m where id=pg_temp.id(505)) as other_match;
create temporary table f3c_success as
select pg_temp.request(pg_temp.adjust_call(array[pg_temp.id(504),pg_temp.id(503)])) as response;
select is(response->>'ok','true','complete impacts succeed in either confirmation order') from f3c_success;
select is((response->>'draw_version')::integer,2,'success returns new draw version') from f3c_success;
select is((response->>'match_count')::integer,6,'success returns number of recreated matches') from f3c_success;
select is(pg_temp.revision(),(select revision+1 from f3c_before_success),'combined revision bumps once');
select is((select to_jsonb(m) from public.matches m where id=pg_temp.id(505)),
  (select other_match from f3c_before_success),'other division locked match is identical');
select is((select count(*) from public.matches where id in (pg_temp.id(503),pg_temp.id(504))),
  0::bigint,'prior locked rows for current and later stages removed');
select is((select snapshot from public.stage_draws where stage_id=pg_temp.id(111) and is_current),
  pg_temp.draw(), 'new draw matches the confirmed payload');
select is((select count(*) from public.stage_draws where stage_id=pg_temp.id(112) and is_current),
  0::bigint, 'later draw is invalidated');


-- F3b hand-built case: the rounds and the retained division share one court
-- without any changeover buffer. The second round is the fixture's fixed pin.
insert into public.tournaments(id,owner_id,public_slug,name)
values (pg_temp.id(300),pg_temp.id(1),'f3c-f3b','F3b regression');
insert into public.divisions(id,tournament_id,name,division_order) values
  (pg_temp.id(310),pg_temp.id(300),'甲組',2),(pg_temp.id(320),pg_temp.id(300),'乙組',1);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.id(d+1),pg_temp.id(300),pg_temp.id(d),1,'預賽','round_robin',
  '{"format":"round_robin","groupCount":1,"groupMethod":"random","time":{"mode":"timed","minutes":40,"bufferMinutes":0}}'
from (values (310),(320)) v(d);
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.id(d*10+n),pg_temp.id(300),pg_temp.id(d),'隊伍 '||n,n
from (values(310,3),(320,2)) v(d,c) cross join lateral generate_series(1,c) n;
insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute)
values(pg_temp.id(305),pg_temp.id(300),'2026-12-05',1,480,720);
insert into public.courts(id,tournament_id,court_no) values (pg_temp.id(307),pg_temp.id(300),1);
insert into public.division_days(tournament_id,division_id,event_day_id)
select pg_temp.id(300),pg_temp.id(d),pg_temp.id(305) from (values(310),(320)) v(d);
insert into public.division_courts(tournament_id,division_id,court_id,court_no)
select pg_temp.id(300),pg_temp.id(d),pg_temp.id(307),1 from (values(310),(320)) v(d);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,
  court_no,scheduled_at,exact_time,match_no,team_a_id,team_b_id,schedule_locked,conditional)
values (pg_temp.id(601),pg_temp.id(300),pg_temp.id(310),pg_temp.id(311),'rr:g1:r2:m1',2,1,
    1,pg_temp.at_time('08:40'),true,2,pg_temp.id(3101),pg_temp.id(3103),true,false),
  (pg_temp.id(602),pg_temp.id(300),pg_temp.id(320),pg_temp.id(321),'rr:g1:r1:m1',1,1,
    1,pg_temp.at_time('10:00'),true,4,pg_temp.id(3201),pg_temp.id(3202),false,false);

create temp table f3b_saved as select to_jsonb(m) as pinned, pg_temp.revision(300) as revision from public.matches m where id=pg_temp.id(601);
create function pg_temp.f3b_payload(exact boolean default true) returns jsonb language sql stable as $$
  with wire as (
    select jsonb_agg(jsonb_build_object('match_key','rr:g1:r'||n||':m1','round_no',n,'group_no',1,
      'team_a_id',pg_temp.id(a),'team_b_id',pg_temp.id(b),'court_no',1,'scheduled_at',pg_temp.at_time(clock),
      'exact_time',exact,'conditional',false,'match_no',match_no) order by n) as matches
    from (values (1,3101,3102,'08:00',5),(2,3101,3103,'08:40',2),(3,3102,3103,'09:20',6)) v(n,a,b,clock,match_no)
  ), entrants as (
    select jsonb_agg(pg_temp.id(3100+n) order by n) as ids,
      jsonb_agg(jsonb_build_object('team_id',pg_temp.id(3100+n),'group_no',1,'seed_in_stage',n) order by n) as entries
    from generate_series(1,3) n
  )
  select jsonb_build_object('version',1,'division_ids',jsonb_build_array(pg_temp.id(310)),'renumber','[]'::jsonb,
    'stages',jsonb_build_array(jsonb_build_object('stage_id',pg_temp.id(311),'matches',wire.matches,
      'entries',entrants.entries,'replace_entries',true,'draw_snapshot',jsonb_build_object(
        'version',1,'kind','groups','groupCount',1,'method','random','sameUnit','separate',
        'inputTeamIds',entrants.ids,'groups',jsonb_build_array(entrants.ids)))))
  from wire, entrants;
$$;
create function pg_temp.persist_call(payload jsonb, tournament integer default 300) returns text language sql stable as $$
  select format('select public.persist_division_schedules_v2(%L,%s,%L)',pg_temp.id(tournament),pg_temp.revision(tournament),payload);
$$;
select is(pg_temp.request(pg_temp.persist_call(pg_temp.f3b_payload()))->>'ok','true','F3b manual legal payload is accepted');
select is(pg_temp.revision(300),(select revision+1 from f3b_saved),'F3b legal payload only bumps revision once');
select is((select to_jsonb(m) from public.matches m where id=pg_temp.id(601)),(select pinned from f3b_saved),
  'F3b pin keeps ID, key, position, number, teams, round, exact time, conditional flag and lock');
select is((select array_agg(to_char(scheduled_at at time zone 'Asia/Taipei','HH24:MI') order by scheduled_at)
  from public.matches where tournament_id=pg_temp.id(300)),array['08:00','08:40','09:20','10:00'],
  'F3b manual legal payload persists all four expected positions');

-- V14: both mode flips are followed by an actual strict v2 write. The lock's
-- identity remains unchanged, and v2 still refuses a forged exact_time flag.
create function pg_temp.f3b_mode(mode text) returns text language sql stable as $$
  select format('select public.update_stage_v1(%L,%L,%L,%s,%L,%L,%L)',
    pg_temp.id(300),pg_temp.id(310),pg_temp.id(311),pg_temp.revision(300),'預賽','round_robin',
    config #- '{time,mode}' || jsonb_build_object('time', config -> 'time' || jsonb_build_object('mode', mode)))
  from public.stages where id=pg_temp.id(311);
$$;
select is(pg_temp.request(pg_temp.f3b_mode('open'))->>'ok','true','F3b timed stage converts to open');
select is((select exact_time from public.matches where id=pg_temp.id(601)),false,'V14 lock immediately reflects open');
select is(pg_temp.request(pg_temp.persist_call(pg_temp.f3b_payload(false)))->>'ok','true','V14 open schedules write through strict v2');
select is(pg_temp.request(pg_temp.f3b_mode('timed'))->>'ok','true','F3b open stage converts to timed');
select is((select exact_time from public.matches where id=pg_temp.id(601)),true,'V14 lock immediately reflects timed');
select is(pg_temp.request(pg_temp.persist_call(pg_temp.f3b_payload()))->>'ok','true','V14 timed schedules write through strict v2');
select is(pg_temp.request(pg_temp.persist_call(pg_temp.f3b_payload(false)))->>'code','locked_match_changed','strict v2 still protects lock exact_time');

-- Move the target into a cross-division boundary through a historical fixture
-- edit. This direct write is only to create a state that predates F3c.
update public.matches set scheduled_at=pg_temp.at_time('08:30') where id=pg_temp.id(602);
create temp table f3c_cross_division_state as select pg_temp.state(array[300]) as value;
create temp table f3c_conflict as select pg_temp.request(pg_temp.persist_call(pg_temp.f3b_payload())) as response;
select is(response->>'code','court_overlap','cross-division collision returns a structured failure') from f3c_conflict;
select is(response->>'stage_id',pg_temp.id(311)::text,'cross-division target stage') from f3c_conflict;
select ok(response ? 'match_key','cross-division target key is present') from f3c_conflict;
select is(response->>'other_match_id',pg_temp.id(602)::text,'cross-division opponent is the stored match') from f3c_conflict;
select is(pg_temp.state(array[300]), (select value from f3c_cross_division_state),
  'cross-division collision preserves tournaments, stages, matches, entries, draws, audits and revision');
update public.matches set scheduled_at=pg_temp.at_time('10:20') where id=pg_temp.id(602);
update public.stages set config=jsonb_set(config,'{time,bufferMinutes}','10') where id=pg_temp.id(311);
create temp table f3c_internal as select pg_temp.request(pg_temp.persist_call(pg_temp.f3b_payload())) as response;
select is(response->>'code','court_overlap','target lock also checks payload matches on the same court') from f3c_internal;
select is(response->>'match_id',pg_temp.id(601)::text,'target lock ID stays identifiable') from f3c_internal;
select ok(response ?& array['other_stage_id','other_match_key'],'target collision includes the other payload ref') from f3c_internal;

-- Repair fixtures use status, score, current placement, and both publish flags.
insert into public.tournaments(id,owner_id,public_slug,name,is_public,published_at)
values (pg_temp.id(400),pg_temp.id(1),'f3c-repair','Repair',false,null),
       (pg_temp.id(410),pg_temp.id(1),'f3c-repair-public','Public',true,null),
       (pg_temp.id(420),pg_temp.id(1),'f3c-repair-published','Published',false,now());
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.id(t+1),pg_temp.id(t),'Division',1 from (values(400),(410),(420)) v(t);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.id(t+2),pg_temp.id(t),pg_temp.id(t+1),1,'Stage','round_robin','{"time":{"mode":"timed"}}'
from (values(400),(410),(420)) v(t);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,court_no,
  scheduled_at,exact_time,status,score_a,end_scores,actual_started_at,schedule_locked)
select pg_temp.id(m),pg_temp.id(t),pg_temp.id(t+1),pg_temp.id(t+2),'repair-'||m,1,
  case when placed then 1 end,case when placed then pg_temp.at_time('08:00') end,
  false,status::public.match_status,score_a,ends::jsonb,case when started then pg_temp.at_time('08:00') end,locked
from (values
  (701,400,true,'pending',null::int,null::text,false,false),(702,400,true,'pending',null,null,false,true),
  (703,400,true,'pending',1,null,false,false),(704,400,true,'playing',null,null,false,false),
  (705,400,false,'pending',null,null,false,false),(706,410,true,'pending',null,null,false,false),
  (707,420,true,'pending',null,null,false,false),(708,400,true,'pending',null,'[[1,0]]',false,false),
  (709,400,true,'playing',null,null,true,false)
) v(m,t,placed,status,score_a,ends,started,locked);
update public.tournaments set is_public=true where id=pg_temp.id(410);
update public.tournaments set published_at=now() where id=pg_temp.id(420);
create temp table f3c_repair_revs as select id,schedule_revision from public.tournaments
where id in (pg_temp.id(400),pg_temp.id(410),pg_temp.id(420));
select set_config('private.schedule_revision_markers','',true);
select is(private.repair_f3c_exact_time_v1(),2::bigint,'repair updates both eligible flags only');
select is((select array_agg(id order by id) from public.matches where id between pg_temp.id(701) and pg_temp.id(709) and exact_time),
  array[pg_temp.id(701),pg_temp.id(702)],'repair skips publish flags, results, actual start and unplaced matches');
select is(t.schedule_revision,r.schedule_revision+case when r.id=pg_temp.id(400) then 1 else 0 end,
  'repair revision for ' || t.public_slug)
from f3c_repair_revs r join public.tournaments t on t.id=r.id;
select set_config('private.schedule_revision_markers','',true);
select is(private.repair_f3c_exact_time_v1(),0::bigint,'repair is idempotent');
select is(pg_temp.revision(400),(select schedule_revision+1 from f3c_repair_revs where id=pg_temp.id(400)),
  'no-op repair consumes no revision');

-- W4: a post-schedule Swiss swap changes the draw and the first round together.
insert into public.tournaments(id,owner_id,public_slug,name)
values (pg_temp.id(900),pg_temp.id(1),'f3c-swiss','Swiss adjustment');
insert into public.divisions(id,tournament_id,name,division_order)
values (pg_temp.id(910),pg_temp.id(900),'Swiss',1);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
values (pg_temp.id(911),pg_temp.id(900),pg_temp.id(910),1,'Swiss','swiss',
  '{"format":"swiss","roundCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.id(9100+n),pg_temp.id(900),pg_temp.id(910),'Swiss '||n,n from generate_series(1,3) n;
insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute)
values(pg_temp.id(905),pg_temp.id(900),'2026-12-05',1,480,720);
insert into public.courts(id,tournament_id,court_no) values (pg_temp.id(907),pg_temp.id(900),1);
insert into public.division_days(tournament_id,division_id,event_day_id)
values (pg_temp.id(900),pg_temp.id(910),pg_temp.id(905));
insert into public.division_courts(tournament_id,division_id,court_id,court_no)
values (pg_temp.id(900),pg_temp.id(910),pg_temp.id(907),1);

create function pg_temp.swiss_payload(p_swap boolean,p_bad_match boolean default false) returns jsonb
language sql stable as $$
  with field as (
    select array[pg_temp.id(9101),pg_temp.id(9102),pg_temp.id(9103)] ids,
      case when p_swap then array[pg_temp.id(9103),pg_temp.id(9102),pg_temp.id(9101)]
           else array[pg_temp.id(9101),pg_temp.id(9102),pg_temp.id(9103)] end slots
  )
  select jsonb_build_object('version',1,'division_ids',jsonb_build_array(pg_temp.id(910)),'renumber','[]'::jsonb,
    'stages',jsonb_build_array(jsonb_build_object('stage_id',pg_temp.id(911),'replace_entries',true,
      'entries',(select jsonb_agg(jsonb_build_object('team_id',id,'group_no',null,'seed_in_stage',position))
                 from unnest(slots) with ordinality as team(id,position)),
      'draw_snapshot',jsonb_build_object('version',1,'kind','swiss','inputTeamIds',ids,'order',slots)
        || case when p_swap then '{"adjusted":true}'::jsonb else '{}'::jsonb end,
      'matches',jsonb_build_array(
        jsonb_build_object('match_key','swiss:r1:m1','round_no',1,'group_no',null,
          'team_a_id',case when p_bad_match then slots[3] else slots[1] end,'team_b_id',slots[2],
          'court_no',1,'scheduled_at',pg_temp.at_time('08:00'),'match_no',1,'exact_time',true,'conditional',false),
        jsonb_build_object('match_key','swiss:r1:m2','round_no',1,'group_no',null,
          'team_a_id',case when p_bad_match then slots[1] else slots[3] end,'team_b_id',null,
          'court_no',null,'scheduled_at',null,'match_no',null,'exact_time',false,'conditional',false)))))
  from field;
$$;
select is(pg_temp.request(pg_temp.persist_call(pg_temp.swiss_payload(false),900))->>'ok','true','v2 schedules an odd Swiss draw');
select is(pg_temp.request(format('select public.set_match_locks_v1(%L,%L,%L,true)',pg_temp.id(900),pg_temp.revision(900),
  array(select id from public.matches where stage_id=pg_temp.id(911) and match_key='swiss:r1:m1')))->>'ok',
  'true','Swiss playable match can be locked before adjustment');
create temporary table before_swiss_adjust as select pg_temp.state(array[900]) state;
create function pg_temp.swiss_adjust(p_payload jsonb,p_revision_delta bigint default 0,p_acknowledge boolean default true) returns jsonb
language sql volatile as $$
  select pg_temp.request(pg_temp.adjust_call(p_locks=>case when p_acknowledge then
    array(select id from public.matches where stage_id=pg_temp.id(911) and schedule_locked) else '{}'::uuid[] end,
    p_payload=>p_payload,p_snapshot=>p_payload#>'{stages,0,draw_snapshot}',
    p_revision=>pg_temp.revision(900)+p_revision_delta,p_tournament=>900,p_stage=>911));
$$;
select is(pg_temp.swiss_adjust(pg_temp.swiss_payload(true),-1)->>'code','stale_revision','Swiss swap refuses an outdated revision');
select is(pg_temp.swiss_adjust(pg_temp.swiss_payload(true),p_acknowledge=>false)->>'code','lock_impact_changed','Swiss swap checks affected locks');
select is(pg_temp.swiss_adjust(pg_temp.swiss_payload(true,true))->>'code','invalid_payload','Swiss swap cannot write different teams to the same slots');
select is(pg_temp.state(array[900]),(select state from before_swiss_adjust),'failed Swiss swaps keep rows, locks, draws, audit and revision');
update public.tournaments set is_public=true where id=pg_temp.id(900);
select is(pg_temp.swiss_adjust(pg_temp.swiss_payload(true))->>'code','tournament_published','Swiss swap is refused after publication');
update public.tournaments set is_public=false where id=pg_temp.id(900);
update public.matches set score_a=2,score_b=1 where stage_id=pg_temp.id(911) and match_key='swiss:r1:m1';
select is(pg_temp.swiss_adjust(pg_temp.swiss_payload(true))->>'code','affected_results','Swiss swap is refused once scores exist');
update public.matches set score_a=null,score_b=null where stage_id=pg_temp.id(911) and match_key='swiss:r1:m1';
select is(pg_temp.swiss_adjust(pg_temp.swiss_payload(true))->>'draw_version','2','Swiss swap saves draw and schedule as one write');
select is((select team_a_id from public.matches where stage_id=pg_temp.id(911) and match_key='swiss:r1:m2'),
  pg_temp.id(9101),'Swiss swap persists the new bye');

select * from finish();
rollback;
