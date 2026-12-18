begin;
select no_plan();
-- M46 (G5, 20261123090000_final_confirmation.sql): final placements of a
-- division's last single / double elimination stage, through the M44 RPCs.
-- Plan: docs/group-confirmation-plan.md "G5 細節" (資料庫, 安全審查處置 P2-2,
-- P3-3, P3-4, acceptance). Run ONLY through supabase/tests/final_confirmation.sh
-- (rolled back). The backfill and the down script are covered by
-- supabase/tests/final_confirmation_rollback_test.sql.

-- == Helpers ==================================================================
create function pg_temp.id(n integer) returns uuid language sql immutable as $$
 select ('f4600000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.rk(p_teams integer[], p_ranks integer[]) returns jsonb language sql immutable as $$
 select coalesce(jsonb_agg(jsonb_build_object('teamId', pg_temp.id(t.n)::text, 'rank', t.r) order by t.o), '[]'::jsonb)
 from unnest(p_teams, p_ranks) with ordinality as t(n, r, o);
$$;
create function pg_temp.request(p_user integer default 1) returns void language plpgsql as $$
begin
 perform set_config('request.jwt.claim.sub', case when p_user = 0 then '' else pg_temp.id(p_user)::text end, true);
 perform set_config('request.jwt.claims', case when p_user = 0 then '{}' else
   jsonb_build_object('sub', pg_temp.id(p_user), 'role', 'authenticated')::text end, true);
 perform set_config('private.schedule_revision_markers', '', true);
end; $$;
create function pg_temp.rev() returns bigint language sql stable as $$
 select schedule_revision from public.tournaments where id = pg_temp.id(101);
$$;
create function pg_temp.confirm(p_stage integer, p_group integer, p_ranking jsonb, p_user integer default 1)
returns jsonb language plpgsql as $$
declare r jsonb; v_rev bigint := pg_temp.rev();
begin
 perform pg_temp.request(p_user);
 set local role authenticated;
 select public.confirm_stage_group_v1(pg_temp.id(101), v_rev, pg_temp.id(p_stage), p_group, p_ranking) into r;
 reset role;
 return r;
end; $$;
create function pg_temp.unconfirm(p_stage integer, p_group integer, p_user integer default 1)
returns jsonb language plpgsql as $$
declare r jsonb; v_rev bigint := pg_temp.rev();
begin
 perform pg_temp.request(p_user);
 set local role authenticated;
 select public.unconfirm_stage_group_v1(pg_temp.id(101), v_rev, pg_temp.id(p_stage), p_group) into r;
 reset role;
 return r;
end; $$;
create function pg_temp.state() returns jsonb language sql stable as $$
 select jsonb_build_object(
  'revision', pg_temp.rev(),
  'rows', (select coalesce(jsonb_agg(to_jsonb(c) order by c.stage_id, c.group_no), '[]'::jsonb)
    from public.stage_group_confirmations c where c.tournament_id = pg_temp.id(101)));
$$;
create function pg_temp.row_of(p_stage integer, p_group integer) returns public.stage_group_confirmations
language sql stable as $$
 select * from public.stage_group_confirmations where stage_id = pg_temp.id(p_stage) and group_no = p_group;
$$;
create function pg_temp.acl(p_function regprocedure) returns text language sql stable as $$
 select string_agg(case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee)::text end || ':' || a.privilege_type, ',' order by 1)
 from pg_proc p cross join lateral aclexplode(p.proacl) a where p.oid = p_function and a.grantee <> p.proowner;
$$;

-- == Catalog (P3-4): attributes and ACL kept by create or replace ===============
select ok(prosecdef and pg_get_userbyid(proowner) = 'postgres' and proconfig = array['search_path=""']
  and provolatile = 'v', 'confirm_stage_group_v1: SECURITY DEFINER, owner postgres, search_path="", volatile')
 from pg_proc where oid = 'public.confirm_stage_group_v1(uuid,bigint,uuid,integer,jsonb)'::regprocedure;
select is(pg_temp.acl('public.confirm_stage_group_v1(uuid,bigint,uuid,integer,jsonb)'), 'authenticated:EXECUTE',
 'confirm_stage_group_v1: EXECUTE only for authenticated');
select is((select count(*)::integer from pg_proc where pronamespace = 'public'::regnamespace
  and proname = 'confirm_stage_group_v1'), 1, 'confirm: no overload');
select ok(not prosecdef and pg_get_userbyid(proowner) = 'postgres' and proconfig = array['search_path=""']
  and provolatile = 'i' and pg_temp.acl(oid) is null, 'group_count helper: invoker, immutable, search_path="", no grant')
 from pg_proc where oid = 'private.stage_group_confirmation_group_count_v1(text,jsonb)'::regprocedure;
select ok(not prosecdef and pg_get_userbyid(proowner) = 'postgres' and proconfig = array['search_path=""']
  and provolatile = 's' and pg_temp.acl(oid) is null, 'teams helper: invoker, stable, search_path="", no grant')
 from pg_proc where oid = 'private.stage_group_confirmation_teams_v1(uuid,integer,integer)'::regprocedure;
select is(md5(prosrc), '4a4336a73ba033629ddb5910258941c6', 'unconfirm_stage_group_v1 body is the M44 body (not touched)')
 from pg_proc where oid = 'public.unconfirm_stage_group_v1(uuid,bigint,uuid,integer)'::regprocedure;
select is(md5(prosrc), '61412c260c237cf723cc6e3c1765af2a', 'submitted helper body is the M44 body (not touched)')
 from pg_proc where oid = 'private.stage_group_confirmation_submitted_v1(uuid)'::regprocedure;
select is(
 (select array_agg(n.nspname || '.' || p.proname order by n.nspname, p.proname)
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where p.prosrc like '%stage_group_confirmation%' and n.nspname in ('public', 'private')),
 array['private.event_day_clear_blocker_v1', 'private.stage_tiebreak_editable_v1',
       'public.cancel_tournament', 'public.clear_and_replace_division_stage_plan_v1',
       'public.clear_division_stage_plan_v1', 'public.confirm_stage_group_v1', 'public.get_public_board_v1',
       'public.unconfirm_stage_group_v1']::name[]::text[],
 'no scoring / correction / advancement / ranking function reads the confirmations (advancement from an elimination stage is unconditioned)');
-- The backfill list is private and closed.
select is((select pg_get_userbyid(relowner)::text from pg_class where oid = 'private.m46_legacy_backfill'::regclass),
 'postgres', 'm46_legacy_backfill owner is postgres');
select ok((select relrowsecurity from pg_class where oid = 'private.m46_legacy_backfill'::regclass), 'm46_legacy_backfill: RLS enabled');
select is(
 (select count(*)::integer from pg_class c cross join lateral aclexplode(c.relacl) a
  where c.oid = 'private.m46_legacy_backfill'::regclass and a.grantee <> c.relowner),
 0, 'm46_legacy_backfill: no grant to PUBLIC, anon, authenticated or service_role');
select ok(not has_table_privilege(r, 'private.m46_legacy_backfill', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
 r || ' has no privilege on m46_legacy_backfill')
 from unnest(array['anon', 'authenticated', 'service_role']) r;
select ok(not exists(select 1 from pg_publication_tables where schemaname = 'private' and tablename = 'm46_legacy_backfill'),
 'm46_legacy_backfill is in no publication');

-- == Helper values =============================================================
select is(private.stage_group_confirmation_group_count_v1(f, c::jsonb), e, 'group count: ' || f || ' ' || c)
from (values
 ('single_elim', '{"format":"single_elim"}', 0),
 ('double_elim', '{"format":"double_elim","groupCount":4}', 0),
 ('swiss', '{}', 0),
 ('round_robin', '{"groupCount":1}', 0),
 ('round_robin', '{"groupCount":3}', 3),
 ('group_double_elim', '{"groupCount":2}', 2),
 ('group_double_elim', '{}', 1),
 ('knockout', '{}', null)
) as v(f, c, e);

-- == Fixture ===================================================================
insert into auth.users(id, email) values
 (pg_temp.id(1), 'g5-owner@example.test'), (pg_temp.id(2), 'g5-stranger@example.test');
set local session_replication_role = replica;
insert into public.tournaments(id, owner_id, name, public_slug) values
 (pg_temp.id(101), pg_temp.id(1), 'G5 main', 'g5-final-main');
insert into public.divisions(id, tournament_id, name, division_order)
select pg_temp.id(d), pg_temp.id(101), 'D' || d, d - 200 from generate_series(201, 205) d;
-- stage, division, order, format
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config, status)
select pg_temp.id(s.stage), pg_temp.id(101), pg_temp.id(s.division), s.stage_order, 'S' || s.stage,
  s.format::public.stage_format, jsonb_build_object('format', s.format, 'pointsToWin', 13) || s.extra::jsonb, 'active'
from (values
 -- 201: grouped round robin -> single elimination (last), entries keep group_no
 (501, 201, 1, 'round_robin', '{"groupCount":2}'),
 (511, 201, 2, 'single_elim', '{}'),
 -- 202: double elimination, the only stage
 (502, 202, 1, 'double_elim', '{}'),
 -- 203: single elimination followed by an undrawn (empty) round robin
 (503, 203, 1, 'single_elim', '{}'),
 (513, 203, 2, 'round_robin', '{"groupCount":1}'),
 -- 204: double elimination followed by a single elimination
 (504, 204, 1, 'double_elim', '{}'),
 (514, 204, 2, 'single_elim', '{}'),
 -- 205: single elimination, the only stage (a legacy marker on it)
 (505, 205, 1, 'single_elim', '{}')
) as s(stage, division, stage_order, format, extra);
create temporary table g5_teams(n integer, division integer, stage integer, group_no integer);
insert into g5_teams
select n, 201, 501, case when n <= 1004 then 1 else 2 end from generate_series(1001, 1008) n
union all select n, 202, 502, null from generate_series(1021, 1024) n
union all select n, 203, 503, null from generate_series(1031, 1034) n
union all select n, 204, 504, null from generate_series(1041, 1044) n
union all select n, 205, 505, null from generate_series(1051, 1054) n;
insert into public.teams(id, tournament_id, division_id, name, team_no)
select pg_temp.id(n), pg_temp.id(101), pg_temp.id(division), 'T' || n, row_number() over (partition by division order by n)
from g5_teams;
-- A division-202 team with no entry in 502 (appears only in a match below).
insert into public.teams(id, tournament_id, division_id, name, team_no)
values (pg_temp.id(1029), pg_temp.id(101), pg_temp.id(202), 'T1029', 9);
insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select pg_temp.id(101), pg_temp.id(division), pg_temp.id(stage), pg_temp.id(n), group_no,
  row_number() over (partition by stage order by n)
from g5_teams;
-- 511: the two best of each 501 group, with their source group numbers (P3-3).
insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage) values
 (pg_temp.id(101), pg_temp.id(201), pg_temp.id(511), pg_temp.id(1001), 1, 1),
 (pg_temp.id(101), pg_temp.id(201), pg_temp.id(511), pg_temp.id(1002), 1, 2),
 (pg_temp.id(101), pg_temp.id(201), pg_temp.id(511), pg_temp.id(1005), 2, 3),
 (pg_temp.id(101), pg_temp.id(201), pg_temp.id(511), pg_temp.id(1006), 2, 4);
insert into public.matches(id, tournament_id, division_id, stage_id, match_key, round_no, team_a_id, team_b_id, score_a, score_b, status) values
 (pg_temp.id(601), pg_temp.id(101), pg_temp.id(201), pg_temp.id(511), 'se:r1:m1', 1, pg_temp.id(1001), pg_temp.id(1006), 13, 4, 'done'),
 (pg_temp.id(602), pg_temp.id(101), pg_temp.id(202), pg_temp.id(502), 'de:w1:m1', 1, pg_temp.id(1021), pg_temp.id(1029), 13, 2, 'done');
insert into public.stage_group_confirmations(tournament_id, stage_id, group_no, ranking, legacy, confirmed_by, confirmed_at)
values (pg_temp.id(101), pg_temp.id(505), 0, null, true, null, now() - interval '1 day');
update public.tournaments set published_at = now(), is_public = true where id = pg_temp.id(101);
set local session_replication_role = origin;
select pg_temp.request();

select is(private.stage_group_confirmation_teams_v1(pg_temp.id(511), 0, 0),
 array[pg_temp.id(1001), pg_temp.id(1002), pg_temp.id(1005), pg_temp.id(1006)]::uuid[] ,
 'teams helper, elimination stage: every entry, entry group_no ignored (P3-3)');
select is(private.stage_group_confirmation_teams_v1(pg_temp.id(511), 0, 1), array[]::uuid[],
 'teams helper, elimination stage: group 1 is empty (one table is 0)');
select is(private.stage_group_confirmation_teams_v1(pg_temp.id(502), 0, 0),
 array[pg_temp.id(1021), pg_temp.id(1022), pg_temp.id(1023), pg_temp.id(1024)]::uuid[],
 'teams helper, elimination stage: entries only (a match-only team is not a stage team)');
select is(private.stage_group_confirmation_teams_v1(pg_temp.id(501), 2, 2),
 array[pg_temp.id(1005), pg_temp.id(1006), pg_temp.id(1007), pg_temp.id(1008)]::uuid[],
 'teams helper, round robin group 2: unchanged M44 behaviour');

-- == Not the last stage (P2-2): invalid_format, nothing written ================
create temporary table g5_snap as select pg_temp.state() as state;
select is(pg_temp.confirm(503, 0, pg_temp.rk(array[1031,1032], array[1,2]))->>'status', 'invalid_format',
 'single elimination followed by an undrawn stage: invalid_format');
select is(pg_temp.confirm(504, 0, pg_temp.rk(array[1041,1042], array[1,2]))->>'status', 'invalid_format',
 'double elimination followed by a single elimination: invalid_format');
select is(pg_temp.confirm(503, 0, '[]'::jsonb)->>'status', 'invalid_format',
 'not-last elimination: invalid_format before any ranking check');
select is(pg_temp.unconfirm(503, 0)->>'status', 'not_found', 'not-last elimination unconfirm: no row, not_found');
select is(pg_temp.confirm(514, 0, pg_temp.rk(array[1041], array[1]))->>'status', 'invalid_group',
 'last single elimination without entries: invalid_group');
select is(pg_temp.state(), (select state from g5_snap), 'no not-last-stage call wrote a row or bumped the revision');

-- == Owner only (no write) =====================================================
select is(pg_temp.confirm(502, 0, pg_temp.rk(array[1021,1022], array[1,2]), p_user => 2)->>'status', 'not_found',
 'stranger cannot confirm an elimination stage');
select is(pg_temp.confirm(502, 0, pg_temp.rk(array[1021,1022], array[1,2]), p_user => 0)->>'status', 'not_found',
 'no auth.uid() cannot confirm an elimination stage');
set local role anon;
select throws_ok($$select public.confirm_stage_group_v1(pg_temp.id(101), 0, pg_temp.id(502), 0, '[]'::jsonb)$$,
 '42501', null, 'anon cannot execute confirm');
select throws_ok($$select * from private.m46_legacy_backfill$$, '42501', null, 'anon cannot read the backfill list');
reset role;
select pg_temp.request();
set local role authenticated;
select throws_ok($$select * from private.m46_legacy_backfill$$, '42501', null, 'authenticated cannot read the backfill list');
reset role;
select is(pg_temp.state(), (select state from g5_snap), 'no refused call wrote a row or bumped the revision');

-- == Ranking validation (double elimination, 4 teams) ===========================
create temporary table g5_bad(label text, ranking jsonb);
insert into g5_bad values
 ('null', null),
 ('object', '{"teamId":"x","rank":1}'),
 ('empty array', '[]'),
 ('extra key', (select jsonb_agg(e || '{"note":"x"}') from jsonb_array_elements(pg_temp.rk(array[1021,1022], array[1,2])) e)),
 ('missing rank', (select jsonb_agg(e - 'rank') from jsonb_array_elements(pg_temp.rk(array[1021,1022], array[1,2])) e)),
 ('teamId not a uuid', '[{"teamId":"not-a-uuid","rank":1}]'),
 ('rank 0', pg_temp.rk(array[1021,1022], array[0,2])),
 ('rank above team count', pg_temp.rk(array[1021,1022], array[1,5])),
 ('fractional rank', '[{"teamId":"f4600000-0000-4000-8000-000000001021","rank":1.5}]'),
 ('string rank', '[{"teamId":"f4600000-0000-4000-8000-000000001021","rank":"1"}]'),
 ('repeated team', pg_temp.rk(array[1021,1021], array[1,2])),
 ('more rows than teams', pg_temp.rk(array[1021,1022,1023,1024,1021], array[1,2,3,4,4])),
 ('team of another stage', pg_temp.rk(array[1021,1031], array[1,2])),
 ('team of another division', pg_temp.rk(array[1021,1001], array[1,2])),
 ('team only in a match', pg_temp.rk(array[1021,1029], array[1,2])),
 ('oversized', (select jsonb_agg(jsonb_build_object('teamId', pg_temp.id(1021)::text, 'rank', 1)) from generate_series(1, 2000)));
select is(pg_temp.confirm(502, 0, ranking)->>'status', 'invalid_ranking', 'double elimination malformed ranking rejected: ' || label)
from g5_bad order by label;
select is(pg_temp.confirm(511, 0, ranking)->>'status', 'invalid_ranking', 'single elimination malformed ranking rejected: ' || label)
from g5_bad where label not in ('rank above team count', 'more rows than teams') order by label;
select is(pg_temp.confirm(502, 1, pg_temp.rk(array[1021,1022], array[1,2]))->>'status', 'invalid_group',
 'elimination: group 1 rejected (one table is 0)');
select is(pg_temp.confirm(502, null, pg_temp.rk(array[1021,1022], array[1,2]))->>'status', 'invalid_group',
 'elimination: null group rejected');
select is(pg_temp.state(), (select state from g5_snap), 'no rejected ranking wrote a row or bumped the revision');

-- == Double elimination: confirm (subset, ties) and unconfirm ===================
create temporary table g5_rev as select pg_temp.rev() as rev;
select is(pg_temp.confirm(502, 0, jsonb_build_array(
   jsonb_build_object('rank', 2, 'teamId', upper(pg_temp.id(1022)::text)),
   jsonb_build_object('teamId', pg_temp.id(1021)::text, 'rank', 1.0))),
 jsonb_build_object('status', 'ok', 'revision', (select rev + 1 from g5_rev)),
 'double elimination last stage: a subset (places 1-2) confirms with revision + 1');
select is((pg_temp.row_of(502, 0)).ranking, pg_temp.rk(array[1021,1022], array[1,2]),
 'stored canonically (sorted, lowercase ids, integer ranks)');
select ok((select not legacy and confirmed_by = pg_temp.id(1) and tournament_id = pg_temp.id(101) from pg_temp.row_of(502, 0)),
 'confirmed_by = auth.uid(), legacy false');
select is(pg_temp.confirm(502, 0, pg_temp.rk(array[1021,1022,1023,1024], array[1,2,3,3]))->>'status', 'ok',
 'double elimination: all four with a shared third place: ok (overwrites)');
select is((pg_temp.row_of(502, 0)).ranking, pg_temp.rk(array[1021,1022,1023,1024], array[1,2,3,3]), 'the new ranking replaced the old one');
select is((select count(*)::integer from public.stage_group_confirmations where stage_id = pg_temp.id(502)), 1, 'still one row');
select is((select e from jsonb_array_elements(public.get_public_board_v1('g5-final-main') -> 'group_confirmations') e
  where e->>'stage_id' = pg_temp.id(502)::text),
 jsonb_build_object('stage_id', pg_temp.id(502), 'group_no', 0, 'legacy', false,
   'ranking', pg_temp.rk(array[1021,1022,1023,1024], array[1,2,3,3]), 'confirmed_at', (pg_temp.row_of(502, 0)).confirmed_at),
 'the elimination confirmation is on the public board as group 0 (no confirmed_by)');
truncate g5_rev;
insert into g5_rev select pg_temp.rev();
select is(pg_temp.unconfirm(502, 1)->>'status', 'invalid_group', 'elimination unconfirm: group 1 rejected');
select is(pg_temp.unconfirm(502, 0, p_user => 2)->>'status', 'not_found', 'stranger cannot unconfirm');
select is(pg_temp.unconfirm(502, 0), jsonb_build_object('status', 'ok', 'revision', (select rev + 1 from g5_rev)),
 'double elimination unconfirm: ok with revision + 1');
select ok(pg_temp.row_of(502, 0) is null, 'the row is gone');
select is(pg_temp.unconfirm(502, 0)->>'status', 'not_found', 'unconfirm again: not_found');

-- == Grouped round robin -> single elimination (P3-3) ===========================
select is(pg_temp.confirm(511, 1, pg_temp.rk(array[1001,1002], array[1,2]))->>'status', 'invalid_group',
 'single elimination drawn from groups: group 1 is not a group');
select is(pg_temp.confirm(511, 0, pg_temp.rk(array[1001,1006,1002,1005], array[1,2,3,3]))->>'status', 'ok',
 'single elimination drawn from two groups: all four teams (both source groups) confirm');
select is((pg_temp.row_of(511, 0)).ranking, pg_temp.rk(array[1001,1006,1002,1005], array[1,2,3,3]), 'all four teams stored');
select is(pg_temp.confirm(501, 1, pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]))->>'status', 'advancement_submitted',
 'the round robin source stays frozen (M44 behaviour unchanged)');
select is(pg_temp.unconfirm(511, 0)->>'status', 'ok', 'single elimination unconfirm: ok');

-- == A legacy marker on a last elimination stage ================================
select is(pg_temp.unconfirm(505, 0)->>'status', 'ok', 'a legacy marker on an elimination stage can be removed');
set local session_replication_role = replica;
insert into public.stage_group_confirmations(tournament_id, stage_id, group_no, ranking, legacy, confirmed_by, confirmed_at)
values (pg_temp.id(101), pg_temp.id(505), 0, null, true, null, now() - interval '1 day');
set local session_replication_role = origin;
select is(pg_temp.confirm(505, 0, pg_temp.rk(array[1051,1052,1053,1054], array[1,2,3,4]))->>'status', 'ok',
 'confirming over a legacy marker: ok');
select ok((select not legacy and ranking is not null and confirmed_by = pg_temp.id(1) from pg_temp.row_of(505, 0)),
 'the legacy marker became an ordinary confirmation');

-- == cancel_tournament removes elimination confirmations too ====================
select ok(pg_temp.row_of(505, 0) is not null, 'fixture: an elimination confirmation before cancel');
select pg_temp.request();
set local role authenticated;
select is(public.cancel_tournament(pg_temp.id(101), pg_temp.rev(), 'G5 main')->>'ok', 'true', 'owner cancels the tournament');
reset role;
select is((select count(*)::integer from public.stage_group_confirmations where tournament_id = pg_temp.id(101)), 0,
 'cancel_tournament deleted the elimination confirmations');

select * from finish();
rollback;
