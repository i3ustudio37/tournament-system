begin;
select no_plan();
-- G4 (20261124090000_manual_group_ranking.sql): the organiser's manual order
-- of one round-robin / Swiss group. Plan: docs/group-confirmation-plan.md
-- "G4 細節" (data, RPCs, SQL ranking, security review P2-1..P2-3,
-- P3-1..P3-5, P4) and "G5 細節 → P3-5" (single elimination refused).
-- Run ONLY through supabase/tests/manual_ranking.sh (rolled back); it puts
-- supabase/test-fixtures/manual_ranking_cases.sql (generated from
-- src/lib/engine/manual-ranking.cases.json) in front of this file.

-- == Helpers ==================================================================
create function pg_temp.id(n integer) returns uuid language sql immutable as $$
 select ('f4510000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
-- One shared case, its team ids moved to a case-own prefix (f4500000 ->
-- f45000NN): same order inside the case, one division and roster per case.
create function pg_temp.case_json(p_case integer) returns jsonb language sql stable as $$
 select replace(data::text, 'f4500000-', 'f45000' || lpad(p_case::text, 2, '0') || '-')::jsonb
 from manual_ranking_cases where case_no = p_case;
$$;
create function pg_temp.case_stage(p_case integer) returns uuid language sql immutable as $$
 select pg_temp.id(1000 + p_case);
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
create function pg_temp.set_manual(p_stage uuid, p_group integer, p_team_ids uuid[], p_basis jsonb,
  p_rev bigint default null, p_tournament integer default 101, p_user integer default 1,
  p_marker text default '') returns jsonb language plpgsql as $$
declare r jsonb; v_rev bigint := case when p_rev = -1 then null else coalesce(p_rev, pg_temp.rev(p_tournament)) end;
  v_tournament uuid := pg_temp.id(p_tournament);
begin
 perform pg_temp.request(p_user, p_marker);
 set local role authenticated;
 select public.set_stage_group_manual_ranking_v1(v_tournament, v_rev, p_stage, p_group, p_team_ids, p_basis) into r;
 reset role;
 return r;
end; $$;
create function pg_temp.clear_manual(p_stage uuid, p_group integer,
  p_rev bigint default null, p_tournament integer default 101, p_user integer default 1,
  p_marker text default '') returns jsonb language plpgsql as $$
declare r jsonb; v_rev bigint := coalesce(p_rev, pg_temp.rev(p_tournament));
  v_tournament uuid := pg_temp.id(p_tournament);
begin
 perform pg_temp.request(p_user, p_marker);
 set local role authenticated;
 select public.clear_stage_group_manual_ranking_v1(v_tournament, v_rev, p_stage, p_group) into r;
 reset role;
 return r;
end; $$;
-- Everything a refused call must leave alone.
create function pg_temp.state() returns jsonb language sql stable as $$
 select jsonb_build_object(
  'revisions', (select jsonb_agg(schedule_revision order by id) from public.tournaments
    where id in (pg_temp.id(101), pg_temp.id(102), pg_temp.id(103))),
  'rows', (select coalesce(jsonb_agg(to_jsonb(m) order by m.stage_id, m.group_no), '[]'::jsonb)
    from public.stage_group_manual_rankings m
    where m.tournament_id in (pg_temp.id(101), pg_temp.id(102), pg_temp.id(103))));
$$;
-- uuid list -> one-team blocks (what the wrapper returns for a manual order).
create function pg_temp.singles(p_ids uuid[]) returns jsonb language sql immutable as $$
 select jsonb_agg(jsonb_build_array(item) order by position) from unnest(p_ids) with ordinality as listed(item, position);
$$;
-- A stage's ranking from score_stage_ranking_v1 as [{teamId, rank}] sorted by rank, teamId.
create function pg_temp.sql_ranking(p_stage uuid) returns jsonb language sql as $$
 select jsonb_agg(jsonb_build_object('teamId', line->>'team_id', 'rank', (line->>'rank')::integer)
   order by (line->>'rank')::integer, line->>'team_id')
 from jsonb_array_elements(private.score_stage_ranking_v1(p_stage, null, null, null, null, null) -> 'ranking') as line;
$$;
-- Each entry group of a stage with its sorted ids, as score_stage_ranking_v1 groups them.
create function pg_temp.entry_groups(p_stage uuid) returns table(entry_group integer, ids uuid[]) language sql stable as $$
 select group_no, array_agg(team_id order by team_id) from public.stage_entries where stage_id = p_stage
 group by group_no order by group_no;
$$;
-- Per group: {groupNo (manual numbering), the automatic canonical blocks, the
-- wrapper's step-0 output, the automatic output with the pre-G4 group}.
create function pg_temp.blocks(p_stage uuid) returns table(manual_group integer, auto jsonb, wrapped jsonb, pre_g4 jsonb)
language sql as $$
 select mapped.manual_group,
   private.stage_manual_ranking_canonical_v1(private.score_rank_block_auto_v1(stage.id, mapped.auto_group, g.ids,
     private.score_stage_results_v1(stage.id), coalesce(stage.config->>'tiebreakRule', 'diff-v1'), 0,
     private.stage_allows_draws_v1(stage.format::text, stage.config))),
   private.score_rank_block_v2(stage.id, g.entry_group, g.ids, private.score_stage_results_v1(stage.id),
     coalesce(stage.config->>'tiebreakRule', 'diff-v1'), 0, private.stage_allows_draws_v1(stage.format::text, stage.config)),
   private.score_rank_block_auto_v1(stage.id, g.entry_group, g.ids, private.score_stage_results_v1(stage.id),
     coalesce(stage.config->>'tiebreakRule', 'diff-v1'), 0, private.stage_allows_draws_v1(stage.format::text, stage.config))
 from public.stages as stage
 cross join lateral pg_temp.entry_groups(stage.id) as g
 cross join lateral private.stage_manual_ranking_group_v1(stage.format::text, stage.config, g.entry_group) as mapped
 where stage.id = p_stage
 order by mapped.manual_group;
$$;
-- score_stage_ranking_v1's lines turned into canonical blocks per manual group.
create function pg_temp.ranking_blocks(p_stage uuid) returns jsonb language sql as $$
 with line as (
   select (l->>'team_id')::uuid as team_id, (l->>'rank')::integer as team_rank,
     (select mapped.manual_group from public.stages s
       cross join lateral private.stage_manual_ranking_group_v1(s.format::text, s.config, (l->>'group')::integer) as mapped
       where s.id = p_stage) as manual_group
   from jsonb_array_elements(private.score_stage_ranking_v1(p_stage, null, null, null, null, null) -> 'ranking') as l
 ), block as (
   select manual_group, team_rank, jsonb_agg(to_jsonb(team_id::text) order by team_id) as ids
   from line group by manual_group, team_rank
 )
 select jsonb_agg(jsonb_build_object('groupNo', manual_group, 'basis', blocks) order by manual_group)
 from (select manual_group, jsonb_agg(ids order by team_rank) as blocks from block group by manual_group) as per_group;
$$;
create function pg_temp.board(p_slug text default 'g4-manual-main') returns jsonb language sql stable as $$
 select public.get_public_board_v1(p_slug);
$$;

-- == Catalog: table ============================================================
select is(
 (select array_agg(attname || ':' || format_type(atttypid, atttypmod) || ':' || attnotnull order by attnum)
  from pg_attribute where attrelid = 'public.stage_group_manual_rankings'::regclass and attnum > 0 and not attisdropped),
 array['tournament_id:uuid:true', 'stage_id:uuid:true', 'group_no:integer:true', 'team_ids:uuid[]:true',
       'basis:jsonb:true', 'created_by:uuid:true', 'created_at:timestamp with time zone:true'],
 'table columns, types and nullability');
select is(
 (select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.stage_group_manual_rankings'::regclass and contype = 'p'),
 'PRIMARY KEY (stage_id, group_no)', 'primary key (stage_id, group_no)');
select is(
 (select array_agg(pg_get_constraintdef(oid)) from pg_constraint where conrelid = 'public.stage_group_manual_rankings'::regclass and contype = 'f'),
 array['FOREIGN KEY (stage_id, tournament_id) REFERENCES stages(id, tournament_id) ON DELETE CASCADE'],
 'exactly one FK: (stage_id, tournament_id) -> stages on delete cascade');
select is((select pg_get_userbyid(relowner)::text from pg_class where oid = 'public.stage_group_manual_rankings'::regclass),
 'postgres', 'table owner is postgres');
select ok((select relrowsecurity from pg_class where oid = 'public.stage_group_manual_rankings'::regclass), 'RLS enabled');
select is(
 (select array_agg(policyname || ':' || cmd || ':' || array_to_string(roles, '+') || ':' || qual)
  from pg_policies where schemaname = 'public' and tablename = 'stage_group_manual_rankings'),
 array['stage_group_manual_rankings_owner_select:SELECT:authenticated:private.owns_tournament(tournament_id)'],
 'one policy: owner select for authenticated; no write policy');
select is(
 (select string_agg(case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee)::text end || ':' || a.privilege_type, ','
    order by 1)
  from pg_class c cross join lateral aclexplode(c.relacl) a
  where c.oid = 'public.stage_group_manual_rankings'::regclass and a.grantee <> c.relowner),
 'authenticated:SELECT', 'table ACL: only authenticated SELECT (no PUBLIC, anon, service_role)');
select ok(not exists(select 1 from pg_publication_tables where schemaname = 'public' and tablename = 'stage_group_manual_rankings'),
 'not in any (realtime) publication');

-- == Catalog: functions (P3-1) =================================================
select is(pg_get_function_identity_arguments('public.set_stage_group_manual_ranking_v1(uuid,bigint,uuid,integer,uuid[],jsonb)'::regprocedure),
 'p_tournament_id uuid, p_expected_revision bigint, p_stage_id uuid, p_group_no integer, p_team_ids uuid[], p_basis jsonb',
 'set signature');
select is(pg_get_function_identity_arguments('public.clear_stage_group_manual_ranking_v1(uuid,bigint,uuid,integer)'::regprocedure),
 'p_tournament_id uuid, p_expected_revision bigint, p_stage_id uuid, p_group_no integer', 'clear signature');
select is((select count(*)::integer from pg_proc where pronamespace = 'public'::regnamespace
  and proname in ('set_stage_group_manual_ranking_v1', 'clear_stage_group_manual_ranking_v1')), 2, 'no RPC overloads');
select is((select count(*)::integer from pg_proc where pronamespace = 'private'::regnamespace
  and proname in ('score_rank_block_v2', 'score_rank_block_auto_v1', 'score_stage_results_v1',
    'stage_manual_ranking_group_v1', 'stage_manual_ranking_canonical_v1',
    'stage_manual_ranking_teams_v1', 'stage_manual_ranking_submitted_v1')), 7, 'no private overloads');
select ok(prosecdef and pg_get_userbyid(proowner) = 'postgres' and proconfig = array['search_path=""']
  and provolatile = 'v' and pg_get_function_result(oid) = 'jsonb', proname || ': SECURITY DEFINER, owner postgres, search_path="", volatile, jsonb')
 from pg_proc where oid in ('public.set_stage_group_manual_ranking_v1(uuid,bigint,uuid,integer,uuid[],jsonb)'::regprocedure,
   'public.clear_stage_group_manual_ranking_v1(uuid,bigint,uuid,integer)'::regprocedure);
select is(
 (select string_agg(case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee)::text end || ':' || a.privilege_type, ',' order by 1)
  from aclexplode(proacl) a where a.grantee <> proowner),
 'authenticated:EXECUTE', proname || ': EXECUTE only for authenticated')
 from pg_proc where oid in ('public.set_stage_group_manual_ranking_v1(uuid,bigint,uuid,integer,uuid[],jsonb)'::regprocedure,
   'public.clear_stage_group_manual_ranking_v1(uuid,bigint,uuid,integer)'::regprocedure);
select ok(prosecdef and pg_get_userbyid(proowner) = 'postgres' and proconfig = array['search_path=""'] and provolatile = 'v'
  and not has_function_privilege('anon', oid, 'EXECUTE')
  and not has_function_privilege('authenticated', oid, 'EXECUTE')
  and not has_function_privilege('service_role', oid, 'EXECUTE')
  and not exists(select 1 from aclexplode(proacl) a where a.grantee = 0),
  proname || ': SECURITY DEFINER, search_path="", volatile, closed to every client role')
 from pg_proc where oid in ('private.score_rank_block_v2(uuid,integer,uuid[],jsonb,text,integer,boolean)'::regprocedure,
   'private.score_rank_block_auto_v1(uuid,integer,uuid[],jsonb,text,integer,boolean)'::regprocedure,
   'private.score_stage_results_v1(uuid)'::regprocedure);
select ok(not prosecdef and pg_get_userbyid(proowner) = 'postgres' and proconfig = array['search_path=""'] and provolatile = 'i'
  and not has_function_privilege('anon', oid, 'EXECUTE')
  and not has_function_privilege('authenticated', oid, 'EXECUTE')
  and not has_function_privilege('service_role', oid, 'EXECUTE')
  and not exists(select 1 from aclexplode(proacl) a where a.grantee = 0),
  proname || ': private immutable helper, invoker, closed to every client role')
 from pg_proc where oid in ('private.stage_manual_ranking_group_v1(text,jsonb,integer)'::regprocedure,
   'private.stage_manual_ranking_canonical_v1(jsonb)'::regprocedure);
select ok(not prosecdef and pg_get_userbyid(proowner) = 'postgres' and proconfig = array['search_path=""'] and provolatile = 's'
  and not has_function_privilege('anon', oid, 'EXECUTE')
  and not has_function_privilege('authenticated', oid, 'EXECUTE')
  and not has_function_privilege('service_role', oid, 'EXECUTE')
  and not exists(select 1 from aclexplode(proacl) a where a.grantee = 0),
  proname || ': private stable helper, invoker, closed to every client role')
 from pg_proc where oid in ('private.stage_manual_ranking_teams_v1(uuid,integer,integer)'::regprocedure,
   'private.stage_manual_ranking_submitted_v1(uuid)'::regprocedure);
-- G4's membership and freeze helpers are the M44 bodies byte for byte.
select is(md5(prosrc), case proname
   when 'stage_manual_ranking_teams_v1' then 'b30b8ad88a7dae3b86fa3c2d228a4ad0'
   when 'stage_manual_ranking_submitted_v1' then '61412c260c237cf723cc6e3c1765af2a' end,
 proname || ' body = the M44 G2 helper body')
 from pg_proc where oid in ('private.stage_manual_ranking_teams_v1(uuid,integer,integer)'::regprocedure,
   'private.stage_manual_ranking_submitted_v1(uuid)'::regprocedure);
-- No G4 function references the confirmation objects (G5's test keeps that list closed).
select is((select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'private') and p.prosrc like '%stage_group_confirmation%'
     and (p.proname like '%manual_ranking%' or p.proname in ('score_rank_block_v2', 'score_rank_block_auto_v1', 'score_stage_results_v1'))),
 0, 'no G4 function references stage_group_confirmation*');
-- Pin the Item 146 T2 automatic ranking body with G4's recursive-name normalization.
select is(md5(replace(prosrc, 'private.score_rank_block_auto_v1(', 'private.score_rank_block_v2(')),
 '714e225475ee12eb42e3d2eb3bd9526f', 'score_rank_block_auto_v1 body = Item 146 T2 with recursive name normalized')
 from pg_proc where oid = 'private.score_rank_block_auto_v1(uuid,integer,uuid[],jsonb,text,integer,boolean)'::regprocedure;
-- Pin W1 stage ranking and the Item 146 T2 qualifier body.
select is(md5(prosrc), case proname
   when 'score_stage_ranking_v1' then '5228e2dc1acb1d1dbb0b8ad57566eda6'
   when 'score_qualifiers_v1' then '7876a5e55f3e9bc34756b7a1447d3e1f' end,
 proname || case when proname = 'score_stage_ranking_v1' then ' body = W1' else ' body = Item 146 T2' end)
 from pg_proc where oid in ('private.score_stage_ranking_v1(uuid,uuid,integer,integer,jsonb,public.match_status)'::regprocedure,
   'private.score_qualifiers_v1(uuid,jsonb)'::regprocedure);

-- == Group mapping (P2-2) ======================================================
select is((select row(manual_group, auto_group)::text from private.stage_manual_ranking_group_v1(f, c::jsonb, g)), want,
 'mapping ' || f || ' ' || c || ' group ' || coalesce(g::text, 'null') || ' -> ' || want)
from (values
 ('round_robin', '{"groupCount":1}', 1, '(0,)'),
 ('round_robin', '{"groupCount":1}', null, '(0,)'),
 ('round_robin', '{}', 1, '(0,)'),
 ('round_robin', '{"groupCount":"2"}', 1, '(0,)'),
 ('round_robin', '{"groupCount":3}', 2, '(2,2)'),
 ('round_robin', '{"groupCount":3}', null, '(,)'),
 ('swiss', '{"groupCount":4}', null, '(0,)'),
 ('swiss', '{}', 1, '(0,)'),
 ('single_elim', '{}', 0, '(,)'),
 ('group_double_elim', '{"groupCount":2}', 1, '(,)')) as v(f, c, g, want);

-- == Fixture ====================================================================
insert into auth.users(id, email) values
 (pg_temp.id(1), 'g4-owner@example.test'), (pg_temp.id(2), 'g4-stranger@example.test');
insert into public.tournaments(id, owner_id, name, public_slug) values
 (pg_temp.id(101), pg_temp.id(1), 'G4 manual', 'g4-manual-main'),
 (pg_temp.id(102), pg_temp.id(1), 'G4 other', 'g4-manual-other'),
 (pg_temp.id(103), pg_temp.id(1), 'G4 draft', 'g4-manual-draft');

-- Every shared case: its own division, roster and stage in tournament 101.
create temporary table g4_cases as
select case_no as n, label, pg_temp.case_json(case_no) as d from manual_ranking_cases;
insert into public.divisions(id, tournament_id, name, division_order)
select pg_temp.id(500 + n), pg_temp.id(101), 'Case ' || n, 1000 + n from g4_cases;
insert into public.teams(id, tournament_id, division_id, name, team_no)
select (t->>'id')::uuid, pg_temp.id(101), pg_temp.id(500 + n), t->>'name', ord::integer
from g4_cases cross join lateral jsonb_array_elements(d->'teams') with ordinality as x(t, ord);
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.case_stage(n), pg_temp.id(101), pg_temp.id(500 + n), 1, 'Case ' || n,
  (d#>>'{stage,format}')::public.stage_format, d#>'{stage,config}'
from g4_cases;
insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select pg_temp.id(101), pg_temp.id(500 + n), pg_temp.case_stage(n), (e->>'teamId')::uuid, (e->>'groupNo')::integer, ord::integer
from g4_cases cross join lateral jsonb_array_elements(d->'entries') with ordinality as x(e, ord);
insert into public.matches(tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, score_a, score_b, court_no, status)
select pg_temp.id(101), pg_temp.id(500 + n), pg_temp.case_stage(n), m->>'matchKey', (m->>'roundNo')::integer,
  (m->>'groupNo')::integer, (m->>'teamAId')::uuid, (m->>'teamBId')::uuid,
  (m->>'scoreA')::integer, (m->>'scoreB')::integer,
  case when m->>'teamAId' is not null and m->>'teamBId' is not null then 1 end,
  (case when m->>'scoreA' is null then 'pending' else 'done' end)::public.match_status
from g4_cases cross join lateral jsonb_array_elements(d->'matches') as x(m);
insert into public.stage_tie_resolutions(tournament_id, stage_id, scope, group_no, team_ids, team_set, method, created_by)
select pg_temp.id(101), pg_temp.case_stage(n), r->>'scope', (r->>'groupNo')::integer,
  array(select value::uuid from jsonb_array_elements_text(r->'teamIds')),
  array(select value::uuid from jsonb_array_elements_text(r->'teamIds') order by value::uuid),
  r->>'method', pg_temp.id(1)
from g4_cases cross join lateral jsonb_array_elements(d->'tieResolutions') as x(r);
insert into public.stage_group_manual_rankings(tournament_id, stage_id, group_no, team_ids, basis, created_by, created_at)
select pg_temp.id(101), pg_temp.case_stage(n), (r->>'groupNo')::integer,
  array(select value::uuid from jsonb_array_elements_text(r->'teamIds')), r->'basis', pg_temp.id(1), now()
from g4_cases cross join lateral jsonb_array_elements(d->'manualRankings') as x(r);

-- RPC-only stages (tournament 101 division 600 and later; 102; 103).
insert into public.divisions(id, tournament_id, name, division_order) values
 (pg_temp.id(600), pg_temp.id(101), 'Formats', 50),
 (pg_temp.id(610), pg_temp.id(101), 'Submitted', 51),
 (pg_temp.id(620), pg_temp.id(101), 'Revival', 52),
 (pg_temp.id(630), pg_temp.id(101), 'Recorded', 53),
 (pg_temp.id(700), pg_temp.id(102), 'Other', 1),
 (pg_temp.id(800), pg_temp.id(103), 'Draft', 1);
insert into public.teams(id, tournament_id, division_id, name, team_no)
select pg_temp.id(d * 10 + t), case when d in (70) then pg_temp.id(102) when d = 80 then pg_temp.id(103) else pg_temp.id(101) end,
  pg_temp.id(d * 10), 'T' || d || '-' || t, t
from (values (60), (61), (62), (63), (70), (80)) as dv(d) cross join generate_series(1, 4) as t;
-- 2001 single elimination, 2002 group double elimination (division 600);
-- 2101 round robin + 2102 later stage with an entry (division 610, submitted);
-- 2201 round robin used for revival (620); 2301 one-table RR with a record
-- written by record_tie_resolution_v1 (630); 2401 (102), 2501 (103, draft).
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config) values
 (pg_temp.id(2001), pg_temp.id(101), pg_temp.id(600), 1, 'SE', 'single_elim',
  '{"format":"single_elim","pointsToWin":13,"placementScope":2,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
 (pg_temp.id(2002), pg_temp.id(101), pg_temp.id(600), 2, 'GDE', 'group_double_elim',
  '{"format":"group_double_elim","pointsToWin":13,"groupCount":1,"placementScope":2,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
 (pg_temp.id(2101), pg_temp.id(101), pg_temp.id(610), 1, 'RR', 'round_robin',
  '{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":1,"tiebreakRule":"h2h-diff-v1","time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
 (pg_temp.id(2102), pg_temp.id(101), pg_temp.id(610), 2, 'Next', 'round_robin',
  '{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
 (pg_temp.id(2201), pg_temp.id(101), pg_temp.id(620), 1, 'RR', 'round_robin',
  '{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":null,"tiebreakRule":"h2h-diff-v1","time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
 (pg_temp.id(2301), pg_temp.id(101), pg_temp.id(630), 1, 'RR', 'round_robin',
  '{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":null,"tiebreakRule":"h2h-diff-v1","time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
 (pg_temp.id(2401), pg_temp.id(102), pg_temp.id(700), 1, 'RR', 'round_robin',
  '{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
 (pg_temp.id(2501), pg_temp.id(103), pg_temp.id(800), 1, 'RR', 'round_robin',
  '{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select case when s = 2401 then pg_temp.id(102) when s = 2501 then pg_temp.id(103) else pg_temp.id(101) end,
  pg_temp.id(d * 10), pg_temp.id(s), pg_temp.id(d * 10 + t),
  case when s in (2001) then null else 1 end, t
from (values (2001, 60), (2002, 60), (2101, 61), (2201, 62), (2301, 63), (2401, 70), (2501, 80)) as st(s, d)
cross join generate_series(1, case when st.s in (2001, 2002) then 4 else 3 end) as t;
insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
values (pg_temp.id(101), pg_temp.id(610), pg_temp.id(2102), pg_temp.id(611), 1, 1);
-- Round robins 2101, 2201, 2401, 2501: 1 > 2 > 3. 2301: a three-way cycle.
insert into public.matches(tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, score_a, score_b, court_no, status)
select case when s = 2401 then pg_temp.id(102) when s = 2501 then pg_temp.id(103) else pg_temp.id(101) end,
  pg_temp.id(d * 10), pg_temp.id(s), 'rr:g1:r' || r || ':m1', r, 1, pg_temp.id(d * 10 + a), pg_temp.id(d * 10 + b),
  case when s = 2301 then 13 else sa end, case when s = 2301 then 5 else sb end, 1, 'done'
from (values (2101, 61), (2201, 62), (2301, 63), (2401, 70), (2501, 80)) as st(s, d)
cross join lateral (values (1, 1, 2, 13, 5), (2, 1, 3, 13, 7),
  (3, case when st.s = 2301 then 3 else 2 end, case when st.s = 2301 then 1 else 3 end, 13, 9)) as m(r, a, b, sa, sb);
update public.matches set team_a_id = pg_temp.id(632), team_b_id = pg_temp.id(633)
where stage_id = pg_temp.id(2301) and match_key = 'rr:g1:r2:m1';
-- 2301: 631 beats 632, 632 beats 633, 633 beats 631, each 13:5.

set local session_replication_role = replica;
update public.tournaments set published_at = now(), is_public = true
where id in (pg_temp.id(101), pg_temp.id(102));
set local session_replication_role = origin;

-- == (1) Shared cases: TS / SQL consistency ====================================
select is(count(*)::integer, 76, 'fixture: twelve G4, fourteen S, forty-eight R and two W1 cases') from g4_cases;
select is((private.score_stage_ranking_v1(pg_temp.case_stage(n), null, null, null, null, null)->>'ok'), 'true',
 '(1) complete stage ranks: ' || label) from g4_cases order by n;
select is(pg_temp.sql_ranking(pg_temp.case_stage(n)), d->'expected',
 '(1) score_stage_ranking_v1 = shared expected: ' || label) from g4_cases order by n;
select is((select jsonb_agg(jsonb_build_object('groupNo', b.manual_group, 'basis', b.auto) order by b.manual_group)
   from pg_temp.blocks(pg_temp.case_stage(n)) as b),
 d->'autoBasis', '(1) automatic canonical blocks = shared autoBasis: ' || label) from g4_cases order by n;
select is((select coalesce(jsonb_agg(b.manual_group order by b.manual_group), '[]'::jsonb)
   from pg_temp.blocks(pg_temp.case_stage(n)) as b
   join public.stage_group_manual_rankings as manual
     on manual.stage_id = pg_temp.case_stage(n) and manual.group_no = b.manual_group
   where b.wrapped = pg_temp.singles(manual.team_ids)),
 d->'manualApplied', '(1) groups whose manual order applies = shared manualApplied: ' || label) from g4_cases order by n;
-- Where a manual order does not apply, the wrapper returns the automatic blocks unchanged.
select is(b.wrapped, private.score_rank_block_auto_v1(pg_temp.case_stage(n),
   (select mapped.auto_group from public.stages s cross join lateral
     private.stage_manual_ranking_group_v1(s.format::text, s.config, g.entry_group) as mapped where s.id = pg_temp.case_stage(n)),
   g.ids, private.score_stage_results_v1(pg_temp.case_stage(n)),
   coalesce((d#>>'{stage,config,tiebreakRule}'), 'diff-v1'), 0, coalesce((d#>>'{stage,config,allowDraws}')::boolean, false)),
 '(1) not applied -> automatic blocks verbatim: ' || label || ' group ' || b.manual_group)
from g4_cases
cross join lateral pg_temp.entry_groups(pg_temp.case_stage(n)) as g
cross join lateral (select * from pg_temp.blocks(pg_temp.case_stage(n)) x
  where x.manual_group = (select mapped.manual_group from public.stages s cross join lateral
    private.stage_manual_ranking_group_v1(s.format::text, s.config, g.entry_group) as mapped where s.id = pg_temp.case_stage(n))) as b
where not (d->'manualApplied' @> to_jsonb(b.manual_group))
order by n, b.manual_group;

-- == (2) P2-3: one-table play-off records now apply ============================
-- Written exactly as production writes them (record_tie_resolution_v1 -> group_no null).
select pg_temp.request(1);
set local role authenticated;
create temporary table g4_record as
select public.record_tie_resolution_v1(pg_temp.id(101), pg_temp.rev(101), pg_temp.id(2301), 'group', null,
  array[pg_temp.id(633), pg_temp.id(631), pg_temp.id(632)], 'playoff', null) as r;
reset role;
select is((select r->>'ok' from g4_record), 'true', '(2) record_tie_resolution_v1 records the play-off');
select is((select group_no from public.stage_tie_resolutions where stage_id = pg_temp.id(2301)), null::integer,
 '(2) a one-table record is stored with group_no null');
select is((select array_agg(distinct group_no) from public.stage_entries where stage_id = pg_temp.id(2301)), array[1],
 '(2) while the one-table entries carry group_no 1');
select is(pg_temp.sql_ranking(pg_temp.id(2301)),
 jsonb_build_array(jsonb_build_object('teamId', pg_temp.id(633), 'rank', 1), jsonb_build_object('teamId', pg_temp.id(631), 'rank', 2),
   jsonb_build_object('teamId', pg_temp.id(632), 'rank', 3)),
 '(2) score_stage_ranking_v1 applies the recorded play-off (P2-3 fixed; before G4 all three were rank 1)');
select isnt(b.pre_g4, b.wrapped, '(2) the pre-G4 lookup (group 1) would ignore the record')
 from pg_temp.blocks(pg_temp.id(2301)) as b;
select is(b.pre_g4, jsonb_build_array(to_jsonb(array[pg_temp.id(631), pg_temp.id(632), pg_temp.id(633)])),
 '(2) pre-G4 lookup: one tied block') from pg_temp.blocks(pg_temp.id(2301)) as b;
-- The shared one-table + record case, set through the RPC with the TS basis (autoBasis).
-- Case 5 is case 4 plus that manual order; move its ids to case 4's prefix.
create function pg_temp.as_case4(p_value jsonb) returns jsonb language sql immutable as $$
 select replace(p_value::text, 'f4500005-', 'f4500004-')::jsonb;
$$;
select is(pg_temp.set_manual(pg_temp.case_stage(4), 0,
   array(select value::uuid from jsonb_array_elements_text(pg_temp.as_case4((select d from g4_cases where n = 5)#>'{manualRankings,0,teamIds}'))),
   (select d from g4_cases where n = 4)#>'{autoBasis,0,basis}')->>'status', 'ok',
 '(2) set on the one-table + record stage with the TS-computed basis (shared autoBasis) succeeds');
select is(pg_temp.sql_ranking(pg_temp.case_stage(4)), pg_temp.as_case4((select d->'expected' from g4_cases where n = 5)),
 '(2) and score_stage_ranking_v1 now follows the manual order (= shared case 5)');

-- == (3) P2-1: helper + automatic ranking = score_stage_ranking_v1 ================
-- Without any manual row, for every shared case (grouped and one-table round
-- robin, Swiss, draws, legacy), score_stage_results_v1 + score_rank_block_auto_v1
-- give exactly score_stage_ranking_v1's ranking, and the wrapper is the
-- automatic ranking with the mapped group.
delete from public.stage_group_manual_rankings where tournament_id = pg_temp.id(101);
select is(pg_temp.ranking_blocks(pg_temp.case_stage(n)),
 (select jsonb_agg(jsonb_build_object('groupNo', b.manual_group, 'basis', b.auto) order by b.manual_group)
  from pg_temp.blocks(pg_temp.case_stage(n)) as b),
 '(3) no manual row: helper + automatic blocks = score_stage_ranking_v1: ' || label) from g4_cases order by n;
select is((select jsonb_agg(private.stage_manual_ranking_canonical_v1(b.wrapped) order by b.manual_group)
   from pg_temp.blocks(pg_temp.case_stage(n)) as b),
 (select jsonb_agg(b.auto order by b.manual_group) from pg_temp.blocks(pg_temp.case_stage(n)) as b),
 '(3) no manual row: wrapper = automatic blocks: ' || label) from g4_cases order by n;
-- Byte-for-byte the pre-G4 output wherever no one-table play-off record exists.
select is(b.wrapped, b.pre_g4, '(3) no manual row, no one-table record: wrapper output = pre-G4 output: ' || label)
from g4_cases cross join lateral pg_temp.blocks(pg_temp.case_stage(n)) as b
where jsonb_array_length(d->'tieResolutions') = 0 order by n;
select is(private.score_stage_results_v1(pg_temp.case_stage(n)) is not null, true,
 '(3) score_stage_results_v1 resolves: ' || label) from g4_cases order by n;
select ok(not exists (
  select 1 from public.matches m where m.stage_id = pg_temp.case_stage(n)
    and (m.team_a_id is null or m.team_b_id is null)
    and (m.score_a is not null or m.score_b is not null)
), 'W1: stored bye scores stay null: ' || label)
from g4_cases where label like 'W1 Swiss%' order by n;
-- Steps other than 0, and stages that are not round robin / Swiss, are forwarded verbatim.
select is(private.score_rank_block_v2(pg_temp.case_stage(1), 1, g.ids, private.score_stage_results_v1(pg_temp.case_stage(1)), 'h2h-diff-v1', s, false),
 private.score_rank_block_auto_v1(pg_temp.case_stage(1), 1, g.ids, private.score_stage_results_v1(pg_temp.case_stage(1)), 'h2h-diff-v1', s, false),
 '(3) step ' || s || ' forwarded verbatim')
from pg_temp.entry_groups(pg_temp.case_stage(1)) as g cross join (values (1), (3), (5)) as steps(s) where g.entry_group = 1;
select is(private.score_rank_block_v2(pg_temp.id(2001), null, array[pg_temp.id(601), pg_temp.id(602)], '[]', 'diff-v1', 0, false),
 private.score_rank_block_auto_v1(pg_temp.id(2001), null, array[pg_temp.id(601), pg_temp.id(602)], '[]', 'diff-v1', 0, false),
 '(3) single elimination stage forwarded verbatim');
select is(private.score_rank_block_v2(pg_temp.id(9999), 1, array[pg_temp.id(601), pg_temp.id(602)], '[]', 'diff-v1', 0, false),
 private.score_rank_block_auto_v1(pg_temp.id(9999), 1, array[pg_temp.id(601), pg_temp.id(602)], '[]', 'diff-v1', 0, false),
 '(3) unknown stage forwarded verbatim');

-- == (4) set / clear: success paths ============================================
-- Grouped round robin (shared case 1, rows deleted above): group 1 = A, B, C.
create temporary table g4_c1 as
select (d#>>'{teams,0,id}')::uuid a, (d#>>'{teams,1,id}')::uuid b, (d#>>'{teams,2,id}')::uuid c,
  (d#>>'{teams,3,id}')::uuid dd, (d#>>'{teams,4,id}')::uuid e, (d#>>'{teams,5,id}')::uuid f
from g4_cases where n = 1;
create temporary table g4_snap(label text primary key, value jsonb);
insert into g4_snap select 'before', pg_temp.state();
select is(pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b],
   jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c))),
 jsonb_build_object('status', 'ok', 'revision', (select (value->'revisions'->>0)::bigint + 1 from g4_snap where label = 'before')),
 '(4) set grouped group 1: ok, revision + 1') from g4_c1;
select is((select row(team_ids, basis, created_by)::text from public.stage_group_manual_rankings
   where stage_id = pg_temp.case_stage(1) and group_no = 1),
 row(array[a, c, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c)), pg_temp.id(1))::text,
 '(4) stored: team_ids in order, canonical basis, created_by = auth.uid()') from g4_c1;
select ok((select created_at <= clock_timestamp() and created_at >= now() from public.stage_group_manual_rankings
   where stage_id = pg_temp.case_stage(1) and group_no = 1), '(4) created_at is the server clock');
select is(pg_temp.sql_ranking(pg_temp.case_stage(1)), (select d->'expected' from g4_cases where n = 1),
 '(4) the ranking now follows it (= shared case 1)');
-- Group 2 is a three-way tie: blocks inside a tie in any order, upper-case ids,
-- a 0-based array: stored canonical and 1-based.
select is(pg_temp.set_manual(pg_temp.case_stage(1), 2, ('[0:2]={' || f || ',' || dd || ',' || e || '}')::uuid[],
   jsonb_build_array(jsonb_build_array(upper(f::text), e, dd)))->>'status', 'ok',
 '(4) set group 2: tie block in any order, upper case, 0-based array -> ok') from g4_c1;
select is((select row(array_lower(team_ids, 1), team_ids, basis)::text from public.stage_group_manual_rankings
   where stage_id = pg_temp.case_stage(1) and group_no = 2),
 row(1, array[f, dd, e], jsonb_build_array(jsonb_build_array(dd, e, f)))::text,
 '(4) group 2 stored 1-based with the canonical basis (P3-2, P3-5)') from g4_c1;
-- Overwrite.
select is(pg_temp.set_manual(pg_temp.case_stage(1), 2, array[e, f, dd],
   jsonb_build_array(jsonb_build_array(dd, e, f)))->>'status', 'ok', '(4) set again overwrites') from g4_c1;
select is((select team_ids from public.stage_group_manual_rankings where stage_id = pg_temp.case_stage(1) and group_no = 2),
 array[e, f, dd], '(4) overwritten order') from g4_c1;
-- Swiss: group 0.
select is(pg_temp.set_manual(pg_temp.case_stage(7), 0,
   array(select value::uuid from jsonb_array_elements_text((select d#>'{manualRankings,0,teamIds}' from g4_cases where n = 7))),
   (select d#>'{autoBasis,0,basis}' from g4_cases where n = 7))->>'status', 'ok', '(4) set Swiss group 0');
select is(pg_temp.sql_ranking(pg_temp.case_stage(7)), (select d->'expected' from g4_cases where n = 7),
 '(4) Swiss ranking follows it (= shared case 7)');
-- Clear.
select is(pg_temp.clear_manual(pg_temp.case_stage(7), 0)->>'status', 'ok', '(4) clear Swiss group 0');
select is(pg_temp.sql_ranking(pg_temp.case_stage(7)),
 replace((select d->'expected' from g4_cases where n = 8)::text, 'f4500008-', 'f4500007-')::jsonb,
 '(4) cleared: automatic Swiss ranking again (= shared case 8)');
select is(pg_temp.clear_manual(pg_temp.case_stage(7), 0)->>'status', 'not_found', '(4) clear without a row: not_found');

-- == (5) Refusals: no write, no revision change ================================
delete from g4_snap; insert into g4_snap select 'before', pg_temp.state();
create temporary table g4_refusals(label text, got jsonb, want text);
insert into g4_refusals
select v.label, v.got, v.want from g4_c1 cross join lateral (values
 -- Ownership, revision, transaction state, publication.
 ('stranger (signed in, not owner)', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c)), null, 101, 2), 'not_found'),
 ('no user', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c)), null, 101, 0), 'not_found'),
 ('stage of another tournament', pg_temp.set_manual(pg_temp.id(2401), 0, array[pg_temp.id(701), pg_temp.id(702), pg_temp.id(703)], jsonb_build_array(jsonb_build_array(pg_temp.id(701)), jsonb_build_array(pg_temp.id(702)), jsonb_build_array(pg_temp.id(703)))), 'not_found'),
 ('unknown stage', pg_temp.set_manual(pg_temp.id(9999), 0, array[a, b, c], jsonb_build_array(jsonb_build_array(a, b, c))), 'not_found'),
 ('stale revision', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c)), pg_temp.rev(101) - 1), 'stale_revision'),
 ('null revision', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c)), -1), 'stale_revision'),
 ('revision marker set', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c)), null, 101, 1, pg_temp.id(101)::text), 'invalid_transaction_state'),
 ('unpublished tournament', pg_temp.set_manual(pg_temp.id(2501), 0, array[pg_temp.id(801), pg_temp.id(802), pg_temp.id(803)], jsonb_build_array(jsonb_build_array(pg_temp.id(801)), jsonb_build_array(pg_temp.id(802)), jsonb_build_array(pg_temp.id(803))), null, 103), 'not_published'),
 -- Format whitelist (G5 P3-5): single elimination and group double elimination.
 ('single elimination', pg_temp.set_manual(pg_temp.id(2001), 0, array[pg_temp.id(601), pg_temp.id(602), pg_temp.id(603), pg_temp.id(604)], jsonb_build_array(jsonb_build_array(pg_temp.id(601), pg_temp.id(602), pg_temp.id(603), pg_temp.id(604)))), 'invalid_format'),
 ('group double elimination', pg_temp.set_manual(pg_temp.id(2002), 1, array[pg_temp.id(601), pg_temp.id(602), pg_temp.id(603), pg_temp.id(604)], jsonb_build_array(jsonb_build_array(pg_temp.id(601), pg_temp.id(602), pg_temp.id(603), pg_temp.id(604)))), 'invalid_format'),
 -- Group numbers (one table 0, grouped 1..n).
 ('one table, group 1', pg_temp.set_manual(pg_temp.case_stage(10), 1, array[a, b, c], jsonb_build_array(jsonb_build_array(a, b, c))), 'invalid_group'),
 ('Swiss, group 1', pg_temp.set_manual(pg_temp.case_stage(7), 1, array[a, b, c], jsonb_build_array(jsonb_build_array(a, b, c))), 'invalid_group'),
 ('grouped, group 0', pg_temp.set_manual(pg_temp.case_stage(1), 0, array[a, c, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_group'),
 ('grouped, group 3', pg_temp.set_manual(pg_temp.case_stage(1), 3, array[a, c, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_group'),
 ('grouped, group null', pg_temp.set_manual(pg_temp.case_stage(1), null, array[a, c, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_group'),
 -- Submitted (a later stage of the division has entries).
 ('advancement submitted', pg_temp.set_manual(pg_temp.id(2101), 0, array[pg_temp.id(612), pg_temp.id(611), pg_temp.id(613)], jsonb_build_array(jsonb_build_array(pg_temp.id(611)), jsonb_build_array(pg_temp.id(612)), jsonb_build_array(pg_temp.id(613)))), 'advancement_submitted'),
 -- p_team_ids (P3-5).
 ('team_ids null', pg_temp.set_manual(pg_temp.case_stage(1), 1, null, jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_ranking'),
 ('team_ids empty', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[]::uuid[], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_ranking'),
 ('team_ids two-dimensional', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[[a, c, b], [a, c, b]], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_ranking'),
 ('team_ids with null', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, null, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_ranking'),
 ('team_ids repeated', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, a, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_ranking'),
 ('team_ids missing a team', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_ranking'),
 ('team_ids too long', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b, dd], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_ranking'),
 ('team_ids from another group', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, dd], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_ranking'),
 ('team_ids 10000 long', pg_temp.set_manual(pg_temp.case_stage(1), 1, array(select a from generate_series(1, 10000)), jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_ranking'),
 -- p_basis shape (P3-5).
 ('basis null', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], null), 'invalid_ranking'),
 ('basis object', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_object('0', jsonb_build_array(a))), 'invalid_ranking'),
 ('basis flat', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(a, b, c)), 'invalid_ranking'),
 ('basis empty', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], '[]'), 'invalid_ranking'),
 ('basis empty block', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array(a), '[]'::jsonb, jsonb_build_array(b, c))), 'invalid_ranking'),
 ('basis three levels', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array(jsonb_build_array(a)), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_ranking'),
 ('basis number member', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array(1), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_ranking'),
 ('basis not a uuid', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array('x'), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_ranking'),
 ('basis braced uuid', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array('{' || a || '}'), jsonb_build_array(b), jsonb_build_array(c))), 'invalid_ranking'),
 ('basis repeated across blocks', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(a, b), jsonb_build_array(c))), 'invalid_ranking'),
 ('basis missing a team', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b))), 'invalid_ranking'),
 ('basis foreign team', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(dd))), 'invalid_ranking'),
 ('basis too many blocks', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c), jsonb_build_array(a))), 'invalid_ranking'),
 ('basis over 64 KiB', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array(a), jsonb_build_array(b), jsonb_build_array(c, repeat('x', 70000)))), 'invalid_ranking'),
 -- Well formed but not the automatic ranking now (P2-1).
 ('basis is not the automatic ranking', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array(b), jsonb_build_array(a), jsonb_build_array(c))), 'basis_mismatch'),
 ('basis merges a decided order', pg_temp.set_manual(pg_temp.case_stage(1), 1, array[a, c, b], jsonb_build_array(jsonb_build_array(a, b, c))), 'basis_mismatch'),
 ('basis splits a tie', pg_temp.set_manual(pg_temp.case_stage(1), 2, array[dd, e, f], jsonb_build_array(jsonb_build_array(dd), jsonb_build_array(e), jsonb_build_array(f))), 'basis_mismatch'),
 ('basis ignores the one-table record', pg_temp.set_manual(pg_temp.id(2301), 0, array[pg_temp.id(631), pg_temp.id(632), pg_temp.id(633)], jsonb_build_array(jsonb_build_array(pg_temp.id(631), pg_temp.id(632), pg_temp.id(633)))), 'basis_mismatch'),
 -- clear
 ('clear: stranger', pg_temp.clear_manual(pg_temp.case_stage(1), 1, null, 101, 2), 'not_found'),
 ('clear: stage of another tournament', pg_temp.clear_manual(pg_temp.id(2401), 0), 'not_found'),
 ('clear: stale revision', pg_temp.clear_manual(pg_temp.case_stage(1), 1, pg_temp.rev(101) - 1), 'stale_revision'),
 ('clear: revision marker set', pg_temp.clear_manual(pg_temp.case_stage(1), 1, null, 101, 1, pg_temp.id(101)::text), 'invalid_transaction_state'),
 ('clear: unpublished tournament', pg_temp.clear_manual(pg_temp.id(2501), 0, null, 103), 'not_published'),
 ('clear: single elimination', pg_temp.clear_manual(pg_temp.id(2001), 0), 'invalid_format'),
 ('clear: grouped, group 0', pg_temp.clear_manual(pg_temp.case_stage(1), 0), 'invalid_group'),
 ('clear: one table, group 1', pg_temp.clear_manual(pg_temp.case_stage(10), 1), 'invalid_group'),
 ('clear: advancement submitted', pg_temp.clear_manual(pg_temp.id(2101), 0), 'advancement_submitted')
) as v(label, got, want);
select is(got->>'status', want, '(5) refused: ' || label) from g4_refusals order by label;
select is((select count(*)::integer from g4_refusals where got - 'status' <> '{}'::jsonb), 0, '(5) a refusal carries only a status');
select is(pg_temp.state(), (select value from g4_snap where label = 'before'),
 '(5) after every refusal: no row written or removed, no revision changed');
-- A submitted stage keeps a row it had, and clear refuses it too.
set local session_replication_role = replica;
insert into public.stage_group_manual_rankings(tournament_id, stage_id, group_no, team_ids, basis, created_by, created_at)
values (pg_temp.id(101), pg_temp.id(2101), 0, array[pg_temp.id(612), pg_temp.id(611), pg_temp.id(613)],
  jsonb_build_array(jsonb_build_array(pg_temp.id(611)), jsonb_build_array(pg_temp.id(612)), jsonb_build_array(pg_temp.id(613))), pg_temp.id(1), now());
set local session_replication_role = origin;
select is(pg_temp.clear_manual(pg_temp.id(2101), 0)->>'status', 'advancement_submitted', '(5) clear refuses a submitted stage''s row');
select ok(exists(select 1 from public.stage_group_manual_rankings where stage_id = pg_temp.id(2101)), '(5) the row stays');
-- The submitted test is also "a later stage's match has started" (G2 freeze).
delete from public.stage_group_manual_rankings where stage_id = pg_temp.id(2101);
set local session_replication_role = replica;
delete from public.stage_entries where stage_id = pg_temp.id(2102);
set local session_replication_role = origin;
select is(pg_temp.set_manual(pg_temp.id(2101), 0, array[pg_temp.id(612), pg_temp.id(611), pg_temp.id(613)],
   jsonb_build_array(jsonb_build_array(pg_temp.id(611)), jsonb_build_array(pg_temp.id(612)), jsonb_build_array(pg_temp.id(613))))->>'status', 'ok',
 '(5) no later entries, no later match: set allowed');
set local session_replication_role = replica;
insert into public.matches(tournament_id, division_id, stage_id, match_key, round_no, group_no, team_a_id, team_b_id, court_no, status, actual_started_at)
values (pg_temp.id(101), pg_temp.id(610), pg_temp.id(2102), 'rr:g1:r1:m1', 1, 1, null, null, 1, 'playing', now());
set local session_replication_role = origin;
select is(pg_temp.clear_manual(pg_temp.id(2101), 0)->>'status', 'advancement_submitted', '(5) a started later match also freezes it');

-- == (6) P3-4: an invalid row is kept and applies again ========================
select is(pg_temp.set_manual(pg_temp.id(2201), 0, array[pg_temp.id(623), pg_temp.id(621), pg_temp.id(622)],
   jsonb_build_array(jsonb_build_array(pg_temp.id(621)), jsonb_build_array(pg_temp.id(622)), jsonb_build_array(pg_temp.id(623))))->>'status', 'ok',
 '(6) set 3, 1, 2 on a 1 > 2 > 3 table');
create function pg_temp.order_2201() returns uuid[] language sql as $$
 select array_agg((l->>'team_id')::uuid order by (l->>'rank')::integer)
 from jsonb_array_elements(private.score_stage_ranking_v1(pg_temp.id(2201), null, null, null, null, null)->'ranking') l;
$$;
select is(pg_temp.order_2201(), array[pg_temp.id(623), pg_temp.id(621), pg_temp.id(622)], '(6) manual order applies');
-- A pending correction (the correction RPCs rank with the would-be score):
-- 2 beats 1 -> automatic 2, 1, 3 != basis -> automatic, without any write.
select is((select array_agg((l->>'team_id')::uuid order by (l->>'rank')::integer)
   from jsonb_array_elements(private.score_stage_ranking_v1(pg_temp.id(2201),
     (select id from public.matches where stage_id = pg_temp.id(2201) and match_key = 'rr:g1:r1:m1'), 5, 13, null, 'done')->'ranking') l),
 array[pg_temp.id(622), pg_temp.id(621), pg_temp.id(623)], '(6) with a would-be correction that changes the automatic order: automatic order');
set local session_replication_role = replica;
update public.matches set score_a = 5, score_b = 13 where stage_id = pg_temp.id(2201) and match_key = 'rr:g1:r1:m1';
set local session_replication_role = origin;
select is(pg_temp.order_2201(), array[pg_temp.id(622), pg_temp.id(621), pg_temp.id(623)], '(6) score changed: automatic order, row kept');
select ok(exists(select 1 from public.stage_group_manual_rankings where stage_id = pg_temp.id(2201)), '(6) the invalid row is still stored');
set local session_replication_role = replica;
update public.matches set score_a = 13, score_b = 9 where stage_id = pg_temp.id(2201) and match_key = 'rr:g1:r1:m1';
set local session_replication_role = origin;
select is(pg_temp.order_2201(), array[pg_temp.id(623), pg_temp.id(621), pg_temp.id(622)],
 '(6) replayed to the same automatic order: the manual order applies again (documented P3-4)');
-- A score change that keeps the automatic order keeps the manual order.
set local session_replication_role = replica;
update public.matches set score_a = 13, score_b = 0 where stage_id = pg_temp.id(2201) and match_key = 'rr:g1:r1:m1';
set local session_replication_role = origin;
select is(pg_temp.order_2201(), array[pg_temp.id(623), pg_temp.id(621), pg_temp.id(622)], '(6) same automatic order: manual order stays');
-- A new team in the group (set differs) -> automatic.
set local session_replication_role = replica;
insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
values (pg_temp.id(101), pg_temp.id(620), pg_temp.id(2201), pg_temp.id(624), 1, 4);
set local session_replication_role = origin;
select is((pg_temp.order_2201())[1], pg_temp.id(621), '(6) team set changed: automatic order (621 first, not the manual 623)');
set local session_replication_role = replica;
delete from public.stage_entries where stage_id = pg_temp.id(2201) and team_id = pg_temp.id(624);
set local session_replication_role = origin;

-- == (7) Direct table access ==================================================
select pg_temp.request(1);
set local role authenticated;
select ok((select count(*) from public.stage_group_manual_rankings where tournament_id = pg_temp.id(101)) > 0, '(7) owner reads own rows');
select throws_ok($$insert into public.stage_group_manual_rankings(tournament_id, stage_id, group_no, team_ids, basis, created_by, created_at)
  values ('f4510000-0000-4000-8000-000000000101', 'f4510000-0000-4000-8000-000000002201', 9, '{f4510000-0000-4000-8000-000000000621}', '[["f4510000-0000-4000-8000-000000000621"]]', 'f4510000-0000-4000-8000-000000000001', now())$$,
 '42501', null, '(7) owner direct insert denied');
select throws_ok($$update public.stage_group_manual_rankings set group_no = 9$$, '42501', null, '(7) owner direct update denied');
select throws_ok($$delete from public.stage_group_manual_rankings$$, '42501', null, '(7) owner direct delete denied');
reset role;
select pg_temp.request(2);
set local role authenticated;
select is((select count(*)::integer from public.stage_group_manual_rankings), 0, '(7) non-owner reads no row');
reset role;
set local role anon;
select throws_ok($$select count(*) from public.stage_group_manual_rankings$$, '42501', null, '(7) anon cannot read the table');
select throws_ok($$select public.set_stage_group_manual_ranking_v1(null, null, null, null, null, null)$$, '42501', null, '(7) anon cannot execute set');
select throws_ok($$select public.clear_stage_group_manual_ranking_v1(null, null, null, null)$$, '42501', null, '(7) anon cannot execute clear');
reset role;

-- == (8) get_public_board_v1 ====================================================
select ok(pg_temp.board() ? 'group_manual_rankings', '(8) board has group_manual_rankings');
select is((select array_agg(distinct shape) from (select (select string_agg(k, ',' order by k) from jsonb_object_keys(e) k) shape
   from jsonb_array_elements(pg_temp.board()->'group_manual_rankings') e) s),
 array['basis,group_no,stage_id,team_ids'], '(8) element keys are exactly basis, group_no, stage_id, team_ids (no created_by)');
select is(pg_temp.board()->'group_manual_rankings',
 (select jsonb_agg(jsonb_build_object('stage_id', stage_id, 'group_no', group_no, 'team_ids', to_jsonb(team_ids), 'basis', basis)
   order by stage_id, group_no) from public.stage_group_manual_rankings where tournament_id = pg_temp.id(101)),
 '(8) values: every row of this tournament, ordered by stage_id, group_no');
set local session_replication_role = replica;
insert into public.stage_group_manual_rankings(tournament_id, stage_id, group_no, team_ids, basis, created_by, created_at)
values (pg_temp.id(102), pg_temp.id(2401), 0, array[pg_temp.id(701), pg_temp.id(702), pg_temp.id(703)],
  jsonb_build_array(jsonb_build_array(pg_temp.id(701)), jsonb_build_array(pg_temp.id(702)), jsonb_build_array(pg_temp.id(703))), pg_temp.id(1), now());
set local session_replication_role = origin;
select ok(pg_temp.board()::text !~ pg_temp.id(2401)::text, '(8) another tournament''s row is not on this board');
select is(jsonb_array_length(pg_temp.board('g4-manual-other')->'group_manual_rankings'), 1, '(8) it is on its own board');
select ok(pg_temp.board()::text !~ 'created_by', '(8) no created_by anywhere');
set local role anon;
select is(jsonb_array_length(public.get_public_board_v1('g4-manual-main')->'group_manual_rankings') > 0, true, '(8) anon reads it through the board');
reset role;

-- == (9) cancel_tournament removes the manual orders ===========================
select pg_temp.request(1);
set local role authenticated;
select is((select public.cancel_tournament(pg_temp.id(102), pg_temp.rev(102), 'G4 other')->>'ok'), 'true', '(9) cancel tournament 102');
reset role;
select is((select count(*)::integer from public.stage_group_manual_rankings where tournament_id = pg_temp.id(102)), 0,
 '(9) its manual orders are gone');
select ok((select count(*) from public.stage_group_manual_rankings where tournament_id = pg_temp.id(101)) > 0,
 '(9) another tournament keeps its own');

-- == (10) G4's helper copies agree with G2's on every fixture stage ===========
select is(private.stage_manual_ranking_submitted_v1(stage.id), private.stage_group_confirmation_submitted_v1(stage.id),
 '(10) submitted agrees with G2: ' || stage.name || ' ' || stage.id)
from public.stages stage where stage.tournament_id in (pg_temp.id(101), pg_temp.id(103)) and stage.format in ('round_robin', 'swiss')
order by stage.id;
select is(private.stage_manual_ranking_teams_v1(stage.id, counted.c, g), private.stage_group_confirmation_teams_v1(stage.id, counted.c, g),
 '(10) teams agree with G2: ' || stage.name || ' group ' || g)
from public.stages stage
cross join lateral (select private.stage_group_confirmation_group_count_v1(stage.format::text, stage.config) as c) counted
cross join lateral generate_series(0, 3) g
where stage.tournament_id in (pg_temp.id(101), pg_temp.id(103)) and stage.format in ('round_robin', 'swiss')
order by stage.id, g;

-- == (11) Accept the aligned basis for S1 and S2, reject the old shared rank ==
select is(pg_temp.set_manual(pg_temp.case_stage(n), 0, g.ids, d#>'{autoBasis,0,basis}')->>'status',
 'ok', '(11) accept the aligned automatic basis: ' || label)
from g4_cases
cross join lateral pg_temp.entry_groups(pg_temp.case_stage(n)) as g
where label like 'S1 %' or label like 'S2 %'
order by n;

-- The old website put the first two teams (A and B) in the same block.
select is(pg_temp.set_manual(pg_temp.case_stage(n), 0, g.ids,
   jsonb_build_array((basis->0) || (basis->1)) || (basis - 1 - 0))->>'status',
 'basis_mismatch', '(11) reject the old tied basis: ' || label)
from g4_cases
cross join lateral pg_temp.entry_groups(pg_temp.case_stage(n)) as g
cross join lateral (select d#>'{autoBasis,0,basis}' as basis) as auto
where label like 'S1 %' or label like 'S2 %'
order by n;

select * from finish();
rollback;
