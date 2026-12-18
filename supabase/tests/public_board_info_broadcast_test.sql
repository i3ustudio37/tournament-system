begin;
select plan(232);

-- Item 181 S2, T1–T6. Run with the guarded pgTAP rollback runner.
-- Realtime adds an id to the empty payload. Only fixture messages written
-- in this transaction count toward the assertions.
create function pg_temp.info_id(n integer) returns uuid language sql immutable as $$
  select ('b1830000-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid;
$$;

create function pg_temp.info_messages(expected_topics text[], label text)
returns text language sql as $$
  select is(
    array(select topic || ':' || event || ':' || extension || ':' || private::text
                 || ':' || (payload - 'id')::text || ':' || (payload ? 'id')::text
          from realtime.messages
          where topic like 'board:pb181s2-tap-%' and inserted_at >= pg_catalog.now()
          order by topic collate "C"),
    array(select 'board:' || code || ':changed:broadcast:true:{}:true'
          from unnest(expected_topics) as code order by code collate "C"),
    label || ' sends exactly the expected private broadcasts'
  );
$$;

create function pg_temp.info_write(
  statement text, fixture integer, expected_topics text[], label text, expected_rows bigint default 1
) returns setof text language plpgsql as $$
declare
  affected bigint;
begin
  delete from realtime.messages
  where topic like 'board:pb181s2-tap-%' and inserted_at >= pg_catalog.now();
  execute statement using fixture;
  get diagnostics affected = row_count;
  return next is(affected, expected_rows, label || ' affects the expected rows');
  return next pg_temp.info_messages(expected_topics, label);
end;
$$;

-- Fixture 1 is published and public. Fixture 2 is public with published_at
-- NULL, solely to exercise writes normally blocked by the publication lock.
-- Fixture 3 is a private draft, so all fourteen child tables can be written.
insert into auth.users (id, email) values (pg_temp.info_id(1), 'pb181s2-tap-owner@example.test');
insert into public.tournaments (id, owner_id, name, public_slug)
select pg_temp.info_id(100 + n), pg_temp.info_id(1), 'Info broadcast ' || n,
  (array['pb181s2-tap-live', 'pb181s2-tap-unlocked', 'pb181s2-tap-hidden'])[n]
from generate_series(1, 3) as n;
insert into public.divisions (id, tournament_id, name, division_order)
select pg_temp.info_id(200 + n), pg_temp.info_id(100 + n), 'Open', 1
from generate_series(1, 3) as n;
insert into public.event_days (id, tournament_id, day_date, day_order, start_minute, end_minute)
select pg_temp.info_id(300 + n), pg_temp.info_id(100 + n), '2026-12-12', 1, 480, 1020
from generate_series(1, 3) as n;
insert into public.courts (id, tournament_id, court_no, name)
select pg_temp.info_id(400 + n), pg_temp.info_id(100 + n), 1, 'Court A'
from generate_series(1, 3) as n;
insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no)
select pg_temp.info_id(100 + n), pg_temp.info_id(200 + n), pg_temp.info_id(300 + n), 540, 720, 1
from generate_series(1, 3) as n;
insert into public.division_courts (tournament_id, division_id, court_id, court_no)
select pg_temp.info_id(100 + n), pg_temp.info_id(200 + n), pg_temp.info_id(400 + n), 1
from generate_series(1, 3) as n;
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.info_id(1000 + 10 * t + n), pg_temp.info_id(100 + t),
  pg_temp.info_id(200 + t), 'Team ' || n, n
from generate_series(1, 3) as t cross join generate_series(1, 3) as n;
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.info_id(500 + n), pg_temp.info_id(100 + n), pg_temp.info_id(200 + n),
  1, 'Round robin', 'round_robin',
  '{"format":"round_robin","groupCount":1,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"open","bufferMinutes":10}}'
from generate_series(1, 3) as n;
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select pg_temp.info_id(100 + t), pg_temp.info_id(200 + t), pg_temp.info_id(500 + t),
  pg_temp.info_id(1000 + 10 * t + n), 1, n
from generate_series(1, 3) as t cross join generate_series(1, 3) as n;
insert into public.tournament_rules (tournament_id, published_at)
select pg_temp.info_id(100 + n), pg_catalog.now()
from generate_series(1, 3) as n;
update public.tournaments set is_public = true, published_at = pg_catalog.now() where id = pg_temp.info_id(101);
update public.tournaments set is_public = true where id = pg_temp.info_id(102);

-- Use the same statements for public, private and failure-injection cases.
create function pg_temp.info_published_writes(fixture integer, expected_topics text[], test_label text)
returns setof text language plpgsql as $$
declare
  step record;
begin
  for step in
    select * from (values
      (1, 'announcements insert', $sql$
        insert into public.announcements (tournament_id, body, created_by)
        values (pg_temp.info_id(100 + $1), 'Announcement', pg_temp.info_id(1))
      $sql$),
      (2, 'announcements soft delete', $sql$
        update public.announcements set deleted_at = now(), deleted_by = pg_temp.info_id(1)
        where tournament_id = pg_temp.info_id(100 + $1)
      $sql$),
      (3, 'tournament_rules update', $sql$
        update public.tournament_rules set entry_fee = '100'
        where tournament_id = pg_temp.info_id(100 + $1)
      $sql$),
      (4, 'division_award_settings insert', $sql$
        insert into public.division_award_settings (division_id, tournament_id, award_places)
        values (pg_temp.info_id(200 + $1), pg_temp.info_id(100 + $1), 2)
      $sql$),
      (5, 'division_award_settings update', $sql$
        update public.division_award_settings set award_places = 3
        where division_id = pg_temp.info_id(200 + $1)
      $sql$),
      (6, 'teams rename', $sql$
        update public.teams set name = 'Team renamed' where id = pg_temp.info_id(1001 + 10 * $1)
      $sql$),
      (7, 'divisions rename', $sql$
        update public.divisions set name = 'Division renamed' where id = pg_temp.info_id(200 + $1)
      $sql$),
      (8, 'courts rename', $sql$
        update public.courts set name = 'Court renamed' where id = pg_temp.info_id(400 + $1)
      $sql$),
      (9, 'stage_group_confirmations insert', $sql$
        insert into public.stage_group_confirmations
          (tournament_id, stage_id, group_no, ranking, confirmed_by, confirmed_at)
        values (pg_temp.info_id(100 + $1), pg_temp.info_id(500 + $1), 1,
          jsonb_build_array(
            jsonb_build_object('rank', 1, 'teamId', pg_temp.info_id(1001 + 10 * $1)),
            jsonb_build_object('rank', 2, 'teamId', pg_temp.info_id(1002 + 10 * $1)),
            jsonb_build_object('rank', 3, 'teamId', pg_temp.info_id(1003 + 10 * $1))
          ), pg_temp.info_id(1), now())
      $sql$),
      (10, 'stage_group_confirmations delete', $sql$
        delete from public.stage_group_confirmations where stage_id = pg_temp.info_id(500 + $1)
      $sql$),
      (11, 'stage_group_manual_rankings insert', $sql$
        insert into public.stage_group_manual_rankings
          (tournament_id, stage_id, group_no, team_ids, basis, created_by, created_at)
        values (pg_temp.info_id(100 + $1), pg_temp.info_id(500 + $1), 1,
          array[pg_temp.info_id(1001 + 10 * $1), pg_temp.info_id(1002 + 10 * $1), pg_temp.info_id(1003 + 10 * $1)],
          jsonb_build_array(
            jsonb_build_array(pg_temp.info_id(1001 + 10 * $1), pg_temp.info_id(1002 + 10 * $1)),
            jsonb_build_array(pg_temp.info_id(1003 + 10 * $1))
          ), pg_temp.info_id(1), now())
      $sql$),
      (12, 'stage_group_manual_rankings update', $sql$
        update public.stage_group_manual_rankings
        set team_ids = array[team_ids[2], team_ids[1], team_ids[3]]
        where stage_id = pg_temp.info_id(500 + $1)
      $sql$),
      (13, 'stage_tie_resolutions insert', $sql$
        insert into public.stage_tie_resolutions
          (tournament_id, stage_id, group_no, scope, team_ids, team_set, method, created_by)
        select pg_temp.info_id(100 + $1), pg_temp.info_id(500 + $1), 1, 'group',
          tied_teams, tied_teams, 'lot', pg_temp.info_id(1)
        from (select array[pg_temp.info_id(1001 + 10 * $1), pg_temp.info_id(1002 + 10 * $1)] as tied_teams) as pair
      $sql$),
      (14, 'stage_advancement_overrides insert', $sql$
        insert into public.stage_advancement_overrides
          (tournament_id, stage_id, team_id, kind, replacement_team_id, created_by)
        values (pg_temp.info_id(100 + $1), pg_temp.info_id(500 + $1), pg_temp.info_id(1001 + 10 * $1),
          'withdrawn', pg_temp.info_id(1003 + 10 * $1), pg_temp.info_id(1))
      $sql$),
      (15, 'stage_advancement_overrides delete', $sql$
        delete from public.stage_advancement_overrides where stage_id = pg_temp.info_id(500 + $1)
      $sql$),
      (16, 'stage_entries update', $sql$
        update public.stage_entries set seed_in_stage = 4
        where stage_id = pg_temp.info_id(500 + $1) and team_id = pg_temp.info_id(1001 + 10 * $1)
      $sql$)
    ) as writes(position, label, statement) order by position
  loop
    return query select * from pg_temp.info_write(
      step.statement, fixture, expected_topics, test_label || ' ' || step.label);
  end loop;
end;
$$;

-- These three tables complete coverage for T3 and T5. Their writes need an
-- unlocked fixture because the T1 fixture is already published.
create function pg_temp.info_schedule_writes(fixture integer, test_label text)
returns setof text language plpgsql as $$
begin
  return query select * from pg_temp.info_write($sql$
    update public.event_days set end_minute = 1080 where id = pg_temp.info_id(300 + $1)
  $sql$, fixture, '{}', test_label || ' event_days update');
  return query select * from pg_temp.info_write($sql$
    update public.division_days set end_minute = 780 where division_id = pg_temp.info_id(200 + $1)
  $sql$, fixture, '{}', test_label || ' division_days update');
  return query select * from pg_temp.info_write($sql$
    delete from public.division_courts where division_id = pg_temp.info_id(200 + $1)
  $sql$, fixture, '{}', test_label || ' division_courts delete');
end;
$$;

-- T1: Reuse the published fixture's original state in T5.
savepoint published_writes;
select * from pg_temp.info_published_writes(1, array['pb181s2-tap-live'], 'T1');
rollback to savepoint published_writes;

-- T1b: Create independent rows, update each, then remove them in FK order.
create function pg_temp.info_unlocked_writes() returns setof text language plpgsql as $$
declare
  step record;
begin
  for step in
    select * from (values
      (1, 'event_days insert', $sql$
        insert into public.event_days (id, tournament_id, day_date, day_order, start_minute, end_minute)
        values (pg_temp.info_id(602), pg_temp.info_id(102), '2026-12-13', 2, 480, 1020)
      $sql$),
      (2, 'courts insert', $sql$
        insert into public.courts (id, tournament_id, court_no, name)
        values (pg_temp.info_id(603), pg_temp.info_id(102), 2, 'Court B')
      $sql$),
      (3, 'divisions insert', $sql$
        insert into public.divisions (id, tournament_id, name, division_order)
        values (pg_temp.info_id(601), pg_temp.info_id(102), 'Second division', 2)
      $sql$),
      (4, 'teams insert', $sql$
        insert into public.teams (id, tournament_id, division_id, name, team_no)
        values (pg_temp.info_id(604), pg_temp.info_id(102), pg_temp.info_id(601), 'Extra team', 1)
      $sql$),
      (5, 'division_days insert', $sql$
        insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no)
        values (pg_temp.info_id(102), pg_temp.info_id(601), pg_temp.info_id(602), 540, 720, 1)
      $sql$),
      (6, 'division_courts insert', $sql$
        insert into public.division_courts (tournament_id, division_id, court_id, court_no)
        values (pg_temp.info_id(102), pg_temp.info_id(601), pg_temp.info_id(603), 2)
      $sql$),
      (7, 'event_days update', $sql$
        update public.event_days set end_minute = 1080 where id = pg_temp.info_id(602)
      $sql$),
      (8, 'courts update', $sql$
        update public.courts set name = 'Court B updated' where id = pg_temp.info_id(603)
      $sql$),
      (9, 'divisions update', $sql$
        update public.divisions set name = 'Second division updated' where id = pg_temp.info_id(601)
      $sql$),
      (10, 'teams update', $sql$
        update public.teams set name = 'Extra team updated' where id = pg_temp.info_id(604)
      $sql$),
      (11, 'division_days update', $sql$
        update public.division_days set end_minute = 780 where division_id = pg_temp.info_id(601)
      $sql$),
      (12, 'division_courts update', $sql$
        update public.division_courts set court_id = pg_temp.info_id(402), court_no = 1
        where division_id = pg_temp.info_id(601)
      $sql$),
      (13, 'division_courts delete', $sql$
        delete from public.division_courts where division_id = pg_temp.info_id(601)
      $sql$),
      (14, 'division_days delete', $sql$
        delete from public.division_days where division_id = pg_temp.info_id(601)
      $sql$),
      (15, 'teams delete', $sql$
        delete from public.teams where id = pg_temp.info_id(604)
      $sql$),
      (16, 'courts delete', $sql$
        delete from public.courts where id = pg_temp.info_id(603)
      $sql$),
      (17, 'event_days delete', $sql$
        delete from public.event_days where id = pg_temp.info_id(602)
      $sql$),
      (18, 'divisions delete', $sql$
        delete from public.divisions where id = pg_temp.info_id(601)
      $sql$)
    ) as writes(position, label, statement) order by position
  loop
    return query select * from pg_temp.info_write(
      step.statement, 2, array['pb181s2-tap-unlocked'], 'T1b ' || step.label);
  end loop;
end;
$$;
select * from pg_temp.info_unlocked_writes();

-- T2: Statement-level deduplication and zero-row behavior.
select * from pg_temp.info_write($sql$
  update public.teams set name = name || ' updated'
  where id in (pg_temp.info_id(1011), pg_temp.info_id(1012))
$sql$, 1, array['pb181s2-tap-live'], 'T2 teams update of two rows', 2);
select * from pg_temp.info_write($sql$
  update public.teams set name = 'Missing team' where id = pg_temp.info_id(9999)
$sql$, 1, '{}', 'T2 teams update of zero rows', 0);

-- T3: The private draft permits writes on all fourteen tables.
select * from pg_temp.info_published_writes(3, '{}', 'T3');
select * from pg_temp.info_schedule_writes(3, 'T3');

-- T4: Tournament-level routing and watched columns.
select * from pg_temp.info_write($sql$
  update public.tournaments set name = 'New tournament name' where id = pg_temp.info_id(101)
$sql$, 1, array['pb181s2-tap-live'], 'T4 tournaments name');
select * from pg_temp.info_write($sql$
  update public.tournaments set venue = 'Main venue' where id = pg_temp.info_id(101)
$sql$, 1, array['pb181s2-tap-live'], 'T4 tournaments venue');
select * from pg_temp.info_write($sql$
  update public.tournaments set units = '{"host":["Host"]}' where id = pg_temp.info_id(101)
$sql$, 1, array['pb181s2-tap-live'], 'T4 tournaments units');
select * from pg_temp.info_write($sql$
  update public.tournaments set published_at = published_at - interval '1 minute'
  where id = pg_temp.info_id(101)
$sql$, 1, array['pb181s2-tap-live'], 'T4 tournaments published_at');
select * from pg_temp.info_write($sql$
  update public.tournaments set schedule_revision = schedule_revision + 1 where id = pg_temp.info_id(101)
$sql$, 1, '{}', 'T4 tournaments schedule_revision');
select throws_ok(
  $$update public.tournaments set court_sharing = 'sequential' where id = pg_temp.info_id(101)$$,
  '55000', 'tournament_published', 'T4 the schedule policy guard still protects a public tournament'
);
-- Bypass only the existing guard for this test so a real value change on a
-- public tournament can exercise the broadcast trigger independently.
alter table public.tournaments disable trigger tournaments_schedule_policy_guard;
select * from pg_temp.info_write($sql$
  update public.tournaments set court_sharing = 'sequential' where id = pg_temp.info_id(101)
$sql$, 1, '{}', 'T4 tournaments court_sharing');
alter table public.tournaments enable trigger tournaments_schedule_policy_guard;
select * from pg_temp.info_write($sql$
  update public.tournaments set listed_in_directory = not listed_in_directory where id = pg_temp.info_id(101)
$sql$, 1, '{}', 'T4 tournaments listed_in_directory');
select * from pg_temp.info_write($sql$
  update public.tournaments set name = name where id = pg_temp.info_id(101)
$sql$, 1, '{}', 'T4 tournaments same name');
select * from pg_temp.info_write($sql$
  update public.tournaments set is_public = false where id = pg_temp.info_id(101)
$sql$, 1, array['pb181s2-tap-live'], 'T4 tournaments unpublish uses the old topic');
select * from pg_temp.info_write($sql$
  update public.tournaments set is_public = true where id = pg_temp.info_id(101)
$sql$, 1, array['pb181s2-tap-live'], 'T4 tournaments publish uses the new topic');

create function pg_temp.info_rename_as_owner() returns void language plpgsql as $$
declare
  result text;
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', pg_temp.info_id(1)::text, true);
  perform pg_catalog.set_config('request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', pg_temp.info_id(1), 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  result := public.rename_tournament_slug_v1(pg_temp.info_id(101), 'pb181s2-tap-renamed');
  execute 'reset role';
  if result is distinct from 'ok' then
    raise exception 'rename_tournament_slug_v1 returned %', result;
  end if;
end;
$$;
select * from pg_temp.info_write($sql$
  select pg_temp.info_rename_as_owner()
$sql$, 1, array['pb181s2-tap-live', 'pb181s2-tap-renamed'], 'T4 owner renames the code via RPC');
select * from pg_temp.info_write($sql$
  update public.tournaments set name = 'Private tournament renamed' where id = pg_temp.info_id(103)
$sql$, 3, '{}', 'T4 private tournaments name');

-- T5: Inject a real exception in the shared sender. All fifteen tables
-- must retain each write even though every attempted send raises a warning.
savepoint failing_wrapper;
create or replace function private.public_board_send_v1(topic text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  raise exception 'injected broadcast failure';
end;
$$;
select throws_ok(
  $$select private.public_board_send_v1('board:pb181s2-tap-renamed')$$,
  'P0001', 'injected broadcast failure', 'T5 the sender stub raises'
);
select * from pg_temp.info_published_writes(1, '{}', 'T5');
select * from pg_temp.info_schedule_writes(2, 'T5');
select * from pg_temp.info_write($sql$
  update public.tournaments set name = 'Tournament write survives' where id = pg_temp.info_id(101)
$sql$, 1, '{}', 'T5 tournaments name');
rollback to savepoint failing_wrapper;
select is(
  (select pg_catalog.strpos(prosrc, 'injected broadcast failure') from pg_catalog.pg_proc
   where oid = 'private.public_board_send_v1(text)'::regprocedure),
  0, 'T5 the real sender is restored'
);

-- T6: Verify the function is internal and every trigger has the expected
-- relation, name, event, timing, level, transition tables and enabled state.
select is(
  (select pg_catalog.string_agg(
     case when acl.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(acl.grantee)::text end
       || ':' || acl.privilege_type || ':' || acl.is_grantable::text, ',' order by acl.grantee, acl.privilege_type)
   from pg_catalog.pg_proc as proc cross join lateral pg_catalog.aclexplode(proc.proacl) as acl
   where proc.oid = 'private.notify_public_board_tournament()'::regprocedure),
  'postgres:EXECUTE:false', 'T6 the tournament notification function grants EXECUTE to its owner only'
);
select ok(not pg_catalog.has_function_privilege(role_name, 'private.notify_public_board_tournament()', 'EXECUTE'),
  'T6 ' || role_name || ' cannot execute the tournament notification function')
from (values ('anon'), ('authenticated'), ('service_role')) as roles(role_name);
select is(pg_catalog.pg_get_userbyid(proowner), 'postgres'::name, 'T6 function owner is postgres'),
  ok(prosecdef, 'T6 function uses SECURITY DEFINER'),
  is(proconfig, array['search_path=""'], 'T6 function uses an empty search_path')
from pg_catalog.pg_proc where oid = 'private.notify_public_board_tournament()'::regprocedure;

select is(
  (select count(*) from pg_catalog.pg_trigger
   where not tgisinternal and tgname like '%\_notify\_public\_board\_%'
     and tgrelid not in ('public.matches'::regclass, 'public.stages'::regclass)),
  43::bigint, 'T6 exactly 43 S2 triggers'
);
with child_tables(table_name) as (
  values ('announcements'), ('teams'), ('divisions'), ('event_days'), ('courts'),
         ('division_days'), ('division_courts'), ('division_award_settings'), ('tournament_rules'),
         ('stage_entries'), ('stage_tie_resolutions'), ('stage_advancement_overrides'),
         ('stage_group_confirmations'), ('stage_group_manual_rankings')
), child_events(event_name, trigger_type, old_table, new_table) as (
  -- tgtype: INSERT=4, DELETE=8, UPDATE=16; ROW adds 1 and BEFORE adds 2.
  values ('insert', 4, null, 'new_rows'), ('update', 16, 'old_rows', 'new_rows'),
         ('delete', 8, 'old_rows', null)
), expected as (
  select table_name, table_name || '_notify_public_board_' || event_name as trigger_name,
    trigger_type, old_table, new_table, 'private.notify_public_board()'::regprocedure as function_id
  from child_tables cross join child_events
  union all
  select 'tournaments', 'tournaments_notify_public_board_update', 17, null, null,
    'private.notify_public_board_tournament()'::regprocedure
)
select is(
  row(t.tgtype::integer, t.tgoldtable::text, t.tgnewtable::text, t.tgfoid::regprocedure,
      t.tgenabled::text, t.tgisinternal, t.tgqual is not null)::text,
  row(e.trigger_type, e.old_table, e.new_table, e.function_id, 'O'::text,
      false, e.table_name = 'tournaments')::text,
  'T6 trigger ' || e.trigger_name
)
from expected as e
left join pg_catalog.pg_trigger as t
  on t.tgrelid = pg_catalog.format('public.%I', e.table_name)::regclass and t.tgname = e.trigger_name
order by e.trigger_name;

select is(
  (select array_agg(a.attname::text order by columns.ordinality)
   from pg_catalog.pg_trigger as t
   cross join lateral unnest(t.tgattr) with ordinality as columns(attnum, ordinality)
   join pg_catalog.pg_attribute as a on a.attrelid = t.tgrelid and a.attnum = columns.attnum
   where t.tgrelid = 'public.tournaments'::regclass
     and t.tgname = 'tournaments_notify_public_board_update'),
  array['name', 'venue', 'units', 'is_public', 'public_slug', 'published_at'],
  'T6 the tournament trigger watches exactly the six specified columns'
);

select is(
  (select count(*) from pg_catalog.pg_policies
   where schemaname = 'realtime' and tablename = 'messages' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')),
  0::bigint, 'T6 realtime.messages has no write policy'
);

create function pg_temp.info_client_send(client_role text) returns void language plpgsql as $$
begin
  perform pg_catalog.set_config('realtime.topic', 'board:pb181s2-tap-renamed', true);
  execute pg_catalog.format('set local role %I', client_role);
  insert into realtime.messages (topic, extension, event, payload, private)
  values ('board:pb181s2-tap-renamed', 'broadcast', 'changed', '{}'::jsonb, true);
end;
$$;
select throws_ok(
  $$select pg_temp.info_client_send('anon')$$, '42501', null, 'T6 anon cannot insert a broadcast'
);
select throws_ok(
  $$select pg_temp.info_client_send('authenticated')$$, '42501', null, 'T6 authenticated cannot insert a broadcast'
);

select * from finish();
rollback;
