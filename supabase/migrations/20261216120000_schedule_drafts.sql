-- #185 S1a: published schedule drafts and atomic application.
set lock_timeout = '5s';

create table public.schedule_drafts (
  tournament_id uuid primary key references public.tournaments(id) on delete cascade,
  version bigint not null,
  updated_at timestamptz not null,
  updated_by uuid not null
);
alter table public.schedule_drafts owner to postgres;
alter table public.schedule_drafts enable row level security;
create policy schedule_drafts_owner_select on public.schedule_drafts for select to authenticated
  using (private.owns_tournament(tournament_id));
revoke all on table public.schedule_drafts from public, anon, authenticated, service_role;
grant select on table public.schedule_drafts to authenticated;

create table public.schedule_draft_matches (
  match_id uuid primary key references public.matches(id) on delete cascade,
  tournament_id uuid not null references public.schedule_drafts(tournament_id) on delete cascade,
  court_no integer not null check (court_no > 0),
  scheduled_at timestamptz not null,
  schedule_locked boolean not null,
  source_court_no integer not null check (source_court_no > 0),
  source_scheduled_at timestamptz not null,
  source_schedule_locked boolean not null
);
alter table public.schedule_draft_matches owner to postgres;
create index schedule_draft_matches_tournament_id_idx on public.schedule_draft_matches(tournament_id);
alter table public.schedule_draft_matches enable row level security;
create policy schedule_draft_matches_owner_select on public.schedule_draft_matches for select to authenticated
  using (private.owns_tournament(tournament_id));
revoke all on table public.schedule_draft_matches from public, anon, authenticated, service_role;
grant select on table public.schedule_draft_matches to authenticated;

create function public.save_schedule_draft_v1(
  p_tournament_id uuid, p_expected_version bigint, p_changes jsonb
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid;
  marker text;
  published boolean;
  current_version bigint;
  next_version bigint;
  change jsonb;
  match_id_value uuid;
  court_value integer;
  expected_court_value integer;
  time_text text;
  expected_time_text text;
  time_value timestamptz;
  expected_time_value timestamptz;
  iso_timestamp constant text :=
    '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$';
  ids uuid[] := '{}';
  courts integer[] := '{}';
  times timestamptz[] := '{}';
  locks boolean[] := '{}';
  expected_courts integer[] := '{}';
  expected_times timestamptz[] := '{}';
  expected_locks boolean[] := '{}';
  stale_ids uuid[];
  locked_ids uuid[];
begin
  if p_tournament_id is null or p_expected_version is null
    or p_expected_version >= 9223372036854775807
    or pg_catalog.jsonb_typeof(p_changes) is distinct from 'array' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;
  if pg_catalog.octet_length(p_changes::text) > 8388608
    or pg_catalog.jsonb_array_length(p_changes) not between 1 and private.schedule_match_limit_v1() then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  begin
    for change in select value from pg_catalog.jsonb_array_elements(p_changes)
    loop
      if pg_catalog.jsonb_typeof(change) <> 'object' then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
      if not private.atomic_score_closed_keys_v1(change, array[
        'match_id', 'court_no', 'scheduled_at', 'schedule_locked',
        'expected_court_no', 'expected_scheduled_at', 'expected_schedule_locked'
      ]) then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      match_id_value := private.atomic_score_uuid_v1(change -> 'match_id');
      court_value := private.atomic_score_int_v1(change -> 'court_no');
      expected_court_value := private.atomic_score_int_v1(change -> 'expected_court_no');
      if match_id_value is null or court_value is null or court_value < 1
        or expected_court_value is null or expected_court_value < 1
        or pg_catalog.jsonb_typeof(change -> 'schedule_locked') <> 'boolean'
        or pg_catalog.jsonb_typeof(change -> 'expected_schedule_locked') <> 'boolean'
        or pg_catalog.jsonb_typeof(change -> 'scheduled_at') <> 'string'
        or pg_catalog.jsonb_typeof(change -> 'expected_scheduled_at') <> 'string' then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      time_text := change ->> 'scheduled_at';
      expected_time_text := change ->> 'expected_scheduled_at';
      -- Reject nonzero seconds explicitly, including leap seconds normalized by the cast.
      if time_text !~ iso_timestamp or expected_time_text !~ iso_timestamp
        or time_text ~ 'T[0-9]{2}:[0-9]{2}:(0[1-9]|[1-9][0-9])'
        or expected_time_text ~ 'T[0-9]{2}:[0-9]{2}:(0[1-9]|[1-9][0-9])' then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
      time_value := time_text::timestamptz;
      expected_time_value := expected_time_text::timestamptz;
      if not pg_catalog.isfinite(time_value) or not pg_catalog.isfinite(expected_time_value)
        or pg_catalog.date_trunc('minute', time_value, 'UTC') <> time_value
        or pg_catalog.date_trunc('minute', expected_time_value, 'UTC') <> expected_time_value then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      ids := pg_catalog.array_append(ids, match_id_value);
      courts := pg_catalog.array_append(courts, court_value);
      times := pg_catalog.array_append(times, time_value);
      locks := pg_catalog.array_append(locks, (change ->> 'schedule_locked')::boolean);
      expected_courts := pg_catalog.array_append(expected_courts, expected_court_value);
      expected_times := pg_catalog.array_append(expected_times, expected_time_value);
      expected_locks := pg_catalog.array_append(expected_locks, (change ->> 'expected_schedule_locked')::boolean);
    end loop;
  exception when data_exception then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end;
  if (select pg_catalog.count(distinct id) from pg_catalog.unnest(ids) as input(id))
    <> pg_catalog.cardinality(ids) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  -- Resolve ownership before waiting on the tournament lock.
  actor := auth.uid();
  if actor is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = actor
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(',' || coalesce(marker, '') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_transaction_state');
  end if;

  if (select pg_catalog.count(*) from public.matches as match
      where match.id = any(ids) and match.tournament_id = p_tournament_id) <> pg_catalog.cardinality(ids) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  select tournament.published_at is not null or tournament.is_public into published
  from public.tournaments as tournament
  where tournament.id = p_tournament_id and tournament.owner_id = actor;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if not published then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'tournament_not_published');
  end if;

  select draft.version into current_version
  from public.schedule_drafts as draft where draft.tournament_id = p_tournament_id;
  current_version := coalesce(current_version, 0);
  if current_version <> p_expected_version then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_draft');
  end if;

  with effective as (
    select input.*,
      coalesce(draft.court_no, match.court_no) as effective_court,
      coalesce(draft.scheduled_at, match.scheduled_at) as effective_time,
      coalesce(draft.schedule_locked, match.schedule_locked) as effective_lock
    from rows from (
      pg_catalog.unnest(ids), pg_catalog.unnest(courts), pg_catalog.unnest(times),
      pg_catalog.unnest(expected_courts), pg_catalog.unnest(expected_times), pg_catalog.unnest(expected_locks)
    ) as input(id, court_no, scheduled_at, expected_court, expected_time, expected_lock)
    join public.matches as match on match.id = input.id and match.tournament_id = p_tournament_id
    left join public.schedule_draft_matches as draft on draft.match_id = match.id
      and draft.tournament_id = match.tournament_id
  )
  select
    pg_catalog.array_agg(id order by id) filter (where
      (effective_court, effective_time, effective_lock) is distinct from (expected_court, expected_time, expected_lock)),
    pg_catalog.array_agg(id order by id) filter (where
      effective_lock and (effective_court, effective_time) is distinct from (court_no, scheduled_at))
  into stale_ids, locked_ids
  from effective;

  if stale_ids is not null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_match', 'match_ids', stale_ids);
  end if;
  if locked_ids is not null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'schedule_locked', 'match_ids', locked_ids);
  end if;

  next_version := current_version + 1;
  insert into public.schedule_drafts (tournament_id, version, updated_at, updated_by)
  values (p_tournament_id, next_version, pg_catalog.statement_timestamp(), actor)
  on conflict (tournament_id) do update
  set version = excluded.version, updated_at = excluded.updated_at, updated_by = excluded.updated_by;

  delete from public.schedule_draft_matches as draft
  using rows from (
    pg_catalog.unnest(ids), pg_catalog.unnest(courts), pg_catalog.unnest(times), pg_catalog.unnest(locks)
  ) as input(id, court_no, scheduled_at, schedule_locked),
    public.matches as match
  where match.id = input.id and match.tournament_id = p_tournament_id
    and draft.match_id = match.id and draft.tournament_id = match.tournament_id
    and (input.court_no, input.scheduled_at, input.schedule_locked)
      is not distinct from (match.court_no, match.scheduled_at, match.schedule_locked);

  insert into public.schedule_draft_matches as draft
    (match_id, tournament_id, court_no, scheduled_at, schedule_locked,
     source_court_no, source_scheduled_at, source_schedule_locked)
  select match.id, match.tournament_id, input.court_no, input.scheduled_at, input.schedule_locked,
    coalesce(prior.source_court_no, match.court_no),
    coalesce(prior.source_scheduled_at, match.scheduled_at),
    coalesce(prior.source_schedule_locked, match.schedule_locked)
  from rows from (
    pg_catalog.unnest(ids), pg_catalog.unnest(courts), pg_catalog.unnest(times), pg_catalog.unnest(locks)
  ) as input(id, court_no, scheduled_at, schedule_locked)
  join public.matches as match on match.id = input.id and match.tournament_id = p_tournament_id
  left join public.schedule_draft_matches as prior on prior.match_id = match.id and prior.tournament_id = match.tournament_id
  where (input.court_no, input.scheduled_at, input.schedule_locked)
    is distinct from (match.court_no, match.scheduled_at, match.schedule_locked)
  on conflict (match_id) do update set
    court_no = excluded.court_no,
    scheduled_at = excluded.scheduled_at,
    schedule_locked = excluded.schedule_locked
  where draft.tournament_id = excluded.tournament_id;

  return pg_catalog.jsonb_build_object('ok', true, 'version', next_version, 'count', (
    select pg_catalog.count(*) from public.schedule_draft_matches as draft where draft.tournament_id = p_tournament_id
  ));
end;
$$;

alter function public.save_schedule_draft_v1(uuid, bigint, jsonb) owner to postgres;
revoke execute on function public.save_schedule_draft_v1(uuid, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.save_schedule_draft_v1(uuid, bigint, jsonb) to authenticated;

create function public.remove_schedule_draft_matches_v1(
  p_tournament_id uuid, p_expected_version bigint, p_match_ids uuid[]
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid;
  marker text;
  current_version bigint;
  next_version bigint;
begin
  if p_tournament_id is null or p_expected_version is null
    or p_expected_version >= 9223372036854775807 or p_match_ids is null
    or pg_catalog.cardinality(p_match_ids) not between 1 and private.schedule_match_limit_v1() then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;
  if (select pg_catalog.count(distinct id) from pg_catalog.unnest(p_match_ids) as input(id))
    <> pg_catalog.cardinality(p_match_ids) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  actor := auth.uid();
  if actor is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = actor
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(',' || coalesce(marker, '') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_transaction_state');
  end if;

  select draft.version into current_version
  from public.schedule_drafts as draft where draft.tournament_id = p_tournament_id;
  current_version := coalesce(current_version, 0);
  if current_version <> p_expected_version then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_draft');
  end if;

  delete from public.schedule_draft_matches as draft
  where draft.tournament_id = p_tournament_id and draft.match_id = any(p_match_ids);

  next_version := current_version + 1;
  insert into public.schedule_drafts (tournament_id, version, updated_at, updated_by)
  values (p_tournament_id, next_version, pg_catalog.statement_timestamp(), actor)
  on conflict (tournament_id) do update
  set version = excluded.version, updated_at = excluded.updated_at, updated_by = excluded.updated_by;

  return pg_catalog.jsonb_build_object('ok', true, 'version', next_version, 'count', (
    select pg_catalog.count(*) from public.schedule_draft_matches as draft where draft.tournament_id = p_tournament_id
  ));
end;
$$;

alter function public.remove_schedule_draft_matches_v1(uuid, bigint, uuid[]) owner to postgres;
revoke execute on function public.remove_schedule_draft_matches_v1(uuid, bigint, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.remove_schedule_draft_matches_v1(uuid, bigint, uuid[]) to authenticated;

create function public.discard_schedule_draft_v1(p_tournament_id uuid, p_expected_version bigint)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid;
  marker text;
  current_version bigint;
  next_version bigint;
begin
  if p_tournament_id is null or p_expected_version is null or p_expected_version >= 9223372036854775807 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  actor := auth.uid();
  if actor is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = actor
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(',' || coalesce(marker, '') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_transaction_state');
  end if;

  select draft.version into current_version
  from public.schedule_drafts as draft where draft.tournament_id = p_tournament_id;
  current_version := coalesce(current_version, 0);
  if current_version <> p_expected_version then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_draft');
  end if;

  delete from public.schedule_draft_matches as draft where draft.tournament_id = p_tournament_id;

  next_version := current_version + 1;
  insert into public.schedule_drafts (tournament_id, version, updated_at, updated_by)
  values (p_tournament_id, next_version, pg_catalog.statement_timestamp(), actor)
  on conflict (tournament_id) do update
  set version = excluded.version, updated_at = excluded.updated_at, updated_by = excluded.updated_by;

  return pg_catalog.jsonb_build_object('ok', true, 'version', next_version);
end;
$$;

alter function public.discard_schedule_draft_v1(uuid, bigint) owner to postgres;
revoke execute on function public.discard_schedule_draft_v1(uuid, bigint) from public, anon, authenticated, service_role;
grant execute on function public.discard_schedule_draft_v1(uuid, bigint) to authenticated;

create function public.apply_schedule_draft_v1(
  p_tournament_id uuid, p_expected_revision bigint, p_expected_version bigint
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid;
  marker text;
  published boolean;
  current_revision bigint;
  next_revision bigint;
  current_version bigint;
  next_version bigint;
  draft_count bigint;
  affected bigint;
  conflicts jsonb;
  placements jsonb;
  active_overlap jsonb;
begin
  if p_tournament_id is null or p_expected_version is null or p_expected_revision is null
    or p_expected_version >= 9223372036854775807 or p_expected_revision >= 9223372036854775807 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  actor := auth.uid();
  if actor is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = actor
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(',' || coalesce(marker, '') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_transaction_state');
  end if;

  select tournament.published_at is not null or tournament.is_public, tournament.schedule_revision
  into published, current_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id and tournament.owner_id = actor;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if not published then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'tournament_not_published');
  end if;
  if current_revision <> p_expected_revision then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_revision');
  end if;

  select draft.version into current_version
  from public.schedule_drafts as draft where draft.tournament_id = p_tournament_id;
  current_version := coalesce(current_version, 0);
  if current_version <> p_expected_version then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_draft');
  end if;

  select pg_catalog.count(*) into draft_count
  from public.schedule_draft_matches as draft where draft.tournament_id = p_tournament_id;
  if draft_count = 0 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'empty_draft');
  end if;

  perform match.id
  from public.schedule_draft_matches as draft
  join public.matches as match on match.id = draft.match_id and match.tournament_id = draft.tournament_id
  where draft.tournament_id = p_tournament_id
  order by match.id for update of match;
  get diagnostics affected = row_count;
  if affected <> draft_count then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  with targets as (
    select draft.*, match.stage_id, match.match_key, match.division_id,
      (match.court_no, match.scheduled_at, match.schedule_locked)
        is distinct from (draft.source_court_no, draft.source_scheduled_at, draft.source_schedule_locked) as source_changed,
      (match.court_no, match.scheduled_at) is distinct from (draft.court_no, draft.scheduled_at) as moved,
      (match.status <> 'pending' or match.actual_started_at is not null or match.score_a is not null
        or match.score_b is not null or match.end_scores is not null or exists (
          select 1 from public.match_calls as call
          where call.match_id = match.id and call.tournament_id = match.tournament_id
        )) as not_movable,
      draft.scheduled_at at time zone 'Asia/Taipei' as local_time
    from public.schedule_draft_matches as draft
    join public.matches as match on match.id = draft.match_id and match.tournament_id = draft.tournament_id
    where draft.tournament_id = p_tournament_id
  ), checked as (
    select target.*,
      case
        when target.source_changed then 'source_changed'
        when not target.moved then null
        when target.not_movable then 'not_movable'
        when not exists (
          select 1 from public.stages as stage
          join public.division_courts as allocation on allocation.tournament_id = stage.tournament_id
            and allocation.division_id = stage.division_id and allocation.court_no = target.court_no
          where stage.id = target.stage_id and stage.tournament_id = target.tournament_id
            and stage.division_id = target.division_id
        ) or not exists (
          select 1 from public.division_days as allocation
          join public.event_days as event_day on event_day.id = allocation.event_day_id
            and event_day.tournament_id = allocation.tournament_id
          where allocation.tournament_id = target.tournament_id and allocation.division_id = target.division_id
            and event_day.day_date = target.local_time::date
            and local_minute.value >= coalesce(allocation.start_minute, event_day.start_minute)
            and local_minute.value < coalesce(allocation.end_minute, event_day.end_minute)
        ) then 'invalid_placement'
      end as reason
    from targets as target
    cross join lateral (values (
      extract(hour from target.local_time)::integer * 60 + extract(minute from target.local_time)::integer
    )) as local_minute(value)
  )
  select
    pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('match_id', match_id, 'reason', reason) order by match_id)
      filter (where reason is not null),
    pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'stage_id', stage_id, 'match_key', match_key, 'court_no', court_no, 'scheduled_at', scheduled_at))
  into conflicts, placements
  from checked;

  if conflicts is not null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'draft_conflicts', 'conflicts', conflicts);
  end if;

  active_overlap := private.manual_schedule_overlap_v1(p_tournament_id, placements);
  if active_overlap is not null then
    return pg_catalog.jsonb_build_object('version', 1) || active_overlap;
  end if;

  update public.matches as match
  set court_no = draft.court_no,
      scheduled_at = draft.scheduled_at,
      schedule_locked = draft.schedule_locked
  from public.schedule_draft_matches as draft
  where draft.tournament_id = p_tournament_id
    and match.id = draft.match_id and match.tournament_id = draft.tournament_id
    and (match.court_no, match.scheduled_at, match.schedule_locked)
      is not distinct from (draft.source_court_no, draft.source_scheduled_at, draft.source_schedule_locked)
    and (
      (match.court_no, match.scheduled_at) is not distinct from (draft.court_no, draft.scheduled_at)
      or (match.status = 'pending' and match.actual_started_at is null and match.score_a is null
        and match.score_b is null and match.end_scores is null and not exists (
          select 1 from public.match_calls as call
          where call.match_id = match.id and call.tournament_id = match.tournament_id
        ))
    );
  get diagnostics affected = row_count;
  if affected <> draft_count then
    raise exception using errcode = '40001', message = 'apply_schedule_draft_v1 target CAS failed';
  end if;

  select tournament.schedule_revision into next_revision
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  if next_revision is distinct from p_expected_revision + 1 then
    raise exception using errcode = '40001', message = 'apply_schedule_draft_v1 revision invariant failed';
  end if;

  delete from public.schedule_draft_matches as draft where draft.tournament_id = p_tournament_id;
  next_version := current_version + 1;
  update public.schedule_drafts as draft
  set version = next_version, updated_at = pg_catalog.statement_timestamp(), updated_by = actor
  where draft.tournament_id = p_tournament_id;

  return pg_catalog.jsonb_build_object('ok', true, 'revision', next_revision, 'version', next_version, 'applied', affected);
end;
$$;

alter function public.apply_schedule_draft_v1(uuid, bigint, bigint) owner to postgres;
revoke execute on function public.apply_schedule_draft_v1(uuid, bigint, bigint) from public, anon, authenticated, service_role;
grant execute on function public.apply_schedule_draft_v1(uuid, bigint, bigint) to authenticated;

reset lock_timeout;
