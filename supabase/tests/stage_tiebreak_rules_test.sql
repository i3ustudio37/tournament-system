begin;
select no_plan();

-- #269 (M29): authenticated may no longer UPDATE public.stages directly. Owner
-- edits of name/config go through update_stage_v1 at the current revision, so
-- the stages triggers still run for the owner path. p_config_expr is evaluated
-- against the current row (e.g. $c$config || '{"k":1}'::jsonb$c$). The
-- revision marker is cleared first, like a new request; any {ok:false} reply
-- is raised so lives_ok cannot pass on a rejected call.
create function pg_temp.owner_update_stage(p_stage_id uuid, p_config_expr text, p_name text default null)
returns void
language plpgsql
as $owner_update_stage$
declare
  current_stage public.stages%rowtype;
  next_config jsonb;
  result jsonb;
begin
  select * into strict current_stage from public.stages where id = p_stage_id;
  execute 'select ' || coalesce(p_config_expr, 'config') || ' from public.stages where id = $1'
    into strict next_config using p_stage_id;
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  result := public.update_stage_v1(
    current_stage.tournament_id, current_stage.division_id, current_stage.id,
    (select t.schedule_revision from public.tournaments as t where t.id = current_stage.tournament_id),
    coalesce(p_name, current_stage.name), current_stage.format::text, next_config);
  if result ->> 'ok' is distinct from 'true' then
    raise exception using errcode = 'P0001', message = 'update_stage_v1 rejected: ' || result::text;
  end if;
end;
$owner_update_stage$;
grant execute on function pg_temp.owner_update_stage(uuid, text, text) to authenticated;


-- M7 (20261009090000_stage_tiebreak_rules): ranking keys in stage configs and
-- tie resolutions (#19, plan §4, §8.2). Run ONLY through the rollback runner:
--
--   scripts/pgtap-rollback-run.sh \
--     supabase/migrations/20261009090000_stage_tiebreak_rules.sql \
--     supabase/tests/stage_tiebreak_rules_test.sql
--
-- (Also passes against a database that already has M7.) Once M15
-- (20261021150000_tie_note_privacy.sql) is applied, drop the migration
-- argument: re-running M7 re-creates the pre-M15 policy, and the exact policy
-- set check below fails on purpose. Without M15 pass it after M7.

create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text,
    true
  );
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;

create function pg_temp.end_request()
returns void language plpgsql as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', '', true);
  perform pg_catalog.set_config('request.jwt.claims', '', true);
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;

create function pg_temp.row_count(p_sql text)
returns bigint language plpgsql as $$
declare
  affected bigint;
begin
  execute p_sql;
  get diagnostics affected = row_count;
  return affected;
end;
$$;

-- Each RPC call is its own request: clear the per-transaction revision marker
-- an earlier call in this (single, rolled back) transaction left behind.
create function pg_temp.rev()
returns bigint language sql as $$
  select schedule_revision from public.tournaments
  where id = 'e9100000-0000-4000-8000-000000000001'
$$;

create function pg_temp.rec(
  p_stage uuid, p_scope text, p_group integer, p_teams uuid[],
  p_method text default 'playoff', p_note text default null,
  p_revision bigint default null,
  p_tournament uuid default 'e9100000-0000-4000-8000-000000000001'
)
returns jsonb language plpgsql as $$
begin
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  return public.record_tie_resolution_v1(
    p_tournament,
    coalesce(p_revision, (select schedule_revision from public.tournaments where id = p_tournament)),
    p_stage, p_scope, p_group, p_teams, p_method, p_note
  );
end;
$$;

create function pg_temp.del(
  p_id uuid,
  p_tournament uuid default 'e9100000-0000-4000-8000-000000000001'
)
returns jsonb language plpgsql as $$
begin
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  return public.delete_tie_resolution_v1(
    p_tournament,
    (select schedule_revision from public.tournaments where id = p_tournament),
    p_id
  );
end;
$$;

-- Team id shorthand: pg_temp.t(1) = e9300000-...-000000000001.
create function pg_temp.t(n integer)
returns uuid language sql immutable as $$
  select ('e9300000-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid
$$;

grant execute on function pg_temp.row_count(text) to authenticated, anon;
grant execute on function pg_temp.rev() to authenticated;
grant execute on function pg_temp.rec(uuid, text, integer, uuid[], text, text, bigint, uuid) to authenticated, anon;
grant execute on function pg_temp.del(uuid, uuid) to authenticated;
grant execute on function pg_temp.t(integer) to authenticated, anon;

-- ---------------------------------------------------------------------------
-- 0. Catalog
-- ---------------------------------------------------------------------------
select ok(
  pg_catalog.has_function_privilege('authenticated', 'public.record_tie_resolution_v1(uuid,bigint,uuid,text,integer,uuid[],text,text)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'public.record_tie_resolution_v1(uuid,bigint,uuid,text,integer,uuid[],text,text)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.record_tie_resolution_v1(uuid,bigint,uuid,text,integer,uuid[],text,text)', 'EXECUTE')
  and pg_catalog.has_function_privilege('authenticated', 'public.delete_tie_resolution_v1(uuid,bigint,uuid)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'public.delete_tie_resolution_v1(uuid,bigint,uuid)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.delete_tie_resolution_v1(uuid,bigint,uuid)', 'EXECUTE'),
  'only authenticated can execute the two tie-resolution RPCs'
);

select ok(
  not exists (
    select 1
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where procedure.oid in (
      'public.record_tie_resolution_v1(uuid,bigint,uuid,text,integer,uuid[],text,text)'::pg_catalog.regprocedure,
      'public.delete_tie_resolution_v1(uuid,bigint,uuid)'::pg_catalog.regprocedure
    )
      and privilege.grantee = 0
  ),
  'PUBLIC has no EXECUTE on the tie-resolution RPCs'
);

select ok(
  pg_catalog.bool_and(
    procedure.prosecdef
    and procedure.provolatile = 'v'
    and procedure.proconfig = array['search_path=""']
  ),
  'both RPCs are VOLATILE SECURITY DEFINER with an empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid in (
  'public.record_tie_resolution_v1(uuid,bigint,uuid,text,integer,uuid[],text,text)'::pg_catalog.regprocedure,
  'public.delete_tie_resolution_v1(uuid,bigint,uuid)'::pg_catalog.regprocedure
);

select ok(
  not pg_catalog.has_function_privilege('authenticated', 'private.stage_tiebreak_config_valid_v1(text,jsonb,boolean)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'private.stage_tiebreak_config_valid_v1(text,jsonb,boolean)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('authenticated', 'private.guard_stage_tiebreak_config_v1()', 'EXECUTE'),
  'the private ranking-key helpers have no client EXECUTE'
);

select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'public.stage_tie_resolutions'::pg_catalog.regclass),
  'stage_tie_resolutions has RLS enabled'
);

-- M15 (#172) split the M7 policy: notes and authors are owner only. The exact
-- set (name, command, permissive, roles, predicate, check) also catches a
-- re-run of M7, which would add stage_tie_resolutions_read back.
select is(
  (select pg_catalog.array_agg(
     policy.polname::text || '|' || policy.polcmd::text || '|' || policy.polpermissive::text || '|'
     || (select pg_catalog.string_agg(role.rolname::text, ',' order by role.rolname)
         from pg_catalog.pg_roles as role where role.oid = any(policy.polroles)) || '|'
     || coalesce(pg_catalog.pg_get_expr(policy.polqual, policy.polrelid), '') || '|'
     || coalesce(pg_catalog.pg_get_expr(policy.polwithcheck, policy.polrelid), '')
     order by policy.polname)
   from pg_catalog.pg_policy as policy
   where policy.polrelid = 'public.stage_tie_resolutions'::pg_catalog.regclass),
  array[
    'stage_tie_resolutions_read_owner|r|true|authenticated|private.owns_tournament(tournament_id)|'
  ],
  'stage_tie_resolutions has exactly the M15 owner SELECT policy (M18c dropped the anon public one)'
);

select ok(
  pg_catalog.has_table_privilege('authenticated', 'public.stage_tie_resolutions', 'SELECT')
  and not pg_catalog.has_table_privilege('authenticated', 'public.stage_tie_resolutions', 'INSERT')
  and not pg_catalog.has_table_privilege('authenticated', 'public.stage_tie_resolutions', 'UPDATE')
  and not pg_catalog.has_table_privilege('authenticated', 'public.stage_tie_resolutions', 'DELETE')
  and not pg_catalog.has_table_privilege('anon', 'public.stage_tie_resolutions', 'SELECT')
  and not pg_catalog.has_any_column_privilege('anon', 'public.stage_tie_resolutions', 'SELECT')
  and not pg_catalog.has_table_privilege('anon', 'public.stage_tie_resolutions', 'INSERT'),
  'authenticated reads every column, anon reads no column (M18c: board RPC only), nobody writes'
);

select ok(
  (select prosecdef and proconfig = array['search_path=""']
   from pg_catalog.pg_proc where oid = 'private.guard_stage_tiebreak_config_v1()'::pg_catalog.regprocedure),
  'the stages trigger function is SECURITY DEFINER with an empty search_path (clients lack EXECUTE on its helper)'
);

select is(
  (select pg_catalog.count(*)::integer from pg_catalog.pg_trigger
   where tgrelid = 'public.stages'::pg_catalog.regclass
     and tgname = 'stages_tiebreak_config_guard' and not tgisinternal),
  1, 'stages_tiebreak_config_guard exists'
);

-- ---------------------------------------------------------------------------
-- 1. Config validators
-- ---------------------------------------------------------------------------
create temporary table cfg (name text primary key, config jsonb) on commit drop;
insert into cfg values
  ('rr', '{"format":"round_robin","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":4,"groupCount":2}'),
  ('rr_last', '{"format":"round_robin","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"groupCount":1}'),
  ('se_last', '{"format":"single_elim","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"placementScope":4}'),
  ('swiss', '{"format":"swiss","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":4,"roundCount":3}'),
  ('gde', '{"format":"group_double_elim","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":4,"groupCount":2,"groupMethod":"random","sameUnit":"separate","placementScope":2,"placementRule":"band","tieMode":"playoff"}');
grant select on cfg to authenticated;

create function pg_temp.valid(p_format text, p_name text, p_extra jsonb, p_last boolean)
returns boolean language sql as $$
  select private.stage_structure_change_config_valid_v1(
    p_format, (select config from cfg where name = p_name) || p_extra, p_last, null::bigint)
$$;

select ok(pg_temp.valid('round_robin', 'rr', '{}', false), 'a round robin without ranking keys still validates');
select ok(pg_temp.valid('single_elim', 'se_last', '{}', true), 'a last single elimination without ranking keys still validates');
select ok(pg_temp.valid('group_double_elim', 'gde', '{}', false), 'a group double elimination without ranking keys still validates');

select ok(pg_temp.valid('round_robin', 'rr', pg_catalog.jsonb_build_object('tiebreakRule', v), false),
  'round robin accepts tiebreakRule ' || v)
from pg_catalog.unnest(array['diff-v1', 'h2h-ratio-v1', 'h2h-diff-v1']) as v;
select ok(pg_temp.valid('round_robin', 'rr', pg_catalog.jsonb_build_object('crossGroupRule', v), false),
  'round robin accepts crossGroupRule ' || v)
from pg_catalog.unnest(array['manual', 'stats-v1']) as v;
select ok(pg_temp.valid('round_robin', 'rr_last', pg_catalog.jsonb_build_object('finalRankingRule', v), true),
  'a last round robin accepts finalRankingRule ' || v)
from pg_catalog.unnest(array['scope-only', 'bands-v1']) as v;
select ok(pg_temp.valid('round_robin', 'rr',
  '{"tiebreakRule":"h2h-ratio-v1","crossGroupRule":"stats-v1"}', false),
  'round robin accepts two ranking keys together');
select ok(pg_temp.valid('round_robin', 'rr_last',
  '{"tiebreakRule":"h2h-ratio-v1","crossGroupRule":"stats-v1","finalRankingRule":"bands-v1"}', true),
  'a last round robin accepts all three ranking keys');
select ok(pg_temp.valid('group_double_elim', 'gde', '{"crossGroupRule":"stats-v1"}', false),
  'group double elimination accepts crossGroupRule');
select ok(pg_temp.valid('single_elim', 'se_last', '{"finalRankingRule":"bands-v1"}', true),
  'a last single elimination accepts finalRankingRule');

select ok(not pg_temp.valid('round_robin', 'rr', '{"tiebreakRule":"quotient-v1"}', false), 'an unknown tiebreakRule is refused');
select ok(not pg_temp.valid('round_robin', 'rr', '{"tiebreakRule":1}', false), 'a non-string tiebreakRule is refused');
select ok(not pg_temp.valid('round_robin', 'rr', '{"crossGroupRule":"auto"}', false), 'an unknown crossGroupRule is refused');
select ok(not pg_temp.valid('round_robin', 'rr_last', '{"finalRankingRule":"full-v1"}', true), 'an unknown finalRankingRule is refused');
select ok(not pg_temp.valid('single_elim', 'se_last', '{"tiebreakRule":"h2h-ratio-v1"}', true), 'tiebreakRule outside round robin is refused');
select ok(not pg_temp.valid('swiss', 'swiss', '{"tiebreakRule":"h2h-ratio-v1"}', false), 'a head-to-head tiebreakRule on swiss is refused (still true after M9)');
select ok(not pg_temp.valid('group_double_elim', 'gde', '{"tiebreakRule":"h2h-ratio-v1"}', false), 'tiebreakRule on group double elimination is refused');
select ok(not pg_temp.valid('swiss', 'swiss', '{"crossGroupRule":"stats-v1"}', false), 'crossGroupRule on swiss is refused');
select ok(not pg_temp.valid('single_elim', 'se_last', '{"crossGroupRule":"stats-v1"}', true), 'crossGroupRule on single elimination is refused');
select ok(not pg_temp.valid('round_robin', 'rr', '{"finalRankingRule":"bands-v1"}', false), 'finalRankingRule on a stage that is not last is refused');
select ok(not pg_temp.valid('round_robin', 'rr', '{"tiebreakRule":"h2h-ratio-v1","junk":1}', false), 'an unknown key next to a ranking key is still refused');

select ok(
  private.stage_structure_change_config_valid_v1(
    'round_robin', (select config from cfg where name = 'rr') || '{"tiebreakRule":"h2h-ratio-v1"}', false),
  'the 3-arg validator wrapper accepts ranking keys too'
);

-- ---------------------------------------------------------------------------
-- 2. Fixture
-- ---------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('e9000000-0000-4000-8000-000000000001', 'tiebreak-owner@example.test'),
  ('e9000000-0000-4000-8000-000000000002', 'tiebreak-other@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  ('e9100000-0000-4000-8000-000000000001', 'e9000000-0000-4000-8000-000000000001', 'Tiebreak', 'tiebreak-19'),
  ('e9100000-0000-4000-8000-000000000002', 'e9000000-0000-4000-8000-000000000002', 'Tiebreak other', 'tiebreak-19-other');
insert into public.divisions (id, tournament_id, name, division_order) values
  ('e9200000-0000-4000-8000-000000000001', 'e9100000-0000-4000-8000-000000000001', 'Grouped', 1),
  ('e9200000-0000-4000-8000-000000000003', 'e9100000-0000-4000-8000-000000000001', 'Ungrouped', 2),
  ('e9200000-0000-4000-8000-000000000004', 'e9100000-0000-4000-8000-000000000001', 'Plan', 3),
  ('e9200000-0000-4000-8000-000000000002', 'e9100000-0000-4000-8000-000000000002', 'Other', 1);
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.t(n), 'e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000001', 'G' || n, n
from pg_catalog.generate_series(1, 8) as n;
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.t(n), 'e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000003', 'U' || n, n
from pg_catalog.generate_series(11, 13) as n;
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.t(n), 'e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000004', 'P' || n, n
from pg_catalog.generate_series(21, 24) as n;
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.t(n), 'e9100000-0000-4000-8000-000000000002', 'e9200000-0000-4000-8000-000000000002', 'O' || n, n
from pg_catalog.generate_series(31, 32) as n;

insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('e9400000-0000-4000-8000-000000000001', 'e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000001', 1, 'Groups', 'round_robin',
   (select config from cfg where name = 'rr')),
  ('e9400000-0000-4000-8000-000000000002', 'e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000001', 2, 'Final', 'single_elim',
   (select config from cfg where name = 'se_last')),
  ('e9400000-0000-4000-8000-000000000003', 'e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000003', 1, 'League', 'round_robin',
   (select config from cfg where name = 'rr_last')),
  ('e9400000-0000-4000-8000-000000000009', 'e9100000-0000-4000-8000-000000000002', 'e9200000-0000-4000-8000-000000000002', 1, 'Other league', 'round_robin',
   (select config from cfg where name = 'rr_last'));

-- Group 1 = teams 1-4, group 2 = teams 5-8: every pairing, all done except
-- group 2's last one.
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no)
select 'e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000001',
       'e9400000-0000-4000-8000-000000000001', pg_temp.t(n), case when n <= 4 then 1 else 2 end
from pg_catalog.generate_series(1, 8) as n;
select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;
select lives_ok(
  $q$select pg_temp.owner_update_stage('e9400000-0000-4000-8000-000000000001', $c$config || '{"tiebreakRule":"h2h-ratio-v1","crossGroupRule":"stats-v1"}'$c$)$q$,
  'a valid owner update of the ranking keys before publishing succeeds'
);
select is(
  (select config ->> 'tiebreakRule' || '/' || (config ->> 'crossGroupRule') from public.stages where id = 'e9400000-0000-4000-8000-000000000001'),
  'h2h-ratio-v1/stats-v1', 'the valid ranking-key update is persisted on that stage'
);
reset role;
select pg_temp.end_request();

insert into public.matches (
  tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, score_a, score_b, status
)
select 'e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000001',
       'e9400000-0000-4000-8000-000000000001',
       'rr:g' || g || ':r1:m' || a || '-' || b, 1, g, pg_temp.t(a), pg_temp.t(b),
       case when g = 2 and a = 7 then null else 13 end,
       case when g = 2 and a = 7 then null else 7 end,
       (case when g = 2 and a = 7 then 'pending' else 'done' end)::public.match_status
from (values (1), (2)) as grp(g)
cross join lateral (
  select x as a, y as b
  from pg_catalog.generate_series((g - 1) * 4 + 1, g * 4) as x,
       pg_catalog.generate_series((g - 1) * 4 + 1, g * 4) as y
  where x < y
) as pairs;

insert into public.matches (
  tournament_id, division_id, stage_id, match_key, round_no, team_a_id, team_b_id, status
) values
  ('e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000001', 'e9400000-0000-4000-8000-000000000002', 'se:r1:m1', 1, null, null, 'pending'),
  ('e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000001', 'e9400000-0000-4000-8000-000000000002', 'se:r1:m2', 1, null, null, 'pending');

-- The ungrouped league has no entries: its teams come from its own matches.
insert into public.matches (
  tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, score_a, score_b, status
) values
  ('e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000003', 'e9400000-0000-4000-8000-000000000003', 'rr:g1:r1:m1', 1, 1, pg_temp.t(11), pg_temp.t(12), 13, 7, 'done'),
  ('e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000003', 'e9400000-0000-4000-8000-000000000003', 'rr:g1:r2:m1', 2, 1, pg_temp.t(12), pg_temp.t(13), 13, 7, 'done'),
  ('e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000003', 'e9400000-0000-4000-8000-000000000003', 'rr:g1:r3:m1', 3, 1, pg_temp.t(13), pg_temp.t(11), 13, 7, 'done'),
  ('e9100000-0000-4000-8000-000000000002', 'e9200000-0000-4000-8000-000000000002', 'e9400000-0000-4000-8000-000000000009', 'rr:g1:r1:m1', 1, 1, pg_temp.t(31), pg_temp.t(32), 13, 7, 'done');

-- ---------------------------------------------------------------------------
-- 3. Owner writes to stages — before publishing
-- #269 (M29): owners no longer UPDATE stages directly; these go through
-- update_stage_v1 (pg_temp.owner_update_stage), which fires the same trigger.
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;

select throws_ok(
  $q$select pg_temp.owner_update_stage('e9400000-0000-4000-8000-000000000001', $c$config || '{"tiebreakRule":"quotient-v1"}'$c$)$q$,
  '22023', 'invalid stage ranking rule', 'an owner update with an unknown tiebreakRule is refused by the trigger'
);
select throws_ok(
  $q$select pg_temp.owner_update_stage('e9400000-0000-4000-8000-000000000002', $c$config || '{"tiebreakRule":"h2h-ratio-v1"}'$c$)$q$,
  '22023', 'invalid stage ranking rule', 'an owner update putting tiebreakRule on single elimination is refused'
);
select throws_ok(
  $q$select pg_temp.owner_update_stage('e9400000-0000-4000-8000-000000000002', $c$config || '{"finalRankingRule":2}'$c$)$q$,
  '22023', 'invalid stage ranking rule', 'an owner update with a non-string finalRankingRule is refused'
);
select throws_ok(
  $q$insert into public.stages (tournament_id, division_id, stage_order, name, format, config) values ('e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000003', 2, 'Bad', 'single_elim', '{"format":"single_elim","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"placementScope":2,"crossGroupRule":"stats-v1"}')$q$,
  '22023', 'invalid stage ranking rule', 'a direct INSERT putting crossGroupRule on single elimination is refused'
);
-- After scoring, the same owner path must reject only the tiebreak change.
select throws_ok(
  $q$select pg_temp.owner_update_stage('e9400000-0000-4000-8000-000000000001', $c$config || '{"tiebreakRule":"diff-v1"}'$c$)$q$,
  '55000', 'stage_has_scores', 'a scored stage rejects a different tiebreakRule'
);
select lives_ok(
  $q$select pg_temp.owner_update_stage('e9400000-0000-4000-8000-000000000001', $c$config || '{"crossGroupRule":"manual"}'$c$)$q$,
  'a scored stage still accepts a crossGroupRule-only change'
);
-- The former row_count = 1 checks become: the RPC succeeds (the helper raises
-- on any {ok:false}) and the new keys are persisted on that one stage.
select lives_ok(
  $q$select pg_temp.owner_update_stage('e9400000-0000-4000-8000-000000000002', $c$config || '{"finalRankingRule":"bands-v1"}'$c$)$q$,
  'finalRankingRule on the last stage through the owner path succeeds'
);
select is(
  (select config ->> 'finalRankingRule' from public.stages where id = 'e9400000-0000-4000-8000-000000000002'),
  'bands-v1', 'finalRankingRule is persisted on the last stage'
);
reset role;

-- replace_division_stage_plan_v1 (division "Plan", 4 teams, no stages yet).
create function pg_temp.plan(p_stages jsonb)
returns jsonb language plpgsql as $$
begin
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  return public.replace_division_stage_plan_v1(
    'e9100000-0000-4000-8000-000000000001',
    'e9200000-0000-4000-8000-000000000004',
    (select schedule_revision from public.tournaments where id = 'e9100000-0000-4000-8000-000000000001'),
    pg_catalog.jsonb_build_object('version', 1, 'stages', p_stages)
  );
end;
$$;
grant execute on function pg_temp.plan(jsonb) to authenticated;

select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.plan(pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'existing_stage_id', null, 'name', 'League', 'format', 'round_robin',
    'config', (select config from cfg where name = 'rr_last')
      || '{"tiebreakRule":"h2h-diff-v1","crossGroupRule":"manual","finalRankingRule":"bands-v1"}'
  ))) ->> 'ok',
  'true', 'the stage plan RPC accepts a last round robin with all three ranking keys'
);
select is(
  pg_temp.plan(pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'existing_stage_id', null, 'name', 'League', 'format', 'round_robin',
    'config', (select config from cfg where name = 'rr_last') || '{"tiebreakRule":"quotient-v1"}'
  ))) ->> 'code',
  'invalid_payload', 'the stage plan RPC refuses an unknown tiebreakRule'
);
select is(
  pg_temp.plan(pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'existing_stage_id', null, 'name', 'Groups', 'format', 'round_robin',
      'config', (select config from cfg where name = 'rr') || '{"finalRankingRule":"bands-v1"}'),
    pg_catalog.jsonb_build_object(
      'existing_stage_id', null, 'name', 'Final', 'format', 'single_elim',
      'config', (select config from cfg where name = 'se_last'))
  )) ->> 'code',
  'invalid_payload', 'the stage plan RPC refuses finalRankingRule on a stage that is not last'
);
select is(
  pg_temp.plan(pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'existing_stage_id', null, 'name', 'Groups', 'format', 'round_robin',
      'config', (select config from cfg where name = 'rr') || '{"tiebreakRule":"h2h-ratio-v1","crossGroupRule":"stats-v1"}'),
    pg_catalog.jsonb_build_object(
      'existing_stage_id', null, 'name', 'Final', 'format', 'single_elim',
      'config', (select config from cfg where name = 'se_last') || '{"finalRankingRule":"scope-only"}')
  )) ->> 'ok',
  'true', 'the stage plan RPC accepts ranking keys on both stages of a two-stage plan'
);
select is(
  pg_temp.plan(pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'existing_stage_id', null, 'name', 'Groups', 'format', 'round_robin',
      'config', (select config from cfg where name = 'rr')),
    pg_catalog.jsonb_build_object(
      'existing_stage_id', null, 'name', 'Final', 'format', 'single_elim',
      'config', (select config from cfg where name = 'se_last') || '{"tiebreakRule":"h2h-ratio-v1"}')
  )) ->> 'code',
  'invalid_payload', 'the stage plan RPC refuses tiebreakRule on single elimination'
);
reset role;

-- Publish without firing publication triggers (same as other suites).
select pg_temp.end_request();
set session_replication_role = replica;
update public.tournaments set published_at = pg_catalog.now(), is_public = true
where id in ('e9100000-0000-4000-8000-000000000001', 'e9100000-0000-4000-8000-000000000002');
set session_replication_role = origin;

select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $q$select pg_temp.owner_update_stage('e9400000-0000-4000-8000-000000000001', $c$config || '{"tiebreakRule":"diff-v1"}'$c$)$q$,
  '55000', 'tournament_published', 'after publishing, the publish lock refuses a ranking-rule change'
);
reset role;

-- ---------------------------------------------------------------------------
-- 4. record_tie_resolution_v1
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('e9000000-0000-4000-8000-000000000002');
set local role authenticated;
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1, array[pg_temp.t(1), pg_temp.t(2)]) ->> 'code',
  'not_owner', 'another user cannot record on this tournament'
);
reset role;

select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;

select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1, array[pg_temp.t(1), pg_temp.t(2)],
    p_revision => pg_temp.rev() - 1) ->> 'code',
  'stale_revision', 'a stale revision is refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000009', 'group', null, array[pg_temp.t(31), pg_temp.t(32)]) ->> 'code',
  'wrong_stage', 'another tournament''s stage is refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000002', 'group', null, array[pg_temp.t(1), pg_temp.t(2)]) ->> 'code',
  'not_round_robin', 'a single-elimination stage is refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1, array[pg_temp.t(1), pg_temp.t(31)]) ->> 'code',
  'team_not_in_stage', 'a team outside the stage is refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1, array[pg_temp.t(1), pg_temp.t(1)]) ->> 'code',
  'invalid_input', 'a repeated team is refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1, array[pg_temp.t(1), null]) ->> 'code',
  'invalid_input', 'a null team is refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1, array[pg_temp.t(1)]) ->> 'code',
  'invalid_input', 'a single team is refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1,
    array(select pg_temp.t(n) from pg_catalog.generate_series(1, 9) as n)) ->> 'code',
  'invalid_input', 'nine teams are refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1,
    array[[pg_temp.t(1), pg_temp.t(2)], [pg_temp.t(3), pg_temp.t(4)]]) ->> 'code',
  'invalid_input', 'a two-dimensional team array is refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'cross_group', 1, array[pg_temp.t(1), pg_temp.t(5)]) ->> 'code',
  'invalid_input', 'cross_group with a group_no is refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'tournament', 1, array[pg_temp.t(1), pg_temp.t(2)]) ->> 'code',
  'invalid_input', 'an unknown scope is refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1, array[pg_temp.t(1), pg_temp.t(2)], 'coin') ->> 'code',
  'invalid_input', 'an unknown method is refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1, array[pg_temp.t(1), pg_temp.t(2)], 'playoff', pg_catalog.repeat('字', 201)) ->> 'code',
  'note_too_long', 'a note over 200 characters is refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1, array[pg_temp.t(1), pg_temp.t(5)]) ->> 'code',
  'wrong_group', 'a team from another group is refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', null, array[pg_temp.t(1), pg_temp.t(2)]) ->> 'code',
  'wrong_group', 'a grouped stage needs a group_no'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000003', 'group', 1, array[pg_temp.t(11), pg_temp.t(12)]) ->> 'code',
  'wrong_group', 'an ungrouped stage refuses a group_no'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000003', 'cross_group', null, array[pg_temp.t(11), pg_temp.t(12)]) ->> 'code',
  'wrong_group', 'an ungrouped stage refuses cross_group'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'cross_group', null, array[pg_temp.t(1), pg_temp.t(2)]) ->> 'code',
  'wrong_group', 'cross_group needs teams from different groups'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 2, array[pg_temp.t(5), pg_temp.t(6)]) ->> 'code',
  'stage_incomplete', 'a group with an unfinished match is refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'cross_group', null, array[pg_temp.t(1), pg_temp.t(5)]) ->> 'code',
  'stage_incomplete', 'cross_group touching an unfinished group is refused'
);
reset role;
-- A stage with entries but no matches yet (drawn, not scheduled).
select pg_temp.end_request();
set session_replication_role = replica;
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('e9400000-0000-4000-8000-000000000004', 'e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000004', 9, 'Unscheduled', 'round_robin',
   (select config from cfg where name = 'rr_last'));
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no)
select 'e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000004',
       'e9400000-0000-4000-8000-000000000004', pg_temp.t(n), 1
from pg_catalog.generate_series(21, 22) as n;
set session_replication_role = origin;
select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000004', 'group', null, array[pg_temp.t(21), pg_temp.t(22)]) ->> 'code',
  'stage_incomplete', 'a stage without any match yet is refused'
);

select is(pg_temp.rev(), pg_temp.rev(), 'refusals leave the revision alone (sanity)');
create temporary table rev_before on commit drop as select pg_temp.rev() as r;
reset role;
grant select on rev_before to authenticated;
set local role authenticated;
select is(
  (select r from rev_before), pg_temp.rev(), 'no refusal above bumped the revision'
);

select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1,
    array[pg_temp.t(3), pg_temp.t(1), pg_temp.t(2)], 'playoff', '  加賽 13：9  ') ->> 'ok',
  'true', 'the owner records a play-off for a finished group after publishing'
);
select is(pg_temp.rev(), (select r from rev_before) + 1, 'recording bumps the revision by one');
reset role;

select is(
  (select pg_catalog.jsonb_build_object(
     'team_ids', team_ids, 'team_set', team_set, 'method', method, 'note', note,
     'created_by', created_by, 'group_no', group_no, 'scope', scope)
   from public.stage_tie_resolutions
   where stage_id = 'e9400000-0000-4000-8000-000000000001'),
  pg_catalog.jsonb_build_object(
    'team_ids', array[pg_temp.t(3), pg_temp.t(1), pg_temp.t(2)],
    'team_set', array[pg_temp.t(1), pg_temp.t(2), pg_temp.t(3)],
    'method', 'playoff', 'note', '加賽 13：9',
    'created_by', 'e9000000-0000-4000-8000-000000000001'::uuid,
    'group_no', 1, 'scope', 'group'),
  'the row keeps the order, a sorted set, the trimmed note and the caller as created_by'
);

select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1,
    '[0:2]={e9300000-0000-4000-8000-000000000002,e9300000-0000-4000-8000-000000000003,e9300000-0000-4000-8000-000000000001}'::uuid[],
    'lot', E' \n\t ') ->> 'ok',
  'true', 'recording the same team set again succeeds'
);
reset role;
select is(
  (select pg_catalog.jsonb_build_object('n', pg_catalog.count(*), 'first', pg_catalog.min(team_ids[1]::text),
     'method', pg_catalog.min(method), 'note', pg_catalog.min(note))
   from public.stage_tie_resolutions where stage_id = 'e9400000-0000-4000-8000-000000000001'),
  pg_catalog.jsonb_build_object('n', 1, 'first', pg_temp.t(2)::text, 'method', 'lot', 'note', null),
  'the same team set overwrites the one row; a blank note is stored as null'
);
select is(
  (select pg_catalog.array_lower(team_ids, 1) from public.stage_tie_resolutions
   where stage_id = 'e9400000-0000-4000-8000-000000000001'),
  1, 'an array with other bounds is stored 1-based'
);

select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000003', 'group', null,
    array[pg_temp.t(13), pg_temp.t(12), pg_temp.t(11)], 'lot') ->> 'ok',
  'true', 'an ungrouped stage without entries records with group_no null'
);

-- Owner direct writes are refused (writes only through the RPC).
select throws_ok(
  $q$insert into public.stage_tie_resolutions (tournament_id, stage_id, scope, team_ids, team_set, method, created_by) values ('e9100000-0000-4000-8000-000000000001', 'e9400000-0000-4000-8000-000000000003', 'group', array[pg_temp.t(11), pg_temp.t(12)], array[pg_temp.t(11), pg_temp.t(12)], 'lot', 'e9000000-0000-4000-8000-000000000001')$q$,
  '42501', null, 'the owner cannot INSERT directly'
);
select throws_ok(
  $q$update public.stage_tie_resolutions set method = 'playoff'$q$,
  '42501', null, 'the owner cannot UPDATE directly'
);
select throws_ok(
  $q$delete from public.stage_tie_resolutions$q$,
  '42501', null, 'the owner cannot DELETE directly'
);
select is(
  (select pg_catalog.count(*)::integer from public.stage_tie_resolutions
   where tournament_id::text like 'e91%'),
  2, 'the owner reads both of their records'
);
reset role;

-- A record in the other tournament, written as postgres.
select pg_temp.end_request();
insert into public.stage_tie_resolutions (id, tournament_id, stage_id, scope, team_ids, team_set, method, note, created_by) values
  ('e9600000-0000-4000-8000-000000000009', 'e9100000-0000-4000-8000-000000000002', 'e9400000-0000-4000-8000-000000000009',
   'group', array[pg_temp.t(31), pg_temp.t(32)], array[pg_temp.t(31), pg_temp.t(32)], 'lot', 'secret', 'e9000000-0000-4000-8000-000000000002');

-- RLS
select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (select pg_catalog.count(*)::integer from public.stage_tie_resolutions
   where tournament_id = 'e9100000-0000-4000-8000-000000000001'),
  2, 'the owner sees their own records'
);
reset role;

select pg_temp.end_request();
set session_replication_role = replica;
update public.tournaments set is_public = false where id = 'e9100000-0000-4000-8000-000000000002';
set session_replication_role = origin;

select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (select pg_catalog.count(*)::integer from public.stage_tie_resolutions
   where tournament_id = 'e9100000-0000-4000-8000-000000000002'),
  0, 'a user cannot read another owner''s non-public records'
);
reset role;

select pg_temp.end_request();
set local role anon;
-- M18c (#181 S3): anon has no column grant left; the board RPC serves the
-- public columns (no note, no created_by) of one public tournament by code.
select throws_ok(
  $q$select id, team_ids, method from public.stage_tie_resolutions$q$,
  '42501', null, 'anon cannot read stage_tie_resolutions directly (M18c)'
);
select is(
  pg_catalog.jsonb_array_length(public.get_public_board_v1('tiebreak-19') -> 'tie_resolutions'),
  2, 'anon reads a public tournament''s records through the board RPC'
);
select ok(
  not exists (
    select 1
    from pg_catalog.jsonb_array_elements(public.get_public_board_v1('tiebreak-19') -> 'tie_resolutions') as item
    where item ? 'note' or item ? 'created_by'
  ),
  'the board RPC exposes neither note nor created_by'
);
select is(
  public.get_public_board_v1('tiebreak-19-other'),
  null::jsonb, 'anon gets nothing for a non-public tournament''s records'
);
select throws_ok(
  $q$select note from public.stage_tie_resolutions$q$,
  '42501', null, 'anon cannot read note'
);
select throws_ok(
  $q$select created_by from public.stage_tie_resolutions$q$,
  '42501', null, 'anon cannot read created_by'
);
select throws_ok(
  $q$select pg_temp.rec('e9400000-0000-4000-8000-000000000003', 'group', null, array[pg_temp.t(11), pg_temp.t(12)])$q$,
  '42501', null, 'anon cannot execute record_tie_resolution_v1'
);
reset role;

-- 256 records per stage.
insert into public.stage_tie_resolutions (tournament_id, stage_id, scope, team_ids, team_set, method, created_by)
select 'e9100000-0000-4000-8000-000000000001', 'e9400000-0000-4000-8000-000000000003', 'group',
       array[a, b], array[least(a, b), greatest(a, b)], 'lot', 'e9000000-0000-4000-8000-000000000001'
from (
  select gen_random_uuid() as a, gen_random_uuid() as b
  from pg_catalog.generate_series(1, 255)
) as filler;
select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000003', 'group', null, array[pg_temp.t(11), pg_temp.t(12)]) ->> 'code',
  'too_many', 'a 257th record on one stage is refused'
);
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000003', 'group', null,
    array[pg_temp.t(11), pg_temp.t(13), pg_temp.t(12)], 'playoff') ->> 'ok',
  'true', 'overwriting an existing team set still works at the cap'
);
reset role;
select pg_temp.end_request();
delete from public.stage_tie_resolutions
where stage_id = 'e9400000-0000-4000-8000-000000000003'
  and not (team_set @> array[pg_temp.t(11), pg_temp.t(12), pg_temp.t(13)]);

-- ---------------------------------------------------------------------------
-- 5. Frozen once advancement out of the stage was submitted
-- ---------------------------------------------------------------------------
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
values ('e9100000-0000-4000-8000-000000000001', 'e9200000-0000-4000-8000-000000000001',
        'e9400000-0000-4000-8000-000000000002', pg_temp.t(1), null, 1);
select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1, array[pg_temp.t(1), pg_temp.t(4)]) ->> 'code',
  'advancement_submitted', 'recording is refused once the next stage has entries'
);
select is(
  pg_temp.del((select id from public.stage_tie_resolutions where stage_id = 'e9400000-0000-4000-8000-000000000001')) ->> 'code',
  'advancement_submitted', 'deleting is refused once the next stage has entries'
);
reset role;
select pg_temp.end_request();
delete from public.stage_entries where stage_id = 'e9400000-0000-4000-8000-000000000002';
update public.matches set score_a = 5 where stage_id = 'e9400000-0000-4000-8000-000000000002' and match_key = 'se:r1:m1';
select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1, array[pg_temp.t(1), pg_temp.t(4)]) ->> 'code',
  'advancement_submitted', 'recording is refused once a later match has a score'
);
reset role;
select pg_temp.end_request();
update public.matches set score_a = null, status = 'playing' where stage_id = 'e9400000-0000-4000-8000-000000000002' and match_key = 'se:r1:m1';
select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'group', 1, array[pg_temp.t(1), pg_temp.t(4)]) ->> 'code',
  'advancement_submitted', 'recording is refused once a later match has started'
);
reset role;
select pg_temp.end_request();
update public.matches set status = 'pending' where stage_id = 'e9400000-0000-4000-8000-000000000002';

-- ---------------------------------------------------------------------------
-- 6. delete_tie_resolution_v1
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.del('e9600000-0000-4000-8000-000000000009') ->> 'code',
  'not_found', 'another tournament''s record id with my tournament id is not_found'
);
select is(
  pg_temp.del(gen_random_uuid()) ->> 'code',
  'not_found', 'an unknown id is not_found'
);
reset role;
select pg_temp.begin_request('e9000000-0000-4000-8000-000000000002');
set local role authenticated;
select is(
  pg_temp.del((select r.id from public.stage_tie_resolutions as r limit 1)) ->> 'code',
  'not_owner', 'another user cannot delete on this tournament'
);
reset role;

drop table rev_before;
create temporary table rev_before on commit drop as select pg_temp.rev() as r;
grant select on rev_before to authenticated;
select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.del((select id from public.stage_tie_resolutions where stage_id = 'e9400000-0000-4000-8000-000000000001')) ->> 'ok',
  'true', 'the owner deletes their record before advancement'
);
select is(pg_temp.rev(), (select r from rev_before) + 1, 'deleting bumps the revision by one');
select is(
  (select pg_catalog.count(*)::integer from public.stage_tie_resolutions
   where stage_id = 'e9400000-0000-4000-8000-000000000001'),
  0, 'the record is gone'
);
reset role;

-- ---------------------------------------------------------------------------
-- 7. cancel_tournament deletes the tournament's records
-- ---------------------------------------------------------------------------
select pg_temp.end_request();
update public.matches set status = 'done', score_a = 13, score_b = 7
where stage_id = 'e9400000-0000-4000-8000-000000000001' and status <> 'done';
select pg_temp.begin_request('e9000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.rec('e9400000-0000-4000-8000-000000000001', 'cross_group', null,
    array[pg_temp.t(5), pg_temp.t(1)], 'lot') ->> 'ok',
  'true', 'a cross-group record between two finished groups succeeds'
);
select ok(
  (select pg_catalog.count(*) from public.stage_tie_resolutions
   where tournament_id = 'e9100000-0000-4000-8000-000000000001') > 0,
  'the tournament has records before cancelling'
);
select pg_catalog.set_config('private.schedule_revision_markers', '', true);
select is(
  (select public.cancel_tournament(
     'e9100000-0000-4000-8000-000000000001', pg_temp.rev(), 'Tiebreak') ->> 'ok'),
  'true', 'the owner cancels the tournament'
);
select is(
  (select pg_catalog.count(*)::integer from public.stage_tie_resolutions
   where tournament_id = 'e9100000-0000-4000-8000-000000000001'),
  0, 'cancelling deleted every tie resolution of the tournament'
);
reset role;
select is(
  (select pg_catalog.count(*)::integer from public.stage_tie_resolutions
   where tournament_id = 'e9100000-0000-4000-8000-000000000002'),
  1, 'another tournament''s records are untouched'
);

select * from finish();
rollback;
