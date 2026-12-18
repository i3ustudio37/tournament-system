-- #48 / #44 待決 2（M11）：共用場地設定的 trigger 取賽事的 advisory lock。
--
-- M10's guard (private.guard_tournament_schedule_policy_v1) bumps
-- schedule_revision when court_sharing / fill_idle_courts change. An owner's
-- UPDATE already holds the tournament's advisory lock — the update policy runs
-- private.lock_owned_tournament before the row is touched — so it serializes
-- with every schedule-writing RPC. A privileged UPDATE (SQL editor,
-- service_role, postgres) bypasses RLS and took no lock: a change landing in
-- the middle of an owner's RPC made that RPC see revision +2 and fail closed.
--
-- Now the trigger takes the same key (hashtextextended(id, 684033561924879125),
-- the key lock_owned_tournament and the roster/units triggers use) with
-- pg_try_advisory_xact_lock, and only when a value actually changes:
--
--   * owner path: the policy already holds it in this transaction, and
--     advisory locks are re-entrant, so the try always succeeds.
--   * privileged path, tournament idle: the lock is taken and held to commit,
--     so a schedule RPC that starts afterwards waits for this change.
--   * privileged path, an RPC in flight: raise 55P03 'tournament_busy' at
--     once. Not a blocking wait: by the time a BEFORE trigger runs, this
--     UPDATE already holds the row lock, and the RPC will want that row to
--     bump schedule_revision — waiting here would deadlock. The manual edit
--     yields and can simply be run again; the owner's RPC is not broken.
--
-- Only the function body changes: same name, signature, owner, ACL (revoked
-- from public/anon/authenticated/service_role) and trigger. Nothing else, no
-- data. Rollback: docs/rollback/48-down-m11.sql restores M10's body.

set lock_timeout = '5s';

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

  -- Serialize with the owner's schedule RPCs; see the header for why "try".
  if not pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtextextended(old.id::text, 684033561924879125::bigint)
  ) then
    raise exception using
      errcode = '55P03',
      message = 'tournament_busy',
      hint = 'A schedule change for this tournament is in progress; run the update again.';
  end if;

  if old.published_at is not null or old.is_public then
    raise exception using errcode = '55000', message = 'tournament_published';
  end if;

  new.schedule_revision := old.schedule_revision + 1;
  return new;
end;
$$;

-- CREATE OR REPLACE keeps the ACL; restate it so the migration is the record.
revoke all on function private.guard_tournament_schedule_policy_v1()
  from public, anon, authenticated, service_role;

reset lock_timeout;
