begin;
select no_plan();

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
grant execute on function pg_temp.begin_request(uuid) to authenticated;

create temporary table rpc_results (
  case_name text primary key,
  result jsonb not null
);
grant insert, select on pg_temp.rpc_results to authenticated;

create function pg_temp.call_persist(
  p_case_name text,
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_payload jsonb
)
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
      p_tournament_id, p_expected_revision, p_payload
    )
  );
end;
$$;
grant execute on function pg_temp.call_persist(text,uuid,bigint,jsonb) to authenticated;

create function pg_temp.call_swiss(
  p_case_name text,
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid,
  p_expected_revision bigint,
  p_rows jsonb
)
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
      p_tournament_id, p_division_id, p_stage_id,
      p_expected_revision, p_rows
    )
  );
end;
$$;
grant execute on function pg_temp.call_swiss(text,uuid,uuid,uuid,bigint,jsonb)
  to authenticated;

create function pg_temp.schedule_payload(
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid,
  p_matches jsonb
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'stages', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'stage_id', p_stage_id,
        'matches', p_matches,
        'replace_entries', false,
        'entries', '[]'::jsonb
      ) || case when p_stage_id = '50000000-0000-4000-8000-00000000f003'::uuid then
        '{"draw_snapshot":{"version":1,"kind":"swiss","inputTeamIds":[
          "60000000-0000-4000-8000-00000000f301","60000000-0000-4000-8000-00000000f302",
          "60000000-0000-4000-8000-00000000f303","60000000-0000-4000-8000-00000000f304",
          "60000000-0000-4000-8000-00000000f305"],"order":[
          "60000000-0000-4000-8000-00000000f301","60000000-0000-4000-8000-00000000f303",
          "60000000-0000-4000-8000-00000000f302","60000000-0000-4000-8000-00000000f304",
          "60000000-0000-4000-8000-00000000f305"]}}'::jsonb
        else '{}'::jsonb end
    )
  );
$$;

create function pg_temp.main_rows()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'match_key', 'rr:g1:r1:m1', 'round_no', 1, 'group_no', 1,
      'team_a_id', '60000000-0000-4000-8000-00000000f101',
      'team_b_id', '60000000-0000-4000-8000-00000000f102',
      'court_no', 1, 'scheduled_at', '2026-09-28T09:00:00+08:00',
      'exact_time', true, 'conditional', false, 'match_no', 1
    ),
    pg_catalog.jsonb_build_object(
      'match_key', 'rr:g1:r1:m2', 'round_no', 1, 'group_no', 1,
      'team_a_id', '60000000-0000-4000-8000-00000000f103',
      'team_b_id', '60000000-0000-4000-8000-00000000f104',
      'court_no', 2, 'scheduled_at', '2026-09-28T09:00:00+08:00',
      'exact_time', true, 'conditional', false, 'match_no', 2
    )
  );
$$;

create function pg_temp.main_renumbered_rows(p_change_scored_number boolean)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'match_key', 'rr:g1:r1:m1', 'round_no', 1, 'group_no', 1,
      'team_a_id', '60000000-0000-4000-8000-00000000f101',
      'team_b_id', '60000000-0000-4000-8000-00000000f102',
      'court_no', 2, 'scheduled_at', '2026-09-28T10:00:00+08:00',
      'exact_time', true, 'conditional', false,
      'match_no', case when p_change_scored_number then 9 else 1 end
    ),
    pg_catalog.jsonb_build_object(
      'match_key', 'rr:g1:r1:m2', 'round_no', 1, 'group_no', 1,
      'team_a_id', '60000000-0000-4000-8000-00000000f103',
      'team_b_id', '60000000-0000-4000-8000-00000000f104',
      'court_no', 1, 'scheduled_at', '2026-09-28T09:00:00+08:00',
      'exact_time', true, 'conditional', false, 'match_no', 3
    ),
    pg_catalog.jsonb_build_object(
      'match_key', 'rr:g1:r1:m3', 'round_no', 1, 'group_no', 1,
      'team_a_id', '60000000-0000-4000-8000-00000000f101',
      'team_b_id', '60000000-0000-4000-8000-00000000f103',
      'court_no', 2, 'scheduled_at', '2026-09-28T11:00:00+08:00',
      'exact_time', true, 'conditional', false, 'match_no', 2
    )
  );
$$;

create function pg_temp.complete_main_schedule_payload(p_main_matches jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'stages', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000f001',
        'matches', p_main_matches,
        'replace_entries', false,
        'entries', '[]'::jsonb
      ),
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000f007',
        'matches', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'match_key', 'rr:g1:r1:m1', 'round_no', 1, 'group_no', 1,
          'team_a_id', '60000000-0000-4000-8000-00000000f101',
          'team_b_id', '60000000-0000-4000-8000-00000000f102',
          'court_no', 1, 'scheduled_at', '2026-09-28T12:00:00+08:00',
          'exact_time', true, 'conditional', false, 'match_no', 5
        )),
        'replace_entries', false,
        'entries', '[]'::jsonb
      )
    )
  );
$$;

create function pg_temp.main_bye_with_number_rows()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_temp.main_rows() || pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'match_key', 'rr:g1:r1:m3', 'round_no', 1, 'group_no', 1,
      'team_a_id', '60000000-0000-4000-8000-00000000f101',
      'team_b_id', null, 'court_no', null, 'scheduled_at', null,
      'exact_time', false, 'conditional', false, 'match_no', 3
    )
  );
$$;

create function pg_temp.single_match_payload(
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid,
  p_team_a uuid,
  p_team_b uuid,
  p_match_no integer
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_temp.schedule_payload(
    p_tournament_id, p_division_id, p_stage_id,
    pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'match_key', 'rr:g1:r1:m1', 'round_no', 1, 'group_no', 1,
      'team_a_id', p_team_a, 'team_b_id', p_team_b,
      'court_no', 1, 'scheduled_at', '2026-09-28T09:00:00+08:00',
      'exact_time', true, 'conditional', false, 'match_no', p_match_no
    ))
  );
$$;

create function pg_temp.state(p_tournament_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'revision', (
      select tournament.schedule_revision
      from public.tournaments as tournament
      where tournament.id = p_tournament_id
    ),
    'matches', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match) order by match.id)
      from public.matches as match
      where match.tournament_id = p_tournament_id
    ), '[]'::jsonb),
    'entries', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry) order by entry.stage_id, entry.team_id)
      from public.stage_entries as entry
      where entry.tournament_id = p_tournament_id
    ), '[]'::jsonb)
  );
$$;

create temporary table state_snapshots (
  case_name text primary key,
  tournament_id uuid not null,
  snapshot jsonb not null
);
create temporary table reservation_snapshots (
  case_name text primary key,
  snapshot jsonb not null
);
create function pg_temp.capture_state(p_case_name text, p_tournament_id uuid)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into pg_temp.state_snapshots(case_name, tournament_id, snapshot)
  values (p_case_name, p_tournament_id, pg_temp.state(p_tournament_id));
$$;

create function pg_temp.swiss_reserved_rows()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'tournament_id', '10000000-0000-4000-8000-00000000f003',
      'division_id', '20000000-0000-4000-8000-00000000f003',
      'stage_id', '50000000-0000-4000-8000-00000000f003',
      'match_key', 'swiss:r2:m1', 'round_no', 2, 'group_no', null,
      'team_a_id', '60000000-0000-4000-8000-00000000f301',
      'team_b_id', '60000000-0000-4000-8000-00000000f303',
      'court_no', 1, 'scheduled_at', '2026-09-28T10:00:00+08:00',
      'exact_time', true, 'conditional', false, 'match_no', 3
    ),
    pg_catalog.jsonb_build_object(
      'tournament_id', '10000000-0000-4000-8000-00000000f003',
      'division_id', '20000000-0000-4000-8000-00000000f003',
      'stage_id', '50000000-0000-4000-8000-00000000f003',
      'match_key', 'swiss:r2:m2', 'round_no', 2, 'group_no', null,
      'team_a_id', '60000000-0000-4000-8000-00000000f302',
      'team_b_id', '60000000-0000-4000-8000-00000000f304',
      'court_no', 2, 'scheduled_at', '2026-09-28T10:00:00+08:00',
      'exact_time', true, 'conditional', false, 'match_no', 4
    ),
    pg_catalog.jsonb_build_object(
      'tournament_id', '10000000-0000-4000-8000-00000000f003',
      'division_id', '20000000-0000-4000-8000-00000000f003',
      'stage_id', '50000000-0000-4000-8000-00000000f003',
      'match_key', 'swiss:r2:m3', 'round_no', 2, 'group_no', null,
      'team_a_id', '60000000-0000-4000-8000-00000000f305',
      'team_b_id', null,
      'court_no', null, 'scheduled_at', null,
      'exact_time', false, 'conditional', false, 'match_no', null
    )
  );
$$;

create function pg_temp.swiss_schedule_rows()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'match_key', 'swiss:r1:m1', 'round_no', 1, 'group_no', null,
      'team_a_id', '60000000-0000-4000-8000-00000000f301',
      'team_b_id', '60000000-0000-4000-8000-00000000f302',
      'court_no', 1, 'scheduled_at', '2026-09-28T09:00:00+08:00',
      'exact_time', true, 'conditional', false, 'match_no', 1
    ),
    pg_catalog.jsonb_build_object(
      'match_key', 'swiss:r1:m2', 'round_no', 1, 'group_no', null,
      'team_a_id', '60000000-0000-4000-8000-00000000f303',
      'team_b_id', '60000000-0000-4000-8000-00000000f304',
      'court_no', 2, 'scheduled_at', '2026-09-28T09:00:00+08:00',
      'exact_time', true, 'conditional', false, 'match_no', 2
    ),
    pg_catalog.jsonb_build_object(
      'match_key', 'swiss:r1:m3', 'round_no', 1, 'group_no', null,
      'team_a_id', '60000000-0000-4000-8000-00000000f305',
      'team_b_id', null, 'court_no', null, 'scheduled_at', null,
      'exact_time', false, 'conditional', false, 'match_no', null
    ),
    pg_catalog.jsonb_build_object(
      'match_key', 'swiss:r2:m1', 'round_no', 2, 'group_no', null,
      'team_a_id', null, 'team_b_id', null,
      'court_no', 1, 'scheduled_at', '2026-09-28T10:00:00+08:00',
      'exact_time', true, 'conditional', false, 'match_no', 3
    ),
    pg_catalog.jsonb_build_object(
      'match_key', 'swiss:r2:m2', 'round_no', 2, 'group_no', null,
      'team_a_id', null, 'team_b_id', null,
      'court_no', 2, 'scheduled_at', '2026-09-28T10:00:00+08:00',
      'exact_time', true, 'conditional', false, 'match_no', 4
    ),
    pg_catalog.jsonb_build_object(
      'match_key', 'swiss:r3:m1', 'round_no', 3, 'group_no', null,
      'team_a_id', null, 'team_b_id', null,
      'court_no', 1, 'scheduled_at', '2026-09-28T11:00:00+08:00',
      'exact_time', true, 'conditional', false, 'match_no', 5
    ),
    pg_catalog.jsonb_build_object(
      'match_key', 'swiss:r3:m2', 'round_no', 3, 'group_no', null,
      'team_a_id', null, 'team_b_id', null,
      'court_no', 2, 'scheduled_at', '2026-09-28T11:00:00+08:00',
      'exact_time', true, 'conditional', false, 'match_no', 6
    )
  );
$$;

create function pg_temp.swiss_reservation_state(p_tournament_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'id', match.id,
      'match_no', match.match_no,
      'court_no', match.court_no,
      'scheduled_at', match.scheduled_at
    ) order by match.match_key
  ), '[]'::jsonb)
  from public.matches as match
  where match.tournament_id = p_tournament_id
    and match.match_key in ('swiss:r2:m1', 'swiss:r2:m2');
$$;

create function pg_temp.swiss_legacy_rows()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'tournament_id', '10000000-0000-4000-8000-00000000f004',
      'division_id', '20000000-0000-4000-8000-00000000f004',
      'stage_id', '50000000-0000-4000-8000-00000000f004',
      'match_key', 'swiss:r2:m1', 'round_no', 2, 'group_no', null,
      'team_a_id', '60000000-0000-4000-8000-00000000f401',
      'team_b_id', '60000000-0000-4000-8000-00000000f403',
      'court_no', 1, 'scheduled_at', '2026-09-28T10:00:00+08:00',
      'exact_time', true, 'conditional', false, 'match_no', 3
    ),
    pg_catalog.jsonb_build_object(
      'tournament_id', '10000000-0000-4000-8000-00000000f004',
      'division_id', '20000000-0000-4000-8000-00000000f004',
      'stage_id', '50000000-0000-4000-8000-00000000f004',
      'match_key', 'swiss:r2:m2', 'round_no', 2, 'group_no', null,
      'team_a_id', '60000000-0000-4000-8000-00000000f402',
      'team_b_id', '60000000-0000-4000-8000-00000000f404',
      'court_no', 2, 'scheduled_at', '2026-09-28T10:00:00+08:00',
      'exact_time', true, 'conditional', false, 'match_no', 4
    )
  );
$$;

create function pg_temp.score_payload(p_match_id uuid, p_score_a integer, p_score_b integer)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'target', pg_catalog.jsonb_build_object(
      'expected', pg_catalog.jsonb_build_object(
        'id', match.id, 'tournament_id', match.tournament_id,
        'division_id', match.division_id, 'stage_id', match.stage_id,
        'match_key', match.match_key, 'team_a_id', match.team_a_id,
        'team_b_id', match.team_b_id, 'score_a', match.score_a,
        'score_b', match.score_b, 'end_scores', match.end_scores,
        'status', match.status
      ),
      'next', pg_catalog.jsonb_build_object(
        'score_a', p_score_a, 'score_b', p_score_b,
        'end_scores', null, 'status', 'done'
      )
    )
  )
  from public.matches as match
  where match.id = p_match_id;
$$;
grant execute on function pg_temp.schedule_payload(uuid,uuid,uuid,jsonb) to authenticated;
grant execute on function pg_temp.main_rows() to authenticated;
grant execute on function pg_temp.main_renumbered_rows(boolean) to authenticated;
grant execute on function pg_temp.complete_main_schedule_payload(jsonb)
  to authenticated;
grant execute on function pg_temp.main_bye_with_number_rows() to authenticated;
grant execute on function pg_temp.single_match_payload(uuid,uuid,uuid,uuid,uuid,integer)
  to authenticated;
grant execute on function pg_temp.swiss_reserved_rows() to authenticated;
grant execute on function pg_temp.swiss_schedule_rows() to authenticated;
grant execute on function pg_temp.swiss_legacy_rows() to authenticated;
grant execute on function pg_temp.score_payload(uuid,integer,integer) to authenticated;

select has_column('public', 'matches', 'match_no', 'matches has match_no');
select ok(
  exists (
    select 1 from pg_catalog.pg_constraint as constraint_row
    where constraint_row.conrelid = 'public.matches'::regclass
      and constraint_row.conname = 'matches_match_no_positive_check'
      and pg_catalog.pg_get_constraintdef(constraint_row.oid)
        like '%match_no IS NULL%'
      and pg_catalog.pg_get_constraintdef(constraint_row.oid)
        like '%match_no > 0%'
  ),
  'match_no has the positive-or-null check'
);
select ok(
  exists (
    select 1 from pg_catalog.pg_index as index_row
    where index_row.indexrelid = 'public.matches_tournament_match_no_key'::regclass
      and index_row.indisunique
      and pg_catalog.pg_get_expr(index_row.indpred, index_row.indrelid)
        like '%match_no IS NOT NULL%'
      and pg_catalog.pg_get_indexdef(index_row.indexrelid)
        like '%(tournament_id, match_no)%'
  ),
  'match numbers are unique per tournament only when non-null'
);

select ok(
  procedure.provolatile = 'v'
  and procedure.prosecdef
  and (
    select pg_catalog.count(*) = 1 and min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(
      coalesce(procedure.proconfig, array[]::text[])
    )
    where option_name = 'search_path'
  )
  and pg_catalog.has_function_privilege(
    'authenticated', 'public.persist_tournament_schedule(uuid,bigint,jsonb)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon', 'public.persist_tournament_schedule(uuid,bigint,jsonb)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role', 'public.persist_tournament_schedule(uuid,bigint,jsonb)', 'EXECUTE'
  )
  and (
    select pg_catalog.count(*) = 2
      and pg_catalog.bool_and(privilege.privilege_type = 'EXECUTE')
      and pg_catalog.bool_and(privilege.grantor = procedure.proowner)
      and pg_catalog.bool_or(privilege.grantee = procedure.proowner)
      and pg_catalog.bool_or(privilege.grantee = 'authenticated'::pg_catalog.regrole::oid)
      and pg_catalog.bool_and(
        privilege.grantee = procedure.proowner or not privilege.is_grantable
      )
    from pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
  ),
  'persist_tournament_schedule keeps VOLATILE, SECURITY DEFINER, empty search_path, authenticated-only ACL'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'public.persist_tournament_schedule(uuid,bigint,jsonb)'::pg_catalog.regprocedure;

select ok(
  procedure.provolatile = 'v'
  and procedure.prosecdef
  and (
    select pg_catalog.count(*) = 1 and min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(
      coalesce(procedure.proconfig, array[]::text[])
    )
    where option_name = 'search_path'
  )
  and pg_catalog.has_function_privilege(
    'authenticated', 'public.persist_swiss_round_v1(uuid,uuid,uuid,bigint,jsonb)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon', 'public.persist_swiss_round_v1(uuid,uuid,uuid,bigint,jsonb)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role', 'public.persist_swiss_round_v1(uuid,uuid,uuid,bigint,jsonb)', 'EXECUTE'
  )
  and (
    select pg_catalog.count(*) = 2
      and pg_catalog.bool_and(privilege.privilege_type = 'EXECUTE')
      and pg_catalog.bool_and(privilege.grantor = procedure.proowner)
      and pg_catalog.bool_or(privilege.grantee = procedure.proowner)
      and pg_catalog.bool_or(privilege.grantee = 'authenticated'::pg_catalog.regrole::oid)
      and pg_catalog.bool_and(
        privilege.grantee = procedure.proowner or not privilege.is_grantable
      )
    from pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
  ),
  'persist_swiss_round_v1 keeps VOLATILE, SECURITY DEFINER, empty search_path, authenticated-only ACL'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'public.persist_swiss_round_v1(uuid,uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure;

select ok(
  not pg_catalog.has_table_privilege('authenticated', 'public.matches', 'INSERT')
  and not pg_catalog.has_table_privilege('authenticated', 'public.matches', 'UPDATE')
  and not pg_catalog.has_table_privilege('authenticated', 'public.matches', 'DELETE'),
  'authenticated still has no direct matches DML'
);
select ok(
  not pg_catalog.has_table_privilege('anon', 'public.matches', 'INSERT')
  and not pg_catalog.has_table_privilege('anon', 'public.matches', 'UPDATE')
  and not pg_catalog.has_table_privilege('anon', 'public.matches', 'DELETE'),
  'anon still has no direct matches DML'
);
-- M18c (#181 S3): anon no longer reads matches directly; the public board
-- serves match_no through get_public_board_v1 (exact code, SECURITY DEFINER).
select ok(
  not pg_catalog.has_table_privilege('anon', 'public.matches', 'SELECT')
  and (
    select relation.relrowsecurity
    from pg_catalog.pg_class as relation
    where relation.oid = 'public.matches'::pg_catalog.regclass
  )
  and not exists (
    select 1
    from pg_catalog.pg_policy as policy
    where policy.polrelid = 'public.matches'::pg_catalog.regclass
      and (policy.polname = 'matches_public_read'
           or 'anon'::pg_catalog.regrole::oid = any(policy.polroles))
  )
  and pg_catalog.has_function_privilege('anon', 'public.get_public_board_v1(text)', 'EXECUTE'),
  'match_no is public only through get_public_board_v1 (M18c: no anon SELECT, no public-read policy)'
);
select ok(
  procedure.provolatile = 's'
  and not procedure.prosecdef
  and (
    select pg_catalog.count(*) = 1 and min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(
      coalesce(procedure.proconfig, array[]::text[])
    )
    where option_name = 'search_path'
  )
  and pg_catalog.has_function_privilege(
    'postgres', 'private.match_numbers_backfill_v1()', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'authenticated', 'private.match_numbers_backfill_v1()', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon', 'private.match_numbers_backfill_v1()', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role', 'private.match_numbers_backfill_v1()', 'EXECUTE'
  )
  and (
    select pg_catalog.count(*) = 1
      and pg_catalog.bool_and(privilege.grantee = 'postgres'::pg_catalog.regrole::oid)
      and pg_catalog.bool_and(privilege.grantor = 'postgres'::pg_catalog.regrole::oid)
      and pg_catalog.bool_and(privilege.privilege_type = 'EXECUTE')
    from pg_catalog.aclexplode(procedure.proacl) as privilege
  ),
  'the backfill helper is executable only by postgres'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'private.match_numbers_backfill_v1()'::pg_catalog.regprocedure;

insert into auth.users (id, email)
values ('00000000-0000-4000-8000-00000000f001', 'match-numbers-owner@example.test');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');

insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-00000000f001', '00000000-0000-4000-8000-00000000f001', 'Match numbers main', 'match-numbers-main'),
  ('10000000-0000-4000-8000-00000000f002', '00000000-0000-4000-8000-00000000f001', 'Match numbers same ids', 'match-numbers-second'),
  ('10000000-0000-4000-8000-00000000f003', '00000000-0000-4000-8000-00000000f001', 'Swiss reserved', 'match-numbers-swiss-reserved'),
  ('10000000-0000-4000-8000-00000000f004', '00000000-0000-4000-8000-00000000f001', 'Swiss legacy', 'match-numbers-swiss-legacy'),
  ('10000000-0000-4000-8000-00000000f005', '00000000-0000-4000-8000-00000000f001', 'Backfill ordering', 'match-numbers-backfill');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('20000000-0000-4000-8000-00000000f001', '10000000-0000-4000-8000-00000000f001', 'Main', 1),
  ('20000000-0000-4000-8000-00000000f002', '10000000-0000-4000-8000-00000000f002', 'Second', 1),
  ('20000000-0000-4000-8000-00000000f003', '10000000-0000-4000-8000-00000000f003', 'Swiss reserved', 1),
  ('20000000-0000-4000-8000-00000000f004', '10000000-0000-4000-8000-00000000f004', 'Swiss legacy', 1),
  ('20000000-0000-4000-8000-00000000f005', '10000000-0000-4000-8000-00000000f005', 'Backfill', 1);

insert into public.courts (id, tournament_id, court_no) values
  ('80000000-0000-4000-8000-00000000f101', '10000000-0000-4000-8000-00000000f001', 1),
  ('80000000-0000-4000-8000-00000000f102', '10000000-0000-4000-8000-00000000f001', 2),
  ('80000000-0000-4000-8000-00000000f201', '10000000-0000-4000-8000-00000000f002', 1),
  ('80000000-0000-4000-8000-00000000f301', '10000000-0000-4000-8000-00000000f003', 1),
  ('80000000-0000-4000-8000-00000000f302', '10000000-0000-4000-8000-00000000f003', 2),
  ('80000000-0000-4000-8000-00000000f401', '10000000-0000-4000-8000-00000000f004', 1),
  ('80000000-0000-4000-8000-00000000f402', '10000000-0000-4000-8000-00000000f004', 2),
  ('80000000-0000-4000-8000-00000000f501', '10000000-0000-4000-8000-00000000f005', 1);

insert into public.event_days (id, tournament_id, day_date, day_order, start_minute, end_minute) values
  ('90000000-0000-4000-8000-00000000f001', '10000000-0000-4000-8000-00000000f001', '2026-09-28', 1, 480, 1200),
  ('90000000-0000-4000-8000-00000000f002', '10000000-0000-4000-8000-00000000f002', '2026-09-28', 1, 480, 1200),
  ('90000000-0000-4000-8000-00000000f003', '10000000-0000-4000-8000-00000000f003', '2026-09-28', 1, 480, 1200),
  ('90000000-0000-4000-8000-00000000f004', '10000000-0000-4000-8000-00000000f004', '2026-09-28', 1, 480, 1200),
  ('90000000-0000-4000-8000-00000000f005', '10000000-0000-4000-8000-00000000f005', '2026-09-28', 1, 480, 1200);

insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  ('10000000-0000-4000-8000-00000000f001', '20000000-0000-4000-8000-00000000f001', '80000000-0000-4000-8000-00000000f101', 1),
  ('10000000-0000-4000-8000-00000000f001', '20000000-0000-4000-8000-00000000f001', '80000000-0000-4000-8000-00000000f102', 2),
  ('10000000-0000-4000-8000-00000000f002', '20000000-0000-4000-8000-00000000f002', '80000000-0000-4000-8000-00000000f201', 1),
  ('10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', '80000000-0000-4000-8000-00000000f301', 1),
  ('10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', '80000000-0000-4000-8000-00000000f302', 2),
  ('10000000-0000-4000-8000-00000000f004', '20000000-0000-4000-8000-00000000f004', '80000000-0000-4000-8000-00000000f401', 1),
  ('10000000-0000-4000-8000-00000000f004', '20000000-0000-4000-8000-00000000f004', '80000000-0000-4000-8000-00000000f402', 2),
  ('10000000-0000-4000-8000-00000000f005', '20000000-0000-4000-8000-00000000f005', '80000000-0000-4000-8000-00000000f501', 1);

insert into public.division_days (tournament_id, division_id, event_day_id) values
  ('10000000-0000-4000-8000-00000000f001', '20000000-0000-4000-8000-00000000f001', '90000000-0000-4000-8000-00000000f001'),
  ('10000000-0000-4000-8000-00000000f002', '20000000-0000-4000-8000-00000000f002', '90000000-0000-4000-8000-00000000f002'),
  ('10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', '90000000-0000-4000-8000-00000000f003'),
  ('10000000-0000-4000-8000-00000000f004', '20000000-0000-4000-8000-00000000f004', '90000000-0000-4000-8000-00000000f004'),
  ('10000000-0000-4000-8000-00000000f005', '20000000-0000-4000-8000-00000000f005', '90000000-0000-4000-8000-00000000f005');

insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-00000000f001', '10000000-0000-4000-8000-00000000f001', '20000000-0000-4000-8000-00000000f001', 1, 'Main round robin', 'round_robin', '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000f002', '10000000-0000-4000-8000-00000000f002', '20000000-0000-4000-8000-00000000f002', 1, 'Second round robin', 'round_robin', '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000f003', '10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', 1, 'Swiss reserved', 'swiss', '{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000f004', '10000000-0000-4000-8000-00000000f004', '20000000-0000-4000-8000-00000000f004', 1, 'Swiss legacy', 'swiss', '{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000f005', '10000000-0000-4000-8000-00000000f005', '20000000-0000-4000-8000-00000000f005', 1, 'Backfill stage one', 'round_robin', '{"format":"round_robin","groupCount":1}'),
  ('50000000-0000-4000-8000-00000000f006', '10000000-0000-4000-8000-00000000f005', '20000000-0000-4000-8000-00000000f005', 2, 'Backfill stage two', 'round_robin', '{"format":"round_robin","groupCount":1}');

insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('60000000-0000-4000-8000-00000000f101', '10000000-0000-4000-8000-00000000f001', '20000000-0000-4000-8000-00000000f001', 'A', 1),
  ('60000000-0000-4000-8000-00000000f102', '10000000-0000-4000-8000-00000000f001', '20000000-0000-4000-8000-00000000f001', 'B', 2),
  ('60000000-0000-4000-8000-00000000f103', '10000000-0000-4000-8000-00000000f001', '20000000-0000-4000-8000-00000000f001', 'C', 3),
  ('60000000-0000-4000-8000-00000000f104', '10000000-0000-4000-8000-00000000f001', '20000000-0000-4000-8000-00000000f001', 'D', 4),
  ('60000000-0000-4000-8000-00000000f201', '10000000-0000-4000-8000-00000000f002', '20000000-0000-4000-8000-00000000f002', 'Second A', 1),
  ('60000000-0000-4000-8000-00000000f202', '10000000-0000-4000-8000-00000000f002', '20000000-0000-4000-8000-00000000f002', 'Second B', 2),
  ('60000000-0000-4000-8000-00000000f301', '10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', 'Swiss A', 1),
  ('60000000-0000-4000-8000-00000000f302', '10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', 'Swiss B', 2),
  ('60000000-0000-4000-8000-00000000f303', '10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', 'Swiss C', 3),
  ('60000000-0000-4000-8000-00000000f304', '10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', 'Swiss D', 4),
  ('60000000-0000-4000-8000-00000000f305', '10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', 'Swiss E', 5),
  ('60000000-0000-4000-8000-00000000f401', '10000000-0000-4000-8000-00000000f004', '20000000-0000-4000-8000-00000000f004', 'Legacy A', 1),
  ('60000000-0000-4000-8000-00000000f402', '10000000-0000-4000-8000-00000000f004', '20000000-0000-4000-8000-00000000f004', 'Legacy B', 2),
  ('60000000-0000-4000-8000-00000000f403', '10000000-0000-4000-8000-00000000f004', '20000000-0000-4000-8000-00000000f004', 'Legacy C', 3),
  ('60000000-0000-4000-8000-00000000f404', '10000000-0000-4000-8000-00000000f004', '20000000-0000-4000-8000-00000000f004', 'Legacy D', 4);

insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage) values
  ('10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', '50000000-0000-4000-8000-00000000f003', '60000000-0000-4000-8000-00000000f301', null, 1),
  ('10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', '50000000-0000-4000-8000-00000000f003', '60000000-0000-4000-8000-00000000f302', null, 2),
  ('10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', '50000000-0000-4000-8000-00000000f003', '60000000-0000-4000-8000-00000000f303', null, 3),
  ('10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', '50000000-0000-4000-8000-00000000f003', '60000000-0000-4000-8000-00000000f304', null, 4),
  ('10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', '50000000-0000-4000-8000-00000000f003', '60000000-0000-4000-8000-00000000f305', null, 5);

-- Legacy-shaped rows exercise the migration's documented backfill ordering:
-- placed rows use (scheduled_at, court_no, stage_order, match_key), while a
-- row without either placement field remains unnumbered.
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  court_no, scheduled_at, exact_time, conditional
) values
  ('70000000-0000-4000-8000-00000000f501', '10000000-0000-4000-8000-00000000f005', '20000000-0000-4000-8000-00000000f005', '50000000-0000-4000-8000-00000000f005', 'rr:g1:r1:z', 1, 1, '2026-09-28T09:00:00+08:00', true, false),
  ('70000000-0000-4000-8000-00000000f502', '10000000-0000-4000-8000-00000000f005', '20000000-0000-4000-8000-00000000f005', '50000000-0000-4000-8000-00000000f005', 'rr:g1:r1:a', 1, 1, '2026-09-28T09:00:00+08:00', true, false),
  ('70000000-0000-4000-8000-00000000f503', '10000000-0000-4000-8000-00000000f005', '20000000-0000-4000-8000-00000000f005', '50000000-0000-4000-8000-00000000f006', 'rr:g1:r1:a', 1, 1, '2026-09-28T09:00:00+08:00', true, false),
  ('70000000-0000-4000-8000-00000000f504', '10000000-0000-4000-8000-00000000f005', '20000000-0000-4000-8000-00000000f005', '50000000-0000-4000-8000-00000000f006', 'rr:g1:r1:c', 1, null, '2026-09-28T09:00:00+08:00', true, false),
  ('70000000-0000-4000-8000-00000000f505', '10000000-0000-4000-8000-00000000f005', '20000000-0000-4000-8000-00000000f005', '50000000-0000-4000-8000-00000000f006', 'rr:g1:r1:bye', 1, null, null, false, false);

update public.matches as match
set match_no = backfill.match_no
from private.match_numbers_backfill_v1() as backfill
where backfill.match_id = match.id
  and match.tournament_id = '10000000-0000-4000-8000-00000000f005'
  and match.match_no is null;

select is((select match_no from public.matches where id = '70000000-0000-4000-8000-00000000f502'), 1, 'backfill sorts equal-time/equal-court rows by match_key');
select is((select match_no from public.matches where id = '70000000-0000-4000-8000-00000000f501'), 2, 'backfill gives the next stable number in key order');
select is((select match_no from public.matches where id = '70000000-0000-4000-8000-00000000f503'), 3, 'backfill uses stage_order before match_key');
select is((select match_no from public.matches where id = '70000000-0000-4000-8000-00000000f504'), 4, 'backfill numbers rows with a time even if court_no is null');
select is((select match_no from public.matches where id = '70000000-0000-4000-8000-00000000f505'), null::integer, 'backfill leaves unplaced bye rows unnumbered');

select pg_temp.capture_state('swiss-schedule-round-range', '10000000-0000-4000-8000-00000000f003');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_persist(
  'swiss-schedule-round-range', '10000000-0000-4000-8000-00000000f003',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f003'),
  pg_temp.schedule_payload(
    '10000000-0000-4000-8000-00000000f003',
    '20000000-0000-4000-8000-00000000f003',
    '50000000-0000-4000-8000-00000000f003',
    pg_catalog.jsonb_set(
      pg_catalog.jsonb_set(pg_temp.swiss_schedule_rows(), '{6,match_key}', '"swiss:r4:m2"'::jsonb),
      '{6,round_no}', '4'::jsonb
    )
  )
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'swiss-schedule-round-range'), 'invalid_payload', 'schedule persistence rejects a Swiss reservation after roundCount');
select is(pg_temp.state('10000000-0000-4000-8000-00000000f003'), (select snapshot from pg_temp.state_snapshots where case_name = 'swiss-schedule-round-range'), 'out-of-range Swiss round writes nothing');

select pg_temp.capture_state('swiss-schedule-slot-range', '10000000-0000-4000-8000-00000000f003');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_persist(
  'swiss-schedule-slot-range', '10000000-0000-4000-8000-00000000f003',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f003'),
  pg_temp.schedule_payload(
    '10000000-0000-4000-8000-00000000f003',
    '20000000-0000-4000-8000-00000000f003',
    '50000000-0000-4000-8000-00000000f003',
    pg_catalog.jsonb_set(pg_temp.swiss_schedule_rows(), '{6,match_key}', '"swiss:r3:m3"'::jsonb)
  )
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'swiss-schedule-slot-range'), 'invalid_payload', 'schedule persistence rejects Swiss slot M above floor(N/2)');
select is(pg_temp.state('10000000-0000-4000-8000-00000000f003'), (select snapshot from pg_temp.state_snapshots where case_name = 'swiss-schedule-slot-range'), 'out-of-range Swiss slot writes nothing');

select pg_temp.capture_state('swiss-schedule-reservations', '10000000-0000-4000-8000-00000000f003');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_persist(
  'swiss-schedule-reservations', '10000000-0000-4000-8000-00000000f003',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f003'),
  pg_temp.schedule_payload(
    '10000000-0000-4000-8000-00000000f003',
    '20000000-0000-4000-8000-00000000f003',
    '50000000-0000-4000-8000-00000000f003',
    pg_temp.swiss_schedule_rows()
  )
);
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'swiss-schedule-reservations'), 'true', 'schedule persistence accepts and writes the complete Swiss reservation set');
select is(
  (select pg_catalog.jsonb_agg(match_no order by match_key) from public.matches where tournament_id = '10000000-0000-4000-8000-00000000f003' and match_no is not null),
  '[1,2,3,4,5,6]'::jsonb,
  'Swiss playable rows and future reservations receive distinct schedule numbers'
);
insert into pg_temp.reservation_snapshots(case_name, snapshot)
values ('swiss-reservations-before-fill', pg_temp.swiss_reservation_state('10000000-0000-4000-8000-00000000f003'));
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
update public.matches
set score_a = 13, score_b = 8, status = 'done'
where tournament_id = '10000000-0000-4000-8000-00000000f003'
  and match_key in ('swiss:r1:m1','swiss:r1:m2');

select pg_temp.capture_state('swiss-not-published', '10000000-0000-4000-8000-00000000f003');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_swiss(
  'swiss-not-published', '10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', '50000000-0000-4000-8000-00000000f003',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f003'),
  pg_temp.swiss_reserved_rows()
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'swiss-not-published'), 'not_published', 'Swiss still requires the tournament to be published');
select is(pg_temp.state('10000000-0000-4000-8000-00000000f003'), (select snapshot from pg_temp.state_snapshots where case_name = 'swiss-not-published'), 'unpublished Swiss fill writes nothing');

update public.tournaments
set is_public = true,
    published_at = '2026-09-28T08:00:00+08:00'::timestamptz
where id = '10000000-0000-4000-8000-00000000f003';

select pg_temp.capture_state('main-empty', '10000000-0000-4000-8000-00000000f001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_persist(
  'duplicate-number', '10000000-0000-4000-8000-00000000f001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f001'),
  pg_temp.schedule_payload('10000000-0000-4000-8000-00000000f001', '20000000-0000-4000-8000-00000000f001', '50000000-0000-4000-8000-00000000f001', pg_catalog.jsonb_set(pg_temp.main_rows(), '{1,match_no}', '1'::jsonb))
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'duplicate-number'), 'invalid_payload', 'persist rejects duplicate tournament match numbers');
select is(pg_temp.state('10000000-0000-4000-8000-00000000f001'), (select snapshot from pg_temp.state_snapshots where case_name = 'main-empty'), 'duplicate-number rejection writes nothing');

select pg_temp.capture_state('zero-number', '10000000-0000-4000-8000-00000000f001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_persist(
  'zero-number', '10000000-0000-4000-8000-00000000f001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f001'),
  pg_temp.schedule_payload('10000000-0000-4000-8000-00000000f001', '20000000-0000-4000-8000-00000000f001', '50000000-0000-4000-8000-00000000f001', pg_catalog.jsonb_set(pg_temp.main_rows(), '{0,match_no}', '0'::jsonb))
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'zero-number'), 'invalid_payload', 'persist rejects match number zero');
select is(pg_temp.state('10000000-0000-4000-8000-00000000f001'), (select snapshot from pg_temp.state_snapshots where case_name = 'zero-number'), 'zero-number rejection writes nothing');

select pg_temp.capture_state('negative-number', '10000000-0000-4000-8000-00000000f001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_persist(
  'negative-number', '10000000-0000-4000-8000-00000000f001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f001'),
  pg_temp.schedule_payload('10000000-0000-4000-8000-00000000f001', '20000000-0000-4000-8000-00000000f001', '50000000-0000-4000-8000-00000000f001', pg_catalog.jsonb_set(pg_temp.main_rows(), '{0,match_no}', '-1'::jsonb))
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'negative-number'), 'invalid_payload', 'persist rejects negative match numbers');
select is(pg_temp.state('10000000-0000-4000-8000-00000000f001'), (select snapshot from pg_temp.state_snapshots where case_name = 'negative-number'), 'negative-number rejection writes nothing');

select pg_temp.capture_state('fractional-number', '10000000-0000-4000-8000-00000000f001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_persist(
  'fractional-number', '10000000-0000-4000-8000-00000000f001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f001'),
  pg_temp.schedule_payload('10000000-0000-4000-8000-00000000f001', '20000000-0000-4000-8000-00000000f001', '50000000-0000-4000-8000-00000000f001', pg_catalog.jsonb_set(pg_temp.main_rows(), '{0,match_no}', '1.5'::jsonb))
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'fractional-number'), 'invalid_payload', 'persist rejects non-integer match numbers');
select is(pg_temp.state('10000000-0000-4000-8000-00000000f001'), (select snapshot from pg_temp.state_snapshots where case_name = 'fractional-number'), 'fractional-number rejection writes nothing');

select pg_temp.capture_state('missing-number', '10000000-0000-4000-8000-00000000f001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_persist(
  'missing-number', '10000000-0000-4000-8000-00000000f001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f001'),
  pg_temp.schedule_payload('10000000-0000-4000-8000-00000000f001', '20000000-0000-4000-8000-00000000f001', '50000000-0000-4000-8000-00000000f001', pg_catalog.jsonb_set(pg_temp.main_rows(), '{0,match_no}', 'null'::jsonb))
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'missing-number'), 'invalid_payload', 'persist rejects a playable row without a number');
select is(pg_temp.state('10000000-0000-4000-8000-00000000f001'), (select snapshot from pg_temp.state_snapshots where case_name = 'missing-number'), 'missing-number rejection writes nothing');

select pg_temp.capture_state('bye-number', '10000000-0000-4000-8000-00000000f001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_persist(
  'bye-number', '10000000-0000-4000-8000-00000000f001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f001'),
  pg_temp.schedule_payload('10000000-0000-4000-8000-00000000f001', '20000000-0000-4000-8000-00000000f001', '50000000-0000-4000-8000-00000000f001', pg_temp.main_bye_with_number_rows())
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'bye-number'), 'invalid_payload', 'persist rejects a number on an unplaced bye row');
select is(pg_temp.state('10000000-0000-4000-8000-00000000f001'), (select snapshot from pg_temp.state_snapshots where case_name = 'bye-number'), 'bye-number rejection writes nothing');

select pg_temp.capture_state('initial-persist', '10000000-0000-4000-8000-00000000f001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_persist(
  'initial-persist', '10000000-0000-4000-8000-00000000f001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f001'),
  pg_temp.schedule_payload('10000000-0000-4000-8000-00000000f001', '20000000-0000-4000-8000-00000000f001', '50000000-0000-4000-8000-00000000f001', pg_temp.main_rows())
);
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'initial-persist'), 'true', 'persist writes the supplied match numbers');
select is((select pg_catalog.jsonb_agg(match_no order by match_key) from public.matches where tournament_id = '10000000-0000-4000-8000-00000000f001'), '[1,2]'::jsonb, 'persist stores both tournament numbers');
select is((select result ->> 'revision' from pg_temp.rpc_results where case_name = 'initial-persist'), ((select (snapshot ->> 'revision')::bigint + 1 from pg_temp.state_snapshots where case_name = 'initial-persist'))::text, 'persist advances the schedule revision once');

set local role anon;
select throws_ok(
  $$select match_no from public.matches limit 1$$,
  '42501',
  'permission denied for table matches',
  'anon cannot read matches directly (M18c)'
);
select is(
  (select (item ->> 'match_no')::int
   from pg_catalog.jsonb_array_elements(
     public.get_public_board_v1('match-numbers-swiss-reserved') -> 'matches'
   ) as item
   where item ->> 'match_key' = 'swiss:r1:m1'),
  1,
  'anon reads match_no for a public tournament through get_public_board_v1'
);
select is(
  public.get_public_board_v1('match-numbers-main'),
  null::jsonb,
  'anon gets no board (and no match_no rows) for a private tournament'
);
reset role;

insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
values (
  '50000000-0000-4000-8000-00000000f007',
  '10000000-0000-4000-8000-00000000f001',
  '20000000-0000-4000-8000-00000000f001',
  2, 'Outside request stage', 'round_robin', '{"format":"round_robin","groupCount":1}'
);
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, court_no, scheduled_at, exact_time, conditional, match_no
) values (
  '70000000-0000-4000-8000-00000000f008',
  '10000000-0000-4000-8000-00000000f001',
  '20000000-0000-4000-8000-00000000f001',
  '50000000-0000-4000-8000-00000000f007',
  'rr:g1:r1:m1', 1, 1,
  '60000000-0000-4000-8000-00000000f101',
  '60000000-0000-4000-8000-00000000f102',
  1, '2026-09-28T12:00:00+08:00', true, false, 5
);

select pg_temp.capture_state('untouched-stage-number-conflict', '10000000-0000-4000-8000-00000000f001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_persist(
  'untouched-stage-number-conflict', '10000000-0000-4000-8000-00000000f001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f001'),
  pg_temp.complete_main_schedule_payload(
    pg_catalog.jsonb_set(pg_temp.main_renumbered_rows(false), '{2,match_no}', '5'::jsonb)
  )
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'untouched-stage-number-conflict'), 'invalid_payload', 'persist rejects a number duplicated across stages in the complete payload');
select is(pg_temp.state('10000000-0000-4000-8000-00000000f001'), (select snapshot from pg_temp.state_snapshots where case_name = 'untouched-stage-number-conflict'), 'cross-stage number collision leaves the full tournament untouched');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select is(
  public.adjust_match_v1(
    '10000000-0000-4000-8000-00000000f001',
    '20000000-0000-4000-8000-00000000f001',
    (select match.id from public.matches as match
     where match.stage_id = '50000000-0000-4000-8000-00000000f001'
       and match.match_key = 'rr:g1:r1:m1'),
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f001'),
    2, '2026-09-28T10:00:00+08:00', true
  ) ->> 'ok',
  'true', 'adjust_match_v1 moves a numbered match'
);
reset role;
select is((select match_no from public.matches
  where stage_id = '50000000-0000-4000-8000-00000000f001'
    and match_key = 'rr:g1:r1:m1'), 1, 'adjust_match_v1 leaves match_no unchanged');

-- Seed a scored row directly so the unpublished schedule-persist fixture can
-- exercise the immutable-number and re-numbering rules independently of the
-- published-only score-correction RPC.
update public.matches
set score_a = 13, score_b = 7, status = 'done'
where stage_id = '50000000-0000-4000-8000-00000000f001'
  and match_key = 'rr:g1:r1:m1';

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_persist(
  'scored-number-change', '10000000-0000-4000-8000-00000000f001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f001'),
  pg_temp.complete_main_schedule_payload(pg_temp.main_renumbered_rows(true))
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'scored-number-change'), 'invalid_payload', 'persist rejects changing a scored match number');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000f003',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f003'),
    pg_temp.score_payload(
      (select match.id from public.matches as match
       where match.tournament_id = '10000000-0000-4000-8000-00000000f003'
         and match.match_key = 'swiss:r1:m1'),
      13, 7
    )
  ) ->> 'ok',
  'true', 'score correction commits for the numbered match'
);
reset role;
select is((select match_no from public.matches
  where tournament_id = '10000000-0000-4000-8000-00000000f003'
    and match_key = 'swiss:r1:m1'), 1, 'score correction leaves match_no unchanged');

select pg_temp.capture_state('renumber-after-score', '10000000-0000-4000-8000-00000000f001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_persist(
  'renumber-after-score', '10000000-0000-4000-8000-00000000f001',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f001'),
  pg_temp.complete_main_schedule_payload(pg_temp.main_renumbered_rows(false))
);
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'renumber-after-score'), 'true', 'regeneration can assign new numbers to unscored rows');
select is((select match_no from public.matches
  where stage_id = '50000000-0000-4000-8000-00000000f001'
    and match_key = 'rr:g1:r1:m1'), 1, 'regeneration preserves the scored match number');
select is((select match_no from public.matches
  where stage_id = '50000000-0000-4000-8000-00000000f001'
    and match_key = 'rr:g1:r1:m2'), 3, 'regeneration updates the unscored match number');
select is((select match_no from public.matches where tournament_id = '10000000-0000-4000-8000-00000000f001' and match_key = 'rr:g1:r1:m3'), 2, 'regeneration assigns the freed number to a new row');
select is((select match_no from public.matches where id = '70000000-0000-4000-8000-00000000f008'), 5, 'schedule regeneration preserves the number in the second stage');
select is((select pg_catalog.count(distinct match_no) from public.matches where tournament_id = '10000000-0000-4000-8000-00000000f001'), 4::bigint, 'the two-phase renumbering leaves no tournament collision');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_persist(
  'same-number-other-tournament', '10000000-0000-4000-8000-00000000f002',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f002'),
  pg_temp.single_match_payload('10000000-0000-4000-8000-00000000f002', '20000000-0000-4000-8000-00000000f002', '50000000-0000-4000-8000-00000000f002', '60000000-0000-4000-8000-00000000f201', '60000000-0000-4000-8000-00000000f202', 1)
);
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'same-number-other-tournament'), 'true', 'different tournaments may reuse the same match number');
select is((select match_no from public.matches where tournament_id = '10000000-0000-4000-8000-00000000f002'), 1, 'the second tournament stored its independent number');

select pg_temp.capture_state('swiss-wrong-number', '10000000-0000-4000-8000-00000000f003');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_swiss(
  'swiss-wrong-number', '10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', '50000000-0000-4000-8000-00000000f003',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f003'),
  pg_catalog.jsonb_set(pg_temp.swiss_reserved_rows(), '{0,match_no}', '7'::jsonb)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'swiss-wrong-number'), 'invalid_payload', 'Swiss rejects a number not owned by the matching reservation');
select is(pg_temp.state('10000000-0000-4000-8000-00000000f003'), (select snapshot from pg_temp.state_snapshots where case_name = 'swiss-wrong-number'), 'wrong Swiss number writes nothing');

select pg_temp.capture_state('swiss-wrong-round', '10000000-0000-4000-8000-00000000f003');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_swiss(
  'swiss-wrong-round', '10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', '50000000-0000-4000-8000-00000000f003',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f003'),
  pg_catalog.jsonb_set(pg_temp.swiss_reserved_rows(), '{0,round_no}', '3'::jsonb)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'swiss-wrong-round'), 'invalid_payload', 'Swiss rejects a row from a different round');
select is(pg_temp.state('10000000-0000-4000-8000-00000000f003'), (select snapshot from pg_temp.state_snapshots where case_name = 'swiss-wrong-round'), 'wrong Swiss round writes nothing');

select pg_temp.capture_state('swiss-missing-row', '10000000-0000-4000-8000-00000000f003');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_swiss(
  'swiss-missing-row', '10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', '50000000-0000-4000-8000-00000000f003',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f003'),
  pg_catalog.jsonb_build_array(pg_temp.swiss_reserved_rows() -> 0, pg_temp.swiss_reserved_rows() -> 2)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'swiss-missing-row'), 'invalid_payload', 'Swiss rejects a payload that omits a reserved match');
select is(pg_temp.state('10000000-0000-4000-8000-00000000f003'), (select snapshot from pg_temp.state_snapshots where case_name = 'swiss-missing-row'), 'missing Swiss row writes nothing');

select pg_temp.capture_state('swiss-nonreserved', '10000000-0000-4000-8000-00000000f003');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_swiss(
  'swiss-nonreserved', '10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', '50000000-0000-4000-8000-00000000f003',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f003'),
  pg_catalog.jsonb_set(pg_temp.swiss_reserved_rows(), '{0,match_key}', '"swiss:r2:m9"'::jsonb)
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'swiss-nonreserved'), 'invalid_payload', 'Swiss rejects a key with no reserved row');
select is(pg_temp.state('10000000-0000-4000-8000-00000000f003'), (select snapshot from pg_temp.state_snapshots where case_name = 'swiss-nonreserved'), 'non-reserved Swiss row writes nothing');

select pg_temp.capture_state('swiss-fill', '10000000-0000-4000-8000-00000000f003');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_swiss(
  'swiss-fill', '10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', '50000000-0000-4000-8000-00000000f003',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f003'),
  pg_temp.swiss_reserved_rows()
);
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'swiss-fill'), 'true', 'Swiss fills its earliest reserved round');
select is((select (result ->> 'revision')::bigint from pg_temp.rpc_results where case_name = 'swiss-fill'), (select (snapshot ->> 'revision')::bigint + 1 from pg_temp.state_snapshots where case_name = 'swiss-fill'), 'Swiss reservation fill advances revision exactly once');
select is(
  pg_temp.swiss_reservation_state('10000000-0000-4000-8000-00000000f003'),
  (select snapshot from pg_temp.reservation_snapshots where case_name = 'swiss-reservations-before-fill'),
  'filling preserves reservation ids, numbers, times, and courts'
);
select is((select pg_catalog.count(*) from public.matches where tournament_id = '10000000-0000-4000-8000-00000000f003' and match_key = 'swiss:r2:m3' and match_no is null and court_no is null and scheduled_at is null and team_a_id = '60000000-0000-4000-8000-00000000f305'), 1::bigint, 'odd-team Swiss bye is inserted without a number or placement');

-- Finish round 2 so a repeated round-2 payload reaches the target-round check.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
update public.matches
set score_a = 13, score_b = 8, status = 'done'
where tournament_id = '10000000-0000-4000-8000-00000000f003'
  and match_key in ('swiss:r2:m1','swiss:r2:m2');

select pg_temp.capture_state('swiss-duplicate-fill', '10000000-0000-4000-8000-00000000f003');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_swiss(
  'swiss-duplicate-fill', '10000000-0000-4000-8000-00000000f003', '20000000-0000-4000-8000-00000000f003', '50000000-0000-4000-8000-00000000f003',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f003'),
  pg_temp.swiss_reserved_rows()
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'swiss-duplicate-fill'), 'invalid_payload', 'Swiss rejects filling the same round twice');
select is(pg_temp.state('10000000-0000-4000-8000-00000000f003'), (select snapshot from pg_temp.state_snapshots where case_name = 'swiss-duplicate-fill'), 'repeated Swiss fill writes nothing');

-- Pre-S12a Swiss data has no reserved rows and retains its insert path.
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, score_a, score_b, court_no, scheduled_at,
  exact_time, conditional, status, match_no
) values
  ('70000000-0000-4000-8000-00000000f401', '10000000-0000-4000-8000-00000000f004', '20000000-0000-4000-8000-00000000f004', '50000000-0000-4000-8000-00000000f004', 'swiss:r1:m1', 1, '60000000-0000-4000-8000-00000000f401', '60000000-0000-4000-8000-00000000f402', 13, 8, 1, '2026-09-28T09:00:00+08:00', true, false, 'done', 1),
  ('70000000-0000-4000-8000-00000000f402', '10000000-0000-4000-8000-00000000f004', '20000000-0000-4000-8000-00000000f004', '50000000-0000-4000-8000-00000000f004', 'swiss:r1:m2', 1, '60000000-0000-4000-8000-00000000f403', '60000000-0000-4000-8000-00000000f404', 13, 6, 2, '2026-09-28T09:00:00+08:00', true, false, 'done', 2);
update public.tournaments
set published_at = '2026-09-28T08:00:00+08:00'::timestamptz
where id = '10000000-0000-4000-8000-00000000f004';
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
select pg_temp.capture_state('swiss-legacy', '10000000-0000-4000-8000-00000000f004');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f001');
set local role authenticated;
select pg_temp.call_swiss(
  'swiss-legacy', '10000000-0000-4000-8000-00000000f004', '20000000-0000-4000-8000-00000000f004', '50000000-0000-4000-8000-00000000f004',
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000f004'),
  pg_temp.swiss_legacy_rows()
);
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'swiss-legacy'), 'true', 'legacy Swiss rows without reservations still insert');
select is((select pg_catalog.count(*) from public.matches where tournament_id = '10000000-0000-4000-8000-00000000f004' and match_key in ('swiss:r2:m1','swiss:r2:m2')), 2::bigint, 'legacy Swiss round rows were inserted');

select * from finish();
rollback;
