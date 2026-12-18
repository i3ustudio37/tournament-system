begin;
select no_plan();
-- Helpers below reference temp tables created later in this file.
set local check_function_bodies = off;

-- Catalog assertions below pin the S7b baseline: migration owner, exactly the
-- owner/authenticated EXECUTE ACL grants from the owner, SECURITY DEFINER, and
-- a single empty search_path setting.
create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql set search_path = '' as $$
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

create function pg_temp.valid_change_payload()
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'format', 'round_robin',
    'config', pg_catalog.jsonb_build_object(
      'format', 'round_robin',
      'groupCount', 1,
      'advanceCount', 3,
      'pointsToWin', 13,
      'time', pg_catalog.jsonb_build_object(
        'mode', 'timed', 'minutes', 45, 'bufferMinutes', 5
      )
    )
  );
$$;

create function pg_temp.failure_response(p_code text)
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'version', 1, 'ok', false, 'code', p_code
  );
$$;

create function pg_temp.started_response(p_started_count bigint)
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', false,
    'code', 'event_started',
    'startedCount', p_started_count
  );
$$;

create function pg_temp.oversized_change_payload()
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'format', 'round_robin',
    'config', pg_catalog.jsonb_build_object(
      'format', 'round_robin',
      'groupCount', 1,
      'advanceCount', 2,
      'pointsToWin', 13,
      'time', pg_catalog.jsonb_build_object(
        'mode', 'timed', 'minutes', 45, 'bufferMinutes', 5
      ),
      'padding', pg_catalog.repeat('x', 70000)
    )
  );
$$;

create temporary table rpc_results (
  case_name text primary key,
  result jsonb not null
);
grant insert, select on pg_temp.rpc_results to authenticated;

create function pg_temp.call_change(
  p_case_name text,
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid,
  p_expected_revision bigint,
  p_payload jsonb
)
returns void language plpgsql volatile set search_path = '' as $$
declare
  result jsonb;
begin
  result := public.change_stage_structure(
    p_tournament_id, p_division_id, p_stage_id, p_expected_revision, p_payload
  );
  insert into pg_temp.rpc_results(case_name, result)
  values (p_case_name, result);
end;
$$;

create function pg_temp.call_preview(
  p_case_name text,
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid
)
returns void language plpgsql volatile set search_path = '' as $$
declare
  result jsonb;
begin
  result := public.preview_stage_structure_change(
    p_tournament_id, p_division_id, p_stage_id
  );
  insert into pg_temp.rpc_results(case_name, result)
  values (p_case_name, result);
end;
$$;

create temporary table fixture_snapshots (
  case_name text primary key,
  target_revision bigint not null,
  tournaments jsonb not null,
  divisions jsonb not null,
  stages jsonb not null,
  teams jsonb not null,
  entries jsonb not null,
  matches jsonb not null
);
grant insert, select on pg_temp.fixture_snapshots to authenticated;

create function pg_temp.capture_fixture_state(p_case_name text)
returns void language sql volatile set search_path = '' as $$
  insert into pg_temp.fixture_snapshots(
    case_name, target_revision, tournaments, divisions, stages, teams, entries, matches
  )
  select
    p_case_name,
    (select tournament.schedule_revision
     from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000e701'),
    coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(tournament) order by tournament.id)
      from public.tournaments as tournament
      where tournament.id in (
        '10000000-0000-4000-8000-00000000e701',
        '10000000-0000-4000-8000-00000000e702'
      )
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(division) order by division.id)
      from public.divisions as division
      where division.tournament_id in (
        '10000000-0000-4000-8000-00000000e701',
        '10000000-0000-4000-8000-00000000e702'
      )
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(stage) order by stage.id)
      from public.stages as stage
      where stage.tournament_id in (
        '10000000-0000-4000-8000-00000000e701',
        '10000000-0000-4000-8000-00000000e702'
      )
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(team) order by team.id)
      from public.teams as team
      where team.tournament_id in (
        '10000000-0000-4000-8000-00000000e701',
        '10000000-0000-4000-8000-00000000e702'
      )
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry) order by entry.stage_id, entry.team_id)
      from public.stage_entries as entry
      where entry.tournament_id in (
        '10000000-0000-4000-8000-00000000e701',
        '10000000-0000-4000-8000-00000000e702'
      )
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match) order by match.id)
      from public.matches as match
      where match.tournament_id in (
        '10000000-0000-4000-8000-00000000e701',
        '10000000-0000-4000-8000-00000000e702'
      )
    ), '[]'::jsonb);
$$;

create function pg_temp.fixture_state_unchanged(p_case_name text)
returns boolean language sql stable set search_path = '' as $$
  select snapshot.target_revision = (
      select tournament.schedule_revision
      from public.tournaments as tournament
      where tournament.id = '10000000-0000-4000-8000-00000000e701'
    )
    and snapshot.tournaments = coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(tournament) order by tournament.id)
      from public.tournaments as tournament
      where tournament.id in (
        '10000000-0000-4000-8000-00000000e701',
        '10000000-0000-4000-8000-00000000e702'
      )
    ), '[]'::jsonb)
    and snapshot.divisions = coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(division) order by division.id)
      from public.divisions as division
      where division.tournament_id in (
        '10000000-0000-4000-8000-00000000e701',
        '10000000-0000-4000-8000-00000000e702'
      )
    ), '[]'::jsonb)
    and snapshot.stages = coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(stage) order by stage.id)
      from public.stages as stage
      where stage.tournament_id in (
        '10000000-0000-4000-8000-00000000e701',
        '10000000-0000-4000-8000-00000000e702'
      )
    ), '[]'::jsonb)
    and snapshot.teams = coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(team) order by team.id)
      from public.teams as team
      where team.tournament_id in (
        '10000000-0000-4000-8000-00000000e701',
        '10000000-0000-4000-8000-00000000e702'
      )
    ), '[]'::jsonb)
    and snapshot.entries = coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry) order by entry.stage_id, entry.team_id)
      from public.stage_entries as entry
      where entry.tournament_id in (
        '10000000-0000-4000-8000-00000000e701',
        '10000000-0000-4000-8000-00000000e702'
      )
    ), '[]'::jsonb)
    and snapshot.matches = coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match) order by match.id)
      from public.matches as match
      where match.tournament_id in (
        '10000000-0000-4000-8000-00000000e701',
        '10000000-0000-4000-8000-00000000e702'
      )
    ), '[]'::jsonb)
  from pg_temp.fixture_snapshots as snapshot
  where snapshot.case_name = p_case_name;
$$;

select ok(
  pg_catalog.has_function_privilege(
    'authenticated',
    'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon', 'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role', 'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'EXECUTE'
  )
  and not exists (
    select 1
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where procedure.oid =
      'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure
      and (
        privilege.grantee not in (
          procedure.proowner,
          (select role.oid from pg_catalog.pg_roles as role where role.rolname = 'authenticated')
        )
        or privilege.privilege_type <> 'EXECUTE'
        or privilege.grantor <> procedure.proowner
        or privilege.is_grantable
      )
  )
  and (
    select pg_catalog.count(*) = 2
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where procedure.oid =
      'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure
  ),
  'only authenticated has EXECUTE on the stage structure write RPC'
);

select ok(
  pg_catalog.has_function_privilege(
    'authenticated', 'public.preview_stage_structure_change(uuid,uuid,uuid)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon', 'public.preview_stage_structure_change(uuid,uuid,uuid)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role', 'public.preview_stage_structure_change(uuid,uuid,uuid)', 'EXECUTE'
  )
  and not exists (
    select 1
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where procedure.oid =
      'public.preview_stage_structure_change(uuid,uuid,uuid)'::pg_catalog.regprocedure
      and (
        privilege.grantee not in (
          procedure.proowner,
          (select role.oid from pg_catalog.pg_roles as role where role.rolname = 'authenticated')
        )
        or privilege.privilege_type <> 'EXECUTE'
        or privilege.grantor <> procedure.proowner
        or privilege.is_grantable
      )
  )
  and (
    select pg_catalog.count(*) = 2
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where procedure.oid =
      'public.preview_stage_structure_change(uuid,uuid,uuid)'::pg_catalog.regprocedure
  ),
  'only authenticated has EXECUTE on the read-only stage structure preview RPC'
);

select ok(
  procedure.provolatile = 'v'
  and procedure.prosecdef
  and procedure.proowner = (
    select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user
  )
  and pg_catalog.pg_get_function_result(procedure.oid) = 'jsonb'
  and pg_catalog.array_length(procedure.proconfig, 1) = 1
  and (
    select
      pg_catalog.count(*) = 1
      and pg_catalog.min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(
      coalesce(procedure.proconfig, array[]::text[])
    )
    where option_name = 'search_path'
  ),
  'the write RPC is VOLATILE SECURITY DEFINER returning jsonb with empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure;

select ok(
  procedure.provolatile = 'v'
  and procedure.prosecdef
  and procedure.proowner = (
    select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user
  )
  and pg_catalog.pg_get_function_result(procedure.oid) = 'jsonb'
  and pg_catalog.array_length(procedure.proconfig, 1) = 1
  and (
    select pg_catalog.count(*) = 1
      and pg_catalog.min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(
      coalesce(procedure.proconfig, array[]::text[])
    )
    where option_name = 'search_path'
  ),
  'the preview RPC is VOLATILE SECURITY DEFINER returning jsonb with empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'public.preview_stage_structure_change(uuid,uuid,uuid)'::pg_catalog.regprocedure;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000e701', 'stage-structure-owner@example.test'),
  ('00000000-0000-4000-8000-00000000e702', 'stage-structure-intruder@example.test');

insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000e701',
    '00000000-0000-4000-8000-00000000e701',
    'Stage structure target', 'stage-structure-target'
  ),
  (
    '10000000-0000-4000-8000-00000000e702',
    '00000000-0000-4000-8000-00000000e701',
    'Stage structure foreign', 'stage-structure-foreign'
  );

insert into public.divisions (id, tournament_id, name, division_order) values
  (
    '20000000-0000-4000-8000-00000000e701',
    '10000000-0000-4000-8000-00000000e701', 'Target', 1
  ),
  (
    '20000000-0000-4000-8000-00000000e702',
    '10000000-0000-4000-8000-00000000e701', 'Sibling', 2
  ),
  (
    '20000000-0000-4000-8000-00000000e703',
    '10000000-0000-4000-8000-00000000e702', 'Foreign', 1
  );

insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('60000000-0000-4000-8000-00000000e701', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', 'Target A', 1),
  ('60000000-0000-4000-8000-00000000e702', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', 'Target B', 2),
  ('60000000-0000-4000-8000-00000000e703', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', 'Target C', 3),
  ('60000000-0000-4000-8000-00000000e704', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', 'Target D', 4),
  ('60000000-0000-4000-8000-00000000e709', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', 'Target E', 5),
  ('60000000-0000-4000-8000-00000000e705', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e702', 'Sibling A', 1),
  ('60000000-0000-4000-8000-00000000e706', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e702', 'Sibling B', 2),
  ('60000000-0000-4000-8000-00000000e707', '10000000-0000-4000-8000-00000000e702', '20000000-0000-4000-8000-00000000e703', 'Foreign A', 1),
  ('60000000-0000-4000-8000-00000000e708', '10000000-0000-4000-8000-00000000e702', '20000000-0000-4000-8000-00000000e703', 'Foreign B', 2);

insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-00000000e701', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', 1, 'Earlier', 'round_robin', '{"format":"round_robin","groupCount":1,"advanceCount":4,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000e702', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', 2, 'Swiss target', 'swiss', '{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000e703', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', 3, 'Later three', 'single_elim', '{"format":"single_elim","placementScope":2,"advanceCount":2,"pointsToWin":13,"time":{"mode":"ends","endsLimit":1,"minutesPerEnd":10,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000e704', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', 4, 'Later four', 'double_elim', '{"format":"double_elim","grandFinal":"none","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000e705', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e702', 2, 'Sibling second', 'single_elim', '{"format":"single_elim","placementScope":2,"pointsToWin":13}'),
  ('50000000-0000-4000-8000-00000000e706', '10000000-0000-4000-8000-00000000e702', '20000000-0000-4000-8000-00000000e703', 1, 'Foreign stage', 'swiss', '{"format":"swiss","roundCount":3,"pointsToWin":13}');

insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage) values
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e701', '60000000-0000-4000-8000-00000000e701', 1, 1),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e701', '60000000-0000-4000-8000-00000000e702', 1, 2),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e701', '60000000-0000-4000-8000-00000000e703', 1, 3),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e701', '60000000-0000-4000-8000-00000000e704', 1, 4),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e701', '60000000-0000-4000-8000-00000000e709', 1, 5),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', '60000000-0000-4000-8000-00000000e701', 1, 1),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', '60000000-0000-4000-8000-00000000e702', 1, 2),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', '60000000-0000-4000-8000-00000000e703', 1, 3),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', '60000000-0000-4000-8000-00000000e704', 1, 4),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e703', '60000000-0000-4000-8000-00000000e701', 1, 1),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e703', '60000000-0000-4000-8000-00000000e702', 1, 2),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e703', '60000000-0000-4000-8000-00000000e703', 1, 3),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e703', '60000000-0000-4000-8000-00000000e704', 1, 4),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e704', '60000000-0000-4000-8000-00000000e701', 1, 1),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e704', '60000000-0000-4000-8000-00000000e702', 1, 2),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e704', '60000000-0000-4000-8000-00000000e703', 1, 3),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e704', '60000000-0000-4000-8000-00000000e704', 1, 4),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e702', '50000000-0000-4000-8000-00000000e705', '60000000-0000-4000-8000-00000000e705', 1, 1),
  ('10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e702', '50000000-0000-4000-8000-00000000e705', '60000000-0000-4000-8000-00000000e706', 1, 2),
  ('10000000-0000-4000-8000-00000000e702', '20000000-0000-4000-8000-00000000e703', '50000000-0000-4000-8000-00000000e706', '60000000-0000-4000-8000-00000000e707', 1, 1),
  ('10000000-0000-4000-8000-00000000e702', '20000000-0000-4000-8000-00000000e703', '50000000-0000-4000-8000-00000000e706', '60000000-0000-4000-8000-00000000e708', 1, 2);

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, score_a, score_b, court_no, scheduled_at, status
) values
  ('70000000-0000-4000-8000-00000000e701', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e701', 'rr:g1:r1:m1', 1, '60000000-0000-4000-8000-00000000e701', '60000000-0000-4000-8000-00000000e702', null, null, 1, '2026-09-25T09:00:00+08:00', 'pending'),
  ('70000000-0000-4000-8000-00000000e702', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', 'swiss:r1:m1', 1, '60000000-0000-4000-8000-00000000e701', '60000000-0000-4000-8000-00000000e704', null, null, 1, '2026-09-25T09:00:00+08:00', 'pending'),
  ('70000000-0000-4000-8000-00000000e703', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', 'swiss:r1:m2', 1, '60000000-0000-4000-8000-00000000e702', '60000000-0000-4000-8000-00000000e703', null, null, 2, '2026-09-25T09:00:00+08:00', 'pending'),
  ('70000000-0000-4000-8000-00000000e704', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e703', 'se:r1:m1', 1, '60000000-0000-4000-8000-00000000e701', '60000000-0000-4000-8000-00000000e702', null, null, 1, '2026-09-25T10:00:00+08:00', 'pending'),
  ('70000000-0000-4000-8000-00000000e705', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e704', 'de:wb:r1:m1', 1, '60000000-0000-4000-8000-00000000e703', '60000000-0000-4000-8000-00000000e704', null, null, 2, '2026-09-25T10:00:00+08:00', 'pending'),
  ('70000000-0000-4000-8000-00000000e706', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', 'swiss:r2:m1', 2, '60000000-0000-4000-8000-00000000e701', '60000000-0000-4000-8000-00000000e702', null, null, 1, '2026-09-25T10:00:00+08:00', 'pending'),
  ('70000000-0000-4000-8000-00000000e707', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', 'swiss:r3:m1', 3, '60000000-0000-4000-8000-00000000e703', '60000000-0000-4000-8000-00000000e704', null, null, 2, '2026-09-25T11:00:00+08:00', 'pending'),
  ('70000000-0000-4000-8000-00000000e708', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e702', '50000000-0000-4000-8000-00000000e705', 'se:r1:m1', 1, '60000000-0000-4000-8000-00000000e705', '60000000-0000-4000-8000-00000000e706', null, null, 1, '2026-09-25T10:00:00+08:00', 'pending'),
  ('70000000-0000-4000-8000-00000000e709', '10000000-0000-4000-8000-00000000e702', '20000000-0000-4000-8000-00000000e703', '50000000-0000-4000-8000-00000000e706', 'swiss:r1:m1', 1, '60000000-0000-4000-8000-00000000e707', '60000000-0000-4000-8000-00000000e708', null, null, 1, '2026-09-25T09:00:00+08:00', 'pending');

select pg_temp.capture_fixture_state('preview-success');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_preview(
  'preview-success',
  '10000000-0000-4000-8000-00000000e701',
  '20000000-0000-4000-8000-00000000e701',
  '50000000-0000-4000-8000-00000000e702'
);
reset role;
select is(
  (select result ->> 'ok' from pg_temp.rpc_results where case_name = 'preview-success'),
  'true', 'an unblocked preview is permitted for the owner'
);
select is(
  (select (result ->> 'clearMatchCount')::integer
   from pg_temp.rpc_results where case_name = 'preview-success'),
  6, 'preview counts all matches in stage two and every later stage, including later Swiss rounds'
);
select is(
  (select result -> 'stages'
   from pg_temp.rpc_results where case_name = 'preview-success'),
  pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object('id', '50000000-0000-4000-8000-00000000e702', 'stageOrder', 2),
    pg_catalog.jsonb_build_object('id', '50000000-0000-4000-8000-00000000e703', 'stageOrder', 3),
    pg_catalog.jsonb_build_object('id', '50000000-0000-4000-8000-00000000e704', 'stageOrder', 4)
  ), 'preview identifies affected stage IDs and stageOrder values without names'
);
select is(
  (select (result ->> 'revision')::bigint
   from pg_temp.rpc_results where case_name = 'preview-success'),
  (select target_revision from pg_temp.fixture_snapshots where case_name = 'preview-success'),
  'preview reports its read revision'
);
select is(
  (select result - 'revision' - 'stages' - 'clearMatchCount' - 'blockedMatchKeys' - 'blockedCount'
   from pg_temp.rpc_results where case_name = 'preview-success'),
  '{"version":1,"ok":true}'::jsonb,
  'preview success uses only the documented versioned fields'
);
select ok(
  pg_temp.fixture_state_unchanged('preview-success'),
  'preview makes no data or revision changes'
);

-- An unscored match in another division of this tournament still blocks the
-- structure RPCs and remains untouched, including the target revision.
update public.matches
set score_a = 11
where id = '70000000-0000-4000-8000-00000000e708';
select pg_temp.capture_fixture_state('event-started-other-division');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_preview('event-started-other-division-preview', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702');
select pg_temp.call_change('event-started-other-division-write', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'event-started-other-division'), pg_temp.valid_change_payload());
reset role;
select is(
  (select result from pg_temp.rpc_results where case_name = 'event-started-other-division-preview'),
  pg_temp.started_response(1),
  'preview returns event_started when a sibling division has a score'
);
select is(
  (select result from pg_temp.rpc_results where case_name = 'event-started-other-division-write'),
  pg_temp.started_response(1),
  'change returns the same event_started response when a sibling division has a score'
);
select ok(
  pg_temp.fixture_state_unchanged('event-started-other-division'),
  'cross-division event_started writes no data and leaves schedule_revision unchanged'
);
update public.matches set score_a = null where id = '70000000-0000-4000-8000-00000000e708';

-- The affected range starts from an all-pending, scoreless before-image.
-- Each blocker is injected alone, snapshotted, checked, and reset before the
-- next case so it cannot mask a different rejection predicate.
update public.matches
set status = 'playing'
where id = '70000000-0000-4000-8000-00000000e704';
select pg_temp.capture_fixture_state('block-playing');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_preview('block-playing-preview', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702');
select pg_temp.call_change('block-playing-write', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'block-playing'), pg_temp.valid_change_payload());
reset role;
select ok(
  (select result = pg_temp.started_response(1) from pg_temp.rpc_results where case_name = 'block-playing-preview')
  and (select result = pg_temp.started_response(1) from pg_temp.rpc_results where case_name = 'block-playing-write'),
  'a playing-only match returns event_started from both preview and change'
);
select ok(pg_temp.fixture_state_unchanged('block-playing'), 'playing rejection changes no tournament, stage, team, entry, match, or revision');
update public.matches set status = 'pending' where id = '70000000-0000-4000-8000-00000000e704';

-- A done match must carry valid scores under the existing table constraint.
update public.matches
set status = 'done', score_a = 13, score_b = 7
where id = '70000000-0000-4000-8000-00000000e705';
select pg_temp.capture_fixture_state('block-done');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_preview('block-done-preview', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702');
select pg_temp.call_change('block-done-write', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'block-done'), pg_temp.valid_change_payload());
reset role;
select ok(
  (select result = pg_temp.started_response(1) from pg_temp.rpc_results where case_name = 'block-done-preview')
  and (select result = pg_temp.started_response(1) from pg_temp.rpc_results where case_name = 'block-done-write'),
  'a done match with scores returns the exact event_started response'
);
select ok(pg_temp.fixture_state_unchanged('block-done'), 'done rejection changes no tournament, stage, team, entry, match, or revision');
update public.matches set status = 'pending' where id = '70000000-0000-4000-8000-00000000e705';
update public.matches set score_a = null, score_b = null where id = '70000000-0000-4000-8000-00000000e705';

update public.matches set score_a = 7 where id = '70000000-0000-4000-8000-00000000e704';
select pg_temp.capture_fixture_state('block-score-a');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_preview('block-score-a-preview', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702');
select pg_temp.call_change('block-score-a-write', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'block-score-a'), pg_temp.valid_change_payload());
reset role;
select ok(
  (select result = pg_temp.started_response(1) from pg_temp.rpc_results where case_name = 'block-score-a-preview')
  and (select result = pg_temp.started_response(1) from pg_temp.rpc_results where case_name = 'block-score-a-write'),
  'score_a alone returns the exact event_started response'
);
select ok(pg_temp.fixture_state_unchanged('block-score-a'), 'score_a rejection changes no tournament, stage, team, entry, match, or revision');
update public.matches set score_a = null where id = '70000000-0000-4000-8000-00000000e704';

update public.matches set score_b = 6 where id = '70000000-0000-4000-8000-00000000e705';
select pg_temp.capture_fixture_state('block-score-b');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_preview('block-score-b-preview', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702');
select pg_temp.call_change('block-score-b-write', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'block-score-b'), pg_temp.valid_change_payload());
reset role;
select ok(
  (select result = pg_temp.started_response(1) from pg_temp.rpc_results where case_name = 'block-score-b-preview')
  and (select result = pg_temp.started_response(1) from pg_temp.rpc_results where case_name = 'block-score-b-write'),
  'score_b alone returns the exact event_started response'
);
select ok(pg_temp.fixture_state_unchanged('block-score-b'), 'score_b rejection changes no tournament, stage, team, entry, match, or revision');
update public.matches set score_b = null where id = '70000000-0000-4000-8000-00000000e705';

-- The table permits legacy/inconsistent per-end data; any SQL-non-NULL value
-- must block clearing even while status and scalar scores remain untouched.
update public.matches
set end_scores = '[]'::jsonb
where id = '70000000-0000-4000-8000-00000000e704';
select pg_temp.capture_fixture_state('block-end-scores');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_preview('block-end-scores-preview', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702');
select pg_temp.call_change('block-end-scores-write', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'block-end-scores'), pg_temp.valid_change_payload());
reset role;
select ok(
  (select result = pg_temp.started_response(1) from pg_temp.rpc_results where case_name = 'block-end-scores-preview')
  and (select result = pg_temp.started_response(1) from pg_temp.rpc_results where case_name = 'block-end-scores-write'),
  'end_scores alone returns the exact event_started response'
);
select ok(pg_temp.fixture_state_unchanged('block-end-scores'), 'end_scores rejection changes no tournament, stage, team, entry, match, or revision');
update public.matches
set status = 'pending', score_a = null, score_b = null, end_scores = null
where id = '70000000-0000-4000-8000-00000000e704';

-- Event-wide rejection reports the complete started-match count without
-- exposing match keys or any affected-stage details.
insert into public.matches (
  tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, court_no, scheduled_at, status
)
select
  '10000000-0000-4000-8000-00000000e701',
  '20000000-0000-4000-8000-00000000e701',
  '50000000-0000-4000-8000-00000000e703',
  'se:r2:m' || match_number::text,
  2,
  '60000000-0000-4000-8000-00000000e701',
  '60000000-0000-4000-8000-00000000e702',
  1,
  '2026-09-25T10:00:00+08:00',
  'playing'::public.match_status
from pg_catalog.generate_series(1, 9) as match_number;
select pg_temp.capture_fixture_state('block-overflow');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_preview('block-overflow-preview', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702');
select pg_temp.call_change('block-overflow-write', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'block-overflow'), pg_temp.valid_change_payload());
reset role;
select is(
  (select result from pg_temp.rpc_results where case_name = 'block-overflow-preview'),
  pg_temp.started_response(9),
  'preview returns the exact event_started shape and full started count'
);
select is(
  (select result from pg_temp.rpc_results where case_name = 'block-overflow-write'),
  pg_temp.started_response(9),
  'change returns the same event_started shape without match keys'
);
select ok(pg_temp.fixture_state_unchanged('block-overflow'), 'event_started response changes no fixture data or revision');
delete from public.matches
where stage_id = '50000000-0000-4000-8000-00000000e703'
  and match_key = any(array[
    'se:r2:m1', 'se:r2:m2', 'se:r2:m3', 'se:r2:m4', 'se:r2:m5',
    'se:r2:m6', 'se:r2:m7', 'se:r2:m8', 'se:r2:m9'
  ]);

-- A stale write returns before payload DML and preserves the complete before-image.
select pg_temp.capture_fixture_state('stale');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_change(
  'stale',
  '10000000-0000-4000-8000-00000000e701',
  '20000000-0000-4000-8000-00000000e701',
  '50000000-0000-4000-8000-00000000e702',
  (select target_revision - 1 from pg_temp.fixture_snapshots where case_name = 'stale'),
  pg_temp.valid_change_payload()
);
reset role;
select is((select result from pg_temp.rpc_results where case_name = 'stale'), pg_temp.failure_response('stale_revision'), 'stale write returns the exact versioned failure shape');
select ok(pg_temp.fixture_state_unchanged('stale'), 'stale rejection changes no tournament, stage, team, entry, match, or revision');

-- Both entry points collapse cross-division and cross-tournament stage IDs to
-- one generic not-found response and omit affected/blocked detail.
select pg_temp.capture_fixture_state('wrong-division');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_preview('wrong-division-preview', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e705');
select pg_temp.call_change('wrong-division-write', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e705', (select target_revision from pg_temp.fixture_snapshots where case_name = 'wrong-division'), pg_temp.valid_change_payload());
reset role;
select is((select result from pg_temp.rpc_results where case_name = 'wrong-division-preview'), pg_temp.failure_response('not_found'), 'preview hides a stage from another division with the generic failure shape');
select is((select result from pg_temp.rpc_results where case_name = 'wrong-division-write'), pg_temp.failure_response('not_found'), 'write hides a stage from another division with the generic failure shape');
select is((select result - 'version' from pg_temp.rpc_results where case_name = 'wrong-division-preview'), (select result - 'version' from pg_temp.rpc_results where case_name = 'wrong-division-write'), 'scope rejection has the same public response shape');
select ok(not ((select result from pg_temp.rpc_results where case_name = 'wrong-division-write') ?| array['stages','blockedMatchKeys','blockedCount','clearedMatchCount']), 'scope rejection reveals no stage or blocker details');
select ok(pg_temp.fixture_state_unchanged('wrong-division'), 'wrong-division rejection changes no fixture data or revision');

select pg_temp.capture_fixture_state('wrong-tournament');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_preview('wrong-tournament-preview', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e706');
select pg_temp.call_change('wrong-tournament-write', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e706', (select target_revision from pg_temp.fixture_snapshots where case_name = 'wrong-tournament'), pg_temp.valid_change_payload());
reset role;
select is((select result from pg_temp.rpc_results where case_name = 'wrong-tournament-preview'), pg_temp.failure_response('not_found'), 'preview hides a stage from another tournament with the generic failure shape');
select is((select result from pg_temp.rpc_results where case_name = 'wrong-tournament-write'), pg_temp.failure_response('not_found'), 'write hides a stage from another tournament with the generic failure shape');
select is((select result - 'version' from pg_temp.rpc_results where case_name = 'wrong-tournament-preview'), (select result - 'version' from pg_temp.rpc_results where case_name = 'wrong-tournament-write'), 'cross-tournament rejection has the same public response shape');
select ok(pg_temp.fixture_state_unchanged('wrong-tournament'), 'wrong-tournament rejection changes no fixture data or revision');

select pg_temp.capture_fixture_state('wrong-tournament-id');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_preview('wrong-tournament-id', '10000000-0000-4000-8000-00000000e702', '20000000-0000-4000-8000-00000000e703', '50000000-0000-4000-8000-00000000e702');
reset role;
select is((select result from pg_temp.rpc_results where case_name = 'wrong-tournament-id'), pg_temp.failure_response('not_found'), 'preview hides a valid stage paired with the wrong tournament and division');
select ok(not ((select result from pg_temp.rpc_results where case_name = 'wrong-tournament-id') ?| array['stages','blockedMatchKeys','blockedCount','clearMatchCount']), 'mismatched three-ID scope reveals no affected information');
select ok(pg_temp.fixture_state_unchanged('wrong-tournament-id'), 'mismatched three-ID scope changes no fixture data or revision');

select pg_temp.capture_fixture_state('non-owner');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e702');
set local role authenticated;
select pg_temp.call_preview('non-owner-preview', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702');
select pg_temp.call_change('non-owner-write', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'non-owner'), pg_temp.valid_change_payload());
reset role;
select is((select result from pg_temp.rpc_results where case_name = 'non-owner-preview'), pg_temp.failure_response('not_found'), 'preview denies a non-owner with the generic failure shape');
select is((select result from pg_temp.rpc_results where case_name = 'non-owner-write'), pg_temp.failure_response('not_found'), 'write denies a non-owner with the generic failure shape');
select is((select result - 'version' from pg_temp.rpc_results where case_name = 'non-owner-preview'), (select result - 'version' from pg_temp.rpc_results where case_name = 'non-owner-write'), 'non-owner preview and write share the same refusal shape');
select ok(not ((select result from pg_temp.rpc_results where case_name = 'non-owner-write') ?| array['stages','blockedMatchKeys','blockedCount','clearedMatchCount']), 'non-owner receives no affected or blocked details');
select ok(pg_temp.fixture_state_unchanged('non-owner'), 'non-owner calls change no fixture data or revision');

select pg_temp.capture_fixture_state('anon');
select pg_catalog.set_config('request.jwt.claim.sub', '', true);
select pg_catalog.set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
select throws_ok(
  $query$select public.preview_stage_structure_change(
    '10000000-0000-4000-8000-00000000e701',
    '20000000-0000-4000-8000-00000000e701',
    '50000000-0000-4000-8000-00000000e702'
  )$query$,
  '42501',
  'permission denied for function preview_stage_structure_change',
  'anon cannot execute the stage structure preview RPC'
);
select throws_ok(
  $query$select public.change_stage_structure(
    '10000000-0000-4000-8000-00000000e701',
    '20000000-0000-4000-8000-00000000e701',
    '50000000-0000-4000-8000-00000000e702',
    0,
    '{}'::jsonb
  )$query$,
  '42501',
  'permission denied for function change_stage_structure',
  'anon cannot execute the stage structure write RPC'
);
reset role;
select ok(pg_temp.fixture_state_unchanged('anon'), 'anon permission failures change no fixture data or revision');

-- Every malformed shape is rejected before the first DML. A full database
-- before-image detects both partial deletes and an accidental revision bump.
select pg_temp.capture_fixture_state('invalid-unknown-key');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_change('invalid-unknown-key', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'invalid-unknown-key'), pg_temp.valid_change_payload() || '{"unexpected":true}'::jsonb);
reset role;
select is((select result from pg_temp.rpc_results where case_name = 'invalid-unknown-key'), pg_temp.failure_response('invalid_payload'), 'unknown top-level payload keys return the exact invalid-payload shape');
select ok(pg_temp.fixture_state_unchanged('invalid-unknown-key'), 'unknown-key rejection is pre-DML');

select pg_temp.capture_fixture_state('invalid-missing-config');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_change('invalid-missing-config', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'invalid-missing-config'), '{"format":"round_robin"}'::jsonb);
reset role;
select is((select result from pg_temp.rpc_results where case_name = 'invalid-missing-config'), pg_temp.failure_response('invalid_payload'), 'missing config returns the exact invalid-payload shape');
select ok(pg_temp.fixture_state_unchanged('invalid-missing-config'), 'missing-config rejection is pre-DML');

select pg_temp.capture_fixture_state('invalid-wrong-type');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_change('invalid-wrong-type', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'invalid-wrong-type'), pg_catalog.jsonb_set(pg_temp.valid_change_payload(), '{config,groupCount}', '"1"'::jsonb));
reset role;
select is((select result from pg_temp.rpc_results where case_name = 'invalid-wrong-type'), pg_temp.failure_response('invalid_payload'), 'wrong scalar types return the exact invalid-payload shape');
select ok(pg_temp.fixture_state_unchanged('invalid-wrong-type'), 'wrong-type rejection is pre-DML');

select pg_temp.capture_fixture_state('invalid-range');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_change('invalid-range', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'invalid-range'), pg_catalog.jsonb_set(pg_temp.valid_change_payload(), '{config,groupCount}', '0'::jsonb));
reset role;
select is((select result from pg_temp.rpc_results where case_name = 'invalid-range'), pg_temp.failure_response('invalid_payload'), 'out-of-range integers return the exact invalid-payload shape');
select ok(pg_temp.fixture_state_unchanged('invalid-range'), 'out-of-range rejection is pre-DML');

select pg_temp.capture_fixture_state('invalid-format-mismatch');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_change('invalid-format-mismatch', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'invalid-format-mismatch'), pg_catalog.jsonb_set(pg_temp.valid_change_payload(), '{format}', '"swiss"'::jsonb));
reset role;
select is((select result from pg_temp.rpc_results where case_name = 'invalid-format-mismatch'), pg_temp.failure_response('invalid_payload'), 'format/config mismatch returns the exact invalid-payload shape');
select ok(pg_temp.fixture_state_unchanged('invalid-format-mismatch'), 'format mismatch rejection is pre-DML');

select pg_temp.capture_fixture_state('invalid-time-shape');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_change('invalid-time-shape', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'invalid-time-shape'), pg_catalog.jsonb_set(pg_temp.valid_change_payload(), '{config,time}', '{"mode":"timed","bufferMinutes":5}'::jsonb));
reset role;
select is((select result from pg_temp.rpc_results where case_name = 'invalid-time-shape'), pg_temp.failure_response('invalid_payload'), 'malformed timed-mode keys return the exact invalid-payload shape');
select ok(pg_temp.fixture_state_unchanged('invalid-time-shape'), 'malformed time shape is rejected before DML');

select pg_temp.capture_fixture_state('invalid-time-mode');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_change('invalid-time-mode', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'invalid-time-mode'), pg_catalog.jsonb_set(pg_temp.valid_change_payload(), '{config,time,mode}', '"custom"'::jsonb));
reset role;
select is((select result from pg_temp.rpc_results where case_name = 'invalid-time-mode'), pg_temp.failure_response('invalid_payload'), 'unknown time modes return the exact invalid-payload shape');
select ok(pg_temp.fixture_state_unchanged('invalid-time-mode'), 'invalid time mode is rejected before DML');

select pg_temp.capture_fixture_state('invalid-time-range');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_change('invalid-time-range', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'invalid-time-range'), pg_catalog.jsonb_set(pg_temp.valid_change_payload(), '{config,time,minutes}', '601'::jsonb));
reset role;
select is((select result from pg_temp.rpc_results where case_name = 'invalid-time-range'), pg_temp.failure_response('invalid_payload'), 'out-of-range time values return the exact invalid-payload shape');
select ok(pg_temp.fixture_state_unchanged('invalid-time-range'), 'out-of-range time values are rejected before DML');

select pg_temp.capture_fixture_state('invalid-oversized');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_change('invalid-oversized', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'invalid-oversized'), pg_temp.oversized_change_payload());
reset role;
select is((select result from pg_temp.rpc_results where case_name = 'invalid-oversized'), pg_temp.failure_response('invalid_payload'), 'oversized JSON payloads return the exact invalid-payload shape');
select ok(pg_temp.fixture_state_unchanged('invalid-oversized'), 'oversized-payload rejection is pre-DML');

select pg_temp.capture_fixture_state('marker-reentry');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
select pg_catalog.set_config('private.schedule_revision_markers', '10000000-0000-4000-8000-00000000e701', true);
set local role authenticated;
select pg_temp.call_change('marker-reentry', '10000000-0000-4000-8000-00000000e701', '20000000-0000-4000-8000-00000000e701', '50000000-0000-4000-8000-00000000e702', (select target_revision from pg_temp.fixture_snapshots where case_name = 'marker-reentry'), pg_temp.valid_change_payload());
reset role;
select pg_catalog.set_config('private.schedule_revision_markers', '', true);
select is((select result from pg_temp.rpc_results where case_name = 'marker-reentry'), pg_temp.failure_response('invalid_transaction_state'), 're-entry returns the exact invalid-transaction-state shape');
select ok(pg_temp.fixture_state_unchanged('marker-reentry'), 'marker re-entry changes no fixture data or revision');

-- The authorized successful write uses the same stage judgment as preview,
-- removes only the explicit affected IDs, and advances the revision once.
select pg_temp.capture_fixture_state('successful-write');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e701');
set local role authenticated;
select pg_temp.call_change(
  'successful-write',
  '10000000-0000-4000-8000-00000000e701',
  '20000000-0000-4000-8000-00000000e701',
  '50000000-0000-4000-8000-00000000e702',
  (select target_revision from pg_temp.fixture_snapshots where case_name = 'successful-write'),
  pg_temp.valid_change_payload()
);
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'successful-write'), 'true', 'owner structure change succeeds when later matches are unstarted');
select is((select (result ->> 'clearedMatchCount')::integer from pg_temp.rpc_results where case_name = 'successful-write'), 6, 'write reports all three Swiss rounds and later-stage matches cleared');
select is((select (result ->> 'clearedMatchCount')::integer from pg_temp.rpc_results where case_name = 'successful-write'), (select (result ->> 'clearMatchCount')::integer from pg_temp.rpc_results where case_name = 'preview-success'), 'write and preview report the same clearable match count');
select is((select result -> 'stages' from pg_temp.rpc_results where case_name = 'successful-write'), (select result -> 'stages' from pg_temp.rpc_results where case_name = 'preview-success'), 'preview and write report the same stage IDs and stageOrder values');
select is((select result ->> 'revision' from pg_temp.rpc_results where case_name = 'successful-write'), ((select target_revision + 1 from pg_temp.fixture_snapshots where case_name = 'successful-write'))::text, 'successful multi-row clear advances schedule_revision exactly once');
select is((select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000e701'), (select target_revision + 1 from pg_temp.fixture_snapshots where case_name = 'successful-write'), 'stored schedule_revision is exactly expected plus one');
select is((select format::text from public.stages where id = '50000000-0000-4000-8000-00000000e702'), 'round_robin', 'target stage format is updated');
select is((select result - 'version' - 'ok' - 'revision' - 'clearedMatchCount' from pg_temp.rpc_results where case_name = 'successful-write'), pg_catalog.jsonb_build_object('stages', (select result -> 'stages' from pg_temp.rpc_results where case_name = 'preview-success')), 'successful write returns only the documented stage details');
select is((select config from public.stages where id = '50000000-0000-4000-8000-00000000e702'), (pg_temp.valid_change_payload() -> 'config'), 'target stage config is updated from the accepted payload');
select is((select pg_catalog.count(*) from public.matches where stage_id in ('50000000-0000-4000-8000-00000000e702', '50000000-0000-4000-8000-00000000e703', '50000000-0000-4000-8000-00000000e704')), 0::bigint, 'matches in target and all later stages are deleted');
select is((select pg_catalog.count(*) from public.stage_entries where stage_id in ('50000000-0000-4000-8000-00000000e702', '50000000-0000-4000-8000-00000000e703', '50000000-0000-4000-8000-00000000e704')), 0::bigint, 'stage entries in target and all later stages are deleted');
select ok(exists (select 1 from public.matches where id = '70000000-0000-4000-8000-00000000e701'), 'the earlier stage match is preserved');
select ok(exists (select 1 from public.stage_entries where stage_id = '50000000-0000-4000-8000-00000000e701'), 'earlier-stage entries are preserved');
select ok(exists (select 1 from public.matches where id = '70000000-0000-4000-8000-00000000e708'), 'the other division match with the same stage order is preserved');
select is((select pg_catalog.count(*) from public.stage_entries where division_id = '20000000-0000-4000-8000-00000000e702'), 2::bigint, 'the other division stage entries are preserved');
select ok(exists (select 1 from public.matches where id = '70000000-0000-4000-8000-00000000e709'), 'the other tournament match is preserved');

select * from finish();
rollback;
