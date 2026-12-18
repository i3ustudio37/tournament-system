begin;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('a512b042-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

create function pg_temp.revision() returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.id(10);
$$;

create function pg_temp.state() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'revision', pg_temp.revision(),
    'matches', (select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id = pg_temp.id(10)),
    'calls', (select jsonb_agg(to_jsonb(c) order by match_id) from public.match_calls c where tournament_id = pg_temp.id(10)),
    'draws', (select jsonb_agg(to_jsonb(d) order by stage_id, version) from public.stage_draws d where tournament_id = pg_temp.id(10)),
    'entries', (select jsonb_agg(to_jsonb(e) order by stage_id, team_id) from public.stage_entries e where tournament_id = pg_temp.id(10)),
    'audits', (select jsonb_agg(to_jsonb(a) order by id) from public.stage_draw_audits a where tournament_id = pg_temp.id(10)),
    'outbox', (select jsonb_agg(to_jsonb(o) order by id) from public.push_outbox o where tournament_id = pg_temp.id(10))
  );
$$;

create function pg_temp.run_rpc(statement text, actor integer default 1) returns jsonb language plpgsql as $$
declare reply jsonb;
begin
  perform set_config('request.jwt.claim.sub', pg_temp.id(actor)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.id(actor), 'role', 'authenticated')::text, true);
  perform set_config('private.schedule_revision_markers', '', true);
  set local role authenticated;
  execute statement into reply;
  reset role;
  return reply;
end;
$$;

insert into auth.users(id, email) values
  (pg_temp.id(1), 'manual-schedule-overlap@example.test'), (pg_temp.id(2), 'manual-schedule-other@example.test');
insert into public.tournaments(id, owner_id, name, public_slug) values
  (pg_temp.id(10), pg_temp.id(1), 'Manual schedule overlap', 'tap-manual-schedule-overlap');
insert into public.divisions(id, tournament_id, name, division_order) values
  (pg_temp.id(20), pg_temp.id(10), 'A', 1), (pg_temp.id(21), pg_temp.id(10), 'B', 2);
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.id(stage), pg_temp.id(10), pg_temp.id(division), 1, 'Stage ' || stage, 'round_robin',
  jsonb_build_object('format','round_robin','groupCount',1,'groupMethod','random','pointsToWin',13,
    'time',jsonb_build_object('mode','timed','minutes',minutes,'bufferMinutes',buffer))
from (values (30,20,40,10), (31,21,25,0)) v(stage,division,minutes,buffer);
insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute) values
  (pg_temp.id(40),pg_temp.id(10),'2026-08-15',1,480,1320);
insert into public.courts(id,tournament_id,court_no) values
  (pg_temp.id(51),pg_temp.id(10),1), (pg_temp.id(52),pg_temp.id(10),2);
insert into public.division_courts(tournament_id,division_id,court_id,court_no)
select pg_temp.id(10), pg_temp.id(d), pg_temp.id(50 + court), court
from (values (20), (21)) divisions(d) cross join (values (1), (2)) courts(court);
insert into public.division_days(tournament_id,division_id,event_day_id) values
  (pg_temp.id(10),pg_temp.id(20),pg_temp.id(40)), (pg_temp.id(10),pg_temp.id(21),pg_temp.id(40));
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,court_no,scheduled_at,exact_time,match_no)
select pg_temp.id(match), pg_temp.id(10), pg_temp.id(division), pg_temp.id(stage), key, 1,
  court, ('2026-08-15 ' || start_at || '+08')::timestamptz, true, match - 60
from (values (61,20,30,'a',2,'09:00'), (62,21,31,'b',1,'09:00'), (63,21,31,'c',1,'09:25'))
  v(match,division,stage,key,court,start_at);
insert into public.match_calls(match_id, tournament_id, division_id, court_no, batch_id, called_by) values
  (pg_temp.id(63),pg_temp.id(10),pg_temp.id(21),1,pg_temp.id(70),pg_temp.id(1));

create function pg_temp.swap_ab(revision bigint, actor integer default 1) returns jsonb language sql as $$
  select pg_temp.run_rpc(format('select public.swap_matches_v1(pg_temp.id(10), %s, pg_temp.id(61), pg_temp.id(62))', revision), actor);
$$;

create temporary table before_swap as select pg_temp.state() as value;
select is(pg_temp.swap_ab(pg_temp.revision(), 2)->>'code', 'not_owner', 'non-owner is denied');
select is(pg_temp.swap_ab(pg_temp.revision() - 1)->>'code', 'stale_revision', 'stale revision is denied');
create temporary table overlap_reply as select pg_temp.swap_ab(pg_temp.revision()) as value;
select is(value->>'code', 'court_overlap_active', 'a long match swapped into its short substitute’s slot hits a called match') from overlap_reply;
select is(value->'match'->>'match_id', pg_temp.id(61)::text, 'rejection names the moved match') from overlap_reply;
select is(value->'other_match'->>'match_id', pg_temp.id(63)::text, 'rejection names the called neighbor') from overlap_reply;
select is(value->'blocked_matches', jsonb_build_array(jsonb_build_object('match_id',pg_temp.id(63),'called',true,'started',false)),
  'rejection includes its protected state') from overlap_reply;
select is(pg_temp.state(), value, 'failed swaps leave matches, calls, draws, revision and outbox unchanged') from before_swap;

-- Reset the projection even when rehearsing against an older migration that allowed the bad swap.
select set_config('private.schedule_revision_markers', '', true);
update public.matches set court_no = case when id = pg_temp.id(61) then 2 else 1 end
where id in (pg_temp.id(61), pg_temp.id(62));
update public.matches set scheduled_at = '2026-08-15 09:40+08' where id = pg_temp.id(63);
select is(pg_temp.swap_ab(pg_temp.revision())->>'ok', 'true', 'a called neighbor touching only court buffer permits a swap');
select is((select court_no from public.matches where id = pg_temp.id(61)), 1, 'allowed swap places the long match at court 1');

create function pg_temp.set_protection(protected integer, state text) returns void language plpgsql as $$
begin
  perform set_config('private.schedule_revision_markers', '', true);
  delete from public.match_calls where tournament_id = pg_temp.id(10);
  update public.matches set court_no = case when id = pg_temp.id(61) then 2 else 1 end,
    scheduled_at = case when id = pg_temp.id(63) then '2026-08-15 09:25+08' else '2026-08-15 09:00+08' end::timestamptz,
    status = (case when id = pg_temp.id(protected) and state <> 'called' then state else 'pending' end)::public.match_status,
    score_a = case when id = pg_temp.id(protected) then case state when 'done' then 13 when 'playing' then 0 end end,
    score_b = case when id = pg_temp.id(protected) then case state when 'done' then 7 when 'playing' then 0 end end,
    actual_started_at = case when id = pg_temp.id(protected) and state = 'playing' then '2026-08-15 09:25+08'::timestamptz end
  where tournament_id = pg_temp.id(10);
  if state = 'called' then
    insert into public.match_calls(match_id,tournament_id,division_id,court_no,batch_id,called_by)
    select id,tournament_id,division_id,court_no,pg_temp.id(70),pg_temp.id(1) from public.matches where id = pg_temp.id(protected);
  end if;
end;
$$;

create function pg_temp.adjust_a(start_at text default '09:25', court integer default 1) returns jsonb language sql as $$
  select pg_temp.run_rpc(format('select public.adjust_match_v1(pg_temp.id(10), pg_temp.id(20), pg_temp.id(61), %s, %s, %L, true)',
    pg_temp.revision(), court, '2026-08-15 ' || start_at || '+08'));
$$;

create function pg_temp.check_protection(protected integer, state text, operation text) returns setof text language plpgsql as $$
declare before_write jsonb;
declare reply jsonb;
declare label text := format('%s with %s %s',operation,case when protected = 61 then 'moved match' else 'neighbor' end,state);
begin
  perform pg_temp.set_protection(protected, state);
  before_write := pg_temp.state();
  reply := case when operation = 'adjust' then pg_temp.adjust_a() else pg_temp.swap_ab(pg_temp.revision()) end;
  if state = 'done' then
    if operation = 'adjust' or protected = 63 then
      return next is(jsonb_build_object('ok', reply->'ok', 'state_changed', pg_temp.state() is distinct from before_write),
        '{"ok":true,"state_changed":true}'::jsonb, label);
    else
      return next is(reply->>'code', 'invalid_payload', label);
      return next is(pg_temp.state(), before_write, label || ' changes nothing');
    end if;
    return;
  end if;
  return next is(reply->>'code', 'court_overlap_active', label);
  return next is(reply->'blocked_matches'->0->>'match_id', pg_temp.id(protected)::text, label || ' names the protected match');
  return next is(pg_temp.state(), before_write, label || ' changes nothing');
end;
$$;

select checks.* from (values (61), (63)) targets(protected)
cross join (values ('called'), ('playing'), ('done')) states(state)
cross join (values ('adjust'), ('swap')) operations(operation)
cross join lateral pg_temp.check_protection(protected,state,operation) as checks;

-- B1: the neighbor comes from a stored row or a second submitted placement.
-- Keep an unrelated match active on court 2 to exercise both paths even when
-- neither of the overlapping matches is active.
create function pg_temp.check_overlap(protected integer, state text, with_start boolean, expected text)
returns text language plpgsql as $$
declare overlap_codes text[];
begin
  perform pg_temp.set_protection(protected, state);
  update public.matches set court_no = 2, status = 'playing' where id = pg_temp.id(62);
  if with_start then
    update public.matches set actual_started_at = scheduled_at where id = pg_temp.id(protected);
  end if;
  with placements as (
    select scheduled_at, stage_id, match_key, id from public.matches
    where id in (pg_temp.id(61), pg_temp.id(63))
  ), replies as (
    select include_neighbor, private.manual_schedule_overlap_v1(pg_temp.id(10), (
      select jsonb_agg(jsonb_build_object('stage_id',stage_id,'match_key',match_key,'court_no',1,'scheduled_at',scheduled_at))
      from placements where id = pg_temp.id(61) or include_neighbor
    )) as reply
    from (values (false), (true)) paths(include_neighbor)
  )
  select array_agg(case when reply is null then 'allowed' else reply->>'code' end order by include_neighbor)
  into overlap_codes from replies;
  return is(overlap_codes, array[expected, expected],
    format('B1 %s %s %s start timestamp (stored and submitted neighbor)',
      case when protected = 61 then 'moved match' else 'neighbor' end, state, case when with_start then 'with' else 'without' end));
end;
$$;

select pg_temp.check_overlap(protected, state, with_start, expected)
from (values (61), (63)) targets(protected)
cross join (values
  ('done', true, 'allowed'),
  ('done', false, 'allowed'),
  ('playing', true, 'court_overlap_active'),
  ('pending', false, 'allowed'),
  ('called', false, 'court_overlap_active')
) states(state,with_start,expected);

-- B4: a status transition clears a call, and a residual call still protects
-- a finished match even if its status no longer does.
select pg_temp.set_protection(63, 'called');
update public.matches set status = 'playing' where id = pg_temp.id(63);
select is((select count(*) from public.match_calls where match_id = pg_temp.id(63)), 0::bigint,
  'B4 starting a called match clears its call');
select pg_temp.set_protection(63, 'done');
insert into public.match_calls(match_id,tournament_id,division_id,court_no,batch_id,called_by)
values (pg_temp.id(63),pg_temp.id(10),pg_temp.id(21),1,pg_temp.id(70),pg_temp.id(1));
select is(pg_temp.adjust_a()->>'code', 'court_overlap_active', 'B4 a residual call protects a finished neighbor');

-- B2: the cases above cover the moved match and the cross-division neighbor.
-- Put C in A's division to exercise the remaining single-match and swap cases.
select pg_temp.set_protection(null, 'pending');
update public.matches set division_id = pg_temp.id(20), stage_id = pg_temp.id(30) where id = pg_temp.id(63);

create function pg_temp.check_same_division_neighbor(state text, operation text, expected text)
returns text language plpgsql as $$
declare reply jsonb;
begin
  perform pg_temp.set_protection(63, state);
  reply := case when operation = 'adjust' then pg_temp.adjust_a() else pg_temp.swap_ab(pg_temp.revision()) end;
  return is(coalesce(reply->>'code', reply->>'ok'), expected, format('B2 %s with same-division neighbor %s', operation, state));
end;
$$;

select pg_temp.check_same_division_neighbor(state, operation, expected)
from (values ('done', 'true'), ('playing', 'court_overlap_active')) states(state,expected)
cross join (values ('adjust'), ('swap')) operations(operation);

select pg_temp.set_protection(null, 'pending');
update public.matches set division_id = pg_temp.id(21), stage_id = pg_temp.id(31) where id = pg_temp.id(63);

select pg_temp.set_protection(61, 'called');
insert into public.court_disables(tournament_id, court_no, disabled_by)
values (pg_temp.id(10), 1, pg_temp.id(1));
create temporary table before_disabled as select pg_temp.state() as value;
select throws_ok('select pg_temp.adjust_a()', 'ZC001', 'court_disabled',
  'disabled court wins over scheduled play overlap for a called match');
select is(pg_temp.state(), value, 'disabled court refusal leaves the protected schedule untouched') from before_disabled;
delete from public.court_disables where tournament_id = pg_temp.id(10) and court_no = 1;

select pg_temp.set_protection(63, 'called');
select is(pg_temp.run_rpc(format('select public.cancel_match_call_v1(pg_temp.id(10),%s,pg_temp.id(63))',pg_temp.revision()))->>'ok',
  'true', 'cancel removes the independent court protection');
select is(pg_temp.adjust_a()->>'ok', 'true', 'all-pending play overlap can be written directly');
select pg_temp.set_protection(63, 'called');
update public.matches set scheduled_at = '2026-08-15 10:05+08' where id = pg_temp.id(63);
select is(pg_temp.adjust_a()->>'ok', 'true', 'adjust accepts a called neighbor touching only court buffer');

-- Use the round-robin engine's canonical four-team layout. The first projected
-- row is shifted across divisions, into match C, without changing the draw.
select pg_temp.set_protection(null, 'pending');
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.id(80+n),pg_temp.id(10),pg_temp.id(20),'Batch team ' || n,n from generate_series(1,4) n;
update public.matches set match_key='rr:g1:r1:m1',group_no=1,team_a_id=pg_temp.id(81),team_b_id=pg_temp.id(84)
where id=pg_temp.id(61);

create function pg_temp.draw(swapped boolean) returns jsonb language sql stable as $$
  select jsonb_build_object('version',1,'kind','groups','method','random','sameUnit','separate','groupCount',1,
    'inputTeamIds', to_jsonb(array[pg_temp.id(81),pg_temp.id(82),pg_temp.id(83),pg_temp.id(84)]),
    'groups', jsonb_build_array(to_jsonb(array[pg_temp.id(case when swapped then 82 else 81 end),
      pg_temp.id(case when swapped then 81 else 82 end),pg_temp.id(83),pg_temp.id(84)])))
    || case when swapped then '{"adjusted":true}'::jsonb else '{}'::jsonb end;
$$;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.id(10),pg_temp.id(20),pg_temp.id(30),pg_temp.id(80+n),1,n from generate_series(1,4) n;
insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,created_by,is_current)
values (pg_temp.id(10),pg_temp.id(20),pg_temp.id(30),1,pg_temp.draw(false),pg_temp.id(1),true);

create function pg_temp.batch_payload(swapped boolean) returns jsonb language sql stable as $$
  with draw as (select pg_temp.draw(swapped) as value), entries as (
    select jsonb_agg(jsonb_build_object('team_id',team.id,'group_no',1,'seed_in_stage',team.n) order by team.n) as wire
    from draw cross join lateral jsonb_array_elements(draw.value #> '{groups,0}') with ordinality as team(id,n)
  ), matches as (
    select jsonb_agg(jsonb_build_object('match_key','rr:g1:r'||r||':m'||m,'round_no',r,'group_no',1,
      'team_a_id',draw.value #> array['groups','0',a::text],'team_b_id',draw.value #> array['groups','0',b::text],
      'court_no',1,'scheduled_at','2026-08-15T'||at||':00+08:00','exact_time',true,'conditional',false,
      'match_no',case when n=1 then 1 else n+2 end) order by n) as wire
    from draw cross join (values (1,1,1,0,3,'09:25'),(2,1,2,1,2,'12:50'),(3,2,1,0,2,'13:40'),
      (4,2,2,3,1,'14:30'),(5,3,1,0,1,'15:20'),(6,3,2,2,3,'16:10')) v(n,r,m,a,b,at)
  )
  select jsonb_build_object('version',1,'division_ids',jsonb_build_array(pg_temp.id(20)),'renumber','[]'::jsonb,
    'stages',jsonb_build_array(jsonb_build_object('stage_id',pg_temp.id(30),'entries',entries.wire,'matches',matches.wire,
      'draw_snapshot',draw.value,'replace_entries',true)))
  from draw, entries, matches;
$$;

create function pg_temp.check_batch(protected integer, state text, redraw boolean) returns setof text language plpgsql as $$
declare before_write jsonb;
declare reply jsonb;
declare label text := format('%s with %s %s',case when redraw then 'atomic adjustment' else 'v2 persist' end,
  case when protected = 61 then 'replaced match' else 'neighbor' end,state);
begin
  perform pg_temp.set_protection(protected, state);
  before_write := pg_temp.state();
  reply := pg_temp.run_rpc(case when redraw then
    format('select public.adjust_stage_and_schedule_v1(pg_temp.id(10),pg_temp.id(30),%s,1,%L,pg_temp.draw(true),%L,pg_temp.batch_payload(true))',
      pg_temp.revision(),'S1b fixture','{}') else
    format('select public.persist_division_schedules_v2(pg_temp.id(10),%s,pg_temp.batch_payload(false))',pg_temp.revision()) end);
  if state = 'done' then
    return next is(reply->>'code', case when redraw and protected = 61 then 'affected_results' else 'court_overlap' end, label);
  else
    return next is(reply->>'code', 'court_overlap_active', label);
    return next is(reply->'blocked_matches'->0->>'match_id', pg_temp.id(protected)::text, label || ' names the pre-write match');
  end if;
  return next is(pg_temp.state(), before_write, label || ' preserves matches, entries, draw, calls, revision and outbox');
end;
$$;

select checks.* from (values (61), (63)) targets(protected)
cross join (values ('called'), ('playing'), ('done')) states(state)
cross join (values (true), (false)) operations(redraw)
cross join lateral pg_temp.check_batch(protected,state,redraw) as checks;

-- B2: put a second canonical row in the same stage, with the two projected
-- slots overlapping. Keep the fixed row's identity and number in the payload.
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,
  court_no,scheduled_at,exact_time,match_no,team_a_id,team_b_id)
values (pg_temp.id(64),pg_temp.id(10),pg_temp.id(20),pg_temp.id(30),'rr:g1:r1:m2',1,1,
  1,'2026-08-15 09:30+08',true,4,pg_temp.id(82),pg_temp.id(83));

create function pg_temp.same_division_payload(protected integer, redraw boolean) returns jsonb language sql stable as $$
  with payload as (select pg_temp.batch_payload(redraw) as value), matches as (
    select jsonb_agg(match.value || jsonb_build_object(
      'scheduled_at', case when n = 2 then '2026-08-15T09:30:00+08:00' else match.value->>'scheduled_at' end,
      'match_no', case
        when n = 1 and protected = 61 then 1
        when n = 1 then 5
        when n = 2 then 4
        when protected = 61 then n + 2
        else n + 3
      end
    ) order by n) as wire
    from payload cross join lateral jsonb_array_elements(payload.value #> '{stages,0,matches}')
      with ordinality as match(value,n)
  )
  select jsonb_set(payload.value, '{stages,0,matches}', matches.wire) from payload, matches;
$$;

create function pg_temp.check_same_division_batch(protected integer, redraw boolean, expected text)
returns setof text language plpgsql as $$
declare reply jsonb;
declare before_write jsonb;
declare label text := format('B2 %s with same-division %s done',
  case when redraw then 'atomic adjustment' else 'v2 persist' end,
  case when protected = 61 then 'moved match' else 'neighbor' end);
begin
  perform pg_temp.set_protection(protected, 'done');
  update public.matches set scheduled_at = '2026-08-15 11:30+08' where id = pg_temp.id(63);
  update public.matches set scheduled_at = '2026-08-15 09:30+08' where id = pg_temp.id(64);
  before_write := pg_temp.state();
  reply := pg_temp.run_rpc(case when redraw then
    format('select public.adjust_stage_and_schedule_v1(pg_temp.id(10),pg_temp.id(30),%s,1,%L,pg_temp.draw(true),%L,pg_temp.same_division_payload(%s,true))',
      pg_temp.revision(),'S1b fixture','{}',protected) else
    format('select public.persist_division_schedules_v2(pg_temp.id(10),%s,pg_temp.same_division_payload(%s,false))',
      pg_temp.revision(),protected) end);
  return next is(coalesce(reply->>'code', reply->>'ok'), expected, label);
  if redraw then
    return next is(pg_temp.state(), before_write, label || ' changes nothing');
  end if;

  perform set_config('private.schedule_revision_markers', '', true);
  delete from public.matches where stage_id = pg_temp.id(30) and id not in (pg_temp.id(61), pg_temp.id(64));
  update public.matches set match_no = 1 where id = pg_temp.id(61);
end;
$$;

select * from pg_temp.check_same_division_batch(64, true, 'affected_results');
select * from pg_temp.check_same_division_batch(64, false, 'true');
select * from pg_temp.check_same_division_batch(61, false, 'true');
delete from public.matches where id = pg_temp.id(64);

select pg_temp.set_protection(null, 'pending');
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.id(90+n),pg_temp.id(10),pg_temp.id(21),'Call team ' || n,n from generate_series(1,2) n;
update public.matches set court_no = 1 where id = pg_temp.id(61);
update public.matches set scheduled_at = '2026-08-15 09:50+08' where id = pg_temp.id(62);
update public.matches set court_no = 2, scheduled_at = '2026-08-15 09:50+08',
  team_a_id = pg_temp.id(91), team_b_id = pg_temp.id(92) where id = pg_temp.id(63);
create function pg_temp.publish_tournament() returns jsonb language sql as $$
  select pg_temp.run_rpc(format('select public.publish_tournament(pg_temp.id(10), %s)',pg_temp.revision()));
$$;
update public.matches set scheduled_at = '2026-08-15 09:39+08' where id = pg_temp.id(62);
select is(pg_temp.publish_tournament()->>'code', 'court_time_clash', 'publication rejects overlapping play with different start times');
update public.matches set scheduled_at = '2026-08-15 09:40+08' where id = pg_temp.id(62);
select is(pg_temp.publish_tournament()->>'ok', 'true', 'publication permits overlapping court buffer');
select is(pg_temp.run_rpc(format('select public.apply_match_calls_v1(pg_temp.id(10),%s,%L,%L)',pg_temp.revision(),
  jsonb_build_array(jsonb_build_object('match_id',pg_temp.id(63),'court_no',1)),'[]'))->>'ok',
  'true', 'Q48 still allows calling onto a court occupied only on the planned schedule');
select is((select court_no from public.match_calls where match_id=pg_temp.id(63)),1,'Q48 stores the called destination');

select * from finish();
rollback;
