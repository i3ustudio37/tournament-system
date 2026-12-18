-- M4: team staff and members (#4), tournament units (#13).
-- Additive only: nullable columns, one defaulted column, a wider publish
-- whitelist. Code that predates M4 keeps working against it.
--
-- Do not apply while a tournament is being played: ALTER TABLE takes a brief
-- ACCESS EXCLUSIVE lock; lock_timeout makes it fail fast instead of queueing.
set lock_timeout = '5s';

-- 0. Shared text rule ------------------------------------------------------
-- One rule for every public display string M4 adds (names and units), the
-- same character sets as src/lib/text/public-text.ts (shared case table).
create function private.public_text_valid_v1(p_text text, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text is not null
    and pg_catalog.length(p_text) between 1 and p_max
    -- no control or bidi-override characters (U+0000 cannot be stored in text at all)
    and p_text !~ '[\u0001-\u001F\u007F\u202A-\u202E\u2066-\u2069]'
    -- no leading or trailing blank (ASCII space set, NBSP, U+3000, U+FEFF, U+200B)
    and p_text !~ '^[ \t\n\r\f\v\u00A0\u3000\uFEFF\u200B]'
    and p_text !~ '[ \t\n\r\f\v\u00A0\u3000\uFEFF\u200B]$'
$$;

-- 1. Team staff and members -------------------------------------------------
alter table public.teams
  add column leader text
    constraint teams_leader_check
    check (leader is null or private.public_text_valid_v1(leader, 40)),
  add column manager text
    constraint teams_manager_check
    check (manager is null or private.public_text_valid_v1(manager, 40)),
  add column coach text
    constraint teams_coach_check
    check (coach is null or private.public_text_valid_v1(coach, 40)),
  add column member_1 text
    constraint teams_member_1_check
    check (member_1 is null or private.public_text_valid_v1(member_1, 40)),
  add column member_2 text
    constraint teams_member_2_check
    check (member_2 is null or private.public_text_valid_v1(member_2, 40)),
  add column member_3 text
    constraint teams_member_3_check
    check (member_3 is null or private.public_text_valid_v1(member_3, 40)),
  add column member_4 text
    constraint teams_member_4_check
    check (member_4 is null or private.public_text_valid_v1(member_4, 40));
-- No table grant change: anon already has table-level SELECT on teams (rows
-- gated by teams_public_read), authenticated has table-level INSERT/UPDATE
-- (rows gated by the owner policies). Accepted exposure: plan §6, §10 Q3 = A.

-- 2. Tournament units ------------------------------------------------------
-- Keys: supervisor 指導, host 主辦, executor 承辦, coHost 協辦, sponsor 贊助.
-- Canonical form: an empty category has no key (never an empty array).
create function private.tournament_units_valid_v1(p_units jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  unit_key text;
  unit_list jsonb;
  unit_item jsonb;
begin
  if p_units is null
    or pg_catalog.jsonb_typeof(p_units) <> 'object'
    or pg_catalog.octet_length(p_units::text) > 65536
  then
    return false;
  end if;

  for unit_key, unit_list in select key, value from pg_catalog.jsonb_each(p_units) loop
    if unit_key not in ('supervisor', 'host', 'executor', 'coHost', 'sponsor')
      or pg_catalog.jsonb_typeof(unit_list) <> 'array'
      or pg_catalog.jsonb_array_length(unit_list) not between 1 and 10
    then
      return false;
    end if;

    for unit_item in select value from pg_catalog.jsonb_array_elements(unit_list) loop
      if pg_catalog.jsonb_typeof(unit_item) <> 'string'
        or not private.public_text_valid_v1(unit_item #>> '{}', 100)
      then
        return false;
      end if;
    end loop;
  end loop;

  return true;
end;
$$;

alter table public.tournaments
  add column units jsonb not null default '{}'::jsonb
    constraint tournaments_units_valid
    check (private.tournament_units_valid_v1(units));

grant select (units) on public.tournaments to anon;
grant update (units) on public.tournaments to authenticated;
-- No INSERT grant: createTournament never sends units; new rows get '{}'.

-- 3. Function privileges ---------------------------------------------------
-- PostgreSQL checks EXECUTE on functions inside CHECK expressions as the
-- current role, on every INSERT and every UPDATE of the row (whatever column
-- changed). authenticated writes teams and tournaments directly through
-- PostgREST (createTournament INSERT gets the '{}' default; updateTournament,
-- addTeam, editTeam, imports), so both validators must be executable by
-- authenticated. They are pure and touch no table; private is not exposed
-- by PostgREST. anon never writes these tables and gets nothing.
revoke all on function private.public_text_valid_v1(text, integer)
  from public, anon, authenticated, service_role;
revoke all on function private.tournament_units_valid_v1(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.public_text_valid_v1(text, integer)
  to authenticated, service_role;
grant execute on function private.tournament_units_valid_v1(jsonb)
  to authenticated, service_role;

-- 4. Publish whitelist ------------------------------------------------------
-- Staff and member names stay editable after publication, like name and org
-- (plan §10 Q1). Copied verbatim from 20260925130000_publish_locks.sql:4-95
-- (the only definition); only the teams branch changes. CREATE OR REPLACE
-- keeps the owner and ACL. Still locked once published: id, tournament_id,
-- division_id, seed, team_no, INSERT and DELETE.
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
        and (pg_catalog.to_jsonb(new) - array[
          'name', 'org', 'leader', 'manager', 'coach',
          'member_1', 'member_2', 'member_3', 'member_4'
        ])
          is not distinct from (pg_catalog.to_jsonb(old) - array[
          'name', 'org', 'leader', 'manager', 'coach',
          'member_1', 'member_2', 'member_3', 'member_4'
        ]) then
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

reset lock_timeout;
