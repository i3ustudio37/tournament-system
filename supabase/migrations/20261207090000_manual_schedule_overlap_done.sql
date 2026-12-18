set lock_timeout = '5s';

-- Check the final projected placement under the caller's tournament advisory lock.
-- Replacement stages omit rows absent from the payload; state always comes from
-- the pre-write row, including a draw row that will be recreated with a new ID.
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
        and (stored.status <> 'pending'::public.match_status or stored.actual_started_at is not null), false) as started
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
