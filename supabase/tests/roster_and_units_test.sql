begin;
select no_plan();

-- M4 (20261007090000_roster_and_units): team staff/member names (#4) and
-- tournament units (#13). Run ONLY through scripts/pgtap-rollback-run.sh:
--
--   scripts/pgtap-rollback-run.sh \
--     supabase/migrations/20261007090000_roster_and_units.sql \
--     supabase/test-fixtures/roster_and_units_cases.sql \
--     supabase/tests/roster_and_units_test.sql
--
-- The fixture defines public_text_cases and tournament_units_cases from the
-- same JSON case tables vitest uses.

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

-- Rows affected by one statement, run as the CURRENT role (RLS applies), so a
-- policy that silently filters everything shows up as 0, not as a pass.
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

-- Fixture writes made as postgres run with no request user, like a migration,
-- so the schedule-revision trigger does not demand tournament ownership.
create function pg_temp.end_request()
returns void language plpgsql as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', '', true);
  perform pg_catalog.set_config('request.jwt.claims', '', true);
end;
$$;

create function pg_temp.tid(p_slug text)
returns uuid language sql stable as $$
  select id from public.tournaments where public_slug = p_slug
$$;

grant execute on function pg_temp.row_count(text) to authenticated, anon;
grant execute on function pg_temp.tid(text) to authenticated, anon;

insert into auth.users (id, email) values
  ('a3000000-0000-4000-8000-000000000001', 'roster-units-owner@example.test'),
  ('a3000000-0000-4000-8000-000000000002', 'roster-units-other@example.test');

-- ---------------------------------------------------------------------------
-- 1. authenticated writes through PostgREST-shaped statements (F1)
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('a3000000-0000-4000-8000-000000000001');
set local role authenticated;

select is(
  pg_temp.row_count($q$insert into public.tournaments (owner_id, name, public_slug) values ('a3000000-0000-4000-8000-000000000001', 'Roster Pub', 'roster-units-pub')$q$),
  1::bigint, 'authenticated INSERT of a tournament affects 1 row (units default passes the CHECK)'
);
select is(
  pg_temp.row_count($q$insert into public.tournaments (owner_id, name, venue, public_slug) values ('a3000000-0000-4000-8000-000000000001', 'Roster Private', 'Hall', 'roster-units-priv')$q$),
  1::bigint, 'a second authenticated tournament INSERT affects 1 row'
);
select is(
  pg_temp.row_count($q$update public.tournaments set name = 'Roster Pub Renamed' where public_slug = 'roster-units-pub'$q$),
  1::bigint, 'authenticated name-only UPDATE affects 1 row'
);
select is(
  pg_temp.row_count($q$update public.tournaments set units = '{"host":["雲森競技運動社"],"sponsor":["甲公司","乙公司"]}' where public_slug = 'roster-units-pub'$q$),
  1::bigint, 'authenticated units UPDATE affects 1 row'
);
select throws_ok(
  $q$insert into public.tournaments (owner_id, name, public_slug, units) values ('a3000000-0000-4000-8000-000000000001', 'With units', 'roster-units-ins', '{}')$q$,
  '42501', null, 'authenticated cannot INSERT units (no column grant)'
);
reset role;

select is(
  (select units from public.tournaments where public_slug = 'roster-units-pub'),
  '{"host":["雲森競技運動社"],"sponsor":["甲公司","乙公司"]}'::jsonb,
  'the units UPDATE persisted'
);
select is(
  (select units from public.tournaments where public_slug = 'roster-units-priv'),
  '{}'::jsonb, 'a new tournament gets the empty units object'
);

select pg_temp.end_request();
insert into public.tournaments (id, owner_id, name, public_slug) values
  ('b3000000-0000-4000-8000-000000000003', 'a3000000-0000-4000-8000-000000000002', 'Other Owner', 'roster-units-other');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('c3000000-0000-4000-8000-000000000001', pg_temp.tid('roster-units-pub'), 'Open', 1),
  ('c3000000-0000-4000-8000-000000000002', pg_temp.tid('roster-units-priv'), 'Open', 1),
  ('c3000000-0000-4000-8000-000000000003', 'b3000000-0000-4000-8000-000000000003', 'Open', 1);

insert into public.teams (id, tournament_id, division_id, name, team_no, leader) values
  ('d3000000-0000-4000-8000-000000000002', pg_temp.tid('roster-units-priv'), 'c3000000-0000-4000-8000-000000000002', 'Private Team', 1, 'Private Leader'),
  ('d3000000-0000-4000-8000-000000000003', 'b3000000-0000-4000-8000-000000000003', 'c3000000-0000-4000-8000-000000000003', 'Other Team', 1, 'Other Leader');

select pg_temp.begin_request('a3000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.row_count(pg_catalog.format(
    $q$insert into public.teams (id, tournament_id, division_id, name, team_no, leader, manager, coach, member_1, member_2, member_3, member_4) values ('d3000000-0000-4000-8000-000000000001', %L, 'c3000000-0000-4000-8000-000000000001', '台北磐石', 1, '風杏君', '風星君', '風藍君', '甲', '乙', '丙', '丁')$q$,
    pg_temp.tid('roster-units-pub')
  )),
  1::bigint, 'authenticated INSERT of a team with all seven names affects 1 row'
);
select is(
  pg_temp.row_count($q$insert into public.teams (id, tournament_id, division_id, name, team_no) select 'd3000000-0000-4000-8000-000000000004', id, 'c3000000-0000-4000-8000-000000000001', 'No Staff', 2 from public.tournaments where public_slug = 'roster-units-pub'$q$),
  1::bigint, 'authenticated INSERT of a team with no names affects 1 row'
);
select is(
  pg_temp.row_count($q$update public.teams set leader = '海竹君', member_4 = null where id = 'd3000000-0000-4000-8000-000000000001'$q$),
  1::bigint, 'authenticated UPDATE of team names affects 1 row'
);
select is(
  pg_temp.row_count($q$update public.teams set name = '台北磐石 A' where id = 'd3000000-0000-4000-8000-000000000004'$q$),
  1::bigint, 'authenticated name-only team UPDATE affects 1 row'
);
reset role;

select is(
  (select pg_catalog.jsonb_build_array(leader, manager, coach, member_1, member_2, member_3, member_4)
     from public.teams where id = 'd3000000-0000-4000-8000-000000000001'),
  '["海竹君","風星君","風藍君","甲","乙","丙",null]'::jsonb,
  'team names persisted'
);

-- The grants are necessary: without EXECUTE the same writes fail.
revoke execute on function private.tournament_units_valid_v1(jsonb) from authenticated;
select pg_temp.begin_request('a3000000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $q$insert into public.tournaments (owner_id, name, public_slug) values ('a3000000-0000-4000-8000-000000000001', 'No grant', 'roster-units-nogrant')$q$,
  '42501', null, 'without EXECUTE on tournament_units_valid_v1 a tournament INSERT fails'
);
select throws_ok(
  $q$update public.tournaments set name = 'No grant' where public_slug = 'roster-units-priv'$q$,
  '42501', null, 'without EXECUTE on tournament_units_valid_v1 a name-only UPDATE fails'
);
reset role;
grant execute on function private.tournament_units_valid_v1(jsonb) to authenticated;

revoke execute on function private.public_text_valid_v1(text, integer) from authenticated;
select pg_temp.begin_request('a3000000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $q$insert into public.teams (id, tournament_id, division_id, name, team_no) select 'd3000000-0000-4000-8000-000000000009', id, 'c3000000-0000-4000-8000-000000000001', 'No grant', 9 from public.tournaments where public_slug = 'roster-units-pub'$q$,
  '42501', null, 'without EXECUTE on public_text_valid_v1 even a team INSERT with no names fails'
);
select throws_ok(
  $q$update public.teams set name = 'No grant' where id = 'd3000000-0000-4000-8000-000000000004'$q$,
  '42501', null, 'without EXECUTE on public_text_valid_v1 a name-only team UPDATE fails'
);
reset role;
grant execute on function private.public_text_valid_v1(text, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Shared case tables (same JSON as vitest)
-- ---------------------------------------------------------------------------
select ok((select pg_catalog.count(*) >= 60 from public_text_cases), 'public text case table is loaded');
select ok((select pg_catalog.count(*) >= 25 from tournament_units_cases), 'units case table is loaded');

select is(
  private.public_text_valid_v1(c.input, c.max_length), c.expected,
  'public_text_valid_v1: ' || c.label
)
from public_text_cases as c
order by c.label;

select is(
  private.tournament_units_valid_v1(c.input), c.expected,
  'tournament_units_valid_v1: ' || c.label
)
from tournament_units_cases as c
order by c.label;

-- The CHECK constraints apply the same verdicts: every staff column for the
-- 40-character name cases, tournaments.units for every units case.
create function pg_temp.check_mismatches()
returns text[] language plpgsql as $$
declare
  test_case record;
  column_name text;
  accepted boolean;
  mismatches text[] := array[]::text[];
begin
  for test_case in select * from public_text_cases where max_length = 40 loop
    foreach column_name in array array['leader', 'manager', 'coach', 'member_1', 'member_2', 'member_3', 'member_4'] loop
      begin
        execute pg_catalog.format(
          'update public.teams set %I = $1 where id = %L', column_name, 'd3000000-0000-4000-8000-000000000004'
        ) using test_case.input;
        accepted := true;
      exception when check_violation then
        accepted := false;
      end;
      if accepted is distinct from test_case.expected then
        mismatches := mismatches || (column_name || ': ' || test_case.label);
      end if;
    end loop;
  end loop;

  for test_case in select * from tournament_units_cases loop
    begin
      update public.tournaments set units = test_case.input where public_slug = 'roster-units-priv';
      accepted := true;
    exception when check_violation then
      accepted := false;
    end;
    if accepted is distinct from test_case.expected then
      mismatches := mismatches || ('units: ' || test_case.label);
    end if;
  end loop;

  update public.tournaments set units = '{}' where public_slug = 'roster-units-priv';
  update public.teams
  set leader = null, manager = null, coach = null,
      member_1 = null, member_2 = null, member_3 = null, member_4 = null
  where id = 'd3000000-0000-4000-8000-000000000004';
  return mismatches;
end;
$$;

select is(pg_temp.check_mismatches(), array[]::text[], 'CHECK constraints agree with the shared case tables');

select throws_ok(
  $q$update public.teams set coach = '' where id = 'd3000000-0000-4000-8000-000000000004'$q$,
  '23514', null, 'an empty staff name is rejected (blank must be stored as null)'
);
select throws_ok(
  $q$update public.tournaments set units = '{"host":[]}' where public_slug = 'roster-units-priv'$q$,
  '23514', null, 'an empty category array is rejected (canonical form omits the key)'
);
select throws_ok(
  $q$update public.tournaments set units = null where public_slug = 'roster-units-priv'$q$,
  '23502', null, 'units is NOT NULL'
);

-- ---------------------------------------------------------------------------
-- 3. anon reads published rows only and writes nothing
-- ---------------------------------------------------------------------------
-- M16b (#173): anon cannot select public.tournaments, so pg_temp.tid() (an
-- invoker function) only works for the owner; anon gets the ids from here.
create temporary table roster_units_ids as
  select public_slug, id from public.tournaments where public_slug like 'roster-units-%';
grant select on roster_units_ids to anon;
-- M18c (#181 S3): anon has no teams access; get_public_board_v1 is the only
-- public read and returns nothing until the tournament is published.
set local role anon;
select throws_ok(
  $q$select pg_catalog.count(*) from public.teams$q$,
  '42501', 'permission denied for table teams', 'anon cannot read teams directly (M18c)'
);
select is(
  public.get_public_board_v1('roster-units-pub'),
  null::jsonb, 'anon sees no team of an unpublished tournament (board RPC)'
);
reset role;

update public.tournaments set is_public = true, published_at = pg_catalog.now()
where public_slug = 'roster-units-pub';

set local role anon;
select is(
  (select team ->> 'leader' || '/' || (team ->> 'member_3')
   from pg_catalog.jsonb_array_elements(public.get_public_board_v1('roster-units-pub') -> 'teams') as team
   where team ->> 'id' = 'd3000000-0000-4000-8000-000000000001'),
  '海竹君/丙', 'anon reads staff names of a published tournament (board RPC, M18c)'
);
select is(
  (select units from public.get_public_tournament_v1('roster-units-pub')),
  '{"host":["雲森競技運動社"],"sponsor":["甲公司","乙公司"]}'::jsonb,
  'anon reads units of a published tournament (exact-code RPC, #173)'
);
select throws_ok(
  $q$select units from public.tournaments where public_slug = 'roster-units-pub'$q$,
  '42501', null, 'anon cannot select units from the table (M16b, #173)'
);
select is(
  public.get_public_board_v1('roster-units-priv'),
  null::jsonb, 'anon cannot read staff names of an unpublished tournament (board RPC, M18c)'
);
select is(
  (select pg_catalog.count(*) from public.get_public_tournament_v1('roster-units-priv')),
  0::bigint, 'anon cannot read units of an unpublished tournament (exact-code RPC, #173)'
);
select throws_ok(
  $q$update public.teams set leader = 'anon' where id = 'd3000000-0000-4000-8000-000000000001'$q$,
  '42501', null, 'anon cannot UPDATE team names'
);
select throws_ok(
  $q$update public.tournaments set units = '{}' where public_slug = 'roster-units-pub'$q$,
  '42501', null, 'anon cannot UPDATE units'
);
select throws_ok(
  $q$select owner_id from public.tournaments where public_slug = 'roster-units-pub'$q$,
  '42501', null, 'anon still cannot read owner_id'
);
reset role;

-- ---------------------------------------------------------------------------
-- 4. A non-owner changes nothing
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('a3000000-0000-4000-8000-000000000002');
set local role authenticated;
select is(
  pg_temp.row_count($q$update public.teams set leader = 'Intruder' where id = 'd3000000-0000-4000-8000-000000000002'$q$),
  0::bigint, 'a non-owner UPDATE of team names affects 0 rows'
);
select is(
  pg_temp.row_count($q$update public.tournaments set units = '{"host":["Intruder"]}' where public_slug = 'roster-units-priv'$q$),
  0::bigint, 'a non-owner units UPDATE affects 0 rows'
);
reset role;
select is(
  (select leader from public.teams where id = 'd3000000-0000-4000-8000-000000000002'),
  'Private Leader', 'the non-owner write left the names unchanged'
);

-- ---------------------------------------------------------------------------
-- 5. After publication: names and units stay editable, structure stays locked
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('a3000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.row_count($q$update public.teams set leader = 'L2', manager = 'M2', coach = 'C2', member_1 = 'P1', member_2 = 'P2', member_3 = 'P3', member_4 = 'P4' where id = 'd3000000-0000-4000-8000-000000000001'$q$),
  1::bigint, 'published: the owner can change all seven names (1 row)'
);
select is(
  pg_temp.row_count($q$update public.tournaments set units = '{"supervisor":["雲月運動推廣處"]}' where public_slug = 'roster-units-pub'$q$),
  1::bigint, 'published: the owner can change units (1 row)'
);
select throws_ok(
  $q$update public.teams set seed = 1 where id = 'd3000000-0000-4000-8000-000000000001'$q$,
  '55000', 'tournament_published', 'published: seed stays locked'
);
select throws_ok(
  $q$update public.teams set team_no = 5 where id = 'd3000000-0000-4000-8000-000000000001'$q$,
  '55000', 'tournament_published', 'published: team_no stays locked'
);
select throws_ok(
  $q$update public.teams set leader = 'L3', seed = 1 where id = 'd3000000-0000-4000-8000-000000000001'$q$,
  '55000', 'tournament_published', 'published: a name change bundled with a seed change is locked'
);
select throws_ok(
  $q$insert into public.teams (id, tournament_id, division_id, name, team_no, leader) select 'd3000000-0000-4000-8000-000000000005', id, 'c3000000-0000-4000-8000-000000000001', 'Late', 3, 'L' from public.tournaments where public_slug = 'roster-units-pub'$q$,
  '55000', 'tournament_published', 'published: team INSERT stays locked'
);
select throws_ok(
  $q$delete from public.teams where id = 'd3000000-0000-4000-8000-000000000004'$q$,
  '55000', 'tournament_published', 'published: team DELETE stays locked'
);
reset role;
select is(
  (select pg_catalog.jsonb_build_array(leader, manager, coach, member_1, member_2, member_3, member_4)
     from public.teams where id = 'd3000000-0000-4000-8000-000000000001'),
  '["L2","M2","C2","P1","P2","P3","P4"]'::jsonb,
  'published name changes persisted and the refused bundle left them as they were'
);

-- ---------------------------------------------------------------------------
-- 6. Catalog
-- ---------------------------------------------------------------------------
select ok(
  (select procedure.prosecdef
      and procedure.proconfig = array['search_path=""']
      and not exists (
        select 1 from pg_catalog.aclexplode(
          coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
        ) as privilege
        where privilege.grantee <> procedure.proowner
      )
   from pg_catalog.pg_proc as procedure
   where procedure.oid = 'private.guard_published_tournament_settings()'::pg_catalog.regprocedure),
  'publish guard is still SECURITY DEFINER, search_path empty, executable only by its owner'
);

-- The rewritten body differs from 20260925130000_publish_locks.sql:4-95 only
-- in the teams branch: put the old branch back and compare with the md5 of the
-- original body. M8 (20261010090000_competition_rules.sql) later widens the
-- divisions branch too; the inner replace puts that one back as well and is a
-- no-op before M8.
select is(
  (select pg_catalog.md5(pg_catalog.replace(
     pg_catalog.replace(
       pg_catalog.replace(procedure.prosrc, $t6$      elsif tg_table_name = 'stages' then
        -- Only the stages record has a config field.
        if (
          new.config is distinct from old.config
          and (pg_catalog.to_jsonb(new) - array['name', 'config'])
            is not distinct from (pg_catalog.to_jsonb(old) - array['name', 'config'])
          and (new.config - 'tiebreakRule') is not distinct from (old.config - 'tiebreakRule')
          and pg_catalog.jsonb_typeof(new.config -> 'tiebreakRule') = 'string'
          and case new.format
            when 'round_robin' then new.config ->> 'tiebreakRule' like 'rr-v1:%'
            when 'swiss' then new.config ->> 'tiebreakRule' like 'swiss-v3:%'
            else false
          end
          and private.stage_tiebreak_editable_v1(old.id)
        ) is true then
          return new;
        end if;
$t6$, ''),
       $branch$      elsif tg_table_name = 'divisions'
        and (pg_catalog.to_jsonb(new) - array[
          'name', 'team_cap', 'play_format', 'play_format_custom',
          'target_distance_min', 'target_distance_max'
        ])
          is not distinct from (pg_catalog.to_jsonb(old) - array[
          'name', 'team_cap', 'play_format', 'play_format_custom',
          'target_distance_min', 'target_distance_max'
        ]) then$branch$,
       $branch$      elsif tg_table_name = 'divisions'
        and (pg_catalog.to_jsonb(new) - 'name')
          is not distinct from (pg_catalog.to_jsonb(old) - 'name') then$branch$
     ),
     $branch$      elsif tg_table_name = 'teams'
        and (pg_catalog.to_jsonb(new) - array[
          'name', 'org', 'leader', 'manager', 'coach',
          'member_1', 'member_2', 'member_3', 'member_4'
        ])
          is not distinct from (pg_catalog.to_jsonb(old) - array[
          'name', 'org', 'leader', 'manager', 'coach',
          'member_1', 'member_2', 'member_3', 'member_4'
        ]) then$branch$,
     $branch$      elsif tg_table_name = 'teams'
        and (pg_catalog.to_jsonb(new) - array['name', 'org'])
          is not distinct from (pg_catalog.to_jsonb(old) - array['name', 'org']) then$branch$
   ))
   from pg_catalog.pg_proc as procedure
   where procedure.oid = 'private.guard_published_tournament_settings()'::pg_catalog.regprocedure),
  '6775c820c1be23a43c73024f64e18ed0',
  'publish guard body equals the original except for the teams whitelist'
);
select isnt(
  (select pg_catalog.md5(procedure.prosrc) from pg_catalog.pg_proc as procedure
   where procedure.oid = 'private.guard_published_tournament_settings()'::pg_catalog.regprocedure),
  '6775c820c1be23a43c73024f64e18ed0',
  'publish guard body was actually rewritten'
);

select ok(
  (select pg_catalog.bool_and(
      not procedure.prosecdef
      and procedure.provolatile = 'i'
      and procedure.proconfig = array['search_path=""'])
   from pg_catalog.pg_proc as procedure
   where procedure.oid in (
     'private.public_text_valid_v1(text,integer)'::pg_catalog.regprocedure,
     'private.tournament_units_valid_v1(jsonb)'::pg_catalog.regprocedure
   )),
  'both validators are SECURITY INVOKER, IMMUTABLE, with an empty search_path'
);
select is(
  (select pg_catalog.array_agg(distinct grantee.rolname order by grantee.rolname)::text
   from pg_catalog.pg_proc as procedure
   cross join lateral pg_catalog.aclexplode(procedure.proacl) as privilege
   join pg_catalog.pg_roles as grantee on grantee.oid = privilege.grantee
   where procedure.oid in (
     'private.public_text_valid_v1(text,integer)'::pg_catalog.regprocedure,
     'private.tournament_units_valid_v1(jsonb)'::pg_catalog.regprocedure
   )
     and privilege.grantee <> procedure.proowner
     and privilege.privilege_type = 'EXECUTE'),
  '{authenticated,service_role}',
  'validator EXECUTE is granted only to authenticated and service_role (no PUBLIC, no anon)'
);
select ok(
  not pg_catalog.has_function_privilege('anon', 'private.public_text_valid_v1(text,integer)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'private.tournament_units_valid_v1(jsonb)', 'EXECUTE'),
  'anon cannot execute either validator'
);

-- M4 added units to anon's six public columns; M16b (#173) revoked all seven.
select is(
  (select pg_catalog.array_agg(column_name order by column_name)::text
   from information_schema.column_privileges
   where table_schema = 'public' and table_name = 'tournaments'
     and grantee = 'anon' and privilege_type = 'SELECT'),
  null::text,
  'anon has no tournament SELECT column (M16b, #173)'
);
select is(
  (select pg_catalog.array_agg(column_name order by column_name)::text
   from information_schema.column_privileges
   where table_schema = 'public' and table_name = 'tournaments'
     and grantee = 'authenticated' and privilege_type = 'UPDATE'),
  case
    when exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'tournaments' and column_name = 'listed_in_directory')
      then array['court_sharing', 'fill_idle_courts', 'listed_in_directory', 'name', 'units', 'venue']::text
    when pg_catalog.to_regprocedure('private.guard_tournament_schedule_policy_v1()') is not null
      then array['court_sharing', 'fill_idle_courts', 'name', 'units', 'venue']::text
    else array['name', 'units', 'venue']::text
  end,
  'authenticated tournament UPDATE columns are name, units, venue (+ M10 settings, M12 listing)'
);
select is(
  (select pg_catalog.array_agg(column_name order by column_name)::text
   from information_schema.column_privileges
   where table_schema = 'public' and table_name = 'tournaments'
     and grantee = 'authenticated' and privilege_type = 'INSERT'),
  array['name', 'owner_id', 'public_slug', 'venue']::text,
  'authenticated tournament INSERT columns are unchanged (no units)'
);
-- M18c (#181 S3) revoked anon's table-level SELECT on teams (plan §10 Q3 = A
-- kept it until the public board moved to get_public_board_v1).
select ok(
  not pg_catalog.has_table_privilege('anon', 'public.teams', 'SELECT')
  and not pg_catalog.has_table_privilege('anon', 'public.teams', 'INSERT')
  and not pg_catalog.has_table_privilege('anon', 'public.teams', 'UPDATE')
  and not pg_catalog.has_table_privilege('anon', 'public.teams', 'DELETE'),
  'anon has no SELECT (M18c) and no write on teams'
);

select is(
  (select pg_catalog.array_agg(conname::text order by conname)
   from pg_catalog.pg_constraint
   where conrelid = 'public.teams'::pg_catalog.regclass
     and conname in ('teams_leader_check', 'teams_manager_check', 'teams_coach_check',
                     'teams_member_1_check', 'teams_member_2_check',
                     'teams_member_3_check', 'teams_member_4_check')
     and contype = 'c'),
  array['teams_coach_check', 'teams_leader_check', 'teams_manager_check',
        'teams_member_1_check', 'teams_member_2_check', 'teams_member_3_check',
        'teams_member_4_check'],
  'the seven staff CHECK constraints exist'
);
select ok(
  exists (select 1 from pg_catalog.pg_constraint
          where conrelid = 'public.tournaments'::pg_catalog.regclass
            and conname = 'tournaments_units_valid' and contype = 'c'),
  'tournaments_units_valid exists'
);
-- M18c (#181 S3) removed matches and stages; live updates go through the
-- private board broadcast (M18b), so no public table is published.
select is(
  (select pg_catalog.count(*)
   from pg_catalog.pg_publication_tables
   where pubname = 'supabase_realtime' and schemaname = 'public'),
  0::bigint,
  'Realtime publishes no public table (M18c removed matches and stages)'
);

select * from finish();
rollback;
