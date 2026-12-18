begin;
select plan(42);
-- M16b (#173 slice A2, 20261022120000_revoke_anon_tournaments.sql): anon can
-- no longer list public tournaments (and so the unlisted ones' codes) from
-- public.tournaments. Plan: docs/directory-enumeration-173-plan.md §4,
-- A2-1 (anon gets 42501 on every formerly granted column, count(*) and a
-- public_slug LIKE) and A2-3 (the directory RPC and the exact-code RPC still
-- work without any anon tournaments privilege).
--
-- Since M18c (#181 S3, 20261023120000_revoke_public_child_reads.sql) anon has
-- no read on the child tables either and a signed-in stranger no longer reads
-- other organisers' published rows: the A2-3 child-table checks now expect a
-- permission error / no row, and the public data is read through the
-- exact-code get_public_board_v1 instead. When M18c is not applied to the local
-- DB yet, pass that migration before the test as well.
--
-- Run ONLY through the rollback runner (the prelude installs pgTAP inside the
-- same rolled-back transaction when the DB does not have it):
--   printf 'create extension if not exists pgtap with schema extensions;\n' > /tmp/pgtap-prelude.sql
--   scripts/pgtap-rollback-run.sh /tmp/pgtap-prelude.sql supabase/tests/tournament_enumeration_test.sql
-- When M16b is not applied to the local DB yet, pass
-- supabase/migrations/20261022120000_revoke_anon_tournaments.sql before the
-- test. The down -> up rehearsal is tournament_enumeration_rollback_test.sql.
--
-- Fixture (owner O): TL public + listed, TU public + unlisted, TP private
-- draft. Each has one division, two teams, one stage, one match and one event
-- day today (Asia/Taipei).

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

-- grantee:privilege for one role on the table and every column, sorted, so
-- the comparison does not depend on aclitem order.
create function pg_temp.privileges_of(p_role text)
returns text language sql stable set search_path = '' as $$
  select coalesce(pg_catalog.string_agg(entry, ',' order by entry), '')
  from (
    select 'table:' || acl.privilege_type as entry
    from pg_catalog.pg_class as class
    cross join lateral pg_catalog.aclexplode(class.relacl) as acl
    where class.oid = 'public.tournaments'::regclass
      and acl.grantee = (select oid from pg_catalog.pg_roles where rolname = p_role)
    union all
    select attribute.attname::text || ':' || acl.privilege_type
    from pg_catalog.pg_attribute as attribute
    cross join lateral pg_catalog.aclexplode(attribute.attacl) as acl
    where attribute.attrelid = 'public.tournaments'::regclass and attribute.attnum > 0
      and not attribute.attisdropped
      and acl.grantee = (select oid from pg_catalog.pg_roles where rolname = p_role)
  ) as entries
$$;

create function pg_temp.codes(p_q text)
returns text language sql as $$
  select coalesce(pg_catalog.string_agg(item.value ->> 'code', ',' order by item.ordinal), '')
  from pg_catalog.jsonb_array_elements(
    public.list_tournament_directory_v1(p_q, 'ongoing') -> 'tournaments'
  ) with ordinality as item(value, ordinal)
$$;
grant execute on function pg_temp.codes(text) to anon, authenticated;

-- 0. Fixture (as postgres, before publishing) ----------------------------------
insert into auth.users (id, email) values
  ('f1730000-0000-4000-8000-000000000001', 'enum-173-owner@example.test'),
  ('f1730000-0000-4000-8000-000000000002', 'enum-173-other@example.test');
insert into public.tournaments (id, owner_id, name, public_slug, listed_in_directory) values
  ('f1731000-0000-4000-8000-000000000001', 'f1730000-0000-4000-8000-000000000001', 'Enum173 Listed', 'enum173-listed', true),
  ('f1731000-0000-4000-8000-000000000002', 'f1730000-0000-4000-8000-000000000001', 'Enum173 Unlisted', 'enum173-unlisted', false),
  ('f1731000-0000-4000-8000-000000000003', 'f1730000-0000-4000-8000-000000000001', 'Enum173 Private', 'enum173-private', true);
insert into public.event_days (tournament_id, day_date, day_order, start_minute, end_minute)
select ('f1731000-0000-4000-8000-00000000000' || n)::uuid,
       (pg_catalog.statement_timestamp() at time zone 'Asia/Taipei')::date, 1, 540, 1020
from pg_catalog.generate_series(1, 3) as n;
insert into public.divisions (id, tournament_id, name, division_order)
select ('f1732000-0000-4000-8000-00000000000' || n)::uuid,
       ('f1731000-0000-4000-8000-00000000000' || n)::uuid, 'D' || n, 1
from pg_catalog.generate_series(1, 3) as n;
insert into public.teams (id, tournament_id, division_id, name, team_no)
select ('f1733000-0000-4000-8000-0000000000' || n || k)::uuid,
       ('f1731000-0000-4000-8000-00000000000' || n)::uuid,
       ('f1732000-0000-4000-8000-00000000000' || n)::uuid, 'T' || n || k, k
from pg_catalog.generate_series(1, 3) as n, pg_catalog.generate_series(1, 2) as k;
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
select ('f1734000-0000-4000-8000-00000000000' || n)::uuid,
       ('f1731000-0000-4000-8000-00000000000' || n)::uuid,
       ('f1732000-0000-4000-8000-00000000000' || n)::uuid, 1, 'League', 'round_robin',
       '{"format":"round_robin","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"groupCount":1}'
from pg_catalog.generate_series(1, 3) as n;
insert into public.matches (id, tournament_id, division_id, stage_id, match_key, round_no, team_a_id, team_b_id)
select ('f1735000-0000-4000-8000-00000000000' || n)::uuid,
       ('f1731000-0000-4000-8000-00000000000' || n)::uuid,
       ('f1732000-0000-4000-8000-00000000000' || n)::uuid,
       ('f1734000-0000-4000-8000-00000000000' || n)::uuid, 'g1-r1-m1', 1,
       ('f1733000-0000-4000-8000-0000000000' || n || '1')::uuid,
       ('f1733000-0000-4000-8000-0000000000' || n || '2')::uuid
from pg_catalog.generate_series(1, 3) as n;
update public.tournaments set is_public = true, published_at = pg_catalog.now()
where id in ('f1731000-0000-4000-8000-000000000001', 'f1731000-0000-4000-8000-000000000002');

-- 1. Catalog (A2-1) ----------------------------------------------------------------
select is(pg_temp.privileges_of('anon'), '',
  'CATALOG: anon holds no table or column privilege on tournaments');
select ok(
  not pg_catalog.has_table_privilege('anon', 'public.tournaments', 'SELECT')
  and not pg_catalog.has_any_column_privilege('anon', 'public.tournaments', 'SELECT'),
  'CATALOG: anon has neither table nor any column SELECT on tournaments');
select is(
  (select pg_catalog.count(*)::integer from information_schema.column_privileges
   where table_schema = 'public' and table_name = 'tournaments' and grantee in ('anon', 'PUBLIC')),
  0, 'CATALOG: information_schema lists no anon or PUBLIC column privilege on tournaments');
select is(
  (select pg_catalog.count(*)::integer
   from pg_catalog.pg_class as class cross join lateral pg_catalog.aclexplode(class.relacl) as acl
   where class.oid = 'public.tournaments'::regclass and acl.grantee = 0)
  + (select pg_catalog.count(*)::integer
     from pg_catalog.pg_attribute as attribute cross join lateral pg_catalog.aclexplode(attribute.attacl) as acl
     where attribute.attrelid = 'public.tournaments'::regclass and attribute.attnum > 0 and acl.grantee = 0),
  0, 'CATALOG: PUBLIC holds no privilege on tournaments either');
-- authenticated is untouched by M16b: the expected list is the pre-M16b one.
select is(pg_temp.privileges_of('authenticated'),
  'court_sharing:UPDATE,fill_idle_courts:UPDATE,listed_in_directory:UPDATE,name:INSERT,name:UPDATE,'
  || 'owner_id:INSERT,public_slug:INSERT,table:DELETE,table:SELECT,units:UPDATE,venue:INSERT,venue:UPDATE',
  'CATALOG: authenticated privileges on tournaments are unchanged');
select results_eq(
  $$select * from pg_temp.policy_set('public.tournaments')$$,
  $$select pg_catalog.unnest(array[
    'tournaments_owner_delete|d|true|authenticated|private.lock_owned_tournament(id)|',
    'tournaments_owner_insert|a|true|authenticated||(owner_id = ( SELECT auth.uid() AS uid))',
    'tournaments_owner_select|r|true|authenticated|(owner_id = ( SELECT auth.uid() AS uid))|',
    'tournaments_owner_update|w|true|authenticated|private.lock_owned_tournament(id)|(owner_id = ( SELECT auth.uid() AS uid))'
  ]::text[])$$,
  'CATALOG: tournaments_public_read is gone; exactly the four owner policies remain');
select ok(
  (select pg_catalog.bool_and(procedure.prosecdef) from pg_catalog.pg_proc as procedure
   where procedure.oid in ('private.tournament_is_public(uuid)'::regprocedure,
                           'public.get_public_tournament_v1(text)'::regprocedure,
                           'public.list_tournament_directory_v1(text,text,integer,integer)'::regprocedure)),
  'CATALOG: the child-policy helper and both public RPCs are SECURITY DEFINER (they need no anon grant)');

-- 2. anon: every way of reading the table is a permission error (A2-1) ----------
select pg_temp.begin_anon();
set local role anon;
select throws_ok(pg_catalog.format('select %I from public.tournaments', column_name),
  '42501', 'permission denied for table tournaments',
  'ANON: select ' || column_name || ' is a permission error')
from pg_catalog.unnest(array['id', 'name', 'venue', 'public_slug', 'is_public', 'created_at', 'units']) as column_name;
select throws_ok($$select pg_catalog.count(*) from public.tournaments$$,
  '42501', 'permission denied for table tournaments', 'ANON: count(*) is a permission error');
select throws_ok($$select 1 from public.tournaments limit 1$$,
  '42501', 'permission denied for table tournaments', 'ANON: a column-free select is a permission error');
select throws_ok($$select id from public.tournaments where public_slug like 'enum173-%'$$,
  '42501', 'permission denied for table tournaments', 'ANON: public_slug LIKE is a permission error');
select throws_ok($$select id from public.tournaments where public_slug = 'enum173-unlisted'$$,
  '42501', 'permission denied for table tournaments', 'ANON: even an exact public_slug filter on the table is a permission error');
select throws_ok($$select owner_id, listed_in_directory, published_at from public.tournaments$$,
  '42501', 'permission denied for table tournaments', 'ANON: organiser-only columns stay a permission error');

-- 3. anon: public pages still work without the table (A2-3) --------------------
select results_eq(
  $$select id, name, public_slug, is_public from public.get_public_tournament_v1('enum173-unlisted')$$,
  $$values ('f1731000-0000-4000-8000-000000000002'::uuid, 'Enum173 Unlisted'::text, 'enum173-unlisted'::text, true)$$,
  'ANON: the exact-code RPC returns the unlisted public tournament');
select results_eq(
  $$select id from public.get_public_tournament_v1('enum173-listed')$$,
  $$values ('f1731000-0000-4000-8000-000000000001'::uuid)$$,
  'ANON: the exact-code RPC returns the listed public tournament');
select is_empty($$select id from public.get_public_tournament_v1('enum173-private')$$,
  'ANON: the exact-code RPC returns nothing for the private tournament');
select is_empty($$select id from public.get_public_tournament_v1('enum173-%')$$,
  'ANON: the exact-code RPC does not treat % as a pattern');
select is(pg_temp.codes('Enum173'), 'enum173-listed',
  'ANON: the directory RPC lists only the listed public tournament (not the unlisted or private one)');
-- M18c: the child tables themselves are closed to anon; the public pages read
-- them through the exact-code board RPC.
select throws_ok(pg_catalog.format('select 1 from public.%I limit 1', table_name),
  '42501', 'permission denied for table ' || table_name,
  'ANON: reading ' || table_name || ' directly is a permission error (M18c)')
from pg_catalog.unnest(array['teams', 'divisions', 'stages', 'matches', 'event_days']) as table_name;
select is(
  (select pg_catalog.string_agg(team->>'name', ',' order by team->>'name')
   from pg_catalog.jsonb_array_elements(public.get_public_board_v1('enum173-listed')->'teams') as team),
  'T11,T12', 'ANON: the board RPC returns the listed public tournament''s teams');
select is(
  (select pg_catalog.string_agg(team->>'name', ',' order by team->>'name')
   from pg_catalog.jsonb_array_elements(public.get_public_board_v1('enum173-unlisted')->'teams') as team),
  'T21,T22', 'ANON: the board RPC returns the unlisted public tournament''s teams by its exact code');
select is(public.get_public_board_v1('enum173-private'), null,
  'ANON: the board RPC returns nothing for the private tournament');
reset role;

-- 4. authenticated: owner policies unchanged ---------------------------------
select pg_temp.begin_request('f1730000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (select pg_catalog.count(*)::integer from public.tournaments where id::text like 'f1731000-%'),
  3, 'OWNER: still reads all three of its tournaments (public, unlisted and private)');
select is(
  (select listed_in_directory::text || '|' || (published_at is not null)::text from public.tournaments
   where id = 'f1731000-0000-4000-8000-000000000002'),
  'false|true', 'OWNER: still reads organiser-only columns of its own tournament');
select is(
  (select pg_catalog.count(*)::integer from public.teams where tournament_id::text like 'f1731000-%'),
  6, 'OWNER: reads every team of its tournaments');
select is(pg_temp.codes('Enum173'), 'enum173-listed',
  'OWNER: the directory RPC gives the same listed-only answer to a signed-in caller');
reset role;

select pg_temp.begin_request('f1730000-0000-4000-8000-000000000002');
set local role authenticated;
select is(
  (select pg_catalog.count(*)::integer from public.tournaments where id::text like 'f1731000-%'),
  0, 'OTHER: a signed-in stranger reads none of them from the table (only owner policies)');
select results_eq(
  $$select id from public.get_public_tournament_v1('enum173-unlisted')$$,
  $$values ('f1731000-0000-4000-8000-000000000002'::uuid)$$,
  'OTHER: a signed-in stranger reads the unlisted tournament by its exact code through the RPC');
select is(
  (select pg_catalog.count(*)::integer from public.teams where tournament_id::text like 'f1731000-%'),
  0, 'OTHER: a signed-in stranger reads none of the public tournaments'' teams from the table (M18c)');
select is(
  pg_catalog.jsonb_array_length(public.get_public_board_v1('enum173-unlisted')->'teams'),
  2, 'OTHER: a signed-in stranger reads the unlisted tournament''s teams through the board RPC');
reset role;

-- 5. publication changes still take effect through the helper -----------------
update public.tournaments set is_public = false where id = 'f1731000-0000-4000-8000-000000000002';
select pg_temp.begin_anon();
set local role anon;
select is_empty($$select id from public.get_public_tournament_v1('enum173-unlisted')$$,
  'ANON: taking a tournament private removes it from the exact-code RPC');
select is(public.get_public_board_v1('enum173-unlisted'), null,
  'ANON: and the board RPC stops serving its teams');
reset role;

select * from finish();
rollback;
