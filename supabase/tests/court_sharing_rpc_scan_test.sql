begin;
select no_plan();

-- #44 待決 3 (#48): no RPC may SET court_sharing / fill_idle_courts.
--
-- The only writer is the organizer's updateSchedulePolicy action: a plain
-- UPDATE through RLS and the column grant, guarded by the publish-lock
-- trigger. An RPC that wrote the two columns would bypass that path (and, as
-- SECURITY DEFINER, the column grant). M10 states this only in a comment;
-- this test scans every function body so a later migration cannot quietly
-- break it. Run ONLY through the runner:
--
--   scripts/pgtap-rollback-run.sh supabase/tests/court_sharing_rpc_scan_test.sql
--
-- Scope: SQL and PL/pgSQL functions outside the system and extension
-- schemas. A function that builds the column name dynamically would slip
-- past a text scan; review such a function by hand.

create temporary table scanned_functions on commit drop as
select
  n.nspname || '.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')' as signature,
  p.prosrc as body
from pg_catalog.pg_proc as p
join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
join pg_catalog.pg_language as l on l.oid = p.prolang
where l.lanname in ('sql', 'plpgsql')
  and n.nspname not in ('pg_catalog', 'information_schema', 'extensions', 'graphql', 'graphql_public',
                        'pgbouncer', 'realtime', 'storage', 'vault', 'supabase_functions', 'auth',
                        'net', 'pgsodium', 'pgsodium_masks', 'cron', 'supabase_migrations')
  and n.nspname not like 'pg\_%';

select ok(
  (select count(*) from scanned_functions where signature like 'public.%') > 10,
  'the scan sees the public RPCs'
);

select ok(
  exists (
    select 1 from scanned_functions
    where signature = 'private.guard_tournament_schedule_policy_v1()'
  ),
  'the scan sees the M10 trigger function'
);

select is(
  array(
    select signature from scanned_functions
    where body ~* '(court_sharing|fill_idle_courts)'
    order by signature
  ),
  array['private.guard_tournament_schedule_policy_v1()']::text[],
  'only the M10 trigger function mentions court_sharing / fill_idle_courts'
);

-- The trigger function compares new and old; it must not assign either.
select ok(
  (select body from scanned_functions where signature = 'private.guard_tournament_schedule_policy_v1()')
    !~* '(new|old)\s*\.\s*(court_sharing|fill_idle_courts)\s*:?='
  and (select body from scanned_functions where signature = 'private.guard_tournament_schedule_policy_v1()')
    !~* '\mset\s+(court_sharing|fill_idle_courts)',
  'the trigger function only reads the two columns'
);

-- A row-wide write would copy the two columns without naming them.
select is(
  array(
    select signature from scanned_functions
    where body ~* 'update\s+(public\.)?tournaments\s+(as\s+\w+\s+)?set\s*\('
       or body ~* 'insert\s+into\s+(public\.)?tournaments\s+select'
    order by signature
  ),
  array[]::text[],
  'no function writes whole tournaments rows'
);

select * from finish();
rollback;
