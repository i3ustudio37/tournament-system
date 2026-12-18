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

-- B3 (#17): advancing every entrant of an elimination stage.
--  * apply_advancement_v1 takes the whole advancement order, including teams
--    that finished outside the source stage's placementScope.
--  * After a group double-elimination stage that advances everyone, the next
--    stage accepts only avoid-v1; crossover-v1 and draw-v1 are rejected.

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
grant execute on function pg_temp.begin_request(uuid) to authenticated;

create function pg_temp.fx_team(p_number integer)
returns uuid language sql immutable set search_path = '' as $$
  select ('61000000-0000-4000-8000-' || pg_catalog.lpad(pg_catalog.to_hex(p_number), 12, '0'))::uuid
$$;
grant execute on function pg_temp.fx_team(integer) to authenticated;

-- Entries for the next stage from an advancement order (team numbers).
create function pg_temp.fx_entries(p_order integer[], p_group_count integer)
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', pg_temp.fx_team(item.team_no),
    'group_no', case when p_group_count < 2 then null else
      -- snake: 1,2,..,g,g,..,2,1
      case when ((item.position - 1) / p_group_count) % 2 = 0
        then ((item.position - 1) % p_group_count) + 1
        else p_group_count - ((item.position - 1) % p_group_count) end end,
    'seed_in_stage', item.position
  ) order by item.position)
  from pg_catalog.unnest(p_order) with ordinality as item(team_no, position)
$$;
grant execute on function pg_temp.fx_entries(integer[], integer) to authenticated;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000fb01', 'full-adv-apply-owner@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-00000000fb01', '00000000-0000-4000-8000-00000000fb01', 'Full apply SE', 'full-apply-se'),
  ('10000000-0000-4000-8000-00000000fb02', '00000000-0000-4000-8000-00000000fb01', 'Full apply GDE', 'full-apply-gde');
insert into public.divisions (id, tournament_id, name, division_order) values
  ('20000000-0000-4000-8000-00000000fb01', '10000000-0000-4000-8000-00000000fb01', 'Main', 1),
  ('20000000-0000-4000-8000-00000000fb02', '10000000-0000-4000-8000-00000000fb02', 'Main', 1);
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.fx_team(case when tournament = 1 then team_no else 10 + team_no end),
       ('10000000-0000-4000-8000-00000000fb0' || tournament::text)::uuid,
       ('20000000-0000-4000-8000-00000000fb0' || tournament::text)::uuid,
       'Team ' || tournament::text || '-' || team_no::text, team_no
from pg_catalog.generate_series(1, 2) as tournament,
     pg_catalog.generate_series(1, 8) as team_no;

-- T1: 8-team single elimination, top 4 placed, everybody advances to a
-- two-group round robin.
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-00000000fb01', '10000000-0000-4000-8000-00000000fb01', '20000000-0000-4000-8000-00000000fb01', 1, 'Knockout', 'single_elim',
    '{"format":"single_elim","placementScope":4,"pointsToWin":13,"advanceCount":8,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000fb02', '10000000-0000-4000-8000-00000000fb01', '20000000-0000-4000-8000-00000000fb01', 2, 'Round robin', 'round_robin',
    '{"format":"round_robin","groupCount":2,"groupMethod":"seed","sameUnit":"separate","pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select '10000000-0000-4000-8000-00000000fb01', '20000000-0000-4000-8000-00000000fb01',
       '50000000-0000-4000-8000-00000000fb01', pg_temp.fx_team(team_no), null, team_no
from pg_catalog.generate_series(1, 8) as team_no;

select is(
  (select config ->> 'advanceCount' from public.stages where id = '50000000-0000-4000-8000-00000000fb01'),
  '8', 'T1: the single-elimination stage saved with advanceCount = entrants and placementScope 4');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000fb01');
set local role authenticated;
-- Advancement order: top four by the placement games, then the round-one
-- losers by pre-stage seed (team 3, 5, 7, 8) -- ranks 5-8 are outside the scope.
select is(
  (public.apply_advancement_v1(
    '10000000-0000-4000-8000-00000000fb01', '50000000-0000-4000-8000-00000000fb02',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000fb01'),
    pg_temp.fx_entries(array[1, 2, 4, 6, 3, 5, 7, 8], 2), '[]'::jsonb, null
  ) ->> 'ok'),
  'true', 'T1: apply_advancement_v1 accepts all eight, including the ranks outside placementScope');
reset role;
select is(
  (select pg_catalog.count(*)::integer from public.stage_entries
   where stage_id = '50000000-0000-4000-8000-00000000fb02'),
  8, 'T1: all eight teams entered the next stage');
select is(
  (select pg_catalog.array_agg(entry.team_id order by entry.seed_in_stage)
   from public.stage_entries as entry where entry.stage_id = '50000000-0000-4000-8000-00000000fb02'),
  (select pg_catalog.array_agg(pg_temp.fx_team(n) order by position)
   from pg_catalog.unnest(array[1, 2, 4, 6, 3, 5, 7, 8]) with ordinality as o(n, position)),
  'T1: seed_in_stage follows the advancement order exactly');
select is(
  (select pg_catalog.array_agg(entry.group_no order by entry.seed_in_stage)
   from public.stage_entries as entry where entry.stage_id = '50000000-0000-4000-8000-00000000fb02'),
  array[1, 2, 2, 1, 1, 2, 2, 1],
  'T1: the next stage groups were written by snake over the order (1,4,5,8 / 2,3,6,7)');

-- Re-applying the same order is accepted and changes nothing.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000fb01');
set local role authenticated;
select is(
  (public.apply_advancement_v1(
    '10000000-0000-4000-8000-00000000fb01', '50000000-0000-4000-8000-00000000fb02',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000fb01'),
    pg_temp.fx_entries(array[1, 2, 4, 6, 3, 5, 7, 8], 2), '[]'::jsonb, null
  ) ->> 'ok'),
  'true', 'T1: an identical rerun is accepted');
reset role;

-- T2: 8 teams in 2 groups, group double elimination, placementScope 2, all
-- advance into a single elimination.
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-00000000fb03', '10000000-0000-4000-8000-00000000fb02', '20000000-0000-4000-8000-00000000fb02', 1, 'Group DE', 'group_double_elim',
    '{"format":"group_double_elim","groupCount":2,"groupMethod":"seed","sameUnit":"separate","placementScope":2,"placementRule":"band","tieMode":"playoff","pointsToWin":13,"advanceCount":8,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000fb04', '10000000-0000-4000-8000-00000000fb02', '20000000-0000-4000-8000-00000000fb02', 2, 'Final', 'single_elim',
    '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"pairingRule":"avoid-v1"}');
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select '10000000-0000-4000-8000-00000000fb02', '20000000-0000-4000-8000-00000000fb02',
       '50000000-0000-4000-8000-00000000fb03', pg_temp.fx_team(10 + team_no),
       ((team_no - 1) / 4) + 1, ((team_no - 1) % 4) + 1
from pg_catalog.generate_series(1, 8) as team_no;

select pg_temp.begin_request('00000000-0000-4000-8000-00000000fb01');
set local role authenticated;
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-00000000fb04', $c$config || '{"pairingRule":"crossover-v1"}'::jsonb$c$)$$,
  '22023', 'invalid_pairing_config',
  'T2: crossover-v1 is rejected after a group double elimination that advances everyone');
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-00000000fb04', $c$config || '{"pairingRule":"draw-v1"}'::jsonb$c$)$$,
  '22023', 'invalid_pairing_config',
  'T2: draw-v1 is rejected after a group double elimination that advances everyone');
select throws_ok(
  $$insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
    values ('50000000-0000-4000-8000-00000000fb09', '10000000-0000-4000-8000-00000000fb02',
      '20000000-0000-4000-8000-00000000fb02', 3, 'Extra', 'single_elim',
      '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"pairingRule":"crossover-v1"}')$$,
  '22023', 'invalid_pairing_config',
  'T2: a new stage cannot be inserted with crossover-v1 behind that source either');
reset role;
select is(
  (select config ->> 'pairingRule' from public.stages where id = '50000000-0000-4000-8000-00000000fb04'),
  'avoid-v1', 'T2: the rejected updates left avoid-v1 in place');

select ok(not private.stage_pairing_config_valid_v1(
  'group_double_elim', '{"groupCount":2,"advanceCount":8,"placementScope":2}'::jsonb,
  'single_elim', '{"pairingRule":"crossover-v1"}'::jsonb, 8::bigint),
  'T2: validator rejects crossover-v1 for a full-advancement group double-elimination source');
select ok(not private.stage_pairing_config_valid_v1(
  'group_double_elim', '{"groupCount":2,"advanceCount":8,"placementScope":2}'::jsonb,
  'single_elim', '{"pairingRule":"draw-v1"}'::jsonb, 8::bigint),
  'T2: validator rejects draw-v1 for a full-advancement group double-elimination source');
select ok(private.stage_pairing_config_valid_v1(
  'group_double_elim', '{"groupCount":2,"advanceCount":8,"placementScope":2}'::jsonb,
  'single_elim', '{"pairingRule":"avoid-v1"}'::jsonb, 8::bigint),
  'T2: validator accepts avoid-v1 for it');
select ok(private.stage_pairing_config_valid_v1(
  'group_double_elim', '{"groupCount":2,"advanceCount":4,"placementScope":2}'::jsonb,
  'single_elim', '{"pairingRule":"crossover-v1"}'::jsonb, 8::bigint),
  'T2 control: a partial advancement from the same source still accepts crossover-v1');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000fb01');
set local role authenticated;
-- Interleaved by finishing position: every group's first, then every second...
select is(
  (public.apply_advancement_v1(
    '10000000-0000-4000-8000-00000000fb02', '50000000-0000-4000-8000-00000000fb04',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000fb02'),
    pg_temp.fx_entries(array[11, 15, 12, 16, 13, 17, 14, 18], 1), '[]'::jsonb, null
  ) ->> 'ok'),
  'true', 'T2: avoid-v1 passes apply_advancement_v1 for all eight, ranks outside placementScope included');
reset role;
select is(
  (select pg_catalog.array_agg(entry.team_id order by entry.seed_in_stage)
   from public.stage_entries as entry where entry.stage_id = '50000000-0000-4000-8000-00000000fb04'),
  (select pg_catalog.array_agg(pg_temp.fx_team(n) order by position)
   from pg_catalog.unnest(array[11, 15, 12, 16, 13, 17, 14, 18]) with ordinality as o(n, position)),
  'T2: seed_in_stage follows the interleaved advancement order');

select * from finish();
rollback;
