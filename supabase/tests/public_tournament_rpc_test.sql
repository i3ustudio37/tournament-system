begin;
select plan(31);
-- M16a (#173 slice A1, 20261022090000_public_tournament_rpc.sql):
-- public.get_public_tournament_v1(p_slug) reads ONE public tournament by its
-- exact code. Plan: docs/directory-enumeration-173-plan.md §3, A1-1.
--
-- Run ONLY through the rollback runner (pgTAP is installed inside the same
-- rolled-back transaction when the DB does not have it):
--   printf 'create extension if not exists pgtap with schema extensions;\n' > /tmp/pgtap-prelude.sql
--   scripts/pgtap-rollback-run.sh /tmp/pgtap-prelude.sql supabase/tests/public_tournament_rpc_test.sql
-- When M16a is not applied to the local DB yet, pass
-- supabase/migrations/20261022090000_public_tournament_rpc.sql before the test.

-- == Catalog: shape, security settings, ACL ==================================
select is(
  pg_catalog.pg_get_function_identity_arguments('public.get_public_tournament_v1(text)'::regprocedure),
  'p_slug text', 'exactly one scalar text argument (no arrays, no batch lookup)'
);
select is(
  (select pg_catalog.count(*)::integer from pg_catalog.pg_proc
   where proname = 'get_public_tournament_v1' and pronamespace = 'public'::regnamespace),
  1, 'no overloads'
);
select is(
  pg_catalog.pg_get_function_result('public.get_public_tournament_v1(text)'::regprocedure),
  'TABLE(id uuid, name text, venue text, public_slug text, is_public boolean, created_at timestamp with time zone, units jsonb)',
  'returns exactly the PUBLIC_TOURNAMENT_COLUMNS list (src/lib/supabase/database.types.ts)'
);
select ok(
  pg_catalog.pg_get_function_result('public.get_public_tournament_v1(text)'::regprocedure)
    !~ '(owner_id|listed_in_directory|published_at|schedule_revision|court_sharing|fill_idle_courts|event_date)',
  'no organiser-only column is in the output'
);
select is(
  (select prosecdef from pg_catalog.pg_proc where oid = 'public.get_public_tournament_v1(text)'::regprocedure),
  true, 'SECURITY DEFINER'
);
select is(
  (select proconfig from pg_catalog.pg_proc where oid = 'public.get_public_tournament_v1(text)'::regprocedure),
  array['search_path=""']::text[], 'proconfig is exactly search_path=""'
);
select is(
  (select provolatile::text from pg_catalog.pg_proc where oid = 'public.get_public_tournament_v1(text)'::regprocedure),
  's', 'stable'
);
select is(
  (select pg_catalog.string_agg(
     case when acl.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(acl.grantee)::text end
       || ':' || acl.privilege_type || ':' || acl.is_grantable::text, ','
     order by case when acl.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(acl.grantee)::text end)
   from pg_catalog.pg_proc as proc
   cross join lateral pg_catalog.aclexplode(proc.proacl) as acl
   where proc.oid = 'public.get_public_tournament_v1(text)'::regprocedure),
  'anon:EXECUTE:false,authenticated:EXECUTE:false,postgres:EXECUTE:false',
  'ACL is exactly owner, anon and authenticated; no PUBLIC or service_role grant'
);
select ok(
  pg_catalog.has_function_privilege('anon', 'public.get_public_tournament_v1(text)', 'EXECUTE')
  and pg_catalog.has_function_privilege('authenticated', 'public.get_public_tournament_v1(text)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.get_public_tournament_v1(text)', 'EXECUTE'),
  'anon and authenticated may execute; service_role may not'
);

-- == Fixture ==================================================================
-- INSERT forces drafts (touch trigger); publish state is set by UPDATE.
insert into auth.users (id, email) values
  ('f1730000-0000-4000-8000-000000000001', 'rpc-173-owner@example.test'),
  ('f1730000-0000-4000-8000-000000000002', 'rpc-173-stranger@example.test');

create temporary table rpc_173_fixtures (
  n integer, code text, is_public boolean, published boolean, listed boolean
);
insert into rpc_173_fixtures values
  (1, 'rpc-173-listed', true, true, true),
  (2, 'rpc-173-unlisted', true, true, false),
  (3, 'rpc-173-draft', false, false, true),
  (4, 'rpc-173-hidden', false, true, true),
  (5, 'rpc-173-public-no-published-at', true, false, false),
  -- 64 characters, the longest code the column allows.
  (6, 'rpc-173-' || pg_catalog.repeat('a', 56), true, true, false);

insert into public.tournaments (id, owner_id, name, venue, public_slug, listed_in_directory, units)
select ('f1731000-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid,
  'f1730000-0000-4000-8000-000000000001', 'RPC173 fixture ' || n, 'Hall ' || n, code, listed,
  case when n = 2 then '{"sponsor":["E 公司"],"supervisor":["雲月運動推廣處"]}'::jsonb else '{}'::jsonb end
from rpc_173_fixtures;
update public.tournaments as tournament
set is_public = fixture.is_public,
  published_at = case when fixture.published then pg_catalog.now() else null end
from rpc_173_fixtures as fixture where tournament.public_slug = fixture.code;

select is(
  (select pg_catalog.count(*)::integer from public.tournaments
   where public_slug like 'rpc-173-%' and is_public and not listed_in_directory),
  3, 'fixture: three public tournaments are left out of the directory'
);

-- Output row equals the table row, column for column, and has nothing else.
select is(
  (select pg_catalog.to_jsonb(rpc) from public.get_public_tournament_v1('rpc-173-unlisted') as rpc),
  (select pg_catalog.jsonb_build_object(
     'id', id, 'name', name, 'venue', venue, 'public_slug', public_slug,
     'is_public', is_public, 'created_at', created_at, 'units', units)
   from public.tournaments where public_slug = 'rpc-173-unlisted'),
  'the row is the tournament''s public columns, values unchanged (units included)'
);
select is(
  (select pg_catalog.array_agg(key order by key)
   from public.get_public_tournament_v1('rpc-173-unlisted') as rpc
   cross join lateral pg_catalog.jsonb_object_keys(pg_catalog.to_jsonb(rpc)) as key),
  array['created_at', 'id', 'is_public', 'name', 'public_slug', 'units', 'venue']::text[],
  'the output keys are exactly the seven public columns'
);

-- == As anon (the public page and the App API) ===============================
set local role anon;
select is(
  (select pg_catalog.string_agg(public_slug, ',') from public.get_public_tournament_v1('rpc-173-listed')),
  'rpc-173-listed', 'anon: a listed public tournament is found by its exact code'
);
select is(
  (select pg_catalog.string_agg(public_slug, ',') from public.get_public_tournament_v1('rpc-173-unlisted')),
  'rpc-173-unlisted', 'anon: an unlisted public tournament is found by its exact code'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('rpc-173-public-no-published-at')),
  1, 'anon: is_public alone decides, published_at is not required (plan §6 Q2 = A)'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('rpc-173-' || pg_catalog.repeat('a', 56))),
  1, 'anon: a 64-character code is found'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('rpc-173-draft')),
  0, 'anon: a draft returns no row'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('rpc-173-hidden')),
  0, 'anon: is_public = false returns no row even with published_at set'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('rpc-173-nope-x')),
  0, 'anon: an unknown well-formed code returns no row'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('RPC-173-LISTED')),
  0, 'anon: uppercase is not a code (no case folding in the database)'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('rpc-173-%')),
  0, 'anon: % is not a wildcard'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('rpc-173-l_sted')),
  0, 'anon: _ is not a wildcard'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('rpc-173-*')),
  0, 'anon: * is not a wildcard'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('rpc-173-.*')),
  0, 'anon: a regex is not a pattern'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1(null)),
  0, 'anon: null returns no row'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('rpc-173-' || pg_catalog.repeat('a', 57))),
  0, 'anon: a 65-character code returns no row'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('rpc-173-listed' || pg_catalog.repeat('x', 64))),
  0, 'anon: a long string starting with a real code returns no row'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1(' rpc-173-listed')
   ) + (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('rpc-173-listed' || pg_catalog.chr(10))),
  0, 'anon: surrounding whitespace or a trailing newline is not trimmed away'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('abcde')),
  0, 'anon: shorter than six characters returns no row'
);
reset role;

-- == As a signed-in stranger (authenticated) =================================
set local role authenticated;
select set_config('request.jwt.claim.sub', 'f1730000-0000-4000-8000-000000000002', true);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('rpc-173-unlisted')),
  1, 'authenticated stranger: an unlisted public tournament is found by its exact code'
);
select is(
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('rpc-173-draft')),
  0, 'authenticated stranger: someone else''s draft returns no row'
);
reset role;

select * from finish();
rollback;
