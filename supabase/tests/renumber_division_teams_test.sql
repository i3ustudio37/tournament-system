begin;
select no_plan();
-- RN1 RPC contract (docs/roster-renumber-plan.md §2.1–2.2).
-- Against a throwaway database with the migration already applied:
--   printf 'create extension if not exists pgtap with schema extensions;\n' > "$TMPDIR/pgtap-prelude.sql"
--   <runner> "$TMPDIR/pgtap-prelude.sql" supabase/tests/renumber_division_teams_test.sql
-- <runner> is scripts/pgtap-rollback-run.sh configured for that throwaway database.

create function pg_temp.id(p_kind integer, p_number integer)
returns uuid language sql immutable set search_path = '' as $$
  select ('c0d7900' || p_kind::text || '-0000-4000-8000-' || pg_catalog.lpad(p_number::text, 12, '0'))::uuid
$$;

create function pg_temp.t(n integer) returns uuid language sql immutable as $$ select pg_temp.id(1, n) $$;
create function pg_temp.d(n integer) returns uuid language sql immutable as $$ select pg_temp.id(2, n) $$;
create function pg_temp.team(n integer) returns uuid language sql immutable as $$ select pg_temp.id(3, n) $$;

create function pg_temp.renumber(p_user integer, p_tournament uuid, p_division uuid, p_ids uuid[])
returns jsonb language plpgsql as $$
declare
  result jsonb;
  user_id uuid := case when p_user <> 0 then pg_temp.id(0, p_user) end;
begin
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  perform pg_catalog.set_config('request.jwt.claim.sub', coalesce(user_id::text, ''), true);
  perform pg_catalog.set_config('request.jwt.claims',
    pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('sub', user_id, 'role', 'authenticated'))::text, true);
  set local role authenticated;
  select public.renumber_division_teams_v1(p_tournament, p_division, p_ids) into result;
  reset role;
  return result;
end;
$$;

create function pg_temp.teams_md5(p_division uuid default null, p_skip_number boolean default false)
returns text language sql stable set search_path = '' as $$
  select pg_catalog.md5(pg_catalog.jsonb_agg(
    case when p_skip_number then pg_catalog.to_jsonb(t) - 'team_no' else pg_catalog.to_jsonb(t) end
    order by t.id)::text)
  from public.teams as t
  where p_division is null or t.division_id = p_division
$$;

create function pg_temp.rev(p_tournament uuid default pg_temp.t(1))
returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = p_tournament
$$;

create function pg_temp.assert_refusal(
  p_user integer, p_tournament uuid, p_division uuid, p_ids uuid[], p_code text, p_label text
)
returns setof text language plpgsql as $$
declare
  teams_before text := pg_temp.teams_md5();
  rev_before bigint := pg_temp.rev(p_tournament);
  result jsonb;
begin
  result := pg_temp.renumber(p_user, p_tournament, p_division, p_ids);
  return next is(result, pg_catalog.jsonb_build_object('ok', false, 'code', p_code), p_label);
  return next is(pg_temp.teams_md5(), teams_before, p_label || ': all team columns preserved');
  return next is(pg_temp.rev(p_tournament), rev_before, p_label || ': tournament revision preserved');
end;
$$;

create function pg_temp.numbers(p_division uuid)
returns integer[] language sql stable set search_path = '' as $$
  select pg_catalog.array_agg(team_no order by team_no)
  from public.teams where division_id = p_division
$$;

create function pg_temp.ordered_ids(p_division uuid)
returns uuid[] language sql stable set search_path = '' as $$
  select pg_catalog.array_agg(id order by team_no)
  from public.teams where division_id = p_division
$$;

create function pg_temp.matches_md5()
returns text language sql stable set search_path = '' as $$
  select pg_catalog.md5(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(m) order by m.id)::text)
  from public.matches as m
$$;

create function pg_temp.entries_md5()
returns text language sql stable set search_path = '' as $$
  select pg_catalog.md5(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(e) order by e.id)::text)
  from public.stage_entries as e
$$;

-- Three tournaments: one draft with two divisions, another draft owned by the
-- same user, and a published tournament. User 2 owns none of these rows.
insert into auth.users (id, email) values
  (pg_temp.id(0, 1), 'rn1-owner@example.test'),
  (pg_temp.id(0, 2), 'rn1-other@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  (pg_temp.t(1), pg_temp.id(0, 1), 'RN1 Draft', 'rn1-draft'),
  (pg_temp.t(2), pg_temp.id(0, 1), 'RN1 Other', 'rn1-other'),
  (pg_temp.t(3), pg_temp.id(0, 1), 'RN1 Published', 'rn1-published');
insert into public.divisions (id, tournament_id, name, division_order) values
  (pg_temp.d(1), pg_temp.t(1), 'Sparse', 1),
  (pg_temp.d(2), pg_temp.t(1), 'Dense', 2),
  (pg_temp.d(3), pg_temp.t(2), 'Overflow', 1),
  (pg_temp.d(4), pg_temp.t(3), 'Published', 1);
insert into public.teams (
  id, tournament_id, division_id, team_no, name, org, seed, leader, manager, coach,
  member_1, member_2, member_3, member_4
) values
  (pg_temp.team(1), pg_temp.t(1), pg_temp.d(1), 1, '甲', '大同', 1, '甲領隊', '甲管理', '甲教練', '甲一', '甲二', '甲三', '甲四'),
  (pg_temp.team(2), pg_temp.t(1), pg_temp.d(1), 2, '乙', '一心', null, null, null, null, '乙一', null, null, null),
  (pg_temp.team(3), pg_temp.t(1), pg_temp.d(1), 5, '丙', null, null, null, null, null, null, null, null, null),
  (pg_temp.team(4), pg_temp.t(1), pg_temp.d(2), 1, '丁', null, null, null, null, null, null, null, null, null),
  (pg_temp.team(5), pg_temp.t(1), pg_temp.d(2), 2, '戊', null, null, null, null, null, null, null, null, null),
  (pg_temp.team(6), pg_temp.t(2), pg_temp.d(3), 2147483647, '己', null, null, null, null, null, null, null, null, null),
  (pg_temp.team(7), pg_temp.t(3), pg_temp.d(4), 1, '庚', null, null, null, null, null, null, null, null, null),
  (pg_temp.team(8), pg_temp.t(3), pg_temp.d(4), 2, '辛', null, null, null, null, null, null, null, null, null);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
values (pg_temp.id(4, 1), pg_temp.t(1), pg_temp.d(1), 1, 'Final', 'single_elim',
  '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, seed_in_stage) values
  (pg_temp.t(1), pg_temp.d(1), pg_temp.id(4, 1), pg_temp.team(1), 1),
  (pg_temp.t(1), pg_temp.d(1), pg_temp.id(4, 1), pg_temp.team(2), 2);
insert into public.matches (tournament_id, division_id, stage_id, match_key, round_no,
                            team_a_id, team_b_id, court_no, scheduled_at, match_no)
values (pg_temp.t(1), pg_temp.d(1), pg_temp.id(4, 1), 'se:r1:m1', 1,
  pg_temp.team(1), pg_temp.team(2), 1, '2026-12-12 09:00+08', 1);
insert into public.division_roster_confirmations (division_id, tournament_id, confirmed_by, confirmed_at, legacy)
values (pg_temp.d(1), pg_temp.t(1), pg_temp.id(0, 1), pg_catalog.now(), false);
update public.tournaments set is_public = true, published_at = pg_catalog.now()
where id = pg_temp.t(3);

create temporary table saved as
select pg_temp.teams_md5(pg_temp.d(1), true) as fields_without_number,
  pg_temp.teams_md5(pg_temp.d(2)) as other_division,
  pg_temp.teams_md5(pg_temp.d(3)) as other_tournament,
  pg_temp.teams_md5(pg_temp.d(4)) as published_tournament,
  pg_temp.matches_md5() as matches,
  pg_temp.entries_md5() as entries,
  (select pg_catalog.to_jsonb(c) from public.division_roster_confirmations as c
   where c.division_id = pg_temp.d(1)) as confirmation;

select is(
  (select p.prosecdef::text || '|' || (p.proconfig = array['search_path=""'])::text || '|'
     || pg_catalog.pg_get_userbyid(p.proowner) || '|' || p.provolatile::text
   from pg_catalog.pg_proc as p
   where p.oid = 'public.renumber_division_teams_v1(uuid, uuid, uuid[])'::regprocedure),
  'true|true|postgres|v', 'RPC: SECURITY DEFINER, empty search_path, owner postgres, volatile');
select ok(
  has_function_privilege('authenticated', 'public.renumber_division_teams_v1(uuid, uuid, uuid[])', 'EXECUTE')
  and not has_function_privilege('anon', 'public.renumber_division_teams_v1(uuid, uuid, uuid[])', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.renumber_division_teams_v1(uuid, uuid, uuid[])', 'EXECUTE')
  and not has_function_privilege('public', 'public.renumber_division_teams_v1(uuid, uuid, uuid[])', 'EXECUTE'),
  'RPC: EXECUTE for authenticated only');

set local role anon;
select throws_ok(
  format('select public.renumber_division_teams_v1(%L, %L, %L)', pg_temp.t(1), pg_temp.d(1),
    array[pg_temp.team(3), pg_temp.team(2), pg_temp.team(1)]),
  '42501', null, 'AUTH: anon cannot execute the RPC');
reset role;

select is(pg_temp.renumber(1, pg_temp.t(1), pg_temp.d(1), array[pg_temp.team(3), pg_temp.team(2), pg_temp.team(1)]),
  '{"ok":true,"changed":2}'::jsonb, 'OWNER: reorders a sparse roster and counts only changed teams');
select is(pg_temp.ordered_ids(pg_temp.d(1)), array[pg_temp.team(3), pg_temp.team(2), pg_temp.team(1)],
  'OWNER: array determines the final order');
select is(pg_temp.numbers(pg_temp.d(1)), array[1, 2, 3], 'OWNER: dense 1..3 with no temporary numbers left');
select is(pg_temp.teams_md5(pg_temp.d(1), true), (select fields_without_number from saved),
  'OWNER: preserves all team fields except team_no, including ids, seeds, and staff');
select is(pg_temp.teams_md5(pg_temp.d(2)), (select other_division from saved), 'OWNER: preserves the other division');
select is(pg_temp.teams_md5(pg_temp.d(3)), (select other_tournament from saved), 'OWNER: preserves the other tournament');
select is(pg_temp.teams_md5(pg_temp.d(4)), (select published_tournament from saved), 'OWNER: preserves the published tournament');
select is(pg_temp.matches_md5(), (select matches from saved), 'OWNER: preserves all matches');
select is(pg_temp.entries_md5(), (select entries from saved), 'OWNER: preserves all stage entries');
select is(
  (select pg_catalog.to_jsonb(c) from public.division_roster_confirmations as c where c.division_id = pg_temp.d(1)),
  (select confirmation from saved), 'OWNER: preserves the roster confirmation row');

create temporary table before_noop as select pg_temp.rev() as revision, pg_temp.teams_md5() as teams;
select is(pg_temp.renumber(1, pg_temp.t(1), pg_temp.d(1), array[pg_temp.team(3), pg_temp.team(2), pg_temp.team(1)]),
  '{"ok":true,"changed":0}'::jsonb, 'NO OP: repeating the current order changes zero rows');
select is(pg_temp.rev(), (select revision from before_noop), 'NO OP: schedule_revision is unchanged');
select is(pg_temp.teams_md5(), (select teams from before_noop), 'NO OP: teams are unchanged');
select is(pg_temp.numbers(pg_temp.d(1)), array[1, 2, 3], 'NO OP: no temporary numbers left');

select * from pg_temp.assert_refusal(2, pg_temp.t(1), pg_temp.d(1),
  array[pg_temp.team(1), pg_temp.team(2), pg_temp.team(3)], 'not_found', 'AUTH: non-owner directly calls another tenant');
select * from pg_temp.assert_refusal(0, pg_temp.t(1), pg_temp.d(1),
  array[pg_temp.team(1), pg_temp.team(2), pg_temp.team(3)], 'not_found', 'AUTH: missing user claim');
select * from pg_temp.assert_refusal(1, pg_temp.t(1), pg_temp.d(3),
  array[pg_temp.team(6)], 'not_found', 'SCOPE: owner supplies a division from their other tournament');
select * from pg_temp.assert_refusal(1, pg_temp.t(3), pg_temp.d(4),
  array[pg_temp.team(8), pg_temp.team(7)], 'published', 'LOCK: published roster cannot be reordered');
select * from pg_temp.assert_refusal(1, pg_temp.t(1), pg_temp.d(1),
  array[pg_temp.team(1), pg_temp.team(2)], 'roster_changed', 'SET: missing a team');
select * from pg_temp.assert_refusal(1, pg_temp.t(1), pg_temp.d(1),
  array[pg_temp.team(1), pg_temp.team(2), pg_temp.team(3), pg_temp.team(4)], 'roster_changed', 'SET: extra team from another division');
select * from pg_temp.assert_refusal(1, pg_temp.t(1), pg_temp.d(1),
  array[pg_temp.team(1), pg_temp.team(2), pg_temp.team(4)], 'roster_changed', 'SET: equal-sized list includes a foreign team');
select * from pg_temp.assert_refusal(1, pg_temp.t(1), pg_temp.d(1),
  array[pg_temp.team(1), pg_temp.team(2), pg_temp.team(2)], 'roster_changed', 'SET: duplicate team');
select * from pg_temp.assert_refusal(1, pg_temp.t(1), pg_temp.d(1),
  array[pg_temp.team(1), pg_temp.team(2), null], 'invalid_payload', 'INPUT: null element');
select * from pg_temp.assert_refusal(1, pg_temp.t(1), pg_temp.d(1), array[]::uuid[],
  'invalid_payload', 'INPUT: empty array');
select * from pg_temp.assert_refusal(1, pg_temp.t(1), pg_temp.d(1),
  pg_catalog.array_fill(pg_temp.team(1), array[201]), 'invalid_payload', 'INPUT: over 200 IDs');
select * from pg_temp.assert_refusal(1, pg_temp.t(1), pg_temp.d(1),
  array[[pg_temp.team(1), pg_temp.team(2), pg_temp.team(3)]], 'invalid_payload', 'INPUT: two-dimensional array');
select * from pg_temp.assert_refusal(1, pg_temp.t(1), pg_temp.d(1), null,
  'invalid_payload', 'INPUT: null array');
select * from pg_temp.assert_refusal(1, null, pg_temp.d(1), array[pg_temp.team(1)],
  'invalid_payload', 'INPUT: null tournament ID');
select * from pg_temp.assert_refusal(1, pg_temp.t(1), null, array[pg_temp.team(1)],
  'invalid_payload', 'INPUT: null division ID');
select * from pg_temp.assert_refusal(1, pg_temp.t(2), pg_temp.d(3), array[pg_temp.team(6)],
  'invalid_state', 'OVERFLOW: temporary number would exceed integer range');

select is(pg_temp.renumber(1, pg_temp.t(1), pg_temp.d(1), array[pg_temp.team(2), pg_temp.team(3), pg_temp.team(1)]),
  '{"ok":true,"changed":2}'::jsonb, 'SWAP: exchanges two existing team numbers without a unique violation');
select is(pg_temp.ordered_ids(pg_temp.d(1)), array[pg_temp.team(2), pg_temp.team(3), pg_temp.team(1)],
  'SWAP: final order matches request');
select is(pg_temp.numbers(pg_temp.d(1)), array[1, 2, 3], 'SWAP: dense 1..3 with no temporary numbers left');

-- Ordinality starts at one even when PostgreSQL array subscripts start at zero.
select is(pg_temp.renumber(1, pg_temp.t(1), pg_temp.d(2),
    format('[0:1]={%s,%s}', pg_temp.team(5), pg_temp.team(4))::uuid[]),
  '{"ok":true,"changed":2}'::jsonb, 'ORDINALITY: accepts one-dimensional arrays with a zero lower bound');
select is(pg_temp.ordered_ids(pg_temp.d(2)), array[pg_temp.team(5), pg_temp.team(4)],
  'ORDINALITY: final order matches the zero-based array');
select is(pg_temp.numbers(pg_temp.d(2)), array[1, 2], 'ORDINALITY: dense 1..2 with no temporary numbers left');

select * from finish();
rollback;
