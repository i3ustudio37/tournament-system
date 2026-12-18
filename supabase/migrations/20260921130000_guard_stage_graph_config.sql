-- Keep a stage's stored match graph and its graph-affecting configuration in
-- one atomic state.  The application still performs an early, friendly check,
-- but only a database trigger can close the race with schedule persistence.

create function private.guard_stage_graph_config_v1()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  old_signature jsonb;
  new_signature jsonb;
  successor_id uuid;
begin
  old_signature := pg_catalog.jsonb_build_array(
    old.format::text,
    case when old.format = 'round_robin'
      then coalesce(old.config -> 'groupCount', '1'::jsonb) else 'null'::jsonb end,
    case when old.format = 'swiss'
      then coalesce(old.config -> 'roundCount', '3'::jsonb) else 'null'::jsonb end,
    case when old.format = 'double_elim'
      then coalesce(old.config -> 'grandFinal', '"none"'::jsonb) else 'null'::jsonb end,
    case when old.format in ('single_elim', 'double_elim')
      then coalesce(old.config -> 'placementScope', '2'::jsonb) else 'null'::jsonb end,
    coalesce(old.config -> 'advanceCount', 'null'::jsonb)
  );

  new_signature := pg_catalog.jsonb_build_array(
    new.format::text,
    case when new.format = 'round_robin'
      then coalesce(new.config -> 'groupCount', '1'::jsonb) else 'null'::jsonb end,
    case when new.format = 'swiss'
      then coalesce(new.config -> 'roundCount', '3'::jsonb) else 'null'::jsonb end,
    case when new.format = 'double_elim'
      then coalesce(new.config -> 'grandFinal', '"none"'::jsonb) else 'null'::jsonb end,
    case when new.format in ('single_elim', 'double_elim')
      then coalesce(new.config -> 'placementScope', '2'::jsonb) else 'null'::jsonb end,
    coalesce(new.config -> 'advanceCount', 'null'::jsonb)
  );

  if old_signature = new_signature then
    return new;
  end if;

  -- This is the same tournament-scoped lock used by schedule persistence and
  -- the schedule-revision triggers.  It makes the subsequent existence check
  -- and this UPDATE indivisible from a concurrent match insert/replacement.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      old.tournament_id::text,
      684033561924879125::bigint
    )
  );

  select stage.id
  into successor_id
  from public.stages as stage
  where stage.division_id = old.division_id
    and stage.stage_order > old.stage_order
  order by stage.stage_order
  limit 1;

  if exists (
    select 1
    from public.matches as match
    where match.stage_id = old.id
       or match.stage_id = successor_id
  ) then
    raise exception using
      errcode = '55000',
      message = 'stage_graph_locked';
  end if;

  return new;
end;
$$;

revoke execute on function private.guard_stage_graph_config_v1()
  from public, anon, authenticated, service_role;

create trigger stages_graph_config_guard
before update of format, config on public.stages
for each row execute function private.guard_stage_graph_config_v1();
