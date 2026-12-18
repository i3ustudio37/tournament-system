begin;
select no_plan();

create function pg_temp.w8_id(p_fixture text, p_name text) returns uuid
language sql immutable as $$
  select md5('w8:' || p_fixture || ':' || p_name)::uuid;
$$;

insert into auth.users (id, email) values
  (pg_temp.w8_id('actor', 'owner'), 'w8-owner@example.test'),
  (pg_temp.w8_id('actor', 'other'), 'w8-other@example.test');

create function pg_temp.w8_fixture(p_fixture text, p_groups integer, p_advance integer,
  p_rounds integer, p_group_counts jsonb default null)
returns void language plpgsql as $$
declare
  tournament uuid := pg_temp.w8_id(p_fixture, 'event');
  division uuid := pg_temp.w8_id(p_fixture, 'division');
  event_day uuid := pg_temp.w8_id(p_fixture, 'day');
  match_rules jsonb := '{"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}';
begin
  insert into public.tournaments (id, owner_id, name, public_slug)
  values (tournament, pg_temp.w8_id('actor', 'owner'), p_fixture, 'w8-' || p_fixture);
  insert into public.divisions (id, tournament_id, name, division_order)
  values (division, tournament, 'Division', 1);
  insert into public.teams (id, tournament_id, division_id, name, team_no)
  select pg_temp.w8_id(p_fixture, 'team-' || n), tournament, division, 'Team ' || n, n
  from generate_series(1, 4 * p_groups) as teams(n);
  insert into public.event_days (id, tournament_id, day_date, day_order, start_minute, end_minute)
  values (event_day, tournament, '2026-12-15', 1, 480, 1200);
  insert into public.courts (id, tournament_id, court_no)
  select pg_temp.w8_id(p_fixture, 'court-' || n), tournament, n
  from generate_series(1, 2 * p_groups) as courts(n);
  insert into public.division_days (tournament_id, division_id, event_day_id)
  values (tournament, division, event_day);
  insert into public.division_courts (tournament_id, division_id, court_id, court_no)
  select tournament, division, court.id, court.court_no
  from public.courts as court where court.tournament_id = tournament;
  insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
  values
    (pg_temp.w8_id(p_fixture, 'source'), tournament, division, 1, 'Round robin', 'round_robin',
      match_rules || jsonb_build_object('format', 'round_robin', 'groupCount', p_groups,
        'groupMethod', 'random', 'sameUnit', 'separate', 'advanceCount', p_advance)
        || case when p_group_counts is null then '{}'::jsonb
                else jsonb_build_object('groupAdvanceCounts', p_group_counts) end),
    (pg_temp.w8_id(p_fixture, 'swiss'), tournament, division, 2, 'Swiss', 'swiss',
      match_rules || jsonb_build_object('format', 'swiss', 'pairingRule', 'avoid-v1')
        || case when p_rounds is null then '{}'::jsonb
                else jsonb_build_object('roundCount', p_rounds) end);
end;
$$;

create function pg_temp.w8_time(p_round integer) returns timestamptz
language sql immutable as $$
  select '2026-12-15T08:00:00+08:00'::timestamptz + (p_round - 1) * interval '35 minutes';
$$;

create function pg_temp.w8_source(p_fixture text, p_groups integer, p_swapped boolean default false) returns jsonb
language sql stable as $$
  with member as (
    select group_no, seed, pg_temp.w8_id(p_fixture, 'team-' || (4 * (group_no - 1)
      + case when p_swapped and group_no = 1 and seed <= 2 then 3 - seed else seed end)) as team_id
    from generate_series(1, p_groups) as groups(group_no)
    cross join generate_series(1, 4) as seeds(seed)
  ), roster as (
    select group_no, jsonb_agg(team_id order by seed) as slots from member group by group_no
  ), matches as (
    select jsonb_agg(jsonb_build_object(
      'match_key', 'rr:g' || a.group_no || ':r' || pair.round_no || ':m' || pair.slot,
      'round_no', pair.round_no, 'group_no', a.group_no, 'team_a_id', a.team_id, 'team_b_id', b.team_id,
      'court_no', 2 * (a.group_no - 1) + pair.slot, 'scheduled_at', pg_temp.w8_time(pair.round_no),
      'exact_time', true, 'conditional', false,
      'match_no', 2 * p_groups * (pair.round_no - 1) + 2 * (a.group_no - 1) + pair.slot
    ) order by pair.round_no, a.group_no, pair.slot) as wire
    from (values (1,1,1,4), (1,2,2,3), (2,1,1,3), (2,2,4,2), (3,1,1,2), (3,2,3,4))
      as pair(round_no, slot, a_seed, b_seed)
    join member as a on a.seed = pair.a_seed
    join member as b on b.seed = pair.b_seed and b.group_no = a.group_no
  )
  select jsonb_build_object(
    'stage_id', pg_temp.w8_id(p_fixture, 'source'), 'replace_entries', true,
    'entries', (select jsonb_agg(jsonb_build_object('team_id', team_id,
      'group_no', group_no, 'seed_in_stage', seed) order by group_no, seed) from member),
    'matches', matches.wire,
    'draw_snapshot', jsonb_build_object(
      'version', 1, 'kind', 'groups', 'groupCount', p_groups, 'method', 'random', 'sameUnit', 'separate',
      'inputTeamIds', (select jsonb_agg(team_id order by team_id) from member),
      'groups', (select jsonb_agg(slots order by group_no) from roster))
      || case when p_swapped then '{"adjusted":true}'::jsonb else '{}'::jsonb end)
  from matches;
$$;

create function pg_temp.w8_swiss(p_fixture text, p_groups integer, p_advance integer, p_rounds integer)
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'stage_id', pg_temp.w8_id(p_fixture, 'swiss'), 'replace_entries', false, 'entries', '[]'::jsonb,
    'matches', jsonb_agg(jsonb_build_object(
      'match_key', 'swiss:r' || r || ':m' || m, 'round_no', r, 'group_no', null,
      'team_a_id', null, 'team_b_id', null,
      'court_no', case when m <= p_advance / 2 then m end,
      'scheduled_at', case when m <= p_advance / 2 then pg_temp.w8_time(r + 3) end,
      'match_no', case when m <= p_advance / 2 then 6 * p_groups + (r - 1) * (p_advance / 2) + m end,
      'exact_time', true, 'conditional', false) order by r, m))
  from generate_series(1, p_rounds) as rounds(r)
  cross join lateral generate_series(1, (p_advance + case when r = 1 then 1 else 0 end) / 2) as slots(m);
$$;

create function pg_temp.w8_payload(p_fixture text, p_groups integer, p_advance integer, p_rounds integer)
returns jsonb language sql stable as $$
  select jsonb_build_object('version', 1, 'division_ids', jsonb_build_array(pg_temp.w8_id(p_fixture, 'division')),
    'stages', jsonb_build_array(pg_temp.w8_source(p_fixture, p_groups),
      pg_temp.w8_swiss(p_fixture, p_groups, p_advance, p_rounds)), 'renumber', '[]'::jsonb);
$$;

create function pg_temp.w8_revision(p_fixture text) returns bigint
language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.w8_id(p_fixture, 'event');
$$;

create function pg_temp.w8_request(p_fixture text, p_rpc text, p_payload jsonb,
  p_revision bigint default null, p_actor text default 'owner')
returns jsonb language plpgsql as $$
declare
  response jsonb;
  revision bigint := coalesce(p_revision, pg_temp.w8_revision(p_fixture));
  tournament uuid := pg_temp.w8_id(p_fixture, 'event');
  stage public.stages%rowtype;
begin
  perform set_config('private.schedule_revision_markers', '', true);
  perform set_config('request.jwt.claim.sub', pg_temp.w8_id('actor', p_actor)::text, true);
  set local role authenticated;
  case p_rpc
    when 'legacy' then
      response := public.persist_tournament_schedule(tournament, revision, p_payload - 'division_ids' - 'renumber');
    when 'v1' then
      response := public.persist_division_schedules_v1(tournament, revision, p_payload);
    when 'v2' then
      response := public.persist_division_schedules_v2(tournament, revision, p_payload);
    when 'publish' then
      response := public.publish_tournament(tournament, revision);
    when 'update' then
      select * into strict stage from public.stages where id = pg_temp.w8_id(p_fixture, p_payload ->> 'stage');
      response := public.update_stage_v1(tournament, stage.division_id, stage.id, revision,
        stage.name, stage.format::text,
        (stage.config - coalesce(p_payload ->> 'remove', '')) || coalesce(p_payload -> 'patch', '{}'::jsonb));
    when 'adjust' then
      response := public.adjust_stage_and_schedule_v1(tournament, pg_temp.w8_id(p_fixture, 'source'),
        revision, 1, 'Swap group slots', p_payload #> '{stages,0,draw_snapshot}', '{}'::uuid[], p_payload);
    when 'advance' then
      response := public.apply_advancement_v1(tournament, pg_temp.w8_id(p_fixture, 'swiss'),
        revision, p_payload -> 'entries', p_payload -> 'fills', null);
    when 'override' then
      response := public.override_advancement_v1(tournament, revision, pg_temp.w8_id(p_fixture, 'swiss'),
        (p_payload ->> 'removed')::uuid, 'withdrawn', 'Fixture replacement',
        (p_payload ->> 'replacement')::uuid, p_payload -> 'entries', p_payload -> 'fills', null);
    when 'round' then
      response := public.persist_swiss_round_v1(tournament, pg_temp.w8_id(p_fixture, 'division'),
        pg_temp.w8_id(p_fixture, 'swiss'), revision, p_payload);
  end case;
  reset role;
  perform set_config('private.schedule_revision_markers', '', true);
  return response;
end;
$$;

create function pg_temp.w8_state(p_fixture text) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'revision', pg_temp.w8_revision(p_fixture),
    'matches', (select jsonb_agg(to_jsonb(m) order by m.id) from public.matches as m
      where m.tournament_id = tournament),
    'entries', (select jsonb_agg(to_jsonb(e) order by e.stage_id, e.team_id) from public.stage_entries as e
      where e.tournament_id = tournament),
    'draws', (select jsonb_agg(to_jsonb(d) order by d.id) from public.stage_draws as d
      where d.tournament_id = tournament),
    'audits', (select jsonb_agg(to_jsonb(a) order by a.id) from public.stage_draw_audits as a
      where a.tournament_id = tournament))
  from (select pg_temp.w8_id(p_fixture, 'event') as tournament) as fixture;
$$;

create function pg_temp.w8_reject(p_fixture text, p_rpc text, p_payload jsonb, p_label text,
  p_code text default 'invalid_payload', p_revision bigint default null, p_actor text default 'owner')
returns setof text language plpgsql as $$
declare
  before_state jsonb := pg_temp.w8_state(p_fixture);
  response jsonb;
begin
  response := pg_temp.w8_request(p_fixture, p_rpc, p_payload, p_revision, p_actor);
  return next is(response ->> 'code', p_code, p_fixture || ' rejects ' || p_label);
  return next is(pg_temp.w8_state(p_fixture), before_state, p_fixture || ' leaves all state intact after ' || p_label);
end;
$$;

create function pg_temp.w8_role_reject(p_fixture text, p_rpc text, p_payload jsonb, p_label text, p_actor text,
  p_sqlstate text, p_message text default null)
returns setof text language plpgsql as $$
declare
  before_state jsonb := pg_temp.w8_state(p_fixture);
  statement text;
  verdict text;
begin
  if p_actor = 'anon' then
    -- Parse the RPC call under anon, independent of cached owner test statements.
    statement := format('select public.%I(%L,%s,%L)',
      case p_rpc
        when 'legacy' then 'persist_tournament_schedule'
        when 'v1' then 'persist_division_schedules_v1'
        when 'v2' then 'persist_division_schedules_v2'
      end,
      pg_temp.w8_id(p_fixture, 'event'), pg_temp.w8_revision(p_fixture),
      case when p_rpc = 'legacy' then p_payload - 'division_ids' - 'renumber' else p_payload end);
    set local role anon;
    verdict := throws_ok(statement, p_sqlstate, p_message, p_fixture || ' rejects ' || p_label);
    reset role;
    return next verdict;
  else
    return next throws_ok(format('select pg_temp.w8_request(%L,%L,%L,null,%L)', p_fixture, p_rpc, p_payload, p_actor),
      p_sqlstate, p_message, p_fixture || ' rejects ' || p_label);
  end if;
  return next is(pg_temp.w8_state(p_fixture), before_state, p_fixture || ' leaves all state intact after ' || p_label);
end;
$$;

-- Rank-first qualifiers, with the second half rotated once to avoid same-group
-- pairs for the 2x2, 3x2 and 2/3 fixtures. The last odd qualifier has the bye.
create function pg_temp.w8_advancement(p_fixture text, p_quotas integer[], p_override boolean default false)
returns jsonb language sql stable as $$
  with roster as (
    select group_no, seed_in_stage, team_id from public.stage_entries
    where stage_id = pg_temp.w8_id(p_fixture, 'source')
  ), replacement as (
    select team_id from roster where group_no = 1 and seed_in_stage = p_quotas[1] + 1
  ), qualifiers as (
    select array_agg(case when p_override and group_no = 1 and seed_in_stage = 1
                          then (select team_id from replacement) else team_id end
                     order by seed_in_stage, group_no) as teams
    from roster where seed_in_stage <= p_quotas[group_no]
  ), pairs as (
    select teams, cardinality(teams) as entrants, cardinality(teams) / 2 as half from qualifiers
  )
  select jsonb_build_object(
    'removed', (select team_id from roster where group_no = 1 and seed_in_stage = 1),
    'replacement', (select team_id from replacement),
    'entries', (select jsonb_agg(jsonb_build_object('team_id', team_id, 'group_no', null, 'seed_in_stage', seed)
      order by seed) from unnest(teams) with ordinality as member(team_id, seed)),
    'fills', (select jsonb_agg(jsonb_build_object(
      'match_id', match.id,
      'team_a_id', teams[case when slot <= half then slot else entrants end],
      'team_b_id', case when slot <= half then teams[half + (slot % half) + 1] end
    ) order by slot)
    from generate_series(1, (entrants + 1) / 2) as slots(slot)
    join public.matches as match on match.stage_id = pg_temp.w8_id(p_fixture, 'swiss')
      and match.match_key = 'swiss:r1:m' || slot))
  from pairs;
$$;

create function pg_temp.w8_round_two(p_fixture text, p_entries jsonb) returns jsonb
language sql stable as $$
  with roster as (select jsonb_array_length(p_entries) as entrants)
  select jsonb_agg(jsonb_build_object(
    'tournament_id', pg_temp.w8_id(p_fixture, 'event'), 'division_id', pg_temp.w8_id(p_fixture, 'division'),
    'stage_id', pg_temp.w8_id(p_fixture, 'swiss'), 'match_key', 'swiss:r2:m' || n,
    'round_no', 2, 'group_no', null, 'team_a_id', p_entries -> (case when n <= entrants / 2 then n - 1 else entrants - 1 end) -> 'team_id',
    'team_b_id', case when n <= entrants / 2 then p_entries -> (n + entrants / 2 - 1) -> 'team_id' end,
    'court_no', match.court_no, 'scheduled_at', match.scheduled_at, 'match_no', match.match_no,
    'exact_time', coalesce(match.exact_time, false), 'conditional', false
  ) order by n)
  from roster
  cross join lateral generate_series(1, (entrants + 1) / 2) as slots(n)
  left join public.matches as match on match.stage_id = pg_temp.w8_id(p_fixture, 'swiss')
    and match.match_key = 'swiss:r2:m' || n;
$$;

create temporary table w8_cases (rpc text, fixture text, groups integer, entrants integer, rounds integer, counts jsonb);
insert into w8_cases
select rpc, rpc || '-' || name, groups, entrants, rounds, counts::jsonb
from (values ('legacy'), ('v1'), ('v2')) as rpcs(rpc)
cross join (values ('four', 2, 4, 3, null), ('six', 3, 6, 4, '[2,2,2]'),
                   ('five', 2, 5, 3, '[2,3]')) as scenarios(name, groups, entrants, rounds, counts);

select pg_temp.w8_fixture(fixture, groups, entrants, rounds, counts) from w8_cases;

-- The same assertions reproduce the rejection before W8 and verify the fix after it.
create temporary table w8_results as
with inputs as materialized (
  select *, pg_temp.w8_revision(fixture) as revision,
    pg_temp.w8_payload(fixture, groups, entrants, rounds) as payload
  from w8_cases
)
select *, pg_temp.w8_request(fixture, rpc, payload, revision) as response from inputs;

select is(coalesce(response ->> 'code', response ->> 'ok'), 'true',
  fixture || ' accepts pending Swiss reservations') from w8_results;
select is(pg_temp.w8_revision(fixture), revision + 1, fixture || ' bumps the revision once') from w8_results;
select is((
  select jsonb_agg(jsonb_build_object(
    'match_key', m.match_key, 'round_no', m.round_no, 'group_no', m.group_no,
    'team_a_id', m.team_a_id, 'team_b_id', m.team_b_id,
    'court_no', m.court_no, 'scheduled_at', m.scheduled_at, 'match_no', m.match_no,
    'exact_time', m.exact_time, 'conditional', m.conditional) order by m.round_no, m.match_key)
  from public.matches as m where m.stage_id = pg_temp.w8_id(fixture, 'swiss')
), payload #> '{stages,1,matches}', fixture || ' saves the exact Swiss keys, teams and placements')
from w8_results;
select is((select count(*) from public.stage_entries
  where stage_id = pg_temp.w8_id(fixture, 'swiss')), 0::bigint, fixture || ' leaves advancement entries empty')
from w8_results;

-- Exercise rejection against a persisted pending draft, including its existing draw and audit.
create temporary table w8_invalid_requests as
select fixture, rpc, bad.label, jsonb_set(payload, '{stages,1}', bad.stage) as payload
from w8_results
cross join lateral (select payload #> '{stages,1}' as stage, payload #> '{stages,1,matches}' as matches) as original
cross join lateral (select jsonb_agg(jsonb_build_object(
  'team_id', pg_temp.w8_id(fixture, 'team-' || n), 'group_no', null, 'seed_in_stage', n
) order by n) as entries from generate_series(1, entrants) as members(n)) as roster
cross join lateral (values
  ('payload entries', original.stage || jsonb_build_object('replace_entries', true, 'entries', roster.entries)),
  ('opening real teams', jsonb_set(jsonb_set(original.stage, '{matches,0,team_a_id}',
    roster.entries #> '{0,team_id}'), '{matches,0,team_b_id}', roster.entries #> '{1,team_id}')),
  ('later-round real team', jsonb_set(original.stage,
    array['matches', ((entrants + 1) / 2)::text, 'team_a_id'], roster.entries #> '{0,team_id}')),
  ('draw snapshot', original.stage || jsonb_build_object('draw_snapshot', '{"version":1}'::jsonb)),
  ('noncanonical round', jsonb_set(original.stage, array['matches', ((entrants + 1) / 2)::text, 'match_key'], '"swiss:r02:m1"')),
  ('noncanonical opening slot', jsonb_set(original.stage, '{matches,0,match_key}', '"swiss:r1:m01"')),
  ('wrong namespace', jsonb_set(original.stage, '{matches,0,match_key}', '"se:r1:m1"')),
  ('key round and round_no disagree', jsonb_set(original.stage, '{matches,0,round_no}', '2')),
  ('out-of-range round', jsonb_set(jsonb_set(original.stage, '{matches,0,round_no}', to_jsonb(rounds + 1)),
    '{matches,0,match_key}', to_jsonb('swiss:r' || (rounds + 1) || ':m1'))),
  ('out-of-range slot', jsonb_set(original.stage, '{matches,0,match_key}', '"swiss:r1:m201"')),
  ('missing opening key', jsonb_set(original.stage, '{matches}', original.matches - 0)),
  ('missing reservation key', jsonb_set(original.stage, '{matches}', original.matches - (-1))),
  ('extra opening key', jsonb_set(original.stage, '{matches}', original.matches || jsonb_build_array(
    original.matches -> 0 || '{"match_key":"swiss:r1:m201","match_no":100}'::jsonb))),
  ('extra reservation key', jsonb_set(original.stage, '{matches}', original.matches || jsonb_build_array(
    original.matches -> (-1) || jsonb_build_object('match_key', 'swiss:r' || rounds || ':m201', 'match_no', 100)))),
  ('duplicate key', jsonb_set(original.stage, '{matches,1,match_key}', '"swiss:r1:m1"')),
  ('non-null group', jsonb_set(original.stage, '{matches,0,group_no}', '1')),
  ('conditional match', jsonb_set(original.stage, '{matches,0,conditional}', 'true')),
  ('opening match missing court', jsonb_set(original.stage, '{matches,0,court_no}', 'null')),
  ('reservation missing time', jsonb_set(original.stage, array['matches', ((entrants + 1) / 2)::text, 'scheduled_at'], 'null')),
  ('placed odd bye', case when entrants % 2 = 1 then jsonb_set(original.stage,
    array['matches', (entrants / 2)::text], original.matches -> (entrants / 2) || jsonb_build_object(
      'court_no', 3, 'scheduled_at', pg_temp.w8_time(4), 'match_no', 100)) end),
  ('foreign stage', jsonb_set(original.stage, '{stage_id}', to_jsonb(pg_temp.w8_id(
    case when fixture = 'v1-six' then 'v2-six' else 'v1-six' end, 'swiss'))))
) as bad(label, stage)
where bad.stage is not null;
select verdict.* from w8_invalid_requests
cross join lateral pg_temp.w8_reject(fixture, rpc, payload, label) as verdict;

select verdict.* from w8_results
cross join lateral pg_temp.w8_reject(fixture, rpc, payload, 'stale revision', 'stale_revision', revision) as verdict;
select verdict.* from w8_results
cross join lateral pg_temp.w8_reject(fixture, rpc, payload, 'non-owner', 'not_owner', null, 'other') as verdict;
select verdict.* from w8_results
cross join lateral pg_temp.w8_role_reject(fixture, rpc, payload, 'anonymous caller', 'anon', '42501') as verdict;
select verdict.* from w8_results
cross join lateral pg_temp.w8_reject(fixture, rpc,
  jsonb_set(payload, '{division_ids,0}', to_jsonb(pg_temp.w8_id('foreign', 'division'))),
  'wrong division') as verdict where rpc <> 'legacy';

select verdict.* from w8_results
cross join lateral (values
  ('source', jsonb_build_object('advanceCount', entrants + 1)),
  ('swiss', '{"roundCount":6}'::jsonb)
) as edit(stage, patch)
cross join lateral pg_temp.w8_role_reject(fixture, 'update',
  jsonb_build_object('stage', edit.stage, 'patch', edit.patch), 'locked ' || edit.stage || ' settings',
  'owner', '55000', 'stage_graph_locked') as verdict;

create temporary table w8_settings as
select rpc, rpc || '-' || label as fixture, label, stage, patch
from (values ('legacy'), ('v1'), ('v2')) as rpcs(rpc)
cross join (values
  ('entrants-small', 'source', '{"advanceCount":1}'::jsonb),
  ('entrants-large', 'source', '{"advanceCount":201}'),
  ('entrants-fraction', 'source', '{"advanceCount":2.5}'),
  ('entrants-string', 'source', '{"advanceCount":"4"}'),
  ('entrants-null', 'source', '{"advanceCount":null}'),
  ('entrants-over-roster', 'source', '{"advanceCount":9}'),
  ('rounds-large', 'swiss', '{"roundCount":33}'),
  ('rounds-int-max', 'swiss', '{"roundCount":2147483647}'),
  ('rounds-fraction', 'swiss', '{"roundCount":2.5}'),
  ('rounds-string', 'swiss', '{"roundCount":"4"}'),
  ('rounds-null', 'swiss', '{"roundCount":null}')
) as settings(label, stage, patch);

select pg_temp.w8_fixture(fixture, 2, 4, 3) from w8_settings;
select is(pg_temp.w8_request(fixture, 'update', jsonb_build_object('stage', stage, 'patch', patch)) ->> 'ok',
  'true', fixture || ' reaches the stored-config validation through update_stage_v1') from w8_settings;
select verdict.* from w8_settings
cross join lateral pg_temp.w8_reject(fixture, rpc, pg_temp.w8_payload(fixture, 2, 4, 3), label) as verdict;

-- Configs rejected by the current settings guard can still occur in old records.
-- Disable only that guard while setting up historically malformed fixtures.
create temporary table w8_historical as
select rpc, rpc || '-' || label as fixture, label, stage, patch
from (values ('legacy'), ('v1'), ('v2')) as rpcs(rpc)
cross join (values
  ('counts-disagree', 'source', '{"groupAdvanceCounts":[2,3]}'::jsonb),
  ('counts-exceed-group', 'source', '{"advanceCount":6,"groupAdvanceCounts":[1,5]}'),
  ('unexpected-pairing', 'swiss', '{"pairingRule":"draw-v1"}'),
  ('unexpected-bye-rule', 'swiss', '{"byeRule":"draw"}')
) as settings(label, stage, patch);
select pg_temp.w8_fixture(fixture, 2, 4, 3) from w8_historical;
alter table public.stages disable trigger stages_pairing_config_update;
update public.stages as stage set config = stage.config || historical.patch
from w8_historical as historical where stage.id = pg_temp.w8_id(historical.fixture, historical.stage);
alter table public.stages enable trigger stages_pairing_config_update;
select verdict.* from w8_historical
cross join lateral pg_temp.w8_reject(fixture, rpc, pg_temp.w8_payload(fixture, 2, 4, 3), label) as verdict;

create temporary table w8_single as
select rpc, rpc || '-single-' || mode || '-' || entrants as fixture, mode, round_config, entrants
from (values ('legacy'), ('v1'), ('v2')) as rpcs(rpc)
cross join (values ('missing', null::integer), ('explicit', 1)) as settings(mode, round_config)
cross join (values (4), (5)) as sizes(entrants);

select pg_temp.w8_fixture(fixture, 2, entrants, round_config,
  case when entrants = 5 then '[2,3]'::jsonb end) from w8_single;
select verdict.* from w8_single
cross join lateral pg_temp.w8_reject(fixture, rpc, pg_temp.w8_payload(fixture, 2, entrants, 3),
  'single-round configuration with a multi-round payload') as verdict;
select is(pg_temp.w8_request(fixture, rpc, pg_temp.w8_payload(fixture, 2, entrants, 1)) ->> 'ok',
  'true', fixture || ' keeps the original single-round schedule path') from w8_single;
select verdict.* from w8_single
cross join lateral pg_temp.w8_reject(fixture, 'publish', null, 'single-round empty bye',
  'unplaced_matches') as verdict where entrants = 5;

create temporary table w8_source_controls as
select rpc, rpc || '-' || name as fixture, name
from (values ('legacy'), ('v1'), ('v2')) as rpcs(rpc)
cross join (values ('opening'), ('swiss-source'), ('third-stage')) as scenarios(name);
select pg_temp.w8_fixture(fixture, 2, 4, 3) from w8_source_controls;
delete from public.stages as stage using w8_source_controls as fixture
where fixture.name = 'opening' and stage.id = pg_temp.w8_id(fixture.fixture, 'swiss');
update public.stages as stage set format = 'swiss',
  config = jsonb_build_object('format', 'swiss', 'pointsToWin', 13, 'roundCount', 1, 'advanceCount', 4,
    'time', stage.config -> 'time')
from w8_source_controls as fixture
where fixture.name in ('opening', 'swiss-source') and stage.id = pg_temp.w8_id(fixture.fixture, 'source');
update public.stages as stage set stage_order = 3
from w8_source_controls as fixture where fixture.name = 'third-stage'
  and stage.id = pg_temp.w8_id(fixture.fixture, 'swiss');
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.w8_id(fixture, 'middle'), pg_temp.w8_id(fixture, 'event'), pg_temp.w8_id(fixture, 'division'),
  2, 'Second source', 'round_robin', '{"format":"round_robin","groupCount":1,"advanceCount":4}'
from w8_source_controls where name = 'third-stage';

create function pg_temp.w8_opening(p_fixture text, p_with_draw boolean) returns jsonb language sql stable as $$
  with teams as (
    select array_agg(pg_temp.w8_id(p_fixture, 'team-' || n) order by n) as ids
    from generate_series(1, 8) as members(n)
  ), wire as (
    select pg_temp.w8_swiss(p_fixture, 0, 8, 1) || jsonb_build_object(
      'stage_id', pg_temp.w8_id(p_fixture, 'source')) as stage
  )
  select wire.stage || case when not p_with_draw then '{}'::jsonb else jsonb_build_object(
    'replace_entries', true,
    'draw_snapshot', jsonb_build_object('version', 1, 'kind', 'swiss', 'inputTeamIds',
      (select jsonb_agg(id order by id) from unnest(ids) as members(id)), 'order', to_jsonb(ids)),
    'entries', (select jsonb_agg(jsonb_build_object('team_id', id, 'group_no', null, 'seed_in_stage', seed) order by seed)
      from unnest(ids) with ordinality as members(id, seed)),
    'matches', (select jsonb_agg(match.row || jsonb_build_object(
        'team_a_id', ids[slot], 'team_b_id', ids[slot + 4], 'scheduled_at', pg_temp.w8_time(1)) order by slot)
      from jsonb_array_elements(wire.stage -> 'matches') with ordinality as match(row, slot)))
  end
  from teams, wire;
$$;

select verdict.* from w8_source_controls
cross join lateral (select pg_temp.w8_payload(fixture, 2, 4, 3) as payload) as request
cross join lateral pg_temp.w8_reject(fixture, rpc, jsonb_set(payload, '{stages}',
  case name
    when 'opening' then jsonb_build_array(pg_temp.w8_opening(fixture, false))
    when 'swiss-source' then jsonb_build_array(pg_temp.w8_opening(fixture, true), payload #> '{stages,1}')
    else (payload -> 'stages') || jsonb_build_array(jsonb_build_object(
      'stage_id', pg_temp.w8_id(fixture, 'middle'), 'replace_entries', false, 'entries', '[]'::jsonb, 'matches', '[]'::jsonb))
  end), name || ' uses the existing validator') as verdict;
select is(pg_temp.w8_request(fixture, rpc, jsonb_set(pg_temp.w8_payload(fixture, 2, 4, 3), '{stages}',
  jsonb_build_array(pg_temp.w8_opening(fixture, true)))) ->> 'ok',
  'true', fixture || ' still accepts a valid W4 opening draw')
from w8_source_controls where name = 'opening';
select is(check_stage.state, 'not_pending', fixture || ' is outside the W8 database scope')
from w8_source_controls
cross join lateral private.validate_pending_swiss_schedule_v1(pg_temp.w8_id(fixture, 'event'),
  pg_temp.w8_id(fixture, 'division'), pg_temp.w8_id(fixture, case when name = 'opening' then 'source' else 'swiss' end),
  null) as check_stage;

-- Atomic continuation first attempts redraw. A W8 rejection must undo that
-- redraw and audit along with all rows and the revision.
create temporary table w8_adjustment as
select fixture, jsonb_set(payload, '{stages,0}', pg_temp.w8_source(fixture, groups, true)) as payload,
  pg_temp.w8_revision(fixture) as revision
from w8_results where fixture = 'v2-four';
select verdict.* from w8_adjustment
cross join lateral pg_temp.w8_reject(fixture, 'adjust',
  jsonb_set(payload, '{stages,1,matches,0,conditional}', 'true'),
  'invalid pending stage during atomic continuation') as verdict;
select is(pg_temp.w8_request(fixture, 'adjust', payload) ->> 'draw_version', '2',
  'atomic continuation saves W8 reservations with the second draw version') from w8_adjustment;
select is(pg_temp.w8_revision(fixture), revision + 1, 'atomic continuation shares one revision with its redraw')
from w8_adjustment;

-- The v2 core must reject a structurally invalid W8 stage before checking
-- overlap with this active source match, and retain S1b for a valid one.
update public.matches set status = 'playing', actual_started_at = pg_temp.w8_time(1)
where stage_id = pg_temp.w8_id('v2-four', 'source') and match_key = 'rr:g1:r1:m1';
select verdict.* from w8_adjustment
cross join lateral (select jsonb_set(payload, '{stages,1,matches,0,scheduled_at}', to_jsonb(pg_temp.w8_time(1))) as overlap) as conflict
cross join lateral (values
  (jsonb_set(conflict.overlap, '{stages,1,matches,0,match_key}', '"swiss:r1:m01"'), 'invalid_payload'),
  (conflict.overlap, 'court_overlap_active')
) as cases(request, code)
cross join lateral pg_temp.w8_reject(fixture, 'v2', cases.request, 'active collision with ' || cases.code, cases.code) as verdict;
update public.matches set status = 'pending', actual_started_at = null
where stage_id = pg_temp.w8_id('v2-four', 'source') and match_key = 'rr:g1:r1:m1';

select ok(
  (select p.proowner = 'postgres'::regrole and p.proacl::text = '{postgres=X/postgres}'
     and not p.prosecdef and p.proconfig = array['search_path=""'] and p.provolatile = 's'
   from pg_proc as p where p.oid = 'private.validate_pending_swiss_schedule_v1(uuid,uuid,uuid,jsonb)'::regprocedure),
  'W8 helper is postgres-only, security invoker, stable, and has an empty search_path');
set local role authenticated;
select throws_ok(
  'select private.validate_pending_swiss_schedule_v1(null,null,null,null)', '42501',
  'permission denied for function validate_pending_swiss_schedule_v1', 'authenticated cannot execute the helper');
reset role;

-- Confirm an otherwise identical empty bye outside the exact slot is rejected.
update public.matches set match_key = 'swiss:r1:m4'
where stage_id = pg_temp.w8_id('v2-five', 'swiss') and match_key = 'swiss:r1:m3';
select * from pg_temp.w8_reject('v2-five', 'publish', null, 'unplaced row outside the expected bye key', 'unplaced_matches');
update public.matches set match_key = 'swiss:r1:m3'
where stage_id = pg_temp.w8_id('v2-five', 'swiss') and match_key = 'swiss:r1:m4';

select is(coalesce(result.response ->> 'code', result.response ->> 'ok'), 'true',
  fixture || ' publishes every placed match and only exempts the expected empty Swiss bye')
from w8_cases
cross join lateral (select pg_temp.w8_request(fixture, 'publish', null) as response) as result;

select verdict.* from w8_results
cross join lateral pg_temp.w8_reject(fixture, rpc, payload, 'published regeneration', 'tournament_published') as verdict;

create temporary table w8_advances as
select fixture, entrants, case entrants when 4 then array[2,2] when 6 then array[2,2,2] else array[2,3] end as quotas
from w8_results;

select verdict.* from w8_advances
cross join lateral pg_temp.w8_reject(fixture, 'round',
  pg_temp.w8_round_two(fixture, pg_temp.w8_advancement(fixture, quotas) -> 'entries'),
  'second draw before advancement', 'previous_round_incomplete') as verdict;

select is(pg_temp.w8_request(fixture, 'advance', pg_temp.w8_advancement(fixture, quotas)) ->> 'ok',
  'true', fixture || ' applies advancement after publish') from w8_advances;
select is((select count(*) from public.stage_entries where stage_id = pg_temp.w8_id(fixture, 'swiss')),
  entrants::bigint, fixture || ' has M = N after applying advancement') from w8_advances;
select is(pg_temp.w8_request(fixture, 'override', pg_temp.w8_advancement(fixture, quotas, true)) ->> 'ok',
  'true', fixture || ' applies a replacement qualifier after publish') from w8_advances;
select is((select count(*) from public.stage_entries where stage_id = pg_temp.w8_id(fixture, 'swiss')),
  entrants::bigint, fixture || ' has M = N after replacing a qualifier') from w8_advances;
select ok((select team_a_id is not null and team_b_id is null
     and court_no is null and scheduled_at is null and match_no is null
   from public.matches where stage_id = pg_temp.w8_id(fixture, 'swiss') and match_key = 'swiss:r1:m3'),
  fixture || ' fills the unplaced opening bye with one team') from w8_advances where entrants = 5;
select ok(not exists (
  select 1 from public.matches as match
  join public.stage_entries as a on a.stage_id = pg_temp.w8_id(fixture, 'source') and a.team_id = match.team_a_id
  join public.stage_entries as b on b.stage_id = a.stage_id and b.team_id = match.team_b_id
  where match.stage_id = pg_temp.w8_id(fixture, 'swiss') and match.round_no = 1 and a.group_no = b.group_no
), fixture || ' pairs opening matches across source groups') from w8_advances;

-- Prepare the exact synthetic unpublished draft state for the replan contract.
-- The real published path above already proved generation is frozen.
update public.tournaments as event set is_public = false, published_at = null
from w8_advances as advanced where event.id = pg_temp.w8_id(advanced.fixture, 'event');
create temporary table w8_after_advancement as
select result.fixture, result.rpc, coalesce(adjustment.payload, result.payload) as payload,
  pg_temp.w8_state(result.fixture) as state
from w8_results as result left join w8_adjustment as adjustment using (fixture);

create function pg_temp.w8_draft_control(p_fixture text, p_rpc text, p_payload jsonb)
returns text language plpgsql as $$
declare
  response jsonb;
begin
  response := pg_temp.w8_request(p_fixture, p_rpc, p_payload);
  raise exception using errcode = 'P8801', message = 'discard draft control writes';
exception when sqlstate 'P8801' then
  return coalesce(response ->> 'code', response ->> 'ok');
end;
$$;

create temporary table w8_forgery_controls as
select draft.fixture, draft.rpc, attempt.label, jsonb_set(attempt.payload, '{stages,0}',
    draft.payload #> '{stages,0}') as payload, expected.response
from w8_after_advancement as draft
join w8_invalid_requests as attempt using (fixture, rpc)
join (values
  ('payload entries', 'true'), ('opening real teams', 'true'),
  ('later-round real team', 'invalid_payload'), ('draw snapshot', 'invalid_payload')
) as expected(label, response) on expected.label = attempt.label;
select is(validation.state, 'not_pending', fixture || ' uses the old validator for ' || label || ' once entries exist')
from w8_forgery_controls
cross join lateral private.validate_pending_swiss_schedule_v1(pg_temp.w8_id(fixture, 'event'),
  pg_temp.w8_id(fixture, 'division'), pg_temp.w8_id(fixture, 'swiss'), payload #> '{stages,1}') as validation;
select is(pg_temp.w8_draft_control(fixture, rpc, payload), response,
  fixture || ' gets the original response for ' || label || ' after advancement')
from w8_forgery_controls;

select is(pg_temp.w8_request(fixture, rpc, payload) ->> 'ok', 'true',
  fixture || ' replans an unpublished draft with existing advancement') from w8_after_advancement;
select is(
  jsonb_path_query_array(pg_temp.w8_state(fixture) -> 'entries', '$[*] ? (@.stage_id == $target)',
    jsonb_build_object('target', pg_temp.w8_id(fixture, 'swiss'))),
  jsonb_path_query_array(state -> 'entries', '$[*] ? (@.stage_id == $target)',
    jsonb_build_object('target', pg_temp.w8_id(fixture, 'swiss'))),
  fixture || ' retains all advancement entries on draft regeneration') from w8_after_advancement;
select is(
  (select jsonb_agg(jsonb_build_array(saved -> 'id', saved -> 'team_a_id', saved -> 'team_b_id') order by saved ->> 'id')
    from jsonb_array_elements(pg_temp.w8_state(fixture) -> 'matches') as saved),
  (select jsonb_agg(jsonb_build_array(saved -> 'id', saved -> 'team_a_id', saved -> 'team_b_id') order by saved ->> 'id')
    from jsonb_array_elements(state -> 'matches') as saved),
  fixture || ' retains assigned teams and match identities on draft regeneration')
from w8_after_advancement;
select is(pg_temp.w8_request(fixture, 'publish', null) ->> 'ok', 'true',
  fixture || ' publishes the advanced draft again') from w8_after_advancement;

update public.matches as match set score_a = 13, score_b = 9, status = 'done'
from w8_advances as advanced where match.stage_id = pg_temp.w8_id(advanced.fixture, 'swiss')
  and match.round_no = 1 and match.team_b_id is not null;
select is(pg_temp.w8_request(fixture, 'round',
  pg_temp.w8_round_two(fixture, pg_temp.w8_advancement(fixture, quotas, true) -> 'entries')) ->> 'ok',
  'true', fixture || ' fills the second round after finishing the opening round')
from w8_advances;
select is((select count(*) from public.matches where stage_id = pg_temp.w8_id(fixture, 'swiss')
  and round_no = 2 and team_a_id is not null and team_b_id is not null),
  (entrants / 2)::bigint, fixture || ' fills exactly the reserved second-round courts')
from w8_advances;

-- The existing RPC permits an M=4 override of the five-seat plan. Its empty
-- opening bye keeps the next draw closed until the actual qualifier is filled.
select pg_temp.w8_fixture('mismatch-five', 2, 5, 3, '[2,3]');
select is(pg_temp.w8_request('mismatch-five', 'v2', pg_temp.w8_payload('mismatch-five', 2, 5, 3)) ->> 'ok',
  'true', 'mismatch control creates the pending five-team schedule');
select is(pg_temp.w8_request('mismatch-five', 'publish', null) ->> 'ok',
  'true', 'mismatch control publishes the five-team schedule');
select is(pg_temp.w8_request('mismatch-five', 'advance', pg_temp.w8_advancement('mismatch-five', array[2,2])) ->> 'ok',
  'true', 'existing advancement accepts M=4 for the N=5 schedule');
update public.matches set score_a = 13, score_b = 9, status = 'done'
where stage_id = pg_temp.w8_id('mismatch-five', 'swiss') and round_no = 1 and team_b_id is not null;
select * from pg_temp.w8_reject('mismatch-five', 'round',
  pg_temp.w8_round_two('mismatch-five', pg_temp.w8_advancement('mismatch-five', array[2,2]) -> 'entries'),
  'second draw for M=4 with a pending fifth seat', 'previous_round_incomplete');

select * from finish();
rollback;
