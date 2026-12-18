begin;
select no_plan();

-- M5 (20261008090000_division_day_windows): up to 4 windows per division per
-- event day (#3). Run ONLY through scripts/pgtap-rollback-run.sh; while the
-- shared local DB does not have M5 yet, pass the migration first:
--
--   scripts/pgtap-rollback-run.sh \
--     supabase/migrations/20261008090000_division_day_windows.sql \
--     supabase/tests/division_day_windows_test.sql
--
-- Fixture: T1 (unpublished) has days D1 2026-10-10 and D2 2026-10-11, both
-- 08:00-20:00, courts 1 and 2, divisions A and B. T2 (published at the end of
-- setup) has one day D3 and a Swiss division S with two windows.
-- The whole transaction rolls back, so deferred checks are forced with
-- `set constraints all immediate` wherever a commit would run them.

create function pg_temp.begin_request(p_user_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text,
    true
  );
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;
grant execute on function pg_temp.begin_request(uuid) to authenticated;

create temporary table rpc_results (
  case_name text primary key,
  result jsonb not null
);
grant insert, select on pg_temp.rpc_results to authenticated;

-- replace_division_resources on T1 with courts 1 and 2, at the current revision.
create function pg_temp.call_replace(p_case_name text, p_division_id uuid, p_windows jsonb)
returns void
language plpgsql
volatile
set search_path = ''
as $$
begin
  insert into pg_temp.rpc_results(case_name, result)
  values (
    p_case_name,
    public.replace_division_resources(
      'd5100000-0000-4000-8000-000000000001',
      p_division_id,
      (select tournament.schedule_revision from public.tournaments as tournament
       where tournament.id = 'd5100000-0000-4000-8000-000000000001'),
      array['d5400000-0000-4000-8000-000000000001', 'd5400000-0000-4000-8000-000000000002']::uuid[],
      p_windows
    )
  );
end;
$$;
grant execute on function pg_temp.call_replace(text, uuid, jsonb) to authenticated;

create function pg_temp.call_persist(p_case_name text, p_tournament_id uuid, p_payload jsonb)
returns void
language plpgsql
volatile
set search_path = ''
as $$
begin
  insert into pg_temp.rpc_results(case_name, result)
  values (
    p_case_name,
    public.persist_tournament_schedule(
      p_tournament_id,
      (select tournament.schedule_revision from public.tournaments as tournament
       where tournament.id = p_tournament_id),
      p_payload
    )
  );
end;
$$;
grant execute on function pg_temp.call_persist(text, uuid, jsonb) to authenticated;

create function pg_temp.call_adjust(p_case_name text, p_match_id uuid, p_court_no integer, p_at timestamptz)
returns void
language plpgsql
volatile
set search_path = ''
as $$
begin
  insert into pg_temp.rpc_results(case_name, result)
  values (
    p_case_name,
    public.adjust_match_v1(
      'd5100000-0000-4000-8000-000000000001',
      'd5200000-0000-4000-8000-000000000001',
      p_match_id,
      (select tournament.schedule_revision from public.tournaments as tournament
       where tournament.id = 'd5100000-0000-4000-8000-000000000001'),
      p_court_no, p_at, true
    )
  );
end;
$$;
grant execute on function pg_temp.call_adjust(text, uuid, integer, timestamptz) to authenticated;

create function pg_temp.call_swiss(p_case_name text, p_rows jsonb)
returns void
language plpgsql
volatile
set search_path = ''
as $$
begin
  insert into pg_temp.rpc_results(case_name, result)
  values (
    p_case_name,
    public.persist_swiss_round_v1(
      'd5100000-0000-4000-8000-000000000002',
      'd5200000-0000-4000-8000-000000000003',
      'd5500000-0000-4000-8000-000000000003',
      (select tournament.schedule_revision from public.tournaments as tournament
       where tournament.id = 'd5100000-0000-4000-8000-000000000002'),
      p_rows
    )
  );
end;
$$;
grant execute on function pg_temp.call_swiss(text, jsonb) to authenticated;

create function pg_temp.call_edit_day(p_case_name text, p_start integer, p_end integer)
returns void
language plpgsql
volatile
set search_path = ''
as $$
begin
  insert into pg_temp.rpc_results(case_name, result)
  values (
    p_case_name,
    public.edit_event_day(
      'd5100000-0000-4000-8000-000000000001',
      'd5300000-0000-4000-8000-000000000001',
      (select tournament.schedule_revision from public.tournaments as tournament
       where tournament.id = 'd5100000-0000-4000-8000-000000000001'),
      p_start, p_end, '[]'::jsonb
    )
  );
end;
$$;
grant execute on function pg_temp.call_edit_day(text, integer, integer) to authenticated;

create function pg_temp.result_of(p_case_name text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select result from pg_temp.rpc_results where case_name = p_case_name
$$;

-- A division's windows plus T1's revision: what a rejected call must leave alone.
create function pg_temp.allocation_state(p_division_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'revision', (
      select tournament.schedule_revision from public.tournaments as tournament
      where tournament.id = 'd5100000-0000-4000-8000-000000000001'
    ),
    'windows', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_array(
          allocation.event_day_id, allocation.window_no,
          allocation.start_minute, allocation.end_minute
        )
        order by allocation.event_day_id, allocation.window_no
      )
      from public.division_days as allocation
      where allocation.division_id = p_division_id
    ), '[]'::jsonb),
    'matches', (
      select pg_catalog.count(*) from public.matches as match
      where match.tournament_id = 'd5100000-0000-4000-8000-000000000001'
    )
  )
$$;

-- [window_no, start, end] of one division-day, in window order.
create function pg_temp.windows_of(p_division_id uuid, p_event_day_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_array(allocation.window_no, allocation.start_minute, allocation.end_minute)
    order by allocation.window_no
  ), '[]'::jsonb)
  from public.division_days as allocation
  where allocation.division_id = p_division_id
    and allocation.event_day_id = p_event_day_id
$$;

-- Run one statement, then force every deferred check now.
create function pg_temp.check_now(p_sql text)
returns void
language plpgsql
volatile
set search_path = ''
as $$
begin
  execute p_sql;
  set constraints all immediate;
end;
$$;

create temporary table snapshots (
  case_name text primary key,
  snapshot jsonb not null
);

-- ===========================================================================
-- 1. Catalog: structure, trigger, functions, grants
-- ===========================================================================

select has_column('public', 'division_days', 'window_no', 'division_days has window_no');
select col_type_is('public', 'division_days', 'window_no', 'smallint', 'window_no is smallint');
select col_not_null('public', 'division_days', 'window_no', 'window_no is NOT NULL');
select col_default_is('public', 'division_days', 'window_no', '1', 'window_no defaults to 1');
select col_is_pk(
  'public', 'division_days', array['division_id', 'event_day_id', 'window_no'],
  'the primary key is (division_id, event_day_id, window_no)'
);
select is(
  (select conname::text from pg_catalog.pg_constraint
   where conrelid = 'public.division_days'::regclass and contype = 'p'),
  'division_days_pkey',
  'the primary key keeps the name division_days_pkey'
);
select is(
  (select pg_catalog.pg_get_constraintdef(oid) from pg_catalog.pg_constraint
   where conrelid = 'public.division_days'::regclass
     and conname = 'division_days_window_no_check'),
  'CHECK (((window_no >= 1) AND (window_no <= 4)))',
  'window_no is limited to 1..4'
);

select ok(
  exists (
    select 1
    from pg_catalog.pg_trigger as trigger_row
    join pg_catalog.pg_constraint as constraint_row on constraint_row.oid = trigger_row.tgconstraint
    where trigger_row.tgrelid = 'public.division_days'::regclass
      and trigger_row.tgname = 'division_days_windows_valid'
      and trigger_row.tgfoid = 'private.check_division_day_windows()'::regprocedure
      and constraint_row.condeferrable
      and constraint_row.condeferred
      -- ROW (1) | INSERT (4) | UPDATE (16); no DELETE (8), AFTER (no BEFORE bit 2)
      and trigger_row.tgtype = 21
      and trigger_row.tgenabled = 'O'
  ),
  'division_days_windows_valid is a deferrable, initially deferred, after insert/update row trigger'
);

select ok(
  procedure.prosecdef
  and procedure.provolatile = 'v'
  and procedure.proconfig = array['search_path=""']
  and not pg_catalog.has_function_privilege('public', procedure.oid, 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', procedure.oid, 'EXECUTE')
  and not pg_catalog.has_function_privilege('authenticated', procedure.oid, 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', procedure.oid, 'EXECUTE')
  and (
    select pg_catalog.count(*) = 1
      and pg_catalog.bool_and(privilege.grantee = procedure.proowner)
    from pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
  ),
  'check_division_day_windows is SECURITY DEFINER, empty search_path, executable by no API role'
)
from pg_catalog.pg_proc as procedure
where procedure.oid = 'private.check_division_day_windows()'::regprocedure;

select is(
  (select pg_catalog.count(*) from pg_catalog.pg_proc as procedure
   join pg_catalog.pg_namespace as namespace on namespace.oid = procedure.pronamespace
   where namespace.nspname = 'public' and procedure.proname = 'replace_division_resources'),
  1::bigint,
  'replace_division_resources has exactly one overload'
);
select ok(
  procedure.prosecdef
  and procedure.provolatile = 'v'
  and procedure.proconfig = array['search_path=""']
  -- Same ACL as before M5 (local catalog, 20260804075834_expand_atomic_schedule.sql).
  and procedure.proacl::text = '{postgres=X/postgres,authenticated=X/postgres}'
  and not pg_catalog.has_function_privilege('anon', procedure.oid, 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', procedure.oid, 'EXECUTE'),
  'replace_division_resources keeps SECURITY DEFINER, empty search_path and its pre-M5 ACL'
)
from pg_catalog.pg_proc as procedure
where procedure.oid = 'public.replace_division_resources(uuid,uuid,bigint,uuid[],jsonb)'::regprocedure;

select ok(
  pg_catalog.has_table_privilege('authenticated', 'public.division_days', 'SELECT')
  and not pg_catalog.has_table_privilege('authenticated', 'public.division_days', 'INSERT')
  and not pg_catalog.has_table_privilege('authenticated', 'public.division_days', 'UPDATE')
  and not pg_catalog.has_table_privilege('authenticated', 'public.division_days', 'DELETE')
  and not pg_catalog.has_table_privilege('anon', 'public.division_days', 'INSERT'),
  'authenticated still has only SELECT on division_days'
);

-- ===========================================================================
-- 2. Fixture
-- ===========================================================================

insert into auth.users (id, email)
values ('d5000000-0000-4000-8000-0000000000aa', 'division-windows-owner@example.test');

select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');

insert into public.tournaments (id, owner_id, name, public_slug) values
  ('d5100000-0000-4000-8000-000000000001', 'd5000000-0000-4000-8000-0000000000aa', 'Windows main', 'division-windows-main'),
  ('d5100000-0000-4000-8000-000000000002', 'd5000000-0000-4000-8000-0000000000aa', 'Windows swiss', 'division-windows-swiss');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('d5200000-0000-4000-8000-000000000001', 'd5100000-0000-4000-8000-000000000001', 'A', 1),
  ('d5200000-0000-4000-8000-000000000002', 'd5100000-0000-4000-8000-000000000001', 'B', 2),
  ('d5200000-0000-4000-8000-000000000003', 'd5100000-0000-4000-8000-000000000002', 'S', 1);

insert into public.event_days (id, tournament_id, day_date, day_order, start_minute, end_minute) values
  ('d5300000-0000-4000-8000-000000000001', 'd5100000-0000-4000-8000-000000000001', '2026-10-10', 1, 480, 1200),
  ('d5300000-0000-4000-8000-000000000002', 'd5100000-0000-4000-8000-000000000001', '2026-10-11', 2, 480, 1200),
  ('d5300000-0000-4000-8000-000000000003', 'd5100000-0000-4000-8000-000000000002', '2026-10-10', 1, 480, 1200);

insert into public.courts (id, tournament_id, court_no) values
  ('d5400000-0000-4000-8000-000000000001', 'd5100000-0000-4000-8000-000000000001', 1),
  ('d5400000-0000-4000-8000-000000000002', 'd5100000-0000-4000-8000-000000000001', 2),
  ('d5400000-0000-4000-8000-000000000003', 'd5100000-0000-4000-8000-000000000002', 1),
  ('d5400000-0000-4000-8000-000000000004', 'd5100000-0000-4000-8000-000000000002', 2);

insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000001', 'd5400000-0000-4000-8000-000000000001', 1),
  ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000001', 'd5400000-0000-4000-8000-000000000002', 2),
  ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'd5400000-0000-4000-8000-000000000001', 1),
  ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'd5400000-0000-4000-8000-000000000002', 2),
  ('d5100000-0000-4000-8000-000000000002', 'd5200000-0000-4000-8000-000000000003', 'd5400000-0000-4000-8000-000000000003', 1),
  ('d5100000-0000-4000-8000-000000000002', 'd5200000-0000-4000-8000-000000000003', 'd5400000-0000-4000-8000-000000000004', 2);

-- Inserted without window_no, as code that predates M5 would: the default is 1.
insert into public.division_days (tournament_id, division_id, event_day_id) values
  ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000001', 'd5300000-0000-4000-8000-000000000001'),
  ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'd5300000-0000-4000-8000-000000000001');
-- S: 08:00-10:00 and 13:00-15:00 on D3.
insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no) values
  ('d5100000-0000-4000-8000-000000000002', 'd5200000-0000-4000-8000-000000000003', 'd5300000-0000-4000-8000-000000000003', 480, 600, 1),
  ('d5100000-0000-4000-8000-000000000002', 'd5200000-0000-4000-8000-000000000003', 'd5300000-0000-4000-8000-000000000003', 780, 900, 2);

insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('d5500000-0000-4000-8000-000000000001', 'd5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000001', 1, 'A round robin', 'round_robin', '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('d5500000-0000-4000-8000-000000000002', 'd5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 1, 'B round robin', 'round_robin', '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('d5500000-0000-4000-8000-000000000003', 'd5100000-0000-4000-8000-000000000002', 'd5200000-0000-4000-8000-000000000003', 1, 'S swiss', 'swiss', '{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');

insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('d5600000-0000-4000-8000-000000000011', 'd5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000001', 'A1', 1),
  ('d5600000-0000-4000-8000-000000000012', 'd5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000001', 'A2', 2),
  ('d5600000-0000-4000-8000-000000000013', 'd5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000001', 'A3', 3),
  ('d5600000-0000-4000-8000-000000000014', 'd5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000001', 'A4', 4),
  ('d5600000-0000-4000-8000-000000000021', 'd5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'B1', 1),
  ('d5600000-0000-4000-8000-000000000022', 'd5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'B2', 2),
  ('d5600000-0000-4000-8000-000000000031', 'd5100000-0000-4000-8000-000000000002', 'd5200000-0000-4000-8000-000000000003', 'S1', 1),
  ('d5600000-0000-4000-8000-000000000032', 'd5100000-0000-4000-8000-000000000002', 'd5200000-0000-4000-8000-000000000003', 'S2', 2),
  ('d5600000-0000-4000-8000-000000000033', 'd5100000-0000-4000-8000-000000000002', 'd5200000-0000-4000-8000-000000000003', 'S3', 3),
  ('d5600000-0000-4000-8000-000000000034', 'd5100000-0000-4000-8000-000000000002', 'd5200000-0000-4000-8000-000000000003', 'S4', 4);

-- Two A matches and one B match on T1; Swiss round 1 done on T2.
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, score_a, score_b, court_no, scheduled_at,
  exact_time, conditional, status, match_no
) values
  ('d5700000-0000-4000-8000-000000000001', 'd5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000001', 'd5500000-0000-4000-8000-000000000001', 'rr:g1:r1:m1', 1, 1, 'd5600000-0000-4000-8000-000000000011', 'd5600000-0000-4000-8000-000000000012', null, null, 1, '2026-10-10T09:00:00+08:00', true, false, 'pending', 1),
  ('d5700000-0000-4000-8000-000000000002', 'd5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000001', 'd5500000-0000-4000-8000-000000000001', 'rr:g1:r1:m2', 1, 1, 'd5600000-0000-4000-8000-000000000013', 'd5600000-0000-4000-8000-000000000014', null, null, 2, '2026-10-10T09:00:00+08:00', true, false, 'pending', 2),
  ('d5700000-0000-4000-8000-000000000003', 'd5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'd5500000-0000-4000-8000-000000000002', 'rr:g1:r1:m1', 1, 1, 'd5600000-0000-4000-8000-000000000021', 'd5600000-0000-4000-8000-000000000022', null, null, 1, '2026-10-10T10:00:00+08:00', true, false, 'pending', 3),
  ('d5700000-0000-4000-8000-000000000031', 'd5100000-0000-4000-8000-000000000002', 'd5200000-0000-4000-8000-000000000003', 'd5500000-0000-4000-8000-000000000003', 'swiss:r1:m1', 1, null, 'd5600000-0000-4000-8000-000000000031', 'd5600000-0000-4000-8000-000000000032', 13, 8, 1, '2026-10-10T08:00:00+08:00', true, false, 'done', 1),
  ('d5700000-0000-4000-8000-000000000032', 'd5100000-0000-4000-8000-000000000002', 'd5200000-0000-4000-8000-000000000003', 'd5500000-0000-4000-8000-000000000003', 'swiss:r1:m2', 1, null, 'd5600000-0000-4000-8000-000000000033', 'd5600000-0000-4000-8000-000000000034', 13, 6, 2, '2026-10-10T08:00:00+08:00', true, false, 'done', 2);

-- Publish T2 last: from here on its division_days are locked.
update public.tournaments
set is_public = true, published_at = '2026-10-10T07:00:00+08:00'::timestamptz
where id = 'd5100000-0000-4000-8000-000000000002';

select lives_ok(
  $$ set constraints all immediate $$,
  'the fixture (one row per day, and S with two windows) passes the deferred check'
);
set constraints all deferred;

select is(
  pg_temp.windows_of('d5200000-0000-4000-8000-000000000001', 'd5300000-0000-4000-8000-000000000001'),
  '[[1, null, null]]'::jsonb,
  'a row written without window_no is window 1 (existing rows keep their meaning)'
);

-- ===========================================================================
-- 3. replace_division_resources
-- ===========================================================================

-- 3a. A result in ANOTHER division still blocks the edit (tournament-wide).
update public.matches set score_a = 5 where id = 'd5700000-0000-4000-8000-000000000003';
insert into pg_temp.snapshots values ('scored-elsewhere', pg_temp.allocation_state('d5200000-0000-4000-8000-000000000001'));
select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select pg_temp.call_replace(
  'scored-elsewhere', 'd5200000-0000-4000-8000-000000000001',
  '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":480,"end_minute":600}]'
);
reset role;
select is(pg_temp.result_of('scored-elsewhere') ->> 'code', 'scored_schedule_exists', 'a score in division B still blocks a resource edit of A');
select is(pg_temp.allocation_state('d5200000-0000-4000-8000-000000000001'), (select snapshot from pg_temp.snapshots where case_name = 'scored-elsewhere'), 'the blocked edit changes nothing');
update public.matches set score_a = null where id = 'd5700000-0000-4000-8000-000000000003';

-- 3b. Two windows (sent out of order), and only A's matches are cleared.
select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select pg_temp.call_replace(
  'two-windows', 'd5200000-0000-4000-8000-000000000001',
  '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":780,"end_minute":900},
    {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":480,"end_minute":600}]'
);
-- Still as authenticated: RLS shows the owner exactly the rows written.
select is(
  (select pg_catalog.count(*) from public.division_days
   where division_id = 'd5200000-0000-4000-8000-000000000001'),
  2::bigint,
  'authenticated owner sees exactly the two window rows'
);
reset role;
select is(pg_temp.result_of('two-windows') ->> 'ok', 'true', 'two windows on one day are accepted');
select is((pg_temp.result_of('two-windows') ->> 'day_count')::integer, 1, 'day_count counts days, not windows');
select is((pg_temp.result_of('two-windows') ->> 'court_count')::integer, 2, 'court_count is unchanged in meaning');
select is(
  pg_temp.windows_of('d5200000-0000-4000-8000-000000000001', 'd5300000-0000-4000-8000-000000000001'),
  '[[1, 480, 600], [2, 780, 900]]'::jsonb,
  'window_no follows start time, not payload order'
);
select is((pg_temp.result_of('two-windows') ->> 'cleared_match_count')::integer, 2, 'cleared_match_count counts only division A');
select is(
  (select pg_catalog.count(*) from public.matches where division_id = 'd5200000-0000-4000-8000-000000000001'),
  0::bigint,
  'division A has no matches left'
);
select ok(
  exists (
    select 1 from public.matches
    where id = 'd5700000-0000-4000-8000-000000000003'
      and division_id = 'd5200000-0000-4000-8000-000000000002'
      and court_no = 1 and scheduled_at = '2026-10-10T10:00:00+08:00' and match_no = 3
  )
  and (select pg_catalog.count(*) from public.matches where division_id = 'd5200000-0000-4000-8000-000000000002') = 1,
  'division B keeps its match untouched'
);
select lives_ok($$ set constraints all immediate $$, 'two windows pass the deferred check');
set constraints all deferred;

-- 3c. Four windows on D1 plus whole-day D2 (4 x 2 days = 8 is the input cap).
select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select pg_temp.call_replace(
  'four-windows', 'd5200000-0000-4000-8000-000000000001',
  '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":480,"end_minute":540},
    {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":600,"end_minute":660},
    {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":720,"end_minute":780},
    {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":840,"end_minute":900},
    {"event_day_id":"d5300000-0000-4000-8000-000000000002","start_minute":null,"end_minute":null}]'
);
select is(
  (select pg_catalog.count(*) from public.division_days
   where division_id = 'd5200000-0000-4000-8000-000000000001'),
  5::bigint,
  'authenticated owner sees four windows plus one whole day'
);
reset role;
select is(pg_temp.result_of('four-windows') ->> 'ok', 'true', 'four windows on one day are accepted');
select is((pg_temp.result_of('four-windows') ->> 'day_count')::integer, 2, 'day_count is 2 for two days with five rows');
select is(
  pg_temp.windows_of('d5200000-0000-4000-8000-000000000001', 'd5300000-0000-4000-8000-000000000001'),
  '[[1, 480, 540], [2, 600, 660], [3, 720, 780], [4, 840, 900]]'::jsonb,
  'four windows are numbered 1..4'
);
select lives_ok($$ set constraints all immediate $$, 'four windows pass the deferred check');
set constraints all deferred;

select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select pg_temp.call_replace(
  'eight-windows', 'd5200000-0000-4000-8000-000000000001',
  '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":480,"end_minute":540},
    {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":600,"end_minute":660},
    {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":720,"end_minute":780},
    {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":840,"end_minute":900},
    {"event_day_id":"d5300000-0000-4000-8000-000000000002","start_minute":480,"end_minute":540},
    {"event_day_id":"d5300000-0000-4000-8000-000000000002","start_minute":600,"end_minute":660},
    {"event_day_id":"d5300000-0000-4000-8000-000000000002","start_minute":720,"end_minute":780},
    {"event_day_id":"d5300000-0000-4000-8000-000000000002","start_minute":840,"end_minute":900}]'
);
reset role;
select is(pg_temp.result_of('eight-windows') ->> 'ok', 'true', '4 windows on each of 2 days (8 = 4 x days) are accepted');
select lives_ok($$ set constraints all immediate $$, 'eight windows pass the deferred check');
set constraints all deferred;

-- 3d. Rejections. Each leaves windows, revision and matches as they were.
create temporary table rejected_cases (case_name text primary key, windows jsonb not null, label text not null);
insert into rejected_cases values
  ('nine-elements',
   '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":480,"end_minute":540},
     {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":600,"end_minute":660},
     {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":720,"end_minute":780},
     {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":840,"end_minute":900},
     {"event_day_id":"d5300000-0000-4000-8000-000000000002","start_minute":480,"end_minute":540},
     {"event_day_id":"d5300000-0000-4000-8000-000000000002","start_minute":600,"end_minute":660},
     {"event_day_id":"d5300000-0000-4000-8000-000000000002","start_minute":720,"end_minute":780},
     {"event_day_id":"d5300000-0000-4000-8000-000000000002","start_minute":840,"end_minute":900},
     {"event_day_id":"d5300000-0000-4000-8000-000000000002","start_minute":960,"end_minute":1020}]',
   'more than 4 x event days elements'),
  ('fifth-window',
   '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":480,"end_minute":510},
     {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":540,"end_minute":570},
     {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":600,"end_minute":630},
     {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":660,"end_minute":690},
     {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":720,"end_minute":750}]',
   'a fifth window on one day'),
  ('overlap',
   '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":480,"end_minute":660},
     {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":600,"end_minute":720}]',
   'overlapping windows'),
  ('touching',
   '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":720,"end_minute":840},
     {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":600,"end_minute":720}]',
   'touching windows (12:00 end = 12:00 start)'),
  ('whole-day-and-window',
   '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":null,"end_minute":null},
     {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":600,"end_minute":720}]',
   'whole day together with a window'),
  ('blank-start-in-set',
   '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":null,"end_minute":540},
     {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":600,"end_minute":720}]',
   'a null start among several windows'),
  ('blank-end-in-set',
   '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":480,"end_minute":540},
     {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":600,"end_minute":null}]',
   'a null end among several windows'),
  ('outside-venue',
   '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":420,"end_minute":540},
     {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":600,"end_minute":720}]',
   'a window before the venue opens'),
  ('outside-venue-end',
   '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":480,"end_minute":540},
     {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":1140,"end_minute":1260}]',
   'a window after the venue closes'),
  ('reversed-in-set',
   '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":540,"end_minute":480},
     {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":600,"end_minute":720}]',
   'a reversed window among several');

insert into pg_temp.snapshots values ('rejections', pg_temp.allocation_state('d5200000-0000-4000-8000-000000000001'));
grant select on pg_temp.rejected_cases to authenticated;
select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select pg_temp.call_replace(case_name, 'd5200000-0000-4000-8000-000000000001', windows)
from pg_temp.rejected_cases order by case_name;
reset role;

select is(pg_temp.result_of(case_name) ->> 'code', 'invalid_payload', 'rejected: ' || label)
from pg_temp.rejected_cases order by case_name;
select is(
  pg_temp.allocation_state('d5200000-0000-4000-8000-000000000001'),
  (select snapshot from pg_temp.snapshots where case_name = 'rejections'),
  'every rejection leaves windows, revision and matches unchanged'
);

-- 3e. Pre-M5 payloads (one element per day) are accepted unchanged, including
-- only one side set, and the deferred check passes them.
create temporary table legacy_cases (case_name text primary key, windows jsonb not null, expected jsonb not null, label text not null);
insert into legacy_cases values
  ('legacy-both-null',
   '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":null,"end_minute":null}]',
   '[[1, null, null]]', 'both sides null (whole day)'),
  ('legacy-start-only',
   '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":600,"end_minute":null}]',
   '[[1, 600, null]]', 'only the start set'),
  ('legacy-end-only',
   '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":null,"end_minute":900}]',
   '[[1, null, 900]]', 'only the end set');
grant select on pg_temp.legacy_cases to authenticated;

select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select pg_temp.call_replace('legacy-both-null', 'd5200000-0000-4000-8000-000000000001',
  (select windows from pg_temp.legacy_cases where case_name = 'legacy-both-null'));
reset role;
select is(pg_temp.result_of('legacy-both-null') ->> 'ok', 'true', 'pre-M5 payload accepted: both sides null (whole day)');
select is(pg_temp.windows_of('d5200000-0000-4000-8000-000000000001', 'd5300000-0000-4000-8000-000000000001'), '[[1, null, null]]'::jsonb, 'stored as window 1: both sides null (whole day)');
select lives_ok($$ set constraints all immediate $$, 'deferred check passes: both sides null');
set constraints all deferred;

select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select pg_temp.call_replace('legacy-start-only', 'd5200000-0000-4000-8000-000000000001',
  (select windows from pg_temp.legacy_cases where case_name = 'legacy-start-only'));
reset role;
select is(pg_temp.result_of('legacy-start-only') ->> 'ok', 'true', 'pre-M5 payload accepted: only the start set');
select is(pg_temp.windows_of('d5200000-0000-4000-8000-000000000001', 'd5300000-0000-4000-8000-000000000001'), '[[1, 600, null]]'::jsonb, 'stored as window 1: only the start set');
select lives_ok($$ set constraints all immediate $$, 'deferred check passes: only the start set');
set constraints all deferred;

select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select pg_temp.call_replace('legacy-end-only', 'd5200000-0000-4000-8000-000000000001',
  (select windows from pg_temp.legacy_cases where case_name = 'legacy-end-only'));
reset role;
select is(pg_temp.result_of('legacy-end-only') ->> 'ok', 'true', 'pre-M5 payload accepted: only the end set');
select is(pg_temp.windows_of('d5200000-0000-4000-8000-000000000001', 'd5300000-0000-4000-8000-000000000001'), '[[1, null, 900]]'::jsonb, 'stored as window 1: only the end set');
select lives_ok($$ set constraints all immediate $$, 'deferred check passes: only the end set');
set constraints all deferred;

-- A single element keeps the pre-M5 range rule (coalesce with venue hours).
select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select pg_temp.call_replace('legacy-start-after-venue', 'd5200000-0000-4000-8000-000000000001',
  '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":1200,"end_minute":null}]');
reset role;
select is(pg_temp.result_of('legacy-start-after-venue') ->> 'code', 'invalid_payload', 'single element: a start at venue close is still rejected through coalesce');

-- ===========================================================================
-- 4. Deferred trigger against direct writes (postgres bypasses the RPC)
-- ===========================================================================

-- B has one whole-day row on D1. Each case runs in its own subtransaction.
select throws_ok(
  $$ select pg_temp.check_now($q$
       insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no)
       values ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'd5300000-0000-4000-8000-000000000001', 600, 700, 2)
     $q$) $$,
  '23514', 'division_day_windows_invalid',
  'a second window next to a whole-day row is rejected at commit'
);
set constraints all deferred;

select lives_ok(
  $$ select pg_temp.check_now($q$
       update public.division_days set start_minute = 480, end_minute = 540
       where division_id = 'd5200000-0000-4000-8000-000000000002'
         and event_day_id = 'd5300000-0000-4000-8000-000000000001';
       insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no)
       values ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'd5300000-0000-4000-8000-000000000001', 600, 700, 2)
     $q$) $$,
  'a valid two-window set written directly passes'
);
set constraints all deferred;

-- From here B on D1 is [1, 480, 540], [2, 600, 700] (the lives_ok kept it).
select is(
  pg_temp.windows_of('d5200000-0000-4000-8000-000000000002', 'd5300000-0000-4000-8000-000000000001'),
  '[[1, 480, 540], [2, 600, 700]]'::jsonb,
  'the direct two-window set is in place'
);

select throws_ok(
  $$ select pg_temp.check_now($q$
       insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no)
       values ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'd5300000-0000-4000-8000-000000000001', 650, 760, 3)
     $q$) $$,
  '23514', 'division_day_windows_invalid', 'direct insert: an overlapping window is rejected'
);
set constraints all deferred;

select throws_ok(
  $$ select pg_temp.check_now($q$
       insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no)
       values ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'd5300000-0000-4000-8000-000000000001', 700, 760, 3)
     $q$) $$,
  '23514', 'division_day_windows_invalid', 'direct insert: a touching window is rejected'
);
set constraints all deferred;

select throws_ok(
  $$ select pg_temp.check_now($q$
       insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no)
       values ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'd5300000-0000-4000-8000-000000000001', 800, null, 3)
     $q$) $$,
  '23514', 'division_day_windows_invalid', 'direct insert: a null side among several windows is rejected'
);
set constraints all deferred;

select throws_ok(
  $$ select pg_temp.check_now($q$
       insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no)
       values ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'd5300000-0000-4000-8000-000000000001', 800, 900, 4)
     $q$) $$,
  '23514', 'division_day_windows_invalid', 'direct insert: a gap in window_no (1, 2, 4) is rejected'
);
set constraints all deferred;

select throws_ok(
  $$ select pg_temp.check_now($q$
       insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no)
       values ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'd5300000-0000-4000-8000-000000000001', 420, 450, 3)
     $q$) $$,
  '23514', 'division_day_windows_invalid', 'direct insert: window_no out of start order is rejected'
);
set constraints all deferred;

select throws_ok(
  $$ select pg_temp.check_now($q$
       insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no)
       values ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'd5300000-0000-4000-8000-000000000002', null, null, 2)
     $q$) $$,
  '23514', 'division_day_windows_invalid', 'direct insert: a single row must be window 1'
);
set constraints all deferred;

select throws_ok(
  $$ select pg_temp.check_now($q$
       update public.division_days set end_minute = 650
       where division_id = 'd5200000-0000-4000-8000-000000000002'
         and event_day_id = 'd5300000-0000-4000-8000-000000000001'
         and window_no = 1
     $q$) $$,
  '23514', 'division_day_windows_invalid', 'direct update: stretching window 1 into window 2 is rejected (NEW key)'
);
set constraints all deferred;

-- Moving window 1 to D2 leaves window 2 alone on D1: only the OLD key shows it.
select throws_ok(
  $$ select pg_temp.check_now($q$
       update public.division_days set event_day_id = 'd5300000-0000-4000-8000-000000000002'
       where division_id = 'd5200000-0000-4000-8000-000000000002'
         and event_day_id = 'd5300000-0000-4000-8000-000000000001'
         and window_no = 1
     $q$) $$,
  '23514', 'division_day_windows_invalid', 'direct update: moving a window away is checked on the OLD day too'
);
set constraints all deferred;

select throws_ok(
  $$ insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no)
     values ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'd5300000-0000-4000-8000-000000000002', 480, 540, 5) $$,
  '23514', null, 'window_no 5 violates the column check'
);

select is(
  pg_temp.windows_of('d5200000-0000-4000-8000-000000000002', 'd5300000-0000-4000-8000-000000000001'),
  '[[1, 480, 540], [2, 600, 700]]'::jsonb,
  'rejected direct writes left B unchanged'
);

-- Authenticated cannot bypass the RPC.
select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select throws_ok(
  $$ insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no)
     values ('d5100000-0000-4000-8000-000000000001', 'd5200000-0000-4000-8000-000000000002', 'd5300000-0000-4000-8000-000000000001', 800, 900, 3) $$,
  '42501', null, 'authenticated cannot insert division_days directly'
);
reset role;

-- ===========================================================================
-- 5. "Inside the division's hours" checks read any window (plan §1.3)
-- ===========================================================================

-- A on D1: 08:00-10:00 and 13:00-15:00.
select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select pg_temp.call_replace(
  'a-two-windows', 'd5200000-0000-4000-8000-000000000001',
  '[{"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":480,"end_minute":600},
    {"event_day_id":"d5300000-0000-4000-8000-000000000001","start_minute":780,"end_minute":900}]'
);
reset role;
select is(pg_temp.result_of('a-two-windows') ->> 'ok', 'true', 'A gets 08:00-10:00 and 13:00-15:00');

create function pg_temp.full_payload(p_a_time text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'stages', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'stage_id', 'd5500000-0000-4000-8000-000000000001',
        'matches', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'match_key', 'rr:g1:r1:m1', 'round_no', 1, 'group_no', 1,
          'team_a_id', 'd5600000-0000-4000-8000-000000000011',
          'team_b_id', 'd5600000-0000-4000-8000-000000000012',
          'court_no', 1, 'scheduled_at', p_a_time,
          'exact_time', true, 'conditional', false, 'match_no', 2
        )),
        'replace_entries', false,
        'entries', '[]'::jsonb
      ),
      pg_catalog.jsonb_build_object(
        'stage_id', 'd5500000-0000-4000-8000-000000000002',
        'matches', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'match_key', 'rr:g1:r1:m1', 'round_no', 1, 'group_no', 1,
          'team_a_id', 'd5600000-0000-4000-8000-000000000021',
          'team_b_id', 'd5600000-0000-4000-8000-000000000022',
          'court_no', 2, 'scheduled_at', '2026-10-10T08:00:00+08:00',
          'exact_time', true, 'conditional', false, 'match_no', 1
        )),
        'replace_entries', false,
        'entries', '[]'::jsonb
      )
    )
  )
$$;
grant execute on function pg_temp.full_payload(text) to authenticated;

select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select pg_temp.call_persist('persist-between-windows', 'd5100000-0000-4000-8000-000000000001',
  pg_temp.full_payload('2026-10-10T11:00:00+08:00'));
reset role;
select is(pg_temp.result_of('persist-between-windows') ->> 'code', 'invalid_payload', 'persist_tournament_schedule rejects a start between the two windows');

select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select pg_temp.call_persist('persist-second-window', 'd5100000-0000-4000-8000-000000000001',
  pg_temp.full_payload('2026-10-10T13:30:00+08:00'));
reset role;
select is(pg_temp.result_of('persist-second-window') ->> 'ok', 'true', 'persist_tournament_schedule accepts a start inside the second window');
select is(
  (select scheduled_at from public.matches
   where division_id = 'd5200000-0000-4000-8000-000000000001' and match_key = 'rr:g1:r1:m1'),
  '2026-10-10T13:30:00+08:00'::timestamptz,
  'the A match is stored at 13:30'
);

select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select pg_temp.call_adjust('adjust-between-windows',
  (select id from public.matches where division_id = 'd5200000-0000-4000-8000-000000000001' and match_key = 'rr:g1:r1:m1'),
  2, '2026-10-10T12:00:00+08:00');
select pg_temp.call_adjust('adjust-first-window',
  (select id from public.matches where division_id = 'd5200000-0000-4000-8000-000000000001' and match_key = 'rr:g1:r1:m1'),
  2, '2026-10-10T09:00:00+08:00');
reset role;
select is(pg_temp.result_of('adjust-between-windows') ->> 'code', 'invalid_payload', 'adjust_match_v1 rejects a move between the two windows');
select is(pg_temp.result_of('adjust-first-window') ->> 'ok', 'true', 'adjust_match_v1 accepts a move into the other window');

-- Swiss: S on D3 has 08:00-10:00 and 13:00-15:00; round 1 is done.
create function pg_temp.swiss_round_two(p_time text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'tournament_id', 'd5100000-0000-4000-8000-000000000002',
      'division_id', 'd5200000-0000-4000-8000-000000000003',
      'stage_id', 'd5500000-0000-4000-8000-000000000003',
      'match_key', 'swiss:r2:m1', 'round_no', 2, 'group_no', null,
      'team_a_id', 'd5600000-0000-4000-8000-000000000031',
      'team_b_id', 'd5600000-0000-4000-8000-000000000033',
      'court_no', 1, 'scheduled_at', p_time,
      'exact_time', true, 'conditional', false, 'match_no', 3
    ),
    pg_catalog.jsonb_build_object(
      'tournament_id', 'd5100000-0000-4000-8000-000000000002',
      'division_id', 'd5200000-0000-4000-8000-000000000003',
      'stage_id', 'd5500000-0000-4000-8000-000000000003',
      'match_key', 'swiss:r2:m2', 'round_no', 2, 'group_no', null,
      'team_a_id', 'd5600000-0000-4000-8000-000000000032',
      'team_b_id', 'd5600000-0000-4000-8000-000000000034',
      'court_no', 2, 'scheduled_at', p_time,
      'exact_time', true, 'conditional', false, 'match_no', 4
    )
  )
$$;
grant execute on function pg_temp.swiss_round_two(text) to authenticated;

select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select pg_temp.call_swiss('swiss-between-windows', pg_temp.swiss_round_two('2026-10-10T11:00:00+08:00'));
reset role;
select is(pg_temp.result_of('swiss-between-windows') ->> 'code', 'invalid_payload', 'persist_swiss_round_v1 rejects a start between the two windows');

select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select pg_temp.call_swiss('swiss-second-window', pg_temp.swiss_round_two('2026-10-10T13:00:00+08:00'));
reset role;
select is(pg_temp.result_of('swiss-second-window') ->> 'ok', 'true', 'persist_swiss_round_v1 accepts a start inside the second window');
select is(
  (select pg_catalog.count(*) from public.matches
   where division_id = 'd5200000-0000-4000-8000-000000000003' and round_no = 2),
  2::bigint,
  'the Swiss round 2 rows were written'
);

-- ===========================================================================
-- 6. edit_event_day checks every window
-- ===========================================================================

select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
-- 08:30 opening cuts A's first window (08:00-10:00).
select pg_temp.call_edit_day('edit-cuts-first', 510, 1200);
-- 14:00 closing cuts A's second window (13:00-15:00), the first still fits.
select pg_temp.call_edit_day('edit-cuts-second', 480, 840);
reset role;
select is(pg_temp.result_of('edit-cuts-first') ->> 'code', 'division_window_conflict', 'edit_event_day refuses hours that cut the first window');
select is(pg_temp.result_of('edit-cuts-second') ->> 'code', 'division_window_conflict', 'edit_event_day refuses hours that cut only the second window');

-- ===========================================================================
-- 7. Published tournament
-- ===========================================================================

select throws_ok(
  $$ insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no)
     values ('d5100000-0000-4000-8000-000000000002', 'd5200000-0000-4000-8000-000000000003', 'd5300000-0000-4000-8000-000000000003', 960, 1020, 3) $$,
  '55000', 'tournament_published',
  'published: adding a window is refused by the publish lock'
);

select pg_temp.begin_request('d5000000-0000-4000-8000-0000000000aa');
set local role authenticated;
select throws_ok(
  $$ select public.replace_division_resources(
       'd5100000-0000-4000-8000-000000000002',
       'd5200000-0000-4000-8000-000000000003',
       (select schedule_revision from public.tournaments where id = 'd5100000-0000-4000-8000-000000000002'),
       array['d5400000-0000-4000-8000-000000000003']::uuid[],
       '[{"event_day_id":"d5300000-0000-4000-8000-000000000003","start_minute":480,"end_minute":600},
         {"event_day_id":"d5300000-0000-4000-8000-000000000003","start_minute":780,"end_minute":960}]'::jsonb
     ) $$,
  '55000', 'tournament_published',
  'published: replace_division_resources with several windows is refused'
);
reset role;
select is(
  pg_temp.windows_of('d5200000-0000-4000-8000-000000000003', 'd5300000-0000-4000-8000-000000000003'),
  '[[1, 480, 600], [2, 780, 900]]'::jsonb,
  'published windows are unchanged'
);

select lives_ok($$ set constraints all immediate $$, 'everything left in place passes the deferred check');

select * from finish();
rollback;
