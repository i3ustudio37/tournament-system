begin;
select plan(97);
-- M14 (#168 S1): override_advancement_v1 / revert_advancement_override_v1,
-- their tables, and cancel_tournament clearing overrides.
-- Plan: docs/advancement-override-plan.md, "S1 → 驗收 1".
--
-- Run ONLY in the rollback runner (pgTAP is installed inside the same
-- rolled-back transaction when the DB does not have it). Before M13/M14 were
-- applied to the local DB:
--   printf 'create extension if not exists pgtap with schema extensions;\n' > /tmp/pgtap-prelude.sql
--   scripts/pgtap-rollback-run.sh \
--     /tmp/pgtap-prelude.sql \
--     supabase/migrations/20261015090000_push_notifications.sql \
--     supabase/migrations/20261021090000_advancement_overrides.sql \
--     supabase/tests/advancement_overrides_test.sql
-- If M13/M14 are later applied to the local DB, drop those two migration
-- arguments. The READ section expects M15 (20261021150000_tie_note_privacy.sql):
-- with M15 applied locally, pass only the prelude and this test; without it,
-- pass the M15 migration after M14. The PRIV and READ anon checks expect M18c
-- (#181 S3, 20261023120000_revoke_public_child_reads.sql): anon reads the
-- public override columns only through get_public_board_v1; without M18c
-- applied locally, pass that migration last, before the test.
--   scripts/pgtap-rollback-run.sh /tmp/pgtap-prelude.sql supabase/tests/advancement_overrides_test.sql
--
-- Tournaments:
--   TA  2 groups x 3, advanceCount 4 -> single_elim draw-v1, bracket 4 (case i)
--       rejections, RLS, chains, reverts, timing, cancel_tournament.
--   TB  3 groups x 3, advanceCount 6 -> draw-v1 byeRule draw (case ii).
--   TC  3 groups x 3, advanceCount 6 -> draw-v1 byeRule fill-best-next (case iii).
--   TD  2 groups x 3 + one non-entrant -> crossover-v1, no snapshot: apply
--       alone would accept these rosters, so only the wrapper can reject.

create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql set search_path = '' as $$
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

create function pg_temp.begin_anon()
returns void language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', '', true);
  perform pg_catalog.set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;

create function pg_temp.ao_team(p_number integer)
returns uuid language sql immutable set search_path = '' as $$
  select ('a0140000-0000-4000-8000-' || pg_catalog.lpad(pg_catalog.to_hex(p_number), 12, '0'))::uuid
$$;

-- An advancement snapshot exactly as planNextStageDraw writes it.
-- p_seeds: [{t: team number, g, r, s: 'qualified'|'fill', o: fill order}] in
-- seed order; p_order: the bracket's seed order (1,4,2,3 / 1,8,4,5,2,7,3,6).
create function pg_temp.ao_snapshot(
  p_group_count integer, p_bye_rule text, p_method text, p_seeds jsonb, p_order integer[]
)
returns jsonb language sql immutable set search_path = '' as $$
  with seed as (
    select listed.ord::integer as seed_no,
           pg_temp.ao_team((listed.v ->> 't')::integer) as team_id,
           (listed.v ->> 'g')::integer as g,
           (listed.v ->> 'r')::integer as r,
           listed.v ->> 's' as source,
           (listed.v ->> 'o')::integer as fill_order
    from pg_catalog.jsonb_array_elements(p_seeds) with ordinality as listed(v, ord)
  ),
  slot as (
    select k, p_order[2 * k - 1] as sa, p_order[2 * k] as sb
    from pg_catalog.generate_series(1, pg_catalog.cardinality(p_order) / 2) as k
  ),
  paired as (
    select slot.k, a.team_id as team_a, b.team_id as team_b
    from slot
    left join seed as a on a.seed_no = slot.sa
    left join seed as b on b.seed_no = slot.sb
  )
  select pg_catalog.jsonb_build_object(
    'version', 1, 'kind', 'advancement', 'method', p_method, 'pairingRule', 'draw-v1',
    'byeRule', p_bye_rule, 'sourceGroupCount', p_group_count,
    'inputTeamIds', (select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(team_id) order by team_id) from seed),
    'qualified', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'teamId', team_id, 'group', g, 'rank', r) order by g, r)
      from seed where source = 'qualified'),
    'fillers', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'teamId', team_id, 'group', g, 'rank', r, 'order', fill_order) order by fill_order)
      from seed where source = 'fill'), '[]'::jsonb),
    'seeds', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'seed', seed_no, 'teamId', team_id, 'group', g, 'rank', r, 'source', source) order by seed_no)
      from seed),
    'byeTeamIds', coalesce((select pg_catalog.jsonb_agg(
        pg_catalog.to_jsonb(coalesce(team_a, team_b)) order by k)
      from paired where team_a is null or team_b is null), '[]'::jsonb),
    'firstRound', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'matchKey', 'se:r1:m' || k, 'teamAId', team_a, 'teamBId', team_b) order by k)
      from paired)
  )
$$;

-- The plan's "快照替換": replace one team id, keep every seat.
--   inputTeamIds: replaced, then re-sorted by uuid; qualified/seeds: teamId
--   replaced, group/rank kept; byeTeamIds and firstRound: replaced in place;
--   fillers: unchanged.
create function pg_temp.ao_swap(p_snapshot jsonb, p_from uuid, p_to uuid)
returns jsonb language sql immutable set search_path = '' as $$
  select p_snapshot || pg_catalog.jsonb_build_object(
    'inputTeamIds', (
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(id) order by id)
      from (
        select case when (item.value #>> '{}')::uuid = p_from then p_to
                    else (item.value #>> '{}')::uuid end as id
        from pg_catalog.jsonb_array_elements(p_snapshot -> 'inputTeamIds') as item(value)
      ) as ids
    ),
    'qualified', (
      select pg_catalog.jsonb_agg(case when (item.value ->> 'teamId')::uuid = p_from
          then item.value || pg_catalog.jsonb_build_object('teamId', p_to)
          else item.value end order by item.ord)
      from pg_catalog.jsonb_array_elements(p_snapshot -> 'qualified') with ordinality as item(value, ord)
    ),
    'seeds', (
      select pg_catalog.jsonb_agg(case when (item.value ->> 'teamId')::uuid = p_from
          then item.value || pg_catalog.jsonb_build_object('teamId', p_to)
          else item.value end order by item.ord)
      from pg_catalog.jsonb_array_elements(p_snapshot -> 'seeds') with ordinality as item(value, ord)
    ),
    'byeTeamIds', coalesce((
      select pg_catalog.jsonb_agg(case when (item.value #>> '{}')::uuid = p_from
          then pg_catalog.to_jsonb(p_to) else item.value end order by item.ord)
      from pg_catalog.jsonb_array_elements(p_snapshot -> 'byeTeamIds') with ordinality as item(value, ord)
    ), '[]'::jsonb),
    'firstRound', (
      select pg_catalog.jsonb_agg(item.value || pg_catalog.jsonb_build_object(
          'teamAId', case when (item.value ->> 'teamAId')::uuid = p_from
            then pg_catalog.to_jsonb(p_to) else item.value -> 'teamAId' end,
          'teamBId', case when (item.value ->> 'teamBId')::uuid = p_from
            then pg_catalog.to_jsonb(p_to) else item.value -> 'teamBId' end
        ) order by item.ord)
      from pg_catalog.jsonb_array_elements(p_snapshot -> 'firstRound') with ordinality as item(value, ord)
    )
  )
$$;

create function pg_temp.ao_entries(p_snapshot jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', seed.value -> 'teamId',
    'group_no', null,
    'seed_in_stage', (seed.value ->> 'seed')::integer
  ) order by (seed.value ->> 'seed')::integer), '[]'::jsonb)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'seeds') as seed(value)
$$;

create function pg_temp.ao_fills(p_tournament_id uuid, p_stage_id uuid, p_snapshot jsonb)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'match_id', match.id,
    'team_a_id', first_round.value -> 'teamAId',
    'team_b_id', first_round.value -> 'teamBId'
  ) order by match.match_key), '[]'::jsonb)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'firstRound') as first_round(value)
  join public.matches as match
    on match.tournament_id = p_tournament_id
   and match.stage_id = p_stage_id
   and match.match_key = first_round.value ->> 'matchKey'
$$;

-- Crossover roster (TD): seeds in order; fills m1 = 1 v 4, m2 = 2 v 3.
create function pg_temp.ao_plain_entries(p_teams integer[])
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', pg_temp.ao_team(item.team_no), 'group_no', null, 'seed_in_stage', item.position
  ) order by item.position)
  from pg_catalog.unnest(p_teams) with ordinality as item(team_no, position)
$$;
create function pg_temp.ao_plain_fills(p_tournament_id uuid, p_stage_id uuid, p_teams integer[])
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'match_id', match.id,
    'team_a_id', pg_temp.ao_team(case match.match_key when 'se:r1:m1' then p_teams[1] else p_teams[2] end),
    'team_b_id', pg_temp.ao_team(case match.match_key when 'se:r1:m1' then p_teams[4] else p_teams[3] end)
  ) order by match.match_key)
  from public.matches as match
  where match.tournament_id = p_tournament_id and match.stage_id = p_stage_id and match.round_no = 1
$$;

create function pg_temp.ao_rev(p_tournament_id uuid)
returns bigint language sql stable set search_path = '' as $$
  select tournament.schedule_revision from public.tournaments as tournament
  where tournament.id = p_tournament_id
$$;

-- Every row an override call could touch, for "nothing was written" checks.
create function pg_temp.ao_state(p_tournament_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'revision', (select tournament.schedule_revision from public.tournaments as tournament
      where tournament.id = p_tournament_id),
    'entries', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry) order by entry.stage_id, entry.team_id)
      from public.stage_entries as entry where entry.tournament_id = p_tournament_id), '[]'::jsonb),
    'matches', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match) order by match.id)
      from public.matches as match where match.tournament_id = p_tournament_id), '[]'::jsonb),
    'draws', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(draw) order by draw.stage_id, draw.version)
      from public.stage_draws as draw where draw.tournament_id = p_tournament_id), '[]'::jsonb),
    'draw_audits', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(audit) order by audit.id)
      from public.stage_draw_audits as audit where audit.tournament_id = p_tournament_id), '[]'::jsonb),
    'overrides', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(o) order by o.id)
      from public.stage_advancement_overrides as o where o.tournament_id = p_tournament_id), '[]'::jsonb),
    'override_audits', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a) order by a.id)
      from public.stage_advancement_override_audits as a where a.tournament_id = p_tournament_id), '[]'::jsonb)
  )
$$;

-- Owner-side call: entries and fills derived from the snapshot.
create function pg_temp.ao_record(
  p_tournament_id uuid, p_target uuid, p_revision bigint, p_team integer, p_kind text,
  p_reason text, p_replacement integer, p_snapshot jsonb
)
returns jsonb language sql volatile set search_path = '' as $$
  select public.override_advancement_v1(
    p_tournament_id, p_revision, p_target, pg_temp.ao_team(p_team), p_kind, p_reason,
    pg_temp.ao_team(p_replacement), pg_temp.ao_entries(p_snapshot),
    pg_temp.ao_fills(p_tournament_id, p_target, p_snapshot), p_snapshot
  )
$$;
create function pg_temp.ao_revert(
  p_tournament_id uuid, p_target uuid, p_revision bigint, p_team integer,
  p_reason text, p_snapshot jsonb
)
returns jsonb language sql volatile set search_path = '' as $$
  select public.revert_advancement_override_v1(
    p_tournament_id, p_revision, p_target, pg_temp.ao_team(p_team), p_reason,
    pg_temp.ao_entries(p_snapshot), pg_temp.ao_fills(p_tournament_id, p_target, p_snapshot),
    p_snapshot
  )
$$;

grant execute on all functions in schema pg_temp to authenticated;

create temporary table ao_saved(label text primary key, value jsonb not null);
grant select, insert on ao_saved to authenticated;

-- Fixtures --------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000a1401', 'm14-owner@example.test'),
  ('00000000-0000-4000-8000-0000000a1402', 'm14-intruder@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-0000000a1401', '00000000-0000-4000-8000-0000000a1401', 'M14 A', 'm14-ovr-a'),
  ('10000000-0000-4000-8000-0000000a1402', '00000000-0000-4000-8000-0000000a1401', 'M14 B', 'm14-ovr-b'),
  ('10000000-0000-4000-8000-0000000a1403', '00000000-0000-4000-8000-0000000a1401', 'M14 C', 'm14-ovr-c'),
  ('10000000-0000-4000-8000-0000000a1404', '00000000-0000-4000-8000-0000000a1401', 'M14 D', 'm14-ovr-d');
insert into public.divisions (id, tournament_id, name, division_order)
select ('20000000-0000-4000-8000-0000000a140' || n::text)::uuid,
       ('10000000-0000-4000-8000-0000000a140' || n::text)::uuid, 'Main', 1
from pg_catalog.generate_series(1, 4) as n;
-- Team number n: tournament (n / 10) + 1, group ((n % 10) - 1) / 3 + 1.
-- 7 (TA) and 37 (TD) are division teams outside the source stage; 38 is a
-- fourth group-1 entrant of TD's source stage.
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.ao_team(n),
       ('10000000-0000-4000-8000-0000000a140' || (n / 10 + 1)::text)::uuid,
       ('20000000-0000-4000-8000-0000000a140' || (n / 10 + 1)::text)::uuid,
       'Team ' || n::text, n % 10
from pg_catalog.unnest(array[1,2,3,4,5,6,7, 11,12,13,14,15,16,17,18,19,
  21,22,23,24,25,26,27,28,29, 31,32,33,34,35,36,37,38]) as n;
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-0000000a1411', '10000000-0000-4000-8000-0000000a1401', '20000000-0000-4000-8000-0000000a1401', 1, 'Groups', 'round_robin',
    '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":4,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000a1412', '10000000-0000-4000-8000-0000000a1401', '20000000-0000-4000-8000-0000000a1401', 2, 'Final', 'single_elim',
    '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"pairingRule":"draw-v1"}'),
  ('50000000-0000-4000-8000-0000000a1421', '10000000-0000-4000-8000-0000000a1402', '20000000-0000-4000-8000-0000000a1402', 1, 'Groups', 'round_robin',
    '{"format":"round_robin","groupCount":3,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":6,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000a1422', '10000000-0000-4000-8000-0000000a1402', '20000000-0000-4000-8000-0000000a1402', 2, 'Final', 'single_elim',
    '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"pairingRule":"draw-v1","byeRule":"draw"}'),
  ('50000000-0000-4000-8000-0000000a1431', '10000000-0000-4000-8000-0000000a1403', '20000000-0000-4000-8000-0000000a1403', 1, 'Groups', 'round_robin',
    '{"format":"round_robin","groupCount":3,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":6,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000a1432', '10000000-0000-4000-8000-0000000a1403', '20000000-0000-4000-8000-0000000a1403', 2, 'Final', 'single_elim',
    '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"pairingRule":"draw-v1","byeRule":"fill-best-next"}'),
  ('50000000-0000-4000-8000-0000000a1441', '10000000-0000-4000-8000-0000000a1404', '20000000-0000-4000-8000-0000000a1404', 1, 'Groups', 'round_robin',
    '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":4,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000a1442', '10000000-0000-4000-8000-0000000a1404', '20000000-0000-4000-8000-0000000a1404', 2, 'Final', 'single_elim',
    '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"pairingRule":"crossover-v1"}');
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select ('10000000-0000-4000-8000-0000000a140' || (n / 10 + 1)::text)::uuid,
       ('20000000-0000-4000-8000-0000000a140' || (n / 10 + 1)::text)::uuid,
       ('50000000-0000-4000-8000-0000000a14' || (n / 10 + 1)::text || '1')::uuid,
       pg_temp.ao_team(n), case when n = 38 then 1 else ((n % 10) - 1) / 3 + 1 end, n % 10
from pg_catalog.unnest(array[1,2,3,4,5,6, 11,12,13,14,15,16,17,18,19,
  21,22,23,24,25,26,27,28,29, 31,32,33,34,35,36,38]) as n;
insert into public.matches (tournament_id, division_id, stage_id, match_key, round_no)
select ('10000000-0000-4000-8000-0000000a140' || t::text)::uuid,
       ('20000000-0000-4000-8000-0000000a140' || t::text)::uuid,
       ('50000000-0000-4000-8000-0000000a14' || t::text || '2')::uuid,
       keys.match_key, keys.round_no
from pg_catalog.generate_series(1, 4) as t
cross join lateral (
  select 'se:r1:m' || m as match_key, 1 as round_no
  from pg_catalog.generate_series(1, case when t in (1, 4) then 2 else 4 end) as m
  union all
  select 'se:r2:m' || m, 2
  from pg_catalog.generate_series(1, case when t in (1, 4) then 1 else 2 end) as m
) as keys;
update public.tournaments set is_public = true, published_at = pg_catalog.now()
where id = '10000000-0000-4000-8000-0000000a1401';

insert into ao_saved values
  ('a_base', pg_temp.ao_snapshot(2, null, 'draw-v1',
    '[{"t":1,"g":1,"r":1,"s":"qualified"},{"t":4,"g":2,"r":1,"s":"qualified"},
      {"t":2,"g":1,"r":2,"s":"qualified"},{"t":5,"g":2,"r":2,"s":"qualified"}]',
    array[1,4,2,3])),
  ('b_base', pg_temp.ao_snapshot(3, 'draw', 'draw-v1',
    '[{"t":11,"g":1,"r":1,"s":"qualified"},{"t":14,"g":2,"r":1,"s":"qualified"},
      {"t":17,"g":3,"r":1,"s":"qualified"},{"t":12,"g":1,"r":2,"s":"qualified"},
      {"t":15,"g":2,"r":2,"s":"qualified"},{"t":18,"g":3,"r":2,"s":"qualified"}]',
    array[1,8,4,5,2,7,3,6])),
  ('c_base', pg_temp.ao_snapshot(3, 'fill-best-next', 'fill-best-next',
    '[{"t":21,"g":1,"r":1,"s":"qualified"},{"t":24,"g":2,"r":1,"s":"qualified"},
      {"t":27,"g":3,"r":1,"s":"qualified"},{"t":22,"g":1,"r":2,"s":"qualified"},
      {"t":25,"g":2,"r":2,"s":"qualified"},{"t":28,"g":3,"r":2,"s":"qualified"},
      {"t":23,"g":1,"r":3,"s":"fill","o":1},{"t":26,"g":2,"r":3,"s":"fill","o":2}]',
    array[1,8,4,5,2,7,3,6]));
insert into ao_saved
select 'a_1', pg_temp.ao_swap(value, pg_temp.ao_team(2), pg_temp.ao_team(3)) from ao_saved where label = 'a_base';
insert into ao_saved
select 'a_2', pg_temp.ao_swap(value, pg_temp.ao_team(5), pg_temp.ao_team(6)) from ao_saved where label = 'a_1';
insert into ao_saved
select 'b_1', pg_temp.ao_swap(value, pg_temp.ao_team(11), pg_temp.ao_team(13)) from ao_saved where label = 'b_base';
insert into ao_saved
select 'c_1', pg_temp.ao_swap(value, pg_temp.ao_team(28), pg_temp.ao_team(29)) from ao_saved where label = 'c_base';

-- 0. Objects and privileges ------------------------------------------------------
select is(
  (select pg_catalog.array_agg(p.proowner::regrole::text order by p.proname)
   from pg_catalog.pg_proc as p
   where p.oid in ('public.override_advancement_v1(uuid,bigint,uuid,uuid,text,text,uuid,jsonb,jsonb,jsonb)'::regprocedure,
                   'public.revert_advancement_override_v1(uuid,bigint,uuid,uuid,text,jsonb,jsonb,jsonb)'::regprocedure)),
  array['postgres', 'postgres'], 'PRIV: both RPCs are owned by postgres');
select ok(
  (select pg_catalog.bool_and(p.prosecdef and p.proconfig = array['search_path=""'])
   from pg_catalog.pg_proc as p
   where p.oid in ('public.override_advancement_v1(uuid,bigint,uuid,uuid,text,text,uuid,jsonb,jsonb,jsonb)'::regprocedure,
                   'public.revert_advancement_override_v1(uuid,bigint,uuid,uuid,text,jsonb,jsonb,jsonb)'::regprocedure)),
  'PRIV: both RPCs are SECURITY DEFINER with an empty search_path');
select is(
  (select pg_catalog.array_agg(acl.grantee::regrole::text order by acl.grantee::regrole::text)
   from pg_catalog.pg_proc as p, pg_catalog.aclexplode(p.proacl) as acl
   where p.oid = 'public.override_advancement_v1(uuid,bigint,uuid,uuid,text,text,uuid,jsonb,jsonb,jsonb)'::regprocedure
     and acl.privilege_type = 'EXECUTE'),
  array['authenticated', 'postgres'], 'PRIV: override EXECUTE only for authenticated (and the owner)');
select is(
  (select pg_catalog.array_agg(acl.grantee::regrole::text order by acl.grantee::regrole::text)
   from pg_catalog.pg_proc as p, pg_catalog.aclexplode(p.proacl) as acl
   where p.oid = 'public.revert_advancement_override_v1(uuid,bigint,uuid,uuid,text,jsonb,jsonb,jsonb)'::regprocedure
     and acl.privilege_type = 'EXECUTE'),
  array['authenticated', 'postgres'], 'PRIV: revert EXECUTE only for authenticated (and the owner)');
select ok(
  not has_function_privilege('anon', 'public.override_advancement_v1(uuid,bigint,uuid,uuid,text,text,uuid,jsonb,jsonb,jsonb)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.override_advancement_v1(uuid,bigint,uuid,uuid,text,text,uuid,jsonb,jsonb,jsonb)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.revert_advancement_override_v1(uuid,bigint,uuid,uuid,text,jsonb,jsonb,jsonb)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.revert_advancement_override_v1(uuid,bigint,uuid,uuid,text,jsonb,jsonb,jsonb)', 'EXECUTE'),
  'PRIV: anon and service_role cannot execute either RPC');
select ok(
  not has_function_privilege('authenticated', 'private.advancement_override_entry_ids_v1(jsonb)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.advancement_override_team_group_v1(uuid,uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'private.advancement_override_entry_ids_v1(jsonb)', 'EXECUTE')
  and not has_function_privilege('anon', 'private.advancement_override_team_group_v1(uuid,uuid)', 'EXECUTE'),
  'PRIV: the private helpers are not callable by clients');
select is(
  (select pg_catalog.count(*)::integer from pg_catalog.pg_trigger
   where tgrelid in ('public.stage_advancement_overrides'::regclass,
                     'public.stage_advancement_override_audits'::regclass)
     and not tgisinternal
     and tgname not like '%\_notify\_public\_board\_%'
     and tgname !~ '^(zz_)?operation_log_'),
  0, 'PRIV: neither new table carries a (schedule revision) trigger');
select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'public.stage_advancement_overrides'::regclass)
  and (select relrowsecurity from pg_catalog.pg_class where oid = 'public.stage_advancement_override_audits'::regclass),
  'PRIV: RLS is enabled on both tables');
select ok(
  not has_table_privilege('anon', 'public.stage_advancement_override_audits', 'SELECT')
  and not has_table_privilege('service_role', 'public.stage_advancement_override_audits', 'SELECT')
  and not has_table_privilege('authenticated', 'public.stage_advancement_override_audits', 'INSERT,UPDATE,DELETE,TRUNCATE')
  and not has_table_privilege('authenticated', 'public.stage_advancement_overrides', 'INSERT,UPDATE,DELETE,TRUNCATE')
  and not has_table_privilege('anon', 'public.stage_advancement_overrides', 'INSERT,UPDATE,DELETE,TRUNCATE')
  and not has_table_privilege('service_role', 'public.stage_advancement_overrides', 'SELECT,INSERT,UPDATE,DELETE'),
  'PRIV: no client writes; audits are not readable by anon or service_role');
select ok(
  not has_table_privilege('anon', 'public.stage_advancement_overrides', 'SELECT')
  and not has_any_column_privilege('anon', 'public.stage_advancement_overrides', 'SELECT'),
  'PRIV: anon has no table or column SELECT on stage_advancement_overrides (M18c; public reads go through get_public_board_v1)');

-- 1. TA first submission (plain apply) ------------------------------------------
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  public.apply_advancement_v1(
    '10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    pg_temp.ao_entries((select value from ao_saved where label = 'a_base')),
    pg_temp.ao_fills('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
      (select value from ao_saved where label = 'a_base')),
    (select value from ao_saved where label = 'a_base')) ->> 'ok',
  'true', 'SETUP: TA base advancement is applied');
reset role;
insert into ao_saved values ('a_state_0', pg_temp.ao_state('10000000-0000-4000-8000-0000000a1401'));

-- 2. Rejections on TA: none of them writes anything ------------------------------
select pg_temp.begin_anon();
set local role anon;
select throws_ok(
  $$select public.override_advancement_v1(
      '10000000-0000-4000-8000-0000000a1401', 1, '50000000-0000-4000-8000-0000000a1412',
      'a0140000-0000-4000-8000-000000000002', 'disqualified', 'reason',
      'a0140000-0000-4000-8000-000000000003', '[]'::jsonb, '[]'::jsonb, null)$$,
  '42501', null, 'REJECT: anon cannot call override_advancement_v1');
select throws_ok(
  $$select public.revert_advancement_override_v1(
      '10000000-0000-4000-8000-0000000a1401', 1, '50000000-0000-4000-8000-0000000a1412',
      'a0140000-0000-4000-8000-000000000002', 'reason', '[]'::jsonb, '[]'::jsonb, null)$$,
  '42501', null, 'REJECT: anon cannot call revert_advancement_override_v1');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1402');
set local role authenticated;
select is(
  pg_temp.ao_record('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    (select (value ->> 'revision')::bigint from ao_saved where label = 'a_state_0'),
    2, 'disqualified', 'intruder', 3, (select value from ao_saved where label = 'a_1')),
  '{"version":1,"ok":false,"code":"not_found"}'::jsonb, 'REJECT: a non-owner gets not_found from record');
select is(
  pg_temp.ao_revert('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    (select (value ->> 'revision')::bigint from ao_saved where label = 'a_state_0'),
    2, 'intruder', (select value from ao_saved where label = 'a_base')),
  '{"version":1,"ok":false,"code":"not_found"}'::jsonb, 'REJECT: a non-owner gets not_found from revert');
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  pg_temp.ao_record('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401') - 1,
    2, 'disqualified', 'stale', 3, (select value from ao_saved where label = 'a_1')) ->> 'code',
  'stale_revision', 'REJECT: an old revision is stale_revision');
select is(
  pg_temp.ao_record('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    2, 'disqualified', E'  \t\n ', 3, (select value from ao_saved where label = 'a_1')) ->> 'code',
  'invalid_payload', 'REJECT: a blank reason (spaces, tab, newline) is invalid_payload');
select is(
  pg_temp.ao_record('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    2, 'disqualified', null, 3, (select value from ao_saved where label = 'a_1')) ->> 'code',
  'invalid_payload', 'REJECT: a null reason is invalid_payload');
select is(
  pg_temp.ao_record('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    2, 'disqualified', pg_catalog.repeat('理', 201), 3, (select value from ao_saved where label = 'a_1')) ->> 'code',
  'invalid_payload', 'REJECT: a 201-character reason is invalid_payload');
select is(
  pg_temp.ao_record('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    2, 'injured', 'kind', 3, (select value from ao_saved where label = 'a_1')) ->> 'code',
  'invalid_payload', 'REJECT: an unknown kind is invalid_payload');
select is(
  pg_temp.ao_record('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    2, 'disqualified', 'outsider', 7,
    pg_temp.ao_swap((select value from ao_saved where label = 'a_base'), pg_temp.ao_team(2), pg_temp.ao_team(7))) ->> 'code',
  'invalid_payload', 'REJECT: a replacement outside the source stage is invalid_payload');
select is(
  pg_temp.ao_record('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    2, 'disqualified', 'cross group', 6,
    pg_temp.ao_swap((select value from ao_saved where label = 'a_base'), pg_temp.ao_team(2), pg_temp.ao_team(6))) ->> 'code',
  'invalid_payload', 'REJECT: a draw-v1 replacement from another group is invalid_payload');
select is(
  public.override_advancement_v1(
    '10000000-0000-4000-8000-0000000a1401', pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    '50000000-0000-4000-8000-0000000a1412', pg_temp.ao_team(2), 'disqualified', 'still listed',
    pg_temp.ao_team(3),
    pg_temp.ao_entries((select value from ao_saved where label = 'a_1'))
      || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'team_id', pg_temp.ao_team(2), 'group_no', null, 'seed_in_stage', 5)),
    pg_temp.ao_fills('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
      (select value from ao_saved where label = 'a_1')),
    (select value from ao_saved where label = 'a_1')) ->> 'code',
  'invalid_payload', 'REJECT: p_entries still holding the removed team is invalid_payload');
select is(
  public.override_advancement_v1(
    '10000000-0000-4000-8000-0000000a1401', pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    '50000000-0000-4000-8000-0000000a1412', pg_temp.ao_team(2), 'disqualified', 'upper case',
    pg_temp.ao_team(3),
    pg_temp.ao_entries((select value from ao_saved where label = 'a_1'))
      || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'team_id', pg_catalog.upper(pg_temp.ao_team(2)::text), 'group_no', null, 'seed_in_stage', 5)),
    pg_temp.ao_fills('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
      (select value from ao_saved where label = 'a_1')),
    (select value from ao_saved where label = 'a_1')) ->> 'code',
  'invalid_payload', 'REJECT: the removed team in upper case is still caught (ids compared as uuid)');
select is(
  public.override_advancement_v1(
    '10000000-0000-4000-8000-0000000a1401', pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    '50000000-0000-4000-8000-0000000a1412', pg_temp.ao_team(2), 'disqualified', 'missing replacement',
    pg_temp.ao_team(3),
    pg_temp.ao_entries(pg_temp.ao_swap((select value from ao_saved where label = 'a_base'),
      pg_temp.ao_team(2), pg_temp.ao_team(6))),
    pg_temp.ao_fills('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
      (select value from ao_saved where label = 'a_1')),
    (select value from ao_saved where label = 'a_1')) ->> 'code',
  'invalid_payload', 'REJECT: p_entries without the replacement is invalid_payload');
select is(
  public.override_advancement_v1(
    '10000000-0000-4000-8000-0000000a1401', pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    '50000000-0000-4000-8000-0000000a1412', pg_temp.ao_team(2), 'disqualified', 'not an array',
    pg_temp.ao_team(3), '{"team_id":"x"}'::jsonb, '[]'::jsonb,
    (select value from ao_saved where label = 'a_1')) ->> 'code',
  'invalid_payload', 'REJECT: p_entries that is not an array is invalid_payload');
select is(
  public.override_advancement_v1(
    '10000000-0000-4000-8000-0000000a1401', pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    '50000000-0000-4000-8000-0000000a1499', pg_temp.ao_team(2), 'disqualified', 'no stage',
    pg_temp.ao_team(3), '[]'::jsonb, '[]'::jsonb, null) ->> 'code',
  'not_found', 'REJECT: an unknown receiving stage is not_found');
select is(
  public.override_advancement_v1(
    '10000000-0000-4000-8000-0000000a1401', pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    '50000000-0000-4000-8000-0000000a1411', pg_temp.ao_team(2), 'disqualified', 'first stage',
    pg_temp.ao_team(3), '[]'::jsonb, '[]'::jsonb, null) ->> 'code',
  'invalid_payload', 'REJECT: a first stage has no source stage (invalid_payload)');
-- apply_advancement_v1 failures come back unchanged. The wrapper's own checks
-- pass here; apply rejects the stale (unswapped) snapshot.
select is(
  public.override_advancement_v1(
    '10000000-0000-4000-8000-0000000a1401', pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    '50000000-0000-4000-8000-0000000a1412', pg_temp.ao_team(2), 'disqualified', 'old snapshot',
    pg_temp.ao_team(3),
    pg_temp.ao_entries((select value from ao_saved where label = 'a_1')),
    pg_temp.ao_fills('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
      (select value from ao_saved where label = 'a_1')),
    (select value from ao_saved where label = 'a_base')),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb,
  'PASSTHROUGH: apply rejecting the snapshot returns its response as is');
reset role;
-- A code only apply_advancement_v1 produces: draw versions exhausted.
insert into public.stage_draws (tournament_id, division_id, stage_id, version, is_current, snapshot)
values ('10000000-0000-4000-8000-0000000a1401', '20000000-0000-4000-8000-0000000a1401',
  '50000000-0000-4000-8000-0000000a1412', 2147483647, false, '{"kind":"probe"}');
insert into ao_saved values ('a_state_exhausted', pg_temp.ao_state('10000000-0000-4000-8000-0000000a1401'));
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  pg_temp.ao_record('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    2, 'disqualified', 'exhausted', 3, (select value from ao_saved where label = 'a_1')),
  '{"version":1,"ok":false,"code":"version_exhausted"}'::jsonb,
  'PASSTHROUGH: apply''s own version_exhausted code is returned unchanged');
reset role;
select is(pg_temp.ao_state('10000000-0000-4000-8000-0000000a1401'),
  (select value from ao_saved where label = 'a_state_exhausted'),
  'PASSTHROUGH: nothing is written when apply fails');
delete from public.stage_draws
where stage_id = '50000000-0000-4000-8000-0000000a1412' and version = 2147483647;
select is(
  pg_temp.ao_state('10000000-0000-4000-8000-0000000a1401') - 'revision',
  (select value - 'revision' from ao_saved where label = 'a_state_0'),
  'REJECT: no rejected call wrote entries, matches, draws, overrides or audits');
select is(
  (select pg_catalog.count(*)::integer from public.stage_advancement_override_audits
   where tournament_id = '10000000-0000-4000-8000-0000000a1401'),
  0, 'REJECT: no audit row after the rejected calls');

-- 3. Case (i): power-of-two bracket, record t2 -> t3 --------------------------------
insert into ao_saved values ('a_state_1', pg_temp.ao_state('10000000-0000-4000-8000-0000000a1401'));
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  pg_temp.ao_record('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    2, 'disqualified', E' \n' || pg_catalog.repeat('理', 200) || E'\t ', 3,
    (select value from ao_saved where label = 'a_1')),
  pg_catalog.jsonb_build_object('version', 1, 'ok', true,
    'revision', (select (value ->> 'revision')::bigint + 1 from ao_saved where label = 'a_state_1')),
  'CASE i: record succeeds and returns apply''s response (revision + 1)');
reset role;
select is(pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
  (select (value ->> 'revision')::bigint + 1 from ao_saved where label = 'a_state_1'),
  'CASE i: the schedule revision rose by exactly one');
select results_eq(
  $$select stage_id, team_id, kind, replacement_team_id, created_by
    from public.stage_advancement_overrides
    where tournament_id = '10000000-0000-4000-8000-0000000a1401'$$,
  $$values ('50000000-0000-4000-8000-0000000a1411'::uuid, pg_temp.ao_team(2), 'disqualified'::text,
      pg_temp.ao_team(3), '00000000-0000-4000-8000-0000000a1401'::uuid)$$,
  'CASE i: one override row on the SOURCE stage');
select results_eq(
  $$select action, team_id, kind, replacement_team_id, reason, actor
    from public.stage_advancement_override_audits
    where tournament_id = '10000000-0000-4000-8000-0000000a1401'$$,
  $$values ('record'::text, pg_temp.ao_team(2), 'disqualified'::text, pg_temp.ao_team(3),
      pg_catalog.repeat('理', 200), '00000000-0000-4000-8000-0000000a1401'::uuid)$$,
  'CASE i: one record audit with the trimmed 200-character reason');
select results_eq(
  $$select version, is_current from public.stage_draws
    where stage_id = '50000000-0000-4000-8000-0000000a1412' order by version$$,
  $$values (1, false), (2, true)$$,
  'CASE i: a new stage_draws version (2) was written and is current');
select is(
  (select snapshot from public.stage_draws where stage_id = '50000000-0000-4000-8000-0000000a1412' and is_current),
  (select value from ao_saved where label = 'a_1'),
  'CASE i: the current draw is the rewritten snapshot (apply accepted it)');
select is(
  (select snapshot -> 'firstRound' from public.stage_draws
   where stage_id = '50000000-0000-4000-8000-0000000a1412' and is_current),
  '[{"matchKey":"se:r1:m1","teamAId":"a0140000-0000-4000-8000-000000000001","teamBId":"a0140000-0000-4000-8000-000000000005"},
    {"matchKey":"se:r1:m2","teamAId":"a0140000-0000-4000-8000-000000000004","teamBId":"a0140000-0000-4000-8000-000000000003"}]'::jsonb,
  'CASE i: firstRound keeps every position; only t2 became t3 (m2 side B)');
select results_eq(
  $$select match_key, team_a_id, team_b_id from public.matches
    where stage_id = '50000000-0000-4000-8000-0000000a1412' and round_no = 1 order by match_key$$,
  $$values ('se:r1:m1'::text, pg_temp.ao_team(1), pg_temp.ao_team(5)),
           ('se:r1:m2'::text, pg_temp.ao_team(4), pg_temp.ao_team(3))$$,
  'CASE i: the first-round matches hold the replacement in the removed team''s slot');
select results_eq(
  $$select team_id, seed_in_stage from public.stage_entries
    where stage_id = '50000000-0000-4000-8000-0000000a1412' order by seed_in_stage$$,
  $$values (pg_temp.ao_team(1), 1), (pg_temp.ao_team(4), 2), (pg_temp.ao_team(3), 3), (pg_temp.ao_team(5), 4)$$,
  'CASE i: the receiving entries seat t3 at t2''s seed');

-- 4. Who can read what (TA is public) ---------------------------------------------
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  (select pg_catalog.count(*)::integer from public.stage_advancement_override_audits
   where tournament_id = '10000000-0000-4000-8000-0000000a1401' and reason is not null),
  1, 'READ: the owner reads the audit, reason included');
reset role;
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1402');
set local role authenticated;
select is(
  (select pg_catalog.count(*)::integer from public.stage_advancement_override_audits),
  0, 'READ: another authenticated user reads no audit row (reason, actor)');
-- M15 (#172): public readers use anon; a signed-in non-owner reads nothing.
select is(
  (select pg_catalog.count(*)::integer from public.stage_advancement_overrides
   where tournament_id = '10000000-0000-4000-8000-0000000a1401'),
  0, 'READ: another authenticated user cannot read the public tournament''s override');
reset role;
-- M15 (#172): the exact policy set (name, command, permissive, roles,
-- predicate, check). A re-run of M14 would add the shared policy back.
select is(
  (select pg_catalog.array_agg(
     policy.polname::text || '|' || policy.polcmd::text || '|' || policy.polpermissive::text || '|'
     || (select pg_catalog.string_agg(role.rolname::text, ',' order by role.rolname)
         from pg_catalog.pg_roles as role where role.oid = any(policy.polroles)) || '|'
     || coalesce(pg_catalog.pg_get_expr(policy.polqual, policy.polrelid), '') || '|'
     || coalesce(pg_catalog.pg_get_expr(policy.polwithcheck, policy.polrelid), '')
     order by policy.polname)
   from pg_catalog.pg_policy as policy
   where policy.polrelid = 'public.stage_advancement_overrides'::pg_catalog.regclass),
  array[
    'stage_advancement_overrides_read_owner|r|true|authenticated|private.owns_tournament(tournament_id)|'
  ],
  'READ: stage_advancement_overrides has exactly the M15 owner (authenticated) SELECT policy (M18c dropped the anon one)');
select pg_temp.begin_anon();
set local role anon;
select throws_ok(
  $$select pg_catalog.count(*) from public.stage_advancement_override_audits$$,
  '42501', null, 'READ: anon cannot read the audit table at all');
select throws_ok(
  $$select stage_id, team_id, kind, replacement_team_id from public.stage_advancement_overrides
    where tournament_id = '10000000-0000-4000-8000-0000000a1401'$$,
  '42501', null, 'READ: anon cannot read the override table directly (M18c)');
select results_eq(
  $$select (item->>'stage_id')::uuid, (item->>'team_id')::uuid, item->>'kind', (item->>'replacement_team_id')::uuid
    from pg_catalog.jsonb_array_elements(public.get_public_board_v1('m14-ovr-a')->'advancement_overrides') as item$$,
  $$values ('50000000-0000-4000-8000-0000000a1411'::uuid, 'a0140000-0000-4000-8000-000000000002'::uuid,
      'disqualified'::text, 'a0140000-0000-4000-8000-000000000003'::uuid)$$,
  'READ: anon reads the public override columns of a public tournament through get_public_board_v1');
select ok(
  not exists (select 1 from pg_catalog.jsonb_array_elements(public.get_public_board_v1('m14-ovr-a')->'advancement_overrides') as item
              where item ? 'created_by'),
  'READ: the board RPC does not expose created_by');
select throws_ok(
  $$select created_by from public.stage_advancement_overrides$$,
  '42501', null, 'READ: anon cannot read created_by');
reset role;

-- 5. More rejections now that t2 is removed ----------------------------------------
insert into ao_saved values ('a_state_2', pg_temp.ao_state('10000000-0000-4000-8000-0000000a1401'));
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  pg_temp.ao_record('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    1, 'withdrawn', 'removed replacement', 2,
    pg_temp.ao_swap((select value from ao_saved where label = 'a_1'), pg_temp.ao_team(1), pg_temp.ao_team(2))) ->> 'code',
  'invalid_payload', 'REJECT: a replacement that is itself removed is invalid_payload');
reset role;
select is(pg_temp.ao_state('10000000-0000-4000-8000-0000000a1401'),
  (select value from ao_saved where label = 'a_state_2'),
  'REJECT: the removed-replacement attempt wrote nothing');

-- 6. Second override while the first "needs a new replacement" -----------------------
-- Say a score correction later made t3 (record 1's replacement) advance on
-- its own: TypeScript then marks record 1 "needs a new replacement" and t2
-- stays out. The SQL roster rule is the same either way: no removed team
-- (t2, t5) in p_entries and this replacement (t6) present.
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  pg_temp.ao_record('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    5, 'withdrawn', 'second', 6, (select value from ao_saved where label = 'a_2')) ->> 'ok',
  'true', 'SECOND: a second override on the same stage succeeds');
reset role;
select is(
  (select pg_catalog.array_agg(team_id order by team_id) from public.stage_advancement_overrides
   where stage_id = '50000000-0000-4000-8000-0000000a1411'),
  array[pg_temp.ao_team(2), pg_temp.ao_team(5)], 'SECOND: both override rows exist');
select is(
  (select snapshot from public.stage_draws where stage_id = '50000000-0000-4000-8000-0000000a1412' and is_current),
  (select value from ao_saved where label = 'a_2'), 'SECOND: the twice-rewritten snapshot is current');

-- 7. Revert (c): another record's removed team is still in p_entries ---------------
insert into ao_saved values ('a_state_3', pg_temp.ao_state('10000000-0000-4000-8000-0000000a1401'));
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  pg_temp.ao_revert('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    2, 'revert c', (select value from ao_saved where label = 'a_1')) ->> 'code',
  'invalid_payload', 'REVERT c: p_entries holding another removed team (t5) is invalid_payload');
select is(
  pg_temp.ao_revert('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    2, '   ', (select value from ao_saved where label = 'a_2')) ->> 'code',
  'invalid_payload', 'REVERT: a blank reason is invalid_payload');
select is(
  pg_temp.ao_revert('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    1, 'no record', (select value from ao_saved where label = 'a_2')) ->> 'code',
  'not_found', 'REVERT: a team without an override is not_found');
select is(
  pg_temp.ao_revert('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401') + 1,
    2, 'stale', (select value from ao_saved where label = 'a_2')) ->> 'code',
  'stale_revision', 'REVERT: a wrong revision is stale_revision');
reset role;
select is(pg_temp.ao_state('10000000-0000-4000-8000-0000000a1401'),
  (select value from ao_saved where label = 'a_state_3'),
  'REVERT c: the rejected reverts wrote nothing');

-- 8. Revert (b): revert record 1 while its replacement t3 stays in p_entries ---------
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  pg_temp.ao_revert('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    2, '  revert b  ', (select value from ao_saved where label = 'a_2')),
  pg_catalog.jsonb_build_object('version', 1, 'ok', true,
    'revision', (select (value ->> 'revision')::bigint + 1 from ao_saved where label = 'a_state_3')),
  'REVERT b: reverting with the replacement still listed succeeds (revision + 1)');
reset role;
select is(
  (select pg_catalog.array_agg(team_id) from public.stage_advancement_overrides
   where stage_id = '50000000-0000-4000-8000-0000000a1411'),
  array[pg_temp.ao_team(5)], 'REVERT b: the reverted override row is gone, the other stays');
select results_eq(
  $$select action, team_id, kind, replacement_team_id, reason
    from public.stage_advancement_override_audits
    where tournament_id = '10000000-0000-4000-8000-0000000a1401'
    order by created_at, id$$,
  $$values ('record'::text, pg_temp.ao_team(2), 'disqualified'::text, pg_temp.ao_team(3), pg_catalog.repeat('理', 200)),
           ('record'::text, pg_temp.ao_team(5), 'withdrawn'::text, pg_temp.ao_team(6), 'second'::text),
           ('revert'::text, pg_temp.ao_team(2), 'disqualified'::text, pg_temp.ao_team(3), 'revert b'::text)$$,
  'REVERT b: the audit gained one revert row; earlier rows are kept');

-- 9. Timing: once a receiving match is in play, nothing is recorded or reverted ------
update public.matches set status = 'playing'::public.match_status
where stage_id = '50000000-0000-4000-8000-0000000a1412' and match_key = 'se:r1:m1';
insert into ao_saved values ('a_state_4', pg_temp.ao_state('10000000-0000-4000-8000-0000000a1401'));
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
-- The roster passed is the current one, unchanged (so apply alone would not
-- see entries_changed); it even still lists t1, the team being removed.
select is(
  public.override_advancement_v1(
    '10000000-0000-4000-8000-0000000a1401', pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    '50000000-0000-4000-8000-0000000a1412', pg_temp.ao_team(1), 'withdrawn', 'too late',
    pg_temp.ao_team(2),
    (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'team_id', team_id, 'group_no', group_no, 'seed_in_stage', seed_in_stage) order by seed_in_stage)
     from public.stage_entries where stage_id = '50000000-0000-4000-8000-0000000a1412'),
    '[]'::jsonb, (select value from ao_saved where label = 'a_2')),
  '{"version":1,"ok":false,"code":"blocked_dependency"}'::jsonb,
  'TIMING: record after kick-off is blocked_dependency even with unchanged entries');
select is(
  pg_temp.ao_revert('10000000-0000-4000-8000-0000000a1401', '50000000-0000-4000-8000-0000000a1412',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),
    5, 'too late', (select value from ao_saved where label = 'a_2')),
  '{"version":1,"ok":false,"code":"blocked_dependency"}'::jsonb,
  'REVERT a: revert after kick-off with unchanged entries is blocked_dependency');
reset role;
select is(pg_temp.ao_state('10000000-0000-4000-8000-0000000a1401'),
  (select value from ao_saved where label = 'a_state_4'),
  'TIMING: neither blocked call left an override row or audit');

-- 10. cancel_tournament clears overrides, keeps the audit -----------------------------
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  public.cancel_tournament('10000000-0000-4000-8000-0000000a1401',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'), 'M14 A') ->> 'ok',
  'true', 'CANCEL: cancel_tournament succeeds');
reset role;
select is(
  (select pg_catalog.count(*)::integer from public.stage_advancement_overrides
   where tournament_id = '10000000-0000-4000-8000-0000000a1401'),
  0, 'CANCEL: no override row is left');
select is(
  (select pg_catalog.count(*)::integer from public.stage_advancement_override_audits
   where tournament_id = '10000000-0000-4000-8000-0000000a1401'),
  3, 'CANCEL: the audit rows are kept');

-- 11. Case (ii): byeRule draw, the removed team holds a bye ---------------------------
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  public.apply_advancement_v1(
    '10000000-0000-4000-8000-0000000a1402', '50000000-0000-4000-8000-0000000a1422',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1402'),
    pg_temp.ao_entries((select value from ao_saved where label = 'b_base')),
    pg_temp.ao_fills('10000000-0000-4000-8000-0000000a1402', '50000000-0000-4000-8000-0000000a1422',
      (select value from ao_saved where label = 'b_base')),
    (select value from ao_saved where label = 'b_base')) ->> 'ok',
  'true', 'SETUP: TB base advancement (two byes) is applied');
reset role;
select ok(
  (select value -> 'byeTeamIds' from ao_saved where label = 'b_base')
    @> pg_catalog.jsonb_build_array(pg_temp.ao_team(11)),
  'CASE ii: t11 holds a bye in the base snapshot');
insert into ao_saved values ('b_state_1', pg_temp.ao_state('10000000-0000-4000-8000-0000000a1402'));
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  pg_temp.ao_record('10000000-0000-4000-8000-0000000a1402', '50000000-0000-4000-8000-0000000a1422',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1402'),
    11, 'withdrawn', 'bye team withdrew', 13, (select value from ao_saved where label = 'b_1')) ->> 'ok',
  'true', 'CASE ii: removing the bye team with a rewritten snapshot succeeds');
reset role;
select is(pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1402'),
  (select (value ->> 'revision')::bigint + 1 from ao_saved where label = 'b_state_1'),
  'CASE ii: revision rose by exactly one');
select is(
  (select snapshot from public.stage_draws where stage_id = '50000000-0000-4000-8000-0000000a1422' and is_current),
  (select value from ao_saved where label = 'b_1'), 'CASE ii: apply accepted the snapshot; it is current');
select is(
  (select pg_catalog.count(*)::integer from public.stage_draws where stage_id = '50000000-0000-4000-8000-0000000a1422'),
  2, 'CASE ii: a second stage_draws version was written');
select is(
  (select snapshot -> 'byeTeamIds' from public.stage_draws
   where stage_id = '50000000-0000-4000-8000-0000000a1422' and is_current),
  pg_catalog.jsonb_build_array(pg_temp.ao_team(13), pg_temp.ao_team(14)),
  'CASE ii: the replacement takes the removed team''s bye');
select is(
  (select pg_catalog.count(*)::integer
   from pg_catalog.jsonb_array_elements((select value -> 'firstRound' from ao_saved where label = 'b_base')) with ordinality as old(v, i)
   join pg_catalog.jsonb_array_elements((select snapshot -> 'firstRound' from public.stage_draws
          where stage_id = '50000000-0000-4000-8000-0000000a1422' and is_current)) with ordinality as new(v, i)
     on new.i = old.i
   cross join lateral (values ('teamAId'), ('teamBId')) as side(k)
   where old.v -> side.k is distinct from new.v -> side.k),
  1, 'CASE ii: firstRound differs from the base in exactly one slot');
select is(
  (select match_key || ':' || team_a_id::text || ':' || coalesce(team_b_id::text, 'bye')
   from public.matches where stage_id = '50000000-0000-4000-8000-0000000a1422' and match_key = 'se:r1:m1'),
  'se:r1:m1:' || pg_temp.ao_team(13)::text || ':bye', 'CASE ii: t13 sits in t11''s bye slot (m1 side A)');

-- 12. Case (iii): fill-best-next -------------------------------------------------
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  public.apply_advancement_v1(
    '10000000-0000-4000-8000-0000000a1403', '50000000-0000-4000-8000-0000000a1432',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1403'),
    pg_temp.ao_entries((select value from ao_saved where label = 'c_base')),
    pg_temp.ao_fills('10000000-0000-4000-8000-0000000a1403', '50000000-0000-4000-8000-0000000a1432',
      (select value from ao_saved where label = 'c_base')),
    (select value from ao_saved where label = 'c_base')) ->> 'ok',
  'true', 'SETUP: TC base advancement (two fillers) is applied');
reset role;
insert into ao_saved values ('c_state_1', pg_temp.ao_state('10000000-0000-4000-8000-0000000a1403'));
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  pg_temp.ao_record('10000000-0000-4000-8000-0000000a1403', '50000000-0000-4000-8000-0000000a1432',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1403'),
    28, 'disqualified', 'fill case', 29, (select value from ao_saved where label = 'c_1')) ->> 'ok',
  'true', 'CASE iii: fill-best-next override with a rewritten snapshot succeeds');
reset role;
select is(pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1403'),
  (select (value ->> 'revision')::bigint + 1 from ao_saved where label = 'c_state_1'),
  'CASE iii: revision rose by exactly one');
select is(
  (select snapshot from public.stage_draws where stage_id = '50000000-0000-4000-8000-0000000a1432' and is_current),
  (select value from ao_saved where label = 'c_1'), 'CASE iii: apply accepted the snapshot; it is current');
select is(
  (select pg_catalog.count(*)::integer from public.stage_draws where stage_id = '50000000-0000-4000-8000-0000000a1432'),
  2, 'CASE iii: a second stage_draws version was written');
select is(
  (select snapshot -> 'fillers' from public.stage_draws
   where stage_id = '50000000-0000-4000-8000-0000000a1432' and is_current),
  (select value -> 'fillers' from ao_saved where label = 'c_base'), 'CASE iii: fillers are unchanged');
select is(
  (select pg_catalog.count(*)::integer
   from pg_catalog.jsonb_array_elements((select value -> 'firstRound' from ao_saved where label = 'c_base')) with ordinality as old(v, i)
   join pg_catalog.jsonb_array_elements((select snapshot -> 'firstRound' from public.stage_draws
          where stage_id = '50000000-0000-4000-8000-0000000a1432' and is_current)) with ordinality as new(v, i)
     on new.i = old.i
   cross join lateral (values ('teamAId'), ('teamBId')) as side(k)
   where old.v -> side.k is distinct from new.v -> side.k
     and new.v -> side.k = pg_catalog.to_jsonb(pg_temp.ao_team(29))
     and old.v -> side.k = pg_catalog.to_jsonb(pg_temp.ao_team(28))),
  1, 'CASE iii: the only firstRound change is t28 -> t29 in the same slot');
select is(
  (select pg_catalog.count(*)::integer
   from pg_catalog.jsonb_array_elements((select value -> 'firstRound' from ao_saved where label = 'c_base')) with ordinality as old(v, i)
   join pg_catalog.jsonb_array_elements((select snapshot -> 'firstRound' from public.stage_draws
          where stage_id = '50000000-0000-4000-8000-0000000a1432' and is_current)) with ordinality as new(v, i)
     on new.i = old.i
   cross join lateral (values ('teamAId'), ('teamBId')) as side(k)
   where old.v -> side.k is distinct from new.v -> side.k),
  1, 'CASE iii: firstRound differs from the base in exactly one slot');

-- 13. TD crossover-v1, no snapshot: rosters apply alone would accept --------------
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  public.apply_advancement_v1(
    '10000000-0000-4000-8000-0000000a1404', '50000000-0000-4000-8000-0000000a1442',
    pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1404'),
    pg_temp.ao_plain_entries(array[31, 34, 32, 35]),
    pg_temp.ao_plain_fills('10000000-0000-4000-8000-0000000a1404', '50000000-0000-4000-8000-0000000a1442', array[31, 34, 32, 35]),
    null) ->> 'ok',
  'true', 'SETUP: TD crossover advancement is applied');
reset role;
insert into ao_saved values ('d_state_1', pg_temp.ao_state('10000000-0000-4000-8000-0000000a1404'));
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  public.override_advancement_v1(
    '10000000-0000-4000-8000-0000000a1404', pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1404'),
    '50000000-0000-4000-8000-0000000a1442', pg_temp.ao_team(32), 'disqualified', 'cross group',
    pg_temp.ao_team(36), pg_temp.ao_plain_entries(array[31, 34, 36, 35]),
    pg_temp.ao_plain_fills('10000000-0000-4000-8000-0000000a1404', '50000000-0000-4000-8000-0000000a1442', array[31, 34, 36, 35]),
    null) ->> 'code',
  'invalid_payload', 'REJECT: crossover-v1 replacement from another group is invalid_payload');
select is(
  public.override_advancement_v1(
    '10000000-0000-4000-8000-0000000a1404', pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1404'),
    '50000000-0000-4000-8000-0000000a1442', pg_temp.ao_team(32), 'disqualified', 'outsider',
    pg_temp.ao_team(37), pg_temp.ao_plain_entries(array[31, 34, 37, 35]),
    pg_temp.ao_plain_fills('10000000-0000-4000-8000-0000000a1404', '50000000-0000-4000-8000-0000000a1442', array[31, 34, 37, 35]),
    null) ->> 'code',
  'invalid_payload', 'REJECT: a division team outside the source stage is invalid_payload');
reset role;
select is(pg_temp.ao_state('10000000-0000-4000-8000-0000000a1404'),
  (select value from ao_saved where label = 'd_state_1'),
  'REJECT: the crossover rejections wrote nothing');
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  public.override_advancement_v1(
    '10000000-0000-4000-8000-0000000a1404', pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1404'),
    '50000000-0000-4000-8000-0000000a1442', pg_temp.ao_team(32), 'disqualified', 'same group',
    pg_temp.ao_team(33), pg_temp.ao_plain_entries(array[31, 34, 33, 35]),
    pg_temp.ao_plain_fills('10000000-0000-4000-8000-0000000a1404', '50000000-0000-4000-8000-0000000a1442', array[31, 34, 33, 35]),
    null) ->> 'ok',
  'true', 'CROSSOVER: a same-group replacement succeeds');
reset role;
insert into ao_saved values ('d_state_2', pg_temp.ao_state('10000000-0000-4000-8000-0000000a1404'));
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  public.override_advancement_v1(
    '10000000-0000-4000-8000-0000000a1404', pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1404'),
    '50000000-0000-4000-8000-0000000a1442', pg_temp.ao_team(31), 'withdrawn', 'taken seat',
    pg_temp.ao_team(33), pg_temp.ao_plain_entries(array[33, 34, 36, 35]),
    pg_temp.ao_plain_fills('10000000-0000-4000-8000-0000000a1404', '50000000-0000-4000-8000-0000000a1442', array[33, 34, 36, 35]),
    null) ->> 'code',
  'invalid_payload', 'REJECT: a replacement already filling another removed team''s seat is invalid_payload');
reset role;
select is(pg_temp.ao_state('10000000-0000-4000-8000-0000000a1404'),
  (select value from ao_saved where label = 'd_state_2'),
  'REJECT: the taken-seat attempt wrote nothing');
-- Chain: the removed team (t33) is another override's replacement. t38 is a
-- fourth group-1 entrant of TD's source stage.
select pg_temp.begin_request('00000000-0000-4000-8000-0000000a1401');
set local role authenticated;
select is(
  public.override_advancement_v1(
    '10000000-0000-4000-8000-0000000a1404', pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1404'),
    '50000000-0000-4000-8000-0000000a1442', pg_temp.ao_team(33), 'withdrawn', 'chain',
    pg_temp.ao_team(36), pg_temp.ao_plain_entries(array[31, 34, 36, 35]),
    pg_temp.ao_plain_fills('10000000-0000-4000-8000-0000000a1404', '50000000-0000-4000-8000-0000000a1442', array[31, 34, 36, 35]),
    null) ->> 'code',
  'invalid_payload', 'CHAIN: the chained replacement still must come from the same group');
select is(
  public.override_advancement_v1(
    '10000000-0000-4000-8000-0000000a1404', pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1404'),
    '50000000-0000-4000-8000-0000000a1442', pg_temp.ao_team(33), 'withdrawn', 'chain',
    pg_temp.ao_team(38), pg_temp.ao_plain_entries(array[31, 34, 38, 35]),
    pg_temp.ao_plain_fills('10000000-0000-4000-8000-0000000a1404', '50000000-0000-4000-8000-0000000a1442', array[31, 34, 38, 35]),
    null) ->> 'ok',
  'true', 'CHAIN: removing a team that is itself a replacement succeeds');
reset role;
select results_eq(
  $$select team_id, replacement_team_id from public.stage_advancement_overrides
    where stage_id = '50000000-0000-4000-8000-0000000a1441' order by created_at$$,
  $$values (pg_temp.ao_team(32), pg_temp.ao_team(33)), (pg_temp.ao_team(33), pg_temp.ao_team(38))$$,
  'CHAIN: both links are stored, in created_at order');

select * from finish();
rollback;
