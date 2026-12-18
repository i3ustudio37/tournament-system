begin;
select plan(23);

create function pg_temp.begin_request(p_user_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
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

create temporary table publish_results (
  case_name text primary key,
  result jsonb not null
);
grant insert, select on pg_temp.publish_results to authenticated;

create temporary table publish_revisions (
  tournament_id uuid primary key,
  revision bigint not null
);
grant select on pg_temp.publish_revisions to authenticated;

create function pg_temp.call_publish(
  p_case_name text,
  p_tournament_id uuid,
  p_expected_revision bigint
)
returns void
language plpgsql
volatile
set search_path = ''
as $$
declare
  response jsonb;
begin
  response := public.publish_tournament(p_tournament_id, p_expected_revision);
  insert into pg_temp.publish_results(case_name, result)
  values (p_case_name, response);
end;
$$;

select ok(
  exists (
    select 1
    from pg_catalog.pg_proc as procedure
    where procedure.oid =
      'public.publish_tournament(uuid,bigint)'::pg_catalog.regprocedure
      and procedure.provolatile = 'v'
      and procedure.prosecdef
      and procedure.proowner = (
        select role.oid
        from pg_catalog.pg_roles as role
        where role.rolname = current_user
      )
      and pg_catalog.array_length(procedure.proconfig, 1) = 1
      and (
        select pg_catalog.count(*) = 1
          and pg_catalog.min(option_row.option_value) in ('', '""')
        from pg_catalog.pg_options_to_table(
          coalesce(procedure.proconfig, array[]::text[])
        ) as option_row
        where option_row.option_name = 'search_path'
      )
      and pg_catalog.has_function_privilege(
        'authenticated', procedure.oid, 'EXECUTE'
      )
      and not pg_catalog.has_function_privilege(
        'anon', procedure.oid, 'EXECUTE'
      )
      and not pg_catalog.has_function_privilege(
        'service_role', procedure.oid, 'EXECUTE'
      )
      and (
        select pg_catalog.count(*) = 2
          and pg_catalog.bool_and(
            privilege.grantee in (
              procedure.proowner,
              (select role.oid
               from pg_catalog.pg_roles as role
               where role.rolname = 'authenticated')
            )
            and privilege.privilege_type = 'EXECUTE'
            and privilege.grantor = procedure.proowner
            and not privilege.is_grantable
          )
        from pg_catalog.aclexplode(
          coalesce(
            procedure.proacl,
            pg_catalog.acldefault('f', procedure.proowner)
          )
        ) as privilege
      )
  ),
  'publish_tournament keeps its VOLATILE SECURITY DEFINER shape, empty search_path, owner and exact ACL'
);

insert into auth.users (id, email) values
  ('79000000-0000-4000-8000-000000000001', 'publish-bye-owner@example.test');

insert into public.tournaments (id, owner_id, name, public_slug) values
  ('79000000-0000-4000-8000-000000000101', '79000000-0000-4000-8000-000000000001', 'Six Qualifiers', 'bye-six-001'),
  ('79000000-0000-4000-8000-000000000102', '79000000-0000-4000-8000-000000000001', 'Double Elimination Bye', 'bye-de-001'),
  ('79000000-0000-4000-8000-000000000103', '79000000-0000-4000-8000-000000000001', 'Grouped Double Elimination Bye', 'bye-gde-001'),
  ('79000000-0000-4000-8000-000000000104', '79000000-0000-4000-8000-000000000001', 'Unplaced Played Match', 'bye-unplaced-001'),
  ('79000000-0000-4000-8000-000000000105', '79000000-0000-4000-8000-000000000001', 'Later Round Placeholder', 'bye-later-001'),
  ('79000000-0000-4000-8000-000000000106', '79000000-0000-4000-8000-000000000001', 'Round Robin Placeholder', 'bye-rr-001'),
  ('79000000-0000-4000-8000-000000000107', '79000000-0000-4000-8000-000000000001', 'Numbered Placeholder', 'bye-number-001'),
  ('79000000-0000-4000-8000-000000000108', '79000000-0000-4000-8000-000000000001', 'Playing Placeholder', 'bye-playing-001'),
  ('79000000-0000-4000-8000-000000000109', '79000000-0000-4000-8000-000000000001', 'Scored Placeholder', 'bye-scored-001'),
  ('79000000-0000-4000-8000-000000000110', '79000000-0000-4000-8000-000000000001', 'Existing One-Sided Bye', 'bye-one-side-001'),
  ('79000000-0000-4000-8000-000000000111', '79000000-0000-4000-8000-000000000001', 'Swiss Null Placeholder', 'bye-swiss-001'),
  ('79000000-0000-4000-8000-000000000112', '79000000-0000-4000-8000-000000000001', 'Unplaced Single Elimination Match', 'bye-unplaced-se-001'),
  ('79000000-0000-4000-8000-000000000113', '79000000-0000-4000-8000-000000000001', 'Unplaced Double Elimination Match', 'bye-unplaced-de-001'),
  ('79000000-0000-4000-8000-000000000114', '79000000-0000-4000-8000-000000000001', 'Unplaced Grouped Double Elimination Match', 'bye-unplaced-gde-001'),
  ('79000000-0000-4000-8000-000000000115', '79000000-0000-4000-8000-000000000001', 'Unplaced Placement Match', 'bye-unplaced-pl-001');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('79100000-0000-4000-8000-000000000101', '79000000-0000-4000-8000-000000000101', 'Main', 1),
  ('79100000-0000-4000-8000-000000000102', '79000000-0000-4000-8000-000000000102', 'Main', 1),
  ('79100000-0000-4000-8000-000000000103', '79000000-0000-4000-8000-000000000103', 'Main', 1),
  ('79100000-0000-4000-8000-000000000104', '79000000-0000-4000-8000-000000000104', 'Main', 1),
  ('79100000-0000-4000-8000-000000000105', '79000000-0000-4000-8000-000000000105', 'Main', 1),
  ('79100000-0000-4000-8000-000000000106', '79000000-0000-4000-8000-000000000106', 'Main', 1),
  ('79100000-0000-4000-8000-000000000107', '79000000-0000-4000-8000-000000000107', 'Main', 1),
  ('79100000-0000-4000-8000-000000000108', '79000000-0000-4000-8000-000000000108', 'Main', 1),
  ('79100000-0000-4000-8000-000000000109', '79000000-0000-4000-8000-000000000109', 'Main', 1),
  ('79100000-0000-4000-8000-000000000110', '79000000-0000-4000-8000-000000000110', 'Main', 1),
  ('79100000-0000-4000-8000-000000000111', '79000000-0000-4000-8000-000000000111', 'Main', 1),
  ('79100000-0000-4000-8000-000000000112', '79000000-0000-4000-8000-000000000112', 'Main', 1),
  ('79100000-0000-4000-8000-000000000113', '79000000-0000-4000-8000-000000000113', 'Main', 1),
  ('79100000-0000-4000-8000-000000000114', '79000000-0000-4000-8000-000000000114', 'Main', 1),
  ('79100000-0000-4000-8000-000000000115', '79000000-0000-4000-8000-000000000115', 'Main', 1);

insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
) values
  ('79200000-0000-4000-8000-000000000101', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', 1, 'Three groups', 'round_robin', '{"format":"round_robin","groupCount":3,"advanceCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('79200000-0000-4000-8000-000000000102', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', 2, 'Single elimination', 'single_elim', '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('79200000-0000-4000-8000-000000000103', '79000000-0000-4000-8000-000000000102', '79100000-0000-4000-8000-000000000102', 1, 'Double elimination', 'double_elim', '{"format":"double_elim","pointsToWin":13}'),
  ('79200000-0000-4000-8000-000000000104', '79000000-0000-4000-8000-000000000103', '79100000-0000-4000-8000-000000000103', 1, 'Grouped double elimination', 'double_elim', '{"format":"double_elim","groupCount":2,"pointsToWin":13}'),
  ('79200000-0000-4000-8000-000000000105', '79000000-0000-4000-8000-000000000104', '79100000-0000-4000-8000-000000000104', 1, 'Single elimination', 'single_elim', '{"format":"single_elim","pointsToWin":13}'),
  ('79200000-0000-4000-8000-000000000106', '79000000-0000-4000-8000-000000000105', '79100000-0000-4000-8000-000000000105', 1, 'Single elimination', 'single_elim', '{"format":"single_elim","pointsToWin":13}'),
  ('79200000-0000-4000-8000-000000000107', '79000000-0000-4000-8000-000000000106', '79100000-0000-4000-8000-000000000106', 1, 'Round robin', 'round_robin', '{"format":"round_robin","groupCount":1,"advanceCount":2,"pointsToWin":13}'),
  ('79200000-0000-4000-8000-000000000108', '79000000-0000-4000-8000-000000000107', '79100000-0000-4000-8000-000000000107', 1, 'Single elimination', 'single_elim', '{"format":"single_elim","pointsToWin":13}'),
  ('79200000-0000-4000-8000-000000000109', '79000000-0000-4000-8000-000000000108', '79100000-0000-4000-8000-000000000108', 1, 'Single elimination', 'single_elim', '{"format":"single_elim","pointsToWin":13}'),
  ('79200000-0000-4000-8000-000000000110', '79000000-0000-4000-8000-000000000109', '79100000-0000-4000-8000-000000000109', 1, 'Single elimination', 'single_elim', '{"format":"single_elim","pointsToWin":13}'),
  ('79200000-0000-4000-8000-000000000111', '79000000-0000-4000-8000-000000000110', '79100000-0000-4000-8000-000000000110', 1, 'Single elimination', 'single_elim', '{"format":"single_elim","pointsToWin":13}'),
  ('79200000-0000-4000-8000-000000000112', '79000000-0000-4000-8000-000000000111', '79100000-0000-4000-8000-000000000111', 1, 'Swiss', 'swiss', '{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('79200000-0000-4000-8000-000000000113', '79000000-0000-4000-8000-000000000103', '79100000-0000-4000-8000-000000000103', 2, 'Grouped elimination final', 'single_elim', '{"format":"single_elim","pointsToWin":13}'),
  ('79200000-0000-4000-8000-000000000114', '79000000-0000-4000-8000-000000000112', '79100000-0000-4000-8000-000000000112', 1, 'Single elimination', 'single_elim', '{"format":"single_elim","pointsToWin":13}'),
  ('79200000-0000-4000-8000-000000000115', '79000000-0000-4000-8000-000000000113', '79100000-0000-4000-8000-000000000113', 1, 'Double elimination', 'double_elim', '{"format":"double_elim","pointsToWin":13}'),
  ('79200000-0000-4000-8000-000000000116', '79000000-0000-4000-8000-000000000114', '79100000-0000-4000-8000-000000000114', 1, 'Grouped double elimination', 'double_elim', '{"format":"double_elim","groupCount":2,"pointsToWin":13}'),
  ('79200000-0000-4000-8000-000000000117', '79000000-0000-4000-8000-000000000114', '79100000-0000-4000-8000-000000000114', 2, 'Grouped elimination final', 'single_elim', '{"format":"single_elim","pointsToWin":13}'),
  ('79200000-0000-4000-8000-000000000118', '79000000-0000-4000-8000-000000000115', '79100000-0000-4000-8000-000000000115', 1, 'Double elimination placement', 'double_elim', '{"format":"double_elim","pointsToWin":13}');

insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('79300000-0000-4000-8000-000000000001', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', 'Alpha', 1),
  ('79300000-0000-4000-8000-000000000002', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', 'Bravo', 2),
  ('79300000-0000-4000-8000-000000000003', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', 'Charlie', 3),
  ('79300000-0000-4000-8000-000000000004', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', 'Delta', 4),
  ('79300000-0000-4000-8000-000000000005', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', 'Echo', 5),
  ('79300000-0000-4000-8000-000000000006', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', 'Foxtrot', 6),
  ('79300000-0000-4000-8000-000000000011', '79000000-0000-4000-8000-000000000104', '79100000-0000-4000-8000-000000000104', 'Unplaced A', 1),
  ('79300000-0000-4000-8000-000000000012', '79000000-0000-4000-8000-000000000104', '79100000-0000-4000-8000-000000000104', 'Unplaced B', 2),
  ('79300000-0000-4000-8000-000000000021', '79000000-0000-4000-8000-000000000110', '79100000-0000-4000-8000-000000000110', 'Walkover A', 1),
  ('79300000-0000-4000-8000-000000000022', '79000000-0000-4000-8000-000000000112', '79100000-0000-4000-8000-000000000112', 'Unplaced SE A', 1),
  ('79300000-0000-4000-8000-000000000023', '79000000-0000-4000-8000-000000000112', '79100000-0000-4000-8000-000000000112', 'Unplaced SE B', 2),
  ('79300000-0000-4000-8000-000000000024', '79000000-0000-4000-8000-000000000113', '79100000-0000-4000-8000-000000000113', 'Unplaced DE A', 1),
  ('79300000-0000-4000-8000-000000000025', '79000000-0000-4000-8000-000000000113', '79100000-0000-4000-8000-000000000113', 'Unplaced DE B', 2),
  ('79300000-0000-4000-8000-000000000026', '79000000-0000-4000-8000-000000000114', '79100000-0000-4000-8000-000000000114', 'Unplaced GDE A', 1),
  ('79300000-0000-4000-8000-000000000027', '79000000-0000-4000-8000-000000000114', '79100000-0000-4000-8000-000000000114', 'Unplaced GDE B', 2),
  ('79300000-0000-4000-8000-000000000028', '79000000-0000-4000-8000-000000000115', '79100000-0000-4000-8000-000000000115', 'Unplaced PL A', 1),
  ('79300000-0000-4000-8000-000000000029', '79000000-0000-4000-8000-000000000115', '79100000-0000-4000-8000-000000000115', 'Unplaced PL B', 2);

insert into public.stage_entries (
  tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
) values
  ('79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000101', '79300000-0000-4000-8000-000000000001', 1, 1),
  ('79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000101', '79300000-0000-4000-8000-000000000002', 1, 2),
  ('79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000101', '79300000-0000-4000-8000-000000000003', 2, 1),
  ('79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000101', '79300000-0000-4000-8000-000000000004', 2, 2),
  ('79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000101', '79300000-0000-4000-8000-000000000005', 3, 1),
  ('79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000101', '79300000-0000-4000-8000-000000000006', 3, 2),
  ('79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000102', '79300000-0000-4000-8000-000000000001', null, 1),
  ('79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000102', '79300000-0000-4000-8000-000000000002', null, 2),
  ('79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000102', '79300000-0000-4000-8000-000000000003', null, 3),
  ('79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000102', '79300000-0000-4000-8000-000000000004', null, 4),
  ('79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000102', '79300000-0000-4000-8000-000000000005', null, 5),
  ('79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000102', '79300000-0000-4000-8000-000000000006', null, 6);

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, score_a, score_b, match_no, court_no, scheduled_at,
  status
) values
  ('79400000-0000-4000-8000-000000000001', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000101', 'rr:g1:r1:m1', 1, 1, '79300000-0000-4000-8000-000000000001', '79300000-0000-4000-8000-000000000002', null, null, 1, 1, '2026-10-01T09:00:00+08:00', 'pending'),
  ('79400000-0000-4000-8000-000000000002', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000101', 'rr:g2:r1:m1', 1, 2, '79300000-0000-4000-8000-000000000003', '79300000-0000-4000-8000-000000000004', null, null, 2, 2, '2026-10-01T09:00:00+08:00', 'pending'),
  ('79400000-0000-4000-8000-000000000003', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000101', 'rr:g3:r1:m1', 1, 3, '79300000-0000-4000-8000-000000000005', '79300000-0000-4000-8000-000000000006', null, null, 3, 3, '2026-10-01T09:00:00+08:00', 'pending'),
  ('79400000-0000-4000-8000-000000000004', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000102', 'se:r1:m1', 1, null, null, null, null, null, null, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000005', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000102', 'se:r1:m2', 1, null, '79300000-0000-4000-8000-000000000001', '79300000-0000-4000-8000-000000000004', null, null, 4, 1, '2026-10-01T10:00:00+08:00', 'pending'),
  ('79400000-0000-4000-8000-000000000006', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000102', 'se:r1:m3', 1, null, null, null, null, null, null, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000007', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000102', 'se:r1:m4', 1, null, '79300000-0000-4000-8000-000000000003', '79300000-0000-4000-8000-000000000006', null, null, 5, 2, '2026-10-01T10:00:00+08:00', 'pending'),
  ('79400000-0000-4000-8000-000000000008', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000102', 'se:r2:m1', 2, null, null, null, null, null, 6, 1, '2026-10-01T10:45:00+08:00', 'pending'),
  ('79400000-0000-4000-8000-000000000009', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000102', 'se:r2:m2', 2, null, null, null, null, null, 7, 2, '2026-10-01T10:45:00+08:00', 'pending'),
  ('79400000-0000-4000-8000-000000000010', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000102', 'se:r3:m1', 3, null, null, null, null, null, 8, 1, '2026-10-01T11:30:00+08:00', 'pending'),
  ('79400000-0000-4000-8000-000000000011', '79000000-0000-4000-8000-000000000102', '79100000-0000-4000-8000-000000000102', '79200000-0000-4000-8000-000000000103', 'de:wb:r1:m1', 1, null, null, null, null, null, null, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000012', '79000000-0000-4000-8000-000000000103', '79100000-0000-4000-8000-000000000103', '79200000-0000-4000-8000-000000000104', 'gde:g1:wb:r1:m1', 1, 1, null, null, null, null, null, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000013', '79000000-0000-4000-8000-000000000104', '79100000-0000-4000-8000-000000000104', '79200000-0000-4000-8000-000000000105', 'se:r1:m1', 1, null, '79300000-0000-4000-8000-000000000011', '79300000-0000-4000-8000-000000000012', null, null, 1, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000014', '79000000-0000-4000-8000-000000000105', '79100000-0000-4000-8000-000000000105', '79200000-0000-4000-8000-000000000106', 'se:r2:m1', 2, null, null, null, null, null, 1, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000015', '79000000-0000-4000-8000-000000000106', '79100000-0000-4000-8000-000000000106', '79200000-0000-4000-8000-000000000107', 'rr:g1:r1:m1', 1, 1, null, null, null, null, null, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000016', '79000000-0000-4000-8000-000000000107', '79100000-0000-4000-8000-000000000107', '79200000-0000-4000-8000-000000000108', 'se:r1:m1', 1, null, null, null, null, null, 1, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000017', '79000000-0000-4000-8000-000000000108', '79100000-0000-4000-8000-000000000108', '79200000-0000-4000-8000-000000000109', 'se:r1:m1', 1, null, null, null, null, null, null, null, null, 'playing'),
  ('79400000-0000-4000-8000-000000000018', '79000000-0000-4000-8000-000000000109', '79100000-0000-4000-8000-000000000109', '79200000-0000-4000-8000-000000000110', 'se:r1:m1', 1, null, null, null, 1, null, null, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000019', '79000000-0000-4000-8000-000000000110', '79100000-0000-4000-8000-000000000110', '79200000-0000-4000-8000-000000000111', 'se:r1:m1', 1, null, '79300000-0000-4000-8000-000000000021', null, null, null, null, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000020', '79000000-0000-4000-8000-000000000111', '79100000-0000-4000-8000-000000000111', '79200000-0000-4000-8000-000000000112', 'swiss:r1:m1', 1, null, null, null, null, null, null, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000021', '79000000-0000-4000-8000-000000000103', '79100000-0000-4000-8000-000000000103', '79200000-0000-4000-8000-000000000104', 'gde:g3:lb:r2:m2', 3, 3, null, null, null, null, null, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000022', '79000000-0000-4000-8000-000000000102', '79100000-0000-4000-8000-000000000102', '79200000-0000-4000-8000-000000000103', 'de:lb:r1:m1', 2, null, null, null, null, null, null, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000023', '79000000-0000-4000-8000-000000000101', '79100000-0000-4000-8000-000000000101', '79200000-0000-4000-8000-000000000102', 'pl:de:p3-4', 4, null, null, null, null, null, null, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000024', '79000000-0000-4000-8000-000000000112', '79100000-0000-4000-8000-000000000112', '79200000-0000-4000-8000-000000000114', 'se:r1:m1', 1, null, '79300000-0000-4000-8000-000000000022', '79300000-0000-4000-8000-000000000023', null, null, null, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000025', '79000000-0000-4000-8000-000000000113', '79100000-0000-4000-8000-000000000113', '79200000-0000-4000-8000-000000000115', 'de:wb:r1:m1', 1, null, '79300000-0000-4000-8000-000000000024', '79300000-0000-4000-8000-000000000025', null, null, null, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000026', '79000000-0000-4000-8000-000000000114', '79100000-0000-4000-8000-000000000114', '79200000-0000-4000-8000-000000000116', 'gde:g1:wb:r1:m1', 1, 1, '79300000-0000-4000-8000-000000000026', '79300000-0000-4000-8000-000000000027', null, null, null, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000027', '79000000-0000-4000-8000-000000000115', '79100000-0000-4000-8000-000000000115', '79200000-0000-4000-8000-000000000118', 'pl:de:p3-4', 4, null, '79300000-0000-4000-8000-000000000028', '79300000-0000-4000-8000-000000000029', null, null, null, null, null, 'pending'),
  -- ADR 0010 #5 (M30 CAND-04): every stage must have matches before publish.
  -- The stage-2 finals get an exempt null/null se: placeholder (no placement,
  -- no number, pending, no score), so the asserted outcome still comes from
  -- the stage-1 rows above.
  ('79400000-0000-4000-8000-000000000028', '79000000-0000-4000-8000-000000000103', '79100000-0000-4000-8000-000000000103', '79200000-0000-4000-8000-000000000113', 'se:r1:m1', 1, null, null, null, null, null, null, null, null, 'pending'),
  ('79400000-0000-4000-8000-000000000029', '79000000-0000-4000-8000-000000000114', '79100000-0000-4000-8000-000000000114', '79200000-0000-4000-8000-000000000117', 'se:r1:m1', 1, null, null, null, null, null, null, null, null, 'pending');

create temporary table unplaced_before as
select
  tournament.id as tournament_id,
  tournament.schedule_revision,
  tournament.is_public,
  tournament.published_at,
  (select pg_catalog.count(*)
   from public.tournament_cancellations as cancellation
   where cancellation.tournament_id = tournament.id) as audit_count,
  coalesce((
    select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match_row) order by match_row.id)
    from public.matches as match_row
    where match_row.tournament_id = tournament.id
  ), '[]'::jsonb) as matches
from public.tournaments as tournament
where tournament.id in (
  '79000000-0000-4000-8000-000000000104',
  '79000000-0000-4000-8000-000000000105',
  '79000000-0000-4000-8000-000000000106',
  '79000000-0000-4000-8000-000000000107',
  '79000000-0000-4000-8000-000000000108',
  '79000000-0000-4000-8000-000000000109',
  '79000000-0000-4000-8000-000000000111',
  '79000000-0000-4000-8000-000000000112',
  '79000000-0000-4000-8000-000000000113',
  '79000000-0000-4000-8000-000000000114',
  '79000000-0000-4000-8000-000000000115'
);

insert into pg_temp.publish_revisions (tournament_id, revision)
select tournament.id, tournament.schedule_revision
from public.tournaments as tournament
where tournament.id in (
  '79000000-0000-4000-8000-000000000101',
  '79000000-0000-4000-8000-000000000102',
  '79000000-0000-4000-8000-000000000103',
  '79000000-0000-4000-8000-000000000104',
  '79000000-0000-4000-8000-000000000105',
  '79000000-0000-4000-8000-000000000106',
  '79000000-0000-4000-8000-000000000107',
  '79000000-0000-4000-8000-000000000108',
  '79000000-0000-4000-8000-000000000109',
  '79000000-0000-4000-8000-000000000110',
  '79000000-0000-4000-8000-000000000111',
  '79000000-0000-4000-8000-000000000112',
  '79000000-0000-4000-8000-000000000113',
  '79000000-0000-4000-8000-000000000114',
  '79000000-0000-4000-8000-000000000115'
);

select pg_temp.begin_request('79000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'six-team-single-elimination',
  '79000000-0000-4000-8000-000000000101',
  (select revision from pg_temp.publish_revisions where tournament_id = '79000000-0000-4000-8000-000000000101')
);
reset role;

select pg_temp.begin_request('79000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'double-elimination-first-round',
  '79000000-0000-4000-8000-000000000102',
  (select revision from pg_temp.publish_revisions where tournament_id = '79000000-0000-4000-8000-000000000102')
);
reset role;

select pg_temp.begin_request('79000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'group-double-elimination-first-round',
  '79000000-0000-4000-8000-000000000103',
  (select revision from pg_temp.publish_revisions where tournament_id = '79000000-0000-4000-8000-000000000103')
);
reset role;

select pg_temp.begin_request('79000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'unplaced-playable-match',
  '79000000-0000-4000-8000-000000000104',
  (select revision from pg_temp.publish_revisions where tournament_id = '79000000-0000-4000-8000-000000000104')
);
reset role;

select pg_temp.begin_request('79000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'non-first-round-numbered-null-row',
  '79000000-0000-4000-8000-000000000105',
  (select revision from pg_temp.publish_revisions where tournament_id = '79000000-0000-4000-8000-000000000105')
);
reset role;

select pg_temp.begin_request('79000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'round-robin-null-row',
  '79000000-0000-4000-8000-000000000106',
  (select revision from pg_temp.publish_revisions where tournament_id = '79000000-0000-4000-8000-000000000106')
);
reset role;

select pg_temp.begin_request('79000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'swiss-null-row',
  '79000000-0000-4000-8000-000000000111',
  (select revision from pg_temp.publish_revisions where tournament_id = '79000000-0000-4000-8000-000000000111')
);
reset role;

select pg_temp.begin_request('79000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'numbered-first-round-null-row',
  '79000000-0000-4000-8000-000000000107',
  (select revision from pg_temp.publish_revisions where tournament_id = '79000000-0000-4000-8000-000000000107')
);
reset role;

select pg_temp.begin_request('79000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'playing-first-round-null-row',
  '79000000-0000-4000-8000-000000000108',
  (select revision from pg_temp.publish_revisions where tournament_id = '79000000-0000-4000-8000-000000000108')
);
reset role;

select pg_temp.begin_request('79000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'scored-first-round-null-row',
  '79000000-0000-4000-8000-000000000109',
  (select revision from pg_temp.publish_revisions where tournament_id = '79000000-0000-4000-8000-000000000109')
);
reset role;

select pg_temp.begin_request('79000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'existing-one-sided-bye',
  '79000000-0000-4000-8000-000000000110',
  (select revision from pg_temp.publish_revisions where tournament_id = '79000000-0000-4000-8000-000000000110')
);
reset role;

select pg_temp.begin_request('79000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'unplaced-two-team-se-match',
  '79000000-0000-4000-8000-000000000112',
  (select revision from pg_temp.publish_revisions where tournament_id = '79000000-0000-4000-8000-000000000112')
);
reset role;

select pg_temp.begin_request('79000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'unplaced-two-team-de-match',
  '79000000-0000-4000-8000-000000000113',
  (select revision from pg_temp.publish_revisions where tournament_id = '79000000-0000-4000-8000-000000000113')
);
reset role;

select pg_temp.begin_request('79000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'unplaced-two-team-gde-match',
  '79000000-0000-4000-8000-000000000114',
  (select revision from pg_temp.publish_revisions where tournament_id = '79000000-0000-4000-8000-000000000114')
);
reset role;

select pg_temp.begin_request('79000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.call_publish(
  'unplaced-two-team-pl-match',
  '79000000-0000-4000-8000-000000000115',
  (select revision from pg_temp.publish_revisions where tournament_id = '79000000-0000-4000-8000-000000000115')
);
reset role;

select is(
  (select result ->> 'ok' from pg_temp.publish_results where case_name = 'six-team-single-elimination'),
  'true',
  'three groups advancing two teams to a six-team single-elimination stage publish with first-round bye placeholders'
);
select is(
  (select pg_catalog.count(*) from public.stage_entries
   where stage_id = '79200000-0000-4000-8000-000000000102'),
  6::bigint,
  'the single-elimination stage has all six qualifiers'
);
select is(
  (select pg_catalog.count(*) from public.matches
   where stage_id = '79200000-0000-4000-8000-000000000102'
     and match_key in ('se:r1:m1', 'se:r1:m3')
     and round_no = 1
     and team_a_id is null and team_b_id is null
     and court_no is null and scheduled_at is null and match_no is null
     and status = 'pending' and score_a is null and score_b is null),
  2::bigint,
  'the two single-elimination bye rows have the exact unplaced pending shape'
);
select is(
  (select pg_catalog.count(*) from public.matches
   where id = '79400000-0000-4000-8000-000000000023'
     and match_key = 'pl:de:p3-4'
     and team_a_id is null and team_b_id is null
     and court_no is null and scheduled_at is null and match_no is null
     and status = 'pending' and score_a is null and score_b is null),
  1::bigint,
  'a pl:de placement bye has the exact unplaced pending shape'
);
select ok(
  (select is_public and published_at is not null
   from public.tournaments where id = '79000000-0000-4000-8000-000000000101'),
  'the six-qualifier tournament is marked public after publication'
);
select is(
  (select result ->> 'ok' from pg_temp.publish_results where case_name = 'double-elimination-first-round'),
  'true',
  'de:wb and de:lb null/null bye placeholders are exempt'
);
select is(
  (select result ->> 'ok' from pg_temp.publish_results where case_name = 'group-double-elimination-first-round'),
  'true',
  'gde:gN:wb and gde:gN:lb null/null bye placeholders are exempt'
);
select is(
  (select result ->> 'ok' from pg_temp.publish_results where case_name = 'six-team-single-elimination'),
  'true',
  'a pl:de null/null placement bye placeholder is exempt'
);

select is(
  (select result ->> 'code' from pg_temp.publish_results where case_name = 'unplaced-playable-match'),
  'unplaced_matches',
  'a numbered match with two teams but no court or time still blocks publication'
);
select is(
  (select pg_catalog.count(*) from pg_temp.unplaced_before),
  11::bigint,
  'all eleven unplaced rejection fixtures have a before-state snapshot'
);
select ok(
  not exists (
    select 1
    from pg_temp.unplaced_before as before_state
    left join public.tournaments as tournament
      on tournament.id = before_state.tournament_id
    where tournament.id is null
      or tournament.schedule_revision is distinct from before_state.schedule_revision
      or tournament.is_public is distinct from before_state.is_public
      or tournament.published_at is distinct from before_state.published_at
      or before_state.matches is distinct from coalesce((
        select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match_row) order by match_row.id)
        from public.matches as match_row
        where match_row.tournament_id = tournament.id
      ), '[]'::jsonb)
      or before_state.audit_count is distinct from (
        select pg_catalog.count(*)
        from public.tournament_cancellations as cancellation
        where cancellation.tournament_id = tournament.id
      )
  ),
  'rejected unplaced matches cause no tournament, match, revision, or audit writes'
);
select is(
  (select result ->> 'code' from pg_temp.publish_results where case_name = 'non-first-round-numbered-null-row'),
  'unplaced_matches',
  'a later-round null/null row with match_no still blocks publication'
);
select is(
  (select result ->> 'code' from pg_temp.publish_results where case_name = 'round-robin-null-row'),
  'unplaced_matches',
  'a null/null round-robin row still blocks publication'
);
select is(
  (select result ->> 'code' from pg_temp.publish_results where case_name = 'swiss-null-row'),
  'unplaced_matches',
  'a null/null Swiss row still blocks publication'
);
select is(
  (select result ->> 'code' from pg_temp.publish_results where case_name = 'numbered-first-round-null-row'),
  'unplaced_matches',
  'a first-round null/null row with match_no still blocks publication'
);
select is(
  (select result ->> 'code' from pg_temp.publish_results where case_name = 'playing-first-round-null-row'),
  'unplaced_matches',
  'a first-round null/null row not pending still blocks publication'
);
select is(
  (select result ->> 'code' from pg_temp.publish_results where case_name = 'scored-first-round-null-row'),
  'unplaced_matches',
  'a first-round null/null row with a score still blocks publication'
);
select is(
  (select result ->> 'ok' from pg_temp.publish_results where case_name = 'existing-one-sided-bye'),
  'true',
  'the existing one-sided walkover exemption remains intact'
);
select is(
  (select result ->> 'code' from pg_temp.publish_results where case_name = 'unplaced-two-team-se-match'),
  'unplaced_matches',
  'a two-team se: match with no placement or match number blocks publication'
);
select is(
  (select result ->> 'code' from pg_temp.publish_results where case_name = 'unplaced-two-team-de-match'),
  'unplaced_matches',
  'a two-team de: match with no placement or match number blocks publication'
);
select is(
  (select result ->> 'code' from pg_temp.publish_results where case_name = 'unplaced-two-team-gde-match'),
  'unplaced_matches',
  'a two-team gde: match with no placement or match number blocks publication'
);
select is(
  (select result ->> 'code' from pg_temp.publish_results where case_name = 'unplaced-two-team-pl-match'),
  'unplaced_matches',
  'a two-team pl: match with no placement or match number blocks publication'
);

select * from finish();
rollback;
