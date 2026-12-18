-- M17: award places per division ("取 X 名頒獎，其餘名次僅供參考").
-- Plan: docs/overall-dq-award-plan.md §2.2 (v3, approved 2026-10-22).
-- Rollback: docs/rollback/division-award-settings-down-m17.sql.
--
-- A separate table instead of a stage config key or a divisions column:
--   * stage config keys are whitelisted by functions this migration must not
--     redefine;
--   * public.divisions is behind the publish guard (only six columns may
--     change after publication) and its schedule_revision trigger would bump
--     the tournament revision on every save, making other open organiser
--     tabs fail with stale_revision.
-- This table has neither trigger, so the organiser may set or clear X at any
-- time (draft, published, during play): it changes no score or placement.
--
-- No row = not set = the public page shows no award line. Clearing = deleting
-- the row. Rows go away with their division (composite FK, cascade).
--
-- Writes go only through public.set_division_award_places_v1 (SECURITY
-- DEFINER; the ownership check inside it is the only write path). Reads:
-- anon sees rows of public tournaments, authenticated sees rows of the
-- tournaments it owns (the M15 split).
--
-- Additive only: no existing table, function, trigger, policy or grant is
-- changed. The FK takes SHARE ROW EXCLUSIVE on public.divisions while the
-- table is created, hence the lock timeout.
set local lock_timeout = '5s';

-- 1. Table ------------------------------------------------------------------
create table public.division_award_settings (
  division_id    uuid primary key,
  tournament_id  uuid not null,
  award_places   smallint not null,
  updated_at     timestamptz not null default now(),
  constraint division_award_settings_places_range
    check (award_places between 1 and 512),
  constraint division_award_settings_division_fk
    foreign key (division_id, tournament_id)
    references public.divisions (id, tournament_id) on delete cascade
);

alter table public.division_award_settings enable row level security;

-- Read only. No INSERT / UPDATE / DELETE policy and no write grant.
create policy division_award_settings_read_public on public.division_award_settings
  for select to anon
  using (private.tournament_is_public(tournament_id));
create policy division_award_settings_read_owner on public.division_award_settings
  for select to authenticated
  using (private.owns_tournament(tournament_id));

revoke all on table public.division_award_settings
  from public, anon, authenticated, service_role;
grant select on table public.division_award_settings to anon, authenticated;

-- 2. RPC --------------------------------------------------------------------
-- set_division_award_places_v1(division, X):
--   X in 1..512  -> upsert; X null -> delete (clear).
-- Codes: ok | invalid | not_found. A missing division, someone else's
-- division and a caller without a user id all answer not_found, so the RPC
-- cannot be used to probe which divisions exist. The tournament id always
-- comes from the division row, never from the caller. The range is checked
-- on the integer argument before the smallint cast, so no input raises
-- 22003 / 23514. No tournament state check: X changes no score or placement.
-- No schedule revision bump (no trigger on this table).
create function public.set_division_award_places_v1(
  p_division_id uuid,
  p_award_places integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_tid uuid;
begin
  -- 1-2. Arguments, before any read.
  if p_division_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid');
  end if;
  if p_award_places is not null
     and (p_award_places < 1 or p_award_places > 512) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid');
  end if;

  -- 3-4. Tournament from the division row; owner only. Missing division,
  -- non-owner and null uid answer the same.
  select division.tournament_id
  into v_tid
  from public.divisions as division
  join public.tournaments as tournament on tournament.id = division.tournament_id
  where division.id = p_division_id
    and (select auth.uid()) is not null
    and tournament.owner_id = (select auth.uid());

  if v_tid is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  -- 5. Same per-tournament lock as the other organiser writes; it re-checks
  -- ownership after the lock.
  if not private.lock_owned_tournament(v_tid) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  -- The division may have been deleted while waiting for the lock. Hold it
  -- (as the FK check would) so it cannot go away before the write below.
  perform 1
  from public.divisions as division
  where division.id = p_division_id
    and division.tournament_id = v_tid
  for key share;
  if not found then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  -- 6. Clear or upsert.
  if p_award_places is null then
    delete from public.division_award_settings as setting
    where setting.division_id = p_division_id
      and setting.tournament_id = v_tid;
  else
    insert into public.division_award_settings as setting (
      division_id, tournament_id, award_places, updated_at
    ) values (
      p_division_id, v_tid, p_award_places::smallint, pg_catalog.now()
    )
    on conflict (division_id) do update
    set award_places = excluded.award_places,
        updated_at = pg_catalog.now();
  end if;

  -- 7.
  return pg_catalog.jsonb_build_object('version', 1, 'ok', true, 'code', 'ok');
end;
$$;

alter function public.set_division_award_places_v1(uuid, integer) owner to postgres;
revoke all on function public.set_division_award_places_v1(uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.set_division_award_places_v1(uuid, integer)
  to authenticated;
