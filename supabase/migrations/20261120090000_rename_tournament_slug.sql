-- M42 (#410 P2): owners choose their tournament code (public_slug).
-- Plan: docs/publish-page-410-plan.md §P2 (security review 11/13).
--
--   * private.retired_slugs: every code a tournament has renamed away from.
--     No foreign key and no cascade: a retired code stays reserved for its
--     original tournament forever, even after that tournament is deleted, so an
--     old QR code, link, push or App join can never land on someone else's
--     event. The original tournament may take its own code back; the row is
--     kept when it does (it already belongs to that tournament).
--   * private.slug_rename_attempts: one row per rename attempt by an owner,
--     whatever the result. Never deleted; it is both the audit trail and the
--     rate-limit counter (5 per tournament per 24 hours, rate_limited rows
--     not counted). Codes are stored truncated to 128 characters.
--   * private.lock_slug(code): transaction advisory lock keyed by the code
--     value. The RPC takes it for the old and the new code (in string order),
--     the trigger for NEW.public_slug, before either reads retired_slugs.
--   * public.rename_tournament_slug_v1(tournament, code) → text result code.
--     The column grant on public_slug stays closed; this definer RPC is the
--     only owner path, and no service role is involved.
--   * private.guard_retired_slug(): BEFORE INSERT / UPDATE OF public_slug on
--     public.tournaments. A code retired by another tournament raises 23505
--     'tournament public_slug retired', so the create-tournament retry loop
--     (src/app/(app)/actions.ts) draws a fresh code exactly as for a live
--     unique collision.
--
-- Safe to re-run: the rollback (docs/rollback/rename-tournament-slug-down-m42.sql)
-- drops only the RPC and keeps the tables, helper and trigger, so applying
-- this file again after it must succeed.
set lock_timeout = '5s';

create table if not exists private.retired_slugs (
  slug text primary key,
  tournament_id uuid not null,
  retired_at timestamptz not null default pg_catalog.now()
);
revoke all on table private.retired_slugs from public, anon, authenticated, service_role;

create table if not exists private.slug_rename_attempts (
  id bigint generated always as identity primary key,
  tournament_id uuid not null,
  actor uuid not null,
  old_slug text,
  new_slug text,
  result text not null,
  attempted_at timestamptz not null default pg_catalog.now()
);
revoke all on table private.slug_rename_attempts from public, anon, authenticated, service_role;
revoke all on sequence private.slug_rename_attempts_id_seq from public, anon, authenticated, service_role;
-- The rate limit counts one tournament's recent attempts.
create index if not exists slug_rename_attempts_tournament_time_idx
  on private.slug_rename_attempts (tournament_id, attempted_at);

create or replace function private.lock_slug(p_slug text)
returns void
language sql
volatile
set search_path = ''
as $$
  select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('slug:' || p_slug, 0));
$$;
alter function private.lock_slug(text) owner to postgres;
revoke all on function private.lock_slug(text) from public, anon, authenticated, service_role;

create or replace function private.guard_retired_slug()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.lock_slug(new.public_slug);
  if exists (
    select 1 from private.retired_slugs as retired
    where retired.slug = new.public_slug and retired.tournament_id <> new.id
  ) then
    raise exception using errcode = 'unique_violation', message = 'tournament public_slug retired';
  end if;
  return new;
end;
$$;
alter function private.guard_retired_slug() owner to postgres;
revoke all on function private.guard_retired_slug() from public, anon, authenticated, service_role;

drop trigger if exists tournaments_guard_retired_slug on public.tournaments;
create trigger tournaments_guard_retired_slug
before insert or update of public_slug on public.tournaments
for each row
execute function private.guard_retired_slug();

-- Result codes: ok | unchanged | invalid | taken | rate_limited | not_found.
create or replace function public.rename_tournament_slug_v1(p_tournament_id uuid, p_slug text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_old text;
  v_attempt bigint;
  v_result text;
begin
  -- 1. Owner only. Nothing is recorded for anyone else, so a stranger cannot
  --    spend an owner's attempts.
  if not private.lock_owned_tournament(p_tournament_id) then
    return 'not_found';
  end if;

  select tournament.public_slug into v_old
  from public.tournaments as tournament
  where tournament.id = p_tournament_id;

  -- 2. Counted before any retired-code lookup, so the limit also bounds
  --    probing for codes. Serialized by the tournament lock above. Refused
  --    (rate_limited) rows are recorded but not counted: they never reach the
  --    lookup, and counting them would let retries extend the lockout.
  if (
    select pg_catalog.count(*) from private.slug_rename_attempts as attempt
    where attempt.tournament_id = p_tournament_id
      and attempt.result <> 'rate_limited'
      and attempt.attempted_at > pg_catalog.now() - interval '24 hours'
  ) >= 5 then
    insert into private.slug_rename_attempts (tournament_id, actor, old_slug, new_slug, result)
    values (p_tournament_id, v_actor, pg_catalog.left(v_old, 128), pg_catalog.left(p_slug, 128), 'rate_limited');
    return 'rate_limited';
  end if;

  -- 3. Record the attempt first. Its result is filled in below; a failure in
  --    the sub-block rolls back to the sub-block's savepoint, not past this row.
  insert into private.slug_rename_attempts (tournament_id, actor, old_slug, new_slug, result)
  -- The log keeps at most 128 characters of each code; validation below
  -- still sees the full input.
  values (p_tournament_id, v_actor, pg_catalog.left(v_old, 128), pg_catalog.left(p_slug, 128), 'pending')
  returning id into v_attempt;

  begin
    -- 4. Stricter than the table CHECK: alphanumeric at both ends, no '--'.
    if p_slug is null
      or pg_catalog.char_length(p_slug) not between 6 and 64
      or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
      v_result := 'invalid';
    -- 5.
    elsif p_slug = v_old then
      v_result := 'unchanged';
    else
      -- 6. Both codes, in one fixed order, so two renames cannot deadlock.
      perform private.lock_slug(least(v_old collate pg_catalog."C", p_slug collate pg_catalog."C"));
      perform private.lock_slug(greatest(v_old collate pg_catalog."C", p_slug collate pg_catalog."C"));

      -- 7.
      if exists (
        select 1 from private.retired_slugs as retired
        where retired.slug = p_slug and retired.tournament_id <> p_tournament_id
      ) then
        v_result := 'taken';
      else
        -- 8. The old code stays with this tournament for good.
        insert into private.retired_slugs as retired (slug, tournament_id)
        values (v_old, p_tournament_id)
        on conflict (slug) do update set retired_at = excluded.retired_at
          where retired.tournament_id = excluded.tournament_id;

        update public.tournaments as tournament
        set public_slug = p_slug
        where tournament.id = p_tournament_id;

        -- 9.
        v_result := 'ok';
      end if;
    end if;
  exception when unique_violation then
    -- A live code (unique constraint) or one retired meanwhile (trigger).
    v_result := 'taken';
  end;

  update private.slug_rename_attempts as attempt
  set result = v_result
  where attempt.id = v_attempt;

  return v_result;
end;
$$;
alter function public.rename_tournament_slug_v1(uuid, text) owner to postgres;
revoke all on function public.rename_tournament_slug_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.rename_tournament_slug_v1(uuid, text) to authenticated;

notify pgrst, 'reload schema';
reset lock_timeout;
