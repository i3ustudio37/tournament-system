-- D1: order entries by their actual Taipei calendar date. Keep the legacy
-- entry points and column INSERT grant available during the app cutover.
alter table public.event_days
  add constraint event_days_day_date_sane check (
    pg_catalog.isfinite(day_date) and day_date between date '2000-01-01' and date '2100-12-31'
  ) not valid;
alter table public.event_days validate constraint event_days_day_date_sane;

create function private.parse_event_day_date_v1(p_date text)
returns date language plpgsql immutable set search_path = '' as $$
declare
  parsed date;
begin
  if p_date is null or p_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return null; end if;
  parsed := p_date::date;
  if not pg_catalog.isfinite(parsed)
    or parsed not between date '2000-01-01' and date '2100-12-31'
    or pg_catalog.to_char(parsed, 'YYYY-MM-DD') <> p_date
  then return null; end if;
  return parsed;
exception when invalid_datetime_format or datetime_field_overflow then
  return null;
end;
$$;

-- Validate the legacy RPC's snake_case input and the stored camelCase shape
-- identically. A malformed stored value cannot make an edit a no-op.
create function private.normalize_event_day_breaks_v1(
  p_start integer, p_end integer, p_breaks jsonb, p_stored boolean
)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  start_key text := case when p_stored then 'startMinute' else 'start_minute' end;
  duration_key text := case when p_stored then 'durationMinutes' else 'duration_minutes' end;
  item jsonb;
  break_start integer;
  break_duration integer;
  previous_end integer := p_start;
  normalized jsonb := '[]'::jsonb;
begin
  if p_start is null or p_start not between 0 and 1439
    or p_end is null or p_end not between 1 and 1440 or p_end <= p_start
    or pg_catalog.jsonb_typeof(p_breaks) is distinct from 'array'
    or pg_catalog.octet_length(p_breaks::text) > 65536
  then return null; end if;
  if pg_catalog.jsonb_array_length(p_breaks) > 16 then return null; end if;

  for item in select value from pg_catalog.jsonb_array_elements(p_breaks) loop
    if pg_catalog.jsonb_typeof(item) <> 'object' then return null; end if;
    if not (item ?& array[start_key, duration_key, 'label'])
      or item - array[start_key, duration_key, 'label'] <> '{}'::jsonb
      or not private.stage_plan_json_integer_v1(item -> start_key, 0, 1439)
      or not private.stage_plan_json_integer_v1(item -> duration_key, 5, 240)
      or pg_catalog.jsonb_typeof(item -> 'label') <> 'string'
      or pg_catalog.char_length(item ->> 'label') > 40
    then return null; end if;
  end loop;

  for item in
    select value from pg_catalog.jsonb_array_elements(p_breaks)
    order by (value ->> start_key)::numeric
  loop
    break_start := ((item ->> start_key)::numeric)::integer;
    break_duration := ((item ->> duration_key)::numeric)::integer;
    if break_start < previous_end or break_start + break_duration > p_end then return null; end if;
    normalized := normalized || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'startMinute', break_start, 'durationMinutes', break_duration, 'label', item ->> 'label'
    ));
    previous_end := break_start + break_duration;
  end loop;
  return normalized;
end;
$$;

-- Every public entry point uses the same owner-before-lock and recheck path.
create function private.lock_event_days_v1(
  p_tournament_id uuid, p_expected_revision bigint,
  out revision bigint, out day_count integer, out first_day date, out last_day date, out code text
)
returns record language plpgsql volatile set search_path = '' as $$
declare
  published boolean;
  order_matches boolean;
begin
  if not private.lock_owned_tournament(p_tournament_id) then
    code := 'not_owner';
    return;
  end if;
  select t.schedule_revision, t.is_public or t.published_at is not null
    into revision, published
  from public.tournaments as t where t.id = p_tournament_id and t.owner_id = (select auth.uid());
  if revision is null then code := 'not_owner'; return; end if;
  if published then code := 'tournament_published'; return; end if;
  if p_expected_revision is distinct from revision then code := 'stale_revision'; return; end if;

  select pg_catalog.count(*)::integer, pg_catalog.min(day_date), pg_catalog.max(day_date),
         pg_catalog.bool_and(day_order = position)
  into day_count, first_day, last_day, order_matches
  from (
    select day_date, day_order, pg_catalog.row_number() over (order by day_date) as position
    from public.event_days where tournament_id = p_tournament_id
  ) as ordered_days;
  if order_matches is false then code := 'day_order_mismatch'; end if;
end;
$$;

create function private.event_day_clear_blocker_v1(p_tournament_id uuid)
returns text language plpgsql stable set search_path = '' as $$
begin
  if exists (
    select 1 from public.matches
    where tournament_id = p_tournament_id
      and (status = 'playing' or (status <> 'done' and actual_started_at is not null))
  ) then return 'playing_matches'; end if;
  if exists (
    select 1 from public.matches where tournament_id = p_tournament_id
    and (status = 'done' or actual_finished_at is not null
      or score_a is not null or score_b is not null or end_scores is not null)
  ) then return 'scored_schedule_exists'; end if;
  if exists (select 1 from public.stage_group_confirmations where tournament_id = p_tournament_id)
    or exists (select 1 from public.stage_group_manual_rankings where tournament_id = p_tournament_id)
    or exists (select 1 from public.stage_advancement_overrides where tournament_id = p_tournament_id)
    or exists (select 1 from public.stage_tie_resolutions where tournament_id = p_tournament_id)
  then return 'event_started'; end if;
  return null;
end;
$$;

-- Park all affected keys above the existing range before applying the shift.
create function private.shift_event_day_orders_v1(
  p_tournament_id uuid, p_start_order integer, p_parking_offset integer, p_delta integer
)
returns void language plpgsql volatile set search_path = '' as $$
begin
  update public.event_days set day_order = day_order + p_parking_offset
  where tournament_id = p_tournament_id and day_order >= p_start_order;
  update public.event_days set day_order = day_order - p_parking_offset + p_delta
  where tournament_id = p_tournament_id and day_order > p_parking_offset;
end;
$$;

revoke all on function private.parse_event_day_date_v1(text),
  private.normalize_event_day_breaks_v1(integer, integer, jsonb, boolean),
  private.lock_event_days_v1(uuid, bigint),
  private.event_day_clear_blocker_v1(uuid),
  private.shift_event_day_orders_v1(uuid, integer, integer, integer)
  from public, anon, authenticated, service_role;

create function public.insert_event_day_v1(
  p_tournament_id uuid, p_expected_revision bigint, p_day_date text,
  p_start_minute integer, p_end_minute integer, p_breaks jsonb
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  state record;
  new_date date;
  normalized jsonb;
  new_order integer;
  revision bigint;
begin
  select * into state from private.lock_event_days_v1(p_tournament_id, p_expected_revision);
  if state.code is not null then return pg_catalog.jsonb_build_object('ok', false, 'code', state.code); end if;
  if state.day_count >= 14 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'too_many_days');
  end if;
  new_date := private.parse_event_day_date_v1(p_day_date);
  normalized := private.normalize_event_day_breaks_v1(p_start_minute, p_end_minute, p_breaks, false);
  if new_date is null or normalized is null
    or greatest(state.last_day, new_date) - least(state.first_day, new_date) > 366
  then return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload'); end if;
  if exists (select 1 from public.event_days where tournament_id = p_tournament_id and day_date = new_date) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'duplicate_day_date');
  end if;

  select 1 + pg_catalog.count(*)::integer into new_order from public.event_days
  where tournament_id = p_tournament_id and day_date < new_date;
  -- The 14-day limit above bounds both the live and parked keys.
  perform private.shift_event_day_orders_v1(p_tournament_id, new_order, state.day_count + 1, 1);
  insert into public.event_days (tournament_id, day_date, day_order, start_minute, end_minute, breaks)
  values (p_tournament_id, new_date, new_order, p_start_minute, p_end_minute, normalized);
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  return pg_catalog.jsonb_build_object('ok', true, 'revision', revision);
end;
$$;

create function public.edit_event_day_v2(
  p_tournament_id uuid, p_event_day_id uuid, p_expected_revision bigint, p_day_date text,
  p_start_minute integer, p_end_minute integer, p_breaks jsonb
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  state record;
  current_day public.event_days%rowtype;
  new_date date;
  normalized jsonb;
  previous_date date;
  next_date date;
  first_date date;
  last_date date;
  blocker text;
  cleared_match_count integer;
  revision bigint;
begin
  select * into state from private.lock_event_days_v1(p_tournament_id, p_expected_revision);
  if state.code is not null then return pg_catalog.jsonb_build_object('ok', false, 'code', state.code); end if;
  select * into current_day from public.event_days
  where tournament_id = p_tournament_id and id = p_event_day_id;
  new_date := private.parse_event_day_date_v1(p_day_date);
  normalized := private.normalize_event_day_breaks_v1(p_start_minute, p_end_minute, p_breaks, false);
  if current_day.id is null or new_date is null or normalized is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  select pg_catalog.max(day_date) filter (where day_date < current_day.day_date),
         pg_catalog.min(day_date) filter (where day_date > current_day.day_date),
         pg_catalog.min(day_date), pg_catalog.max(day_date)
  into previous_date, next_date, first_date, last_date
  from public.event_days where tournament_id = p_tournament_id and id <> p_event_day_id;
  if exists (select 1 from public.event_days
    where tournament_id = p_tournament_id and id <> p_event_day_id and day_date = new_date) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'duplicate_day_date');
  end if;
  if new_date <= previous_date or new_date >= next_date then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'day_date_out_of_order');
  end if;
  if greatest(last_date, new_date) - least(first_date, new_date) > 366 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;
  if exists (
    select 1 from public.division_days as a
    where a.tournament_id = p_tournament_id and a.event_day_id = p_event_day_id
      and (coalesce(a.start_minute, p_start_minute) < p_start_minute
        or coalesce(a.end_minute, p_end_minute) > p_end_minute
        or coalesce(a.end_minute, p_end_minute) <= coalesce(a.start_minute, p_start_minute))
  ) then return pg_catalog.jsonb_build_object('ok', false, 'code', 'division_window_conflict'); end if;
  if new_date = current_day.day_date and p_start_minute = current_day.start_minute
    and p_end_minute = current_day.end_minute
    and normalized = private.normalize_event_day_breaks_v1(
      current_day.start_minute, current_day.end_minute, current_day.breaks, true)
  then return pg_catalog.jsonb_build_object('ok', true, 'revision', state.revision, 'cleared_match_count', 0); end if;

  blocker := private.event_day_clear_blocker_v1(p_tournament_id);
  if blocker is not null then return pg_catalog.jsonb_build_object('ok', false, 'code', blocker); end if;
  -- The match FKs clear calls and match outbox rows belonging to these matches.
  delete from public.matches where tournament_id = p_tournament_id;
  get diagnostics cleared_match_count = row_count;
  update public.event_days set day_date = new_date, start_minute = p_start_minute,
    end_minute = p_end_minute, breaks = normalized
  where tournament_id = p_tournament_id and id = p_event_day_id;
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  return pg_catalog.jsonb_build_object('ok', true, 'revision', revision, 'cleared_match_count', cleared_match_count);
end;
$$;

create function public.delete_event_day_v1(
  p_tournament_id uuid, p_event_day_id uuid, p_expected_revision bigint
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  state record;
  deleted_order integer;
  blocker text;
  cleared_match_count integer;
  revision bigint;
begin
  select * into state from private.lock_event_days_v1(p_tournament_id, p_expected_revision);
  if state.code is not null then return pg_catalog.jsonb_build_object('ok', false, 'code', state.code); end if;
  select day_order into deleted_order from public.event_days
  where tournament_id = p_tournament_id and id = p_event_day_id;
  if deleted_order is null or state.day_count > 1073741823 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;
  blocker := private.event_day_clear_blocker_v1(p_tournament_id);
  if blocker is not null then return pg_catalog.jsonb_build_object('ok', false, 'code', blocker); end if;

  delete from public.matches where tournament_id = p_tournament_id;
  get diagnostics cleared_match_count = row_count;
  delete from public.event_days where tournament_id = p_tournament_id and id = p_event_day_id;
  perform private.shift_event_day_orders_v1(p_tournament_id, deleted_order + 1, state.day_count + 1, -1);
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  return pg_catalog.jsonb_build_object('ok', true, 'revision', revision,
    'cleared_match_count', cleared_match_count, 'deleted_day_order', deleted_order);
end;
$$;

alter function public.insert_event_day_v1(uuid, bigint, text, integer, integer, jsonb) owner to postgres;
alter function public.edit_event_day_v2(uuid, uuid, bigint, text, integer, integer, jsonb) owner to postgres;
alter function public.delete_event_day_v1(uuid, uuid, bigint) owner to postgres;
revoke all on function public.insert_event_day_v1(uuid, bigint, text, integer, integer, jsonb),
  public.edit_event_day_v2(uuid, uuid, bigint, text, integer, integer, jsonb),
  public.delete_event_day_v1(uuid, uuid, bigint) from public, anon, authenticated, service_role;
grant execute on function public.insert_event_day_v1(uuid, bigint, text, integer, integer, jsonb),
  public.edit_event_day_v2(uuid, uuid, bigint, text, integer, integer, jsonb),
  public.delete_event_day_v1(uuid, uuid, bigint) to authenticated;


create or replace function public.create_tournament_quick_v1(p_payload jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  invalid_payload constant jsonb := pg_catalog.jsonb_build_object(
    'version', 1, 'ok', false, 'code', 'invalid_payload'
  );
  payload_keys constant text[] := array['version', 'name', 'venue', 'public_slug', 'days', 'courtCount', 'divisions'];
  day_keys constant text[] := array['date', 'startMinute', 'endMinute', 'breaks'];
  break_keys constant text[] := array['startMinute', 'durationMinutes'];
  division_keys constant text[] := array['name', 'templateId', 'estimatedTeamCount', 'dayNos'];
  whitespace constant text := U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
  tournament_name text;
  venue text;
  slug text;
  court_count integer;
  day_item jsonb;
  break_item jsonb;
  division_item jsonb;
  day_date date;
  day_dates date[] := array[]::date[];
  day_starts integer[] := array[]::integer[];
  day_ends integer[] := array[]::integer[];
  day_breaks jsonb[] := array[]::jsonb[];
  day_count integer;
  day_start integer;
  day_end integer;
  break_start integer;
  break_duration integer;
  previous_break_end integer;
  breaks jsonb;
  division_name text;
  division_names text[] := array[]::text[];
  template_ids text[] := array[]::text[];
  estimated_counts integer[] := array[]::integer[];
  estimated_count integer;
  day_no_item jsonb;
  selected_day_nos integer[];
  division_day_nos integer[] := array[]::integer[];
  division_day_owners integer[] := array[]::integer[];
  tournament_id uuid;
  day_id uuid;
  day_ids uuid[] := array[]::uuid[];
  court_ids uuid[];
  division_id uuid;
  division_ids uuid[] := array[]::uuid[];
  failed_constraint text;
  failure_message text;
begin
  if actor is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_authenticated');
  end if;

  if p_payload is null or pg_catalog.octet_length(p_payload::text) > 65536 then
    return invalid_payload;
  end if;

  if pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    return invalid_payload;
  end if;
  if not (p_payload ?& payload_keys) or p_payload - payload_keys <> '{}'::jsonb
     or pg_catalog.jsonb_typeof(p_payload -> 'name') <> 'string'
     or pg_catalog.jsonb_typeof(p_payload -> 'venue') not in ('null', 'string')
     or pg_catalog.jsonb_typeof(p_payload -> 'public_slug') <> 'string'
     or pg_catalog.jsonb_typeof(p_payload -> 'days') <> 'array'
     or pg_catalog.jsonb_typeof(p_payload -> 'divisions') <> 'array' then
    return invalid_payload;
  end if;
  if pg_catalog.jsonb_array_length(p_payload -> 'days') > 14
     or pg_catalog.jsonb_array_length(p_payload -> 'divisions') > 32 then
    return invalid_payload;
  end if;

  tournament_name := p_payload ->> 'name';
  venue := p_payload ->> 'venue';
  slug := p_payload ->> 'public_slug';
  if pg_catalog.btrim(venue, whitespace) = '' then
    venue := null;
  end if;
  if tournament_name <> pg_catalog.btrim(tournament_name, whitespace)
     or tournament_name !~ '[[:graph:]]'
     or pg_catalog.char_length(tournament_name) > 120
     or pg_catalog.char_length(venue) > 200
     or slug !~ '^[a-z0-9-]{6,64}$' then
    return invalid_payload;
  end if;

  -- Validate and convert every value before opening the write path.
  begin
    if not private.stage_plan_json_integer_v1(p_payload -> 'version', 1, 1)
       or not private.stage_plan_json_integer_v1(p_payload -> 'courtCount', 0, 64) then
      return invalid_payload;
    end if;
    court_count := (p_payload -> 'courtCount')::integer;

    for day_item in
      select item.value
      from pg_catalog.jsonb_array_elements(p_payload -> 'days') as item
      order by (item.value ->> 'date') collate pg_catalog."C"
    loop
      if pg_catalog.jsonb_typeof(day_item) <> 'object' then
        return invalid_payload;
      end if;
      if not (day_item ?& day_keys) or day_item - day_keys <> '{}'::jsonb
         or pg_catalog.jsonb_typeof(day_item -> 'date') <> 'string'
         or pg_catalog.jsonb_typeof(day_item -> 'breaks') <> 'array'
         or not private.stage_plan_json_integer_v1(day_item -> 'startMinute', 0, 1439)
         or not private.stage_plan_json_integer_v1(day_item -> 'endMinute', 1, 1440) then
        return invalid_payload;
      end if;
      if pg_catalog.jsonb_array_length(day_item -> 'breaks') > 16
         or (day_item ->> 'date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        return invalid_payload;
      end if;

      day_date := (day_item ->> 'date')::date;
      day_start := (day_item -> 'startMinute')::integer;
      day_end := (day_item -> 'endMinute')::integer;
      if pg_catalog.to_char(day_date, 'YYYY-MM-DD') <> day_item ->> 'date'
         or not pg_catalog.isfinite(day_date)
         or day_date not between date '2000-01-01' and date '2100-12-31'
         or (pg_catalog.cardinality(day_dates) > 0 and (
             day_date <= day_dates[pg_catalog.cardinality(day_dates)]
             or day_date - day_dates[1] > 366))
         or day_end <= day_start then
        return invalid_payload;
      end if;

      -- Validate all break values before casting or sorting them.
      for break_item in select value from pg_catalog.jsonb_array_elements(day_item -> 'breaks')
      loop
        if pg_catalog.jsonb_typeof(break_item) <> 'object' then
          return invalid_payload;
        end if;
        if not (break_item ?& break_keys) or break_item - break_keys <> '{}'::jsonb
           or not private.stage_plan_json_integer_v1(break_item -> 'startMinute', 0, 1439)
           or not private.stage_plan_json_integer_v1(break_item -> 'durationMinutes', 5, 240) then
          return invalid_payload;
        end if;
      end loop;

      breaks := '[]'::jsonb;
      previous_break_end := null;
      for break_item in
        select value
        from pg_catalog.jsonb_array_elements(day_item -> 'breaks')
        order by (value -> 'startMinute')::integer
      loop
        break_start := (break_item -> 'startMinute')::integer;
        break_duration := (break_item -> 'durationMinutes')::integer;
        if break_start < day_start
           or break_start + break_duration > day_end
           or (previous_break_end is not null and break_start < previous_break_end) then
          return invalid_payload;
        end if;
        breaks := breaks || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'startMinute', break_start, 'durationMinutes', break_duration, 'label', '休息'
        ));
        previous_break_end := break_start + break_duration;
      end loop;

      day_dates := pg_catalog.array_append(day_dates, day_date);
      day_starts := pg_catalog.array_append(day_starts, day_start);
      day_ends := pg_catalog.array_append(day_ends, day_end);
      day_breaks := pg_catalog.array_append(day_breaks, breaks);
    end loop;
    day_count := pg_catalog.cardinality(day_dates);

    for division_item in
      select item.value
      from pg_catalog.jsonb_array_elements(p_payload -> 'divisions') with ordinality as item(value, position)
      order by item.position
    loop
      if pg_catalog.jsonb_typeof(division_item) <> 'object' then
        return invalid_payload;
      end if;
      if not (division_item ?& division_keys) or division_item - division_keys <> '{}'::jsonb
         or pg_catalog.jsonb_typeof(division_item -> 'name') <> 'string'
         or (division_item -> 'templateId') not in (
           'null'::jsonb, '"groups-round-robin-final"'::jsonb, '"groups-double-elim-final"'::jsonb
         )
         or ((division_item -> 'estimatedTeamCount') <> 'null'::jsonb
             and not private.stage_plan_json_integer_v1(division_item -> 'estimatedTeamCount', 2, 200)) then
        return invalid_payload;
      end if;

      division_name := division_item ->> 'name';
      if division_name <> pg_catalog.btrim(division_name, whitespace)
         or division_name !~ '[[:graph:]]'
         or pg_catalog.char_length(division_name) > 80
         or division_name = any(division_names) then
        return invalid_payload;
      end if;
      estimated_count := null;
      if (division_item -> 'estimatedTeamCount') <> 'null'::jsonb then
        estimated_count := (division_item -> 'estimatedTeamCount')::integer;
      end if;

      if pg_catalog.jsonb_typeof(division_item -> 'dayNos') <> 'array' then
        return invalid_payload;
      end if;
      if pg_catalog.jsonb_array_length(division_item -> 'dayNos') > day_count then
        return invalid_payload;
      end if;
      selected_day_nos := array[]::integer[];
      for day_no_item in
        select value from pg_catalog.jsonb_array_elements(division_item -> 'dayNos')
      loop
        if not private.stage_plan_json_integer_v1(day_no_item, 1, day_count) then
          return invalid_payload;
        end if;
        selected_day_nos := pg_catalog.array_append(selected_day_nos, day_no_item::integer);
      end loop;
      if exists (
        select 1 from pg_catalog.unnest(selected_day_nos) as selected(day_no)
        group by selected.day_no having pg_catalog.count(*) > 1
      ) then
        return invalid_payload;
      end if;
      if day_count > 0 and pg_catalog.cardinality(selected_day_nos) = 0 then
        return invalid_payload;
      end if;

      division_names := pg_catalog.array_append(division_names, division_name);
      template_ids := pg_catalog.array_append(template_ids, division_item ->> 'templateId');
      estimated_counts := pg_catalog.array_append(estimated_counts, estimated_count);
      division_day_nos := division_day_nos || selected_day_nos;
      division_day_owners := division_day_owners || pg_catalog.array_fill(
        pg_catalog.cardinality(division_names), array[pg_catalog.cardinality(selected_day_nos)]
      );
    end loop;
  exception when data_exception then
    return invalid_payload;
  end;

  begin
    insert into public.tournaments (owner_id, name, venue, public_slug)
    values (actor, tournament_name, venue, slug)
    returning id into tournament_id;
  exception when unique_violation then
    get stacked diagnostics failed_constraint = constraint_name, failure_message = message_text;
    if failed_constraint = 'tournaments_public_slug_key'
       or (failed_constraint = '' and failure_message = 'tournament public_slug retired') then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'slug_conflict');
    end if;
    raise;
  end;

  for i in 1..pg_catalog.cardinality(day_dates) loop
    insert into public.event_days (tournament_id, day_date, day_order, start_minute, end_minute, breaks)
    values (tournament_id, day_dates[i], i, day_starts[i], day_ends[i], day_breaks[i])
    returning id into day_id;
    day_ids := pg_catalog.array_append(day_ids, day_id);
  end loop;

  with new_courts as (
    insert into public.courts (tournament_id, court_no, name)
    select tournament_id, number, null
    from pg_catalog.generate_series(1, court_count) as series(number)
    returning id, court_no
  )
  select pg_catalog.array_agg(id order by court_no) into court_ids from new_courts;

  for i in 1..pg_catalog.cardinality(division_names) loop
    insert into public.divisions (tournament_id, name, division_order)
    values (tournament_id, division_names[i], i)
    returning id into division_id;
    division_ids := pg_catalog.array_append(division_ids, division_id);
  end loop;

  insert into public.division_courts (tournament_id, division_id, court_id, court_no)
  select tournament_id, division.id, court.id, court.number::integer
  from pg_catalog.unnest(division_ids) as division(id)
  cross join pg_catalog.unnest(court_ids) with ordinality as court(id, number);

  -- Day numbers index only the date-ordered IDs created in this call.
  insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no)
  select tournament_id, division_ids[allocation.division_no], day_ids[allocation.day_no], null, null, 1
  from rows from (pg_catalog.unnest(division_day_owners), pg_catalog.unnest(division_day_nos))
    as allocation(division_no, day_no);

  insert into public.division_quick_setup (division_id, tournament_id, template_id, estimated_team_count)
  select item.id, tournament_id, template_ids[item.number], estimated_counts[item.number]
  from pg_catalog.unnest(division_ids) with ordinality as item(id, number)
  where template_ids[item.number] is not null or estimated_counts[item.number] is not null;

  return pg_catalog.jsonb_build_object(
    'version', 1, 'ok', true, 'code', 'created',
    'tournament_id', tournament_id, 'division_ids', pg_catalog.to_jsonb(division_ids)
  );
end;
$$;

alter function public.create_tournament_quick_v1(jsonb) owner to postgres;
revoke all on function public.create_tournament_quick_v1(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.create_tournament_quick_v1(jsonb) to authenticated;

notify pgrst, 'reload schema';
