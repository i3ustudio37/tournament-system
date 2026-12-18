begin;
select no_plan();

-- #269 (M29): authenticated may no longer UPDATE public.stages directly. Owner
-- edits of name/config go through update_stage_v1 at the current revision, so
-- the stages triggers still run for the owner path. p_config_expr is evaluated
-- against the current row (e.g. $c$config || '{"k":1}'::jsonb$c$). The
-- revision marker is cleared first, like a new request; any {ok:false} reply
-- is raised so lives_ok cannot pass on a rejected call.
create function pg_temp.owner_update_stage(p_stage_id uuid, p_config_expr text, p_name text default null)
returns void
language plpgsql
as $owner_update_stage$
declare
  current_stage public.stages%rowtype;
  next_config jsonb;
  result jsonb;
begin
  select * into strict current_stage from public.stages where id = p_stage_id;
  execute 'select ' || coalesce(p_config_expr, 'config') || ' from public.stages where id = $1'
    into strict next_config using p_stage_id;
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  result := public.update_stage_v1(
    current_stage.tournament_id, current_stage.division_id, current_stage.id,
    (select t.schedule_revision from public.tournaments as t where t.id = current_stage.tournament_id),
    coalesce(p_name, current_stage.name), current_stage.format::text, next_config);
  if result ->> 'ok' is distinct from 'true' then
    raise exception using errcode = 'P0001', message = 'update_stage_v1 rejected: ' || result::text;
  end if;
end;
$owner_update_stage$;
grant execute on function pg_temp.owner_update_stage(uuid, text, text) to authenticated;


-- Round 2 B2 / M2 (20261006100000_stage_draw_before_schedule.sql):
-- save_stage_draw_v1, clear_stage_draw_v1, the draw-aware structure guard,
-- the deferred first-stage guard and draw clearing in
-- replace_division_stage_plan_v1.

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
end;
$$;
grant execute on function pg_temp.begin_request(uuid) to authenticated;

-- Fixture team ids: block 'b21' + 2 digits -> 60000000-0000-4000-8000-0000000b2101.
create function pg_temp.tid(p_block text, p_no integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select '60000000-0000-4000-8000-0000000' || p_block || pg_catalog.lpad(p_no::text, 2, '0')
$$;
grant execute on function pg_temp.tid(text,integer) to authenticated;

create function pg_temp.id_groups(p_block text, p_index_groups jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_agg(
    (
      select pg_catalog.jsonb_agg(
        pg_temp.tid(p_block, (member.value #>> '{}')::integer) order by member.ordinality
      )
      from pg_catalog.jsonb_array_elements(group_row.value)
        with ordinality as member(value, ordinality)
    ) order by group_row.ordinality
  )
  from pg_catalog.jsonb_array_elements(p_index_groups)
    with ordinality as group_row(value, ordinality)
$$;
grant execute on function pg_temp.id_groups(text,jsonb) to authenticated;

-- A groups snapshot over teams 1..p_count of a block.
create function pg_temp.gsnap(p_block text, p_count integer, p_index_groups jsonb)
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
    'groupCount', pg_catalog.jsonb_array_length(p_index_groups),
    'inputTeamIds', (
      select pg_catalog.jsonb_agg(pg_temp.tid(p_block, team_no) order by team_no)
      from pg_catalog.generate_series(1, p_count) as team_no
    ),
    'groups', pg_temp.id_groups(p_block, p_index_groups)
  )
$$;
grant execute on function pg_temp.gsnap(text,integer,jsonb) to authenticated;

create function pg_temp.gde_snap(p_index_groups jsonb)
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
    'groupCount', pg_catalog.jsonb_array_length(p_index_groups),
    'inputTeamIds', (
      select pg_catalog.jsonb_agg(pg_temp.tid('b25', team_no) order by team_no)
      from pg_catalog.generate_series(1, 8) as team_no
    ),
    'groups', pg_temp.id_groups('b25', p_index_groups),
    'bracketOrders', pg_temp.id_groups('b25', p_index_groups)
  )
$$;
grant execute on function pg_temp.gde_snap(jsonb) to authenticated;

create function pg_temp.match_json(
  p_key text, p_round_no integer, p_group_no integer, p_team_a text, p_team_b text
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'match_key', p_key, 'round_no', p_round_no, 'group_no', p_group_no,
    'team_a_id', p_team_a, 'team_b_id', p_team_b, 'court_no', null,
    'scheduled_at', null, 'exact_time', true, 'conditional', false, 'match_no', null
  )
$$;
grant execute on function pg_temp.match_json(text,integer,integer,text,text) to authenticated;

create function pg_temp.group_entries(p_snapshot jsonb)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with members as (
    select group_row.ordinality::integer as group_no,
      member.ordinality::integer as member_no, member.value as team_id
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
    'team_id', seeded.team_id, 'group_no', seeded.group_no, 'seed_in_stage', seeded.seed_no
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

create function pg_temp.cancel_payload(p_snapshot jsonb)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'stages', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-0000000b2031',
        'matches', pg_temp.group_matches(p_snapshot),
        'replace_entries', true,
        'entries', pg_temp.group_entries(p_snapshot),
        'draw_snapshot', p_snapshot
      ),
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-0000000b2032',
        'matches', pg_catalog.jsonb_build_array(pg_temp.match_json(
          'se:r1:m1', 1, null, null, null
        )),
        'replace_entries', false,
        'entries', '[]'::jsonb
      )
    )
  )
$$;
grant execute on function pg_temp.cancel_payload(jsonb) to authenticated;

create function pg_temp.rev(p_tournament_id uuid)
returns bigint
language sql
stable
set search_path = ''
as $$
  select tournament.schedule_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id
$$;
grant execute on function pg_temp.rev(uuid) to authenticated;

create function pg_temp.save_for(
  p_tournament_id uuid, p_division_id uuid, p_stage_id uuid,
  p_action text, p_detail text, p_snapshot jsonb, p_revision_delta integer default 0
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
begin
  -- Each call simulates its own request/transaction.
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  return public.save_stage_draw_v1(
    p_tournament_id, p_division_id, p_stage_id,
    pg_temp.rev(p_tournament_id) + p_revision_delta,
    p_action, p_detail, p_snapshot
  );
end;
$$;
grant execute on function pg_temp.save_for(uuid,uuid,uuid,text,text,jsonb,integer) to authenticated;

create function pg_temp.clear_for(p_tournament_id uuid, p_division_id uuid, p_stage_id uuid)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
begin
  -- Each call simulates its own request/transaction.
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  return public.clear_stage_draw_v1(
    p_tournament_id, p_division_id, p_stage_id, pg_temp.rev(p_tournament_id)
  );
end;
$$;
grant execute on function pg_temp.clear_for(uuid,uuid,uuid) to authenticated;

-- The current stage rows of a division as an unchanged stage-plan payload,
-- optionally with one config patched.
create function pg_temp.current_plan(p_division_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object('version', 1, 'stages', pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'existing_stage_id', stage.id, 'name', stage.name,
      'format', stage.format::text, 'config', stage.config
    ) order by stage.stage_order
  ))
  from public.stages as stage
  where stage.division_id = p_division_id
$$;
grant execute on function pg_temp.current_plan(uuid) to authenticated;

create function pg_temp.replace_for(p_tournament_id uuid, p_division_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
begin
  -- Each call simulates its own request/transaction.
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  return public.replace_division_stage_plan_v1(
    p_tournament_id, p_division_id, pg_temp.rev(p_tournament_id), p_payload
  );
end;
$$;
grant execute on function pg_temp.replace_for(uuid,uuid,jsonb) to authenticated;

create function pg_temp.change_for(p_stage_id uuid, p_config jsonb)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
begin
  -- Each call simulates its own request/transaction.
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  return public.change_stage_structure(
    '10000000-0000-4000-8000-0000000b2003',
    '20000000-0000-4000-8000-0000000b2031',
    p_stage_id,
    pg_temp.rev('10000000-0000-4000-8000-0000000b2003'),
    pg_catalog.jsonb_build_object('format', p_config ->> 'format', 'config', p_config)
  );
end;
$$;
grant execute on function pg_temp.change_for(uuid,jsonb) to authenticated;

create temporary table rpc_results (
  case_name text primary key,
  result jsonb not null
) on commit drop;
grant insert, select on pg_temp.rpc_results to authenticated;

create function pg_temp.rec(p_name text, p_result jsonb)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into pg_temp.rpc_results(case_name, result) values (p_name, p_result)
$$;
grant execute on function pg_temp.rec(text,jsonb) to authenticated;

create function pg_temp.res(p_name text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select result from pg_temp.rpc_results where case_name = p_name
$$;
grant execute on function pg_temp.res(text) to authenticated;

create function pg_temp.state_now(p_tournament_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'tournament', (
      select pg_catalog.to_jsonb(tournament) from public.tournaments as tournament
      where tournament.id = p_tournament_id
    ),
    'stages', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(stage) order by stage.id)
      from public.stages as stage where stage.tournament_id = p_tournament_id
    ), '[]'::jsonb),
    'draws', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(draw) order by draw.stage_id, draw.version)
      from public.stage_draws as draw where draw.tournament_id = p_tournament_id
    ), '[]'::jsonb),
    'audits', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(audit) order by audit.id)
      from public.stage_draw_audits as audit where audit.tournament_id = p_tournament_id
    ), '[]'::jsonb),
    'entries', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry) order by entry.stage_id, entry.team_id)
      from public.stage_entries as entry where entry.tournament_id = p_tournament_id
    ), '[]'::jsonb),
    'matches', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match_row) order by match_row.id)
      from public.matches as match_row where match_row.tournament_id = p_tournament_id
    ), '[]'::jsonb)
  )
$$;

create temporary table captured_states (
  case_name text primary key,
  tournament_id uuid not null,
  state jsonb not null
) on commit drop;

create function pg_temp.capture(p_case_name text, p_tournament_id uuid)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into pg_temp.captured_states(case_name, tournament_id, state)
  values (p_case_name, p_tournament_id, pg_temp.state_now(p_tournament_id))
$$;

create function pg_temp.unchanged(p_case_name text)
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

create function pg_temp.current_version(p_stage_id uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  select draw.version from public.stage_draws as draw
  where draw.stage_id = p_stage_id and draw.is_current
$$;

-- ---------------------------------------------------------------------------
-- Fixture
-- ---------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000b2001', 'b2-owner@example.test'),
  ('00000000-0000-4000-8000-0000000b2002', 'b2-intruder@example.test');

insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-0000000b2001', '00000000-0000-4000-8000-0000000b2001', 'B2 Main', 'b2-main'),
  ('10000000-0000-4000-8000-0000000b2002', '00000000-0000-4000-8000-0000000b2001', 'B2 Other', 'b2-other'),
  ('10000000-0000-4000-8000-0000000b2003', '00000000-0000-4000-8000-0000000b2001', 'B2 Cancel', 'b2-cancel'),
  ('10000000-0000-4000-8000-0000000b2004', '00000000-0000-4000-8000-0000000b2001', 'B2 Elimination', 'b2-elimination');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('20000000-0000-4000-8000-0000000b2011', '10000000-0000-4000-8000-0000000b2001', 'Main', 1),
  ('20000000-0000-4000-8000-0000000b2012', '10000000-0000-4000-8000-0000000b2001', 'Plain', 2),
  ('20000000-0000-4000-8000-0000000b2021', '10000000-0000-4000-8000-0000000b2002', 'Other', 1),
  ('20000000-0000-4000-8000-0000000b2031', '10000000-0000-4000-8000-0000000b2003', 'Cancel', 1),
  ('20000000-0000-4000-8000-0000000b2041', '10000000-0000-4000-8000-0000000b2004', 'GDE', 1),
  ('20000000-0000-4000-8000-0000000b2051', '10000000-0000-4000-8000-0000000b2004', 'Bracket', 2);

insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.tid(fixture.block, team_no)::uuid, fixture.tournament_id, fixture.division_id,
  fixture.block || '-' || team_no::text, team_no
from (values
  ('b21', '10000000-0000-4000-8000-0000000b2001'::uuid, '20000000-0000-4000-8000-0000000b2011'::uuid, 5),
  ('b22', '10000000-0000-4000-8000-0000000b2001'::uuid, '20000000-0000-4000-8000-0000000b2012'::uuid, 2),
  ('b23', '10000000-0000-4000-8000-0000000b2002'::uuid, '20000000-0000-4000-8000-0000000b2021'::uuid, 4),
  ('b24', '10000000-0000-4000-8000-0000000b2003'::uuid, '20000000-0000-4000-8000-0000000b2031'::uuid, 5),
  ('b25', '10000000-0000-4000-8000-0000000b2004'::uuid, '20000000-0000-4000-8000-0000000b2041'::uuid, 8),
  ('b26', '10000000-0000-4000-8000-0000000b2004'::uuid, '20000000-0000-4000-8000-0000000b2051'::uuid, 2)
) as fixture(block, tournament_id, division_id, team_count)
cross join lateral pg_catalog.generate_series(1, fixture.team_count) as team_no;

insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-0000000b2011', '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011', 1, 'Groups', 'round_robin', '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000b2012', '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011', 2, 'Final', 'single_elim', '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000b2013', '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2012', 1, 'League', 'round_robin', '{"format":"round_robin","groupCount":1,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000b2021', '10000000-0000-4000-8000-0000000b2002', '20000000-0000-4000-8000-0000000b2021', 1, 'Other groups', 'round_robin', '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000b2031', '10000000-0000-4000-8000-0000000b2003', '20000000-0000-4000-8000-0000000b2031', 1, 'Groups', 'round_robin', '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000b2032', '10000000-0000-4000-8000-0000000b2003', '20000000-0000-4000-8000-0000000b2031', 2, 'Final', 'single_elim', '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000b2041', '10000000-0000-4000-8000-0000000b2004', '20000000-0000-4000-8000-0000000b2041', 1, 'Group DE', 'group_double_elim', '{"format":"group_double_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"advanceCount":4,"groupCount":2,"groupMethod":"seed","sameUnit":"separate","placementScope":2,"placementRule":"band","tieMode":"playoff"}'),
  ('50000000-0000-4000-8000-0000000b2042', '10000000-0000-4000-8000-0000000b2004', '20000000-0000-4000-8000-0000000b2041', 2, 'Final', 'single_elim', '{"format":"single_elim","placementScope":4,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000b2051', '10000000-0000-4000-8000-0000000b2004', '20000000-0000-4000-8000-0000000b2051', 1, 'Knockout', 'single_elim', '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');

-- ---------------------------------------------------------------------------
-- 1. Catalog: every function M1 and M2 add or rewrite.
-- ---------------------------------------------------------------------------
create function pg_temp.shape(
  p_signature text,
  p_volatility "char",
  p_security_definer boolean,
  p_authenticated_execute boolean
)
returns boolean language sql stable set search_path = '' as $$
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
        from pg_catalog.pg_options_to_table(coalesce(procedure.proconfig, array[]::text[]))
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
          coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
        ) as privilege
      )
  );
$$;

select ok(
  pg_temp.shape('public.save_stage_draw_v1(uuid,uuid,uuid,bigint,text,text,jsonb)', 'v', true, true)
  and pg_temp.shape('public.clear_stage_draw_v1(uuid,uuid,uuid,bigint)', 'v', true, true),
  'the two new draw RPCs are SECURITY DEFINER, search_path empty, EXECUTE for the owner and authenticated only'
);
select ok(
  pg_temp.shape('public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', 'v', true, true)
  and pg_temp.shape('public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'v', true, true),
  'the RPCs rewritten in M1/M2 keep SECURITY DEFINER, empty search_path and EXECUTE for authenticated only'
);
select ok(
  pg_temp.shape('private.guard_stage_graph_config_v1()', 'v', true, false)
  and pg_temp.shape('private.guard_stage_draw_first_stage_v1()', 'v', true, false),
  'both stage trigger functions are SECURITY DEFINER with empty search_path and no EXECUTE for PUBLIC/anon/authenticated/service_role'
);
select ok(
  pg_temp.shape('private.stage_draw_input_signature_v1(text,jsonb)', 'i', false, false),
  'the draw input signature function is invoker, immutable, empty search_path, EXECUTE revoked'
);
select ok(
  pg_temp.shape('private.stage_structure_change_config_valid_v1(text,jsonb,boolean)', 'i', false, false)
  and pg_temp.shape('private.stage_structure_change_config_valid_v1(text,jsonb,boolean,bigint)', 'i', false, false)
  and pg_temp.shape('private.stage_group_double_elim_tie_boundary_valid_v1(jsonb,bigint)', 'i', false, false)
  and pg_temp.shape('private.stage_group_double_elim_tie_boundary_valid_v2(jsonb,bigint)', 'i', false, false)
  and pg_temp.shape('private.group_double_elim_graph_v1(jsonb,jsonb,jsonb)', 'i', false, false)
  and pg_temp.shape('private.group_double_elim_entries_snapshot_v1(jsonb,jsonb,bigint)', 'i', false, false)
  and pg_temp.shape('private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb,bigint)', 'i', false, false)
  and pg_temp.shape('private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb)', 'i', false, false),
  'the private functions M1 added or rewrote still have their volatility, empty search_path and revoked EXECUTE'
);
select ok(
  not pg_catalog.has_function_privilege('anon', 'public.save_stage_draw_v1(uuid,uuid,uuid,bigint,text,text,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'public.clear_stage_draw_v1(uuid,uuid,uuid,bigint)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.save_stage_draw_v1(uuid,uuid,uuid,bigint,text,text,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('authenticated', 'private.stage_draw_input_signature_v1(text,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('authenticated', 'private.guard_stage_draw_first_stage_v1()', 'EXECUTE')
  and pg_catalog.has_function_privilege('authenticated', 'public.save_stage_draw_v1(uuid,uuid,uuid,bigint,text,text,jsonb)', 'EXECUTE')
  and pg_catalog.has_function_privilege('authenticated', 'public.clear_stage_draw_v1(uuid,uuid,uuid,bigint)', 'EXECUTE'),
  'effective privileges: anon and service_role cannot call the draw RPCs; authenticated cannot call the new private functions'
);
select ok(
  exists (
    select 1
    from pg_catalog.pg_trigger as trigger_row
    where trigger_row.tgrelid = 'public.stages'::pg_catalog.regclass
      and trigger_row.tgname = 'stages_draw_first_stage_guard'
      and trigger_row.tgconstraint <> 0
      and trigger_row.tgdeferrable
      and trigger_row.tginitdeferred
      and trigger_row.tgfoid = 'private.guard_stage_draw_first_stage_v1()'::pg_catalog.regprocedure
  ),
  'stages_draw_first_stage_guard is a deferrable, initially deferred constraint trigger'
);

-- ---------------------------------------------------------------------------
-- 2. save_stage_draw_v1 rejections on T1 (no draw yet).
-- ---------------------------------------------------------------------------
select pg_temp.capture('t1-before-rejections', '10000000-0000-4000-8000-0000000b2001');

select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2002');
set local role authenticated;
select pg_temp.rec('non-owner', public.save_stage_draw_v1(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 0, 'draw', null,
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]')
));
select pg_temp.rec('non-owner-clear', public.clear_stage_draw_v1(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 0
));
reset role;
select is(pg_temp.res('non-owner') ->> 'code', 'not_owner', 'a non-owner cannot save a draw');
select is(pg_temp.res('non-owner-clear') ->> 'code', 'not_owner', 'a non-owner cannot clear a draw');

select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('bad-action', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'shuffle', null,
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]')
));
select pg_temp.rec('null-action', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', null, null,
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]')
));
select pg_temp.rec('detail-on-draw', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'draw', '系統自動抽籤',
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]')
));
select pg_temp.rec('one-mib', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'draw', null,
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]')
    || pg_catalog.jsonb_build_object('padding', pg_catalog.repeat('x', 1048576))
));
select pg_temp.rec('long-input-list', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'draw', null,
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]') || pg_catalog.jsonb_build_object(
    'inputTeamIds', (
      select pg_catalog.jsonb_agg(pg_temp.tid('b99', item % 100) order by item)
      from pg_catalog.generate_series(1, 1500) as item
    )
  )
));
select pg_temp.rec('stale', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'draw', null,
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]'), -1
));
select pg_temp.rec('wrong-division', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2012',
  '50000000-0000-4000-8000-0000000b2011', 'draw', null,
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]')
));
select pg_temp.rec('foreign-division', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2021',
  '50000000-0000-4000-8000-0000000b2021', 'draw', null,
  pg_temp.gsnap('b23', 4, '[[1,2],[3,4]]')
));
select pg_temp.rec('foreign-stage', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2021', 'draw', null,
  pg_temp.gsnap('b23', 4, '[[1,2],[3,4]]')
));
select pg_temp.rec('stage-not-first', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2012', 'draw', null,
  pg_catalog.jsonb_build_object(
    'version', 1, 'kind', 'bracket',
    'inputTeamIds', pg_catalog.jsonb_build_array(pg_temp.tid('b21', 1), pg_temp.tid('b21', 2)),
    'order', pg_catalog.jsonb_build_array(pg_temp.tid('b21', 2), pg_temp.tid('b21', 1))
  )
));
select pg_temp.rec('not-drawable', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2012',
  '50000000-0000-4000-8000-0000000b2013', 'draw', null,
  pg_temp.gsnap('b22', 2, '[[1,2]]')
));
select pg_temp.rec('foreign-team', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'draw', null,
  pg_catalog.jsonb_build_object(
    'version', 1, 'kind', 'groups', 'method', 'random', 'sameUnit', 'separate', 'groupCount', 2,
    'inputTeamIds', pg_catalog.jsonb_build_array(
      pg_temp.tid('b21', 1), pg_temp.tid('b21', 2), pg_temp.tid('b21', 3),
      pg_temp.tid('b21', 4), pg_temp.tid('b22', 1)
    ),
    'groups', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_array(pg_temp.tid('b21', 1), pg_temp.tid('b21', 2)),
      pg_catalog.jsonb_build_array(pg_temp.tid('b21', 3), pg_temp.tid('b21', 4), pg_temp.tid('b22', 1))
    )
  )
));
select pg_temp.rec('wrong-group-count', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'draw', null,
  pg_temp.gsnap('b21', 5, '[[1,2,3,4,5]]')
));
select pg_temp.rec('adjusted-on-draw', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'draw', null,
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]') || '{"adjusted":true}'::jsonb
));
select pg_temp.rec('redraw-without-draw', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'redraw', null,
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]')
));
select pg_temp.rec('adjust-without-draw', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'adjust', null,
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]') || '{"adjusted":true}'::jsonb
));
select pg_temp.rec('clear-without-draw', pg_temp.clear_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011'
));
reset role;

select is(pg_temp.res('bad-action') ->> 'code', 'invalid_action', 'an unknown p_action is rejected');
select is(pg_temp.res('null-action') ->> 'code', 'invalid_action', 'a null p_action is rejected');
select is(pg_temp.res('detail-on-draw') ->> 'code', 'invalid_action', 'p_detail is accepted only for adjust, so a client cannot write audit text on draw');
select is(pg_temp.res('one-mib') ->> 'code', 'invalid_snapshot', 'a 1 MiB snapshot is rejected by the 64 KiB cap');
select is(pg_temp.res('long-input-list') ->> 'code', 'invalid_snapshot', 'an inputTeamIds list longer than the roster is rejected by the length precheck');
select is(pg_temp.res('stale') ->> 'code', 'stale_revision', 'an old revision is rejected');
select is(pg_temp.res('wrong-division') ->> 'code', 'wrong_division', 'a stage is bound to its own division');
select is(pg_temp.res('foreign-division') ->> 'code', 'wrong_division', 'a division of another tournament is rejected');
select is(pg_temp.res('foreign-stage') ->> 'code', 'wrong_division', 'a stage of another tournament is rejected');
select is(pg_temp.res('stage-not-first') ->> 'code', 'stage_not_first', 'only the first stage can be drawn at setup');
select is(pg_temp.res('not-drawable') ->> 'code', 'stage_not_drawable', 'a round robin without groupMethod/sameUnit cannot be drawn');
select is(pg_temp.res('foreign-team') ->> 'code', 'invalid_snapshot', 'a snapshot naming another division''s team is rejected');
select is(pg_temp.res('wrong-group-count') ->> 'code', 'invalid_snapshot', 'a snapshot whose group count differs from the stage config is rejected');
select is(pg_temp.res('adjusted-on-draw') ->> 'code', 'invalid_snapshot', 'a draw is never marked adjusted');
select is(pg_temp.res('redraw-without-draw') ->> 'code', 'draw_not_found', 'redraw needs a current draw');
select is(pg_temp.res('adjust-without-draw') ->> 'code', 'draw_not_found', 'adjust needs a current draw');
select is(pg_temp.res('clear-without-draw') ->> 'code', 'draw_not_found', 'clear needs a current draw');
select ok(pg_temp.unchanged('t1-before-rejections'), 'no rejection writes anything');

-- ---------------------------------------------------------------------------
-- 3. Save, version, audit.
-- ---------------------------------------------------------------------------
select pg_catalog.set_config('test.rev', pg_temp.rev('10000000-0000-4000-8000-0000000b2001')::text, true);
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('draw', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'draw', null,
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]')
));
select pg_temp.rec('same-transaction', public.save_stage_draw_v1(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', pg_temp.rev('10000000-0000-4000-8000-0000000b2001'),
  'redraw', null, pg_temp.gsnap('b21', 5, '[[1,2,3],[4,5]]')
));
select pg_temp.rec('draw-again', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'draw', null,
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]')
));
reset role;
select is(
  pg_temp.res('draw'),
  pg_catalog.jsonb_build_object(
    'version', 1, 'ok', true, 'code', 'saved',
    'revision', pg_catalog.current_setting('test.rev')::bigint + 1,
    'stage_id', '50000000-0000-4000-8000-0000000b2011',
    'draw_version', 1,
    'snapshot', pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]')
  ),
  'draw saves version 1 and consumes exactly one revision'
);
select is(pg_temp.res('same-transaction') ->> 'code', 'invalid_transaction_state', 'a second draw write in the same transaction is refused');
select is(pg_temp.res('draw-again') ->> 'code', 'draw_exists', 'draw is refused while a current draw exists');
select is(
  (select pg_catalog.jsonb_build_object('version', draw.version, 'snapshot', draw.snapshot,
     'division', draw.division_id, 'by', draw.created_by)
   from public.stage_draws as draw
   where draw.stage_id = '50000000-0000-4000-8000-0000000b2011' and draw.is_current),
  pg_catalog.jsonb_build_object('version', 1, 'snapshot', pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]'),
    'division', '20000000-0000-4000-8000-0000000b2011', 'by', '00000000-0000-4000-8000-0000000b2001'),
  'the current draw row stores the exact snapshot for the owner'
);
select is(
  (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(
     audit.reason, audit.prev_version, audit.next_version, audit.prev_groups, audit.next_groups, audit.actor
   ))
   from public.stage_draw_audits as audit
   where audit.tournament_id = '10000000-0000-4000-8000-0000000b2001'),
  pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_array(
    '賽制頁抽籤', null, 1, null, pg_temp.id_groups('b21', '[[1,2],[3,4,5]]'),
    '00000000-0000-4000-8000-0000000b2001'
  )),
  'draw writes one audit row with the server-composed reason'
);
select is(
  (select pg_catalog.count(*)::integer from public.stage_entries where tournament_id = '10000000-0000-4000-8000-0000000b2001')
  + (select pg_catalog.count(*)::integer from public.matches where tournament_id = '10000000-0000-4000-8000-0000000b2001'),
  0,
  'saving a draw writes no stage_entries and no matches'
);

select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('redraw', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'redraw', null,
  pg_temp.gsnap('b21', 5, '[[1,2,3],[4,5]]')
));
select pg_temp.rec('adjust', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'adjust', '  交換 C 與 D  ',
  pg_temp.gsnap('b21', 5, '[[1,2,4],[3,5]]') || '{"adjusted":true}'::jsonb
));
select pg_temp.rec('adjust-reshape', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'adjust', null,
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]') || '{"adjusted":true}'::jsonb
));
select pg_temp.rec('adjust-unmarked', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'adjust', null,
  pg_temp.gsnap('b21', 5, '[[1,2,5],[3,4]]')
));
select pg_temp.rec('adjust-long-detail', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'adjust', pg_catalog.repeat('長', 151),
  pg_temp.gsnap('b21', 5, '[[1,2,5],[3,4]]') || '{"adjusted":true}'::jsonb
));
select pg_temp.rec('adjust-control-detail', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'adjust', E'第一行\n第二行',
  pg_temp.gsnap('b21', 5, '[[1,2,5],[3,4]]') || '{"adjusted":true}'::jsonb
));
reset role;
select is(
  (pg_temp.res('redraw') ->> 'code') || ':' || (pg_temp.res('redraw') ->> 'draw_version'),
  'saved:2', 'redraw saves version 2'
);
select is(
  (pg_temp.res('adjust') ->> 'code') || ':' || (pg_temp.res('adjust') ->> 'draw_version'),
  'saved:3', 'adjust saves version 3'
);
select is(pg_temp.res('adjust-reshape') ->> 'code', 'invalid_snapshot', 'adjust cannot change the group shape');
select is(pg_temp.res('adjust-unmarked') ->> 'code', 'invalid_snapshot', 'adjust requires adjusted: true');
select is(pg_temp.res('adjust-long-detail') ->> 'code', 'invalid_action', 'adjust detail is limited to 150 characters');
select is(pg_temp.res('adjust-control-detail') ->> 'code', 'invalid_action', 'adjust detail is a single line');
select is(
  (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(draw.version, draw.is_current) order by draw.version)
   from public.stage_draws as draw where draw.stage_id = '50000000-0000-4000-8000-0000000b2011'),
  '[[1,false],[2,false],[3,true]]'::jsonb,
  'each save retires the previous current draw; exactly one version is current'
);
select is(
  (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(audit.reason, audit.prev_version, audit.next_version)
     order by audit.next_version)
   from public.stage_draw_audits as audit
   where audit.stage_id = '50000000-0000-4000-8000-0000000b2011'),
  '[["賽制頁抽籤",null,1],["賽制頁重新抽籤",1,2],["賽制頁手動調整：交換 C 與 D",2,3]]'::jsonb,
  'audit reasons are fixed per action and adjust appends the trimmed detail'
);

-- Published tournaments are locked (published_at or is_public).
update public.tournaments set is_public = true
where id = '10000000-0000-4000-8000-0000000b2001';
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('published-save', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'redraw', null,
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]')
));
select pg_temp.rec('published-clear', pg_temp.clear_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011'
));
reset role;
update public.tournaments set is_public = false, published_at = pg_catalog.now()
where id = '10000000-0000-4000-8000-0000000b2001';
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('published-at-save', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'redraw', null,
  pg_temp.gsnap('b21', 5, '[[1,2],[3,4,5]]')
));
reset role;
update public.tournaments set is_public = false, published_at = null
where id = '10000000-0000-4000-8000-0000000b2001';
select is(pg_temp.res('published-save') ->> 'code', 'tournament_published', 'a public tournament rejects save');
select is(pg_temp.res('published-clear') ->> 'code', 'tournament_published', 'a public tournament rejects clear');
select is(pg_temp.res('published-at-save') ->> 'code', 'tournament_published', 'a tournament with published_at rejects save');

-- ---------------------------------------------------------------------------
-- 4. Structure guard with a current draw and no matches (direct writes, as
--    editStage does through updateStage).
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-0000000b2011', $c$config || '{"groupCount":1}'::jsonb$c$)$$,
  '55000', 'stage_graph_locked',
  'changing first-stage groupCount with a current draw raises stage_graph_locked'
);
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-0000000b2011', $c$config || '{"groupMethod":"seed"}'::jsonb$c$)$$,
  '55000', 'stage_graph_locked',
  'changing groupMethod with a current draw raises stage_graph_locked'
);
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-0000000b2011', $c$config - 'sameUnit'$c$)$$,
  '55000', 'stage_graph_locked',
  'removing the sameUnit key changes the draw input signature (key presence is encoded)'
);
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-0000000b2011', $c$config || '{"pairingRule":"avoid-v1"}'::jsonb$c$)$$,
  '55000', 'stage_graph_locked',
  'adding pairingRule changes the draw input signature'
);
select lives_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-0000000b2011', $c$config || '{"advanceCount":3}'::jsonb$c$)$$,
  'advanceCount stays editable while only the first stage has a draw'
);
select lives_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-0000000b2011', $c$config || '{"pointsToWin":11,"time":{"mode":"timed","minutes":40,"bufferMinutes":5}}'::jsonb$c$)$$,
  'pointsToWin and time stay editable while only the first stage has a draw'
);
reset role;
select is(pg_temp.current_version('50000000-0000-4000-8000-0000000b2011'), 3, 'editing non-draw fields keeps the current draw');
select is(
  (select config ->> 'advanceCount' || '/' || (config ->> 'pointsToWin') from public.stages where id = '50000000-0000-4000-8000-0000000b2011'),
  '3/11', 'the permitted edits were written'
);

-- ---------------------------------------------------------------------------
-- 5. Deferred first-stage guard.
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
-- #269 (M29): these DO blocks check the deferred stages_draw_first_stage_guard
-- with raw multi-statement stage_order writes. move_stage_v1 refuses or clears
-- the draw before it moves anything, so it cannot reach this guard; the trigger
-- is caller-independent, so the blocks run as postgres.
select throws_ok(
  $q$do $do$ begin
    update public.stages set stage_order = 3 where id = '50000000-0000-4000-8000-0000000b2012';
    update public.stages set stage_order = 2 where id = '50000000-0000-4000-8000-0000000b2011';
    update public.stages set stage_order = 1 where id = '50000000-0000-4000-8000-0000000b2012';
    set constraints public.stages_draw_first_stage_guard immediate;
  end $do$$q$,
  '55000', 'stage_graph_locked',
  'a stage_order change that makes the drawn stage not first fails at commit'
);
set constraints public.stages_draw_first_stage_guard deferred;
select lives_ok(
  $q$do $do$ begin
    update public.stages set stage_order = 3 where id = '50000000-0000-4000-8000-0000000b2012';
    update public.stages set stage_order = 2 where id = '50000000-0000-4000-8000-0000000b2012';
    set constraints public.stages_draw_first_stage_guard immediate;
  end $do$$q$,
  'moving a later stage while the drawn stage stays first passes the commit check'
);
set constraints public.stages_draw_first_stage_guard deferred;
reset role;
select is(
  (select pg_catalog.jsonb_agg(stage.stage_order order by stage.id) from public.stages as stage
   where stage.division_id = '20000000-0000-4000-8000-0000000b2011'),
  '[1,2]'::jsonb, 'the failed reorder left the stage order untouched'
);

-- ---------------------------------------------------------------------------
-- 6. Clear, then save again: version is max + 1.
-- ---------------------------------------------------------------------------
select pg_catalog.set_config('test.rev', pg_temp.rev('10000000-0000-4000-8000-0000000b2001')::text, true);
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('clear', pg_temp.clear_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011'
));
select pg_temp.rec('clear-again', pg_temp.clear_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011'
));
select pg_temp.rec('draw-after-clear', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'draw', null,
  pg_temp.gsnap('b21', 5, '[[1,3],[2,4,5]]')
));
reset role;
select is(
  pg_temp.res('clear'),
  pg_catalog.jsonb_build_object(
    'version', 1, 'ok', true, 'code', 'cleared',
    'revision', pg_catalog.current_setting('test.rev')::bigint + 1,
    'stage_id', '50000000-0000-4000-8000-0000000b2011', 'cleared_version', 3
  ),
  'clear retires version 3 and consumes exactly one revision'
);
select is(pg_temp.res('clear-again') ->> 'code', 'draw_not_found', 'a second clear finds no current draw');
select is(pg_temp.res('draw-after-clear') ->> 'draw_version', '4', 'a draw after clear is version max + 1, not current + 1');
select is(
  (select pg_catalog.jsonb_build_array(audit.reason, audit.prev_version, audit.next_version, audit.next_groups)
   from public.stage_draw_audits as audit
   where audit.stage_id = '50000000-0000-4000-8000-0000000b2011' and audit.prev_version = 3),
  pg_catalog.jsonb_build_array('賽制頁清除抽籤', 3, null, null),
  'clear writes the 賽制頁清除抽籤 audit row'
);

-- A roster change: redraw accepts inputs that differ from the previous draw.
insert into public.teams (id, tournament_id, division_id, name, team_no) values
  (pg_temp.tid('b21', 6)::uuid, '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011', 'b21-6', 6);
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('stale-roster-adjust', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'adjust', null,
  pg_temp.gsnap('b21', 5, '[[1,4],[2,3,5]]') || '{"adjusted":true}'::jsonb
));
select pg_temp.rec('roster-redraw', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'redraw', null,
  pg_temp.gsnap('b21', 6, '[[1,2,3],[4,5,6]]')
));
reset role;
select is(pg_temp.res('stale-roster-adjust') ->> 'code', 'invalid_snapshot', 'a draw for the old roster is rejected after the roster changed');
select is(pg_temp.res('roster-redraw') ->> 'draw_version', '5', 'redraw accepts new inputs after a roster change');

-- ---------------------------------------------------------------------------
-- 7. replace_division_stage_plan_v1 clears draws instead of rejecting them.
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('plan-keep', pg_temp.replace_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  pg_catalog.jsonb_set(
    pg_temp.current_plan('20000000-0000-4000-8000-0000000b2011'),
    '{stages,0,config}',
    (select config || '{"advanceCount":2,"pointsToWin":13}'::jsonb from public.stages where id = '50000000-0000-4000-8000-0000000b2011')
  )
));
select lives_ok(
  'set constraints public.stages_draw_first_stage_guard immediate',
  'the parked and restored stage_order passes the deferred guard'
);
set constraints public.stages_draw_first_stage_guard deferred;
reset role;
select is(pg_temp.res('plan-keep') ->> 'code', 'applied', 'a plan that keeps the drawn first stage applies');
select ok(not (pg_temp.res('plan-keep') ? 'clearedDrawStageIds'), 'a plan that clears nothing keeps the pre-M2 response shape');
select is(pg_temp.current_version('50000000-0000-4000-8000-0000000b2011'), 5, 'an unchanged draw input signature keeps the draw');

select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('plan-signature', pg_temp.replace_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  pg_catalog.jsonb_set(
    pg_temp.current_plan('20000000-0000-4000-8000-0000000b2011'),
    '{stages,0,config}',
    (select config || '{"groupCount":1}'::jsonb from public.stages where id = '50000000-0000-4000-8000-0000000b2011')
  )
));
reset role;
select is(
  pg_temp.res('plan-signature') -> 'clearedDrawStageIds',
  '["50000000-0000-4000-8000-0000000b2011"]'::jsonb,
  'changing the first stage''s draw inputs clears its draw and reports it'
);
select is(pg_temp.current_version('50000000-0000-4000-8000-0000000b2011'), null, 'the changed stage has no current draw');
select is(
  (select pg_catalog.jsonb_build_array(audit.reason, audit.prev_version, audit.next_version)
   from public.stage_draw_audits as audit
   where audit.stage_id = '50000000-0000-4000-8000-0000000b2011' and audit.prev_version = 5),
  '["賽制變更",5,null]'::jsonb,
  'the cleared draw is audited as 賽制變更'
);

-- Move the drawn first stage behind a new first stage.
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('draw-one-group', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  '50000000-0000-4000-8000-0000000b2011', 'draw', null,
  pg_temp.gsnap('b21', 6, '[[1,2,3,4,5,6]]')
));
select pg_temp.rec('plan-move', pg_temp.replace_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  pg_catalog.jsonb_build_object('version', 1, 'stages', pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object('existing_stage_id', null, 'name', 'Pre', 'format', 'round_robin',
      'config', '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":4,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'::jsonb),
    pg_catalog.jsonb_build_object('existing_stage_id', '50000000-0000-4000-8000-0000000b2011', 'name', 'Groups', 'format', 'round_robin',
      'config', '{"format":"round_robin","groupCount":1,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'::jsonb),
    pg_catalog.jsonb_build_object('existing_stage_id', '50000000-0000-4000-8000-0000000b2012', 'name', 'Final', 'format', 'single_elim',
      'config', '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'::jsonb)
  ))
));
select lives_ok(
  'set constraints public.stages_draw_first_stage_guard immediate',
  'after moving the drawn stage no draw is left off stage 1'
);
set constraints public.stages_draw_first_stage_guard deferred;
reset role;
select is(pg_temp.res('draw-one-group') ->> 'draw_version', '6', 'the one-group draw is saved');
select is(pg_temp.res('plan-move') ->> 'code', 'applied', 'moving the drawn first stage succeeds');
select is(
  pg_temp.res('plan-move') -> 'clearedDrawStageIds',
  '["50000000-0000-4000-8000-0000000b2011"]'::jsonb,
  'moving the drawn first stage clears its draw and reports it'
);
select is(
  (select stage_order from public.stages where id = '50000000-0000-4000-8000-0000000b2011'),
  2, 'the moved stage is now stage 2'
);

-- Delete the drawn first stage.
select pg_catalog.set_config('test.pre_stage',
  (select id::text from public.stages where division_id = '20000000-0000-4000-8000-0000000b2011' and stage_order = 1), true);
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_catalog.set_config('private.schedule_revision_markers', '', true);
select pg_temp.rec('draw-pre', public.save_stage_draw_v1(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  pg_catalog.current_setting('test.pre_stage')::uuid,
  pg_temp.rev('10000000-0000-4000-8000-0000000b2001'), 'draw', null,
  pg_temp.gsnap('b21', 6, '[[1,2,3],[4,5,6]]')
));
select pg_temp.rec('plan-delete', pg_temp.replace_for(
  '10000000-0000-4000-8000-0000000b2001', '20000000-0000-4000-8000-0000000b2011',
  pg_catalog.jsonb_build_object('version', 1, 'stages', pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object('existing_stage_id', '50000000-0000-4000-8000-0000000b2011', 'name', 'Groups', 'format', 'round_robin',
      'config', '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'::jsonb),
    pg_catalog.jsonb_build_object('existing_stage_id', '50000000-0000-4000-8000-0000000b2012', 'name', 'Final', 'format', 'single_elim',
      'config', '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'::jsonb)
  ))
));
select lives_ok(
  'set constraints public.stages_draw_first_stage_guard immediate',
  'after deleting the drawn stage no draw is left off stage 1'
);
set constraints public.stages_draw_first_stage_guard deferred;
reset role;
select is(pg_temp.res('draw-pre') ->> 'code', 'saved', 'the new first stage is drawn');
select is(pg_temp.res('plan-delete') ->> 'code', 'applied', 'deleting the drawn first stage succeeds');
select is(
  pg_temp.res('plan-delete') -> 'clearedDrawStageIds',
  pg_catalog.jsonb_build_array(pg_catalog.current_setting('test.pre_stage')),
  'deleting the drawn first stage reports its cleared draw'
);
select is(
  (select pg_catalog.count(*)::integer from public.stages where id = pg_catalog.current_setting('test.pre_stage')::uuid),
  0, 'the drawn stage was deleted'
);
select is(
  (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(audit.stage_id, audit.stage_name, audit.reason, audit.prev_version))
   from public.stage_draw_audits as audit
   where audit.tournament_id = '10000000-0000-4000-8000-0000000b2001'
     and audit.stage_name = 'Pre' and audit.reason = '賽制變更'),
  '[[null,"Pre","賽制變更",1]]'::jsonb,
  'the cleared draw of the deleted stage keeps its 賽制變更 audit row, detached from the stage'
);

-- ---------------------------------------------------------------------------
-- 8. Group double elimination and bracket draws.
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('gde-draw', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2004', '20000000-0000-4000-8000-0000000b2041',
  '50000000-0000-4000-8000-0000000b2041', 'draw', null,
  pg_temp.gde_snap('[[1,2,3,4],[5,6,7,8]]')
));
select pg_temp.rec('gde-adjust', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2004', '20000000-0000-4000-8000-0000000b2041',
  '50000000-0000-4000-8000-0000000b2041', 'adjust', null,
  pg_temp.gde_snap('[[1,5,3,4],[2,6,7,8]]') || '{"adjusted":true}'::jsonb
));
select pg_temp.rec('bracket-draw', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2004', '20000000-0000-4000-8000-0000000b2051',
  '50000000-0000-4000-8000-0000000b2051', 'draw', null,
  pg_catalog.jsonb_build_object(
    'version', 1, 'kind', 'bracket',
    'inputTeamIds', pg_catalog.jsonb_build_array(pg_temp.tid('b26', 1), pg_temp.tid('b26', 2)),
    'order', pg_catalog.jsonb_build_array(pg_temp.tid('b26', 2), pg_temp.tid('b26', 1))
  )
));
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-0000000b2041', $c$config || '{"placementScope":1}'::jsonb$c$)$$,
  '55000', 'stage_graph_locked',
  'a direct PATCH of the drawn group double-elimination first stage placementScope raises stage_graph_locked'
);
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-0000000b2041', $c$config || '{"tieMode":"tie"}'::jsonb$c$)$$,
  '55000', 'stage_graph_locked',
  'tieMode of a drawn group double-elimination stage is a draw input'
);
select lives_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-0000000b2041', $c$config || '{"pointsToWin":11}'::jsonb$c$)$$,
  'pointsToWin of a drawn group double-elimination stage stays editable'
);
reset role;
select is(pg_temp.res('gde-draw') ->> 'code', 'saved', 'a group double-elimination first stage can be drawn at setup');
select is(pg_temp.res('gde-adjust') ->> 'draw_version', '2', 'a group double-elimination swap is saved as an adjustment');
select is(pg_temp.res('bracket-draw') ->> 'code', 'saved', 'a single-elimination first stage can be drawn at setup');

-- ---------------------------------------------------------------------------
-- 9. Schedule generation reuses the draw; publish -> cancel leaves draws.
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('t3-draw', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2003', '20000000-0000-4000-8000-0000000b2031',
  '50000000-0000-4000-8000-0000000b2031', 'draw', null,
  pg_temp.gsnap('b24', 5, '[[1,2],[3,4,5]]')
));
select pg_temp.rec('t3-persist', public.persist_tournament_schedule(
  '10000000-0000-4000-8000-0000000b2003',
  pg_temp.rev('10000000-0000-4000-8000-0000000b2003'),
  pg_temp.cancel_payload(pg_temp.gsnap('b24', 5, '[[1,2],[3,4,5]]'))
));
reset role;
select is(pg_temp.res('t3-draw') ->> 'code', 'saved', 'the cancel fixture is drawn at setup');
select is(pg_temp.res('t3-persist') ->> 'ok', 'true', 'schedule generation accepts the setup draw');
select is(
  (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(draw.version, draw.is_current))
   from public.stage_draws as draw where draw.stage_id = '50000000-0000-4000-8000-0000000b2031'),
  '[[1,true]]'::jsonb,
  'schedule generation reuses the setup draw without a new version'
);

select pg_temp.capture('t3-with-matches', '10000000-0000-4000-8000-0000000b2003');
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('t3-save-matches', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2003', '20000000-0000-4000-8000-0000000b2031',
  '50000000-0000-4000-8000-0000000b2031', 'redraw', null,
  pg_temp.gsnap('b24', 5, '[[1,3],[2,4,5]]')
));
select pg_temp.rec('t3-clear-matches', pg_temp.clear_for(
  '10000000-0000-4000-8000-0000000b2003', '20000000-0000-4000-8000-0000000b2031',
  '50000000-0000-4000-8000-0000000b2031'
));
-- #269 (M29): raw stage_order write checks the trigger as postgres (move_stage_v1
-- refuses existing_matches before writing).
reset role;
select throws_ok(
  $q$do $do$ begin
    update public.stages set stage_order = 3 where id = '50000000-0000-4000-8000-0000000b2032';
    set constraints public.stages_draw_first_stage_guard immediate;
  end $do$$q$,
  '55000', 'stage_graph_locked',
  'stage_order cannot change in a division that has matches'
);
set constraints public.stages_draw_first_stage_guard deferred;
reset role;
select is(pg_temp.res('t3-save-matches') ->> 'code', 'existing_matches', 'save is refused once the division has matches');
select is(pg_temp.res('t3-clear-matches') ->> 'code', 'existing_matches', 'clear is refused once the division has matches');
select ok(pg_temp.unchanged('t3-with-matches'), 'the refusals with matches write nothing');

-- An advancement draw on stage 2 (written here directly, as apply_advancement_v1
-- would), then publish and cancel: cancellation keeps both draws.
insert into public.stage_draws (tournament_id, division_id, stage_id, version, is_current, snapshot, created_by)
values ('10000000-0000-4000-8000-0000000b2003', '20000000-0000-4000-8000-0000000b2031',
  '50000000-0000-4000-8000-0000000b2032', 1, true,
  '{"version":1,"kind":"advancement"}'::jsonb, '00000000-0000-4000-8000-0000000b2001');
update public.tournaments set is_public = true, published_at = pg_catalog.now()
where id = '10000000-0000-4000-8000-0000000b2003';
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('t3-cancel', public.cancel_tournament(
  '10000000-0000-4000-8000-0000000b2003',
  pg_temp.rev('10000000-0000-4000-8000-0000000b2003'),
  'B2 Cancel'
));
reset role;
select is(pg_temp.res('t3-cancel') ->> 'ok', 'true', 'the tournament is cancelled');
select is(
  (select pg_catalog.count(*)::integer from public.stage_draws
   where tournament_id = '10000000-0000-4000-8000-0000000b2003' and is_current),
  2, 'cancellation leaves current draws on stage 1 and stage 2'
);

-- The editStage path (a direct UPDATE) stays locked by the stage-2 draw, and a
-- failed change_stage_structure does not clear the stage-1 draw.
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-0000000b2031', $c$config || '{"advanceCount":3}'::jsonb$c$)$$,
  '55000', 'stage_graph_locked',
  'a direct edit of stage 1 stays locked while stage 2 has a current draw'
);
select pg_temp.rec('t3-change-invalid', pg_temp.change_for(
  '50000000-0000-4000-8000-0000000b2031',
  '{"format":"round_robin","groupCount":9,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'::jsonb
));
reset role;
select is(pg_temp.res('t3-change-invalid') ->> 'ok', 'false', 'an invalid structure change is rejected');
select is(
  (select pg_catalog.count(*)::integer from public.stage_draws
   where tournament_id = '10000000-0000-4000-8000-0000000b2003' and is_current),
  2, 'a rejected structure change clears no draw'
);

-- replace_division_stage_plan_v1 after cancellation: the unchanged first-stage
-- draw stays, the stage-2 draw is cleared and audited.
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('t3-plan', pg_temp.replace_for(
  '10000000-0000-4000-8000-0000000b2003', '20000000-0000-4000-8000-0000000b2031',
  pg_temp.current_plan('20000000-0000-4000-8000-0000000b2031')
));
select lives_ok(
  'set constraints public.stages_draw_first_stage_guard immediate',
  'after the plan replacement only the stage-1 draw remains, which the deferred guard accepts'
);
set constraints public.stages_draw_first_stage_guard deferred;
reset role;
select is(pg_temp.res('t3-plan') ->> 'code', 'applied', 'stage plan replacement succeeds after cancellation');
select is(
  pg_temp.res('t3-plan') -> 'clearedDrawStageIds',
  '["50000000-0000-4000-8000-0000000b2032"]'::jsonb,
  'the draw that would not stay on stage 1 is cleared and reported'
);
select is(
  (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(draw.stage_id, draw.version) order by draw.stage_id)
   from public.stage_draws as draw
   where draw.tournament_id = '10000000-0000-4000-8000-0000000b2003' and draw.is_current),
  '[["50000000-0000-4000-8000-0000000b2031",1]]'::jsonb,
  'the unchanged stage-1 draw stays current'
);
select is(
  (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(audit.stage_id, audit.reason, audit.prev_version, audit.next_version))
   from public.stage_draw_audits as audit
   where audit.tournament_id = '10000000-0000-4000-8000-0000000b2003' and audit.reason = '賽制變更'),
  '[["50000000-0000-4000-8000-0000000b2032","賽制變更",1,null]]'::jsonb,
  'the plan replacement writes exactly one 賽制變更 audit row, for the stage-2 draw'
);

-- Draws on stage 1 and stage 2 again: editing stage 1 through
-- change_stage_structure succeeds without stage_graph_locked.
insert into public.stage_draws (tournament_id, division_id, stage_id, version, is_current, snapshot, created_by)
values ('10000000-0000-4000-8000-0000000b2003', '20000000-0000-4000-8000-0000000b2031',
  '50000000-0000-4000-8000-0000000b2032', 2, true,
  '{"version":1,"kind":"advancement"}'::jsonb, '00000000-0000-4000-8000-0000000b2001');
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('t3-change-count', pg_temp.change_for(
  '50000000-0000-4000-8000-0000000b2031',
  '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":3,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'::jsonb
));
reset role;
select is(pg_temp.res('t3-change-count') ->> 'ok', 'true', 'change_stage_structure edits stage-1 advanceCount with draws on stage 1 and 2');
select is(
  (select pg_catalog.count(*)::integer from public.stage_draws
   where tournament_id = '10000000-0000-4000-8000-0000000b2003' and is_current),
  0, 'the structure change clears the affected draws itself'
);
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select pg_temp.rec('t3-redraw-after', pg_temp.save_for(
  '10000000-0000-4000-8000-0000000b2003', '20000000-0000-4000-8000-0000000b2031',
  '50000000-0000-4000-8000-0000000b2031', 'draw', null,
  pg_temp.gsnap('b24', 5, '[[1,2],[3,4,5]]')
));
select pg_temp.rec('t3-change-groups', pg_temp.change_for(
  '50000000-0000-4000-8000-0000000b2031',
  '{"format":"round_robin","groupCount":1,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":3,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'::jsonb
));
reset role;
select is(pg_temp.res('t3-redraw-after') ->> 'draw_version', '2', 'stage 1 can be drawn again (version max + 1)');
select is(pg_temp.res('t3-change-groups') ->> 'ok', 'true', 'change_stage_structure edits stage-1 groupCount with a current draw');

-- W4: the draw belongs to the roster only when Swiss is the opening stage.
insert into public.tournaments(id,owner_id,name,public_slug) values
  ('10000000-0000-4000-8000-0000000b2090','00000000-0000-4000-8000-0000000b2001','Swiss','b2-w4-swiss');
insert into public.divisions(id,tournament_id,name,division_order) values
  ('20000000-0000-4000-8000-0000000b2090','10000000-0000-4000-8000-0000000b2090','Swiss',1);
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.tid('b29',n)::uuid,'10000000-0000-4000-8000-0000000b2090',
  '20000000-0000-4000-8000-0000000b2090','隊伍 '||n,n from generate_series(1,4) n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
  ('50000000-0000-4000-8000-0000000b2091','10000000-0000-4000-8000-0000000b2090','20000000-0000-4000-8000-0000000b2090',
    1,'Swiss opening','swiss','{"format":"swiss","roundCount":2,"advanceCount":4,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000b2092','10000000-0000-4000-8000-0000000b2090','20000000-0000-4000-8000-0000000b2090',
    2,'Swiss later','swiss','{"format":"swiss","roundCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select is(pg_temp.save_for('10000000-0000-4000-8000-0000000b2090','20000000-0000-4000-8000-0000000b2090',
    stage_id,'draw',null,jsonb_build_object('version',1,'kind','swiss','inputTeamIds',roster.ids,'order',roster.ids))->>'code',
    expected,label)
from (values ('50000000-0000-4000-8000-0000000b2091'::uuid,'saved','opening Swiss stage accepts a setup draw'),
             ('50000000-0000-4000-8000-0000000b2092'::uuid,'stage_not_first','later Swiss stage rejects a setup draw')) case_row(stage_id,expected,label)
cross join lateral (select jsonb_agg(pg_temp.tid('b29',n) order by n) ids from generate_series(1,4) n) roster;
select is(pg_temp.clear_for('10000000-0000-4000-8000-0000000b2090','20000000-0000-4000-8000-0000000b2090',
    '50000000-0000-4000-8000-0000000b2091')->>'ok','true','Swiss opening draw can be cleared before scheduling');
select is(pg_temp.save_for('10000000-0000-4000-8000-0000000b2090','20000000-0000-4000-8000-0000000b2090',
    '50000000-0000-4000-8000-0000000b2091','draw',null,
    jsonb_build_object('version',1,'kind','swiss','inputTeamIds',roster.ids,'order',roster.new_order))->>'draw_version',
    '2','Swiss opening draw can be rebuilt after clearing')
from (select jsonb_agg(pg_temp.tid('b29',n) order by n) ids,
             jsonb_agg(pg_temp.tid('b29',n) order by n desc) new_order from generate_series(1,4) n) roster;
reset role;

select * from finish();
rollback;
