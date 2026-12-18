-- #615: release finished courts and protect live occupancy on match moves.
create or replace function private.manual_schedule_overlap_v1(
  p_tournament_id uuid, p_placements jsonb, p_replaced_stage_ids uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  rejection jsonb;
begin
  if not exists (
    select 1 from public.match_calls where tournament_id = p_tournament_id
  ) and not exists (
    select 1 from public.matches
    where tournament_id = p_tournament_id
      and (status <> 'done'::public.match_status and (status <> 'pending'::public.match_status or actual_started_at is not null))
  ) then
    return null;
  end if;

  with submitted as materialized (
    select placement.*, stored.id as match_id,
      length.play_minutes,
      stored.id is null or (stored.court_no, stored.scheduled_at)
        is distinct from (placement.court_no, placement.scheduled_at) as changed,
      call.match_id is not null as called,
      coalesce(stored.status <> 'done'::public.match_status
        and (stored.status <> 'pending'::public.match_status or stored.actual_started_at is not null), false) as started,
      coalesce(stored.status = 'done'::public.match_status, false) and call.match_id is null as releasable
    from pg_catalog.jsonb_to_recordset(coalesce(p_placements, '[]'::jsonb))
      as placement(stage_id uuid, match_key text, court_no integer, scheduled_at timestamptz)
    join public.stages as stage on stage.id = placement.stage_id and stage.tournament_id = p_tournament_id
    cross join lateral private.stage_match_minutes_v1(stage.config) as length
    left join public.matches as stored on stored.tournament_id = p_tournament_id
      and stored.stage_id = placement.stage_id and stored.match_key = placement.match_key
    left join public.match_calls as call on call.match_id = stored.id and call.tournament_id = p_tournament_id
  ), placed as materialized (
    select * from submitted where court_no is not null and scheduled_at is not null
  ), pairs as (
    select candidate.stage_id, candidate.match_key, candidate.match_id, candidate.called, candidate.started,
      neighbor.stage_id as other_stage_id, neighbor.match_key as other_match_key, neighbor.id as other_match_id,
      call.match_id is not null as other_called,
      (neighbor.status <> 'done'::public.match_status
        and (neighbor.status <> 'pending'::public.match_status or neighbor.actual_started_at is not null)) as other_started
    from placed as candidate
    join public.matches as neighbor on neighbor.tournament_id = p_tournament_id and neighbor.court_no = candidate.court_no
      and neighbor.scheduled_at > candidate.scheduled_at - interval '10080 minutes'
      and neighbor.scheduled_at < candidate.scheduled_at + pg_catalog.make_interval(mins => candidate.play_minutes)
    join public.stages as stage on stage.id = neighbor.stage_id and stage.tournament_id = p_tournament_id
    cross join lateral private.stage_match_minutes_v1(stage.config) as length
    left join public.match_calls as call on call.match_id = neighbor.id and call.tournament_id = p_tournament_id
    where candidate.changed
      and not ((candidate.called or candidate.started) and neighbor.status = 'done'::public.match_status and call.match_id is null)
      and (candidate.called or candidate.started or call.match_id is not null
        or (neighbor.status <> 'done'::public.match_status
          and (neighbor.status <> 'pending'::public.match_status or neighbor.actual_started_at is not null)))
      and not (neighbor.stage_id = any(p_replaced_stage_ids))
      and not exists (
        select 1 from submitted where (submitted.stage_id, submitted.match_key) = (neighbor.stage_id, neighbor.match_key)
      )
      and private.schedule_ranges_overlap_v1(candidate.scheduled_at, candidate.play_minutes,
        neighbor.scheduled_at, length.play_minutes)
    union all
    select candidate.stage_id, candidate.match_key, candidate.match_id, candidate.called, candidate.started,
      neighbor.stage_id, neighbor.match_key, neighbor.match_id, neighbor.called, neighbor.started
    from placed as candidate
    join placed as neighbor on neighbor.court_no = candidate.court_no
      and neighbor.scheduled_at > candidate.scheduled_at - interval '10080 minutes'
      and neighbor.scheduled_at < candidate.scheduled_at + pg_catalog.make_interval(mins => candidate.play_minutes)
      and (neighbor.stage_id, neighbor.match_key) <> (candidate.stage_id, candidate.match_key)
    where candidate.changed
      and not ((candidate.called or candidate.started) and neighbor.releasable)
      and (candidate.called or candidate.started or neighbor.called or neighbor.started)
      and private.schedule_ranges_overlap_v1(candidate.scheduled_at, candidate.play_minutes,
        neighbor.scheduled_at, neighbor.play_minutes)
  )
  select pg_catalog.jsonb_build_object(
    'ok', false, 'code', 'court_overlap_active',
    'match', pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'stage_id', pair.stage_id, 'match_key', pair.match_key, 'match_id', pair.match_id)),
    'other_match', pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'stage_id', pair.other_stage_id, 'match_key', pair.other_match_key, 'match_id', pair.other_match_id)),
    'blocked_matches', (
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'match_id', blocked.id, 'called', blocked.called, 'started', blocked.started) order by blocked.id)
      from (values (pair.match_id, pair.called, pair.started),
                   (pair.other_match_id, pair.other_called, pair.other_started)) blocked(id, called, started)
      where blocked.called or blocked.started
    )
  ) into rejection
  from pairs as pair
  order by pair.stage_id, pair.match_key collate "C", pair.other_stage_id, pair.other_match_key collate "C"
  limit 1;

  return rejection;
end;
$$;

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
  active_overlap jsonb;
  stage_division_id uuid;
  local_date date;
  local_minute integer;
  affected integer;
  change_day_start timestamptz;
  change_day_end timestamptz;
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

  -- Physical occupancy is independent of planned play time and schedule locks.
  if p_court_no is distinct from match_row.court_no
    and ((match_row.status <> 'done'::public.match_status
        and (match_row.status <> 'pending'::public.match_status or match_row.actual_started_at is not null))
      or exists (
        select 1 from public.match_calls as call
        where call.tournament_id = p_tournament_id and call.match_id = p_match_id
      ))
    and (exists (
      select 1 from public.matches as other
      where other.tournament_id = p_tournament_id and other.id <> p_match_id and other.court_no = p_court_no
        and other.status <> 'done'::public.match_status
        and (other.status <> 'pending'::public.match_status or other.actual_started_at is not null)
    ) or exists (
      select 1 from public.match_calls as call
      where call.tournament_id = p_tournament_id and call.match_id <> p_match_id and call.court_no = p_court_no
    )) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'court_busy');
  end if;

  if not match_row.schedule_locked then
    -- Preserve the disabled-court trigger's error before classifying a clash.
    -- Pending uncalled matches may still be scheduled on a disabled court.
    if p_court_no is distinct from match_row.court_no
      and (match_row.status = 'playing'::public.match_status or exists (
        select 1 from public.match_calls as call
        where call.tournament_id = p_tournament_id and call.match_id = p_match_id
      )) and private.court_is_callable_v1(p_tournament_id, p_court_no) is distinct from true then
      raise exception using errcode = 'ZC001', message = 'court_disabled';
    end if;
    active_overlap := private.manual_schedule_overlap_v1(p_tournament_id, pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('stage_id', match_row.stage_id, 'match_key', match_row.match_key,
        'court_no', p_court_no, 'scheduled_at', p_scheduled_at)));
    if active_overlap is not null then
      return pg_catalog.jsonb_build_object('version', 1) || active_overlap;
    end if;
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

  -- M22 (push B P5a): court/time change notification. match_row holds the
  -- values before the update above. Only a real court or time change of a
  -- pending, two-team match in a published tournament counts; exact_time
  -- alone never does. The tournament lock taken above serialises the limit
  -- counts. Any failure here is swallowed: the adjustment itself stands.
  begin
    if match_row.status = 'pending'
       and match_row.team_a_id is not null and match_row.team_b_id is not null
       and match_row.team_a_id <> match_row.team_b_id
       and match_row.court_no is not null and match_row.scheduled_at is not null
       and (match_row.court_no is distinct from p_court_no
         or match_row.scheduled_at is distinct from p_scheduled_at)
       and exists (
         select 1 from public.tournaments as t
         where t.id = p_tournament_id and t.is_public and t.published_at is not null
       )
    then
      change_day_start := ((pg_catalog.now() at time zone 'Asia/Taipei')::date)::timestamp at time zone 'Asia/Taipei';
      change_day_end := (((pg_catalog.now() at time zone 'Asia/Taipei')::date) + 1)::timestamp at time zone 'Asia/Taipei';
      if exists (
           select 1 from public.push_outbox as o
           where o.match_id = p_match_id and o.kind = 'match_changed'
             and o.claimed_at is null and o.sent_at is null
         )
         or ((select pg_catalog.count(*) from public.push_outbox as o
              where o.match_id = p_match_id and o.kind = 'match_changed'
                and o.created_at >= change_day_start and o.created_at < change_day_end) < 3
           and (select pg_catalog.count(*) from public.push_outbox as o
              where o.tournament_id = p_tournament_id and o.kind = 'match_changed'
                and o.created_at >= change_day_start and o.created_at < change_day_end) < 60)
      then
        insert into public.push_outbox (kind, tournament_id, match_id, not_before, prev_court_no, prev_scheduled_at)
        values ('match_changed', p_tournament_id, p_match_id, pg_catalog.now() + interval '2 minutes',
          match_row.court_no, match_row.scheduled_at)
        on conflict (match_id) where kind = 'match_changed' and claimed_at is null and sent_at is null
        do update set not_before = case when push_outbox.dispatch_posts > 0 then push_outbox.not_before
          else least(excluded.not_before, push_outbox.created_at + interval '10 minutes') end;
      end if;
    end if;
  exception when others then
    null;
  end;

  return pg_catalog.jsonb_build_object(
    'version', 1, 'ok', true, 'revision', next_revision
  );
end;
$$;

notify pgrst, 'reload schema';
