-- Atomic schedule/resource persistence and per-tournament serialization.
--
-- `event_date` and `stages.config -> 'schedule'` deliberately remain in this
-- migration. They are compatibility fields for the currently deployed app;
-- removing either belongs to a later, separately deployed slice.

alter table public.tournaments
  add column schedule_revision bigint not null default 0
  check (schedule_revision >= 0);

-- `0002_tighten_grants.sql` granted authenticated table-level INSERT and
-- UPDATE. A table-level UPDATE would let a client assign `schedule_revision`
-- directly and bypass the RPC CAS boundary, so replace both privileges with
-- the exact compatibility surface used by the deployed app. SELECT and DELETE
-- remain table-level grants. `id`, `created_at` and `schedule_revision` use
-- database defaults on INSERT; no authenticated statement may assign the
-- revision column on INSERT or UPDATE.
revoke insert, update on public.tournaments from authenticated;
revoke insert (schedule_revision), update (schedule_revision)
  on public.tournaments from authenticated;

grant insert (owner_id, name, event_date, venue, public_slug, is_public)
  on public.tournaments to authenticated;

grant update (name, event_date, venue, public_slug, is_public)
  on public.tournaments to authenticated;

-- The two public RPCs are SECURITY INVOKER and directly call named functions
-- in `private`, so authenticated needs schema USAGE as well as function
-- EXECUTE. `private` is not a PostgREST-exposed schema (only `public` is), and
-- the complete surviving callable surface remains narrow: `owns_tournament`
-- and `tournament_is_public` are read-only; `lock_owned_tournament` and
-- `ensure_schedule_revision_bumped` both reject non-owners before blocking;
-- both trigger functions explicitly revoke authenticated EXECUTE. The 0003
-- migration-only helpers were dropped at the end of that migration.
grant usage on schema private to authenticated;

-- A caller that does not own `t` returns before touching the advisory lock.
-- This ordering is important: otherwise an attacker can enqueue transactions
-- behind another tenant's tournament and turn its UUID into a denial-of-service
-- handle. The ownership check after the blocking lock closes the delete/transfer
-- window between the first check and acquisition.
create function private.lock_owned_tournament(t uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not exists (
    select 1
    from public.tournaments as tournament
    where tournament.id = t
      and tournament.owner_id = (select auth.uid())
  ) then
    return false;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(t::text, 684033561924879125::bigint)
  );

  return exists (
    select 1
    from public.tournaments as tournament
    where tournament.id = t
      and tournament.owner_id = (select auth.uid())
  );
end;
$$;

revoke execute on function private.lock_owned_tournament(uuid)
  from public, anon, service_role;
grant execute on function private.lock_owned_tournament(uuid)
  to authenticated;

-- `private.schedule_revision_markers` is transaction-local and is never an RPC
-- argument. UUIDs are kept in their canonical textual form and delimited by
-- commas, so membership is exact rather than hash-based. The marker may be
-- trusted before a cascade ownership lookup because every setter in this file
-- runs only after authorization and successful lock acquisition, and no public
-- function accepts or mutates marker state.
create function private.guard_and_bump_schedule_revision()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  old_tournament_id uuid;
  new_tournament_id uuid;
  target_tournament_id uuid;
  marker text;
  targets uuid[];
begin
  if tg_op <> 'INSERT' then
    old_tournament_id := old.tournament_id;
  end if;
  if tg_op <> 'DELETE' then
    new_tournament_id := new.tournament_id;
  end if;

  targets := case
    when old_tournament_id is null then array[new_tournament_id]
    when new_tournament_id is null or new_tournament_id = old_tournament_id
      then array[old_tournament_id]
    else array[old_tournament_id, new_tournament_id]
  end;

  foreach target_tournament_id in array targets loop
    marker := pg_catalog.current_setting(
      'private.schedule_revision_markers',
      true
    );

    -- A parent tournament DELETE marks the transaction before its FK cascades
    -- run. At that point the parent row may already be invisible, so a child
    -- trigger must trust the exact marker instead of re-running ownership.
    -- Nothing public can set this marker; every writer below sets it only after
    -- authorization and successful lock acquisition.
    if pg_catalog.strpos(
      ',' || coalesce(marker, '') || ',',
      ',' || target_tournament_id::text || ','
    ) <> 0 then
      continue;
    end if;

    if (select auth.uid()) is not null then
      if tg_op = 'INSERT' or target_tournament_id <> old_tournament_id then
        if not private.lock_owned_tournament(target_tournament_id) then
          raise exception using
            errcode = '42501',
            message = 'tournament ownership required';
        end if;
      else
        if not private.owns_tournament(target_tournament_id) then
          raise exception using
            errcode = '42501',
            message = 'tournament ownership required';
        end if;

        if not pg_catalog.pg_try_advisory_xact_lock(
          pg_catalog.hashtextextended(
            target_tournament_id::text,
            684033561924879125::bigint
          )
        ) then
          raise exception using
            errcode = '40001',
            message = 'tournament schedule is being changed concurrently';
        end if;
      end if;
    else
      -- BYPASSRLS/migration paths must never wait behind an owner transaction:
      -- waiting here can deadlock a parent DELETE with its cascading children.
      if not pg_catalog.pg_try_advisory_xact_lock(
        pg_catalog.hashtextextended(
          target_tournament_id::text,
          684033561924879125::bigint
        )
      ) then
        raise exception using
          errcode = '40001',
          message = 'tournament schedule is being changed concurrently';
      end if;
    end if;

    perform pg_catalog.set_config(
      'private.schedule_revision_markers',
      case
        when marker is null or marker = '' then target_tournament_id::text
        else marker || ',' || target_tournament_id::text
      end,
      true
    );

    update public.tournaments as tournament
    set schedule_revision = tournament.schedule_revision + 1
    where tournament.id = target_tournament_id;
  end loop;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke execute on function private.guard_and_bump_schedule_revision()
  from public, anon, authenticated, service_role;

-- Consume the CAS token even when an otherwise valid atomic replacement has no
-- child rows to mutate. The public RPCs are SECURITY INVOKER and deliberately
-- lack UPDATE privilege on `schedule_revision`; this narrow definer is their
-- only revision-write capability. It repeats owner-before-lock/lock-recheck so
-- its authenticated EXECUTE grant is safe even outside the expected call path.
create function private.ensure_schedule_revision_bumped(t uuid)
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  marker text;
  revision bigint;
begin
  if (select auth.uid()) is null or not exists (
    select 1
    from public.tournaments as tournament
    where tournament.id = t
      and tournament.owner_id = (select auth.uid())
  ) then
    raise exception using
      errcode = '42501',
      message = 'tournament ownership required';
  end if;

  if not private.lock_owned_tournament(t) then
    raise exception using
      errcode = '42501',
      message = 'tournament ownership required';
  end if;

  marker := pg_catalog.current_setting(
    'private.schedule_revision_markers',
    true
  );

  if pg_catalog.strpos(
    ',' || coalesce(marker, '') || ',',
    ',' || t::text || ','
  ) = 0 then
    perform pg_catalog.set_config(
      'private.schedule_revision_markers',
      case
        when marker is null or marker = '' then t::text
        else marker || ',' || t::text
      end,
      true
    );

    update public.tournaments as tournament
    set schedule_revision = tournament.schedule_revision + 1
    where tournament.id = t
    returning tournament.schedule_revision into revision;
  else
    select tournament.schedule_revision
    into revision
    from public.tournaments as tournament
    where tournament.id = t;
  end if;

  if revision is null then
    raise exception using
      errcode = '40001',
      message = 'tournament disappeared while revision was locked';
  end if;

  return revision;
end;
$$;

revoke execute on function private.ensure_schedule_revision_bumped(uuid)
  from public, anon, service_role;
grant execute on function private.ensure_schedule_revision_bumped(uuid)
  to authenticated;

-- A tournament date change participates in the same serialization boundary.
-- DELETE marks the tournament before cascades run, preventing child triggers
-- from trying to revise a parent row that is already being deleted.
create function private.guard_tournament_schedule_change()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  marker text;
begin
  if (select auth.uid()) is not null then
    if not private.owns_tournament(old.id) then
      raise exception using
        errcode = '42501',
        message = 'tournament ownership required';
    end if;

    if not pg_catalog.pg_try_advisory_xact_lock(
      pg_catalog.hashtextextended(old.id::text, 684033561924879125::bigint)
    ) then
      raise exception using
        errcode = '40001',
        message = 'tournament schedule is being changed concurrently';
    end if;
  else
    if not pg_catalog.pg_try_advisory_xact_lock(
      pg_catalog.hashtextextended(old.id::text, 684033561924879125::bigint)
    ) then
      raise exception using
        errcode = '40001',
        message = 'tournament schedule is being changed concurrently';
    end if;
  end if;

  marker := pg_catalog.current_setting(
    'private.schedule_revision_markers',
    true
  );

  if pg_catalog.strpos(
    ',' || coalesce(marker, '') || ',',
    ',' || old.id::text || ','
  ) = 0 then
    perform pg_catalog.set_config(
      'private.schedule_revision_markers',
      case
        when marker is null or marker = '' then old.id::text
        else marker || ',' || old.id::text
      end,
      true
    );

    if tg_op = 'UPDATE' and new.event_date is distinct from old.event_date then
      new.schedule_revision := old.schedule_revision + 1;
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke execute on function private.guard_tournament_schedule_change()
  from public, anon, authenticated, service_role;

-- Replace broad owner policies with operation-specific policies. Public-read
-- policies are intentionally untouched.
drop policy tournaments_owner_all on public.tournaments;

create policy tournaments_owner_select on public.tournaments
  for select to authenticated
  using (owner_id = (select auth.uid()));

create policy tournaments_owner_insert on public.tournaments
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy tournaments_owner_update on public.tournaments
  for update to authenticated
  using (private.lock_owned_tournament(id))
  with check (owner_id = (select auth.uid()));

create policy tournaments_owner_delete on public.tournaments
  for delete to authenticated
  using (private.lock_owned_tournament(id));

drop policy divisions_owner_all on public.divisions;
drop policy teams_owner_all on public.teams;
drop policy stages_owner_all on public.stages;
drop policy stage_entries_owner_all on public.stage_entries;
drop policy matches_owner_all on public.matches;
drop policy event_days_owner_all on public.event_days;
drop policy courts_owner_all on public.courts;
drop policy division_courts_owner_all on public.division_courts;
drop policy division_days_owner_all on public.division_days;

create policy divisions_owner_select on public.divisions for select to authenticated
  using (private.owns_tournament(tournament_id));
create policy divisions_owner_insert on public.divisions for insert to authenticated
  with check (private.owns_tournament(tournament_id));
create policy divisions_owner_update on public.divisions for update to authenticated
  using (private.lock_owned_tournament(tournament_id))
  with check (private.owns_tournament(tournament_id));
create policy divisions_owner_delete on public.divisions for delete to authenticated
  using (private.lock_owned_tournament(tournament_id));

create policy teams_owner_select on public.teams for select to authenticated
  using (private.owns_tournament(tournament_id));
create policy teams_owner_insert on public.teams for insert to authenticated
  with check (private.owns_tournament(tournament_id));
create policy teams_owner_update on public.teams for update to authenticated
  using (private.lock_owned_tournament(tournament_id))
  with check (private.owns_tournament(tournament_id));
create policy teams_owner_delete on public.teams for delete to authenticated
  using (private.lock_owned_tournament(tournament_id));

create policy stages_owner_select on public.stages for select to authenticated
  using (private.owns_tournament(tournament_id));
create policy stages_owner_insert on public.stages for insert to authenticated
  with check (private.owns_tournament(tournament_id));
create policy stages_owner_update on public.stages for update to authenticated
  using (private.lock_owned_tournament(tournament_id))
  with check (private.owns_tournament(tournament_id));
create policy stages_owner_delete on public.stages for delete to authenticated
  using (private.lock_owned_tournament(tournament_id));

create policy stage_entries_owner_select on public.stage_entries for select to authenticated
  using (private.owns_tournament(tournament_id));
create policy stage_entries_owner_insert on public.stage_entries for insert to authenticated
  with check (private.owns_tournament(tournament_id));
create policy stage_entries_owner_update on public.stage_entries for update to authenticated
  using (private.lock_owned_tournament(tournament_id))
  with check (private.owns_tournament(tournament_id));
create policy stage_entries_owner_delete on public.stage_entries for delete to authenticated
  using (private.lock_owned_tournament(tournament_id));

create policy matches_owner_select on public.matches for select to authenticated
  using (private.owns_tournament(tournament_id));
create policy matches_owner_insert on public.matches for insert to authenticated
  with check (private.owns_tournament(tournament_id));
create policy matches_owner_update on public.matches for update to authenticated
  using (private.lock_owned_tournament(tournament_id))
  with check (private.owns_tournament(tournament_id));
create policy matches_owner_delete on public.matches for delete to authenticated
  using (private.lock_owned_tournament(tournament_id));

create policy event_days_owner_select on public.event_days for select to authenticated
  using (private.owns_tournament(tournament_id));
create policy event_days_owner_insert on public.event_days for insert to authenticated
  with check (private.owns_tournament(tournament_id));
create policy event_days_owner_update on public.event_days for update to authenticated
  using (private.lock_owned_tournament(tournament_id))
  with check (private.owns_tournament(tournament_id));
create policy event_days_owner_delete on public.event_days for delete to authenticated
  using (private.lock_owned_tournament(tournament_id));

create policy courts_owner_select on public.courts for select to authenticated
  using (private.owns_tournament(tournament_id));
create policy courts_owner_insert on public.courts for insert to authenticated
  with check (private.owns_tournament(tournament_id));
create policy courts_owner_update on public.courts for update to authenticated
  using (private.lock_owned_tournament(tournament_id))
  with check (private.owns_tournament(tournament_id));
create policy courts_owner_delete on public.courts for delete to authenticated
  using (private.lock_owned_tournament(tournament_id));

create policy division_courts_owner_select on public.division_courts for select to authenticated
  using (private.owns_tournament(tournament_id));
create policy division_courts_owner_insert on public.division_courts for insert to authenticated
  with check (private.owns_tournament(tournament_id));
create policy division_courts_owner_update on public.division_courts for update to authenticated
  using (private.lock_owned_tournament(tournament_id))
  with check (private.owns_tournament(tournament_id));
create policy division_courts_owner_delete on public.division_courts for delete to authenticated
  using (private.lock_owned_tournament(tournament_id));

create policy division_days_owner_select on public.division_days for select to authenticated
  using (private.owns_tournament(tournament_id));
create policy division_days_owner_insert on public.division_days for insert to authenticated
  with check (private.owns_tournament(tournament_id));
create policy division_days_owner_update on public.division_days for update to authenticated
  using (private.lock_owned_tournament(tournament_id))
  with check (private.owns_tournament(tournament_id));
create policy division_days_owner_delete on public.division_days for delete to authenticated
  using (private.lock_owned_tournament(tournament_id));

create trigger tournaments_schedule_change_guard
before update of event_date or delete on public.tournaments
for each row execute function private.guard_tournament_schedule_change();

create trigger divisions_schedule_revision
before insert or update or delete on public.divisions
for each row execute function private.guard_and_bump_schedule_revision();
create trigger teams_schedule_revision
before insert or update or delete on public.teams
for each row execute function private.guard_and_bump_schedule_revision();
create trigger stages_schedule_revision
before insert or update or delete on public.stages
for each row execute function private.guard_and_bump_schedule_revision();
create trigger stage_entries_schedule_revision
before insert or update or delete on public.stage_entries
for each row execute function private.guard_and_bump_schedule_revision();
create trigger matches_schedule_revision
before insert or update or delete on public.matches
for each row execute function private.guard_and_bump_schedule_revision();
create trigger event_days_schedule_revision
before insert or update or delete on public.event_days
for each row execute function private.guard_and_bump_schedule_revision();
create trigger courts_schedule_revision
before insert or update or delete on public.courts
for each row execute function private.guard_and_bump_schedule_revision();
create trigger division_courts_schedule_revision
before insert or update or delete on public.division_courts
for each row execute function private.guard_and_bump_schedule_revision();
create trigger division_days_schedule_revision
before insert or update or delete on public.division_days
for each row execute function private.guard_and_bump_schedule_revision();

create function public.persist_tournament_schedule(
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_payload jsonb
)
returns jsonb
language plpgsql
volatile
security invoker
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

revoke execute on function public.persist_tournament_schedule(uuid, bigint, jsonb)
  from public, anon, service_role;
grant execute on function public.persist_tournament_schedule(uuid, bigint, jsonb)
  to authenticated;

create function public.replace_division_resources(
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

revoke execute on function public.replace_division_resources(uuid, uuid, bigint, uuid[], jsonb)
  from public, anon, service_role;
grant execute on function public.replace_division_resources(uuid, uuid, bigint, uuid[], jsonb)
  to authenticated;

create function public.edit_event_day(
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

create function public.delete_last_event_day(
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

create function public.delete_court(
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

create function public.reorder_division(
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

create function public.delete_division(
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

revoke execute on function public.edit_event_day(uuid, uuid, bigint, integer, integer, jsonb) from public, anon, service_role;
revoke execute on function public.delete_last_event_day(uuid, uuid, bigint) from public, anon, service_role;
revoke execute on function public.delete_court(uuid, uuid, bigint) from public, anon, service_role;
revoke execute on function public.reorder_division(uuid, uuid, bigint, text) from public, anon, service_role;
revoke execute on function public.delete_division(uuid, uuid, bigint, text) from public, anon, service_role;
grant execute on function public.edit_event_day(uuid, uuid, bigint, integer, integer, jsonb) to authenticated;
grant execute on function public.delete_last_event_day(uuid, uuid, bigint) to authenticated;
grant execute on function public.delete_court(uuid, uuid, bigint) to authenticated;
grant execute on function public.reorder_division(uuid, uuid, bigint, text) to authenticated;
grant execute on function public.delete_division(uuid, uuid, bigint, text) to authenticated;

revoke all privileges on public.event_days, public.courts, public.divisions,
  public.division_courts, public.division_days from authenticated;
grant select on public.event_days, public.courts, public.divisions,
  public.division_courts, public.division_days to authenticated;
grant insert (tournament_id, day_date, day_order, start_minute, end_minute, breaks)
  on public.event_days to authenticated;
grant insert (tournament_id, court_no, name), update (name)
  on public.courts to authenticated;
grant insert (tournament_id, name, division_order), update (name)
  on public.divisions to authenticated;
