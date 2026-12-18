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

create temporary table rpc_results (
  case_name text primary key,
  result jsonb not null
);
grant insert, select on pg_temp.rpc_results to authenticated;

create function pg_temp.call_publish(
  p_case_name text,
  p_tournament_id uuid,
  p_expected_revision bigint
)
returns void language plpgsql volatile set search_path = '' as $$
declare
  response jsonb;
begin
  response := public.publish_tournament(p_tournament_id, p_expected_revision);
  insert into pg_temp.rpc_results(case_name, result)
  values (p_case_name, response);
end;
$$;

create function pg_temp.call_cancel(
  p_case_name text,
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_confirm_name text
)
returns void language plpgsql volatile set search_path = '' as $$
declare
  response jsonb;
begin
  response := public.cancel_tournament(
    p_tournament_id,
    p_expected_revision,
    p_confirm_name
  );
  insert into pg_temp.rpc_results(case_name, result)
  values (p_case_name, response);
end;
$$;

create temporary table cancel_snapshot (
  tournament_id uuid primary key,
  revision bigint not null,
  matches jsonb not null,
  entries jsonb not null,
  audit_count bigint not null
);

create function pg_temp.capture_cancel_snapshot(p_tournament_id uuid)
returns void language sql volatile set search_path = '' as $$
  insert into pg_temp.cancel_snapshot(
    tournament_id, revision, matches, entries, audit_count
  )
  select
    p_tournament_id,
    tournament.schedule_revision,
    coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match_row) order by match_row.id)
      from public.matches as match_row
      where match_row.tournament_id = p_tournament_id
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry_row)
        order by entry_row.stage_id, entry_row.team_id)
      from public.stage_entries as entry_row
      where entry_row.tournament_id = p_tournament_id
    ), '[]'::jsonb),
    (select pg_catalog.count(*)
      from public.tournament_cancellations as cancellation
      where cancellation.tournament_id = p_tournament_id)
  from public.tournaments as tournament
  where tournament.id = p_tournament_id;
$$;

create function pg_temp.cancel_snapshot_unchanged(p_tournament_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select snapshot.revision = tournament.schedule_revision
    and snapshot.matches = coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match_row) order by match_row.id)
      from public.matches as match_row
      where match_row.tournament_id = p_tournament_id
    ), '[]'::jsonb)
    and snapshot.entries = coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry_row)
        order by entry_row.stage_id, entry_row.team_id)
      from public.stage_entries as entry_row
      where entry_row.tournament_id = p_tournament_id
    ), '[]'::jsonb)
    and snapshot.audit_count = (
      select pg_catalog.count(*)
      from public.tournament_cancellations as cancellation
      where cancellation.tournament_id = p_tournament_id
    )
  from pg_temp.cancel_snapshot as snapshot
  join public.tournaments as tournament
    on tournament.id = snapshot.tournament_id
  where snapshot.tournament_id = p_tournament_id;
$$;

insert into auth.users (id, email) values
  ('71000000-0000-4000-8000-000000000001', 'publish-owner@example.test'),
  ('71000000-0000-4000-8000-000000000002', 'publish-other@example.test');

select pg_temp.begin_request('71000000-0000-4000-8000-000000000001');

insert into public.tournaments (id, owner_id, name, public_slug) values
  ('72000000-0000-4000-8000-000000000001', '71000000-0000-4000-8000-000000000001', 'Publish Cup', 'publish-cup-001'),
  ('72000000-0000-4000-8000-000000000002', '71000000-0000-4000-8000-000000000001', 'No Schedule Cup', 'no-sched-002'),
  ('72000000-0000-4000-8000-000000000003', '71000000-0000-4000-8000-000000000001', 'Unplaced Cup', 'unplace-003'),
  ('72000000-0000-4000-8000-000000000004', '71000000-0000-4000-8000-000000000001', 'Clash Cup', 'clash-cup-004');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('73000000-0000-4000-8000-000000000001', '72000000-0000-4000-8000-000000000001', 'Open', 1),
  ('73000000-0000-4000-8000-000000000003', '72000000-0000-4000-8000-000000000003', 'Open', 1),
  ('73000000-0000-4000-8000-000000000004', '72000000-0000-4000-8000-000000000004', 'Open', 1);

insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
) values
  ('74000000-0000-4000-8000-000000000001', '72000000-0000-4000-8000-000000000001', '73000000-0000-4000-8000-000000000001', 1, 'Swiss', 'swiss', '{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('74000000-0000-4000-8000-000000000003', '72000000-0000-4000-8000-000000000003', '73000000-0000-4000-8000-000000000003', 1, 'Round robin', 'round_robin', '{"format":"round_robin","groupCount":1,"advanceCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('74000000-0000-4000-8000-000000000004', '72000000-0000-4000-8000-000000000004', '73000000-0000-4000-8000-000000000004', 1, 'Round robin', 'round_robin', '{"format":"round_robin","groupCount":1,"advanceCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');

insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('75000000-0000-4000-8000-000000000001', '72000000-0000-4000-8000-000000000001', '73000000-0000-4000-8000-000000000001', 'Alpha', 1),
  ('75000000-0000-4000-8000-000000000002', '72000000-0000-4000-8000-000000000001', '73000000-0000-4000-8000-000000000001', 'Bravo', 2),
  ('75000000-0000-4000-8000-000000000003', '72000000-0000-4000-8000-000000000003', '73000000-0000-4000-8000-000000000003', 'Charlie', 1),
  ('75000000-0000-4000-8000-000000000004', '72000000-0000-4000-8000-000000000003', '73000000-0000-4000-8000-000000000003', 'Delta', 2),
  ('75000000-0000-4000-8000-000000000005', '72000000-0000-4000-8000-000000000004', '73000000-0000-4000-8000-000000000004', 'Echo', 1),
  ('75000000-0000-4000-8000-000000000006', '72000000-0000-4000-8000-000000000004', '73000000-0000-4000-8000-000000000004', 'Foxtrot', 2),
  ('75000000-0000-4000-8000-000000000007', '72000000-0000-4000-8000-000000000004', '73000000-0000-4000-8000-000000000004', 'Golf', 3),
  ('75000000-0000-4000-8000-000000000008', '72000000-0000-4000-8000-000000000004', '73000000-0000-4000-8000-000000000004', 'Hotel', 4);

insert into public.stage_entries (
  tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
) values
  ('72000000-0000-4000-8000-000000000001', '73000000-0000-4000-8000-000000000001', '74000000-0000-4000-8000-000000000001', '75000000-0000-4000-8000-000000000001', null, 1),
  ('72000000-0000-4000-8000-000000000001', '73000000-0000-4000-8000-000000000001', '74000000-0000-4000-8000-000000000001', '75000000-0000-4000-8000-000000000002', null, 2),
  ('72000000-0000-4000-8000-000000000003', '73000000-0000-4000-8000-000000000003', '74000000-0000-4000-8000-000000000003', '75000000-0000-4000-8000-000000000003', 1, 1),
  ('72000000-0000-4000-8000-000000000003', '73000000-0000-4000-8000-000000000003', '74000000-0000-4000-8000-000000000003', '75000000-0000-4000-8000-000000000004', 1, 2),
  ('72000000-0000-4000-8000-000000000004', '73000000-0000-4000-8000-000000000004', '74000000-0000-4000-8000-000000000004', '75000000-0000-4000-8000-000000000005', 1, 1),
  ('72000000-0000-4000-8000-000000000004', '73000000-0000-4000-8000-000000000004', '74000000-0000-4000-8000-000000000004', '75000000-0000-4000-8000-000000000006', 1, 2),
  ('72000000-0000-4000-8000-000000000004', '73000000-0000-4000-8000-000000000004', '74000000-0000-4000-8000-000000000004', '75000000-0000-4000-8000-000000000007', 1, 3),
  ('72000000-0000-4000-8000-000000000004', '73000000-0000-4000-8000-000000000004', '74000000-0000-4000-8000-000000000004', '75000000-0000-4000-8000-000000000008', 1, 4);

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, score_a, score_b, court_no, scheduled_at, status
) values
  ('76000000-0000-4000-8000-000000000001', '72000000-0000-4000-8000-000000000001', '73000000-0000-4000-8000-000000000001', '74000000-0000-4000-8000-000000000001', 'swiss:r1:m1', 1, '75000000-0000-4000-8000-000000000001', '75000000-0000-4000-8000-000000000002', 13, 5, 1, '2026-09-25T09:00:00+08:00', 'done'),
  ('76000000-0000-4000-8000-000000000002', '72000000-0000-4000-8000-000000000001', '73000000-0000-4000-8000-000000000001', '74000000-0000-4000-8000-000000000001', 'swiss:r1:m2', 1, '75000000-0000-4000-8000-000000000001', null, null, null, null, null, 'pending'),
  ('76000000-0000-4000-8000-000000000003', '72000000-0000-4000-8000-000000000003', '73000000-0000-4000-8000-000000000003', '74000000-0000-4000-8000-000000000003', 'rr:g1:r1:m1', 1, '75000000-0000-4000-8000-000000000003', '75000000-0000-4000-8000-000000000004', 13, 7, null, null, 'done'),
  ('76000000-0000-4000-8000-000000000004', '72000000-0000-4000-8000-000000000004', '73000000-0000-4000-8000-000000000004', '74000000-0000-4000-8000-000000000004', 'rr:g1:r1:m1', 1, '75000000-0000-4000-8000-000000000005', '75000000-0000-4000-8000-000000000006', null, null, 1, '2026-09-25T10:00:00+08:00', 'pending'),
  ('76000000-0000-4000-8000-000000000005', '72000000-0000-4000-8000-000000000004', '73000000-0000-4000-8000-000000000004', '74000000-0000-4000-8000-000000000004', 'rr:g1:r1:m2', 1, '75000000-0000-4000-8000-000000000007', '75000000-0000-4000-8000-000000000008', null, null, 1, '2026-09-25T10:00:00+08:00', 'pending');

-- Simulate legacy rows with triggers disabled, then restore origin immediately.
-- This isolates the D-1 backfill predicate without weakening normal fixtures.
set local session_replication_role = replica;
insert into public.tournaments (
  id, owner_id, name, public_slug, is_public, published_at
) values
  ('72000000-0000-4000-8000-000000000006', '71000000-0000-4000-8000-000000000001', 'Legacy Public', 'legacy-public-006', true, null),
  ('72000000-0000-4000-8000-000000000007', '71000000-0000-4000-8000-000000000001', 'Legacy Private', 'legacy-private-007', false, null);
insert into public.divisions (id, tournament_id, name, division_order) values
  ('73000000-0000-4000-8000-000000000007', '72000000-0000-4000-8000-000000000007', 'Open', 1);
insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
) values
  ('74000000-0000-4000-8000-000000000007', '72000000-0000-4000-8000-000000000007', '73000000-0000-4000-8000-000000000007', 1, 'Round robin', 'round_robin', '{"format":"round_robin","groupCount":1,"advanceCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');
insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('75000000-0000-4000-8000-000000000009', '72000000-0000-4000-8000-000000000007', '73000000-0000-4000-8000-000000000007', 'Legacy A', 1),
  ('75000000-0000-4000-8000-000000000010', '72000000-0000-4000-8000-000000000007', '73000000-0000-4000-8000-000000000007', 'Legacy B', 2);
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, score_a, score_b, status
) values
  ('76000000-0000-4000-8000-000000000006', '72000000-0000-4000-8000-000000000007', '73000000-0000-4000-8000-000000000007', '74000000-0000-4000-8000-000000000007', 'legacy:r1:m1', 1, '75000000-0000-4000-8000-000000000009', '75000000-0000-4000-8000-000000000010', 13, 8, 'done');
set local session_replication_role = origin;

update public.tournaments
set published_at = pg_catalog.now()
where id in (
  '72000000-0000-4000-8000-000000000006',
  '72000000-0000-4000-8000-000000000007'
)
and is_public = true;

select ok(
  (select published_at = pg_catalog.transaction_timestamp()
   from public.tournaments
   where id = '72000000-0000-4000-8000-000000000006')
  and (select published_at is null
   from public.tournaments
   where id = '72000000-0000-4000-8000-000000000007'),
  'D-1 backfill stamps only legacy is_public=true tournaments'
);

select ok(
  not pg_catalog.has_table_privilege('authenticated', 'public.tournaments', 'INSERT')
  and not pg_catalog.has_table_privilege('authenticated', 'public.tournaments', 'UPDATE')
  and pg_catalog.has_column_privilege('authenticated', 'public.tournaments', 'owner_id', 'INSERT')
  and pg_catalog.has_column_privilege('authenticated', 'public.tournaments', 'name', 'INSERT')
  and pg_catalog.has_column_privilege('authenticated', 'public.tournaments', 'venue', 'INSERT')
  and pg_catalog.has_column_privilege('authenticated', 'public.tournaments', 'public_slug', 'INSERT')
  and not pg_catalog.has_column_privilege('authenticated', 'public.tournaments', 'is_public', 'INSERT')
  and not pg_catalog.has_column_privilege('authenticated', 'public.tournaments', 'published_at', 'INSERT')
  and pg_catalog.has_column_privilege('authenticated', 'public.tournaments', 'name', 'UPDATE')
  and pg_catalog.has_column_privilege('authenticated', 'public.tournaments', 'venue', 'UPDATE')
  and pg_catalog.has_column_privilege('authenticated', 'public.tournaments', 'units', 'UPDATE')
  and not pg_catalog.has_column_privilege('authenticated', 'public.tournaments', 'units', 'INSERT')
  and not pg_catalog.has_column_privilege('authenticated', 'public.tournaments', 'public_slug', 'UPDATE')
  and not pg_catalog.has_column_privilege('authenticated', 'public.tournaments', 'is_public', 'UPDATE')
  and not pg_catalog.has_column_privilege('authenticated', 'public.tournaments', 'published_at', 'UPDATE'),
  'tournaments has only the approved authenticated INSERT and UPDATE column grants'
);

select ok(
  not pg_catalog.has_column_privilege('anon', 'public.tournaments', 'published_at', 'SELECT')
  and pg_catalog.has_table_privilege('authenticated', 'public.tournaments', 'SELECT')
  and pg_catalog.has_table_privilege('authenticated', 'public.tournaments', 'DELETE'),
  'the new state stays out of anon columns while owner reads and unpublished deletes remain available'
);

select ok(
  (select relrowsecurity
   from pg_catalog.pg_class
   where oid = 'public.tournament_cancellations'::pg_catalog.regclass)
  and pg_catalog.has_table_privilege('authenticated', 'public.tournament_cancellations', 'SELECT')
  and not pg_catalog.has_table_privilege('anon', 'public.tournament_cancellations', 'SELECT')
  and not pg_catalog.has_table_privilege('anon', 'public.tournament_cancellations', 'INSERT')
  and not pg_catalog.has_table_privilege('anon', 'public.tournament_cancellations', 'UPDATE')
  and not pg_catalog.has_table_privilege('anon', 'public.tournament_cancellations', 'DELETE')
  and not pg_catalog.has_table_privilege('authenticated', 'public.tournament_cancellations', 'INSERT')
  and not pg_catalog.has_table_privilege('authenticated', 'public.tournament_cancellations', 'UPDATE')
  and not pg_catalog.has_table_privilege('authenticated', 'public.tournament_cancellations', 'DELETE')
  and not pg_catalog.has_table_privilege('service_role', 'public.tournament_cancellations', 'SELECT')
  and not pg_catalog.has_table_privilege('service_role', 'public.tournament_cancellations', 'INSERT')
  and not pg_catalog.has_table_privilege('service_role', 'public.tournament_cancellations', 'UPDATE')
  and not pg_catalog.has_table_privilege('service_role', 'public.tournament_cancellations', 'DELETE'),
  'the cancellation audit table has RLS, authenticated SELECT only, and no service or anon access'
);

select ok(
  not pg_catalog.has_function_privilege('anon', 'public.publish_tournament(uuid,bigint)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.publish_tournament(uuid,bigint)', 'EXECUTE')
  and pg_catalog.has_function_privilege('authenticated', 'public.publish_tournament(uuid,bigint)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'public.cancel_tournament(uuid,bigint,text)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.cancel_tournament(uuid,bigint,text)', 'EXECUTE')
  and pg_catalog.has_function_privilege('authenticated', 'public.cancel_tournament(uuid,bigint,text)', 'EXECUTE')
  and not exists (
    select 1
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where procedure.oid in (
      'public.publish_tournament(uuid,bigint)'::pg_catalog.regprocedure,
      'public.cancel_tournament(uuid,bigint,text)'::pg_catalog.regprocedure
    )
      and privilege.grantee = 0
      and privilege.privilege_type = 'EXECUTE'
  ),
  'only authenticated can execute the two lifecycle RPCs; PUBLIC has no EXECUTE grant'
);

select ok(
  (select pg_catalog.count(*) = 2
    and pg_catalog.bool_and(procedure.prosecdef)
    and pg_catalog.bool_and(
      exists (
        select 1
        from pg_catalog.pg_options_to_table(
          coalesce(procedure.proconfig, array[]::text[])
        ) as option_row
        where option_row.option_name = 'search_path'
          and option_row.option_value in ('', '""')
      )
    )
   from pg_catalog.pg_proc as procedure
   where procedure.oid in (
     'public.publish_tournament(uuid,bigint)'::pg_catalog.regprocedure,
     'public.cancel_tournament(uuid,bigint,text)'::pg_catalog.regprocedure
   )),
  'both lifecycle RPCs are SECURITY DEFINER with an empty search_path'
);

-- An authenticated createTournament-equivalent INSERT succeeds with only the
-- four granted columns; the trigger owns the publication state.
select pg_temp.begin_request('71000000-0000-4000-8000-000000000001');
set local role authenticated;
select lives_ok(
  $query$insert into public.tournaments (owner_id, name, venue, public_slug)
    values ('71000000-0000-4000-8000-000000000001', 'Created Through Allowed Columns', 'Taipei', 'created-008')
    returning id$query$,
  'authenticated can create a tournament through the existing createTournament column set'
);
select throws_ok(
  $query$insert into public.tournaments (owner_id, name, public_slug, is_public)
    values ('71000000-0000-4000-8000-000000000001', 'Forged Publish', 'forged-009', true)$query$,
  '42501',
  'permission denied for table tournaments',
  'authenticated cannot set is_public in INSERT'
);
select throws_ok(
  $query$update public.tournaments set is_public = true
    where name = 'Created Through Allowed Columns'$query$,
  '42501',
  'permission denied for table tournaments',
  'authenticated cannot update is_public directly'
);
select throws_ok(
  $query$update public.tournaments set published_at = pg_catalog.now()
    where name = 'Created Through Allowed Columns'$query$,
  '42501',
  'permission denied for table tournaments',
  'authenticated cannot update published_at directly'
);
select lives_ok(
  $query$update public.tournaments set name = 'Renamed Through Allowed Columns', venue = 'New venue'
    where name = 'Created Through Allowed Columns'$query$,
  'authenticated can update name and venue through the existing rename action column set'
);
reset role;

select ok(
  (select not is_public and published_at is null
       and name = 'Renamed Through Allowed Columns'
       and venue = 'New venue'
   from public.tournaments
   where public_slug = 'created-008'),
  'an allowed create starts unpublished and the allowed rename changes only text fields'
);

-- The trigger still forces unpublished state if a privileged insert supplies
-- publication values. This separate postgres fixture complements the ACL test.
insert into public.tournaments (
  id, owner_id, name, public_slug, is_public, published_at
) values (
  '72000000-0000-4000-8000-000000000010',
  '71000000-0000-4000-8000-000000000001',
  'Insert Trigger Cup',
  'insert-trigger-010',
  true,
  pg_catalog.now()
);
select ok(
  (select not is_public and published_at is null
   from public.tournaments
   where id = '72000000-0000-4000-8000-000000000010'),
  'the INSERT trigger clears is_public and published_at even for a privileged insert'
);

-- Owner check, CAS, marker, no schedule, placement and clash rejection paths.
select pg_temp.begin_request('71000000-0000-4000-8000-000000000002');
set local role authenticated;
select pg_temp.call_publish(
  'non-owner', '72000000-0000-4000-8000-000000000001',
  (select schedule_revision from public.tournaments where id = '72000000-0000-4000-8000-000000000001')
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'non-owner'), 'not_found', 'a non-owner gets the same closed not_found response');

select pg_temp.begin_request('71000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'stale', '72000000-0000-4000-8000-000000000001',
  (select schedule_revision - 1 from public.tournaments where id = '72000000-0000-4000-8000-000000000001')
);
select pg_temp.call_publish(
  'no-schedule', '72000000-0000-4000-8000-000000000002',
  (select schedule_revision from public.tournaments where id = '72000000-0000-4000-8000-000000000002')
);
select pg_temp.call_publish(
  'unplaced', '72000000-0000-4000-8000-000000000003',
  (select schedule_revision from public.tournaments where id = '72000000-0000-4000-8000-000000000003')
);
select pg_temp.call_publish(
  'clash', '72000000-0000-4000-8000-000000000004',
  (select schedule_revision from public.tournaments where id = '72000000-0000-4000-8000-000000000004')
);
select pg_catalog.set_config(
  'private.schedule_revision_markers',
  '72000000-0000-4000-8000-000000000001',
  true
);
select pg_temp.call_publish(
  'marker', '72000000-0000-4000-8000-000000000001',
  (select schedule_revision from public.tournaments where id = '72000000-0000-4000-8000-000000000001')
);
reset role;

select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'stale'), 'stale_revision', 'publish rejects a stale revision');
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'no-schedule'), 'no_schedule', 'publish rejects a tournament without matches');
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'unplaced'), 'unplaced_matches', 'publish rejects a non-bye match without court and time');
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'clash'), 'court_time_clash', 'publish rejects duplicate court and start time pairs');
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'marker'), 'invalid_transaction_state', 'publish rejects an existing transaction revision marker');

select pg_temp.begin_request('71000000-0000-4000-8000-000000000001');
set local role anon;
select throws_ok(
  $query$select public.publish_tournament(
    '72000000-0000-4000-8000-000000000001', 0
  )$query$,
  '42501',
  'permission denied for function publish_tournament',
  'anon cannot execute publish_tournament'
);
select throws_ok(
  $query$select public.cancel_tournament(
    '72000000-0000-4000-8000-000000000001', 0, 'Publish Cup'
  )$query$,
  '42501',
  'permission denied for function cancel_tournament',
  'anon cannot execute cancel_tournament'
);
reset role;

create temporary table publish_expected_revision (
  tournament_id uuid primary key,
  revision bigint not null
);
insert into pg_temp.publish_expected_revision
select id, schedule_revision
from public.tournaments
where id = '72000000-0000-4000-8000-000000000001';
grant select on pg_temp.publish_expected_revision to authenticated;

select pg_temp.begin_request('71000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'publish-success', '72000000-0000-4000-8000-000000000001',
  (select revision from pg_temp.publish_expected_revision where tournament_id = '72000000-0000-4000-8000-000000000001')
);
select pg_temp.begin_request('71000000-0000-4000-8000-000000000001');
select pg_temp.call_publish(
  'already-published', '72000000-0000-4000-8000-000000000001',
  (select schedule_revision from public.tournaments where id = '72000000-0000-4000-8000-000000000001')
);
select pg_temp.call_cancel(
  'cancel-not-published', '72000000-0000-4000-8000-000000000002',
  (select schedule_revision from public.tournaments where id = '72000000-0000-4000-8000-000000000002'),
  'No Schedule Cup'
);
select pg_catalog.set_config(
  'private.schedule_revision_markers',
  '72000000-0000-4000-8000-000000000001',
  true
);
select pg_temp.call_cancel(
  'cancel-marker', '72000000-0000-4000-8000-000000000001',
  (select schedule_revision from public.tournaments where id = '72000000-0000-4000-8000-000000000001'),
  'Publish Cup'
);
reset role;

select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'publish-success'), 'true', 'publish succeeds with a placed schedule and an unplaced bye');
select ok(
  (select (result ->> 'revision')::bigint = expected.revision + 1
      and (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(result)) = 4
      and result ?& array['version', 'ok', 'revision', 'publishedAt']
      and result ->> 'version' = '1'
      and result ->> 'ok' = 'true'
      and result ? 'publishedAt'
      and not (result ? 'code')
   from pg_temp.rpc_results as response
   cross join pg_temp.publish_expected_revision as expected
   where response.case_name = 'publish-success'),
  'publish returns the exact success keys and advances revision once'
);
select ok(
  (select is_public and published_at is not null
   from public.tournaments
   where id = '72000000-0000-4000-8000-000000000001'),
  'publish sets both public state columns'
);
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'already-published'), 'already_published', 'publish rejects an already published tournament');
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'cancel-not-published'), 'not_published', 'cancel rejects an unpublished tournament');
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'cancel-marker'), 'invalid_transaction_state', 'cancel rejects an existing transaction revision marker');

select pg_temp.begin_request('71000000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $query$delete from public.tournaments
    where id = '72000000-0000-4000-8000-000000000001'$query$,
  '55000',
  'tournament_published',
  'a published tournament cannot be deleted directly'
);
reset role;

select pg_temp.capture_cancel_snapshot('72000000-0000-4000-8000-000000000001');
grant select on pg_temp.cancel_snapshot to authenticated;
select pg_temp.begin_request('71000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_cancel(
  'cancel-stale', '72000000-0000-4000-8000-000000000001',
  (select revision - 1 from pg_temp.cancel_snapshot where tournament_id = '72000000-0000-4000-8000-000000000001'),
  'Publish Cup'
);
select pg_temp.call_cancel(
  'confirm-mismatch', '72000000-0000-4000-8000-000000000001',
  (select revision from pg_temp.cancel_snapshot where tournament_id = '72000000-0000-4000-8000-000000000001'),
  'publish cup'
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'cancel-stale'), 'stale_revision', 'cancel rejects a stale revision');
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'confirm-mismatch'), 'confirm_mismatch', 'cancel requires the exact tournament name');
select ok(pg_temp.cancel_snapshot_unchanged('72000000-0000-4000-8000-000000000001'), 'confirm_mismatch writes no audit row, matches, entries, or revision');
select ok(
  not exists (
    select 1
    from pg_temp.rpc_results as response
    where response.case_name in (
      'non-owner', 'stale', 'no-schedule', 'unplaced', 'clash', 'marker',
      'already-published', 'cancel-not-published', 'cancel-marker',
      'cancel-stale', 'confirm-mismatch'
    )
      and (
        (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(response.result)) <> 3
        or not (response.result ?& array['version', 'ok', 'code'])
        or response.result ->> 'version' <> '1'
        or response.result ->> 'ok' <> 'false'
      )
  ),
  'every rejection uses exactly version, ok, and code'
);

select pg_temp.begin_request('71000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_cancel(
  'cancel-success', '72000000-0000-4000-8000-000000000001',
  (select revision from pg_temp.cancel_snapshot where tournament_id = '72000000-0000-4000-8000-000000000001'),
  'Publish Cup'
);
reset role;

select ok(
  (select result ->> 'ok' = 'true'
      and (result ->> 'revision')::bigint = snapshot.revision + 1
      and (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(result)) = 5
      and result ?& array[
        'version', 'ok', 'revision', 'clearedMatchCount', 'scoredMatchCount'
      ]
      and result ->> 'version' = '1'
      and result ->> 'clearedMatchCount' = '2'
      and result ->> 'scoredMatchCount' = '1'
   from pg_temp.rpc_results as response
   cross join pg_temp.cancel_snapshot as snapshot
   where response.case_name = 'cancel-success'),
  'cancel clears the two rows, counts one scored match, and advances revision once'
);
select ok(
  (select cancellation.matches_snapshot = snapshot.matches
      and cancellation.entries_snapshot = snapshot.entries
      and cancellation.cleared_match_count = 2
      and cancellation.scored_match_count = 1
      and cancellation.actor = '71000000-0000-4000-8000-000000000001'::uuid
   from public.tournament_cancellations as cancellation
   join pg_temp.cancel_snapshot as snapshot
     on snapshot.tournament_id = cancellation.tournament_id
   where cancellation.tournament_id = '72000000-0000-4000-8000-000000000001'),
  'audit snapshots match every pre-cancel match and entry row exactly'
);
select ok(
  (select not is_public and published_at is null
   from public.tournaments
   where id = '72000000-0000-4000-8000-000000000001')
  and not exists (select 1 from public.matches where tournament_id = '72000000-0000-4000-8000-000000000001')
  and not exists (select 1 from public.stage_entries where tournament_id = '72000000-0000-4000-8000-000000000001'),
  'cancel takes the tournament offline and clears matches and stage entries'
);

select pg_temp.begin_request('71000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (select pg_catalog.count(*)::integer
   from public.tournament_cancellations
   where tournament_id = '72000000-0000-4000-8000-000000000001'),
  1,
  'the owner can read the cancellation audit row'
);
reset role;

select pg_temp.begin_request('71000000-0000-4000-8000-000000000002');
set local role authenticated;
select is(
  (select pg_catalog.count(*)::integer
   from public.tournament_cancellations
   where tournament_id = '72000000-0000-4000-8000-000000000001'),
  0,
  'a different authenticated user cannot read the cancellation audit row'
);
reset role;

set local role anon;
select throws_ok(
  $query$select * from public.tournament_cancellations
    where tournament_id = '72000000-0000-4000-8000-000000000001'$query$,
  '42501',
  'permission denied for table tournament_cancellations',
  'anon cannot read cancellation audit data'
);
-- M16b (#173): anon has no table access at all; the exact-code RPC is the
-- only public read, and it returns nothing for a private tournament.
select throws_ok(
  $query$select pg_catalog.count(*) from public.tournaments
    where id = '72000000-0000-4000-8000-000000000007'$query$,
  '42501',
  'permission denied for table tournaments',
  'anon cannot select a legacy unpublished tournament that contains a score'
);
select is(
  (select pg_catalog.count(*)::integer
   from public.get_public_tournament_v1('legacy-private-007')),
  0,
  'anon cannot read a legacy unpublished tournament through the exact-code RPC'
);
-- M18c (#181 S3): anon has no matches access either; the board RPC is the
-- only public read of scores and returns nothing for a private tournament.
select throws_ok(
  $query$select pg_catalog.count(*) from public.matches
    where tournament_id = '72000000-0000-4000-8000-000000000007'$query$,
  '42501',
  'permission denied for table matches',
  'anon cannot read scores from a legacy unpublished tournament'
);
select is(
  public.get_public_board_v1('legacy-private-007'),
  null::jsonb,
  'anon cannot read scores of a legacy unpublished tournament through the board RPC'
);
reset role;

select pg_temp.begin_request('71000000-0000-4000-8000-000000000001');
set local role authenticated;
select lives_ok(
  $query$delete from public.tournaments
    where id = '72000000-0000-4000-8000-000000000002'$query$,
  'an unpublished tournament remains deletable'
);
reset role;
select is(
  (select pg_catalog.count(*)::integer
   from public.tournaments
   where id = '72000000-0000-4000-8000-000000000002'),
  0,
  'the unpublished tournament delete succeeds'
);

select * from finish();
rollback;
