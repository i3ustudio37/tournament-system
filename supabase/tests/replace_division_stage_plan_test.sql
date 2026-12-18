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

create function pg_temp.stage_config(
  p_format text,
  p_advance_count integer default null,
  p_placement_scope integer default 2
)
returns jsonb language sql immutable as $$
  select pg_catalog.jsonb_build_object(
    'format', p_format,
    'pointsToWin', 13,
    'time', pg_catalog.jsonb_build_object(
      'mode', 'open', 'minutes', 45, 'bufferMinutes', 10
    ),
    'advanceCount', p_advance_count
  ) || case p_format
    when 'round_robin' then '{"groupCount":1}'::jsonb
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
  p_existing_stage_id uuid,
  p_name text,
  p_format text,
  p_advance_count integer default null,
  p_placement_scope integer default 2
)
returns jsonb language sql immutable as $$
  select pg_catalog.jsonb_build_object(
    'existing_stage_id', p_existing_stage_id,
    'name', p_name,
    'format', p_format,
    'config', pg_temp.stage_config(
      p_format, p_advance_count, p_placement_scope
    )
  );
$$;

create function pg_temp.plan_state(p_tournament_id uuid, p_division_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'revision', tournament.schedule_revision,
    'stages', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', stage.id,
          'order', stage.stage_order,
          'name', stage.name,
          'format', stage.format,
          'config', stage.config
        ) order by stage.stage_order
      )
      from public.stages as stage
      where stage.division_id = p_division_id
    ), '[]'::jsonb),
    'entries', (
      select pg_catalog.count(*)
      from public.stage_entries as entry
      where entry.division_id = p_division_id
    ),
    'matches', (
      select pg_catalog.count(*)
      from public.matches as match
      where match.division_id = p_division_id
    )
  )
  from public.tournaments as tournament
  where tournament.id = p_tournament_id;
$$;

select ok(
  pg_catalog.has_function_privilege(
    'authenticated',
    'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon',
    'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role',
    'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)',
    'EXECUTE'
  )
  and not exists (
    select 1
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where procedure.oid =
      'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure
      and privilege.grantee = 0
      and privilege.privilege_type = 'EXECUTE'
  ),
  'only authenticated can execute the exact v1 Stage Plan RPC'
);

select ok(
  procedure.provolatile = 'v'
  and procedure.prosecdef
  and pg_catalog.pg_get_function_result(procedure.oid) = 'jsonb'
  and (
    select pg_catalog.count(*) = 1
      and pg_catalog.min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(
      coalesce(procedure.proconfig, array[]::text[])
    )
    where option_name = 'search_path'
  ),
  'the exact v1 RPC is VOLATILE SECURITY DEFINER returning jsonb with empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure;

select ok(
  not pg_catalog.has_function_privilege(
    'authenticated',
    'private.stage_plan_json_integer_v1(jsonb,integer,integer)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon',
    'private.stage_plan_json_integer_v1(jsonb,integer,integer)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role',
    'private.stage_plan_json_integer_v1(jsonb,integer,integer)',
    'EXECUTE'
  ),
  'the private payload helper is not externally executable'
);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000d001', 'plan-owner@example.test'),
  ('00000000-0000-4000-8000-00000000d002', 'plan-intruder@example.test');

insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000d001',
    '00000000-0000-4000-8000-00000000d001',
    'Plan replace',
    'plan-replace'
  ),
  (
    '10000000-0000-4000-8000-00000000d002',
    '00000000-0000-4000-8000-00000000d001',
    'Plan locked',
    'plan-locked'
  );

insert into public.divisions (id, tournament_id, name, division_order) values
  (
    '20000000-0000-4000-8000-00000000d001',
    '10000000-0000-4000-8000-00000000d001',
    'Target',
    1
  ),
  (
    '20000000-0000-4000-8000-00000000d002',
    '10000000-0000-4000-8000-00000000d001',
    'Sibling',
    2
  ),
  (
    '20000000-0000-4000-8000-00000000d003',
    '10000000-0000-4000-8000-00000000d002',
    'Locked',
    1
  );

insert into public.teams (id, tournament_id, division_id, name, team_no) values
  (
    '60000000-0000-4000-8000-00000000d001',
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    'Target team 1',
    1
  ),
  (
    '60000000-0000-4000-8000-00000000d006',
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    'Target team 2',
    2
  ),
  (
    '60000000-0000-4000-8000-00000000d007',
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    'Target team 3',
    3
  ),
  (
    '60000000-0000-4000-8000-00000000d008',
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    'Target team 4',
    4
  ),
  (
    '60000000-0000-4000-8000-00000000d009',
    '10000000-0000-4000-8000-00000000d002',
    '20000000-0000-4000-8000-00000000d003',
    'Locked team 1',
    1
  ),
  (
    '60000000-0000-4000-8000-00000000d010',
    '10000000-0000-4000-8000-00000000d002',
    '20000000-0000-4000-8000-00000000d003',
    'Locked team 2',
    2
  );

insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
) values
  (
    '50000000-0000-4000-8000-00000000d001',
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    1,
    'Old qualifier',
    'round_robin',
    pg_temp.stage_config('round_robin', 2)
  ),
  (
    '50000000-0000-4000-8000-00000000d002',
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    2,
    'Old final',
    'single_elim',
    pg_temp.stage_config('single_elim', null)
  ),
  (
    '50000000-0000-4000-8000-00000000d003',
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    3,
    'Remove me',
    'single_elim',
    pg_temp.stage_config('single_elim', null)
  ),
  (
    '50000000-0000-4000-8000-00000000d004',
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d002',
    1,
    'Sibling stage',
    'single_elim',
    pg_temp.stage_config('single_elim', null)
  ),
  (
    '50000000-0000-4000-8000-00000000d005',
    '10000000-0000-4000-8000-00000000d002',
    '20000000-0000-4000-8000-00000000d003',
    1,
    'Locked stage',
    'single_elim',
    pg_temp.stage_config('single_elim', null)
  );

insert into public.stage_entries (
  tournament_id, division_id, stage_id, team_id, seed_in_stage
) values (
  '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001',
  '50000000-0000-4000-8000-00000000d003',
  '60000000-0000-4000-8000-00000000d001',
  1
);

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, status
) values
  (
    '70000000-0000-4000-8000-00000000d004',
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d002',
    '50000000-0000-4000-8000-00000000d004',
    'se:r1:m1',
    1,
    'pending'
  ),
  (
    '70000000-0000-4000-8000-00000000d005',
    '10000000-0000-4000-8000-00000000d002',
    '20000000-0000-4000-8000-00000000d003',
    '50000000-0000-4000-8000-00000000d005',
    'se:r1:m1',
    1,
    'pending'
  );

create temporary table rpc_results (name text primary key, result jsonb);
grant select, insert on pg_temp.rpc_results to authenticated;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
insert into pg_temp.rpc_results values (
  'success',
  public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    (
      select schedule_revision from public.tournaments
      where id = '10000000-0000-4000-8000-00000000d001'
    ),
    pg_catalog.jsonb_build_object(
      'version', 1,
      'stages', pg_catalog.jsonb_build_array(
        pg_temp.stage_item(
          '50000000-0000-4000-8000-00000000d002',
          'Championship',
          'single_elim',
          3,
          4
        ),
        pg_temp.stage_item(
          '50000000-0000-4000-8000-00000000d001',
          'Qualifier',
          'round_robin',
          2
        ),
        pg_temp.stage_item(null, 'New final', 'double_elim', null)
      )
    )
  )
);
reset role;

select is(
  (select result from pg_temp.rpc_results where name = 'success'),
  pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'code', 'applied',
    'revision', (
      select schedule_revision from public.tournaments
      where id = '10000000-0000-4000-8000-00000000d001'
    ),
    'stage_count', 3
  ),
  'success returns the closed versioned applied contract'
);

select is(
  (select result ->> 'revision' from pg_temp.rpc_results where name = 'success')::bigint,
  2::bigint,
  'a multi-row replacement bumps the tournament revision exactly once'
);

select is(
  (
    select pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', case when stage.stage_order = 3 then null else stage.id end,
        'order', stage.stage_order,
        'name', stage.name
      ) order by stage.stage_order
    )
    from public.stages as stage
    where stage.division_id = '20000000-0000-4000-8000-00000000d001'
  ),
  '[
    {"id":"50000000-0000-4000-8000-00000000d002","order":1,"name":"Championship"},
    {"id":"50000000-0000-4000-8000-00000000d001","order":2,"name":"Qualifier"},
    {"id":null,"order":3,"name":"New final"}
  ]'::jsonb,
  'existing ids are preserved, removed rows disappear, and the requested order is stored'
);

select ok(
  (
    select pg_catalog.count(*) = 1
      and pg_catalog.bool_and(stage.id not in (
        '50000000-0000-4000-8000-00000000d001',
        '50000000-0000-4000-8000-00000000d002',
        '50000000-0000-4000-8000-00000000d003'
      ))
    from public.stages as stage
    where stage.division_id = '20000000-0000-4000-8000-00000000d001'
      and stage.stage_order = 3
  ),
  'the new stage receives a generated id'
);

select ok(
  not exists (
    select 1 from public.stages
    where id = '50000000-0000-4000-8000-00000000d003'
  )
  and not exists (
    select 1 from public.stage_entries
    where stage_id = '50000000-0000-4000-8000-00000000d003'
  ),
  'removing an unscheduled stage removes only its dependent entries'
);

select is(
  pg_temp.plan_state(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d002'
  ) -> 'stages',
  '[{"id":"50000000-0000-4000-8000-00000000d004","name":"Sibling stage","order":1,"format":"single_elim","config":{"format":"single_elim","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"placementScope":2}}]'::jsonb,
  'a sibling division, including its match-bearing stage, is untouched'
);

create temporary table rejection_snapshot as
select pg_temp.plan_state(
  '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001'
) as state;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select is(
  public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    1,
    pg_catalog.jsonb_build_object(
      'version', 1,
      'stages', pg_catalog.jsonb_build_array(
        pg_temp.stage_item(
          '50000000-0000-4000-8000-00000000d001',
          'Stale',
          'single_elim',
          null
        )
      )
    )
  ),
  '{"version":1,"ok":false,"code":"stale_revision"}'::jsonb,
  'a stale expected revision is rejected with a stable code'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d002');
set local role authenticated;
select is(
  public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    2,
    pg_catalog.jsonb_build_object(
      'version', 1,
      'stages', pg_catalog.jsonb_build_array(
        pg_temp.stage_item(null, 'Intrusion', 'single_elim', null)
      )
    )
  ),
  '{"version":1,"ok":false,"code":"not_owner"}'::jsonb,
  'an authenticated non-owner is rejected before mutation'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select is(
  public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000d002',
    '20000000-0000-4000-8000-00000000d001',
    (
      select schedule_revision from public.tournaments
      where id = '10000000-0000-4000-8000-00000000d002'
    ),
    pg_catalog.jsonb_build_object(
      'version', 1,
      'stages', pg_catalog.jsonb_build_array(
        pg_temp.stage_item(null, 'Wrong relation', 'single_elim', null)
      )
    )
  ),
  '{"version":1,"ok":false,"code":"wrong_division"}'::jsonb,
  'the division must have the exact supplied tournament relation'
);

select is(
  public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    2,
    pg_catalog.jsonb_build_object(
      'version', 1,
      'stages', pg_catalog.jsonb_build_array(
        pg_temp.stage_item(
          '50000000-0000-4000-8000-00000000d004',
          'Foreign id',
          'single_elim',
          null
        )
      )
    )
  ),
  '{"version":1,"ok":false,"code":"wrong_division"}'::jsonb,
  'an existing stage id from another division is rejected'
);

select is(
  public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    2,
    '{"version":1,"stages":[],"unknown":true}'::jsonb
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'unknown top-level fields are rejected'
);

select is(
  public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    2,
    pg_catalog.jsonb_build_object(
      'version', 1,
      'stages', pg_catalog.jsonb_build_array(
        pg_temp.stage_item(null, 'Unknown item', 'single_elim', null)
          || '{"unknown":true}'::jsonb
      )
    )
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'unknown stage-item fields are rejected'
);

select is(
  public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    2,
    pg_catalog.jsonb_build_object(
      'version', 1,
      'stages', pg_catalog.jsonb_build_array(
        pg_temp.stage_item(null, 'Unknown config', 'single_elim', null)
          || '{"config":{"format":"single_elim","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"placementScope":2,"unknown":true}}'::jsonb
      )
    )
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'unknown config fields are rejected'
);

select is(
  public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    2,
    pg_catalog.jsonb_build_object(
      'version', 1,
      'stages', pg_catalog.jsonb_build_array(
        pg_temp.stage_item(null, 'Mismatch', 'single_elim', null)
          || pg_catalog.jsonb_build_object(
            'config', pg_temp.stage_config('round_robin', null)
          )
      )
    )
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'a config format mismatch is rejected'
);

select is(
  public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    2,
    '{"version":1,"stages":[{"existing_stage_id":"not-a-uuid","name":"Bad id","format":"single_elim","config":{"format":"single_elim","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"placementScope":2}}]}'::jsonb
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'a malformed existing id is rejected without a cast exception'
);

select is(
  public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    2,
    pg_catalog.jsonb_build_object(
      'version', 1,
      'stages', pg_catalog.jsonb_build_array(
        pg_temp.stage_item(
          '50000000-0000-4000-8000-00000000d001', 'Duplicate A', 'round_robin', 2
        ),
        pg_temp.stage_item(
          '50000000-0000-4000-8000-00000000d001', 'Duplicate B', 'single_elim', null
        )
      )
    )
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'duplicate existing ids are rejected'
);

select is(
  public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    2,
    pg_catalog.jsonb_build_object(
      'version', 1,
      'stages', (
        select pg_catalog.jsonb_agg(
          pg_temp.stage_item(
            null,
            'Stage ' || value::text,
            case when value = 17 then 'single_elim' else 'round_robin' end,
            case when value = 17 then null else 2 end
          ) order by value
        )
        from pg_catalog.generate_series(1, 17) as series(value)
      )
    )
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'more than 16 stages are rejected'
);

select is(
  public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    2,
    pg_catalog.jsonb_build_object(
      'version', 1,
      'stages', pg_catalog.jsonb_build_array(
        pg_temp.stage_item(null, 'Oversized', 'single_elim', null)
      ),
      'unknown', pg_catalog.repeat('x', 65537)
    )
  ),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'payloads larger than 65,536 bytes are rejected before traversal'
);
reset role;

select is(
  pg_temp.plan_state(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001'
  ),
  (select state from pg_temp.rejection_snapshot),
  'every stale, authorization, scope, malformed, unknown, and oversized rejection leaves state unchanged'
);

create temporary table locked_snapshot as
select pg_temp.plan_state(
  '10000000-0000-4000-8000-00000000d002',
  '20000000-0000-4000-8000-00000000d003'
) as state;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select is(
  public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000d002',
    '20000000-0000-4000-8000-00000000d003',
    (
      select schedule_revision from public.tournaments
      where id = '10000000-0000-4000-8000-00000000d002'
    ),
    pg_catalog.jsonb_build_object(
      'version', 1,
      'stages', pg_catalog.jsonb_build_array(
        pg_temp.stage_item(
          '50000000-0000-4000-8000-00000000d005',
          'Would change',
          'single_elim',
          null
        )
      )
    )
  ),
  '{"version":1,"ok":false,"code":"existing_matches"}'::jsonb,
  'any existing match in the target division blocks bulk replacement'
);
reset role;

select is(
  pg_temp.plan_state(
    '10000000-0000-4000-8000-00000000d002',
    '20000000-0000-4000-8000-00000000d003'
  ),
  (select state from pg_temp.locked_snapshot),
  'the existing-match rejection preserves stages, matches, and revision'
);

select * from finish();
rollback;
