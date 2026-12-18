-- Organizer v2 S06 (DIV2): copy one division inside one transaction.
-- Contract: docs/organizer-setup-impl-plan.md §5e「複製組別」and the
-- 2026-11-21 security review dispositions SR1-SR13.
--
-- Adds ONE new function, public.copy_division_v1. No table, column, policy,
-- trigger or existing function changes (plan §2 migration rule 1-2). Old code
-- never calls it, so applying this before or after the app is safe; dropping
-- it is the whole rollback:
--   drop function if exists public.copy_division_v1(uuid, uuid, bigint);
--
-- Check order is replace_division_resources
-- (20261008090000_division_day_windows.sql, lines 210-240): ownership, then
-- private.lock_owned_tournament (re-checks ownership after the lock), then the
-- publish lock (55000), then the revision compare read inside the lock, then
-- the payload. The source division is read only after the lock.
--
-- SECURITY DEFINER bypasses RLS, so every read and write of divisions,
-- division_days and division_courts carries BOTH tournament_id =
-- p_tournament_id and the division id. No dynamic SQL; empty search_path and
-- schema-qualified objects throughout.
--
-- What is copied: division_days (window_no and minute overrides verbatim),
-- division_courts, and the five 規程資訊 columns of divisions. Not copied:
-- teams, stages, stage_entries, draw_snapshots, matches, award settings.
--
-- Order: the copy goes LAST (max(division_order) + 1). Other divisions keep
-- their order, because unique (tournament_id, division_order) is not
-- deferrable and ?d=<order> URLs find a division by its order. A max order of
-- 2147483647 has no successor and returns invalid_payload.
--
-- Name: generated here only, never taken from the client.
--   * ordinary source: left(name, 80 - length(suffix)) || suffix, with suffix
--     ' 複本', ' 複本 2', ... ' 複本 99' in that order; all taken ->
--     name_exhausted. length/left count characters (PG), as the 80-character
--     CHECK on divisions.name does.
--   * placeholder source ('未命名組別' or '未命名組別 N'): the first free
--     '未命名組別 N' for N = 2..99, so the copy still reads as unnamed; all
--     taken -> name_exhausted.
--   A unique_violation from the writes (a name or order race) rolls back every
--   write of this call and returns division_conflict instead of the raw error.
--
-- No playing / scored check: copying deletes no match row. The unpublished
-- precondition is checked here and again by a_published_settings_guard.
--
-- Revision: the first insert's schedule-revision trigger bumps once and marks
-- the transaction; ensure_schedule_revision_bumped then returns that value, so
-- one call moves schedule_revision by exactly +1.
--
-- Success returns exactly {ok, revision, division_id, division_order, name};
-- failures return {ok: false, code}.

create function public.copy_division_v1(
  p_tournament_id uuid,
  p_source_division_id uuid,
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
  source_name text;
  source_team_cap integer;
  source_play_format text;
  source_play_format_custom text;
  source_distance_min smallint;
  source_distance_max smallint;
  max_order integer;
  new_order integer;
  new_name text;
  new_division_id uuid;
  candidate text;
  suffix text;
  attempt integer;
begin
  -- 1. Ownership before any blocking lock.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;

  -- 2. Per-tournament lock; re-checks ownership after acquiring it.
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;

  -- 3. Publish lock.
  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    raise exception using errcode = '55000', message = 'tournament_published';
  end if;

  -- 4. Revision compare, read inside the lock.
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

  -- 5. Source division, read after the lock and scoped to this tournament.
  if p_source_division_id is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  select
    division.name,
    division.team_cap,
    division.play_format,
    division.play_format_custom,
    division.target_distance_min,
    division.target_distance_max
  into
    source_name,
    source_team_cap,
    source_play_format,
    source_play_format_custom,
    source_distance_min,
    source_distance_max
  from public.divisions as division
  where division.id = p_source_division_id
    and division.tournament_id = p_tournament_id
  for key share;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  -- 6. Order: last, never shifting the others.
  select pg_catalog.max(division.division_order) into max_order
  from public.divisions as division
  where division.tournament_id = p_tournament_id;

  if max_order is null or max_order >= 2147483647 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;
  new_order := max_order + 1;

  -- 7. Name, generated here only.
  if source_name operator(pg_catalog.~) '^未命名組別( [1-9][0-9]*)?$' then
    for attempt in 2..99 loop
      candidate := '未命名組別 ' || attempt::text;
      if not exists (
        select 1 from public.divisions as division
        where division.tournament_id = p_tournament_id
          and division.name = candidate
      ) then
        new_name := candidate;
        exit;
      end if;
    end loop;
  else
    for attempt in 1..99 loop
      suffix := case when attempt = 1 then ' 複本' else ' 複本 ' || attempt::text end;
      candidate := pg_catalog.left(source_name, 80 - pg_catalog.length(suffix)) || suffix;
      if not exists (
        select 1 from public.divisions as division
        where division.tournament_id = p_tournament_id
          and division.name = candidate
      ) then
        new_name := candidate;
        exit;
      end if;
    end loop;
  end if;

  if new_name is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'name_exhausted');
  end if;

  -- 8. Writes. A unique_violation undoes all three (and the revision bump the
  -- first insert's trigger made) and is reported as a code.
  begin
    insert into public.divisions (
      tournament_id,
      name,
      division_order,
      team_cap,
      play_format,
      play_format_custom,
      target_distance_min,
      target_distance_max
    ) values (
      p_tournament_id,
      new_name,
      new_order,
      source_team_cap,
      source_play_format,
      source_play_format_custom,
      source_distance_min,
      source_distance_max
    )
    returning id into new_division_id;

    insert into public.division_days (
      tournament_id, division_id, event_day_id, start_minute, end_minute, window_no
    )
    select
      p_tournament_id,
      new_division_id,
      allocation.event_day_id,
      allocation.start_minute,
      allocation.end_minute,
      allocation.window_no
    from public.division_days as allocation
    where allocation.tournament_id = p_tournament_id
      and allocation.division_id = p_source_division_id;

    insert into public.division_courts (
      tournament_id, division_id, court_id, court_no
    )
    select
      p_tournament_id,
      new_division_id,
      allocation.court_id,
      allocation.court_no
    from public.division_courts as allocation
    where allocation.tournament_id = p_tournament_id
      and allocation.division_id = p_source_division_id;
  exception when unique_violation then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'division_conflict');
  end;

  revision := private.ensure_schedule_revision_bumped(p_tournament_id);

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'revision', revision,
    'division_id', new_division_id,
    'division_order', new_order,
    'name', new_name
  );
end;
$$;

-- Permissions as 20261022150000_division_award_settings.sql lines 139-143.
alter function public.copy_division_v1(uuid, uuid, bigint) owner to postgres;
revoke all on function public.copy_division_v1(uuid, uuid, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.copy_division_v1(uuid, uuid, bigint)
  to authenticated;
