begin;
select plan(13);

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

create function pg_temp.gde_config()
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
    'advanceCount', 4,
    'groupCount', 2,
    'groupMethod', 'seed',
    'sameUnit', 'separate',
    'placementScope', 8,
    'placementRule', 'band',
    'tieMode', 'tie'
  );
$$;
grant execute on function pg_temp.gde_config() to authenticated;

create function pg_temp.round_robin_config()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'format', 'round_robin',
    'pointsToWin', 13,
    'time', pg_catalog.jsonb_build_object(
      'mode', 'timed', 'minutes', 30, 'bufferMinutes', 5
    ),
    'advanceCount', 16,
    'groupCount', 2
  );
$$;

create function pg_temp.sibling_round_robin_config()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'format', 'round_robin',
    'pointsToWin', 13,
    'time', pg_catalog.jsonb_build_object(
      'mode', 'timed', 'minutes', 30, 'bufferMinutes', 5
    ),
    'advanceCount', 4,
    'groupCount', 2
  );
$$;
grant execute on function pg_temp.round_robin_config() to authenticated;

create function pg_temp.team_id(p_team_no integer)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select ('60000000-0000-4000-8000-00000000d' ||
    pg_catalog.lpad(p_team_no::text, 3, '0'))::uuid;
$$;
grant execute on function pg_temp.team_id(integer) to authenticated;

create function pg_temp.gde_snapshot()
returns jsonb
language sql
stable
set search_path = ''
as $$
  with grouped as (
    select pg_catalog.jsonb_agg(team.id::text order by team.team_no) as members,
      pg_catalog.jsonb_agg(team.id::text order by team.id::text) as input_ids
    from public.teams as team
    where team.division_id = '20000000-0000-4000-8000-00000000fa01'
  ), groups as (
    select pg_catalog.jsonb_build_array(
      (select pg_catalog.jsonb_agg(team.id::text order by team.team_no)
       from public.teams as team
       where team.division_id = '20000000-0000-4000-8000-00000000fa01'
         and team.team_no <= 8),
      (select pg_catalog.jsonb_agg(team.id::text order by team.team_no)
       from public.teams as team
       where team.division_id = '20000000-0000-4000-8000-00000000fa01'
         and team.team_no > 8)
    ) as value
  )
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'kind', 'group_double_elim',
    'method', 'seed',
    'sameUnit', 'separate',
    'groupCount', 2,
    'inputTeamIds', grouped.input_ids,
    'groups', groups.value,
    'bracketOrders', groups.value
  )
  from grouped cross join groups;
$$;
grant execute on function pg_temp.gde_snapshot() to authenticated;

create function pg_temp.gde_entries()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', team.id,
    'group_no', case when team.team_no <= 8 then 1 else 2 end,
    'seed_in_stage', team.team_no
  ) order by team.team_no)
  from public.teams as team
  where team.division_id = '20000000-0000-4000-8000-00000000fa01';
$$;
grant execute on function pg_temp.gde_entries() to authenticated;

create function pg_temp.gde_matches()
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  group_no integer;
  core_key text;
  match_key text;
  match_no integer;
  round_no integer;
  team_a uuid;
  team_b uuid;
  result jsonb := '[]'::jsonb;
  core_keys text[] := array[
    'wb:r1:m1', 'wb:r1:m2', 'wb:r1:m3', 'wb:r1:m4',
    'wb:r2:m1', 'wb:r2:m2', 'wb:r3:m1',
    'lb:r1:m1', 'lb:r1:m2', 'lb:r2:m1', 'lb:r2:m2',
    'lb:r3:m1', 'lb:r4:m1'
  ]::text[];
  seed_order integer[] := array[1, 8, 4, 5, 2, 7, 3, 6]::integer[];
  seed_a integer;
  seed_b integer;
begin
  for group_no in 1..2 loop
    foreach core_key in array core_keys loop
      match_key := pg_catalog.format('gde:g%s:%s', group_no, core_key);
      team_a := null;
      team_b := null;
      if core_key ~ '^wb:r1:m[1-4]$' then
        match_no := (pg_catalog.regexp_match(core_key, ':m([0-9]+)$'))[1]::integer;
        seed_a := seed_order[match_no * 2 - 1];
        seed_b := seed_order[match_no * 2];
        team_a := pg_temp.team_id((group_no - 1) * 8 + seed_a);
        team_b := pg_temp.team_id((group_no - 1) * 8 + seed_b);
      end if;
      if core_key ~ '^wb:r[1-9][0-9]*:' then
        round_no := (pg_catalog.regexp_match(core_key, '^wb:r([0-9]+):'))[1]::integer;
      else
        round_no := (pg_catalog.regexp_match(core_key, '^lb:r([0-9]+):'))[1]::integer + 1;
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
grant execute on function pg_temp.gde_matches() to authenticated;

create function pg_temp.schedule_payload(p_include_final boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'stages', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000fa01',
        'matches', '[]'::jsonb,
        'replace_entries', false,
        'entries', '[]'::jsonb
      ),
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000fa02',
        'matches', pg_temp.gde_matches(),
        'replace_entries', true,
        'entries', pg_temp.gde_entries(),
        'draw_snapshot', pg_temp.gde_snapshot()
      ),
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000fa11',
        'matches', '[]'::jsonb,
        'replace_entries', false,
        'entries', '[]'::jsonb
      ),
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000fa12',
        'matches', '[]'::jsonb,
        'replace_entries', false,
        'entries', '[]'::jsonb
      ),
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000fa13',
        'matches', '[]'::jsonb,
        'replace_entries', false,
        'entries', '[]'::jsonb
      )
    ) || case when p_include_final then pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000fa03',
        'matches', '[]'::jsonb,
        'replace_entries', false,
        'entries', '[]'::jsonb
      )
    ) else '[]'::jsonb end
  );
$$;
grant execute on function pg_temp.schedule_payload(boolean) to authenticated;

create function pg_temp.persist_schedule(p_include_final boolean)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select public.persist_tournament_schedule(
    '10000000-0000-4000-8000-00000000fa01',
    (select tournament.schedule_revision from public.tournaments as tournament
     where tournament.id = '10000000-0000-4000-8000-00000000fa01'),
    pg_temp.schedule_payload(p_include_final)
  );
$$;
grant execute on function pg_temp.persist_schedule(boolean) to authenticated;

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

create function pg_temp.schedule_state()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'revision', tournament.schedule_revision,
    'stages', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', stage.id, 'order', stage.stage_order,
        'format', stage.format::text, 'config', stage.config
      ) order by stage.division_id, stage.stage_order, stage.id)
      from public.stages as stage
      where stage.tournament_id = tournament.id
    ), '[]'::jsonb),
    'matches', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', match.id, 'stage_id', match.stage_id,
        'key', match.match_key, 'team_a_id', match.team_a_id,
        'team_b_id', match.team_b_id, 'score_a', match.score_a,
        'score_b', match.score_b, 'status', match.status::text
      ) order by match.stage_id, match.match_key)
      from public.matches as match
      where match.tournament_id = tournament.id
    ), '[]'::jsonb),
    'entries', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'stage_id', entry.stage_id, 'team_id', entry.team_id,
        'group_no', entry.group_no, 'seed_in_stage', entry.seed_in_stage
      ) order by entry.stage_id, entry.seed_in_stage)
      from public.stage_entries as entry
      where entry.tournament_id = tournament.id
    ), '[]'::jsonb),
    'draws', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'stage_id', draw.stage_id, 'version', draw.version,
        'current', draw.is_current, 'snapshot', draw.snapshot
      ) order by draw.stage_id, draw.version)
      from public.stage_draws as draw
      where draw.tournament_id = tournament.id
    ), '[]'::jsonb)
  )
  from public.tournaments as tournament
  where tournament.id = '10000000-0000-4000-8000-00000000fa01';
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

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000fa01', 'gde-actual-last@example.test');

insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-00000000fa01',
   '00000000-0000-4000-8000-00000000fa01', 'GDE actual last', 'gde-actual-last');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('20000000-0000-4000-8000-00000000fa01',
   '10000000-0000-4000-8000-00000000fa01', 'Main', 1),
  ('20000000-0000-4000-8000-00000000fa02',
   '10000000-0000-4000-8000-00000000fa01', 'Sibling division', 2);

insert into public.teams (id, tournament_id, division_id, name, team_no)
select
  pg_temp.team_id(team_no),
  '10000000-0000-4000-8000-00000000fa01',
  '20000000-0000-4000-8000-00000000fa01',
  pg_catalog.format('Team %s', team_no),
  team_no
from pg_catalog.generate_series(1, 16) as generated(team_no);

insert into public.teams (id, tournament_id, division_id, name, team_no)
select
  ('62000000-0000-4000-8000-00000000e' || pg_catalog.lpad(team_no::text, 3, '0'))::uuid,
  '10000000-0000-4000-8000-00000000fa01',
  '20000000-0000-4000-8000-00000000fa02',
  pg_catalog.format('Sibling team %s', team_no),
  team_no
from pg_catalog.generate_series(1, 8) as generated(team_no);

insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  (
    '50000000-0000-4000-8000-00000000fa01',
    '10000000-0000-4000-8000-00000000fa01',
    '20000000-0000-4000-8000-00000000fa01',
    1, 'Round robin', 'round_robin', pg_temp.round_robin_config()
  ),
  (
    '50000000-0000-4000-8000-00000000fa02',
    '10000000-0000-4000-8000-00000000fa01',
    '20000000-0000-4000-8000-00000000fa01',
    2, 'Group double elimination', 'group_double_elim', pg_temp.gde_config()
  ),
  (
    '50000000-0000-4000-8000-00000000fa03',
    '10000000-0000-4000-8000-00000000fa01',
    '20000000-0000-4000-8000-00000000fa01',
    3, 'Single-elimination final', 'single_elim',
    '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"advanceCount":null,"placementScope":4}'::jsonb
  ),
  (
    '50000000-0000-4000-8000-00000000fa11',
    '10000000-0000-4000-8000-00000000fa01',
    '20000000-0000-4000-8000-00000000fa02',
    1, 'Sibling round one', 'round_robin', pg_temp.sibling_round_robin_config()
  ),
  (
    '50000000-0000-4000-8000-00000000fa12',
    '10000000-0000-4000-8000-00000000fa01',
    '20000000-0000-4000-8000-00000000fa02',
    2, 'Sibling round two', 'round_robin', pg_temp.sibling_round_robin_config()
  ),
  (
    '50000000-0000-4000-8000-00000000fa13',
    '10000000-0000-4000-8000-00000000fa01',
    '20000000-0000-4000-8000-00000000fa02',
    3, 'Sibling final', 'round_robin',
    pg_catalog.jsonb_set(pg_temp.sibling_round_robin_config(), '{advanceCount}', 'null'::jsonb)
  );

-- Remove the downstream stage before any schedule exists, as postgres acting
-- for the owner (the stage-delete trigger requires tournament ownership).
select pg_temp.begin_request((select owner_id from public.tournaments where id = '10000000-0000-4000-8000-00000000fa01'));
delete from public.stages
where id = '50000000-0000-4000-8000-00000000fa03';

select is(
  (select pg_catalog.count(*) from public.stages
   where tournament_id = '10000000-0000-4000-8000-00000000fa01'),
  5::bigint,
  'the main division ends with GDE while another division has a later stage_order'
);

create temporary table rejected_state_before as
select pg_temp.schedule_state() as state;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(
  pg_temp.persist_schedule(false),
  '{"ok":false,"code":"invalid_payload"}'::jsonb,
  'schedule persistence rejects an actual-last GDE with valid snapshot, entries, and matches'
);
reset role;
select is(
  pg_temp.schedule_state(),
  (select state from rejected_state_before),
  'rejection leaves stages, matches, entries, draws, and schedule revision unchanged'
);

insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  (
    '50000000-0000-4000-8000-00000000fa03',
    '10000000-0000-4000-8000-00000000fa01',
    '20000000-0000-4000-8000-00000000fa01',
    3, 'Single-elimination final', 'single_elim',
    '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"advanceCount":null,"placementScope":4}'::jsonb
  );

select pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(
  pg_temp.persist_schedule(true) -> 'ok',
  'true'::jsonb,
  'a valid GDE schedule remains writable while a later stage exists'
);
reset role;
select ok(
  (select pg_catalog.count(*) = 26 from public.matches
   where stage_id = '50000000-0000-4000-8000-00000000fa02')
  and (select pg_catalog.count(*) = 16 from public.stage_entries
       where stage_id = '50000000-0000-4000-8000-00000000fa02')
  and (select pg_catalog.count(*) = 1 and pg_catalog.bool_and(is_current)
       from public.stage_draws
       where stage_id = '50000000-0000-4000-8000-00000000fa02'),
  'the valid control writes the full tie-mode GDE matches, entries, and current draw'
);

reset role;
select is(
  private.atomic_score_graph_v1('50000000-0000-4000-8000-00000000fa02') -> 'ok',
  'true'::jsonb,
  'the persisted later-stage GDE graph is accepted while its final stage exists'
);

select ok(
  (select config ->> 'tieMode' = 'tie'
          and config ->> 'placementRule' = 'band'
          and config ->> 'placementScope' = '8'
   from public.stages where id = '50000000-0000-4000-8000-00000000fa02')
  and not exists (
    select 1 from public.matches
    where stage_id = '50000000-0000-4000-8000-00000000fa02'
      and match_key like 'gde:g%:pl:%'
  ),
  'tie-mode band ranks share placements without playoff classification matches'
);

-- Exercise the later-stage path that derives its bracket from entries.
set local session_replication_role = replica;
delete from public.stage_draws
where stage_id = '50000000-0000-4000-8000-00000000fa02';
set local session_replication_role = origin;
reset role;
select ok(
  not exists (select 1 from public.stage_draws
              where stage_id = '50000000-0000-4000-8000-00000000fa02')
  and private.atomic_score_graph_v1('50000000-0000-4000-8000-00000000fa02') -> 'ok'
       = 'true'::jsonb,
  'the later tie-mode graph validates from entries without a saved draw'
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
       where match.stage_id = '50000000-0000-4000-8000-00000000fa02'
         and match.match_key = 'gde:g1:wb:r1:m1'),
      13, 7, 'done'
    )
  ) ->> 'code',
  'applied',
  'a later-stage GDE accepts a tie-mode band score without a saved draw'
);
reset role;
select ok(
  exists (
    select 1 from public.matches as later_match
    where later_match.stage_id = '50000000-0000-4000-8000-00000000fa02'
      and later_match.match_key = 'gde:g1:wb:r2:m1'
      and '60000000-0000-4000-8000-00000000d001'::uuid
          in (later_match.team_a_id, later_match.team_b_id)
  )
  and private.atomic_score_graph_v1('50000000-0000-4000-8000-00000000fa02') -> 'ok'
       = 'true'::jsonb,
  'tie-mode scoring feeds the winner onward and keeps the GDE graph valid'
);

-- Bypass stage cleanup triggers to create the stale-config state under test.
set local session_replication_role = replica;
delete from public.stages
where id = '50000000-0000-4000-8000-00000000fa03';
set local session_replication_role = origin;

reset role;
select is(
  private.atomic_score_graph_v1('50000000-0000-4000-8000-00000000fa02') -> 'ok',
  'false'::jsonb,
  'the score graph rejects a scheduled GDE after its later stage is removed'
);

select ok(
  pg_temp.safe_function_shape(
    'public.persist_tournament_schedule(uuid,bigint,jsonb)', 'v', true, true
  ),
  'schedule persistence retains VOLATILE DEFINER, empty search_path, and its exact ACL'
);
select ok(
  pg_temp.safe_function_shape(
    'private.atomic_score_graph_v1(uuid)', 's', true, false
  ),
  'the score graph retains STABLE DEFINER, empty search_path, and owner-only ACL'
);

select * from finish();
rollback;
