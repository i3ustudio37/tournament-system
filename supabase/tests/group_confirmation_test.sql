begin;
select no_plan();
-- M44 (G2, 20261122090000_group_confirmation.sql): owner-only group
-- confirmations. Plan: docs/group-confirmation-plan.md "G2 細節" (P2-1..P2-4,
-- P3 pgTAP, ranking scope, the TS <-> DB group_no table, acceptance).
-- Run ONLY through supabase/tests/group_confirmation.sh (rolled back).

-- == Helpers ==================================================================
create function pg_temp.id(n integer) returns uuid language sql immutable as $$
 select ('f4400000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
-- [{teamId, rank}] in the order given; team numbers are pg_temp.id numbers.
create function pg_temp.rk(p_teams integer[], p_ranks integer[]) returns jsonb language sql immutable as $$
 select coalesce(jsonb_agg(jsonb_build_object('teamId', pg_temp.id(t.n)::text, 'rank', t.r) order by t.o), '[]'::jsonb)
 from unnest(p_teams, p_ranks) with ordinality as t(n, r, o);
$$;
create function pg_temp.request(p_user integer default 1, p_marker text default '') returns void language plpgsql as $$
begin
 perform set_config('request.jwt.claim.sub', case when p_user = 0 then '' else pg_temp.id(p_user)::text end, true);
 perform set_config('request.jwt.claims', case when p_user = 0 then '{}' else
   jsonb_build_object('sub', pg_temp.id(p_user), 'role', 'authenticated')::text end, true);
 perform set_config('private.schedule_revision_markers', p_marker, true);
end; $$;
create function pg_temp.rev(p_tournament integer default 101) returns bigint language sql stable as $$
 select schedule_revision from public.tournaments where id = pg_temp.id(p_tournament);
$$;
create function pg_temp.confirm(p_stage integer, p_group integer, p_ranking jsonb,
  p_rev bigint default null, p_tournament integer default 101, p_user integer default 1,
  p_marker text default '') returns jsonb language plpgsql as $$
declare r jsonb; v_rev bigint := coalesce(p_rev, pg_temp.rev(p_tournament));
  v_tournament uuid := pg_temp.id(p_tournament); v_stage uuid := pg_temp.id(p_stage);
begin
 perform pg_temp.request(p_user, p_marker);
 set local role authenticated;
 select public.confirm_stage_group_v1(v_tournament, v_rev, v_stage, p_group, p_ranking) into r;
 reset role;
 return r;
end; $$;
create function pg_temp.unconfirm(p_stage integer, p_group integer,
  p_rev bigint default null, p_tournament integer default 101, p_user integer default 1) returns jsonb language plpgsql as $$
declare r jsonb; v_rev bigint := coalesce(p_rev, pg_temp.rev(p_tournament));
  v_tournament uuid := pg_temp.id(p_tournament); v_stage uuid := pg_temp.id(p_stage);
begin
 perform pg_temp.request(p_user);
 set local role authenticated;
 select public.unconfirm_stage_group_v1(v_tournament, v_rev, v_stage, p_group) into r;
 reset role;
 return r;
end; $$;
-- Everything a rejected call must leave alone: the fixture tournaments'
-- revisions and every confirmation row of theirs.
create function pg_temp.state() returns jsonb language sql stable as $$
 select jsonb_build_object(
  'revisions', (select jsonb_agg(schedule_revision order by id) from public.tournaments
    where id in (pg_temp.id(101), pg_temp.id(102), pg_temp.id(103))),
  'rows', (select coalesce(jsonb_agg(to_jsonb(c) order by c.stage_id, c.group_no), '[]'::jsonb)
    from public.stage_group_confirmations c
    where c.tournament_id in (pg_temp.id(101), pg_temp.id(102), pg_temp.id(103))));
$$;
create function pg_temp.row_of(p_stage integer, p_group integer) returns public.stage_group_confirmations
language sql stable as $$
 select * from public.stage_group_confirmations where stage_id = pg_temp.id(p_stage) and group_no = p_group;
$$;
create function pg_temp.board(p_slug text default 'g2-confirm-main') returns jsonb language sql stable as $$
 select public.get_public_board_v1(p_slug);
$$;
-- Keys of every element of one array, one sorted list per distinct shape.
create function pg_temp.element_shapes(p_value jsonb) returns text[] language sql as $$
 select array_agg(distinct shape order by shape)
 from (select (select string_agg(key, ',' order by key) from jsonb_object_keys(element) as key) as shape
       from jsonb_array_elements(p_value) as element) as shapes
$$;

-- == Catalog: table ============================================================
select is(
 (select array_agg(attname || ':' || format_type(atttypid, atttypmod) || ':' || attnotnull order by attnum)
  from pg_attribute where attrelid = 'public.stage_group_confirmations'::regclass and attnum > 0 and not attisdropped),
 array['tournament_id:uuid:true', 'stage_id:uuid:true', 'group_no:integer:true', 'ranking:jsonb:false',
       'legacy:boolean:true', 'confirmed_by:uuid:false', 'confirmed_at:timestamp with time zone:true'],
 'table columns, types and nullability');
select is(
 (select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.stage_group_confirmations'::regclass and contype = 'p'),
 'PRIMARY KEY (stage_id, group_no)', 'primary key (stage_id, group_no)');
select is(
 (select array_agg(pg_get_constraintdef(oid)) from pg_constraint where conrelid = 'public.stage_group_confirmations'::regclass and contype = 'f'),
 array['FOREIGN KEY (stage_id, tournament_id) REFERENCES stages(id, tournament_id) ON DELETE CASCADE'],
 'exactly one FK: (stage_id, tournament_id) -> stages on delete cascade');
select is((select pg_get_userbyid(relowner)::text from pg_class where oid = 'public.stage_group_confirmations'::regclass),
 'postgres', 'table owner is postgres');
select ok((select relrowsecurity from pg_class where oid = 'public.stage_group_confirmations'::regclass), 'RLS enabled');
select is(
 (select array_agg(policyname || ':' || cmd || ':' || array_to_string(roles, '+') || ':' || qual)
  from pg_policies where schemaname = 'public' and tablename = 'stage_group_confirmations'),
 array['stage_group_confirmations_owner_select:SELECT:authenticated:private.owns_tournament(tournament_id)'],
 'one policy: owner select for authenticated; no write policy');
select is(
 (select string_agg(case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee)::text end || ':' || a.privilege_type, ','
    order by 1)
  from pg_class c cross join lateral aclexplode(c.relacl) a
  where c.oid = 'public.stage_group_confirmations'::regclass and a.grantee <> c.relowner),
 'authenticated:SELECT', 'table ACL: only authenticated SELECT (no PUBLIC, anon, service_role)');
select ok(not exists(select 1 from pg_publication_tables where schemaname = 'public' and tablename = 'stage_group_confirmations'),
 'not in any (realtime) publication');

-- == Catalog: functions ========================================================
select is(pg_get_function_identity_arguments('public.confirm_stage_group_v1(uuid,bigint,uuid,integer,jsonb)'::regprocedure),
 'p_tournament_id uuid, p_expected_revision bigint, p_stage_id uuid, p_group_no integer, p_ranking jsonb', 'confirm signature');
select is(pg_get_function_identity_arguments('public.unconfirm_stage_group_v1(uuid,bigint,uuid,integer)'::regprocedure),
 'p_tournament_id uuid, p_expected_revision bigint, p_stage_id uuid, p_group_no integer', 'unconfirm signature');
select is((select count(*)::integer from pg_proc where pronamespace = 'public'::regnamespace
  and proname in ('confirm_stage_group_v1', 'unconfirm_stage_group_v1')), 2, 'no overloads');
select ok(prosecdef and pg_get_userbyid(proowner) = 'postgres' and proconfig = array['search_path=""']
  and provolatile = 'v' and pg_get_function_result(oid) = 'jsonb', proname || ': SECURITY DEFINER, owner postgres, search_path="", volatile, jsonb')
 from pg_proc where oid in ('public.confirm_stage_group_v1(uuid,bigint,uuid,integer,jsonb)'::regprocedure,
   'public.unconfirm_stage_group_v1(uuid,bigint,uuid,integer)'::regprocedure);
select is(
 (select string_agg(case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee)::text end || ':' || a.privilege_type, ',' order by 1)
  from aclexplode(proacl) a where a.grantee <> proowner),
 'authenticated:EXECUTE', proname || ': EXECUTE only for authenticated')
 from pg_proc where oid in ('public.confirm_stage_group_v1(uuid,bigint,uuid,integer,jsonb)'::regprocedure,
   'public.unconfirm_stage_group_v1(uuid,bigint,uuid,integer)'::regprocedure);
select ok(not prosecdef and pg_get_userbyid(proowner) = 'postgres' and proconfig = array['search_path=""']
  and not has_function_privilege('anon', oid, 'EXECUTE')
  and not has_function_privilege('authenticated', oid, 'EXECUTE')
  and not has_function_privilege('service_role', oid, 'EXECUTE')
  and not exists(select 1 from aclexplode(proacl) a where a.grantee = 0),
  proname || ': private helper, invoker, closed to every client role')
 from pg_proc where oid in ('private.stage_group_confirmation_group_count_v1(text,jsonb)'::regprocedure,
   'private.stage_group_confirmation_teams_v1(uuid,integer,integer)'::regprocedure,
   'private.stage_group_confirmation_submitted_v1(uuid)'::regprocedure);
select ok(has_function_privilege('authenticated', 'public.cancel_tournament(uuid,bigint,text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.cancel_tournament(uuid,bigint,text)', 'EXECUTE')
  and (select prosecdef and proconfig = array['search_path=""'] from pg_proc where oid = 'public.cancel_tournament(uuid,bigint,text)'::regprocedure),
 'cancel_tournament keeps its attributes and ACL');

-- == Fixture ===================================================================
-- Children first, all with triggers off (replica), then publish.
insert into auth.users(id, email) values
 (pg_temp.id(1), 'g2-owner@example.test'), (pg_temp.id(2), 'g2-stranger@example.test');
set local session_replication_role = replica;
insert into public.tournaments(id, owner_id, name, public_slug) values
 (pg_temp.id(101), pg_temp.id(1), 'G2 main', 'g2-confirm-main'),
 (pg_temp.id(102), pg_temp.id(1), 'G2 other', 'g2-confirm-other'),
 (pg_temp.id(103), pg_temp.id(1), 'G2 draft', 'g2-confirm-draft');
insert into public.divisions(id, tournament_id, name, division_order)
select pg_temp.id(d), pg_temp.id(case when d = 208 then 102 when d = 209 then 103 else 101 end), 'D' || d,
  case when d >= 208 then 1 else d - 200 end
from unnest(array[201, 202, 203, 204, 205, 206, 207, 208, 209]) d;
-- stage, division, order, format, config
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config, status)
select pg_temp.id(s.stage), pg_temp.id(case when s.division = 208 then 102 when s.division = 209 then 103 else 101 end),
  pg_temp.id(s.division), s.stage_order, 'S' || s.stage, s.format::public.stage_format, s.config::jsonb, 'active'
from (values
 (501, 201, 1, 'round_robin', '{"format":"round_robin","groupCount":1,"pointsToWin":13,"advanceCount":2}'),
 (511, 201, 2, 'single_elim', '{"format":"single_elim","pointsToWin":13,"placementScope":2}'),
 (502, 202, 1, 'swiss', '{"format":"swiss","roundCount":3,"pointsToWin":13}'),
 (503, 203, 1, 'round_robin', '{"format":"round_robin","groupCount":3,"pointsToWin":13}'),
 (504, 204, 1, 'group_double_elim', '{"format":"group_double_elim","groupCount":1,"placementScope":2,"placementRule":"band","tieMode":"playoff","pointsToWin":13}'),
 (505, 205, 1, 'group_double_elim', '{"format":"group_double_elim","groupCount":2,"placementScope":5,"placementRule":"band","tieMode":"playoff","pointsToWin":13}'),
 (515, 205, 2, 'single_elim', '{"format":"single_elim","pointsToWin":13}'),
 (506, 206, 1, 'group_double_elim', '{"format":"group_double_elim","groupCount":2,"placementScope":5,"placementRule":"band","tieMode":"tie","pointsToWin":13}'),
 (507, 207, 1, 'single_elim', '{"format":"single_elim","pointsToWin":13}'),
 (508, 208, 1, 'round_robin', '{"format":"round_robin","groupCount":1,"pointsToWin":13}'),
 (509, 209, 1, 'round_robin', '{"format":"round_robin","groupCount":1,"pointsToWin":13}')
) as s(stage, division, stage_order, format, config);
-- team number, division, stage, entry group_no
create temporary table g2_teams(n integer, division integer, stage integer, group_no integer);
insert into g2_teams
select n, 201, 501, 1 from generate_series(1001, 1004) n
union all select n, 202, 502, null from generate_series(1011, 1014) n
union all select n, 203, 503, 1 from generate_series(1021, 1023) n
union all select n, 203, 503, 2 from generate_series(1024, 1026) n
union all select n, 204, 504, 1 from generate_series(1031, 1034) n
union all select n, 205, 505, 1 from generate_series(1041, 1046) n
union all select n, 205, 505, 2 from generate_series(1047, 1052) n
union all select n, 206, 506, 1 from generate_series(1061, 1066) n
union all select n, 206, 506, 2 from generate_series(1067, 1072) n
union all select n, 207, 507, null from generate_series(1081, 1084) n
union all select n, 208, 508, 1 from generate_series(1091, 1092) n
union all select n, 209, 509, 1 from generate_series(1095, 1096) n;
insert into public.teams(id, tournament_id, division_id, name, team_no)
select pg_temp.id(n), pg_temp.id(case when division = 208 then 102 when division = 209 then 103 else 101 end),
  pg_temp.id(division), 'T' || n, row_number() over (partition by division order by n)
from g2_teams;
insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select pg_temp.id(case when division = 208 then 102 when division = 209 then 103 else 101 end), pg_temp.id(division),
  pg_temp.id(stage), pg_temp.id(n), group_no, row_number() over (partition by stage order by n)
from g2_teams;
update public.tournaments set published_at = now(), is_public = true where id in (pg_temp.id(101), pg_temp.id(102));
set local session_replication_role = origin;
select pg_temp.request();

-- == Owner-only access ===========================================================
create temporary table g2_snap as select pg_temp.state() as state;
select is(pg_temp.confirm(501, 0, pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]), p_user => 2)->>'status',
 'not_found', 'stranger cannot confirm (single failure code)');
select is(pg_temp.confirm(501, 0, pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]), p_user => 0)->>'status',
 'not_found', 'no auth.uid() cannot confirm');
select is(pg_temp.confirm(501, 0, pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]), p_tournament => 999)->>'status',
 'not_found', 'unknown tournament: not_found');
select is(pg_temp.confirm(508, 0, pg_temp.rk(array[1091,1092], array[1,2]))->>'status',
 'not_found', 'foreign stage (another tournament''s stage under this tournament id): not_found');
select is(pg_temp.confirm(999, 0, pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]))->>'status',
 'not_found', 'unknown stage: not_found');
select is(pg_temp.confirm(501, 0, pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]), pg_temp.rev() - 1)->>'status',
 'stale_revision', 'stale revision rejected');
select is(pg_temp.confirm(501, 0, pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]), pg_temp.rev() + 1)->>'status',
 'stale_revision', 'future revision rejected');
select is(pg_temp.confirm(501, 0, pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]), -1)->>'status',
 'stale_revision', 'negative revision rejected');
select is((select public.confirm_stage_group_v1(pg_temp.id(101), null, pg_temp.id(501), 0,
   pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]))),
 '{"status":"stale_revision"}'::jsonb, 'null revision rejected ({status} only)');
select pg_temp.request();
select is(pg_temp.confirm(501, 0, pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]), p_marker => pg_temp.id(101)::text)->>'status',
 'invalid_transaction_state', 'a transaction that already bumped this tournament is refused');
select is(pg_temp.confirm(509, 0, pg_temp.rk(array[1095,1096], array[1,2]), p_tournament => 103)->>'status',
 'not_published', 'draft tournament: not_published');
select is(pg_temp.unconfirm(509, 0, p_tournament => 103)->>'status', 'not_published', 'draft tournament unconfirm: not_published');
select is(pg_temp.unconfirm(501, 0, p_user => 2)->>'status', 'not_found', 'stranger cannot unconfirm');
select is(pg_temp.unconfirm(501, 0, pg_temp.rev() - 1)->>'status', 'stale_revision', 'unconfirm with stale revision rejected');
select is(pg_temp.state(), (select state from g2_snap), 'no rejected call wrote a row or bumped a revision');

-- == Format coverage (group_no table) and canonical storage ======================
-- Single round robin: group 0 only.
select is(pg_temp.confirm(501, 1, pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]))->>'status',
 'invalid_group', 'single round robin: group 1 is not a group (one table is 0)');
create temporary table g2_rev as select pg_temp.rev() as rev;
select is(
 pg_temp.confirm(501, 0, jsonb_build_array(
   jsonb_build_object('rank', 3, 'teamId', upper(pg_temp.id(1003)::text)),
   jsonb_build_object('teamId', pg_temp.id(1001)::text, 'rank', 1),
   jsonb_build_object('teamId', pg_temp.id(1004)::text, 'rank', 4),
   jsonb_build_object('teamId', pg_temp.id(1002)::text, 'rank', 2.0))),
 jsonb_build_object('status', 'ok', 'revision', (select rev + 1 from g2_rev)),
 'single round robin group 0: ok with revision + 1 ({status, revision} only)');
select is(pg_temp.rev(), (select rev + 1 from g2_rev), 'confirm bumps the revision by exactly one');
select is((pg_temp.row_of(501, 0)).ranking,
 pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]),
 'stored ranking is the canonical rebuild (sorted, lowercase ids, integer ranks)');
select ok((select not legacy and confirmed_by = pg_temp.id(1) and confirmed_at is not null and tournament_id = pg_temp.id(101)
  from pg_temp.row_of(501, 0)), 'confirmed_by = auth.uid(), server time, legacy false');
-- Swiss: group 0 only; ties allowed.
select is(pg_temp.confirm(502, 1, pg_temp.rk(array[1011,1012,1013,1014], array[1,1,3,4]))->>'status',
 'invalid_group', 'Swiss: group 1 rejected');
select is(pg_temp.confirm(502, 0, pg_temp.rk(array[1011,1012,1013,1014], array[1,1,3,4]))->>'status',
 'ok', 'Swiss group 0 with a tie: ok');
-- Grouped round robin (groupCount 3, group 3 has no team).
select is(pg_temp.confirm(503, 0, pg_temp.rk(array[1021,1022,1023], array[1,2,3]))->>'status',
 'invalid_group', 'grouped round robin: group 0 rejected');
select is(pg_temp.confirm(503, 3, pg_temp.rk(array[1021,1022,1023], array[1,2,3]))->>'status',
 'invalid_group', 'grouped round robin: a group without teams is rejected');
select is(pg_temp.confirm(503, 4, pg_temp.rk(array[1021,1022,1023], array[1,2,3]))->>'status',
 'invalid_group', 'grouped round robin: group above groupCount rejected');
select is(pg_temp.confirm(503, -1, pg_temp.rk(array[1021,1022,1023], array[1,2,3]))->>'status',
 'invalid_group', 'negative group_no rejected');
select is(pg_temp.confirm(503, null, pg_temp.rk(array[1021,1022,1023], array[1,2,3]))->>'status',
 'invalid_group', 'null group_no rejected');
select is(pg_temp.confirm(503, 2, pg_temp.rk(array[1021,1022,1023], array[1,2,3]))->>'status',
 'invalid_ranking', 'grouped round robin: group 2 with group 1''s teams rejected');
select is(pg_temp.confirm(503, 1, pg_temp.rk(array[1021,1022,1023], array[1,2,3]))->>'status', 'ok', 'grouped round robin group 1: ok');
select is(pg_temp.confirm(503, 2, pg_temp.rk(array[1024,1025,1026], array[2,1,3]))->>'status', 'ok', 'grouped round robin group 2: ok');
-- Group double elimination, groupCount 1 (still grouped: group 1), 4 teams, placementScope 2.
select is(pg_temp.confirm(504, 0, pg_temp.rk(array[1031,1032], array[1,2]))->>'status',
 'invalid_group', 'group DE, one group: group 0 rejected (always grouped)');
select is(pg_temp.confirm(504, 2, pg_temp.rk(array[1031,1032], array[1,2]))->>'status',
 'invalid_group', 'group DE, one group: group 2 rejected');
select is(pg_temp.confirm(504, 1, pg_temp.rk(array[1031,1001], array[1,2]))->>'status',
 'invalid_ranking', 'group DE: a team outside the group rejected');
select is(pg_temp.confirm(504, 1, pg_temp.rk(array[1031,1031], array[1,2]))->>'status',
 'invalid_ranking', 'group DE: a repeated team rejected');
select is(pg_temp.confirm(504, 1, pg_temp.rk(array[1031,1032,1033,1034,1031], array[1,2,3,4,4]))->>'status',
 'invalid_ranking', 'group DE: more rows than the group has teams rejected');
select is(pg_temp.confirm(504, 1, pg_temp.rk(array[1032,1031], array[2,1]))->>'status',
 'ok', 'group DE, 4 teams, placementScope 2: the two placed teams confirm');
select is((pg_temp.row_of(504, 1)).ranking, pg_temp.rk(array[1031,1032], array[1,2]), 'group DE subset stored canonically');
-- groupCount 2, 6 teams, placementScope 5, band 5-6: playoff mode resolves 5 and 6.
select is(pg_temp.confirm(505, 1, pg_temp.rk(array[1041,1042,1043,1044,1045,1046], array[1,2,3,4,5,6]))->>'status',
 'ok', 'group DE 6 teams, scope 5, playoff: ranks 1..6 (band 5-6 crosses placementScope) ok');
select is(pg_temp.confirm(505, 2, pg_temp.rk(array[1047,1048,1049,1050,1051,1052], array[1,2,3,4,5,7]))->>'status',
 'invalid_ranking', 'group DE: rank above the group size rejected');
-- tie mode: two teams tied 5th (6 rows).
select is(pg_temp.confirm(506, 2, pg_temp.rk(array[1067,1068,1069,1070,1071,1072], array[1,2,3,4,5,5]))->>'status',
 'ok', 'group DE 6 teams, scope 5, tie mode: 1,2,3,4,5,5 ok');
select is(pg_temp.confirm(506, 3, pg_temp.rk(array[1067,1068], array[1,2]))->>'status', 'invalid_group', 'group DE: group above groupCount rejected');
-- M46 (G5): a single elimination stage that is its division's last stage is
-- confirmable as one table (group 0, subset); confirm then unconfirm leaves
-- the row count of the later sections unchanged. Not-last-stage elimination
-- (invalid_format) is covered by supabase/tests/final_confirmation_test.sql.
select is(pg_temp.confirm(507, 0, pg_temp.rk(array[1081,1082], array[1,2]))->>'status', 'ok', 'single elimination last stage: ok (M46)');
select is(pg_temp.confirm(511, 0, '[]'::jsonb)->>'status', 'invalid_group', 'single elimination later (last) stage without teams: invalid_group (M46)');
select is(pg_temp.unconfirm(507, 0)->>'status', 'ok', 'single elimination last stage unconfirm: ok (M46)');

-- == Malformed rankings: each rejected, nothing written ==========================
truncate g2_snap;
insert into g2_snap select pg_temp.state();
create temporary table g2_bad(label text, ranking jsonb);
insert into g2_bad values
 ('null', null),
 ('object', '{"teamId":"x","rank":1}'),
 ('string', '"ranking"'),
 ('empty array', '[]'),
 ('numbers', '[1,2,3,4]'),
 ('nested arrays', jsonb_build_array(pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]))),
 ('extra key', (select jsonb_agg(e || '{"note":"x"}') from jsonb_array_elements(pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4])) e)),
 ('missing rank', (select jsonb_agg(e - 'rank') from jsonb_array_elements(pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4])) e)),
 ('missing teamId', (select jsonb_agg(e - 'teamId') from jsonb_array_elements(pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4])) e)),
 ('teamId number', '[{"teamId":1,"rank":1},{"teamId":2,"rank":2},{"teamId":3,"rank":3},{"teamId":4,"rank":4}]'),
 ('teamId not a uuid', (select jsonb_agg(case when e->>'rank' = '1' then jsonb_set(e, '{teamId}', '"not-a-uuid"') else e end)
    from jsonb_array_elements(pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4])) e)),
 ('teamId with padding', (select jsonb_agg(case when e->>'rank' = '1' then jsonb_set(e, '{teamId}', to_jsonb(' ' || (e->>'teamId'))) else e end)
    from jsonb_array_elements(pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4])) e)),
 ('rank 0', pg_temp.rk(array[1001,1002,1003,1004], array[0,2,3,4])),
 ('rank above N', pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,5])),
 ('negative rank', pg_temp.rk(array[1001,1002,1003,1004], array[-1,2,3,4])),
 ('fractional rank', (select jsonb_agg(case when e->>'rank' = '1' then jsonb_set(e, '{rank}', '1.5') else e end)
    from jsonb_array_elements(pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4])) e)),
 ('string rank', (select jsonb_agg(case when e->>'rank' = '1' then jsonb_set(e, '{rank}', '"1"') else e end)
    from jsonb_array_elements(pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4])) e)),
 ('null rank', (select jsonb_agg(case when e->>'rank' = '1' then jsonb_set(e, '{rank}', 'null') else e end)
    from jsonb_array_elements(pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4])) e)),
 ('huge rank', (select jsonb_agg(case when e->>'rank' = '1' then jsonb_set(e, '{rank}', '1e400') else e end)
    from jsonb_array_elements(pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4])) e)),
 ('repeated team', pg_temp.rk(array[1001,1001,1003,1004], array[1,2,3,4])),
 ('round robin subset', pg_temp.rk(array[1001,1002,1003], array[1,2,3])),
 ('extra foreign team', pg_temp.rk(array[1001,1002,1003,1004,1091], array[1,2,3,4,5])),
 ('other tournament team', pg_temp.rk(array[1001,1002,1003,1091], array[1,2,3,4])),
 ('other division team', pg_temp.rk(array[1001,1002,1003,1011], array[1,2,3,4])),
 ('oversized', (select jsonb_agg(jsonb_build_object('teamId', pg_temp.id(1001)::text, 'rank', 1)) from generate_series(1, 2000))),
 ('oversized single object', jsonb_build_array(jsonb_build_object('teamId', pg_temp.id(1001)::text, 'rank', repeat('9', 70000))));
select is(pg_temp.confirm(501, 0, ranking)->>'status', 'invalid_ranking', 'malformed ranking rejected: ' || label)
from g2_bad order by label;
select ok(octet_length((select ranking from g2_bad where label = 'oversized')::text) > 65536, 'fixture: the oversized ranking is over 64 KiB');
select is(pg_temp.state(), (select state from g2_snap), 'no malformed ranking wrote a row or bumped a revision');
-- The same shapes against a group DE stage (subset rules) are rejected too.
select is(pg_temp.confirm(504, 1, ranking)->>'status', 'invalid_ranking', 'group DE malformed ranking rejected: ' || label)
from g2_bad where label not in ('round robin subset', 'extra foreign team') order by label;
select is(pg_temp.state(), (select state from g2_snap), 'no malformed group DE ranking wrote a row or bumped a revision');

-- == Direct table access =========================================================
select pg_temp.request();
set local role authenticated;
select is((select count(*)::integer from public.stage_group_confirmations where tournament_id = pg_temp.id(101)), 7,
 'owner reads own rows through RLS');
select throws_ok($$insert into public.stage_group_confirmations(tournament_id, stage_id, group_no, ranking, legacy, confirmed_by, confirmed_at)
 values (pg_temp.id(101), pg_temp.id(505), 2, '[{"rank":1,"teamId":"f4400000-0000-4000-8000-000000001047"}]', false, pg_temp.id(1), now())$$,
 '42501', null, 'owner direct insert denied');
select throws_ok($$update public.stage_group_confirmations set legacy = legacy$$, '42501', null, 'owner direct update denied');
select throws_ok($$delete from public.stage_group_confirmations$$, '42501', null, 'owner direct delete denied');
reset role;
select pg_temp.request(2);
set local role authenticated;
select is((select count(*)::integer from public.stage_group_confirmations), 0, 'stranger reads no row');
reset role;
set local role anon;
select throws_ok($$select * from public.stage_group_confirmations$$, '42501', null, 'anon select denied');
select throws_ok($$select public.confirm_stage_group_v1(pg_temp.id(101), 0, pg_temp.id(501), 0, '[]'::jsonb)$$,
 '42501', null, 'anon cannot execute confirm');
select throws_ok($$select public.unconfirm_stage_group_v1(pg_temp.id(101), 0, pg_temp.id(501), 0)$$,
 '42501', null, 'anon cannot execute unconfirm');
reset role;
set local role service_role;
select throws_ok($$select * from public.stage_group_confirmations$$, '42501', null, 'service_role select denied');
reset role;

-- == Check constraints (even postgres cannot store an inconsistent row) =========
select throws_ok($$insert into public.stage_group_confirmations values
 (pg_temp.id(101), pg_temp.id(505), 2, '[{"rank":1,"teamId":"x"}]', true, null, now())$$, '23514', null, 'legacy row with a ranking rejected');
select throws_ok($$insert into public.stage_group_confirmations values
 (pg_temp.id(101), pg_temp.id(505), 2, null, false, pg_temp.id(1), now())$$, '23514', null, 'ordinary row without a ranking rejected');
select throws_ok($$insert into public.stage_group_confirmations values
 (pg_temp.id(101), pg_temp.id(505), 2, '[{"rank":1}]', false, null, now())$$, '23514', null, 'ordinary row without an author rejected');
select throws_ok($$insert into public.stage_group_confirmations values
 (pg_temp.id(101), pg_temp.id(505), 33, null, true, null, now())$$, '23514', null, 'group_no above 32 rejected');
select throws_ok($$insert into public.stage_group_confirmations values
 (pg_temp.id(101), pg_temp.id(505), 2, '{}', false, pg_temp.id(1), now())$$, '23514', null, 'non-array ranking rejected');
select throws_ok($$insert into public.stage_group_confirmations values
 (pg_temp.id(102), pg_temp.id(505), 2, null, true, null, now())$$, '23503', null, 'stage of another tournament rejected by the composite FK');

-- == Overwrite, including a legacy marker =======================================
insert into public.stage_group_confirmations(tournament_id, stage_id, group_no, ranking, legacy, confirmed_by, confirmed_at)
values (pg_temp.id(101), pg_temp.id(505), 2, null, true, null, now() - interval '1 day'),
       (pg_temp.id(101), pg_temp.id(506), 1, null, true, null, now() - interval '1 day');
select is(pg_temp.confirm(501, 0, pg_temp.rk(array[1001,1002,1003,1004], array[2,1,3,3]))->>'status', 'ok', 'confirming again overwrites');
select is((select count(*)::integer from public.stage_group_confirmations where stage_id = pg_temp.id(501)), 1, 'still one row for the group');
select is((pg_temp.row_of(501, 0)).ranking, pg_temp.rk(array[1002,1001,1003,1004], array[1,2,3,3]), 'the new ranking replaced the old one');
select is(pg_temp.confirm(505, 2, pg_temp.rk(array[1047,1048,1049,1050,1051,1052], array[1,2,3,4,5,5]))->>'status',
 'ok', 'confirming a group with a legacy marker: ok');
select ok((select not legacy and ranking is not null and confirmed_by = pg_temp.id(1) and confirmed_at > now() - interval '1 hour'
  from pg_temp.row_of(505, 2)), 'the legacy marker became an ordinary confirmation');

-- == Public board ==============================================================
select is(pg_temp.element_shapes(pg_temp.board() -> 'group_confirmations'),
 array['confirmed_at,group_no,legacy,ranking,stage_id'],
 'group_confirmations[*] keys are exactly confirmed_at, group_no, legacy, ranking, stage_id');
select is(
 (select e from jsonb_array_elements(pg_temp.board() -> 'group_confirmations') e
  where e->>'stage_id' = pg_temp.id(506)::text and (e->>'group_no')::integer = 1),
 jsonb_build_object('stage_id', pg_temp.id(506), 'group_no', 1, 'legacy', true, 'ranking', null,
   'confirmed_at', (pg_temp.row_of(506, 1)).confirmed_at),
 'a legacy marker is public with legacy true and ranking null');
select is(
 (select array_agg(distinct shape order by shape) from (
   select (select string_agg(k, ',' order by k) from jsonb_object_keys(r) k) shape
   from jsonb_array_elements(pg_temp.board() -> 'group_confirmations') e
   cross join lateral jsonb_array_elements(e -> 'ranking') r
   where jsonb_typeof(e -> 'ranking') = 'array') s),
 array['rank,teamId'], 'every non-null ranking element has exactly rank, teamId');
select is(jsonb_array_length(pg_temp.board() -> 'group_confirmations'),
 (select count(*)::integer from public.stage_group_confirmations where tournament_id = pg_temp.id(101)),
 'every row of this tournament is on its board');
select is(
 (select jsonb_agg(e -> 'stage_id' order by e->>'stage_id', (e->>'group_no')::integer) from jsonb_array_elements(pg_temp.board() -> 'group_confirmations') e),
 (select jsonb_agg(to_jsonb(stage_id) order by stage_id, group_no) from public.stage_group_confirmations where tournament_id = pg_temp.id(101)),
 'board rows are ordered by stage_id, group_no');
select is(pg_temp.confirm(508, 0, pg_temp.rk(array[1091,1092], array[1,2]), p_tournament => 102)->>'status', 'ok',
 'the other tournament confirms its own stage');
select ok(pg_temp.board()::text !~ pg_temp.id(508)::text, 'another tournament''s rows are not on this board');
select is(jsonb_array_length(pg_temp.board('g2-confirm-other') -> 'group_confirmations'), 1, 'and are on their own board');
select is(
 (select count(*)::integer from jsonb_array_elements(pg_temp.board() -> 'group_confirmations') e
  cross join lateral jsonb_object_keys(e) k where k in ('confirmed_by', 'tournament_id')),
 0, 'no confirmed_by or tournament_id key on the board');
select ok(pg_temp.board()::text !~ pg_temp.id(1)::text, 'the confirming user''s id appears nowhere on the board');
set local role anon;
select is(public.get_public_board_v1('g2-confirm-main') -> 'group_confirmations', (select pg_temp.board() -> 'group_confirmations'),
 'anon reads the same group_confirmations through the board');
reset role;
select is(public.get_public_board_v1('g2-confirm-draft'), null, 'a draft has no board at all');

-- == Frozen while advancement is submitted =======================================
truncate g2_snap;
insert into g2_snap select pg_temp.state();
set local session_replication_role = replica;
insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage) values
 (pg_temp.id(101), pg_temp.id(201), pg_temp.id(511), pg_temp.id(1001), null, 1),
 (pg_temp.id(101), pg_temp.id(205), pg_temp.id(515), pg_temp.id(1041), null, 1);
set local session_replication_role = origin;
-- M48 (U2, plan §5a K1): (501, 0) holds a non-legacy confirmation [2,1,3,3]
-- (written above); a different ranking replaces it after advancement.
select is(pg_temp.confirm(501, 0, pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]))->>'status',
 'ok', 'single table, next stage has entries: a different ranking replaces the confirmation (M48)');
select is((pg_temp.row_of(501, 0)).ranking, pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]),
 'the replacing ranking is stored (M48)');
select is(pg_temp.rev(), (select (state->'revisions'->>0)::bigint + 1 from g2_snap),
 'the replacement bumps the revision by exactly one (M48)');
-- The "nothing written" baseline below is the state after this write (K1).
truncate g2_snap;
insert into g2_snap select pg_temp.state();
select is(pg_temp.unconfirm(501, 0)->>'status', 'advancement_submitted', 'single table, next stage has entries: unconfirm frozen');
select is(pg_temp.confirm(505, 1, pg_temp.rk(array[1041,1042,1043,1044,1045,1046], array[1,2,3,4,5,6]))->>'status',
 'advancement_submitted', 'grouped, next stage has entries: confirm frozen');
select is(pg_temp.unconfirm(505, 2)->>'status', 'advancement_submitted', 'grouped, next stage has entries: unconfirm frozen');
set local session_replication_role = replica;
delete from public.stage_entries where stage_id in (pg_temp.id(511), pg_temp.id(515));
insert into public.matches(id, tournament_id, division_id, stage_id, match_key, round_no, status, actual_started_at)
values (pg_temp.id(601), pg_temp.id(101), pg_temp.id(201), pg_temp.id(511), 'se:r1:m1', 1, 'playing', now());
set local session_replication_role = origin;
select is(pg_temp.confirm(501, 0, pg_temp.rk(array[1001,1002,1003,1004], array[1,2,3,4]))->>'status',
 'advancement_submitted', 'a later stage match has started: confirm frozen');
select is(pg_temp.unconfirm(501, 0)->>'status', 'advancement_submitted', 'a later stage match has started: unconfirm frozen');
select is(pg_temp.state(), (select state from g2_snap), 'nothing written while frozen');
set local session_replication_role = replica;
update public.matches set status = 'pending', actual_started_at = null where id = pg_temp.id(601);
set local session_replication_role = origin;

-- == Unconfirm ===================================================================
truncate g2_rev;
insert into g2_rev select pg_temp.rev();
select is(pg_temp.unconfirm(501, 1)->>'status', 'invalid_group', 'unconfirm: group 1 of a single table rejected');
select is(pg_temp.unconfirm(503, 4)->>'status', 'invalid_group', 'unconfirm: group above groupCount rejected');
select is(pg_temp.unconfirm(501, 0), jsonb_build_object('status', 'ok', 'revision', (select rev + 1 from g2_rev)),
 'withdrawn (pending, unstarted later match): unconfirm ok with revision + 1');
select ok(pg_temp.row_of(501, 0) is null, 'the row is gone');
select is(pg_temp.unconfirm(501, 0)->>'status', 'not_found', 'unconfirm without a row: not_found');
select is(pg_temp.rev(), (select rev + 1 from g2_rev), 'a missing row does not bump the revision');
select is(pg_temp.unconfirm(506, 1)->>'status', 'ok', 'a legacy marker can be removed once not submitted');

-- == cancel_tournament removes the tournament's rows only =======================
select ok((select count(*) from public.stage_group_confirmations where tournament_id = pg_temp.id(101)) > 0, 'fixture: rows before cancel');
select pg_temp.request();
set local role authenticated;
select is(public.cancel_tournament(pg_temp.id(101), (select schedule_revision from public.tournaments where id = pg_temp.id(101)), 'G2 main')->>'ok',
 'true', 'owner cancels the tournament');
reset role;
select is((select count(*)::integer from public.stage_group_confirmations where tournament_id = pg_temp.id(101)), 0,
 'cancel_tournament deleted every group confirmation of the tournament');
select is((select count(*)::integer from public.stage_group_confirmations where tournament_id = pg_temp.id(102)), 1,
 'another tournament''s confirmations are kept');

-- == Cascade =====================================================================
insert into public.stage_group_confirmations(tournament_id, stage_id, group_no, ranking, legacy, confirmed_by, confirmed_at)
values (pg_temp.id(103), pg_temp.id(509), 0, null, true, null, now());
delete from public.tournaments where id = pg_temp.id(103);
select is((select count(*)::integer from public.stage_group_confirmations where tournament_id = pg_temp.id(103)), 0,
 'deleting the tournament (stages) cascades to its confirmations');

select * from finish();
rollback;
