begin;
select no_plan();
-- Organizer v2 S09 A: public.clear_and_replace_division_stage_plan_v1
-- (20261129090000_stage_plan_clear_replace.sql). Contract:
-- docs/organizer-setup-impl-plan.md §5h「A. 資料庫與儲存」steps 1-11, pgTAP list,
-- and SR1-SR3, SR10-SR13. The down/up script and the "existing functions are
-- unchanged" check are in stage_plan_clear_replace_rollback_test.sql.
--
-- Run ONLY through the rollback runner against a throwaway database
-- (plan §2 migration rule 0/4), never the shared local stack:
--   printf 'create extension if not exists pgtap with schema extensions;\n' > "$TMPDIR/pgtap-prelude.sql"
--   <runner> "$TMPDIR/pgtap-prelude.sql" supabase/tests/stage_plan_clear_replace_test.sql
--
-- Section 9 replaces public.replace_division_stage_plan_v1 with a stub INSIDE a
-- savepoint to produce the inner failures that cannot happen for real
-- (not_owner, stale_revision, existing_matches, other SQLSTATEs), then rolls
-- back to the savepoint and checks that the real definition is back. Nothing
-- outside this rolled-back transaction ever sees the stub.
--
-- Fixture (as postgres): owner O (user 1), other user X (user 2).
--   TA (O, draft)  A1 teams 1-4: stage 1 round robin + stage 2 single elim,
--                     entries, 2 matches, a current draw on each stage
--                  A2 teams 5-8: one stage, entries, 2 matches, a draw (bystander)
--                  A3 teams 9-12: one stage, a current draw, no match
--                  A4 teams 13-16: nothing yet
--                  A5 teams 17-20: like A2, used by the failure cases
--   TB (O, draft)  B1 like A2 (O's other tournament, bystander)
--   TX (X, draft)  X1 teams 25-26
--   TP (O, published + is_public)          P1
--   TI (O, is_public only, published_at null) I1
--   TS (O, draft)  S1 (to edit), S2 with a playing match
--   TT (O, draft)  T1 (to edit), T2 with a pending match that has score_a
--   TQ (O, draft)  Q1..Q4, each stage has one row in one of the four tables
--   TV (O, draft)  V1, schedule_revision pushed to 9007199254740991

-- == Helpers ======================================================================
create function pg_temp.id(p_kind text, n integer)
returns uuid language sql immutable set search_path = '' as $$
  select (case p_kind
    when 'user' then 'c0d79000'
    when 'tournament' then 'c0d79100'
    when 'division' then 'c0d79200'
    when 'team' then 'c0d79300'
    when 'stage' then 'c0d79400'
  end || '-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.t(n integer) returns uuid language sql immutable as $$ select pg_temp.id('tournament', n) $$;
create function pg_temp.d(n integer) returns uuid language sql immutable as $$ select pg_temp.id('division', n) $$;
create function pg_temp.s(n integer) returns uuid language sql immutable as $$ select pg_temp.id('stage', n) $$;
create function pg_temp.tm(n integer) returns uuid language sql immutable as $$ select pg_temp.id('team', n) $$;

-- p_user 0 = signed out (no auth.uid()).
create function pg_temp.request(p_user integer)
returns void language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  perform pg_catalog.set_config('request.jwt.claim.sub',
    case when p_user = 0 then '' else pg_temp.id('user', p_user)::text end, true);
  perform pg_catalog.set_config('request.jwt.claims',
    case when p_user = 0 then '{"role":"authenticated"}'
    else pg_catalog.jsonb_build_object('sub', pg_temp.id('user', p_user)::text, 'role', 'authenticated')::text end,
    true);
end;
$$;

-- One RPC call as `authenticated` for user p_user (a PostgREST request).
create function pg_temp.call(p_user integer, p_tournament uuid, p_division uuid, p_revision bigint, p_payload jsonb)
returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform pg_temp.request(p_user);
  set local role authenticated;
  select public.clear_and_replace_division_stage_plan_v1(p_tournament, p_division, p_revision, p_payload) into r;
  reset role;
  return r;
end;
$$;

-- The same, but the transaction already carries a revision marker.
create function pg_temp.call_marked(p_user integer, p_tournament uuid, p_division uuid, p_revision bigint,
  p_payload jsonb, p_marker text)
returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform pg_temp.request(p_user);
  perform pg_catalog.set_config('private.schedule_revision_markers', p_marker, true);
  set local role authenticated;
  select public.clear_and_replace_division_stage_plan_v1(p_tournament, p_division, p_revision, p_payload) into r;
  reset role;
  return r;
end;
$$;

create function pg_temp.rev(p_tournament uuid)
returns bigint language sql stable set search_path = '' as $$
  select tournament.schedule_revision from public.tournaments as tournament where tournament.id = p_tournament
$$;

create function pg_temp.time_config()
returns jsonb language sql immutable as $$ select '{"mode":"timed","minutes":45,"bufferMinutes":5}'::jsonb $$;

create function pg_temp.rr_config(p_advance integer)
returns jsonb language sql immutable as $$
  select pg_catalog.jsonb_build_object('format', 'round_robin', 'groupCount', 1, 'pointsToWin', 13,
    'advanceCount', case when p_advance is null then 'null'::jsonb else pg_catalog.to_jsonb(p_advance) end,
    'time', pg_temp.time_config())
$$;

create function pg_temp.se_config()
returns jsonb language sql immutable as $$
  select pg_catalog.jsonb_build_object('format', 'single_elim', 'placementScope', 2, 'pointsToWin', 13,
    'advanceCount', null, 'time', pg_temp.time_config())
$$;

-- A valid one-stage plan: a single elimination final (4 teams, places 1-2).
create function pg_temp.se_payload(p_existing uuid, p_name text default '決賽')
returns jsonb language sql immutable as $$
  select pg_catalog.jsonb_build_object('version', 1, 'stages', pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'existing_stage_id', case when p_existing is null then 'null'::jsonb else pg_catalog.to_jsonb(p_existing::text) end,
      'name', p_name, 'format', 'single_elim', 'config', pg_temp.se_config())))
$$;

-- A groups snapshot over the given teams, one group.
create function pg_temp.gsnap(p_teams uuid[])
returns jsonb language sql immutable as $$
  select pg_catalog.jsonb_build_object('version', 1, 'kind', 'groups', 'method', 'random', 'sameUnit', 'separate',
    'groupCount', 1,
    'inputTeamIds', (select pg_catalog.jsonb_agg(x::text order by x::text) from pg_catalog.unnest(p_teams) as x),
    'groups', pg_catalog.jsonb_build_array(
      (select pg_catalog.jsonb_agg(x::text order by x::text) from pg_catalog.unnest(p_teams) as x)))
$$;

-- Everything one division owns, as comparable JSON.
create function pg_temp.division_state(p_division uuid)
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'stages', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(s.id, s.stage_order, s.name, s.format, s.config)
                 order by s.stage_order), '[]') from public.stages as s where s.division_id = p_division),
    'matches', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(m) order by m.id), '[]')
                from public.matches as m where m.division_id = p_division),
    'entries', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(e) order by e.id), '[]')
                from public.stage_entries as e where e.division_id = p_division),
    'draws', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(d.stage_id, d.version, d.is_current)
                order by d.stage_id, d.version), '[]') from public.stage_draws as d where d.division_id = p_division)
  )
$$;

-- Everything in the fixture tournaments, as comparable JSON.
create function pg_temp.world()
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'tournaments', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(x.id, x.schedule_revision,
                      x.is_public, x.published_at) order by x.id), '[]')
                    from public.tournaments as x where x.id::text like 'c0d79100-%'),
    'divisions', (select coalesce(pg_catalog.jsonb_agg(pg_temp.division_state(x.id) order by x.id), '[]')
                  from public.divisions as x where x.tournament_id::text like 'c0d79100-%'),
    'audits', (select pg_catalog.count(*) from public.stage_draw_audits as a where a.tournament_id::text like 'c0d79100-%'),
    'teams', (select pg_catalog.count(*) from public.teams as x where x.tournament_id::text like 'c0d79100-%')
  )
$$;

create function pg_temp.acl_of_proc(p_proc regprocedure)
returns text language sql stable as $$
  select pg_catalog.string_agg(
    case when a.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(a.grantee)::text end || ':' || a.privilege_type,
    ',' order by 1)
  from pg_catalog.pg_proc as p cross join lateral pg_catalog.aclexplode(p.proacl) as a
  where p.oid = p_proc and a.grantee <> p.proowner
$$;

create temporary table results (name text primary key, value jsonb);
create temporary table saved (name text primary key, value jsonb);

-- == 0. Fixture ===================================================================
insert into auth.users (id, email) values
  (pg_temp.id('user', 1), 's09-plan-owner@example.test'),
  (pg_temp.id('user', 2), 's09-plan-other@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  (pg_temp.t(1), pg_temp.id('user', 1), 'S09 TA', 's09-plan-ta'),
  (pg_temp.t(2), pg_temp.id('user', 1), 'S09 TB', 's09-plan-tb'),
  (pg_temp.t(3), pg_temp.id('user', 2), 'S09 TX', 's09-plan-tx'),
  (pg_temp.t(4), pg_temp.id('user', 1), 'S09 TP', 's09-plan-tp'),
  (pg_temp.t(5), pg_temp.id('user', 1), 'S09 TI', 's09-plan-ti'),
  (pg_temp.t(6), pg_temp.id('user', 1), 'S09 TS', 's09-plan-ts'),
  (pg_temp.t(7), pg_temp.id('user', 1), 'S09 TT', 's09-plan-tt'),
  (pg_temp.t(8), pg_temp.id('user', 1), 'S09 TQ', 's09-plan-tq'),
  (pg_temp.t(9), pg_temp.id('user', 1), 'S09 TV', 's09-plan-tv');
insert into public.divisions (id, tournament_id, name, division_order) values
  (pg_temp.d(1), pg_temp.t(1), 'A1', 1), (pg_temp.d(2), pg_temp.t(1), 'A2', 2),
  (pg_temp.d(3), pg_temp.t(1), 'A3', 3), (pg_temp.d(4), pg_temp.t(1), 'A4', 4),
  (pg_temp.d(5), pg_temp.t(1), 'A5', 5),
  (pg_temp.d(11), pg_temp.t(2), 'B1', 1),
  (pg_temp.d(21), pg_temp.t(3), 'X1', 1),
  (pg_temp.d(31), pg_temp.t(4), 'P1', 1),
  (pg_temp.d(41), pg_temp.t(5), 'I1', 1),
  (pg_temp.d(51), pg_temp.t(6), 'S1', 1), (pg_temp.d(52), pg_temp.t(6), 'S2', 2),
  (pg_temp.d(61), pg_temp.t(7), 'T1', 1), (pg_temp.d(62), pg_temp.t(7), 'T2', 2),
  (pg_temp.d(71), pg_temp.t(8), 'Q1', 1), (pg_temp.d(72), pg_temp.t(8), 'Q2', 2),
  (pg_temp.d(73), pg_temp.t(8), 'Q3', 3), (pg_temp.d(74), pg_temp.t(8), 'Q4', 4),
  (pg_temp.d(81), pg_temp.t(9), 'V1', 1);

-- Four teams per division: division n gets teams 4n-3 .. 4n (by fixture index).
create temporary table fixture_division (idx integer primary key, division_id uuid, tournament_id uuid);
insert into fixture_division values
  (1, pg_temp.d(1), pg_temp.t(1)), (2, pg_temp.d(2), pg_temp.t(1)), (3, pg_temp.d(3), pg_temp.t(1)),
  (4, pg_temp.d(4), pg_temp.t(1)), (5, pg_temp.d(5), pg_temp.t(1)), (6, pg_temp.d(11), pg_temp.t(2)),
  (7, pg_temp.d(21), pg_temp.t(3)), (8, pg_temp.d(31), pg_temp.t(4)), (9, pg_temp.d(41), pg_temp.t(5)),
  (10, pg_temp.d(51), pg_temp.t(6)), (11, pg_temp.d(52), pg_temp.t(6)), (12, pg_temp.d(61), pg_temp.t(7)),
  (13, pg_temp.d(62), pg_temp.t(7)), (14, pg_temp.d(71), pg_temp.t(8)), (15, pg_temp.d(72), pg_temp.t(8)),
  (16, pg_temp.d(73), pg_temp.t(8)), (17, pg_temp.d(74), pg_temp.t(8)), (18, pg_temp.d(81), pg_temp.t(9));
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.tm((f.idx - 1) * 4 + k), f.tournament_id, f.division_id, 'S09 隊 ' || ((f.idx - 1) * 4 + k), k
from fixture_division as f cross join pg_catalog.generate_series(1, 4) as k;
create function pg_temp.teams_of(p_idx integer)
returns uuid[] language sql immutable as $$
  select array[pg_temp.tm((p_idx - 1) * 4 + 1), pg_temp.tm((p_idx - 1) * 4 + 2),
               pg_temp.tm((p_idx - 1) * 4 + 3), pg_temp.tm((p_idx - 1) * 4 + 4)]
$$;

-- Stages. A1 has two stages; every other division with a stage has one.
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  (pg_temp.s(1), pg_temp.t(1), pg_temp.d(1), 1, '預賽', 'round_robin', pg_temp.rr_config(2)),
  (pg_temp.s(101), pg_temp.t(1), pg_temp.d(1), 2, '決賽', 'single_elim', pg_temp.se_config()),
  (pg_temp.s(2), pg_temp.t(1), pg_temp.d(2), 1, '循環', 'round_robin', pg_temp.rr_config(null)),
  (pg_temp.s(3), pg_temp.t(1), pg_temp.d(3), 1, '循環', 'round_robin', pg_temp.rr_config(null)),
  (pg_temp.s(5), pg_temp.t(1), pg_temp.d(5), 1, '循環', 'round_robin', pg_temp.rr_config(null)),
  (pg_temp.s(11), pg_temp.t(2), pg_temp.d(11), 1, '循環', 'round_robin', pg_temp.rr_config(null)),
  (pg_temp.s(31), pg_temp.t(4), pg_temp.d(31), 1, '循環', 'round_robin', pg_temp.rr_config(null)),
  (pg_temp.s(41), pg_temp.t(5), pg_temp.d(41), 1, '循環', 'round_robin', pg_temp.rr_config(null)),
  (pg_temp.s(51), pg_temp.t(6), pg_temp.d(51), 1, '循環', 'round_robin', pg_temp.rr_config(null)),
  (pg_temp.s(52), pg_temp.t(6), pg_temp.d(52), 1, '循環', 'round_robin', pg_temp.rr_config(null)),
  (pg_temp.s(61), pg_temp.t(7), pg_temp.d(61), 1, '循環', 'round_robin', pg_temp.rr_config(null)),
  (pg_temp.s(62), pg_temp.t(7), pg_temp.d(62), 1, '循環', 'round_robin', pg_temp.rr_config(null)),
  (pg_temp.s(71), pg_temp.t(8), pg_temp.d(71), 1, '循環', 'round_robin', pg_temp.rr_config(null)),
  (pg_temp.s(72), pg_temp.t(8), pg_temp.d(72), 1, '循環', 'round_robin', pg_temp.rr_config(null)),
  (pg_temp.s(73), pg_temp.t(8), pg_temp.d(73), 1, '循環', 'round_robin', pg_temp.rr_config(null)),
  (pg_temp.s(74), pg_temp.t(8), pg_temp.d(74), 1, '循環', 'round_robin', pg_temp.rr_config(null)),
  (pg_temp.s(81), pg_temp.t(9), pg_temp.d(81), 1, '循環', 'round_robin', pg_temp.rr_config(null));

-- Entries and two pending matches for A1 (stage 1), A2, A5, B1; one each in S1, S2, T1, T2.
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no)
select f.tournament_id, f.division_id, st.id, team.id, 1
from (values (1, 1), (2, 2), (5, 5), (6, 11)) as v(idx, stage_no)
join fixture_division as f on f.idx = v.idx
join public.stages as st on st.id = pg_temp.s(v.stage_no)
join public.teams as team on team.division_id = f.division_id;
insert into public.matches (tournament_id, division_id, stage_id, match_key, round_no, group_no,
                            team_a_id, team_b_id, court_no, scheduled_at, match_no, status, score_a)
select f.tournament_id, f.division_id, pg_temp.s(v.stage_no), 'rr:g1:r1:m' || m, 1, 1,
       (pg_temp.teams_of(v.idx))[2 * m - 1], (pg_temp.teams_of(v.idx))[2 * m], null,
       '2026-12-12 09:00+08'::timestamptz + (m || ' hours')::interval, v.match_base + m,
       v.status::public.match_status, v.score_a
from (values (1, 1, 0, 'pending', null::integer), (2, 2, 10, 'pending', null), (5, 5, 20, 'pending', null),
             (6, 11, 0, 'pending', null)) as v(idx, stage_no, match_base, status, score_a)
join fixture_division as f on f.idx = v.idx
cross join pg_catalog.generate_series(1, 2) as m;
insert into public.matches (tournament_id, division_id, stage_id, match_key, round_no, group_no,
                            team_a_id, team_b_id, court_no, scheduled_at, match_no, status, score_a)
values
  (pg_temp.t(6), pg_temp.d(51), pg_temp.s(51), 'rr:g1:r1:m1', 1, 1, pg_temp.tm(37), pg_temp.tm(38), null,
   '2026-12-12 09:00+08', 1, 'pending', null),
  (pg_temp.t(6), pg_temp.d(52), pg_temp.s(52), 'rr:g1:r1:m1', 1, 1, pg_temp.tm(41), pg_temp.tm(42), null,
   '2026-12-12 09:00+08', 2, 'playing', null),
  (pg_temp.t(7), pg_temp.d(61), pg_temp.s(61), 'rr:g1:r1:m1', 1, 1, pg_temp.tm(45), pg_temp.tm(46), null,
   '2026-12-12 09:00+08', 1, 'pending', null),
  (pg_temp.t(7), pg_temp.d(62), pg_temp.s(62), 'rr:g1:r1:m1', 1, 1, pg_temp.tm(49), pg_temp.tm(50), null,
   '2026-12-12 09:00+08', 2, 'pending', 3);

-- Current draws: A1 stage 1 and stage 2 (v2 current, v1 retired on stage 1), A2, A3, A5, B1.
insert into public.stage_draws (tournament_id, division_id, stage_id, version, is_current, snapshot, created_by)
values
  (pg_temp.t(1), pg_temp.d(1), pg_temp.s(1), 1, false, pg_temp.gsnap(pg_temp.teams_of(1)), pg_temp.id('user', 1)),
  (pg_temp.t(1), pg_temp.d(1), pg_temp.s(1), 2, true, pg_temp.gsnap(pg_temp.teams_of(1)), pg_temp.id('user', 1)),
  (pg_temp.t(1), pg_temp.d(1), pg_temp.s(101), 1, true,
   '{"version":1,"kind":"bracket","order":[]}'::jsonb, pg_temp.id('user', 1)),
  (pg_temp.t(1), pg_temp.d(2), pg_temp.s(2), 1, true, pg_temp.gsnap(pg_temp.teams_of(2)), pg_temp.id('user', 1)),
  (pg_temp.t(1), pg_temp.d(3), pg_temp.s(3), 1, true, pg_temp.gsnap(pg_temp.teams_of(3)), pg_temp.id('user', 1)),
  (pg_temp.t(1), pg_temp.d(5), pg_temp.s(5), 1, true, pg_temp.gsnap(pg_temp.teams_of(5)), pg_temp.id('user', 1)),
  (pg_temp.t(2), pg_temp.d(11), pg_temp.s(11), 1, true, pg_temp.gsnap(pg_temp.teams_of(6)), pg_temp.id('user', 1));

-- The four stage-keyed result tables, one row each in Q1..Q4.
insert into public.stage_group_confirmations (tournament_id, stage_id, group_no, ranking, legacy, confirmed_by, confirmed_at)
values (pg_temp.t(8), pg_temp.s(71), 1, null, true, null, pg_catalog.now());
insert into public.stage_group_manual_rankings (tournament_id, stage_id, group_no, team_ids, basis, created_by, created_at)
values (pg_temp.t(8), pg_temp.s(72), 1, pg_temp.teams_of(15),
        pg_catalog.jsonb_build_array(pg_catalog.to_jsonb(pg_temp.teams_of(15)::text[])), pg_temp.id('user', 1), pg_catalog.now());
insert into public.stage_advancement_overrides (tournament_id, stage_id, team_id, kind, replacement_team_id, created_by)
values (pg_temp.t(8), pg_temp.s(73), (pg_temp.teams_of(16))[1], 'withdrawn', (pg_temp.teams_of(16))[2], pg_temp.id('user', 1));
insert into public.stage_tie_resolutions (tournament_id, stage_id, group_no, scope, team_ids, team_set, method, created_by)
values (pg_temp.t(8), pg_temp.s(74), 1, 'group',
        array[(pg_temp.teams_of(17))[2], (pg_temp.teams_of(17))[1]],
        array[(pg_temp.teams_of(17))[1], (pg_temp.teams_of(17))[2]], 'lot', pg_temp.id('user', 1));

-- Publish last (the publish guard refuses fixture writes afterwards).
update public.tournaments set is_public = true, published_at = pg_catalog.now() where id = pg_temp.t(4);
update public.tournaments set is_public = true where id = pg_temp.t(5);
update public.tournaments set schedule_revision = 9007199254740991 where id = pg_temp.t(9);

select is((select pg_catalog.count(*)::integer from public.matches where tournament_id::text like 'c0d79100-%'), 12,
  'FIXTURE: 12 matches');
select is((select pg_catalog.count(*)::integer from public.stage_draws where tournament_id::text like 'c0d79100-%' and is_current), 6,
  'FIXTURE: 6 current draws');

-- == 1. Catalog ===================================================================
select is(
  pg_catalog.pg_get_function_identity_arguments('public.clear_and_replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)'::regprocedure),
  'p_tournament_id uuid, p_division_id uuid, p_expected_revision bigint, p_payload jsonb', 'RPC: argument names and types');
select is((select pg_catalog.count(*)::integer from pg_catalog.pg_proc where proname = 'clear_and_replace_division_stage_plan_v1'),
  1, 'RPC: exactly one overload');
select is(
  (select p.prosecdef::text || '|' || (p.proconfig = array['search_path=""'])::text || '|'
     || pg_catalog.pg_get_userbyid(p.proowner) || '|' || p.provolatile::text || '|'
     || (select l.lanname from pg_catalog.pg_language as l where l.oid = p.prolang) || '|'
     || pg_catalog.pg_get_function_result(p.oid)
   from pg_catalog.pg_proc as p
   where p.oid = 'public.clear_and_replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)'::regprocedure),
  'true|true|postgres|v|plpgsql|jsonb', 'RPC: SECURITY DEFINER, search_path empty, owner postgres, volatile, plpgsql, returns jsonb');
select is(pg_temp.acl_of_proc('public.clear_and_replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)'),
  'authenticated:EXECUTE', 'RPC: ACL is EXECUTE for authenticated only');
select ok(
  has_function_privilege('authenticated', 'public.clear_and_replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.clear_and_replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.clear_and_replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)', 'EXECUTE')
  and not has_function_privilege('public', 'public.clear_and_replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)', 'EXECUTE'),
  'RPC: grants checked one by one (authenticated yes; anon, service_role, PUBLIC no)');
select ok(
  (select pg_catalog.pg_get_functiondef('public.clear_and_replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)'::regprocedure)
     !~* '\mwhen\s+others\M'),
  'RPC: no WHEN OTHERS handler (SR1)');
select is(
  (select pg_catalog.array_agg(m[1] order by m[1])
   from pg_catalog.regexp_matches(
     pg_catalog.pg_get_functiondef('public.clear_and_replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)'::regprocedure),
     'when\s+sqlstate\s+''([0-9A-Z]{5})''', 'gi') as m),
  array['ZS091'], 'RPC: the only exception handler catches SQLSTATE ZS091');
select ok(
  (select pg_catalog.pg_get_functiondef('public.clear_and_replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)'::regprocedure)
     !~* '\mexecute\M'),
  'RPC: no dynamic SQL');
select is(
  (select pg_catalog.array_agg(p.oid::regprocedure::text)
   from pg_catalog.pg_proc as p join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
   where n.nspname in ('public', 'private') and p.prosrc ~ 'clear_and_replace_division_stage_plan_v1'),
  array['clear_and_replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)'],
  'RPC: no other function calls it (no existing function was rewired)');

-- == 2. Null arguments -> invalid_payload =========================================
insert into saved values ('world_0', pg_temp.world());
insert into results values
  ('null_t', pg_temp.call(1, null, pg_temp.d(1), pg_temp.rev(pg_temp.t(1)), pg_temp.se_payload(pg_temp.s(1)))),
  ('null_d', pg_temp.call(1, pg_temp.t(1), null, pg_temp.rev(pg_temp.t(1)), pg_temp.se_payload(pg_temp.s(1)))),
  ('null_r', pg_temp.call(1, pg_temp.t(1), pg_temp.d(1), null, pg_temp.se_payload(pg_temp.s(1)))),
  ('null_p', pg_temp.call(1, pg_temp.t(1), pg_temp.d(1), pg_temp.rev(pg_temp.t(1)), null)),
  ('null_all_signed_out', pg_temp.call(0, null, null, null, null));
select is((select value from results where name = 'null_t'), '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'NULL: p_tournament_id null -> invalid_payload');
select is((select value from results where name = 'null_d'), '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'NULL: p_division_id null -> invalid_payload');
select is((select value from results where name = 'null_r'), '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'NULL: p_expected_revision null -> invalid_payload');
select is((select value from results where name = 'null_p'), '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'NULL: p_payload null -> invalid_payload');
select is((select value from results where name = 'null_all_signed_out'), '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'NULL: the null check comes first, even signed out');
select is(pg_temp.world(), (select value from saved where name = 'world_0'), 'NULL: nothing changed');

-- == 3. Refusals: one not_found, no hint of existence =============================
insert into results values
  ('signed_out', pg_temp.call(0, pg_temp.t(1), pg_temp.d(1), pg_temp.rev(pg_temp.t(1)), pg_temp.se_payload(pg_temp.s(1)))),
  ('other_user', pg_temp.call(2, pg_temp.t(1), pg_temp.d(1), pg_temp.rev(pg_temp.t(1)), pg_temp.se_payload(pg_temp.s(1)))),
  ('other_user_missing', pg_temp.call(2, pg_temp.t(99), pg_temp.d(99), 0, pg_temp.se_payload(null))),
  ('owner_missing_tournament', pg_temp.call(1, pg_temp.t(99), pg_temp.d(1), 0, pg_temp.se_payload(null))),
  ('owner_others_tournament', pg_temp.call(1, pg_temp.t(3), pg_temp.d(21), pg_temp.rev(pg_temp.t(3)), pg_temp.se_payload(null))),
  ('owner_division_of_tb', pg_temp.call(1, pg_temp.t(1), pg_temp.d(11), pg_temp.rev(pg_temp.t(1)), pg_temp.se_payload(null))),
  ('owner_missing_division', pg_temp.call(1, pg_temp.t(1), pg_temp.d(99), pg_temp.rev(pg_temp.t(1)), pg_temp.se_payload(null))),
  ('other_user_own_tournament_foreign_division',
     pg_temp.call(2, pg_temp.t(3), pg_temp.d(1), pg_temp.rev(pg_temp.t(3)), pg_temp.se_payload(pg_temp.s(1))));
select is((select pg_catalog.array_agg(distinct value::text) from results
           where name in ('signed_out', 'other_user', 'other_user_missing', 'owner_missing_tournament',
                          'owner_others_tournament', 'owner_division_of_tb', 'owner_missing_division',
                          'other_user_own_tournament_foreign_division')),
  array['{"ok": false, "code": "not_found", "version": 1}'],
  'NOT_FOUND: signed out, other owner, missing tournament, others'' tournament, foreign or missing division all answer the same not_found');
select is(pg_temp.world(), (select value from saved where name = 'world_0'), 'NOT_FOUND: nothing changed');

select pg_temp.request(1);
set local role anon;
select throws_ok(
  format('select public.clear_and_replace_division_stage_plan_v1(%L, %L, 0, %L)', pg_temp.t(1), pg_temp.d(1), pg_temp.se_payload(null)),
  '42501', null, 'ANON: refused with 42501 for an existing tournament');
select throws_ok(
  format('select public.clear_and_replace_division_stage_plan_v1(%L, %L, 0, %L)', pg_temp.t(99), pg_temp.d(99), pg_temp.se_payload(null)),
  '42501', null, 'ANON: refused with the same 42501 for a missing tournament');
reset role;
set local role service_role;
select throws_ok(
  format('select public.clear_and_replace_division_stage_plan_v1(%L, %L, 0, %L)', pg_temp.t(1), pg_temp.d(1), pg_temp.se_payload(null)),
  '42501', null, 'SERVICE_ROLE: refused with 42501');
reset role;
select pg_temp.request(2);
set local role authenticated;
select is((select pg_catalog.count(*)::integer from public.stages where tournament_id = pg_temp.t(1)), 0,
  'OTHER USER: cannot read the owner''s stages either');
reset role;
select is(pg_temp.world(), (select value from saved where name = 'world_0'), 'ANON/SERVICE_ROLE: nothing changed');

-- == 4. Transaction state, version limit, published, stale ======================
insert into results values
  ('marked', pg_temp.call_marked(1, pg_temp.t(1), pg_temp.d(1), pg_temp.rev(pg_temp.t(1)),
     pg_temp.se_payload(pg_temp.s(1)), pg_temp.t(2)::text || ',' || pg_temp.t(1)::text)),
  ('marked_other_only', pg_temp.call_marked(1, pg_temp.t(1), pg_temp.d(1), pg_temp.rev(pg_temp.t(1)) - 1,
     pg_temp.se_payload(pg_temp.s(1)), pg_temp.t(2)::text)),
  ('exhausted', pg_temp.call(1, pg_temp.t(9), pg_temp.d(81), 9007199254740991, pg_temp.se_payload(null))),
  ('published', pg_temp.call(1, pg_temp.t(4), pg_temp.d(31), pg_temp.rev(pg_temp.t(4)), pg_temp.se_payload(null))),
  ('is_public_only', pg_temp.call(1, pg_temp.t(5), pg_temp.d(41), pg_temp.rev(pg_temp.t(5)), pg_temp.se_payload(null))),
  ('stale_low', pg_temp.call(1, pg_temp.t(1), pg_temp.d(1), pg_temp.rev(pg_temp.t(1)) - 1, pg_temp.se_payload(pg_temp.s(1)))),
  ('stale_high', pg_temp.call(1, pg_temp.t(1), pg_temp.d(1), pg_temp.rev(pg_temp.t(1)) + 1, pg_temp.se_payload(pg_temp.s(1))));
select is((select value from results where name = 'marked'),
  '{"version":1,"ok":false,"code":"invalid_transaction_state"}'::jsonb,
  'MARKER: a transaction that already bumped this tournament -> invalid_transaction_state');
select is((select value ->> 'code' from results where name = 'marked_other_only'), 'stale_revision',
  'MARKER: a marker for another tournament only does not refuse (reaches the revision check)');
select is((select value from results where name = 'exhausted'),
  '{"version":1,"ok":false,"code":"version_exhausted"}'::jsonb,
  'VERSION: schedule_revision 9007199254740991 -> version_exhausted');
select is((select value from results where name = 'published'),
  '{"version":1,"ok":false,"code":"tournament_published"}'::jsonb,
  'PUBLISHED: published_at set -> JSON tournament_published (no raise)');
select is((select value from results where name = 'is_public_only'),
  '{"version":1,"ok":false,"code":"tournament_published"}'::jsonb,
  'PUBLISHED: is_public alone -> tournament_published (SR10)');
select is((select value from results where name = 'stale_low'),
  '{"version":1,"ok":false,"code":"stale_revision"}'::jsonb, 'STALE: an older revision -> stale_revision');
select is((select value from results where name = 'stale_high'),
  '{"version":1,"ok":false,"code":"stale_revision"}'::jsonb, 'STALE: a newer revision -> stale_revision');
select is(pg_temp.world(), (select value from saved where name = 'world_0'), 'MARKER/VERSION/PUBLISHED/STALE: nothing changed');

-- == 5. event_started: the whole tournament, and the four tables =================
insert into results values
  ('started_other_division', pg_temp.call(1, pg_temp.t(6), pg_temp.d(51), pg_temp.rev(pg_temp.t(6)), pg_temp.se_payload(null))),
  ('scored_other_division', pg_temp.call(1, pg_temp.t(7), pg_temp.d(61), pg_temp.rev(pg_temp.t(7)), pg_temp.se_payload(null))),
  ('q_confirmation', pg_temp.call(1, pg_temp.t(8), pg_temp.d(71), pg_temp.rev(pg_temp.t(8)), pg_temp.se_payload(null))),
  ('q_manual_ranking', pg_temp.call(1, pg_temp.t(8), pg_temp.d(72), pg_temp.rev(pg_temp.t(8)), pg_temp.se_payload(null))),
  ('q_override', pg_temp.call(1, pg_temp.t(8), pg_temp.d(73), pg_temp.rev(pg_temp.t(8)), pg_temp.se_payload(null))),
  ('q_tie_resolution', pg_temp.call(1, pg_temp.t(8), pg_temp.d(74), pg_temp.rev(pg_temp.t(8)), pg_temp.se_payload(null)));
select is((select value from results where name = 'started_other_division'),
  '{"version":1,"ok":false,"code":"event_started","startedCount":1}'::jsonb,
  'STARTED: a playing match in ANOTHER division of the tournament blocks (SR3)');
select is((select value from results where name = 'scored_other_division'),
  '{"version":1,"ok":false,"code":"event_started","startedCount":1}'::jsonb,
  'STARTED: a pending match with a score in another division blocks');
select is((select value from results where name = 'q_confirmation'),
  '{"version":1,"ok":false,"code":"event_started","startedCount":0}'::jsonb,
  'STARTED: a stage_group_confirmations row blocks (SR13)');
select is((select value from results where name = 'q_manual_ranking'),
  '{"version":1,"ok":false,"code":"event_started","startedCount":0}'::jsonb,
  'STARTED: a stage_group_manual_rankings row blocks (SR13)');
select is((select value from results where name = 'q_override'),
  '{"version":1,"ok":false,"code":"event_started","startedCount":0}'::jsonb,
  'STARTED: a stage_advancement_overrides row blocks (SR13)');
select is((select value from results where name = 'q_tie_resolution'),
  '{"version":1,"ok":false,"code":"event_started","startedCount":0}'::jsonb,
  'STARTED: a stage_tie_resolutions row blocks (SR13)');
select is(pg_temp.world(), (select value from saved where name = 'world_0'), 'STARTED: nothing changed');

-- == 6. Inner failures that happen for real roll the clear back (SR1) ============
insert into saved values ('a5_0', pg_temp.division_state(pg_temp.d(5))),
  ('rev_a_0', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.t(1))));
insert into results values
  ('inner_invalid_payload', pg_temp.call(1, pg_temp.t(1), pg_temp.d(5), pg_temp.rev(pg_temp.t(1)),
     '{"version":2,"stages":[]}'::jsonb)),
  ('inner_invalid_config', pg_temp.call(1, pg_temp.t(1), pg_temp.d(5), pg_temp.rev(pg_temp.t(1)),
     pg_catalog.jsonb_set(pg_temp.se_payload(pg_temp.s(5)), '{stages,0,config,placementScope}', '9'))),
  ('inner_wrong_division', pg_temp.call(1, pg_temp.t(1), pg_temp.d(5), pg_temp.rev(pg_temp.t(1)),
     pg_temp.se_payload(pg_temp.s(2))));
select is((select value from results where name = 'inner_invalid_payload'),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb, 'INNER: invalid_payload -> invalid_payload');
select is((select value from results where name = 'inner_invalid_config'),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb, 'INNER: a config the inner validator refuses -> invalid_payload');
select is((select value from results where name = 'inner_wrong_division'),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'INNER: wrong_division (another division''s stage id) -> invalid_payload');
select is(pg_temp.division_state(pg_temp.d(5)), (select value from saved where name = 'a5_0'),
  'INNER: matches, entries, draws and stages of A5 are exactly as before');
select is(pg_temp.rev(pg_temp.t(1)), (select value from saved where name = 'rev_a_0')::text::bigint,
  'INNER: schedule_revision unchanged');
select is(pg_temp.world(), (select value from saved where name = 'world_0'), 'INNER: nothing changed anywhere (audits included)');

-- == 7. Success: matches, entries and two draws cleared, plan applied ============
insert into saved values ('rev_a_1', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.t(1)))),
  ('a2_1', pg_temp.division_state(pg_temp.d(2))), ('a3_1', pg_temp.division_state(pg_temp.d(3))),
  ('a4_1', pg_temp.division_state(pg_temp.d(4))), ('a5_1', pg_temp.division_state(pg_temp.d(5))),
  ('b1_1', pg_temp.division_state(pg_temp.d(11))),
  ('rev_b_1', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.t(2)))),
  ('audits_1', (select pg_catalog.to_jsonb(pg_catalog.count(*)) from public.stage_draw_audits where tournament_id = pg_temp.t(1)));
insert into results values
  ('a1_applied', pg_temp.call(1, pg_temp.t(1), pg_temp.d(1), pg_temp.rev(pg_temp.t(1)),
     pg_temp.se_payload(pg_temp.s(1), '新決賽')));
select is((select value from results where name = 'a1_applied'),
  pg_catalog.jsonb_build_object('version', 1, 'ok', true, 'code', 'applied',
    'revision', (select value from saved where name = 'rev_a_1')::text::bigint + 1, 'stage_count', 1,
    'clearedMatchCount', 2, 'clearedDrawStageIds', pg_catalog.jsonb_build_array(pg_temp.s(1), pg_temp.s(101))),
  'APPLIED: exact answer (revision + 1, 2 matches cleared, both draws in stage order)');
select is(pg_temp.rev(pg_temp.t(1)), (select value from saved where name = 'rev_a_1')::text::bigint + 1,
  'APPLIED: schedule_revision moved by exactly one (SR2)');
select is((select pg_catalog.count(*)::integer from public.matches where division_id = pg_temp.d(1)), 0,
  'APPLIED: A1 has no match');
select is((select pg_catalog.count(*)::integer from public.stage_entries where division_id = pg_temp.d(1)), 0,
  'APPLIED: A1 has no stage entry');
select is((select pg_catalog.count(*)::integer from public.stage_draws where division_id = pg_temp.d(1) and is_current), 0,
  'APPLIED: A1 has no current draw');
select is((select pg_catalog.array_agg(version::text || ':' || is_current::text order by version)
           from public.stage_draws where stage_id = pg_temp.s(1)),
  array['1:false', '2:false'], 'APPLIED: the kept stage keeps its draw history, all retired');
select is(
  (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(stage_id, stage_name, actor, reason, prev_version, next_version,
     prev_groups, next_groups) order by prev_version, stage_name)
   from public.stage_draw_audits where tournament_id = pg_temp.t(1)),
  pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_array(null, '決賽', pg_temp.id('user', 1), '賽制變更', 1, null, '[]'::jsonb, null),
    pg_catalog.jsonb_build_array(pg_temp.s(1), '預賽', pg_temp.id('user', 1), '賽制變更', 2, null,
      pg_temp.gsnap(pg_temp.teams_of(1)) -> 'groups', null)),
  'APPLIED: one audit row per retired draw, same shape as replace_division_stage_plan_v1 (deleted stage detached)');
select is(pg_temp.division_state(pg_temp.d(1)) -> 'stages',
  pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_array(pg_temp.s(1), 1, '新決賽', 'single_elim', pg_temp.se_config())),
  'APPLIED: the new plan is stored (stage kept by id, second stage removed)');
select is(pg_temp.division_state(pg_temp.d(2)), (select value from saved where name = 'a2_1'), 'SCOPE: A2 unchanged');
select is(pg_temp.division_state(pg_temp.d(3)), (select value from saved where name = 'a3_1'), 'SCOPE: A3 unchanged');
select is(pg_temp.division_state(pg_temp.d(4)), (select value from saved where name = 'a4_1'), 'SCOPE: A4 unchanged');
select is(pg_temp.division_state(pg_temp.d(5)), (select value from saved where name = 'a5_1'), 'SCOPE: A5 unchanged');
select is(pg_temp.division_state(pg_temp.d(11)), (select value from saved where name = 'b1_1'),
  'SCOPE: the other tournament''s division unchanged');
select is(pg_temp.rev(pg_temp.t(2)), (select value from saved where name = 'rev_b_1')::text::bigint,
  'SCOPE: the other tournament''s revision unchanged');

-- == 8. Only a draw, then nothing at all: still exactly one revision step ========
insert into saved values ('rev_a_2', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.t(1))));
insert into results values
  ('a3_applied', pg_temp.call(1, pg_temp.t(1), pg_temp.d(3), pg_temp.rev(pg_temp.t(1)), pg_temp.se_payload(null)));
select is((select value from results where name = 'a3_applied'),
  pg_catalog.jsonb_build_object('version', 1, 'ok', true, 'code', 'applied',
    'revision', (select value from saved where name = 'rev_a_2')::text::bigint + 1, 'stage_count', 1,
    'clearedMatchCount', 0, 'clearedDrawStageIds', pg_catalog.jsonb_build_array(pg_temp.s(3))),
  'DRAW ONLY: applied, 0 matches, the draw cleared');
select is(pg_temp.rev(pg_temp.t(1)), (select value from saved where name = 'rev_a_2')::text::bigint + 1,
  'DRAW ONLY: schedule_revision moved by exactly one');
select is((select pg_catalog.count(*)::integer from public.stages where division_id = pg_temp.d(3)), 1,
  'DRAW ONLY: the old stage was replaced by one new stage');
insert into saved values ('rev_a_3', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.t(1))));
insert into results values
  ('a4_applied', pg_temp.call(1, pg_temp.t(1), pg_temp.d(4), pg_temp.rev(pg_temp.t(1)), pg_temp.se_payload(null)));
select is((select value from results where name = 'a4_applied'),
  pg_catalog.jsonb_build_object('version', 1, 'ok', true, 'code', 'applied',
    'revision', (select value from saved where name = 'rev_a_3')::text::bigint + 1, 'stage_count', 1,
    'clearedMatchCount', 0, 'clearedDrawStageIds', '[]'::jsonb),
  'EMPTY: applied with an empty clearedDrawStageIds list and one revision step');
select is(pg_temp.division_state(pg_temp.d(5)), (select value from saved where name = 'a5_1'), 'SCOPE: A5 still unchanged');

-- Deferred triggers queued by the successful calls (first-stage guard,
-- operation log flush) fire cleanly.
select lives_ok('set constraints all immediate', 'DEFERRED: pending deferred triggers pass after the clears');

-- == 9. Inner failures produced by a stub (inside a savepoint) ===================
insert into saved values ('replace_def', pg_catalog.to_jsonb(pg_catalog.md5(
  pg_catalog.pg_get_functiondef('public.replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)'::regprocedure))));
insert into saved values ('a5_2', pg_temp.division_state(pg_temp.d(5))),
  ('rev_a_4', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.t(1)))),
  ('world_2', pg_temp.world());
savepoint s09_stub;
create or replace function public.replace_division_stage_plan_v1(
  p_tournament_id uuid, p_division_id uuid, p_expected_revision bigint, p_payload jsonb
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $stub$
declare
  mode text := pg_catalog.current_setting('s09.stub_mode', true);
begin
  if mode like 'raise:%' then
    raise exception using errcode = pg_catalog.substr(mode, 7), message = 'stub';
  end if;
  if mode = 'null' then return null; end if;
  if mode = 'bad_revision' then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', true, 'code', 'applied',
      'revision', p_expected_revision + 1, 'stage_count', 1);
  end if;
  return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', mode);
end;
$stub$;

create function pg_temp.stub_call(p_mode text)
returns jsonb language plpgsql as $$
begin
  perform pg_catalog.set_config('s09.stub_mode', p_mode, true);
  return pg_temp.call(1, pg_temp.t(1), pg_temp.d(5), pg_temp.rev(pg_temp.t(1)), pg_temp.se_payload(pg_temp.s(5)));
end;
$$;

insert into results values
  ('stub_not_owner', pg_temp.stub_call('not_owner')),
  ('stub_wrong_division', pg_temp.stub_call('wrong_division')),
  ('stub_invalid_payload', pg_temp.stub_call('invalid_payload')),
  ('stub_stale_revision', pg_temp.stub_call('stale_revision')),
  ('stub_existing_matches', pg_temp.stub_call('existing_matches')),
  ('stub_unknown', pg_temp.stub_call('something_else')),
  ('stub_null', pg_temp.stub_call('null'));
select is((select value from results where name = 'stub_not_owner'),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb, 'STUB: inner not_owner -> invalid_payload');
select is((select value from results where name = 'stub_wrong_division'),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb, 'STUB: inner wrong_division -> invalid_payload');
select is((select value from results where name = 'stub_invalid_payload'),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb, 'STUB: inner invalid_payload -> invalid_payload');
select is((select value from results where name = 'stub_stale_revision'),
  '{"version":1,"ok":false,"code":"stale_revision"}'::jsonb, 'STUB: inner stale_revision -> stale_revision');
select is((select value from results where name = 'stub_existing_matches'),
  '{"version":1,"ok":false,"code":"stale_revision"}'::jsonb, 'STUB: inner existing_matches -> stale_revision');
select is((select value from results where name = 'stub_unknown'),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb, 'STUB: any other inner code -> invalid_payload');
select is((select value from results where name = 'stub_null'),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb, 'STUB: a null inner answer -> invalid_payload');
select is(pg_temp.division_state(pg_temp.d(5)), (select value from saved where name = 'a5_2'),
  'STUB: after every ok:false the clear of A5 is rolled back (matches, entries, draws, stages)');
select is(pg_temp.rev(pg_temp.t(1)), (select value from saved where name = 'rev_a_4')::text::bigint,
  'STUB: schedule_revision unchanged after every ok:false');
select is(pg_temp.world(), (select value from saved where name = 'world_2'),
  'STUB: nothing changed anywhere, audit count included');

select throws_ok($$select pg_temp.stub_call('raise:40001')$$, '40001', null, 'STUB: inner 40001 propagates unchanged');
select throws_ok($$select pg_temp.stub_call('raise:42501')$$, '42501', null, 'STUB: inner 42501 propagates unchanged');
select throws_ok($$select pg_temp.stub_call('raise:55000')$$, '55000', null, 'STUB: inner 55000 propagates unchanged');
select throws_ok($$select pg_temp.stub_call('raise:22023')$$, '22023', null, 'STUB: inner 22023 propagates unchanged');
select throws_ok($$select pg_temp.stub_call('raise:P0001')$$, 'P0001', null, 'STUB: any other SQLSTATE propagates unchanged');
select throws_ok($$select pg_temp.stub_call('bad_revision')$$, '40001', null,
  'STUB: an inner revision other than expected + 1 raises 40001 (step 11)');
select is(pg_temp.world(), (select value from saved where name = 'world_2'),
  'STUB: nothing changed after the propagated errors');
rollback to savepoint s09_stub;
select is(pg_catalog.md5(pg_catalog.pg_get_functiondef('public.replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)'::regprocedure)),
  (select value #>> '{}' from saved where name = 'replace_def'),
  'STUB: the real replace_division_stage_plan_v1 is back after the savepoint');

select * from finish();
rollback;
