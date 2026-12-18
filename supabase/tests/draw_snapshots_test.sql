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

-- #269 (M29): authenticated may no longer DELETE public.stages directly. A
-- successful owner delete goes through delete_stage_v1 at the current
-- revision; any {ok:false} reply is raised.
create function pg_temp.owner_delete_stage(p_stage_id uuid, p_clear_draw_stage_ids uuid[] default '{}')
returns void
language plpgsql
as $owner_delete_stage$
declare
  current_stage public.stages%rowtype;
  result jsonb;
begin
  select * into strict current_stage from public.stages where id = p_stage_id;
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  result := public.delete_stage_v1(
    current_stage.tournament_id, current_stage.division_id, current_stage.id,
    (select t.schedule_revision from public.tournaments as t where t.id = current_stage.tournament_id),
    p_clear_draw_stage_ids);
  if result ->> 'ok' is distinct from 'true' then
    raise exception using errcode = 'P0001', message = 'delete_stage_v1 rejected: ' || result::text;
  end if;
end;
$owner_delete_stage$;
grant execute on function pg_temp.owner_delete_stage(uuid, uuid[]) to authenticated;


create function pg_temp.begin_request(p_user_id uuid)
returns void
language plpgsql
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

-- Callers pass ids as untyped literals and CASE results (text); the payload
-- stores them as JSON strings either way.
create function pg_temp.match_json(
  p_stage_id text,
  p_key text,
  p_group integer,
  p_team_a text,
  p_team_b text
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'match_key', p_key,
    'round_no', coalesce(
      ((pg_catalog.regexp_match(p_key, ':r([0-9]+):'))[1])::integer,
      1
    ),
    'group_no', p_group,
    'team_a_id', p_team_a,
    'team_b_id', p_team_b,
    'court_no', null,
    'scheduled_at', null,
    'exact_time', true,
    'conditional', false,
    'match_no', null
  )
$$;

create function pg_temp.schedule_payload(p_extended boolean, p_redrawn boolean)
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
        'matches', case when p_extended then pg_catalog.jsonb_build_array(
          pg_temp.match_json(
            '50000000-0000-4000-8000-00000000d001', 'rr:g1:r1:m1', 1,
            '60000000-0000-4000-8000-00000000d001',
            case when p_redrawn then '60000000-0000-4000-8000-00000000d003'
              else '60000000-0000-4000-8000-00000000d002' end
          ),
          pg_temp.match_json(
            '50000000-0000-4000-8000-00000000d001', 'rr:g2:r1:m1', 2,
            '60000000-0000-4000-8000-00000000d004',
            '60000000-0000-4000-8000-00000000d005'
          ),
          pg_temp.match_json(
            '50000000-0000-4000-8000-00000000d001', 'rr:g2:r2:m1', 2,
            case when p_redrawn then '60000000-0000-4000-8000-00000000d002'
              else '60000000-0000-4000-8000-00000000d003' end,
            '60000000-0000-4000-8000-00000000d005'
          ),
          pg_temp.match_json(
            '50000000-0000-4000-8000-00000000d001', 'rr:g2:r3:m1', 2,
            case when p_redrawn then '60000000-0000-4000-8000-00000000d002'
              else '60000000-0000-4000-8000-00000000d003' end,
            '60000000-0000-4000-8000-00000000d004'
          )
        ) else pg_catalog.jsonb_build_array(
          pg_temp.match_json(
            '50000000-0000-4000-8000-00000000d001', 'rr:g1:r1:m1', 1,
            '60000000-0000-4000-8000-00000000d001',
            case when p_redrawn then '60000000-0000-4000-8000-00000000d003'
              else '60000000-0000-4000-8000-00000000d002' end
          ),
          pg_temp.match_json(
            '50000000-0000-4000-8000-00000000d001', 'rr:g2:r1:m1', 2,
            case when p_redrawn then '60000000-0000-4000-8000-00000000d002'
              else '60000000-0000-4000-8000-00000000d003' end,
            '60000000-0000-4000-8000-00000000d004'
          )
        ) end,
        'replace_entries', true,
        'entries', case when p_extended then
          pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000d001', 'group_no', case when p_redrawn then 1 else 1 end, 'seed_in_stage', 1),
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000d002', 'group_no', case when p_redrawn then 2 else 1 end, 'seed_in_stage', 2),
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000d003', 'group_no', case when p_redrawn then 1 else 2 end, 'seed_in_stage', 3),
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000d004', 'group_no', case when p_redrawn then 2 else 2 end, 'seed_in_stage', 4),
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000d005', 'group_no', 2, 'seed_in_stage', 5)
          )
        else
          pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000d001', 'group_no', 1, 'seed_in_stage', 1),
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000d002', 'group_no', 1, 'seed_in_stage', 2),
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000d003', 'group_no', 2, 'seed_in_stage', 3),
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000d004', 'group_no', 2, 'seed_in_stage', 4)
          )
        end,
        'draw_snapshot', case
          when not p_extended then pg_catalog.jsonb_build_object(
            'version', 1, 'kind', 'groups',
            'method', coalesce((select stage.config ->> 'groupMethod' from public.stages as stage where stage.id = '50000000-0000-4000-8000-00000000d001'), 'random'),
            'sameUnit', coalesce((select stage.config ->> 'sameUnit' from public.stages as stage where stage.id = '50000000-0000-4000-8000-00000000d001'), 'separate'),
            'groupCount', 2,
            'inputTeamIds', pg_catalog.jsonb_build_array(
              '60000000-0000-4000-8000-00000000d001',
              '60000000-0000-4000-8000-00000000d002',
              '60000000-0000-4000-8000-00000000d003',
              '60000000-0000-4000-8000-00000000d004'
            ),
            'groups', pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_array(
                '60000000-0000-4000-8000-00000000d001',
                '60000000-0000-4000-8000-00000000d002'
              ),
              pg_catalog.jsonb_build_array(
                '60000000-0000-4000-8000-00000000d003',
                '60000000-0000-4000-8000-00000000d004'
              )
            )
          )
          when not p_redrawn then pg_catalog.jsonb_build_object(
            'version', 1, 'kind', 'groups',
            'method', coalesce((select stage.config ->> 'groupMethod' from public.stages as stage where stage.id = '50000000-0000-4000-8000-00000000d001'), 'random'),
            'sameUnit', coalesce((select stage.config ->> 'sameUnit' from public.stages as stage where stage.id = '50000000-0000-4000-8000-00000000d001'), 'separate'),
            'groupCount', 2,
            'inputTeamIds', pg_catalog.jsonb_build_array(
              '60000000-0000-4000-8000-00000000d001',
              '60000000-0000-4000-8000-00000000d002',
              '60000000-0000-4000-8000-00000000d003',
              '60000000-0000-4000-8000-00000000d004',
              '60000000-0000-4000-8000-00000000d005'
            ),
            'groups', pg_catalog.jsonb_build_array(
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
          )
          else pg_catalog.jsonb_build_object(
            'version', 1, 'kind', 'groups',
            'method', coalesce((select stage.config ->> 'groupMethod' from public.stages as stage where stage.id = '50000000-0000-4000-8000-00000000d001'), 'random'),
            'sameUnit', coalesce((select stage.config ->> 'sameUnit' from public.stages as stage where stage.id = '50000000-0000-4000-8000-00000000d001'), 'separate'),
            'groupCount', 2,
            'inputTeamIds', pg_catalog.jsonb_build_array(
              '60000000-0000-4000-8000-00000000d001',
              '60000000-0000-4000-8000-00000000d002',
              '60000000-0000-4000-8000-00000000d003',
              '60000000-0000-4000-8000-00000000d004',
              '60000000-0000-4000-8000-00000000d005'
            ),
            'groups', pg_catalog.jsonb_build_array(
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
          )
        end
      ),
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000d002',
        'matches', pg_catalog.jsonb_build_array(
          pg_temp.match_json(
            '50000000-0000-4000-8000-00000000d002', 'se:r1:m1', null,
            null, null
          )
        ),
        'replace_entries', false,
        'entries', '[]'::jsonb
      )
    )
  )
$$;

create temporary table rpc_results(case_name text primary key, result jsonb not null) on commit drop;
create temporary table state_captures(case_name text primary key, state jsonb not null) on commit drop;
grant select, insert on pg_temp.state_captures to anon, authenticated;
grant insert on pg_temp.rpc_results to authenticated;
grant select on pg_temp.rpc_results to authenticated;

create function pg_temp.record_result(p_case text, p_result jsonb)
returns void language sql volatile set search_path = '' as $$
  insert into pg_temp.rpc_results(case_name, result) values (p_case, p_result)
$$;
grant execute on function pg_temp.record_result(text,jsonb) to authenticated;

create function pg_temp.capture_state(p_case text)
returns void language sql volatile set search_path = '' as $$
  insert into pg_temp.state_captures(case_name, state)
  select p_case, pg_catalog.jsonb_build_object(
    'revision', (select tournament.schedule_revision from public.tournaments as tournament where tournament.id = '10000000-0000-4000-8000-00000000d001'),
    'stages', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(stage) order by stage.stage_order) from public.stages as stage where stage.tournament_id = '10000000-0000-4000-8000-00000000d001'), '[]'::jsonb),
    'draws', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(draw) order by draw.stage_id, draw.version) from public.stage_draws as draw where draw.tournament_id = '10000000-0000-4000-8000-00000000d001'), '[]'::jsonb),
    'audits', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(audit) order by audit.stage_id, audit.id) from public.stage_draw_audits as audit where audit.tournament_id = '10000000-0000-4000-8000-00000000d001'), '[]'::jsonb),
    'entries', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry) order by entry.stage_id, entry.team_id) from public.stage_entries as entry where entry.tournament_id = '10000000-0000-4000-8000-00000000d001'), '[]'::jsonb),
    'matches', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match) order by match.stage_id, match.match_key) from public.matches as match where match.tournament_id = '10000000-0000-4000-8000-00000000d001'), '[]'::jsonb)
  )
$$;
create function pg_temp.state_unchanged(p_case text)
returns boolean language plpgsql stable set search_path = '' as $$
begin
  return coalesce(
    (select capture.state = pg_temp.state_now()
     from pg_temp.state_captures as capture where capture.case_name = p_case), false
  );
end;
$$;
create function pg_temp.state_now()
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'revision', (select tournament.schedule_revision from public.tournaments as tournament where tournament.id = '10000000-0000-4000-8000-00000000d001'),
    'stages', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(stage) order by stage.stage_order) from public.stages as stage where stage.tournament_id = '10000000-0000-4000-8000-00000000d001'), '[]'::jsonb),
    'draws', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(draw) order by draw.stage_id, draw.version) from public.stage_draws as draw where draw.tournament_id = '10000000-0000-4000-8000-00000000d001'), '[]'::jsonb),
    'audits', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(audit) order by audit.stage_id, audit.id) from public.stage_draw_audits as audit where audit.tournament_id = '10000000-0000-4000-8000-00000000d001'), '[]'::jsonb),
    'entries', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry) order by entry.stage_id, entry.team_id) from public.stage_entries as entry where entry.tournament_id = '10000000-0000-4000-8000-00000000d001'), '[]'::jsonb),
    'matches', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match) order by match.stage_id, match.match_key) from public.matches as match where match.tournament_id = '10000000-0000-4000-8000-00000000d001'), '[]'::jsonb)
  )
$$;

create function pg_temp.persist_current(p_extended boolean, p_redrawn boolean)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare revision bigint;
begin
  select tournament.schedule_revision into revision
  from public.tournaments as tournament
  where tournament.id = '10000000-0000-4000-8000-00000000d001';
  return public.persist_tournament_schedule(
    '10000000-0000-4000-8000-00000000d001', revision,
    pg_temp.schedule_payload(p_extended, p_redrawn)
  );
end;
$$;
create function pg_temp.persist_preflight()
returns jsonb language plpgsql volatile set search_path = '' as $$
declare result jsonb;
begin
  -- Execute the real write path in a PL/pgSQL subtransaction, then deliberately
  -- raise and catch a private sentinel so every schedule mutation is rolled back.
  begin
    result := pg_temp.persist_current(false,false);
    raise exception using errcode = 'P0001', message = 'S9a preflight rollback';
  exception when sqlstate 'P0001' then
    if sqlerrm = 'S9a preflight rollback' then
      return result;
    end if;
    raise;
  end;
end;
$$;
create function pg_temp.persist_without_first_match()
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  revision bigint;
  payload jsonb;
begin
  select tournament.schedule_revision into revision
  from public.tournaments as tournament
  where tournament.id = '10000000-0000-4000-8000-00000000d001';
  payload := pg_catalog.jsonb_set(
    pg_temp.schedule_payload(false,false), '{stages,0,matches}', '[]'::jsonb
  );
  return public.persist_tournament_schedule(
    '10000000-0000-4000-8000-00000000d001', revision, payload
  );
end;
$$;
create function pg_temp.persist_payload(p_payload jsonb)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare revision bigint;
begin
  select tournament.schedule_revision into revision
  from public.tournaments as tournament
  where tournament.id = '10000000-0000-4000-8000-00000000d001';
  return public.persist_tournament_schedule(
    '10000000-0000-4000-8000-00000000d001', revision, p_payload
  );
end;
$$;
create function pg_temp.redraw_current(p_snapshot jsonb, p_reason text)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare revision bigint;
begin
  select tournament.schedule_revision into revision
  from public.tournaments as tournament
  where tournament.id = '10000000-0000-4000-8000-00000000d001';
  return public.redraw_stage_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    revision, p_reason, p_snapshot
  );
end;
$$;
create function pg_temp.replace_plan_current()
returns jsonb language plpgsql volatile set search_path = '' as $$
declare revision bigint;
begin
  select tournament.schedule_revision into revision
  from public.tournaments as tournament
  where tournament.id = '10000000-0000-4000-8000-00000000d001';
  return public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    revision,
    pg_catalog.jsonb_build_object('version', 1, 'stages', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('existing_stage_id', '50000000-0000-4000-8000-00000000d001', 'name', 'Group', 'format', 'round_robin', 'config', '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'::jsonb),
      pg_catalog.jsonb_build_object('existing_stage_id', '50000000-0000-4000-8000-00000000d002', 'name', 'Final', 'format', 'single_elim', 'config', '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'::jsonb)
    ))
  );
end;
$$;
create function pg_temp.change_structure_current(p_config jsonb)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare revision bigint;
begin
  select tournament.schedule_revision into revision
  from public.tournaments as tournament
  where tournament.id = '10000000-0000-4000-8000-00000000d001';
  return public.change_stage_structure(
    '10000000-0000-4000-8000-00000000d001',
    '20000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    revision,
    pg_catalog.jsonb_build_object('format', 'round_robin', 'config', p_config)
  );
end;
$$;
grant execute on function pg_temp.persist_current(boolean,boolean) to authenticated;
grant execute on function pg_temp.persist_preflight() to authenticated;
grant execute on function pg_temp.persist_without_first_match() to authenticated;
grant execute on function pg_temp.persist_payload(jsonb) to authenticated;
grant execute on function pg_temp.redraw_current(jsonb,text) to authenticated;
grant execute on function pg_temp.replace_plan_current() to authenticated;
grant execute on function pg_temp.change_structure_current(jsonb) to authenticated;

-- Function attributes and ACLs are part of C-11's replacement contract.
with signatures(signature) as (
  values
    ('public.persist_tournament_schedule(uuid,bigint,jsonb)'),
    ('public.redraw_stage_v1(uuid,uuid,bigint,text,jsonb)'),
    ('public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)'),
    ('public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)'),
    ('public.cancel_tournament(uuid,bigint,text)')
)
select ok(
  pg_catalog.bool_and(
    pg_catalog.has_function_privilege('authenticated', signature, 'EXECUTE')
    and not pg_catalog.has_function_privilege('anon', signature, 'EXECUTE')
    and not pg_catalog.has_function_privilege('service_role', signature, 'EXECUTE')
  ),
  'atomic draw and lifecycle RPC ACLs stay owner-scoped to authenticated'
)
from signatures;

with signatures(signature) as (
  values
    ('public.persist_tournament_schedule(uuid,bigint,jsonb)'),
    ('public.redraw_stage_v1(uuid,uuid,bigint,text,jsonb)'),
    ('public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)'),
    ('public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)'),
    ('public.cancel_tournament(uuid,bigint,text)')
)
select ok(
  pg_catalog.bool_and(
    procedure.prosecdef
    and procedure.provolatile = 'v'
    and pg_catalog.array_length(procedure.proconfig, 1) = 1
    and procedure.proowner = (
      select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user
    )
    and exists (
      select 1
      from pg_catalog.pg_options_to_table(coalesce(procedure.proconfig, array[]::text[])) as option
      where option.option_name = 'search_path'
        and option.option_value in ('', '""')
    )
  ),
  'each replaced or new write RPC is VOLATILE SECURITY DEFINER with an empty search_path'
)
from signatures
join pg_catalog.pg_proc as procedure
  on procedure.oid = signatures.signature::pg_catalog.regprocedure;

with signatures(signature) as (
  values
    ('public.persist_tournament_schedule(uuid,bigint,jsonb)'),
    ('public.redraw_stage_v1(uuid,uuid,bigint,text,jsonb)'),
    ('public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)'),
    ('public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)'),
    ('public.cancel_tournament(uuid,bigint,text)')
)
select ok(
  pg_catalog.bool_and(
    (select pg_catalog.count(*) = 2 and pg_catalog.bool_and(
       privilege.grantee in (
         procedure.proowner,
         (select role.oid from pg_catalog.pg_roles as role where role.rolname = 'authenticated')
       )
       and privilege.privilege_type = 'EXECUTE'
       and privilege.grantor = procedure.proowner
       and not privilege.is_grantable
     )
     from pg_catalog.aclexplode(coalesce(
       procedure.proacl, pg_catalog.acldefault('f', procedure.proowner)
     )) as privilege)
  ),
  'public RPC ACLs contain only the owner and the existing authenticated grant'
)
from signatures
join pg_catalog.pg_proc as procedure
  on procedure.oid = signatures.signature::pg_catalog.regprocedure;

select ok(
  procedure.provolatile = 'i'
  and not procedure.prosecdef
  and pg_catalog.array_length(procedure.proconfig, 1) = 1
  and procedure.proowner = (
    select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user
  )
  and (select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
       from pg_catalog.pg_options_to_table(coalesce(procedure.proconfig, array[]::text[]))
       where option_name = 'search_path')
  and (select pg_catalog.count(*) = 1 and pg_catalog.bool_and(
         privilege.grantee = procedure.proowner and privilege.privilege_type = 'EXECUTE'
       )
       from pg_catalog.aclexplode(coalesce(
         procedure.proacl, pg_catalog.acldefault('f', procedure.proowner)
       )) as privilege),
  'the replaced config validator preserves owner, immutable invoker attributes, empty search_path, and private ACL'
)
from pg_catalog.pg_proc as procedure
where procedure.oid = 'private.stage_structure_change_config_valid_v1(text,jsonb,boolean)'::pg_catalog.regprocedure;

select ok(
  procedure.provolatile = 'v'
  and procedure.prosecdef
  and pg_catalog.array_length(procedure.proconfig, 1) = 1
  and procedure.proowner = (
    select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user
  )
  and (select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
       from pg_catalog.pg_options_to_table(coalesce(procedure.proconfig, array[]::text[]))
       where option_name = 'search_path')
  and (select pg_catalog.count(*) = 1 and pg_catalog.bool_and(
         privilege.grantee = procedure.proowner and privilege.privilege_type = 'EXECUTE'
       )
       from pg_catalog.aclexplode(coalesce(
         procedure.proacl, pg_catalog.acldefault('f', procedure.proowner)
       )) as privilege),
  'the replaced structure trigger preserves owner, definer attributes, empty search_path, and private ACL'
)
from pg_catalog.pg_proc as procedure
where procedure.oid = 'private.guard_stage_graph_config_v1()'::pg_catalog.regprocedure;

select ok(
  not pg_catalog.has_function_privilege('authenticated', 'private.guard_stage_graph_config_v1()', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'private.guard_stage_graph_config_v1()', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'private.guard_stage_graph_config_v1()', 'EXECUTE'),
  'the private structure trigger has no direct execution grant'
);

select ok(
  not pg_catalog.has_table_privilege('anon', 'public.stage_draws', 'SELECT')
  and not pg_catalog.has_table_privilege('anon', 'public.stage_draw_audits', 'SELECT')
  and pg_catalog.has_table_privilege('authenticated', 'public.stage_draws', 'SELECT')
  and pg_catalog.has_table_privilege('authenticated', 'public.stage_draw_audits', 'SELECT')
  and not pg_catalog.has_table_privilege('authenticated', 'public.stage_draws', 'INSERT')
  and not pg_catalog.has_table_privilege('authenticated', 'public.stage_draws', 'UPDATE')
  and not pg_catalog.has_table_privilege('authenticated', 'public.stage_draws', 'DELETE')
  and not pg_catalog.has_table_privilege('authenticated', 'public.stage_draw_audits', 'INSERT')
  and not pg_catalog.has_table_privilege('authenticated', 'public.stage_draw_audits', 'UPDATE')
  and not pg_catalog.has_table_privilege('authenticated', 'public.stage_draw_audits', 'DELETE')
  and not pg_catalog.has_table_privilege('authenticated', 'public.stage_draw_audits', 'TRUNCATE')
  and not pg_catalog.has_table_privilege('service_role', 'public.stage_draws', 'SELECT')
  and not pg_catalog.has_table_privilege('service_role', 'public.stage_draw_audits', 'SELECT')
  and not pg_catalog.has_table_privilege('service_role', 'public.stage_draws', 'INSERT')
  and not pg_catalog.has_table_privilege('service_role', 'public.stage_draws', 'UPDATE')
  and not pg_catalog.has_table_privilege('service_role', 'public.stage_draws', 'DELETE')
  and not pg_catalog.has_table_privilege('service_role', 'public.stage_draw_audits', 'INSERT')
  and not pg_catalog.has_table_privilege('service_role', 'public.stage_draw_audits', 'UPDATE')
  and not pg_catalog.has_table_privilege('service_role', 'public.stage_draw_audits', 'DELETE')
  and not pg_catalog.has_table_privilege('service_role', 'public.stage_draw_audits', 'TRUNCATE')
  and not exists (
    select 1
    from pg_catalog.pg_class as relation
    cross join lateral pg_catalog.aclexplode(coalesce(
      relation.relacl, pg_catalog.acldefault('r', relation.relowner)
    )) as privilege
    where relation.oid in (
      'public.stage_draws'::pg_catalog.regclass,
      'public.stage_draw_audits'::pg_catalog.regclass
    )
      and privilege.grantee <> relation.relowner
      and privilege.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
  ),
  'draw tables deny anon access and all direct writes while granting owner-filtered reads'
);
select ok(
  (select relation.relrowsecurity from pg_catalog.pg_class as relation where relation.oid = 'public.stage_draws'::pg_catalog.regclass)
  and (select relation.relrowsecurity from pg_catalog.pg_class as relation where relation.oid = 'public.stage_draw_audits'::pg_catalog.regclass),
  'RLS is explicitly enabled on both draw tables'
);
select ok(
  not (select attribute.attnotnull from pg_catalog.pg_attribute as attribute
       where attribute.attrelid = 'public.stage_draw_audits'::pg_catalog.regclass
         and attribute.attname = 'stage_id' and not attribute.attisdropped)
  and (select attribute.attnotnull from pg_catalog.pg_attribute as attribute
       where attribute.attrelid = 'public.stage_draw_audits'::pg_catalog.regclass
         and attribute.attname = 'stage_name' and not attribute.attisdropped)
  and exists (
    select 1 from pg_catalog.pg_constraint as constraint_row
    where constraint_row.conrelid = 'public.stage_draw_audits'::pg_catalog.regclass
      and constraint_row.contype = 'f'
      and pg_catalog.pg_get_constraintdef(constraint_row.oid) ilike '%ON DELETE SET NULL (stage_id)%'
  ),
  'audit rows detach from a deleted stage while retaining the stage name'
);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000d001', 's9a-owner@example.test'),
  ('00000000-0000-4000-8000-00000000d002', 's9a-intruder@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-00000000d001', '00000000-0000-4000-8000-00000000d001', 'Draw snapshots', 's9a-draw-snapshots');
insert into public.divisions (id, tournament_id, name, division_order) values
  ('20000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', 'Main', 1);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 1, 'Group', 'round_robin', '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000d002', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 2, 'Final', 'single_elim', '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');
insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('60000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'A', 1),
  ('60000000-0000-4000-8000-00000000d002', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'B', 2),
  ('60000000-0000-4000-8000-00000000d003', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'C', 3),
  ('60000000-0000-4000-8000-00000000d004', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'D', 4);

create function public.s9a_test_failpoint_v1()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  selected_point text := pg_catalog.current_setting('private.s9a_failpoint', true);
begin
  if selected_point = tg_table_name || ':' || tg_op then
    raise exception using errcode = 'P0001', message = 'S9a injected write failure';
  end if;
  if tg_table_name = 'tournaments'
     and tg_op = 'UPDATE'
     and selected_point = 'tournaments:REVISION' then
    if new.schedule_revision is distinct from old.schedule_revision then
      raise exception using errcode = 'P0001', message = 'S9a injected write failure';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke execute on function public.s9a_test_failpoint_v1() from public, anon, authenticated, service_role;
create trigger s9a_draw_failpoint before insert or update on public.stage_draws
  for each row execute function public.s9a_test_failpoint_v1();
create trigger s9a_audit_failpoint before insert on public.stage_draw_audits
  for each row execute function public.s9a_test_failpoint_v1();
create trigger s9a_match_failpoint before insert or delete on public.matches
  for each row execute function public.s9a_test_failpoint_v1();
create trigger s9a_entry_failpoint before insert or delete on public.stage_entries
  for each row execute function public.s9a_test_failpoint_v1();
create trigger s9a_revision_failpoint before update of schedule_revision on public.tournaments
  for each row execute function public.s9a_test_failpoint_v1();

select ok(
  private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_temp.schedule_payload(false,false) -> 'stages' -> 0 -> 'draw_snapshot',
    pg_temp.schedule_payload(false,false) -> 'stages' -> 0 -> 'entries'
  ),
  'the baseline fixture satisfies snapshot validation'
);
select ok(
  private.stage_draw_matches_valid_v1(
    pg_temp.schedule_payload(false,false) -> 'stages' -> 0 -> 'draw_snapshot',
    pg_temp.schedule_payload(false,false) -> 'stages' -> 0 -> 'matches'
  ),
  'the baseline fixture satisfies snapshot-to-match validation'
);

select pg_temp.capture_state('persist-preflight');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result('persist-preflight', pg_temp.persist_preflight());
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'persist-preflight'),
  null::text,
  'the baseline RPC reaches its write path (RPC code: ' ||
    coalesce((select result ->> 'code' from pg_temp.rpc_results where case_name = 'persist-preflight'), 'none') || ')'
);
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'persist-preflight'), 'true', 'baseline atomic persistence succeeds inside the rollback preflight');
select ok(pg_temp.state_unchanged('persist-preflight'), 'preflight rollback leaves the complete schedule state untouched');

-- Each failed write point rolls back any earlier snapshot/audit/schedule writes
-- and leaves the optimistic revision untouched.
select pg_temp.capture_state('persist-fail-draw');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'stage_draws:INSERT', true);
set local role authenticated;
select throws_ok('select pg_temp.persist_current(false,false)', 'P0001', 'S9a injected write failure', 'snapshot insert failure aborts the atomic schedule write');
reset role;
select ok(pg_temp.state_unchanged('persist-fail-draw'), 'snapshot-insert failure rolls back all rows and revision');

select pg_temp.capture_state('persist-fail-audit');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'stage_draw_audits:INSERT', true);
set local role authenticated;
select throws_ok('select pg_temp.persist_current(false,false)', 'P0001', 'S9a injected write failure', 'audit insert failure aborts the atomic schedule write');
reset role;
select ok(pg_temp.state_unchanged('persist-fail-audit'), 'audit-insert failure rolls back the new snapshot and revision');

select pg_temp.capture_state('persist-fail-match');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'matches:INSERT', true);
set local role authenticated;
select throws_ok('select pg_temp.persist_current(false,false)', 'P0001', 'S9a injected write failure', 'match insert failure aborts the atomic schedule write');
reset role;
select ok(pg_temp.state_unchanged('persist-fail-match'), 'match-insert failure rolls back snapshots, audits, and revision');

select pg_temp.capture_state('persist-fail-entry');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'stage_entries:INSERT', true);
set local role authenticated;
select throws_ok('select pg_temp.persist_current(false,false)', 'P0001', 'S9a injected write failure', 'entry insert failure aborts the atomic schedule write');
reset role;
select ok(pg_temp.state_unchanged('persist-fail-entry'), 'entry-insert failure rolls back snapshots, audits, matches, and revision');

select pg_temp.capture_state('persist-fail-revision');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'tournaments:REVISION', true);
set local role authenticated;
select throws_ok('select pg_temp.persist_current(false,false)', 'P0001', 'S9a injected write failure', 'revision update failure aborts the atomic schedule write');
reset role;
select ok(pg_temp.state_unchanged('persist-fail-revision'), 'revision-update failure rolls back every schedule write');

select pg_catalog.set_config('private.s9a_failpoint', '', true);
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result('first-persist', pg_temp.persist_current(false,false));
reset role;
select is(
  (select result ->> 'code' from pg_temp.rpc_results where case_name = 'first-persist'),
  null::text,
  'the first persistence attempt returned no early-exit code (RPC code: ' ||
    coalesce((select result ->> 'code' from pg_temp.rpc_results where case_name = 'first-persist'), 'none') || ')'
);
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'first-persist'), 'true', 'the first atomic schedule write succeeds');
select is((select snapshot from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001' and is_current), pg_temp.schedule_payload(false,false) -> 'stages' -> 0 -> 'draw_snapshot', 'the complete first groups snapshot is persisted exactly');
select is((select count(*)::integer from public.stage_draws where tournament_id = '10000000-0000-4000-8000-00000000d001' and is_current), 1, 'only a known-entrant stage stores a current snapshot');
select is((select count(*)::integer from public.stage_draws where tournament_id = '10000000-0000-4000-8000-00000000d001' and created_by = '00000000-0000-4000-8000-00000000d001' and created_at is not null), 1, 'snapshot rows record the authenticated owner and creation time');
select is((select count(*)::integer from public.stage_draw_audits where tournament_id = '10000000-0000-4000-8000-00000000d001' and reason = '首次抽籤'), 1, 'the first snapshot creates one initial-draw audit row');
select is((select count(*)::integer from public.stage_draw_audits where tournament_id = '10000000-0000-4000-8000-00000000d001' and actor = '00000000-0000-4000-8000-00000000d001' and created_at is not null and prev_version is null and next_version = 1 and stage_name = 'Group'), 1, 'the initial audit records owner, time, stage name, and version transition');
select is((select jsonb_array_length(result -> 'draws') from pg_temp.rpc_results where case_name = 'first-persist'), 1, 'the atomic RPC returns the one effective snapshot');

select ok(
  not private.stage_draw_matches_valid_v1(
    pg_temp.schedule_payload(false,false) -> 'stages' -> 0 -> 'draw_snapshot',
    pg_catalog.jsonb_set(
      pg_temp.schedule_payload(false,false) -> 'stages' -> 0 -> 'matches',
      '{0,group_no}', '2'::jsonb
    )
  ),
  'a known entrant cannot appear in a match assigned to a different snapshot group'
);
select ok(
  private.stage_draw_matches_valid_v1(
    '{"version":1,"kind":"bracket","inputTeamIds":["60000000-0000-4000-8000-00000000d001","60000000-0000-4000-8000-00000000d002","60000000-0000-4000-8000-00000000d003"],"order":["60000000-0000-4000-8000-00000000d001","60000000-0000-4000-8000-00000000d002","60000000-0000-4000-8000-00000000d003"]}'::jsonb,
    '[{"match_key":"se:r1:m1","team_a_id":"60000000-0000-4000-8000-00000000d001","team_b_id":null},{"match_key":"se:r1:m2","team_a_id":"60000000-0000-4000-8000-00000000d002","team_b_id":"60000000-0000-4000-8000-00000000d003"}]'::jsonb
  ),
  'a bracket snapshot reconstructs the seeded first round and its bye'
);
select ok(
  not private.stage_draw_matches_valid_v1(
    '{"version":1,"kind":"bracket","inputTeamIds":["60000000-0000-4000-8000-00000000d001","60000000-0000-4000-8000-00000000d002","60000000-0000-4000-8000-00000000d003"],"order":["60000000-0000-4000-8000-00000000d001","60000000-0000-4000-8000-00000000d002","60000000-0000-4000-8000-00000000d003"]}'::jsonb,
    '[{"match_key":"se:r1:m1","team_a_id":"60000000-0000-4000-8000-00000000d001","team_b_id":"60000000-0000-4000-8000-00000000d002"},{"match_key":"se:r1:m2","team_a_id":null,"team_b_id":"60000000-0000-4000-8000-00000000d003"}]'::jsonb
  ),
  'a bracket cannot move the bye or another seed between first-round pairs'
);
select ok(
  not private.stage_draw_snapshot_valid_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    pg_catalog.jsonb_set(
      pg_temp.schedule_payload(false,false) -> 'stages' -> 0 -> 'draw_snapshot',
      '{inputTeamIds,0}', '"adv:1"'::jsonb
    ),
    pg_temp.schedule_payload(false,false) -> 'stages' -> 0 -> 'entries'
  ),
  'adv:* cannot be persisted as a snapshot input ID'
);

select pg_temp.capture_state('placeholder-snapshot');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'placeholder-snapshot',
  pg_temp.persist_payload(pg_catalog.jsonb_set(
    pg_temp.schedule_payload(false,false),
    '{stages,1,draw_snapshot}',
    '{"version":1,"kind":"bracket","inputTeamIds":["60000000-0000-4000-8000-00000000d001","60000000-0000-4000-8000-00000000d002"],"order":["60000000-0000-4000-8000-00000000d001","60000000-0000-4000-8000-00000000d002"]}'::jsonb
  ))
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'placeholder-snapshot'), 'invalid_payload', 'the database rejects a draw snapshot on an adv:* placeholder stage');
select ok(pg_temp.state_unchanged('placeholder-snapshot'), 'a rejected placeholder draw changes no rows or revision');

select pg_temp.capture_state('snapshot-missing-match-team');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result('snapshot-missing-match-team', pg_temp.persist_without_first_match());
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'snapshot-missing-match-team'), 'invalid_payload', 'a snapshot payload must include every entrant in its match team set');
select ok(pg_temp.state_unchanged('snapshot-missing-match-team'), 'snapshot, entries, matches, and revision remain unchanged when their team sets disagree');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result('repeat-persist', pg_temp.persist_current(false,false));
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'repeat-persist'), 'true', 'repeated generation succeeds');
select is((select max(version)::integer from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001'), 1, 'repeated generation reuses the exact committed version');
select is((select count(*)::integer from public.stage_draw_audits where tournament_id = '10000000-0000-4000-8000-00000000d001'), 1, 'a retry with unchanged input adds no audit row');
select is((select (result ->> 'revision')::bigint from pg_temp.rpc_results where case_name = 'repeat-persist'), (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000d001'), 'the committed revision matches the repeat response');

insert into public.matches (
  tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id
) values (
  '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001',
  '50000000-0000-4000-8000-00000000d001',
  'rr:obsolete:m1', 1, 1,
  '60000000-0000-4000-8000-00000000d001',
  '60000000-0000-4000-8000-00000000d002'
);
select pg_temp.capture_state('persist-fail-match-delete');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'matches:DELETE', true);
set local role authenticated;
select throws_ok('select pg_temp.persist_current(false,false)', 'P0001', 'S9a injected write failure', 'schedule replacement aborts when an obsolete match is deleted');
reset role;
select ok(pg_temp.state_unchanged('persist-fail-match-delete'), 'match-delete failure rolls back the full schedule replacement and revision');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
delete from public.matches where match_key = 'rr:obsolete:m1';

select pg_temp.capture_state('persist-fail-entry-delete');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'stage_entries:DELETE', true);
set local role authenticated;
select throws_ok('select pg_temp.persist_current(false,false)', 'P0001', 'S9a injected write failure', 'schedule replacement aborts when entries are cleared');
reset role;
select ok(pg_temp.state_unchanged('persist-fail-entry-delete'), 'entry-delete failure rolls back match upserts and revision');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
-- #269 (M29): authenticated can no longer DELETE stages directly and
-- delete_stage_v1 refuses earlier (existing_matches/draw_clear_required), so
-- the trigger guard is exercised as the table owner.
select throws_ok('delete from public.stages where id = ''50000000-0000-4000-8000-00000000d001''', '55000', 'stage_schedule_exists', 'a stage with matches cannot be deleted through direct table access');

insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('60000000-0000-4000-8000-00000000d005', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'E', 5);
select pg_temp.capture_state('persist-fail-draw-replace');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'stage_draws:INSERT', true);
set local role authenticated;
select throws_ok('select pg_temp.persist_current(true,false)', 'P0001', 'S9a injected write failure', 'changed-input persistence aborts if the new version insert fails');
reset role;
select ok(pg_temp.state_unchanged('persist-fail-draw-replace'), 'failed changed-input replacement restores the prior snapshot and revision');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result('input-changed', pg_temp.persist_current(true,false));
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'input-changed'), 'true', 'a changed roster is persisted atomically');
select is((select version from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001' and is_current), 2, 'changed input creates the next snapshot version');
select is((select is_current from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001' and version = 1), false, 'input change invalidates the prior snapshot version');
select is((select reason from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-00000000d001' order by next_version desc limit 1), '名單或分組設定變更', 'changed input records the automatic audit reason');
select is((select prev_version from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-00000000d001' order by next_version desc limit 1), 1, 'changed-input audit links the prior version');
select is((select next_version from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-00000000d001' order by next_version desc limit 1), 2, 'changed-input audit links the new version');
select is((select prev_groups from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-00000000d001' order by next_version desc limit 1), pg_temp.schedule_payload(false,false) -> 'stages' -> 0 -> 'draw_snapshot' -> 'groups', 'changed-input audit records the old group result');
select is((select next_groups from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-00000000d001' order by next_version desc limit 1), pg_temp.schedule_payload(true,false) -> 'stages' -> 0 -> 'draw_snapshot' -> 'groups', 'changed-input audit records the new group result');

select pg_temp.capture_state('redraw-empty-reason');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'redraw-empty-reason',
  pg_temp.redraw_current(
    pg_temp.schedule_payload(true,false) -> 'stages' -> 0 -> 'draw_snapshot',
    E' \t\n '
  )
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'redraw-empty-reason'), 'invalid_reason', 'a blank trimmed reason is rejected');
select ok(pg_temp.state_unchanged('redraw-empty-reason'), 'blank reason changes neither snapshots nor revision');

select pg_temp.capture_state('redraw-malformed-snapshot');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'redraw-malformed-snapshot',
  pg_temp.redraw_current(
    pg_catalog.jsonb_set(
      pg_temp.schedule_payload(true,false) -> 'stages' -> 0 -> 'draw_snapshot',
      '{groups}', '"not-an-array"'::jsonb
    ),
    'malformed snapshot'
  )
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'redraw-malformed-snapshot'), 'invalid_payload', 'malformed snapshot shapes return a closed invalid-payload result');
select ok(pg_temp.state_unchanged('redraw-malformed-snapshot'), 'malformed snapshot rejection performs no writes');

select pg_temp.capture_state('redraw-success-before');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'redraw-success',
  pg_temp.redraw_current(
    pg_temp.schedule_payload(true,true) -> 'stages' -> 0 -> 'draw_snapshot',
    '  owner requested redraw  '
  )
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'redraw-success'), 'redrawn', 'owner redraw succeeds with a nonblank reason');
select is(
  (select (result ->> 'revision')::bigint from pg_temp.rpc_results where case_name = 'redraw-success'),
  (select (state ->> 'revision')::bigint + 1 from pg_temp.state_captures where case_name = 'redraw-success-before'),
  'redraw increments revision exactly once'
);
select is((select version from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001' and is_current), 3, 'redraw creates a new current version');
select is((select is_current from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001' and version = 2), false, 'redraw invalidates the prior current version');
select is((select snapshot from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001' and is_current), pg_temp.schedule_payload(true,true) -> 'stages' -> 0 -> 'draw_snapshot', 'redraw persists the supplied closed snapshot exactly');
select is((select reason from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-00000000d001' order by next_version desc limit 1), 'owner requested redraw', 'redraw trims and stores the required reason');
select is((select prev_version from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-00000000d001' order by next_version desc limit 1), 2, 'redraw audit records the previous version');
select is((select next_version from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-00000000d001' order by next_version desc limit 1), 3, 'redraw audit records the next version');
select is((select prev_groups from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-00000000d001' order by next_version desc limit 1), pg_temp.schedule_payload(true,false) -> 'stages' -> 0 -> 'draw_snapshot' -> 'groups', 'redraw audit stores the prior groups');
select is((select next_groups from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-00000000d001' order by next_version desc limit 1), pg_temp.schedule_payload(true,true) -> 'stages' -> 0 -> 'draw_snapshot' -> 'groups', 'redraw audit stores the replacement groups');
select is((select count(*)::integer from public.matches where stage_id in ('50000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d002')), 0, 'redraw clears target and downstream matches');
select is((select count(*)::integer from public.stage_entries where stage_id = '50000000-0000-4000-8000-00000000d001'), 0, 'redraw clears target stage entries until generation persists the new schedule');
select is((select count(*)::integer from public.stage_entries where stage_id = '50000000-0000-4000-8000-00000000d002'), 0, 'redraw clears downstream stage entries');
select is((select snapshot -> 'groups' from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001' and is_current), (pg_temp.schedule_payload(true,true) -> 'stages' -> 0 -> 'draw_snapshot' -> 'groups'), 'redraw stores the exact group result in its private snapshot');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result('after-redraw-persist', pg_temp.persist_current(true,true));
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'after-redraw-persist'), 'true', 'schedule generation consumes the committed redraw snapshot');
select is((select version from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001' and is_current), 3, 'schedule generation reuses the explicit redraw version');

-- A playing status blocks redraw independently from score values.
update public.matches set status = 'playing'
where stage_id = '50000000-0000-4000-8000-00000000d002' and match_key = 'se:r1:m1';
select pg_temp.capture_state('redraw-playing');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'redraw-playing',
  pg_temp.redraw_current(pg_temp.schedule_payload(true,true) -> 'stages' -> 0 -> 'draw_snapshot', 'playing blocked')
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'redraw-playing'), 'affected_results', 'a playing match without scores blocks redraw');
select ok(pg_temp.state_unchanged('redraw-playing'), 'playing-match rejection makes no database changes');
update public.matches set status = 'pending'
where stage_id = '50000000-0000-4000-8000-00000000d002' and match_key = 'se:r1:m1';

update public.matches set score_a = 13, score_b = 7
where stage_id = '50000000-0000-4000-8000-00000000d001' and match_key = 'rr:g1:r1:m1';
select pg_temp.capture_state('redraw-scored');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'redraw-scored',
  pg_temp.redraw_current(pg_temp.schedule_payload(true,true) -> 'stages' -> 0 -> 'draw_snapshot', 'score blocked')
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'redraw-scored'), 'affected_results', 'a score blocks redraw independently of match status');
select ok(pg_temp.state_unchanged('redraw-scored'), 'score rejection leaves snapshot, schedule, audit, and revision unchanged');
update public.matches set score_a = null, score_b = null
where stage_id = '50000000-0000-4000-8000-00000000d001' and match_key = 'rr:g1:r1:m1';

update public.matches set status = 'done', score_a = 13, score_b = 7
where stage_id = '50000000-0000-4000-8000-00000000d001' and match_key = 'rr:g1:r1:m1';
select pg_temp.capture_state('redraw-done');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'redraw-done',
  pg_temp.redraw_current(pg_temp.schedule_payload(true,true) -> 'stages' -> 0 -> 'draw_snapshot', 'done blocked')
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'redraw-done'), 'affected_results', 'a finished match blocks redraw');
select ok(pg_temp.state_unchanged('redraw-done'), 'done-match rejection makes no database changes');
update public.matches set status = 'pending', score_a = null, score_b = null
where stage_id = '50000000-0000-4000-8000-00000000d001' and match_key = 'rr:g1:r1:m1';
delete from public.matches where stage_id = '50000000-0000-4000-8000-00000000d002' and match_key = 'se:r1:m1';

select pg_temp.capture_state('redraw-non-owner');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d002');
set local role authenticated;
select pg_temp.record_result(
  'redraw-non-owner',
  public.redraw_stage_v1(
    '10000000-0000-4000-8000-00000000d001',
    '50000000-0000-4000-8000-00000000d001',
    0, 'intruder attempt',
    pg_temp.schedule_payload(true,true) -> 'stages' -> 0 -> 'draw_snapshot'
  )
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'redraw-non-owner'), 'not_found', 'a non-owner cannot redraw and receives the generic not-found result');
select ok(pg_temp.state_unchanged('redraw-non-owner'), 'non-owner redraw changes no tournament state');

-- Published results expose the existing stage_entries fields while keeping
-- snapshots and audits private. Cancellation removes public rows, not draws.
update public.tournaments
set is_public = true, published_at = '2026-09-26T00:00:00Z'
where id = '10000000-0000-4000-8000-00000000d001';
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'redraw-published',
  pg_temp.redraw_current(pg_temp.schedule_payload(true,true) -> 'stages' -> 0 -> 'draw_snapshot', 'published')
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'redraw-published'), 'tournament_published', 'published tournaments reject redraw');

-- Capture the true entry count as the fixture owner, so anon must see exactly
-- the stored rows (fixture-size independent).
select pg_catalog.set_config('test.entry_count', (select count(*)::text from public.stage_entries where tournament_id = '10000000-0000-4000-8000-00000000d001'), true);
select ok((select count(*) > 0 from public.stage_entries where tournament_id = '10000000-0000-4000-8000-00000000d001'), 'published fixture has stored stage entries');
select pg_catalog.set_config('request.jwt.claim.sub', '', true);
select pg_catalog.set_config('request.jwt.claims', '{"role":"anon"}', true);
select pg_catalog.set_config('private.schedule_revision_markers', '', true);
set local role anon;
-- Since M18c (#181 S3) anon reads them through the exact-code board RPC, not
-- the table.
select throws_ok($$select group_no, seed_in_stage from public.stage_entries where tournament_id = '10000000-0000-4000-8000-00000000d001'$$, '42501', null, 'anon cannot read stage_entries directly (M18c)');
select is((select count(*)::integer from pg_catalog.jsonb_array_elements(public.get_public_board_v1('s9a-draw-snapshots') -> 'stage_entries') as entry where entry ? 'group_no' and entry ? 'seed_in_stage'), pg_catalog.current_setting('test.entry_count')::integer, 'anon reads the published group and seed fields through get_public_board_v1');
reset role;
select ok(
  not pg_catalog.has_table_privilege('anon', 'public.stage_draws', 'SELECT')
  and not pg_catalog.has_table_privilege('anon', 'public.stage_draw_audits', 'SELECT'),
  'anon cannot read snapshots or audit rows while published'
);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d002');
set local role authenticated;
select is((select count(*)::integer from public.stage_draws where tournament_id = '10000000-0000-4000-8000-00000000d001'), 0, 'authenticated non-owners cannot read draw snapshots');
select is((select count(*)::integer from public.stage_draw_audits where tournament_id = '10000000-0000-4000-8000-00000000d001'), 0, 'authenticated non-owners cannot read audit rows');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'cancel',
  public.cancel_tournament(
    '10000000-0000-4000-8000-00000000d001',
    (select tournament.schedule_revision from public.tournaments as tournament where tournament.id = '10000000-0000-4000-8000-00000000d001'),
    'Draw snapshots'
  )
);
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'cancel'), 'true', 'cancellation succeeds for the owner');
select is((select count(*)::integer from public.stage_draws where tournament_id = '10000000-0000-4000-8000-00000000d001' and is_current), 1, 'cancellation preserves the active known-entrant snapshot');
select is((select count(*)::integer from public.stage_draw_audits where tournament_id = '10000000-0000-4000-8000-00000000d001'), 3, 'cancellation preserves the draw audit history');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select is((select count(*)::integer from public.stage_draws where tournament_id = '10000000-0000-4000-8000-00000000d001'), 3, 'the owner can still read retained snapshots after cancellation');
select is((select count(*)::integer from public.stage_draw_audits where tournament_id = '10000000-0000-4000-8000-00000000d001'), 3, 'the owner can still read retained audits after cancellation');
reset role;
select pg_catalog.set_config('request.jwt.claim.sub', '', true);
select pg_catalog.set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
select is(coalesce(pg_catalog.jsonb_array_length(public.get_public_board_v1('s9a-draw-snapshots') -> 'stage_entries'), 0), 0, 'anon no longer sees group or seed entries after cancellation (board RPC)');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'redraw-after-cancel',
  pg_temp.redraw_current(pg_temp.schedule_payload(true,false) -> 'stages' -> 0 -> 'draw_snapshot', 'redraw after cancellation')
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'redraw-after-cancel'), 'redrawn', 'an owner can redraw after cancellation using the retained input snapshot');
select is((select version from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001' and is_current), 4, 'post-cancel redraw advances the retained version');
select is((select count(*)::integer from public.stage_entries where stage_id = '50000000-0000-4000-8000-00000000d001'), 0, 'post-cancel redraw keeps entries cleared until schedule generation');
select is((select count(*)::integer from public.stage_draw_audits where tournament_id = '10000000-0000-4000-8000-00000000d001'), 4, 'post-cancel redraw appends an audit record');

-- Re-generating after cancellation reuses the retained draw versions.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result('after-cancel-persist', pg_temp.persist_current(true,false));
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'after-cancel-persist'), 'true', 'generation after cancellation succeeds');
select is((select version from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001' and is_current), 4, 'generation after cancellation reuses the retained group snapshot');
select is((select count(*)::integer from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d002'), 0, 'generation after cancellation keeps the placeholder stage free of snapshots');

-- Every mutating step in redraw is fault-injected independently. Each attempt
-- raises inside a savepoint, and the complete state/revision remains identical.
select pg_temp.capture_state('redraw-fail-match-delete');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'matches:DELETE', true);
set local role authenticated;
select throws_ok('select pg_temp.redraw_current(pg_temp.schedule_payload(true,true)->''stages''->0->''draw_snapshot'', ''rollback probe'')', 'P0001', 'S9a injected write failure', 'redraw match deletion failure aborts');
reset role;
select ok(pg_temp.state_unchanged('redraw-fail-match-delete'), 'match-delete failure rolls back all redraw writes and revision');

select pg_temp.capture_state('redraw-fail-entry-delete');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'stage_entries:DELETE', true);
set local role authenticated;
select throws_ok('select pg_temp.redraw_current(pg_temp.schedule_payload(true,true)->''stages''->0->''draw_snapshot'', ''rollback probe'')', 'P0001', 'S9a injected write failure', 'redraw entry deletion failure aborts');
reset role;
select ok(pg_temp.state_unchanged('redraw-fail-entry-delete'), 'entry-delete failure rolls back match deletion and revision');

select pg_temp.capture_state('redraw-fail-draw-update');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'stage_draws:UPDATE', true);
set local role authenticated;
select throws_ok('select pg_temp.redraw_current(pg_temp.schedule_payload(true,true)->''stages''->0->''draw_snapshot'', ''rollback probe'')', 'P0001', 'S9a injected write failure', 'redraw old-version invalidation failure aborts');
reset role;
select ok(pg_temp.state_unchanged('redraw-fail-draw-update'), 'draw invalidation failure restores schedule and revision');

select pg_temp.capture_state('redraw-fail-draw-insert');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'stage_draws:INSERT', true);
set local role authenticated;
select throws_ok('select pg_temp.redraw_current(pg_temp.schedule_payload(true,true)->''stages''->0->''draw_snapshot'', ''rollback probe'')', 'P0001', 'S9a injected write failure', 'redraw new-version insert failure aborts');
reset role;
select ok(pg_temp.state_unchanged('redraw-fail-draw-insert'), 'draw insert failure restores the prior current version');

select pg_temp.capture_state('redraw-fail-audit');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'stage_draw_audits:INSERT', true);
set local role authenticated;
select throws_ok('select pg_temp.redraw_current(pg_temp.schedule_payload(true,true)->''stages''->0->''draw_snapshot'', ''rollback probe'')', 'P0001', 'S9a injected write failure', 'redraw audit insert failure aborts');
reset role;
select ok(pg_temp.state_unchanged('redraw-fail-audit'), 'audit failure rolls back the new snapshot and all cleared rows');

select pg_temp.capture_state('redraw-fail-revision');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'tournaments:REVISION', true);
set local role authenticated;
select throws_ok('select pg_temp.redraw_current(pg_temp.schedule_payload(true,true)->''stages''->0->''draw_snapshot'', ''rollback probe'')', 'P0001', 'S9a injected write failure', 'redraw revision update failure aborts');
reset role;
select ok(pg_temp.state_unchanged('redraw-fail-revision'), 'revision failure rolls back every preceding redraw step');
select pg_catalog.set_config('private.s9a_failpoint', '', true);

-- Matches lock each new config field. After matches are removed, the active
-- snapshot alone continues to lock both direct updates and plan replacement.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select throws_ok('select pg_temp.owner_update_stage(''50000000-0000-4000-8000-00000000d001'', $c$config || ''{"groupCount":1}''::jsonb$c$)', '55000', 'stage_graph_locked', 'groupCount is locked while matches exist');
select throws_ok('select pg_temp.owner_update_stage(''50000000-0000-4000-8000-00000000d001'', $c$config || ''{"groupMethod":"seed"}''::jsonb$c$)', '55000', 'stage_graph_locked', 'groupMethod is locked while matches exist');
select throws_ok('select pg_temp.owner_update_stage(''50000000-0000-4000-8000-00000000d001'', $c$config || ''{"sameUnit":"allow"}''::jsonb$c$)', '55000', 'stage_graph_locked', 'sameUnit is locked while matches exist');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
delete from public.matches where tournament_id = '10000000-0000-4000-8000-00000000d001';
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result('replace-plan-draw-locked', pg_temp.replace_plan_current());
-- M2 (20261006100000) removed the existing_draws rejection: a plan that keeps
-- the drawn first stage unchanged succeeds and keeps its draw.
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'replace-plan-draw-locked'), 'applied', 'stage-plan replacement that keeps the drawn first stage unchanged succeeds after matches are gone');
select ok(not ((select result from pg_temp.rpc_results where case_name = 'replace-plan-draw-locked') ? 'clearedDrawStageIds') and exists (select 1 from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001' and is_current), 'the unchanged first-stage draw stays current');
select throws_ok('select pg_temp.owner_update_stage(''50000000-0000-4000-8000-00000000d001'', $c$config || ''{"groupCount":1}''::jsonb$c$)', '55000', 'stage_graph_locked', 'groupCount remains locked by the snapshot without matches');
select throws_ok('select pg_temp.owner_update_stage(''50000000-0000-4000-8000-00000000d001'', $c$config || ''{"groupMethod":"seed"}''::jsonb$c$)', '55000', 'stage_graph_locked', 'groupMethod remains locked by the snapshot without matches');
select throws_ok('select pg_temp.owner_update_stage(''50000000-0000-4000-8000-00000000d001'', $c$config || ''{"sameUnit":"allow"}''::jsonb$c$)', '55000', 'stage_graph_locked', 'sameUnit remains locked by the snapshot without matches');
reset role;

-- The sanctioned structure-change RPC clears dependent data, invalidates all
-- affected current snapshots, and records the fixed audit reason atomically.
select pg_temp.capture_state('structure-fail-audit');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'stage_draw_audits:INSERT', true);
set local role authenticated;
select throws_ok(
  'select pg_temp.change_structure_current(''{"format":"round_robin","groupCount":2,"groupMethod":"seed","sameUnit":"allow","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}''::jsonb)',
  'P0001', 'S9a injected write failure',
  'structure change audit failure aborts invalidation and revision'
);
reset role;
select ok(pg_temp.state_unchanged('structure-fail-audit'), 'failed structure audit restores the current draw, entries, and revision');

select pg_temp.capture_state('structure-fail-revision');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select pg_catalog.set_config('private.s9a_failpoint', 'tournaments:REVISION', true);
set local role authenticated;
select throws_ok(
  'select pg_temp.change_structure_current(''{"format":"round_robin","groupCount":2,"groupMethod":"seed","sameUnit":"allow","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}''::jsonb)',
  'P0001', 'S9a injected write failure',
  'structure change revision failure aborts snapshot invalidation and audit'
);
reset role;
select ok(pg_temp.state_unchanged('structure-fail-revision'), 'failed structure revision restores the current draw and audit history');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'structure-change',
  pg_temp.change_structure_current(
    '{"format":"round_robin","groupCount":2,"groupMethod":"seed","sameUnit":"allow","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'::jsonb
  )
);
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'structure-change'), 'true', 'valid structure change succeeds after match removal');
select is((select count(*)::integer from public.stage_draws where tournament_id = '10000000-0000-4000-8000-00000000d001' and is_current), 0, 'structure change invalidates affected current snapshots');
select is((select count(*)::integer from public.stage_draw_audits where tournament_id = '10000000-0000-4000-8000-00000000d001' and reason = '賽制變更'), 1, 'structure change audits the affected known-entrant snapshot');
select is((select count(*)::integer from public.stage_draw_audits where tournament_id = '10000000-0000-4000-8000-00000000d001' and reason = '賽制變更' and next_version is null), 1, 'invalidation audit has no replacement version');
select is((select count(*)::integer from public.stage_entries where tournament_id = '10000000-0000-4000-8000-00000000d001'), 0, 'structure change clears affected stage entries');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
update public.stages set config = config - 'groupCount'
where id = '50000000-0000-4000-8000-00000000d001';
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
insert into public.matches (
  tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id
) values (
  '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001',
  '50000000-0000-4000-8000-00000000d001',
  'rr:signature:r1:m1', 1, 1,
  '60000000-0000-4000-8000-00000000d001',
  '60000000-0000-4000-8000-00000000d002'
);
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select throws_ok(
  'select pg_temp.owner_update_stage(''50000000-0000-4000-8000-00000000d001'', $c$config || ''{"groupCount":2}''::jsonb$c$)',
  '55000', 'stage_graph_locked',
  'adding an explicit groupCount differs from a missing key while a match exists'
);
reset role;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
delete from public.matches where match_key = 'rr:signature:r1:m1'
  and stage_id = '50000000-0000-4000-8000-00000000d001';
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
update public.stages set config = config || '{"groupCount":2}'::jsonb
where id = '50000000-0000-4000-8000-00000000d001';

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select lives_ok('select pg_temp.owner_update_stage(''50000000-0000-4000-8000-00000000d001'', $c$pg_catalog.jsonb_set(config, ''{groupCount}'', ''1''::jsonb)$c$)', 'groupCount can change when there are no matches or active snapshots');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select lives_ok('select pg_temp.owner_update_stage(''50000000-0000-4000-8000-00000000d001'', $c$config || ''{"groupMethod":"random"}''::jsonb$c$)', 'groupMethod can change when there are no matches or active snapshots');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
select lives_ok('select pg_temp.owner_update_stage(''50000000-0000-4000-8000-00000000d001'', $c$config || ''{"sameUnit":"separate"}''::jsonb$c$)', 'sameUnit can change when there are no matches or active snapshots');
reset role;

-- The legacy path with both new keys absent remains unsnapshotted. Each
-- single-key form opts in and uses random/separate for its missing counterpart.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select lives_ok('select pg_temp.owner_update_stage(''50000000-0000-4000-8000-00000000d001'', $c$(config - ''groupMethod'' - ''sameUnit'') || ''{"groupCount":2}''::jsonb$c$)', 'legacy round-robin config can omit both new keys when unlocked');
reset role;
select ok(not private.stage_draw_stage_eligible_v1('10000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001'), 'both omitted keys keep round-robin on the legacy no-draw path');
select ok(private.stage_structure_change_config_valid_v1('round_robin', (select config from public.stages where id = '50000000-0000-4000-8000-00000000d001'), false), 'closed config validation accepts both keys omitted');
select ok(private.stage_structure_change_config_valid_v1('round_robin', (select config from public.stages where id = '50000000-0000-4000-8000-00000000d001') || '{"groupMethod":"random","sameUnit":"separate"}'::jsonb, false), 'closed config validation accepts both explicit defaults');
select ok(private.stage_structure_change_config_valid_v1('round_robin', (select config from public.stages where id = '50000000-0000-4000-8000-00000000d001') || '{"groupMethod":"seed","sameUnit":"allow"}'::jsonb, false), 'closed config validation accepts both explicit alternative values');
select ok(not private.stage_structure_change_config_valid_v1('round_robin', (select config from public.stages where id = '50000000-0000-4000-8000-00000000d001') || '{"sameUnit":null}'::jsonb, false), 'closed config validation rejects an explicit null instead of treating it as absent');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.owner_update_stage('50000000-0000-4000-8000-00000000d001', $c$config || '{"groupMethod":"random"}'::jsonb$c$);
reset role;
select ok(private.stage_draw_stage_eligible_v1('10000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001'), 'groupMethod alone opts round-robin into snapshots');
select ok(private.stage_draw_snapshot_valid_v1('10000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', pg_temp.schedule_payload(true,false) -> 'stages' -> 0 -> 'draw_snapshot', pg_temp.schedule_payload(true,false) -> 'stages' -> 0 -> 'entries'), 'missing sameUnit validates as separate');
select ok(private.stage_structure_change_config_valid_v1('round_robin', (select config from public.stages where id = '50000000-0000-4000-8000-00000000d001'), false), 'closed config validation accepts groupMethod alone');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.owner_update_stage('50000000-0000-4000-8000-00000000d001', $c$(config - 'groupMethod') || '{"sameUnit":"separate"}'::jsonb$c$);
reset role;
select ok(private.stage_draw_stage_eligible_v1('10000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001'), 'sameUnit alone opts round-robin into snapshots');
select ok(private.stage_draw_snapshot_valid_v1('10000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', pg_temp.schedule_payload(true,false) -> 'stages' -> 0 -> 'draw_snapshot', pg_temp.schedule_payload(true,false) -> 'stages' -> 0 -> 'entries'), 'missing groupMethod validates as random');
select ok(private.stage_structure_change_config_valid_v1('round_robin', (select config from public.stages where id = '50000000-0000-4000-8000-00000000d001'), false), 'closed config validation accepts sameUnit alone');
select ok(not private.stage_structure_change_config_valid_v1('round_robin', (select config from public.stages where id = '50000000-0000-4000-8000-00000000d001') || '{"groupMethod":"invalid"}'::jsonb, false), 'closed config validation rejects an unknown explicit groupMethod');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.owner_update_stage('50000000-0000-4000-8000-00000000d001', $c$config - 'sameUnit'$c$);
reset role;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'legacy-missing-draw',
  pg_temp.persist_payload(pg_catalog.jsonb_set(
    pg_temp.schedule_payload(true,false), '{stages,0}',
    (pg_temp.schedule_payload(true,false) -> 'stages' -> 0) - 'draw_snapshot'
  ))
);
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'legacy-missing-draw'), 'true', 'legacy round-robin persists without a draw snapshot');
select is((select count(*)::integer from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001' and is_current), 0, 'legacy generation leaves no active draw');
select pg_temp.capture_state('legacy-rejects-draw');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'legacy-rejects-draw',
  pg_temp.persist_current(true,false)
);
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'legacy-rejects-draw'), 'invalid_payload', 'legacy round-robin rejects an unsolicited snapshot');
select ok(pg_temp.state_unchanged('legacy-rejects-draw'), 'rejecting an unsolicited legacy snapshot changes no rows or revision');
select throws_ok('select pg_temp.owner_update_stage(''50000000-0000-4000-8000-00000000d001'', $c$config || ''{"groupMethod":"random"}''::jsonb$c$)', '55000', 'stage_graph_locked', 'an explicit groupMethod default differs from a missing legacy key in the signature');
select throws_ok('select pg_temp.owner_update_stage(''50000000-0000-4000-8000-00000000d001'', $c$config || ''{"sameUnit":"separate"}''::jsonb$c$)', '55000', 'stage_graph_locked', 'an explicit sameUnit default differs from a missing legacy key in the signature');
reset role;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
delete from public.matches where tournament_id = '10000000-0000-4000-8000-00000000d001';
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
update public.stages set config = config || '{"groupMethod":"random"}'::jsonb
where id = '50000000-0000-4000-8000-00000000d001';
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result('one-key-draw', pg_temp.persist_current(true,false));
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'one-key-draw'), 'true', 'a single new group key requires and persists a draw');
select is((select snapshot ->> 'method' from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001' and is_current), 'random', 'explicit groupMethod remains random');
select is((select snapshot ->> 'sameUnit' from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001' and is_current), 'separate', 'missing sameUnit persists its separate default');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select throws_ok('select pg_temp.owner_update_stage(''50000000-0000-4000-8000-00000000d001'', $c$config || ''{"sameUnit":"separate"}''::jsonb$c$)', '55000', 'stage_graph_locked', 'an explicit sameUnit value differs from the missing default while the snapshot exists');
reset role;

-- Once downstream entrants are real UUIDs and complete, their own draw can
-- be saved. An upstream redraw must invalidate it and keep its audit trail.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'known-downstream-persist',
  pg_temp.persist_payload(pg_catalog.jsonb_set(
    pg_temp.schedule_payload(true,false), '{stages,1}',
    pg_catalog.jsonb_build_object(
      'stage_id', '50000000-0000-4000-8000-00000000d002',
      'matches', pg_catalog.jsonb_build_array(pg_temp.match_json(
        '50000000-0000-4000-8000-00000000d002', 'se:r1:m1', null,
        '60000000-0000-4000-8000-00000000d001',
        '60000000-0000-4000-8000-00000000d002'
      )),
      'replace_entries', true,
      'entries', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000d001', 'group_no', null, 'seed_in_stage', 1),
        pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000d002', 'group_no', null, 'seed_in_stage', 2)
      ),
      'draw_snapshot', '{"version":1,"kind":"bracket","inputTeamIds":["60000000-0000-4000-8000-00000000d001","60000000-0000-4000-8000-00000000d002"],"order":["60000000-0000-4000-8000-00000000d001","60000000-0000-4000-8000-00000000d002"]}'::jsonb
    )
  ))
);
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'known-downstream-persist'), 'true', 'a complete downstream UUID roster can save its bracket draw');
select is((select count(*)::integer from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d002' and is_current), 1, 'the known downstream stage has one active snapshot');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'upstream-redraw',
  pg_temp.redraw_current(
    pg_temp.schedule_payload(true,false) -> 'stages' -> 0 -> 'draw_snapshot',
    'upstream redraw'
  )
);
reset role;
select is((select result ->> 'code' from pg_temp.rpc_results where case_name = 'upstream-redraw'), 'redrawn', 'the upstream stage can be redrawn while both stages are unstarted');
select is((select count(*)::integer from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d002' and is_current), 0, 'upstream redraw invalidates the downstream draw');
select is((select count(*)::integer from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-00000000d002' and reason = 'upstream redraw' and next_version is null), 1, 'downstream invalidation keeps the redraw reason and old result');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result('after-upstream-redraw', pg_temp.persist_current(true,false));
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'after-upstream-redraw'), 'true', 'regeneration proceeds with an unresolved downstream placeholder and no snapshot');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'downstream-known-again',
  pg_temp.persist_payload(pg_catalog.jsonb_set(
    pg_temp.schedule_payload(true,false), '{stages,1}',
    pg_catalog.jsonb_build_object(
      'stage_id', '50000000-0000-4000-8000-00000000d002',
      'matches', pg_catalog.jsonb_build_array(pg_temp.match_json(
        '50000000-0000-4000-8000-00000000d002', 'se:r1:m1', null,
        '60000000-0000-4000-8000-00000000d001',
        '60000000-0000-4000-8000-00000000d002'
      )),
      'replace_entries', true,
      'entries', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000d001', 'group_no', null, 'seed_in_stage', 1),
        pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000d002', 'group_no', null, 'seed_in_stage', 2)
      ),
      'draw_snapshot', '{"version":1,"kind":"bracket","inputTeamIds":["60000000-0000-4000-8000-00000000d001","60000000-0000-4000-8000-00000000d002"],"order":["60000000-0000-4000-8000-00000000d001","60000000-0000-4000-8000-00000000d002"]}'::jsonb
    )
  ))
);
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'downstream-known-again'), 'true', 'known downstream entrants create the next draw version');
select is((select version from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d002' and is_current), 2, 'the downstream draw version increases after prior invalidation');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result('downstream-placeholder-again', pg_temp.persist_current(true,false));
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'downstream-placeholder-again'), 'true', 'generation may return the downstream stage to unresolved entrants');
select is((select count(*)::integer from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d002' and is_current), 0, 'an unresolved downstream roster invalidates its prior current draw');
select is((select count(*)::integer from public.stage_entries where stage_id = '50000000-0000-4000-8000-00000000d002'), 0, 'automatic draw invalidation clears now-stale downstream entries');
select is((select count(*)::integer from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-00000000d002' and reason = '名單或分組設定變更' and prev_version = 2 and next_version is null), 1, 'automatic downstream invalidation keeps its audit and former result');

select pg_temp.capture_state('delete-stage-with-match');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
-- #269 (M29): authenticated can no longer DELETE stages directly and
-- delete_stage_v1 refuses earlier (existing_matches/draw_clear_required), so
-- the trigger guard is exercised as the table owner.
select throws_ok('delete from public.stages where id = ''50000000-0000-4000-8000-00000000d001''', '55000', 'stage_schedule_exists', 'the no-schedule deletion guard blocks a stage with matches');
select ok(pg_temp.state_unchanged('delete-stage-with-match'), 'rejected stage deletion does not cascade matches, entries, snapshots, or revision');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
delete from public.matches where tournament_id = '10000000-0000-4000-8000-00000000d001';
select pg_temp.capture_state('delete-stage-with-active-draw');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
-- #269 (M29): authenticated can no longer DELETE stages directly and
-- delete_stage_v1 refuses earlier (existing_matches/draw_clear_required), so
-- the trigger guard is exercised as the table owner.
select throws_ok('delete from public.stages where id = ''50000000-0000-4000-8000-00000000d001''', '55000', 'stage_schedule_exists', 'an active draw snapshot is treated as schedule state for stage deletion');
select ok(pg_temp.state_unchanged('delete-stage-with-active-draw'), 'rejected active-snapshot deletion preserves snapshots, audits, and revision');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.record_result(
  'invalidate-before-delete',
  pg_temp.change_structure_current(
    '{"format":"round_robin","groupCount":2,"groupMethod":"seed","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'::jsonb
  )
);
reset role;
select is((select result ->> 'ok' from pg_temp.rpc_results where case_name = 'invalidate-before-delete'), 'true', 'a structure change explicitly invalidates the draw before stage deletion');
select is((select count(*)::integer from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001' and is_current), 0, 'structure change leaves no current snapshot to protect');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
select pg_temp.owner_delete_stage('50000000-0000-4000-8000-00000000d001');
reset role;
select is((select count(*)::integer from public.stage_draws where stage_id = '50000000-0000-4000-8000-00000000d001'), 0, 'deleting a stage cascades its snapshots');
select ok(
  (select count(*) > 0 from public.stage_draw_audits
   where tournament_id = '10000000-0000-4000-8000-00000000d001'
     and stage_id is null and stage_name = 'Group'),
  'deleting a stage retains its audit rows with a null stage id and saved name'
);
select pg_temp.begin_request('00000000-0000-4000-8000-00000000d001');
set local role authenticated;
delete from public.tournaments where id = '10000000-0000-4000-8000-00000000d001';
reset role;
select is((select count(*)::integer from public.stage_draw_audits where tournament_id = '10000000-0000-4000-8000-00000000d001'), 0, 'deleting the tournament cascades its retained stage audit history');

select * from finish();
rollback;
