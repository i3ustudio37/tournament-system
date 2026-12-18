begin;
select plan(89);
-- M17 (20261022150000_division_award_settings.sql): award places per division.
-- Plan: docs/overall-dq-award-plan.md §2.2 and §3 W1 (pgTAP list).
--
-- Run ONLY through the rollback runner (pgTAP is installed inside the same
-- rolled-back transaction when the DB does not have it):
--   printf 'create extension if not exists pgtap with schema extensions;\n' > /tmp/pgtap-prelude.sql
--   scripts/pgtap-rollback-run.sh /tmp/pgtap-prelude.sql supabase/tests/division_award_settings_test.sql
-- When M17 is not applied to the local DB yet, pass
-- supabase/migrations/20261022150000_division_award_settings.sql right after
-- the prelude. The down -> up rehearsal is
-- division_award_settings_rollback_test.sql.
--
-- The anon expectations follow M18c (#181 S3,
-- 20261023120000_revoke_public_child_reads.sql): anon has no SELECT and no
-- public-read policy on the table and reads public award places only through
-- get_public_board_v1. Without M18c applied locally, pass that migration last,
-- before the test.
--
-- Fixture: owner O owns TD (draft, private; divisions D11 and D12),
-- TP (published, public; D21) and TG (published, public, one match playing;
-- D31). X owns TX (published, public; D41).

create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text,
    true
  );
end;
$$;

-- authenticated role, but no user id in the request.
create function pg_temp.begin_no_uid()
returns void language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', '', true);
  perform pg_catalog.set_config('request.jwt.claims', '{"role":"authenticated"}', true);
end;
$$;

create function pg_temp.begin_anon()
returns void language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', '', true);
  perform pg_catalog.set_config('request.jwt.claims', '{"role":"anon"}', true);
end;
$$;

-- One line per policy: name|cmd|permissive|roles|using|with check.
create function pg_temp.policy_set(p_table regclass)
returns setof text language sql stable set search_path = '' as $$
  select policy.polname::text || '|' || policy.polcmd::text || '|' || policy.polpermissive::text || '|'
    || coalesce((select pg_catalog.string_agg(role.rolname::text, ',' order by role.rolname)
                 from pg_catalog.pg_roles as role where role.oid = any(policy.polroles)), 'public') || '|'
    || coalesce(pg_catalog.pg_get_expr(policy.polqual, policy.polrelid), '') || '|'
    || coalesce(pg_catalog.pg_get_expr(policy.polwithcheck, policy.polrelid), '')
  from pg_catalog.pg_policy as policy
  where policy.polrelid = p_table
  order by policy.polname
$$;

-- division id -> award_places (null when there is no row), read as postgres.
create function pg_temp.places(p_division uuid)
returns smallint language sql stable set search_path = '' as $$
  select setting.award_places from public.division_award_settings as setting
  where setting.division_id = p_division
$$;

create function pg_temp.rev(p_tournament uuid)
returns bigint language sql stable set search_path = '' as $$
  select tournament.schedule_revision from public.tournaments as tournament
  where tournament.id = p_tournament
$$;

create function pg_temp.division_row(p_division uuid)
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.to_jsonb(division) from public.divisions as division
  where division.id = p_division
$$;

-- 0. Fixture (as postgres, before publishing) ----------------------------------
insert into auth.users (id, email) values
  ('f1770000-0000-4000-8000-000000000001', 'award-m17-owner@example.test'),
  ('f1770000-0000-4000-8000-000000000002', 'award-m17-other@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  ('f1771000-0000-4000-8000-000000000001', 'f1770000-0000-4000-8000-000000000001', 'M17 TD', 'm17-award-td'),
  ('f1771000-0000-4000-8000-000000000002', 'f1770000-0000-4000-8000-000000000001', 'M17 TP', 'm17-award-tp'),
  ('f1771000-0000-4000-8000-000000000003', 'f1770000-0000-4000-8000-000000000001', 'M17 TG', 'm17-award-tg'),
  ('f1771000-0000-4000-8000-000000000004', 'f1770000-0000-4000-8000-000000000002', 'M17 TX', 'm17-award-tx');
insert into public.divisions (id, tournament_id, name, division_order) values
  ('f1772000-0000-4000-8000-000000000011', 'f1771000-0000-4000-8000-000000000001', 'D11', 1),
  ('f1772000-0000-4000-8000-000000000012', 'f1771000-0000-4000-8000-000000000001', 'D12', 2),
  ('f1772000-0000-4000-8000-000000000021', 'f1771000-0000-4000-8000-000000000002', 'D21', 1),
  ('f1772000-0000-4000-8000-000000000031', 'f1771000-0000-4000-8000-000000000003', 'D31', 1),
  ('f1772000-0000-4000-8000-000000000041', 'f1771000-0000-4000-8000-000000000004', 'D41', 1);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('f1774000-0000-4000-8000-000000000031', 'f1771000-0000-4000-8000-000000000003',
   'f1772000-0000-4000-8000-000000000031', 1, 'Final', 'single_elim',
   '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');
insert into public.matches (tournament_id, division_id, stage_id, match_key, round_no) values
  ('f1771000-0000-4000-8000-000000000003', 'f1772000-0000-4000-8000-000000000031',
   'f1774000-0000-4000-8000-000000000031', 'se:r1:m1', 1);
update public.tournaments set is_public = true, published_at = pg_catalog.now()
where id in ('f1771000-0000-4000-8000-000000000002', 'f1771000-0000-4000-8000-000000000003',
             'f1771000-0000-4000-8000-000000000004');
update public.matches set status = 'playing'::public.match_status
where stage_id = 'f1774000-0000-4000-8000-000000000031' and match_key = 'se:r1:m1';

create temporary table saved (name text primary key, value jsonb);
insert into saved
select 'rev_' || pg_catalog.right(tournament.id::text, 1), pg_catalog.to_jsonb(tournament.schedule_revision)
from public.tournaments as tournament
where tournament.id::text like 'f1771000-%';
insert into saved
select 'div_' || pg_catalog.right(division.id::text, 2), pg_catalog.to_jsonb(division)
from public.divisions as division
where division.id::text like 'f1772000-%';

select ok(
  (select published_at is null and not is_public from public.tournaments where id = 'f1771000-0000-4000-8000-000000000001')
  and (select published_at is not null and is_public from public.tournaments where id = 'f1771000-0000-4000-8000-000000000002')
  and exists (select 1 from public.matches where stage_id = 'f1774000-0000-4000-8000-000000000031'
              and status = 'playing'::public.match_status),
  'FIXTURE: TD is a private draft, TP is published, TG has a match in play');

-- 1. Catalog -------------------------------------------------------------------
select has_table('public', 'division_award_settings', 'CATALOG: the table exists');
select is(
  (select pg_catalog.string_agg(attribute.attname || ':' || pg_catalog.format_type(attribute.atttypid, attribute.atttypmod)
     || ':' || attribute.attnotnull::text || ':' || coalesce(pg_catalog.pg_get_expr(def.adbin, def.adrelid), ''),
     ',' order by attribute.attnum)
   from pg_catalog.pg_attribute as attribute
   left join pg_catalog.pg_attrdef as def on def.adrelid = attribute.attrelid and def.adnum = attribute.attnum
   where attribute.attrelid = 'public.division_award_settings'::regclass
     and attribute.attnum > 0 and not attribute.attisdropped),
  'division_id:uuid:true:,tournament_id:uuid:true:,award_places:smallint:true:,'
  || 'updated_at:timestamp with time zone:true:now()',
  'CATALOG: columns, types, not null and default exactly as plan §2.2');
select is(
  (select pg_catalog.string_agg(constraint_row.conname || '=' || pg_catalog.pg_get_constraintdef(constraint_row.oid),
     ' ; ' order by constraint_row.conname)
   from pg_catalog.pg_constraint as constraint_row
   where constraint_row.conrelid = 'public.division_award_settings'::regclass),
  'division_award_settings_division_fk=FOREIGN KEY (division_id, tournament_id) REFERENCES divisions(id, tournament_id) ON DELETE CASCADE ; '
  || 'division_award_settings_pkey=PRIMARY KEY (division_id) ; '
  || 'division_award_settings_places_range=CHECK (((award_places >= 1) AND (award_places <= 512)))',
  'CATALOG: primary key, composite cascade FK to divisions and the named 1..512 check');
select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'public.division_award_settings'::regclass),
  'CATALOG: row level security is enabled');
select results_eq(
  $$select * from pg_temp.policy_set('public.division_award_settings')$$,
  $$select pg_catalog.unnest(array[
    'division_award_settings_read_owner|r|true|authenticated|private.owns_tournament(tournament_id)|'
  ]::text[])$$,
  'CATALOG: exactly the owner (authenticated) SELECT policy (M18c dropped the anon one), no write policy');
select is(
  (select relacl::text from pg_catalog.pg_class where oid = 'public.division_award_settings'::regclass),
  '{postgres=arwdDxtm/postgres,authenticated=r/postgres}',
  'CATALOG: table ACL is SELECT for authenticated only (anon since M18c, service_role and PUBLIC hold nothing)');
select ok(
  not exists (select 1 from pg_catalog.pg_attribute
              where attrelid = 'public.division_award_settings'::regclass and attacl is not null),
  'CATALOG: no column-level grants');
select is(
  (select pg_catalog.count(*)::integer from pg_catalog.pg_trigger
   where tgrelid = 'public.division_award_settings'::regclass and not tgisinternal
     and tgname not like '%\_notify\_public\_board\_%'),
  0, 'CATALOG: no trigger on the table (no schedule revision bump)');
select ok(
  not has_table_privilege('anon', 'public.division_award_settings', 'INSERT')
  and not has_table_privilege('anon', 'public.division_award_settings', 'UPDATE')
  and not has_table_privilege('anon', 'public.division_award_settings', 'DELETE')
  and not has_table_privilege('anon', 'public.division_award_settings', 'TRUNCATE'),
  'PRIVILEGES: anon has no INSERT, UPDATE, DELETE or TRUNCATE');
select ok(
  not has_table_privilege('authenticated', 'public.division_award_settings', 'INSERT')
  and not has_table_privilege('authenticated', 'public.division_award_settings', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.division_award_settings', 'DELETE')
  and not has_table_privilege('authenticated', 'public.division_award_settings', 'TRUNCATE'),
  'PRIVILEGES: authenticated has no INSERT, UPDATE, DELETE or TRUNCATE');
select ok(
  not has_table_privilege('anon', 'public.division_award_settings', 'SELECT')
  and has_table_privilege('authenticated', 'public.division_award_settings', 'SELECT')
  and not has_table_privilege('service_role', 'public.division_award_settings', 'SELECT'),
  'PRIVILEGES: SELECT for authenticated only; anon (M18c) and service_role hold none');

select is(
  (select procedure.prosecdef::text || '|' || (procedure.proconfig = array['search_path=""'])::text || '|'
     || pg_catalog.pg_get_userbyid(procedure.proowner) || '|' || procedure.provolatile::text || '|'
     || pg_catalog.pg_get_function_result(procedure.oid)
   from pg_catalog.pg_proc as procedure
   where procedure.oid = 'public.set_division_award_places_v1(uuid, integer)'::regprocedure),
  'true|true|postgres|v|jsonb',
  'CATALOG: the RPC is SECURITY DEFINER, search_path empty, owned by postgres, volatile, returns jsonb');
select is(
  (select proacl::text from pg_catalog.pg_proc
   where oid = 'public.set_division_award_places_v1(uuid, integer)'::regprocedure),
  '{postgres=X/postgres,authenticated=X/postgres}',
  'CATALOG: function ACL is EXECUTE for authenticated only (no PUBLIC, anon or service_role)');
select ok(
  has_function_privilege('authenticated', 'public.set_division_award_places_v1(uuid, integer)', 'EXECUTE'),
  'PRIVILEGES: authenticated may execute the RPC');
select ok(
  not has_function_privilege('anon', 'public.set_division_award_places_v1(uuid, integer)', 'EXECUTE'),
  'PRIVILEGES: anon may not execute the RPC');
select ok(
  not has_function_privilege('service_role', 'public.set_division_award_places_v1(uuid, integer)', 'EXECUTE'),
  'PRIVILEGES: service_role may not execute the RPC');
select is(
  (select pg_catalog.count(*)::integer from pg_catalog.pg_proc
   where proname = 'set_division_award_places_v1'),
  1, 'CATALOG: exactly one overload of the RPC');

-- 2. Owner on a draft tournament (TD / D11) ------------------------------------
select pg_temp.begin_request('f1770000-0000-4000-8000-000000000001');
set local role authenticated;
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000011', 3),
  '{"version":1,"ok":true,"code":"ok"}'::jsonb, 'DRAFT: owner sets X = 3');
select results_eq(
  $$select division_id, tournament_id, award_places from public.division_award_settings
    where division_id = 'f1772000-0000-4000-8000-000000000011'$$,
  $$values ('f1772000-0000-4000-8000-000000000011'::uuid, 'f1771000-0000-4000-8000-000000000001'::uuid, 3::smallint)$$,
  'DRAFT: the owner reads the row back; tournament_id comes from the division');
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000011', 5),
  '{"version":1,"ok":true,"code":"ok"}'::jsonb, 'DRAFT: owner changes X to 5');
select results_eq(
  $$select award_places from public.division_award_settings$$,
  $$values (5::smallint)$$,
  'DRAFT: still one row, now 5 (upsert, not a second row)');
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000011', null),
  '{"version":1,"ok":true,"code":"ok"}'::jsonb, 'DRAFT: owner clears X');
select is_empty($$select 1 from public.division_award_settings where division_id = 'f1772000-0000-4000-8000-000000000011'$$,
  'DRAFT: clearing deletes the row');
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000011', null),
  '{"version":1,"ok":true,"code":"ok"}'::jsonb, 'DRAFT: clearing again (no row) is still ok');
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000011', 1),
  '{"version":1,"ok":true,"code":"ok"}'::jsonb, 'DRAFT: the lower bound 1 is accepted');
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000012', 512),
  '{"version":1,"ok":true,"code":"ok"}'::jsonb, 'DRAFT: the upper bound 512 is accepted (D12)');
reset role;
select is(pg_temp.places('f1772000-0000-4000-8000-000000000011'), 1::smallint, 'DRAFT: D11 holds 1');
select is(pg_temp.places('f1772000-0000-4000-8000-000000000012'), 512::smallint, 'DRAFT: D12 holds 512');
select is(pg_catalog.to_jsonb(pg_temp.rev('f1771000-0000-4000-8000-000000000001')),
  (select value from saved where name = 'rev_1'), 'DRAFT: tournaments.schedule_revision is unchanged');
select is(pg_temp.division_row('f1772000-0000-4000-8000-000000000011'),
  (select value from saved where name = 'div_11'), 'DRAFT: the divisions row is untouched');

-- 3. Owner on a published tournament (TP / D21) --------------------------------
select pg_temp.begin_request('f1770000-0000-4000-8000-000000000001');
set local role authenticated;
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000021', 4),
  '{"version":1,"ok":true,"code":"ok"}'::jsonb, 'PUBLISHED: owner sets X = 4');
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000021', 3),
  '{"version":1,"ok":true,"code":"ok"}'::jsonb, 'PUBLISHED: owner changes X to 3');
reset role;
select is(pg_temp.places('f1772000-0000-4000-8000-000000000021'), 3::smallint, 'PUBLISHED: D21 holds 3');
select pg_temp.begin_request('f1770000-0000-4000-8000-000000000001');
set local role authenticated;
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000021', null),
  '{"version":1,"ok":true,"code":"ok"}'::jsonb, 'PUBLISHED: owner clears X');
reset role;
select is(pg_temp.places('f1772000-0000-4000-8000-000000000021'), null::smallint, 'PUBLISHED: the row is gone');
select pg_temp.begin_request('f1770000-0000-4000-8000-000000000001');
set local role authenticated;
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000021', 2),
  '{"version":1,"ok":true,"code":"ok"}'::jsonb, 'PUBLISHED: owner sets X = 2 again (kept for the read checks)');
reset role;
select is(pg_catalog.to_jsonb(pg_temp.rev('f1771000-0000-4000-8000-000000000002')),
  (select value from saved where name = 'rev_2'), 'PUBLISHED: tournaments.schedule_revision is unchanged');
select is(pg_temp.division_row('f1772000-0000-4000-8000-000000000021'),
  (select value from saved where name = 'div_21'), 'PUBLISHED: the divisions row is untouched');

-- 4. Owner while a match is in play (TG / D31) ---------------------------------
select pg_temp.begin_request('f1770000-0000-4000-8000-000000000001');
set local role authenticated;
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000031', 8),
  '{"version":1,"ok":true,"code":"ok"}'::jsonb, 'PLAYING: owner sets X = 8 while a match is in play');
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000031', 6),
  '{"version":1,"ok":true,"code":"ok"}'::jsonb, 'PLAYING: owner changes X to 6');
reset role;
select is(pg_temp.places('f1772000-0000-4000-8000-000000000031'), 6::smallint, 'PLAYING: D31 holds 6');
select pg_temp.begin_request('f1770000-0000-4000-8000-000000000001');
set local role authenticated;
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000031', null),
  '{"version":1,"ok":true,"code":"ok"}'::jsonb, 'PLAYING: owner clears X');
reset role;
select is(pg_temp.places('f1772000-0000-4000-8000-000000000031'), null::smallint, 'PLAYING: the row is gone');
select is(pg_catalog.to_jsonb(pg_temp.rev('f1771000-0000-4000-8000-000000000003')),
  (select value from saved where name = 'rev_3'), 'PLAYING: tournaments.schedule_revision is unchanged');
select is(
  (select status::text from public.matches where stage_id = 'f1774000-0000-4000-8000-000000000031'),
  'playing', 'PLAYING: the match is still in play');

-- 5. Invalid arguments: invalid, never an exception ----------------------------
select pg_temp.begin_request('f1770000-0000-4000-8000-000000000001');
set local role authenticated;
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000011', 0),
  '{"version":1,"ok":false,"code":"invalid"}'::jsonb, 'INVALID: 0');
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000011', 513),
  '{"version":1,"ok":false,"code":"invalid"}'::jsonb, 'INVALID: 513');
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000011', -1),
  '{"version":1,"ok":false,"code":"invalid"}'::jsonb, 'INVALID: -1');
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000011', 2147483647),
  '{"version":1,"ok":false,"code":"invalid"}'::jsonb, 'INVALID: 2147483647 (no 22003 smallint overflow)');
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000011', -2147483648),
  '{"version":1,"ok":false,"code":"invalid"}'::jsonb, 'INVALID: -2147483648');
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000011', 32768),
  '{"version":1,"ok":false,"code":"invalid"}'::jsonb, 'INVALID: 32768 (just past smallint)');
select is(public.set_division_award_places_v1(null, 3),
  '{"version":1,"ok":false,"code":"invalid"}'::jsonb, 'INVALID: null division');
select is(public.set_division_award_places_v1(null, null),
  '{"version":1,"ok":false,"code":"invalid"}'::jsonb, 'INVALID: null division, null X');
select lives_ok(
  $$select public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000011', 2147483647)$$,
  'INVALID: the overflow value does not raise');
reset role;
select is(pg_temp.places('f1772000-0000-4000-8000-000000000011'), 1::smallint,
  'INVALID: D11 still holds 1 after every invalid call');

-- 6. Non-owner, missing division, no user id: not_found, nothing changes -------
select pg_temp.begin_request('f1770000-0000-4000-8000-000000000002');
set local role authenticated;
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000021', 7),
  '{"version":1,"ok":false,"code":"not_found"}'::jsonb, 'NON-OWNER: setting another owner''s published division is not_found');
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000021', null),
  '{"version":1,"ok":false,"code":"not_found"}'::jsonb, 'NON-OWNER: clearing it is not_found');
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000031', 9),
  '{"version":1,"ok":false,"code":"not_found"}'::jsonb, 'NON-OWNER: a division with no row is not_found');
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000099', 3),
  '{"version":1,"ok":false,"code":"not_found"}'::jsonb, 'MISSING: a division that does not exist is not_found (same answer)');
-- X sets its own division (kept for the read checks).
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000041', 4),
  '{"version":1,"ok":true,"code":"ok"}'::jsonb, 'OTHER OWNER: X sets X = 4 on its own division');
reset role;
select is(pg_temp.places('f1772000-0000-4000-8000-000000000021'), 2::smallint, 'NON-OWNER: D21 still holds 2');
select is(pg_temp.places('f1772000-0000-4000-8000-000000000031'), null::smallint, 'NON-OWNER: no row was created for D31');
select is(pg_catalog.to_jsonb(pg_temp.rev('f1771000-0000-4000-8000-000000000002')),
  (select value from saved where name = 'rev_2'), 'NON-OWNER: TP schedule_revision unchanged');

select pg_temp.begin_no_uid();
set local role authenticated;
select is(public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000021', 7),
  '{"version":1,"ok":false,"code":"not_found"}'::jsonb, 'NO UID: authenticated without a user id is not_found');
reset role;
select is(pg_temp.places('f1772000-0000-4000-8000-000000000021'), 2::smallint, 'NO UID: D21 still holds 2');

-- 7. anon cannot call the RPC at all --------------------------------------------
select pg_temp.begin_anon();
set local role anon;
select throws_ok(
  $$select public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000021', 7)$$,
  '42501', null, 'ANON: calling the RPC is a permission error (42501), not ok:false');
select throws_ok(
  $$select public.set_division_award_places_v1('f1772000-0000-4000-8000-000000000021', null)$$,
  '42501', null, 'ANON: clearing through the RPC is a permission error too');
reset role;
select is(pg_temp.places('f1772000-0000-4000-8000-000000000021'), 2::smallint, 'ANON: D21 still holds 2');

-- 8. No direct writes ----------------------------------------------------------
select pg_temp.begin_request('f1770000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $$insert into public.division_award_settings (division_id, tournament_id, award_places)
    values ('f1772000-0000-4000-8000-000000000031', 'f1771000-0000-4000-8000-000000000003', 3)$$,
  '42501', null, 'DIRECT: the owner cannot INSERT into the table (42501)');
select throws_ok(
  $$update public.division_award_settings set award_places = 9
    where division_id = 'f1772000-0000-4000-8000-000000000021'$$,
  '42501', null, 'DIRECT: the owner cannot UPDATE the table (42501)');
select throws_ok(
  $$delete from public.division_award_settings
    where division_id = 'f1772000-0000-4000-8000-000000000021'$$,
  '42501', null, 'DIRECT: the owner cannot DELETE from the table (42501)');
reset role;
select pg_temp.begin_anon();
set local role anon;
select throws_ok(
  $$insert into public.division_award_settings (division_id, tournament_id, award_places)
    values ('f1772000-0000-4000-8000-000000000031', 'f1771000-0000-4000-8000-000000000003', 3)$$,
  '42501', null, 'DIRECT: anon cannot INSERT into the table (42501)');
select throws_ok(
  $$update public.division_award_settings set award_places = 9$$,
  '42501', null, 'DIRECT: anon cannot UPDATE the table (42501)');
reset role;
select is(pg_temp.places('f1772000-0000-4000-8000-000000000021'), 2::smallint, 'DIRECT: D21 still holds 2');
select is(pg_temp.places('f1772000-0000-4000-8000-000000000031'), null::smallint, 'DIRECT: still no row for D31');

-- 9. Reads ---------------------------------------------------------------------
-- Rows now: D11 = 1, D12 = 512 (TD, private draft), D21 = 2 (TP, public),
-- D41 = 4 (TX, public, owner X).
select pg_temp.begin_anon();
set local role anon;
select throws_ok(
  $$select division_id, award_places from public.division_award_settings
    where division_id::text like 'f1772000-%'$$,
  '42501', null, 'READ anon: the table itself is a permission error (M18c)');
select results_eq(
  $$select (setting->>'division_id')::uuid, (setting->>'award_places')::smallint
    from pg_catalog.unnest(array['m17-award-td', 'm17-award-tp', 'm17-award-tx']) as code,
         pg_catalog.jsonb_array_elements(coalesce(public.get_public_board_v1(code)->'award_settings', '[]'::jsonb)) as setting
    order by 1$$,
  $$values ('f1772000-0000-4000-8000-000000000021'::uuid, 2::smallint),
           ('f1772000-0000-4000-8000-000000000041'::uuid, 4::smallint)$$,
  'READ anon: the board RPC serves only the public tournaments'' rows (TP, TX); never the private draft TD');
reset role;
select pg_temp.begin_request('f1770000-0000-4000-8000-000000000001');
set local role authenticated;
select results_eq(
  $$select division_id, award_places from public.division_award_settings
    where division_id::text like 'f1772000-%' order by division_id$$,
  $$values ('f1772000-0000-4000-8000-000000000011'::uuid, 1::smallint),
           ('f1772000-0000-4000-8000-000000000012'::uuid, 512::smallint),
           ('f1772000-0000-4000-8000-000000000021'::uuid, 2::smallint)$$,
  'READ owner: every row of its own tournaments (draft included), not X''s public row');
reset role;
select pg_temp.begin_request('f1770000-0000-4000-8000-000000000002');
set local role authenticated;
select is(
  (select pg_catalog.count(*)::integer from public.division_award_settings
   where tournament_id in ('f1771000-0000-4000-8000-000000000001', 'f1771000-0000-4000-8000-000000000002',
                           'f1771000-0000-4000-8000-000000000003')),
  0, 'READ non-owner: a signed-in non-owner reads 0 rows of O''s tournaments, public ones included');
select results_eq(
  $$select division_id from public.division_award_settings where division_id::text like 'f1772000-%'$$,
  $$values ('f1772000-0000-4000-8000-000000000041'::uuid)$$,
  'READ non-owner: X reads only its own row');
reset role;
select pg_temp.begin_no_uid();
set local role authenticated;
select is(
  (select pg_catalog.count(*)::integer from public.division_award_settings where division_id::text like 'f1772000-%'),
  0, 'READ no uid: authenticated without a user id reads 0 rows');
reset role;

-- 10. Cascade: deleting a division deletes its setting --------------------------
select is(pg_temp.places('f1772000-0000-4000-8000-000000000012'), 512::smallint, 'CASCADE: D12 has a row before the delete');
delete from public.divisions where id = 'f1772000-0000-4000-8000-000000000012';
select is(
  (select pg_catalog.count(*)::integer from public.division_award_settings
   where division_id = 'f1772000-0000-4000-8000-000000000012'),
  0, 'CASCADE: deleting the division deleted its award setting');
select is(pg_temp.places('f1772000-0000-4000-8000-000000000011'), 1::smallint,
  'CASCADE: the sibling division''s setting is kept');
select throws_ok(
  $$insert into public.division_award_settings (division_id, tournament_id, award_places)
    values ('f1772000-0000-4000-8000-000000000031', 'f1771000-0000-4000-8000-000000000002', 3)$$,
  '23503', null, 'FK: a (division, tournament) pair that does not match a division is refused even for postgres');
select throws_ok(
  $$insert into public.division_award_settings (division_id, tournament_id, award_places)
    values ('f1772000-0000-4000-8000-000000000031', 'f1771000-0000-4000-8000-000000000003', 513)$$,
  '23514', null, 'CHECK: division_award_settings_places_range refuses 513 even for postgres');

-- 11. The publish guard on divisions is untouched --------------------------------
select throws_ok(
  $$update public.divisions set division_order = 5 where id = 'f1772000-0000-4000-8000-000000000021'$$,
  '55000', 'tournament_published', 'GUARD: after publication division_order still raises tournament_published');
select throws_ok(
  $$update public.divisions set team_cap = 30, division_order = 5 where id = 'f1772000-0000-4000-8000-000000000021'$$,
  '55000', 'tournament_published', 'GUARD: a whitelisted change bundled with division_order is still locked');

select * from finish();
rollback;
