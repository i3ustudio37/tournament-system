begin;
select no_plan();

-- 0004 EXPAND runs every schedule/resource mutation behind one revision token.
-- The production code stores its "already bumped in this transaction" marker
-- in a transaction-local setting. pgTAP wraps this whole file in one transaction,
-- so each simulated HTTP request explicitly clears that marker before calling an
-- RPC; a real request gets the same empty state from its fresh transaction.
create function pg_temp.begin_request(p_user_id uuid)
returns void
language plpgsql
as $$
begin
  perform pg_catalog.set_config(
    'request.jwt.claim.sub',
    p_user_id::text,
    true
  );
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object(
      'sub', p_user_id::text,
      'role', 'authenticated'
    )::text,
    true
  );
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;

create temporary table rpc_cases (
  name text primary key,
  tournament_id uuid not null,
  state_tournament_ids uuid[] not null,
  before_revision bigint not null,
  before_state jsonb not null,
  result jsonb
) on commit drop;

-- Capture the complete schedule/resource surface for one or more tournaments.
-- Rejection checks compare this value byte-for-byte so they cannot pass merely
-- because an RPC returned the expected error code while partially mutating rows.
create function pg_temp.schedule_state(p_tournament_ids uuid[])
returns jsonb
language sql
stable
set search_path = ''
as $$
select pg_catalog.jsonb_build_object(
  'tournaments', coalesce((
    select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(row_value) order by row_value.id)
    from public.tournaments as row_value
    where row_value.id = any(p_tournament_ids)
  ), '[]'::jsonb),
  'divisions', coalesce((
    select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(row_value) order by row_value.id)
    from public.divisions as row_value
    where row_value.tournament_id = any(p_tournament_ids)
  ), '[]'::jsonb),
  'event_days', coalesce((
    select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(row_value) order by row_value.id)
    from public.event_days as row_value
    where row_value.tournament_id = any(p_tournament_ids)
  ), '[]'::jsonb),
  'courts', coalesce((
    select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(row_value) order by row_value.id)
    from public.courts as row_value
    where row_value.tournament_id = any(p_tournament_ids)
  ), '[]'::jsonb),
  'division_courts', coalesce((
    select pg_catalog.jsonb_agg(
      pg_catalog.to_jsonb(row_value)
      order by row_value.division_id, row_value.court_id
    )
    from public.division_courts as row_value
    where row_value.tournament_id = any(p_tournament_ids)
  ), '[]'::jsonb),
  'division_days', coalesce((
    select pg_catalog.jsonb_agg(
      pg_catalog.to_jsonb(row_value)
      order by row_value.division_id, row_value.event_day_id
    )
    from public.division_days as row_value
    where row_value.tournament_id = any(p_tournament_ids)
  ), '[]'::jsonb),
  'teams', coalesce((
    select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(row_value) order by row_value.id)
    from public.teams as row_value
    where row_value.tournament_id = any(p_tournament_ids)
  ), '[]'::jsonb),
  'stages', coalesce((
    select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(row_value) order by row_value.id)
    from public.stages as row_value
    where row_value.tournament_id = any(p_tournament_ids)
  ), '[]'::jsonb),
  'stage_entries', coalesce((
    select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(row_value) order by row_value.id)
    from public.stage_entries as row_value
    where row_value.tournament_id = any(p_tournament_ids)
  ), '[]'::jsonb),
  'matches', coalesce((
    select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(row_value) order by row_value.id)
    from public.matches as row_value
    where row_value.tournament_id = any(p_tournament_ids)
  ), '[]'::jsonb)
);
$$;

create function pg_temp.begin_case(
  p_name text,
  p_tournament_id uuid,
  p_state_tournament_ids uuid[] default null
)
returns void
language sql
volatile
set search_path = ''
as $$
insert into pg_temp.rpc_cases (
  name, tournament_id, state_tournament_ids, before_revision, before_state
)
select
  p_name,
  p_tournament_id,
  coalesce(p_state_tournament_ids, array[p_tournament_id]),
  tournament.schedule_revision,
  pg_temp.schedule_state(
    coalesce(p_state_tournament_ids, array[p_tournament_id])
  )
from public.tournaments as tournament
where tournament.id = p_tournament_id;
$$;

create function pg_temp.case_unchanged(p_name text)
returns boolean
language sql
stable
set search_path = ''
as $$
select coalesce((
  select
    tournament.id is not null
    and snapshot.before_revision = tournament.schedule_revision
    and snapshot.before_state = pg_temp.schedule_state(snapshot.state_tournament_ids)
  from pg_temp.rpc_cases as snapshot
  left join public.tournaments as tournament
    on tournament.id = snapshot.tournament_id
  where snapshot.name = p_name
), false);
$$;

create function pg_temp.case_revision_bumped(p_name text)
returns boolean
language sql
stable
set search_path = ''
as $$
select coalesce(
  (snapshot.result ->> 'revision')::bigint = snapshot.before_revision + 1
  and tournament.schedule_revision = (snapshot.result ->> 'revision')::bigint,
  false
)
from pg_temp.rpc_cases as snapshot
join public.tournaments as tournament on tournament.id = snapshot.tournament_id
where snapshot.name = p_name;
$$;

-- RPC expressions execute as authenticated; only the result column on this
-- transaction-local recorder is writable by that role.
grant select on pg_temp.rpc_cases to authenticated;
grant update (result) on pg_temp.rpc_cases to authenticated;

-- ---------------------------------------------------------------------------
-- ACL and privileged-function shape
-- ---------------------------------------------------------------------------

with signatures(signature) as (
  values
    ('public.replace_division_resources(uuid,uuid,bigint,uuid[],jsonb)'),
    ('public.edit_event_day(uuid,uuid,bigint,integer,integer,jsonb)'),
    ('public.delete_last_event_day(uuid,uuid,bigint)'),
    ('public.delete_court(uuid,uuid,bigint)'),
    ('public.reorder_division(uuid,uuid,bigint,text)'),
    ('public.delete_division(uuid,uuid,bigint,text)')
)
select ok(
  pg_catalog.bool_and(
    pg_catalog.has_function_privilege('authenticated', signature, 'EXECUTE')
  ),
  'authenticated can execute every atomic resource RPC'
)
from signatures;

with signatures(signature) as (
  values
    ('public.replace_division_resources(uuid,uuid,bigint,uuid[],jsonb)'),
    ('public.edit_event_day(uuid,uuid,bigint,integer,integer,jsonb)'),
    ('public.delete_last_event_day(uuid,uuid,bigint)'),
    ('public.delete_court(uuid,uuid,bigint)'),
    ('public.reorder_division(uuid,uuid,bigint,text)'),
    ('public.delete_division(uuid,uuid,bigint,text)')
)
select ok(
  pg_catalog.bool_and(
    not pg_catalog.has_function_privilege('anon', signature, 'EXECUTE')
  ),
  'anon cannot execute any atomic resource RPC'
)
from signatures;

with signatures(signature) as (
  values
    ('public.replace_division_resources(uuid,uuid,bigint,uuid[],jsonb)'),
    ('public.edit_event_day(uuid,uuid,bigint,integer,integer,jsonb)'),
    ('public.delete_last_event_day(uuid,uuid,bigint)'),
    ('public.delete_court(uuid,uuid,bigint)'),
    ('public.reorder_division(uuid,uuid,bigint,text)'),
    ('public.delete_division(uuid,uuid,bigint,text)')
)
select ok(
  pg_catalog.bool_and(
    not pg_catalog.has_function_privilege('service_role', signature, 'EXECUTE')
  ),
  'service_role cannot bypass the owner-checked resource RPC surface'
)
from signatures;

with resource_tables(table_name) as (
  values
    ('public.event_days'),
    ('public.courts'),
    ('public.divisions'),
    ('public.division_courts'),
    ('public.division_days')
)
select ok(
  pg_catalog.bool_and(
    pg_catalog.has_table_privilege('authenticated', table_name, 'SELECT')
  ),
  'authenticated retains SELECT on all resource tables'
)
from resource_tables;

with resource_tables(table_name) as (
  values
    ('public.event_days'),
    ('public.courts'),
    ('public.divisions'),
    ('public.division_courts'),
    ('public.division_days')
)
select ok(
  pg_catalog.bool_and(
    not pg_catalog.has_table_privilege('authenticated', table_name, 'INSERT')
    and not pg_catalog.has_table_privilege('authenticated', table_name, 'UPDATE')
    and not pg_catalog.has_table_privilege('authenticated', table_name, 'DELETE')
  ),
  'resource tables expose no table-level INSERT, UPDATE or DELETE'
)
from resource_tables;

select ok(
  not pg_catalog.has_table_privilege(
    'authenticated', 'public.tournaments', 'INSERT'
  )
  and not pg_catalog.has_table_privilege(
    'authenticated', 'public.tournaments', 'UPDATE'
  )
  and pg_catalog.has_table_privilege(
    'authenticated', 'public.tournaments', 'DELETE'
  ),
  'tournaments keeps owner-RLS DELETE but no table-level INSERT or UPDATE'
);

select ok(
  pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'owner_id', 'INSERT'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'name', 'INSERT'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'venue', 'INSERT'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'public_slug', 'INSERT'
  )
  -- S11a-1: publication state is RPC-only (publish_tournament/cancel_tournament).
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'is_public', 'INSERT'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'published_at', 'INSERT'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'id', 'INSERT'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'created_at', 'INSERT'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'schedule_revision', 'INSERT'
  ),
  'tournament INSERT is restricted to the exact client column list'
);

select ok(
  pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'name', 'UPDATE'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'venue', 'UPDATE'
  )
  -- S11a-1: slug and publication state are no longer client-updatable.
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'public_slug', 'UPDATE'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'is_public', 'UPDATE'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'published_at', 'UPDATE'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'id', 'UPDATE'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'owner_id', 'UPDATE'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'created_at', 'UPDATE'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.tournaments', 'schedule_revision', 'UPDATE'
  ),
  'tournament UPDATE is restricted to the exact client column list'
);

select ok(
  pg_catalog.has_column_privilege(
    'authenticated', 'public.event_days', 'tournament_id', 'INSERT'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.event_days', 'day_date', 'INSERT'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.event_days', 'day_order', 'INSERT'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.event_days', 'start_minute', 'INSERT'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.event_days', 'end_minute', 'INSERT'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.event_days', 'breaks', 'INSERT'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.event_days', 'id', 'INSERT'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.courts', 'tournament_id', 'INSERT'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.courts', 'court_no', 'INSERT'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.courts', 'name', 'INSERT'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.divisions', 'tournament_id', 'INSERT'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.divisions', 'name', 'INSERT'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.divisions', 'division_order', 'INSERT'
  ),
  'resource creation retains only the intended column-level grants'
);

select ok(
  pg_catalog.has_column_privilege(
    'authenticated', 'public.courts', 'name', 'UPDATE'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.courts', 'id', 'UPDATE'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.courts', 'tournament_id', 'UPDATE'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.courts', 'court_no', 'UPDATE'
  )
  and pg_catalog.has_column_privilege(
    'authenticated', 'public.divisions', 'name', 'UPDATE'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.divisions', 'id', 'UPDATE'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.divisions', 'tournament_id', 'UPDATE'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.divisions', 'division_order', 'UPDATE'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.divisions', 'created_at', 'UPDATE'
  ),
  'only court and division names are directly UPDATE-able resource columns'
);

with client_tables(table_name) as (
  values
    ('public.tournaments'),
    ('public.event_days'),
    ('public.courts'),
    ('public.divisions'),
    ('public.division_courts'),
    ('public.division_days')
)
select ok(
  pg_catalog.bool_and(
    not pg_catalog.has_table_privilege('anon', table_name, 'INSERT')
    and not pg_catalog.has_table_privilege('anon', table_name, 'UPDATE')
    and not pg_catalog.has_table_privilege('anon', table_name, 'DELETE')
    and not pg_catalog.has_any_column_privilege('anon', table_name, 'INSERT')
    and not pg_catalog.has_any_column_privilege('anon', table_name, 'UPDATE')
  ),
  'anon has no direct table-level or column-level writes on tournament resources'
)
from client_tables;

select ok(
  not pg_catalog.has_any_column_privilege(
    'authenticated', 'public.division_courts', 'INSERT'
  )
  and not pg_catalog.has_any_column_privilege(
    'authenticated', 'public.division_days', 'INSERT'
  )
  and not pg_catalog.has_any_column_privilege(
    'authenticated', 'public.division_courts', 'UPDATE'
  )
  and not pg_catalog.has_any_column_privilege(
    'authenticated', 'public.division_days', 'UPDATE'
  )
  and not pg_catalog.has_any_column_privilege(
    'authenticated', 'public.event_days', 'UPDATE'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.courts', 'id', 'INSERT'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.divisions', 'id', 'INSERT'
  )
  and not pg_catalog.has_column_privilege(
    'authenticated', 'public.divisions', 'created_at', 'INSERT'
  ),
  'allocation writes, event-day updates and generated resource columns stay closed'
);

with signatures(signature) as (
  values
    ('public.replace_division_resources(uuid,uuid,bigint,uuid[],jsonb)'),
    ('public.edit_event_day(uuid,uuid,bigint,integer,integer,jsonb)'),
    ('public.delete_last_event_day(uuid,uuid,bigint)'),
    ('public.delete_court(uuid,uuid,bigint)'),
    ('public.reorder_division(uuid,uuid,bigint,text)'),
    ('public.delete_division(uuid,uuid,bigint,text)')
), exact_functions as (
  select procedure.*
  from signatures
  join pg_catalog.pg_proc as procedure
    on procedure.oid = signatures.signature::pg_catalog.regprocedure
)
select ok(
  pg_catalog.count(*) = 6
  and pg_catalog.bool_and(
    exact_functions.prosecdef
    and (
      -- PG17 may expose the canonical effective-empty value as either the
      -- empty string or a quoted empty identifier. Confirm the raw form at
      -- first runtime. Exactly one parsed search_path option is required, so
      -- missing, duplicate, mixed or non-empty values fail closed.
      select
        pg_catalog.count(*) = 1
        and pg_catalog.min(option.option_value) in ('', '""')
      from pg_catalog.pg_options_to_table(
        coalesce(exact_functions.proconfig, array[]::text[])
      ) as option
      where option.option_name = 'search_path'
    )
  ),
  'the exact six RPCs are SECURITY DEFINER with one parsed empty search_path'
)
from exact_functions;

-- ---------------------------------------------------------------------------
-- Trusted fixture
-- ---------------------------------------------------------------------------

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-000000000001', 'owner@example.test'),
  ('00000000-0000-4000-8000-000000000002', 'intruder@example.test');

insert into public.tournaments (
  id, owner_id, name, public_slug, is_public
)
values
  ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'Auth fixture', 'test-auth', false),
  ('10000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'Edit fixture', 'test-edit', false),
  ('10000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001', 'Day fixture', 'test-day', false),
  ('10000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000001', 'Court fixture', 'test-court', false),
  ('10000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000001', 'Reorder fixture', 'test-order', false),
  ('10000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-000000000001', 'Delete division fixture', 'test-delete', false),
  ('10000000-0000-4000-8000-000000000007', '00000000-0000-4000-8000-000000000001', 'Allocation fixture', 'test-allocation', false),
  ('10000000-0000-4000-8000-000000000008', '00000000-0000-4000-8000-000000000001', 'Owner delete fixture', 'test-owner-delete', false);

insert into public.divisions (
  id, tournament_id, name, division_order
)
values
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'Auth division', 1),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 'Edit division', 1),
  ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', 'Day division', 1),
  ('20000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000004', 'Court division', 1),
  ('20000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000005', 'First division', 1),
  ('20000000-0000-4000-8000-000000000015', '10000000-0000-4000-8000-000000000005', 'Second division', 5),
  ('20000000-0000-4000-8000-000000000025', '10000000-0000-4000-8000-000000000005', 'Unmoved division', 9),
  ('20000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000006', 'Delete me', 1),
  ('20000000-0000-4000-8000-000000000016', '10000000-0000-4000-8000-000000000006', 'Keep me', 5),
  ('20000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000007', 'Allocation division', 1),
  ('20000000-0000-4000-8000-000000000017', '10000000-0000-4000-8000-000000000007', 'Allocation sibling', 2),
  ('20000000-0000-4000-8000-000000000008', '10000000-0000-4000-8000-000000000008', 'Owner delete child', 1);

insert into public.event_days (
  id, tournament_id, day_date, day_order, start_minute, end_minute, breaks
)
values
  ('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '2026-08-15', 1, 540, 1080, '[]'),
  ('30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', '2026-08-15', 1, 540, 1080, '[]'),
  ('30000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', '2026-08-15', 1, 540, 1080, '[]'),
  ('30000000-0000-4000-8000-000000000013', '10000000-0000-4000-8000-000000000003', '2026-08-16', 2, 540, 1080, '[]'),
  ('30000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000004', '2026-08-15', 1, 540, 1080, '[]'),
  ('30000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000005', '2026-08-15', 1, 540, 1080, '[]'),
  ('30000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000006', '2026-08-15', 1, 540, 1080, '[]'),
  ('30000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000007', '2026-08-15', 1, 540, 1080, '[]'),
  ('30000000-0000-4000-8000-000000000008', '10000000-0000-4000-8000-000000000008', '2026-08-15', 1, 540, 1080, '[]');

insert into public.courts (id, tournament_id, court_no, name)
values
  ('40000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 1, 'Foreign court'),
  ('40000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000004', 1, 'Court one'),
  ('40000000-0000-4000-8000-000000000014', '10000000-0000-4000-8000-000000000004', 2, 'Court two'),
  ('40000000-0000-4000-8000-000000000024', '10000000-0000-4000-8000-000000000004', 3, 'Court three'),
  ('40000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000007', 1, 'Allocation one'),
  ('40000000-0000-4000-8000-000000000017', '10000000-0000-4000-8000-000000000007', 2, 'Allocation two'),
  ('40000000-0000-4000-8000-000000000008', '10000000-0000-4000-8000-000000000008', 1, 'Owner delete court');

insert into public.division_days (
  tournament_id, division_id, event_day_id, start_minute, end_minute
)
values
  ('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000002', 600, 1000),
  ('10000000-0000-4000-8000-000000000007', '20000000-0000-4000-8000-000000000007', '30000000-0000-4000-8000-000000000007', null, null),
  ('10000000-0000-4000-8000-000000000007', '20000000-0000-4000-8000-000000000017', '30000000-0000-4000-8000-000000000007', 650, 950);

insert into public.division_courts (
  tournament_id, division_id, court_id, court_no
)
values
  ('10000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000004', '40000000-0000-4000-8000-000000000004', 1),
  ('10000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000004', '40000000-0000-4000-8000-000000000014', 2),
  ('10000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000004', '40000000-0000-4000-8000-000000000024', 3),
  ('10000000-0000-4000-8000-000000000007', '20000000-0000-4000-8000-000000000007', '40000000-0000-4000-8000-000000000007', 1),
  ('10000000-0000-4000-8000-000000000007', '20000000-0000-4000-8000-000000000017', '40000000-0000-4000-8000-000000000007', 1);

insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
)
values
  ('50000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 1, 'Edit stage', 'round_robin', '{}'),
  ('50000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000003', 1, 'Day stage', 'round_robin', '{}'),
  ('50000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000005', '20000000-0000-4000-8000-000000000005', 1, 'Reorder stage', 'round_robin', '{}'),
  ('50000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000006', '20000000-0000-4000-8000-000000000006', 1, 'Delete stage', 'round_robin', '{}'),
  ('50000000-0000-4000-8000-000000000016', '10000000-0000-4000-8000-000000000006', '20000000-0000-4000-8000-000000000016', 1, 'Sibling stage', 'round_robin', '{}'),
  ('50000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000007', '20000000-0000-4000-8000-000000000007', 1, 'Allocation stage', 'round_robin', '{}');

insert into public.teams (
  id, tournament_id, division_id, name, team_no
)
values
  ('60000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000006', '20000000-0000-4000-8000-000000000006', 'Delete team', 1),
  ('60000000-0000-4000-8000-000000000016', '10000000-0000-4000-8000-000000000006', '20000000-0000-4000-8000-000000000016', 'Sibling team', 2);

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  status, score_a, score_b, court_no, scheduled_at
)
values
  ('70000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000002', 'edit:m1', 1, 'pending', null, null, 1, '2026-08-15 09:00+08'),
  ('70000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000003', '50000000-0000-4000-8000-000000000003', 'day:m1', 1, 'playing', null, null, 1, '2026-08-16 09:00+08'),
  ('70000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000005', '20000000-0000-4000-8000-000000000005', '50000000-0000-4000-8000-000000000005', 'order:m1', 1, 'pending', null, null, 1, '2026-08-15 09:00+08'),
  ('70000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000006', '20000000-0000-4000-8000-000000000006', '50000000-0000-4000-8000-000000000006', 'delete:m1', 1, 'done', 13, 7, 1, '2026-08-15 09:00+08'),
  ('70000000-0000-4000-8000-000000000016', '10000000-0000-4000-8000-000000000006', '20000000-0000-4000-8000-000000000016', '50000000-0000-4000-8000-000000000016', 'sibling:m1', 1, 'pending', null, null, 1, '2026-08-15 10:00+08'),
  ('70000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000007', '20000000-0000-4000-8000-000000000007', '50000000-0000-4000-8000-000000000007', 'allocation:m1', 1, 'pending', null, null, 1, '2026-08-15 09:00+08');

-- Owner RLS visibility is verified under the real authenticated role, not via
-- the postgres test owner. The same untrusted tournament UUID returns no rows
-- for a different JWT subject.
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (
    select pg_catalog.count(*)
    from public.event_days
    where tournament_id = '10000000-0000-4000-8000-000000000001'
  ),
  1::bigint,
  'the owner can read their event day through RLS'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-000000000002');
set local role authenticated;
select is(
  (
    select pg_catalog.count(*)
    from public.event_days
    where tournament_id = '10000000-0000-4000-8000-000000000001'
  ),
  0::bigint,
  'another authenticated user cannot read the owner event day'
);
reset role;

-- Tournament DELETE intentionally remains table-level and is closed by owner
-- RLS. A non-owner DELETE is a successful zero-row statement with no effects.
select pg_temp.begin_case(
  'direct_delete_non_owner',
  '10000000-0000-4000-8000-000000000001'
);
select pg_temp.begin_request('00000000-0000-4000-8000-000000000002');
set local role authenticated;
delete from public.tournaments
where id = '10000000-0000-4000-8000-000000000001';
reset role;
select ok(
  pg_temp.case_unchanged('direct_delete_non_owner'),
  'non-owner direct tournament DELETE preserves the tournament and children'
);

select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
delete from public.tournaments
where id = '10000000-0000-4000-8000-000000000008';
reset role;
select ok(
  not exists (
    select 1 from public.tournaments
    where id = '10000000-0000-4000-8000-000000000008'
  )
  and not exists (
    select 1 from public.divisions
    where tournament_id = '10000000-0000-4000-8000-000000000008'
  )
  and not exists (
    select 1 from public.event_days
    where tournament_id = '10000000-0000-4000-8000-000000000008'
  )
  and not exists (
    select 1 from public.courts
    where tournament_id = '10000000-0000-4000-8000-000000000008'
  ),
  'owner direct tournament DELETE succeeds and cascades deterministic children'
);

-- ---------------------------------------------------------------------------
-- BOLA closure: every RPC rejects a non-owner under authenticated
-- ---------------------------------------------------------------------------

select pg_temp.begin_case('attacker_edit_event_day', '10000000-0000-4000-8000-000000000002');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000002');
set local role authenticated;
update rpc_cases set result = public.edit_event_day(
  '10000000-0000-4000-8000-000000000002',
  '30000000-0000-4000-8000-000000000002', 0, 540, 1080, '[]'
) where name = 'attacker_edit_event_day';
reset role;

select pg_temp.begin_case('attacker_delete_last_event_day', '10000000-0000-4000-8000-000000000003');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000002');
set local role authenticated;
update rpc_cases set result = public.delete_last_event_day(
  '10000000-0000-4000-8000-000000000003',
  '30000000-0000-4000-8000-000000000013', 0
) where name = 'attacker_delete_last_event_day';
reset role;

select pg_temp.begin_case('attacker_delete_court', '10000000-0000-4000-8000-000000000004');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000002');
set local role authenticated;
update rpc_cases set result = public.delete_court(
  '10000000-0000-4000-8000-000000000004',
  '40000000-0000-4000-8000-000000000014', 0
) where name = 'attacker_delete_court';
reset role;

select pg_temp.begin_case('attacker_reorder_division', '10000000-0000-4000-8000-000000000005');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000002');
set local role authenticated;
update rpc_cases set result = public.reorder_division(
  '10000000-0000-4000-8000-000000000005',
  '20000000-0000-4000-8000-000000000005', 0, 'down'
) where name = 'attacker_reorder_division';
reset role;

select pg_temp.begin_case('attacker_delete_division', '10000000-0000-4000-8000-000000000006');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000002');
set local role authenticated;
update rpc_cases set result = public.delete_division(
  '10000000-0000-4000-8000-000000000006',
  '20000000-0000-4000-8000-000000000006', 0, 'Delete me'
) where name = 'attacker_delete_division';
reset role;

select pg_temp.begin_case('attacker_replace_division_resources', '10000000-0000-4000-8000-000000000007');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000002');
set local role authenticated;
update rpc_cases set result = public.replace_division_resources(
  '10000000-0000-4000-8000-000000000007',
  '20000000-0000-4000-8000-000000000007', 0,
  array['40000000-0000-4000-8000-000000000007']::uuid[],
  '[{"event_day_id":"30000000-0000-4000-8000-000000000007","start_minute":null,"end_minute":null}]'
) where name = 'attacker_replace_division_resources';
reset role;

select is(
  (
    select pg_catalog.count(*)
    from rpc_cases
    where name like 'attacker_%' and result ->> 'code' = 'not_owner'
  ),
  6::bigint,
  'all six RPCs reject a non-owner under authenticated'
);
select ok(
  (
    select pg_catalog.bool_and(pg_temp.case_unchanged(name))
    from rpc_cases where name like 'attacker_%'
  ),
  'all six non-owner rejections preserve revisions and complete schedule state'
);

-- ---------------------------------------------------------------------------
-- Foreign child and membership payloads
-- ---------------------------------------------------------------------------

select pg_temp.begin_case(
  'foreign_edit_day', '10000000-0000-4000-8000-000000000002',
  array['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002']::uuid[]
);
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.edit_event_day(
  '10000000-0000-4000-8000-000000000002',
  '30000000-0000-4000-8000-000000000001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
  540, 1080, '[]'
) where name = 'foreign_edit_day';
reset role;

select pg_temp.begin_case(
  'foreign_delete_day', '10000000-0000-4000-8000-000000000003',
  array['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003']::uuid[]
);
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.delete_last_event_day(
  '10000000-0000-4000-8000-000000000003',
  '30000000-0000-4000-8000-000000000001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000003')
) where name = 'foreign_delete_day';
reset role;

select pg_temp.begin_case(
  'foreign_delete_court', '10000000-0000-4000-8000-000000000004',
  array['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004']::uuid[]
);
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.delete_court(
  '10000000-0000-4000-8000-000000000004',
  '40000000-0000-4000-8000-000000000001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000004')
) where name = 'foreign_delete_court';
reset role;

select pg_temp.begin_case(
  'foreign_reorder_division', '10000000-0000-4000-8000-000000000005',
  array['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000005']::uuid[]
);
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.reorder_division(
  '10000000-0000-4000-8000-000000000005',
  '20000000-0000-4000-8000-000000000001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000005'),
  'down'
) where name = 'foreign_reorder_division';
reset role;

select pg_temp.begin_case(
  'foreign_delete_division', '10000000-0000-4000-8000-000000000006',
  array['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000006']::uuid[]
);
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.delete_division(
  '10000000-0000-4000-8000-000000000006',
  '20000000-0000-4000-8000-000000000001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000006'),
  'Auth division'
) where name = 'foreign_delete_division';
reset role;

select pg_temp.begin_case(
  'foreign_replace_division', '10000000-0000-4000-8000-000000000007',
  array['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000007']::uuid[]
);
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.replace_division_resources(
  '10000000-0000-4000-8000-000000000007',
  '20000000-0000-4000-8000-000000000001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000007'),
  array['40000000-0000-4000-8000-000000000007']::uuid[],
  '[{"event_day_id":"30000000-0000-4000-8000-000000000007","start_minute":null,"end_minute":null}]'
) where name = 'foreign_replace_division';
reset role;

select pg_temp.begin_case(
  'foreign_replace_court', '10000000-0000-4000-8000-000000000007',
  array['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000007']::uuid[]
);
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.replace_division_resources(
  '10000000-0000-4000-8000-000000000007',
  '20000000-0000-4000-8000-000000000007',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000007'),
  array['40000000-0000-4000-8000-000000000001']::uuid[],
  '[{"event_day_id":"30000000-0000-4000-8000-000000000007","start_minute":null,"end_minute":null}]'
) where name = 'foreign_replace_court';
reset role;

select pg_temp.begin_case(
  'foreign_replace_day', '10000000-0000-4000-8000-000000000007',
  array['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000007']::uuid[]
);
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.replace_division_resources(
  '10000000-0000-4000-8000-000000000007',
  '20000000-0000-4000-8000-000000000007',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000007'),
  array['40000000-0000-4000-8000-000000000007']::uuid[],
  '[{"event_day_id":"30000000-0000-4000-8000-000000000001","start_minute":null,"end_minute":null}]'
) where name = 'foreign_replace_day';
reset role;

select is(
  (
    select pg_catalog.count(*) from rpc_cases
    where name like 'foreign_%' and result ->> 'code' = 'invalid_payload'
  ),
  8::bigint,
  'foreign day, court, division and replacement members are rejected'
);
select ok(
  (
    select pg_catalog.bool_and(pg_temp.case_unchanged(name))
    from rpc_cases where name like 'foreign_%'
  ),
  'every foreign-member rejection preserves target and foreign schedule state'
);

-- ---------------------------------------------------------------------------
-- Stale CAS closure for all six RPCs
-- ---------------------------------------------------------------------------

select pg_temp.begin_case('stale_edit_event_day', '10000000-0000-4000-8000-000000000002');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.edit_event_day(
  '10000000-0000-4000-8000-000000000002',
  '30000000-0000-4000-8000-000000000002', -1, 540, 1080, '[]'
) where name = 'stale_edit_event_day';
reset role;

select pg_temp.begin_case('stale_delete_last_event_day', '10000000-0000-4000-8000-000000000003');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.delete_last_event_day(
  '10000000-0000-4000-8000-000000000003',
  '30000000-0000-4000-8000-000000000013', -1
) where name = 'stale_delete_last_event_day';
reset role;

select pg_temp.begin_case('stale_delete_court', '10000000-0000-4000-8000-000000000004');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.delete_court(
  '10000000-0000-4000-8000-000000000004',
  '40000000-0000-4000-8000-000000000014', -1
) where name = 'stale_delete_court';
reset role;

select pg_temp.begin_case('stale_reorder_division', '10000000-0000-4000-8000-000000000005');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.reorder_division(
  '10000000-0000-4000-8000-000000000005',
  '20000000-0000-4000-8000-000000000005', -1, 'down'
) where name = 'stale_reorder_division';
reset role;

select pg_temp.begin_case('stale_delete_division', '10000000-0000-4000-8000-000000000006');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.delete_division(
  '10000000-0000-4000-8000-000000000006',
  '20000000-0000-4000-8000-000000000006', -1, 'Delete me'
) where name = 'stale_delete_division';
reset role;

select pg_temp.begin_case('stale_replace_division_resources', '10000000-0000-4000-8000-000000000007');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.replace_division_resources(
  '10000000-0000-4000-8000-000000000007',
  '20000000-0000-4000-8000-000000000007', -1,
  array['40000000-0000-4000-8000-000000000007']::uuid[],
  '[{"event_day_id":"30000000-0000-4000-8000-000000000007","start_minute":null,"end_minute":null}]'
) where name = 'stale_replace_division_resources';
reset role;

select is(
  (
    select pg_catalog.count(*) from rpc_cases
    where name like 'stale_%' and result ->> 'code' = 'stale_revision'
  ),
  6::bigint,
  'all six RPCs reject stale revisions'
);
select ok(
  (
    select pg_catalog.bool_and(pg_temp.case_unchanged(name))
    from rpc_cases where name like 'stale_%'
  ),
  'all six stale rejections preserve revisions and complete schedule state'
);

-- ---------------------------------------------------------------------------
-- Event-day edit: no-op, validation, allocation guard and successful write
-- ---------------------------------------------------------------------------

select pg_temp.begin_case('noop_edit_event_day', '10000000-0000-4000-8000-000000000002');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.edit_event_day(
  '10000000-0000-4000-8000-000000000002',
  '30000000-0000-4000-8000-000000000002',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
  540, 1080, '[]'
) where name = 'noop_edit_event_day';
reset role;
select ok(
  pg_temp.case_unchanged('noop_edit_event_day')
  and (
    select (result ->> 'revision')::bigint = before_revision
      and (result ->> 'cleared_match_count')::integer = 0
    from rpc_cases where name = 'noop_edit_event_day'
  ),
  'exact event-day no-op preserves revision, day values and pending matches'
);

select pg_temp.begin_case('invalid_edit_overlap', '10000000-0000-4000-8000-000000000002');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.edit_event_day(
  '10000000-0000-4000-8000-000000000002',
  '30000000-0000-4000-8000-000000000002',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
  540, 1080,
  '[{"start_minute":720,"duration_minutes":60,"label":"Lunch"},{"start_minute":750,"duration_minutes":30,"label":"Overlap"}]'
) where name = 'invalid_edit_overlap';
reset role;
select is(
  (select result ->> 'code' from rpc_cases where name = 'invalid_edit_overlap'),
  'invalid_payload',
  'overlapping event-day breaks are rejected'
);
select ok(
  pg_temp.case_unchanged('invalid_edit_overlap'),
  'overlap rejection preserves revision, day values, allocations and matches'
);

select pg_temp.begin_case('guard_edit_window', '10000000-0000-4000-8000-000000000002');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.edit_event_day(
  '10000000-0000-4000-8000-000000000002',
  '30000000-0000-4000-8000-000000000002',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
  700, 900, '[]'
) where name = 'guard_edit_window';
reset role;
select is(
  (select result ->> 'code' from rpc_cases where name = 'guard_edit_window'),
  'division_window_conflict',
  'venue edits cannot strand an existing division window'
);
select ok(
  pg_temp.case_unchanged('guard_edit_window'),
  'window rejection preserves revision, venue window, allocation and match'
);

select pg_temp.begin_case('success_edit_event_day', '10000000-0000-4000-8000-000000000002');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.edit_event_day(
  '10000000-0000-4000-8000-000000000002',
  '30000000-0000-4000-8000-000000000002',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
  540, 1100,
  '[{"start_minute":900,"duration_minutes":30,"label":"PM"},{"start_minute":720,"duration_minutes":60,"label":"Lunch"}]'
) where name = 'success_edit_event_day';
reset role;
select ok(
  pg_temp.case_revision_bumped('success_edit_event_day')
  and (select (result ->> 'ok')::boolean from rpc_cases where name = 'success_edit_event_day')
  and (select (result ->> 'cleared_match_count')::integer from rpc_cases where name = 'success_edit_event_day') = 1
  and not exists (select 1 from public.matches where id = '70000000-0000-4000-8000-000000000002'),
  'event-day edit bumps once, stores returned revision and clears one pending match'
);
select is(
  (select breaks from public.event_days where id = '30000000-0000-4000-8000-000000000002'),
  '[{"label":"Lunch","startMinute":720,"durationMinutes":60},{"label":"PM","startMinute":900,"durationMinutes":30}]'::jsonb,
  'event-day breaks are sorted and stored in camelCase shape'
);

-- ---------------------------------------------------------------------------
-- Last-day deletion and operational-state blockers
-- ---------------------------------------------------------------------------

select pg_temp.begin_case('guard_delete_last_event_day_live', '10000000-0000-4000-8000-000000000003');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.delete_last_event_day(
  '10000000-0000-4000-8000-000000000003',
  '30000000-0000-4000-8000-000000000013',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000003')
) where name = 'guard_delete_last_event_day_live';
reset role;
select is(
  (select result ->> 'code' from rpc_cases where name = 'guard_delete_last_event_day_live'),
  'playing_matches',
  'a live match blocks last-day deletion'
);
select ok(
  pg_temp.case_unchanged('guard_delete_last_event_day_live'),
  'live guard preserves revision, both days and the playing match'
);

update public.matches set status = 'pending'
where id = '70000000-0000-4000-8000-000000000003';

select pg_temp.begin_case('guard_delete_last_event_day_not_last', '10000000-0000-4000-8000-000000000003');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.delete_last_event_day(
  '10000000-0000-4000-8000-000000000003',
  '30000000-0000-4000-8000-000000000003',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000003')
) where name = 'guard_delete_last_event_day_not_last';
reset role;
select is(
  (select result ->> 'code' from rpc_cases where name = 'guard_delete_last_event_day_not_last'),
  'not_last_day',
  'a non-last event day cannot be deleted'
);
select ok(
  pg_temp.case_unchanged('guard_delete_last_event_day_not_last'),
  'not-last rejection preserves revision, both days and pending match'
);

select pg_temp.begin_case('success_delete_last_event_day', '10000000-0000-4000-8000-000000000003');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.delete_last_event_day(
  '10000000-0000-4000-8000-000000000003',
  '30000000-0000-4000-8000-000000000013',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000003')
) where name = 'success_delete_last_event_day';
reset role;
select ok(
  pg_temp.case_revision_bumped('success_delete_last_event_day')
  and (select (result ->> 'deleted_day_order')::integer from rpc_cases where name = 'success_delete_last_event_day') = 2
  and not exists (select 1 from public.event_days where id = '30000000-0000-4000-8000-000000000013')
  and exists (
    select 1 from public.event_days
    where id = '30000000-0000-4000-8000-000000000003'
      and day_order = 1 and day_date = '2026-08-15'
  )
  and not exists (select 1 from public.matches where id = '70000000-0000-4000-8000-000000000003'),
  'last-day deletion bumps once, deletes day two and preserves day one'
);

-- ---------------------------------------------------------------------------
-- Court compaction and division reorder
-- ---------------------------------------------------------------------------

select pg_temp.begin_case('success_delete_court', '10000000-0000-4000-8000-000000000004');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.delete_court(
  '10000000-0000-4000-8000-000000000004',
  '40000000-0000-4000-8000-000000000014',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000004')
) where name = 'success_delete_court';
reset role;
select ok(
  pg_temp.case_revision_bumped('success_delete_court')
  and (select (result ->> 'deleted_court_no')::integer from rpc_cases where name = 'success_delete_court') = 2
  and not exists (select 1 from public.courts where id = '40000000-0000-4000-8000-000000000014')
  and exists (
    select 1 from public.courts
    where id = '40000000-0000-4000-8000-000000000004'
      and court_no = 1 and name = 'Court one'
  )
  and exists (
    select 1 from public.division_courts
    where division_id = '20000000-0000-4000-8000-000000000004'
      and court_id = '40000000-0000-4000-8000-000000000004' and court_no = 1
  )
  and exists (
    select 1 from public.courts
    where id = '40000000-0000-4000-8000-000000000024'
      and court_no = 2 and name = 'Court three'
  )
  and exists (
    select 1 from public.division_courts
    where court_id = '40000000-0000-4000-8000-000000000024' and court_no = 2
  ),
  'court deletion bumps once, compacts court three and preserves court one'
);

select pg_temp.begin_case('success_reorder_division', '10000000-0000-4000-8000-000000000005');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.reorder_division(
  '10000000-0000-4000-8000-000000000005',
  '20000000-0000-4000-8000-000000000005',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000005'),
  'down'
) where name = 'success_reorder_division';
reset role;
select ok(
  pg_temp.case_revision_bumped('success_reorder_division')
  and (select division_order from public.divisions where id = '20000000-0000-4000-8000-000000000005') = 5
  and (select division_order from public.divisions where id = '20000000-0000-4000-8000-000000000015') = 1
  and (select division_order from public.divisions where id = '20000000-0000-4000-8000-000000000025') = 9
  and not exists (select 1 from public.matches where id = '70000000-0000-4000-8000-000000000005'),
  'division reorder bumps once, swaps the neighbor and preserves a third division'
);

-- ---------------------------------------------------------------------------
-- Division deletion confirmation, score guard and target-only cascade
-- ---------------------------------------------------------------------------

select pg_temp.begin_case('guard_delete_division_confirmation', '10000000-0000-4000-8000-000000000006');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.delete_division(
  '10000000-0000-4000-8000-000000000006',
  '20000000-0000-4000-8000-000000000006',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000006'),
  ' Delete me'
) where name = 'guard_delete_division_confirmation';
reset role;
select is(
  (select result ->> 'code' from rpc_cases where name = 'guard_delete_division_confirmation'),
  'confirmation_mismatch',
  'division deletion requires exact untrimmed confirmation'
);
select ok(
  pg_temp.case_unchanged('guard_delete_division_confirmation'),
  'confirmation rejection preserves revision and target/sibling cascades'
);

select pg_temp.begin_case('guard_delete_division_scored', '10000000-0000-4000-8000-000000000006');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.delete_division(
  '10000000-0000-4000-8000-000000000006',
  '20000000-0000-4000-8000-000000000006',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000006'),
  'Delete me'
) where name = 'guard_delete_division_scored';
reset role;
select is(
  (select result ->> 'code' from rpc_cases where name = 'guard_delete_division_scored'),
  'scored_schedule_exists',
  'a scored target match blocks division deletion'
);
select ok(
  pg_temp.case_unchanged('guard_delete_division_scored'),
  'score guard preserves revision, division, team, stage and both matches'
);

update public.matches
set status = 'pending', score_a = null, score_b = null
where id = '70000000-0000-4000-8000-000000000006';

select pg_temp.begin_case('success_delete_division', '10000000-0000-4000-8000-000000000006');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.delete_division(
  '10000000-0000-4000-8000-000000000006',
  '20000000-0000-4000-8000-000000000006',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000006'),
  'Delete me'
) where name = 'success_delete_division';
reset role;
select ok(
  pg_temp.case_revision_bumped('success_delete_division')
  and (select (result ->> 'deleted_team_count')::integer from rpc_cases where name = 'success_delete_division') = 1
  and (select (result ->> 'deleted_stage_count')::integer from rpc_cases where name = 'success_delete_division') = 1
  and (select (result ->> 'deleted_match_count')::integer from rpc_cases where name = 'success_delete_division') = 1
  and not exists (select 1 from public.divisions where id = '20000000-0000-4000-8000-000000000006')
  and not exists (select 1 from public.teams where id = '60000000-0000-4000-8000-000000000006')
  and not exists (select 1 from public.stages where id = '50000000-0000-4000-8000-000000000006')
  and not exists (select 1 from public.matches where id = '70000000-0000-4000-8000-000000000006')
  and exists (
    select 1 from public.divisions
    where id = '20000000-0000-4000-8000-000000000016' and division_order = 5
  )
  and exists (select 1 from public.teams where id = '60000000-0000-4000-8000-000000000016')
  and exists (select 1 from public.stages where id = '50000000-0000-4000-8000-000000000016')
  and exists (
    select 1 from public.matches
    where id = '70000000-0000-4000-8000-000000000016'
      and status = 'pending' and match_key = 'sibling:m1'
  ),
  'division deletion bumps once, cascades only target rows and preserves sibling graph'
);

-- ---------------------------------------------------------------------------
-- Allocation replacement narrows venue hours and replaces target rows only
-- ---------------------------------------------------------------------------

select pg_temp.begin_case('invalid_replace_widening', '10000000-0000-4000-8000-000000000007');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.replace_division_resources(
  '10000000-0000-4000-8000-000000000007',
  '20000000-0000-4000-8000-000000000007',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000007'),
  array['40000000-0000-4000-8000-000000000017']::uuid[],
  '[{"event_day_id":"30000000-0000-4000-8000-000000000007","start_minute":480,"end_minute":1000}]'
) where name = 'invalid_replace_widening';
reset role;
select is(
  (select result ->> 'code' from rpc_cases where name = 'invalid_replace_widening'),
  'invalid_payload',
  'division allocation cannot widen beyond venue hours'
);
select ok(
  pg_temp.case_unchanged('invalid_replace_widening')
  and exists (
    select 1 from public.division_courts
    where division_id = '20000000-0000-4000-8000-000000000007'
      and court_id = '40000000-0000-4000-8000-000000000007' and court_no = 1
  )
  and exists (
    select 1 from public.division_days
    where division_id = '20000000-0000-4000-8000-000000000007'
      and event_day_id = '30000000-0000-4000-8000-000000000007'
      and start_minute is null and end_minute is null
  )
  and exists (
    select 1 from public.matches
    where id = '70000000-0000-4000-8000-000000000007'
      and status = 'pending' and scheduled_at = '2026-08-15 09:00+08'
  ),
  'widening rejection preserves revision, prior allocations and protected match'
);

select pg_temp.begin_case('success_replace_division_resources', '10000000-0000-4000-8000-000000000007');
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
update rpc_cases set result = public.replace_division_resources(
  '10000000-0000-4000-8000-000000000007',
  '20000000-0000-4000-8000-000000000007',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000007'),
  array['40000000-0000-4000-8000-000000000017']::uuid[],
  '[{"event_day_id":"30000000-0000-4000-8000-000000000007","start_minute":600,"end_minute":1000}]'
) where name = 'success_replace_division_resources';
reset role;
select ok(
  pg_temp.case_revision_bumped('success_replace_division_resources')
  and (select (result ->> 'court_count')::integer from rpc_cases where name = 'success_replace_division_resources') = 1
  and (select (result ->> 'day_count')::integer from rpc_cases where name = 'success_replace_division_resources') = 1
  and (select (result ->> 'cleared_match_count')::integer from rpc_cases where name = 'success_replace_division_resources') = 1
  and not exists (
    select 1 from public.division_courts
    where division_id = '20000000-0000-4000-8000-000000000007'
      and court_id = '40000000-0000-4000-8000-000000000007'
  )
  and exists (
    select 1 from public.division_courts
    where division_id = '20000000-0000-4000-8000-000000000007'
      and court_id = '40000000-0000-4000-8000-000000000017' and court_no = 2
  )
  and exists (
    select 1 from public.division_days
    where division_id = '20000000-0000-4000-8000-000000000007'
      and event_day_id = '30000000-0000-4000-8000-000000000007'
      and start_minute = 600 and end_minute = 1000
  )
  and exists (
    select 1 from public.division_courts
    where division_id = '20000000-0000-4000-8000-000000000017'
      and court_id = '40000000-0000-4000-8000-000000000007' and court_no = 1
  )
  and exists (
    select 1 from public.division_days
    where division_id = '20000000-0000-4000-8000-000000000017'
      and event_day_id = '30000000-0000-4000-8000-000000000007'
      and start_minute = 650 and end_minute = 950
  )
  and not exists (select 1 from public.matches where id = '70000000-0000-4000-8000-000000000007'),
  'resource replacement bumps once, changes target and preserves sibling allocations'
);

select * from finish();
rollback;
