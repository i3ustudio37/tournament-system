begin;
select no_plan();

-- #44 共用場地排法 (M10, 20261012090000_court_sharing_policy.sql).
-- Plan: docs/shared-courts-44-plan.md §4, §8.2. Run ONLY through the runner:
--
--   scripts/pgtap-rollback-run.sh \
--     supabase/migrations/20261012090000_court_sharing_policy.sql \
--     supabase/tests/court_sharing_policy_test.sql
--
-- (Once M10 is applied to the local DB the migration argument is redundant
-- but harmless: M10 is safe to re-run.) The backfill of existing rows is
-- rehearsed in court_sharing_policy_rollback_test.sql (down -> insert -> M10).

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

create function pg_temp.row_count(p_sql text)
returns bigint language plpgsql as $$
declare
  affected bigint;
begin
  execute p_sql;
  get diagnostics affected = row_count;
  return affected;
end;
$$;

create function pg_temp.policy(p_id uuid)
returns text language sql as $$
  select court_sharing || '|' || fill_idle_courts::text || '|' || schedule_revision::text
  from public.tournaments where id = p_id
$$;

create function pg_temp.column_grants(p_grantee text, p_privilege text)
returns text language sql stable as $$
  select pg_catalog.string_agg(column_name::text, ',' order by column_name)
  from information_schema.column_privileges
  where table_schema = 'public' and table_name = 'tournaments'
    and grantee = p_grantee and privilege_type = p_privilege
$$;

grant execute on function pg_temp.policy(uuid) to authenticated;
grant execute on function pg_temp.row_count(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 1. Columns, defaults, CHECK, NOT NULL
-- ---------------------------------------------------------------------------
select is(
  (select data_type || '|' || is_nullable || '|' || column_default
   from information_schema.columns
   where table_schema = 'public' and table_name = 'tournaments' and column_name = 'court_sharing'),
  'text|NO|''alternate''::text',
  'court_sharing is text NOT NULL with default alternate (new tournaments 輪流)'
);
select is(
  (select data_type || '|' || is_nullable || '|' || column_default
   from information_schema.columns
   where table_schema = 'public' and table_name = 'tournaments' and column_name = 'fill_idle_courts'),
  'boolean|NO|true',
  'fill_idle_courts is boolean NOT NULL with default true'
);
select is(
  (select pg_catalog.pg_get_constraintdef(oid) from pg_catalog.pg_constraint
   where conname = 'tournaments_court_sharing_check' and conrelid = 'public.tournaments'::regclass),
  'CHECK ((court_sharing = ANY (ARRAY[''sequential''::text, ''alternate''::text])))',
  'court_sharing only allows sequential and alternate'
);

-- ---------------------------------------------------------------------------
-- 2. Fixture: owner, stranger; one draft, one published, one public-not-published
-- ---------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('f4400000-0000-4000-8000-000000000001', 'court-sharing-owner@example.test'),
  ('f4400000-0000-4000-8000-000000000002', 'court-sharing-stranger@example.test');
-- Only the four columns createTournament sends: the rest are defaults.
insert into public.tournaments (id, owner_id, name, public_slug) values
  ('f4410000-0000-4000-8000-000000000001', 'f4400000-0000-4000-8000-000000000001', 'Draft', 'court-sharing-44-draft'),
  ('f4410000-0000-4000-8000-000000000002', 'f4400000-0000-4000-8000-000000000001', 'Published', 'court-sharing-44-pub'),
  ('f4410000-0000-4000-8000-000000000003', 'f4400000-0000-4000-8000-000000000001', 'Public', 'court-sharing-44-public');
update public.tournaments set is_public = true, published_at = pg_catalog.now()
where id = 'f4410000-0000-4000-8000-000000000002';
update public.tournaments set is_public = true
where id = 'f4410000-0000-4000-8000-000000000003';

select is(
  pg_temp.policy('f4410000-0000-4000-8000-000000000001'),
  'alternate|true|0',
  'a tournament inserted with only the four createTournament columns is 輪流 + 空場往前補'
);

select throws_ok(
  $$ update public.tournaments set court_sharing = 'x' where id = 'f4410000-0000-4000-8000-000000000001' $$,
  '23514', null,
  'an unknown court_sharing value is rejected by the CHECK'
);
select throws_ok(
  $$ update public.tournaments set fill_idle_courts = null where id = 'f4410000-0000-4000-8000-000000000001' $$,
  '23502', null,
  'fill_idle_courts cannot be null'
);

-- ---------------------------------------------------------------------------
-- 3. Grants (exact lists, plan §4.3)
-- ---------------------------------------------------------------------------
-- M16b (#173) revoked every anon column grant on tournaments, so the new
-- columns (and every other one) are absent from anon's SELECT list.
select is(
  pg_temp.column_grants('anon', 'SELECT'),
  null::text,
  'anon SELECT does not include the new columns (no anon column grant at all after M16b)'
);
select is(
  pg_temp.column_grants('authenticated', 'UPDATE'),
  case when exists (select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tournaments' and column_name = 'listed_in_directory')
    then 'court_sharing,fill_idle_courts,listed_in_directory,name,units,venue'
    else 'court_sharing,fill_idle_courts,name,units,venue'
  end,
  'authenticated UPDATE is name, units, venue plus M10 and, when applied, M12'
);
select is(
  pg_temp.column_grants('authenticated', 'INSERT'),
  'name,owner_id,public_slug,venue',
  'authenticated INSERT is unchanged: new rows take the defaults'
);
select ok(
  not pg_catalog.has_column_privilege('anon', 'public.tournaments', 'court_sharing', 'SELECT')
  and not pg_catalog.has_column_privilege('anon', 'public.tournaments', 'fill_idle_courts', 'SELECT')
  and not pg_catalog.has_column_privilege('anon', 'public.tournaments', 'court_sharing', 'UPDATE'),
  'anon can neither read nor write the new columns'
);

-- ---------------------------------------------------------------------------
-- 4. Trigger function: invoker, empty search_path, no EXECUTE for anyone
-- ---------------------------------------------------------------------------
select is(
  (select pg_catalog.array_to_string(proconfig, ',') || '|' || prosecdef::text || '|' || provolatile::text
   from pg_catalog.pg_proc
   where oid = 'private.guard_tournament_schedule_policy_v1()'::regprocedure),
  'search_path=""|false|v',
  'the guard is a volatile invoker function with search_path = '''''
);
select ok(
  not pg_catalog.has_function_privilege('anon', 'private.guard_tournament_schedule_policy_v1()', 'EXECUTE')
  and not pg_catalog.has_function_privilege('authenticated', 'private.guard_tournament_schedule_policy_v1()', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'private.guard_tournament_schedule_policy_v1()', 'EXECUTE'),
  'nobody but the owner can EXECUTE the guard (it runs as a trigger only)'
);
select is(
  (select coalesce(proacl::text, '')
   from pg_catalog.pg_proc
   where oid = 'private.guard_tournament_schedule_policy_v1()'::regprocedure),
  '{postgres=X/postgres}',
  'the guard ACL holds only its owner'
);
select is(
  (select pg_catalog.pg_get_triggerdef(oid) from pg_catalog.pg_trigger
   where tgname = 'tournaments_schedule_policy_guard' and tgrelid = 'public.tournaments'::regclass),
  'CREATE TRIGGER tournaments_schedule_policy_guard BEFORE UPDATE OF court_sharing, fill_idle_courts ON public.tournaments FOR EACH ROW EXECUTE FUNCTION private.guard_tournament_schedule_policy_v1()',
  'the guard fires before UPDATE OF the two columns only'
);

-- ---------------------------------------------------------------------------
-- 5. Owner writes as authenticated: revision bump, publish lock, RLS
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('f4400000-0000-4000-8000-000000000001');
set local role authenticated;

select is(
  pg_temp.row_count($$ update public.tournaments set court_sharing = 'sequential'
                       where id = 'f4410000-0000-4000-8000-000000000001' $$),
  1::bigint,
  'the owner can change court_sharing on a draft tournament'
);
select is(
  pg_temp.policy('f4410000-0000-4000-8000-000000000001'),
  'sequential|true|1',
  'changing court_sharing bumps schedule_revision by one'
);
select is(
  pg_temp.row_count($$ update public.tournaments set fill_idle_courts = false
                       where id = 'f4410000-0000-4000-8000-000000000001' $$),
  1::bigint,
  'the owner can change fill_idle_courts'
);
select is(
  pg_temp.policy('f4410000-0000-4000-8000-000000000001'),
  'sequential|false|2',
  'changing fill_idle_courts bumps schedule_revision by one'
);
select is(
  pg_temp.row_count($$ update public.tournaments set court_sharing = 'sequential', fill_idle_courts = false
                       where id = 'f4410000-0000-4000-8000-000000000001' $$),
  1::bigint,
  'writing the same values succeeds'
);
select is(
  pg_temp.policy('f4410000-0000-4000-8000-000000000001'),
  'sequential|false|2',
  'writing the same values does not bump schedule_revision'
);
select is(
  pg_temp.row_count($$ update public.tournaments set name = 'Draft renamed'
                       where id = 'f4410000-0000-4000-8000-000000000001' $$),
  1::bigint,
  'a rename does not touch the guard'
);
select is(
  pg_temp.policy('f4410000-0000-4000-8000-000000000001'),
  'sequential|false|2',
  'a rename does not bump schedule_revision'
);

select throws_ok(
  $$ update public.tournaments set court_sharing = 'sequential'
     where id = 'f4410000-0000-4000-8000-000000000002' $$,
  '55000', 'tournament_published',
  'a published tournament refuses a court_sharing change'
);
select throws_ok(
  $$ update public.tournaments set fill_idle_courts = false
     where id = 'f4410000-0000-4000-8000-000000000003' $$,
  '55000', 'tournament_published',
  'is_public without published_at also refuses (plan §4.2)'
);
select is(
  pg_temp.row_count($$ update public.tournaments set court_sharing = 'alternate', fill_idle_courts = true
                       where id = 'f4410000-0000-4000-8000-000000000002' $$),
  1::bigint,
  'a published tournament accepts an update that leaves both values unchanged'
);
select is(
  pg_temp.row_count($$ update public.tournaments set name = 'Published renamed'
                       where id = 'f4410000-0000-4000-8000-000000000002' $$),
  1::bigint,
  'a published tournament can still be renamed'
);

reset role;
select is(
  pg_temp.policy('f4410000-0000-4000-8000-000000000002'),
  'alternate|true|0',
  'the published tournament keeps its values and revision'
);

select pg_temp.begin_request('f4400000-0000-4000-8000-000000000002');
set local role authenticated;
select is(
  pg_temp.row_count($$ update public.tournaments set court_sharing = 'sequential'
                       where id = 'f4410000-0000-4000-8000-000000000001' $$),
  0::bigint,
  'someone else cannot change the setting (RLS: zero rows)'
);
reset role;
select is(
  pg_temp.policy('f4410000-0000-4000-8000-000000000001'),
  'sequential|false|2',
  'the stranger''s update changed nothing'
);

select pg_temp.begin_request('f4400000-0000-4000-8000-000000000002');
set local role authenticated;
-- M15 (#172) made tournaments_public_read anon only and M16b (#173) dropped
-- it, so a signed-in stranger does not see the public row (public pages read
-- it through get_public_tournament_v1).
select ok(
  not exists (select 1 from public.tournaments where id = 'f4410000-0000-4000-8000-000000000003'),
  'a stranger cannot see the public tournament (only the owner policies apply to authenticated)'
);
-- With the row invisible, this zero now comes from SELECT visibility, not
-- from the owner-only UPDATE policy (accepted as P4 in the #172 plan).
select is(
  pg_temp.row_count($$ update public.tournaments set fill_idle_courts = false
                       where id = 'f4410000-0000-4000-8000-000000000003' $$),
  0::bigint,
  'and cannot change its setting (zero rows)'
);
reset role;
select is(
  pg_temp.policy('f4410000-0000-4000-8000-000000000003'),
  'alternate|true|0',
  'the public tournament is unchanged'
);

-- The trigger guards every role, not only authenticated.
select throws_ok(
  $$ update public.tournaments set court_sharing = 'sequential'
     where id = 'f4410000-0000-4000-8000-000000000002' $$,
  '55000', 'tournament_published',
  'a database-level write to a published tournament is refused too'
);

-- After the publication is withdrawn the settings are editable again.
update public.tournaments set is_public = false, published_at = null
where id = 'f4410000-0000-4000-8000-000000000002';
select pg_temp.begin_request('f4400000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.row_count($$ update public.tournaments set court_sharing = 'sequential'
                       where id = 'f4410000-0000-4000-8000-000000000002' $$),
  1::bigint,
  'once unpublished the owner can change the setting again'
);
reset role;
select is(
  pg_temp.policy('f4410000-0000-4000-8000-000000000002'),
  'sequential|true|1',
  'and the change bumps schedule_revision'
);

-- anon has no UPDATE privilege on the columns at all.
set local role anon;
select throws_ok(
  $$ update public.tournaments set court_sharing = 'alternate'
     where id = 'f4410000-0000-4000-8000-000000000001' $$,
  '42501', null,
  'anon cannot update court_sharing'
);
select throws_ok(
  $$ select court_sharing from public.tournaments limit 1 $$,
  '42501', null,
  'anon cannot select court_sharing'
);
reset role;

select * from finish();
rollback;
