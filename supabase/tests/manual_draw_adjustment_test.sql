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
    pg_catalog.jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text,
    true
  );
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  perform pg_catalog.set_config('private.s9a_failpoint', '', true);
end;
$$;
grant execute on function pg_temp.begin_request(uuid) to authenticated;

create function pg_temp.mark_snapshot(p_snapshot jsonb, p_marker text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_marker
    when 'true' then p_snapshot || '{"adjusted":true}'::jsonb
    when 'false' then p_snapshot || '{"adjusted":false}'::jsonb
    when 'null' then p_snapshot || '{"adjusted":null}'::jsonb
    when 'string' then p_snapshot || '{"adjusted":"true"}'::jsonb
    when 'unknown' then p_snapshot || '{"unknownKey":true}'::jsonb
    when 'absent' then p_snapshot
    else null
  end
$$;
grant execute on function pg_temp.mark_snapshot(jsonb,text) to authenticated;

create function pg_temp.group_snapshot(p_variant text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'kind', 'groups',
    'method', 'random',
    'sameUnit', 'separate',
    'groupCount', 2,
    'inputTeamIds', case when p_variant = 'input_changed'
      then pg_catalog.jsonb_build_array(
        '60000000-0000-4000-8000-00000000d001',
        '60000000-0000-4000-8000-00000000d002',
        '60000000-0000-4000-8000-00000000d003',
        '60000000-0000-4000-8000-00000000d004',
        '60000000-0000-4000-8000-00000000d099'
      )
      else pg_catalog.jsonb_build_array(
        '60000000-0000-4000-8000-00000000d001',
        '60000000-0000-4000-8000-00000000d002',
        '60000000-0000-4000-8000-00000000d003',
        '60000000-0000-4000-8000-00000000d004',
        '60000000-0000-4000-8000-00000000d005'
      )
    end,
    'groups', case p_variant
      when 'swap' then pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000d001',
          '60000000-0000-4000-8000-00000000d003'
        ),
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000d002',
          '60000000-0000-4000-8000-00000000d004',
          '60000000-0000-4000-8000-00000000d005'
        )
      )
      when 'swap_reshaped' then pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000d001',
          '60000000-0000-4000-8000-00000000d004',
          '60000000-0000-4000-8000-00000000d003'
        ),
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000d002',
          '60000000-0000-4000-8000-00000000d005'
        )
      )
      when 'reshape' then pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000d001',
          '60000000-0000-4000-8000-00000000d002',
          '60000000-0000-4000-8000-00000000d003'
        ),
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000d004',
          '60000000-0000-4000-8000-00000000d005'
        )
      )
      else pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000d001',
          '60000000-0000-4000-8000-00000000d002'
        ),
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000d003',
          '60000000-0000-4000-8000-00000000d004',
          '60000000-0000-4000-8000-00000000d005'
        )
      )
    end
  );
$$;
grant execute on function pg_temp.group_snapshot(text) to authenticated;

create function pg_temp.bracket_snapshot(p_variant text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'kind', 'bracket',
    'inputTeamIds', pg_catalog.jsonb_build_array(
      '60000000-0000-4000-8000-00000000d001',
      '60000000-0000-4000-8000-00000000d003'
    ),
    'order', case p_variant
      when 'swapped' then pg_catalog.jsonb_build_array(
        '60000000-0000-4000-8000-00000000d003',
        '60000000-0000-4000-8000-00000000d001'
      )
      when 'short' then pg_catalog.jsonb_build_array(
        '60000000-0000-4000-8000-00000000d001'
      )
      else pg_catalog.jsonb_build_array(
        '60000000-0000-4000-8000-00000000d001',
        '60000000-0000-4000-8000-00000000d003'
      )
    end
  );
$$;
grant execute on function pg_temp.bracket_snapshot(text) to authenticated;

create function pg_temp.match_json(
  p_key text,
  p_round_no integer,
  p_group_no integer,
  p_team_a text,
  p_team_b text
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'match_key', p_key,
    'round_no', p_round_no,
    'group_no', p_group_no,
    'team_a_id', p_team_a,
    'team_b_id', p_team_b,
    'court_no', null,
    'scheduled_at', null,
    'exact_time', true,
    'conditional', false,
    'match_no', null
  )
$$;
grant execute on function pg_temp.match_json(text,integer,integer,text,text)
  to authenticated;

create function pg_temp.group_entries(p_snapshot jsonb)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with members as (
    select
      group_row.ordinality::integer as group_no,
      member.ordinality::integer as member_no,
      member.value as team_id
    from pg_catalog.jsonb_array_elements(p_snapshot -> 'groups')
      with ordinality as group_row(value, ordinality)
    cross join lateral pg_catalog.jsonb_array_elements(group_row.value)
      with ordinality as member(value, ordinality)
  ), seeded as (
    select members.*,
      pg_catalog.row_number() over (order by group_no, member_no)::integer as seed_no
    from members
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', seeded.team_id,
    'group_no', seeded.group_no,
    'seed_in_stage', seeded.seed_no
  ) order by seeded.group_no, seeded.member_no), '[]'::jsonb)
  from seeded
$$;
grant execute on function pg_temp.group_entries(jsonb) to authenticated;

create function pg_temp.group_matches(p_snapshot jsonb)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(pg_temp.match_json(
    'rr:g' || group_row.ordinality::text || ':r' || member.ordinality::text || ':m1',
    member.ordinality::integer,
    group_row.ordinality::integer,
    member.value #>> '{}',
    (group_row.value -> (member.ordinality::integer %
      pg_catalog.jsonb_array_length(group_row.value))) #>> '{}'
  ) order by group_row.ordinality, member.ordinality), '[]'::jsonb)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'groups')
    with ordinality as group_row(value, ordinality)
  cross join lateral pg_catalog.jsonb_array_elements(group_row.value)
    with ordinality as member(value, ordinality)
$$;
grant execute on function pg_temp.group_matches(jsonb) to authenticated;

create function pg_temp.bracket_entries(p_snapshot jsonb)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', member.value,
    'group_no', null,
    'seed_in_stage', member.ordinality
  ) order by member.ordinality), '[]'::jsonb)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'order')
    with ordinality as member(value, ordinality)
$$;
grant execute on function pg_temp.bracket_entries(jsonb) to authenticated;

create function pg_temp.bracket_matches(p_snapshot jsonb)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_array(pg_temp.match_json(
    'se:r1:m1', 1, null,
    p_snapshot -> 'order' ->> 0,
    p_snapshot -> 'order' ->> 1
  ))
$$;
grant execute on function pg_temp.bracket_matches(jsonb) to authenticated;

create function pg_temp.main_payload(
  p_groups_snapshot jsonb,
  p_bracket_snapshot jsonb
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
        'stage_id', '50000000-0000-4000-8000-00000000d001',
        'matches', pg_temp.group_matches(p_groups_snapshot),
        'replace_entries', true,
        'entries', pg_temp.group_entries(p_groups_snapshot),
        'draw_snapshot', p_groups_snapshot
      ),
      case when p_bracket_snapshot is null then pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000d002',
        'matches', pg_catalog.jsonb_build_array(pg_temp.match_json(
          'se:r1:m1', 1, null, null, null
        )),
        'replace_entries', false,
        'entries', '[]'::jsonb
      ) else pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000d002',
        'matches', pg_temp.bracket_matches(p_bracket_snapshot),
        'replace_entries', true,
        'entries', pg_temp.bracket_entries(p_bracket_snapshot),
        'draw_snapshot', p_bracket_snapshot
      ) end
    )
  )
$$;
grant execute on function pg_temp.main_payload(jsonb,jsonb) to authenticated;

create function pg_temp.advancement_source_snapshot()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'kind', 'groups',
    'method', 'random',
    'sameUnit', 'separate',
    'groupCount', 2,
    'inputTeamIds', pg_catalog.jsonb_build_array(
      '60000000-0000-4000-8000-00000000e801',
      '60000000-0000-4000-8000-00000000e802',
      '60000000-0000-4000-8000-00000000e803',
      '60000000-0000-4000-8000-00000000e804'
    ),
    'groups', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_array(
        '60000000-0000-4000-8000-00000000e801',
        '60000000-0000-4000-8000-00000000e802'
      ),
      pg_catalog.jsonb_build_array(
        '60000000-0000-4000-8000-00000000e803',
        '60000000-0000-4000-8000-00000000e804'
      )
    )
  )
$$;
grant execute on function pg_temp.advancement_source_snapshot() to authenticated;

create function pg_temp.advancement_snapshot(p_adjusted boolean)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'kind', 'advancement',
    'method', 'draw-v1',
    'pairingRule', 'draw-v1',
    'byeRule', null,
    'sourceGroupCount', 2,
    'inputTeamIds', pg_catalog.jsonb_build_array(
      '60000000-0000-4000-8000-00000000e801',
      '60000000-0000-4000-8000-00000000e803'
    ),
    'qualified', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'teamId', '60000000-0000-4000-8000-00000000e801', 'group', 1, 'rank', 1
      ),
      pg_catalog.jsonb_build_object(
        'teamId', '60000000-0000-4000-8000-00000000e803', 'group', 2, 'rank', 1
      )
    ),
    'fillers', '[]'::jsonb,
    'seeds', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'seed', 1, 'teamId', '60000000-0000-4000-8000-00000000e801',
        'group', 1, 'rank', 1, 'source', 'qualified'
      ),
      pg_catalog.jsonb_build_object(
        'seed', 2, 'teamId', '60000000-0000-4000-8000-00000000e803',
        'group', 2, 'rank', 1, 'source', 'qualified'
      )
    ),
    'byeTeamIds', '[]'::jsonb,
    'firstRound', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'matchKey', 'se:r1:m1',
        'teamAId', '60000000-0000-4000-8000-00000000e801',
        'teamBId', '60000000-0000-4000-8000-00000000e803'
      )
    )
  ) || case when p_adjusted then '{"adjusted":true}'::jsonb else '{}'::jsonb end
$$;
grant execute on function pg_temp.advancement_snapshot(boolean) to authenticated;

create function pg_temp.advancement_entries(p_snapshot jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', seed.value -> 'teamId',
    'group_no', null,
    'seed_in_stage', seed.value -> 'seed'
  ) order by (seed.value ->> 'seed')::integer)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'seeds') as seed(value)
$$;
grant execute on function pg_temp.advancement_entries(jsonb) to authenticated;

create function pg_temp.advancement_fills(p_snapshot jsonb)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'match_id', match_row.id,
    'team_a_id', p_snapshot -> 'firstRound' -> 0 -> 'teamAId',
    'team_b_id', p_snapshot -> 'firstRound' -> 0 -> 'teamBId'
  ))
  from public.matches as match_row
  where match_row.tournament_id = '10000000-0000-4000-8000-00000000c801'
    and match_row.stage_id = '50000000-0000-4000-8000-00000000c802'
    and match_row.match_key = 'se:r1:m1'
$$;
grant execute on function pg_temp.advancement_fills(jsonb) to authenticated;

create function pg_temp.advancement_source_payload()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'stages', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000c801',
        'matches', pg_temp.group_matches(pg_temp.advancement_source_snapshot()),
        'replace_entries', true,
        'entries', pg_temp.group_entries(pg_temp.advancement_source_snapshot()),
        'draw_snapshot', pg_temp.advancement_source_snapshot()
      ),
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000c802',
        'matches', pg_catalog.jsonb_build_array(pg_temp.match_json(
          'se:r1:m1', 1, null, null, null
        )),
        'replace_entries', false,
        'entries', '[]'::jsonb
      )
    )
  )
$$;
grant execute on function pg_temp.advancement_source_payload() to authenticated;

create function pg_temp.apply_advancement_for(p_snapshot jsonb)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  current_revision bigint;
begin
  select tournament.schedule_revision
  into current_revision
  from public.tournaments as tournament
  where tournament.id = '10000000-0000-4000-8000-00000000c801';
  return public.apply_advancement_v1(
    '10000000-0000-4000-8000-00000000c801',
    '50000000-0000-4000-8000-00000000c802',
    current_revision,
    pg_temp.advancement_entries(p_snapshot),
    pg_temp.advancement_fills(p_snapshot),
    p_snapshot
  );
end;
$$;
grant execute on function pg_temp.apply_advancement_for(jsonb) to authenticated;

create function pg_temp.gde_config()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select '{
    "format":"group_double_elim",
    "pointsToWin":13,
    "time":{"mode":"timed","minutes":30,"bufferMinutes":5},
    "advanceCount":4,
    "groupCount":2,
    "groupMethod":"seed",
    "sameUnit":"separate",
    "placementScope":2,
    "placementRule":"band",
    "tieMode":"playoff"
  }'::jsonb
$$;
grant execute on function pg_temp.gde_config() to authenticated;

create function pg_temp.gde_snapshot(p_variant text)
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
    'groups', case p_variant
      when 'swapped' then pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000e901',
          '60000000-0000-4000-8000-00000000e905',
          '60000000-0000-4000-8000-00000000e903',
          '60000000-0000-4000-8000-00000000e904'
        ),
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000e902',
          '60000000-0000-4000-8000-00000000e906',
          '60000000-0000-4000-8000-00000000e907',
          '60000000-0000-4000-8000-00000000e908'
        )
      )
      when 'reshape' then pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000e901',
          '60000000-0000-4000-8000-00000000e902',
          '60000000-0000-4000-8000-00000000e903',
          '60000000-0000-4000-8000-00000000e904',
          '60000000-0000-4000-8000-00000000e905'
        ),
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000e906',
          '60000000-0000-4000-8000-00000000e907',
          '60000000-0000-4000-8000-00000000e908'
        )
      )
      else pg_catalog.jsonb_build_array(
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
      )
    end,
    'bracketOrders', case p_variant
      when 'swapped' then pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000e901',
          '60000000-0000-4000-8000-00000000e905',
          '60000000-0000-4000-8000-00000000e903',
          '60000000-0000-4000-8000-00000000e904'
        ),
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000e902',
          '60000000-0000-4000-8000-00000000e906',
          '60000000-0000-4000-8000-00000000e907',
          '60000000-0000-4000-8000-00000000e908'
        )
      )
      when 'bracket_reshape' then pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000e901',
          '60000000-0000-4000-8000-00000000e902',
          '60000000-0000-4000-8000-00000000e903'
        ),
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000e904',
          '60000000-0000-4000-8000-00000000e905',
          '60000000-0000-4000-8000-00000000e906',
          '60000000-0000-4000-8000-00000000e907',
          '60000000-0000-4000-8000-00000000e908'
        )
      )
      when 'reshape' then pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000e901',
          '60000000-0000-4000-8000-00000000e902',
          '60000000-0000-4000-8000-00000000e903',
          '60000000-0000-4000-8000-00000000e904',
          '60000000-0000-4000-8000-00000000e905'
        ),
        pg_catalog.jsonb_build_array(
          '60000000-0000-4000-8000-00000000e906',
          '60000000-0000-4000-8000-00000000e907',
          '60000000-0000-4000-8000-00000000e908'
        )
      )
      else pg_catalog.jsonb_build_array(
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
      )
    end
  );
$$;
grant execute on function pg_temp.gde_snapshot(text) to authenticated;

create function pg_temp.gde_entries(p_snapshot jsonb)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with group_rows as (
    select
      group_row.ordinality::integer as group_no,
      group_row.value as members,
      p_snapshot -> 'bracketOrders' -> (group_row.ordinality::integer - 1) as order_members
    from pg_catalog.jsonb_array_elements(p_snapshot -> 'groups')
      with ordinality as group_row(value, ordinality)
  ), ordered as (
    select
      group_rows.group_no,
      member.value as team_id,
      member.ordinality::integer as member_no,
      coalesce((
        select pg_catalog.sum(pg_catalog.jsonb_array_length(previous.order_members))
        from group_rows as previous
        where previous.group_no < group_rows.group_no
      ), 0)::integer as offset_no
    from group_rows
    cross join lateral pg_catalog.jsonb_array_elements(group_rows.order_members)
      with ordinality as member(value, ordinality)
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', ordered.team_id,
    'group_no', ordered.group_no,
    'seed_in_stage', ordered.offset_no + ordered.member_no
  ) order by ordered.group_no, ordered.member_no), '[]'::jsonb)
  from ordered
$$;
grant execute on function pg_temp.gde_entries(jsonb) to authenticated;

create function pg_temp.gde_matches(p_snapshot jsonb)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with core(match_order, suffix, round_no, seed_a, seed_b) as (
    values
      (1, 'wb:r1:m1', 1, 1, 4),
      (2, 'wb:r1:m2', 1, 2, 3),
      (3, 'wb:r2:m1', 2, null::integer, null::integer),
      (4, 'lb:r1:m1', 2, null::integer, null::integer),
      (5, 'lb:r2:m1', 3, null::integer, null::integer)
  ), group_rows as (
    select
      group_row.ordinality::integer as group_no,
      p_snapshot -> 'bracketOrders' -> (group_row.ordinality::integer - 1) as order_members
    from pg_catalog.jsonb_array_elements(p_snapshot -> 'groups')
      with ordinality as group_row(value, ordinality)
  )
  select coalesce(pg_catalog.jsonb_agg(pg_temp.match_json(
    'gde:g' || group_rows.group_no::text || ':' || core.suffix,
    core.round_no,
    group_rows.group_no,
    case when core.seed_a is null then null
      else (group_rows.order_members -> (core.seed_a - 1)) #>> '{}' end,
    case when core.seed_b is null then null
      else (group_rows.order_members -> (core.seed_b - 1)) #>> '{}' end
  ) order by group_rows.group_no, core.match_order), '[]'::jsonb)
  from group_rows cross join core
$$;
grant execute on function pg_temp.gde_matches(jsonb) to authenticated;

create function pg_temp.gde_payload(p_snapshot jsonb)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'stages', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000c901',
        'matches', pg_temp.gde_matches(p_snapshot),
        'replace_entries', true,
        'entries', pg_temp.gde_entries(p_snapshot),
        'draw_snapshot', p_snapshot
      ),
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000c903',
        'matches', pg_catalog.jsonb_build_array(pg_temp.match_json(
          'se:r1:m1', 1, null, null, null
        )),
        'replace_entries', false,
        'entries', '[]'::jsonb
      )
    )
  )
$$;
grant execute on function pg_temp.gde_payload(jsonb) to authenticated;

create function pg_temp.persist_for(p_tournament_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  current_revision bigint;
begin
  select tournament.schedule_revision
  into current_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id;
  return public.persist_tournament_schedule(
    p_tournament_id, current_revision, p_payload
  );
end;
$$;
grant execute on function pg_temp.persist_for(uuid,jsonb) to authenticated;

create function pg_temp.redraw_for(
  p_tournament_id uuid,
  p_stage_id uuid,
  p_snapshot jsonb,
  p_reason text
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  current_revision bigint;
begin
  select tournament.schedule_revision
  into current_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id;
  return public.redraw_stage_v1(
    p_tournament_id, p_stage_id, current_revision, p_reason, p_snapshot
  );
end;
$$;
grant execute on function pg_temp.redraw_for(uuid,uuid,jsonb,text)
  to authenticated;

create temporary table rpc_results (
  case_name text primary key,
  result jsonb not null
) on commit drop;
grant insert, select on pg_temp.rpc_results to authenticated;

create function pg_temp.record_result(p_name text, p_result jsonb)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into pg_temp.rpc_results(case_name, result) values (p_name, p_result)
$$;
grant execute on function pg_temp.record_result(text,jsonb) to authenticated;

create function pg_temp.state_now(p_tournament_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'tournament', (
      select pg_catalog.to_jsonb(tournament)
      from public.tournaments as tournament
      where tournament.id = p_tournament_id
    ),
    'stages', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(stage) order by stage.id)
      from public.stages as stage
      where stage.tournament_id = p_tournament_id
    ), '[]'::jsonb),
    'draws', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(draw) order by draw.stage_id, draw.version)
      from public.stage_draws as draw
      where draw.tournament_id = p_tournament_id
    ), '[]'::jsonb),
    'audits', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(audit) order by audit.stage_id, audit.id)
      from public.stage_draw_audits as audit
      where audit.tournament_id = p_tournament_id
    ), '[]'::jsonb),
    'entries', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry) order by entry.stage_id, entry.team_id)
      from public.stage_entries as entry
      where entry.tournament_id = p_tournament_id
    ), '[]'::jsonb),
    'matches', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match_row) order by match_row.stage_id, match_row.match_key)
      from public.matches as match_row
      where match_row.tournament_id = p_tournament_id
    ), '[]'::jsonb)
  )
$$;

create temporary table captured_states (
  case_name text primary key,
  tournament_id uuid not null,
  state jsonb not null
) on commit drop;

create function pg_temp.capture_state(p_case_name text, p_tournament_id uuid)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into pg_temp.captured_states(case_name, tournament_id, state)
  values (p_case_name, p_tournament_id, pg_temp.state_now(p_tournament_id))
$$;

create function pg_temp.state_unchanged(p_case_name text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select captured.state = pg_temp.state_now(captured.tournament_id)
     from pg_temp.captured_states as captured
     where captured.case_name = p_case_name),
    false
  )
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
      and procedure.proleakproof = false
      and procedure.proisstrict = false
      and procedure.proparallel = 'u'
      and procedure.prokind = 'f'
      and not procedure.proretset
      and procedure.proowner = (
        select role.oid from pg_catalog.pg_roles as role
        where role.rolname = current_user
      )
      and pg_catalog.array_length(procedure.proconfig, 1) = 1
      and (
        select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
        from pg_catalog.pg_options_to_table(
          coalesce(procedure.proconfig, array[]::text[])
        )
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
            pg_catalog.acldefault('f', procedure.proowner))
        ) as privilege
      )
  )
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000d001', 'manual-draw-owner@example.test'),
  ('00000000-0000-4000-8000-00000000d002', 'manual-draw-intruder@example.test'),
  ('00000000-0000-4000-8000-00000000c901', 'manual-gde-owner@example.test');

insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-00000000d001', '00000000-0000-4000-8000-00000000d001', 'Manual Draw', 's13b-manual-draw'),
  ('10000000-0000-4000-8000-00000000c901', '00000000-0000-4000-8000-00000000c901', 'Manual GDE', 's13b-manual-gde'),
  ('10000000-0000-4000-8000-00000000c801', '00000000-0000-4000-8000-00000000d001', 'Advancement Guard', 's13b-advancement');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('20000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', 'Groups and bracket', 1),
  ('20000000-0000-4000-8000-00000000c911', '10000000-0000-4000-8000-00000000c901', 'Group double elimination', 1),
  ('20000000-0000-4000-8000-00000000c811', '10000000-0000-4000-8000-00000000c801', 'Advancement', 1);

insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('60000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'A', 1),
  ('60000000-0000-4000-8000-00000000d002', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'B', 2),
  ('60000000-0000-4000-8000-00000000d003', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'C', 3),
  ('60000000-0000-4000-8000-00000000d004', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'D', 4),
  ('60000000-0000-4000-8000-00000000d005', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'E', 5),
  ('60000000-0000-4000-8000-00000000e901', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'G1', 1),
  ('60000000-0000-4000-8000-00000000e902', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'G2', 2),
  ('60000000-0000-4000-8000-00000000e903', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'G3', 3),
  ('60000000-0000-4000-8000-00000000e904', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'G4', 4),
  ('60000000-0000-4000-8000-00000000e905', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'G5', 5),
  ('60000000-0000-4000-8000-00000000e906', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'G6', 6),
  ('60000000-0000-4000-8000-00000000e907', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'G7', 7),
  ('60000000-0000-4000-8000-00000000e908', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 'G8', 8),
  ('60000000-0000-4000-8000-00000000e801', '10000000-0000-4000-8000-00000000c801', '20000000-0000-4000-8000-00000000c811', 'A1', 1),
  ('60000000-0000-4000-8000-00000000e802', '10000000-0000-4000-8000-00000000c801', '20000000-0000-4000-8000-00000000c811', 'A2', 2),
  ('60000000-0000-4000-8000-00000000e803', '10000000-0000-4000-8000-00000000c801', '20000000-0000-4000-8000-00000000c811', 'B1', 3),
  ('60000000-0000-4000-8000-00000000e804', '10000000-0000-4000-8000-00000000c801', '20000000-0000-4000-8000-00000000c811', 'B2', 4);

insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 1, 'Groups', 'round_robin', '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000d002', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 2, 'Final', 'single_elim', '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000c903', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 2, 'Final', 'single_elim', '{"format":"single_elim","placementScope":4,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');

insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-00000000c901', '10000000-0000-4000-8000-00000000c901', '20000000-0000-4000-8000-00000000c911', 1, 'Group DE', 'group_double_elim', '{"format":"group_double_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"advanceCount":4,"groupCount":2,"groupMethod":"seed","sameUnit":"separate","placementScope":2,"placementRule":"band","tieMode":"playoff"}');

insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-00000000c801', '10000000-0000-4000-8000-00000000c801', '20000000-0000-4000-8000-00000000c811', 1, 'Groups', 'round_robin', '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-00000000c802', '10000000-0000-4000-8000-00000000c801', '20000000-0000-4000-8000-00000000c811', 2, 'Final', 'single_elim', '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"pairingRule":"draw-v1"}');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'main-initial',
  pg_temp.persist_for(
    '10000000-0000-4000-8000-00000000d001',
    pg_temp.main_payload(pg_temp.group_snapshot('base'), null)
  )
);
reset role;
select is(
  (select result ->> 'ok' from pg_temp.rpc_results where case_name = 'main-initial'),
  'true',
  'the ordinary groups snapshot and schedule can be persisted'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select pg_temp.record_result(
  'gde-initial',
  pg_temp.persist_for(
    '10000000-0000-4000-8000-00000000c901',
    pg_temp.gde_payload(pg_temp.gde_snapshot('base'))
  )
);
reset role;
select is(
  (select result ->> 'ok' from pg_temp.rpc_results where case_name = 'gde-initial'),
  'true',
  'the ordinary group_double_elim snapshot and complete match graph can be persisted'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'advancement-source-initial',
  pg_temp.persist_for(
    '10000000-0000-4000-8000-00000000c801',
    pg_temp.advancement_source_payload()
  )
);
reset role;
select is(
  (select result ->> 'ok' from pg_temp.rpc_results where case_name = 'advancement-source-initial'),
  'true',
  'the advancement guard fixture persists a valid source draw and empty receiving match'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'advancement-baseline',
  pg_temp.apply_advancement_for(pg_temp.advancement_snapshot(false))
);
reset role;
select is(
  (select result ->> 'ok' from pg_temp.rpc_results where case_name = 'advancement-baseline'),
  'true',
  'the same S12c advancement snapshot without adjusted is accepted as the valid baseline'
);
select ok(
  private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000c801',
    '50000000-0000-4000-8000-00000000c802',
    pg_temp.advancement_snapshot(false),
    pg_temp.advancement_entries(pg_temp.advancement_snapshot(false))
  ),
  'the canonical advancement snapshot validates before adding adjusted'
);
select ok(
  not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000c801',
    '50000000-0000-4000-8000-00000000c802',
    pg_temp.advancement_snapshot(true),
    pg_temp.advancement_entries(pg_temp.advancement_snapshot(false))
  ),
  'the S12c advancement snapshot validator rejects adjusted:true'
);
select pg_temp.capture_state(
  'advancement-adjusted-before', '10000000-0000-4000-8000-00000000c801'
);
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'advancement-adjusted-reject',
  pg_temp.apply_advancement_for(pg_temp.advancement_snapshot(true))
);
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'advancement-adjusted-reject'),
  'invalid_payload',
  'the S12c advancement RPC rejects adjusted:true'
);
select ok(
  pg_temp.state_unchanged('advancement-adjusted-before'),
  'rejecting adjusted on a valid advancement snapshot performs no writes'
);

reset role;
select ok(
  private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_temp.group_snapshot('base'),
    pg_temp.group_entries(pg_temp.group_snapshot('base'))
  ),
  'the ordinary groups snapshot validates'
);
select ok(
  private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_temp.mark_snapshot(pg_temp.group_snapshot('base'), 'true'),
    pg_temp.group_entries(pg_temp.group_snapshot('base'))
  ),
  'groups accepts adjusted:true'
);
select is(
  private.stage_draw_inputs_v1(pg_temp.group_snapshot('base')),
  private.stage_draw_inputs_v1(pg_temp.mark_snapshot(pg_temp.group_snapshot('swap'), 'true')),
  'groups and adjusted are both excluded from the input comparison projection'
);
select ok(
  not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_temp.mark_snapshot(pg_temp.group_snapshot('base'), 'false'),
    pg_temp.group_entries(pg_temp.group_snapshot('base'))
  )
  and not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_temp.mark_snapshot(pg_temp.group_snapshot('base'), 'null'),
    pg_temp.group_entries(pg_temp.group_snapshot('base'))
  )
  and not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_temp.mark_snapshot(pg_temp.group_snapshot('base'), 'string'),
    pg_temp.group_entries(pg_temp.group_snapshot('base'))
  )
  and not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_temp.mark_snapshot(pg_temp.group_snapshot('base'), 'unknown'),
    pg_temp.group_entries(pg_temp.group_snapshot('base'))
  ),
  'groups rejects false, null, string adjusted values and unknown keys'
);

select ok(
  private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d002',
    pg_temp.bracket_snapshot('base'),
    pg_temp.bracket_entries(pg_temp.bracket_snapshot('base'))
  ),
  'the ordinary bracket snapshot validates'
);
select ok(
  private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d002',
    pg_temp.mark_snapshot(pg_temp.bracket_snapshot('base'), 'true'),
    pg_temp.bracket_entries(pg_temp.bracket_snapshot('base'))
  ),
  'bracket accepts adjusted:true'
);
select ok(
  not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d002',
    pg_temp.mark_snapshot(pg_temp.bracket_snapshot('base'), 'false'),
    pg_temp.bracket_entries(pg_temp.bracket_snapshot('base'))
  )
  and not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d002',
    pg_temp.mark_snapshot(pg_temp.bracket_snapshot('base'), 'null'),
    pg_temp.bracket_entries(pg_temp.bracket_snapshot('base'))
  )
  and not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d002',
    pg_temp.mark_snapshot(pg_temp.bracket_snapshot('base'), 'string'),
    pg_temp.bracket_entries(pg_temp.bracket_snapshot('base'))
  )
  and not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d002',
    pg_temp.mark_snapshot(pg_temp.bracket_snapshot('base'), 'unknown'),
    pg_temp.bracket_entries(pg_temp.bracket_snapshot('base'))
  ),
  'bracket rejects false, null, string adjusted values and unknown keys'
);

select ok(
  private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000c901',
    '50000000-0000-4000-8000-00000000c901',
    pg_temp.gde_snapshot('base'),
    pg_temp.gde_entries(pg_temp.gde_snapshot('base'))
  ),
  'the ordinary group_double_elim snapshot validates'
);
select ok(
  private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000c901',
    '50000000-0000-4000-8000-00000000c901',
    pg_temp.mark_snapshot(pg_temp.gde_snapshot('base'), 'true'),
    pg_temp.gde_entries(pg_temp.gde_snapshot('base'))
  ),
  'group_double_elim accepts adjusted:true'
);
select ok(
  not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000c901',
    '50000000-0000-4000-8000-00000000c901',
    pg_temp.mark_snapshot(pg_temp.gde_snapshot('base'), 'false'),
    pg_temp.gde_entries(pg_temp.gde_snapshot('base'))
  )
  and not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000c901',
    '50000000-0000-4000-8000-00000000c901',
    pg_temp.mark_snapshot(pg_temp.gde_snapshot('base'), 'null'),
    pg_temp.gde_entries(pg_temp.gde_snapshot('base'))
  )
  and not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000c901',
    '50000000-0000-4000-8000-00000000c901',
    pg_temp.mark_snapshot(pg_temp.gde_snapshot('base'), 'string'),
    pg_temp.gde_entries(pg_temp.gde_snapshot('base'))
  )
  and not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000c901',
    '50000000-0000-4000-8000-00000000c901',
    pg_temp.mark_snapshot(pg_temp.gde_snapshot('base'), 'unknown'),
    pg_temp.gde_entries(pg_temp.gde_snapshot('base'))
  ),
  'group_double_elimination rejects false, null, string adjusted values and unknown keys'
);

select ok(
  private.group_double_elim_graph_v1(
    pg_temp.gde_config(),
    pg_temp.mark_snapshot(pg_temp.gde_snapshot('base'), 'true'),
    pg_temp.gde_matches(pg_temp.gde_snapshot('base'))
  ) -> 'ok' = 'true'::jsonb,
  'the group double-elimination graph validator accepts adjusted:true with the 10-key match shape'
);
select ok(
  private.group_double_elim_graph_v1(
    pg_temp.gde_config(),
    pg_temp.gde_snapshot('base'),
    pg_temp.gde_matches(pg_temp.gde_snapshot('base'))
  ) -> 'ok' = 'true'::jsonb,
  'the ordinary group double-elimination graph validates'
);
select ok(
  private.group_double_elim_graph_v1(
    pg_temp.gde_config(),
    pg_temp.mark_snapshot(pg_temp.gde_snapshot('base'), 'false'),
    pg_temp.gde_matches(pg_temp.gde_snapshot('base'))
  ) -> 'ok' = 'false'::jsonb
  and private.group_double_elim_graph_v1(
    pg_temp.gde_config(),
    pg_temp.mark_snapshot(pg_temp.gde_snapshot('base'), 'null'),
    pg_temp.gde_matches(pg_temp.gde_snapshot('base'))
  ) -> 'ok' = 'false'::jsonb
  and private.group_double_elim_graph_v1(
    pg_temp.gde_config(),
    pg_temp.mark_snapshot(pg_temp.gde_snapshot('base'), 'string'),
    pg_temp.gde_matches(pg_temp.gde_snapshot('base'))
  ) -> 'ok' = 'false'::jsonb
  and private.group_double_elim_graph_v1(
    pg_temp.gde_config(),
    pg_temp.mark_snapshot(pg_temp.gde_snapshot('base'), 'unknown'),
    pg_temp.gde_matches(pg_temp.gde_snapshot('base'))
  ) -> 'ok' = 'false'::jsonb,
  'the graph validator rejects invalid adjusted values and unknown snapshot keys'
);

select ok(
  not private.stage_draw_adjustment_shape_matches_v1(
    pg_temp.group_snapshot('base'),
    pg_temp.mark_snapshot(pg_temp.group_snapshot('reshape'), 'true')
  )
  and not private.stage_draw_adjustment_shape_matches_v1(
    pg_temp.bracket_snapshot('base'),
    pg_temp.mark_snapshot(pg_temp.bracket_snapshot('short'), 'true')
  )
  and not private.stage_draw_adjustment_shape_matches_v1(
    pg_temp.gde_snapshot('base'),
    pg_temp.mark_snapshot(pg_temp.gde_snapshot('reshape'), 'true')
  )
  and not private.stage_draw_adjustment_shape_matches_v1(
    pg_temp.gde_snapshot('base'),
    pg_temp.mark_snapshot(pg_temp.gde_snapshot('bracket_reshape'), 'true')
  ),
  'the shape helper rejects changed group sizes, bracket lengths, GDE group sizes, and GDE bracketOrder lengths'
);

select ok(
  pg_temp.safe_function_shape(
    'private.stage_draw_inputs_v1(jsonb)', 'i', false, false
  )
  and pg_temp.safe_function_shape(
    'private.stage_draw_snapshot_valid_v1(uuid,uuid,jsonb,jsonb)', 's', false, false
  )
  and pg_temp.safe_function_shape(
    'private.group_double_elim_graph_v1(jsonb,jsonb,jsonb)', 'i', false, false
  ),
  'private draw functions preserve their volatility, invoker mode, empty search_path, and owner-only ACL'
);
select ok(
  pg_temp.safe_function_shape(
    'public.redraw_stage_v1(uuid,uuid,bigint,text,jsonb)', 'v', true, true
  ),
  'redraw preserves VOLATILE SECURITY DEFINER, empty search_path, and authenticated-only ACL'
);
select ok(
  pg_temp.safe_function_shape(
    'private.stage_draw_adjustment_shape_matches_v1(jsonb,jsonb)', 'i', false, false
  )
  and pg_catalog.has_function_privilege(
    'postgres', 'private.stage_draw_adjustment_shape_matches_v1(jsonb,jsonb)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'authenticated', 'private.stage_draw_adjustment_shape_matches_v1(jsonb,jsonb)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon', 'private.stage_draw_adjustment_shape_matches_v1(jsonb,jsonb)', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role', 'private.stage_draw_adjustment_shape_matches_v1(jsonb,jsonb)', 'EXECUTE'
  ),
  'the new shape helper is invoker-only and executable only by postgres'
);


select pg_temp.capture_state('groups-shape-before', '10000000-0000-4000-8000-00000000d001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'groups-shape-reject',
  pg_temp.redraw_for(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_temp.mark_snapshot(pg_temp.group_snapshot('reshape'), 'true'),
    '手動調整：改變各組人數'
  )
);
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'groups-shape-reject'),
  'invalid_payload',
  'redraw rejects an adjusted groups snapshot with different per-group team counts'
);
select ok(
  pg_temp.state_unchanged('groups-shape-before'),
  'rejecting changed groups shape leaves revision, matches, entries, draws, and audit untouched'
);

select pg_temp.capture_state('groups-input-before', '10000000-0000-4000-8000-00000000d001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'groups-input-reject',
  pg_temp.redraw_for(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_temp.mark_snapshot(pg_temp.group_snapshot('input_changed'), 'true'),
    '手動調整：更換隊伍'
  )
);
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'groups-input-reject'),
  'invalid_payload',
  'redraw rejects an adjusted snapshot with a different input team set'
);
select ok(
  pg_temp.state_unchanged('groups-input-before'),
  'rejecting a different team set performs no writes'
);

select pg_temp.capture_state('groups-owner-before', '10000000-0000-4000-8000-00000000d001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d002');
set local role authenticated;
select pg_temp.record_result(
  'groups-owner-reject',
  pg_temp.redraw_for(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_temp.mark_snapshot(pg_temp.group_snapshot('swap'), 'true'),
    '手動調整：非 owner 拒絕'
  )
);
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'groups-owner-reject'),
  'not_found',
  'redraw continues to hide the tournament from a non-owner'
);
select ok(
  pg_temp.state_unchanged('groups-owner-before'),
  'a non-owner redraw rejection performs no writes'
);

select pg_temp.capture_state('groups-reason-before', '10000000-0000-4000-8000-00000000d001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'groups-reason-reject',
  pg_temp.redraw_for(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_temp.mark_snapshot(pg_temp.group_snapshot('swap'), 'true'),
    pg_catalog.repeat('x', 201)
  )
);
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'groups-reason-reject'),
  'invalid_reason',
  'redraw retains its existing 200-character reason limit'
);
select ok(
  pg_temp.state_unchanged('groups-reason-before'),
  'rejecting an overlong reason performs no writes'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
update public.tournaments
set is_public = true, published_at = pg_catalog.now()
where id = '10000000-0000-4000-8000-00000000d001';
select pg_temp.capture_state('groups-published-before', '10000000-0000-4000-8000-00000000d001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'groups-published-reject',
  pg_temp.redraw_for(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_temp.mark_snapshot(pg_temp.group_snapshot('swap'), 'true'),
    '手動調整：發布後拒絕'
  )
);
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'groups-published-reject'),
  'tournament_published',
  'redraw still rejects a published tournament'
);
select ok(
  pg_temp.state_unchanged('groups-published-before'),
  'a published-tournament rejection performs no writes'
);
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
update public.tournaments
set is_public = false, published_at = null
where id = '10000000-0000-4000-8000-00000000d001';

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
update public.matches
set score_a = 13, score_b = 7, status = 'done'
where tournament_id = '10000000-0000-4000-8000-00000000d001'
  and stage_id = '50000000-0000-4000-8000-00000000d001'
  and match_key = 'rr:g1:r1:m1';
select pg_temp.capture_state('groups-scored-before', '10000000-0000-4000-8000-00000000d001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'groups-scored-reject',
  pg_temp.redraw_for(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_temp.mark_snapshot(pg_temp.group_snapshot('swap'), 'true'),
    '手動調整：有比分時拒絕'
  )
);
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'groups-scored-reject'),
  'affected_results',
  'redraw still rejects stages with scores or completed matches'
);
select ok(
  pg_temp.state_unchanged('groups-scored-before'),
  'a scored-match rejection performs no writes'
);
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
update public.matches
set score_a = null, score_b = null, status = 'pending'
where tournament_id = '10000000-0000-4000-8000-00000000d001'
  and stage_id = '50000000-0000-4000-8000-00000000d001'
  and match_key = 'rr:g1:r1:m1';

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'groups-ordinary-reshape',
  pg_temp.redraw_for(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_temp.group_snapshot('reshape'),
    '一般重新抽籤：驗證人數可變'
  )
);
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'groups-ordinary-reshape'),
  'redrawn',
  'an ordinary redraw without adjusted retains the prior ability to change group sizes'
);
select is(
  (select (result ->> 'draw_version')::integer
   from pg_temp.rpc_results where case_name = 'groups-ordinary-reshape'),
  2,
  'the ordinary shape-changing redraw creates its next draw version'
);

select pg_temp.capture_state('groups-manual-before', '10000000-0000-4000-8000-00000000d001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'groups-manual',
  pg_temp.redraw_for(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_temp.mark_snapshot(pg_temp.group_snapshot('swap_reshaped'), 'true'),
    '手動調整：分組調整測試'
  )
);
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'groups-manual'),
  'redrawn',
  'a same-shape adjusted groups snapshot is written'
);
select is(
  (select (result ->> 'draw_version')::integer
   from pg_temp.rpc_results where case_name = 'groups-manual'),
  3,
  'manual groups adjustment increments the draw version'
);
select is(
  (select snapshot
   from public.stage_draws
   where stage_id = '50000000-0000-4000-8000-00000000d001' and is_current),
  pg_temp.mark_snapshot(pg_temp.group_snapshot('swap_reshaped'), 'true'),
  'the exact groups snapshot with adjusted:true is stored'
);
select is(
  (select reason
   from public.stage_draw_audits
   where stage_id = '50000000-0000-4000-8000-00000000d001'
   order by next_version desc limit 1),
  '手動調整：分組調整測試',
  'the manual groups audit stores its 手動調整： reason prefix'
);
select is(
  (select prev_version
   from public.stage_draw_audits
   where stage_id = '50000000-0000-4000-8000-00000000d001'
   order by next_version desc limit 1),
  2,
  'the manual groups audit records the prior version'
);
select is(
  (select next_version
   from public.stage_draw_audits
   where stage_id = '50000000-0000-4000-8000-00000000d001'
   order by next_version desc limit 1),
  3,
  'the manual groups audit records the new version'
);

create temporary table groups_counts_before_persist as
select
  (select draw.version from public.stage_draws as draw
   where draw.stage_id = '50000000-0000-4000-8000-00000000d001' and draw.is_current) as version,
  (select pg_catalog.count(*) from public.stage_draw_audits as audit
   where audit.stage_id = '50000000-0000-4000-8000-00000000d001') as audit_count;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'groups-persist-reuse',
  pg_temp.persist_for(
    '10000000-0000-4000-8000-00000000d001',
    pg_temp.main_payload(
      pg_temp.mark_snapshot(pg_temp.group_snapshot('swap_reshaped'), 'true'),
      null
    )
  )
);
reset role;
select is(
  (select result ->> 'ok' from pg_temp.rpc_results where case_name = 'groups-persist-reuse'),
  'true',
  'persist succeeds after a manual groups redraw when submitted with the current marker'
);
select is(
  (select draw.version from public.stage_draws as draw
   where draw.stage_id = '50000000-0000-4000-8000-00000000d001' and draw.is_current),
  (select before_persist.version from pg_temp.groups_counts_before_persist as before_persist),
  'persist reuses the manual groups draw version'
);
select is(
  (select pg_catalog.count(*) from public.stage_draw_audits as audit
   where audit.stage_id = '50000000-0000-4000-8000-00000000d001'),
  (select before_persist.audit_count from pg_temp.groups_counts_before_persist as before_persist),
  'persist reuses the manual groups snapshot without adding an audit row'
);

select pg_temp.capture_state('groups-persist-omit-before', '10000000-0000-4000-8000-00000000d001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'groups-persist-omit',
  pg_temp.persist_for(
    '10000000-0000-4000-8000-00000000d001',
    pg_temp.main_payload(pg_temp.group_snapshot('swap_reshaped'), null)
  )
);
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'groups-persist-omit'),
  'invalid_payload',
  'persist rejects an otherwise identical snapshot when adjusted is omitted from the current manual version'
);
select ok(
  pg_temp.state_unchanged('groups-persist-omit-before'),
  'persist rejection for an omitted adjusted marker performs no writes'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'bracket-initial',
  pg_temp.persist_for(
    '10000000-0000-4000-8000-00000000d001',
    pg_temp.main_payload(
      pg_temp.mark_snapshot(pg_temp.group_snapshot('swap_reshaped'), 'true'),
      pg_temp.bracket_snapshot('base')
    )
  )
);
reset role;
select is(
  (select result ->> 'ok' from pg_temp.rpc_results where case_name = 'bracket-initial'),
  'true',
  'the ordinary downstream bracket draw can be stored beside a manual groups draw'
);

reset role;
select ok(
  not private.stage_draw_adjustment_shape_matches_v1(
    pg_temp.bracket_snapshot('base'),
    pg_temp.mark_snapshot(pg_temp.bracket_snapshot('short'), 'true')
  ),
  'the bracket shape helper rejects a manual order whose length differs from current'
);
select pg_temp.capture_state('bracket-shape-before', '10000000-0000-4000-8000-00000000d001');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'bracket-shape-reject',
  pg_temp.redraw_for(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d002',
    pg_temp.mark_snapshot(pg_temp.bracket_snapshot('short'), 'true'),
    '手動調整：改變籤位數'
  )
);
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'bracket-shape-reject'),
  'invalid_payload',
  'redraw rejects an adjusted bracket snapshot with a changed order length'
);
select ok(
  pg_temp.state_unchanged('bracket-shape-before'),
  'rejecting a changed bracket order length performs no writes'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'bracket-manual',
  pg_temp.redraw_for(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d002',
    pg_temp.mark_snapshot(pg_temp.bracket_snapshot('swapped'), 'true'),
    '手動調整：交換第一輪籤位'
  )
);
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'bracket-manual'),
  'redrawn',
  'a bracket manual version with the same order length is written'
);
select is(
  (select version from public.stage_draws
   where stage_id = '50000000-0000-4000-8000-00000000d002' and is_current),
  2,
  'the manual bracket adjustment increments its draw version'
);
select is(
  (select snapshot
   from public.stage_draws
   where stage_id = '50000000-0000-4000-8000-00000000d002' and is_current),
  pg_temp.mark_snapshot(pg_temp.bracket_snapshot('swapped'), 'true'),
  'the exact adjusted bracket order is stored'
);

select pg_temp.capture_state('gde-shape-before', '10000000-0000-4000-8000-00000000c901');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select pg_temp.record_result(
  'gde-shape-reject',
  pg_temp.redraw_for(
    '10000000-0000-4000-8000-00000000c901',
    '50000000-0000-4000-8000-00000000c901',
    pg_temp.mark_snapshot(pg_temp.gde_snapshot('reshape'), 'true'),
    '手動調整：改變 GDE 各組人數'
  )
);
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'gde-shape-reject'),
  'invalid_payload',
  'redraw rejects an adjusted group_double_elim snapshot with changed group or bracketOrder lengths'
);
select ok(
  pg_temp.state_unchanged('gde-shape-before'),
  'rejecting changed GDE shape performs no writes'
);

select pg_temp.capture_state('gde-manual-before', '10000000-0000-4000-8000-00000000c901');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select pg_temp.record_result(
  'gde-manual',
  pg_temp.redraw_for(
    '10000000-0000-4000-8000-00000000c901',
    '50000000-0000-4000-8000-00000000c901',
    pg_temp.mark_snapshot(pg_temp.gde_snapshot('swapped'), 'true'),
    '手動調整：GDE 籤位交換'
  )
);
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'gde-manual'),
  'redrawn',
  'a same-shape adjusted group_double_elim version is written'
);
select is(
  (select (result ->> 'draw_version')::integer
   from pg_temp.rpc_results where case_name = 'gde-manual'),
  2,
  'the GDE manual adjustment increments its draw version'
);
select is(
  (select reason
   from public.stage_draw_audits
   where stage_id = '50000000-0000-4000-8000-00000000c901'
   order by next_version desc limit 1),
  '手動調整：GDE 籤位交換',
  'the GDE manual audit stores its 手動調整： reason prefix'
);

create temporary table gde_counts_before_persist as
select
  (select draw.version from public.stage_draws as draw
   where draw.stage_id = '50000000-0000-4000-8000-00000000c901' and draw.is_current) as version,
  (select pg_catalog.count(*) from public.stage_draw_audits as audit
   where audit.stage_id = '50000000-0000-4000-8000-00000000c901') as audit_count;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000c901');
set local role authenticated;
select pg_temp.record_result(
  'gde-persist-reuse',
  pg_temp.persist_for(
    '10000000-0000-4000-8000-00000000c901',
    pg_temp.gde_payload(
      pg_temp.mark_snapshot(pg_temp.gde_snapshot('swapped'), 'true')
    )
  )
);
reset role;
select is(
  (select result ->> 'ok' from pg_temp.rpc_results where case_name = 'gde-persist-reuse'),
  'true',
  'persist and the GDE graph validator accept the exact current adjusted snapshot'
);
select is(
  (select draw.version from public.stage_draws as draw
   where draw.stage_id = '50000000-0000-4000-8000-00000000c901' and draw.is_current),
  (select before_persist.version from pg_temp.gde_counts_before_persist as before_persist),
  'persist reuses the manual GDE draw version'
);
select is(
  (select pg_catalog.count(*) from public.stage_draw_audits as audit
   where audit.stage_id = '50000000-0000-4000-8000-00000000c901'),
  (select before_persist.audit_count from pg_temp.gde_counts_before_persist as before_persist),
  'persist reuses the manual GDE draw without adding an audit row'
);

-- W4: Swiss positions, including the bye, can swap in an equal-sized order.
with snapshots as (
  select '{"version":1,"kind":"swiss","inputTeamIds":["a","b","c"],"order":["a","b","c"]}'::jsonb as before_draw,
         '{"version":1,"kind":"swiss","inputTeamIds":["a","b","c"],"order":["c","b","a"],"adjusted":true}'::jsonb as swapped
)
select is(private.stage_draw_adjustment_shape_matches_v1(before_draw, candidate), expected, label)
from snapshots cross join lateral (values
  (swapped,true,'Swiss adjustment can move the bye to another team'),
  (swapped || '{"order":["c","b"]}'::jsonb,false,'Swiss adjustment cannot remove a slot'),
  (swapped || '{"kind":"bracket"}'::jsonb,false,'Swiss adjustment cannot switch draw kind')
) as test(candidate,expected,label);

select * from finish();
rollback;
