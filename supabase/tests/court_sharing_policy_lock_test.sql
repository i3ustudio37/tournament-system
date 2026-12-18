begin;
select no_plan();

-- #48 / #44 待決 2 (M11, 20261013090000_court_sharing_policy_lock.sql): the
-- court-sharing guard takes the tournament's advisory lock when a value
-- changes. Run ONLY through the runner:
--
--   scripts/pgtap-rollback-run.sh \
--     supabase/migrations/20261013090000_court_sharing_policy_lock.sql \
--     supabase/tests/court_sharing_policy_lock_test.sql
--
-- (Once M11 is applied locally the migration argument is redundant but
-- harmless: M11 is CREATE OR REPLACE.) The "another session holds the lock"
-- path needs two sessions: court_sharing_policy_lock_concurrency.sh.

create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text,
    true
  );
end;
$$;

create function pg_temp.policy(p_id uuid)
returns text language sql as $$
  select court_sharing || '|' || fill_idle_courts::text || '|' || schedule_revision::text
  from public.tournaments where id = p_id
$$;

-- Whether this backend holds the tournament's advisory lock (the
-- lock_owned_tournament key: an int8 key shows as classid/objid, objsubid 1).
create function pg_temp.holds_lock(p_id uuid)
returns boolean language sql as $$
  select exists (
    select 1
    from pg_catalog.pg_locks as held,
      lateral (select pg_catalog.hashtextextended(p_id::text, 684033561924879125::bigint) as key) as k
    where held.locktype = 'advisory'
      and held.pid = pg_catalog.pg_backend_pid()
      and held.granted
      and held.objsubid = 1
      and held.classid::bigint = ((k.key >> 32) & 4294967295)
      and held.objid::bigint = (k.key & 4294967295)
  )
$$;

grant execute on function pg_temp.policy(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 1. Catalog: only the body changed
-- ---------------------------------------------------------------------------
select ok(
  (select prosrc like '%pg_try_advisory_xact_lock%684033561924879125%'
   from pg_catalog.pg_proc where oid = 'private.guard_tournament_schedule_policy_v1()'::regprocedure),
  'the guard tries the lock_owned_tournament advisory key'
);
select is(
  (select prosecdef::text || '|' || provolatile::text || '|' || coalesce(proconfig::text, '') || '|' || coalesce(proacl::text, '')
   from pg_catalog.pg_proc where oid = 'private.guard_tournament_schedule_policy_v1()'::regprocedure),
  'false|v|{"search_path=\"\""}|{postgres=X/postgres}',
  'still invoker, volatile, empty search_path, and executable by nobody but its owner'
);
select is(
  (select pg_catalog.pg_get_triggerdef(oid) from pg_catalog.pg_trigger
   where tgrelid = 'public.tournaments'::regclass and tgname = 'tournaments_schedule_policy_guard'),
  'CREATE TRIGGER tournaments_schedule_policy_guard BEFORE UPDATE OF court_sharing, fill_idle_courts ON public.tournaments FOR EACH ROW EXECUTE FUNCTION private.guard_tournament_schedule_policy_v1()',
  'the trigger is unchanged'
);

-- ---------------------------------------------------------------------------
-- 2. Fixture
-- ---------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('f4800000-0000-4000-8000-000000000001', 'court-sharing-lock-owner@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  ('f4810000-0000-4000-8000-000000000001', 'f4800000-0000-4000-8000-000000000001', 'Privileged', 'court-lock-48-a'),
  ('f4810000-0000-4000-8000-000000000002', 'f4800000-0000-4000-8000-000000000001', 'Unchanged', 'court-lock-48-b'),
  ('f4810000-0000-4000-8000-000000000003', 'f4800000-0000-4000-8000-000000000001', 'Owner', 'court-lock-48-c'),
  ('f4810000-0000-4000-8000-000000000004', 'f4800000-0000-4000-8000-000000000001', 'Published', 'court-lock-48-d');
update public.tournaments set is_public = true, published_at = pg_catalog.now()
where id = 'f4810000-0000-4000-8000-000000000004';

-- ---------------------------------------------------------------------------
-- 3. Privileged path (no auth.uid(), RLS bypassed)
-- ---------------------------------------------------------------------------
select ok(not pg_temp.holds_lock('f4810000-0000-4000-8000-000000000001'), 'no lock before the change');
update public.tournaments set court_sharing = 'sequential' where id = 'f4810000-0000-4000-8000-000000000001';
select is(pg_temp.policy('f4810000-0000-4000-8000-000000000001'), 'sequential|true|1',
  'a privileged change still applies and bumps the revision once');
select ok(pg_temp.holds_lock('f4810000-0000-4000-8000-000000000001'),
  'a privileged change holds the tournament''s advisory lock until commit');

update public.tournaments set court_sharing = court_sharing, fill_idle_courts = fill_idle_courts
where id = 'f4810000-0000-4000-8000-000000000002';
select ok(not pg_temp.holds_lock('f4810000-0000-4000-8000-000000000002'),
  'an UPDATE OF the columns that changes nothing takes no lock');
select is(pg_temp.policy('f4810000-0000-4000-8000-000000000002'), 'alternate|true|0',
  'and does not bump the revision');

select throws_ok(
  $$ update public.tournaments set fill_idle_courts = false where id = 'f4810000-0000-4000-8000-000000000004' $$,
  '55000', 'tournament_published',
  'a privileged change to a published tournament is still refused'
);

-- ---------------------------------------------------------------------------
-- 4. Owner path: the update policy already holds the lock; the try re-enters
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.begin_request('f4800000-0000-4000-8000-000000000001');
update public.tournaments set fill_idle_courts = false where id = 'f4810000-0000-4000-8000-000000000003';
reset role;
select is(pg_temp.policy('f4810000-0000-4000-8000-000000000003'), 'alternate|false|1',
  'the owner''s change goes through (the lock is re-entrant) and bumps the revision once');
select ok(pg_temp.holds_lock('f4810000-0000-4000-8000-000000000003'), 'and the lock is held');

select * from finish();
rollback;
