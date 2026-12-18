begin;
select plan(45);
-- M18a (#181 slice S1, 20261023090000_public_board_rpc.sql):
-- public.get_public_board_v1(p_slug) returns ONE public tournament's board
-- (ten child-table arrays) by its exact code. Plan:
-- docs/public-board-181-plan.md §3 S1, acceptance 4; R3 (nested divisions).
-- M44 (G2, 20261122090000_group_confirmation.sql) adds an eleventh array,
-- group_confirmations (docs/group-confirmation-plan.md "G2 細節", P3 pgTAP);
-- its own coverage is supabase/tests/group_confirmation_test.sql.
-- G4 (20261124090000_manual_group_ranking.sql) adds a twelfth array,
-- group_manual_rankings; its own coverage is supabase/tests/manual_ranking_test.sql.
--
-- Run ONLY through the rollback runner (pgTAP is installed inside the same
-- rolled-back transaction when the DB does not have it):
--   printf 'create extension if not exists pgtap with schema extensions;\n' > /tmp/pgtap-prelude.sql
--   scripts/pgtap-rollback-run.sh /tmp/pgtap-prelude.sql supabase/tests/public_board_rpc_test.sql
-- When M18a is not applied to the local DB yet, pass
-- supabase/migrations/20261023090000_public_board_rpc.sql before the test.

-- == Catalog: shape, security settings, ACL ==================================
select is(
  pg_catalog.pg_get_function_identity_arguments('public.get_public_board_v1(text)'::regprocedure),
  'p_slug text', 'exactly one scalar text argument (no arrays, no batch lookup)'
);
select is(
  (select pg_catalog.count(*)::integer from pg_catalog.pg_proc
   where proname = 'get_public_board_v1' and pronamespace = 'public'::regnamespace),
  1, 'no overloads'
);
select is(
  pg_catalog.pg_get_function_result('public.get_public_board_v1(text)'::regprocedure),
  'jsonb', 'returns one jsonb value'
);
select is(
  (select prosecdef from pg_catalog.pg_proc where oid = 'public.get_public_board_v1(text)'::regprocedure),
  true, 'SECURITY DEFINER'
);
select is(
  (select proconfig from pg_catalog.pg_proc where oid = 'public.get_public_board_v1(text)'::regprocedure),
  array['search_path=""']::text[], 'proconfig is exactly search_path=""'
);
select is(
  (select provolatile::text from pg_catalog.pg_proc where oid = 'public.get_public_board_v1(text)'::regprocedure),
  's', 'stable'
);
select is(
  (select pg_catalog.string_agg(
     case when acl.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(acl.grantee)::text end
       || ':' || acl.privilege_type || ':' || acl.is_grantable::text, ','
     order by case when acl.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(acl.grantee)::text end)
   from pg_catalog.pg_proc as proc
   cross join lateral pg_catalog.aclexplode(proc.proacl) as acl
   where proc.oid = 'public.get_public_board_v1(text)'::regprocedure),
  'anon:EXECUTE:false,authenticated:EXECUTE:false,postgres:EXECUTE:false',
  'ACL is exactly owner, anon and authenticated; no PUBLIC or service_role grant'
);
select ok(
  pg_catalog.has_function_privilege('anon', 'public.get_public_board_v1(text)', 'EXECUTE')
  and pg_catalog.has_function_privilege('authenticated', 'public.get_public_board_v1(text)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.get_public_board_v1(text)', 'EXECUTE'),
  'anon and authenticated may execute; service_role may not'
);

-- == Fixture ==================================================================
-- INSERT forces drafts (touch trigger) and the settings guard rejects child
-- rows once published, so every child goes in first and publish state is set
-- last, by UPDATE.
insert into auth.users (id, email) values
  ('f1810000-0000-4000-8000-000000000001', 'rpc-181-owner@example.test'),
  ('f1810000-0000-4000-8000-000000000002', 'rpc-181-stranger@example.test');

insert into public.tournaments (id, owner_id, name, public_slug, units) values
  ('f1811000-0000-4000-8000-000000000001', 'f1810000-0000-4000-8000-000000000001', 'RPC181 board', 'rpc-181-board', '{}'),
  ('f1811000-0000-4000-8000-000000000002', 'f1810000-0000-4000-8000-000000000001', 'RPC181 draft', 'rpc-181-draft', '{}'),
  ('f1811000-0000-4000-8000-000000000003', 'f1810000-0000-4000-8000-000000000001', 'RPC181 hidden', 'rpc-181-hidden', '{}'),
  ('f1811000-0000-4000-8000-000000000004', 'f1810000-0000-4000-8000-000000000001', 'RPC181 empty', 'rpc-181-empty', '{}');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('f1812000-0000-4000-8000-000000000001', 'f1811000-0000-4000-8000-000000000001', 'A', 1),
  ('f1812000-0000-4000-8000-000000000002', 'f1811000-0000-4000-8000-000000000001', 'B', 2),
  ('f1812000-0000-4000-8000-000000000003', 'f1811000-0000-4000-8000-000000000002', 'Draft', 1);
insert into public.event_days (id, tournament_id, day_date, day_order, start_minute, end_minute, breaks) values
  ('f1814000-0000-4000-8000-000000000001', 'f1811000-0000-4000-8000-000000000001', '2026-11-03', 1, 480, 1020,
   '[{"startMinute":720,"durationMinutes":60}]');
insert into public.courts (id, tournament_id, court_no, name) values
  ('f1815000-0000-4000-8000-000000000001', 'f1811000-0000-4000-8000-000000000001', 1, null);
insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  ('f1811000-0000-4000-8000-000000000001', 'f1812000-0000-4000-8000-000000000001', 'f1815000-0000-4000-8000-000000000001', 1);
insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no) values
  ('f1811000-0000-4000-8000-000000000001', 'f1812000-0000-4000-8000-000000000001', 'f1814000-0000-4000-8000-000000000001', 540, 720, 1);
insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('f1813000-0000-4000-8000-000000000001', 'f1811000-0000-4000-8000-000000000001', 'f1812000-0000-4000-8000-000000000001', 'T1', 1),
  ('f1813000-0000-4000-8000-000000000002', 'f1811000-0000-4000-8000-000000000001', 'f1812000-0000-4000-8000-000000000001', 'T2', 2),
  ('f1813000-0000-4000-8000-000000000003', 'f1811000-0000-4000-8000-000000000001', 'f1812000-0000-4000-8000-000000000001', 'T3', 3),
  ('f1813000-0000-4000-8000-000000000009', 'f1811000-0000-4000-8000-000000000002', 'f1812000-0000-4000-8000-000000000003', 'Draft team', 1);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config, status) values
  ('f1816000-0000-4000-8000-000000000001', 'f1811000-0000-4000-8000-000000000001', 'f1812000-0000-4000-8000-000000000001',
   1, 'RR', 'round_robin',
   '{"format":"round_robin","groupCount":1,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"open","bufferMinutes":10}}',
   'active');
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage) values
  ('f1811000-0000-4000-8000-000000000001', 'f1812000-0000-4000-8000-000000000001', 'f1816000-0000-4000-8000-000000000001', 'f1813000-0000-4000-8000-000000000001', 1, 1),
  ('f1811000-0000-4000-8000-000000000001', 'f1812000-0000-4000-8000-000000000001', 'f1816000-0000-4000-8000-000000000001', 'f1813000-0000-4000-8000-000000000002', 1, 2);
insert into public.matches (id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, score_a, score_b, end_scores, status, actual_started_at) values
  ('f1817000-0000-4000-8000-000000000001', 'f1811000-0000-4000-8000-000000000001', 'f1812000-0000-4000-8000-000000000001',
   'f1816000-0000-4000-8000-000000000001', 'rr:g1:m1', 1, 1,
   'f1813000-0000-4000-8000-000000000001', 'f1813000-0000-4000-8000-000000000002', 13, 5,
   '[{"a":13,"b":5}]', 'done', pg_catalog.now());
insert into public.stage_tie_resolutions (id, tournament_id, stage_id, group_no, scope, team_ids, team_set,
  method, note, created_by) values
  ('f1818000-0000-4000-8000-000000000001', 'f1811000-0000-4000-8000-000000000001', 'f1816000-0000-4000-8000-000000000001',
   1, 'group',
   array['f1813000-0000-4000-8000-000000000001', 'f1813000-0000-4000-8000-000000000002']::uuid[],
   array['f1813000-0000-4000-8000-000000000001', 'f1813000-0000-4000-8000-000000000002']::uuid[],
   'lot', 'rpc-181-private-note', 'f1810000-0000-4000-8000-000000000001');
insert into public.stage_advancement_overrides (tournament_id, stage_id, team_id, kind, replacement_team_id, created_by) values
  ('f1811000-0000-4000-8000-000000000001', 'f1816000-0000-4000-8000-000000000001',
   'f1813000-0000-4000-8000-000000000002', 'withdrawn', 'f1813000-0000-4000-8000-000000000003',
   'f1810000-0000-4000-8000-000000000001');
insert into public.division_award_settings (division_id, tournament_id, award_places) values
  ('f1812000-0000-4000-8000-000000000001', 'f1811000-0000-4000-8000-000000000001', 3);
-- M44: one legacy marker (no ranking, no author).
insert into public.stage_group_confirmations (tournament_id, stage_id, group_no, ranking, legacy, confirmed_by, confirmed_at) values
  ('f1811000-0000-4000-8000-000000000001', 'f1816000-0000-4000-8000-000000000001', 0, null, true, null, pg_catalog.now());

update public.tournaments
set is_public = (public_slug <> 'rpc-181-draft' and public_slug <> 'rpc-181-hidden'),
  published_at = case when public_slug = 'rpc-181-draft' then null else pg_catalog.now() end
where public_slug like 'rpc-181-%';

create temporary table rpc_181_board as
select public.get_public_board_v1('rpc-181-board') as board;
-- Read back as anon below; the grant dies with the rolled-back transaction.
grant select on rpc_181_board to anon;

-- == Output shape (acceptance 4) =============================================
select is(
  (select pg_catalog.array_agg(key order by key)
   from rpc_181_board cross join lateral pg_catalog.jsonb_object_keys(board) as key),
  array['advancement_overrides', 'award_settings', 'courts', 'divisions', 'event_days',
        'group_confirmations', 'group_manual_rankings', 'matches', 'stage_entries', 'stages', 'teams', 'tie_resolutions']::text[],
  'the board has exactly the twelve top-level keys'
);
select is(
  (select pg_catalog.count(*)::integer
   from rpc_181_board cross join lateral pg_catalog.jsonb_each(board) as entry
   where pg_catalog.jsonb_typeof(entry.value) = 'array'),
  12, 'every top-level value is an array'
);

-- Keys of every element of one array, as one sorted list per distinct shape.
create function pg_temp.element_shapes(p_value jsonb)
returns text[]
language sql
as $$
  select pg_catalog.array_agg(distinct shape order by shape)
  from (
    select (select pg_catalog.string_agg(key, ',' order by key)
            from pg_catalog.jsonb_object_keys(element) as key) as shape
    from pg_catalog.jsonb_array_elements(p_value) as element
  ) as shapes
$$;

select is(
  (select pg_temp.element_shapes(board -> 'divisions') from rpc_181_board),
  array['division_courts,division_days,division_order,id,name,play_format,play_format_custom,target_distance_max,target_distance_min,team_cap']::text[],
  'divisions[*] has exactly the 10 DivisionRow keys (8 columns + 2 nested lists)'
);
select is(
  (select pg_temp.element_shapes(division -> 'division_courts')
   from rpc_181_board cross join lateral pg_catalog.jsonb_array_elements(board -> 'divisions') as division
   where division ->> 'name' = 'A'),
  array['court_no']::text[],
  'divisions[*].division_courts[*] is exactly {court_no}'
);
select is(
  (select pg_temp.element_shapes(division -> 'division_days')
   from rpc_181_board cross join lateral pg_catalog.jsonb_array_elements(board -> 'divisions') as division
   where division ->> 'name' = 'A'),
  array['end_minute,event_day_id,start_minute,window_no']::text[],
  'divisions[*].division_days[*] is exactly {event_day_id, start_minute, end_minute, window_no}'
);
select is(
  (select array[division -> 'division_courts', division -> 'division_days']
   from rpc_181_board cross join lateral pg_catalog.jsonb_array_elements(board -> 'divisions') as division
   where division ->> 'name' = 'B'),
  array['[]'::jsonb, '[]'::jsonb],
  'a division without courts or days nests [] for both (never null)'
);
select is(
  (select pg_temp.element_shapes(board -> 'teams') from rpc_181_board),
  array['coach,division_id,id,leader,manager,member_1,member_2,member_3,member_4,name,org,seed,team_no']::text[],
  'teams[*] is exactly TEAM_COLUMNS'
);
select is(
  (select pg_temp.element_shapes(board -> 'stages') from rpc_181_board),
  array['config,division_id,format,id,name,stage_order,status']::text[],
  'stages[*] is exactly STAGE_COLUMNS'
);
select is(
  (select pg_temp.element_shapes(board -> 'stage_entries') from rpc_181_board),
  array['group_no,seed_in_stage,stage_id,team_id']::text[],
  'stage_entries[*] is exactly STAGE_ENTRY_COLUMNS'
);
select is(
  (select pg_temp.element_shapes(board -> 'matches') from rpc_181_board),
  array['actual_started_at,conditional,court_no,exact_time,group_no,id,match_key,match_no,round_no,scheduled_at,score_a,score_b,stage_id,status,team_a_id,team_b_id']::text[],
  'matches[*] is exactly MATCH_COLUMNS (no end_scores)'
);
select is(
  (select pg_temp.element_shapes(board -> 'event_days') from rpc_181_board),
  array['breaks,day_date,day_order,end_minute,id,start_minute']::text[],
  'event_days[*] is exactly DAY_COLUMNS'
);
select is(
  (select pg_temp.element_shapes(board -> 'courts') from rpc_181_board),
  array['court_no,id,name']::text[],
  'courts[*] is exactly COURT_COLUMNS'
);
select is(
  (select pg_temp.element_shapes(board -> 'tie_resolutions') from rpc_181_board),
  array['created_at,group_no,id,method,scope,stage_id,team_ids']::text[],
  'tie_resolutions[*] is exactly the public columns (no note, no created_by)'
);
select is(
  (select pg_temp.element_shapes(board -> 'advancement_overrides') from rpc_181_board),
  array['created_at,kind,replacement_team_id,stage_id,team_id']::text[],
  'advancement_overrides[*] is exactly the public columns (no created_by)'
);
select is(
  (select pg_temp.element_shapes(board -> 'award_settings') from rpc_181_board),
  array['award_places,division_id']::text[],
  'award_settings[*] is exactly {division_id, award_places}'
);
select is(
  (select pg_temp.element_shapes(board -> 'group_confirmations') from rpc_181_board),
  array['confirmed_at,group_no,legacy,ranking,stage_id']::text[],
  'group_confirmations[*] is exactly {stage_id, group_no, ranking, legacy, confirmed_at} (no confirmed_by)'
);
select is(
  (select pg_catalog.count(*)::integer
   from rpc_181_board
   cross join lateral pg_catalog.jsonb_path_query(board, 'strict $.**') as node
   cross join lateral pg_catalog.jsonb_object_keys(
     case when pg_catalog.jsonb_typeof(node) = 'object' then node else '{}'::jsonb end) as key
   where key in ('end_scores', 'note', 'created_by', 'owner_id', 'tournament_id')),
  0, 'no end_scores, note, created_by, owner_id or tournament_id key at any depth'
);
select ok(
  (select board::text !~ 'rpc-181-private-note' and board::text !~ 'f1810000-0000-4000-8000-000000000001'
   from rpc_181_board),
  'the private note text and the owner id appear nowhere in the output'
);
select is(
  (select pg_catalog.array_agg(pg_catalog.jsonb_array_length(entry.value) order by entry.key)
   from rpc_181_board cross join lateral pg_catalog.jsonb_each(board) as entry),
  -- G4: group_manual_rankings (7th key in order) is empty in this fixture.
  array[1, 1, 1, 2, 1, 1, 0, 1, 2, 1, 3, 1],
  'fixture: every array carries the board''s own rows'
);
select ok(
  (select board::text !~ 'f1813000-0000-4000-8000-000000000009' and board::text !~ 'Draft team'
   from rpc_181_board),
  'another tournament''s rows are not on this board'
);
select is(
  public.get_public_board_v1('rpc-181-empty'),
  '{"teams":[],"stages":[],"stage_entries":[],"matches":[],"divisions":[],"event_days":[],"courts":[],"tie_resolutions":[],"advancement_overrides":[],"award_settings":[],"group_confirmations":[],"group_manual_rankings":[]}'::jsonb,
  'a public tournament with no rows has twelve empty arrays, never null'
);

-- == As anon (the public page and the App API) ===============================
set local role anon;
select ok(
  public.get_public_board_v1('rpc-181-board') is not null,
  'anon: a public tournament''s board is returned by its exact code'
);
select is(
  public.get_public_board_v1('rpc-181-board'),
  (select board from rpc_181_board),
  'anon: the same board as the owner role sees (no RLS dependence)'
);
select is(public.get_public_board_v1('rpc-181-draft'), null, 'anon: a draft returns null');
select is(public.get_public_board_v1('rpc-181-hidden'), null, 'anon: is_public = false returns null even with published_at set');
select is(public.get_public_board_v1('rpc-181-nope-x'), null, 'anon: an unknown well-formed code returns null');
select is(public.get_public_board_v1(null), null, 'anon: null returns null');
select is(public.get_public_board_v1('RPC-181-BOARD'), null, 'anon: uppercase is not a code (no case folding)');
select is(public.get_public_board_v1('rpc-181-%'), null, 'anon: % is not a wildcard');
select is(public.get_public_board_v1('rpc-181-b_ard'), null, 'anon: _ is not a wildcard');
select is(public.get_public_board_v1('rpc-181-.*'), null, 'anon: a regex is not a pattern');
select is(public.get_public_board_v1('abcde'), null, 'anon: shorter than six characters returns null');
select is(
  public.get_public_board_v1('rpc-181-' || pg_catalog.repeat('a', 57)),
  null, 'anon: a 65-character code returns null'
);
select is(
  public.get_public_board_v1('rpc-181-board' || pg_catalog.repeat('x', 64)),
  null, 'anon: an over-long string starting with a real code returns null'
);
select is(
  coalesce(public.get_public_board_v1(' rpc-181-board'), public.get_public_board_v1('rpc-181-board' || pg_catalog.chr(10))),
  null, 'anon: surrounding whitespace or a trailing newline is not trimmed away'
);
reset role;

-- == As a signed-in stranger (authenticated) =================================
set local role authenticated;
select set_config('request.jwt.claim.sub', 'f1810000-0000-4000-8000-000000000002', true);
select ok(
  public.get_public_board_v1('rpc-181-board') is not null,
  'authenticated stranger: a public board is returned by its exact code'
);
select is(
  public.get_public_board_v1('rpc-181-draft'), null,
  'authenticated stranger: someone else''s draft returns null'
);
reset role;

select * from finish();
rollback;
