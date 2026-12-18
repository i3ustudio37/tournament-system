begin;
select no_plan();

create function pg_temp.w6_id(fixture text, part text) returns uuid language sql immutable as $$
  select md5('w6:' || fixture || ':' || part)::uuid;
$$;

create function pg_temp.w6_time(slot integer) returns timestamptz language sql immutable as $$
  select '2026-12-15T08:00:00+08:00'::timestamptz + (slot - 1) * interval '40 minutes';
$$;

create function pg_temp.w6_revision(fixture text) returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.w6_id(fixture, 'event');
$$;

create function pg_temp.w6_actor(actor text) returns void language plpgsql as $$
begin
  perform set_config('private.schedule_revision_markers', '', true);
  perform set_config('request.jwt.claim.sub', coalesce(pg_temp.w6_id('actor', actor)::text, ''), true);
  perform set_config('request.jwt.claims', '{}', true);
end;
$$;

insert into auth.users (id, email) values
  (pg_temp.w6_id('actor', 'owner'), 'w6-owner@example.test'),
  (pg_temp.w6_id('actor', 'other'), 'w6-other@example.test');

create function pg_temp.w6_fixture(fixture text, entrants integer, with_reservations boolean,
  owner_actor text default 'owner')
returns void language plpgsql as $$
declare
  event uuid := pg_temp.w6_id(fixture, 'event');
  division uuid := pg_temp.w6_id(fixture, 'division');
  stage uuid := pg_temp.w6_id(fixture, 'stage');
  owner_id uuid := pg_temp.w6_id('actor', owner_actor);
begin
  perform pg_temp.w6_actor(null);
  insert into public.tournaments(id, owner_id, name, public_slug)
  values (event, owner_id, fixture, 'w6-test-' || fixture);
  insert into public.divisions(id, tournament_id, name, division_order)
  values (division, event, 'Open', 1);
  insert into public.teams(id, tournament_id, division_id, name, team_no)
  select pg_temp.w6_id(fixture, 'team-' || n), event, division, 'Team ' || n, n
  from generate_series(1, entrants) as teams(n);
  insert into public.event_days(id, tournament_id, day_date, day_order, start_minute, end_minute)
  values (pg_temp.w6_id(fixture, 'day'), event, '2026-12-15', 1, 480, 1200);
  insert into public.courts(id, tournament_id, court_no)
  select pg_temp.w6_id(fixture, 'court-' || n), event, n from generate_series(1, 4) as courts(n);
  insert into public.division_courts(tournament_id, division_id, court_id, court_no)
  select event, division, court.id, court.court_no from public.courts as court where court.tournament_id = event;
  insert into public.division_days(tournament_id, division_id, event_day_id)
  values (event, division, pg_temp.w6_id(fixture, 'day'));
  insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
  values (stage, event, division, 1, 'Swiss', 'swiss',
    '{"format":"swiss","pointsToWin":13,"roundCount":3,"pairingRule":"avoid-v1",
      "tiebreakRule":"swiss-v2:ow.oow.pd;self=virtual;opp=full","time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');

  -- Reserved fixtures use recorded entrants. Legacy exercises the round-1 fallback.
  if with_reservations then
    insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, seed_in_stage)
    select event, division, stage, pg_temp.w6_id(fixture, 'team-' || n), n
    from generate_series(1, entrants) as teams(n);
  end if;

  insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
  values (pg_temp.w6_id(fixture, 'sibling'), event, division, 2, 'Sibling', 'round_robin', '{"format":"round_robin"}');
  insert into public.matches(id, tournament_id, division_id, stage_id, match_key, round_no,
    team_a_id, team_b_id, score_a, score_b, status, match_no, court_no, scheduled_at, exact_time,
    schedule_locked, generated_court_no, generated_scheduled_at)
  select pg_temp.w6_id(fixture, 'r' || r || 'm' || m), event, division, stage, 'swiss:r' || r || ':m' || m, r,
    case when r = 1 then pg_temp.w6_id(fixture, 'team-' || (2 * m - 1)) end,
    case when r = 1 and is_game then pg_temp.w6_id(fixture, 'team-' || (2 * m)) end,
    case when r = 1 and is_game then 13 end, case when r = 1 and is_game then m + 4 end,
    (case when r = 1 and is_game then 'done' else 'pending' end)::public.match_status,
    case when is_game then (r - 1) * (entrants / 2) + m end,
    case when is_game then m end, case when is_game then pg_temp.w6_time(r) end, is_game,
    r = 2 and m % 2 = 0, case when is_game then m end,
    case when is_game then pg_temp.w6_time(r) end
  from generate_series(1, case when with_reservations then 3 else 1 end) as rounds(r)
  cross join lateral generate_series(1, (entrants + case when r = 1 then 1 else 0 end) / 2) as slots(m)
  cross join lateral (select m <= entrants / 2 as is_game) as shape;

  update public.tournaments set published_at = now(), is_public = true where id = event;
end;
$$;

create function pg_temp.w6_rows(fixture text, active integer[], legacy boolean default false)
returns jsonb language sql stable as $$
  select jsonb_agg(jsonb_build_object(
    'tournament_id', pg_temp.w6_id(fixture, 'event'), 'division_id', pg_temp.w6_id(fixture, 'division'),
    'stage_id', pg_temp.w6_id(fixture, 'stage'), 'round_no', 2,
    'match_key', 'swiss:r2:m' || slot, 'group_no', null,
    'team_a_id', pg_temp.w6_id(fixture, 'team-' || active[case when is_game then slot else cardinality(active) end]),
    'team_b_id', case when is_game then pg_temp.w6_id(fixture, 'team-' || active[slot + games]) end,
    'match_no', case when is_game then case when legacy then 10 + slot else reserved.match_no end end,
    'court_no', case when is_game then case when legacy then slot else reserved.court_no end end,
    'scheduled_at', case when is_game then case when legacy then pg_temp.w6_time(2) else reserved.scheduled_at end end,
    'exact_time', is_game and coalesce(reserved.exact_time, true), 'conditional', false
  ) order by slot)
  from (select cardinality(active) / 2 as games) as count
  cross join lateral generate_series(1, (cardinality(active) + 1) / 2) as slots(slot)
  cross join lateral (select slot <= games as is_game) as shape
  left join public.matches as reserved on reserved.stage_id = pg_temp.w6_id(fixture, 'stage')
    and reserved.match_key = 'swiss:r2:m' || slot;
$$;

create function pg_temp.w6_request(fixture text, payload jsonb, revision bigint, actor text default 'owner',
  target text default null)
returns jsonb language plpgsql as $$
declare
  response jsonb;
begin
  perform pg_temp.w6_actor(actor);
  set local role authenticated;
  response := public.persist_swiss_round_v1(
    pg_temp.w6_id(fixture, 'event'), pg_temp.w6_id(fixture, 'division'),
    pg_temp.w6_id(coalesce(target, fixture), 'stage'), revision, payload);
  reset role;
  perform pg_temp.w6_actor(null);
  return response;
end;
$$;

create function pg_temp.w6_match_rows(fixture text, round integer) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(to_jsonb(match) order by match.match_key), '[]'::jsonb)
  from public.matches as match
  where match.stage_id = pg_temp.w6_id(fixture, 'stage') and match.round_no = round;
$$;

-- Include side effects and both tournaments so a rejected request cannot alter
-- the target or a second owner's rows without the assertion noticing.
create function pg_temp.w6_state() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'tournaments', (select jsonb_agg(to_jsonb(t) order by id) from public.tournaments t),
    'divisions', (select jsonb_agg(to_jsonb(d) order by id) from public.divisions d),
    'stages', (select jsonb_agg(to_jsonb(s) order by id) from public.stages s),
    'teams', (select jsonb_agg(to_jsonb(t) order by id) from public.teams t),
    'entries', (select jsonb_agg(to_jsonb(e) order by stage_id, team_id) from public.stage_entries e),
    'draws', (select jsonb_agg(to_jsonb(d) order by id) from public.stage_draws d),
    'matches', (select jsonb_agg(to_jsonb(m) order by id) from public.matches m),
    'withdrawals', (select jsonb_agg(to_jsonb(w) order by tournament_id, team_id) from public.team_withdrawals w),
    'snapshots', (select jsonb_agg(to_jsonb(s) order by stage_id, round_no) from public.swiss_round_snapshots s),
    'calls', (select jsonb_agg(to_jsonb(c) order by match_id) from public.match_calls c),
    'outbox', (select jsonb_agg(to_jsonb(o) order by id) from public.push_outbox o),
    'logs', (select jsonb_agg(to_jsonb(l) order by id) from public.operation_log l));
$$;

create function pg_temp.w6_withdraw(fixture text, round integer, revision bigint,
  actor text default 'owner', stage_fixture text default null, stage_part text default 'stage')
returns jsonb language plpgsql as $$
declare response jsonb;
begin
  perform pg_temp.w6_actor(actor);
  set local role authenticated;
  response := public.withdraw_swiss_round_v1(pg_temp.w6_id(fixture, 'event'),
    pg_temp.w6_id(fixture, 'division'), pg_temp.w6_id(coalesce(stage_fixture, fixture), stage_part), round, revision);
  reset role;
  perform pg_temp.w6_actor(null);
  return response;
end;
$$;

create function pg_temp.w6_rejection(label text, fixture text, code text, round integer,
  revision bigint, actor text default 'owner', stage_fixture text default null, stage_part text default 'stage',
  conflict_match_no integer default null)
returns setof text language plpgsql as $$
declare
  before_rows jsonb := pg_temp.w6_state();
  response jsonb;
begin
  response := pg_temp.w6_withdraw(fixture, round, revision, actor, stage_fixture, stage_part);
  return next is(response ->> 'code', code, label);
  return next is(response -> 'ok', 'false'::jsonb, label || ' is a refusal');
  if conflict_match_no is not null then
    return next is((response ->> 'match_no')::integer, conflict_match_no, label || ' names the original match');
  end if;
  return next is(pg_temp.w6_state(), before_rows, label || ' leaves all rows and revisions unchanged');
end;
$$;

create function pg_temp.w6_mutated_rejection(mutation text, label text, fixture text, code text,
  round integer, revision bigint, actor text default 'owner', stage_fixture text default null,
  stage_part text default 'stage', conflict_match_no integer default null)
returns setof text language plpgsql as $$
declare
  before_rows jsonb;
  after_rows jsonb;
  response jsonb;
begin
  begin
    execute mutation;
    before_rows := pg_temp.w6_state();
    response := pg_temp.w6_withdraw(fixture, round, coalesce(revision, pg_temp.w6_revision(fixture)),
      actor, stage_fixture, stage_part);
    after_rows := pg_temp.w6_state();
    raise sqlstate 'W6001';
  exception when sqlstate 'W6001' then
    -- Undo the fixture mutation without discarding TAP state.
  end;
  return next is(response ->> 'code', code, label);
  return next is(response -> 'ok', 'false'::jsonb, label || ' is a refusal');
  if conflict_match_no is not null then
    return next is((response ->> 'match_no')::integer, conflict_match_no, label || ' names the original match');
  end if;
  return next is(after_rows, before_rows, label || ' leaves all rows and revisions unchanged');
end;
$$;

create temporary table w6_paths (name text primary key, entrants integer, active integer[], legacy boolean, old boolean);
insert into w6_paths values
  ('eight-seven', 8, array[1,2,3,4,5,6,7], false, false),
  ('seven-six', 7, array[1,2,3,4,5,6], false, false),
  ('eight-five', 8, array[1,2,3,4,5], false, false),
  ('insert', 7, array[1,2,3,4,5], true, false),
  ('old-reserved', 7, array[1,2,3,4,5,6,7], false, true);
select pg_temp.w6_fixture(name, entrants, not legacy) from w6_paths;
select pg_temp.w6_fixture('other', 4, true, 'other');

insert into public.team_withdrawals(tournament_id, team_id, withdrawn_by)
select pg_temp.w6_id(name, 'event'), pg_temp.w6_id(name, 'team-' || n), pg_temp.w6_id('actor', 'owner')
from w6_paths cross join lateral generate_series(1, entrants) as member(n)
where not (n = any(active));

create temporary table w6_before as
select *, pg_temp.w6_rows(name, active, legacy) as payload,
  pg_temp.w6_match_rows(name, 1) as first_round,
  pg_temp.w6_match_rows(name, 2) as original_round, pg_temp.w6_match_rows(name, 3) as later_round
from w6_paths;
select is(pg_temp.w6_request(name, payload, pg_temp.w6_revision(name)) -> 'ok', 'true'::jsonb,
  name || ' fixture draws round 2 with W5') from w6_before order by name;
delete from public.swiss_round_snapshots where stage_id = pg_temp.w6_id('old-reserved', 'stage');

-- Pre-migration reproduction. The first real W6 request below must fail until
-- the RPC exists. Every mutable fixture branch uses a savepoint.
select * from pg_temp.w6_rejection('W6-03 first round', 'eight-seven', 'not_latest_round', 1, pg_temp.w6_revision('eight-seven'));
select * from pg_temp.w6_rejection('W6-05 future reservation', 'eight-seven', 'not_latest_round', 3, pg_temp.w6_revision('eight-seven'));
select * from pg_temp.w6_rejection('null round', 'eight-seven', 'not_latest_round', null, pg_temp.w6_revision('eight-seven'));
select * from pg_temp.w6_rejection('stale revision', 'eight-seven', 'stale_revision', 2, pg_temp.w6_revision('eight-seven') - 1);
select * from pg_temp.w6_rejection('null revision', 'eight-seven', 'stale_revision', 2, null);
select * from pg_temp.w6_rejection('exhausted revision', 'eight-seven', 'version_exhausted', 2, 9007199254740991);
select * from pg_temp.w6_rejection('no auth.uid()', 'eight-seven', 'not_found', 2, pg_temp.w6_revision('eight-seven'), null);
select * from pg_temp.w6_rejection('non-owner', 'eight-seven', 'not_found', 2, pg_temp.w6_revision('eight-seven'), 'other');
select * from pg_temp.w6_rejection('foreign stage', 'eight-seven', 'not_found', 2, pg_temp.w6_revision('eight-seven'), 'owner', 'other');
select * from pg_temp.w6_rejection('W6-13 non-Swiss stage', 'eight-seven', 'not_swiss', 2,
  pg_temp.w6_revision('eight-seven'), 'owner', null, 'sibling');

create temporary table w6_before_anon as select pg_temp.w6_state() as state;
set local role anon;
select throws_ok($$select public.withdraw_swiss_round_v1(null, null, null, 2, 0)$$,
  '42501', 'permission denied for function withdraw_swiss_round_v1', 'anon cannot execute W6');
reset role;
select is(pg_temp.w6_state(), (select state from w6_before_anon), 'anon leaves all rows and revisions unchanged');

select pg_temp.w6_actor('owner');
select set_config('private.schedule_revision_markers', pg_temp.w6_id('eight-seven', 'event')::text, true);
set local role authenticated;
select is(public.withdraw_swiss_round_v1(pg_temp.w6_id('eight-seven', 'event'), pg_temp.w6_id('eight-seven', 'division'),
  pg_temp.w6_id('eight-seven', 'stage'), 2, pg_temp.w6_revision('eight-seven')) ->> 'code',
  'invalid_transaction_state', 'same-transaction reentry is rejected before writing');
reset role;
select pg_temp.w6_actor(null);
select is(pg_temp.w6_state(), (select state from w6_before_anon), 'reentry leaves all rows and revisions unchanged');

select * from pg_temp.w6_mutated_rejection($mutation$
update public.matches set team_a_id = pg_temp.w6_id('eight-seven', 'team-1'), team_b_id = pg_temp.w6_id('eight-seven', 'team-3')
where id = pg_temp.w6_id('eight-seven', 'r3m1')
$mutation$, 'W6-04 earlier drawn round', 'eight-seven', 'not_latest_round', 2, null);

select * from pg_temp.w6_mutated_rejection($mutation$
update public.matches set status = 'playing', actual_started_at = now() where id = pg_temp.w6_id('eight-seven', 'r2m1')
$mutation$, 'W6-06 playing', 'eight-seven', 'round_started', 2, null);

select * from pg_temp.w6_mutated_rejection($mutation$
update public.matches set status = 'done', score_a = 13, score_b = 7 where id = pg_temp.w6_id('eight-seven', 'r2m1')
$mutation$, 'W6-07 result', 'eight-seven', 'round_started', 2, null);

select * from pg_temp.w6_mutated_rejection($mutation$
update public.matches set end_scores = '[[1,0]]' where id = pg_temp.w6_id('eight-seven', 'r2m1')
$mutation$, 'W6-08 end scores', 'eight-seven', 'round_started', 2, null);

select * from pg_temp.w6_mutated_rejection($mutation$
insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
values (pg_temp.w6_id('eight-seven', 'event'), pg_temp.w6_id('eight-seven', 'division'),
  pg_temp.w6_id('eight-seven', 'sibling'), pg_temp.w6_id('eight-seven', 'team-1'), 1, 1)
$mutation$, 'W6-09 later entries', 'eight-seven', 'advancement_submitted', 2, null);

select * from pg_temp.w6_mutated_rejection($mutation$
insert into public.stage_draws(tournament_id, division_id, stage_id, snapshot, is_current, version)
values (pg_temp.w6_id('eight-seven', 'event'), pg_temp.w6_id('eight-seven', 'division'),
  pg_temp.w6_id('eight-seven', 'sibling'), '{"kind":"advancement"}', true, 1)
$mutation$, 'W6-10 current advancement draw', 'eight-seven', 'advancement_submitted', 2, null);

select * from pg_temp.w6_mutated_rejection($mutation$
insert into public.matches(tournament_id, division_id, stage_id, match_key, round_no, team_a_id, team_b_id, status, actual_started_at)
values (pg_temp.w6_id('eight-seven', 'event'), pg_temp.w6_id('eight-seven', 'division'), pg_temp.w6_id('eight-seven', 'sibling'),
  'rr:g1:r1:m1', 1, pg_temp.w6_id('eight-seven', 'team-1'), pg_temp.w6_id('eight-seven', 'team-2'), 'playing', now())
$mutation$, 'W6-11 later stage started', 'eight-seven', 'advancement_submitted', 2, null);

select * from pg_temp.w6_mutated_rejection($mutation$
update public.tournaments set published_at = null where id = pg_temp.w6_id('eight-seven', 'event')
$mutation$, 'W6-12 unpublished', 'eight-seven', 'not_published', 2, null);

select * from pg_temp.w6_mutated_rejection($mutation$
update public.matches set group_no = 1 where id = pg_temp.w6_id('eight-seven', 'r2m1')
$mutation$, 'W6-14 malformed round', 'eight-seven', 'stale_snapshot', 2, null);

select * from pg_temp.w6_mutated_rejection($mutation$
delete from public.swiss_round_snapshots where stage_id = pg_temp.w6_id('insert', 'stage')
$mutation$, 'W6-16 old round with too few slots', 'insert', 'stale_snapshot', 2, null);

select * from pg_temp.w6_mutated_rejection($mutation$
update public.matches set team_a_id = pg_temp.w6_id('eight-seven', 'team-8') where id = pg_temp.w6_id('eight-seven', 'r2m1')
$mutation$, 'W6-17 filled pairing changed', 'eight-seven', 'stale_snapshot', 2, null);

select * from pg_temp.w6_mutated_rejection($mutation$
update public.matches set team_a_id = pg_temp.w6_id('eight-seven', 'team-8')
where stage_id = pg_temp.w6_id('eight-seven', 'stage') and match_key = 'swiss:r2:m4'
$mutation$, 'W6-18 bye changed', 'eight-seven', 'stale_snapshot', 2, null);

select * from pg_temp.w6_mutated_rejection($mutation$
update public.matches set court_no = 4, scheduled_at = pg_temp.w6_time(2) + interval '1 minute'
where id = pg_temp.w6_id('eight-seven', 'r3m1')
$mutation$, 'overlaps an original slot', 'eight-seven', 'reservation_conflict', 2, null, 'owner', null, 'stage', 8);

select * from pg_temp.w6_mutated_rejection($mutation$
update public.matches set match_no = 8 where id = pg_temp.w6_id('eight-seven', 'r3m1')
$mutation$, 'reused original match number', 'eight-seven', 'reservation_conflict', 2, null, 'owner', null, 'stage', 8);

select * from pg_temp.w6_mutated_rejection($mutation$
update public.tournaments set published_at = null where id = pg_temp.w6_id('eight-seven', 'event');
delete from public.division_courts where division_id = pg_temp.w6_id('eight-seven', 'division') and court_no = 4;
update public.tournaments set published_at = now() where id = pg_temp.w6_id('eight-seven', 'event')
$mutation$, 'original court unallocated', 'eight-seven', 'reservation_conflict', 2, null, 'owner', null, 'stage', 8);

select * from pg_temp.w6_mutated_rejection($mutation$
update public.tournaments set schedule_revision = 9007199254740991 where id = pg_temp.w6_id('eight-seven', 'event')
$mutation$, 'locked revision exhausted', 'eight-seven', 'version_exhausted', 2, 0);

select pg_temp.w6_actor('owner');
set local role authenticated;
select is(public.call_matches_v1(pg_temp.w6_id('eight-seven', 'event'), (select schedule_revision from public.tournaments
  where id = pg_temp.w6_id('eight-seven', 'event')),
  jsonb_build_array(jsonb_build_object('match_id', pg_temp.w6_id('eight-seven', 'r2m1'), 'court_no', 4))) -> 'ok',
  'true'::jsonb, 'W6-02 call changes court before withdrawal');
reset role;
select pg_temp.w6_actor(null);

-- F4: W7 creates real match_advanced rows on W5 draw. Exercise start and undo
-- through the live RPC, which leaves still-pending delivery rows behind.
create function pg_temp.w6_start_or_undo(fixture text, slot integer, action text) returns void language plpgsql as $$
declare
  target jsonb;
  response jsonb;
begin
  select jsonb_build_object('id', id, 'tournament_id', tournament_id, 'division_id', division_id,
    'stage_id', stage_id, 'match_key', match_key, 'team_a_id', team_a_id, 'team_b_id', team_b_id,
    'score_a', score_a, 'score_b', score_b, 'end_scores', end_scores, 'status', status, 'actual_started_at', actual_started_at)
  into strict target from public.matches where id = pg_temp.w6_id(fixture, 'r2m' || slot);
  perform pg_temp.w6_actor('owner');
  set local role authenticated;
  response := public.set_match_start_v2(pg_temp.w6_id(fixture, 'event'),
    jsonb_build_object('version', 1, 'action', action, 'expected', target));
  reset role;
  perform pg_temp.w6_actor(null);
  if response ->> 'ok' is distinct from 'true' then
    raise exception 'F4 fixture could not % round 2 slot %: %', action, slot, response;
  end if;
end;
$$;
select pg_temp.w6_start_or_undo('eight-seven', 2, 'start');
select pg_temp.w6_start_or_undo('eight-seven', 2, 'undo');
select pg_temp.w6_start_or_undo('eight-seven', 3, 'start');
select pg_temp.w6_start_or_undo('eight-seven', 3, 'undo');

update public.push_outbox set claimed_at = now(), claim_token = gen_random_uuid()
where id = (select id from public.push_outbox where match_id = pg_temp.w6_id('eight-seven', 'r2m1')
  and kind = 'match_advanced' order by id limit 1);
update public.push_outbox set claimed_at = now(), claim_token = gen_random_uuid()
where match_id = pg_temp.w6_id('eight-seven', 'r2m1') and kind = 'match_called' and sent_at is null;
update public.push_outbox set claimed_at = now(), claim_token = gen_random_uuid()
where match_id = pg_temp.w6_id('eight-seven', 'r2m2') and kind = 'match_started' and sent_at is null;

-- Seed the remaining delivery phases without changing the restored match state.
insert into public.push_outbox(kind, tournament_id, match_id, not_before, claimed_at, claim_token)
select kind, pg_temp.w6_id('eight-seven', 'event'), pg_temp.w6_id('eight-seven', 'r2m' || slot),
  case when kind = 'match_changed' then now() end,
  case when slot = 1 then now() end, case when slot = 1 then gen_random_uuid() end
from (values ('match_changed'), ('match_result'), ('match_called')) as kinds(kind)
cross join generate_series(1, 2) as slots(slot)
where kind <> 'match_called' or slot = 2;

insert into public.push_outbox(kind, tournament_id, match_id, sent_at, last_error)
values ('match_result', pg_temp.w6_id('eight-seven', 'event'), pg_temp.w6_id('eight-seven', 'r2m1'), now(), 'prev_result'),
  ('match_started', pg_temp.w6_id('eight-seven', 'event'), pg_temp.w6_id('eight-seven', 'r1m1'), null, null);

create temporary table w6_pending_push as
select id, kind, match_id, claim_token from public.push_outbox
where tournament_id = pg_temp.w6_id('eight-seven', 'event') and sent_at is null
  and match_id in (pg_temp.w6_id('eight-seven', 'r2m1'), pg_temp.w6_id('eight-seven', 'r2m2'), pg_temp.w6_id('eight-seven', 'r2m3'));
select is((select count(distinct kind) from w6_pending_push where claim_token is null), 5::bigint,
  'F4 fixture contains all five unclaimed kinds');
select is((select count(distinct kind) from w6_pending_push where claim_token is not null), 5::bigint,
  'F4 fixture contains all five claimed kinds');

create temporary table w6_untouched_push as
select id, to_jsonb(outbox) as record from public.push_outbox as outbox
where tournament_id = pg_temp.w6_id('eight-seven', 'event') and id not in (select id from w6_pending_push);

create function pg_temp.w6_fail_log() returns trigger language plpgsql as $$
begin
  if new.action = 'swiss_withdraw' then
    raise exception using errcode = '55000', message = 'injected W6 log failure';
  end if;
  return new;
end;
$$;
create trigger w6_fail_log before insert on public.operation_log for each row execute function pg_temp.w6_fail_log();
create temporary table w6_before_failure as select pg_temp.w6_state() as state;
select throws_ok($$select pg_temp.w6_withdraw('eight-seven', 2, pg_temp.w6_revision('eight-seven'))$$,
  '55000', 'injected W6 log failure', 'audit failure aborts withdrawal');
select is(pg_temp.w6_state(), (select state from w6_before_failure), 'audit failure rolls back the entire transaction');
drop trigger w6_fail_log on public.operation_log;

create temporary table w6_withdrawals as
select name, pg_temp.w6_revision(name) as revision from w6_before;
alter table w6_withdrawals add column response jsonb;
update w6_withdrawals set response = pg_temp.w6_withdraw(name, 2, revision);

select verdict.* from w6_before as b join w6_withdrawals as w using (name)
cross join lateral (values
  (is(w.response, jsonb_build_object('version',1,'ok',true,'code',null,'revision',w.revision + 1), b.name || ' withdrawal result (W6-01/02/15)')),
  (is(pg_temp.w6_revision(b.name), w.revision + 1, b.name || ' increments revision exactly once')),
  (is(pg_temp.w6_match_rows(b.name, 1), b.first_round, b.name || ' preserves every first round column')),
  (is(pg_temp.w6_match_rows(b.name, 2), b.original_round, b.name || ' restores every target round column')),
  (is(pg_temp.w6_match_rows(b.name, 3), b.later_round, b.name || ' preserves every later round column')),
  (is((select count(*) from public.swiss_round_snapshots where stage_id = pg_temp.w6_id(b.name, 'stage')), 0::bigint, b.name || ' consumes the snapshot')),
  (is((select detail from public.operation_log where stage_id = pg_temp.w6_id(b.name, 'stage') and action = 'swiss_withdraw'),
    jsonb_build_object('division_name','Open','stage_name','Swiss','round_no',2,'match_count',cardinality(b.active)/2),
    b.name || ' creates exactly one audit record with allowlisted details'))
) as verdict(tap);
select is((select count(*) from public.match_calls where tournament_id = pg_temp.w6_id('eight-seven', 'event')),
  0::bigint, 'withdrawal removes the call');

select is((select count(*) from w6_pending_push before join public.push_outbox after using (id)
  where after.sent_at is not null and after.last_error = 'cancelled' and after.claim_token is null),
  (select count(*) from w6_pending_push), 'F4 cancels each claimed and unclaimed row and clears the lease');
select is((select count(*) from w6_pending_push cross join lateral public.push_recipients_v1(id)),
  0::bigint, 'F4 cancelled IDs have no recipients');
select is((select count(*) from w6_pending_push cross join lateral public.push_message_v1(id)),
  0::bigint, 'F4 cancelled IDs produce no messages');
select is((select count(*) from w6_untouched_push before join public.push_outbox after using (id)
  where before.record = to_jsonb(after)), (select count(*) from w6_untouched_push), 'F4 other rounds and sent rows stay unchanged');
select is((select count(*) from public.push_outbox where tournament_id = pg_temp.w6_id('eight-seven', 'event')),
  (select count(*) from w6_untouched_push) + (select count(*) from w6_pending_push), 'F4 restoring empty slots enqueues nothing');

create temporary table w6_redraw as
select name, pg_temp.w6_request(name, pg_temp.w6_rows(name, active, legacy), pg_temp.w6_revision(name)) as response
from w6_before;
select is(response -> 'ok', 'true'::jsonb, name || ' redraws the same round 2') from w6_redraw order by name;
select is(pg_temp.w6_match_rows(name, 3), later_round, name || ' redraw leaves later rounds unchanged') from w6_before order by name;
select is((select count(*) from public.swiss_round_snapshots where round_no = 2
    and stage_id in (select pg_temp.w6_id(name, 'stage') from w6_before)), 5::bigint,
  'all five redraws have next_round = 2');

with fresh as (
  select match_id, team_id, count(*) as notices from public.push_outbox
  where tournament_id = pg_temp.w6_id('eight-seven', 'event') and kind = 'match_advanced' and sent_at is null
  group by match_id, team_id
)
select is((select jsonb_agg(to_jsonb(fresh) order by match_id, team_id) from fresh),
  (select jsonb_agg(jsonb_build_object('match_id', match.id, 'team_id', side.team_id, 'notices', 1) order by match.id, side.team_id)
  from public.matches as match cross join lateral (values (match.team_a_id), (match.team_b_id)) as side(team_id)
  where match.stage_id = pg_temp.w6_id('eight-seven', 'stage') and match.round_no = 2
    and match.team_a_id is not null and match.team_b_id is not null),
  'F4 redraw creates one fresh notice per (match, team) without byes');

select ok(p.proowner = 'postgres'::regrole and p.proacl::text = '{postgres=X/postgres,authenticated=X/postgres}'
  and p.prosecdef and p.provolatile = 'v' and p.proconfig = array['search_path=""']
  and pg_get_function_result(p.oid) = 'jsonb', 'W6 RPC owner, ACL and execution attributes')
from pg_proc p where p.oid = 'public.withdraw_swiss_round_v1(uuid,uuid,uuid,integer,bigint)'::regprocedure;

select is(array(select capture[1] from pg_constraint
  cross join lateral regexp_matches(pg_get_constraintdef(oid), '''([^'']+)''', 'g') as capture
  where conrelid = 'public.operation_log'::regclass and conname = 'operation_log_action_check' order by 1),
  array(select action from unnest(array['call','cancel_call','move_court','start','undo_start','score','forfeit','correct',
    'void','court_disable','court_enable','announce','announce_delete','swiss_draw','advance','withdraw_advance',
    'redraw','override','override_revert','withdraw','reinstate','undo_score','swiss_withdraw']) as actions(action) order by 1),
  'CHECK is the complete M40 list plus swiss_withdraw');

select * from finish();
rollback;
