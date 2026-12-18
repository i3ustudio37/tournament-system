-- Lock tournament configuration after publication and move authenticated
-- match/entry writes behind narrow, revisioned SECURITY DEFINER RPCs.

create or replace function private.guard_published_tournament_settings()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  published boolean;
  lock_tournament_id uuid;
begin
  if tg_op = 'INSERT' then
    -- Serialize configuration writes with publish/cancel RPCs. The decision
    -- below still depends only on persisted tournament state, never the caller.
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(new.tournament_id::text, 684033561924879125::bigint)
    );

    select tournament.published_at is not null
    into published
    from public.tournaments as tournament
    where tournament.id = new.tournament_id;

    if coalesce(published, false) then
      raise exception using errcode = '55000', message = 'tournament_published';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(old.tournament_id::text, 684033561924879125::bigint)
    );

    select tournament.published_at is not null
    into published
    from public.tournaments as tournament
    where tournament.id = old.tournament_id;

    if coalesce(published, false) then
      raise exception using errcode = '55000', message = 'tournament_published';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    -- A row can only move between tournaments through privileged SQL, but keep
    -- the lock order stable even for that path to avoid cross-tournament
    -- deadlocks. This is the same advisory key used by lock_owned_tournament.
    for lock_tournament_id in
      select distinct target.tournament_id
      from pg_catalog.unnest(array[old.tournament_id, new.tournament_id]) as target(tournament_id)
      where target.tournament_id is not null
      order by target.tournament_id
    loop
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(lock_tournament_id::text, 684033561924879125::bigint)
      );
    end loop;

    select coalesce(pg_catalog.bool_or(tournament.published_at is not null), false)
    into published
    from public.tournaments as tournament
    where tournament.id in (old.tournament_id, new.tournament_id);

    if published then
      if tg_table_name = 'courts'
        and (pg_catalog.to_jsonb(new) - 'name')
          is not distinct from (pg_catalog.to_jsonb(old) - 'name') then
        return new;
      elsif tg_table_name = 'divisions'
        and (pg_catalog.to_jsonb(new) - 'name')
          is not distinct from (pg_catalog.to_jsonb(old) - 'name') then
        return new;
      elsif tg_table_name = 'teams'
        and (pg_catalog.to_jsonb(new) - array['name', 'org'])
          is not distinct from (pg_catalog.to_jsonb(old) - array['name', 'org']) then
        return new;
      elsif tg_table_name = 'stages'
        and (pg_catalog.to_jsonb(new) - 'name')
          is not distinct from (pg_catalog.to_jsonb(old) - 'name') then
        return new;
      end if;

      raise exception using errcode = '55000', message = 'tournament_published';
    end if;
    return new;
  end if;

  raise exception using errcode = '55000', message = 'tournament_published';
end;
$$;

revoke all on function private.guard_published_tournament_settings()
  from public, anon, authenticated, service_role;

-- `event_days.breaks` is the sole rest-period store; its JSON labels remain
-- locked with the rest of the event-day window.
drop trigger if exists a_published_settings_guard on public.event_days;
create trigger a_published_settings_guard
before insert or update or delete on public.event_days
for each row execute function private.guard_published_tournament_settings();

drop trigger if exists a_published_settings_guard on public.courts;
create trigger a_published_settings_guard
before insert or update or delete on public.courts
for each row execute function private.guard_published_tournament_settings();

drop trigger if exists a_published_settings_guard on public.divisions;
create trigger a_published_settings_guard
before insert or update or delete on public.divisions
for each row execute function private.guard_published_tournament_settings();

drop trigger if exists a_published_settings_guard on public.division_days;
create trigger a_published_settings_guard
before insert or update or delete on public.division_days
for each row execute function private.guard_published_tournament_settings();

drop trigger if exists a_published_settings_guard on public.division_courts;
create trigger a_published_settings_guard
before insert or update or delete on public.division_courts
for each row execute function private.guard_published_tournament_settings();

drop trigger if exists a_published_settings_guard on public.teams;
create trigger a_published_settings_guard
before insert or update or delete on public.teams
for each row execute function private.guard_published_tournament_settings();

drop trigger if exists a_published_settings_guard on public.stages;
create trigger a_published_settings_guard
before insert or update or delete on public.stages
for each row execute function private.guard_published_tournament_settings();

-- Table-level and any prior column-level grants are both removed. Foreign-key
-- cascades still execute as part of PostgreSQL referential integrity.
revoke insert, update, delete on public.matches, public.stage_entries
  from public, anon, authenticated;
revoke insert (
  id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, score_a, score_b, end_scores, court_no, scheduled_at,
  exact_time, status, conditional
), update (
  id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, score_a, score_b, end_scores, court_no, scheduled_at,
  exact_time, status, conditional
) on public.matches from public, anon, authenticated;
revoke insert (
  id, tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
), update (
  id, tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
) on public.stage_entries from public, anon, authenticated;

create or replace function public.adjust_match_v1(
  p_tournament_id uuid,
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
    and match.tournament_id = p_tournament_id;

  if not found then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  select stage.division_id
  into stage_division_id
  from public.stages as stage
  where stage.id = match_row.stage_id
    and stage.tournament_id = p_tournament_id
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
    and match.division_id = stage_division_id;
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

revoke all on function public.adjust_match_v1(uuid, uuid, bigint, integer, timestamptz, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.adjust_match_v1(uuid, uuid, bigint, integer, timestamptz, boolean)
  to authenticated;

create or replace function public.apply_advancement_v1(
  p_tournament_id uuid,
  p_target_stage_id uuid,
  p_expected_revision bigint,
  p_entries jsonb,
  p_fills jsonb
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
  target_division_id uuid;
  target_stage_order integer;
  entry_json jsonb;
  fill_json jsonb;
  entry_team_id uuid;
  match_id uuid;
  next_team_a_id uuid;
  next_team_b_id uuid;
  match_row public.matches%rowtype;
  seen_entry_teams uuid[] := array[]::uuid[];
  seen_match_ids uuid[] := array[]::uuid[];
  group_number numeric;
  seed_number numeric;
  changed integer;
  entries_changed boolean := false;
  entry_count integer;
  fill_count integer;
begin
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
     or p_target_stage_id is null
     or p_entries is null or pg_catalog.jsonb_typeof(p_entries) <> 'array'
     or p_fills is null or pg_catalog.jsonb_typeof(p_fills) <> 'array'
     or pg_catalog.octet_length(p_entries::text) > 8388608
     or pg_catalog.octet_length(p_fills::text) > 8388608 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  entry_count := pg_catalog.jsonb_array_length(p_entries);
  fill_count := pg_catalog.jsonb_array_length(p_fills);
  if entry_count < 2 or entry_count > 20000 or fill_count > 20000 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  select stage.division_id, stage.stage_order
  into target_division_id, target_stage_order
  from public.stages as stage
  where stage.id = p_target_stage_id
    and stage.tournament_id = p_tournament_id;
  if target_division_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;
  if target_stage_order <= 1 or not exists (
    select 1
    from public.stages as previous_stage
    where previous_stage.tournament_id = p_tournament_id
      and previous_stage.division_id = target_division_id
      and previous_stage.stage_order = target_stage_order - 1
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  -- Validate both closed payloads completely before the first DML. Slot fills
  -- belong to this target stage; that includes its later rounds, where legal
  -- bracket re-propagation can replace or clear unscored downstream slots.
  begin
    for entry_json in
      select item.value from pg_catalog.jsonb_array_elements(p_entries) as item(value)
    loop
      if pg_catalog.jsonb_typeof(entry_json) <> 'object'
         or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(entry_json)) <> 3
         or not (entry_json ?& array['team_id', 'group_no', 'seed_in_stage'])
         or pg_catalog.jsonb_typeof(entry_json -> 'team_id') <> 'string'
         or (entry_json ->> 'team_id') !~*
           '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or pg_catalog.jsonb_typeof(entry_json -> 'group_no') not in ('number', 'null')
         or pg_catalog.jsonb_typeof(entry_json -> 'seed_in_stage') not in ('number', 'null') then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;

      entry_team_id := (entry_json ->> 'team_id')::uuid;
      if entry_team_id = any(seen_entry_teams)
         or not exists (
           select 1 from public.teams as team
           where team.id = entry_team_id
             and team.tournament_id = p_tournament_id
             and team.division_id = target_division_id
         ) then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;
      seen_entry_teams := pg_catalog.array_append(seen_entry_teams, entry_team_id);

      if pg_catalog.jsonb_typeof(entry_json -> 'group_no') = 'number' then
        group_number := (entry_json ->> 'group_no')::numeric;
        if group_number <> pg_catalog.trunc(group_number)
           or group_number not between 1 and 2147483647 then
          return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
        end if;
      end if;
      if pg_catalog.jsonb_typeof(entry_json -> 'seed_in_stage') = 'number' then
        seed_number := (entry_json ->> 'seed_in_stage')::numeric;
        if seed_number <> pg_catalog.trunc(seed_number)
           or seed_number not between 1 and 2147483647 then
          return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
        end if;
      end if;
    end loop;

    with requested_entries as (
      select
        (item.value ->> 'team_id')::uuid as team_id,
        (item.value ->> 'group_no')::integer as group_no,
        (item.value ->> 'seed_in_stage')::integer as seed_in_stage
      from pg_catalog.jsonb_array_elements(p_entries) as item(value)
    ),
    current_entries as (
      select entry.team_id, entry.group_no, entry.seed_in_stage
      from public.stage_entries as entry
      where entry.tournament_id = p_tournament_id
        and entry.division_id = target_division_id
        and entry.stage_id = p_target_stage_id
    )
    select exists (
      (select * from current_entries except select * from requested_entries)
    ) or exists (
      (select * from requested_entries except select * from current_entries)
    )
    into entries_changed;

    if entries_changed and exists (
      select 1
      from public.matches as target_match
      where target_match.tournament_id = p_tournament_id
        and target_match.division_id = target_division_id
        and target_match.stage_id = p_target_stage_id
        and (target_match.score_a is not null
          or target_match.score_b is not null
          or target_match.end_scores is not null
          or target_match.status in (
            'playing'::public.match_status,
            'done'::public.match_status
          ))
    ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'blocked_dependency'
      );
    end if;

    for fill_json in
      select item.value from pg_catalog.jsonb_array_elements(p_fills) as item(value)
    loop
      if pg_catalog.jsonb_typeof(fill_json) <> 'object'
         or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(fill_json)) <> 3
         or not (fill_json ?& array['match_id', 'team_a_id', 'team_b_id'])
         or pg_catalog.jsonb_typeof(fill_json -> 'match_id') <> 'string'
         or (fill_json ->> 'match_id') !~*
           '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or pg_catalog.jsonb_typeof(fill_json -> 'team_a_id') not in ('string', 'null')
         or pg_catalog.jsonb_typeof(fill_json -> 'team_b_id') not in ('string', 'null')
         or (pg_catalog.jsonb_typeof(fill_json -> 'team_a_id') = 'string'
           and (fill_json ->> 'team_a_id') !~*
             '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
         or (pg_catalog.jsonb_typeof(fill_json -> 'team_b_id') = 'string'
           and (fill_json ->> 'team_b_id') !~*
             '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;

      match_id := (fill_json ->> 'match_id')::uuid;
      next_team_a_id := case when pg_catalog.jsonb_typeof(fill_json -> 'team_a_id') = 'null'
        then null else (fill_json ->> 'team_a_id')::uuid end;
      next_team_b_id := case when pg_catalog.jsonb_typeof(fill_json -> 'team_b_id') = 'null'
        then null else (fill_json ->> 'team_b_id')::uuid end;

      if match_id = any(seen_match_ids)
         or (next_team_a_id is not null and next_team_a_id = next_team_b_id)
         or not exists (
           select 1
           from public.matches as match
           join public.stages as stage
             on stage.id = match.stage_id
            and stage.tournament_id = match.tournament_id
            and stage.division_id = match.division_id
           where match.id = match_id
             and match.tournament_id = p_tournament_id
             and match.division_id = target_division_id
             and match.stage_id = p_target_stage_id
             and stage.id = p_target_stage_id
         ) then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;
      seen_match_ids := pg_catalog.array_append(seen_match_ids, match_id);

      if (next_team_a_id is not null and (
            not exists (
              select 1 from public.teams as team
              where team.id = next_team_a_id
                and team.tournament_id = p_tournament_id
                and team.division_id = target_division_id
            ) or not (next_team_a_id = any(seen_entry_teams))
          ))
         or (next_team_b_id is not null and (
            not exists (
              select 1 from public.teams as team
              where team.id = next_team_b_id
                and team.tournament_id = p_tournament_id
                and team.division_id = target_division_id
            ) or not (next_team_b_id = any(seen_entry_teams))
          )) then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;

      select match.*
      into match_row
      from public.matches as match
      where match.id = match_id
        and match.tournament_id = p_tournament_id
        and match.stage_id = p_target_stage_id
        and match.division_id = target_division_id;

      if not found then
        return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
      end if;
      if (match_row.team_a_id is distinct from next_team_a_id
          or match_row.team_b_id is distinct from next_team_b_id)
         and (match_row.score_a is not null
           or match_row.score_b is not null
           or match_row.end_scores is not null
           or match_row.status in ('playing'::public.match_status, 'done'::public.match_status)) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'blocked_dependency'
        );
      end if;
    end loop;

    -- A roster replacement cannot leave an old, non-member team in a match
    -- whose fill was omitted from the payload. Treat omitted fills as the
    -- current slot values and validate the complete effective target-stage
    -- bracket before either entries or matches are written.
    if exists (
      with effective_matches as (
        select
          case when submitted.value is null then target_match.team_a_id
            else (submitted.value ->> 'team_a_id')::uuid end as team_a_id,
          case when submitted.value is null then target_match.team_b_id
            else (submitted.value ->> 'team_b_id')::uuid end as team_b_id
        from public.matches as target_match
        left join lateral (
          select item.value
          from pg_catalog.jsonb_array_elements(p_fills) as item(value)
          where item.value ->> 'match_id' = target_match.id::text
        ) as submitted on true
        where target_match.tournament_id = p_tournament_id
          and target_match.division_id = target_division_id
          and target_match.stage_id = p_target_stage_id
      )
      select 1
      from effective_matches
      where (team_a_id is not null and not (team_a_id = any(seen_entry_teams)))
         or (team_b_id is not null and not (team_b_id = any(seen_entry_teams)))
    ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;
  exception when others then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end;

  if entries_changed then
    delete from public.stage_entries as entry
    where entry.tournament_id = p_tournament_id
      and entry.division_id = target_division_id
      and entry.stage_id = p_target_stage_id;

    insert into public.stage_entries (
      tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
    )
    select
      p_tournament_id,
      target_division_id,
      p_target_stage_id,
      (item.value ->> 'team_id')::uuid,
      (item.value ->> 'group_no')::integer,
      (item.value ->> 'seed_in_stage')::integer
    from pg_catalog.jsonb_array_elements(p_entries) as item(value);
  end if;

  for fill_json in
    select item.value from pg_catalog.jsonb_array_elements(p_fills) as item(value)
  loop
    match_id := (fill_json ->> 'match_id')::uuid;
    next_team_a_id := case when pg_catalog.jsonb_typeof(fill_json -> 'team_a_id') = 'null'
      then null else (fill_json ->> 'team_a_id')::uuid end;
    next_team_b_id := case when pg_catalog.jsonb_typeof(fill_json -> 'team_b_id') = 'null'
      then null else (fill_json ->> 'team_b_id')::uuid end;

    select match.*
    into match_row
    from public.matches as match
    where match.id = match_id
      and match.tournament_id = p_tournament_id
      and match.division_id = target_division_id
      and match.stage_id = p_target_stage_id;

    if match_row.team_a_id is distinct from next_team_a_id
       or match_row.team_b_id is distinct from next_team_b_id then
      update public.matches as match
      set team_a_id = next_team_a_id,
          team_b_id = next_team_b_id
      where match.id = match_id
        and match.tournament_id = p_tournament_id
        and match.stage_id = p_target_stage_id
        and match.division_id = target_division_id
        and match.team_a_id is not distinct from match_row.team_a_id
        and match.team_b_id is not distinct from match_row.team_b_id
        and match.score_a is null
        and match.score_b is null
        and match.end_scores is null
        and match.status = 'pending'::public.match_status;
      get diagnostics changed = row_count;
      if changed <> 1 then
        raise exception using errcode = '40001', message = 'apply_advancement_v1 match CAS failed';
      end if;
    end if;
  end loop;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001', message = 'apply_advancement_v1 revision invariant failed';
  end if;

  return pg_catalog.jsonb_build_object(
    'version', 1, 'ok', true, 'revision', next_revision
  );
end;
$$;

revoke all on function public.apply_advancement_v1(uuid, uuid, bigint, jsonb, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.apply_advancement_v1(uuid, uuid, bigint, jsonb, jsonb)
  to authenticated;


-- Existing SECURITY DEFINER RPCs keep their owner and ACL. The schedule
-- RPC is the approved exception: only SECURITY INVOKER -> DEFINER changes.


create or replace function public.persist_tournament_schedule(
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_payload jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  stage_json jsonb;
  match_json jsonb;
  entry_json jsonb;
  existing_match record;
  payload_match jsonb;
  v_stage_id uuid;
  v_division_id uuid;
  team_a_id uuid;
  team_b_id uuid;
  entry_team_id uuid;
  scheduled_at timestamptz;
  local_date date;
  local_minute integer;
  stage_index integer := 0;
  stage_count integer;
  match_count integer := 0;
  entry_count integer := 0;
  revision bigint;
  seen_stage_ids uuid[] := array[]::uuid[];
  seen_match_keys text[];
  seen_entry_ids uuid[];
  match_key text;
begin
  if not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;

  select tournament.schedule_revision
  into revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id
    and tournament.owner_id = (select auth.uid());

  if revision is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;

  if p_expected_revision is null or p_expected_revision <> revision then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_revision');
  end if;

  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    return pg_catalog.jsonb_build_object(
      'ok', false, 'code', 'tournament_published'
    );
  end if;

  if p_payload is null
    or pg_catalog.octet_length(p_payload::text) > 8388608
    or pg_catalog.jsonb_typeof(p_payload) <> 'object'
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  if (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_payload)) <> 2
    or not (p_payload ?& array['version', 'stages'])
    or pg_catalog.jsonb_typeof(p_payload -> 'version') <> 'number'
    or pg_catalog.jsonb_typeof(p_payload -> 'stages') <> 'array'
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  if (p_payload ->> 'version')::numeric <> 1
    or pg_catalog.jsonb_array_length(p_payload -> 'stages') > 256
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  select pg_catalog.count(*)::integer
  into stage_count
  from public.stages as stage
  where stage.tournament_id = p_tournament_id;

  if pg_catalog.jsonb_array_length(p_payload -> 'stages') <> stage_count
    or exists (
      select 1
      from public.stages as stage
      where stage.tournament_id = p_tournament_id
      group by stage.division_id
      having pg_catalog.min(stage.stage_order) <> 1
        or pg_catalog.max(stage.stage_order) <> pg_catalog.count(*)
        or pg_catalog.count(distinct stage.stage_order) <> pg_catalog.count(*)
    )
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  begin
    for stage_json in
      select value from pg_catalog.jsonb_array_elements(p_payload -> 'stages')
    loop
      stage_index := stage_index + 1;

      if pg_catalog.jsonb_typeof(stage_json) <> 'object'
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(stage_json)) <> 4
        or not (stage_json ?& array['stage_id', 'matches', 'replace_entries', 'entries'])
        or pg_catalog.jsonb_typeof(stage_json -> 'stage_id') <> 'string'
        or pg_catalog.jsonb_typeof(stage_json -> 'matches') <> 'array'
        or pg_catalog.jsonb_typeof(stage_json -> 'replace_entries') <> 'boolean'
        or pg_catalog.jsonb_typeof(stage_json -> 'entries') <> 'array'
      then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      v_stage_id := (stage_json ->> 'stage_id')::uuid;
      if v_stage_id = any(seen_stage_ids) then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
      seen_stage_ids := pg_catalog.array_append(seen_stage_ids, v_stage_id);

      select stage.division_id
      into v_division_id
      from public.stages as stage
      where stage.id = v_stage_id
        and stage.tournament_id = p_tournament_id;

      if v_division_id is null then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      match_count := match_count + pg_catalog.jsonb_array_length(stage_json -> 'matches');
      entry_count := entry_count + pg_catalog.jsonb_array_length(stage_json -> 'entries');
      if match_count > 20000 or entry_count > 20000 then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      seen_match_keys := array[]::text[];
      for match_json in
        select value from pg_catalog.jsonb_array_elements(stage_json -> 'matches')
      loop
        if pg_catalog.jsonb_typeof(match_json) <> 'object'
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(match_json)) <> 9
          or not (match_json ?& array[
            'match_key', 'round_no', 'group_no', 'team_a_id', 'team_b_id',
            'court_no', 'scheduled_at', 'exact_time', 'conditional'
          ])
          or pg_catalog.jsonb_typeof(match_json -> 'match_key') <> 'string'
          or pg_catalog.length(match_json ->> 'match_key') not between 1 and 128
          or pg_catalog.jsonb_typeof(match_json -> 'round_no') <> 'number'
          or (match_json ->> 'round_no')::numeric <> pg_catalog.trunc((match_json ->> 'round_no')::numeric)
          or (match_json ->> 'round_no')::numeric not between 1 and 2147483647
          or pg_catalog.jsonb_typeof(match_json -> 'group_no') not in ('number', 'null')
          or pg_catalog.jsonb_typeof(match_json -> 'team_a_id') not in ('string', 'null')
          or pg_catalog.jsonb_typeof(match_json -> 'team_b_id') not in ('string', 'null')
          or pg_catalog.jsonb_typeof(match_json -> 'court_no') not in ('number', 'null')
          or pg_catalog.jsonb_typeof(match_json -> 'scheduled_at') not in ('string', 'null')
          or pg_catalog.jsonb_typeof(match_json -> 'exact_time') <> 'boolean'
          or pg_catalog.jsonb_typeof(match_json -> 'conditional') <> 'boolean'
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;

        match_key := match_json ->> 'match_key';
        if match_key = any(seen_match_keys) then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
        seen_match_keys := pg_catalog.array_append(seen_match_keys, match_key);

        if pg_catalog.jsonb_typeof(match_json -> 'group_no') = 'number'
          and (
            (match_json ->> 'group_no')::numeric <> pg_catalog.trunc((match_json ->> 'group_no')::numeric)
            or (match_json ->> 'group_no')::numeric not between 1 and 2147483647
          )
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;

        if pg_catalog.jsonb_typeof(match_json -> 'court_no') = 'number'
          and (
            (match_json ->> 'court_no')::numeric <> pg_catalog.trunc((match_json ->> 'court_no')::numeric)
            or (match_json ->> 'court_no')::numeric not between 1 and 2147483647
          )
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;

        team_a_id := case
          when pg_catalog.jsonb_typeof(match_json -> 'team_a_id') = 'null' then null
          else (match_json ->> 'team_a_id')::uuid
        end;
        team_b_id := case
          when pg_catalog.jsonb_typeof(match_json -> 'team_b_id') = 'null' then null
          else (match_json ->> 'team_b_id')::uuid
        end;

        if team_a_id is not null and not exists (
          select 1 from public.teams as team
          where team.id = team_a_id
            and team.tournament_id = p_tournament_id
            and team.division_id = v_division_id
        ) then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
        if team_b_id is not null and not exists (
          select 1 from public.teams as team
          where team.id = team_b_id
            and team.tournament_id = p_tournament_id
            and team.division_id = v_division_id
        ) then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
        if team_a_id is not null and team_a_id = team_b_id then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;

        if pg_catalog.jsonb_typeof(match_json -> 'court_no') = 'number'
          and not exists (
            select 1 from public.division_courts as allocation
            where allocation.tournament_id = p_tournament_id
              and allocation.division_id = v_division_id
              and allocation.court_no = (match_json ->> 'court_no')::integer
          )
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;

        if pg_catalog.jsonb_typeof(match_json -> 'scheduled_at') = 'string' then
          if (match_json ->> 'scheduled_at') !~
            '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$'
          then
            return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
          end if;

          scheduled_at := (match_json ->> 'scheduled_at')::timestamptz;
          if not pg_catalog.isfinite(scheduled_at)
            or pg_catalog.date_trunc('minute', scheduled_at) <> scheduled_at
          then
            return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
          end if;

          local_date := (scheduled_at at time zone 'Asia/Taipei')::date;
          local_minute :=
            extract(hour from (scheduled_at at time zone 'Asia/Taipei'))::integer * 60
            + extract(minute from (scheduled_at at time zone 'Asia/Taipei'))::integer;

          if not exists (
            select 1
            from public.division_days as allocation
            join public.event_days as event_day
              on event_day.id = allocation.event_day_id
             and event_day.tournament_id = allocation.tournament_id
            where allocation.tournament_id = p_tournament_id
              and allocation.division_id = v_division_id
              and event_day.day_date = local_date
              and local_minute >= coalesce(allocation.start_minute, event_day.start_minute)
              and local_minute < coalesce(allocation.end_minute, event_day.end_minute)
          ) then
            return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
          end if;
        end if;
      end loop;

      if not (stage_json ->> 'replace_entries')::boolean
        and pg_catalog.jsonb_array_length(stage_json -> 'entries') <> 0
      then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;

      seen_entry_ids := array[]::uuid[];
      for entry_json in
        select value from pg_catalog.jsonb_array_elements(stage_json -> 'entries')
      loop
        if pg_catalog.jsonb_typeof(entry_json) <> 'object'
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(entry_json)) <> 3
          or not (entry_json ?& array['team_id', 'group_no', 'seed_in_stage'])
          or pg_catalog.jsonb_typeof(entry_json -> 'team_id') <> 'string'
          or pg_catalog.jsonb_typeof(entry_json -> 'group_no') not in ('number', 'null')
          or pg_catalog.jsonb_typeof(entry_json -> 'seed_in_stage') not in ('number', 'null')
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;

        entry_team_id := (entry_json ->> 'team_id')::uuid;
        if entry_team_id = any(seen_entry_ids) or not exists (
          select 1 from public.teams as team
          where team.id = entry_team_id
            and team.tournament_id = p_tournament_id
            and team.division_id = v_division_id
        ) then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
        seen_entry_ids := pg_catalog.array_append(seen_entry_ids, entry_team_id);

        if pg_catalog.jsonb_typeof(entry_json -> 'group_no') = 'number'
          and (
            (entry_json ->> 'group_no')::numeric <> pg_catalog.trunc((entry_json ->> 'group_no')::numeric)
            or (entry_json ->> 'group_no')::numeric not between 1 and 2147483647
          )
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
        if pg_catalog.jsonb_typeof(entry_json -> 'seed_in_stage') = 'number'
          and (
            (entry_json ->> 'seed_in_stage')::numeric <> pg_catalog.trunc((entry_json ->> 'seed_in_stage')::numeric)
            or (entry_json ->> 'seed_in_stage')::numeric not between 1 and 2147483647
          )
        then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
        end if;
      end loop;
    end loop;
  exception when others then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end;

  if exists (
    select 1 from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.status = 'playing'::public.match_status
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'playing_matches');
  end if;

  for existing_match in
    select match.stage_id, match.match_key, match.team_a_id, match.team_b_id
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and (
        match.score_a is not null
        or match.score_b is not null
        -- Per-end input can exist before aggregate scores/status are committed.
        -- It is result data and receives the same participant protection.
        or match.end_scores is not null
        or match.status = 'done'::public.match_status
      )
  loop
    select candidate.value
    into payload_match
    from pg_catalog.jsonb_array_elements(p_payload -> 'stages') as stage(value)
    cross join lateral pg_catalog.jsonb_array_elements(stage.value -> 'matches') as candidate(value)
    where (stage.value ->> 'stage_id')::uuid = existing_match.stage_id
      and candidate.value ->> 'match_key' = existing_match.match_key
    limit 1;

    if payload_match is null then
      return pg_catalog.jsonb_build_object('ok', false, 'code', 'scored_match_removed');
    end if;

    if (payload_match ->> 'team_a_id') is not null
      and (payload_match ->> 'team_a_id')::uuid is distinct from existing_match.team_a_id
    then
      return pg_catalog.jsonb_build_object('ok', false, 'code', 'scored_match_teams_changed');
    end if;
    if (payload_match ->> 'team_b_id') is not null
      and (payload_match ->> 'team_b_id')::uuid is distinct from existing_match.team_b_id
    then
      return pg_catalog.jsonb_build_object('ok', false, 'code', 'scored_match_teams_changed');
    end if;
  end loop;

  for stage_json in
    select value from pg_catalog.jsonb_array_elements(p_payload -> 'stages')
  loop
    v_stage_id := (stage_json ->> 'stage_id')::uuid;
    select stage.division_id into v_division_id
    from public.stages as stage where stage.id = v_stage_id;

    delete from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.stage_id = v_stage_id
      and match.score_a is null
      and match.score_b is null
      and match.end_scores is null
      and match.status <> 'done'::public.match_status
      and not exists (
        select 1
        from pg_catalog.jsonb_array_elements(stage_json -> 'matches') as wanted(value)
        where wanted.value ->> 'match_key' = match.match_key
      );

    insert into public.matches (
      tournament_id, division_id, stage_id, match_key, round_no, group_no,
      team_a_id, team_b_id, court_no, scheduled_at, exact_time, conditional
    )
    select
      p_tournament_id,
      v_division_id,
      v_stage_id,
      item.value ->> 'match_key',
      (item.value ->> 'round_no')::integer,
      (item.value ->> 'group_no')::integer,
      (item.value ->> 'team_a_id')::uuid,
      (item.value ->> 'team_b_id')::uuid,
      (item.value ->> 'court_no')::integer,
      (item.value ->> 'scheduled_at')::timestamptz,
      (item.value ->> 'exact_time')::boolean,
      (item.value ->> 'conditional')::boolean
    from pg_catalog.jsonb_array_elements(stage_json -> 'matches') as item(value)
    on conflict on constraint matches_stage_id_match_key_key do update
    set round_no = excluded.round_no,
        group_no = excluded.group_no,
        team_a_id = case
          when excluded.team_a_id is null then matches.team_a_id
          else excluded.team_a_id
        end,
        team_b_id = case
          when excluded.team_b_id is null then matches.team_b_id
          else excluded.team_b_id
        end,
        court_no = excluded.court_no,
        scheduled_at = excluded.scheduled_at,
        exact_time = excluded.exact_time,
        conditional = excluded.conditional;

    if (stage_json ->> 'replace_entries')::boolean then
      delete from public.stage_entries as entry
      where entry.tournament_id = p_tournament_id
        and entry.stage_id = v_stage_id;

      insert into public.stage_entries (
        tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
      )
      select
        p_tournament_id,
        v_division_id,
        v_stage_id,
        (item.value ->> 'team_id')::uuid,
        (item.value ->> 'group_no')::integer,
        (item.value ->> 'seed_in_stage')::integer
      from pg_catalog.jsonb_array_elements(stage_json -> 'entries') as item(value);
    end if;
  end loop;

  -- A valid empty replacement still consumes the expected revision. Non-empty
  -- writes have already marked the transaction, so the helper only returns the
  -- revision in that case; its definer privilege is needed only for the empty
  -- path now that authenticated cannot update this column directly.
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'revision', revision,
    'match_count', match_count,
    'entry_count', entry_count
  );
end;
$$;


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

  court_count := pg_catalog.cardinality(p_court_ids);
  day_count := pg_catalog.jsonb_array_length(p_day_windows);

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
      if event_day_id = any(seen_days) then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
      seen_days := pg_catalog.array_append(seen_days, event_day_id);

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
  exception when others then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end;

  -- Resource allocation changes invalidate the tournament-wide placement: all
  -- divisions share the same court pool. Refuse before any mutation if a row
  -- is live or carries a result; a resource edit must never erase operational
  -- state or a score.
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

  select pg_catalog.count(*) into cleared_match_count
  from public.matches as match
  where match.tournament_id = p_tournament_id;

  delete from public.matches as match
  where match.tournament_id = p_tournament_id;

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

  insert into public.division_days (
    tournament_id, division_id, event_day_id, start_minute, end_minute
  )
  select
    p_tournament_id,
    p_division_id,
    (item.value ->> 'event_day_id')::uuid,
    (item.value ->> 'start_minute')::integer,
    (item.value ->> 'end_minute')::integer
  from pg_catalog.jsonb_array_elements(p_day_windows) as item(value);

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


create or replace function public.edit_event_day(
  p_tournament_id uuid,
  p_event_day_id uuid,
  p_expected_revision bigint,
  p_start_minute integer,
  p_end_minute integer,
  p_breaks jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  revision bigint;
  current_start integer;
  current_end integer;
  current_breaks jsonb;
  normalized_breaks jsonb := '[]'::jsonb;
  normalized_current_breaks jsonb := '[]'::jsonb;
  break_json jsonb;
  previous_end integer;
  break_start integer;
  break_duration integer;
  existing_valid boolean := true;
  cleared_match_count integer;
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

  if p_start_minute is null or p_start_minute not between 0 and 1439
    or p_end_minute is null or p_end_minute not between 1 and 1440
    or p_end_minute <= p_start_minute
    or p_breaks is null or pg_catalog.jsonb_typeof(p_breaks) <> 'array'
    or pg_catalog.jsonb_array_length(p_breaks) > 16
    or pg_catalog.octet_length(p_breaks::text) > 65536
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  begin
    for break_json in select value from pg_catalog.jsonb_array_elements(p_breaks)
    loop
      if pg_catalog.jsonb_typeof(break_json) <> 'object'
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(break_json)) <> 3
        or not (break_json ?& array['start_minute', 'duration_minutes', 'label'])
        or pg_catalog.jsonb_typeof(break_json -> 'start_minute') <> 'number'
        or pg_catalog.jsonb_typeof(break_json -> 'duration_minutes') <> 'number'
        or pg_catalog.jsonb_typeof(break_json -> 'label') <> 'string'
        or pg_catalog.char_length(break_json ->> 'label') > 40
        or (break_json ->> 'start_minute')::numeric
          <> pg_catalog.trunc((break_json ->> 'start_minute')::numeric)
        or (break_json ->> 'duration_minutes')::numeric
          <> pg_catalog.trunc((break_json ->> 'duration_minutes')::numeric)
        or (break_json ->> 'start_minute')::numeric not between 0 and 1439
        or (break_json ->> 'duration_minutes')::numeric not between 5 and 240
      then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
    end loop;

    previous_end := null;
    for break_json in
      select value
      from pg_catalog.jsonb_array_elements(p_breaks)
      order by (value ->> 'start_minute')::integer,
        (value ->> 'duration_minutes')::integer,
        value ->> 'label'
    loop
      break_start := (break_json ->> 'start_minute')::integer;
      break_duration := (break_json ->> 'duration_minutes')::integer;
      if break_start < p_start_minute
        or break_start + break_duration > p_end_minute
        or (previous_end is not null and break_start < previous_end)
      then
        return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
      end if;
      normalized_breaks := normalized_breaks || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'startMinute', break_start,
          'durationMinutes', break_duration,
          'label', break_json ->> 'label'
        )
      );
      previous_end := break_start + break_duration;
    end loop;
  exception when others then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end;

  select event_day.start_minute, event_day.end_minute, event_day.breaks
  into current_start, current_end, current_breaks
  from public.event_days as event_day
  where event_day.id = p_event_day_id
    and event_day.tournament_id = p_tournament_id;
  if current_start is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  if exists (
    select 1
    from public.division_days as allocation
    where allocation.tournament_id = p_tournament_id
      and allocation.event_day_id = p_event_day_id
      and (
        coalesce(allocation.start_minute, p_start_minute) < p_start_minute
        or coalesce(allocation.end_minute, p_end_minute) > p_end_minute
        or coalesce(allocation.end_minute, p_end_minute)
          <= coalesce(allocation.start_minute, p_start_minute)
      )
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'division_window_conflict');
  end if;

  begin
    if current_breaks is null or pg_catalog.jsonb_typeof(current_breaks) <> 'array'
      or pg_catalog.jsonb_array_length(current_breaks) > 16
    then
      existing_valid := false;
    else
      previous_end := null;
      for break_json in
        select value
        from pg_catalog.jsonb_array_elements(current_breaks)
        order by (value ->> 'startMinute')::integer,
          (value ->> 'durationMinutes')::integer,
          value ->> 'label'
      loop
        if pg_catalog.jsonb_typeof(break_json) <> 'object'
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(break_json)) <> 3
          or not (break_json ?& array['startMinute', 'durationMinutes', 'label'])
          or pg_catalog.jsonb_typeof(break_json -> 'startMinute') <> 'number'
          or pg_catalog.jsonb_typeof(break_json -> 'durationMinutes') <> 'number'
          or pg_catalog.jsonb_typeof(break_json -> 'label') <> 'string'
          or pg_catalog.char_length(break_json ->> 'label') > 40
          or (break_json ->> 'startMinute')::numeric
            <> pg_catalog.trunc((break_json ->> 'startMinute')::numeric)
          or (break_json ->> 'durationMinutes')::numeric
            <> pg_catalog.trunc((break_json ->> 'durationMinutes')::numeric)
          or (break_json ->> 'durationMinutes')::numeric not between 5 and 240
        then
          existing_valid := false;
          exit;
        end if;
        break_start := (break_json ->> 'startMinute')::integer;
        break_duration := (break_json ->> 'durationMinutes')::integer;
        if break_start < current_start
          or break_start + break_duration > current_end
          or (previous_end is not null and break_start < previous_end)
        then
          existing_valid := false;
          exit;
        end if;
        normalized_current_breaks := normalized_current_breaks || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'startMinute', break_start,
            'durationMinutes', break_duration,
            'label', break_json ->> 'label'
          )
        );
        previous_end := break_start + break_duration;
      end loop;
    end if;
  exception when others then
    existing_valid := false;
  end;

  if current_start = p_start_minute and current_end = p_end_minute
    and existing_valid and normalized_current_breaks = normalized_breaks
  then
    return pg_catalog.jsonb_build_object(
      'ok', true, 'revision', revision, 'cleared_match_count', 0
    );
  end if;

  if exists (
    select 1 from public.matches as match
    where match.tournament_id = p_tournament_id and match.status = 'playing'
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'playing_matches');
  end if;
  if exists (
    select 1 from public.matches as match
    where match.tournament_id = p_tournament_id
      and (match.score_a is not null or match.score_b is not null
        or match.end_scores is not null or match.status = 'done')
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'scored_schedule_exists');
  end if;

  select pg_catalog.count(*)::integer into cleared_match_count
  from public.matches as match where match.tournament_id = p_tournament_id;
  delete from public.matches as match where match.tournament_id = p_tournament_id;
  update public.event_days as event_day
  set start_minute = p_start_minute,
      end_minute = p_end_minute,
      breaks = normalized_breaks
  where event_day.id = p_event_day_id
    and event_day.tournament_id = p_tournament_id;
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  return pg_catalog.jsonb_build_object(
    'ok', true, 'revision', revision, 'cleared_match_count', cleared_match_count
  );
end;
$$;


create or replace function public.delete_last_event_day(
  p_tournament_id uuid,
  p_event_day_id uuid,
  p_expected_revision bigint
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  revision bigint;
  deleted_day_order integer;
  highest_day_order integer;
  cleared_match_count integer;
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner'); end if;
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
  select tournament.schedule_revision into revision from public.tournaments as tournament
  where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid());
  if revision is null then return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner'); end if;
  if p_expected_revision is null or p_expected_revision <> revision then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_revision');
  end if;
  select event_day.day_order into deleted_day_order from public.event_days as event_day
  where event_day.id = p_event_day_id and event_day.tournament_id = p_tournament_id;
  if deleted_day_order is null then return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload'); end if;
  select pg_catalog.max(event_day.day_order) into highest_day_order
  from public.event_days as event_day where event_day.tournament_id = p_tournament_id;
  if deleted_day_order <> highest_day_order then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_last_day');
  end if;
  if exists (select 1 from public.matches as match where match.tournament_id = p_tournament_id and match.status = 'playing') then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'playing_matches');
  end if;
  if exists (select 1 from public.matches as match where match.tournament_id = p_tournament_id
    and (match.score_a is not null or match.score_b is not null or match.end_scores is not null or match.status = 'done')) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'scored_schedule_exists');
  end if;
  select pg_catalog.count(*)::integer into cleared_match_count from public.matches as match
  where match.tournament_id = p_tournament_id;
  delete from public.matches as match where match.tournament_id = p_tournament_id;
  delete from public.event_days as event_day where event_day.id = p_event_day_id
    and event_day.tournament_id = p_tournament_id;
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  return pg_catalog.jsonb_build_object('ok', true, 'revision', revision,
    'cleared_match_count', cleared_match_count, 'deleted_day_order', deleted_day_order);
end;
$$;


create or replace function public.delete_court(
  p_tournament_id uuid,
  p_court_id uuid,
  p_expected_revision bigint
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  revision bigint;
  deleted_court_no integer;
  max_court_no integer;
  parking_offset integer;
  cleared_match_count integer;
begin
  if (select auth.uid()) is null or not exists (select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid())) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner'); end if;

  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    raise exception using errcode = '55000', message = 'tournament_published';
  end if;
  select tournament.schedule_revision into revision from public.tournaments as tournament
  where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid());
  if revision is null then return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner'); end if;
  if p_expected_revision is null or p_expected_revision <> revision then return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_revision'); end if;
  select court.court_no into deleted_court_no from public.courts as court
  where court.id = p_court_id and court.tournament_id = p_tournament_id;
  if deleted_court_no is null then return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload'); end if;
  select coalesce(pg_catalog.max(court.court_no), 0) into max_court_no
  from public.courts as court where court.tournament_id = p_tournament_id;
  if max_court_no > 1073741823 then return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload'); end if;
  parking_offset := max_court_no + 1;
  if exists (select 1 from public.matches as match where match.tournament_id = p_tournament_id and match.status = 'playing') then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'playing_matches');
  end if;
  if exists (select 1 from public.matches as match where match.tournament_id = p_tournament_id
    and (match.score_a is not null or match.score_b is not null or match.end_scores is not null or match.status = 'done')) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'scored_schedule_exists');
  end if;
  select pg_catalog.count(*)::integer into cleared_match_count from public.matches as match where match.tournament_id = p_tournament_id;
  delete from public.matches as match where match.tournament_id = p_tournament_id;
  delete from public.courts as court where court.id = p_court_id and court.tournament_id = p_tournament_id;
  update public.courts as court set court_no = court.court_no + parking_offset
  where court.tournament_id = p_tournament_id and court.court_no > deleted_court_no;
  update public.courts as court set court_no = court.court_no - parking_offset - 1
  where court.tournament_id = p_tournament_id and court.court_no > parking_offset;
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  return pg_catalog.jsonb_build_object('ok', true, 'revision', revision,
    'cleared_match_count', cleared_match_count, 'deleted_court_no', deleted_court_no);
end;
$$;


create or replace function public.reorder_division(
  p_tournament_id uuid,
  p_division_id uuid,
  p_expected_revision bigint,
  p_direction text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  revision bigint;
  target_order integer;
  neighbor_id uuid;
  neighbor_order integer;
  max_order integer;
  parking_order integer;
  cleared_match_count integer;
begin
  if (select auth.uid()) is null or not exists (select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid())) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner'); end if;

  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    raise exception using errcode = '55000', message = 'tournament_published';
  end if;
  select tournament.schedule_revision into revision from public.tournaments as tournament
  where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid());
  if revision is null then return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner'); end if;
  if p_expected_revision is null or p_expected_revision <> revision then return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_revision'); end if;
  if p_direction is null or p_direction not in ('up', 'down') then return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload'); end if;
  select division.division_order into target_order from public.divisions as division
  where division.id = p_division_id and division.tournament_id = p_tournament_id;
  if target_order is null then return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload'); end if;
  if p_direction = 'up' then
    select division.id, division.division_order into neighbor_id, neighbor_order
    from public.divisions as division where division.tournament_id = p_tournament_id
      and division.division_order < target_order order by division.division_order desc limit 1;
  else
    select division.id, division.division_order into neighbor_id, neighbor_order
    from public.divisions as division where division.tournament_id = p_tournament_id
      and division.division_order > target_order order by division.division_order asc limit 1;
  end if;
  if neighbor_id is null then return pg_catalog.jsonb_build_object('ok', false, 'code', 'order_boundary'); end if;
  select pg_catalog.max(division.division_order) into max_order
  from public.divisions as division where division.tournament_id = p_tournament_id;
  if max_order = 2147483647 then return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload'); end if;
  parking_order := max_order + 1;
  if exists (select 1 from public.matches as match where match.tournament_id = p_tournament_id and match.status = 'playing') then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'playing_matches');
  end if;
  if exists (select 1 from public.matches as match where match.tournament_id = p_tournament_id
    and (match.score_a is not null or match.score_b is not null or match.end_scores is not null or match.status = 'done')) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'scored_schedule_exists');
  end if;
  select pg_catalog.count(*)::integer into cleared_match_count from public.matches as match where match.tournament_id = p_tournament_id;
  delete from public.matches as match where match.tournament_id = p_tournament_id;
  update public.divisions as division set division_order = parking_order where division.id = p_division_id and division.tournament_id = p_tournament_id;
  update public.divisions as division set division_order = target_order where division.id = neighbor_id and division.tournament_id = p_tournament_id;
  update public.divisions as division set division_order = neighbor_order where division.id = p_division_id and division.tournament_id = p_tournament_id;
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  return pg_catalog.jsonb_build_object('ok', true, 'revision', revision,
    'cleared_match_count', cleared_match_count, 'new_order', neighbor_order);
end;
$$;


create or replace function public.delete_division(
  p_tournament_id uuid,
  p_division_id uuid,
  p_expected_revision bigint,
  p_confirmation_name text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  revision bigint;
  current_name text;
  deleted_order integer;
  deleted_team_count integer;
  deleted_stage_count integer;
  deleted_match_count integer;
begin
  if (select auth.uid()) is null or not exists (select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid())) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner'); end if;

  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    raise exception using errcode = '55000', message = 'tournament_published';
  end if;
  select tournament.schedule_revision into revision from public.tournaments as tournament
  where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid());
  if revision is null then return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner'); end if;
  if p_expected_revision is null or p_expected_revision <> revision then return pg_catalog.jsonb_build_object('ok', false, 'code', 'stale_revision'); end if;
  select division.name, division.division_order into current_name, deleted_order from public.divisions as division
  where division.id = p_division_id and division.tournament_id = p_tournament_id;
  if current_name is null then return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload'); end if;
  if p_confirmation_name is null or p_confirmation_name <> current_name then return pg_catalog.jsonb_build_object('ok', false, 'code', 'confirmation_mismatch'); end if;
  if exists (select 1 from public.matches as match where match.tournament_id = p_tournament_id
    and match.division_id = p_division_id and match.status = 'playing') then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'playing_matches');
  end if;
  if exists (select 1 from public.matches as match where match.tournament_id = p_tournament_id
    and match.division_id = p_division_id and (match.score_a is not null or match.score_b is not null
      or match.end_scores is not null or match.status = 'done')) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'scored_schedule_exists');
  end if;
  select pg_catalog.count(*)::integer into deleted_team_count from public.teams as team
  where team.tournament_id = p_tournament_id and team.division_id = p_division_id;
  select pg_catalog.count(*)::integer into deleted_stage_count from public.stages as stage
  where stage.tournament_id = p_tournament_id and stage.division_id = p_division_id;
  select pg_catalog.count(*)::integer into deleted_match_count from public.matches as match
  where match.tournament_id = p_tournament_id and match.division_id = p_division_id;
  delete from public.divisions as division where division.id = p_division_id and division.tournament_id = p_tournament_id;
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  return pg_catalog.jsonb_build_object('ok', true, 'revision', revision, 'deleted_order', deleted_order,
    'deleted_team_count', deleted_team_count, 'deleted_stage_count', deleted_stage_count,
    'deleted_match_count', deleted_match_count);
end;
$$;


create or replace function public.replace_division_stage_plan_v1(
  p_tournament_id uuid,
  p_division_id uuid,
  p_expected_revision bigint,
  p_payload jsonb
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
  stage_count integer;
  item jsonb;
  config jsonb;
  time_config jsonb;
  format_value text;
  time_mode text;
  existing_stage_id uuid;
  existing_stage_ids uuid[] := array[]::uuid[];
  item_index integer := 0;
  max_stage_order integer;
  parking_offset integer;
begin
  -- Reject before blocking on another tenant's advisory lock.
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_owner'
    );
  end if;

  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    raise exception using errcode = '55000', message = 'tournament_published';
  end if;

  if not exists (
    select 1
    from public.divisions as division
    where division.id = p_division_id
      and division.tournament_id = p_tournament_id
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'wrong_division'
    );
  end if;

  select tournament.schedule_revision
  into current_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id
    and tournament.owner_id = (select auth.uid());

  if p_expected_revision is null
     or current_revision is null
     or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stale_revision'
    );
  end if;

  -- Match the server wire parser's 64 KiB / 16-stage bounds.  Check bytes
  -- before walking JSON so hostile payload cost is bounded.
  if p_payload is null
     or pg_catalog.octet_length(p_payload::text) > 65536
     or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  if not (p_payload ?& array['version', 'stages'])
     or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_payload)) <> 2
     or not private.stage_plan_json_integer_v1(p_payload -> 'version', 1, 1)
     or pg_catalog.jsonb_typeof(p_payload -> 'stages') <> 'array' then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  stage_count := pg_catalog.jsonb_array_length(p_payload -> 'stages');
  if stage_count < 1 or stage_count > 16 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  -- Validate the closed payload contract before any write.  Config values are
  -- already domain-validated by the server, but SQL still requires canonical
  -- storage shape, exact fields, matching formats, and bounded scalar values.
  for item in
    select value
    from pg_catalog.jsonb_array_elements(p_payload -> 'stages')
  loop
    item_index := item_index + 1;

    if pg_catalog.jsonb_typeof(item) <> 'object' then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if not (item ?& array['existing_stage_id', 'name', 'format', 'config'])
       or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(item)) <> 4
       or pg_catalog.jsonb_typeof(item -> 'name') <> 'string'
       or pg_catalog.length(pg_catalog.btrim(item ->> 'name')) < 1
       or pg_catalog.length(item ->> 'name') > 80
       or pg_catalog.jsonb_typeof(item -> 'format') <> 'string'
       or item ->> 'format' not in (
         'round_robin', 'swiss', 'single_elim', 'double_elim'
       )
       or pg_catalog.jsonb_typeof(item -> 'config') <> 'object' then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    format_value := item ->> 'format';
    config := item -> 'config';

    if not (config ?& array['format', 'pointsToWin', 'time', 'advanceCount'])
       or pg_catalog.jsonb_typeof(config -> 'format') <> 'string'
       or config ->> 'format' <> format_value
       or not private.stage_plan_json_integer_v1(config -> 'pointsToWin', 1, 99)
       or pg_catalog.jsonb_typeof(config -> 'time') <> 'object'
       or not (config -> 'time' ?& array['mode', 'bufferMinutes'])
       or not private.stage_plan_json_integer_v1(
         config -> 'time' -> 'bufferMinutes', 0, 120
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    -- Canonical config keys are format-specific and closed.
    if (format_value = 'round_robin' and (
          not (config ? 'groupCount')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config)) <> 5
          or not private.stage_plan_json_integer_v1(config -> 'groupCount', 1, 32)
       ))
       or (format_value = 'swiss' and (
          not (config ? 'roundCount')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config)) <> 5
          or not private.stage_plan_json_integer_v1(config -> 'roundCount', 1, 32)
       ))
       or (format_value = 'single_elim' and (
          not (config ? 'placementScope')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config)) <> 5
          or not private.stage_plan_json_integer_v1(config -> 'placementScope', 2, 8)
          or config ->> 'placementScope' not in ('2', '4', '8')
       ))
       or (format_value = 'double_elim' and (
          not (config ?& array['grandFinal', 'placementScope'])
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config)) <> 6
          or pg_catalog.jsonb_typeof(config -> 'grandFinal') <> 'string'
          or config ->> 'grandFinal' not in ('none', 'single', 'reset')
          or not private.stage_plan_json_integer_v1(config -> 'placementScope', 2, 8)
          or config ->> 'placementScope' not in ('2', '4', '8')
       )) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if config -> 'advanceCount' <> 'null'::jsonb
       and not private.stage_plan_json_integer_v1(
         config -> 'advanceCount', 2, 200
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if (item_index = stage_count and config -> 'advanceCount' <> 'null'::jsonb)
       or (item_index < stage_count and config -> 'advanceCount' = 'null'::jsonb)
       or (
         format_value in ('single_elim', 'double_elim')
         and config -> 'advanceCount' <> 'null'::jsonb
         and (config ->> 'advanceCount')::integer
             > (config ->> 'placementScope')::integer
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    time_config := config -> 'time';
    if pg_catalog.jsonb_typeof(time_config -> 'mode') <> 'string'
       or time_config ->> 'mode' not in ('timed', 'ends', 'open') then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    time_mode := time_config ->> 'mode';
    if (time_mode in ('timed', 'open') and (
          not (time_config ? 'minutes')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(time_config)) <> 3
          or not private.stage_plan_json_integer_v1(time_config -> 'minutes', 1, 600)
       ))
       or (time_mode = 'ends' and (
          not (time_config ?& array['endsLimit', 'minutesPerEnd'])
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(time_config)) <> 4
          or not private.stage_plan_json_integer_v1(time_config -> 'endsLimit', 1, 21)
          or not private.stage_plan_json_integer_v1(
            time_config -> 'minutesPerEnd', 1, 60
          )
       )) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if item -> 'existing_stage_id' <> 'null'::jsonb then
      if pg_catalog.jsonb_typeof(item -> 'existing_stage_id') <> 'string'
         or item ->> 'existing_stage_id' !~*
           '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      existing_stage_id := (item ->> 'existing_stage_id')::uuid;
      if existing_stage_id = any(existing_stage_ids) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      existing_stage_ids := pg_catalog.array_append(
        existing_stage_ids, existing_stage_id
      );

      if not exists (
        select 1
        from public.stages as stage
        where stage.id = existing_stage_id
          and stage.division_id = p_division_id
          and stage.tournament_id = p_tournament_id
      ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'wrong_division'
        );
      end if;
    end if;
  end loop;

  -- This check is intentionally division-wide and precedes every delete.  It
  -- prevents an omitted stage from silently cascading away scheduled rows.
  if exists (
    select 1
    from public.matches as match
    where match.division_id = p_division_id
      and match.tournament_id = p_tournament_id
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'existing_matches'
    );
  end if;

  select coalesce(pg_catalog.max(stage.stage_order), 0)
  into max_stage_order
  from public.stages as stage
  where stage.division_id = p_division_id;

  if max_stage_order > 1073741815 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;
  parking_offset := max_stage_order + 17;

  delete from public.stages as stage
  where stage.division_id = p_division_id
    and stage.tournament_id = p_tournament_id
    and not (stage.id = any(existing_stage_ids));

  update public.stages as stage
  set stage_order = stage.stage_order + parking_offset
  where stage.division_id = p_division_id
    and stage.tournament_id = p_tournament_id;

  item_index := 0;
  for item in
    select value
    from pg_catalog.jsonb_array_elements(p_payload -> 'stages')
  loop
    item_index := item_index + 1;
    format_value := item ->> 'format';

    if item -> 'existing_stage_id' = 'null'::jsonb then
      insert into public.stages (
        tournament_id, division_id, stage_order, name, format, config
      ) values (
        p_tournament_id,
        p_division_id,
        item_index,
        item ->> 'name',
        format_value::public.stage_format,
        item -> 'config'
      );
    else
      existing_stage_id := (item ->> 'existing_stage_id')::uuid;
      update public.stages as stage
      set stage_order = item_index,
          name = item ->> 'name',
          format = format_value::public.stage_format,
          config = item -> 'config'
      where stage.id = existing_stage_id
        and stage.division_id = p_division_id
        and stage.tournament_id = p_tournament_id;
    end if;
  end loop;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'code', 'applied',
    'revision', next_revision,
    'stage_count', stage_count
  );
end;
$$;


create or replace function public.preview_stage_structure_change(
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  current_revision bigint;
  target_stage_id uuid;
  target_stage_order integer;
  affected_stage_ids uuid[];
  affected_stages jsonb;
  clear_match_count bigint;
  blocked_match_keys jsonb;
  blocked_count bigint;
  started_count bigint;
begin
  -- Reject unauthorized callers before they can wait behind another owner's lock.
  if (select auth.uid()) is null or not exists (
    select 1
    from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'tournament_published'
    );
  end if;

  select stage.id, stage.stage_order
  into target_stage_id, target_stage_order
  from public.stages as stage
  where stage.id = p_stage_id
    and stage.division_id = p_division_id
    and stage.tournament_id = p_tournament_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  select tournament.schedule_revision
  into current_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id
    and tournament.owner_id = (select auth.uid());

  if current_revision is null then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  select pg_catalog.count(*)
  into started_count
  from public.matches as match
  where match.tournament_id = p_tournament_id
    and (
      match.status in ('playing'::public.match_status, 'done'::public.match_status)
      or match.score_a is not null
      or match.score_b is not null
      or match.end_scores is not null
    );

  if started_count > 0 then
    return pg_catalog.jsonb_build_object(
      'version', 1,
      'ok', false,
      'code', 'event_started',
      'startedCount', started_count
    );
  end if;

  select
    state.affected_stage_ids,
    state.stages,
    state.clear_match_count,
    state.blocked_match_keys,
    state.blocked_count
  into
    affected_stage_ids,
    affected_stages,
    clear_match_count,
    blocked_match_keys,
    blocked_count
  from private.stage_structure_change_state_v1(
    p_tournament_id,
    p_division_id,
    p_stage_id
  ) as state;

  if not found then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'revision', current_revision,
    'stages', affected_stages,
    'clearMatchCount', clear_match_count,
    'blockedMatchKeys', blocked_match_keys,
    'blockedCount', blocked_count
  );
end;
$$;


create or replace function public.change_stage_structure(
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid,
  p_expected_revision bigint,
  p_change jsonb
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
  target_stage_id uuid;
  target_stage_order integer;
  affected_stage_ids uuid[];
  affected_stages jsonb;
  clear_match_count bigint;
  blocked_match_keys jsonb;
  blocked_count bigint;
  started_count bigint;
  format_value text;
  config_value jsonb;
  is_last_stage boolean;
  cleared_match_count bigint;
begin
  -- Reject unauthorized callers before they can wait behind another owner's lock.
  if (select auth.uid()) is null or not exists (
    select 1
    from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    raise exception using errcode = '55000', message = 'tournament_published';
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if marker is not null and marker <> '' then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_transaction_state'
    );
  end if;

  select stage.stage_order
  into target_stage_order
  from public.stages as stage
  where stage.id = p_stage_id
    and stage.division_id = p_division_id
    and stage.tournament_id = p_tournament_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  select tournament.schedule_revision
  into current_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id
    and tournament.owner_id = (select auth.uid());

  if current_revision is null then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if p_expected_revision is null or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stale_revision'
    );
  end if;

  select pg_catalog.count(*)
  into started_count
  from public.matches as match
  where match.tournament_id = p_tournament_id
    and (
      match.status in ('playing'::public.match_status, 'done'::public.match_status)
      or match.score_a is not null
      or match.score_b is not null
      or match.end_scores is not null
    );

  if started_count > 0 then
    return pg_catalog.jsonb_build_object(
      'version', 1,
      'ok', false,
      'code', 'event_started',
      'startedCount', started_count
    );
  end if;

  if p_change is null
     or pg_catalog.octet_length(p_change::text) > 65536
     or pg_catalog.jsonb_typeof(p_change) <> 'object' then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  if not (p_change ?& array['format', 'config'])
     or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_change)) <> 2
     or pg_catalog.jsonb_typeof(p_change -> 'format') <> 'string'
     or p_change ->> 'format' not in (
       'round_robin', 'swiss', 'single_elim', 'double_elim'
     )
     or pg_catalog.jsonb_typeof(p_change -> 'config') <> 'object' then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  format_value := p_change ->> 'format';
  config_value := p_change -> 'config';

  select not exists (
    select 1
    from public.stages as stage
    where stage.tournament_id = p_tournament_id
      and stage.division_id = p_division_id
      and stage.stage_order > target_stage_order
  )
  into is_last_stage;

  if not private.stage_structure_change_config_valid_v1(
    format_value,
    config_value,
    is_last_stage
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  -- Reuse the same complete stage / match decision as preview only after CAS
  -- and payload validation have passed.
  select
    state.target_stage_id,
    state.target_stage_order,
    state.affected_stage_ids,
    state.stages,
    state.clear_match_count,
    state.blocked_match_keys,
    state.blocked_count
  into
    target_stage_id,
    target_stage_order,
    affected_stage_ids,
    affected_stages,
    clear_match_count,
    blocked_match_keys,
    blocked_count
  from private.stage_structure_change_state_v1(
    p_tournament_id,
    p_division_id,
    p_stage_id
  ) as state;

  if not found then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if blocked_count > 0 then
    return pg_catalog.jsonb_build_object(
      'version', 1,
      'ok', false,
      'code', 'blocked',
      'blockedMatchKeys', blocked_match_keys,
      'blockedCount', blocked_count
    );
  end if;

  -- Delete dependents before changing the stage, allowing the existing graph
  -- guard to pass naturally after its complete affected range is empty.
  delete from public.matches as match
  where match.tournament_id = p_tournament_id
    and match.division_id = p_division_id
    and match.stage_id = any(affected_stage_ids);
  get diagnostics cleared_match_count = row_count;

  delete from public.stage_entries as entry
  where entry.tournament_id = p_tournament_id
    and entry.division_id = p_division_id
    and entry.stage_id = any(affected_stage_ids);

  update public.stages as stage
  set format = format_value::public.stage_format,
      config = config_value
  where stage.id = target_stage_id
    and stage.division_id = p_division_id
    and stage.tournament_id = p_tournament_id;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'revision', next_revision,
    'clearedMatchCount', cleared_match_count,
    'stages', affected_stages
  );
end;
$$;


create or replace function public.correct_match_score_v1(
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_payload jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  expected jsonb;
  next_state jsonb;
  target_id uuid;
  expected_tournament_id uuid;
  expected_division_id uuid;
  expected_stage_id uuid;
  expected_match_key text;
  expected_team_a uuid;
  expected_team_b uuid;
  expected_score_a integer;
  expected_score_b integer;
  expected_end_scores jsonb;
  expected_status public.match_status;
  next_score_a integer;
  next_score_b integer;
  next_end_scores jsonb;
  next_status public.match_status;
  target public.matches%rowtype;
  stage_row public.stages%rowtype;
  revision bigint;
  marker text;
  mode text;
  points_to_win integer;
  ends_limit integer;
  resolution jsonb;
  changed jsonb;
  blocked jsonb;
  update_row jsonb;
  affected integer;
  updated_count integer := 1;
  allow_reopen boolean := false;
begin
  -- Cheap, non-blocking root validation.
  if p_expected_revision is null or p_expected_revision < 0
     or p_payload is null
     or pg_catalog.octet_length(p_payload::text) > 65536
     or not private.atomic_score_closed_keys_v1(p_payload, array['version','target'])
     or private.atomic_score_int_v1(p_payload -> 'version') <> 1
     or not private.atomic_score_closed_keys_v1(p_payload -> 'target', array['expected','next'])
     or not private.atomic_score_closed_keys_v1(p_payload #> '{target,expected}', array[
       'id','tournament_id','division_id','stage_id','match_key','team_a_id','team_b_id',
       'score_a','score_b','end_scores','status'])
     or not private.atomic_score_closed_keys_v1(p_payload #> '{target,next}', array[
       'score_a','score_b','end_scores','status']) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;

  expected := p_payload #> '{target,expected}';
  next_state := p_payload #> '{target,next}';
  target_id := private.atomic_score_uuid_v1(expected -> 'id');
  expected_tournament_id := private.atomic_score_uuid_v1(expected -> 'tournament_id');
  expected_division_id := private.atomic_score_uuid_v1(expected -> 'division_id');
  expected_stage_id := private.atomic_score_uuid_v1(expected -> 'stage_id');
  expected_team_a := private.atomic_score_uuid_v1(expected -> 'team_a_id');
  expected_team_b := private.atomic_score_uuid_v1(expected -> 'team_b_id');
  expected_match_key := expected ->> 'match_key';
  if pg_catalog.jsonb_typeof(expected -> 'score_a') = 'null' then expected_score_a := null;
  else expected_score_a := private.atomic_score_int_v1(expected -> 'score_a'); end if;
  if pg_catalog.jsonb_typeof(expected -> 'score_b') = 'null' then expected_score_b := null;
  else expected_score_b := private.atomic_score_int_v1(expected -> 'score_b'); end if;
  expected_end_scores := case when pg_catalog.jsonb_typeof(expected -> 'end_scores') = 'null'
    then null else expected -> 'end_scores' end;
  next_score_a := private.atomic_score_int_v1(next_state -> 'score_a');
  next_score_b := private.atomic_score_int_v1(next_state -> 'score_b');
  next_end_scores := case when pg_catalog.jsonb_typeof(next_state -> 'end_scores') = 'null'
    then null else next_state -> 'end_scores' end;

  if target_id is null or expected_tournament_id is null or expected_tournament_id <> p_tournament_id
     or expected_division_id is null or expected_stage_id is null
     or expected_team_a is null or expected_team_b is null or expected_team_a = expected_team_b
     or pg_catalog.jsonb_typeof(expected -> 'match_key') <> 'string'
     or pg_catalog.length(expected_match_key) not between 1 and 128
     or next_score_a is null or next_score_b is null
     or pg_catalog.jsonb_typeof(expected -> 'status') <> 'string'
     or (expected ->> 'status') not in ('pending','playing','done')
     or pg_catalog.jsonb_typeof(next_state -> 'status') <> 'string'
     or (next_state ->> 'status') not in ('playing','done')
     or not (
       pg_catalog.jsonb_typeof(expected -> 'score_a') = 'null'
       or (pg_catalog.jsonb_typeof(expected -> 'score_a') = 'number' and expected_score_a is not null)
     )
     or not (
       pg_catalog.jsonb_typeof(expected -> 'score_b') = 'null'
       or (pg_catalog.jsonb_typeof(expected -> 'score_b') = 'number' and expected_score_b is not null)
     )
     or pg_catalog.jsonb_typeof(expected -> 'end_scores') not in ('null','array')
     or pg_catalog.jsonb_typeof(next_state -> 'end_scores') not in ('null','array') then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  expected_status := (expected ->> 'status')::public.match_status;
  next_status := (next_state ->> 'status')::public.match_status;

  -- Owner-before-lock avoids turning another tenant's UUID into a wait handle.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_owner');
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_owner');
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(',' || coalesce(marker,'') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_transaction_state');
  end if;
  select schedule_revision into revision from public.tournaments where id = p_tournament_id;
  if revision is distinct from p_expected_revision then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_revision');
  end if;

  if not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_published'
    );
  end if;

  select * into target from public.matches
  where id = target_id and tournament_id = p_tournament_id;
  if not found
     or target.division_id is distinct from expected_division_id
     or target.stage_id is distinct from expected_stage_id
     or target.match_key is distinct from expected_match_key
     or target.team_a_id is distinct from expected_team_a
     or target.team_b_id is distinct from expected_team_b
     or target.score_a is distinct from expected_score_a
     or target.score_b is distinct from expected_score_b
     or target.end_scores is distinct from expected_end_scores
     or target.status is distinct from expected_status then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_target');
  end if;

  select * into stage_row from public.stages
  where id = target.stage_id and tournament_id = p_tournament_id
    and division_id = target.division_id;
  if not found then return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_target'); end if;
  mode := stage_row.config #>> '{time,mode}';
  points_to_win := private.atomic_score_int_v1(stage_row.config -> 'pointsToWin');
  ends_limit := private.atomic_score_int_v1(stage_row.config #> '{time,endsLimit}');

  -- The stored expected state must itself be a closed state.  Pending is the
  -- only state allowed to carry no score; playing/done carry both totals.
  if expected_status = 'pending' then
    if expected_score_a is not null or expected_score_b is not null or expected_end_scores is not null then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
    end if;
  elsif not private.atomic_score_state_valid_v1(
    mode, points_to_win, ends_limit, expected_score_a, expected_score_b,
    expected_end_scores, expected_status, expected_status = 'playing'
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;

  allow_reopen := expected_status = 'done' and next_status = 'playing'
    and next_score_a is not distinct from expected_score_a
    and next_score_b is not distinct from expected_score_b
    and next_end_scores is not distinct from expected_end_scores;
  if expected_status = 'done' and next_status = 'playing' and not allow_reopen then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  if not private.atomic_score_state_valid_v1(
    mode, points_to_win, ends_limit, next_score_a, next_score_b,
    next_end_scores, next_status, allow_reopen
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  if next_score_a is not distinct from expected_score_a
     and next_score_b is not distinct from expected_score_b
     and next_end_scores is not distinct from expected_end_scores
     and next_status is not distinct from expected_status then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','no_change');
  end if;

  resolution := private.atomic_score_resolve_v1(
    target.stage_id, target.id, next_score_a, next_score_b, next_end_scores, next_status
  );
  if resolution -> 'ok' <> 'true'::jsonb then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','unsupported_graph');
  end if;
  select coalesce(pg_catalog.jsonb_agg(value order by value ->> 'match_key'), '[]'::jsonb)
  into changed from pg_catalog.jsonb_array_elements(resolution -> 'rows') as item(value)
  where private.atomic_score_uuid_v1(value -> 'match_id') <> target.id
    and ((value -> 'old_a') is distinct from (value -> 'new_a')
      or (value -> 'old_b') is distinct from (value -> 'new_b'));
  if pg_catalog.jsonb_array_length(changed) > 1024 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','unsupported_graph');
  end if;

  select coalesce(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object('stage_id', value ->> 'stage_id', 'match_key', value ->> 'match_key')
    order by value ->> 'stage_id', value ->> 'match_key'), '[]'::jsonb)
  into blocked
  from pg_catalog.jsonb_array_elements(changed) as item(value)
  join public.matches as match on match.id = private.atomic_score_uuid_v1(value -> 'match_id')
  where match.score_a is not null or match.score_b is not null
     or match.end_scores is not null or match.status <> 'pending';
  if pg_catalog.jsonb_array_length(blocked) > 0 then
    return pg_catalog.jsonb_build_object(
      'version',1,'ok',false,'code','blocked_dependency',
      'blocked',(select pg_catalog.jsonb_agg(value) from (
        select value from pg_catalog.jsonb_array_elements(blocked) as item(value) limit 8
      ) as bounded));
  end if;

  -- First DML.  Every rejection above this line leaves revision unchanged.
  update public.matches as match set
    score_a = next_score_a, score_b = next_score_b,
    end_scores = next_end_scores, status = next_status
  where match.id = target.id and match.tournament_id = p_tournament_id
    and match.division_id is not distinct from target.division_id
    and match.stage_id is not distinct from target.stage_id
    and match.match_key is not distinct from target.match_key
    and match.team_a_id is not distinct from target.team_a_id
    and match.team_b_id is not distinct from target.team_b_id
    and match.score_a is not distinct from target.score_a
    and match.score_b is not distinct from target.score_b
    and match.end_scores is not distinct from target.end_scores
    and match.status is not distinct from target.status;
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception using errcode='40001', message='atomic score target CAS failed'; end if;

  for update_row in select value from pg_catalog.jsonb_array_elements(changed) as item(value)
    order by value ->> 'stage_id', value ->> 'match_key', value ->> 'match_id'
  loop
    update public.matches as match set
      team_a_id = private.atomic_score_uuid_v1(update_row -> 'new_a'),
      team_b_id = private.atomic_score_uuid_v1(update_row -> 'new_b')
    where match.id = private.atomic_score_uuid_v1(update_row -> 'match_id')
      and match.tournament_id = p_tournament_id
      and match.stage_id = private.atomic_score_uuid_v1(update_row -> 'stage_id')
      and match.match_key = update_row ->> 'match_key'
      and match.team_a_id is not distinct from private.atomic_score_uuid_v1(update_row -> 'old_a')
      and match.team_b_id is not distinct from private.atomic_score_uuid_v1(update_row -> 'old_b')
      and match.score_a is null and match.score_b is null
      and match.end_scores is null and match.status = 'pending';
    get diagnostics affected = row_count;
    if affected <> 1 then raise exception using errcode='40001', message='atomic score dependency CAS failed'; end if;
    updated_count := updated_count + 1;
  end loop;

  select schedule_revision into revision from public.tournaments where id = p_tournament_id;
  if revision <> p_expected_revision + 1 then
    raise exception using errcode='40001', message='atomic score revision invariant failed';
  end if;
  if not exists (
    select 1 from public.matches as match where match.id = target.id
      and match.score_a is not distinct from next_score_a
      and match.score_b is not distinct from next_score_b
      and match.end_scores is not distinct from next_end_scores
      and match.status is not distinct from next_status
  ) then raise exception using errcode='40001', message='atomic score poststate failed'; end if;

  return pg_catalog.jsonb_build_object(
    'version',1,'ok',true,'code','applied','revision',revision,
    'updated_match_count',updated_count);
end;
$$;


create or replace function public.persist_swiss_round_v1(
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid,
  p_expected_revision bigint,
  p_rows jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  stage_row public.stages%rowtype;
  current_revision bigint;
  next_revision bigint;
  marker text;
  rows_count integer;
  inserted_count integer := 0;
  highest_round numeric;
  next_round integer;
  configured_round_count numeric := 3;
  round_count_value numeric;
  round_count_text text;
  row_json jsonb;
  key_parts text[];
  tournament_id uuid;
  division_id uuid;
  stage_id uuid;
  v_match_key text;
  round_number numeric;
  match_number numeric;
  group_number numeric;
  team_a_id uuid;
  team_b_id uuid;
  court_number numeric;
  scheduled_at_value timestamptz;
  local_date date;
  local_minute integer;
  seen_match_keys text[] := array[]::text[];
begin
  -- Check ownership before waiting on the tournament-wide advisory lock.
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  -- Match the trigger/helper's transaction-local marker before any possible
  -- write. Re-entry would make an apparent +1 revision ambiguous.
  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(
    ',' || coalesce(marker, '') || ',',
    ',' || p_tournament_id::text || ','
  ) <> 0 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_transaction_state'
    );
  end if;

  select stage.*
  into stage_row
  from public.stages as stage
  where stage.id = p_stage_id
    and stage.division_id = p_division_id
    and stage.tournament_id = p_tournament_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if stage_row.format <> 'swiss'::public.stage_format then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_swiss'
    );
  end if;

  select tournament.schedule_revision
  into current_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id;

  if current_revision is null then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if p_expected_revision is null or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stale_revision'
    );
  end if;

  if not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_published'
    );
  end if;

  -- Keep the accepted payload within the existing atomic schedule RPC's
  -- established byte and row bounds, and require at least one inserted match.
  if p_rows is null
     or pg_catalog.jsonb_typeof(p_rows) <> 'array'
     or pg_catalog.octet_length(p_rows::text) > 8388608 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  rows_count := pg_catalog.jsonb_array_length(p_rows);
  if rows_count < 1 or rows_count > 20000 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  -- Use the same Swiss key grammar as swissRoundOf in src/lib/stages/swiss.ts.
  -- The stored round_no is checked too, so a row cannot claim a different
  -- round from the key used by the pairing engine.
  select pg_catalog.max(
    (pg_catalog.regexp_match(match.match_key, '^swiss:r([0-9]+):m([0-9]+)$'))[1]::numeric
  )
  into highest_round
  from public.matches as match
  where match.tournament_id = p_tournament_id
    and match.division_id = p_division_id
    and match.stage_id = p_stage_id
    and match.match_key ~ '^swiss:r([0-9]+):m([0-9]+)$';

  if highest_round is null
     or highest_round < 1
     or highest_round >= 2147483647 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;
  next_round := (highest_round + 1)::integer;

  if pg_catalog.jsonb_typeof(stage_row.config -> 'roundCount') = 'number' then
    round_count_text := stage_row.config ->> 'roundCount';
    if pg_catalog.length(round_count_text) <= 32 then
      begin
        round_count_value := round_count_text::numeric;
        if round_count_value = pg_catalog.trunc(round_count_value)
           and round_count_value > 0
           and round_count_value <= 9007199254740991 then
          configured_round_count := round_count_value;
        end if;
      exception
        when data_exception then
          configured_round_count := 3;
      end;
    end if;
  end if;

  if next_round > configured_round_count then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  -- Match outstandingSwissMatches/classifyMatch/isDecided in the TypeScript
  -- planner. A playable row needs status=done and both scores; a placed or
  -- unresolved null-slot row remains outstanding; a one-sided unplayed bye is
  -- already decided. Inspect every stored Swiss round, as the planner does.
  if exists (
    select 1
    from public.matches as match
    where match.tournament_id = p_tournament_id
      and match.division_id = p_division_id
      and match.stage_id = p_stage_id
      and match.match_key ~ '^swiss:r([0-9]+):m([0-9]+)$'
      and case
        when match.team_a_id is not null and match.team_b_id is not null then
          not (
            match.status = 'done'::public.match_status
            and match.score_a is not null
            and match.score_b is not null
          )
        when match.court_no is null
             and match.scheduled_at is null
             and (match.team_a_id is not null or match.team_b_id is not null) then
          false
        else true
      end
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'previous_round_incomplete'
    );
  end if;

  -- Validate the full row allowlist, types, scope, next-round key, and all
  -- duplicate conditions before the first DML statement.
  begin
    for row_json in
      select item.value
      from pg_catalog.jsonb_array_elements(p_rows) as item(value)
    loop
      group_number := null;
      team_a_id := null;
      team_b_id := null;
      court_number := null;
      scheduled_at_value := null;

      if pg_catalog.jsonb_typeof(row_json) <> 'object'
         or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(row_json)) <> 12
         or not (row_json ?& array[
           'tournament_id', 'division_id', 'stage_id', 'match_key', 'round_no',
           'group_no', 'team_a_id', 'team_b_id', 'court_no', 'scheduled_at',
           'exact_time', 'conditional'
         ])
         or pg_catalog.jsonb_typeof(row_json -> 'tournament_id') <> 'string'
         or pg_catalog.jsonb_typeof(row_json -> 'division_id') <> 'string'
         or pg_catalog.jsonb_typeof(row_json -> 'stage_id') <> 'string'
         or pg_catalog.jsonb_typeof(row_json -> 'match_key') <> 'string'
         or pg_catalog.jsonb_typeof(row_json -> 'round_no') <> 'number'
         or pg_catalog.jsonb_typeof(row_json -> 'group_no') not in ('number', 'null')
         or pg_catalog.jsonb_typeof(row_json -> 'team_a_id') not in ('string', 'null')
         or pg_catalog.jsonb_typeof(row_json -> 'team_b_id') not in ('string', 'null')
         or pg_catalog.jsonb_typeof(row_json -> 'court_no') not in ('number', 'null')
         or pg_catalog.jsonb_typeof(row_json -> 'scheduled_at') not in ('string', 'null')
         or pg_catalog.jsonb_typeof(row_json -> 'exact_time') <> 'boolean'
         or pg_catalog.jsonb_typeof(row_json -> 'conditional') <> 'boolean' then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      tournament_id := (row_json ->> 'tournament_id')::uuid;
      division_id := (row_json ->> 'division_id')::uuid;
      stage_id := (row_json ->> 'stage_id')::uuid;
      v_match_key := row_json ->> 'match_key';
      round_number := (row_json ->> 'round_no')::numeric;
      key_parts := pg_catalog.regexp_match(
        v_match_key,
        '^swiss:r([0-9]+):m([0-9]+)$'
      );

      if tournament_id <> p_tournament_id
         or division_id <> p_division_id
         or stage_id <> p_stage_id
         or pg_catalog.length(v_match_key) not between 1 and 128
         or key_parts is null then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      if v_match_key = any(seen_match_keys)
         or exists (
           select 1
           from public.matches as existing
           where existing.tournament_id = p_tournament_id
             and existing.division_id = p_division_id
             and existing.stage_id = p_stage_id
             and existing.match_key = v_match_key
         ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      seen_match_keys := pg_catalog.array_append(seen_match_keys, v_match_key);

      round_number := (row_json ->> 'round_no')::numeric;
      match_number := key_parts[2]::numeric;
      if round_number <> pg_catalog.trunc(round_number)
         or round_number not between 1 and 2147483647
         or round_number <> next_round
         or key_parts[1]::numeric <> next_round
         or match_number < 1
         or match_number > 2147483647 then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      if row_json -> 'group_no' <> 'null'::jsonb then
        group_number := (row_json ->> 'group_no')::numeric;
        if group_number <> pg_catalog.trunc(group_number)
           or group_number < 1
           or group_number > 2147483647 then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;
      end if;

      if row_json -> 'team_a_id' <> 'null'::jsonb then
        team_a_id := (row_json ->> 'team_a_id')::uuid;
      end if;
      if row_json -> 'team_b_id' <> 'null'::jsonb then
        team_b_id := (row_json ->> 'team_b_id')::uuid;
      end if;

      if team_a_id is not null and not exists (
        select 1 from public.teams as team
        where team.id = team_a_id
          and team.tournament_id = p_tournament_id
          and team.division_id = p_division_id
      ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      if team_b_id is not null and not exists (
        select 1 from public.teams as team
        where team.id = team_b_id
          and team.tournament_id = p_tournament_id
          and team.division_id = p_division_id
      ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      if team_a_id is not null and team_a_id = team_b_id then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      -- toMatchRows places a match with both a court and a time, or leaves a
      -- walkover with neither; a half-placed row is never planner output.
      if (row_json -> 'court_no' = 'null'::jsonb)
         <> (row_json -> 'scheduled_at' = 'null'::jsonb) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      if row_json -> 'court_no' <> 'null'::jsonb then
        court_number := (row_json ->> 'court_no')::numeric;
        if court_number <> pg_catalog.trunc(court_number)
           or court_number < 1
           or court_number > 2147483647 then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;

        if not exists (
          select 1 from public.division_courts as allocation
          where allocation.tournament_id = p_tournament_id
            and allocation.division_id = p_division_id
            and allocation.court_no = court_number::integer
        ) then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;
      end if;

      if row_json -> 'scheduled_at' <> 'null'::jsonb then
        if (row_json ->> 'scheduled_at') !~
          '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$' then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;

        scheduled_at_value := (row_json ->> 'scheduled_at')::timestamptz;
        if not pg_catalog.isfinite(scheduled_at_value)
           or pg_catalog.date_trunc('minute', scheduled_at_value) <> scheduled_at_value then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;

        local_date := (scheduled_at_value at time zone 'Asia/Taipei')::date;
        local_minute :=
          extract(hour from (scheduled_at_value at time zone 'Asia/Taipei'))::integer * 60
          + extract(minute from (scheduled_at_value at time zone 'Asia/Taipei'))::integer;

        if not exists (
          select 1
          from public.division_days as allocation
          join public.event_days as event_day
            on event_day.id = allocation.event_day_id
           and event_day.tournament_id = allocation.tournament_id
          where allocation.tournament_id = p_tournament_id
            and allocation.division_id = p_division_id
            and event_day.day_date = local_date
            and local_minute >= coalesce(allocation.start_minute, event_day.start_minute)
            and local_minute < coalesce(allocation.end_minute, event_day.end_minute)
        ) then
          return pg_catalog.jsonb_build_object(
            'version', 1, 'ok', false, 'code', 'invalid_payload'
          );
        end if;
      end if;
    end loop;
  exception
    when data_exception then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
  end;

  -- Insert-only: an existing match is never updated or removed by this RPC.
  insert into public.matches (
    tournament_id, division_id, stage_id, match_key, round_no, group_no,
    team_a_id, team_b_id, court_no, scheduled_at, exact_time, conditional
  )
  select
    p_tournament_id,
    p_division_id,
    p_stage_id,
    item.value ->> 'match_key',
    (item.value ->> 'round_no')::integer,
    (item.value ->> 'group_no')::integer,
    (item.value ->> 'team_a_id')::uuid,
    (item.value ->> 'team_b_id')::uuid,
    (item.value ->> 'court_no')::integer,
    (item.value ->> 'scheduled_at')::timestamptz,
    (item.value ->> 'exact_time')::boolean,
    (item.value ->> 'conditional')::boolean
  from pg_catalog.jsonb_array_elements(p_rows) with ordinality as item(value, ordinal)
  order by item.ordinal;

  get diagnostics inserted_count = row_count;
  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'revision', next_revision,
    'inserted', inserted_count
  );
end;
$$;
