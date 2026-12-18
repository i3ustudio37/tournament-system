begin;
select no_plan();

create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object(
      'sub', p_user_id::text, 'role', 'authenticated'
    )::text,
    true
  );
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;

create function pg_temp.valid_swiss_rows(
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid,
  p_round integer
)
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'tournament_id', p_tournament_id,
      'division_id', p_division_id,
      'stage_id', p_stage_id,
      'match_key', 'swiss:r' || p_round::text || ':m1',
      'round_no', p_round,
      'group_no', null,
      'team_a_id', '60000000-0000-4000-8000-00000000d001',
      'team_b_id', '60000000-0000-4000-8000-00000000d002',
      'court_no', 1,
      'scheduled_at', '2026-09-25T10:00:00+08:00',
      'exact_time', true,
      'conditional', false,
      'match_no', 3
    ),
    pg_catalog.jsonb_build_object(
      'tournament_id', p_tournament_id,
      'division_id', p_division_id,
      'stage_id', p_stage_id,
      'match_key', 'swiss:r' || p_round::text || ':m2',
      'round_no', p_round,
      'group_no', null,
      'team_a_id', '60000000-0000-4000-8000-00000000d003',
      'team_b_id', '60000000-0000-4000-8000-00000000d004',
      'court_no', 2,
      'scheduled_at', '2026-09-25T10:00:00+08:00',
      'exact_time', true,
      'conditional', false,
      'match_no', 4
    )
  );
$$;

create temporary table rpc_results (
  case_name text primary key,
  result jsonb not null
);
grant insert on pg_temp.rpc_results to authenticated;

create function pg_temp.call_swiss_round(
  p_case_name text,
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid,
  p_expected_revision bigint,
  p_rows jsonb
)
returns void language plpgsql volatile set search_path = '' as $$
declare
  result jsonb;
begin
  result := public.persist_swiss_round_v1(
    p_tournament_id,
    p_division_id,
    p_stage_id,
    p_expected_revision,
    p_rows
  );
  insert into pg_temp.rpc_results(case_name, result)
  values (p_case_name, result);
end;
$$;

create temporary table fixture_snapshots (
  case_name text primary key,
  target_revision bigint not null,
  tournaments jsonb not null,
  stages jsonb not null,
  teams jsonb not null,
  entries jsonb not null,
  matches jsonb not null
);

create function pg_temp.capture_fixture_state(p_case_name text)
returns void language sql volatile set search_path = '' as $$
  insert into pg_temp.fixture_snapshots(
    case_name, target_revision, tournaments, stages, teams, entries, matches
  )
  select
    p_case_name,
    (select tournament.schedule_revision
     from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000d001'),
    coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(tournament) order by tournament.id)
      from public.tournaments as tournament
      where tournament.id in (
        '10000000-0000-4000-8000-00000000d001',
        '10000000-0000-4000-8000-00000000d002'
      )
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(stage) order by stage.id)
      from public.stages as stage
      where stage.tournament_id in (
        '10000000-0000-4000-8000-00000000d001',
        '10000000-0000-4000-8000-00000000d002'
      )
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(team) order by team.id)
      from public.teams as team
      where team.tournament_id in (
        '10000000-0000-4000-8000-00000000d001',
        '10000000-0000-4000-8000-00000000d002'
      )
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry) order by entry.stage_id, entry.team_id)
      from public.stage_entries as entry
      where entry.tournament_id in (
        '10000000-0000-4000-8000-00000000d001',
        '10000000-0000-4000-8000-00000000d002'
      )
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match) order by match.id)
      from public.matches as match
      where match.tournament_id in (
        '10000000-0000-4000-8000-00000000d001',
        '10000000-0000-4000-8000-00000000d002'
      )
    ), '[]'::jsonb);
$$;

create function pg_temp.fixture_state_unchanged(p_case_name text)
returns boolean language sql stable set search_path = '' as $$
  select snapshot.target_revision = (
      select tournament.schedule_revision
      from public.tournaments as tournament
      where tournament.id = '10000000-0000-4000-8000-00000000d001'
    )
    and snapshot.tournaments = coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(tournament) order by tournament.id)
      from public.tournaments as tournament
      where tournament.id in (
        '10000000-0000-4000-8000-00000000d001',
        '10000000-0000-4000-8000-00000000d002'
      )
    ), '[]'::jsonb)
    and snapshot.matches = coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match) order by match.id)
      from public.matches as match
      where match.tournament_id in (
        '10000000-0000-4000-8000-00000000d001',
        '10000000-0000-4000-8000-00000000d002'
      )
    ), '[]'::jsonb)
    and snapshot.stages = coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(stage) order by stage.id)
      from public.stages as stage
      where stage.tournament_id in (
        '10000000-0000-4000-8000-00000000d001',
        '10000000-0000-4000-8000-00000000d002'
      )
    ), '[]'::jsonb)
    and snapshot.teams = coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(team) order by team.id)
      from public.teams as team
      where team.tournament_id in (
        '10000000-0000-4000-8000-00000000d001',
        '10000000-0000-4000-8000-00000000d002'
      )
    ), '[]'::jsonb)
    and snapshot.entries = coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry) order by entry.stage_id, entry.team_id)
      from public.stage_entries as entry
      where entry.tournament_id in (
        '10000000-0000-4000-8000-00000000d001',
        '10000000-0000-4000-8000-00000000d002'
      )
    ), '[]'::jsonb)
  from pg_temp.fixture_snapshots as snapshot
  where snapshot.case_name = p_case_name;
$$;

select ok(
  pg_catalog.has_function_privilege(
    'authenticated',
    'public.persist_swiss_round_v1(uuid,uuid,uuid,bigint,jsonb)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon',
    'public.persist_swiss_round_v1(uuid,uuid,uuid,bigint,jsonb)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role',
    'public.persist_swiss_round_v1(uuid,uuid,uuid,bigint,jsonb)',
    'EXECUTE'
  )
  and not exists (
    select 1
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where procedure.oid =
      'public.persist_swiss_round_v1(uuid,uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure
      and privilege.grantee = 0
      and privilege.privilege_type = 'EXECUTE'
  ),
  'only authenticated has EXECUTE on the Swiss round RPC'
);

select ok(
  procedure.provolatile = 'v'
  and procedure.prosecdef
  and pg_catalog.pg_get_function_result(procedure.oid) = 'jsonb'
  and (
    select pg_catalog.count(*) = 1
      and pg_catalog.min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(
      coalesce(procedure.proconfig, array[]::text[])
    )
    where option_name = 'search_path'
  ),
  'the Swiss round RPC is VOLATILE SECURITY DEFINER with an empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'public.persist_swiss_round_v1(uuid,uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000d001', 'swiss-owner@example.test'),
  ('00000000-0000-4000-8000-00000000d002', 'swiss-intruder@example.test');

insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-00000000d001', '00000000-0000-4000-8000-00000000d001', 'Swiss CAS', 'swiss-cas'),
  ('10000000-0000-4000-8000-00000000d002', '00000000-0000-4000-8000-00000000d001', 'Swiss other tournament', 'swiss-other');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('20000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', 'Target', 1),
  ('20000000-0000-4000-8000-00000000d002', '10000000-0000-4000-8000-00000000d001', 'Sibling', 2),
  ('20000000-0000-4000-8000-00000000d003', '10000000-0000-4000-8000-00000000d002', 'Foreign', 1);

insert into public.courts (id, tournament_id, court_no) values
  ('80000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', 1),
  ('80000000-0000-4000-8000-00000000d002', '10000000-0000-4000-8000-00000000d001', 2);

insert into public.event_days (
  id, tournament_id, day_date, day_order, start_minute, end_minute
) values (
  '90000000-0000-4000-8000-00000000d001',
  '10000000-0000-4000-8000-00000000d001',
  '2026-09-25', 1, 540, 630
);

insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  ('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '80000000-0000-4000-8000-00000000d001', 1),
  ('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '80000000-0000-4000-8000-00000000d002', 2);

insert into public.division_days (tournament_id, division_id, event_day_id)
values (
  '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001',
  '90000000-0000-4000-8000-00000000d001'
);

insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 1, 'Swiss target', 'swiss', '{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000d002', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 2, 'Round robin', 'round_robin', '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000d003', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d002', 1, 'Sibling Swiss', 'swiss', '{"format":"swiss","roundCount":3}'),
  ('50000000-0000-4000-8000-00000000d004', '10000000-0000-4000-8000-00000000d002', '20000000-0000-4000-8000-00000000d003', 1, 'Foreign Swiss', 'swiss', '{"format":"swiss","roundCount":3}');

insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('60000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'A', 1),
  ('60000000-0000-4000-8000-00000000d002', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'B', 2),
  ('60000000-0000-4000-8000-00000000d003', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'C', 3),
  ('60000000-0000-4000-8000-00000000d004', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'D', 4);

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, score_a, score_b, court_no, scheduled_at, status, match_no
) values
  ('70000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 'swiss:r1:m1', 1,
   '60000000-0000-4000-8000-00000000d001', '60000000-0000-4000-8000-00000000d004', 13, 5, 1, '2026-09-25T09:00:00+08:00', 'done', 1),
  ('70000000-0000-4000-8000-00000000d002', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 'swiss:r1:m2', 1,
   '60000000-0000-4000-8000-00000000d002', '60000000-0000-4000-8000-00000000d003', 13, 8, 2, '2026-09-25T09:00:00+08:00', 'done', 2);

-- S11a-2 deliberately blocks Swiss pairing while unpublished. Keep this
-- assertion before the published fixture setup so that precondition remains
-- covered without weakening the original Swiss validation cases.
select pg_temp.capture_fixture_state('not-published');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'not-published', '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_temp.valid_swiss_rows(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001', 2
  )
);
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'not-published'),
  'not_published', 'an unpublished tournament cannot persist a Swiss round'
);
select ok(
  pg_temp.fixture_state_unchanged('not-published'),
  'the unpublished Swiss rejection changes no data or revision'
);

-- This legacy S7a fixture exercises Swiss pairing against the post-S11a-2
-- contract. Simulate the publish state while bypassing publication triggers,
-- then immediately restore normal triggers before continuing the tests.
set session_replication_role = replica;
update public.tournaments
set published_at = pg_catalog.now(), is_public = true
where id = '10000000-0000-4000-8000-00000000d001';
set session_replication_role = origin;

-- Not-found responses deliberately collapse all invalid scope combinations.
select pg_temp.capture_fixture_state('other-division-stage');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'other-division-stage', '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d003',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'other-division-stage'), 'not_found', 'a stage in another division returns the generic not-found code');
select ok(pg_temp.fixture_state_unchanged('other-division-stage'), 'the other-division rejection changes no data or revision');

select pg_temp.capture_fixture_state('other-tournament-stage');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'other-tournament-stage', '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d004',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'other-tournament-stage'), 'not_found', 'a stage in another tournament returns the generic not-found code');
select ok(pg_temp.fixture_state_unchanged('other-tournament-stage'), 'the other-tournament rejection changes no data or revision');

select pg_temp.capture_fixture_state('missing-stage');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'missing-stage', '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d099',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'missing-stage'), 'not_found', 'a nonexistent stage returns the generic not-found code');
select ok(pg_temp.fixture_state_unchanged('missing-stage'), 'the missing-stage rejection changes no data or revision');

select pg_temp.capture_fixture_state('wrong-division-id');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'wrong-division-id', '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d002', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d002', '50000000-0000-4000-8000-00000000d001', 2)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'wrong-division-id'), 'not_found', 'a mismatched division argument returns the generic not-found code');
select ok(pg_temp.fixture_state_unchanged('wrong-division-id'), 'the mismatched-division rejection changes no data or revision');

select pg_temp.capture_fixture_state('non-swiss');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'non-swiss', '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d002',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d002', 2)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'non-swiss'), 'not_swiss', 'a non-Swiss stage is rejected');
select ok(pg_temp.fixture_state_unchanged('non-swiss'), 'the non-Swiss rejection changes no data or revision');

select pg_temp.capture_fixture_state('stale-non-swiss');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'stale-non-swiss', '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d002',
  (select schedule_revision - 1 from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'stale-non-swiss'), 'not_swiss', 'the approved format check precedes the stale-revision check');
select ok(pg_temp.fixture_state_unchanged('stale-non-swiss'), 'the stale non-Swiss rejection changes no data or revision');

select pg_temp.capture_fixture_state('not-owner');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d002');
set local role authenticated;
select pg_temp.call_swiss_round(
  'not-owner', '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  null,
  pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'not-owner'), 'not_found', 'a non-owner receives the same generic not-found code');
select ok(pg_temp.fixture_state_unchanged('not-owner'), 'the non-owner rejection changes no data or revision');

-- A transaction-local marker makes another +1 result ambiguous, so the RPC fails closed.
select pg_temp.capture_fixture_state('existing-marker');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_catalog.set_config('private.schedule_revision_markers', '10000000-0000-4000-8000-00000000d001', true);
select pg_temp.call_swiss_round(
  'existing-marker', '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'existing-marker'), 'invalid_transaction_state', 'a pre-existing revision marker is rejected');
select ok(pg_temp.fixture_state_unchanged('existing-marker'), 'the marker rejection changes no data or revision');

-- The database repeats the planner's completion rule before insert.
select pg_catalog.set_config('request.jwt.claim.sub', '', true);
select pg_catalog.set_config('request.jwt.claims', '{}', true);
select pg_catalog.set_config('private.schedule_revision_markers', '', true);
update public.matches
set score_a = null, score_b = null, status = 'pending'
where id = '70000000-0000-4000-8000-00000000d001';
select pg_temp.capture_fixture_state('previous-incomplete');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'previous-incomplete', '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'previous-incomplete'), 'previous_round_incomplete', 'an unfinished prior Swiss match is rejected');
select ok(pg_temp.fixture_state_unchanged('previous-incomplete'), 'the incomplete-round rejection changes no data or revision');

select pg_catalog.set_config('private.schedule_revision_markers', '', true);
update public.matches
set score_a = 13, score_b = 5, status = 'done'
where id = '70000000-0000-4000-8000-00000000d001';

-- Closed row shape: missing, extra, wrongly typed, repeated, wrong-round, or wrong-scope rows.
select pg_temp.capture_fixture_state('missing-key');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'missing-key', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  (select pg_catalog.jsonb_agg(item.value - 'exact_time' order by item.ordinality)
   from pg_catalog.jsonb_array_elements(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2)) with ordinality as item(value, ordinality))
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'missing-key'), 'invalid_payload', 'a row missing an allowlisted key is rejected');
select ok(pg_temp.fixture_state_unchanged('missing-key'), 'the missing-key rejection changes no data or revision');

select pg_temp.capture_fixture_state('court-without-time');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'court-without-time', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  (select pg_catalog.jsonb_agg(pg_catalog.jsonb_set(item.value, '{scheduled_at}', 'null'::jsonb) order by item.ordinality)
   from pg_catalog.jsonb_array_elements(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2)) with ordinality as item(value, ordinality))
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'court-without-time'), 'invalid_payload', 'a row with a court but no time is rejected');
select ok(pg_temp.fixture_state_unchanged('court-without-time'), 'the court-without-time rejection changes no data or revision');

select pg_temp.capture_fixture_state('time-without-court');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'time-without-court', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  (select pg_catalog.jsonb_agg(pg_catalog.jsonb_set(item.value, '{court_no}', 'null'::jsonb) order by item.ordinality)
   from pg_catalog.jsonb_array_elements(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2)) with ordinality as item(value, ordinality))
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'time-without-court'), 'invalid_payload', 'a row with a time but no court is rejected');
select ok(pg_temp.fixture_state_unchanged('time-without-court'), 'the time-without-court rejection changes no data or revision');

select pg_temp.capture_fixture_state('extra-key');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'extra-key', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_catalog.jsonb_set(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2), '{0,extra}', 'true'::jsonb, true)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'extra-key'), 'invalid_payload', 'a row with an extra key is rejected');
select ok(pg_temp.fixture_state_unchanged('extra-key'), 'the extra-key rejection changes no data or revision');

select pg_temp.capture_fixture_state('wrong-type');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'wrong-type', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_catalog.jsonb_set(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2), '{0,exact_time}', '1'::jsonb)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'wrong-type'), 'invalid_payload', 'a row with a value of the wrong JSON type is rejected');
select ok(pg_temp.fixture_state_unchanged('wrong-type'), 'the wrong-type rejection changes no data or revision');

select pg_temp.capture_fixture_state('duplicate-payload-key');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'duplicate-payload-key', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2)
    || pg_catalog.jsonb_build_array(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2) -> 0)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'duplicate-payload-key'), 'invalid_payload', 'duplicate keys in p_rows are rejected');
select ok(pg_temp.fixture_state_unchanged('duplicate-payload-key'), 'the duplicate-payload rejection changes no data or revision');

select pg_temp.capture_fixture_state('non-next-round');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'non-next-round', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 3)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'non-next-round'), 'invalid_payload', 'a key outside the next round is rejected');
select ok(pg_temp.fixture_state_unchanged('non-next-round'), 'the non-next-round rejection changes no data or revision');

select pg_temp.capture_fixture_state('invalid-key-format');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'invalid-key-format', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_catalog.jsonb_set(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2), '{0,match_key}', '"swiss:r2:x1"'::jsonb)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'invalid-key-format'), 'invalid_payload', 'a key outside the Swiss grammar is rejected');
select ok(pg_temp.fixture_state_unchanged('invalid-key-format'), 'the malformed-key rejection changes no data or revision');

select pg_temp.capture_fixture_state('row-stage-mismatch');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'row-stage-mismatch', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_catalog.jsonb_set(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2), '{0,stage_id}', '"50000000-0000-4000-8000-00000000d003"'::jsonb)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'row-stage-mismatch'), 'invalid_payload', 'a row whose stage_id differs from the RPC argument is rejected');
select ok(pg_temp.fixture_state_unchanged('row-stage-mismatch'), 'the row-stage mismatch rejection changes no data or revision');

select pg_temp.capture_fixture_state('row-division-mismatch');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'row-division-mismatch', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_catalog.jsonb_set(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2), '{0,division_id}', '"20000000-0000-4000-8000-00000000d002"'::jsonb)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'row-division-mismatch'), 'invalid_payload', 'a row with a mismatched division_id is rejected');
select ok(pg_temp.fixture_state_unchanged('row-division-mismatch'), 'the row-division mismatch rejection changes no data or revision');

select pg_temp.capture_fixture_state('row-tournament-mismatch');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'row-tournament-mismatch', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_catalog.jsonb_set(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2), '{0,tournament_id}', '"10000000-0000-4000-8000-00000000d002"'::jsonb)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'row-tournament-mismatch'), 'invalid_payload', 'a row with a mismatched tournament_id is rejected');
select ok(pg_temp.fixture_state_unchanged('row-tournament-mismatch'), 'the row-tournament mismatch rejection changes no data or revision');

select pg_temp.capture_fixture_state('row-team-scope-mismatch');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'row-team-scope-mismatch', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_catalog.jsonb_set(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2), '{0,team_a_id}', '"60000000-0000-4000-8000-00000000d099"'::jsonb)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'row-team-scope-mismatch'), 'invalid_payload', 'a row cannot reference a team outside its tournament and division');
select ok(pg_temp.fixture_state_unchanged('row-team-scope-mismatch'), 'the team-scope rejection changes no data or revision');

select pg_temp.capture_fixture_state('same-row-team');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'same-row-team', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_catalog.jsonb_set(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2), '{0,team_b_id}', '"60000000-0000-4000-8000-00000000d001"'::jsonb)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'same-row-team'), 'invalid_payload', 'one team cannot occupy both sides of a match');
select ok(pg_temp.fixture_state_unchanged('same-row-team'), 'the duplicate-team rejection changes no data or revision');

-- This fixture has no reserved rows. Legacy inserts must also cover the
-- complete active field exactly once.
select pg_temp.capture_fixture_state(name)
from (values ('duplicate-round-team'), ('short-round')) as cases(name);
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(cases.name, scope.tournament_id, scope.division_id, scope.stage_id,
  (select schedule_revision from public.tournaments where id = scope.tournament_id), cases.rows)
from (values ('10000000-0000-4000-8000-00000000d001'::uuid,
  '20000000-0000-4000-8000-00000000d001'::uuid, '50000000-0000-4000-8000-00000000d001'::uuid))
  as scope(tournament_id, division_id, stage_id)
cross join lateral (select pg_temp.valid_swiss_rows(scope.tournament_id, scope.division_id, scope.stage_id, 2) as rows) as valid
cross join lateral (values
  ('duplicate-round-team', pg_catalog.jsonb_set(valid.rows, '{1,team_a_id}', valid.rows #> '{0,team_a_id}')),
  ('short-round', valid.rows - 1)
) as cases(name, rows);
reset role;
select is(result ->> 'code', 'invalid_payload', 'legacy insert rejects ' || case_name)
from pg_temp.rpc_results where case_name in ('duplicate-round-team', 'short-round') order by case_name;
select ok(pg_temp.fixture_state_unchanged(case_name), 'legacy rejection writes nothing for ' || case_name)
from pg_temp.rpc_results where case_name in ('duplicate-round-team', 'short-round') order by case_name;

select pg_temp.capture_fixture_state('unallocated-court');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'unallocated-court', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_catalog.jsonb_set(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2), '{0,court_no}', '3'::jsonb)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'unallocated-court'), 'invalid_payload', 'a match cannot use a court not allocated to its division');
select ok(pg_temp.fixture_state_unchanged('unallocated-court'), 'the court-allocation rejection changes no data or revision');

select pg_temp.capture_fixture_state('invalid-time-format');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'invalid-time-format', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_catalog.jsonb_set(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2), '{0,scheduled_at}', '"2026-09-25 10:00:00"'::jsonb)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'invalid-time-format'), 'invalid_payload', 'scheduled_at must use an explicit ISO timestamp and timezone');
select ok(pg_temp.fixture_state_unchanged('invalid-time-format'), 'the invalid-time rejection changes no data or revision');

select pg_temp.capture_fixture_state('time-outside-allocation');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'time-outside-allocation', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_catalog.jsonb_set(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2), '{0,scheduled_at}', '"2026-09-25T11:00:00+08:00"'::jsonb)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'time-outside-allocation'), 'invalid_payload', 'scheduled_at must fall within an allocated division day');
select ok(pg_temp.fixture_state_unchanged('time-outside-allocation'), 'the time-allocation rejection changes no data or revision');

select pg_temp.capture_fixture_state('row-count-limit');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'row-count-limit', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  (select pg_catalog.jsonb_agg('null'::jsonb) from pg_catalog.generate_series(1, 20001))
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'row-count-limit'), 'invalid_payload', 'the row-count cap is enforced before walking hostile payload entries');
select ok(pg_temp.fixture_state_unchanged('row-count-limit'), 'the row-count rejection changes no data or revision');

-- An authenticated caller without ownership cannot distinguish invalid IDs.
select pg_temp.capture_fixture_state('not-found-by-revision');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'not-found-by-revision', '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision - 1 from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'not-found-by-revision'), 'stale_revision', 'an older revision is rejected');
select ok(pg_temp.fixture_state_unchanged('not-found-by-revision'), 'the stale-revision rejection changes no data or revision');

-- Successful insert-only write consumes exactly one revision.
select pg_temp.capture_fixture_state('success');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'success', '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2)
);
reset role;

select is(
  (select result from pg_temp.rpc_results where case_name = 'success'),
  pg_catalog.jsonb_build_object(
    'version', 1, 'ok', true,
    'revision', (select target_revision + 1 from pg_temp.fixture_snapshots where case_name = 'success'),
    'inserted', 2
  ),
  'success returns the exact response and increments schedule_revision once'
);
select is(
  (select pg_catalog.count(*)::integer from public.matches
   where stage_id = '50000000-0000-4000-8000-00000000d001'
     and match_key in ('swiss:r2:m1', 'swiss:r2:m2')),
  2,
  'success inserts only the requested next-round matches'
);
select is(
  (select pg_catalog.count(*)::integer from public.matches
   where stage_id = '50000000-0000-4000-8000-00000000d001'),
  4,
  'success preserves the previous round and appends rows without updating or deleting'
);

-- Finish the inserted round so the duplicate-key rejection is reached after
-- the same completion gate used by the real action.
select pg_catalog.set_config('request.jwt.claim.sub', '', true);
select pg_catalog.set_config('request.jwt.claims', '{}', true);
select pg_catalog.set_config('private.schedule_revision_markers', '', true);
update public.matches
set score_a = 13, score_b = 8, status = 'done'
where stage_id = '50000000-0000-4000-8000-00000000d001'
  and match_key in ('swiss:r2:m1', 'swiss:r2:m2');

-- Existing keys are rejected even when their round is no longer the next one.
select pg_temp.capture_fixture_state('existing-key');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'existing-key', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_catalog.jsonb_build_array(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 2) -> 0)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'existing-key'), 'invalid_payload', 'a match_key already present in the stage is rejected');
select ok(pg_temp.fixture_state_unchanged('existing-key'), 'the existing-key rejection changes no data or revision');

-- Stale is returned before payload validation and remains a closed response.
select pg_temp.capture_fixture_state('stale-after-success');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'stale-after-success', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision - 1 from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 3)
);
reset role;
select is(
  (select result from pg_temp.rpc_results where case_name = 'stale-after-success'),
  '{"version":1,"ok":false,"code":"stale_revision"}'::jsonb,
  'stale_revision returns the exact closed error shape'
);
select ok(pg_temp.fixture_state_unchanged('stale-after-success'), 'the post-success stale rejection changes no data or revision');

-- The RPC also enforces the Swiss stage's configured round limit for direct callers.
select pg_catalog.set_config('request.jwt.claim.sub', '', true);
select pg_catalog.set_config('request.jwt.claims', '{}', true);
select pg_catalog.set_config('private.schedule_revision_markers', '', true);
-- Fixture-only: bypass the stage graph lock (it correctly refuses config edits
-- once matches exist) so the RPC's own round-limit check can be exercised.
set local session_replication_role = replica;
update public.stages
set config = pg_catalog.jsonb_set(config, '{roundCount}', '2'::jsonb)
where id = '50000000-0000-4000-8000-00000000d001';
set local session_replication_role = origin;
select pg_temp.capture_fixture_state('configured-round-limit');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.call_swiss_round(
  'configured-round-limit', '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'),
  pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 3)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'configured-round-limit'), 'invalid_payload', 'a direct RPC call cannot exceed the Swiss stage roundCount');
select ok(pg_temp.fixture_state_unchanged('configured-round-limit'), 'the configured-round-limit rejection changes no data or revision');

-- Anon is denied at the EXECUTE boundary, independently of the RPC owner check.
select pg_temp.capture_fixture_state('anon');
set local role anon;
select throws_ok(
  $query$select public.persist_swiss_round_v1(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    0,
    '[]'::jsonb
  )$query$,
  '42501',
  'permission denied for function persist_swiss_round_v1',
  'anon cannot execute the Swiss round RPC'
);
reset role;
select ok(pg_temp.fixture_state_unchanged('anon'), 'the anon permission rejection changes no data or revision');

select * from finish();
rollback;
