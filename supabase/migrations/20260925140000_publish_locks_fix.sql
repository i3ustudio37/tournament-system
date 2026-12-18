-- S11a-2 correction: bind a placement write to the division whose match was
-- selected by the caller. The original RPC accepted only tournament and match
-- IDs, so an owner could address a sibling-division match by ID.
revoke all on function public.adjust_match_v1(
  uuid, uuid, bigint, integer, timestamptz, boolean
) from public, anon, authenticated, service_role;

create or replace function public.adjust_match_v1(
  p_tournament_id uuid,
  p_division_id uuid,
  p_match_id uuid,
  p_expected_revision bigint,
  p_court_no integer,
  p_scheduled_at timestamptz,
  p_exact_time boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  current_revision bigint;
  next_revision bigint;
  marker text;
  match_row public.matches%rowtype;
  stage_division_id uuid;
  local_date date;
  local_minute integer;
  affected integer;
begin
  -- Do not let an unauthorised caller queue behind another tournament's lock.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(
    ',' || coalesce(marker, '') || ',',
    ',' || p_tournament_id::text || ','
  ) <> 0 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_transaction_state'
    );
  end if;

  select tournament.schedule_revision
  into current_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id
    and tournament.owner_id = (select auth.uid());

  if current_revision is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;
  if p_expected_revision is null or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stale_revision'
    );
  end if;

  if p_expected_revision >= 9223372036854775807
     or p_division_id is null
     or p_match_id is null
     or p_court_no is null or p_court_no < 1
     or p_scheduled_at is null
     or not pg_catalog.isfinite(p_scheduled_at)
     or pg_catalog.date_trunc('minute', p_scheduled_at) <> p_scheduled_at
     or p_exact_time is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  select match.*
  into match_row
  from public.matches as match
  where match.id = p_match_id
    and match.tournament_id = p_tournament_id
    and match.division_id = p_division_id;

  if not found then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  select stage.division_id
  into stage_division_id
  from public.stages as stage
  where stage.id = match_row.stage_id
    and stage.tournament_id = p_tournament_id
    and stage.division_id = p_division_id
    and stage.division_id = match_row.division_id;

  if stage_division_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  -- This action only moves an already placed match and retains its trusted
  -- exact/estimated-time flag. Bye and placeholder rows have no placement.
  if match_row.court_no is null or match_row.scheduled_at is null
     or p_exact_time is distinct from match_row.exact_time then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  if not exists (
    select 1
    from public.division_courts as allocation
    where allocation.tournament_id = p_tournament_id
      and allocation.division_id = stage_division_id
      and allocation.court_no = p_court_no
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  local_date := (p_scheduled_at at time zone 'Asia/Taipei')::date;
  local_minute :=
    extract(hour from (p_scheduled_at at time zone 'Asia/Taipei'))::integer * 60
    + extract(minute from (p_scheduled_at at time zone 'Asia/Taipei'))::integer;

  if not exists (
    select 1
    from public.division_days as allocation
    join public.event_days as event_day
      on event_day.id = allocation.event_day_id
     and event_day.tournament_id = allocation.tournament_id
    where allocation.tournament_id = p_tournament_id
      and allocation.division_id = stage_division_id
      and event_day.day_date = local_date
      and local_minute >= coalesce(allocation.start_minute, event_day.start_minute)
      and local_minute < coalesce(allocation.end_minute, event_day.end_minute)
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  update public.matches as match
  set court_no = p_court_no,
      scheduled_at = p_scheduled_at,
      exact_time = p_exact_time
  where match.id = p_match_id
    and match.tournament_id = p_tournament_id
    and match.division_id = p_division_id;
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception using errcode = '40001', message = 'adjust_match_v1 target CAS failed';
  end if;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001', message = 'adjust_match_v1 revision invariant failed';
  end if;

  return pg_catalog.jsonb_build_object(
    'version', 1, 'ok', true, 'revision', next_revision
  );
end;
$$;

revoke all on function public.adjust_match_v1(
  uuid, uuid, uuid, bigint, integer, timestamptz, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.adjust_match_v1(
  uuid, uuid, uuid, bigint, integer, timestamptz, boolean
) to authenticated;
