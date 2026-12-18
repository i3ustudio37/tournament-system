begin;
select no_plan();

-- ---------------------------------------------------------------------------
-- Retired schema/data surface
-- ---------------------------------------------------------------------------

select ok(
  not exists (
    select 1
    from pg_catalog.pg_attribute
    where attrelid = 'public.tournaments'::pg_catalog.regclass
      and attname = 'event_date'
      and attnum > 0
      and not attisdropped
  ),
  'tournaments.event_date is absent'
);

select ok(
  not exists (select 1 from public.stages where config ? 'schedule'),
  'no stage retains the legacy config.schedule key'
);

-- ---------------------------------------------------------------------------
-- Exact tournaments ACL
-- ---------------------------------------------------------------------------

select ok(
  not pg_catalog.has_table_privilege('anon', 'public.tournaments', 'SELECT')
  and not pg_catalog.has_table_privilege('anon', 'public.tournaments', 'INSERT')
  and not pg_catalog.has_table_privilege('anon', 'public.tournaments', 'UPDATE')
  and not pg_catalog.has_table_privilege('anon', 'public.tournaments', 'DELETE')
  and not pg_catalog.has_table_privilege('anon', 'public.tournaments', 'TRUNCATE'),
  'anon has no table-level read or write privilege on tournaments'
);

select is(
  (
    select pg_catalog.count(*)::integer
    from information_schema.column_privileges
    where table_schema = 'public'
      and table_name = 'tournaments'
      and grantee = 'anon'
  ),
  -- Cleanup installed seven anon SELECT columns (M4 added units); M16b
  -- (#173) revoked them: anon reads one tournament through
  -- get_public_tournament_v1, never the table.
  0,
  'anon has no tournament column privilege at all (M16b, #173)'
);

select ok(
  not pg_catalog.has_column_privilege(
    'anon', 'public.tournaments', 'owner_id', 'SELECT'
  )
  and not pg_catalog.has_column_privilege(
    'anon', 'public.tournaments', 'schedule_revision', 'SELECT'
  )
  and not pg_catalog.has_any_column_privilege(
    'anon', 'public.tournaments', 'INSERT'
  )
  and not pg_catalog.has_any_column_privilege(
    'anon', 'public.tournaments', 'UPDATE'
  ),
  'anon cannot read private columns or write any tournament column'
);

select ok(
  pg_catalog.has_table_privilege(
    'authenticated', 'public.tournaments', 'SELECT'
  )
  and pg_catalog.has_table_privilege(
    'authenticated', 'public.tournaments', 'DELETE'
  )
  and not pg_catalog.has_table_privilege(
    'authenticated', 'public.tournaments', 'INSERT'
  )
  and not pg_catalog.has_table_privilege(
    'authenticated', 'public.tournaments', 'UPDATE'
  )
  and not pg_catalog.has_table_privilege(
    'authenticated', 'public.tournaments', 'TRUNCATE'
  ),
  'authenticated keeps table SELECT and DELETE without broad writes or truncate'
);

select is(
  (
    select pg_catalog.array_agg(column_name order by column_name)::text
    from information_schema.column_privileges
    where table_schema = 'public'
      and table_name = 'tournaments'
      and grantee = 'authenticated'
      and privilege_type = 'INSERT'
  ),
  -- S11a-1 removed is_public: publication state is RPC-only. M4 grants no
  -- INSERT on units; new rows take the '{}' default.
  array['name', 'owner_id', 'public_slug', 'venue']::text,
  'authenticated has exactly the intended tournament INSERT columns'
);

select is(
  (
    select pg_catalog.array_agg(column_name order by column_name)::text
    from information_schema.column_privileges
    where table_schema = 'public'
      and table_name = 'tournaments'
      and grantee = 'authenticated'
      and privilege_type = 'UPDATE'
  ),
  -- S11a-1 narrowed UPDATE to the rename surface; M4 adds units; M10 (#44)
  -- adds the two 共用場地排法 columns; M12 adds the App listing choice.
  case
    when exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'tournaments' and column_name = 'listed_in_directory')
      then array['court_sharing', 'fill_idle_courts', 'listed_in_directory', 'name', 'units', 'venue']::text
    when pg_catalog.to_regprocedure('private.guard_tournament_schedule_policy_v1()') is not null
      then array['court_sharing', 'fill_idle_courts', 'name', 'units', 'venue']::text
    else array['name', 'units', 'venue']::text
  end,
  'authenticated has exactly the intended tournament UPDATE columns'
);

-- ---------------------------------------------------------------------------
-- RLS and the exact post-0004 policy catalog
-- ---------------------------------------------------------------------------

with protected_tables(table_name) as (
  values
    ('tournaments'), ('teams'), ('stages'), ('stage_entries'), ('matches'),
    ('divisions'), ('event_days'), ('courts'), ('division_courts'),
    ('division_days')
)
select ok(
  pg_catalog.bool_and(table_class.relrowsecurity),
  'RLS remains enabled on every public tournament graph table'
)
from protected_tables
join pg_catalog.pg_class as table_class
  on table_class.oid = ('public.' || protected_tables.table_name)::pg_catalog.regclass;

with protected_tables(table_name) as (
  values
    ('tournaments'), ('teams'), ('stages'), ('stage_entries'), ('matches'),
    ('divisions'), ('event_days'), ('courts'), ('division_courts'),
    ('division_days')
), expected(policy_name, table_name, command_name, roles) as (
  -- M15 (#172) made tournaments_public_read anon only and M16b (#173)
  -- dropped it; M18c (#181 S3) dropped the child tables' *_public_read
  -- (public pages read through get_public_board_v1), so only the four owner
  -- policies per table remain. M29 (#269) dropped stages_owner_update and
  -- stages_owner_delete (owners change stages only through the stage RPCs),
  -- so stages keeps exactly its select and insert owner policies.
  select table_name || '_owner_' || operation.suffix, table_name,
    operation.command_name, array['authenticated']::name[]
  from protected_tables
  cross join (values
    ('select', 'SELECT'), ('insert', 'INSERT'),
    ('update', 'UPDATE'), ('delete', 'DELETE')
  ) as operation(suffix, command_name)
  where not (table_name = 'stages' and operation.suffix in ('update', 'delete'))
), actual as (
  select policyname::text, tablename::text, cmd, roles
  from pg_catalog.pg_policies
  where schemaname = 'public'
    and tablename in (select table_name from protected_tables)
)
select ok(
  not exists (
    (select * from expected except select * from actual)
    union all
    (select * from actual except select * from expected)
  ),
  'the exact post-0004 policy names, tables, commands and roles are unchanged'
);

select ok(
  (
    select pg_catalog.pg_get_expr(policy.polqual, policy.polrelid)
    from pg_catalog.pg_policy as policy
    where policy.polrelid = 'public.tournaments'::pg_catalog.regclass
      and policy.polname = 'tournaments_owner_delete'
  ) = 'private.lock_owned_tournament(id)',
  'tournaments_owner_delete still calls the blocking owner lock helper'
);

select ok(
  not exists (
    select 1
    from pg_catalog.pg_policy as policy
    join pg_catalog.pg_class as table_class on table_class.oid = policy.polrelid
    join pg_catalog.pg_namespace as table_schema
      on table_schema.oid = table_class.relnamespace
    where table_schema.nspname = 'public'
      and table_class.relname in (
        'tournaments', 'teams', 'stages', 'stage_entries', 'matches',
        'divisions', 'event_days', 'courts', 'division_courts', 'division_days'
      )
      and (
        policy.polpermissive is not true
        or policy.polname like '%_public_read'
          and (
            policy.polcmd <> 'r'
            or policy.polwithcheck is not null
            or pg_catalog.pg_get_expr(policy.polqual, policy.polrelid)
              not in (
                'is_public',
                'private.tournament_is_public(tournament_id)'
              )
          )
        or policy.polname like '%_owner_select'
          and (policy.polcmd <> 'r' or policy.polqual is null
            or policy.polwithcheck is not null)
        or policy.polname like '%_owner_insert'
          and (policy.polcmd <> 'a' or policy.polqual is not null
            or policy.polwithcheck is null)
        or policy.polname like '%_owner_update'
          and (policy.polcmd <> 'w' or policy.polqual is null
            or policy.polwithcheck is null)
        or policy.polname like '%_owner_delete'
          and (policy.polcmd <> 'd' or policy.polqual is null
            or policy.polwithcheck is not null)
      )
  ),
  'all retained policies preserve their permissive command and predicate shape'
);

-- ---------------------------------------------------------------------------
-- DELETE-only guard shape and closed EXECUTE ACL
-- ---------------------------------------------------------------------------

select ok(
  (
    select pg_catalog.count(*) = 1
      and pg_catalog.bool_and(
        trigger.tgtype = 11
        and trigger.tgfoid =
          'private.guard_tournament_schedule_change()'::pg_catalog.regprocedure
        and pg_catalog.pg_get_triggerdef(trigger.oid) not ilike '%event_date%'
      )
    from pg_catalog.pg_trigger as trigger
    where trigger.tgrelid = 'public.tournaments'::pg_catalog.regclass
      and trigger.tgname = 'tournaments_schedule_change_guard'
      and not trigger.tgisinternal
  ),
  'schedule-change guard is exactly one row-level BEFORE DELETE trigger'
);

select ok(
  (
    select procedure.provolatile = 'v'
      and procedure.prosecdef
      and (
        select pg_catalog.count(*) = 1
          and pg_catalog.min(option.option_value) in ('', '""')
        from pg_catalog.pg_options_to_table(
          coalesce(procedure.proconfig, array[]::text[])
        ) as option
        where option.option_name = 'search_path'
      )
    from pg_catalog.pg_proc as procedure
    where procedure.oid =
      'private.guard_tournament_schedule_change()'::pg_catalog.regprocedure
  ),
  'DELETE guard is VOLATILE SECURITY DEFINER with one effective empty search_path'
);

select ok(
  not exists (
    select 1
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(
        procedure.proacl,
        pg_catalog.acldefault('f', procedure.proowner)
      )
    ) as privilege
    where procedure.oid =
      'private.guard_tournament_schedule_change()'::pg_catalog.regprocedure
      and privilege.grantee = 0
      and privilege.privilege_type = 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon', 'private.guard_tournament_schedule_change()', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'authenticated', 'private.guard_tournament_schedule_change()', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role', 'private.guard_tournament_schedule_change()', 'EXECUTE'
  ),
  'DELETE guard EXECUTE is closed to PUBLIC and every API role'
);

-- ---------------------------------------------------------------------------
-- Transactional, isolated live fixtures
-- ---------------------------------------------------------------------------

insert into auth.users (id, email)
values (
  '00000000-0000-4000-8000-00000000f500',
  'stm-cleanup-f500@example.test'
);

insert into public.tournaments (
  id, owner_id, name, venue, public_slug, is_public
)
values
  (
    '10000000-0000-4000-8000-00000000f500',
    '00000000-0000-4000-8000-00000000f500',
    'Cleanup legacy fixture', 'Legacy venue', 'stm-cleanup-legacy-f500', true
  ),
  (
    '10000000-0000-4000-8000-00000000f501',
    '00000000-0000-4000-8000-00000000f500',
    'Cleanup clean fixture', 'Clean venue', 'stm-cleanup-clean-f501', false
  );

insert into public.divisions (id, tournament_id, name, division_order)
values
  (
    '20000000-0000-4000-8000-00000000f500',
    '10000000-0000-4000-8000-00000000f500', 'Legacy division', 1
  ),
  (
    '20000000-0000-4000-8000-00000000f501',
    '10000000-0000-4000-8000-00000000f501', 'Clean division', 1
  );

insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
)
values
  (
    '50000000-0000-4000-8000-00000000f500',
    '10000000-0000-4000-8000-00000000f500',
    '20000000-0000-4000-8000-00000000f500', 1, 'Legacy one',
    'round_robin', '{"schedule":{"legacy":true},"keep":"one"}'::jsonb
  ),
  (
    '50000000-0000-4000-8000-00000000f502',
    '10000000-0000-4000-8000-00000000f500',
    '20000000-0000-4000-8000-00000000f500', 2, 'Legacy two',
    'single_elim', '{"schedule":[1,2],"keep":"two"}'::jsonb
  ),
  (
    '50000000-0000-4000-8000-00000000f501',
    '10000000-0000-4000-8000-00000000f501',
    '20000000-0000-4000-8000-00000000f501', 1, 'Already clean',
    'round_robin', '{"keep":"clean"}'::jsonb
  );

update public.tournaments
set schedule_revision = 0
where id in (
  '10000000-0000-4000-8000-00000000f500',
  '10000000-0000-4000-8000-00000000f501'
);
select pg_catalog.set_config('private.schedule_revision_markers', '', true);

update public.stages
set config = config - 'schedule'
where tournament_id = '10000000-0000-4000-8000-00000000f500'
  and config ? 'schedule';

select ok(
  (
    select schedule_revision = 1
    from public.tournaments
    where id = '10000000-0000-4000-8000-00000000f500'
  )
  and (
    select schedule_revision = 0
    from public.tournaments
    where id = '10000000-0000-4000-8000-00000000f501'
  )
  and not exists (
    select 1 from public.stages
    where tournament_id = '10000000-0000-4000-8000-00000000f500'
      and config ? 'schedule'
  ),
  'multi-stage cleanup bumps its tournament once and leaves a clean tournament unchanged'
);

select ok(
  (select config = '{"keep":"one"}'::jsonb from public.stages
    where id = '50000000-0000-4000-8000-00000000f500')
  and (select config = '{"keep":"two"}'::jsonb from public.stages
    where id = '50000000-0000-4000-8000-00000000f502')
  and (select config = '{"keep":"clean"}'::jsonb from public.stages
    where id = '50000000-0000-4000-8000-00000000f501'),
  'cleanup removes only schedule keys and preserves unrelated JSON'
);

-- A public fixture proves the grants at execution time, not only in catalogs.
-- M16b (#173): even the formerly public columns are a permission error now.
set local role anon;
select throws_ok(
  $query$select id, name, venue, public_slug, is_public, created_at
    from public.tournaments
    where id = '10000000-0000-4000-8000-00000000f500'$query$,
  '42501',
  'permission denied for table tournaments',
  'anon cannot select even the formerly public projection (M16b, #173)'
);
select throws_ok(
  $query$select owner_id from public.tournaments
    where id = '10000000-0000-4000-8000-00000000f500'$query$,
  '42501',
  'permission denied for table tournaments',
  'anon cannot select owner_id'
);
select throws_ok(
  $query$select schedule_revision from public.tournaments
    where id = '10000000-0000-4000-8000-00000000f500'$query$,
  '42501',
  'permission denied for table tournaments',
  'anon cannot select schedule_revision'
);
reset role;

select * from finish();
rollback;
