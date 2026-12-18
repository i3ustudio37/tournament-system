begin;
select no_plan();

create function pg_temp.w5_id(fixture text, part text) returns uuid language sql immutable as $$
  select md5('w5:' || fixture || ':' || part)::uuid;
$$;

create function pg_temp.w5_time(slot integer) returns timestamptz language sql immutable as $$
  select '2026-12-15T08:00:00+08:00'::timestamptz + (slot - 1) * interval '40 minutes';
$$;

create function pg_temp.w5_revision(fixture text) returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.w5_id(fixture, 'event');
$$;

create function pg_temp.w5_actor(actor text) returns void language plpgsql as $$
begin
  perform set_config('private.schedule_revision_markers', '', true);
  perform set_config('request.jwt.claim.sub', coalesce(pg_temp.w5_id('actor', actor)::text, ''), true);
  perform set_config('request.jwt.claims', '{}', true);
end;
$$;

insert into auth.users (id, email) values
  (pg_temp.w5_id('actor', 'owner'), 'w5-owner@example.test'),
  (pg_temp.w5_id('actor', 'other'), 'w5-other@example.test');

create function pg_temp.w5_fixture(fixture text, entrants integer, with_reservations boolean,
  owner_actor text default 'owner', from_advancement boolean default false)
returns void language plpgsql as $$
declare
  event uuid := pg_temp.w5_id(fixture, 'event');
  division uuid := pg_temp.w5_id(fixture, 'division');
  stage uuid := pg_temp.w5_id(fixture, 'stage');
  owner_id uuid := pg_temp.w5_id('actor', owner_actor);
begin
  perform pg_temp.w5_actor(null);
  insert into public.tournaments(id, owner_id, name, public_slug)
  values (event, owner_id, fixture, 'w5-test-' || fixture);
  insert into public.divisions(id, tournament_id, name, division_order)
  values (division, event, 'Open', 1);
  insert into public.teams(id, tournament_id, division_id, name, team_no)
  select pg_temp.w5_id(fixture, 'team-' || n), event, division, 'Team ' || n, n
  from generate_series(1, case when from_advancement then 8 else entrants + 1 end) as teams(n);
  insert into public.event_days(id, tournament_id, day_date, day_order, start_minute, end_minute)
  values (pg_temp.w5_id(fixture, 'day'), event, '2026-12-15', 1, 480, 1200);
  insert into public.courts(id, tournament_id, court_no)
  select pg_temp.w5_id(fixture, 'court-' || n), event, n from generate_series(1, 4) as courts(n);
  insert into public.division_courts(tournament_id, division_id, court_id, court_no)
  select event, division, court.id, court.court_no from public.courts as court where court.tournament_id = event;
  insert into public.division_days(tournament_id, division_id, event_day_id)
  values (event, division, pg_temp.w5_id(fixture, 'day'));
  insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
  values (stage, event, division, case when from_advancement then 2 else 1 end, 'Swiss', 'swiss',
    '{"format":"swiss","pointsToWin":13,"roundCount":3,"pairingRule":"avoid-v1",
      "tiebreakRule":"swiss-v2:ow.oow.pd;self=virtual;opp=full","time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');

  if from_advancement then
    insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
    values (pg_temp.w5_id(fixture, 'source'), event, division, 1, 'Groups', 'round_robin',
      '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate",
        "advanceCount":4,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
    return;
  end if;

  -- Reserved fixtures use recorded entrants. Legacy exercises the round-1 fallback.
  if with_reservations then
    insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, seed_in_stage)
    select event, division, stage, pg_temp.w5_id(fixture, 'team-' || n), n
    from generate_series(1, entrants) as teams(n);
  end if;

  insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
  values (pg_temp.w5_id(fixture, 'sibling'), event, division, 2, 'Sibling', 'round_robin', '{"format":"round_robin"}');
  insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
  values (event, division, pg_temp.w5_id(fixture, 'sibling'), pg_temp.w5_id(fixture, 'team-' || (entrants + 1)), 1, 1);

  insert into public.matches(id, tournament_id, division_id, stage_id, match_key, round_no,
    team_a_id, team_b_id, score_a, score_b, status, match_no, court_no, scheduled_at, exact_time,
    schedule_locked, generated_court_no, generated_scheduled_at)
  select pg_temp.w5_id(fixture, 'r' || r || 'm' || m), event, division, stage, 'swiss:r' || r || ':m' || m, r,
    case when r = 1 then pg_temp.w5_id(fixture, 'team-' || (2 * m - 1)) end,
    case when r = 1 and is_game then pg_temp.w5_id(fixture, 'team-' || (2 * m)) end,
    case when r = 1 and is_game then 13 end, case when r = 1 and is_game then m + 4 end,
    (case when r = 1 and is_game then 'done' else 'pending' end)::public.match_status,
    case when is_game then (r - 1) * (entrants / 2) + m end,
    case when is_game then m end, case when is_game then pg_temp.w5_time(r) end, is_game,
    r = 2 and m % 2 = 0, case when is_game then m end,
    case when is_game then pg_temp.w5_time(r) end
  from generate_series(1, case when with_reservations then 3 else 1 end) as rounds(r)
  cross join lateral generate_series(1, (entrants + case when r = 1 then 1 else 0 end) / 2) as slots(m)
  cross join lateral (select m <= entrants / 2 as is_game) as shape;

  update public.tournaments set published_at = now(), is_public = true where id = event;
end;
$$;

create function pg_temp.w5_rows(fixture text, active integer[], legacy boolean default false)
returns jsonb language sql stable as $$
  select jsonb_agg(jsonb_build_object(
    'tournament_id', pg_temp.w5_id(fixture, 'event'), 'division_id', pg_temp.w5_id(fixture, 'division'),
    'stage_id', pg_temp.w5_id(fixture, 'stage'), 'round_no', 2,
    'match_key', 'swiss:r2:m' || slot, 'group_no', null,
    'team_a_id', pg_temp.w5_id(fixture, 'team-' || active[case when is_game then slot else cardinality(active) end]),
    'team_b_id', case when is_game then pg_temp.w5_id(fixture, 'team-' || active[slot + games]) end,
    'match_no', case when is_game then case when legacy then 10 + slot else reserved.match_no end end,
    'court_no', case when is_game then case when legacy then slot else reserved.court_no end end,
    'scheduled_at', case when is_game then case when legacy then pg_temp.w5_time(2) else reserved.scheduled_at end end,
    'exact_time', is_game and coalesce(reserved.exact_time, true), 'conditional', false
  ) order by slot)
  from (select cardinality(active) / 2 as games) as count
  cross join lateral generate_series(1, (cardinality(active) + 1) / 2) as slots(slot)
  cross join lateral (select slot <= games as is_game) as shape
  left join public.matches as reserved on reserved.stage_id = pg_temp.w5_id(fixture, 'stage')
    and reserved.match_key = 'swiss:r2:m' || slot;
$$;

create function pg_temp.w5_request(fixture text, payload jsonb, revision bigint, actor text default 'owner',
  target text default null)
returns jsonb language plpgsql as $$
declare
  response jsonb;
begin
  perform pg_temp.w5_actor(actor);
  set local role authenticated;
  response := public.persist_swiss_round_v1(
    pg_temp.w5_id(fixture, 'event'), pg_temp.w5_id(fixture, 'division'),
    pg_temp.w5_id(coalesce(target, fixture), 'stage'), revision, payload);
  reset role;
  perform pg_temp.w5_actor(null);
  return response;
end;
$$;

create function pg_temp.w5_match_rows(fixture text, round integer) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(to_jsonb(match) order by match.match_key), '[]'::jsonb)
  from public.matches as match
  where match.stage_id = pg_temp.w5_id(fixture, 'stage') and match.round_no = round;
$$;

-- Include side effects and both tournaments so a rejected request cannot alter
-- the target or a second owner's rows without the assertion noticing.
create function pg_temp.w5_state() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'tournaments', (select jsonb_agg(to_jsonb(t) order by id) from public.tournaments t),
    'divisions', (select jsonb_agg(to_jsonb(d) order by id) from public.divisions d),
    'stages', (select jsonb_agg(to_jsonb(s) order by id) from public.stages s),
    'teams', (select jsonb_agg(to_jsonb(t) order by id) from public.teams t),
    'entries', (select jsonb_agg(to_jsonb(e) order by stage_id, team_id) from public.stage_entries e),
    'matches', (select jsonb_agg(to_jsonb(m) order by id) from public.matches m),
    'withdrawals', (select jsonb_agg(to_jsonb(w) order by tournament_id, team_id) from public.team_withdrawals w),
    'snapshots', (select jsonb_agg(to_jsonb(s) order by stage_id, round_no) from public.swiss_round_snapshots s),
    'outbox', (select jsonb_agg(to_jsonb(o) order by id) from public.push_outbox o),
    'logs', (select jsonb_agg(to_jsonb(l) order by id) from public.operation_log l));
$$;

create function pg_temp.w5_rejection(label text, fixture text, payload jsonb, expected_code text,
  revision bigint, actor text default 'owner', target text default null)
returns setof text language plpgsql as $$
declare
  before_state jsonb := pg_temp.w5_state();
  response jsonb;
begin
  response := pg_temp.w5_request(fixture, payload, revision, actor, target);
  return next is(response, jsonb_build_object('version', 1, 'ok', false, 'code', expected_code), label);
  return next is(pg_temp.w5_state(), before_state, label || ' leaves all rows and revisions unchanged');
end;
$$;

create temporary table w5_cases (name text primary key, entrants integer, active integer[], legacy boolean);
insert into w5_cases values
  ('eight-seven', 8, array[1,2,3,4,5,6,7], false),
  ('seven-six', 7, array[1,2,3,4,5,6], false),
  ('eight-five', 8, array[1,2,3,4,5], false),
  ('legacy', 7, array[1,2,3,4,5], true),
  ('four-three', 4, array[1,2,3], false);
select pg_temp.w5_fixture(name, entrants, not legacy) from w5_cases;
select pg_temp.w5_fixture('other', 4, true, 'other');
select pg_temp.w5_fixture('one', 4, true);

insert into public.team_withdrawals(tournament_id, team_id, withdrawn_by)
select pg_temp.w5_id(name, 'event'), pg_temp.w5_id(name, 'team-' || n), pg_temp.w5_id('actor', 'owner')
from (select name, entrants, active from w5_cases union all select 'one', 4, array[1]) as fields
cross join lateral generate_series(1, entrants) as member(n)
where not (n = any(active));

-- A restored older implementation may have left a stale snapshot behind.
insert into public.swiss_round_snapshots(tournament_id, division_id, stage_id, round_no, path,
  original_reservations, filled_matches, deleted_reservation_ids, pairing_inputs, tiebreak_rule)
select pg_temp.w5_id(name, 'event'), pg_temp.w5_id(name, 'division'), pg_temp.w5_id(name, 'stage'), 2,
  case when legacy then 'reserved' else 'insert' end, '[]', '[]', array[]::uuid[], '[]', 'obsolete'
from w5_cases where name in ('eight-seven', 'legacy');

create temporary table w5_before as
select name, pg_temp.w5_revision(name) as revision, pg_temp.w5_rows(name, active, legacy) as payload,
  pg_temp.w5_match_rows(name, 1) as first_round, pg_temp.w5_match_rows(name, 2) as reservations,
  pg_temp.w5_match_rows(name, 3) as later_round
from w5_cases;

select verdict.* from w5_before as base
cross join lateral (values
  ('duplicate entrant across rows', jsonb_set(base.payload, '{1,team_a_id}', base.payload #> '{0,team_a_id}')),
  ('missing entrant', base.payload - 0),
  ('withdrawn entrant', jsonb_set(base.payload, '{0,team_a_id}', to_jsonb(pg_temp.w5_id(base.name, 'team-8')))),
  ('same division but only entered in the sibling stage',
    jsonb_set(base.payload, '{0,team_a_id}', to_jsonb(pg_temp.w5_id(base.name, 'team-9')))),
  ('two teams in bye', jsonb_build_array((base.payload -> 3)
    || jsonb_build_object('team_b_id', base.payload #> '{0,team_a_id}')) || (base.payload - 3)),
  ('no team in bye', jsonb_set(base.payload, '{3,team_a_id}', 'null'::jsonb))
) as cases(label, payload)
cross join lateral pg_temp.w5_rejection(label, base.name, cases.payload, 'invalid_payload', base.revision) as verdict
where base.name = 'eight-seven';

select * from pg_temp.w5_rejection('only one eligible entrant', 'one', '[]', 'invalid_payload', pg_temp.w5_revision('one'));
select * from pg_temp.w5_rejection('only one eligible entrant with submitted rows', 'one',
  pg_temp.w5_rows('one', array[1,2]), 'insufficient_active_teams', pg_temp.w5_revision('one'));

select verdict.* from w5_before as base
cross join lateral (values
  ('authenticated without a user', null, null),
  ('another owner', 'other', null),
  ('owner with foreign stage', 'owner', 'other')
) as cases(label, actor, target)
cross join lateral pg_temp.w5_rejection(label, base.name, base.payload, 'not_found', base.revision, actor, target) as verdict
where base.name = 'eight-seven';

select verdict.* from w5_before as base
cross join lateral (values
  ('null revision', 'stale_revision', null::bigint),
  ('exhausted revision', 'version_exhausted', 9007199254740991::bigint),
  ('revision exceeding the safe integer range', 'version_exhausted', 9007199254740992::bigint)
) as cases(label, code, revision)
cross join lateral pg_temp.w5_rejection(label, base.name, base.payload, code, cases.revision) as verdict
where base.name = 'eight-seven';

create temporary table w5_before_anon as select pg_temp.w5_state() as state;
set local role anon;
select throws_ok($$select public.persist_swiss_round_v1(null, null, null, 0, '[]')$$,
  '42501', 'permission denied for function persist_swiss_round_v1', 'anon cannot execute the RPC');
reset role;
select is(pg_temp.w5_state(), (select state from w5_before_anon), 'anon rejection leaves all rows unchanged');

create function pg_temp.w5_fail_bye() returns trigger language plpgsql as $$
begin
  if new.stage_id = pg_temp.w5_id('eight-seven', 'stage') and new.match_key = 'swiss:r2:m4' then
    raise exception using errcode = '23505', message = 'W5 injected bye collision';
  end if;
  return new;
end;
$$;
create trigger w5_test_fail_bye before insert on public.matches for each row execute function pg_temp.w5_fail_bye();
create temporary table w5_before_collision as select pg_temp.w5_state() as state;
select throws_ok(format('select pg_temp.w5_request(%L,%L,%s)', name, payload, revision),
  '23505', 'W5 injected bye collision', 'a failed bye insert aborts after snapshot, fill and delete')
from w5_before where name = 'eight-seven';
select is(pg_temp.w5_state(), (select state from w5_before_collision),
  'the aborted draw restores reservations, obsolete snapshot, outbox and revision');
drop trigger w5_test_fail_bye on public.matches;

set constraints all immediate;
-- Put one fixture one below the ceiling, then verify the last valid +1.
set local session_replication_role = replica;
update public.tournaments set schedule_revision = 9007199254740990 where id = pg_temp.w5_id('seven-six', 'event');
set local session_replication_role = origin;
update w5_before set revision = 9007199254740990 where name = 'seven-six';

create temporary table w5_draws as
select name, pg_temp.w5_request(name, payload, revision) as result from w5_before;
select is(result, jsonb_build_object('version', 1, 'ok', true,
  'inserted', jsonb_array_length(payload), 'revision', revision + 1),
  name || ' returns the exact success response') from w5_draws join w5_before using (name);
select is(pg_temp.w5_revision('seven-six'), 9007199254740991::bigint, 'last supported revision succeeds exactly once');
select * from pg_temp.w5_rejection('current revision at ceiling', 'seven-six',
  (select payload from w5_before where name = 'seven-six'), 'version_exhausted', 9007199254740991);

select is(pg_temp.w5_match_rows(name, 1), first_round, name || ' preserves the whole first round') from w5_before;
select is(pg_temp.w5_match_rows(name, 3), later_round, name || ' preserves every later reservation') from w5_before;

select unnest(array[is(snapshot.path, case when legacy then 'insert' else 'reserved' end, name || ' snapshot path'),
  is(snapshot.original_reservations, reservations, name || ' saves each original reservation as a complete row'),
  is(snapshot.tiebreak_rule, 'swiss-v2:ow.oow.pd;self=virtual;opp=full', name || ' saves the raw tiebreak rule'),
  is(snapshot.deleted_reservation_ids, array(
    select (old.row ->> 'id')::uuid from jsonb_array_elements(reservations) with ordinality as old(row, slot)
    where slot > cardinality(active) / 2 order by slot
  ), name || ' records exactly the deleted reservation IDs'),
  is(snapshot.pairing_inputs, (
    select jsonb_agg(jsonb_build_object(
      'id', old.row -> 'id', 'round_no', old.row -> 'round_no', 'match_key', old.row -> 'match_key',
      'team_a_id', old.row -> 'team_a_id', 'team_b_id', old.row -> 'team_b_id',
      'score_a', old.row -> 'score_a', 'score_b', old.row -> 'score_b', 'status', old.row -> 'status'
    ) order by old.slot) from jsonb_array_elements(first_round) with ordinality as old(row, slot)
  ), name || ' preserves raw scores, status and byes from all previous rounds')])
from w5_before join w5_cases using (name)
left join public.swiss_round_snapshots as snapshot on snapshot.stage_id = pg_temp.w5_id(name, 'stage')
  and snapshot.round_no = 2;

select unnest(array[is(snapshot.filled_matches, (
    select jsonb_agg(jsonb_build_object(
      'id', match.id, 'match_key', match.match_key, 'team_a_id', item.value -> 'team_a_id',
      'team_b_id', item.value -> 'team_b_id'
    ) order by match.match_key)
    from jsonb_array_elements(base.payload) as item(value)
    join public.matches as match on match.stage_id = snapshot.stage_id and match.match_key = item.value ->> 'match_key'
    where item.value ->> 'match_no' is not null
  ), name || ' binds each filled ID and its submitted teams'),
  is(snapshot.bye_match, (
    select jsonb_build_object('match_key', item.value -> 'match_key', 'team_id', item.value -> 'team_a_id')
    from jsonb_array_elements(base.payload) as item(value) where item.value ->> 'match_no' is null
  ), name || ' records the bye key and team when present'),
  is((select count(*) from public.swiss_round_snapshots s where s.stage_id = snapshot.stage_id and s.round_no = 2),
     1::bigint, name || ' has exactly one current snapshot')])
from w5_before as base
left join public.swiss_round_snapshots as snapshot on snapshot.stage_id = pg_temp.w5_id(name, 'stage')
  and snapshot.round_no = 2;

select unnest(array[is((select count(*) from public.matches m where m.stage_id = pg_temp.w5_id(name, 'stage')
    and m.round_no = 2 and m.team_a_id is not null and m.team_b_id is not null),
    (cardinality(active) / 2)::bigint, name || ' fills exactly the active games'),
  is((select count(*) from public.matches m where m.stage_id = pg_temp.w5_id(name, 'stage')
    and m.round_no = 2 and (m.team_a_id is null) <> (m.team_b_id is null)
    and m.match_no is null and m.court_no is null and m.scheduled_at is null),
    (cardinality(active) % 2)::bigint, name || ' has the expected number of unplaced byes'),
  is((select count(*) from public.matches m where m.stage_id = pg_temp.w5_id(name, 'stage') and m.round_no = 2),
    ((cardinality(active) + 1) / 2)::bigint, name || ' removes all unused tail rows')])
from w5_cases;

select ok(not exists (
    select 1 from public.matches m where m.id = any(snapshot.deleted_reservation_ids)
  ) and not exists (
    select 1 from public.matches m
    join jsonb_array_elements(snapshot.original_reservations) as old(value) on m.id = (old.value ->> 'id')::uuid
    where (to_jsonb(m) - array['team_a_id', 'team_b_id']) <> (old.value - array['team_a_id', 'team_b_id'])
  ), 'retired IDs disappear and retained reservations change only team columns')
from public.swiss_round_snapshots as snapshot where snapshot.stage_id in (
  select pg_temp.w5_id(name, 'stage') from w5_cases where not legacy
);

select ok((select id from public.matches where stage_id = pg_temp.w5_id('eight-seven', 'stage')
  and match_key = 'swiss:r2:m4') <> pg_temp.w5_id('eight-seven', 'r2m4'),
  'the replacement bye can reuse m4 and has its own identity');

select unnest(array[is((select count(*) from public.push_outbox as o
    where o.tournament_id = pg_temp.w5_id(name, 'event') and o.kind = 'match_advanced'),
  (2 * (cardinality(active) / 2))::bigint, name || ' enqueues two W7 rows per filled game'),
  ok(not exists (
    select 1 from public.push_outbox o left join public.matches m on m.id = o.match_id
    where o.tournament_id = pg_temp.w5_id(name, 'event') and o.kind = 'match_advanced'
      and (m.id is null or m.match_no is null or o.team_id not in (m.team_a_id, m.team_b_id))
  ), name || ' enqueues nothing for the bye or deleted reservations')])
from w5_cases;

select ok(c.relrowsecurity and c.relowner = 'postgres'::regrole and
  (select array_agg(acl.privilege_type order by acl.privilege_type)
   from aclexplode(c.relacl) as acl where acl.grantee <> c.relowner) = array['SELECT']
  and (select bool_and(acl.grantee = 'authenticated'::regrole and not acl.is_grantable)
       from aclexplode(c.relacl) as acl where acl.grantee <> c.relowner),
  'snapshot owner, exact table ACL and RLS') from pg_class c where c.oid = 'public.swiss_round_snapshots'::regclass;
select is((select jsonb_agg(jsonb_build_array(policyname, cmd, roles, qual))
  from pg_policies where schemaname = 'public' and tablename = 'swiss_round_snapshots'),
  '[ ["swiss_round_snapshots_owner_select", "SELECT", ["authenticated"], "private.owns_tournament(tournament_id)"] ]'::jsonb,
  'snapshot has exactly one authenticated owner SELECT policy');
select is((select count(*) from pg_publication_tables where schemaname = 'public' and tablename = 'swiss_round_snapshots'),
  0::bigint, 'snapshot is absent from realtime publications');
select pg_temp.w5_actor('other');
set local role authenticated;
select is((select count(*) from public.swiss_round_snapshots where stage_id = pg_temp.w5_id('eight-seven', 'stage')),
  0::bigint, 'another owner sees no snapshots');
reset role;
select pg_temp.w5_actor('owner');
set local role authenticated;
select is((select count(*) from public.swiss_round_snapshots where stage_id = pg_temp.w5_id('eight-seven', 'stage')),
  1::bigint, 'the owner can read the snapshot');
select throws_ok($$insert into public.swiss_round_snapshots default values$$,
  '42501', 'permission denied for table swiss_round_snapshots', 'authenticated cannot directly insert a snapshot');
reset role;
select pg_temp.w5_actor(null);

-- Same source draw and W8 write contract as swiss_pending_advancement_schedule_test.sql.
select pg_temp.w5_fixture('w8', 4, true, 'owner', true);

create function pg_temp.w5_w8_schedule() returns jsonb language sql stable as $$
  with members as (
    select group_no, seed, pg_temp.w5_id('w8', 'team-' || (4 * (group_no - 1) + seed)) as team_id
    from generate_series(1, 2) as groups(group_no) cross join generate_series(1, 4) as seeds(seed)
  ), groups as (
    select group_no, jsonb_agg(team_id order by seed) as slots from members group by group_no
  ), source_matches as (
    select jsonb_agg(jsonb_build_object(
      'match_key', 'rr:g' || a.group_no || ':r' || r || ':m' || m, 'round_no', r,
      'group_no', a.group_no, 'team_a_id', a.team_id, 'team_b_id', b.team_id,
      'court_no', 2 * (a.group_no - 1) + m, 'scheduled_at', pg_temp.w5_time(r),
      'exact_time', true, 'conditional', false, 'match_no', 4 * (r - 1) + 2 * (a.group_no - 1) + m
    ) order by r, a.group_no, m) as rows
    from (values (1,1,1,4),(1,2,2,3),(2,1,1,3),(2,2,4,2),(3,1,1,2),(3,2,3,4)) as pairs(r,m,left_seed,right_seed)
    join members as a on a.seed = left_seed
    join members as b on b.seed = right_seed and b.group_no = a.group_no
  ), swiss_slots as (
    select jsonb_agg(jsonb_build_object(
      'match_key', 'swiss:r' || r || ':m' || m, 'round_no', r, 'group_no', null,
      'team_a_id', null, 'team_b_id', null, 'court_no', m, 'scheduled_at', pg_temp.w5_time(r + 3),
      'exact_time', true, 'conditional', false, 'match_no', 12 + 2 * (r - 1) + m
    ) order by r, m) as rows
    from generate_series(1, 3) as rounds(r) cross join generate_series(1, 2) as slots(m)
  )
  select jsonb_build_object('version', 1, 'division_ids', jsonb_build_array(pg_temp.w5_id('w8', 'division')),
    'stages', jsonb_build_array(
      jsonb_build_object('stage_id', pg_temp.w5_id('w8', 'source'), 'replace_entries', true,
        'entries', (select jsonb_agg(jsonb_build_object('team_id', team_id,
          'group_no', group_no, 'seed_in_stage', seed) order by group_no, seed) from members),
        'matches', source_matches.rows,
        'draw_snapshot', jsonb_build_object('version', 1, 'kind', 'groups', 'groupCount', 2,
          'method', 'random', 'sameUnit', 'separate',
          'inputTeamIds', (select jsonb_agg(team_id order by team_id) from members),
          'groups', (select jsonb_agg(slots order by group_no) from groups))),
      jsonb_build_object('stage_id', pg_temp.w5_id('w8', 'stage'), 'replace_entries', false,
        'entries', '[]'::jsonb, 'matches', swiss_slots.rows)
    ), 'renumber', '[]'::jsonb)
  from source_matches, swiss_slots;
$$;

select pg_temp.w5_actor('owner');
set local role authenticated;
select is(public.persist_division_schedules_v2(pg_temp.w5_id('w8', 'event'), pg_temp.w5_revision('w8'),
  pg_temp.w5_w8_schedule()) ->> 'ok', 'true', 'W8 generates all three Swiss rounds before advancement');
select pg_temp.w5_actor('owner');
select is(public.publish_tournament(pg_temp.w5_id('w8', 'event'), pg_temp.w5_revision('w8')) ->> 'ok',
  'true', 'W8 publishes the pending Swiss schedule');
reset role;
select pg_temp.w5_actor(null);

create temporary table w5_w8_before as
select pg_temp.w5_match_rows('w8', 2) as round_two, pg_temp.w5_match_rows('w8', 3) as round_three;
select is((select count(*) from public.stage_entries where stage_id = pg_temp.w5_id('w8', 'stage')), 0::bigint,
  'W8 still has no Swiss entrants before advancement');
select is(jsonb_array_length(round_two), 2, 'W8 created two round-2 slots before advancement') from w5_w8_before;

create function pg_temp.w5_w8_advance() returns jsonb language sql volatile as $$
  select public.apply_advancement_v1(pg_temp.w5_id('w8', 'event'), pg_temp.w5_id('w8', 'stage'),
    pg_temp.w5_revision('w8'),
    (select jsonb_agg(jsonb_build_object('team_id', pg_temp.w5_id('w8', 'team-' || n),
      'group_no', null, 'seed_in_stage', seed) order by seed)
     from unnest(array[1,5,2,6]) with ordinality as qualifier(n, seed)),
    (select jsonb_agg(jsonb_build_object('match_id', match.id, 'team_a_id', pg_temp.w5_id('w8', 'team-' || a),
      'team_b_id', pg_temp.w5_id('w8', 'team-' || b)) order by m)
     from (values (1,1,6), (2,5,2)) as pairing(m,a,b)
     join public.matches as match on match.stage_id = pg_temp.w5_id('w8', 'stage')
       and match.match_key = 'swiss:r1:m' || m),
    null);
$$;

select pg_temp.w5_actor('owner');
set local role authenticated;
select is(pg_temp.w5_w8_advance() ->> 'ok', 'true', 'advancement fills the four opening seats');
reset role;
select pg_temp.w5_actor(null);
select is(pg_temp.w5_match_rows('w8', 2), round_two, 'advancement preserves the pre-generated round-2 rows')
from w5_w8_before;

update public.matches set score_a = 13, score_b = 7, status = 'done'
where tournament_id = pg_temp.w5_id('w8', 'event')
  and (stage_id = pg_temp.w5_id('w8', 'source') or round_no = 1);
select pg_temp.w5_actor('owner');
set local role authenticated;
select is(public.withdraw_team_v1(pg_temp.w5_id('w8', 'event'), pg_temp.w5_id('w8', 'team-6'),
  pg_temp.w5_revision('w8'), 0) ->> 'ok', 'true', 'withdrawal succeeds after the opening results');
reset role;
select pg_temp.w5_actor(null);

select is(pg_temp.w5_request('w8', pg_temp.w5_rows('w8', array[1,2,5]), pg_temp.w5_revision('w8')) ->> 'inserted',
  '2', 'W5 draws an active game and a bye after W8 advancement');
select is(pg_temp.w5_match_rows('w8', 3), round_three, 'W5 preserves every W8 round-3 reservation') from w5_w8_before;
select unnest(array[is(snapshot.original_reservations, before.round_two, 'W5 captures the exact pre-advancement W8 reservations'),
  is(snapshot.path, normal.path, 'W8 draw uses the same reserved path as a normal Swiss stage'),
  is(jsonb_array_length(snapshot.filled_matches), jsonb_array_length(normal.filled_matches), 'both paths retain one real slot'),
  is(snapshot.bye_match ->> 'match_key', normal.bye_match ->> 'match_key', 'both paths reuse the last slot key for the bye'),
  is(cardinality(snapshot.deleted_reservation_ids), cardinality(normal.deleted_reservation_ids), 'both paths delete one tail slot')])
from public.swiss_round_snapshots as snapshot
cross join w5_w8_before as before
join public.swiss_round_snapshots as normal on normal.stage_id = pg_temp.w5_id('four-three', 'stage')
where snapshot.stage_id = pg_temp.w5_id('w8', 'stage');

select * from finish();
rollback;
