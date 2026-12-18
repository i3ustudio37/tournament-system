begin;
select no_plan();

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

create function pg_temp.stage_config(
  p_format text,
  p_placement_scope jsonb,
  p_advance_count jsonb,
  p_group_count integer default 1
)
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'format', p_format,
    'pointsToWin', 13,
    'time', pg_catalog.jsonb_build_object(
      'mode', 'open', 'minutes', 45, 'bufferMinutes', 5
    ),
    'advanceCount', p_advance_count
  ) || case p_format
    when 'round_robin' then pg_catalog.jsonb_build_object(
      'groupCount', p_group_count
    )
    when 'swiss' then '{"roundCount":3}'::jsonb
    when 'single_elim' then pg_catalog.jsonb_build_object(
      'placementScope', p_placement_scope
    )
    when 'double_elim' then pg_catalog.jsonb_build_object(
      'grandFinal', 'none', 'placementScope', p_placement_scope
    )
    else '{}'::jsonb
  end;
$$;

create function pg_temp.stage_item(
  p_name text,
  p_format text,
  p_placement_scope jsonb,
  p_advance_count jsonb,
  p_group_count integer default 1
)
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'existing_stage_id', null,
    'name', p_name,
    'format', p_format,
    'config', pg_temp.stage_config(
      p_format, p_placement_scope, p_advance_count, p_group_count
    )
  );
$$;

create function pg_temp.plan_payload(p_stages jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_build_object('version', 1, 'stages', p_stages);
$$;

create function pg_temp.call_replace(p_division_id uuid, p_stages jsonb)
returns jsonb language sql volatile set search_path = '' as $$
  select public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000f801',
    p_division_id,
    (
      select tournament.schedule_revision
      from public.tournaments as tournament
      where tournament.id = '10000000-0000-4000-8000-00000000f801'
    ),
    pg_temp.plan_payload(p_stages)
  );
$$;

create function pg_temp.call_change(
  p_division_id uuid,
  p_stage_id uuid,
  p_change jsonb
)
returns jsonb language sql volatile set search_path = '' as $$
  select public.change_stage_structure(
    '10000000-0000-4000-8000-00000000f802',
    p_division_id,
    p_stage_id,
    (
      select tournament.schedule_revision
      from public.tournaments as tournament
      where tournament.id = '10000000-0000-4000-8000-00000000f802'
    ),
    p_change
  );
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000f801', 's8a-plan-owner@example.test'),
  ('00000000-0000-4000-8000-00000000f802', 's8a-change-owner@example.test'),
  ('00000000-0000-4000-8000-00000000f803', 's8a-published-owner@example.test');

insert into public.tournaments (
  id, owner_id, name, public_slug, published_at
) values
  (
    '10000000-0000-4000-8000-00000000f801',
    '00000000-0000-4000-8000-00000000f801',
    'S8a placement plan', 's8a-placement-plan', null
  ),
  (
    '10000000-0000-4000-8000-00000000f802',
    '00000000-0000-4000-8000-00000000f802',
    'S8a structure change', 's8a-structure-change', null
  ),
  (
    '10000000-0000-4000-8000-00000000f803',
    '00000000-0000-4000-8000-00000000f803',
    'S8a published guard', 's8a-published-guard',
    null
  );

insert into public.divisions (
  id, tournament_id, name, division_order
) values
  ('20000000-0000-4000-8000-00000000f801', '10000000-0000-4000-8000-00000000f801', 'Eight team division', 1),
  ('20000000-0000-4000-8000-00000000f802', '10000000-0000-4000-8000-00000000f801', 'Four team division', 2),
  ('20000000-0000-4000-8000-00000000f803', '10000000-0000-4000-8000-00000000f802', 'Change division', 1),
  ('20000000-0000-4000-8000-00000000f804', '10000000-0000-4000-8000-00000000f802', 'Change cap division', 2),
  ('20000000-0000-4000-8000-00000000f806', '10000000-0000-4000-8000-00000000f802', 'Legacy config division', 3),
  ('20000000-0000-4000-8000-00000000f805', '10000000-0000-4000-8000-00000000f803', 'Published division', 1);

insert into public.teams (
  id, tournament_id, division_id, name, team_no
) values
  ('60000000-0000-4000-8000-00000000f801', '10000000-0000-4000-8000-00000000f801', '20000000-0000-4000-8000-00000000f801', 'Plan A', 1),
  ('60000000-0000-4000-8000-00000000f802', '10000000-0000-4000-8000-00000000f801', '20000000-0000-4000-8000-00000000f801', 'Plan B', 2),
  ('60000000-0000-4000-8000-00000000f803', '10000000-0000-4000-8000-00000000f801', '20000000-0000-4000-8000-00000000f801', 'Plan C', 3),
  ('60000000-0000-4000-8000-00000000f804', '10000000-0000-4000-8000-00000000f801', '20000000-0000-4000-8000-00000000f801', 'Plan D', 4),
  ('60000000-0000-4000-8000-00000000f805', '10000000-0000-4000-8000-00000000f801', '20000000-0000-4000-8000-00000000f801', 'Plan E', 5),
  ('60000000-0000-4000-8000-00000000f806', '10000000-0000-4000-8000-00000000f801', '20000000-0000-4000-8000-00000000f801', 'Plan F', 6),
  ('60000000-0000-4000-8000-00000000f807', '10000000-0000-4000-8000-00000000f801', '20000000-0000-4000-8000-00000000f801', 'Plan G', 7),
  ('60000000-0000-4000-8000-00000000f808', '10000000-0000-4000-8000-00000000f801', '20000000-0000-4000-8000-00000000f801', 'Plan H', 8),
  ('60000000-0000-4000-8000-00000000f811', '10000000-0000-4000-8000-00000000f801', '20000000-0000-4000-8000-00000000f802', 'Small A', 1),
  ('60000000-0000-4000-8000-00000000f812', '10000000-0000-4000-8000-00000000f801', '20000000-0000-4000-8000-00000000f802', 'Small B', 2),
  ('60000000-0000-4000-8000-00000000f813', '10000000-0000-4000-8000-00000000f801', '20000000-0000-4000-8000-00000000f802', 'Small C', 3),
  ('60000000-0000-4000-8000-00000000f814', '10000000-0000-4000-8000-00000000f801', '20000000-0000-4000-8000-00000000f802', 'Small D', 4),
  ('60000000-0000-4000-8000-00000000f821', '10000000-0000-4000-8000-00000000f802', '20000000-0000-4000-8000-00000000f803', 'Change A', 1),
  ('60000000-0000-4000-8000-00000000f822', '10000000-0000-4000-8000-00000000f802', '20000000-0000-4000-8000-00000000f803', 'Change B', 2),
  ('60000000-0000-4000-8000-00000000f823', '10000000-0000-4000-8000-00000000f802', '20000000-0000-4000-8000-00000000f803', 'Change C', 3),
  ('60000000-0000-4000-8000-00000000f824', '10000000-0000-4000-8000-00000000f802', '20000000-0000-4000-8000-00000000f803', 'Change D', 4),
  ('60000000-0000-4000-8000-00000000f825', '10000000-0000-4000-8000-00000000f802', '20000000-0000-4000-8000-00000000f803', 'Change E', 5),
  ('60000000-0000-4000-8000-00000000f826', '10000000-0000-4000-8000-00000000f802', '20000000-0000-4000-8000-00000000f803', 'Change F', 6),
  ('60000000-0000-4000-8000-00000000f827', '10000000-0000-4000-8000-00000000f802', '20000000-0000-4000-8000-00000000f803', 'Change G', 7),
  ('60000000-0000-4000-8000-00000000f828', '10000000-0000-4000-8000-00000000f802', '20000000-0000-4000-8000-00000000f803', 'Change H', 8),
  ('60000000-0000-4000-8000-00000000f831', '10000000-0000-4000-8000-00000000f802', '20000000-0000-4000-8000-00000000f804', 'Change small A', 1),
  ('60000000-0000-4000-8000-00000000f832', '10000000-0000-4000-8000-00000000f802', '20000000-0000-4000-8000-00000000f804', 'Change small B', 2),
  ('60000000-0000-4000-8000-00000000f833', '10000000-0000-4000-8000-00000000f802', '20000000-0000-4000-8000-00000000f804', 'Change small C', 3),
  ('60000000-0000-4000-8000-00000000f834', '10000000-0000-4000-8000-00000000f802', '20000000-0000-4000-8000-00000000f804', 'Change small D', 4);

insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
) values
  (
    '50000000-0000-4000-8000-00000000f801', '10000000-0000-4000-8000-00000000f802',
    '20000000-0000-4000-8000-00000000f803', 1, 'Change target', 'round_robin',
    '{"format":"round_robin","groupCount":2,"advanceCount":4,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}'
  ),
  (
    '50000000-0000-4000-8000-00000000f802', '10000000-0000-4000-8000-00000000f802',
    '20000000-0000-4000-8000-00000000f803', 2, 'Change final', 'single_elim',
    '{"format":"single_elim","placementScope":4,"advanceCount":null,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}'
  ),
  (
    '50000000-0000-4000-8000-00000000f803', '10000000-0000-4000-8000-00000000f802',
    '20000000-0000-4000-8000-00000000f804', 1, 'Change cap final', 'single_elim',
    '{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}'
  ),
  (
    '50000000-0000-4000-8000-00000000f805', '10000000-0000-4000-8000-00000000f802',
    '20000000-0000-4000-8000-00000000f806', 1, 'Legacy qualifier', 'round_robin',
    '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}'
  ),
  (
    '50000000-0000-4000-8000-00000000f806', '10000000-0000-4000-8000-00000000f802',
    '20000000-0000-4000-8000-00000000f806', 2, 'Legacy target', 'single_elim',
    '{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}'
  ),
  (
    '50000000-0000-4000-8000-00000000f804', '10000000-0000-4000-8000-00000000f803',
    '20000000-0000-4000-8000-00000000f805', 1, 'Published final', 'single_elim',
    '{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}'
  );

update public.tournaments
set published_at = pg_catalog.now()
where id = '10000000-0000-4000-8000-00000000f803';

-- Catalog contracts pin the established owner, ACL, SECURITY DEFINER and
-- search_path state carried through CREATE OR REPLACE.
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
  'replace_division_stage_plan_v1 keeps its owner, SECURITY DEFINER and empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure;

select ok(
  pg_catalog.has_function_privilege(
    'authenticated', 'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon', 'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role', 'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', 'EXECUTE'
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
  'replace_division_stage_plan_v1 retains only owner and authenticated EXECUTE grants'
);

select ok(
  procedure.provolatile = 'i'
  and not procedure.prosecdef
  and procedure.proowner = (
    select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user
  )
  and pg_catalog.pg_get_function_result(procedure.oid) = 'boolean'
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
    'authenticated', 'private.stage_structure_change_config_valid_v1(text,jsonb,boolean)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon', 'private.stage_structure_change_config_valid_v1(text,jsonb,boolean)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role', 'private.stage_structure_change_config_valid_v1(text,jsonb,boolean)', 'EXECUTE'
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
  'the private config validator retains its invoker mode, owner, revoked ACL and empty search_path'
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
  'change_stage_structure keeps its owner, SECURITY DEFINER and empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure;

select ok(
  pg_catalog.has_function_privilege(
    'authenticated', 'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon', 'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role', 'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'EXECUTE'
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
      'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure
  ),
  'change_stage_structure retains only owner and authenticated EXECUTE grants'
);

-- The preview was reviewed at its latest definition in 20260925130000 and is
-- intentionally not replaced because it accepts no stage config payload.
select ok(
  procedure.prosecdef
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
    'authenticated', 'public.preview_stage_structure_change(uuid,uuid,uuid)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon', 'public.preview_stage_structure_change(uuid,uuid,uuid)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role', 'public.preview_stage_structure_change(uuid,uuid,uuid)', 'EXECUTE'
  ),
  'preview_stage_structure_change retains the published-guard security contract'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'public.preview_stage_structure_change(uuid,uuid,uuid)'::pg_catalog.regprocedure;

select ok(
  not pg_catalog.has_function_privilege(
    'authenticated', 'private.stage_plan_json_integer_v1(jsonb,integer,integer)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon', 'private.stage_plan_json_integer_v1(jsonb,integer,integer)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role', 'private.stage_plan_json_integer_v1(jsonb,integer,integer)', 'EXECUTE'
  ),
  'the unchanged integer validator helper remains private'
);

-- Exercise every single-elimination integer scope with eight trusted entrants.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select ok((pg_temp.call_replace(
  '20000000-0000-4000-8000-00000000f801',
  pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'single_elim', '1'::jsonb, 'null'::jsonb))
) ->> 'ok')::boolean, 'single elimination accepts placementScope 1 on the final stage');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select ok((pg_temp.call_replace(
  '20000000-0000-4000-8000-00000000f801',
  pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'single_elim', '2'::jsonb, 'null'::jsonb))
) ->> 'ok')::boolean, 'single elimination accepts placementScope 2');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select ok((pg_temp.call_replace(
  '20000000-0000-4000-8000-00000000f801',
  pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'single_elim', '3'::jsonb, 'null'::jsonb))
) ->> 'ok')::boolean, 'single elimination accepts placementScope 3');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select ok((pg_temp.call_replace(
  '20000000-0000-4000-8000-00000000f801',
  pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'single_elim', '4'::jsonb, 'null'::jsonb))
) ->> 'ok')::boolean, 'single elimination accepts placementScope 4');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select ok((pg_temp.call_replace(
  '20000000-0000-4000-8000-00000000f801',
  pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'single_elim', '5'::jsonb, 'null'::jsonb))
) ->> 'ok')::boolean, 'single elimination accepts placementScope 5');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select ok((pg_temp.call_replace(
  '20000000-0000-4000-8000-00000000f801',
  pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'single_elim', '6'::jsonb, 'null'::jsonb))
) ->> 'ok')::boolean, 'single elimination accepts placementScope 6');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select ok((pg_temp.call_replace(
  '20000000-0000-4000-8000-00000000f801',
  pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'single_elim', '7'::jsonb, 'null'::jsonb))
) ->> 'ok')::boolean, 'single elimination accepts placementScope 7');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select ok((pg_temp.call_replace(
  '20000000-0000-4000-8000-00000000f801',
  pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'single_elim', '8'::jsonb, 'null'::jsonb))
) ->> 'ok')::boolean, 'single elimination accepts placementScope 8');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select is(
  pg_temp.call_replace(
    '20000000-0000-4000-8000-00000000f801',
    pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'single_elim', '0'::jsonb, 'null'::jsonb))
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'single elimination rejects placementScope 0'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select is(
  pg_temp.call_replace(
    '20000000-0000-4000-8000-00000000f801',
    pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'single_elim', '9'::jsonb, 'null'::jsonb))
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'single elimination rejects placementScope 9'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select is(
  pg_temp.call_replace(
    '20000000-0000-4000-8000-00000000f801',
    pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'single_elim', '2.5'::jsonb, 'null'::jsonb))
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'single elimination rejects a non-integer placementScope'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select is(
  pg_temp.call_replace(
    '20000000-0000-4000-8000-00000000f801',
    pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'single_elim', '"2"'::jsonb, 'null'::jsonb))
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'single elimination rejects a string placementScope'
);
reset role;

-- Double elimination remains on the 2/4/8 whitelist.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select ok((pg_temp.call_replace(
  '20000000-0000-4000-8000-00000000f801',
  pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'double_elim', '2'::jsonb, 'null'::jsonb))
) ->> 'ok')::boolean, 'double elimination still accepts placementScope 2');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select ok((pg_temp.call_replace(
  '20000000-0000-4000-8000-00000000f801',
  pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'double_elim', '4'::jsonb, 'null'::jsonb))
) ->> 'ok')::boolean, 'double elimination still accepts placementScope 4');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select ok((pg_temp.call_replace(
  '20000000-0000-4000-8000-00000000f801',
  pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'double_elim', '8'::jsonb, 'null'::jsonb))
) ->> 'ok')::boolean, 'double elimination still accepts placementScope 8');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select is(
  pg_temp.call_replace(
    '20000000-0000-4000-8000-00000000f801',
    pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'double_elim', '1'::jsonb, 'null'::jsonb))
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'double elimination rejects placementScope 1'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select is(
  pg_temp.call_replace(
    '20000000-0000-4000-8000-00000000f801',
    pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'double_elim', '3'::jsonb, 'null'::jsonb))
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'double elimination rejects placementScope 3'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select is(
  pg_temp.call_replace(
    '20000000-0000-4000-8000-00000000f801',
    pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'double_elim', '9'::jsonb, 'null'::jsonb))
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'double elimination rejects placementScope 9'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select is(
  pg_temp.call_replace(
    '20000000-0000-4000-8000-00000000f801',
    pg_catalog.jsonb_build_array(
      pg_temp.stage_item('Not final', 'single_elim', '1'::jsonb, '1'::jsonb),
      pg_temp.stage_item('Final', 'single_elim', '1'::jsonb, 'null'::jsonb)
    )
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'single-elimination placementScope 1 is rejected on a non-final stage'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select ok((pg_temp.call_replace(
  '20000000-0000-4000-8000-00000000f801',
  pg_catalog.jsonb_build_array(
      pg_temp.stage_item('Grouped qualifier', 'round_robin', null, '2'::jsonb, 2),
      pg_temp.stage_item('Final', 'single_elim', '2'::jsonb, 'null'::jsonb)
    )
  ) ->> 'ok')::boolean, 'two round-robin groups may advance a total of two teams to the final');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select is(
  pg_temp.call_replace(
    '20000000-0000-4000-8000-00000000f801',
    pg_catalog.jsonb_build_array(
      pg_temp.stage_item('Single qualifier', 'single_elim', '2'::jsonb, '1'::jsonb),
      pg_temp.stage_item('Final', 'single_elim', '1'::jsonb, 'null'::jsonb)
    )
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'an ungrouped intermediate stage cannot advance one team'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select is(
  pg_temp.call_replace(
    '20000000-0000-4000-8000-00000000f801',
    pg_catalog.jsonb_build_array(
      pg_temp.stage_item('Grouped qualifier', 'round_robin', null, '1'::jsonb, 2),
      pg_temp.stage_item('Final', 'single_elim', '1'::jsonb, 'null'::jsonb)
    )
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'a grouped stage rejects total advancement of one even when it has two groups'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select is(
  pg_temp.call_replace(
    '20000000-0000-4000-8000-00000000f802',
    pg_catalog.jsonb_build_array(pg_temp.stage_item('Final', 'single_elim', '8'::jsonb, 'null'::jsonb))
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'placementScope cannot exceed the first-stage roster of four teams'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select ok((pg_temp.call_replace(
  '20000000-0000-4000-8000-00000000f801',
  pg_catalog.jsonb_build_array(
    pg_temp.stage_item('Grouped qualifier', 'round_robin', null, '2'::jsonb, 2),
    pg_temp.stage_item('Final', 'single_elim', '2'::jsonb, 'null'::jsonb)
  )
) ->> 'ok')::boolean, 'the grouped advancement fixture establishes two later-stage entrants');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select is(
  pg_temp.call_replace(
    '20000000-0000-4000-8000-00000000f801',
    pg_catalog.jsonb_build_array(
      pg_temp.stage_item('Grouped qualifier', 'round_robin', null, '2'::jsonb, 2),
      pg_temp.stage_item('Too-wide final', 'single_elim', '4'::jsonb, 'null'::jsonb)
    )
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'later placementScope is bounded by the prior stage advanceCount total of two'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select is(
  pg_temp.call_replace(
    '20000000-0000-4000-8000-00000000f802',
    pg_catalog.jsonb_build_array(
      pg_temp.stage_item('Grouped qualifier', 'round_robin', null, '5'::jsonb, 2),
      pg_temp.stage_item('Final', 'single_elim', '2'::jsonb, 'null'::jsonb)
    )
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'total advancement cannot exceed the four entering teams'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f801');
set local role authenticated;
select is(
  pg_temp.call_replace(
    '20000000-0000-4000-8000-00000000f802',
    pg_catalog.jsonb_build_array(
      pg_temp.stage_item('Too many groups', 'round_robin', null, '2'::jsonb, 3),
      pg_temp.stage_item('Final', 'single_elim', '2'::jsonb, 'null'::jsonb)
    )
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'every round-robin group requires at least two entering teams'
);
reset role;

-- The structure-change validator accepts and rejects the same new rules.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f802');
set local role authenticated;
select is(
  pg_temp.call_change(
    '20000000-0000-4000-8000-00000000f803',
    '50000000-0000-4000-8000-00000000f801',
    '{"format":"round_robin","config":{"format":"round_robin","groupCount":2,"advanceCount":2,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'changing an earlier stage cannot leave a downstream scope wider than its new entrant count'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f802');
set local role authenticated;
select ok((pg_temp.call_change(
  '20000000-0000-4000-8000-00000000f803',
  '50000000-0000-4000-8000-00000000f802',
  '{"format":"single_elim","config":{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
) ->> 'ok')::boolean, 'a downstream scope can be narrowed to match a two-team advancement total');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f802');
set local role authenticated;
select ok((pg_temp.call_change(
  '20000000-0000-4000-8000-00000000f803',
  '50000000-0000-4000-8000-00000000f801',
  '{"format":"round_robin","config":{"format":"round_robin","groupCount":2,"advanceCount":2,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
) ->> 'ok')::boolean, 'change_stage_structure accepts two groups with total advanceCount two');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f802');
set local role authenticated;
select is(
  pg_temp.call_change(
    '20000000-0000-4000-8000-00000000f803',
    '50000000-0000-4000-8000-00000000f801',
    '{"format":"round_robin","config":{"format":"round_robin","groupCount":2,"advanceCount":1,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'change_stage_structure rejects total advanceCount one even when there are two groups'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f802');
set local role authenticated;
select is(
  pg_temp.call_change(
    '20000000-0000-4000-8000-00000000f803',
    '50000000-0000-4000-8000-00000000f801',
    '{"format":"round_robin","config":{"format":"round_robin","groupCount":5,"advanceCount":2,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'change_stage_structure requires at least two entering teams per group'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f802');
set local role authenticated;
select is(
  pg_temp.call_change(
    '20000000-0000-4000-8000-00000000f803',
    '50000000-0000-4000-8000-00000000f801',
    '{"format":"round_robin","config":{"format":"round_robin","groupCount":2,"advanceCount":9,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'change_stage_structure bounds total advancement by entering team count'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f802');
set local role authenticated;
select is(
  pg_temp.call_change(
    '20000000-0000-4000-8000-00000000f803',
    '50000000-0000-4000-8000-00000000f801',
    '{"format":"single_elim","config":{"format":"single_elim","placementScope":2,"advanceCount":1,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'change_stage_structure rejects one ungrouped advancement'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f802');
set local role authenticated;
select is(
  pg_temp.call_change(
    '20000000-0000-4000-8000-00000000f803',
    '50000000-0000-4000-8000-00000000f802',
    '{"format":"double_elim","config":{"format":"double_elim","grandFinal":"none","placementScope":3,"advanceCount":null,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'change_stage_structure keeps the double-elimination 2/4/8 whitelist'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f802');
set local role authenticated;
select is(
  pg_temp.call_change(
    '20000000-0000-4000-8000-00000000f803',
    '50000000-0000-4000-8000-00000000f801',
    '{"format":"single_elim","config":{"format":"single_elim","placementScope":1,"advanceCount":2,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'change_stage_structure rejects placementScope 1 on a non-final stage'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f802');
set local role authenticated;
select is(
  pg_temp.call_change(
    '20000000-0000-4000-8000-00000000f803',
    '50000000-0000-4000-8000-00000000f801',
    '{"format":"round_robin","config":{"format":"round_robin","groupCount":1,"advanceCount":1,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'change_stage_structure rejects a next-stage total below two'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f802');
set local role authenticated;
select ok((pg_temp.call_change(
  '20000000-0000-4000-8000-00000000f803',
  '50000000-0000-4000-8000-00000000f802',
  '{"format":"single_elim","config":{"format":"single_elim","placementScope":1,"advanceCount":null,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
) ->> 'ok')::boolean, 'change_stage_structure accepts placementScope 1 on the final stage');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f802');
set local role authenticated;
select is(
  pg_temp.call_change(
    '20000000-0000-4000-8000-00000000f803',
    '50000000-0000-4000-8000-00000000f802',
    '{"format":"single_elim","config":{"format":"single_elim","placementScope":4,"advanceCount":null,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'change_stage_structure bounds later placementScope by prior total advanceCount'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f802');
set local role authenticated;
select is(
  pg_temp.call_change(
    '20000000-0000-4000-8000-00000000f804',
    '50000000-0000-4000-8000-00000000f803',
    '{"format":"single_elim","config":{"format":"single_elim","placementScope":8,"advanceCount":null,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'change_stage_structure bounds first-stage placementScope by division roster size'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000f802');
set local role authenticated;
select is(
  pg_temp.call_change(
    '20000000-0000-4000-8000-00000000f806',
    '50000000-0000-4000-8000-00000000f806',
    '{"format":"single_elim","config":{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":5}}}'::jsonb
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'change_stage_structure fails closed when prior-stage advancement is missing'
);
reset role;

-- S11a-2 published behaviour remains unchanged in all three relevant RPCs.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000f803');
set local role authenticated;
select is(
  public.preview_stage_structure_change(
    '10000000-0000-4000-8000-00000000f803',
    '20000000-0000-4000-8000-00000000f805',
    '50000000-0000-4000-8000-00000000f804'
  ) ->> 'code',
  'tournament_published',
  'published preview still returns tournament_published'
);
select throws_ok(
  $query$select public.replace_division_stage_plan_v1('10000000-0000-4000-8000-00000000f803','20000000-0000-4000-8000-00000000f805',0,'{}'::jsonb)$query$,
  '55000', 'tournament_published',
  'published stage-plan replacement still raises tournament_published'
);
select throws_ok(
  $query$select public.change_stage_structure('10000000-0000-4000-8000-00000000f803','20000000-0000-4000-8000-00000000f805','50000000-0000-4000-8000-00000000f804',0,'{}'::jsonb)$query$,
  '55000', 'tournament_published',
  'published stage-structure change still raises tournament_published'
);
reset role;

select * from finish();
rollback;
