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


select ok(
  procedure.provolatile = 'v'
  and procedure.prosecdef
  and (
    select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(
      coalesce(procedure.proconfig, array[]::text[])
    )
    where option_name = 'search_path'
  ),
  'stage graph guard is VOLATILE SECURITY DEFINER with an empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid =
  'private.guard_stage_graph_config_v1()'::pg_catalog.regprocedure;

select ok(
  not pg_catalog.has_function_privilege(
    'authenticated', 'private.guard_stage_graph_config_v1()', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon', 'private.guard_stage_graph_config_v1()', 'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'service_role', 'private.guard_stage_graph_config_v1()', 'EXECUTE'
  ),
  'stage graph guard has no external EXECUTE privilege'
);

select ok(
  exists (
    select 1
    from pg_catalog.pg_trigger as trigger
    where trigger.tgrelid = 'public.stages'::pg_catalog.regclass
      and trigger.tgname = 'stages_graph_config_guard'
      and not trigger.tgisinternal
  ),
  'stage graph guard is installed on stages'
);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000c300', 'stage-graph-owner@example.test');

insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000c300',
    '00000000-0000-4000-8000-00000000c300',
    'Stage graph guard',
    'stage-graph-guard'
  );

insert into public.divisions (id, tournament_id, name, division_order) values
  (
    '20000000-0000-4000-8000-00000000c300',
    '10000000-0000-4000-8000-00000000c300',
    'Open',
    1
  );

insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
) values
  (
    '50000000-0000-4000-8000-00000000c301',
    '10000000-0000-4000-8000-00000000c300',
    '20000000-0000-4000-8000-00000000c300',
    1,
    'Qualifying',
    'round_robin',
    '{"format":"round_robin","groupCount":1,"advanceCount":2,"pointsToWin":13}'
  ),
  (
    '50000000-0000-4000-8000-00000000c302',
    '10000000-0000-4000-8000-00000000c300',
    '20000000-0000-4000-8000-00000000c300',
    2,
    'Final',
    'single_elim',
    '{"format":"single_elim","pointsToWin":13}'
  ),
  (
    '50000000-0000-4000-8000-00000000c303',
    '10000000-0000-4000-8000-00000000c300',
    '20000000-0000-4000-8000-00000000c300',
    3,
    'Spare',
    'single_elim',
    '{"format":"single_elim","pointsToWin":13}'
  );

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, status
) values (
  '70000000-0000-4000-8000-00000000c300',
  '10000000-0000-4000-8000-00000000c300',
  '20000000-0000-4000-8000-00000000c300',
  '50000000-0000-4000-8000-00000000c302',
  'se:r1:m1',
  1,
  'pending'
);

select pg_catalog.set_config(
  'request.jwt.claim.sub',
  '00000000-0000-4000-8000-00000000c300',
  true
);
select pg_catalog.set_config(
  'request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000c300","role":"authenticated"}',
  true
);
select pg_catalog.set_config('private.schedule_revision_markers', '', true);
set local role authenticated;

select throws_ok(
  $query$
    select pg_temp.owner_update_stage('50000000-0000-4000-8000-00000000c302',
      $c$pg_catalog.jsonb_set(config, '{placementScope}', '4'::jsonb)$c$)
  $query$,
  '55000',
  'stage_graph_locked',
  'a graph change is rejected when the current stage has matches'
);

select throws_ok(
  $query$
    select pg_temp.owner_update_stage('50000000-0000-4000-8000-00000000c301',
      $c$pg_catalog.jsonb_set(config, '{advanceCount}', '4'::jsonb)$c$)
  $query$,
  '55000',
  'stage_graph_locked',
  'a graph change is rejected when the direct successor has matches'
);

select lives_ok(
  $query$
    select pg_temp.owner_update_stage('50000000-0000-4000-8000-00000000c302',
      $c$config || '{"placementScope":2,"pointsToWin":11}'::jsonb$c$, 'Final renamed')
  $query$,
  'non-graph changes and an explicit default remain editable after scheduling'
);

select lives_ok(
  $query$
    select pg_temp.owner_update_stage('50000000-0000-4000-8000-00000000c303',
      $c$pg_catalog.jsonb_set(config, '{placementScope}', '4'::jsonb)$c$)
  $query$,
  'a graph change remains editable when neither stage nor successor has matches'
);

reset role;

select is(
  (select name from public.stages
   where id = '50000000-0000-4000-8000-00000000c302'),
  'Final renamed',
  'the allowed non-graph update persisted'
);

select is(
  (select config ->> 'placementScope' from public.stages
   where id = '50000000-0000-4000-8000-00000000c302'),
  '2',
  'the locked stage kept its graph-equivalent default'
);

select is(
  (select config ->> 'placementScope' from public.stages
   where id = '50000000-0000-4000-8000-00000000c303'),
  '4',
  'the unlocked graph change persisted'
);

select * from finish();
rollback;
