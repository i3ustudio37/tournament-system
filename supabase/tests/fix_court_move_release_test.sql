begin;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('615c0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

create function pg_temp.at_time(minutes integer) returns timestamptz language sql immutable as $$
  select '2026-08-15 09:00+08'::timestamptz + make_interval(mins => minutes);
$$;

create function pg_temp.revision(tournament integer default 10) returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.id(tournament);
$$;

create function pg_temp.rpc(statement text, actor integer default 1) returns jsonb language plpgsql as $$
declare reply jsonb;
begin
  perform set_config('request.jwt.claim.sub', pg_temp.id(actor)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.id(actor), 'role', 'authenticated')::text, true);
  perform set_config('private.schedule_revision_markers', '', true);
  set local role authenticated;
  execute statement into reply;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '{}', true);
  return reply;
end;
$$;

insert into auth.users(id, email) values
  (pg_temp.id(1), 'court-move-owner@example.test'), (pg_temp.id(2), 'court-move-other@example.test');
insert into public.tournaments(id, owner_id, name, public_slug, is_public) values
  (pg_temp.id(10), pg_temp.id(1), 'Court move', 'tap-court-move', true),
  (pg_temp.id(11), pg_temp.id(2), 'Other tournament', 'tap-court-move-other', true);
insert into public.divisions(id, tournament_id, name, division_order) values
  (pg_temp.id(20), pg_temp.id(10), 'Open', 1), (pg_temp.id(21), pg_temp.id(10), 'Short matches', 2),
  (pg_temp.id(22), pg_temp.id(11), 'Other Open', 1);
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.id(stage), pg_temp.id(tournament), pg_temp.id(division), 1, 'Swiss', 'swiss',
  jsonb_build_object('format', 'swiss', 'roundCount', 3, 'pointsToWin', 13,
    'time', jsonb_build_object('mode', 'timed', 'minutes', minutes, 'bufferMinutes', buffer))
from (values (30,10,20,40,10), (31,10,21,25,0), (32,11,22,40,10)) s(stage,tournament,division,minutes,buffer);
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
values (pg_temp.id(33), pg_temp.id(10), pg_temp.id(20), 2, 'Elimination', 'single_elim',
  '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":40,"bufferMinutes":10}}');
insert into public.event_days(id, tournament_id, day_date, day_order, start_minute, end_minute) values
  (pg_temp.id(40), pg_temp.id(10), '2026-08-15', 1, 480, 1200),
  (pg_temp.id(41), pg_temp.id(11), '2026-08-15', 1, 480, 1200);
insert into public.courts(id, tournament_id, court_no)
select pg_temp.id(50 + court), pg_temp.id(10), court from generate_series(1, 5) c(court)
union all select pg_temp.id(56), pg_temp.id(11), 1;
insert into public.division_courts(tournament_id, division_id, court_id, court_no)
select pg_temp.id(10), pg_temp.id(20), pg_temp.id(50 + court), court from generate_series(1, 4) c(court)
union all select pg_temp.id(10), pg_temp.id(21), pg_temp.id(51), 1
union all select pg_temp.id(11), pg_temp.id(22), pg_temp.id(56), 1;
insert into public.division_days(tournament_id, division_id, event_day_id) values
  (pg_temp.id(10), pg_temp.id(20), pg_temp.id(40)), (pg_temp.id(10), pg_temp.id(21), pg_temp.id(40)),
  (pg_temp.id(11), pg_temp.id(22), pg_temp.id(41));

insert into public.teams(id, tournament_id, division_id, name, team_no)
select pg_temp.id(100 + n), pg_temp.id(10), pg_temp.id(20), 'Team ' || n, n from generate_series(1, 8) t(n);
insert into public.matches(id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, court_no, scheduled_at, exact_time, match_no)
select pg_temp.id(60 + 4 * (wave - 1) + court), pg_temp.id(10), pg_temp.id(20), pg_temp.id(30),
  format('swiss:r%s:m%s', wave, court), wave,
  pg_temp.id(100 + court), pg_temp.id(105 + (court + wave - 2) % 4),
  court, pg_temp.at_time(50 * (wave - 1)), true, 4 * (wave - 1) + court
from generate_series(1, 3) r(wave) cross join generate_series(1, 4) c(court);
insert into public.matches(id, tournament_id, division_id, stage_id, match_key, round_no, court_no, scheduled_at, exact_time, match_no)
values (pg_temp.id(81), pg_temp.id(10), pg_temp.id(21), pg_temp.id(31), 'swiss:r1:m1', 1, 1, pg_temp.at_time(200), true, 13),
  (pg_temp.id(91), pg_temp.id(11), pg_temp.id(22), pg_temp.id(32), 'swiss:r1:m1', 1, 1, pg_temp.at_time(50), true, 1),
  (pg_temp.id(92), pg_temp.id(11), pg_temp.id(22), pg_temp.id(32), 'swiss:r2:m1', 2, 1, pg_temp.at_time(100), true, 2);
update public.tournaments set published_at = now(), is_public = true where id in (pg_temp.id(10), pg_temp.id(11));

create temp table initial_placements as select id, court_no, scheduled_at from public.matches
where tournament_id = pg_temp.id(10);

create function pg_temp.reset_fixture() returns void language plpgsql as $$
begin
  set constraints all deferred;
  delete from public.match_calls where tournament_id in (pg_temp.id(10), pg_temp.id(11));
  delete from public.court_disables where tournament_id = pg_temp.id(10);
  delete from public.push_outbox where tournament_id = pg_temp.id(10);
  update public.matches m set court_no = initial.court_no, scheduled_at = initial.scheduled_at,
    status = 'pending', actual_started_at = null, actual_finished_at = null, score_a = null, score_b = null, schedule_locked = false
  from initial_placements initial where m.id = initial.id;
  update public.matches set status = 'pending', actual_started_at = null where id = pg_temp.id(91);
end;
$$;

create function pg_temp.set_match(match integer, state text) returns void language sql as $$
  update public.matches set status = (case when state = 'forfeit' then 'done' else state end)::public.match_status,
    actual_started_at = case when state = 'playing' then scheduled_at end,
    score_a = case state when 'done' then 13 when 'forfeit' then 13 when 'playing' then 0 end,
    score_b = case state when 'done' then 7 when 'forfeit' then 0 when 'playing' then 0 end
  where id = pg_temp.id(match);
$$;

create function pg_temp.call_fixture(match integer) returns void language sql as $$
  insert into public.match_calls(match_id, tournament_id, division_id, court_no, batch_id, called_by)
  select id, tournament_id, division_id, court_no, pg_temp.id(99), pg_temp.id(case when tournament_id = pg_temp.id(10) then 1 else 2 end)
  from public.matches where id = pg_temp.id(match);
$$;

create function pg_temp.disable_fixture() returns void language sql as $$
  insert into public.court_disables(tournament_id, court_no, disabled_by) values (pg_temp.id(10), 1, pg_temp.id(1));
$$;

create function pg_temp.adjust(match integer default 66, court integer default 1, minutes integer default 50,
  actor integer default 1, revision_delta integer default 0) returns jsonb language sql as $$
  select pg_temp.rpc(format('select public.adjust_match_v1(%L,%L,%L,%s,%s,%L,true)',
    pg_temp.id(10), pg_temp.id(20), pg_temp.id(match), pg_temp.revision() + revision_delta, court, pg_temp.at_time(minutes)), actor);
$$;

create function pg_temp.calls(match integer, court integer, move boolean default false) returns jsonb language sql as $$
  with p as (select jsonb_build_array(jsonb_build_object('match_id', pg_temp.id(match), 'court_no', court)) as payload)
  select pg_temp.rpc(format('select public.apply_match_calls_v1(%L,%s,%L,%L)', pg_temp.id(10), pg_temp.revision(),
    case when move then '[]'::jsonb else payload end, case when move then payload else '[]'::jsonb end)) from p;
$$;

create function pg_temp.snapshot() returns jsonb language sql stable as $$
  select jsonb_build_object('revision', pg_temp.revision(),
    'matches', (select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id = pg_temp.id(10)),
    'calls', (select jsonb_agg(to_jsonb(c) order by match_id) from public.match_calls c where tournament_id = pg_temp.id(10)),
    'outbox', (select jsonb_agg(to_jsonb(o) order by id) from public.push_outbox o where tournament_id = pg_temp.id(10)));
$$;

create function pg_temp.assert_adjust(label text, expected text, match integer default 66, court integer default 1,
  minutes integer default 50) returns setof text language plpgsql as $$
declare
  before_state jsonb := pg_temp.snapshot();
  reply jsonb;
  code text;
  row_after public.matches%rowtype;
begin
  reply := pg_temp.adjust(match, court, minutes);
  code := case when (reply->>'ok')::boolean then 'ok' else reply->>'code' end;
  select * into strict row_after from public.matches where id = pg_temp.id(match);
  raise notice 'COURT_MOVE %', jsonb_build_object('case', label, 'code', code, 'court', row_after.court_no,
    'scheduledAt', row_after.scheduled_at, 'unchanged', before_state = pg_temp.snapshot());
  return next is(code, expected, label || ' RPC result');
  if expected = 'ok' then
    return next is(row(row_after.court_no, row_after.scheduled_at), row(court, pg_temp.at_time(minutes)), label || ' saved placement');
  else
    return next ok(pg_temp.snapshot() = before_state, label || ' unchanged matches, calls, revision and outbox');
  end if;
end;
$$;

select pg_temp.set_match(65, 'done'), pg_temp.set_match(66, 'playing');
select * from pg_temp.assert_adjust('C1', 'ok');
select is(count(*), 0::bigint, 'C18(i) C1 does not enqueue match_changed')
from public.push_outbox where kind = 'match_changed' and match_id = pg_temp.id(66);

select pg_temp.reset_fixture();
select pg_temp.set_match(65, 'forfeit'), pg_temp.set_match(66, 'playing');
select * from pg_temp.assert_adjust('C2', 'ok');

select pg_temp.reset_fixture();
select pg_temp.set_match(65, 'done'), pg_temp.call_fixture(66);
select * from pg_temp.assert_adjust('C3', 'ok');
select is((select court_no from public.match_calls where match_id = pg_temp.id(66)), 1, 'C3 call follows the match');

select pg_temp.reset_fixture();
select throws_ok(format('update public.matches set actual_started_at = scheduled_at where id = %L', pg_temp.id(66)),
  '23514', null, 'C3b pending match cannot have a start timestamp');
select pg_temp.set_match(66, 'playing');
select * from pg_temp.assert_adjust('C4', 'court_overlap_active');

select pg_temp.reset_fixture();
select pg_temp.set_match(65, 'done'), pg_temp.set_match(66, 'playing');
select pg_temp.call_fixture(65);
select * from pg_temp.assert_adjust('C4b(i)', 'court_busy');
select pg_temp.reset_fixture();
select pg_temp.set_match(69, 'done'), pg_temp.set_match(66, 'playing');
update public.matches set court_no = null, scheduled_at = null where id = pg_temp.id(65);
select pg_temp.call_fixture(69);
select * from pg_temp.assert_adjust('C4b(ii)', 'court_busy');
select pg_temp.reset_fixture();
select pg_temp.set_match(65, 'done');
select pg_temp.call_fixture(65);
select * from pg_temp.assert_adjust('C4b(iii)', 'court_overlap_active');

select pg_temp.reset_fixture();
select pg_temp.set_match(66, 'playing'), pg_temp.call_fixture(65);
select * from pg_temp.assert_adjust('C5', 'court_busy');
select pg_temp.reset_fixture();
select pg_temp.set_match(66, 'playing'), pg_temp.set_match(65, 'playing');
select * from pg_temp.assert_adjust('C5b', 'court_busy');

select pg_temp.reset_fixture();
select pg_temp.set_match(66, 'playing'), pg_temp.disable_fixture();
select throws_ok('select pg_temp.adjust()', 'ZC001', 'court_disabled', 'C6 an empty disabled court rejects an unlocked move');
update public.matches set schedule_locked = true where id = pg_temp.id(66);
select throws_ok('select pg_temp.adjust()', 'ZC001', 'court_disabled', 'C6b an empty disabled court rejects a locked move');
select * from pg_temp.assert_adjust('C7', 'invalid_payload', court => 5);

select pg_temp.reset_fixture();
select pg_temp.set_match(65, 'done'), pg_temp.set_match(66, 'playing');
create temp table third_wave as select to_jsonb(m) as row from public.matches m where id = pg_temp.id(69);
select * from pg_temp.assert_adjust('C8', 'ok');
select is((select to_jsonb(m) from public.matches m where id = pg_temp.id(69)),
  (select row from third_wave), 'C8 the third wave is unchanged');

select pg_temp.reset_fixture();
select pg_temp.set_match(65, 'done'), pg_temp.set_match(66, 'playing'), pg_temp.call_fixture(69);
select * from pg_temp.assert_adjust('C9', 'court_busy');
update public.matches set court_no = null, scheduled_at = null where id = pg_temp.id(65);
select * from pg_temp.assert_adjust('C9b', 'court_busy');

select pg_temp.reset_fixture();
update public.matches set court_no = null, scheduled_at = null where id = pg_temp.id(65);
select pg_temp.call_fixture(66), pg_temp.call_fixture(69);
select * from pg_temp.assert_adjust('C9c', 'court_busy');
select lives_ok('set constraints all immediate', 'C9c no deferred 23505');

select pg_temp.reset_fixture();
update public.matches set court_no = null, scheduled_at = null where id = pg_temp.id(65);
select pg_temp.set_match(66, 'playing'), pg_temp.set_match(69, 'playing');
select * from pg_temp.assert_adjust('C10b', 'court_busy');

select pg_temp.reset_fixture();
update public.matches set court_no = null, scheduled_at = null where id = pg_temp.id(65);
update public.matches set schedule_locked = true where id = pg_temp.id(66);
select pg_temp.set_match(66, 'playing'), pg_temp.call_fixture(69);
select * from pg_temp.assert_adjust('C11', 'court_busy');

select pg_temp.reset_fixture();
select pg_temp.set_match(66, 'playing'), pg_temp.set_match(69, 'playing'), pg_temp.disable_fixture();
create function pg_temp.try_adjust() returns jsonb language plpgsql as $$
begin
  return pg_temp.adjust();
exception when sqlstate 'ZC001' then
  return jsonb_build_object('ok', false, 'code', sqlstate);
end;
$$;
create temp table disabled_reply as select pg_temp.try_adjust() as reply;
select is(reply->>'code', 'court_busy', 'C12 busy takes precedence over disabled') from disabled_reply;
select 'COURT_MOVE ' || jsonb_build_object('case', 'C12', 'code', reply->>'code')::text from disabled_reply;

select pg_temp.reset_fixture();
update public.matches set court_no = null, scheduled_at = null where id = pg_temp.id(65);
select pg_temp.set_match(69, 'playing');
select * from pg_temp.assert_adjust('C12b', 'ok');

select pg_temp.reset_fixture();
update public.matches set court_no = null, scheduled_at = null where id = pg_temp.id(65);
select pg_temp.set_match(66, 'playing'), pg_temp.set_match(91, 'playing'), pg_temp.call_fixture(92);
select * from pg_temp.assert_adjust('C12c', 'ok');

select pg_temp.reset_fixture();
select pg_temp.set_match(65, 'done');
update public.matches set court_no = 1, scheduled_at = pg_temp.at_time(100) where id = pg_temp.id(66);
select pg_temp.set_match(66, 'playing');
select * from pg_temp.assert_adjust('C12d', 'ok');

-- The SQL runner is postgres, the same fixture role used for private helper
-- checks in manual_schedule_overlap_test.sql.
create function pg_temp.overlap(moving integer, court integer, minutes integer, neighbor integer default null,
  neighbor_minutes integer default null) returns text language sql stable as $$
  select coalesce(private.manual_schedule_overlap_v1(pg_temp.id(10), (
    select jsonb_agg(jsonb_build_object('stage_id', stage_id, 'match_key', match_key, 'court_no', court,
      'scheduled_at', case when id = pg_temp.id(moving) then pg_temp.at_time(minutes)
        else coalesce(pg_temp.at_time(neighbor_minutes), scheduled_at) end))
    from public.matches where id in (pg_temp.id(moving), pg_temp.id(neighbor))
  ))->>'code', 'ok');
$$;

select pg_temp.reset_fixture();
select pg_temp.set_match(65, 'done'), pg_temp.set_match(66, 'playing');
select is(pg_temp.overlap(66, 1, 51, 65, 49), 'court_overlap_active', 'C12e both submitted rows have changed');
select is(pg_temp.overlap(65, 2, 50), 'court_overlap_active', 'C12e only the finished row changes');
select is(pg_temp.overlap(66, 1, 50, 65), 'ok', 'C12e submitted finished row with unchanged coordinates releases court');

update public.matches set court_no = 1 where id = pg_temp.id(66);
create temp table next_call as select pg_temp.calls(69, 1) as reply;
select is(reply->>'code', 'conflicts', 'C13 next wave call is rejected') from next_call;
select ok(reply->'conflicts'->0->'reasons' ? 'court_busy', 'C13 next wave sees physical occupancy') from next_call;

create function pg_temp.expected(match integer) returns jsonb language sql stable as $$
  select jsonb_build_object('id', id, 'tournament_id', tournament_id, 'division_id', division_id,
    'stage_id', stage_id, 'match_key', match_key, 'team_a_id', team_a_id, 'team_b_id', team_b_id,
    'score_a', score_a, 'score_b', score_b, 'end_scores', end_scores, 'status', status, 'actual_started_at', actual_started_at)
  from public.matches where id = pg_temp.id(match);
$$;
create function pg_temp.start_match(match integer) returns jsonb language sql as $$
  select pg_temp.rpc(format('select public.set_match_start_v1(%L,%s,%L)', pg_temp.id(10), pg_temp.revision(),
    jsonb_build_object('version', 1, 'action', 'start', 'expected', pg_temp.expected(match))));
$$;
-- Voiding scores is available for elimination, so keep the same pair of
-- overlapping placements but use an elimination match for the voided result.
update public.matches set stage_id = pg_temp.id(33), match_key = 'se:r1:m1', round_no = 1
where id = pg_temp.id(65);
create temp table void_result as select pg_temp.rpc(format('select public.void_match_result_v1(%L,%L,%L,%s)',
  pg_temp.id(10), pg_temp.id(65), pg_temp.expected(65), pg_temp.revision())) as reply;
select 'COURT_MOVE ' || jsonb_build_object('case', 'C14 void', 'reply', reply)::text from void_result;
select is(reply->>'ok', 'true', 'C14 void RPC succeeds') from void_result;
select is((select status::text from public.matches where id = pg_temp.id(65)), 'pending', 'C14 original result becomes pending');
create temp table void_call as select pg_temp.calls(65, 1) as reply;
select is(reply->>'code', 'conflicts', 'C14(a) call of voided match is rejected') from void_call;
select ok(reply->'conflicts'->0->'reasons' ? 'court_busy', 'C14(a) call sees physical occupancy') from void_call;
create temp table void_direct_start as select pg_temp.start_match(65) as reply;
select 'COURT_MOVE ' || jsonb_build_object('case', 'C14(c)', 'reply', reply)::text from void_direct_start;
update public.matches set stage_id = pg_temp.id(30), match_key = 'swiss:r2:m1', round_no = 2
where id = pg_temp.id(65);

select pg_temp.reset_fixture();
update public.matches set court_no = null, scheduled_at = null
where id in (pg_temp.id(61), pg_temp.id(65), pg_temp.id(69));
select pg_temp.set_match(66, 'playing');
create temp table time_cases(label text, moving_minute integer, other_minute integer, long_minutes integer, pending_code text);
insert into time_cases values ('T1',50,90,40,'ok'), ('T2',50,89,40,'court_overlap_active'),
  ('T3',50,95,40,'ok'), ('T4',50,10129,15000,'court_overlap_active'), ('T5',50,10130,15000,'ok');
create function pg_temp.time_case(label text, moving_minute integer, other_minute integer, long_minutes integer, pending_code text)
returns setof text language plpgsql as $$
declare pending_result text; done_result text;
begin
  update public.stages set config = jsonb_set(config, '{time,minutes}', to_jsonb(long_minutes)) where id = pg_temp.id(30);
  update public.matches set scheduled_at = pg_temp.at_time(other_minute) where id = pg_temp.id(81);
  perform pg_temp.set_match(81, 'pending');
  pending_result := pg_temp.overlap(66, 1, moving_minute);
  perform pg_temp.set_match(81, 'done');
  done_result := pg_temp.overlap(66, 1, moving_minute);
  raise notice 'COURT_MOVE %', jsonb_build_object('case', label, 'pending', pending_result, 'done', done_result);
  return next is(pending_result, pending_code, label || ' against pending short match');
  return next is(done_result, 'ok', label || ' against released short match');
end;
$$;
-- Configuration updates are forbidden on a published tournament. Create the
-- edge timings as synthetic fixture state, retaining production helper logic.
set local session_replication_role = replica;
select result from time_cases cross join lateral pg_temp.time_case(label, moving_minute, other_minute, long_minutes, pending_code) as result;
set local session_replication_role = origin;
update public.tournaments set published_at = null, is_public = false where id = pg_temp.id(10);
update public.stages set config = jsonb_set(config, '{time,minutes}', '40') where id = pg_temp.id(30);

select pg_temp.reset_fixture();
select pg_temp.set_match(65, 'done'), pg_temp.call_fixture(66);
select is(pg_temp.overlap(66, 1, 50), 'ok', 'C15 draft helper releases a finished court to a called match');
select pg_temp.reset_fixture();
insert into public.divisions(id, tournament_id, name, division_order)
values (pg_temp.id(23), pg_temp.id(10), 'Draft batch', 3);
insert into public.division_courts(tournament_id, division_id, court_id, court_no)
select pg_temp.id(10), pg_temp.id(23), pg_temp.id(50 + court), court from generate_series(1, 2) c(court);
insert into public.division_days(tournament_id, division_id, event_day_id)
values (pg_temp.id(10), pg_temp.id(23), pg_temp.id(40));
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
values (pg_temp.id(34), pg_temp.id(10), pg_temp.id(23), 1, 'Round robin', 'round_robin',
  '{"format":"round_robin","groupCount":1,"groupMethod":"random","pointsToWin":13,"time":{"mode":"timed","minutes":40,"bufferMinutes":10}}');
insert into public.teams(id, tournament_id, division_id, name, team_no)
select pg_temp.id(120 + n), pg_temp.id(10), pg_temp.id(23), 'Draft team ' || n, n from generate_series(1, 4) t(n);

create function pg_temp.batch_draw(adjusted boolean) returns jsonb language sql stable as $$
  select jsonb_build_object('version', 1, 'kind', 'groups', 'method', 'random', 'sameUnit', 'separate', 'groupCount', 1,
    'inputTeamIds', teams, 'groups', jsonb_build_array(teams))
      || case when adjusted then '{"adjusted":true}'::jsonb else '{}'::jsonb end
  from (select jsonb_agg(pg_temp.id(120+n) order by n) as teams from generate_series(1,4) t(n)) draw;
$$;

create function pg_temp.batch_placements() returns table(n integer, match_key text, round_no integer,
  team_a_id uuid, team_b_id uuid, court_no integer, scheduled_at timestamptz) language sql stable as $$
  select n, format('rr:g1:r%s:m%s', r, m), r, pg_temp.id(120+a), pg_temp.id(120+b), court, pg_temp.at_time(minutes)
  from (values (1,1,1,1,4,1,50), (2,1,2,2,3,1,100), (3,2,1,1,3,1,250),
    (4,2,2,4,2,2,250), (5,3,1,1,2,1,300), (6,3,2,3,4,2,300)) v(n,r,m,a,b,court,minutes);
$$;

create function pg_temp.batch_payload(adjusted boolean) returns jsonb language sql stable as $$
  select jsonb_build_object('version', 1, 'division_ids', jsonb_build_array(pg_temp.id(23)), 'renumber', '[]'::jsonb,
    'stages', jsonb_build_array(jsonb_build_object('stage_id', pg_temp.id(34), 'draw_snapshot', pg_temp.batch_draw(adjusted),
      'replace_entries', true, 'entries', (select jsonb_agg(jsonb_build_object('team_id', pg_temp.id(120+n),
        'group_no', 1, 'seed_in_stage', n) order by n) from generate_series(1,4) t(n)),
      'matches', (select jsonb_agg(to_jsonb(p) - 'n' || jsonb_build_object('group_no', 1, 'exact_time', true, 'conditional', false,
        'match_no', 20+n) order by n) from pg_temp.batch_placements() p))));
$$;

insert into public.stage_draws(tournament_id, division_id, stage_id, version, snapshot, created_by, is_current)
values (pg_temp.id(10), pg_temp.id(23), pg_temp.id(34), 1, pg_temp.batch_draw(false), pg_temp.id(1), true);
insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select pg_temp.id(10), pg_temp.id(23), pg_temp.id(34), pg_temp.id(120+n), 1, n from generate_series(1,4) t(n);
insert into public.matches(id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, court_no, scheduled_at, exact_time, conditional, match_no)
select pg_temp.id(130+n), pg_temp.id(10), pg_temp.id(23), pg_temp.id(34), match_key, round_no, 1,
  team_a_id, team_b_id, case when n = 1 then 2 else court_no end, scheduled_at, true, false, 20+n
from pg_temp.batch_placements();
select pg_temp.set_match(65, 'done'), pg_temp.call_fixture(131);

create function pg_temp.persist_batch() returns jsonb language sql as $$
  select pg_temp.rpc(format('select public.persist_division_schedules_v2(%L,%s,%L)',
    pg_temp.id(10), pg_temp.revision(), pg_temp.batch_payload(false)));
$$;

create function pg_temp.redraw_batch() returns jsonb language sql as $$
  select pg_temp.rpc(format('select public.adjust_stage_and_schedule_v1(%L,%L,%s,1,%L,%L,%L,%L)',
    pg_temp.id(10), pg_temp.id(34), pg_temp.revision(), 'Court release TAP', pg_temp.batch_draw(true), '{}', pg_temp.batch_payload(true)));
$$;

-- Each entry sees the same fixture even if its first refusal moves downstream.
create function pg_temp.record_entry(entry text, statement text) returns void language plpgsql as $$
declare reply jsonb;
begin
  execute statement into reply;
  raise notice 'COURT_MOVE %', jsonb_build_object('case', entry, 'reply', reply);
  raise sqlstate 'Z6150';
exception when sqlstate 'Z6150' then
  return;
end;
$$;

update public.matches set scheduled_at = pg_temp.at_time(50) where id = pg_temp.id(132);
select pg_temp.record_entry('C15 swap', format('select pg_temp.rpc(%L)', format('select public.swap_matches_v1(%L,%s,%L,%L)',
  pg_temp.id(10), pg_temp.revision(), pg_temp.id(131), pg_temp.id(132))));
select pg_temp.record_entry('C15 persist', 'select pg_temp.persist_batch()');
select pg_temp.record_entry('C15 redraw', 'select pg_temp.redraw_batch()');

create function pg_temp.check_published_regenerate() returns setof text language plpgsql as $$
declare reply jsonb; fresh_payload jsonb;
begin
  delete from public.match_calls where tournament_id = pg_temp.id(10);
  update public.matches set court_no = 1, scheduled_at = pg_temp.at_time(50) where id = pg_temp.id(66);
  perform pg_temp.set_match(66, 'done');
  update public.tournaments set published_at = now(), is_public = true where id = pg_temp.id(10);
  return next is(pg_temp.persist_batch()->>'code', 'tournament_published', '4.4(c3) valid batch refused after publication');
  reply := pg_temp.rpc(format('select public.cancel_tournament(%L,%s,%L)', pg_temp.id(10), pg_temp.revision(), 'Court move'));
  return next is(reply->>'ok', 'true', '4.4 cancel succeeds with overlapping historical matches');
  return next is((select count(*) from public.matches where tournament_id = pg_temp.id(10)), 0::bigint,
    '4.4 cancellation removed the two historical rows and all other active rows');
  select jsonb_set(pg_temp.batch_payload(false), '{stages,0,matches}',
    jsonb_agg(jsonb_set(value, '{match_no}', to_jsonb(n)) order by n))
  into fresh_payload from jsonb_array_elements(pg_temp.batch_payload(false) #> '{stages,0,matches}') with ordinality m(value,n);
  reply := pg_temp.rpc(format('select public.persist_division_schedules_v2(%L,%s,%L)',
    pg_temp.id(10), pg_temp.revision(), fresh_payload));
  raise notice 'COURT_MOVE %', jsonb_build_object('case', '4.4 regenerate after cancel', 'reply', reply);
  return next is(reply->>'ok', 'true', '4.4 new schedule writes after cancellation');
  return next is((select count(*) from public.matches where tournament_id = pg_temp.id(10) and stage_id = pg_temp.id(34)),
    6::bigint, '4.4 newly generated batch has the expected six matches');
  raise sqlstate 'Z6150';
exception when sqlstate 'Z6150' then
  return;
end;
$$;
select * from pg_temp.check_published_regenerate();
delete from public.matches where stage_id = pg_temp.id(34);

select pg_temp.reset_fixture();
select pg_temp.set_match(66, 'playing');
select is(pg_temp.overlap(66, 1, 50), 'court_overlap_active', 'C16 active moving toward uncalled pending');
select pg_temp.call_fixture(65);
select is(pg_temp.overlap(66, 1, 50), 'court_overlap_active', 'C16 active moving toward a called match');
select pg_temp.set_match(65, 'playing');
select is(pg_temp.overlap(66, 1, 50), 'court_overlap_active', 'C16 active moving toward a playing match');
select pg_temp.set_match(66, 'done');
select is(pg_temp.overlap(66, 1, 50), 'court_overlap_active', 'C16 finished moving toward an active match');

select pg_temp.reset_fixture();
select is(pg_temp.adjust(actor => 2)->>'code', 'not_found', 'C17 adjust denies a non-owner');
select is(pg_temp.adjust(revision_delta => -1)->>'code', 'stale_revision', 'C17 adjust rejects stale revision');
create temp table draft_call as select pg_temp.calls(65, 1) as reply;
select is(reply->>'code', 'conflicts', '4.4 draft call returns conflicts') from draft_call;
select ok(reply->'conflicts'->0->'reasons' ? 'not_published', '4.4 draft call rejects unpublished tournament') from draft_call;
select is(pg_temp.start_match(65)->>'code', 'not_published', '4.4 draft direct start rejects unpublished tournament');
update public.tournaments set published_at = now(), is_public = true where id = pg_temp.id(10);
select pg_temp.set_match(65, 'done'), pg_temp.call_fixture(66);
select is(pg_temp.calls(66, 1, true)->>'code', 'applied', 'C17 called-move RPC can use a finished court');
select pg_temp.reset_fixture();
select pg_temp.call_fixture(66);
select is(pg_temp.calls(66, 1, true)->>'code', 'applied', 'C17 called-move RPC can use an uncalled pending court');
select pg_temp.reset_fixture();
select pg_temp.call_fixture(66), pg_temp.set_match(69, 'playing');
create temp table busy_call_move as select pg_temp.calls(66, 1, true) as reply;
select is(reply->>'code', 'conflicts', 'C17 called move rejects a physically busy court') from busy_call_move;
select ok(reply->'conflicts'->0->'reasons' ? 'court_busy', 'C17 called move gives the court_busy reason') from busy_call_move;

select pg_temp.reset_fixture();
update public.matches set court_no = null, scheduled_at = null where id = pg_temp.id(65);
select pg_temp.call_fixture(66);
select * from pg_temp.assert_adjust('C18(ii)', 'ok');
select is(count(*), 1::bigint, 'C18(ii) pending two-team adjust enqueues one match_changed')
from public.push_outbox where kind = 'match_changed' and match_id = pg_temp.id(66)
  and prev_court_no = 2 and prev_scheduled_at = pg_temp.at_time(50);

create function pg_temp.swiss_rows(base integer, round integer) returns table(
  tournament_id uuid, division_id uuid, stage_id uuid, match_key text, round_no integer,
  group_no integer, team_a_id uuid, team_b_id uuid, court_no integer, scheduled_at timestamptz,
  exact_time boolean, conditional boolean, match_no integer
) language sql stable as $$
  select pg_temp.id(base), pg_temp.id(base + 1), pg_temp.id(base + 2), format('swiss:r%s:m%s', round, n), round,
    null::integer, pg_temp.id(base + 30 + n), pg_temp.id(base + 42 + (n + round - 2) % 12 + 1),
    (n - 1) % 4 + 1, pg_temp.at_time((round - 1) * 150 + ((n - 1) / 4) * 50),
    true, false, (round - 1) * 12 + n
  from generate_series(1, 12) m(n);
$$;

create function pg_temp.swiss_round(base integer, round integer) returns jsonb language sql as $$
  select pg_temp.rpc(format('select public.persist_swiss_round_v1(%L,%L,%L,%s,%L)',
    pg_temp.id(base), pg_temp.id(base + 1), pg_temp.id(base + 2), pg_temp.revision(base),
    (select jsonb_agg(to_jsonb(row) order by row.match_no) from pg_temp.swiss_rows(base,round) row)));
$$;

create function pg_temp.followup(base integer, variant text) returns setof text language plpgsql as $$
declare reply jsonb; persisted jsonb;
begin
  insert into public.tournaments(id, owner_id, name, public_slug)
  values (pg_temp.id(base), pg_temp.id(1), 'Swiss and top 16 ' || variant, 'tap-court-move-' || variant);
  insert into public.divisions(id, tournament_id, name, division_order) values
    (pg_temp.id(base + 1), pg_temp.id(base), 'Open', 1),
    (pg_temp.id(base + 4), pg_temp.id(base), 'Sibling', 2);
  insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config) values
    (pg_temp.id(base + 2), pg_temp.id(base), pg_temp.id(base + 1), 1, 'Swiss', 'swiss',
      '{"format":"swiss","pointsToWin":13,"roundCount":3,"advanceCount":16,"time":{"mode":"timed","minutes":40,"bufferMinutes":10}}'),
    (pg_temp.id(base + 3), pg_temp.id(base), pg_temp.id(base + 1), 2, 'Top 16', 'single_elim',
      '{"format":"single_elim","placementScope":4,"pointsToWin":13,"time":{"mode":"timed","minutes":40,"bufferMinutes":10}}'),
    (pg_temp.id(base + 5), pg_temp.id(base), pg_temp.id(base + 4), 1, 'Sibling Swiss', 'swiss',
      '{"format":"swiss","roundCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":25,"bufferMinutes":0}}');
  insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute)
  values (pg_temp.id(base + 6), pg_temp.id(base), '2026-08-15', 1, 480, 1200);
  insert into public.courts(id,tournament_id,court_no)
  select pg_temp.id(base + 10 + court), pg_temp.id(base), court from generate_series(1,4) c(court);
  insert into public.division_courts(tournament_id,division_id,court_id,court_no)
  select pg_temp.id(base), pg_temp.id(base + 1), pg_temp.id(base + 10 + court), court from generate_series(1,4) c(court);
  insert into public.division_days(tournament_id,division_id,event_day_id)
  values (pg_temp.id(base), pg_temp.id(base + 1), pg_temp.id(base + 6)),
    (pg_temp.id(base), pg_temp.id(base + 4), pg_temp.id(base + 6));
  insert into public.teams(id,tournament_id,division_id,name,team_no)
  select pg_temp.id(base+30+n), pg_temp.id(base), pg_temp.id(base+1), 'Team ' || n, n from generate_series(1,24) t(n);
  insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage)
  select pg_temp.id(base), pg_temp.id(base+1), pg_temp.id(base+2), pg_temp.id(base+30+n), n from generate_series(1,24) t(n);
  insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,
    court_no,scheduled_at,exact_time,match_no,status,score_a,score_b,schedule_locked)
  select tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,
    case when variant = 'locked' and match_no = 2 then 1 else court_no end,
    scheduled_at,exact_time,match_no,'done',13,7,variant = 'locked' and match_no = 2
  from pg_temp.swiss_rows(base,1);
  if variant = 'shared' then
    insert into public.division_courts(tournament_id,division_id,court_id,court_no)
    values (pg_temp.id(base),pg_temp.id(base+4),pg_temp.id(base+11),1);
    insert into public.teams(id,tournament_id,division_id,name,team_no)
    values (pg_temp.id(base+60),pg_temp.id(base),pg_temp.id(base+4),'Sibling A',1),
      (pg_temp.id(base+61),pg_temp.id(base),pg_temp.id(base+4),'Sibling B',2);
    insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,
      court_no,scheduled_at,exact_time,match_no,status,score_a,score_b)
    values (pg_temp.id(base),pg_temp.id(base+4),pg_temp.id(base+5),'swiss:r1:m1',1,pg_temp.id(base+60),pg_temp.id(base+61),
      1,pg_temp.at_time(0),true,100,'done',13,7);
  end if;
  update public.tournaments set published_at = now(), is_public = true where id = pg_temp.id(base);
  return next is((select count(*) from public.matches where tournament_id = pg_temp.id(base)
    and court_no = 1 and scheduled_at = pg_temp.at_time(0) and status = 'done'), 2::bigint,
    '4.4 ' || variant || ' keeps the two overlapping historical rows');
  reply := pg_temp.swiss_round(base,2);
  select jsonb_agg(jsonb_build_array(match_key, court_no, scheduled_at) order by match_no)
  into persisted from public.matches where stage_id = pg_temp.id(base+2) and round_no = 2 and team_b_id is not null;
  raise notice 'COURT_MOVE %', jsonb_build_object('case', '4.4(a) ' || variant, 'reply', reply, 'placements', persisted);
  return next is(reply->>'ok', 'true', '4.4(a) ' || variant || ' Swiss next-round RPC succeeds');
  return next is(persisted, (select jsonb_agg(jsonb_build_array(match_key, court_no, scheduled_at) order by match_no)
    from pg_temp.swiss_rows(base,2)), '4.4(a) ' || variant || ' all twelve next-round placements are actually written');
  update public.matches set status = 'done', score_a = 13, score_b = 7 where stage_id = pg_temp.id(base+2) and round_no = 2;
  reply := pg_temp.swiss_round(base,3);
  return next is(reply->>'ok', 'true', '4.4(b) ' || variant || ' final Swiss fixture round is drawn');
  update public.matches set status = 'done', score_a = 13, score_b = 7 where stage_id = pg_temp.id(base+2) and round_no = 3;
  reply := pg_temp.rpc(format('select public.apply_advancement_v1(%L,%L,%s,%L,''[]'',null)',
    pg_temp.id(base), pg_temp.id(base+3), pg_temp.revision(base),
    (select jsonb_agg(jsonb_build_object('team_id', pg_temp.id(base+30+n), 'seed_in_stage', n, 'group_no', null) order by n)
      from generate_series(1,16) t(n))));
  select jsonb_agg(team_id order by seed_in_stage) into persisted from public.stage_entries where stage_id = pg_temp.id(base+3);
  raise notice 'COURT_MOVE %', jsonb_build_object('case', '4.4(b) ' || variant, 'reply', reply, 'entrants', persisted);
  return next is(reply->>'ok', 'true', '4.4(b) ' || variant || ' advancement RPC succeeds');
  return next is(persisted, (select jsonb_agg(pg_temp.id(base+30+n) order by n) from generate_series(1,16) t(n)),
    '4.4(b) ' || variant || ' all sixteen seed entries are actually written');
end;
$$;

select * from pg_temp.followup(500, 'shared');
select * from pg_temp.followup(600, 'locked');

select * from finish();
rollback;
