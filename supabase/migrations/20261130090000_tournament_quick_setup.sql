-- Organizer v2 S05 A: atomic draft creation and per-division quick-setup metadata.
set lock_timeout = '5s';

create table public.division_quick_setup (
  division_id uuid primary key,
  tournament_id uuid not null,
  template_id text check (template_id in ('groups-round-robin-final', 'groups-double-elim-final')),
  estimated_team_count integer check (estimated_team_count between 2 and 200),
  applied_team_count integer check (applied_team_count between 0 and 1000),
  created_at timestamptz not null default pg_catalog.now(),
  constraint division_quick_setup_division_fk
    foreign key (division_id, tournament_id)
    references public.divisions (id, tournament_id) on delete cascade
);

create index division_quick_setup_tournament_idx
  on public.division_quick_setup (tournament_id, division_id);

alter table public.division_quick_setup owner to postgres;
alter table public.division_quick_setup enable row level security;

create policy division_quick_setup_owner_select
  on public.division_quick_setup
  for select to authenticated
  using (private.owns_tournament(tournament_id));

revoke all on table public.division_quick_setup
  from public, anon, authenticated, service_role;
grant select on table public.division_quick_setup to authenticated;

create function public.create_tournament_quick_v1(p_payload jsonb)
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
         or (pg_catalog.cardinality(day_dates) > 0
             and day_date <> day_dates[pg_catalog.cardinality(day_dates)] + 1)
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

create function public.set_division_quick_setup_applied_v1(
  p_tournament_id uuid,
  p_division_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  not_found constant jsonb := pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  team_count integer;
begin
  if p_tournament_id is null or p_division_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  -- Keep unauthorized requests out of the blocking lock, which rechecks ownership.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid())
  ) then
    return not_found;
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return not_found;
  end if;

  perform 1 from public.divisions as division
  where division.tournament_id = p_tournament_id and division.id = p_division_id
  for key share;
  if not found then
    return not_found;
  end if;

  select pg_catalog.count(*) into team_count
  from public.teams as team
  where team.tournament_id = p_tournament_id and team.division_id = p_division_id;

  insert into public.division_quick_setup (division_id, tournament_id, applied_team_count)
  values (p_division_id, p_tournament_id, team_count)
  on conflict (division_id) do update
  set applied_team_count = excluded.applied_team_count;

  return pg_catalog.jsonb_build_object(
    'version', 1, 'ok', true, 'code', 'applied', 'applied_team_count', team_count
  );
end;
$$;

alter function public.set_division_quick_setup_applied_v1(uuid, uuid) owner to postgres;
revoke all on function public.set_division_quick_setup_applied_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.set_division_quick_setup_applied_v1(uuid, uuid) to authenticated;

reset lock_timeout;
notify pgrst, 'reload schema';

-- Rollback (run by hand only).
-- tournament-quick-setup:down:begin
-- set lock_timeout = '5s';
-- drop function if exists public.set_division_quick_setup_applied_v1(uuid, uuid);
-- drop function if exists public.create_tournament_quick_v1(jsonb);
-- drop table if exists public.division_quick_setup;
-- reset lock_timeout;
-- notify pgrst, 'reload schema';
-- tournament-quick-setup:down:end
