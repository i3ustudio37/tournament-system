-- W6-i: exercise W8 reservations, W5 pairing and W6 withdrawal through public RPCs.
begin;
select plan(118);

create function pg_temp.w6i_id(fixture text, part text) returns uuid language sql immutable as $$
  select md5('w6i:' || fixture || ':' || part)::uuid;
$$;

create function pg_temp.w6i_time(slot integer) returns timestamptz language sql immutable as $$
  select '2026-12-15T08:00:00+08:00'::timestamptz + (slot - 1) * interval '40 minutes';
$$;

create function pg_temp.w6i_revision(fixture text) returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.w6i_id(fixture, 'event');
$$;

create function pg_temp.w6i_actor(actor text) returns void language plpgsql as $$
begin
  perform set_config('private.schedule_revision_markers', '', true);
  perform set_config('request.jwt.claim.sub', coalesce(pg_temp.w6i_id('actor', actor)::text, ''), true);
  perform set_config('request.jwt.claims', '{}', true);
end;
$$;

insert into auth.users (id, email)
values (pg_temp.w6i_id('actor', 'owner'), 'w6i-owner@example.test');

create function pg_temp.w6i_fixture(fixture text, entrants integer)
returns void language plpgsql as $$
declare
  event uuid := pg_temp.w6i_id(fixture, 'event');
  division uuid := pg_temp.w6i_id(fixture, 'division');
  stage uuid := pg_temp.w6i_id(fixture, 'stage');
  owner_id uuid := pg_temp.w6i_id('actor', 'owner');
begin
  perform pg_temp.w6i_actor(null);
  insert into public.tournaments(id, owner_id, name, public_slug)
  values (event, owner_id, fixture, 'w6i-test-' || fixture);
  insert into public.divisions(id, tournament_id, name, division_order)
  values (division, event, 'Open', 1);
  insert into public.teams(id, tournament_id, division_id, name, team_no)
  select pg_temp.w6i_id(fixture, 'team-' || n), event, division, 'Team ' || n, n
  from generate_series(1, 8) as teams(n);
  insert into public.event_days(id, tournament_id, day_date, day_order, start_minute, end_minute)
  values (pg_temp.w6i_id(fixture, 'day'), event, '2026-12-15', 1, 480, 1200);
  insert into public.courts(id, tournament_id, court_no)
  select pg_temp.w6i_id(fixture, 'court-' || n), event, n from generate_series(1, 4) as courts(n);
  insert into public.division_courts(tournament_id, division_id, court_id, court_no)
  select event, division, court.id, court.court_no from public.courts as court where court.tournament_id = event;
  insert into public.division_days(tournament_id, division_id, event_day_id)
  values (event, division, pg_temp.w6i_id(fixture, 'day'));
  insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
  values (stage, event, division, 2, 'Swiss', 'swiss',
    '{"format":"swiss","pointsToWin":13,"roundCount":3,"pairingRule":"avoid-v1",
      "tiebreakRule":"swiss-v2:ow.oow.pd;self=virtual;opp=full","time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');

  insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
  values (pg_temp.w6i_id(fixture, 'source'), event, division, 1, 'Groups', 'round_robin',
    '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate",
      "pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'
      || jsonb_build_object('advanceCount', entrants, 'groupAdvanceCounts', jsonb_build_array(2, entrants - 2)));
end;
$$;

create function pg_temp.w6i_schedule(fixture text, entrants integer) returns jsonb language sql stable as $$
  with members as (
    select group_no, seed, pg_temp.w6i_id(fixture, 'team-' || (4 * (group_no - 1) + seed)) as team_id
    from generate_series(1, 2) as groups(group_no) cross join generate_series(1, 4) as seeds(seed)
  ), groups as (
    select group_no, jsonb_agg(team_id order by seed) as slots from members group by group_no
  ), source_matches as (
    select jsonb_agg(jsonb_build_object(
      'match_key', 'rr:g' || a.group_no || ':r' || r || ':m' || m, 'round_no', r,
      'group_no', a.group_no, 'team_a_id', a.team_id, 'team_b_id', b.team_id,
      'court_no', 2 * (a.group_no - 1) + m, 'scheduled_at', pg_temp.w6i_time(r),
      'exact_time', true, 'conditional', false, 'match_no', 4 * (r - 1) + 2 * (a.group_no - 1) + m
    ) order by r, a.group_no, m) as rows
    from (values (1,1,1,4),(1,2,2,3),(2,1,1,3),(2,2,4,2),(3,1,1,2),(3,2,3,4)) as pairs(r,m,left_seed,right_seed)
    join members as a on a.seed = left_seed
    join members as b on b.seed = right_seed and b.group_no = a.group_no
  ), swiss_slots as (
    select jsonb_agg(jsonb_build_object(
      'match_key', 'swiss:r' || r || ':m' || m, 'round_no', r, 'group_no', null,
      'team_a_id', null, 'team_b_id', null, 'court_no', case when m <= entrants / 2 then m end,
      'scheduled_at', case when m <= entrants / 2 then pg_temp.w6i_time(r + 3) end,
      'exact_time', true, 'conditional', false,
      'match_no', case when m <= entrants / 2 then 12 + 2 * (r - 1) + m end
    ) order by r, m) as rows
    from generate_series(1, 3) as rounds(r) cross join lateral generate_series(1, (entrants + case when r = 1 then 1 else 0 end) / 2) as slots(m)
  )
  select jsonb_build_object('version', 1, 'division_ids', jsonb_build_array(pg_temp.w6i_id(fixture, 'division')),
    'stages', jsonb_build_array(
      jsonb_build_object('stage_id', pg_temp.w6i_id(fixture, 'source'), 'replace_entries', true,
        'entries', (select jsonb_agg(jsonb_build_object('team_id', team_id,
          'group_no', group_no, 'seed_in_stage', seed) order by group_no, seed) from members),
        'matches', source_matches.rows,
        'draw_snapshot', jsonb_build_object('version', 1, 'kind', 'groups', 'groupCount', 2,
          'method', 'random', 'sameUnit', 'separate',
          'inputTeamIds', (select jsonb_agg(team_id order by team_id) from members),
          'groups', (select jsonb_agg(slots order by group_no) from groups))),
      jsonb_build_object('stage_id', pg_temp.w6i_id(fixture, 'stage'), 'replace_entries', false,
        'entries', '[]'::jsonb, 'matches', swiss_slots.rows)
    ), 'renumber', '[]'::jsonb)
  from source_matches, swiss_slots;
$$;

create function pg_temp.w6i_rows(fixture text, active integer[])
returns jsonb language sql stable as $$
  select jsonb_agg(jsonb_build_object(
    'tournament_id', pg_temp.w6i_id(fixture, 'event'), 'division_id', pg_temp.w6i_id(fixture, 'division'),
    'stage_id', pg_temp.w6i_id(fixture, 'stage'), 'round_no', 2,
    'match_key', 'swiss:r2:m' || slot, 'group_no', null,
    'team_a_id', pg_temp.w6i_id(fixture, 'team-' || active[case when is_game then slot else cardinality(active) end]),
    'team_b_id', case when is_game then pg_temp.w6i_id(fixture, 'team-' || active[slot + games]) end,
    'match_no', case when is_game then reserved.match_no end,
    'court_no', case when is_game then reserved.court_no end,
    'scheduled_at', case when is_game then reserved.scheduled_at end,
    'exact_time', is_game and coalesce(reserved.exact_time, true), 'conditional', false
  ) order by slot)
  from (select cardinality(active) / 2 as games) as count
  cross join lateral generate_series(1, (cardinality(active) + 1) / 2) as slots(slot)
  cross join lateral (select slot <= games as is_game) as shape
  left join public.matches as reserved on reserved.stage_id = pg_temp.w6i_id(fixture, 'stage')
    and reserved.match_key = 'swiss:r2:m' || slot;
$$;

create function pg_temp.w6i_match_rows(fixture text, round integer) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(to_jsonb(match) order by match.match_key), '[]'::jsonb)
  from public.matches as match
  where match.stage_id = pg_temp.w6i_id(fixture, 'stage') and match.round_no = round;
$$;

create function pg_temp.w6i_advancement(fixture text, entrants integer) returns jsonb language sql stable as $$
  with qualifiers as (
    select array[1, 5, 2, 6] || case when entrants = 5 then array[7] else '{}'::integer[] end as teams
  )
  select jsonb_build_object(
    'entries', (select jsonb_agg(jsonb_build_object('team_id', pg_temp.w6i_id(fixture, 'team-' || team),
      'group_no', null, 'seed_in_stage', seed) order by seed)
      from unnest(teams) with ordinality as ranked(team, seed)),
    'fills', (select jsonb_agg(jsonb_build_object('match_id', match.id,
      'team_a_id', pg_temp.w6i_id(fixture, 'team-' || a),
      'team_b_id', pg_temp.w6i_id(fixture, 'team-' || b)) order by slot)
      from (values (1, 1, 6), (2, 5, 2), (3, 7, null)) as pairing(slot, a, b)
      join public.matches as match on match.stage_id = pg_temp.w6i_id(fixture, 'stage')
        and match.match_key = 'swiss:r1:m' || slot))
  from qualifiers;
$$;

-- Each call models its own authenticated request inside the pgTAP transaction.
create function pg_temp.w6i_request(fixture text, step text, payload jsonb default null)
returns setof text language plpgsql volatile as $$
declare
  event uuid := pg_temp.w6i_id(fixture, 'event');
  division uuid := pg_temp.w6i_id(fixture, 'division');
  stage uuid := pg_temp.w6i_id(fixture, 'stage');
  before_revision bigint := pg_temp.w6i_revision(fixture);
  response jsonb;
  label text := fixture || ' ' || step;
begin
  perform pg_temp.w6i_actor('owner');
  set local role authenticated;
  case step
    when 'generate', 'regenerate' then
      response := public.persist_division_schedules_v2(event, before_revision, payload);
    when 'publish', 'republish' then
      response := public.publish_tournament(event, before_revision);
    when 'advance' then
      response := public.apply_advancement_v1(event, stage, before_revision,
        payload -> 'entries', payload -> 'fills', null);
    when 'withdraw team' then
      response := public.withdraw_team_v1(event, pg_temp.w6i_id(fixture, 'team-6'), before_revision, 0);
    when 'draw round 2', 'redraw round 2' then
      response := public.persist_swiss_round_v1(event, division, stage, before_revision, payload);
    when 'call round 2' then
      response := public.call_matches_v1(event, before_revision, payload);
    when 'withdraw round 2' then
      response := public.withdraw_swiss_round_v1(event, division, stage, 2, before_revision);
    when 'cancel' then
      response := public.cancel_tournament(event, before_revision, fixture);
  end case;
  reset role;
  perform pg_temp.w6i_actor(null);
  return next is(case when response -> 'ok' = 'true'::jsonb then 'true'::jsonb else response end,
    'true'::jsonb, label || ' succeeds');
  return next is(response -> 'revision', to_jsonb(before_revision + 1), label || ' returns revision +1');
  return next is(pg_temp.w6i_revision(fixture), before_revision + 1, label || ' persists revision +1');
end;
$$;

create temporary table w6i_cases as
select fixture, entrants, pg_temp.w6i_schedule(fixture, entrants) as schedule
from (values ('four', 4), ('five', 5)) as cases(fixture, entrants);
select pg_temp.w6i_fixture(fixture, entrants) from w6i_cases;
select tap.* from w6i_cases cross join lateral pg_temp.w6i_request(fixture, 'generate', schedule) as tap;

create temporary table w6i_reservations as
select fixture, pg_temp.w6i_match_rows(fixture, 2) as round_two, pg_temp.w6i_match_rows(fixture, 3) as round_three
from w6i_cases;
select is(jsonb_array_length(pg_temp.w6i_match_rows(fixture, 1)), (entrants + 1) / 2,
  fixture || ' W8 generates the opening seats') from w6i_cases;
select unnest(array[
  is(jsonb_array_length(round_two), 2, fixture || ' W8 reserves two round-2 games'),
  is(jsonb_array_length(round_three), 2, fixture || ' W8 reserves two round-3 games')
]) from w6i_reservations;
select tap.* from w6i_cases cross join lateral pg_temp.w6i_request(fixture, 'publish') as tap;

-- Seed completed source results before applying the advancement. The lower
-- group seed wins every game, so the fixtures advance the top 2 or top 2/3.
update public.matches as match
set score_a = case when a.team_no < b.team_no then 13 else 7 end,
    score_b = case when a.team_no < b.team_no then 7 else 13 end, status = 'done'
from public.teams as a, public.teams as b, w6i_cases as setup
where match.stage_id = pg_temp.w6i_id(setup.fixture, 'source')
  and a.id = match.team_a_id and b.id = match.team_b_id;
select is((select count(*) from public.matches where stage_id = pg_temp.w6i_id(fixture, 'source')
    and status = 'done'), 12::bigint, fixture || ' source round robin is complete') from w6i_cases;
select tap.* from w6i_cases
cross join lateral pg_temp.w6i_request(fixture, 'advance', pg_temp.w6i_advancement(fixture, entrants)) as tap;
select is((select count(*) from public.stage_entries where stage_id = pg_temp.w6i_id(fixture, 'stage')),
  entrants::bigint, fixture || ' advances the configured number of teams') from w6i_cases;
select is(pg_temp.w6i_match_rows(fixture, 2), round_two, fixture || ' advancement preserves the W8 round-2 reservations')
from w6i_reservations;

-- Score both playable opening games in each fixture. The odd opening bye
-- stays pending with no score, as it would after real advancement.
select pg_temp.w6i_actor(null);
create temporary table w6i_opening_revision as
select fixture, pg_temp.w6i_revision(fixture) as revision from w6i_cases;
update public.matches as match set score_a = 13, score_b = 7, status = 'done'
from w6i_cases as setup
where match.stage_id = pg_temp.w6i_id(setup.fixture, 'stage') and match.round_no = 1
  and match.team_a_id is not null and match.team_b_id is not null;
select unnest(array[
  is(pg_temp.w6i_revision(fixture), revision + 1, fixture || ' opening result setup persists revision +1'),
  is((select count(*) from public.matches where stage_id = pg_temp.w6i_id(fixture, 'stage')
    and round_no = 1 and status = 'done'), 2::bigint, fixture || ' completes both opening games')
]) from w6i_opening_revision;
create temporary table w6i_opening as
select fixture, pg_temp.w6i_match_rows(fixture, 1) as round_one from w6i_cases;

select * from pg_temp.w6i_request('four', 'withdraw team');
create temporary table w6i_round_payloads as
select fixture, pg_temp.w6i_rows(fixture,
  case when entrants = 4 then array[1, 2, 5] else array[1, 2, 5, 7, 6] end) as payload
from w6i_cases;
select tap.* from w6i_round_payloads cross join lateral pg_temp.w6i_request(fixture, 'draw round 2', payload) as tap;

-- Compare every stored column with W8 and the completed opening baseline.
create function pg_temp.w6i_untouched_rounds(step text) returns setof text language sql volatile as $$
  select is(pg_temp.w6i_match_rows(r.fixture, 1), o.round_one, r.fixture || ' ' || step || ' preserves every round-1 column')
  from w6i_reservations as r join w6i_opening as o using (fixture)
  union all
  select is(pg_temp.w6i_match_rows(fixture, 3), round_three, fixture || ' ' || step || ' preserves every round-3 column')
  from w6i_reservations;
$$;
select * from pg_temp.w6i_untouched_rounds('draw');

create temporary table w6i_first_draw as
select (round_two -> 0 ->> 'id')::uuid as game_id, (round_two -> 1 ->> 'id')::uuid as tail_id,
  (pg_temp.w6i_match_rows('four', 2) -> 1 ->> 'id')::uuid as bye_id
from w6i_reservations where fixture = 'four';

select is((select count(*) from public.matches where stage_id = pg_temp.w6i_id('four', 'stage') and round_no = 2),
  2::bigint, 'W5 creates one game and one bye in round 2');
select unnest(array[
  is((select to_jsonb(match) - 'team_a_id' - 'team_b_id' from public.matches as match where id = game_id),
    (round_two -> 0) - 'team_a_id' - 'team_b_id', 'W5 retains the real reservation ID and placement'),
  ok(not exists(select 1 from public.matches where id = tail_id), 'W5 deletes the tail reservation ID'),
  ok((select match_key = 'swiss:r2:m2' and team_a_id = pg_temp.w6i_id('four', 'team-5')
    and team_b_id is null and match_no is null and court_no is null and scheduled_at is null
    from public.matches where id = bye_id), 'W5 creates the unplaced bye under the former tail key')
]) from w6i_first_draw cross join w6i_reservations where fixture = 'four';

create function pg_temp.w6i_snapshot(fixture text) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(to_jsonb(snapshot) order by round_no), '[]'::jsonb)
  from public.swiss_round_snapshots as snapshot where stage_id = pg_temp.w6i_id(fixture, 'stage');
$$;
select unnest(array[
  is(jsonb_array_length(pg_temp.w6i_snapshot('four')), 1, 'first draw creates one snapshot'),
  is(pg_temp.w6i_snapshot('four') #>> '{0,path}', 'reserved', 'first draw takes the reserved path'),
  is(pg_temp.w6i_snapshot('four') #> '{0,original_reservations}', round_two, 'first draw saves every W8 reservation column')
]) from w6i_reservations where fixture = 'four';


-- Derive the expected round-2 push keys from the W8 game and submitted teams.
-- Comparing the whole batch also covers the bye and catches duplicate keys.
create temporary table w6i_expected_push as
select game_id as match_id, pg_temp.w6i_id('four', 'team-' || team) as team_id
from w6i_first_draw cross join unnest(array[1, 2]) as participants(team);
create temporary table w6i_first_push as
select outbox.id, outbox.match_id, outbox.team_id
from public.push_outbox as outbox join public.matches as match on match.id = outbox.match_id
where match.stage_id = pg_temp.w6i_id('four', 'stage') and match.round_no = 2
  and outbox.kind = 'match_advanced' and outbox.sent_at is null;
select results_eq('select match_id, team_id from w6i_first_push order by match_id, team_id',
  'select match_id, team_id from w6i_expected_push order by match_id, team_id',
  'first draw enqueues one match_advanced per game and team, with none for the bye');

select tap.* from w6i_first_draw cross join lateral pg_temp.w6i_request('four', 'call round 2',
  jsonb_build_array(jsonb_build_object('match_id', game_id, 'court_no', 4))) as tap;
select unnest(array[
  is((select court_no from public.match_calls where match_id = game_id), 4,
    'round 2 has a call before withdrawal'),
  is((select court_no from public.matches where id = game_id), 4,
    'the call moves the game away from its original reserved court')
]) from w6i_first_draw;

update public.push_outbox set claimed_at = now(), claim_token = gen_random_uuid()
where id = (select id from w6i_first_push order by team_id limit 1);
insert into public.push_outbox(kind, tournament_id, match_id, sent_at, last_error)
select 'match_result', pg_temp.w6i_id('four', 'event'), game_id, now(), 'previous_result' from w6i_first_draw;
insert into public.push_outbox(kind, tournament_id, match_id)
select 'match_started', tournament_id, id from public.matches
where stage_id = pg_temp.w6i_id('four', 'stage') and match_key = 'swiss:r1:m1';

create temporary table w6i_pending_push as
select outbox.id, outbox.claim_token from public.push_outbox as outbox
join public.matches as match on match.id = outbox.match_id
where match.stage_id = pg_temp.w6i_id('four', 'stage') and match.round_no = 2 and outbox.sent_at is null;
select unnest(array[
  is((select count(*) from w6i_pending_push where claim_token is not null), 1::bigint,
    'outbox fixture contains a claimed pending round-2 row'),
  ok(exists(select 1 from w6i_pending_push where claim_token is null),
    'outbox fixture contains unclaimed pending round-2 rows')
]);
create temporary table w6i_untouched_push as
select id, to_jsonb(outbox) as row from public.push_outbox as outbox
where tournament_id = pg_temp.w6i_id('four', 'event') and id not in (select id from w6i_pending_push);

select * from pg_temp.w6i_request('four', 'withdraw round 2');
select * from pg_temp.w6i_untouched_rounds('withdraw');
select is(pg_temp.w6i_match_rows('four', 2), round_two, 'W6 restores every column of both W8 round-2 rows')
from w6i_reservations where fixture = 'four';
select unnest(array[
  ok(not exists(select 1 from public.matches where id = bye_id), 'W6 removes the inserted bye ID'),
  ok(not exists(select 1 from public.match_calls where match_id = game_id), 'W6 removes the round-2 call')
]) from w6i_first_draw;
select is(pg_temp.w6i_snapshot('four'), '[]'::jsonb, 'W6 consumes the round snapshot');
select results_eq($query$
  select detail from public.operation_log
  where tournament_id = pg_temp.w6i_id('four', 'event') and stage_id = pg_temp.w6i_id('four', 'stage')
    and action = 'swiss_withdraw'
$query$, $query$
  values ('{"division_name":"Open","stage_name":"Swiss","round_no":2,"match_count":1}'::jsonb)
$query$, 'W6 writes exactly one swiss_withdraw audit row with the expected detail');

select is((select count(*) from w6i_pending_push as before join public.push_outbox as after using (id)
    where after.sent_at is not null and after.last_error = 'cancelled' and after.claim_token is null),
  (select count(*) from w6i_pending_push), 'W6 cancels all claimed and unclaimed pending round-2 rows');
select is((select count(*) from w6i_untouched_push as before join public.push_outbox as after using (id)
    where before.row = to_jsonb(after)), (select count(*) from w6i_untouched_push),
  'W6 preserves every column of the sent and other-round rows');
select is((select count(*) from public.push_outbox where tournament_id = pg_temp.w6i_id('four', 'event')),
  (select count(*) from w6i_pending_push) + (select count(*) from w6i_untouched_push),
  'W6 enqueues nothing when restoring the reservations');
create temporary table w6i_cancelled_push as
select outbox.id, to_jsonb(outbox) as row from public.push_outbox as outbox join w6i_pending_push using (id);

select tap.* from w6i_round_payloads
cross join lateral pg_temp.w6i_request(fixture, 'redraw round 2', payload) as tap where fixture = 'four';
select * from pg_temp.w6i_untouched_rounds('redraw');
select unnest(array[
  is(jsonb_array_length(pg_temp.w6i_snapshot('four')), 1, 'redraw creates exactly one new snapshot'),
  is(pg_temp.w6i_snapshot('four') #>> '{0,round_no}', '2', 'the new snapshot is for round 2'),
  is(pg_temp.w6i_snapshot('four') #> '{0,original_reservations}', round_two,
    'redraw saves the same complete W8 reservations in the new snapshot')
]) from w6i_reservations where fixture = 'four';
select results_eq($query$
  select outbox.match_id, outbox.team_id
  from public.push_outbox as outbox join public.matches as match on match.id = outbox.match_id
  where match.stage_id = pg_temp.w6i_id('four', 'stage') and match.round_no = 2
    and outbox.kind = 'match_advanced' and outbox.sent_at is null and outbox.claim_token is null
    and outbox.id not in (select id from w6i_first_push)
  order by outbox.match_id, outbox.team_id
$query$, 'select match_id, team_id from w6i_expected_push order by match_id, team_id',
  'redraw enqueues exactly one fresh pending row per game and team');
select is((select count(*) from w6i_cancelled_push as before join public.push_outbox as after using (id)
    where before.row = to_jsonb(after)), (select count(*) from w6i_cancelled_push),
  'redraw preserves every previously cancelled outbox row');

-- Both fixtures reach cancellation with a real W5 snapshot. The same
-- stages can return to pending advancement while these snapshots survive.
create temporary table w6i_before_cancel as
select fixture, pg_temp.w6i_snapshot(fixture) as snapshots from w6i_cases;
select is(jsonb_array_length(snapshots), 1, fixture || ' has a W5 snapshot before cancellation') from w6i_before_cancel;
select tap.* from w6i_cases cross join lateral pg_temp.w6i_request(fixture, 'cancel') as tap;
select is(pg_temp.w6i_snapshot(fixture), snapshots, fixture || ' cancellation leaves the W5 snapshot intact')
from w6i_before_cancel;
select unnest(array[
  is((select count(*) from public.matches where tournament_id = pg_temp.w6i_id(fixture, 'event')),
    0::bigint, fixture || ' cancellation removes the matches'),
  is((select count(*) from public.stage_entries where tournament_id = pg_temp.w6i_id(fixture, 'event')),
    0::bigint, fixture || ' cancellation removes the entries'),
  is(validation.state, 'valid', fixture || ' W8 accepts pending advancement with the surviving snapshot'),
  is(validation.entrant_count, entrants, fixture || ' W8 reads the configured advancement count')
]) from w6i_cases cross join lateral private.validate_pending_swiss_schedule_v1(
  pg_temp.w6i_id(fixture, 'event'), pg_temp.w6i_id(fixture, 'division'), pg_temp.w6i_id(fixture, 'stage'),
  schedule #> '{stages,1}') as validation;
select tap.* from w6i_cases cross join lateral pg_temp.w6i_request(fixture, 'regenerate', schedule) as tap;
select ok((select team_a_id is null and team_b_id is null and court_no is null and scheduled_at is null and match_no is null
  from public.matches where stage_id = pg_temp.w6i_id('five', 'stage') and match_key = 'swiss:r1:m3'),
  'five-team regeneration leaves an unplaced opening bye');
select * from pg_temp.w6i_request('five', 'republish');
select ok((select is_public and published_at is not null from public.tournaments where id = pg_temp.w6i_id('five', 'event')),
  'five-team regenerated Swiss schedule is published with the unplaced bye');

select * from finish();
rollback;
