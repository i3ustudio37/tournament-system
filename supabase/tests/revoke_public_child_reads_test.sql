begin;
select plan(79);
-- M18c (#181 slice S3, 20261023120000_revoke_public_child_reads.sql): the anon
-- key can no longer read the 12 public child tables, a signed-in non-owner no
-- longer reads other organisers' published child rows, and matches/stages
-- leave the `supabase_realtime` publication. Plan:
-- docs/public-board-181-plan.md §3 S3 (test list: anon 42501 on every child
-- table; authenticated non-owner 0 rows; owner reads and writes as before;
-- get_public_board_v1 still works; the publication no longer has the two
-- tables; GraphQL as anon returns nothing).
--
-- Exploit this guards against (#181): with the anon key that ships with the
-- website,
--   GET /rest/v1/teams?select=*
-- paged through every published tournament's teams (and the same for matches,
-- schedule, records) without knowing any tournament code.
--
-- Run ONLY through the rollback runner (the prelude installs pgTAP inside the
-- same rolled-back transaction when the DB does not have it):
--   printf 'create extension if not exists pgtap with schema extensions;\n' > /tmp/pgtap-prelude.sql
--   scripts/pgtap-rollback-run.sh /tmp/pgtap-prelude.sql supabase/tests/revoke_public_child_reads_test.sql
-- When M18c is not applied to the local DB yet, pass
-- supabase/migrations/20261023120000_revoke_public_child_reads.sql before the
-- test. The down -> up rehearsal is revoke_public_child_reads_rollback_test.sql.
--
-- Fixture (owner O, stranger S): TP public tournament 's181c-pub' with one or
-- more rows in each of the 12 tables; TX private draft 's181c-priv' with a
-- division, two teams and a stage.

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

-- The 12 tables M18c closes.
create function pg_temp.child_tables()
returns setof text language sql immutable as $$
  select pg_catalog.unnest(array[
    'courts', 'division_award_settings', 'division_courts', 'division_days', 'divisions',
    'event_days', 'matches', 'stage_advancement_overrides', 'stage_entries',
    'stage_tie_resolutions', 'stages', 'teams'
  ])
$$;
grant execute on function pg_temp.child_tables() to anon, authenticated;

-- Rows of one child table that belong to the fixture tournaments, counted with
-- the caller's privileges (RLS applies).
create function pg_temp.fixture_rows(p_table text)
returns integer language plpgsql as $$
declare v_count integer;
begin
  execute pg_catalog.format(
    'select pg_catalog.count(*)::integer from public.%I where tournament_id::text like %L',
    p_table, 'f181c100-%')
    into v_count;
  return v_count;
end;
$$;
grant execute on function pg_temp.fixture_rows(text) to anon, authenticated;

-- 0. Fixture (as postgres; children first, publish last) -----------------------
insert into auth.users (id, email) values
  ('f181c000-0000-4000-8000-000000000001', 's181c-owner@example.test'),
  ('f181c000-0000-4000-8000-000000000002', 's181c-stranger@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  ('f181c100-0000-4000-8000-000000000001', 'f181c000-0000-4000-8000-000000000001', 'S181c Public', 's181c-pub'),
  ('f181c100-0000-4000-8000-000000000002', 'f181c000-0000-4000-8000-000000000001', 'S181c Private', 's181c-priv');
insert into public.divisions (id, tournament_id, name, division_order) values
  ('f181c200-0000-4000-8000-000000000001', 'f181c100-0000-4000-8000-000000000001', 'Open', 1),
  ('f181c200-0000-4000-8000-000000000002', 'f181c100-0000-4000-8000-000000000002', 'Open', 1);
insert into public.event_days (id, tournament_id, day_date, day_order, start_minute, end_minute) values
  ('f181c600-0000-4000-8000-000000000001', 'f181c100-0000-4000-8000-000000000001', '2026-11-03', 1, 480, 1020);
insert into public.courts (id, tournament_id, court_no, name) values
  ('f181c700-0000-4000-8000-000000000001', 'f181c100-0000-4000-8000-000000000001', 1, 'A');
insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  ('f181c100-0000-4000-8000-000000000001', 'f181c200-0000-4000-8000-000000000001',
   'f181c700-0000-4000-8000-000000000001', 1);
insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no) values
  ('f181c100-0000-4000-8000-000000000001', 'f181c200-0000-4000-8000-000000000001',
   'f181c600-0000-4000-8000-000000000001', null, null, 1);
insert into public.teams (id, tournament_id, division_id, name, team_no, leader) values
  ('f181c300-0000-4000-8000-000000000011', 'f181c100-0000-4000-8000-000000000001', 'f181c200-0000-4000-8000-000000000001', 'P1', 1, 'Lead P1'),
  ('f181c300-0000-4000-8000-000000000012', 'f181c100-0000-4000-8000-000000000001', 'f181c200-0000-4000-8000-000000000001', 'P2', 2, null),
  ('f181c300-0000-4000-8000-000000000013', 'f181c100-0000-4000-8000-000000000001', 'f181c200-0000-4000-8000-000000000001', 'P3', 3, null),
  ('f181c300-0000-4000-8000-000000000021', 'f181c100-0000-4000-8000-000000000002', 'f181c200-0000-4000-8000-000000000002', 'X1', 1, null),
  ('f181c300-0000-4000-8000-000000000022', 'f181c100-0000-4000-8000-000000000002', 'f181c200-0000-4000-8000-000000000002', 'X2', 2, null);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config, status) values
  ('f181c400-0000-4000-8000-000000000001', 'f181c100-0000-4000-8000-000000000001', 'f181c200-0000-4000-8000-000000000001',
   1, 'League', 'round_robin',
   '{"format":"round_robin","groupCount":1,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"open","bufferMinutes":10}}',
   'active'),
  ('f181c400-0000-4000-8000-000000000002', 'f181c100-0000-4000-8000-000000000002', 'f181c200-0000-4000-8000-000000000002',
   1, 'League', 'round_robin',
   '{"format":"round_robin","groupCount":1,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"open","bufferMinutes":10}}',
   'draft');
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage) values
  ('f181c100-0000-4000-8000-000000000001', 'f181c200-0000-4000-8000-000000000001', 'f181c400-0000-4000-8000-000000000001', 'f181c300-0000-4000-8000-000000000011', 1, 1),
  ('f181c100-0000-4000-8000-000000000001', 'f181c200-0000-4000-8000-000000000001', 'f181c400-0000-4000-8000-000000000001', 'f181c300-0000-4000-8000-000000000012', 1, 2),
  ('f181c100-0000-4000-8000-000000000001', 'f181c200-0000-4000-8000-000000000001', 'f181c400-0000-4000-8000-000000000001', 'f181c300-0000-4000-8000-000000000013', 1, 3);
insert into public.matches (id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, score_a, score_b, end_scores, match_no, court_no, status) values
  ('f181c500-0000-4000-8000-000000000001', 'f181c100-0000-4000-8000-000000000001', 'f181c200-0000-4000-8000-000000000001',
   'f181c400-0000-4000-8000-000000000001', 'rr:g1:m1', 1, 1,
   'f181c300-0000-4000-8000-000000000011', 'f181c300-0000-4000-8000-000000000012', 13, 7,
   '[{"a":13,"b":7}]', 1, 1, 'done');
insert into public.stage_tie_resolutions (id, tournament_id, stage_id, group_no, scope, team_ids, team_set,
  method, note, created_by) values
  ('f181c800-0000-4000-8000-000000000001', 'f181c100-0000-4000-8000-000000000001', 'f181c400-0000-4000-8000-000000000001',
   1, 'group',
   array['f181c300-0000-4000-8000-000000000012', 'f181c300-0000-4000-8000-000000000011']::uuid[],
   array['f181c300-0000-4000-8000-000000000011', 'f181c300-0000-4000-8000-000000000012']::uuid[],
   'lot', 'S181c private note', 'f181c000-0000-4000-8000-000000000001');
insert into public.stage_advancement_overrides (id, tournament_id, stage_id, team_id, kind, replacement_team_id, created_by) values
  ('f181c900-0000-4000-8000-000000000001', 'f181c100-0000-4000-8000-000000000001', 'f181c400-0000-4000-8000-000000000001',
   'f181c300-0000-4000-8000-000000000012', 'withdrawn', 'f181c300-0000-4000-8000-000000000013',
   'f181c000-0000-4000-8000-000000000001');
insert into public.division_award_settings (division_id, tournament_id, award_places) values
  ('f181c200-0000-4000-8000-000000000001', 'f181c100-0000-4000-8000-000000000001', 3);
update public.tournaments set is_public = true, published_at = pg_catalog.now()
where id = 'f181c100-0000-4000-8000-000000000001';

select is(
  (select pg_catalog.string_agg(t || '=' || pg_temp.fixture_rows(t), ',' order by t) from pg_temp.child_tables() as t),
  'courts=1,division_award_settings=1,division_courts=1,division_days=1,divisions=2,event_days=1,'
  || 'matches=1,stage_advancement_overrides=1,stage_entries=3,stage_tie_resolutions=1,stages=2,teams=5',
  'FIXTURE: every one of the 12 tables has rows in the fixture (as postgres)');

-- 1. Catalog ---------------------------------------------------------------------
select ok(
  not pg_catalog.has_table_privilege('anon', pg_catalog.format('public.%I', t), 'SELECT')
  and not pg_catalog.has_any_column_privilege('anon', pg_catalog.format('public.%I', t), 'SELECT'),
  'CATALOG: anon has neither table nor any column SELECT on ' || t)
from pg_temp.child_tables() as t;
select is(
  (select pg_catalog.count(*)::integer
   from pg_catalog.pg_class as class cross join lateral pg_catalog.aclexplode(class.relacl) as acl
   where class.oid in (select pg_catalog.format('public.%I', t)::regclass from pg_temp.child_tables() as t)
     and acl.grantee in (0, (select oid from pg_catalog.pg_roles where rolname = 'anon')))
  + (select pg_catalog.count(*)::integer
     from pg_catalog.pg_attribute as attribute cross join lateral pg_catalog.aclexplode(attribute.attacl) as acl
     where attribute.attrelid in (select pg_catalog.format('public.%I', t)::regclass from pg_temp.child_tables() as t)
       and attribute.attnum > 0
       and acl.grantee in (0, (select oid from pg_catalog.pg_roles where rolname = 'anon'))),
  0, 'CATALOG: neither anon nor PUBLIC holds any table or column privilege on the 12 tables');
select ok(
  (select pg_catalog.bool_and(class.relrowsecurity) from pg_catalog.pg_class as class
   where class.oid in (select pg_catalog.format('public.%I', t)::regclass from pg_temp.child_tables() as t)),
  'CATALOG: row level security is still enabled on all 12 tables');
select is_empty(
  $$select policy.polrelid::regclass::text || '.' || policy.polname
    from pg_catalog.pg_policy as policy
    where policy.polrelid in (select pg_catalog.format('public.%I', t)::regclass from pg_temp.child_tables() as t)
      and (policy.polroles && array[0::oid, (select oid from pg_catalog.pg_roles where rolname = 'anon')]
           or policy.polname like '%\_public\_read' or policy.polname like '%\_read\_public'
           or pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) like '%tournament_is_public%')$$,
  'CATALOG: no policy on the 12 tables applies to anon or PUBLIC, or is a public-read policy');
select ok(
  (select pg_catalog.bool_and(pg_catalog.has_table_privilege('authenticated', pg_catalog.format('public.%I', t), 'SELECT'))
   from pg_temp.child_tables() as t),
  'CATALOG: authenticated keeps table SELECT on all 12 tables (owner reads go through RLS)');
select is(
  (select pg_catalog.string_agg(t, ',' order by t) from pg_temp.child_tables() as t
   where exists (
     select 1 from pg_catalog.pg_policy as policy
     where policy.polrelid = pg_catalog.format('public.%I', t)::regclass
       and policy.polcmd in ('r', '*')
       and policy.polroles @> array[(select oid from pg_catalog.pg_roles where rolname = 'authenticated')]
   )),
  'courts,division_award_settings,division_courts,division_days,divisions,event_days,matches,'
  || 'stage_advancement_overrides,stage_entries,stage_tie_resolutions,stages,teams',
  'CATALOG: every one of the 12 tables still has an authenticated (owner) read policy');
select ok(
  pg_catalog.has_function_privilege('anon', 'public.get_public_board_v1(text)', 'EXECUTE')
  and (select procedure.prosecdef from pg_catalog.pg_proc as procedure
       where procedure.oid = 'public.get_public_board_v1(text)'::regprocedure),
  'CATALOG: anon may execute the SECURITY DEFINER board RPC (it needs no table grant)');

-- 2. Realtime publication ---------------------------------------------------------
select is_empty(
  $$select tablename from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public'
      and tablename in (select t from pg_temp.child_tables() as t)$$,
  'PUBLICATION: supabase_realtime no longer carries matches, stages or any other child table');
select ok(
  exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime'),
  'PUBLICATION: the supabase_realtime publication itself still exists');
select is_empty(
  $$select tablename from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime_messages_publication' and schemaname <> 'realtime'$$,
  'PUBLICATION: the broadcast publication still carries only realtime.messages partitions');

-- 3. anon: every child table is a permission error -------------------------------
select pg_temp.begin_anon();
set local role anon;
select throws_ok(pg_catalog.format('select 1 from public.%I limit 1', t),
  '42501', 'permission denied for table ' || t,
  'ANON: select from ' || t || ' is a permission error')
from pg_temp.child_tables() as t;
select throws_ok(pg_catalog.format('select pg_catalog.count(*) from public.%I where tournament_id = %L', t,
    'f181c100-0000-4000-8000-000000000001'),
  '42501', 'permission denied for table ' || t,
  'ANON: count(*) filtered to a public tournament on ' || t || ' is a permission error')
from pg_temp.child_tables() as t;
select throws_ok($$select id, tournament_id, created_at from public.stage_tie_resolutions$$,
  '42501', 'permission denied for table stage_tie_resolutions',
  'ANON: the formerly granted tie-resolution columns are a permission error');
select throws_ok($$select id, tournament_id, kind, created_at from public.stage_advancement_overrides$$,
  '42501', 'permission denied for table stage_advancement_overrides',
  'ANON: the formerly granted advancement-override columns are a permission error');
select throws_ok(
  $$insert into public.teams (tournament_id, division_id, name, team_no)
    values ('f181c100-0000-4000-8000-000000000002', 'f181c200-0000-4000-8000-000000000002', 'Anon', 9)$$,
  '42501', 'permission denied for table teams', 'ANON: writes stay a permission error');

-- 4. anon: the public page reads through the exact-code board RPC ----------------
select is(
  (select pg_catalog.string_agg(key || '=' || pg_catalog.jsonb_array_length(value), ',' order by key)
   from pg_catalog.jsonb_each(public.get_public_board_v1('s181c-pub'))),
  -- M44 (G2) adds group_confirmations, G4 group_manual_rankings; this fixture has none.
  'advancement_overrides=1,award_settings=1,courts=1,divisions=1,event_days=1,group_confirmations=0,group_manual_rankings=0,matches=1,'
  || 'stage_entries=3,stages=1,teams=3,tie_resolutions=1',
  'ANON: the board RPC returns every section of the public tournament');
select is(
  (select pg_catalog.string_agg(team->>'name' || ':' || coalesce(team->>'leader', '-'), ',' order by team->>'name')
   from pg_catalog.jsonb_array_elements(public.get_public_board_v1('s181c-pub')->'teams') as team),
  'P1:Lead P1,P2:-,P3:-', 'ANON: the board RPC returns the public tournament''s teams');
select is(
  public.get_public_board_v1('s181c-pub') #>> '{matches,0,score_a}', '13',
  'ANON: the board RPC returns the public match score');
select ok(
  not (public.get_public_board_v1('s181c-pub')::text like '%S181c private note%')
  and not (public.get_public_board_v1('s181c-pub')::text like '%end_scores%')
  and not (public.get_public_board_v1('s181c-pub')::text like '%created_by%'),
  'ANON: the board RPC carries no tie note, end_scores or created_by');
select is(public.get_public_board_v1('s181c-priv'), null,
  'ANON: the board RPC returns nothing for the private tournament');
select is(public.get_public_board_v1('s181c-%'), null,
  'ANON: the board RPC does not treat % as a pattern');
reset role;

-- 5. authenticated stranger: no published child rows from the tables -------------
select pg_temp.begin_request('f181c000-0000-4000-8000-000000000002');
set local role authenticated;
select is(pg_temp.fixture_rows(t), 0,
  'STRANGER: a signed-in non-owner reads no row of ' || t || ' (public or private tournament)')
from pg_temp.child_tables() as t;
select is(
  pg_catalog.jsonb_array_length(public.get_public_board_v1('s181c-pub')->'teams'), 3,
  'STRANGER: a signed-in non-owner still reads the public board through the RPC');
select is(public.get_public_board_v1('s181c-priv'), null,
  'STRANGER: and not the private tournament''s');
reset role;

-- 6. owner: reads and writes as before --------------------------------------------
select pg_temp.begin_request('f181c000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (select pg_catalog.string_agg(t || '=' || pg_temp.fixture_rows(t), ',' order by t) from pg_temp.child_tables() as t),
  'courts=1,division_award_settings=1,division_courts=1,division_days=1,divisions=2,event_days=1,'
  || 'matches=1,stage_advancement_overrides=1,stage_entries=3,stage_tie_resolutions=1,stages=2,teams=5',
  'OWNER: reads every row of its public and private tournaments in all 12 tables');
select is(
  (select note || '|' || created_by::text from public.stage_tie_resolutions
   where id = 'f181c800-0000-4000-8000-000000000001'),
  'S181c private note|f181c000-0000-4000-8000-000000000001',
  'OWNER: still reads its own private tie note and created_by');
select lives_ok(
  $$insert into public.teams (id, tournament_id, division_id, name, team_no)
    values ('f181c300-0000-4000-8000-000000000023', 'f181c100-0000-4000-8000-000000000002',
            'f181c200-0000-4000-8000-000000000002', 'X3', 3)$$,
  'OWNER: inserts a team into its draft tournament');
select lives_ok(
  $$update public.teams set name = 'X3 renamed' where id = 'f181c300-0000-4000-8000-000000000023'$$,
  'OWNER: updates its team');
select is(
  (select name from public.teams where id = 'f181c300-0000-4000-8000-000000000023'),
  'X3 renamed', 'OWNER: reads back its write');
select lives_ok(
  $$delete from public.teams where id = 'f181c300-0000-4000-8000-000000000023'$$,
  'OWNER: deletes its team');
reset role;

-- The stranger cannot write into the owner's tournament either.
select pg_temp.begin_request('f181c000-0000-4000-8000-000000000002');
set local role authenticated;
select throws_ok(
  $$insert into public.teams (tournament_id, division_id, name, team_no)
    values ('f181c100-0000-4000-8000-000000000002', 'f181c200-0000-4000-8000-000000000002', 'Stranger', 8)$$,
  '42501', null, 'STRANGER: cannot insert into another organiser''s tournament');
select lives_ok(
  $$update public.teams set name = 'hijack' where id = 'f181c300-0000-4000-8000-000000000021'$$,
  'STRANGER: an update of another organiser''s team runs');
reset role;
select is(
  (select name from public.teams where id = 'f181c300-0000-4000-8000-000000000021'),
  'X1', 'STRANGER: but touches no row (the owner''s team keeps its name)');

-- 7. GraphQL as anon (pg_graphql may be absent locally and in production) --------
-- Exactly one assertion, including when unavailable.
create function pg_temp.graphql_child_tables_hidden() returns setof text language plpgsql as $$
declare response jsonb;
begin
  if not exists (select 1 from pg_catalog.pg_extension where extname = 'pg_graphql') then
    return query select * from skip('pg_graphql is not installed; anon GraphQL child-table read unavailable', 1);
    return;
  end if;
  execute 'set local role anon';
  execute $query$select graphql.resolve('{ teamsCollection(first: 5) { edges { node { id } } } matchesCollection(first: 5) { edges { node { id } } } }')$query$
    into response;
  execute 'reset role';
  return next ok(
    response ? 'errors'
    or (coalesce(pg_catalog.jsonb_array_length(response #> '{data,teamsCollection,edges}'), 0) = 0
        and coalesce(pg_catalog.jsonb_array_length(response #> '{data,matchesCollection,edges}'), 0) = 0),
    'GRAPHQL: anon reads no team or match through GraphQL (empty or error)');
end;
$$;
-- No savepoint around it: rolling back to one would also discard pgTAP's
-- record of this assertion. graphql.resolve reports problems in its JSON
-- instead of raising, and the function resets the role itself.
select * from pg_temp.graphql_child_tables_hidden();
reset role;

select * from finish();
rollback;
