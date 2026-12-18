-- M5: one division may use up to 4 windows per event day (#3, issue #42).
--
-- division_days goes from one row per (division, day) to one row per window:
-- a window_no column (1..4) joins the primary key. Existing rows become
-- window 1 with unchanged meaning; nothing is backfilled or updated.
-- Every "is this match inside the division's hours" check in earlier
-- migrations is an `exists (...)` over division_days, so with several rows it
-- reads "inside any window" without change (plan §1.3).
--
-- replace_division_resources accepts several windows per day and clears only
-- the edited division's matches (plan §3.2, §11 question 3).
--
-- Safe to re-run: every step is guarded (lock_timeout may abort halfway).
-- Compatible with code that predates M5: it writes one window per day, which
-- both the RPC and the deferred trigger accept, and it never selects window_no.
-- Do not apply while a tournament is being played: swapping the primary key
-- takes a brief ACCESS EXCLUSIVE lock; lock_timeout makes it fail fast.
set lock_timeout = '5s';

-- 1. Column, check and primary key -----------------------------------------
alter table public.division_days
  add column if not exists window_no smallint not null default 1;

alter table public.division_days
  drop constraint if exists division_days_window_no_check;
alter table public.division_days
  add constraint division_days_window_no_check check (window_no between 1 and 4);

-- Replace the primary key only while it does not include window_no yet.
do $m5$
declare
  primary_key_name text;
begin
  select constraint_row.conname into primary_key_name
  from pg_catalog.pg_constraint as constraint_row
  where constraint_row.conrelid = 'public.division_days'::regclass
    and constraint_row.contype = 'p';

  if primary_key_name is not null and exists (
    select 1
    from pg_catalog.pg_constraint as constraint_row
    join pg_catalog.pg_attribute as attribute
      on attribute.attrelid = constraint_row.conrelid
     and attribute.attnum = any(constraint_row.conkey)
    where constraint_row.conrelid = 'public.division_days'::regclass
      and constraint_row.contype = 'p'
      and attribute.attname = 'window_no'
  ) then
    return;
  end if;

  if primary_key_name is not null then
    execute pg_catalog.format(
      'alter table public.division_days drop constraint %I',
      primary_key_name
    );
  end if;

  alter table public.division_days
    add constraint division_days_pkey
    primary key (division_id, event_day_id, window_no);
end;
$m5$;

-- 2. Deferred window-set check ---------------------------------------------
-- Checked at commit, after replace_division_resources has deleted and
-- re-inserted the division's rows. For each (division, day) touched (OLD and
-- NEW on UPDATE), looking at the rows as they are at that moment:
--   * no rows: nothing to check;
--   * one row: the pre-M5 rule; either minute may be null (inherit the venue's
--     time), including only one side; window_no must be 1;
--   * two or more rows: both minutes set on every row; ordered by start the
--     windows neither overlap nor touch; window_no is 1.. in start order.
-- No btree_gist, and rules 1 and 3 cannot be an exclusion constraint.
-- Not fired on DELETE: rows go away only by the RPC's delete-then-insert
-- (checked through the inserts) or by cascade.
create or replace function private.check_division_day_windows()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  checked record;
  row_count integer;
begin
  for checked in
    select distinct key_row.division_id, key_row.event_day_id
    from (
      select new.division_id, new.event_day_id
      union all
      select old.division_id, old.event_day_id
      where tg_op = 'UPDATE'
    ) as key_row (division_id, event_day_id)
    where key_row.division_id is not null
      and key_row.event_day_id is not null
  loop
    select pg_catalog.count(*) into row_count
    from public.division_days as allocation
    where allocation.division_id = checked.division_id
      and allocation.event_day_id = checked.event_day_id;

    if row_count = 0 then
      continue;
    end if;

    if row_count = 1 then
      if exists (
        select 1 from public.division_days as allocation
        where allocation.division_id = checked.division_id
          and allocation.event_day_id = checked.event_day_id
          and allocation.window_no <> 1
      ) then
        raise exception using
          errcode = '23514',
          message = 'division_day_windows_invalid',
          detail = 'A single window must be window_no 1.';
      end if;
      continue;
    end if;

    if exists (
      select 1 from public.division_days as allocation
      where allocation.division_id = checked.division_id
        and allocation.event_day_id = checked.event_day_id
        and (allocation.start_minute is null or allocation.end_minute is null)
    ) then
      raise exception using
        errcode = '23514',
        message = 'division_day_windows_invalid',
        detail = 'With two or more windows every window needs both minutes.';
    end if;

    if exists (
      select 1
      from (
        select
          allocation.window_no,
          allocation.start_minute,
          pg_catalog.row_number() over (
            order by allocation.start_minute, allocation.window_no
          ) as position,
          pg_catalog.lag(allocation.end_minute) over (
            order by allocation.start_minute, allocation.window_no
          ) as previous_end
        from public.division_days as allocation
        where allocation.division_id = checked.division_id
          and allocation.event_day_id = checked.event_day_id
      ) as ordered
      where ordered.window_no <> ordered.position
        or ordered.previous_end >= ordered.start_minute
    ) then
      raise exception using
        errcode = '23514',
        message = 'division_day_windows_invalid',
        detail = 'Windows must be numbered 1.. in start order and may neither overlap nor touch.';
    end if;
  end loop;

  return null;
end;
$$;

-- A trigger function needs no EXECUTE from the writer.
revoke all on function private.check_division_day_windows()
  from public, anon, authenticated, service_role;

drop trigger if exists division_days_windows_valid on public.division_days;
create constraint trigger division_days_windows_valid
after insert or update on public.division_days
deferrable initially deferred
for each row
execute function private.check_division_day_windows();

-- 3. Resource replacement ---------------------------------------------------
-- Latest: 20260925130000_publish_locks.sql. Changes (plan §3.2): several
-- windows per day (both minutes set, no overlap, no touching, at most 4 per
-- day, at most 4 x event days in total), window_no assigned in start order,
-- only this division's matches cleared, day_count still counts days. The
-- signature is unchanged so no second overload appears.
create or replace function public.replace_division_resources(
  p_tournament_id uuid,
  p_division_id uuid,
  p_expected_revision bigint,
  p_court_ids uuid[],
  p_day_windows jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  window_json jsonb;
  event_day_id uuid;
  revision bigint;
  court_count integer;
  day_count integer;
  cleared_match_count integer;
  start_minute integer;
  end_minute integer;
  inherited_start integer;
  inherited_end integer;
  seen_days uuid[] := array[]::uuid[];
  -- M5: every occurrence, to count windows per day (at most 4).
  seen_windows uuid[] := array[]::uuid[];
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;

  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    raise exception using errcode = '55000', message = 'tournament_published';
  end if;

  select tournament.schedule_revision into revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id
    and tournament.owner_id = (select auth.uid());

  if revision is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;
  if p_expected_revision is null or p_expected_revision <> revision then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_revision');
  end if;

  if p_court_ids is null
    or p_day_windows is null
    or pg_catalog.jsonb_typeof(p_day_windows) <> 'array'
    or pg_catalog.octet_length(p_day_windows::text) > 8388608
    or not exists (
      select 1 from public.divisions as division
      where division.id = p_division_id
        and division.tournament_id = p_tournament_id
    )
    or exists (
      select 1
      from pg_catalog.unnest(p_court_ids) as requested(court_id)
      where requested.court_id is null
    )
    or (
      select pg_catalog.count(*) <> pg_catalog.count(distinct requested.court_id)
      from pg_catalog.unnest(p_court_ids) as requested(court_id)
    )
    or exists (
      select 1
      from pg_catalog.unnest(p_court_ids) as requested(court_id)
      left join public.courts as court
        on court.id = requested.court_id
       and court.tournament_id = p_tournament_id
      where court.id is null
    )
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  -- M5: a day may carry up to 4 windows now, so the old implicit bound (one
  -- element per day) is gone; restate it before walking the array.
  if pg_catalog.jsonb_array_length(p_day_windows) > 4 * (
    select pg_catalog.count(*) from public.event_days as event_day
    where event_day.tournament_id = p_tournament_id
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  court_count := pg_catalog.cardinality(p_court_ids);

  begin
    for window_json in
      select value from pg_catalog.jsonb_array_elements(p_day_windows)
    loop
      if pg_catalog.jsonb_typeof(window_json) <> 'object'
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(window_json)) <> 3
        or not (window_json ?& array['event_day_id', 'start_minute', 'end_minute'])
        or pg_catalog.jsonb_typeof(window_json -> 'event_day_id') <> 'string'
        or pg_catalog.jsonb_typeof(window_json -> 'start_minute') not in ('number', 'null')
        or pg_catalog.jsonb_typeof(window_json -> 'end_minute') not in ('number', 'null')
      then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      event_day_id := (window_json ->> 'event_day_id')::uuid;
      -- M5: the same day may repeat (one element per window), at most 4 times.
      if (
        select pg_catalog.count(*)
        from pg_catalog.unnest(seen_windows) as seen(day_id)
        where seen.day_id = event_day_id
      ) >= 4 then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
      seen_windows := pg_catalog.array_append(seen_windows, event_day_id);
      if not event_day_id = any(seen_days) then
        seen_days := pg_catalog.array_append(seen_days, event_day_id);
      end if;

      if pg_catalog.jsonb_typeof(window_json -> 'start_minute') = 'number'
        and (
          (window_json ->> 'start_minute')::numeric
            <> pg_catalog.trunc((window_json ->> 'start_minute')::numeric)
          or (window_json ->> 'start_minute')::numeric not between 0 and 1439
        )
      then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
      if pg_catalog.jsonb_typeof(window_json -> 'end_minute') = 'number'
        and (
          (window_json ->> 'end_minute')::numeric
            <> pg_catalog.trunc((window_json ->> 'end_minute')::numeric)
          or (window_json ->> 'end_minute')::numeric not between 1 and 1440
        )
      then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      select event_day.start_minute, event_day.end_minute
      into inherited_start, inherited_end
      from public.event_days as event_day
      where event_day.id = event_day_id
        and event_day.tournament_id = p_tournament_id;

      if inherited_start is null then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      start_minute := case
        when pg_catalog.jsonb_typeof(window_json -> 'start_minute') = 'null' then null
        else (window_json ->> 'start_minute')::integer
      end;
      end_minute := case
        when pg_catalog.jsonb_typeof(window_json -> 'end_minute') = 'null' then null
        else (window_json ->> 'end_minute')::integer
      end;

      if coalesce(start_minute, inherited_start) < inherited_start
        or coalesce(end_minute, inherited_end) > inherited_end
        or coalesce(end_minute, inherited_end)
          <= coalesce(start_minute, inherited_start)
      then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
    end loop;

    -- M5: a day listed more than once is a set of windows. Each one then needs
    -- both minutes, and sorted by start they may neither overlap nor touch
    -- (touching windows are one window). A day listed once keeps the old rule
    -- above: either side may be null and inherits the venue's time.
    if exists (
      select 1
      from (
        select
          item.start_minute,
          item.end_minute,
          pg_catalog.count(*) over (partition by item.event_day_id) as window_count,
          pg_catalog.lag(item.end_minute) over (
            partition by item.event_day_id
            order by item.start_minute, item.end_minute
          ) as previous_end
        from (
          select
            (element.value ->> 'event_day_id')::uuid as event_day_id,
            case
              when pg_catalog.jsonb_typeof(element.value -> 'start_minute') = 'null' then null
              else (element.value ->> 'start_minute')::integer
            end as start_minute,
            case
              when pg_catalog.jsonb_typeof(element.value -> 'end_minute') = 'null' then null
              else (element.value ->> 'end_minute')::integer
            end as end_minute
          from pg_catalog.jsonb_array_elements(p_day_windows) as element(value)
        ) as item
      ) as windowed
      where windowed.window_count > 1
        and (
          windowed.window_count > 4
          or windowed.start_minute is null
          or windowed.end_minute is null
          or windowed.previous_end >= windowed.start_minute
        )
    ) then
      return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
    end if;
  exception when others then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end;

  -- M5: day_count stays the number of days, not the number of windows.
  day_count := pg_catalog.cardinality(seen_days);

  -- Refuse before any mutation if any row of the tournament is live or carries
  -- a result; a resource edit must never erase operational state or a score.
  -- M5 keeps this check tournament-wide (conservative) even though only this
  -- division's rows are cleared below.
  if exists (
    select 1 from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.status = 'playing'
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'playing_matches');
  end if;

  if exists (
    select 1 from public.matches as match
    where match.tournament_id = p_tournament_id
      and (
        match.score_a is not null
        or match.score_b is not null
        -- A partially entered scoring sheet is already result data even while
        -- aggregate scores remain null and status remains pending.
        or match.end_scores is not null
        or match.status = 'done'
      )
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'scored_schedule_exists');
  end if;

  -- M5: clear only this division's schedule. Other divisions' rows already
  -- avoid each other; removing rows cannot create a conflict, and this
  -- division's new days, courts and windows only affect its next schedule.
  select pg_catalog.count(*) into cleared_match_count
  from public.matches as match
  where match.tournament_id = p_tournament_id
    and match.division_id = p_division_id;

  delete from public.matches as match
  where match.tournament_id = p_tournament_id
    and match.division_id = p_division_id;

  delete from public.division_courts as allocation
  where allocation.tournament_id = p_tournament_id
    and allocation.division_id = p_division_id;

  insert into public.division_courts (
    tournament_id, division_id, court_id, court_no
  )
  select p_tournament_id, p_division_id, court.id, court.court_no
  from public.courts as court
  join pg_catalog.unnest(p_court_ids) as requested(court_id)
    on requested.court_id = court.id
  where court.tournament_id = p_tournament_id;

  delete from public.division_days as allocation
  where allocation.tournament_id = p_tournament_id
    and allocation.division_id = p_division_id;

  -- M5: window_no numbers each day's windows 1.. in start order (a single
  -- window, with or without overrides, is window 1).
  insert into public.division_days (
    tournament_id, division_id, event_day_id, start_minute, end_minute, window_no
  )
  select
    p_tournament_id,
    p_division_id,
    item.event_day_id,
    item.start_minute,
    item.end_minute,
    pg_catalog.row_number() over (
      partition by item.event_day_id
      order by item.start_minute, item.end_minute
    )::smallint
  from (
    select
      (element.value ->> 'event_day_id')::uuid as event_day_id,
      (element.value ->> 'start_minute')::integer as start_minute,
      (element.value ->> 'end_minute')::integer as end_minute
    from pg_catalog.jsonb_array_elements(p_day_windows) as element(value)
  ) as item;

  revision := private.ensure_schedule_revision_bumped(p_tournament_id);

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'revision', revision,
    'court_count', court_count,
    'day_count', day_count,
    'cleared_match_count', cleared_match_count
  );
end;
$$;

-- create or replace keeps the existing ACL; restate it anyway
-- (20260804075834_expand_atomic_schedule.sql).
revoke execute on function public.replace_division_resources(uuid, uuid, bigint, uuid[], jsonb)
  from public, anon, service_role;
grant execute on function public.replace_division_resources(uuid, uuid, bigint, uuid[], jsonb)
  to authenticated;

reset lock_timeout;
