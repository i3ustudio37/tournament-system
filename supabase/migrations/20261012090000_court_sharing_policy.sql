-- #44 共用場地排法（M10）。計畫：docs/shared-courts-44-plan.md §4。
--
-- Two tournament-level scheduling settings:
--   court_sharing     'sequential' (一組先打完, the engine's pre-#44 order)
--                     'alternate'  (輪流: fewer rounds played goes first on a tie)
--   fill_idle_courts  空場往前補; only meaningful for 'alternate'.
--
-- Existing rows: the add-column default backfills 'sequential' / true, so
-- every tournament created before this migration keeps its schedule bit for
-- bit. The default is then switched to 'alternate', so tournaments created
-- afterwards (createTournament inserts only owner_id, name, venue,
-- public_slug) get 輪流. A constant default does not rewrite the table.
--
-- Writes: authenticated gets column-level UPDATE on the two columns; the
-- existing owner-only update policy (which already takes the publish/cancel
-- advisory lock through private.lock_owned_tournament) still applies. No
-- INSERT grant and no anon SELECT: new rows take the defaults, and the public
-- page / API never show the setting.
--
-- Publish lock: once published (published_at set or is_public true) a change
-- to either column raises 55000 'tournament_published'. A change bumps
-- schedule_revision so a read -> trial -> write CAS cannot miss it.
--
-- RPCs MUST NOT set these two columns. The trigger's bump does not mark
-- private.schedule_revision_markers, so an RPC that also called
-- ensure_schedule_revision_bumped in the same transaction would see +2 and
-- fail its expected + 1 invariant.
--
-- Rollback: docs/rollback/44-down-m10.sql (+ 44-down.md).

set lock_timeout = '5s';

alter table public.tournaments
  add column if not exists court_sharing text not null default 'sequential'
    constraint tournaments_court_sharing_check check (court_sharing in ('sequential', 'alternate')),
  add column if not exists fill_idle_courts boolean not null default true;

-- Existing rows were backfilled with sequential / true above. New ones alternate.
alter table public.tournaments alter column court_sharing set default 'alternate';

grant update (court_sharing, fill_idle_courts) on public.tournaments to authenticated;

-- Invoker trigger function: it only reads OLD/NEW, so it needs no privileges.
create or replace function private.guard_tournament_schedule_policy_v1()
returns trigger
language plpgsql
volatile
set search_path = ''
as $$
begin
  if (new.court_sharing, new.fill_idle_courts)
    is not distinct from (old.court_sharing, old.fill_idle_courts)
  then
    return new;
  end if;

  if old.published_at is not null or old.is_public then
    raise exception using errcode = '55000', message = 'tournament_published';
  end if;

  new.schedule_revision := old.schedule_revision + 1;
  return new;
end;
$$;

-- A trigger function is not called through EXECUTE by the writer: revoke only.
revoke all on function private.guard_tournament_schedule_policy_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists tournaments_schedule_policy_guard on public.tournaments;
create trigger tournaments_schedule_policy_guard
  before update of court_sharing, fill_idle_courts on public.tournaments
  for each row execute function private.guard_tournament_schedule_policy_v1();

reset lock_timeout;
