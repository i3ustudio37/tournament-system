begin;
select plan(25);

-- C-11: replacing these existing definitions must retain owner, execution mode,
-- volatility, empty search_path, and the established EXECUTE ACL.
select ok(
  procedure.provolatile = 'i'
  and not procedure.prosecdef
  and procedure.proowner = (
    select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user
  )
  and pg_catalog.array_length(procedure.proconfig, 1) = 1
  and (
    select pg_catalog.count(*) = 1
      and pg_catalog.min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(
      coalesce(procedure.proconfig, array[]::text[])
    )
    where option_name = 'search_path'
  )
  and not pg_catalog.has_function_privilege(
    'authenticated',
    'private.stage_structure_change_config_valid_v1(text,jsonb,boolean)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon',
    'private.stage_structure_change_config_valid_v1(text,jsonb,boolean)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role',
    'private.stage_structure_change_config_valid_v1(text,jsonb,boolean)', 'EXECUTE'
  )
  and (
    select pg_catalog.count(*) = 1
      and pg_catalog.bool_and(
        privilege.grantee = procedure.proowner
        and privilege.privilege_type = 'EXECUTE'
        and privilege.grantor = procedure.proowner
        and not privilege.is_grantable
      )
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where procedure.oid =
      'private.stage_structure_change_config_valid_v1(text,jsonb,boolean)'::pg_catalog.regprocedure
  ),
  'private config validator retains its invoker, immutable, owner-only ACL and empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'private.stage_structure_change_config_valid_v1(text,jsonb,boolean)'::pg_catalog.regprocedure;

select ok(
  procedure.provolatile = 'v'
  and procedure.prosecdef
  and procedure.proowner = (
    select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user
  )
  and pg_catalog.array_length(procedure.proconfig, 1) = 1
  and (
    select pg_catalog.count(*) = 1
      and pg_catalog.min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(
      coalesce(procedure.proconfig, array[]::text[])
    )
    where option_name = 'search_path'
  )
  and not pg_catalog.has_function_privilege(
    'authenticated', 'private.guard_stage_graph_config_v1()', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon', 'private.guard_stage_graph_config_v1()', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role', 'private.guard_stage_graph_config_v1()', 'EXECUTE'
  )
  and (
    select pg_catalog.count(*) = 1
      and pg_catalog.bool_and(
        privilege.grantee = procedure.proowner
        and privilege.privilege_type = 'EXECUTE'
        and privilege.grantor = procedure.proowner
        and not privilege.is_grantable
      )
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where procedure.oid =
      'private.guard_stage_graph_config_v1()'::pg_catalog.regprocedure
  ),
  'stage graph guard retains its definer, volatile, owner-only ACL and empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'private.guard_stage_graph_config_v1()'::pg_catalog.regprocedure;

select ok(
  procedure.provolatile = 'v'
  and procedure.prosecdef
  and procedure.proowner = (
    select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user
  )
  and pg_catalog.array_length(procedure.proconfig, 1) = 1
  and (
    select pg_catalog.count(*) = 1
      and pg_catalog.min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(
      coalesce(procedure.proconfig, array[]::text[])
    )
    where option_name = 'search_path'
  )
  and pg_catalog.has_function_privilege(
    'authenticated',
    'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon',
    'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role',
    'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', 'EXECUTE'
  )
  and (
    select pg_catalog.count(*) = 2
      and pg_catalog.bool_and(
        privilege.grantee in (
          procedure.proowner,
          (select role.oid from pg_catalog.pg_roles as role where role.rolname = 'authenticated')
        )
        and privilege.privilege_type = 'EXECUTE'
        and privilege.grantor = procedure.proowner
        and not privilege.is_grantable
      )
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where procedure.oid =
      'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure
  ),
  'stage plan RPC retains its definer, volatile, owner/authenticated ACL and empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure;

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

create function pg_temp.pairing_config(
  p_format text,
  p_advance_count jsonb,
  p_pairing_rule jsonb default null
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'format', p_format,
    'pointsToWin', 13,
    'time', pg_catalog.jsonb_build_object(
      'mode', 'open', 'minutes', 45, 'bufferMinutes', 5
    ),
    'advanceCount', p_advance_count
  ) || case p_format
    when 'round_robin' then pg_catalog.jsonb_build_object('groupCount', 4)
    when 'swiss' then pg_catalog.jsonb_build_object('roundCount', 3)
    when 'single_elim' then pg_catalog.jsonb_build_object('placementScope', 4)
    when 'double_elim' then pg_catalog.jsonb_build_object(
      'grandFinal', 'none', 'placementScope', 2
    )
    else '{}'::jsonb
  end || case
    when p_pairing_rule is null then '{}'::jsonb
    else pg_catalog.jsonb_build_object('pairingRule', p_pairing_rule)
  end;
$$;

create function pg_temp.pairing_plan_payload(
  p_pairing_rule jsonb,
  p_existing boolean
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'stages', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'existing_stage_id', case when p_existing then (
          select stage.id from public.stages as stage
          where stage.division_id = '20000000-0000-4000-8000-00000000e901'
            and stage.stage_order = 1
        ) else null::uuid end,
        'name', 'Groups',
        'format', 'round_robin',
        'config', pg_temp.pairing_config('round_robin', '8'::jsonb, p_pairing_rule)
      ),
      pg_catalog.jsonb_build_object(
        'existing_stage_id', case when p_existing then (
          select stage.id from public.stages as stage
          where stage.division_id = '20000000-0000-4000-8000-00000000e901'
            and stage.stage_order = 2
        ) else null::uuid end,
        'name', 'Swiss',
        'format', 'swiss',
        'config', pg_temp.pairing_config('swiss', '4'::jsonb, p_pairing_rule)
      ),
      pg_catalog.jsonb_build_object(
        'existing_stage_id', case when p_existing then (
          select stage.id from public.stages as stage
          where stage.division_id = '20000000-0000-4000-8000-00000000e901'
            and stage.stage_order = 3
        ) else null::uuid end,
        'name', 'Elimination',
        'format', 'single_elim',
        'config', pg_temp.pairing_config('single_elim', '2'::jsonb, p_pairing_rule)
      ),
      pg_catalog.jsonb_build_object(
        'existing_stage_id', case when p_existing then (
          select stage.id from public.stages as stage
          where stage.division_id = '20000000-0000-4000-8000-00000000e901'
            and stage.stage_order = 4
        ) else null::uuid end,
        'name', 'Final',
        'format', 'double_elim',
        'config', pg_temp.pairing_config('double_elim', 'null'::jsonb, p_pairing_rule)
      )
    )
  );
$$;

create function pg_temp.call_pairing_plan(
  p_pairing_rule jsonb,
  p_existing boolean
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000e901',
    '20000000-0000-4000-8000-00000000e901',
    (
      select tournament.schedule_revision
      from public.tournaments as tournament
      where tournament.id = '10000000-0000-4000-8000-00000000e901'
    ),
    pg_temp.pairing_plan_payload(p_pairing_rule, p_existing)
  );
$$;

grant execute on function pg_temp.pairing_config(text,jsonb,jsonb) to authenticated;
grant execute on function pg_temp.pairing_plan_payload(jsonb,boolean) to authenticated;
grant execute on function pg_temp.call_pairing_plan(jsonb,boolean) to authenticated;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000e901', 'pairing-owner@example.test'),
  ('00000000-0000-4000-8000-00000000e902', 'pairing-lock-owner@example.test');

insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000e901',
    '00000000-0000-4000-8000-00000000e901',
    'Pairing rule acceptance',
    'pairing-rule-acceptance'
  );

insert into public.divisions (id, tournament_id, name, division_order) values
  (
    '20000000-0000-4000-8000-00000000e901',
    '10000000-0000-4000-8000-00000000e901',
    'Open',
    1
  );

insert into public.teams (id, tournament_id, division_id, name, team_no)
select
  pg_catalog.md5('pairing-rule:team:' || team.team_no::text)::uuid,
  '10000000-0000-4000-8000-00000000e901',
  '20000000-0000-4000-8000-00000000e901',
  'Team ' || team.team_no::text,
  team.team_no
from pg_catalog.generate_series(1, 16) as team(team_no);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000e901');
set local role authenticated;

select is(
  pg_temp.call_pairing_plan(null::jsonb, false) ->> 'code',
  'applied',
  'new and legacy stages without pairingRule can be stored'
);
select is(
  (select pg_catalog.count(*)::integer
   from public.stages as stage
   where stage.division_id = '20000000-0000-4000-8000-00000000e901'),
  4,
  'the legacy plan stored all four supported formats without the optional key'
);
select is(
  (select pg_catalog.count(*)::integer
   from public.stages as stage
   where stage.division_id = '20000000-0000-4000-8000-00000000e901'
     and not (stage.config ? 'pairingRule')),
  4,
  'legacy configs retain the absent key'
);

select is(
  pg_temp.call_pairing_plan('"avoid-v1"'::jsonb, true) ->> 'code',
  'applied',
  'all four supported formats accept pairingRule avoid-v1'
);
select is(
  (select pg_catalog.count(*)::integer
   from public.stages as stage
   where stage.division_id = '20000000-0000-4000-8000-00000000e901'
     and stage.config ->> 'pairingRule' = 'avoid-v1'),
  4,
  'pairingRule avoid-v1 is persisted on all four formats'
);
select is(
  (select pg_catalog.count(distinct stage.format::text)::integer
   from public.stages as stage
   where stage.division_id = '20000000-0000-4000-8000-00000000e901'
     and stage.config ? 'pairingRule'),
  4,
  'persisted pairingRule appears only across the four supported formats'
);

select is(
  pg_temp.call_pairing_plan('"avoid-v2"'::jsonb, true) ->> 'code',
  'invalid_payload',
  'replace RPC rejects pairingRule avoid-v2'
);
select is(
  pg_temp.call_pairing_plan('7'::jsonb, true) ->> 'code',
  'invalid_payload',
  'replace RPC rejects numeric pairingRule'
);
select is(
  pg_temp.call_pairing_plan('null'::jsonb, true) ->> 'code',
  'invalid_payload',
  'replace RPC rejects explicit null pairingRule'
);
select is(
  (select pg_catalog.count(*)::integer
   from public.stages as stage
   where stage.division_id = '20000000-0000-4000-8000-00000000e901'
     and stage.config ->> 'pairingRule' = 'avoid-v1'),
  4,
  'rejected values leave every stored pairing rule unchanged'
);

reset role;

select ok(
  private.stage_structure_change_config_valid_v1(
    'round_robin',
    pg_temp.pairing_config('round_robin', 'null'::jsonb, '"avoid-v1"'::jsonb),
    true
  ),
  'structure-change validator accepts avoid-v1 on round_robin'
);
select ok(
  private.stage_structure_change_config_valid_v1(
    'swiss',
    pg_temp.pairing_config('swiss', 'null'::jsonb, '"avoid-v1"'::jsonb),
    true
  ),
  'structure-change validator accepts avoid-v1 on swiss'
);
select ok(
  private.stage_structure_change_config_valid_v1(
    'single_elim',
    pg_temp.pairing_config('single_elim', 'null'::jsonb, '"avoid-v1"'::jsonb),
    true
  ),
  'structure-change validator accepts avoid-v1 on single_elim'
);
select ok(
  private.stage_structure_change_config_valid_v1(
    'double_elim',
    pg_temp.pairing_config('double_elim', 'null'::jsonb, '"avoid-v1"'::jsonb),
    true
  ),
  'structure-change validator accepts avoid-v1 on double_elim'
);
select ok(
  private.stage_structure_change_config_valid_v1(
    'single_elim',
    pg_temp.pairing_config('single_elim', 'null'::jsonb, null::jsonb),
    true
  ),
  'structure-change validator accepts a legacy config with pairingRule absent'
);
select ok(
  not private.stage_structure_change_config_valid_v1(
    'single_elim',
    pg_temp.pairing_config('single_elim', 'null'::jsonb, '"avoid-v2"'::jsonb),
    true
  ),
  'structure-change validator rejects avoid-v2'
);
select ok(
  not private.stage_structure_change_config_valid_v1(
    'single_elim',
    pg_temp.pairing_config('single_elim', 'null'::jsonb, '7'::jsonb),
    true
  ),
  'structure-change validator rejects numeric pairingRule'
);
select ok(
  not private.stage_structure_change_config_valid_v1(
    'single_elim',
    pg_temp.pairing_config('single_elim', 'null'::jsonb, 'null'::jsonb),
    true
  ),
  'structure-change validator rejects explicit null pairingRule'
);
select ok(
  not private.stage_structure_change_config_valid_v1(
    'group_double_elim',
    pg_temp.pairing_config('group_double_elim', 'null'::jsonb, '"avoid-v1"'::jsonb),
    true
  ),
  'structure-change validator rejects pairingRule on unsupported formats'
);

set local session_replication_role = replica;
insert into public.tournaments (
  id, owner_id, name, public_slug, published_at
) values (
  '10000000-0000-4000-8000-00000000e902',
  '00000000-0000-4000-8000-00000000e902',
  'Pairing rule graph lock',
  'pairing-rule-graph-lock',
  null
);
insert into public.divisions (id, tournament_id, name, division_order) values (
  '20000000-0000-4000-8000-00000000e902',
  '10000000-0000-4000-8000-00000000e902',
  'Open',
  1
);
insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
) values
  (
    '50000000-0000-4000-8000-00000000e901',
    '10000000-0000-4000-8000-00000000e902',
    '20000000-0000-4000-8000-00000000e902',
    1, 'Legacy receiver', 'single_elim',
    pg_temp.pairing_config('single_elim', 'null'::jsonb, null::jsonb)
  ),
  (
    '50000000-0000-4000-8000-00000000e902',
    '10000000-0000-4000-8000-00000000e902',
    '20000000-0000-4000-8000-00000000e902',
    2, 'Versioned receiver', 'single_elim',
    pg_temp.pairing_config('single_elim', 'null'::jsonb, '"avoid-v1"'::jsonb)
  );
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  status, score_a, score_b
) values
  (
    '70000000-0000-4000-8000-00000000e901',
    '10000000-0000-4000-8000-00000000e902',
    '20000000-0000-4000-8000-00000000e902',
    '50000000-0000-4000-8000-00000000e901',
    'se:r1:m1', 1, 'done', 11, 7
  ),
  (
    '70000000-0000-4000-8000-00000000e902',
    '10000000-0000-4000-8000-00000000e902',
    '20000000-0000-4000-8000-00000000e902',
    '50000000-0000-4000-8000-00000000e902',
    'se:r1:m1', 1, 'done', 11, 7
  );
set local session_replication_role = origin;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e902');

select throws_ok(
  $query$
    update public.stages
    set config = config || '{"pairingRule":"avoid-v1"}'::jsonb
    where id = '50000000-0000-4000-8000-00000000e901'
  $query$,
  '55000',
  'stage_graph_locked',
  'adding pairingRule to a scored legacy stage is locked'
);
select throws_ok(
  $query$
    update public.stages
    set config = config - 'pairingRule'
    where id = '50000000-0000-4000-8000-00000000e902'
  $query$,
  '55000',
  'stage_graph_locked',
  'removing pairingRule from a scored stage is locked'
);
select lives_ok(
  $query$
    update public.stages
    set config = pg_catalog.jsonb_set(
      config, '{pairingRule}', '"avoid-v1"'::jsonb
    )
    where id = '50000000-0000-4000-8000-00000000e902'
  $query$,
  'resaving the same pairingRule on a scored stage does not change the signature'
);

select * from finish();
rollback;
