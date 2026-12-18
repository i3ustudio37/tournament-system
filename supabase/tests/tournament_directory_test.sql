begin;
create extension if not exists pgtap;
set local search_path = public, extensions;
select no_plan();

-- #138 M12; ONLY through the transaction/rollback runner (not run by this task):
--   scripts/pgtap-rollback-run.sh \
--     supabase/migrations/20261014090000_tournament_directory.sql \
--     supabase/tests/tournament_directory_test.sql
-- Backfill/replay and exact down/up are in tournament_directory_rollback_test.sql.

create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config('request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text, true);
end;
$$;

create function pg_temp.row_count(p_sql text)
returns bigint language plpgsql as $$
declare affected bigint;
begin
  execute p_sql;
  get diagnostics affected = row_count;
  return affected;
end;
$$;

create function pg_temp.codes(p_q text, p_when text, p_limit integer default 50, p_offset integer default 0)
returns text language sql as $$
  select coalesce(pg_catalog.string_agg(item.value ->> 'code', ',' order by item.ordinal), '')
  from pg_catalog.jsonb_array_elements(
    public.list_tournament_directory_v1(p_q, p_when, p_limit, p_offset) -> 'tournaments'
  ) with ordinality as item(value, ordinal)
$$;

grant execute on function pg_temp.row_count(text) to authenticated;
grant execute on function pg_temp.codes(text, text, integer, integer) to anon, authenticated;

-- Schema and the complete exposed RPC ACL, including no implicit PUBLIC grant.
select is(
  (select data_type || '|' || is_nullable || '|' || column_default
   from information_schema.columns where table_schema = 'public' and table_name = 'tournaments'
     and column_name = 'listed_in_directory'),
  'boolean|NO|true', 'listing is boolean NOT NULL and new tournaments default true'
);
select ok(
  pg_catalog.has_column_privilege('authenticated', 'public.tournaments', 'listed_in_directory', 'UPDATE')
  and not pg_catalog.has_column_privilege('authenticated', 'public.tournaments', 'listed_in_directory', 'INSERT')
  and not pg_catalog.has_column_privilege('anon', 'public.tournaments', 'listed_in_directory', 'SELECT')
  and not pg_catalog.has_column_privilege('anon', 'public.tournaments', 'listed_in_directory', 'UPDATE'),
  'only the authenticated UPDATE surface expands; anon cannot read/write listing'
);
select is(
  (select pg_catalog.array_to_string(proconfig, ',') || '|' || prosecdef::text || '|' || provolatile::text
   from pg_catalog.pg_proc
   where oid = 'public.list_tournament_directory_v1(text,text,integer,integer)'::regprocedure),
  'search_path=""|true|s', 'RPC is stable SECURITY DEFINER with empty search_path'
);
select is(
  (select pg_catalog.string_agg(
     case when acl.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(acl.grantee)::text end
       || ':' || acl.privilege_type || ':' || acl.is_grantable::text, ','
     order by case when acl.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(acl.grantee)::text end)
   from pg_catalog.pg_proc as proc
   cross join lateral pg_catalog.aclexplode(proc.proacl) as acl
   where proc.oid = 'public.list_tournament_directory_v1(text,text,integer,integer)'::regprocedure),
  'anon:EXECUTE:false,authenticated:EXECUTE:false,postgres:EXECUTE:false',
  'RPC ACL is exactly owner, anon and authenticated; no PUBLIC or service_role grant'
);
select ok(
  pg_catalog.has_function_privilege('anon', 'public.list_tournament_directory_v1(text,text,integer,integer)', 'EXECUTE')
  and pg_catalog.has_function_privilege('authenticated', 'public.list_tournament_directory_v1(text,text,integer,integer)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.list_tournament_directory_v1(text,text,integer,integer)', 'EXECUTE'),
  'anonymous/authenticated access is deliberate; service_role is not granted EXECUTE'
);
-- M16b (#173): anon reads a public tournament only through
-- get_public_tournament_v1 (exact code); the table policy for anon is gone.
select is(
  (select pg_catalog.count(*)::integer from pg_catalog.pg_policy
   where polrelid = 'public.tournaments'::regclass and polname = 'tournaments_public_read'),
  0, 'the table-wide public read policy is dropped (M16b, #173)'
);
select is(
  (select pg_catalog.count(*)::integer from pg_catalog.pg_policy as policy
   where policy.polrelid = 'public.tournaments'::regclass
     and (0::oid = any(policy.polroles) or 'anon'::regrole::oid = any(policy.polroles))),
  0, 'no tournaments policy applies to anon or PUBLIC (M16b, #173)'
);
select ok(
  (select pg_catalog.pg_get_expr(polqual, polrelid) like '%lock_owned_tournament(id)%'
   from pg_catalog.pg_policy where polrelid = 'public.tournaments'::regclass
     and polname = 'tournaments_owner_update'), 'owner UPDATE still takes the existing advisory lock'
);
select ok(
  (select prosrc like '%pg_try_advisory_xact_lock%684033561924879125%'
   from pg_catalog.pg_proc where oid = 'private.guard_tournament_schedule_policy_v1()'::regprocedure),
  'M11 lock remains in the scheduling guard'
);
select ok(
  (select index.indisvalid and pg_catalog.pg_get_expr(index.indpred, index.indrelid) like '%listed_in_directory%'
   from pg_catalog.pg_index as index where index.indexrelid = 'public.tournaments_directory_idx'::regclass),
  'the partial directory index is valid and restricted to listed tournaments'
);

insert into auth.users (id, email) values
  ('f1380000-0000-4000-8000-000000000001', 'directory-owner@example.test'),
  ('f1380000-0000-4000-8000-000000000002', 'directory-stranger@example.test');

-- All rows start as drafts, because the existing INSERT trigger forces that.
-- Add dates/rules before publishing: published event_days are intentionally locked.
create temporary table directory_fixtures (
  n integer, code text, name text, venue text, start_shift integer, end_shift integer,
  is_public boolean default true, published boolean default true, listed boolean default true
);
insert into directory_fixtures (n, code, name, venue, start_shift, end_shift) values
  (1, 'dir-138-ongoing-a', 'M12fixture Multi Day', null, -2, 2),
  (2, 'dir-138-ongoing-b', 'M12fixture ALPHA %_ Cup', 'TaIpei %_ Hall', 0, 0),
  (3, 'dir-138-upcoming-a', 'M12fixture Future Long', null, 1, 3),
  (4, 'dir-138-upcoming-b', 'M12fixture Future Short', 'Future Hall', 1, 2),
  (5, 'dir-138-recent-a', 'M12fixture Recent Long', null, -4, -1),
  (6, 'dir-138-cutoff', 'M12fixture Recent Cutoff', null, -31, -30),
  (7, 'dir-138-too-old', 'M12fixture Too Old', null, -32, -31),
  (8, 'dir-138-unlisted', 'M12fixture Unlisted', null, 0, 0),
  (9, 'dir-138-draft', 'M12fixture Draft', null, 0, 0),
  (10, 'dir-138-no-publish', 'M12fixture Public Without Publish', null, 0, 0),
  (11, 'dir-138-cancelled', 'M12fixture Cancelled', null, 0, 0),
  (12, 'dir-138-rules-only', 'M12fixture Rules Only', null, 0, 0),
  (13, 'dir-138-no-days', 'M12fixture No Days', null, null, null),
  (14, 'dir-138-ongoing-c', 'M12fixture Same Day Tie', null, 0, 0),
  (15, 'dir-138-recent-b', 'M12fixture Recent Short', null, -2, -1),
  (16, 'dir-138-recent-c', 'M12fixture Recent Tie', null, -2, -1),
  (17, 'dir-138-upcoming-c', 'M12fixture Future Tie', null, 1, 2);
update directory_fixtures set listed = false where n = 8;
update directory_fixtures set is_public = false, published = false where n in (9, 12);
update directory_fixtures set published = false where n = 10;
update directory_fixtures set is_public = false where n = 11;

insert into public.tournaments (id, owner_id, name, venue, public_slug, listed_in_directory)
select ('f1381000-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid,
  'f1380000-0000-4000-8000-000000000001', name, venue, code, listed
from directory_fixtures;
insert into public.event_days (tournament_id, day_date, day_order, start_minute, end_minute)
select tournament.id,
  (pg_catalog.statement_timestamp() at time zone 'Asia/Taipei')::date + shifts.shift,
  shifts.ordinal::integer, 540, 1020
from directory_fixtures as fixture
join public.tournaments as tournament on tournament.public_slug = fixture.code
cross join lateral (
  select shift, pg_catalog.row_number() over (order by shift) as ordinal
  from (select distinct pg_catalog.unnest(array[fixture.start_shift, fixture.end_shift]) as shift) as unique_shifts
  where shift is not null
) as shifts;
-- INSERT forces published_at to null (touch trigger); publish rules by UPDATE.
insert into public.tournament_rules (tournament_id)
values ('f1381000-0000-4000-8000-000000000012');
update public.tournament_rules set published_at = pg_catalog.now()
where tournament_id = 'f1381000-0000-4000-8000-000000000012';
update public.tournaments as tournament
set is_public = fixture.is_public,
  published_at = case when fixture.published then pg_catalog.now() else null end
from directory_fixtures as fixture where tournament.public_slug = fixture.code;

select throws_ok(
  $$ update public.tournaments set listed_in_directory = null where public_slug = 'dir-138-draft' $$,
  '23502', null, 'listing cannot be null'
);
select is(
  pg_temp.codes('M12fixture', 'ongoing'),
  'dir-138-ongoing-a,dir-138-ongoing-b,dir-138-ongoing-c',
  'only listed, public, published rows with dates appear; ongoing is start/end inclusive and sorted'
);
select is(pg_temp.codes('M12fixture', 'upcoming'),
  'dir-138-upcoming-b,dir-138-upcoming-c,dir-138-upcoming-a',
  'upcoming uses start then end then code ascending');
select is(pg_temp.codes('M12fixture', 'recent'),
  'dir-138-recent-b,dir-138-recent-c,dir-138-recent-a,dir-138-cutoff',
  'recent is end/start descending, code ascending, and includes day -30 but excludes -31');
select ok(public.get_public_rules_v1('dir-138-rules-only') is not null,
  'rules-only fixture really has public rules, yet is absent from the directory');

-- Anonymous callers have no session requirement and cannot read the new flag.
set local role anon;
select throws_ok($$ select listed_in_directory from public.tournaments limit 1 $$,
  '42501', null, 'anon cannot SELECT the listing column directly');
select throws_ok($$ update public.tournaments set listed_in_directory = false where public_slug = 'dir-138-ongoing-a' $$,
  '42501', null, 'anon cannot update listing');
select is(pg_temp.codes('M12fixture', 'ongoing'),
  'dir-138-ongoing-a,dir-138-ongoing-b,dir-138-ongoing-c', 'anon can call the public summary RPC without login');
select is((select count(*)::integer from public.get_public_tournament_v1('dir-138-unlisted')),
  1, 'anon still reads an unlisted public tournament by its exact code (RPC, #173)');
select throws_ok($$ select count(*) from public.tournaments where public_slug = 'dir-138-unlisted' $$,
  '42501', null, 'anon cannot select the table to list codes (M16b, #173)');
select is(pg_temp.codes('M12fixture ALPHA', 'ongoing'), 'dir-138-ongoing-b', 'name substring is case-insensitive');
select is(pg_temp.codes('  taiPEI %_  ', 'ongoing'), 'dir-138-ongoing-b', 'venue substring is case-insensitive and trimmed');
select is(pg_temp.codes('%_', 'ongoing'), 'dir-138-ongoing-b', 'percent and underscore are literal search characters');
select is(pg_temp.codes('M12fixture%', 'ongoing'), '', 'percent does not expand to a wildcard');
select is(pg_temp.codes('M12fixture_', 'ongoing'), '', 'underscore does not expand to a wildcard');
select is(pg_temp.codes($q$M12fixture' OR true --$q$, 'ongoing'), '', 'SQL-looking search is ordinary text');
select is(pg_temp.codes('M12fixture),is_public.eq.true', 'ongoing'), '', 'PostgREST-looking search is ordinary text');
select is(public.list_tournament_directory_v1('definitely-absent-m12', 'ongoing'),
  '{"tournaments":[],"nextOffset":null}'::jsonb, 'empty result has stable shape');
select is(public.list_tournament_directory_v1('M12fixture ALPHA', 'ongoing'),
  pg_catalog.jsonb_build_object('tournaments', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'code', 'dir-138-ongoing-b', 'name', 'M12fixture ALPHA %_ Cup',
    'startDate', pg_catalog.to_char((pg_catalog.statement_timestamp() at time zone 'Asia/Taipei')::date, 'YYYY-MM-DD'),
    'endDate', pg_catalog.to_char((pg_catalog.statement_timestamp() at time zone 'Asia/Taipei')::date, 'YYYY-MM-DD'),
    'venue', 'TaIpei %_ Hall', 'status', 'ongoing')), 'nextOffset', null),
  'exact camelCase contract returns dates as YYYY-MM-DD and no ids, owners or search word');
select is(public.list_tournament_directory_v1('M12fixture Multi Day', 'ongoing') #> '{tournaments,0,venue}',
  'null'::jsonb, 'missing venue is JSON null');
select is(public.list_tournament_directory_v1('M12fixture Multi Day', 'ongoing') #>> '{tournaments,0,startDate}',
  pg_catalog.to_char((pg_catalog.statement_timestamp() at time zone 'Asia/Taipei')::date - 2, 'YYYY-MM-DD'),
  'startDate is min event_days date');
select is(public.list_tournament_directory_v1('M12fixture Multi Day', 'ongoing') #>> '{tournaments,0,endDate}',
  pg_catalog.to_char((pg_catalog.statement_timestamp() at time zone 'Asia/Taipei')::date + 2, 'YYYY-MM-DD'),
  'endDate is max event_days date');
select is(public.list_tournament_directory_v1('M12fixture', 'recent') #>> '{tournaments,0,status}',
  'finished', 'recent rows use finished status');
select is(public.list_tournament_directory_v1('M12fixture', 'upcoming') #>> '{tournaments,0,status}',
  'upcoming', 'upcoming status is explicit');
select ok(
  (select pg_catalog.bool_and(
    (select pg_catalog.array_agg(key order by key) from pg_catalog.jsonb_object_keys(item.value) as key)
      = array['code', 'endDate', 'name', 'startDate', 'status', 'venue']::text[])
   from pg_catalog.jsonb_array_elements(public.list_tournament_directory_v1('M12fixture', 'ongoing') -> 'tournaments') as item(value)),
  'every summary exposes only the six public contract keys (no PII/internal fields)');
select is(
  (select pg_catalog.array_agg(key order by key)::text
   from pg_catalog.jsonb_object_keys(public.list_tournament_directory_v1()) as key),
  '{nextOffset,tournaments}', 'all omitted parameters are accepted and top-level keys are exact');
reset role;

-- Date decisions must not inherit the database/session timezone.
set local timezone = 'Pacific/Honolulu';
select is(pg_temp.codes('M12fixture', 'ongoing'),
  'dir-138-ongoing-a,dir-138-ongoing-b,dir-138-ongoing-c', 'Honolulu session still uses Taipei day boundaries');
set local timezone = 'Pacific/Kiritimati';
select is(pg_temp.codes('M12fixture', 'recent'),
  'dir-138-recent-b,dir-138-recent-c,dir-138-recent-a,dir-138-cutoff', 'Kiritimati session still uses Taipei recent boundaries');
select ok(
  (select prosrc like '%statement_timestamp()%Asia/Taipei%'
   from pg_catalog.pg_proc where oid = 'public.list_tournament_directory_v1(text,text,integer,integer)'::regprocedure),
  'the day anchor is statement_timestamp in Asia/Taipei');
set local timezone = 'Asia/Taipei';

-- Existing owner update path remains live after publication and takes its lock.
create temporary table directory_revision as
select schedule_revision from public.tournaments where public_slug = 'dir-138-ongoing-a';
select pg_temp.begin_request('f1380000-0000-4000-8000-000000000002');
set local role authenticated;
select is(pg_temp.row_count($$ update public.tournaments set listed_in_directory = false
  where public_slug = 'dir-138-ongoing-a' $$), 0::bigint, 'a non-owner updates zero rows even on a public tournament');
reset role;
select pg_temp.begin_request('f1380000-0000-4000-8000-000000000001');
set local role authenticated;
select is(pg_temp.row_count($$ update public.tournaments set listed_in_directory = false
  where public_slug = 'dir-138-ongoing-a' $$), 1::bigint, 'owner can unlist after publication');
select is(pg_temp.codes('M12fixture Multi Day', 'ongoing'), '', 'unlisting takes effect on the next RPC');
select is(pg_temp.row_count($$ update public.tournaments set listed_in_directory = true
  where public_slug = 'dir-138-ongoing-a' $$), 1::bigint, 'owner can relist after publication');
reset role;
select is((select schedule_revision from public.tournaments where public_slug = 'dir-138-ongoing-a'),
  (select schedule_revision from directory_revision), 'listing changes do not bump schedule_revision');
select ok(exists (
  select 1 from pg_catalog.pg_locks where locktype = 'advisory' and pid = pg_catalog.pg_backend_pid()
    and objsubid = 1
    and classid::bigint = ((pg_catalog.hashtextextended('f1381000-0000-4000-8000-000000000001', 684033561924879125::bigint) >> 32) & 4294967295)
    and objid::bigint = (pg_catalog.hashtextextended('f1381000-0000-4000-8000-000000000001', 684033561924879125::bigint) & 4294967295)
), 'owner listing UPDATE uses the existing tournament advisory lock');
update public.tournaments set is_public = false where public_slug = 'dir-138-ongoing-a';
set local role anon;
select is(pg_temp.codes('M12fixture Multi Day', 'ongoing'), '', 'cancelling publication disappears on the next anonymous RPC');
select is((select count(*)::integer from public.get_public_tournament_v1('dir-138-ongoing-a')),
  0, 'cancelled public code access is also removed from the exact-code RPC (#173)');
reset role;

-- 55 rows prove default limit, hard limit, stable pages, and limit+1 probing.
insert into public.tournaments (id, owner_id, name, public_slug)
select ('f1382000-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid,
  'f1380000-0000-4000-8000-000000000001', 'M12page ' || pg_catalog.lpad(n::text, 3, '0'),
  'dir-138-page-' || pg_catalog.lpad(n::text, 3, '0')
from pg_catalog.generate_series(1, 55) as n;
insert into public.event_days (tournament_id, day_date, day_order, start_minute, end_minute)
select id, (pg_catalog.statement_timestamp() at time zone 'Asia/Taipei')::date, 1, 540, 1020
from public.tournaments where public_slug like 'dir-138-page-%';
update public.tournaments set is_public = true, published_at = pg_catalog.now()
where public_slug like 'dir-138-page-%';
set local role anon;
select is(pg_catalog.jsonb_array_length(public.list_tournament_directory_v1('M12page') -> 'tournaments'),
  20, 'default limit is 20');
select is(public.list_tournament_directory_v1('M12page') -> 'nextOffset', '20'::jsonb, 'default page nextOffset is a JSON number');
select is(pg_catalog.jsonb_array_length(public.list_tournament_directory_v1('M12page', 'ongoing', 50) -> 'tournaments'),
  50, 'limit 50 returns exactly 50, never the lookahead row');
select is(public.list_tournament_directory_v1('M12page', 'ongoing', 50) -> 'nextOffset', '50'::jsonb, 'lookahead detects the second page');
select is(pg_temp.codes('M12page', 'ongoing', 50, 50),
  'dir-138-page-051,dir-138-page-052,dir-138-page-053,dir-138-page-054,dir-138-page-055', 'second page is stable and non-overlapping');
select is(public.list_tournament_directory_v1('M12page', 'ongoing', 50, 50) -> 'nextOffset', 'null'::jsonb, 'last page nextOffset is null');
select is(public.list_tournament_directory_v1('M12page', 'ongoing', 5, 50) -> 'nextOffset', 'null'::jsonb, 'exactly limit rows without lookahead ends pagination');
select is(public.list_tournament_directory_v1('M12page', 'ongoing', 1, 54) -> 'nextOffset', 'null'::jsonb, 'limit 1 is accepted');
select is(public.list_tournament_directory_v1('M12page', 'ongoing', 20, 55),
  '{"tournaments":[],"nextOffset":null}'::jsonb, 'offset beyond the last row yields an empty page');
select is(public.list_tournament_directory_v1('M12page', 'ongoing', 50, 1000000),
  '{"tournaments":[],"nextOffset":null}'::jsonb, 'the maximum offset is valid and never yields an offset above the cap');
select lives_ok($$ select public.list_tournament_directory_v1(repeat('界', 100)) $$, '100 Unicode characters are accepted (not a byte limit)');
select lives_ok($$ select public.list_tournament_directory_v1('  ' || repeat('界', 100) || '  ') $$, 'length is checked after trimming');

-- Nulls, wrong filters and all numeric bounds fail with the same 22023 error.
select throws_ok($$ select public.list_tournament_directory_v1(null) $$, '22023', 'invalid_directory_parameters', 'null q is invalid');
select throws_ok($$ select public.list_tournament_directory_v1(repeat('界', 101)) $$, '22023', 'invalid_directory_parameters', '101 trimmed characters are invalid');
select throws_ok($$ select public.list_tournament_directory_v1(E'\tM12fixture') $$, '22023', 'invalid_directory_parameters', 'leading tab is invalid before trim');
select throws_ok($$ select public.list_tournament_directory_v1(E'M12fixture\n') $$, '22023', 'invalid_directory_parameters', 'trailing newline is invalid');
select throws_ok($$ select public.list_tournament_directory_v1(chr(1)) $$, '22023', 'invalid_directory_parameters', 'C0 control is invalid');
select throws_ok($$ select public.list_tournament_directory_v1(chr(127)) $$, '22023', 'invalid_directory_parameters', 'DEL is invalid');
select throws_ok($$ select public.list_tournament_directory_v1(chr(133)) $$, '22023', 'invalid_directory_parameters', 'C1 control is invalid');
select throws_ok($$ select public.list_tournament_directory_v1('', null) $$, '22023', 'invalid_directory_parameters', 'null when is invalid');
select throws_ok($$ select public.list_tournament_directory_v1('', '') $$, '22023', 'invalid_directory_parameters', 'empty when is invalid');
select throws_ok($$ select public.list_tournament_directory_v1('', 'ONGOING') $$, '22023', 'invalid_directory_parameters', 'when is strictly case-sensitive');
select throws_ok($$ select public.list_tournament_directory_v1('', 'finished') $$, '22023', 'invalid_directory_parameters', 'finished is not an input filter');
select throws_ok($$ select public.list_tournament_directory_v1('', 'recent', null) $$, '22023', 'invalid_directory_parameters', 'null limit is invalid');
select throws_ok($$ select public.list_tournament_directory_v1('', 'recent', 0) $$, '22023', 'invalid_directory_parameters', 'limit zero is invalid');
select throws_ok($$ select public.list_tournament_directory_v1('', 'recent', -1) $$, '22023', 'invalid_directory_parameters', 'negative limit is invalid');
select throws_ok($$ select public.list_tournament_directory_v1('', 'recent', 51) $$, '22023', 'invalid_directory_parameters', 'limit 51 is invalid');
select throws_ok($$ select public.list_tournament_directory_v1('', 'recent', 20, null) $$, '22023', 'invalid_directory_parameters', 'null offset is invalid');
select throws_ok($$ select public.list_tournament_directory_v1('', 'recent', 20, -1) $$, '22023', 'invalid_directory_parameters', 'negative offset is invalid');
select throws_ok($$ select public.list_tournament_directory_v1('', 'recent', 20, 1000001) $$, '22023', 'invalid_directory_parameters', 'offset above cap is invalid');
select throws_ok($$ select public.list_tournament_directory_v1('', 'recent', 2147483647, 2147483647) $$,
  '22023', 'invalid_directory_parameters', 'integer extremes are rejected before limit/offset arithmetic');
reset role;

select * from finish();
rollback;
