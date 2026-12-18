begin;
select plan(36);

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

create function pg_temp.gde_config(
  p_advance_count integer,
  p_placement_scope integer,
  p_receiving boolean default true
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'format', 'group_double_elim',
    'pointsToWin', 13,
    'time', pg_catalog.jsonb_build_object(
      'mode', 'timed', 'minutes', 30, 'bufferMinutes', 5
    ),
    'advanceCount', p_advance_count,
    'groupCount', 2,
    'groupMethod', 'seed',
    'sameUnit', 'separate',
    'placementScope', p_placement_scope,
    'placementRule', 'band',
    'tieMode', 'playoff'
  ) || case when p_receiving
    then '{"pairingRule":"avoid-v1"}'::jsonb else '{}'::jsonb end;
$$;
grant execute on function pg_temp.gde_config(integer,integer,boolean) to authenticated;

create function pg_temp.round_robin_config()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select '{
    "format":"round_robin",
    "pointsToWin":13,
    "time":{"mode":"timed","minutes":30,"bufferMinutes":5},
    "advanceCount":6,
    "groupCount":2
  }'::jsonb;
$$;
grant execute on function pg_temp.round_robin_config() to authenticated;

create function pg_temp.single_config(
  p_advance_count integer,
  p_placement_scope integer
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'format', 'single_elim',
    'pointsToWin', 13,
    'time', pg_catalog.jsonb_build_object(
      'mode', 'timed', 'minutes', 30, 'bufferMinutes', 5
    ),
    'advanceCount', p_advance_count,
    'placementScope', p_placement_scope
  );
$$;
grant execute on function pg_temp.single_config(integer,integer) to authenticated;

create function pg_temp.stage_item(
  p_name text,
  p_format text,
  p_config jsonb
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'existing_stage_id', null,
    'name', p_name,
    'format', p_format,
    'config', p_config
  );
$$;
grant execute on function pg_temp.stage_item(text,text,jsonb) to authenticated;

create function pg_temp.plan_payload(p_case text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'stages', case p_case
      when 'last_gde' then pg_catalog.jsonb_build_array(
        pg_temp.stage_item(
          '不得作最後階段', 'group_double_elim',
          pg_temp.gde_config(null, 4, false)
        )
      )
      when 'first_gde' then pg_catalog.jsonb_build_array(
        pg_temp.stage_item(
          '第一階段分組雙敗', 'group_double_elim',
          pg_temp.gde_config(2, 2, false)
        ),
        pg_temp.stage_item(
          '後續單敗', 'single_elim', pg_temp.single_config(null, 2)
        )
      )
      else pg_catalog.jsonb_build_array(
        pg_temp.stage_item(
          '第一階段分組循環', 'round_robin', pg_temp.round_robin_config()
        ),
        pg_temp.stage_item(
          '第二階段分組雙敗', 'group_double_elim',
          pg_temp.gde_config(4, 2, true)
        ),
        pg_temp.stage_item(
          '第三階段單敗', 'single_elim', pg_temp.single_config(null, 4)
        )
      )
    end
  );
$$;
grant execute on function pg_temp.plan_payload(text) to authenticated;

create function pg_temp.call_plan(p_division_id uuid, p_case text)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000fa01',
    p_division_id,
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000fa01'),
    pg_temp.plan_payload(p_case)
  );
$$;
grant execute on function pg_temp.call_plan(uuid,text) to authenticated;

create function pg_temp.stage_id(p_division_id uuid, p_stage_order integer)
returns uuid
language sql
stable
set search_path = ''
as $$
  select stage.id
  from public.stages as stage
  where stage.tournament_id = '10000000-0000-4000-8000-00000000fa01'
    and stage.division_id = p_division_id
    and stage.stage_order = p_stage_order;
$$;
grant execute on function pg_temp.stage_id(uuid,integer) to authenticated;

create function pg_temp.plan_state(p_division_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'revision', tournament.schedule_revision,
    'stages', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', stage.id,
        'order', stage.stage_order,
        'name', stage.name,
        'format', stage.format::text,
        'config', stage.config
      ) order by stage.stage_order)
      from public.stages as stage
      where stage.tournament_id = tournament.id
        and stage.division_id = p_division_id
    ), '[]'::jsonb),
    'matches', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', match.id,
        'stage_id', match.stage_id,
        'key', match.match_key,
        'team_a_id', match.team_a_id,
        'team_b_id', match.team_b_id,
        'score_a', match.score_a,
        'score_b', match.score_b,
        'status', match.status::text
      ) order by match.stage_id, match.match_key)
      from public.matches as match
      where match.tournament_id = tournament.id
        and match.division_id = p_division_id
    ), '[]'::jsonb),
    'entries', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'stage_id', entry.stage_id,
        'team_id', entry.team_id,
        'group_no', entry.group_no,
        'seed_in_stage', entry.seed_in_stage
      ) order by entry.stage_id, entry.seed_in_stage, entry.team_id)
      from public.stage_entries as entry
      where entry.tournament_id = tournament.id
        and entry.division_id = p_division_id
    ), '[]'::jsonb),
    'draws', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'stage_id', draw.stage_id,
        'version', draw.version,
        'current', draw.is_current,
        'snapshot', draw.snapshot
      ) order by draw.stage_id, draw.version)
      from public.stage_draws as draw
      where draw.tournament_id = tournament.id
        and draw.division_id = p_division_id
    ), '[]'::jsonb)
  )
  from public.tournaments as tournament
  where tournament.id = '10000000-0000-4000-8000-00000000fa01';
$$;

create function pg_temp.call_change(
  p_division_id uuid,
  p_stage_order integer,
  p_format text,
  p_config jsonb
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select public.change_stage_structure(
    '10000000-0000-4000-8000-00000000fa01',
    p_division_id,
    pg_temp.stage_id(p_division_id, p_stage_order),
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000fa01'),
    pg_catalog.jsonb_build_object('format', p_format, 'config', p_config)
  );
$$;
grant execute on function pg_temp.call_change(uuid,integer,text,jsonb) to authenticated;

grant execute on function pg_temp.plan_state(uuid) to authenticated;

create function pg_temp.gde_placeholders()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'match_key', pg_catalog.format('gde:g%s:%s', group_row.group_no, key_row.core_key),
    'round_no', key_row.round_no,
    'group_no', group_row.group_no,
    'team_a_id', null::uuid,
    'team_b_id', null::uuid,
    'court_no', null::integer,
    'scheduled_at', null::timestamptz,
    'exact_time', true,
    'conditional', false,
    'match_no', null
  ) order by group_row.group_no, key_row.sort_order), '[]'::jsonb)
  from pg_catalog.generate_series(1, 2) as group_row(group_no)
  cross join (values
    (1, 'wb:r1:m1', 1),
    (2, 'wb:r1:m2', 1),
    (3, 'wb:r2:m1', 2),
    (4, 'lb:r1:m1', 2),
    (5, 'lb:r2:m1', 3)
  ) as key_row(sort_order, core_key, round_no);
$$;
grant execute on function pg_temp.gde_placeholders() to authenticated;

create function pg_temp.single_placeholders()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'match_key', key_row.match_key,
    'round_no', key_row.round_no,
    'group_no', null::integer,
    'team_a_id', null::uuid,
    'team_b_id', null::uuid,
    'court_no', null::integer,
    'scheduled_at', null::timestamptz,
    'exact_time', true,
    'conditional', false,
    'match_no', null
  ) order by key_row.sort_order)
  from (values
    (1, 'se:r1:m1', 1),
    (2, 'se:r1:m2', 1),
    (3, 'se:r2:m1', 2)
  ) as key_row(sort_order, match_key, round_no);
$$;
grant execute on function pg_temp.single_placeholders() to authenticated;

create function pg_temp.schedule_payload()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'stages', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'stage_id', pg_temp.stage_id(
          '20000000-0000-4000-8000-00000000fa01', 1
        ),
        'matches', '[]'::jsonb,
        'replace_entries', false,
        'entries', '[]'::jsonb
      ),
      pg_catalog.jsonb_build_object(
        'stage_id', pg_temp.stage_id(
          '20000000-0000-4000-8000-00000000fa01', 2
        ),
        'matches', pg_temp.gde_placeholders(),
        'replace_entries', true,
        'entries', '[]'::jsonb
      ),
      pg_catalog.jsonb_build_object(
        'stage_id', pg_temp.stage_id(
          '20000000-0000-4000-8000-00000000fa01', 3
        ),
        'matches', pg_temp.single_placeholders(),
        'replace_entries', false,
        'entries', '[]'::jsonb
      )
    )
  );
$$;
grant execute on function pg_temp.schedule_payload() to authenticated;

create function pg_temp.gde_entries()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', entry.team_id,
    'group_no', entry.group_no,
    'seed_in_stage', entry.seed_in_stage
  ) order by entry.seed_in_stage)
  from (values
    (1, '60000000-0000-4000-8000-00000000f101'::uuid, 1),
    (2, '60000000-0000-4000-8000-00000000f102'::uuid, 1),
    (3, '60000000-0000-4000-8000-00000000f103'::uuid, 1),
    (4, '60000000-0000-4000-8000-00000000f104'::uuid, 2),
    (5, '60000000-0000-4000-8000-00000000f105'::uuid, 2),
    (6, '60000000-0000-4000-8000-00000000f106'::uuid, 2)
  ) as entry(seed_in_stage, team_id, group_no);
$$;
grant execute on function pg_temp.gde_entries() to authenticated;

create function pg_temp.gde_fills(p_stage_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'match_id', match.id,
    'team_a_id', case match.match_key
      when 'gde:g1:wb:r1:m1' then '60000000-0000-4000-8000-00000000f101'::uuid
      when 'gde:g1:wb:r1:m2' then '60000000-0000-4000-8000-00000000f102'::uuid
      when 'gde:g2:wb:r1:m1' then '60000000-0000-4000-8000-00000000f104'::uuid
      when 'gde:g2:wb:r1:m2' then '60000000-0000-4000-8000-00000000f105'::uuid
    end,
    'team_b_id', case match.match_key
      when 'gde:g1:wb:r1:m1' then null::uuid
      when 'gde:g1:wb:r1:m2' then '60000000-0000-4000-8000-00000000f103'::uuid
      when 'gde:g2:wb:r1:m1' then null::uuid
      when 'gde:g2:wb:r1:m2' then '60000000-0000-4000-8000-00000000f106'::uuid
    end
  ) order by match.match_key), '[]'::jsonb)
  from public.matches as match
  where match.stage_id = p_stage_id
    and match.match_key in (
      'gde:g1:wb:r1:m1', 'gde:g1:wb:r1:m2',
      'gde:g2:wb:r1:m1', 'gde:g2:wb:r1:m2'
    );
$$;
grant execute on function pg_temp.gde_fills(uuid) to authenticated;

create function pg_temp.score_payload(
  p_match_id uuid,
  p_score_a integer,
  p_score_b integer,
  p_status text
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'target', pg_catalog.jsonb_build_object(
      'expected', pg_catalog.jsonb_build_object(
        'id', match.id,
        'tournament_id', match.tournament_id,
        'division_id', match.division_id,
        'stage_id', match.stage_id,
        'match_key', match.match_key,
        'team_a_id', match.team_a_id,
        'team_b_id', match.team_b_id,
        'score_a', match.score_a,
        'score_b', match.score_b,
        'end_scores', match.end_scores,
        'status', match.status
      ),
      'next', pg_catalog.jsonb_build_object(
        'score_a', p_score_a,
        'score_b', p_score_b,
        'end_scores', null,
        'status', p_status
      )
    )
  )
  from public.matches as match
  where match.id = p_match_id;
$$;
revoke all on function pg_temp.score_payload(uuid,integer,integer,text) from public;
grant execute on function pg_temp.score_payload(uuid,integer,integer,text) to authenticated;

create function pg_temp.safe_function_shape(
  p_signature text,
  p_volatility "char",
  p_security_definer boolean,
  p_authenticated_execute boolean
)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from pg_catalog.pg_proc as procedure
    where procedure.oid = p_signature::pg_catalog.regprocedure
      and procedure.provolatile = p_volatility
      and procedure.prosecdef = p_security_definer
      and procedure.proowner = (
        select role.oid from pg_catalog.pg_roles as role
        where role.rolname = current_user
      )
      and pg_catalog.array_length(procedure.proconfig, 1) = 1
      and (
        select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
        from pg_catalog.pg_options_to_table(
          coalesce(procedure.proconfig, array[]::text[]))
        where option_name = 'search_path'
      )
      and (
        select pg_catalog.count(*) = case when p_authenticated_execute then 2 else 1 end
          and pg_catalog.bool_and(
            privilege.grantee in (
              procedure.proowner,
              case when p_authenticated_execute then (
                select role.oid from pg_catalog.pg_roles as role
                where role.rolname = 'authenticated'
              ) else procedure.proowner end
            )
            and privilege.privilege_type = 'EXECUTE'
            and privilege.grantor = procedure.proowner
            and not privilege.is_grantable
          )
        from pg_catalog.aclexplode(
          coalesce(procedure.proacl,
            pg_catalog.acldefault('f', procedure.proowner))) as privilege
      )
  );
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000fa01', 'later-gde-owner@example.test');

insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-00000000fa01',
   '00000000-0000-4000-8000-00000000fa01', 'Later GDE', 'later-gde-contract');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('20000000-0000-4000-8000-00000000fa01',
   '10000000-0000-4000-8000-00000000fa01', 'RR to GDE to SE', 1),
  ('20000000-0000-4000-8000-00000000fa02',
   '10000000-0000-4000-8000-00000000fa01', 'First-stage GDE guard', 2);

insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('60000000-0000-4000-8000-00000000f101', '10000000-0000-4000-8000-00000000fa01', '20000000-0000-4000-8000-00000000fa01', 'Main 1', 1),
  ('60000000-0000-4000-8000-00000000f102', '10000000-0000-4000-8000-00000000fa01', '20000000-0000-4000-8000-00000000fa01', 'Main 2', 2),
  ('60000000-0000-4000-8000-00000000f103', '10000000-0000-4000-8000-00000000fa01', '20000000-0000-4000-8000-00000000fa01', 'Main 3', 3),
  ('60000000-0000-4000-8000-00000000f104', '10000000-0000-4000-8000-00000000fa01', '20000000-0000-4000-8000-00000000fa01', 'Main 4', 4),
  ('60000000-0000-4000-8000-00000000f105', '10000000-0000-4000-8000-00000000fa01', '20000000-0000-4000-8000-00000000fa01', 'Main 5', 5),
  ('60000000-0000-4000-8000-00000000f106', '10000000-0000-4000-8000-00000000fa01', '20000000-0000-4000-8000-00000000fa01', 'Main 6', 6),
  ('60000000-0000-4000-8000-00000000f107', '10000000-0000-4000-8000-00000000fa01', '20000000-0000-4000-8000-00000000fa01', 'Main 7', 7),
  ('60000000-0000-4000-8000-00000000f108', '10000000-0000-4000-8000-00000000fa01', '20000000-0000-4000-8000-00000000fa01', 'Main 8', 8),
  ('60000000-0000-4000-8000-00000000f201', '10000000-0000-4000-8000-00000000fa01', '20000000-0000-4000-8000-00000000fa02', 'First GDE 1', 1),
  ('60000000-0000-4000-8000-00000000f202', '10000000-0000-4000-8000-00000000fa01', '20000000-0000-4000-8000-00000000fa02', 'First GDE 2', 2),
  ('60000000-0000-4000-8000-00000000f203', '10000000-0000-4000-8000-00000000fa01', '20000000-0000-4000-8000-00000000fa02', 'First GDE 3', 3),
  ('60000000-0000-4000-8000-00000000f204', '10000000-0000-4000-8000-00000000fa01', '20000000-0000-4000-8000-00000000fa02', 'First GDE 4', 4);

select ok(
  pg_temp.safe_function_shape(
    'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', 'v', true, true
  ),
  'stage-plan replacement retains VOLATILE SECURITY DEFINER, empty search_path, and authenticated-only RPC ACL'
);
select ok(
  pg_temp.safe_function_shape(
    'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'v', true, true
  ),
  'structure change retains VOLATILE SECURITY DEFINER, empty search_path, and authenticated-only RPC ACL'
);
select ok(
  pg_temp.safe_function_shape(
    'private.atomic_score_graph_v1(uuid)', 's', true, false
  ),
  'score graph retains STABLE SECURITY DEFINER, empty search_path, and owner-only ACL'
);
select ok(
  pg_temp.safe_function_shape(
    'private.group_double_elim_entries_snapshot_v1(jsonb,jsonb,bigint)', 'i', false, false
  ),
  'the new entries snapshot helper is IMMUTABLE INVOKER with empty search_path and owner-only ACL'
);
select ok(
  not pg_catalog.has_function_privilege(
    'authenticated', 'private.group_double_elim_entries_snapshot_v1(jsonb,jsonb,bigint)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon', 'private.group_double_elim_entries_snapshot_v1(jsonb,jsonb,bigint)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role', 'private.group_double_elim_entries_snapshot_v1(jsonb,jsonb,bigint)', 'EXECUTE'
  )
  and not exists (
    select 1
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where procedure.oid =
      'private.group_double_elim_entries_snapshot_v1(jsonb,jsonb,bigint)'::pg_catalog.regprocedure
      and privilege.grantee = 0
      and privilege.privilege_type = 'EXECUTE'
  ),
  'the new helper has no PUBLIC, anon, authenticated, or service_role EXECUTE grant'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
create temporary table plan_state_before_reject as
select pg_temp.plan_state('20000000-0000-4000-8000-00000000fa01') as state;
set local role authenticated;
select is(
  pg_temp.call_plan('20000000-0000-4000-8000-00000000fa01', 'last_gde') ->> 'code',
  'invalid_payload',
  'a plan with group double-elimination as its last stage is rejected'
);
reset role;
select is(
  pg_temp.plan_state('20000000-0000-4000-8000-00000000fa01'),
  (select state from plan_state_before_reject),
  'rejected last-stage GDE plan leaves stages and schedule revision unchanged'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(
  pg_temp.call_plan('20000000-0000-4000-8000-00000000fa01', 'main') ->> 'ok',
  'true',
  'a nonterminal GDE stage is accepted in the three-stage plan'
);
reset role;
select is(
  (select pg_catalog.jsonb_agg(stage.format::text order by stage.stage_order)
   from public.stages as stage
   where stage.division_id = '20000000-0000-4000-8000-00000000fa01'),
  '["round_robin","group_double_elim","single_elim"]'::jsonb,
  'the accepted plan stores round-robin, GDE, and single-elimination in order'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
create temporary table structure_state_before_reject as
select pg_temp.plan_state('20000000-0000-4000-8000-00000000fa01') as state;
set local role authenticated;
select is(
  pg_temp.call_change(
    '20000000-0000-4000-8000-00000000fa01', 3,
    'group_double_elim', pg_temp.gde_config(null, 2, false)
  ) ->> 'code',
  'invalid_payload',
  'changing the last stage to GDE is rejected'
);
reset role;
select is(
  pg_temp.plan_state('20000000-0000-4000-8000-00000000fa01'),
  (select state from structure_state_before_reject),
  'rejected structure change leaves stages and schedule revision unchanged'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(
  pg_temp.call_change(
    '20000000-0000-4000-8000-00000000fa01', 2,
    'group_double_elim', pg_temp.gde_config(4, 2, true)
  ) -> 'ok',
  'true'::jsonb,
  'a nonterminal GDE structure remains writable'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(
  public.persist_tournament_schedule(
    '10000000-0000-4000-8000-00000000fa01',
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000fa01'),
    pg_temp.schedule_payload()
  ) -> 'ok',
  'true'::jsonb,
  'schedule persistence accepts later GDE placeholders without a draw snapshot'
);
reset role;
select ok(
  not exists (
    select 1 from public.stage_draws as draw
    where draw.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
      and draw.is_current
  )
  and not exists (
    select 1 from public.stage_entries as entry
    where entry.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  )
  and (select pg_catalog.count(*) = 4
       from public.matches as match
       where match.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
         and match.match_key ~ '^gde:g[12]:wb:r1:m[12]$'
         and match.team_a_id is null and match.team_b_id is null),
  'persist stores an empty later-stage roster, no snapshot, and null first-round slots'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(
  public.apply_advancement_v1(
    '10000000-0000-4000-8000-00000000fa01',
    pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2),
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000fa01'),
    pg_temp.gde_entries(),
    pg_temp.gde_fills(pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2))
  ) -> 'ok',
  'true'::jsonb,
  'advancement writes later GDE entries and its first-round fills'
);
reset role;
select ok(
  (select pg_catalog.count(*) = 6
      and pg_catalog.count(distinct entry.seed_in_stage) = 6
      and pg_catalog.count(distinct entry.group_no) = 2
   from public.stage_entries as entry
   where entry.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2))
  and (select pg_catalog.count(*) = 4
        and pg_catalog.bool_and(match.team_a_id is not null)
        and pg_catalog.count(*) filter (where match.team_b_id is null) = 2
       from public.matches as match
       where match.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
         and match.match_key ~ '^gde:g[12]:wb:r1:m[12]$')
  and not exists (
    select 1 from public.stage_draws as draw
    where draw.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
      and draw.is_current
  ),
  'advancement stores six unique seeds across both groups and no draw snapshot'
);

select is(
  private.atomic_score_graph_v1(
    pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  ) -> 'ok',
  'true'::jsonb,
  'the later-stage score graph derives groups and bracket orders from entries'
);
select ok(
  (private.group_double_elim_entries_snapshot_v1(
    pg_temp.gde_config(4, 2, true), pg_temp.gde_entries(), 6
  ) -> 'groups') =
  (private.group_double_elim_entries_snapshot_v1(
    pg_temp.gde_config(4, 2, true), pg_temp.gde_entries(), 6
  ) -> 'bracketOrders')
  and private.group_double_elim_entries_snapshot_v1(
    pg_temp.gde_config(4, 2, true), pg_temp.gde_entries(), 6
  ) #>> '{groups,0,0}' = '60000000-0000-4000-8000-00000000f101',
  'the derived snapshot orders each group by its globally unique stage seed'
);
select ok(
  private.group_double_elim_entries_snapshot_v1(
    pg_temp.gde_config(4, 2, true),
    pg_catalog.jsonb_set(pg_temp.gde_entries(), '{3,group_no}', '1'::jsonb), 6
  ) is null,
  'entries with unequal per-group sizes are rejected'
);
select ok(
  private.group_double_elim_entries_snapshot_v1(
    pg_temp.gde_config(4, 2, true),
    pg_catalog.jsonb_set(pg_temp.gde_entries(), '{3,group_no}', '3'::jsonb), 6
  ) is null,
  'entries with a missing configured group number are rejected'
);
select ok(
  private.group_double_elim_entries_snapshot_v1(
    pg_temp.gde_config(4, 2, true),
    pg_catalog.jsonb_set(pg_temp.gde_entries(), '{5,seed_in_stage}', '5'::jsonb), 6
  ) is null,
  'entries with duplicate stage seeds are rejected'
);

set local session_replication_role = replica;
update public.matches as match
set team_a_id = '60000000-0000-4000-8000-00000000f104'
where match.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  and match.match_key = 'gde:g1:wb:r1:m2';
set local session_replication_role = origin;
select is(
  private.atomic_score_graph_v1(
    pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  ) -> 'ok',
  'false'::jsonb,
  'a first-round slot replaced with a team from another group is rejected'
);
set local session_replication_role = replica;
update public.matches as match
set team_a_id = '60000000-0000-4000-8000-00000000f102'
where match.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  and match.match_key = 'gde:g1:wb:r1:m2';
update public.stage_entries as entry
set group_no = 1
where entry.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  and entry.team_id = '60000000-0000-4000-8000-00000000f104';
set local session_replication_role = origin;
select is(
  private.atomic_score_graph_v1(
    pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  ) -> 'ok',
  'false'::jsonb,
  'entries whose group assignment no longer fits the saved first-round slots are rejected'
);
set local session_replication_role = replica;
update public.stage_entries as entry
set group_no = 2
where entry.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  and entry.team_id = '60000000-0000-4000-8000-00000000f104';
set local session_replication_role = origin;
select is(
  private.atomic_score_graph_v1(
    pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  ) -> 'ok',
  'true'::jsonb,
  'the restored entries and original first-round slots satisfy the graph'
);

set local session_replication_role = replica;
delete from public.stage_entries as entry
where entry.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  and entry.group_no = 2;
set local session_replication_role = origin;
select is(
  private.atomic_score_graph_v1(
    pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  ) -> 'ok',
  'false'::jsonb,
  'entries missing a configured group are rejected by the score graph'
);
set local session_replication_role = replica;
insert into public.stage_entries (
  tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
)
select
  '10000000-0000-4000-8000-00000000fa01',
  '20000000-0000-4000-8000-00000000fa01',
  pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2),
  (entry.value ->> 'team_id')::uuid,
  (entry.value ->> 'group_no')::integer,
  (entry.value ->> 'seed_in_stage')::integer
from pg_catalog.jsonb_array_elements(pg_temp.gde_entries()) as entry(value)
where (entry.value ->> 'group_no')::integer = 2;
delete from public.stage_entries as entry
where entry.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  and entry.team_id = '60000000-0000-4000-8000-00000000f103';
set local session_replication_role = origin;
select is(
  private.atomic_score_graph_v1(
    pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  ) -> 'ok',
  'false'::jsonb,
  'a configured group with too few entries is rejected by the score graph'
);
set local session_replication_role = replica;
insert into public.stage_entries (
  tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
)
select
  '10000000-0000-4000-8000-00000000fa01',
  '20000000-0000-4000-8000-00000000fa01',
  pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2),
  '60000000-0000-4000-8000-00000000f103', 1, 3;
update public.stage_entries as entry
set seed_in_stage = 5
where entry.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  and entry.team_id = '60000000-0000-4000-8000-00000000f106';
set local session_replication_role = origin;
select is(
  private.atomic_score_graph_v1(
    pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  ) -> 'ok',
  'false'::jsonb,
  'duplicate stage-entry seeds are rejected by the score graph'
);
set local session_replication_role = replica;
update public.stage_entries as entry
set seed_in_stage = 6
where entry.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  and entry.team_id = '60000000-0000-4000-8000-00000000f106';
set local session_replication_role = origin;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(
  pg_temp.call_plan('20000000-0000-4000-8000-00000000fa02', 'first_gde') ->> 'ok',
  'true',
  'a first-stage GDE remains valid when followed by another stage'
);
reset role;
select is(
  private.atomic_score_graph_v1(
    pg_temp.stage_id('20000000-0000-4000-8000-00000000fa02', 1)
  ) -> 'ok',
  'false'::jsonb,
  'a first-stage GDE without a current draw snapshot is rejected'
);

set local session_replication_role = replica;
update public.tournaments
set published_at = pg_catalog.now(), is_public = true
where id = '10000000-0000-4000-8000-00000000fa01';
set local session_replication_role = origin;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000fa01',
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000fa01'),
    pg_temp.score_payload(
      (select match.id from public.matches as match
       where match.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
         and match.match_key = 'gde:g1:wb:r1:m2'),
      13, 7, 'done'
    )
  ) ->> 'code',
  'applied',
  'a later-stage GDE match accepts its first score without a draw snapshot'
);
select pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000fa01',
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000fa01'),
    pg_temp.score_payload(
      (select match.id from public.matches as match
       where match.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
         and match.match_key = 'gde:g1:wb:r1:m2'),
      13, 6, 'done'
    )
  ) ->> 'code',
  'applied',
  'a later-stage GDE match accepts a same-winner score correction'
);
select is(
  (select pg_catalog.jsonb_build_array(match.team_a_id, match.team_b_id)
   from public.matches as match
   where match.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
     and match.match_key = 'gde:g1:wb:r2:m1'),
  '["60000000-0000-4000-8000-00000000f101","60000000-0000-4000-8000-00000000f102"]'::jsonb,
  'same-winner correction preserves the recomputed downstream first-round feed'
);
select pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000fa01',
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000fa01'),
    pg_temp.score_payload(
      (select match.id from public.matches as match
       where match.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
         and match.match_key = 'gde:g1:wb:r1:m2'),
      6, 13, 'done'
    )
  ) ->> 'code',
  'applied',
  'a changed GDE winner is applied while its downstream match is unstarted'
);
select is(
  (select match.team_b_id
   from public.matches as match
   where match.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
     and match.match_key = 'gde:g1:wb:r2:m1'),
  '60000000-0000-4000-8000-00000000f103'::uuid,
  'changing the winner recomputes the downstream GDE slot from the graph feed'
);
reset role;

set local session_replication_role = replica;
update public.matches as match
set status = 'playing'
where match.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
  and match.match_key = 'gde:g1:wb:r2:m1';
set local session_replication_role = origin;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000fa01',
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000fa01'),
    pg_temp.score_payload(
      (select match.id from public.matches as match
       where match.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
         and match.match_key = 'gde:g1:wb:r1:m2'),
      13, 7, 'done'
    )
  ) ->> 'code',
  'blocked_dependency',
  'a changed GDE winner is blocked after its downstream match has started'
);
reset role;
select ok(
  (select match.score_a = 6 and match.score_b = 13 and match.status = 'done'
   from public.matches as match
   where match.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
     and match.match_key = 'gde:g1:wb:r1:m2')
  and (select match.status = 'playing'
       from public.matches as match
       where match.stage_id = pg_temp.stage_id('20000000-0000-4000-8000-00000000fa01', 2)
         and match.match_key = 'gde:g1:wb:r2:m1'
         and match.team_b_id = '60000000-0000-4000-8000-00000000f103'),
  'blocked correction leaves the upstream result and started downstream slot unchanged'
);

select * from finish();
rollback;
