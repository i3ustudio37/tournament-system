begin;
select plan(86);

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
  p_group_count integer,
  p_advance_count integer,
  p_placement_scope integer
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
    'groupCount', p_group_count,
    'groupMethod', 'seed',
    'sameUnit', 'separate',
    'placementScope', p_placement_scope,
    'placementRule', 'band',
    'tieMode', 'playoff'
  );
$$;
grant execute on function pg_temp.gde_config(integer,integer,integer) to authenticated;

create function pg_temp.plan_payload(p_stage_id uuid, p_config jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'stages', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'existing_stage_id', p_stage_id,
        'name', '分組雙敗測試',
        'format', 'group_double_elim',
        'config', case when p_config -> 'advanceCount' = 'null'::jsonb
          then pg_catalog.jsonb_set(
            p_config, '{advanceCount}', '4'::jsonb, true
          )
          else p_config end
      ),
      pg_catalog.jsonb_build_object(
        'existing_stage_id', case p_stage_id
          when '50000000-0000-4000-8000-00000000c901'::uuid
            then '50000000-0000-4000-8000-00000000c903'::uuid
          when '0fba05a1-5cac-2360-c20a-e18dadb79d0a'::uuid
            then '50000000-0000-4000-8000-00000000c904'::uuid
          when '37beab35-cd1e-fda4-9496-884f95cf7484'::uuid
            then '50000000-0000-4000-8000-00000000c905'::uuid
          when '1e0b8da9-3fee-1ffd-e909-4fd55bbda9a1'::uuid
            then '50000000-0000-4000-8000-00000000c906'::uuid
          else null::uuid
        end,
        'name', '後續單敗決賽',
        'format', 'single_elim',
        'config', pg_catalog.jsonb_build_object(
          'format', 'single_elim',
          'pointsToWin', 13,
          'time', pg_catalog.jsonb_build_object(
            'mode', 'timed', 'minutes', 30, 'bufferMinutes', 5
          ),
          'advanceCount', null,
          'placementScope', 4
        )
      )
    )
  );
$$;
grant execute on function pg_temp.plan_payload(uuid,jsonb) to authenticated;

create function pg_temp.call_plan(
  p_division_id uuid,
  p_revision bigint,
  p_stage_id uuid,
  p_config jsonb
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000c901',
    p_division_id,
    p_revision,
    pg_temp.plan_payload(p_stage_id, p_config)
  );
$$;
grant execute on function pg_temp.call_plan(uuid,bigint,uuid,jsonb) to authenticated;

create function pg_temp.gde_snapshot(p_swapped boolean)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'kind', 'group_double_elim',
    'method', 'seed',
    'sameUnit', 'separate',
    'groupCount', 2,
    'inputTeamIds', pg_catalog.jsonb_build_array(
      '60000000-0000-4000-8000-00000000e901',
      '60000000-0000-4000-8000-00000000e902',
      '60000000-0000-4000-8000-00000000e903',
      '60000000-0000-4000-8000-00000000e904',
      '60000000-0000-4000-8000-00000000e905',
      '60000000-0000-4000-8000-00000000e906',
      '60000000-0000-4000-8000-00000000e907',
      '60000000-0000-4000-8000-00000000e908'
    ),
    'groups', case when p_swapped then pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_array(
        '60000000-0000-4000-8000-00000000e901',
        '60000000-0000-4000-8000-00000000e906',
        '60000000-0000-4000-8000-00000000e903',
        '60000000-0000-4000-8000-00000000e904'
      ),
      pg_catalog.jsonb_build_array(
        '60000000-0000-4000-8000-00000000e902',
        '60000000-0000-4000-8000-00000000e905',
        '60000000-0000-4000-8000-00000000e907',
        '60000000-0000-4000-8000-00000000e908'
      )
    ) else pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_array(
        '60000000-0000-4000-8000-00000000e901',
        '60000000-0000-4000-8000-00000000e902',
        '60000000-0000-4000-8000-00000000e903',
        '60000000-0000-4000-8000-00000000e904'
      ),
      pg_catalog.jsonb_build_array(
        '60000000-0000-4000-8000-00000000e905',
        '60000000-0000-4000-8000-00000000e906',
        '60000000-0000-4000-8000-00000000e907',
        '60000000-0000-4000-8000-00000000e908'
      )
    ) end,
    'bracketOrders', case when p_swapped then pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_array(
        '60000000-0000-4000-8000-00000000e901',
        '60000000-0000-4000-8000-00000000e906',
        '60000000-0000-4000-8000-00000000e903',
        '60000000-0000-4000-8000-00000000e904'
      ),
      pg_catalog.jsonb_build_array(
        '60000000-0000-4000-8000-00000000e902',
        '60000000-0000-4000-8000-00000000e905',
        '60000000-0000-4000-8000-00000000e907',
        '60000000-0000-4000-8000-00000000e908'
      )
    ) else pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_array(
        '60000000-0000-4000-8000-00000000e901',
        '60000000-0000-4000-8000-00000000e902',
        '60000000-0000-4000-8000-00000000e903',
        '60000000-0000-4000-8000-00000000e904'
      ),
      pg_catalog.jsonb_build_array(
        '60000000-0000-4000-8000-00000000e905',
        '60000000-0000-4000-8000-00000000e906',
        '60000000-0000-4000-8000-00000000e907',
        '60000000-0000-4000-8000-00000000e908'
      )
    ) end
  );
$$;
grant execute on function pg_temp.gde_snapshot(boolean) to authenticated;

create function pg_temp.gde_case_division_id(p_group_size integer)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case when p_group_size = 4
    then '20000000-0000-4000-8000-00000000c911'::uuid
    else pg_catalog.md5('gde:division:' || p_group_size::text)::uuid
  end;
$$;
grant execute on function pg_temp.gde_case_division_id(integer) to authenticated;

create function pg_temp.gde_case_stage_id(p_group_size integer)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case when p_group_size = 4
    then '50000000-0000-4000-8000-00000000c901'::uuid
    else pg_catalog.md5('gde:stage:' || p_group_size::text)::uuid
  end;
$$;
grant execute on function pg_temp.gde_case_stage_id(integer) to authenticated;

create function pg_temp.gde_case_team_id(p_group_size integer, p_team_no integer)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case when p_group_size = 4 then
    (array[
      '60000000-0000-4000-8000-00000000e901'::uuid,
      '60000000-0000-4000-8000-00000000e902'::uuid,
      '60000000-0000-4000-8000-00000000e903'::uuid,
      '60000000-0000-4000-8000-00000000e904'::uuid,
      '60000000-0000-4000-8000-00000000e905'::uuid,
      '60000000-0000-4000-8000-00000000e906'::uuid,
      '60000000-0000-4000-8000-00000000e907'::uuid,
      '60000000-0000-4000-8000-00000000e908'::uuid
    ]::uuid[])[p_team_no]
  else pg_catalog.md5(
    'gde:team:' || p_group_size::text || ':' || p_team_no::text
  )::uuid end;
$$;
grant execute on function pg_temp.gde_case_team_id(integer,integer) to authenticated;

create function pg_temp.gde_seed_order(p_group_size integer)
returns integer[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  bracket_size integer := 1;
  seed_order integer[] := array[1]::integer[];
  next_order integer[];
  seed integer;
begin
  while bracket_size < p_group_size loop
    next_order := array[]::integer[];
    foreach seed in array seed_order loop
      next_order := pg_catalog.array_append(next_order, seed);
      next_order := pg_catalog.array_append(
        next_order, bracket_size * 2 + 1 - seed
      );
    end loop;
    bracket_size := bracket_size * 2;
    seed_order := next_order;
  end loop;
  return seed_order;
end;
$$;
grant execute on function pg_temp.gde_seed_order(integer) to authenticated;

create function pg_temp.gde_core_keys(p_group_size integer)
returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  core_keys text[];
  result text[] := array[]::text[];
  group_no integer;
  core_key text;
begin
  if p_group_size = 4 then
    core_keys := array[
      'wb:r1:m1', 'wb:r1:m2', 'wb:r2:m1', 'lb:r1:m1', 'lb:r2:m1'
    ]::text[];
  elsif p_group_size = 5 then
    core_keys := array[
      'wb:r1:m1', 'wb:r1:m2', 'wb:r1:m3', 'wb:r1:m4',
      'wb:r2:m1', 'wb:r2:m2', 'wb:r3:m1',
      'lb:r1:m1', 'lb:r2:m1', 'lb:r2:m2', 'lb:r3:m1', 'lb:r4:m1'
    ]::text[];
  elsif p_group_size in (6, 8) then
    core_keys := array[
      'wb:r1:m1', 'wb:r1:m2', 'wb:r1:m3', 'wb:r1:m4',
      'wb:r2:m1', 'wb:r2:m2', 'wb:r3:m1',
      'lb:r1:m1', 'lb:r1:m2', 'lb:r2:m1', 'lb:r2:m2',
      'lb:r3:m1', 'lb:r4:m1'
    ]::text[];
  elsif p_group_size = 9 then
    core_keys := array[
      'wb:r1:m1', 'wb:r1:m2', 'wb:r1:m3', 'wb:r1:m4',
      'wb:r1:m5', 'wb:r1:m6', 'wb:r1:m7', 'wb:r1:m8',
      'wb:r2:m1', 'wb:r2:m2', 'wb:r2:m3', 'wb:r2:m4',
      'wb:r3:m1', 'wb:r3:m2', 'wb:r4:m1',
      'lb:r1:m1',
      'lb:r2:m1', 'lb:r2:m2', 'lb:r2:m3', 'lb:r2:m4',
      'lb:r3:m1', 'lb:r3:m2', 'lb:r4:m1', 'lb:r4:m2',
      'lb:r5:m1', 'lb:r6:m1'
    ]::text[];
  else
    return result;
  end if;

  for group_no in 1..2 loop
    foreach core_key in array core_keys loop
      result := pg_catalog.array_append(
        result, pg_catalog.format('gde:g%s:%s', group_no, core_key)
      );
    end loop;
  end loop;
  return result;
end;
$$;
grant execute on function pg_temp.gde_core_keys(integer) to authenticated;

create function pg_temp.gde_case_snapshot(p_group_size integer)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with teams as (
    select team.id, team.team_no
    from public.teams as team
    where team.division_id = pg_temp.gde_case_division_id(p_group_size)
  ), groups as (
    select pg_catalog.jsonb_build_array(
      (select pg_catalog.jsonb_agg(team.id::text order by team.team_no)
       from teams as team where team.team_no <= p_group_size),
      (select pg_catalog.jsonb_agg(team.id::text order by team.team_no)
       from teams as team where team.team_no > p_group_size)
    ) as value
  )
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'kind', 'group_double_elim',
    'method', 'seed',
    'sameUnit', 'separate',
    'groupCount', 2,
    'inputTeamIds', (
      select pg_catalog.jsonb_agg(team.id::text order by team.id::text)
      from teams as team
    ),
    'groups', groups.value,
    'bracketOrders', groups.value
  )
  from groups;
$$;
grant execute on function pg_temp.gde_case_snapshot(integer) to authenticated;

create function pg_temp.gde_case_entries(p_group_size integer)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', team.id,
    'group_no', ((team.team_no - 1) / p_group_size) + 1,
    'seed_in_stage', team.team_no
  ) order by team.team_no), '[]'::jsonb)
  from public.teams as team
  where team.division_id = pg_temp.gde_case_division_id(p_group_size);
$$;
grant execute on function pg_temp.gde_case_entries(integer) to authenticated;

create function pg_temp.gde_case_matches(p_group_size integer)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  group_no integer;
  core_key text;
  match_key text;
  round_no integer;
  match_no integer;
  key_round integer;
  bracket_size integer;
  seed_order integer[];
  seed_a integer;
  seed_b integer;
  team_a uuid;
  team_b uuid;
  result jsonb := '[]'::jsonb;
begin
  bracket_size := 1;
  while bracket_size < p_group_size loop
    bracket_size := bracket_size * 2;
  end loop;
  seed_order := pg_temp.gde_seed_order(p_group_size);

  for group_no in 1..2 loop
    foreach core_key in array pg_temp.gde_core_keys(p_group_size) loop
      -- gde_core_keys already returns prefixed keys for both groups.
      continue when core_key not like pg_catalog.format('gde:g%s:%%', group_no);
      match_key := core_key;
      core_key := pg_catalog.regexp_replace(core_key, '^gde:g[0-9]+:', '');
      team_a := null;
      team_b := null;
      if core_key ~ '^wb:r1:m[1-9][0-9]*$' then
        match_no := (pg_catalog.regexp_match(core_key, ':m([0-9]+)$'))[1]::integer;
        seed_a := seed_order[match_no * 2 - 1];
        seed_b := seed_order[match_no * 2];
        if seed_a <= p_group_size then
          team_a := pg_temp.gde_case_team_id(
            p_group_size, (group_no - 1) * p_group_size + seed_a
          );
        end if;
        if seed_b <= p_group_size then
          team_b := pg_temp.gde_case_team_id(
            p_group_size, (group_no - 1) * p_group_size + seed_b
          );
        end if;
      end if;

      if core_key ~ '^wb:r[1-9][0-9]*:' then
        round_no := (pg_catalog.regexp_match(core_key, '^wb:r([0-9]+):'))[1]::integer;
      else
        key_round := (pg_catalog.regexp_match(core_key, '^lb:r([0-9]+):'))[1]::integer;
        round_no := key_round + 1;
      end if;

      result := result || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'match_key', match_key,
        'round_no', round_no,
        'group_no', group_no,
        'team_a_id', team_a,
        'team_b_id', team_b,
        'court_no', null,
        'scheduled_at', null,
        'exact_time', true,
        'conditional', false,
        'match_no', null
      ));
    end loop;
  end loop;
  return result;
end;
$$;
grant execute on function pg_temp.gde_case_matches(integer) to authenticated;

create function pg_temp.gde_case_matches_with_number(
  p_matches jsonb,
  p_index integer,
  p_match_no jsonb,
  p_placed boolean
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_set(
    pg_catalog.jsonb_set(
      pg_catalog.jsonb_set(
        p_matches,
        array[p_index::text, 'match_no'],
        p_match_no
      ),
      array[p_index::text, 'court_no'],
      case when p_placed then '1'::jsonb else 'null'::jsonb end
    ),
    array[p_index::text, 'scheduled_at'],
    case when p_placed
      then '"2026-09-28T09:00:00+08:00"'::jsonb
      else 'null'::jsonb
    end
  );
$$;

create function pg_temp.gde_case_stage_payload(p_group_size integer)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'stage_id', pg_temp.gde_case_stage_id(p_group_size),
    'matches', pg_temp.gde_case_matches(p_group_size),
    'replace_entries', true,
    'entries', pg_temp.gde_case_entries(p_group_size),
    'draw_snapshot', pg_temp.gde_case_snapshot(p_group_size)
  );
$$;
grant execute on function pg_temp.gde_case_stage_payload(integer) to authenticated;

create function pg_temp.single_stage_payload(p_stage_id uuid)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'stage_id', p_stage_id,
    'matches', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'match_key', 'se:r1:m1', 'round_no', 1, 'group_no', null,
        'team_a_id', null, 'team_b_id', null, 'court_no', null,
        'scheduled_at', null, 'exact_time', true, 'conditional', false,
        'match_no', null
      ),
      pg_catalog.jsonb_build_object(
        'match_key', 'se:r1:m2', 'round_no', 1, 'group_no', null,
        'team_a_id', null, 'team_b_id', null, 'court_no', null,
        'scheduled_at', null, 'exact_time', true, 'conditional', false,
        'match_no', null
      ),
      pg_catalog.jsonb_build_object(
        'match_key', 'se:r2:m1', 'round_no', 2, 'group_no', null,
        'team_a_id', null, 'team_b_id', null, 'court_no', null,
        'scheduled_at', null, 'exact_time', true, 'conditional', false,
        'match_no', null
      )
    ),
    'replace_entries', false,
    'entries', '[]'::jsonb
  );
$$;
grant execute on function pg_temp.single_stage_payload(uuid) to authenticated;

create function pg_temp.gde_all_schedule_payload()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'stages', pg_catalog.jsonb_build_array(
      pg_temp.gde_case_stage_payload(4),
      pg_temp.single_stage_payload('50000000-0000-4000-8000-00000000c903'),
      pg_temp.gde_case_stage_payload(5),
      pg_temp.single_stage_payload('50000000-0000-4000-8000-00000000c904'),
      pg_temp.gde_case_stage_payload(6),
      pg_temp.single_stage_payload('50000000-0000-4000-8000-00000000c905'),
      pg_temp.gde_case_stage_payload(8),
      pg_temp.single_stage_payload('50000000-0000-4000-8000-00000000c906'),
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000c902',
        'matches', '[]'::jsonb,
        'replace_entries', false,
        'entries', '[]'::jsonb
      )
    )
  );
$$;
grant execute on function pg_temp.gde_all_schedule_payload() to authenticated;

create function pg_temp.gde_mutated_schedule_payload(p_case text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  payload jsonb := pg_temp.gde_all_schedule_payload();
  matches jsonb := pg_temp.gde_all_schedule_payload() #> '{stages,0,matches}';
  match_index integer;
  match_row jsonb;
begin
  if p_case = 'missing' then
    matches := matches - 0;
  elsif p_case = 'extra' then
    matches := matches || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'match_key', 'gde:g1:gf:1', 'round_no', 4, 'group_no', 1,
      'team_a_id', null, 'team_b_id', null, 'court_no', null,
      'scheduled_at', null, 'exact_time', true, 'conditional', false,
      'match_no', null
    ));
  elsif p_case = 'duplicate' then
    matches := matches || pg_catalog.jsonb_build_array(matches -> 0);
  elsif p_case in ('wrong_group', 'cross_group_team', 'cross_group_key') then
    select (item.ordinality - 1)::integer, item.value
    into match_index, match_row
    from pg_catalog.jsonb_array_elements(matches) with ordinality as item(value, ordinality)
    where item.value ->> 'match_key' = case
      when p_case in ('wrong_group', 'cross_group_key') then 'gde:g2:wb:r1:m1'
      else 'gde:g1:wb:r1:m1'
    end;
    if p_case = 'wrong_group' then
      match_row := pg_catalog.jsonb_set(match_row, '{group_no}', '1'::jsonb, true);
    elsif p_case = 'cross_group_key' then
      match_row := pg_catalog.jsonb_set(match_row, '{match_key}', '"gde:g1:wb:r1:m3"'::jsonb, true);
      match_row := pg_catalog.jsonb_set(match_row, '{group_no}', '1'::jsonb, true);
    else
      match_row := pg_catalog.jsonb_set(
        match_row, '{team_a_id}',
        pg_catalog.to_jsonb(pg_temp.gde_case_team_id(4, 5)::text), true
      );
    end if;
    matches := pg_catalog.jsonb_set(matches, array[match_index::text], match_row, true);
  elsif p_case = 'snapshot_group_count' then
    payload := pg_catalog.jsonb_set(
      payload, '{stages,0,draw_snapshot,groupCount}', '3'::jsonb, true
    );
  else
    raise exception using errcode = '22023', message = 'unknown_test_case';
  end if;

  if p_case <> 'snapshot_group_count' then
    payload := pg_catalog.jsonb_set(payload, '{stages,0,matches}', matches, true);
  end if;
  return payload;
end;
$$;
grant execute on function pg_temp.gde_mutated_schedule_payload(text) to authenticated;

create function pg_temp.gde_entries(p_swapped boolean)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case when p_swapped then pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e901','group_no',1,'seed_in_stage',1),
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e906','group_no',1,'seed_in_stage',2),
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e903','group_no',1,'seed_in_stage',3),
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e904','group_no',1,'seed_in_stage',4),
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e902','group_no',2,'seed_in_stage',5),
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e905','group_no',2,'seed_in_stage',6),
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e907','group_no',2,'seed_in_stage',7),
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e908','group_no',2,'seed_in_stage',8)
  ) else pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e901','group_no',1,'seed_in_stage',1),
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e902','group_no',1,'seed_in_stage',2),
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e903','group_no',1,'seed_in_stage',3),
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e904','group_no',1,'seed_in_stage',4),
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e905','group_no',2,'seed_in_stage',5),
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e906','group_no',2,'seed_in_stage',6),
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e907','group_no',2,'seed_in_stage',7),
    pg_catalog.jsonb_build_object('team_id','60000000-0000-4000-8000-00000000e908','group_no',2,'seed_in_stage',8)
  ) end;
$$;

create function pg_temp.gde_state()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'revision', tournament.schedule_revision,
    'stages', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', stage.id, 'order', stage.stage_order, 'format', stage.format::text,
        'config', stage.config
      ) order by stage.stage_order)
      from public.stages as stage
      where stage.division_id = '20000000-0000-4000-8000-00000000c911'
    ), '[]'::jsonb),
    'matches', (
      select pg_catalog.count(*) from public.matches as match
      where match.division_id = '20000000-0000-4000-8000-00000000c911'
    ),
    'entries', (
      select pg_catalog.count(*) from public.stage_entries as entry
      where entry.division_id = '20000000-0000-4000-8000-00000000c911'
    ),
    'draws', (
      select pg_catalog.count(*) from public.stage_draws as draw
      where draw.division_id = '20000000-0000-4000-8000-00000000c911'
    ),
    'current_snapshot', (
      select draw.snapshot from public.stage_draws as draw
      where draw.stage_id = '50000000-0000-4000-8000-00000000c901'
        and draw.is_current
    )
  )
  from public.tournaments as tournament
  where tournament.id = '10000000-0000-4000-8000-00000000c901';
$$;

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
        select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user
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
revoke execute on function pg_temp.score_payload(uuid,integer,integer,text) from public;
grant execute on function pg_temp.score_payload(uuid,integer,integer,text) to authenticated;

create function pg_temp.score_remaining(
  p_tournament_id uuid,
  p_stage_id uuid,
  p_owner_id uuid
)
returns integer
language plpgsql
volatile
set search_path = ''
as $$
declare
  target_id uuid;
  revision bigint;
  outcome jsonb;
  applied_count integer := 0;
begin
  loop
    select match.id into target_id
    from public.matches as match
    where match.stage_id = p_stage_id
      and match.status = 'pending'
      and match.team_a_id is not null
      and match.team_b_id is not null
    order by match.round_no, match.group_no, match.match_key
    limit 1;
    exit when target_id is null;

    perform pg_temp.begin_request(p_owner_id);
    select tournament.schedule_revision into revision
    from public.tournaments as tournament
    where tournament.id = p_tournament_id;
    outcome := public.correct_match_score_v1(
      p_tournament_id,
      revision,
      pg_temp.score_payload(target_id, 13, 7, 'done')
    );
    if outcome ->> 'code' <> 'applied' then
      return -1;
    end if;
    applied_count := applied_count + 1;
  end loop;
  return applied_count;
end;
$$;
grant execute on function pg_temp.score_remaining(uuid,uuid,uuid) to authenticated;

create function pg_temp.schedule_match(p_match_key text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'match_key', p_match_key,
    'round_no', 1,
    'group_no', 1,
    'team_a_id', null,
    'team_b_id', null,
    'court_no', null,
    'scheduled_at', null,
    'exact_time', true,
    'conditional', false,
    'match_no', null
  );
$$;
grant execute on function pg_temp.schedule_match(text) to authenticated;

create function pg_temp.duplicate_schedule_payload()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_temp.gde_mutated_schedule_payload('duplicate');
$$;
grant execute on function pg_temp.duplicate_schedule_payload() to authenticated;

create function pg_temp.persist_payload(p_payload jsonb)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select public.persist_tournament_schedule(
    '10000000-0000-4000-8000-00000000c901',
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    p_payload
  );
$$;
grant execute on function pg_temp.persist_payload(jsonb) to authenticated;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000c901', 'gde-owner@example.test'),
  ('00000000-0000-4000-8000-00000000c902', 'gde-intruder@example.test');

insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-00000000c901', '00000000-0000-4000-8000-00000000c901', 'Group DE', 'group-de-test');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('20000000-0000-4000-8000-00000000c911', '10000000-0000-4000-8000-00000000c901', 'Main', 1),
  ('20000000-0000-4000-8000-00000000c912', '10000000-0000-4000-8000-00000000c901', 'Sibling', 2),
  (pg_temp.gde_case_division_id(5), '10000000-0000-4000-8000-00000000c901', 'Five per group', 3),
  (pg_temp.gde_case_division_id(6), '10000000-0000-4000-8000-00000000c901', 'Six per group', 4),
  (pg_temp.gde_case_division_id(8), '10000000-0000-4000-8000-00000000c901', 'Eight per group', 5),
  (pg_temp.gde_case_division_id(9), '10000000-0000-4000-8000-00000000c901', 'Nine per group graph fixture', 6);

insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('60000000-0000-4000-8000-00000000e901', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'A', 1),
  ('60000000-0000-4000-8000-00000000e902', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'B', 2),
  ('60000000-0000-4000-8000-00000000e903', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'C', 3),
  ('60000000-0000-4000-8000-00000000e904', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'D', 4),
  ('60000000-0000-4000-8000-00000000e905', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'E', 5),
  ('60000000-0000-4000-8000-00000000e906', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'F', 6),
  ('60000000-0000-4000-8000-00000000e907', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'G', 7),
  ('60000000-0000-4000-8000-00000000e908', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'H', 8);

insert into public.teams (id, tournament_id, division_id, name, team_no)
select
  pg_temp.gde_case_team_id(case_row.group_size, team_no),
  '10000000-0000-4000-8000-00000000c901',
  pg_temp.gde_case_division_id(case_row.group_size),
  pg_catalog.format('team-%s-%s', case_row.group_size, team_no),
  team_no
from (values (5), (6), (8), (9)) as case_row(group_size)
cross join lateral pg_catalog.generate_series(1, case_row.group_size * 2) as generated(team_no);

insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  (
    '50000000-0000-4000-8000-00000000c901',
    '10000000-0000-4000-8000-00000000c901',
    '20000000-0000-4000-8000-00000000c911',
    1,
    'Old final',
    'swiss',
    '{"format":"swiss","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"advanceCount":null,"roundCount":3}'::jsonb
  ),
  (
    '50000000-0000-4000-8000-00000000c903',
    '10000000-0000-4000-8000-00000000c901',
    '20000000-0000-4000-8000-00000000c911',
    2,
    'Later single-elimination final',
    'single_elim',
    '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"advanceCount":null,"placementScope":4}'::jsonb
  ),
  (
    '50000000-0000-4000-8000-00000000c904',
    '10000000-0000-4000-8000-00000000c901',
    pg_temp.gde_case_division_id(5),
    2,
    'Five-team groups follow-on single elimination',
    'single_elim',
    '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"advanceCount":null,"placementScope":4}'::jsonb
  ),
  (
    '50000000-0000-4000-8000-00000000c905',
    '10000000-0000-4000-8000-00000000c901',
    pg_temp.gde_case_division_id(6),
    2,
    'Six-team groups follow-on single elimination',
    'single_elim',
    '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"advanceCount":null,"placementScope":4}'::jsonb
  ),
  (
    '50000000-0000-4000-8000-00000000c906',
    '10000000-0000-4000-8000-00000000c901',
    pg_temp.gde_case_division_id(8),
    2,
    'Eight-team groups follow-on single elimination',
    'single_elim',
    '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"advanceCount":null,"placementScope":4}'::jsonb
  ),
  (
    '50000000-0000-4000-8000-00000000c902',
    '10000000-0000-4000-8000-00000000c901',
    '20000000-0000-4000-8000-00000000c912',
    1,
    'Sibling final',
    'swiss',
    '{"format":"swiss","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"advanceCount":null,"roundCount":3}'::jsonb
  ),
  (
    pg_temp.gde_case_stage_id(5), '10000000-0000-4000-8000-00000000c901',
    pg_temp.gde_case_division_id(5), 1, 'Five per group', 'swiss',
    '{"format":"swiss","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"advanceCount":null,"roundCount":3}'::jsonb
  ),
  (
    pg_temp.gde_case_stage_id(6), '10000000-0000-4000-8000-00000000c901',
    pg_temp.gde_case_division_id(6), 1, 'Six per group', 'swiss',
    '{"format":"swiss","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"advanceCount":null,"roundCount":3}'::jsonb
  ),
  (
    pg_temp.gde_case_stage_id(8), '10000000-0000-4000-8000-00000000c901',
    pg_temp.gde_case_division_id(8), 1, 'Eight per group', 'swiss',
    '{"format":"swiss","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"advanceCount":null,"roundCount":3}'::jsonb
  );

select ok(
  pg_catalog.has_function_privilege('authenticated', 'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', 'EXECUTE')
  and pg_catalog.has_function_privilege('authenticated', 'public.persist_tournament_schedule(uuid,bigint,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'public.persist_tournament_schedule(uuid,bigint,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.persist_tournament_schedule(uuid,bigint,jsonb)', 'EXECUTE')
  and pg_catalog.has_function_privilege('authenticated', 'public.redraw_stage_v1(uuid,uuid,bigint,text,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'public.redraw_stage_v1(uuid,uuid,bigint,text,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.redraw_stage_v1(uuid,uuid,bigint,text,jsonb)', 'EXECUTE')
  and pg_catalog.has_function_privilege('authenticated', 'public.correct_match_score_v1(uuid,bigint,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'public.correct_match_score_v1(uuid,bigint,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.correct_match_score_v1(uuid,bigint,jsonb)', 'EXECUTE')
  and pg_catalog.has_function_privilege('authenticated', 'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'EXECUTE')
  and pg_catalog.has_function_privilege('authenticated', 'public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)', 'EXECUTE')
  and not exists (
    select 1
    from pg_catalog.unnest(array[
      'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)',
      'public.persist_tournament_schedule(uuid,bigint,jsonb)',
      'public.redraw_stage_v1(uuid,uuid,bigint,text,jsonb)',
      'public.correct_match_score_v1(uuid,bigint,jsonb)',
      'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)',
      'public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)'
    ]::text[]) as signature(name)
    join pg_catalog.pg_proc as procedure on procedure.oid = signature.name::pg_catalog.regprocedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where privilege.grantee = 0 and privilege.privilege_type = 'EXECUTE'
  ),
  'public v1 write RPCs expose EXECUTE only to authenticated'
);

select ok(
  pg_temp.safe_function_shape('public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', 'v', true, true),
  'replace stage plan is VOLATILE SECURITY DEFINER with an empty search_path and exact ACL'
);
select ok(
  pg_temp.safe_function_shape('public.persist_tournament_schedule(uuid,bigint,jsonb)', 'v', true, true),
  'schedule persistence is VOLATILE SECURITY DEFINER with an empty search_path and exact ACL'
);
select ok(
  pg_temp.safe_function_shape('public.redraw_stage_v1(uuid,uuid,bigint,text,jsonb)', 'v', true, true),
  'redraw is VOLATILE SECURITY DEFINER with an empty search_path and exact ACL'
);
select ok(
  pg_temp.safe_function_shape('public.correct_match_score_v1(uuid,bigint,jsonb)', 'v', true, true),
  'score correction is VOLATILE SECURITY DEFINER with an empty search_path and exact ACL'
);
select ok(
  pg_temp.safe_function_shape('public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'v', true, true),
  'structure changes are VOLATILE SECURITY DEFINER with an empty search_path and exact ACL'
);
select ok(
  pg_temp.safe_function_shape('public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)', 'v', true, true),
  'advancement retains VOLATILE SECURITY DEFINER with an empty search_path and exact ACL'
);
select ok(
  not pg_catalog.has_function_privilege('authenticated', 'private.atomic_score_graph_v1(uuid)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'private.atomic_score_graph_v1(uuid)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'private.atomic_score_graph_v1(uuid)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('authenticated', 'private.stage_draw_snapshot_valid_v1(uuid,uuid,jsonb,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'private.stage_draw_snapshot_valid_v1(uuid,uuid,jsonb,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'private.stage_draw_snapshot_valid_v1(uuid,uuid,jsonb,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('authenticated', 'private.group_double_elim_graph_v1(jsonb,jsonb,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'private.group_double_elim_graph_v1(jsonb,jsonb,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'private.group_double_elim_graph_v1(jsonb,jsonb,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('authenticated', 'private.stage_group_double_elim_tie_boundary_valid_v1(jsonb,bigint)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'private.stage_group_double_elim_tie_boundary_valid_v1(jsonb,bigint)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'private.stage_group_double_elim_tie_boundary_valid_v1(jsonb,bigint)', 'EXECUTE'),
  'private graph and draw validators have no external EXECUTE'
);
select ok(
  pg_temp.safe_function_shape('private.atomic_score_graph_v1(uuid)', 's', true, false),
  'the score graph is STABLE SECURITY DEFINER with an empty search_path and owner-only ACL'
);
select ok(
  pg_temp.safe_function_shape('private.stage_structure_change_config_valid_v1(text,jsonb,boolean)', 'i', false, false),
  'the stage config validator is IMMUTABLE INVOKER with an empty search_path and owner-only ACL'
);
select ok(
  pg_temp.safe_function_shape('private.guard_stage_graph_config_v1()', 'v', true, false),
  'the stage graph trigger is VOLATILE SECURITY DEFINER with an empty search_path and owner-only ACL'
);
select ok(
  pg_temp.safe_function_shape('private.stage_draw_output_v1(jsonb)', 'i', false, false)
  and pg_temp.safe_function_shape('private.stage_draw_inputs_v1(jsonb)', 'i', false, false)
  and pg_temp.safe_function_shape('private.stage_draw_stage_eligible_v1(uuid,uuid)', 's', false, false)
  and pg_temp.safe_function_shape('private.stage_draw_snapshot_valid_v1(uuid,uuid,jsonb,jsonb)', 's', false, false),
  'draw helpers retain their immutable/stable invoker attributes, empty search_path, and owner-only ACL'
);
select ok(
  pg_temp.safe_function_shape('private.group_double_elim_graph_v1(jsonb,jsonb,jsonb)', 'i', false, false)
  and pg_temp.safe_function_shape('private.stage_group_double_elim_tie_boundary_valid_v1(jsonb,bigint)', 'i', false, false),
  'the new group graph helpers are IMMUTABLE INVOKER with empty search_path and owner-only ACL'
);

select ok(
  not private.stage_structure_change_config_valid_v1(
    'group_double_elim', pg_temp.gde_config(2, null, 4), true
  ),
  'the config validator rejects GDE as the final stage'
);
select ok(
  not private.stage_structure_change_config_valid_v1(
    'group_double_elim', pg_temp.gde_config(2, null, 4) - 'sameUnit', true
  ),
  'the structure validator rejects an omitted required group setting'
);
select ok(
  private.stage_structure_change_config_valid_v1(
    'group_double_elim',
    pg_catalog.jsonb_set(pg_temp.gde_config(2, 4, 4), '{tieMode}', '"tie"'::jsonb)
      || '{"pairingRule":"avoid-v1"}'::jsonb,
    false
  ),
  'the validator accepts tie-mode bands and the optional receiving pairing rule'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select is(
  pg_temp.call_plan(
    '20000000-0000-4000-8000-00000000c911',
    (select tournament.schedule_revision from public.tournaments as tournament where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    '50000000-0000-4000-8000-00000000c901',
    pg_temp.gde_config(2, 4, 4)
  ) ->> 'code',
  'applied',
  'a valid group double-elimination stage can be saved'
);
reset role;

select is(
  (select stage.config from public.stages as stage where stage.id = '50000000-0000-4000-8000-00000000c901'),
  pg_temp.gde_config(2, 4, 4),
  'the canonical closed config is stored without rewriting its fields'
);
select is(
  (select stage.format::text from public.stages as stage where stage.id = '50000000-0000-4000-8000-00000000c901'),
  'group_double_elim',
  'the stage stores the new enum value'
);

create temporary table gde_plan_before as select pg_temp.gde_state() as state;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select is(pg_temp.call_plan('20000000-0000-4000-8000-00000000c911',(select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000c901'),'50000000-0000-4000-8000-00000000c901',pg_temp.gde_config(2,null,4)-'sameUnit')->>'code','invalid_payload','missing S9c config field is rejected');
select is(pg_temp.call_plan('20000000-0000-4000-8000-00000000c911',(select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000c901'),'50000000-0000-4000-8000-00000000c901',pg_temp.gde_config(2,null,4)||'{"grandFinal":"none"}'::jsonb)->>'code','invalid_payload','the unsupported grandFinal field is rejected');
select is(pg_temp.call_plan('20000000-0000-4000-8000-00000000c911',(select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000c901'),'50000000-0000-4000-8000-00000000c901',pg_temp.gde_config(2,null,4)||'{"unknown":true}'::jsonb)->>'code','invalid_payload','unknown S9c config keys are rejected');
select is(pg_temp.call_plan('20000000-0000-4000-8000-00000000c911',(select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000c901'),'50000000-0000-4000-8000-00000000c901',pg_catalog.jsonb_set(pg_temp.gde_config(2,null,4),'{groupCount}','"2"'::jsonb))->>'code','invalid_payload','groupCount with the wrong JSON type is rejected');
select is(pg_temp.call_plan('20000000-0000-4000-8000-00000000c911',(select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000c901'),'50000000-0000-4000-8000-00000000c901',pg_catalog.jsonb_set(pg_temp.gde_config(2,null,4),'{groupCount}','1'::jsonb))->>'code','invalid_payload','groupCount below the minimum is rejected');
select is(pg_temp.call_plan('20000000-0000-4000-8000-00000000c911',(select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000c901'),'50000000-0000-4000-8000-00000000c901',pg_catalog.jsonb_set(pg_temp.gde_config(2,null,4),'{placementScope}','5'::jsonb))->>'code','invalid_payload','placementScope larger than the smallest group is rejected');
select is(pg_temp.call_plan('20000000-0000-4000-8000-00000000c911',(select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000c901'),'50000000-0000-4000-8000-00000000c901',pg_catalog.jsonb_set(pg_temp.gde_config(2,null,4),'{placementRule}','"legacy"'::jsonb))->>'code','invalid_payload','placementRule other than band is rejected');
select is(pg_temp.call_plan('20000000-0000-4000-8000-00000000c911',(select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000c901'),'50000000-0000-4000-8000-00000000c901',pg_catalog.jsonb_set(pg_temp.gde_config(2,null,4),'{tieMode}','"unknown"'::jsonb))->>'code','invalid_payload','unknown tieMode is rejected');
select is(pg_temp.call_plan('20000000-0000-4000-8000-00000000c911',(select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000c901'),'50000000-0000-4000-8000-00000000c901',pg_temp.gde_config(2,10,4))->>'code','invalid_payload','per-group advancement above placementScope is rejected');
reset role;

select ok(
  private.stage_structure_change_config_valid_v1(
    'group_double_elim', pg_temp.gde_config(2, 4, 4), false
  ),
  'a non-final S9c stage accepts an even total advancement within the per-group scope'
);
select ok(
  not private.stage_structure_change_config_valid_v1(
    'group_double_elim', pg_temp.gde_config(2, 3, 4), false
  ),
  'a non-final S9c stage rejects an advancement total not divisible by groupCount'
);
select ok(
  not private.stage_structure_change_config_valid_v1(
    'group_double_elim', pg_temp.gde_config(2, 10, 4), false
  ),
  'a non-final S9c stage rejects a per-group advance count above placementScope'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select is(
  pg_temp.call_plan(
    '20000000-0000-4000-8000-00000000c911',
    (select tournament.schedule_revision - 1 from public.tournaments as tournament where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    '50000000-0000-4000-8000-00000000c901',
    pg_temp.gde_config(2, null, 4)
  ) ->> 'code',
  'stale_revision',
  'an outdated schedule revision is rejected'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000c902');
set local role authenticated;
select is(
  pg_temp.call_plan(
    '20000000-0000-4000-8000-00000000c911',
    (select tournament.schedule_revision from public.tournaments as tournament where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    '50000000-0000-4000-8000-00000000c901',
    pg_temp.gde_config(2, null, 4)
  ) ->> 'code',
  'not_owner',
  'an authenticated non-owner cannot save the stage plan'
);
select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
select is(
  -- The GDE config is validated against the division's team count before the
  -- stage/division check, so use a sibling division that has enough teams.
  pg_temp.call_plan(
    pg_temp.gde_case_division_id(8),
    (select tournament.schedule_revision from public.tournaments as tournament where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    '50000000-0000-4000-8000-00000000c901',
    pg_temp.gde_config(2, null, 4)
  ) ->> 'code',
  'wrong_division',
  'a stage id from another division is rejected'
);
reset role;

select is(
  pg_temp.gde_state(),
  (select before_call.state from pg_temp.gde_plan_before as before_call),
  'rejected plans leave the config, rows, and schedule revision unchanged'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select is(
  pg_temp.call_plan(
    pg_temp.gde_case_division_id(5),
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    pg_temp.gde_case_stage_id(5), pg_temp.gde_config(2, null, 2)
  ) ->> 'code',
  'applied',
  'a five-team-per-group GDE stage plan is accepted'
);
select is(
  pg_temp.call_plan(
    pg_temp.gde_case_division_id(6),
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    pg_temp.gde_case_stage_id(6), pg_temp.gde_config(2, null, 2)
  ) ->> 'code',
  'applied',
  'a six-team-per-group GDE stage plan is accepted'
);
select is(
  pg_temp.call_plan(
    pg_temp.gde_case_division_id(8),
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    pg_temp.gde_case_stage_id(8), pg_temp.gde_config(2, null, 2)
  ) ->> 'code',
  'applied',
  'an eight-team-per-group GDE stage plan is accepted'
);

select is(
  pg_temp.persist_payload(pg_temp.gde_all_schedule_payload()) ->> 'ok',
  'true',
  'schedule persistence writes complete GDE graphs and snapshots for 4, 5, 6, and 8 teams per group'
);
select is(
  (
    select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(
      case_row.group_size,
      (select pg_catalog.count(*) from public.matches as match
       where match.stage_id = pg_temp.gde_case_stage_id(case_row.group_size)),
      (select pg_catalog.count(*) from public.stage_entries as entry
       where entry.stage_id = pg_temp.gde_case_stage_id(case_row.group_size)),
      (select pg_catalog.count(*) from public.stage_draws as draw
       where draw.stage_id = pg_temp.gde_case_stage_id(case_row.group_size)
         and draw.is_current),
      (select draw.snapshot = pg_temp.gde_case_snapshot(case_row.group_size)
       from public.stage_draws as draw
       where draw.stage_id = pg_temp.gde_case_stage_id(case_row.group_size)
         and draw.is_current)
    ) order by case_row.group_size)
    from (values (4), (5), (6), (8)) as case_row(group_size)
  ),
  '[[4,10,8,1,true],[5,24,10,1,true],[6,26,12,1,true],[8,26,16,1,true]]'::jsonb,
  'each GDE case stores its full match set, entrants, and exact current draw snapshot'
);

-- Direct private-helper checks run as the migration owner.
reset role;
select ok(
  private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000c901',
    '50000000-0000-4000-8000-00000000c901',
    pg_temp.gde_snapshot(false),
    pg_temp.gde_entries(false)
  ),
  'a saved group and per-group bracket order validate against the entrants'
);
select ok(
  not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000c901',
    '50000000-0000-4000-8000-00000000c901',
    pg_temp.gde_snapshot(false) - 'kind',
    pg_temp.gde_entries(false)
  ),
  'a snapshot missing the required kind is rejected'
);
select ok(
  not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000c901',
    '50000000-0000-4000-8000-00000000c901',
    pg_catalog.jsonb_set(
      pg_temp.gde_snapshot(false),
      '{bracketOrders,0,3}',
      '"60000000-0000-4000-8000-00000000e906"'::jsonb
    ),
    pg_temp.gde_entries(false)
  ),
  'a bracket order that crosses its saved group boundary is rejected'
);
select is(
  private.group_double_elim_graph_v1(
    -- GDE cannot be the final stage, so the graph config carries advancement.
    pg_temp.gde_config(2, 4, 2),
    pg_temp.gde_case_snapshot(9),
    pg_temp.gde_case_matches(9)
  ) -> 'ok',
  'true'::jsonb,
  'the graph accepts the TypeScript bye-pruned first round for nine-team groups'
);
select is(
  private.group_double_elim_graph_v1(
    pg_temp.gde_config(2, 4, 2),
    pg_temp.gde_case_snapshot(9),
    pg_temp.gde_case_matches_with_number(
      pg_temp.gde_case_matches(9), 1, '1'::jsonb, true
    )
  ) -> 'ok',
  'true'::jsonb,
  'the graph accepts a placed 10-key match with a positive integer number'
);
select is(
  private.group_double_elim_graph_v1(
    pg_temp.gde_config(2, 4, 2),
    pg_temp.gde_case_snapshot(9),
    (
      select pg_catalog.jsonb_agg(item.value - 'match_no' order by item.ordinality)
      from pg_catalog.jsonb_array_elements(pg_temp.gde_case_matches(9))
        with ordinality as item(value, ordinality)
    )
  ) -> 'ok',
  'true'::jsonb,
  'the graph retains its exact legacy 9-key match form'
);
select is(
  private.group_double_elim_graph_v1(
    pg_temp.gde_config(2, 4, 2),
    pg_temp.gde_case_snapshot(9),
    pg_temp.gde_case_matches_with_number(
      pg_temp.gde_case_matches(9), 1, '"not-a-number"'::jsonb, true
    )
  ) -> 'ok',
  'false'::jsonb,
  'the graph rejects a non-numeric string match_no'
);
select is(
  private.group_double_elim_graph_v1(
    pg_temp.gde_config(2, 4, 2),
    pg_temp.gde_case_snapshot(9),
    pg_temp.gde_case_matches_with_number(
      pg_temp.gde_case_matches(9), 1, '0'::jsonb, true
    )
  ) -> 'ok',
  'false'::jsonb,
  'the graph rejects a placed match with a non-positive number'
);
select is(
  private.group_double_elim_graph_v1(
    pg_temp.gde_config(2, 4, 2),
    pg_temp.gde_case_snapshot(9),
    pg_temp.gde_case_matches_with_number(
      pg_temp.gde_case_matches(9), 1, '1.5'::jsonb, true
    )
  ) -> 'ok',
  'false'::jsonb,
  'the graph rejects a fractional match number'
);
select is(
  private.group_double_elim_graph_v1(
    pg_temp.gde_config(2, 4, 2),
    pg_temp.gde_case_snapshot(9),
    pg_temp.gde_case_matches_with_number(
      pg_temp.gde_case_matches(9), 1, '2147483648'::jsonb, true
    )
  ) -> 'ok',
  'false'::jsonb,
  'the graph rejects a number outside the integer column range'
);
select is(
  private.group_double_elim_graph_v1(
    pg_temp.gde_config(2, 4, 2),
    pg_temp.gde_case_snapshot(9),
    pg_temp.gde_case_matches_with_number(
      pg_temp.gde_case_matches(9), 1, '1'::jsonb, false
    )
  ) -> 'ok',
  'false'::jsonb,
  'the graph rejects a number on a match without court or time placement'
);
select is(
  private.group_double_elim_graph_v1(
    pg_temp.gde_config(2, 4, 2),
    pg_temp.gde_case_snapshot(9),
    pg_temp.gde_case_matches_with_number(
      pg_temp.gde_case_matches_with_number(
        pg_temp.gde_case_matches(9), 1, '1'::jsonb, true
      ),
      8, '1'::jsonb, true
    )
  ) -> 'ok',
  'false'::jsonb,
  'the graph rejects duplicate positive match numbers'
);
select is(
  private.group_double_elim_graph_v1(
    pg_temp.gde_config(2, 4, 2),
    pg_temp.gde_case_snapshot(9),
    pg_catalog.jsonb_set(
      pg_temp.gde_case_matches(9) #- '{1,conditional}',
      '{1,unexpected}', 'true'::jsonb, true
    )
  ) -> 'ok',
  'false'::jsonb,
  'the graph rejects an unknown key replacing a required 10-key field'
);
select is(
  private.group_double_elim_graph_v1(
    -- GDE cannot be the final stage, so the graph config carries advancement.
    pg_temp.gde_config(2, 4, 2),
    pg_temp.gde_case_snapshot(9),
    pg_temp.gde_case_matches(9) || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'match_key', 'gde:g1:lb:r1:m2', 'group_no', 1,
        'team_a_id', null, 'team_b_id', null
      )
    )
  ) -> 'ok',
  'false'::jsonb,
  'the graph rejects an LB match whose two sources are bye walkovers'
);

create temporary table gde_duplicate_before as select pg_temp.gde_state() as state;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select is(
  pg_temp.persist_payload(pg_temp.duplicate_schedule_payload()),
  '{"ok":false,"code":"invalid_payload"}'::jsonb,
  'schedule persistence rejects duplicate group double-elimination match keys'
);
select is(
  pg_temp.persist_payload(pg_temp.gde_mutated_schedule_payload('missing')) ->> 'code',
  'invalid_payload',
  'schedule persistence rejects a missing generated match'
);
select is(
  pg_temp.persist_payload(pg_temp.gde_mutated_schedule_payload('extra')) ->> 'code',
  'invalid_payload',
  'schedule persistence rejects an extra match outside the generated graph'
);
select is(
  pg_temp.persist_payload(pg_temp.gde_mutated_schedule_payload('wrong_group')) ->> 'code',
  'invalid_payload',
  'schedule persistence rejects a match whose group number disagrees with its key'
);
select is(
  pg_temp.persist_payload(pg_temp.gde_mutated_schedule_payload('cross_group_key')) ->> 'code',
  'invalid_payload',
  'schedule persistence rejects a group-two match moved into the group-one key namespace'
);
select is(
  pg_temp.persist_payload(pg_temp.gde_mutated_schedule_payload('cross_group_team')) ->> 'code',
  'invalid_payload',
  'schedule persistence rejects a first-round participant from another saved group'
);
select is(
  pg_temp.persist_payload(pg_temp.gde_mutated_schedule_payload('snapshot_group_count')) ->> 'code',
  'invalid_payload',
  'schedule persistence rejects a snapshot whose group count differs from the stage'
);
reset role;
select is(
  pg_temp.gde_state(),
  (select before_call.state from pg_temp.gde_duplicate_before as before_call),
  'duplicate-key rejection leaves the saved draw, match, and revision unchanged'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select is(
  public.redraw_stage_v1(
    '10000000-0000-4000-8000-00000000c901',
    '50000000-0000-4000-8000-00000000c901',
    (select tournament.schedule_revision from public.tournaments as tournament where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    'S9c redraw test',
    pg_temp.gde_snapshot(true)
  ) ->> 'code',
  'redrawn',
  'redraw accepts a new saved group layout with the same input teams'
);
reset role;
select is(
  (select pg_catalog.jsonb_build_object(
    'versions', pg_catalog.jsonb_agg(draw.version order by draw.version),
    'current_count', pg_catalog.count(*) filter (where draw.is_current),
    'current_version', pg_catalog.max(draw.version) filter (where draw.is_current)
  ) from public.stage_draws as draw where draw.stage_id = '50000000-0000-4000-8000-00000000c901'),
  '{"versions":[1,2],"current_count":1,"current_version":2}'::jsonb,
  'redraw retains history and atomically advances the current draw version'
);
select is(
  (select pg_catalog.jsonb_build_object(
    'matches', (select pg_catalog.count(*) from public.matches as match where match.stage_id = '50000000-0000-4000-8000-00000000c901'),
    'entries', (select pg_catalog.count(*) from public.stage_entries as entry where entry.stage_id = '50000000-0000-4000-8000-00000000c901'),
    'groups', draw.snapshot -> 'groups'
  ) from public.stage_draws as draw where draw.stage_id = '50000000-0000-4000-8000-00000000c901' and draw.is_current),
  pg_catalog.jsonb_build_object(
    'matches', 0,
    'entries', 0,
    'groups', pg_temp.gde_snapshot(true) -> 'groups'
  ),
  'redraw clears the stale graph and entrant assignments and stores the new groups'
);

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
  score_a, score_b, status
) values (
  '70000000-0000-4000-8000-00000000c905',
  '10000000-0000-4000-8000-00000000c901',
  '20000000-0000-4000-8000-00000000c911',
  '50000000-0000-4000-8000-00000000c901',
  'gde:g1:wb:r1:m1', 1, 1, 13, 7, 'done'
);
select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select is(
  public.redraw_stage_v1(
    '10000000-0000-4000-8000-00000000c901',
    '50000000-0000-4000-8000-00000000c901',
    (select tournament.schedule_revision from public.tournaments as tournament where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    'S9c scored redraw test',
    pg_temp.gde_snapshot(false)
  ) ->> 'code',
  'affected_results',
  'redraw is blocked when a group match already has a result'
);
reset role;
delete from public.matches where id = '70000000-0000-4000-8000-00000000c905';

select throws_ok(
  $$ update public.stages
     set config = pg_catalog.jsonb_set(config, '{groupCount}', '3'::jsonb)
     where id = '50000000-0000-4000-8000-00000000c901' $$,
  '55000',
  'stage_graph_locked',
  'a saved S9c draw locks group-count changes'
);
select throws_ok(
  $$ update public.stages
     set config = pg_catalog.jsonb_set(config, '{placementScope}', '3'::jsonb)
     where id = '50000000-0000-4000-8000-00000000c901' $$,
  '55000',
  'stage_graph_locked',
  'a saved S9c draw locks placement-scope changes'
);
-- Restore test data if either expected guard assertion fails.
set local session_replication_role = replica;
update public.stages
set config = pg_temp.gde_config(2, 4, 4)
where id = '50000000-0000-4000-8000-00000000c901';
set local session_replication_role = origin;

-- The main stage is redrawn above and now receives the scored, swapped-group
-- fixture used to exercise every round in both groups.
insert into public.stage_entries (
  tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
)
select
  '10000000-0000-4000-8000-00000000c901',
  '20000000-0000-4000-8000-00000000c911',
  '50000000-0000-4000-8000-00000000c901',
  (entry.value ->> 'team_id')::uuid,
  (entry.value ->> 'group_no')::integer,
  (entry.value ->> 'seed_in_stage')::integer
from pg_catalog.jsonb_array_elements(pg_temp.gde_entries(true)) as entry(value);

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, status
) values
  ('70000000-0000-4000-8000-00000000c910','10000000-0000-4000-8000-00000000c901','20000000-0000-4000-8000-00000000c911','50000000-0000-4000-8000-00000000c901','gde:g1:wb:r1:m1',1,1,'60000000-0000-4000-8000-00000000e901','60000000-0000-4000-8000-00000000e904','pending'),
  ('70000000-0000-4000-8000-00000000c911','10000000-0000-4000-8000-00000000c901','20000000-0000-4000-8000-00000000c911','50000000-0000-4000-8000-00000000c901','gde:g1:wb:r1:m2',1,1,'60000000-0000-4000-8000-00000000e906','60000000-0000-4000-8000-00000000e903','pending'),
  ('70000000-0000-4000-8000-00000000c912','10000000-0000-4000-8000-00000000c901','20000000-0000-4000-8000-00000000c911','50000000-0000-4000-8000-00000000c901','gde:g1:wb:r2:m1',2,1,null,null,'pending'),
  ('70000000-0000-4000-8000-00000000c913','10000000-0000-4000-8000-00000000c901','20000000-0000-4000-8000-00000000c911','50000000-0000-4000-8000-00000000c901','gde:g1:lb:r1:m1',2,1,null,null,'pending'),
  ('70000000-0000-4000-8000-00000000c914','10000000-0000-4000-8000-00000000c901','20000000-0000-4000-8000-00000000c911','50000000-0000-4000-8000-00000000c901','gde:g1:lb:r2:m1',3,1,null,null,'pending'),
  ('70000000-0000-4000-8000-00000000c915','10000000-0000-4000-8000-00000000c901','20000000-0000-4000-8000-00000000c911','50000000-0000-4000-8000-00000000c901','gde:g2:wb:r1:m1',1,2,'60000000-0000-4000-8000-00000000e902','60000000-0000-4000-8000-00000000e908','pending'),
  ('70000000-0000-4000-8000-00000000c916','10000000-0000-4000-8000-00000000c901','20000000-0000-4000-8000-00000000c911','50000000-0000-4000-8000-00000000c901','gde:g2:wb:r1:m2',1,2,'60000000-0000-4000-8000-00000000e905','60000000-0000-4000-8000-00000000e907','pending'),
  ('70000000-0000-4000-8000-00000000c917','10000000-0000-4000-8000-00000000c901','20000000-0000-4000-8000-00000000c911','50000000-0000-4000-8000-00000000c901','gde:g2:wb:r2:m1',2,2,null,null,'pending'),
  ('70000000-0000-4000-8000-00000000c918','10000000-0000-4000-8000-00000000c901','20000000-0000-4000-8000-00000000c911','50000000-0000-4000-8000-00000000c901','gde:g2:lb:r1:m1',2,2,null,null,'pending'),
  ('70000000-0000-4000-8000-00000000c919','10000000-0000-4000-8000-00000000c901','20000000-0000-4000-8000-00000000c911','50000000-0000-4000-8000-00000000c901','gde:g2:lb:r2:m1',3,2,null,null,'pending');

set local session_replication_role = replica;
update public.tournaments
set published_at = pg_catalog.now(), is_public = true
where id = '10000000-0000-4000-8000-00000000c901';
set local session_replication_role = origin;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select throws_ok(
  $$ select public.change_stage_structure(
       '10000000-0000-4000-8000-00000000c901',
       '20000000-0000-4000-8000-00000000c911',
       '50000000-0000-4000-8000-00000000c901',
       (select tournament.schedule_revision from public.tournaments as tournament
        where tournament.id = '10000000-0000-4000-8000-00000000c901'),
       pg_catalog.jsonb_build_object('format', 'group_double_elim', 'config',
         pg_catalog.jsonb_set(pg_temp.gde_config(2, null, 4), '{groupCount}', '3'::jsonb))
     ) $$,
  '55000', 'tournament_published',
  'publishing blocks a group-count structure change'
);
select throws_ok(
  $$ select public.change_stage_structure(
       '10000000-0000-4000-8000-00000000c901',
       '20000000-0000-4000-8000-00000000c911',
       '50000000-0000-4000-8000-00000000c901',
       (select tournament.schedule_revision from public.tournaments as tournament
        where tournament.id = '10000000-0000-4000-8000-00000000c901'),
       pg_catalog.jsonb_build_object('format', 'group_double_elim', 'config',
         pg_catalog.jsonb_set(pg_temp.gde_config(2, null, 4), '{placementScope}', '3'::jsonb))
     ) $$,
  '55000', 'tournament_published',
  'publishing blocks a placement-scope structure change'
);
reset role;

select is(
  private.atomic_score_graph_v1(pg_temp.gde_case_stage_id(5)) -> 'ok',
  'true'::jsonb,
  'the five-team-per-group score graph accepts saved byes and their pruned feeds'
);
select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000c901',
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    pg_temp.score_payload(
      (select match.id from public.matches as match
       where match.stage_id = pg_temp.gde_case_stage_id(5)
         and match.match_key = 'gde:g1:wb:r1:m2'),
      13, 7, 'done'
    )
  ) ->> 'code',
  'applied',
  'score correction in a five-team group accepts a match beside a first-round bye'
);
select is(
  (
    select pg_catalog.jsonb_build_array(
      target.status::text, target.score_a,
      next_match.team_a_id, next_match.team_b_id
    )
    from public.matches as target
    join public.matches as next_match
      on next_match.stage_id = target.stage_id
     and next_match.match_key = 'gde:g1:wb:r2:m1'
    where target.stage_id = pg_temp.gde_case_stage_id(5)
      and target.match_key = 'gde:g1:wb:r1:m2'
  ),
  pg_catalog.jsonb_build_array(
    'done', 13, pg_temp.gde_case_team_id(5, 1), pg_temp.gde_case_team_id(5, 4)
  ),
  'score propagation advances the bye seed and the corrected winner into the next round'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000c901',
    (select tournament.schedule_revision from public.tournaments as tournament where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    pg_temp.score_payload('70000000-0000-4000-8000-00000000c910', 13, 7, 'done')
  ) ->> 'code',
  'applied',
  'a first-round group match accepts its initial score'
);
-- Each RPC call is its own request; clear the per-transaction revision marker.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000c901',
    (select tournament.schedule_revision from public.tournaments as tournament where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    pg_temp.score_payload('70000000-0000-4000-8000-00000000c910', 13, 6, 'done')
  ) ->> 'code',
  'applied',
  'a completed group match accepts a same-winner score correction'
);
select is(
  (select pg_catalog.jsonb_build_array(match.score_a, match.score_b)
   from public.matches as match where match.id = '70000000-0000-4000-8000-00000000c910'),
  '[13,6]'::jsonb,
  'the corrected score is persisted'
);
select is(
  pg_temp.score_remaining(
    '10000000-0000-4000-8000-00000000c901',
    '50000000-0000-4000-8000-00000000c901',
    '00000000-0000-4000-8000-00000000c901'
  ),
  9,
  'scores propagate through every remaining round in both groups'
);
reset role;
select is(
  (select pg_catalog.jsonb_build_object(
    'done', pg_catalog.count(*) filter (where match.status = 'done'),
    'groups', pg_catalog.count(distinct match.group_no)
  ) from public.matches as match where match.stage_id = '50000000-0000-4000-8000-00000000c901'),
  '{"done":10,"groups":2}'::jsonb,
  'every group match in every 4-team round is scored'
);

reset role;
set local session_replication_role = replica;
update public.tournaments
set published_at = null, is_public = false
where id = '10000000-0000-4000-8000-00000000c901';
set local session_replication_role = origin;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select is(
  public.change_stage_structure(
    '10000000-0000-4000-8000-00000000c901',
    '20000000-0000-4000-8000-00000000c911',
    '50000000-0000-4000-8000-00000000c901',
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    pg_catalog.jsonb_build_object('format', 'group_double_elim', 'config',
      pg_catalog.jsonb_set(pg_temp.gde_config(2, null, 4), '{groupCount}', '3'::jsonb))
  ) ->> 'code',
  'event_started',
  'recorded results block a group-count structure change'
);
select is(
  public.change_stage_structure(
    '10000000-0000-4000-8000-00000000c901',
    '20000000-0000-4000-8000-00000000c911',
    '50000000-0000-4000-8000-00000000c901',
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    pg_catalog.jsonb_build_object('format', 'group_double_elim', 'config',
      pg_catalog.jsonb_set(pg_temp.gde_config(2, null, 4), '{placementScope}', '3'::jsonb))
  ) ->> 'code',
  'event_started',
  'recorded results block a placement-scope structure change'
);
reset role;

set local session_replication_role = replica;
update public.tournaments
set published_at = pg_catalog.now(), is_public = true
where id = '10000000-0000-4000-8000-00000000c901';
update public.matches
set status = 'playing'
where stage_id = '50000000-0000-4000-8000-00000000c901'
  and match_key = 'gde:g1:wb:r2:m1';
set local session_replication_role = origin;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000c901',
    (select tournament.schedule_revision from public.tournaments as tournament where tournament.id = '10000000-0000-4000-8000-00000000c901'),
    pg_temp.score_payload('70000000-0000-4000-8000-00000000c910', 7, 13, 'done')
  ) ->> 'code',
  'blocked_dependency',
  'an upstream score flip is blocked after a downstream match has started'
);
reset role;
select is(
  (select pg_catalog.jsonb_build_array(source.score_a, source.score_b, downstream.status)
   from public.matches as source
   cross join public.matches as downstream
   where source.id = '70000000-0000-4000-8000-00000000c910'
     and downstream.stage_id = source.stage_id
     and downstream.match_key = 'gde:g1:wb:r2:m1'),
  '[13,6,"playing"]'::jsonb,
  'a blocked correction leaves the source score and started downstream state unchanged'
);

select is(
  private.atomic_score_graph_v1('50000000-0000-4000-8000-00000000c901') -> 'ok',
  'true'::jsonb,
  'the saved two-group graph matches the exact key set and group assignment'
);
create temporary table gde_matches_before_corruption as
select * from public.matches where stage_id = '50000000-0000-4000-8000-00000000c901';

delete from public.matches
where stage_id = '50000000-0000-4000-8000-00000000c901'
  and match_key = 'gde:g2:lb:r2:m1';
select is(
  private.atomic_score_graph_v1('50000000-0000-4000-8000-00000000c901') -> 'ok',
  'false'::jsonb,
  'a missing generated group match is rejected'
);
insert into public.matches
select * from pg_temp.gde_matches_before_corruption
where match_key = 'gde:g2:lb:r2:m1';

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, group_no, status
) values (
  '70000000-0000-4000-8000-00000000c920',
  '10000000-0000-4000-8000-00000000c901',
  '20000000-0000-4000-8000-00000000c911',
  '50000000-0000-4000-8000-00000000c901',
  'gde:g1:gf:1', 4, 1, 'pending'
);
select is(
  private.atomic_score_graph_v1('50000000-0000-4000-8000-00000000c901') -> 'ok',
  'false'::jsonb,
  'an extra grand-final key outside the closed S9c grammar is rejected'
);
delete from public.matches where id = '70000000-0000-4000-8000-00000000c920';

update public.matches
set group_no = 2
where stage_id = '50000000-0000-4000-8000-00000000c901'
  and match_key = 'gde:g1:wb:r1:m1';
select is(
  private.atomic_score_graph_v1('50000000-0000-4000-8000-00000000c901') -> 'ok',
  'false'::jsonb,
  'a namespaced key whose group_no disagrees with its group is rejected'
);
update public.matches
set group_no = 1
where stage_id = '50000000-0000-4000-8000-00000000c901'
  and match_key = 'gde:g1:wb:r1:m1';

select * from finish();
rollback;
