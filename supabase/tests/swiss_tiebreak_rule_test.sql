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


-- M9 (20261011090000_swiss_tiebreak_rule): Swiss ranking rules in
-- stages.config.tiebreakRule and tie resolutions on Swiss stages (#67, plan
-- §4, §8.2). Run ONLY through the rollback runner, with the generated case
-- fragment in front:
--
--   scripts/pgtap-rollback-run.sh \
--     supabase/test-fixtures/swiss_tiebreak_rule_cases.sql \
--     supabase/tests/swiss_tiebreak_rule_test.sql
--
-- Run against the schema with W1 applied.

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

create function pg_temp.rev()
returns bigint language sql as $$
  select schedule_revision from public.tournaments
  where id = 'f6710000-0000-4000-8000-000000000001'
$$;

create function pg_temp.rec(
  p_stage uuid, p_scope text, p_group integer, p_teams uuid[],
  p_method text default 'playoff'
)
returns jsonb language plpgsql as $$
begin
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  return public.record_tie_resolution_v1(
    'f6710000-0000-4000-8000-000000000001',
    (select schedule_revision from public.tournaments where id = 'f6710000-0000-4000-8000-000000000001'),
    p_stage, p_scope, p_group, p_teams, p_method, null
  );
end;
$$;

-- Team id shorthand: pg_temp.t(1) = f6730000-...-000000000001.
create function pg_temp.t(n integer)
returns uuid language sql immutable as $$
  select ('f6730000-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid
$$;

-- Stage id shorthand: pg_temp.s(1) = f6740000-...-000000000001.
create function pg_temp.s(n integer)
returns uuid language sql immutable as $$
  select ('f6740000-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid
$$;

-- Division id shorthand.
create function pg_temp.d(n integer)
returns uuid language sql immutable as $$
  select ('f6720000-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid
$$;

grant execute on function pg_temp.row_count(text) to authenticated, anon;
grant execute on function pg_temp.rev() to authenticated;
grant execute on function pg_temp.rec(uuid, text, integer, uuid[], text) to authenticated, anon;
grant execute on function pg_temp.t(integer) to authenticated, anon;
grant execute on function pg_temp.s(integer) to authenticated, anon;
grant execute on function pg_temp.d(integer) to authenticated, anon;

-- ---------------------------------------------------------------------------
-- 0. Catalog
-- ---------------------------------------------------------------------------
select is(
  (select pg_catalog.count(*)::integer from pg_catalog.pg_proc as procedure
   join pg_catalog.pg_namespace as namespace on namespace.oid = procedure.pronamespace
   where namespace.nspname = 'private' and procedure.proname = 'stage_tiebreak_config_valid_v1'),
  1, 'the config validator has exactly one overload'
);
select is(
  (select pg_catalog.count(*)::integer from pg_catalog.pg_proc as procedure
   join pg_catalog.pg_namespace as namespace on namespace.oid = procedure.pronamespace
   where namespace.nspname = 'public' and procedure.proname = 'record_tie_resolution_v1'),
  1, 'record_tie_resolution_v1 has exactly one overload'
);
select ok(
  (select not prosecdef and provolatile = 'i' and proconfig = array['search_path=""']
   from pg_catalog.pg_proc
   where oid = 'private.stage_tiebreak_config_valid_v1(text,jsonb,boolean)'::pg_catalog.regprocedure),
  'the config validator stays IMMUTABLE, not SECURITY DEFINER, with an empty search_path'
);
select ok(
  (select prosecdef and provolatile = 'v' and proconfig = array['search_path=""']
   from pg_catalog.pg_proc
   where oid = 'public.record_tie_resolution_v1(uuid,bigint,uuid,text,integer,uuid[],text,text)'::pg_catalog.regprocedure),
  'record_tie_resolution_v1 stays VOLATILE SECURITY DEFINER with an empty search_path'
);
select ok(
  not pg_catalog.has_function_privilege('authenticated', 'private.stage_tiebreak_config_valid_v1(text,jsonb,boolean)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'private.stage_tiebreak_config_valid_v1(text,jsonb,boolean)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'private.stage_tiebreak_config_valid_v1(text,jsonb,boolean)', 'EXECUTE'),
  'no client role can execute the config validator'
);
select ok(
  pg_catalog.has_function_privilege('authenticated', 'public.record_tie_resolution_v1(uuid,bigint,uuid,text,integer,uuid[],text,text)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'public.record_tie_resolution_v1(uuid,bigint,uuid,text,integer,uuid[],text,text)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.record_tie_resolution_v1(uuid,bigint,uuid,text,integer,uuid[],text,text)', 'EXECUTE'),
  'only authenticated can execute record_tie_resolution_v1'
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
      'private.stage_tiebreak_config_valid_v1(text,jsonb,boolean)'::pg_catalog.regprocedure
    )
      and privilege.grantee = 0
  ),
  'PUBLIC has no EXECUTE on either function'
);

-- ---------------------------------------------------------------------------
-- 1. Config validator: the case table shared with swiss-ranking.ts
-- ---------------------------------------------------------------------------
select is(
  private.stage_tiebreak_config_valid_v1('swiss', pg_catalog.jsonb_build_object('tiebreakRule', c.value), null),
  c.valid,
  'swiss tiebreakRule case: ' || c.label
)
from swiss_rule_cases as c;

select ok(
  (select pg_catalog.count(*) from swiss_rule_cases) >= 20,
  'the shared case table is loaded'
);
select ok(
  private.stage_tiebreak_config_valid_v1('swiss', '{"tiebreakRule":"diff-v1"}', null),
  'swiss accepts diff-v1'
);
select ok(
  private.stage_tiebreak_config_valid_v1('swiss', '{}', null),
  'swiss without the key is valid'
);
select ok(
  not private.stage_tiebreak_config_valid_v1('swiss', '{"tiebreakRule":"h2h-ratio-v1"}', null),
  'swiss refuses a head-to-head rule'
);
select ok(
  not private.stage_tiebreak_config_valid_v1('swiss', '{"tiebreakRule":1}', null),
  'swiss refuses a non-string tiebreakRule'
);
select ok(
  not private.stage_tiebreak_config_valid_v1('swiss', '{"tiebreakRule":["swiss-v1:ow;self=zero;opp=full"]}', null),
  'swiss refuses an array tiebreakRule'
);
select ok(
  not private.stage_tiebreak_config_valid_v1('round_robin', '{"tiebreakRule":"swiss-v1:ow.pd.pf.h2h;self=zero;opp=full"}', null),
  'round robin refuses a swiss-v1 string'
);
select ok(
  private.stage_tiebreak_config_valid_v1('round_robin', pg_catalog.jsonb_build_object('tiebreakRule', v), null),
  'round robin still accepts ' || v
)
from pg_catalog.unnest(array['diff-v1', 'h2h-ratio-v1', 'h2h-diff-v1']) as v;
select ok(
  not private.stage_tiebreak_config_valid_v1(f, '{"tiebreakRule":"diff-v1"}', null),
  f || ' still refuses tiebreakRule'
)
from pg_catalog.unnest(array['single_elim', 'double_elim', 'group_double_elim']) as f;
select ok(
  not private.stage_tiebreak_config_valid_v1(null, '{"tiebreakRule":"diff-v1"}', null),
  'an unknown format refuses tiebreakRule'
);

-- Through the structure validator change_stage_structure uses.
create temporary table cfg (name text primary key, config jsonb) on commit drop;
insert into cfg values
  ('swiss', '{"format":"swiss","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"roundCount":3}'),
  ('swiss2', '{"format":"swiss","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"roundCount":2}'),
  ('se_last', '{"format":"single_elim","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"placementScope":2}');
grant select on cfg to authenticated;

select ok(
  private.stage_structure_change_config_valid_v1(
    'swiss', (select config from cfg where name = 'swiss') || '{"tiebreakRule":"swiss-v1:owc1.ow.bow.h2h;self=virtual;opp=half"}',
    true, null::bigint),
  'the structure validator accepts a swiss-v1 rule on a Swiss stage'
);
select ok(
  not private.stage_structure_change_config_valid_v1(
    'swiss', (select config from cfg where name = 'swiss') || '{"tiebreakRule":"swiss-v1:ow.ow;self=zero;opp=full"}',
    true, null::bigint),
  'the structure validator refuses a repeated criterion'
);
select ok(
  not private.stage_structure_change_config_valid_v1(
    'swiss', (select config from cfg where name = 'swiss') || '{"tiebreakRule":"swiss-v1:ow;self=zero;opp=full","junk":1}',
    true, null::bigint),
  'the structure validator still refuses an unknown key next to tiebreakRule'
);

-- ---------------------------------------------------------------------------
-- 2. Fixture
-- ---------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('f6700000-0000-4000-8000-000000000001', 'swiss-tiebreak-owner@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  ('f6710000-0000-4000-8000-000000000001', 'f6700000-0000-4000-8000-000000000001', 'Swiss tiebreak', 'swiss-tiebreak-67');
insert into public.divisions (id, tournament_id, name, division_order)
select pg_temp.d(n), 'f6710000-0000-4000-8000-000000000001', 'D' || n, n
from pg_catalog.generate_series(1, 6) as n;

-- Division n holds teams n*10+1 .. n*10+k.
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.t(dv * 10 + k), 'f6710000-0000-4000-8000-000000000001', pg_temp.d(dv), 'T' || (dv * 10 + k), dv * 10 + k
from (values (1, 6), (2, 5), (3, 4), (4, 4), (5, 2), (6, 4)) as sizes(dv, size)
cross join lateral pg_catalog.generate_series(1, size) as k;

set session_replication_role = replica;
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  -- 1: six teams, three rounds, all done.
  (pg_temp.s(1), 'f6710000-0000-4000-8000-000000000001', pg_temp.d(1), 1, 'Six', 'swiss',
   (select config from cfg where name = 'swiss') || '{"tiebreakRule":"swiss-v1:ow.pd.pf.h2h;self=zero;opp=full"}'),
  -- 2: five teams, three rounds, a pending bye row every round.
  (pg_temp.s(2), 'f6710000-0000-4000-8000-000000000001', pg_temp.d(2), 1, 'Five', 'swiss',
   (select config from cfg where name = 'swiss') || '{"tiebreakRule":"swiss-v1:owc1.ow.bow.h2h;self=virtual;opp=half"}'),
  -- 3: round 1 done, rounds 2 and 3 only reserved slots.
  (pg_temp.s(3), 'f6710000-0000-4000-8000-000000000001', pg_temp.d(3), 1, 'Reserved', 'swiss',
   (select config from cfg where name = 'swiss')),
  -- 4: two rounds; round 2 has one done match and one reserved slot left.
  (pg_temp.s(4), 'f6710000-0000-4000-8000-000000000001', pg_temp.d(4), 1, 'Half reserved', 'swiss',
   (select config from cfg where name = 'swiss2')),
  -- 5: roundCount unreadable.
  (pg_temp.s(5), 'f6710000-0000-4000-8000-000000000001', pg_temp.d(5), 1, 'Bad count', 'swiss',
   (select config from cfg where name = 'swiss') || '{"roundCount":"three"}'),
  (pg_temp.s(6), 'f6710000-0000-4000-8000-000000000001', pg_temp.d(5), 2, 'Final', 'single_elim',
   (select config from cfg where name = 'se_last')),
  -- 7: no key, for the direct-write path.
  (pg_temp.s(7), 'f6710000-0000-4000-8000-000000000001', pg_temp.d(6), 1, 'Plain', 'swiss',
   (select config from cfg where name = 'swiss'));

create function pg_temp.m(
  p_stage integer, p_division integer, p_round integer, p_no integer,
  p_a integer, p_b integer, p_score_a integer default null, p_score_b integer default null,
  p_court integer default null, p_at timestamptz default null
)
returns void language sql as $$
  insert into public.matches (
    tournament_id, division_id, stage_id, match_key, round_no, match_no,
    team_a_id, team_b_id, score_a, score_b, status, court_no, scheduled_at
  ) values (
    'f6710000-0000-4000-8000-000000000001', pg_temp.d(p_division), pg_temp.s(p_stage),
    'swiss:r' || p_round || ':m' || p_no, p_round,
    -- Match numbers are unique across the tournament.
    p_stage * 100 + p_round * 10 + p_no,
    case when p_a is null then null else pg_temp.t(p_a) end,
    case when p_b is null then null else pg_temp.t(p_b) end,
    p_score_a, p_score_b,
    (case when p_score_a is null then 'pending' else 'done' end)::public.match_status,
    p_court, p_at
  )
$$;

-- Stage 1: the plan §2.4 schedule (A..F = 11..16).
select pg_temp.m(1, 1, 1, 1, 11, 12, 13, 11, 1, '2026-10-11 09:00+08');
select pg_temp.m(1, 1, 1, 2, 13, 14, 13, 3, 2, '2026-10-11 09:00+08');
select pg_temp.m(1, 1, 1, 3, 15, 16, 13, 10, 3, '2026-10-11 09:00+08');
select pg_temp.m(1, 1, 2, 1, 11, 15, 13, 12, 1, '2026-10-11 10:00+08');
select pg_temp.m(1, 1, 2, 2, 13, 16, 13, 1, 2, '2026-10-11 10:00+08');
select pg_temp.m(1, 1, 2, 3, 12, 14, 13, 11, 3, '2026-10-11 10:00+08');
select pg_temp.m(1, 1, 3, 1, 11, 13, 13, 10, 1, '2026-10-11 11:00+08');
select pg_temp.m(1, 1, 3, 2, 12, 15, 13, 12, 2, '2026-10-11 11:00+08');
select pg_temp.m(1, 1, 3, 3, 14, 16, 13, 9, 3, '2026-10-11 11:00+08');

-- Stage 2: five teams (21..25); the bye rows stay pending, one side only.
select pg_temp.m(2, 2, 1, 1, 21, 22, 13, 5, 1, '2026-10-11 09:00+08');
select pg_temp.m(2, 2, 1, 2, 23, 24, 13, 7, 2, '2026-10-11 09:00+08');
select pg_temp.m(2, 2, 1, 3, 25, null);
select pg_temp.m(2, 2, 2, 1, 21, 23, 13, 10, 1, '2026-10-11 10:00+08');
select pg_temp.m(2, 2, 2, 2, 25, 22, 13, 9, 2, '2026-10-11 10:00+08');
select pg_temp.m(2, 2, 2, 3, 24, null);
select pg_temp.m(2, 2, 3, 1, 21, 24, 13, 6, 1, '2026-10-11 11:00+08');
select pg_temp.m(2, 2, 3, 2, 23, 25, 13, 12, 2, '2026-10-11 11:00+08');
select pg_temp.m(2, 2, 3, 3, 22, null);

-- Stage 3: four teams (31..34); rounds 2 and 3 reserved before they are drawn.
select pg_temp.m(3, 3, 1, 1, 31, 32, 13, 5, 1, '2026-10-11 09:00+08');
select pg_temp.m(3, 3, 1, 2, 33, 34, 13, 7, 2, '2026-10-11 09:00+08');
select pg_temp.m(3, 3, 2, 1, null, null, null, null, 1, '2026-10-11 10:00+08');
select pg_temp.m(3, 3, 2, 2, null, null, null, null, 2, '2026-10-11 10:00+08');
select pg_temp.m(3, 3, 3, 1, null, null, null, null, 1, '2026-10-11 11:00+08');
select pg_temp.m(3, 3, 3, 2, null, null, null, null, 2, '2026-10-11 11:00+08');

-- Stage 4: four teams (41..44), two rounds; round 2 half drawn.
select pg_temp.m(4, 4, 1, 1, 41, 42, 13, 5, 1, '2026-10-11 09:00+08');
select pg_temp.m(4, 4, 1, 2, 43, 44, 13, 7, 2, '2026-10-11 09:00+08');
select pg_temp.m(4, 4, 2, 1, 41, 43, 13, 5, 1, '2026-10-11 10:00+08');
select pg_temp.m(4, 4, 2, 2, null, null, null, null, 2, '2026-10-11 10:00+08');

-- Stage 5: two teams, one round done, roundCount unreadable.
select pg_temp.m(5, 5, 1, 1, 51, 52, 13, 5, 1, '2026-10-11 09:00+08');
set session_replication_role = origin;

-- ---------------------------------------------------------------------------
-- 3. Write paths — before publishing
-- #269 (M29): owners no longer UPDATE stages directly; these go through
-- update_stage_v1 (pg_temp.owner_update_stage), which fires the same trigger.
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('f6700000-0000-4000-8000-000000000001');
set local role authenticated;

-- The former row_count = 1 checks become: the RPC succeeds (the helper raises
-- on any {ok:false}) and the new rule is persisted on that one stage.
select lives_ok(
  $q$select pg_temp.owner_update_stage(pg_temp.s(7), $c$config || '{"tiebreakRule":"swiss-v1:ow.oow.pd.pf.h2h;self=zero;opp=full"}'$c$)$q$,
  'an owner update with a valid swiss-v1 rule succeeds'
);
select is(
  (select config ->> 'tiebreakRule' from public.stages where id = pg_temp.s(7)),
  'swiss-v1:ow.oow.pd.pf.h2h;self=zero;opp=full', 'the valid swiss-v1 rule is persisted on that stage'
);
select lives_ok(
  $q$select pg_temp.owner_update_stage(pg_temp.s(7), $c$config || '{"tiebreakRule":"diff-v1"}'$c$)$q$,
  'an owner update back to diff-v1 succeeds'
);
select is(
  (select config ->> 'tiebreakRule' from public.stages where id = pg_temp.s(7)),
  'diff-v1', 'diff-v1 is persisted on that stage'
);
select throws_ok(
  $q$select pg_temp.owner_update_stage(pg_temp.s(7), $c$config || '{"tiebreakRule":"swiss-v1:h2h.ow;self=zero;opp=full"}'$c$)$q$,
  '22023', 'invalid stage ranking rule', 'an owner update with h2h not last is refused by the trigger'
);
select throws_ok(
  $q$select pg_temp.owner_update_stage(pg_temp.s(7), $c$config || '{"tiebreakRule":"h2h-diff-v1"}'$c$)$q$,
  '22023', 'invalid stage ranking rule', 'an owner update with a head-to-head rule on swiss is refused'
);
select throws_ok(
  $q$select pg_temp.owner_update_stage(pg_temp.s(6), $c$config || '{"tiebreakRule":"swiss-v1:ow;self=zero;opp=full"}'$c$)$q$,
  '22023', 'invalid stage ranking rule', 'an owner update putting a swiss-v1 rule on single elimination is refused'
);

-- replace_division_stage_plan_v1 on a fresh division with four teams.
reset role;
select pg_temp.end_request();
insert into public.divisions (id, tournament_id, name, division_order)
values (pg_temp.d(9), 'f6710000-0000-4000-8000-000000000001', 'Plan', 9);
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.t(90 + k), 'f6710000-0000-4000-8000-000000000001', pg_temp.d(9), 'P' || k, 90 + k
from pg_catalog.generate_series(1, 4) as k;

create function pg_temp.plan(p_stages jsonb)
returns jsonb language plpgsql as $$
begin
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  return public.replace_division_stage_plan_v1(
    'f6710000-0000-4000-8000-000000000001',
    pg_temp.d(9),
    (select schedule_revision from public.tournaments where id = 'f6710000-0000-4000-8000-000000000001'),
    pg_catalog.jsonb_build_object('version', 1, 'stages', p_stages)
  );
end;
$$;
grant execute on function pg_temp.plan(jsonb) to authenticated;

select pg_temp.begin_request('f6700000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.plan(pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'existing_stage_id', null, 'name', 'Swiss', 'format', 'swiss',
    'config', (select config from cfg where name = 'swiss2')
      || '{"tiebreakRule":"swiss-v1:ow.pd.pf.h2h;self=zero;opp=full"}'
  ))) ->> 'ok',
  'true', 'the stage plan RPC accepts a Swiss stage with a swiss-v1 rule'
);
select is(
  pg_temp.plan(pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'existing_stage_id', null, 'name', 'Swiss', 'format', 'swiss',
    'config', (select config from cfg where name = 'swiss2') || '{"tiebreakRule":"diff-v1"}'
  ))) ->> 'ok',
  'true', 'the stage plan RPC accepts a Swiss stage with diff-v1'
);
select is(
  pg_temp.plan(pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'existing_stage_id', null, 'name', 'Swiss', 'format', 'swiss',
    'config', (select config from cfg where name = 'swiss2')
      || '{"tiebreakRule":"swiss-v1:ow.owc1.owm.oow.bow.prog.h2h;self=zero;opp=full"}'
  ))) ->> 'code',
  'invalid_payload', 'the stage plan RPC refuses seven criteria'
);
select is(
  pg_temp.plan(pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'existing_stage_id', null, 'name', 'League', 'format', 'round_robin',
    'config', '{"format":"round_robin","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"groupCount":1}'::jsonb
      || '{"tiebreakRule":"swiss-v1:ow.pd.pf.h2h;self=zero;opp=full"}'
  ))) ->> 'code',
  'invalid_payload', 'the stage plan RPC refuses a swiss-v1 rule on round robin'
);
-- W1: stage-plan writes must persist the valid string and reject misuse.
select is(pg_temp.plan(jsonb_build_array(jsonb_build_object(
  'existing_stage_id', null, 'name', 'W1', 'format', 'swiss',
  'config', (select config from cfg where name = 'swiss2')
    || '{"tiebreakRule":"swiss-v2:ow.oow.pd;self=virtual;opp=full"}'
)))->>'ok', 'true', 'W1: stage plan persists a valid V2 Swiss rule');
select is(pg_temp.plan(jsonb_build_array(jsonb_build_object(
  'existing_stage_id', null, 'name', 'W1', 'format', 'swiss',
  'config', (select config from cfg where name = 'swiss2')
    || '{"tiebreakRule":"swiss-v2:h2h.ow;self=virtual;opp=full"}'
)))->>'code', 'invalid_payload', 'W1: stage plan rejects an invalid V2 Swiss rule');
select is(pg_temp.plan(jsonb_build_array(jsonb_build_object(
  'existing_stage_id', null, 'name', 'W1', 'format', 'round_robin',
  'config', '{"format":"round_robin","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"groupCount":1,"tiebreakRule":"swiss-v2:ow.oow.pd;self=virtual;opp=full"}'::jsonb
)))->>'code', 'invalid_payload', 'W1: stage plan rejects V2 outside Swiss');
reset role;

-- ---------------------------------------------------------------------------
-- 4. Publish lock
-- ---------------------------------------------------------------------------
select pg_temp.end_request();
set session_replication_role = replica;
update public.tournaments set published_at = pg_catalog.now(), is_public = true
where id = 'f6710000-0000-4000-8000-000000000001';
set session_replication_role = origin;

select pg_temp.begin_request('f6700000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $q$select pg_temp.owner_update_stage(pg_temp.s(7), $c$config || '{"tiebreakRule":"swiss-v1:ow;self=zero;opp=full"}'$c$)$q$,
  '55000', 'tournament_published', 'after publishing, the publish lock refuses a Swiss ranking change'
);
reset role;

-- ---------------------------------------------------------------------------
-- 5. record_tie_resolution_v1 on Swiss stages
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('f6700000-0000-4000-8000-000000000001');
set local role authenticated;

create temporary table rev_before on commit drop as select pg_temp.rev() as r;

select is(
  pg_temp.rec(pg_temp.s(1), 'group', 1, array[pg_temp.t(11), pg_temp.t(12)]) ->> 'code',
  'wrong_group', 'a Swiss stage refuses a group_no'
);
select is(
  pg_temp.rec(pg_temp.s(1), 'cross_group', null, array[pg_temp.t(11), pg_temp.t(12)]) ->> 'code',
  'wrong_group', 'a Swiss stage refuses cross_group'
);
select is(
  pg_temp.rec(pg_temp.s(3), 'group', null, array[pg_temp.t(31), pg_temp.t(32)]) ->> 'code',
  'stage_incomplete', 'a Swiss stage with only reserved later rounds is incomplete'
);
select is(
  pg_temp.rec(pg_temp.s(4), 'group', null, array[pg_temp.t(41), pg_temp.t(43)]) ->> 'code',
  'stage_incomplete', 'a Swiss stage whose last round still has a reserved slot is incomplete'
);
select is(
  pg_temp.rec(pg_temp.s(5), 'group', null, array[pg_temp.t(51), pg_temp.t(52)]) ->> 'code',
  'stage_incomplete', 'a Swiss stage with an unreadable roundCount is incomplete'
);
select is(
  pg_temp.rec(pg_temp.s(6), 'group', null, array[pg_temp.t(51), pg_temp.t(52)]) ->> 'code',
  'not_round_robin', 'a single-elimination stage is still refused'
);
select is(
  pg_temp.rec(pg_temp.s(1), 'group', null, array[pg_temp.t(11), pg_temp.t(21)]) ->> 'code',
  'team_not_in_stage', 'a team from another stage is refused'
);
reset role;
grant select on rev_before to authenticated;
set local role authenticated;
select is((select r from rev_before), pg_temp.rev(), 'no refusal above bumped the revision');

select is(
  pg_temp.rec(pg_temp.s(1), 'group', null, array[pg_temp.t(13), pg_temp.t(12)]) ->> 'ok',
  'true', 'a finished six-team Swiss stage takes a record'
);
select is(pg_temp.rev(), (select r from rev_before) + 1, 'the record bumped the revision by one');
select is(
  pg_temp.rec(pg_temp.s(2), 'group', null, array[pg_temp.t(23), pg_temp.t(25), pg_temp.t(21)], 'lot') ->> 'ok',
  'true', 'a finished five-team Swiss stage with pending bye rows takes a record'
);
reset role;

select is(
  (select pg_catalog.array_agg(resolution.scope || ':' || coalesce(resolution.group_no::text, '-') || ':' || resolution.method
     order by resolution.method)
   from public.stage_tie_resolutions as resolution
   where resolution.stage_id in (pg_temp.s(1), pg_temp.s(2))),
  array['group:-:lot', 'group:-:playoff'], 'both Swiss records are stored as ungrouped group scope'
);

-- Advancement out of the five-team stage freezes it.
select pg_temp.end_request();
set session_replication_role = replica;
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  (pg_temp.s(8), 'f6710000-0000-4000-8000-000000000001', pg_temp.d(2), 2, 'Final', 'single_elim',
   (select config from cfg where name = 'se_last'));
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id)
values ('f6710000-0000-4000-8000-000000000001', pg_temp.d(2), pg_temp.s(8), pg_temp.t(21));
set session_replication_role = origin;

select pg_temp.begin_request('f6700000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.rec(pg_temp.s(2), 'group', null, array[pg_temp.t(23), pg_temp.t(25)]) ->> 'code',
  'advancement_submitted', 'a Swiss stage whose advancement was submitted is frozen'
);
reset role;

-- anon cannot call it at all.
select pg_temp.end_request();
set local role anon;
select throws_ok(
  $q$select pg_temp.rec(pg_temp.s(1), 'group', null, array[pg_temp.t(11), pg_temp.t(12)])$q$,
  '42501', null, 'anon has no EXECUTE on record_tie_resolution_v1'
);
reset role;

-- One fixture stage uses the shared row shape, including a B-side bye.
set local session_replication_role = replica;
insert into public.divisions(id, tournament_id, name, division_order)
values (pg_temp.d(8), 'f6710000-0000-4000-8000-000000000001', 'W1', 8);
insert into public.teams(id, tournament_id, division_id, name, team_no)
select t::uuid, 'f6710000-0000-4000-8000-000000000001', pg_temp.d(8), 'W1', 81
from swiss_bye_cases cross join lateral jsonb_array_elements_text(data->'teams') as teams(t);
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.s(80), 'f6710000-0000-4000-8000-000000000001', pg_temp.d(8), 1, label, 'swiss',
  (select config from cfg where name = 'swiss2') || jsonb_build_object(
    'roundCount', 1, 'tiebreakRule', data->'rule', 'pointsToWin', data->'pointsToWin')
from swiss_bye_cases;
insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select 'f6710000-0000-4000-8000-000000000001', pg_temp.d(8), pg_temp.s(80), t::uuid, 1, ord
from swiss_bye_cases cross join lateral jsonb_array_elements_text(data->'teams') with ordinality as teams(t,ord);
insert into public.matches(tournament_id, division_id, stage_id, match_key, round_no, team_a_id, team_b_id, status)
select 'f6710000-0000-4000-8000-000000000001', pg_temp.d(8), pg_temp.s(80), 'swiss:r' || (m->>'roundNo') || ':m' || ord,
 (m->>'roundNo')::integer, (m->>'teamAId')::uuid, (m->>'teamBId')::uuid, 'pending'
from swiss_bye_cases cross join lateral jsonb_array_elements(data->'matches') with ordinality as matches(m,ord);
set local session_replication_role = origin;

select is(
  jsonb_build_object('won', r->'won', 'pf', r->'pf', 'pa', r->'pa', 'pd', (r->>'pf')::integer-(r->>'pa')::integer,
    'ow', (v->>'ow')::numeric/2, 'oow', (v->>'oow')::numeric/2, 'ratio', jsonb_build_array(r->'pf',r->'pa')),
  data->'expected', label
)
from swiss_bye_cases
cross join lateral (select private.score_stage_ranking_v1(pg_temp.s(80),null,null,null,null,null)#>'{ranking,0}' as r) as ranking
cross join lateral (select private.score_swiss_values_v1(
  private.score_stage_results_v1(pg_temp.s(80)),data->>'rule')->(data#>>'{teams,0}') as v) as swiss_values;

-- W1: both sides are scored from the same formula, including equal-score wins.
select is(private.score_swiss_bye_results_v1('swiss',
  jsonb_build_object('tiebreakRule','swiss-v2:pf;self=virtual;opp=full','pointsToWin',goal), result),
  jsonb_build_array(result->0 || jsonb_build_object('sa',goal,'sb',conceded),
                    result->1 || jsonb_build_object('sa',conceded,'sb',goal),
                    result->2, result->3),
  format('W1: %s:%s byes on both sides, undecided rows retain raw scores',goal,conceded))
from (values (13,7),(11,6),(2,2),(1,1)) as goals(goal,conceded)
cross join lateral (select '[
  {"a":"A","b":null,"winner":"A","sa":0,"sb":0},
  {"a":null,"b":"B","winner":"B","sa":0,"sb":0},
  {"a":null,"b":null,"winner":null,"sa":0,"sb":0},
  {"a":"C","b":null,"winner":null,"sa":0,"sb":0}
]'::jsonb as result) as cases;

-- W1: twelve-six and ten-five are exactly tied. A played loss sorts before a
-- zero-game team even when the latter has no points against.
create function pg_temp.w1_games(p_games integer[][]) returns jsonb language sql immutable as $$
  select jsonb_agg(jsonb_build_object(
    'a',case when p_games[i][1] is not null then pg_temp.t(p_games[i][1]) end,
    'b',case when p_games[i][2] is not null then pg_temp.t(p_games[i][2]) end,
    'sa',p_games[i][3], 'sb',p_games[i][4], 'winner',pg_temp.t(p_games[i][5]), 'round',i) order by i)
  from generate_subscripts(p_games,1) i;
$$;
select is(private.score_rank_block_auto_v1(pg_temp.s(80),null,
  array(select pg_temp.t(i) from generate_series(1,7) i),
  pg_temp.w1_games(array[[1,4,12,6,1],[2,5,10,5,2],[3,6,13,0,3]]),
  'swiss-v2:pr;self=virtual;opp=full'),
  jsonb_build_array(array[pg_temp.t(3)], array[pg_temp.t(1),pg_temp.t(2)],
    array[pg_temp.t(4),pg_temp.t(5)],array[pg_temp.t(6)],array[pg_temp.t(7)]),
  'W1: ratio equality and zero conceded, with unplayed below losses');
select is(private.score_rank_block_auto_v1(pg_temp.s(80),null,
  array[pg_temp.t(1),pg_temp.t(2),pg_temp.t(3)],
  pg_temp.w1_games(array[[2,1,13,7,2],[1,3,13,7,1]]),
  'swiss-v2:h2h;self=virtual;opp=full'),
  jsonb_build_array(array[pg_temp.t(2)],array[pg_temp.t(1)],array[pg_temp.t(3)]),
  'W1: ties on wins are broken by the actual head-to-head winner');
select is(private.score_rank_block_auto_v1(pg_temp.s(80),null,
  array(select pg_temp.t(i) from generate_series(1,4) i),
  private.score_swiss_bye_results_v1('swiss',jsonb_build_object('pointsToWin',13,'tiebreakRule',rule),
    pg_temp.w1_games(array[[1,null,0,0,1],[2,3,13,3,2],[2,1,13,5,2],[3,4,13,8,3]])),
  rule),
  jsonb_build_array(array[pg_temp.t(2)],array[pg_temp.t(1)], array[pg_temp.t(3)],array[pg_temp.t(4)]),
  'W1: the added bye scores move A above C on ' || criterion)
from (values ('pf'),('pr')) as criteria(criterion)
cross join lateral (select 'swiss-v2:' || criterion || ';self=virtual;opp=full' as rule) as rules;

select * from finish();
rollback;
