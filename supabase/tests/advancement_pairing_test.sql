begin;
select plan(88);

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


create function pg_temp.begin_request(p_user_id uuid)
returns void
language plpgsql
as $$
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

create function pg_temp.adv_team_id(p_number integer)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select ('60000000-0000-4000-8000-' || pg_catalog.lpad(pg_catalog.to_hex(p_number), 12, '0'))::uuid
$$;

create function pg_temp.advancement_snapshot(
  p_offset integer,
  p_with_fill boolean,
  p_swap_seed_one boolean
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  with qualified(group_no, rank_no, team_id) as (
    values
      (1, 1, pg_temp.adv_team_id(p_offset + 1)),
      (1, 2, pg_temp.adv_team_id(p_offset + 2)),
      (2, 1, pg_temp.adv_team_id(p_offset + 4)),
      (2, 2, pg_temp.adv_team_id(p_offset + 5)),
      (3, 1, pg_temp.adv_team_id(p_offset + 7)),
      (3, 2, pg_temp.adv_team_id(p_offset + 8))
  ),
  fillers(group_no, rank_no, team_id, fill_order) as (
    select 1, 3, pg_temp.adv_team_id(p_offset + 3), 1 where p_with_fill
    union all
    select 2, 3, pg_temp.adv_team_id(p_offset + 6), 2 where p_with_fill
  ),
  candidates(group_no, rank_no, team_id, source, fill_order) as (
    select q.group_no, q.rank_no, q.team_id, 'qualified'::text, null::integer
    from qualified as q
    union all
    select f.group_no, f.rank_no, f.team_id, 'fill'::text, f.fill_order
    from fillers as f
  ),
  seeds(seed_no, team_id) as (
    select 1, pg_temp.adv_team_id(p_offset + case when p_swap_seed_one then 7 else 1 end)
    union all select 2, pg_temp.adv_team_id(p_offset + 4)
    union all select 3, pg_temp.adv_team_id(p_offset + case when p_swap_seed_one then 1 else 7 end)
    union all select 4, pg_temp.adv_team_id(p_offset + 2)
    union all select 5, pg_temp.adv_team_id(p_offset + 5)
    union all select 6, pg_temp.adv_team_id(p_offset + 8)
    union all select 7, pg_temp.adv_team_id(p_offset + 3) where p_with_fill
    union all select 8, pg_temp.adv_team_id(p_offset + 6) where p_with_fill
  )
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'kind', 'advancement',
    'method', case when p_with_fill then 'fill-best-next' else 'draw-v1' end,
    'pairingRule', 'draw-v1',
    'byeRule', case when p_with_fill then 'fill-best-next' else 'draw' end,
    'sourceGroupCount', 3,
    'inputTeamIds', (
      select pg_catalog.jsonb_agg(candidate.team_id order by candidate.team_id)
      from candidates as candidate
    ),
    'qualified', (
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'teamId', q.team_id, 'group', q.group_no, 'rank', q.rank_no
      ) order by q.group_no, q.rank_no)
      from qualified as q
    ),
    'fillers', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'teamId', f.team_id, 'group', f.group_no, 'rank', f.rank_no, 'order', f.fill_order
      ) order by f.fill_order)
      from fillers as f
    ), '[]'::jsonb),
    'seeds', (
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'seed', seed.seed_no,
        'teamId', seed.team_id,
        'group', candidate.group_no,
        'rank', candidate.rank_no,
        'source', candidate.source
      ) order by seed.seed_no)
      from seeds as seed
      join candidates as candidate on candidate.team_id = seed.team_id
    ),
    'byeTeamIds', case when p_with_fill then '[]'::jsonb else pg_catalog.jsonb_build_array(
      (select seed.team_id from seeds as seed where seed.seed_no = 1),
      (select seed.team_id from seeds as seed where seed.seed_no = 2)
    ) end,
    'firstRound', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'matchKey', 'se:r1:m1',
        'teamAId', (select seed.team_id from seeds as seed where seed.seed_no = 1),
        'teamBId', case when p_with_fill
          then (select seed.team_id from seeds as seed where seed.seed_no = 8)
          else null end
      ),
      pg_catalog.jsonb_build_object(
        'matchKey', 'se:r1:m2',
        'teamAId', (select seed.team_id from seeds as seed where seed.seed_no = 4),
        'teamBId', (select seed.team_id from seeds as seed where seed.seed_no = 5)
      ),
      pg_catalog.jsonb_build_object(
        'matchKey', 'se:r1:m3',
        'teamAId', (select seed.team_id from seeds as seed where seed.seed_no = 2),
        'teamBId', case when p_with_fill
          then (select seed.team_id from seeds as seed where seed.seed_no = 7)
          else null end
      ),
      pg_catalog.jsonb_build_object(
        'matchKey', 'se:r1:m4',
        'teamAId', (select seed.team_id from seeds as seed where seed.seed_no = 3),
        'teamBId', (select seed.team_id from seeds as seed where seed.seed_no = 6)
      )
    )
  )
$$;

create function pg_temp.advancement_entries(p_snapshot jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', seed.value -> 'teamId',
    'group_no', null,
    'seed_in_stage', (seed.value ->> 'seed')::integer
  ) order by (seed.value ->> 'seed')::integer), '[]'::jsonb)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'seeds') as seed(value)
$$;

create function pg_temp.advancement_fills(
  p_tournament_id uuid,
  p_stage_id uuid,
  p_snapshot jsonb
)
returns jsonb
language sql
stable
set search_path = ''
as $$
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

create function pg_temp.apply_advancement_payload(
  p_tournament_id uuid,
  p_stage_id uuid,
  p_expected_revision bigint,
  p_entries jsonb,
  p_fills jsonb,
  p_snapshot jsonb
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select public.apply_advancement_v1(
    p_tournament_id, p_stage_id, p_expected_revision,
    p_entries, p_fills, p_snapshot
  )
$$;

create function pg_temp.redraw_advancement_payload(
  p_tournament_id uuid,
  p_stage_id uuid,
  p_expected_revision bigint,
  p_reason text,
  p_entries jsonb,
  p_fills jsonb,
  p_snapshot jsonb
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select public.redraw_advancement_v1(
    p_tournament_id, p_stage_id, p_expected_revision, p_reason,
    p_entries, p_fills, p_snapshot
  )
$$;

create function pg_temp.tournament_state(p_tournament_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'revision', (select tournament.schedule_revision
      from public.tournaments as tournament where tournament.id = p_tournament_id),
    'stages', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(stage) order by stage.stage_order, stage.id)
      from public.stages as stage where stage.tournament_id = p_tournament_id), '[]'::jsonb),
    'entries', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry) order by entry.stage_id, entry.team_id)
      from public.stage_entries as entry where entry.tournament_id = p_tournament_id), '[]'::jsonb),
    'matches', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match) order by match.id)
      from public.matches as match where match.tournament_id = p_tournament_id), '[]'::jsonb),
    'draws', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(draw) order by draw.stage_id, draw.version)
      from public.stage_draws as draw where draw.tournament_id = p_tournament_id), '[]'::jsonb),
    'audits', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(audit) order by audit.stage_id, audit.next_version)
      from public.stage_draw_audits as audit where audit.tournament_id = p_tournament_id), '[]'::jsonb)
  )
$$;

create function pg_temp.fill_rank_stage_plan_payload(
  p_source_advance_count integer,
  p_bye_rule text
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'stages', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'existing_stage_id', '50000000-0000-4000-8000-000000000005',
        'name', 'Opening', 'format', 'round_robin',
        'config', pg_catalog.jsonb_build_object(
          'format', 'round_robin', 'pointsToWin', 13,
          'time', pg_catalog.jsonb_build_object('mode', 'timed', 'minutes', 45, 'bufferMinutes', 5),
          'advanceCount', p_source_advance_count, 'groupCount', 1
        )
      ),
      pg_catalog.jsonb_build_object(
        'existing_stage_id', '50000000-0000-4000-8000-000000000006',
        'name', 'Groups', 'format', 'round_robin',
        'config', pg_catalog.jsonb_build_object(
          'format', 'round_robin', 'pointsToWin', 13,
          'time', pg_catalog.jsonb_build_object('mode', 'timed', 'minutes', 45, 'bufferMinutes', 5),
          'advanceCount', 6, 'groupCount', 3, 'groupMethod', 'random', 'sameUnit', 'separate'
        )
      ),
      pg_catalog.jsonb_build_object(
        'existing_stage_id', '50000000-0000-4000-8000-000000000007',
        'name', 'Final', 'format', 'single_elim',
        'config', pg_catalog.jsonb_build_object(
          'format', 'single_elim', 'pointsToWin', 13,
          'time', pg_catalog.jsonb_build_object('mode', 'timed', 'minutes', 45, 'bufferMinutes', 5),
          'advanceCount', null, 'placementScope', 2,
          'pairingRule', 'draw-v1', 'byeRule', p_bye_rule
        )
      )
    )
  )
$$;

create function pg_temp.non_team_match_metadata(p_stage_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id', match.id,
    'match_key', match.match_key,
    'round_no', match.round_no,
    'match_no', match.match_no,
    'court_no', match.court_no,
    'scheduled_at', match.scheduled_at
  ) order by match.id), '[]'::jsonb)
  from public.matches as match
  where match.stage_id = p_stage_id
$$;

grant execute on function pg_temp.adv_team_id(integer) to authenticated;
grant execute on function pg_temp.advancement_snapshot(integer,boolean,boolean) to authenticated;
grant execute on function pg_temp.advancement_entries(jsonb) to authenticated;
grant execute on function pg_temp.advancement_fills(uuid,uuid,jsonb) to authenticated;
grant execute on function pg_temp.apply_advancement_payload(uuid,uuid,bigint,jsonb,jsonb,jsonb) to authenticated;
grant execute on function pg_temp.redraw_advancement_payload(uuid,uuid,bigint,text,jsonb,jsonb,jsonb) to authenticated;
grant execute on function pg_temp.fill_rank_stage_plan_payload(integer,text) to authenticated;

create temp table s12c_state_snapshots(label text primary key, state jsonb not null);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 's12c-owner@example.test'),
  ('00000000-0000-4000-8000-000000000002', 's12c-intruder@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'Advancement draw', 's12c-advancement-draw'),
  ('10000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'Advancement fill', 's12c-advancement-fill');
insert into public.divisions (id, tournament_id, name, division_order) values
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'Main', 1),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 'Main', 1);
-- Teams first: fill-best-next validates the source group size from the roster.
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.adv_team_id(team_no),
       case when team_no < 10 then '10000000-0000-4000-8000-000000000001'::uuid
            else '10000000-0000-4000-8000-000000000002'::uuid end,
       case when team_no < 10 then '20000000-0000-4000-8000-000000000001'::uuid
            else '20000000-0000-4000-8000-000000000002'::uuid end,
       'Team ' || team_no::text, team_no
from pg_catalog.generate_series(1, 19) as team_no
where team_no not in (10);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 1, 'Groups', 'round_robin',
    '{"format":"round_robin","groupCount":3,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":6,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 2, 'Final', 'single_elim',
    '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"pairingRule":"draw-v1","byeRule":"draw"}'),
  ('50000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 1, 'Groups', 'round_robin',
    '{"format":"round_robin","groupCount":3,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":6,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 2, 'Final', 'single_elim',
    '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"pairingRule":"draw-v1","byeRule":"fill-best-next"}');


insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select case when team_no < 10 then '10000000-0000-4000-8000-000000000001'::uuid
            else '10000000-0000-4000-8000-000000000002'::uuid end,
       case when team_no < 10 then '20000000-0000-4000-8000-000000000001'::uuid
            else '20000000-0000-4000-8000-000000000002'::uuid end,
       case when team_no < 10 then '50000000-0000-4000-8000-000000000001'::uuid
            else '50000000-0000-4000-8000-000000000003'::uuid end,
       pg_temp.adv_team_id(team_no),
       (((case when team_no < 10 then team_no else team_no - 10 end) - 1) / 3) + 1,
       case when team_no < 10 then team_no else team_no - 10 end
from pg_catalog.generate_series(1, 19) as team_no
where team_no not in (10);

insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001', 'Fill rank guard', 's12c-fill-rank');
insert into public.divisions (id, tournament_id, name, division_order) values
  ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', 'Main', 1);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000003', 1, 'Opening', 'round_robin',
    '{"format":"round_robin","groupCount":1,"pointsToWin":13,"advanceCount":8,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000003', 2, 'Groups', 'round_robin',
    '{"format":"round_robin","groupCount":3,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":6,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.adv_team_id(team_no), '10000000-0000-4000-8000-000000000003',
       '20000000-0000-4000-8000-000000000003', 'Rank Team ' || team_no::text, team_no
from pg_catalog.generate_series(20, 29) as team_no;

select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-000000000002', $c$pg_catalog.jsonb_set(config, '{pairingRule}', '"unknown-v1"'::jsonb)$c$)$$,
  '22023', 'invalid_pairing_config', 'owner UPDATE rejects an unknown pairingRule through the stages trigger'
);
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-000000000002', $c$pg_catalog.jsonb_set(config, '{byeRule}', '"unknown"'::jsonb)$c$)$$,
  '22023', 'invalid_pairing_config', 'owner UPDATE rejects an unknown byeRule through the stages trigger'
);
select throws_ok(
  $$insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
    values ('50000000-0000-4000-8000-000000000099', '10000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000001', 3, 'Invalid', 'round_robin',
      '{"format":"round_robin","groupCount":3,"pointsToWin":13,"advanceCount":null,
        "time":{"mode":"timed","minutes":45,"bufferMinutes":5},"pairingRule":"draw-v1"}')$$,
  '22023', 'invalid_pairing_config', 'owner INSERT rejects draw-v1 on an ineligible receiving format/source'
);
reset role;

insert into s12c_state_snapshots(label, state)
values ('fill-rank-before-insert', pg_temp.tournament_state('10000000-0000-4000-8000-000000000003'));
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $$insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
    values ('50000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000003',
      '20000000-0000-4000-8000-000000000003', 3, 'Final', 'single_elim',
      '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,
        "time":{"mode":"timed","minutes":45,"bufferMinutes":5},
        "pairingRule":"draw-v1","byeRule":"fill-best-next"}'::jsonb)$$,
  '22023', 'invalid_pairing_config', 'direct INSERT rejects fill when an eight-team source cannot determine rank three'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000003'),
  (select state from s12c_state_snapshots where label = 'fill-rank-before-insert'),
  'rejected fill INSERT leaves the stage graph and schedule state unchanged');

select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select lives_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-000000000005', $c$pg_catalog.jsonb_set(config, '{advanceCount}', '9'::jsonb)$c$)$$,
  'a configured source roster of nine makes its third rank available'
);
reset role;
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select lives_ok(
  $$insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
    values ('50000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000003',
      '20000000-0000-4000-8000-000000000003', 3, 'Final', 'single_elim',
      '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,
        "time":{"mode":"timed","minutes":45,"bufferMinutes":5},
        "pairingRule":"draw-v1","byeRule":"fill-best-next"}'::jsonb)$$,
  'direct INSERT accepts fill when the source can determine rank three'
);
reset role;
select is((select config ->> 'byeRule' from public.stages where id = '50000000-0000-4000-8000-000000000007'),
  'fill-best-next', 'the valid direct INSERT persisted the fill config');

insert into s12c_state_snapshots(label, state)
values ('fill-rank-before-upstream-update', pg_temp.tournament_state('10000000-0000-4000-8000-000000000003'));
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-000000000005', $c$pg_catalog.jsonb_set(config, '{advanceCount}', '8'::jsonb)$c$)$$,
  '22023', 'invalid_pairing_config', 'source structure update rejects a downstream fill whose rank becomes unavailable'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000003'),
  (select state from s12c_state_snapshots where label = 'fill-rank-before-upstream-update'),
  'rejected upstream structure update performs no writes');

insert into s12c_state_snapshots(label, state)
values ('fill-rank-before-structure-rpc', pg_temp.tournament_state('10000000-0000-4000-8000-000000000003'));
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $$select public.change_stage_structure(
      '10000000-0000-4000-8000-000000000003',
      '20000000-0000-4000-8000-000000000003',
      '50000000-0000-4000-8000-000000000005',
      (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000003'),
      '{"format":"round_robin","config":{"format":"round_robin","groupCount":1,
        "pointsToWin":13,"advanceCount":8,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}}'::jsonb
    )$$,
  '22023', 'invalid_pairing_config', 'structure-change RPC rejects a source-count change that invalidates downstream fill'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000003'),
  (select state from s12c_state_snapshots where label = 'fill-rank-before-structure-rpc'),
  'rejected structure-change RPC leaves entries, stages, matches and revision unchanged');

select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select lives_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-000000000007', $c$pg_catalog.jsonb_set(config, '{byeRule}', '"draw"'::jsonb)$c$)$$,
  'the owner can change the valid receiver to draw before reducing its source roster'
);
reset role;
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select lives_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-000000000005', $c$pg_catalog.jsonb_set(config, '{advanceCount}', '8'::jsonb)$c$)$$,
  'a source roster reduction is allowed while the receiver does not require rank three'
);
reset role;

insert into s12c_state_snapshots(label, state)
values ('fill-rank-before-update', pg_temp.tournament_state('10000000-0000-4000-8000-000000000003'));
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-000000000007', $c$pg_catalog.jsonb_set(config, '{byeRule}', '"fill-best-next"'::jsonb)$c$)$$,
  '22023', 'invalid_pairing_config', 'direct UPDATE rejects fill when the eight-team source cannot determine rank three'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000003'),
  (select state from s12c_state_snapshots where label = 'fill-rank-before-update'),
  'rejected fill UPDATE leaves the stage graph and schedule state unchanged');

insert into s12c_state_snapshots(label, state)
values ('fill-rank-before-plan', pg_temp.tournament_state('10000000-0000-4000-8000-000000000003'));
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (public.replace_division_stage_plan_v1(
    '10000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000003',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000003'),
    pg_temp.fill_rank_stage_plan_payload(8, 'fill-best-next')
  ) ->> 'code'),
  'invalid_payload', 'stage-plan RPC rejects fill using its complete payload source roster'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000003'),
  (select state from s12c_state_snapshots where label = 'fill-rank-before-plan'),
  'rejected stage-plan fill performs no writes');

select ok(not private.stage_pairing_config_valid_v1(
  'round_robin', '{"groupCount":3,"advanceCount":6}'::jsonb,
  'single_elim', '{"pairingRule":"draw-v1","byeRule":"fill-best-next"}'::jsonb, 8::bigint
), 'fill-best-next rejects a round-robin source with fewer than k+1 places');
select ok(private.stage_pairing_config_valid_v1(
  'round_robin', '{"groupCount":3,"advanceCount":6}'::jsonb,
  'single_elim', '{"pairingRule":"draw-v1","byeRule":"fill-best-next"}'::jsonb, 9::bigint
), 'fill-best-next accepts a round-robin source when each group can determine k+1');

select ok(private.stage_pairing_config_valid_v1(
  'round_robin', '{"groupCount":2,"advanceCount":4}'::jsonb,
  'single_elim', '{"pairingRule":"crossover-v1"}'::jsonb
), 'crossover-v1 accepts a power-of-two advancement without byeRule');
select ok(private.stage_pairing_config_valid_v1(
  'round_robin', '{"groupCount":3,"advanceCount":6}'::jsonb,
  'single_elim', '{"pairingRule":"draw-v1","byeRule":"draw"}'::jsonb
), 'draw-v1 accepts b=2 when the source has three groups');
select ok(not private.stage_pairing_config_valid_v1(
  'group_double_elim', '{"groupCount":3,"advanceCount":6,"placementScope":2}'::jsonb,
  'double_elim', '{"pairingRule":"draw-v1","byeRule":"fill-best-next"}'::jsonb
), 'group double-elimination scope two cannot determine rank three');
select ok(private.stage_pairing_config_valid_v1(
  'group_double_elim', '{"groupCount":3,"advanceCount":6,"placementScope":3}'::jsonb,
  'double_elim', '{"pairingRule":"draw-v1","byeRule":"fill-best-next"}'::jsonb
), 'group double-elimination scope three can determine rank three');
select ok(private.stage_pairing_config_valid_v1(
  'round_robin', '{"groupCount":2,"advanceCount":4}'::jsonb,
  'single_elim', '{"pairingRule":"draw-v1"}'::jsonb
), 'power-of-two draw-v1 accepts an omitted byeRule');
select ok(not private.stage_pairing_config_valid_v1(
  'round_robin', '{"groupCount":2,"advanceCount":4}'::jsonb,
  'single_elim', '{"pairingRule":"draw-v1","byeRule":"draw"}'::jsonb
), 'a power-of-two bracket rejects an explicit byeRule');
select ok(not private.stage_pairing_config_valid_v1(
  'round_robin', '{"groupCount":2,"advanceCount":4}'::jsonb,
  'single_elim', '{"pairingRule":"draw-v1","byeRule":"unknown"}'::jsonb
), 'unknown byeRule is rejected');
select ok(not private.stage_pairing_config_valid_v1(
  'round_robin', '{"groupCount":2,"advanceCount":4}'::jsonb,
  'single_elim', '{"pairingRule":true}'::jsonb
), 'wrong pairingRule JSON type is rejected');
select ok(not private.stage_pairing_config_valid_v1(
  'round_robin', '{"groupCount":2,"advanceCount":4}'::jsonb,
  'single_elim', '{"pairingRule":"draw-v1","byeRule":1}'::jsonb
), 'wrong byeRule JSON type is rejected');
select ok(not private.stage_pairing_config_valid_v1(
  'round_robin', '{"groupCount":2,"advanceCount":4}'::jsonb,
  'round_robin', '{"pairingRule":"draw-v1"}'::jsonb
), 'draw-v1 is rejected when the receiving format is not single or double elimination');
select ok(not private.stage_pairing_config_valid_v1(
  'round_robin', '{"groupCount":1,"advanceCount":4}'::jsonb,
  'single_elim', '{"pairingRule":"draw-v1"}'::jsonb
), 'a source without at least two groups is rejected');
select ok(not private.stage_pairing_config_valid_v1(
  'round_robin', '{"groupCount":6,"advanceCount":18}'::jsonb,
  'single_elim', '{"pairingRule":"draw-v1","byeRule":"draw"}'::jsonb
), 'draw rejects b=14 when there are only six groups');
select ok(not private.stage_pairing_config_valid_v1(
  'round_robin', '{"groupCount":6,"advanceCount":18}'::jsonb,
  'single_elim', '{"pairingRule":"draw-v1","byeRule":"fill-best-next"}'::jsonb
), 'fill-best-next rejects f=14 when there are only six groups');
select ok(private.stage_pairing_config_valid_v1(
  'swiss', '{"roundCount":3}', 'single_elim', '{"pairingRule":"avoid-v1"}'::jsonb
), 'legacy avoid-v1 remains valid outside the new grouped-source pairing scope');
select ok(not private.stage_structure_change_config_valid_v1(
  'single_elim',
  '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"advanceCount":null,"placementScope":2,"pairingRule":null}'::jsonb,
  true
), 'the structure validator distinguishes an explicit null pairingRule from a missing key');
select ok(not private.stage_structure_change_config_valid_v1(
  'single_elim',
  '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"advanceCount":null,"placementScope":2,"pairingRule":"draw-v2"}'::jsonb,
  true
), 'the structure validator rejects an unknown pairingRule');

insert into public.matches (
  tournament_id, division_id, stage_id, match_key, round_no,
  match_no, court_no, scheduled_at
) values
  ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', 'se:r1:m1', 1, null, null, null),
  ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', 'se:r1:m2', 1, 1, 1, '2026-09-28 09:00:00+08'),
  ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', 'se:r1:m3', 1, null, null, null),
  ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', 'se:r1:m4', 1, 2, 2, '2026-09-28 10:00:00+08'),
  ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', 'se:r2:m1', 2, 3, 3, '2026-09-28 11:00:00+08'),
  ('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004', 'se:r1:m1', 1, 1, 1, '2026-09-29 09:00:00+08'),
  ('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004', 'se:r1:m2', 1, 2, 2, '2026-09-29 10:00:00+08'),
  ('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004', 'se:r1:m3', 1, 3, 3, '2026-09-29 11:00:00+08'),
  ('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004', 'se:r1:m4', 1, 4, 4, '2026-09-29 12:00:00+08'),
  ('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004', 'se:r2:m1', 2, 5, 5, '2026-09-29 13:00:00+08');

select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-000000000002', $c$config || '{"byeRule":"fill-best-next"}'::jsonb$c$)$$,
  '55000', 'stage_graph_locked', 'a match locks changes to byeRule'
);
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-000000000002', $c$pg_catalog.jsonb_set(config, '{pairingRule}', '"crossover-v1"'::jsonb)$c$)$$,
  '55000', 'stage_graph_locked', 'a match locks changes to pairingRule'
);
reset role;

insert into s12c_state_snapshots(label, state)
values ('draw-before-first-apply', pg_temp.tournament_state('10000000-0000-4000-8000-000000000001'));
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (pg_temp.apply_advancement_payload(
    '10000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000001'),
    pg_temp.advancement_entries(pg_temp.advancement_snapshot(0, false, false)),
    pg_temp.advancement_fills('10000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', pg_temp.advancement_snapshot(0, false, false)),
    pg_temp.advancement_snapshot(0, false, false)
  ) ->> 'ok'),
  'true', 'draw-v1 advancement creates entries, first-round fills, snapshot and audit atomically'
);
reset role;
select is((select pg_catalog.count(*)::integer from public.stage_entries where stage_id = '50000000-0000-4000-8000-000000000002'), 6, 'first advancement writes the six effective entries');
select is((select pg_catalog.count(*)::integer from public.matches where stage_id = '50000000-0000-4000-8000-000000000002' and round_no = 1 and (team_a_id is not null or team_b_id is not null)), 4, 'first advancement fills all existing first-round rows, including byes');
select is((select pg_catalog.count(*)::integer from public.stage_draws where stage_id = '50000000-0000-4000-8000-000000000002' and is_current), 1, 'first advancement leaves exactly one current draw');
select is((select pg_catalog.count(*)::integer from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-000000000002'), 1, 'first advancement writes one audit row');
select ok(
  (select draw.snapshot = pg_temp.advancement_snapshot(0, false, false)
   from public.stage_draws as draw
   where draw.stage_id = '50000000-0000-4000-8000-000000000002' and draw.is_current)
  and (select pg_catalog.count(*) = 2 from public.matches where stage_id = '50000000-0000-4000-8000-000000000002' and round_no = 1 and team_b_id is null),
  'the snapshot records the two champion byes and matches the committed first round'
);
select is(
  (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000001'),
  (select (state ->> 'revision')::bigint + 1 from s12c_state_snapshots where label = 'draw-before-first-apply'),
  'first advancement increments the schedule revision exactly once'
);

select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (pg_temp.apply_advancement_payload(
    '10000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000001'),
    pg_temp.advancement_entries(pg_temp.advancement_snapshot(0, false, false)),
    pg_temp.advancement_fills('10000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', pg_temp.advancement_snapshot(0, false, false)),
    pg_temp.advancement_snapshot(0, false, false)
  ) ->> 'ok'),
  'true', 'an identical advancement rerun reuses the current snapshot'
);
reset role;
select is((select pg_catalog.count(*)::integer from public.stage_draws where stage_id = '50000000-0000-4000-8000-000000000002'), 1, 'an identical rerun creates no new snapshot version');
select is((select pg_catalog.count(*)::integer from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-000000000002'), 1, 'an identical rerun creates no new audit');

insert into s12c_state_snapshots(label, state)
values ('draw-before-changed-retry', pg_temp.tournament_state('10000000-0000-4000-8000-000000000001'));
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (pg_temp.apply_advancement_payload(
    '10000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000001'),
    pg_temp.advancement_entries(pg_temp.advancement_snapshot(0, false, false)),
    pg_temp.advancement_fills('10000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', pg_temp.advancement_snapshot(0, false, false)),
    pg_catalog.jsonb_set(pg_temp.advancement_snapshot(0, false, false), '{byeTeamIds}', '["60000000-0000-4000-8000-000000000004","60000000-0000-4000-8000-000000000001"]'::jsonb)
  ) ->> 'code'),
  'invalid_payload', 'a changed snapshot on an unchanged roster is rejected'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000001'),
  (select state from s12c_state_snapshots where label = 'draw-before-changed-retry'),
  'a rejected changed snapshot leaves entries, matches, draws, audits and revision unchanged');

-- The two pairing keys are both part of the graph lock signature. The
-- byeRule change is independently valid for this source, so the lock is the
-- reason the owner update fails.
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-000000000002', $c$pg_catalog.jsonb_set(config, '{pairingRule}', '"crossover-v1"'::jsonb)$c$)$$,
  '55000', 'stage_graph_locked', 'a match and current draw lock changes to pairingRule'
);
reset role;
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $$select pg_temp.owner_update_stage('50000000-0000-4000-8000-000000000002', $c$config || '{"byeRule":"fill-best-next"}'::jsonb$c$)$$,
  '55000', 'stage_graph_locked', 'a current draw locks byeRule changes even when the new value is valid'
);
reset role;

select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (pg_temp.apply_advancement_payload(
    '10000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000001'),
    pg_temp.advancement_entries(pg_temp.advancement_snapshot(0, false, false)),
    pg_catalog.jsonb_set(
      pg_temp.advancement_fills('10000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', pg_temp.advancement_snapshot(0, false, false)),
      '{1,team_a_id}', pg_catalog.to_jsonb(pg_temp.adv_team_id(1)::text)
    ),
    pg_temp.advancement_snapshot(0, false, false)
  ) ->> 'code'),
  'invalid_payload', 'first-round fills must exactly match the advancement snapshot'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000001'),
  (select state from s12c_state_snapshots where label = 'draw-before-changed-retry'),
  'a first-round slot mismatch leaves entries, matches, draws, audits and revision unchanged');

update public.matches set score_a = 11, score_b = 7, status = 'done'::public.match_status
where stage_id = '50000000-0000-4000-8000-000000000002' and match_key = 'se:r1:m2';
insert into s12c_state_snapshots(label, state)
values ('draw-before-scored-roster-change', pg_temp.tournament_state('10000000-0000-4000-8000-000000000001'));
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (pg_temp.apply_advancement_payload(
    '10000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000001'),
    pg_catalog.jsonb_set(pg_temp.advancement_entries(pg_temp.advancement_snapshot(0, false, false)), '{0,team_id}', '"60000000-0000-4000-8000-000000000003"'::jsonb),
    pg_temp.advancement_fills('10000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', pg_temp.advancement_snapshot(0, false, false)),
    pg_temp.advancement_snapshot(0, false, false)
  ) ->> 'code'),
  'blocked_dependency', 'a changed advancement roster is rejected when the receiving stage has a score'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000001'),
  (select state from s12c_state_snapshots where label = 'draw-before-scored-roster-change'),
  'the scored-roster rejection performs no writes');
update public.matches set score_a = null, score_b = null, status = 'pending'::public.match_status
where stage_id = '50000000-0000-4000-8000-000000000002' and match_key = 'se:r1:m2';

select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (pg_temp.apply_advancement_payload(
    '10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
    pg_temp.advancement_entries(pg_temp.advancement_snapshot(10, true, false)),
    pg_temp.advancement_fills('10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004', pg_temp.advancement_snapshot(10, true, false)),
    pg_temp.advancement_snapshot(10, true, false)
  ) ->> 'ok'),
  'true', 'six qualifiers plus two next-best fillers form a valid eight-team bracket'
);
reset role;
select ok(private.stage_draw_snapshot_valid_v1(
  '10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004',
  (select draw.snapshot from public.stage_draws as draw
   where draw.stage_id = '50000000-0000-4000-8000-000000000004' and draw.is_current),
  pg_temp.advancement_entries(pg_temp.advancement_snapshot(10, true, false))
), 'snapshot validation accepts fill when the source rank is available');
select is((select pg_catalog.count(*)::integer from public.stage_entries where stage_id = '50000000-0000-4000-8000-000000000004'), 8, 'fill-best-next writes all eight entries');
select is((select pg_catalog.count(DISTINCT team_id)::integer from public.matches, lateral (values (team_a_id), (team_b_id)) as slots(team_id) where stage_id = '50000000-0000-4000-8000-000000000004' and round_no = 1 and team_id is not null), 8, 'fill-best-next places both fillers into the lowest seeds and all first-round slots');

insert into s12c_state_snapshots(label, state)
values ('fill-before-invalid-snapshots', pg_temp.tournament_state('10000000-0000-4000-8000-000000000002'));
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (pg_temp.apply_advancement_payload(
    '10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
    pg_temp.advancement_entries(pg_catalog.jsonb_set(pg_temp.advancement_snapshot(10, true, false), '{fillers,1,teamId}', pg_catalog.to_jsonb(pg_temp.adv_team_id(13)::text))),
    pg_temp.advancement_fills('10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004', pg_temp.advancement_snapshot(10, true, false)),
    pg_catalog.jsonb_set(pg_temp.advancement_snapshot(10, true, false), '{fillers,1,teamId}', pg_catalog.to_jsonb(pg_temp.adv_team_id(13)::text))
  ) ->> 'code'),
  'invalid_payload', 'a duplicate filler is rejected'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000002'),
  (select state from s12c_state_snapshots where label = 'fill-before-invalid-snapshots'),
  'duplicate-filler rejection leaves all state unchanged');

select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (pg_temp.apply_advancement_payload(
    '10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
    pg_temp.advancement_entries(pg_catalog.jsonb_set(pg_temp.advancement_snapshot(10, true, false), '{fillers,1,rank}', '2'::jsonb)),
    pg_temp.advancement_fills('10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004', pg_temp.advancement_snapshot(10, true, false)),
    pg_catalog.jsonb_set(pg_temp.advancement_snapshot(10, true, false), '{fillers,1,rank}', '2'::jsonb)
  ) ->> 'code'),
  'invalid_payload', 'a filler with the wrong source rank is rejected'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000002'),
  (select state from s12c_state_snapshots where label = 'fill-before-invalid-snapshots'),
  'wrong-rank filler rejection leaves all state unchanged');

select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (pg_temp.apply_advancement_payload(
    '10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
    pg_temp.advancement_entries(pg_catalog.jsonb_set(pg_temp.advancement_snapshot(10, true, false), '{fillers,1,order}', '1'::jsonb)),
    pg_temp.advancement_fills('10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004', pg_temp.advancement_snapshot(10, true, false)),
    pg_catalog.jsonb_set(pg_temp.advancement_snapshot(10, true, false), '{fillers,1,order}', '1'::jsonb)
  ) ->> 'code'),
  'invalid_payload', 'a filler with an invalid ordinal is rejected'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000002'),
  (select state from s12c_state_snapshots where label = 'fill-before-invalid-snapshots'),
  'wrong-order filler rejection leaves all state unchanged');

select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (pg_temp.apply_advancement_payload(
    '10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
    pg_catalog.jsonb_set(pg_temp.advancement_entries(pg_temp.advancement_snapshot(10, true, false)), '{0,team_id}', pg_catalog.to_jsonb(pg_temp.adv_team_id(19)::text)),
    pg_temp.advancement_fills('10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004', pg_temp.advancement_snapshot(10, true, false)),
    pg_temp.advancement_snapshot(10, true, false)
  ) ->> 'code'),
  'invalid_payload', 'entries that do not match the snapshot team set are rejected'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000002'),
  (select state from s12c_state_snapshots where label = 'fill-before-invalid-snapshots'),
  'snapshot-entry mismatch leaves all state unchanged');

insert into s12c_state_snapshots(label, state)
values ('fill-before-unpublished-redraw', pg_temp.tournament_state('10000000-0000-4000-8000-000000000002'));
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (pg_temp.redraw_advancement_payload(
    '10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
    '使用者要求重新抽籤',
    pg_temp.advancement_entries(pg_temp.advancement_snapshot(10, true, false)),
    pg_temp.advancement_fills('10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004', pg_temp.advancement_snapshot(10, true, false)),
    pg_temp.advancement_snapshot(10, true, false)
  ) ->> 'code'),
  'not_published', 'redraw rejects an otherwise-valid advancement snapshot before publication'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000002'),
  (select state from s12c_state_snapshots where label = 'fill-before-unpublished-redraw'),
  'unpublished redraw rejection leaves entries, stages, matches, draws, audits and revision unchanged');

update public.tournaments set is_public = true, published_at = pg_catalog.now()
where id = '10000000-0000-4000-8000-000000000002';
insert into s12c_state_snapshots(label, state)
values ('fill-metadata-before-redraw', pg_temp.non_team_match_metadata('50000000-0000-4000-8000-000000000004'));
insert into s12c_state_snapshots(label, state)
values ('fill-state-before-redraw', pg_temp.tournament_state('10000000-0000-4000-8000-000000000002'));
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (pg_temp.redraw_advancement_payload(
    '10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
    '使用者要求重新抽籤',
    pg_temp.advancement_entries(pg_temp.advancement_snapshot(10, true, true)),
    pg_temp.advancement_fills('10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004', pg_temp.advancement_snapshot(10, true, true)),
    pg_temp.advancement_snapshot(10, true, true)
  ) ->> 'code'),
  'redrawn', 'published advancement redraw succeeds before the receiving stage starts'
);
reset role;
select is((select pg_catalog.count(*)::integer from public.stage_draws where stage_id = '50000000-0000-4000-8000-000000000004'), 2, 'redraw creates exactly one new draw version');
select is((select pg_catalog.count(*)::integer from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-000000000004'), 2, 'redraw writes its audit row');
select is((select reason from public.stage_draw_audits where stage_id = '50000000-0000-4000-8000-000000000004' order by next_version desc limit 1), '使用者要求重新抽籤', 'redraw audit records the supplied reason');
select is((select pg_catalog.max(version)::integer from public.stage_draws where stage_id = '50000000-0000-4000-8000-000000000004'), 2, 'redraw advances the snapshot version to two');
select is((select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
  (select (state ->> 'revision')::bigint + 1 from s12c_state_snapshots where label = 'fill-state-before-redraw'),
  'redraw increments the schedule revision exactly once');
select is(pg_temp.non_team_match_metadata('50000000-0000-4000-8000-000000000004'),
  (select state from s12c_state_snapshots where label = 'fill-metadata-before-redraw'),
  'redraw preserves row ids, match numbers, times, courts and later-round rows');
select ok((select published_at is not null from public.tournaments where id = '10000000-0000-4000-8000-000000000002'), 'the successful redraw occurred after publication');

update public.matches set status = 'playing'::public.match_status
where stage_id = '50000000-0000-4000-8000-000000000004' and match_key = 'se:r1:m1';
insert into s12c_state_snapshots(label, state)
values ('fill-before-playing-redraw', pg_temp.tournament_state('10000000-0000-4000-8000-000000000002'));
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (pg_temp.redraw_advancement_payload(
    '10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
    '測試進行中拒絕',
    pg_temp.advancement_entries(pg_temp.advancement_snapshot(10, true, false)),
    pg_temp.advancement_fills('10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004', pg_temp.advancement_snapshot(10, true, false)),
    pg_temp.advancement_snapshot(10, true, false)
  ) ->> 'code'),
  'affected_results', 'redraw rejects a receiving stage with one match in progress'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000002'),
  (select state from s12c_state_snapshots where label = 'fill-before-playing-redraw'),
  'in-progress redraw rejection leaves entries, matches, draws, audits and revision unchanged');
update public.matches set status = 'pending'::public.match_status
where stage_id = '50000000-0000-4000-8000-000000000004' and match_key = 'se:r1:m1';

insert into s12c_state_snapshots(label, state)
values ('fill-before-first-stage-redraw', pg_temp.tournament_state('10000000-0000-4000-8000-000000000002'));
select pg_temp.begin_request('00000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (public.redraw_advancement_v1(
    '10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000003',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
    '第一階段不得重抽', pg_temp.advancement_entries(pg_temp.advancement_snapshot(10, true, false)),
    pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'match_id', '70000000-0000-4000-8000-000000000001', 'team_a_id', null, 'team_b_id', null
    )), pg_temp.advancement_snapshot(10, true, false)
  ) ->> 'code'),
  'tournament_published', 'redraw rejects the first stage'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000002'),
  (select state from s12c_state_snapshots where label = 'fill-before-first-stage-redraw'),
  'first-stage redraw rejection leaves the tournament unchanged');

insert into s12c_state_snapshots(label, state)
values ('fill-before-non-owner-redraw', pg_temp.tournament_state('10000000-0000-4000-8000-000000000002'));
select pg_temp.begin_request('00000000-0000-4000-8000-000000000002');
set local role authenticated;
select is(
  (pg_temp.redraw_advancement_payload(
    '10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-000000000002'),
    '非 owner',
    pg_temp.advancement_entries(pg_temp.advancement_snapshot(10, true, false)),
    pg_temp.advancement_fills('10000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000004', pg_temp.advancement_snapshot(10, true, false)),
    pg_temp.advancement_snapshot(10, true, false)
  ) ->> 'code'),
  'not_found', 'a non-owner cannot redraw another owner’s advancement'
);
reset role;
select is(pg_temp.tournament_state('10000000-0000-4000-8000-000000000002'),
  (select state from s12c_state_snapshots where label = 'fill-before-non-owner-redraw'),
  'non-owner redraw rejection leaves the tournament unchanged');

select ok(
  (select procedure.provolatile = 'v' and procedure.prosecdef
     and procedure.proowner = (select role.oid from pg_catalog.pg_roles as role where role.rolname = 'postgres')
     and (select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
          from pg_catalog.pg_options_to_table(coalesce(procedure.proconfig, array[]::text[]))
          where option_name = 'search_path')
     and pg_catalog.has_function_privilege('authenticated', procedure.oid, 'EXECUTE')
     and not pg_catalog.has_function_privilege('anon', procedure.oid, 'EXECUTE')
     and not pg_catalog.has_function_privilege('service_role', procedure.oid, 'EXECUTE')
     and not exists (
       select 1 from pg_catalog.aclexplode(coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))) as acl
       where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
     )
   from pg_catalog.pg_proc as procedure
   where procedure.oid = 'public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)'::pg_catalog.regprocedure),
  'apply_advancement_v1 keeps SECURITY DEFINER, empty search_path, and authenticated-only EXECUTE'
);
select ok(
  (select procedure.provolatile = 'v' and procedure.prosecdef
     and procedure.proowner = (select role.oid from pg_catalog.pg_roles as role where role.rolname = 'postgres')
     and (select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
          from pg_catalog.pg_options_to_table(coalesce(procedure.proconfig, array[]::text[]))
          where option_name = 'search_path')
     and pg_catalog.has_function_privilege('authenticated', procedure.oid, 'EXECUTE')
     and not pg_catalog.has_function_privilege('anon', procedure.oid, 'EXECUTE')
     and not pg_catalog.has_function_privilege('service_role', procedure.oid, 'EXECUTE')
     and not exists (
       select 1 from pg_catalog.aclexplode(coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))) as acl
       where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
     )
   from pg_catalog.pg_proc as procedure
   where procedure.oid = 'public.redraw_advancement_v1(uuid,uuid,bigint,text,jsonb,jsonb,jsonb)'::pg_catalog.regprocedure),
  'redraw_advancement_v1 keeps SECURITY DEFINER, empty search_path, and authenticated-only EXECUTE'
);
select ok(
  not pg_catalog.has_function_privilege('authenticated', 'private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('authenticated', 'private.advancement_snapshot_valid_v1(uuid,uuid,jsonb,jsonb,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'private.advancement_snapshot_valid_v1(uuid,uuid,jsonb,jsonb,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'private.advancement_snapshot_valid_v1(uuid,uuid,jsonb,jsonb,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('authenticated', 'private.guard_stage_pairing_config_v1()', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'private.guard_stage_pairing_config_v1()', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'private.guard_stage_pairing_config_v1()', 'EXECUTE')
  and pg_catalog.has_function_privilege('postgres', 'private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('authenticated', 'private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb,bigint)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb,bigint)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb,bigint)', 'EXECUTE')
  and pg_catalog.has_function_privilege('postgres', 'private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb,bigint)', 'EXECUTE')
  and pg_catalog.has_function_privilege('postgres', 'private.advancement_snapshot_valid_v1(uuid,uuid,jsonb,jsonb,jsonb)', 'EXECUTE')
  and pg_catalog.has_function_privilege('postgres', 'private.guard_stage_pairing_config_v1()', 'EXECUTE'),
  'new private helpers are executable only by postgres-owned definer code'
);
select ok(pg_catalog.to_regprocedure('public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb)') is null,
  'the obsolete apply_advancement_v1 signature is absent');

select * from finish();
rollback;
