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


create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object(
      'sub', p_user_id::text, 'role', 'authenticated'
    )::text,
    true
  );
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;

create function pg_temp.score_payload(p_match_id uuid, p_a integer, p_b integer, p_status text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'target', pg_catalog.jsonb_build_object(
      'expected', pg_catalog.jsonb_build_object(
        'id', match.id,
        'tournament_id', match.tournament_id,
        'division_id', match.division_id,
        'stage_id', match.stage_id,
        'match_key', match.match_key,
        'team_a_id', match.team_a_id,
        'team_b_id', match.team_b_id,
        'score_a', match.score_a,
        'score_b', match.score_b,
        'end_scores', match.end_scores,
        'status', match.status
      ),
      'next', pg_catalog.jsonb_build_object(
        'score_a', p_a,
        'score_b', p_b,
        'end_scores', null,
        'status', p_status
      )
    )
  )
  from public.matches as match
  where match.id = p_match_id;
$$;
revoke execute on function pg_temp.score_payload(uuid, integer, integer, text) from public;
grant execute on function pg_temp.score_payload(uuid, integer, integer, text) to authenticated;

create function pg_temp.swiss_rows(
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid
)
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'tournament_id', p_tournament_id,
      'division_id', p_division_id,
      'stage_id', p_stage_id,
      'match_key', 'swiss:r2:m1',
      'round_no', 2,
      'group_no', null,
      'team_a_id', '85000000-0000-4000-8000-000000000001',
      'team_b_id', '85000000-0000-4000-8000-000000000002',
      'court_no', 1,
      'scheduled_at', '2026-09-25T10:00:00+08:00',
      'exact_time', true,
      'conditional', false,
      'match_no', 10
    ),
    pg_catalog.jsonb_build_object(
      'tournament_id', p_tournament_id,
      'division_id', p_division_id,
      'stage_id', p_stage_id,
      'match_key', 'swiss:r2:m2',
      'round_no', 2,
      'group_no', null,
      'team_a_id', '85000000-0000-4000-8000-000000000003',
      'team_b_id', '85000000-0000-4000-8000-000000000004',
      'court_no', 2,
      'scheduled_at', '2026-09-25T10:00:00+08:00',
      'exact_time', true,
      'conditional', false,
      'match_no', 11
    )
  );
$$;

insert into auth.users (id, email) values
  ('81000000-0000-4000-8000-000000000001', 'publish-lock-owner@example.test'),
  ('81000000-0000-4000-8000-000000000002', 'publish-lock-other@example.test');

select pg_temp.begin_request('81000000-0000-4000-8000-000000000001');

insert into public.tournaments (id, owner_id, name, public_slug) values
  ('82000000-0000-4000-8000-000000000001', '81000000-0000-4000-8000-000000000001', 'Published Fixture', 'publish-lock-pub'),
  ('82000000-0000-4000-8000-000000000002', '81000000-0000-4000-8000-000000000001', 'Unpublished Fixture', 'publish-lock-unpub'),
  ('82000000-0000-4000-8000-000000000003', '81000000-0000-4000-8000-000000000001', 'Foreign Fixture', 'publish-lock-foreign');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('83000000-0000-4000-8000-000000000001', '82000000-0000-4000-8000-000000000001', 'Published Open', 1),
  ('83000000-0000-4000-8000-000000000002', '82000000-0000-4000-8000-000000000002', 'Unpublished Open', 1),
  ('83000000-0000-4000-8000-000000000003', '82000000-0000-4000-8000-000000000003', 'Foreign Open', 1),
  ('83000000-0000-4000-8000-000000000004', '82000000-0000-4000-8000-000000000001', 'Published Other Division', 2);

insert into public.event_days (
  id, tournament_id, day_date, day_order, start_minute, end_minute, breaks
) values
  ('87000000-0000-4000-8000-000000000001', '82000000-0000-4000-8000-000000000001', '2026-09-25', 1, 540, 1440, '[]'),
  ('87000000-0000-4000-8000-000000000002', '82000000-0000-4000-8000-000000000002', '2026-09-25', 1, 540, 1440, '[]'),
  ('87000000-0000-4000-8000-000000000003', '82000000-0000-4000-8000-000000000002', '2026-09-26', 2, 540, 1440, '[]'),
  ('87000000-0000-4000-8000-000000000004', '82000000-0000-4000-8000-000000000003', '2026-09-25', 1, 540, 1440, '[]');

insert into public.courts (id, tournament_id, court_no, name) values
  ('86000000-0000-4000-8000-000000000001', '82000000-0000-4000-8000-000000000001', 1, 'Published Court 1'),
  ('86000000-0000-4000-8000-000000000002', '82000000-0000-4000-8000-000000000001', 2, 'Published Court 2'),
  ('86000000-0000-4000-8000-000000000003', '82000000-0000-4000-8000-000000000002', 1, 'Unpublished Court 1'),
  ('86000000-0000-4000-8000-000000000004', '82000000-0000-4000-8000-000000000002', 2, 'Unpublished Court 2'),
  ('86000000-0000-4000-8000-000000000005', '82000000-0000-4000-8000-000000000002', 3, 'Unpublished Court 3'),
  ('86000000-0000-4000-8000-000000000006', '82000000-0000-4000-8000-000000000003', 1, 'Foreign Court 1');

insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  ('82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '86000000-0000-4000-8000-000000000001', 1),
  ('82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '86000000-0000-4000-8000-000000000002', 2),
  ('82000000-0000-4000-8000-000000000002', '83000000-0000-4000-8000-000000000002', '86000000-0000-4000-8000-000000000003', 1),
  ('82000000-0000-4000-8000-000000000003', '83000000-0000-4000-8000-000000000003', '86000000-0000-4000-8000-000000000006', 1);

insert into public.division_days (tournament_id, division_id, event_day_id) values
  ('82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '87000000-0000-4000-8000-000000000001'),
  ('82000000-0000-4000-8000-000000000002', '83000000-0000-4000-8000-000000000002', '87000000-0000-4000-8000-000000000002'),
  ('82000000-0000-4000-8000-000000000003', '83000000-0000-4000-8000-000000000003', '87000000-0000-4000-8000-000000000004');

insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
) values
  ('84000000-0000-4000-8000-000000000001', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', 1, 'Qualifying', 'round_robin', '{"format":"round_robin","groupCount":1,"advanceCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('84000000-0000-4000-8000-000000000002', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', 2, 'Final', 'single_elim', '{"format":"single_elim","advanceCount":null,"pointsToWin":13,"placementScope":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('84000000-0000-4000-8000-000000000003', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', 3, 'Placement', 'single_elim', '{"format":"single_elim","advanceCount":null,"pointsToWin":13,"placementScope":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('84000000-0000-4000-8000-000000000004', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', 4, 'Swiss', 'swiss', '{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('84000000-0000-4000-8000-000000000005', '82000000-0000-4000-8000-000000000002', '83000000-0000-4000-8000-000000000002', 1, 'Unpublished Swiss', 'swiss', '{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('84000000-0000-4000-8000-000000000006', '82000000-0000-4000-8000-000000000003', '83000000-0000-4000-8000-000000000003', 1, 'Foreign stage', 'round_robin', '{"format":"round_robin","groupCount":1,"advanceCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('84000000-0000-4000-8000-000000000007', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000004', 1, 'Other-division stage', 'round_robin', '{"format":"round_robin","groupCount":1,"advanceCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('84000000-0000-4000-8000-000000000008', '82000000-0000-4000-8000-000000000002', '83000000-0000-4000-8000-000000000002', 2, 'Unpublished next stage', 'round_robin', '{"format":"round_robin","groupCount":1,"advanceCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');

insert into public.teams (id, tournament_id, division_id, name, org, team_no) values
  ('85000000-0000-4000-8000-000000000001', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', 'Alpha', 'A unit', 1),
  ('85000000-0000-4000-8000-000000000002', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', 'Bravo', 'B unit', 2),
  ('85000000-0000-4000-8000-000000000003', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', 'Charlie', 'C unit', 3),
  ('85000000-0000-4000-8000-000000000004', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', 'Delta', 'D unit', 4),
  ('85000000-0000-4000-8000-000000000005', '82000000-0000-4000-8000-000000000002', '83000000-0000-4000-8000-000000000002', 'Echo', 'E unit', 1),
  ('85000000-0000-4000-8000-000000000006', '82000000-0000-4000-8000-000000000002', '83000000-0000-4000-8000-000000000002', 'Foxtrot', 'F unit', 2),
  ('85000000-0000-4000-8000-000000000007', '82000000-0000-4000-8000-000000000003', '83000000-0000-4000-8000-000000000003', 'Golf', 'G unit', 1),
  ('85000000-0000-4000-8000-000000000008', '82000000-0000-4000-8000-000000000003', '83000000-0000-4000-8000-000000000003', 'Hotel', 'H unit', 2),
  ('85000000-0000-4000-8000-000000000009', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000004', 'Indigo', 'I unit', 1),
  ('85000000-0000-4000-8000-000000000010', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000004', 'Jade', 'J unit', 2);

insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  ('82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000004', '86000000-0000-4000-8000-000000000002', 2);

insert into public.division_days (tournament_id, division_id, event_day_id) values
  ('82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000004', '87000000-0000-4000-8000-000000000001');

insert into public.stage_entries (
  tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
) values
  ('82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000001', '85000000-0000-4000-8000-000000000001', 1, 1),
  ('82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000001', '85000000-0000-4000-8000-000000000002', 1, 2),
  ('82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000001', '85000000-0000-4000-8000-000000000003', 1, 3),
  ('82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000001', '85000000-0000-4000-8000-000000000004', 1, 4),
  ('82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000002', '85000000-0000-4000-8000-000000000001', null, 1),
  ('82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000002', '85000000-0000-4000-8000-000000000002', null, 2),
  ('82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000002', '85000000-0000-4000-8000-000000000003', null, 3),
  ('82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000002', '85000000-0000-4000-8000-000000000004', null, 4),
  ('82000000-0000-4000-8000-000000000002', '83000000-0000-4000-8000-000000000002', '84000000-0000-4000-8000-000000000005', '85000000-0000-4000-8000-000000000005', null, 1),
  ('82000000-0000-4000-8000-000000000002', '83000000-0000-4000-8000-000000000002', '84000000-0000-4000-8000-000000000005', '85000000-0000-4000-8000-000000000006', null, 2);

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, score_a, score_b, court_no, scheduled_at, exact_time, status, match_no
) values
  ('88000000-0000-4000-8000-000000000001', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000001', 'rr:g1:r1:m1', 1, 1, '85000000-0000-4000-8000-000000000001', '85000000-0000-4000-8000-000000000002', null, null, 1, '2026-09-25T09:00:00+08:00', true, 'pending', 1),
  ('88000000-0000-4000-8000-000000000002', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000001', 'rr:g1:r1:m2', 1, 1, '85000000-0000-4000-8000-000000000003', '85000000-0000-4000-8000-000000000004', null, null, 2, '2026-09-25T11:00:00+08:00', true, 'pending', 2),
  ('88000000-0000-4000-8000-000000000003', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000002', 'se:r1:m1', 1, null, '85000000-0000-4000-8000-000000000001', '85000000-0000-4000-8000-000000000004', null, null, 1, '2026-09-25T12:00:00+08:00', true, 'pending', 3),
  ('88000000-0000-4000-8000-000000000004', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000002', 'se:r2:m1', 2, null, '85000000-0000-4000-8000-000000000001', '85000000-0000-4000-8000-000000000002', null, null, 2, '2026-09-25T13:00:00+08:00', true, 'pending', 4),
  ('88000000-0000-4000-8000-000000000005', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000002', 'se:r1:m2', 1, null, '85000000-0000-4000-8000-000000000002', '85000000-0000-4000-8000-000000000003', 13, 5, 1, '2026-09-25T14:00:00+08:00', true, 'done', 5),
  ('88000000-0000-4000-8000-000000000006', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000004', 'swiss:r1:m1', 1, null, '85000000-0000-4000-8000-000000000001', '85000000-0000-4000-8000-000000000002', 13, 5, 1, '2026-09-25T09:00:00+08:00', true, 'done', 6),
  ('88000000-0000-4000-8000-000000000007', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000004', 'swiss:r1:m2', 1, null, '85000000-0000-4000-8000-000000000003', '85000000-0000-4000-8000-000000000004', 13, 6, 2, '2026-09-25T09:00:00+08:00', true, 'done', 7),
  ('88000000-0000-4000-8000-000000000008', '82000000-0000-4000-8000-000000000002', '83000000-0000-4000-8000-000000000002', '84000000-0000-4000-8000-000000000005', 'swiss:r1:m1', 1, null, '85000000-0000-4000-8000-000000000005', '85000000-0000-4000-8000-000000000006', null, null, 1, '2026-09-25T09:00:00+08:00', true, 'pending', 1),
  ('88000000-0000-4000-8000-000000000009', '82000000-0000-4000-8000-000000000003', '83000000-0000-4000-8000-000000000003', '84000000-0000-4000-8000-000000000006', 'rr:g1:r1:m1', 1, 1, '85000000-0000-4000-8000-000000000007', '85000000-0000-4000-8000-000000000008', null, null, 1, '2026-09-25T09:00:00+08:00', true, 'pending', 1),
  ('88000000-0000-4000-8000-000000000010', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000004', '84000000-0000-4000-8000-000000000007', 'rr:g1:r1:m1', 1, 1, '85000000-0000-4000-8000-000000000009', '85000000-0000-4000-8000-000000000010', null, null, 2, '2026-09-25T10:00:00+08:00', true, 'pending', 8),
  ('88000000-0000-4000-8000-000000000011', '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000003', 'se:r1:m1', 1, null, '85000000-0000-4000-8000-000000000001', '85000000-0000-4000-8000-000000000002', null, null, 2, '2026-09-25T15:00:00+08:00', true, 'pending', 9);

update public.tournaments
set is_public = true, published_at = pg_catalog.now()
where id = '82000000-0000-4000-8000-000000000001';

select ok(
  not pg_catalog.has_table_privilege('authenticated', 'public.matches', 'INSERT')
  and not pg_catalog.has_table_privilege('authenticated', 'public.matches', 'UPDATE')
  and not pg_catalog.has_table_privilege('authenticated', 'public.matches', 'DELETE')
  and not pg_catalog.has_table_privilege('anon', 'public.matches', 'INSERT')
  and not pg_catalog.has_table_privilege('anon', 'public.matches', 'UPDATE')
  and not pg_catalog.has_table_privilege('anon', 'public.matches', 'DELETE')
  and not pg_catalog.has_table_privilege('authenticated', 'public.stage_entries', 'INSERT')
  and not pg_catalog.has_table_privilege('authenticated', 'public.stage_entries', 'UPDATE')
  and not pg_catalog.has_table_privilege('authenticated', 'public.stage_entries', 'DELETE')
  and not pg_catalog.has_table_privilege('anon', 'public.stage_entries', 'INSERT')
  and not pg_catalog.has_table_privilege('anon', 'public.stage_entries', 'UPDATE')
  and not pg_catalog.has_table_privilege('anon', 'public.stage_entries', 'DELETE'),
  'authenticated and anon have no direct match or entry INSERT/UPDATE/DELETE table grants'
);

select ok(
  not pg_catalog.has_column_privilege('authenticated', 'public.matches', 'score_a', 'UPDATE')
  and not pg_catalog.has_column_privilege('authenticated', 'public.matches', 'team_a_id', 'INSERT')
  and not pg_catalog.has_column_privilege('anon', 'public.matches', 'scheduled_at', 'UPDATE')
  and not pg_catalog.has_column_privilege('authenticated', 'public.stage_entries', 'team_id', 'INSERT')
  and not pg_catalog.has_column_privilege('authenticated', 'public.stage_entries', 'group_no', 'UPDATE'),
  'no prior column-level grants survive the table-level revocations'
);

select ok(
  pg_catalog.has_function_privilege('authenticated', 'public.adjust_match_v1(uuid,uuid,uuid,bigint,integer,timestamp with time zone,boolean)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'public.adjust_match_v1(uuid,uuid,uuid,bigint,integer,timestamp with time zone,boolean)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.adjust_match_v1(uuid,uuid,uuid,bigint,integer,timestamp with time zone,boolean)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('authenticated', 'public.adjust_match_v1(uuid,uuid,bigint,integer,timestamp with time zone,boolean)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'public.adjust_match_v1(uuid,uuid,bigint,integer,timestamp with time zone,boolean)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.adjust_match_v1(uuid,uuid,bigint,integer,timestamp with time zone,boolean)', 'EXECUTE')
  and not exists (
    select 1
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where procedure.oid =
      'public.adjust_match_v1(uuid,uuid,bigint,integer,timestamp with time zone,boolean)'::pg_catalog.regprocedure
      and privilege.grantee <> procedure.proowner
  )
  and pg_catalog.has_function_privilege('authenticated', 'public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)', 'EXECUTE'),
  'only the division-scoped signature is executable by authenticated; the old unscoped signature is owner-only'
);

select ok(
  procedure.prosecdef
  and procedure.proowner = (select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user)
  and pg_catalog.array_length(procedure.proconfig, 1) = 1
  and (
    select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(coalesce(procedure.proconfig, array[]::text[]))
    where option_name = 'search_path'
  ),
  'adjust_match_v1 is SECURITY DEFINER with an empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid = 'public.adjust_match_v1(uuid,uuid,uuid,bigint,integer,timestamp with time zone,boolean)'::pg_catalog.regprocedure;

select ok(
  procedure.prosecdef
  and procedure.proowner = (select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user)
  and pg_catalog.array_length(procedure.proconfig, 1) = 1
  and (
    select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(coalesce(procedure.proconfig, array[]::text[]))
    where option_name = 'search_path'
  ),
  'apply_advancement_v1 is SECURITY DEFINER with an empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid = 'public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)'::pg_catalog.regprocedure;

select ok(
  not exists (
    select 1
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where procedure.oid in (
      'private.guard_published_tournament_settings()'::pg_catalog.regprocedure,
      'public.adjust_match_v1(uuid,uuid,uuid,bigint,integer,timestamp with time zone,boolean)'::pg_catalog.regprocedure,
      'public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)'::pg_catalog.regprocedure
    )
      and privilege.grantee not in (
        procedure.proowner,
        (select role.oid from pg_catalog.pg_roles as role where role.rolname = 'authenticated')
      )
  ),
  'trigger execution is private and the two RPC ACLs contain only owner/authenticated'
);

select ok(
  (select procedure.prosecdef
      and procedure.proowner = (select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user)
      and pg_catalog.array_length(procedure.proconfig, 1) = 1
      and (
        select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
        from pg_catalog.pg_options_to_table(coalesce(procedure.proconfig, array[]::text[]))
        where option_name = 'search_path'
      )
      and not exists (
        select 1 from pg_catalog.aclexplode(
          coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
        ) as privilege
        where privilege.grantee <> procedure.proowner
      )
   from pg_catalog.pg_proc as procedure
   where procedure.oid = 'private.guard_published_tournament_settings()'::pg_catalog.regprocedure),
  'the trigger function is SECURITY DEFINER, has an empty search_path, and is executable only by its owner'
);

select ok(
  (select pg_catalog.count(*) = 14 and pg_catalog.bool_and(procedure.prosecdef)
      and pg_catalog.bool_and(procedure.proowner = (select role.oid from pg_catalog.pg_roles as role where rolname = current_user))
      and pg_catalog.bool_and(pg_catalog.array_length(procedure.proconfig, 1) = 1)
      and pg_catalog.bool_and((
        select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
        from pg_catalog.pg_options_to_table(coalesce(procedure.proconfig, array[]::text[]))
        where option_name = 'search_path'
      ))
   from pg_catalog.pg_proc as procedure
   where procedure.oid in (
     'public.persist_tournament_schedule(uuid,bigint,jsonb)'::pg_catalog.regprocedure,
     'public.replace_division_resources(uuid,uuid,bigint,uuid[],jsonb)'::pg_catalog.regprocedure,
     'public.edit_event_day(uuid,uuid,bigint,integer,integer,jsonb)'::pg_catalog.regprocedure,
     'public.delete_last_event_day(uuid,uuid,bigint)'::pg_catalog.regprocedure,
     'public.delete_court(uuid,uuid,bigint)'::pg_catalog.regprocedure,
     'public.reorder_division(uuid,uuid,bigint,text)'::pg_catalog.regprocedure,
     'public.delete_division(uuid,uuid,bigint,text)'::pg_catalog.regprocedure,
     'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure,
     'public.preview_stage_structure_change(uuid,uuid,uuid)'::pg_catalog.regprocedure,
     'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure,
     'public.correct_match_score_v1(uuid,bigint,jsonb)'::pg_catalog.regprocedure,
     'public.persist_swiss_round_v1(uuid,uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure,
     'public.adjust_match_v1(uuid,uuid,uuid,bigint,integer,timestamp with time zone,boolean)'::pg_catalog.regprocedure,
     'public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)'::pg_catalog.regprocedure
   )
   and not exists (
     select 1
     from pg_catalog.pg_proc as checked
     cross join lateral pg_catalog.aclexplode(
       coalesce(checked.proacl, pg_catalog.acldefault('f', checked.proowner))
     ) as privilege
     where checked.oid in (
       'public.persist_tournament_schedule(uuid,bigint,jsonb)'::pg_catalog.regprocedure,
       'public.replace_division_resources(uuid,uuid,bigint,uuid[],jsonb)'::pg_catalog.regprocedure,
       'public.edit_event_day(uuid,uuid,bigint,integer,integer,jsonb)'::pg_catalog.regprocedure,
       'public.delete_last_event_day(uuid,uuid,bigint)'::pg_catalog.regprocedure,
       'public.delete_court(uuid,uuid,bigint)'::pg_catalog.regprocedure,
       'public.reorder_division(uuid,uuid,bigint,text)'::pg_catalog.regprocedure,
       'public.delete_division(uuid,uuid,bigint,text)'::pg_catalog.regprocedure,
       'public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure,
       'public.preview_stage_structure_change(uuid,uuid,uuid)'::pg_catalog.regprocedure,
       'public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure,
       'public.correct_match_score_v1(uuid,bigint,jsonb)'::pg_catalog.regprocedure,
       'public.persist_swiss_round_v1(uuid,uuid,uuid,bigint,jsonb)'::pg_catalog.regprocedure,
       'public.adjust_match_v1(uuid,uuid,uuid,bigint,integer,timestamp with time zone,boolean)'::pg_catalog.regprocedure,
       'public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)'::pg_catalog.regprocedure
     )
       and (privilege.grantee not in (checked.proowner,
             (select role.oid from pg_catalog.pg_roles as role where rolname = 'authenticated'))
         or privilege.privilege_type <> 'EXECUTE'
         or privilege.grantor <> checked.proowner
         or privilege.is_grantable)
   )),
  'all replaced/new RPCs are SECURITY DEFINER, retain the migration owner, and expose only owner/authenticated ACL entries'
);

select ok(
  (select prosecdef from pg_catalog.pg_proc where oid = 'public.persist_tournament_schedule(uuid,bigint,jsonb)'::pg_catalog.regprocedure),
  'persist_tournament_schedule is now SECURITY DEFINER; the prior migration declared SECURITY INVOKER'
);

select ok(
  (select pg_catalog.count(*) = 7
      and pg_catalog.bool_and(
        (trigger_row.tgtype & 1) = 1
        and (trigger_row.tgtype & 2) = 2
        and (trigger_row.tgtype & 4) = 4
        and (trigger_row.tgtype & 8) = 8
        and (trigger_row.tgtype & 16) = 16
        and trigger_row.tgfoid = 'private.guard_published_tournament_settings()'::pg_catalog.regprocedure
        and trigger_row.tgenabled <> 'D'
      )
   from pg_catalog.pg_trigger as trigger_row
   where trigger_row.tgrelid in (
      'public.event_days'::pg_catalog.regclass,
      'public.courts'::pg_catalog.regclass,
      'public.divisions'::pg_catalog.regclass,
      'public.division_days'::pg_catalog.regclass,
      'public.division_courts'::pg_catalog.regclass,
      'public.teams'::pg_catalog.regclass,
      'public.stages'::pg_catalog.regclass
    )
      and trigger_row.tgname = 'a_published_settings_guard'
  ),
  'all seven configuration tables have row triggers for INSERT, UPDATE, and DELETE'
);

create function pg_temp.try_published_setting_write()
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.event_days set start_minute = 541
  where id = '87000000-0000-4000-8000-000000000001';
end;
$$;
revoke all on function pg_temp.try_published_setting_write() from public;
grant execute on function pg_temp.try_published_setting_write() to authenticated;
select pg_temp.begin_request('81000000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $query$select pg_temp.try_published_setting_write()$query$,
  '55000', 'tournament_published',
  'the published-state lock also applies inside a SECURITY DEFINER writer'
);
reset role;

-- Authenticated can still make the explicitly allowed text-only corrections.
select pg_temp.begin_request('81000000-0000-4000-8000-000000000001');
set local role authenticated;
select lives_ok($query$update public.courts set name = 'Renamed court' where id = '86000000-0000-4000-8000-000000000001'$query$, 'published court name updates remain allowed');
select lives_ok($query$update public.divisions set name = 'Renamed division' where id = '83000000-0000-4000-8000-000000000001'$query$, 'published division name updates remain allowed');
select lives_ok($query$update public.teams set name = 'Renamed team', org = 'Renamed unit' where id = '85000000-0000-4000-8000-000000000001'$query$, 'published team name and org updates remain allowed');
-- M4 (20261007090000_roster_and_units): staff and member names join the
-- published-team whitelist.
select lives_ok($query$update public.teams set leader = 'Leader A', manager = 'Manager A', coach = 'Coach A', member_1 = 'Member 1', member_2 = 'Member 2', member_3 = 'Member 3', member_4 = 'Member 4' where id = '85000000-0000-4000-8000-000000000001'$query$, 'published team staff and member name updates remain allowed');
-- #269 (M29): the owner renames a published stage through update_stage_v1.
select lives_ok($query$select pg_temp.owner_update_stage('84000000-0000-4000-8000-000000000001', null, 'Renamed stage')$query$, 'published stage name updates remain allowed');
reset role;

-- Rejected setting writes prove the trigger uses tournament state regardless
-- of caller; every failure is isolated by pgTAP's exception subtransaction.
select throws_ok($query$update public.event_days set breaks = '[{"startMinute":600,"durationMinutes":30,"label":"Lunch"}]' where id = '87000000-0000-4000-8000-000000000001'$query$, '55000', 'tournament_published', 'published event-day/rest-window updates are blocked');
select throws_ok($query$insert into public.event_days (id,tournament_id,day_date,day_order,start_minute,end_minute) values ('87000000-0000-4000-8000-000000000011','82000000-0000-4000-8000-000000000001','2026-09-27',2,540,1440)$query$, '55000', 'tournament_published', 'published event-day INSERT is blocked');
select throws_ok($query$delete from public.event_days where id = '87000000-0000-4000-8000-000000000001'$query$, '55000', 'tournament_published', 'published event-day DELETE is blocked');

select throws_ok($query$update public.courts set court_no = 8 where id = '86000000-0000-4000-8000-000000000001'$query$, '55000', 'tournament_published', 'published court number updates are blocked');
select throws_ok($query$insert into public.courts (id,tournament_id,court_no,name) values ('86000000-0000-4000-8000-000000000011','82000000-0000-4000-8000-000000000001',8,'New court')$query$, '55000', 'tournament_published', 'published court INSERT is blocked');
select throws_ok($query$delete from public.courts where id = '86000000-0000-4000-8000-000000000001'$query$, '55000', 'tournament_published', 'published court DELETE is blocked');

select throws_ok($query$update public.divisions set division_order = 8 where id = '83000000-0000-4000-8000-000000000001'$query$, '55000', 'tournament_published', 'published division order updates are blocked');
select throws_ok($query$insert into public.divisions (id,tournament_id,name,division_order) values ('83000000-0000-4000-8000-000000000011','82000000-0000-4000-8000-000000000001','New division',8)$query$, '55000', 'tournament_published', 'published division INSERT is blocked');
select throws_ok($query$delete from public.divisions where id = '83000000-0000-4000-8000-000000000001'$query$, '55000', 'tournament_published', 'published division DELETE is blocked');

select throws_ok($query$update public.division_days set start_minute = 600 where division_id = '83000000-0000-4000-8000-000000000001'$query$, '55000', 'tournament_published', 'published division-day updates are blocked');
select throws_ok($query$insert into public.division_days (tournament_id,division_id,event_day_id) values ('82000000-0000-4000-8000-000000000001','83000000-0000-4000-8000-000000000001','87000000-0000-4000-8000-000000000001')$query$, '55000', 'tournament_published', 'published division-day INSERT is blocked');
select throws_ok($query$delete from public.division_days where division_id = '83000000-0000-4000-8000-000000000001'$query$, '55000', 'tournament_published', 'published division-day DELETE is blocked');

select throws_ok($query$update public.division_courts set court_no = 8 where division_id = '83000000-0000-4000-8000-000000000001' and court_no = 1$query$, '55000', 'tournament_published', 'published division-court updates are blocked');
select throws_ok($query$insert into public.division_courts (tournament_id,division_id,court_id,court_no) values ('82000000-0000-4000-8000-000000000001','83000000-0000-4000-8000-000000000001','86000000-0000-4000-8000-000000000002',2)$query$, '55000', 'tournament_published', 'published division-court INSERT is blocked');
select throws_ok($query$delete from public.division_courts where division_id = '83000000-0000-4000-8000-000000000001' and court_no = 1$query$, '55000', 'tournament_published', 'published division-court DELETE is blocked');

select throws_ok($query$update public.teams set team_no = 8 where id = '85000000-0000-4000-8000-000000000001'$query$, '55000', 'tournament_published', 'published team number updates are blocked');
select throws_ok($query$update public.teams set seed = 3 where id = '85000000-0000-4000-8000-000000000001'$query$, '55000', 'tournament_published', 'published team seed updates are blocked');
select throws_ok($query$update public.teams set leader = 'Leader B', seed = 3 where id = '85000000-0000-4000-8000-000000000001'$query$, '55000', 'tournament_published', 'a published staff-name update that also changes the seed is blocked');
select throws_ok($query$insert into public.teams (id,tournament_id,division_id,name,team_no) values ('85000000-0000-4000-8000-000000000011','82000000-0000-4000-8000-000000000001','83000000-0000-4000-8000-000000000001','New team',8)$query$, '55000', 'tournament_published', 'published team INSERT is blocked');
select throws_ok($query$delete from public.teams where id = '85000000-0000-4000-8000-000000000001'$query$, '55000', 'tournament_published', 'published team DELETE is blocked');

select throws_ok($query$update public.stages set stage_order = 8 where id = '84000000-0000-4000-8000-000000000001'$query$, '55000', 'tournament_published', 'published stage structure updates are blocked');
select throws_ok($query$insert into public.stages (id,tournament_id,division_id,stage_order,name,format) values ('84000000-0000-4000-8000-000000000011','82000000-0000-4000-8000-000000000001','83000000-0000-4000-8000-000000000001',8,'New stage','round_robin')$query$, '55000', 'tournament_published', 'published stage INSERT is blocked');
select throws_ok($query$delete from public.stages where id = '84000000-0000-4000-8000-000000000001'$query$, '55000', 'tournament_published', 'published stage DELETE is blocked');

select ok(
  (select name = 'Renamed court' from public.courts where id = '86000000-0000-4000-8000-000000000001')
  and (select name = 'Renamed division' from public.divisions where id = '83000000-0000-4000-8000-000000000001')
  and (select name = 'Renamed team' and org = 'Renamed unit'
      and leader = 'Leader A' and manager = 'Manager A' and coach = 'Coach A'
      and member_1 = 'Member 1' and member_2 = 'Member 2'
      and member_3 = 'Member 3' and member_4 = 'Member 4'
    from public.teams where id = '85000000-0000-4000-8000-000000000001')
  and (select name = 'Renamed stage' from public.stages where id = '84000000-0000-4000-8000-000000000001'),
  'the four allowed text-only updates persisted'
);

select throws_ok(
  $query$delete from public.tournaments where id = '82000000-0000-4000-8000-000000000001'$query$,
  '55000', 'tournament_published',
  'S11a-1 prevents deleting a published tournament before its configuration cascades'
);

-- An unpublished tournament retains all existing configuration DML behavior.
-- The test runs as the migration owner because division allocation tables have
-- intentionally been write-only through their existing RPC since S7.
select lives_ok($query$update public.event_days set start_minute = 550 where id = '87000000-0000-4000-8000-000000000002'$query$, 'unpublished event_days UPDATE is allowed');
select lives_ok($query$insert into public.event_days (id,tournament_id,day_date,day_order,start_minute,end_minute) values ('87000000-0000-4000-8000-000000000012','82000000-0000-4000-8000-000000000002','2026-09-27',3,540,1440)$query$, 'unpublished event_days INSERT is allowed');
select lives_ok($query$delete from public.event_days where id = '87000000-0000-4000-8000-000000000012'$query$, 'unpublished event_days DELETE is allowed');
select lives_ok($query$update public.event_days set start_minute = 540 where id = '87000000-0000-4000-8000-000000000002'$query$, 'unpublished event_days changes can be restored');

select lives_ok($query$update public.courts set court_no = 4 where id = '86000000-0000-4000-8000-000000000003'$query$, 'unpublished courts UPDATE is allowed');
select lives_ok($query$insert into public.courts (id,tournament_id,court_no,name) values ('86000000-0000-4000-8000-000000000012','82000000-0000-4000-8000-000000000002',5,'Temporary court')$query$, 'unpublished courts INSERT is allowed');
select lives_ok($query$delete from public.courts where id = '86000000-0000-4000-8000-000000000012'$query$, 'unpublished courts DELETE is allowed');

select lives_ok($query$update public.divisions set division_order = 2 where id = '83000000-0000-4000-8000-000000000002'$query$, 'unpublished divisions UPDATE is allowed');
select lives_ok($query$insert into public.divisions (id,tournament_id,name,division_order) values ('83000000-0000-4000-8000-000000000012','82000000-0000-4000-8000-000000000002','Temporary division',3)$query$, 'unpublished divisions INSERT is allowed');
select lives_ok($query$delete from public.divisions where id = '83000000-0000-4000-8000-000000000012'$query$, 'unpublished divisions DELETE is allowed');
select lives_ok($query$update public.divisions set division_order = 1 where id = '83000000-0000-4000-8000-000000000002'$query$, 'unpublished division ordering can be restored');

select lives_ok($query$update public.division_days set start_minute = 550 where division_id = '83000000-0000-4000-8000-000000000002'$query$, 'unpublished division_days UPDATE is allowed');
select lives_ok($query$insert into public.division_days (tournament_id,division_id,event_day_id) values ('82000000-0000-4000-8000-000000000002','83000000-0000-4000-8000-000000000002','87000000-0000-4000-8000-000000000003')$query$, 'unpublished division_days INSERT is allowed');
select lives_ok($query$delete from public.division_days where division_id = '83000000-0000-4000-8000-000000000002' and event_day_id = '87000000-0000-4000-8000-000000000003'$query$, 'unpublished division_days DELETE is allowed');
select lives_ok($query$update public.division_days set start_minute = null where division_id = '83000000-0000-4000-8000-000000000002' and event_day_id = '87000000-0000-4000-8000-000000000002'$query$, 'unpublished division-day windows can be restored');

select lives_ok($query$update public.division_courts set court_id = '86000000-0000-4000-8000-000000000004', court_no = 2 where division_id = '83000000-0000-4000-8000-000000000002' and court_id = '86000000-0000-4000-8000-000000000003'$query$, 'unpublished division_courts UPDATE is allowed');
select lives_ok($query$insert into public.division_courts (tournament_id,division_id,court_id,court_no) values ('82000000-0000-4000-8000-000000000002','83000000-0000-4000-8000-000000000002','86000000-0000-4000-8000-000000000003',4)$query$, 'unpublished division_courts INSERT is allowed');
select lives_ok($query$delete from public.division_courts where division_id = '83000000-0000-4000-8000-000000000002' and court_id = '86000000-0000-4000-8000-000000000003'$query$, 'unpublished division_courts DELETE is allowed');
select lives_ok($query$update public.division_courts set court_id = '86000000-0000-4000-8000-000000000003', court_no = 4 where division_id = '83000000-0000-4000-8000-000000000002' and court_id = '86000000-0000-4000-8000-000000000004'$query$, 'unpublished court allocation can be restored');
select lives_ok($query$update public.courts set court_no = 1 where id = '86000000-0000-4000-8000-000000000003'$query$, 'unpublished court numbering can be restored');

select lives_ok($query$update public.teams set team_no = 10, seed = 20 where id = '85000000-0000-4000-8000-000000000005'$query$, 'unpublished teams UPDATE is allowed');
select lives_ok($query$insert into public.teams (id,tournament_id,division_id,name,team_no) values ('85000000-0000-4000-8000-000000000012','82000000-0000-4000-8000-000000000002','83000000-0000-4000-8000-000000000002','Temporary team',3)$query$, 'unpublished teams INSERT is allowed');
select lives_ok($query$delete from public.teams where id = '85000000-0000-4000-8000-000000000012'$query$, 'unpublished teams DELETE is allowed');
select lives_ok($query$update public.teams set team_no = 1, seed = null where id = '85000000-0000-4000-8000-000000000005'$query$, 'unpublished team ordering can be restored');

select lives_ok($query$update public.stages set name = 'Temporary stage name' where id = '84000000-0000-4000-8000-000000000005'$query$, 'unpublished stages UPDATE is allowed');
select lives_ok($query$insert into public.stages (id,tournament_id,division_id,stage_order,name,format) values ('84000000-0000-4000-8000-000000000012','82000000-0000-4000-8000-000000000002','83000000-0000-4000-8000-000000000002',3,'Temporary stage','round_robin')$query$, 'unpublished stages INSERT is allowed');
select lives_ok($query$delete from public.stages where id = '84000000-0000-4000-8000-000000000012'$query$, 'unpublished stages DELETE is allowed');
select lives_ok($query$update public.stages set name = 'Unpublished Swiss' where id = '84000000-0000-4000-8000-000000000005'$query$, 'unpublished stage name can be restored');

-- All authenticated direct writes fail at the privilege boundary.
select pg_temp.begin_request('81000000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok($query$insert into public.matches (tournament_id,division_id,stage_id,match_key,round_no) values ('82000000-0000-4000-8000-000000000001','83000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','direct-insert',9)$query$, '42501', 'permission denied for table matches', 'authenticated cannot directly INSERT matches');
select throws_ok($query$update public.matches set score_a = 1 where id = '88000000-0000-4000-8000-000000000001'$query$, '42501', 'permission denied for table matches', 'authenticated cannot directly UPDATE matches');
select throws_ok($query$delete from public.matches where id = '88000000-0000-4000-8000-000000000001'$query$, '42501', 'permission denied for table matches', 'authenticated cannot directly DELETE matches');
select throws_ok($query$insert into public.stage_entries (tournament_id,division_id,stage_id,team_id) values ('82000000-0000-4000-8000-000000000001','83000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','85000000-0000-4000-8000-000000000001')$query$, '42501', 'permission denied for table stage_entries', 'authenticated cannot directly INSERT stage_entries');
select throws_ok($query$update public.stage_entries set group_no = 2 where tournament_id = '82000000-0000-4000-8000-000000000001'$query$, '42501', 'permission denied for table stage_entries', 'authenticated cannot directly UPDATE stage_entries');
select throws_ok($query$delete from public.stage_entries where tournament_id = '82000000-0000-4000-8000-000000000001'$query$, '42501', 'permission denied for table stage_entries', 'authenticated cannot directly DELETE stage_entries');
reset role;

-- The new single-match RPC works both before and after publication and changes
-- only its three placement fields, with exactly one revision increment.
create temporary table revision_witness (case_name text primary key, revision bigint not null);
grant select on pg_temp.revision_witness to authenticated;
insert into pg_temp.revision_witness
select 'adjust-published', schedule_revision from public.tournaments
where id = '82000000-0000-4000-8000-000000000001';
select pg_temp.begin_request('81000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  public.adjust_match_v1(
    '82000000-0000-4000-8000-000000000001',
    '83000000-0000-4000-8000-000000000001',
    '88000000-0000-4000-8000-000000000001',
    (select revision from pg_temp.revision_witness where case_name = 'adjust-published'),
    2, '2026-09-25T10:00:00+08:00', true
  ) ->> 'revision',
  ((select revision + 1 from pg_temp.revision_witness where case_name = 'adjust-published'))::text,
  'published adjust_match_v1 advances revision once'
);
reset role;
select is(
  (select pg_catalog.jsonb_build_object(
    'team_a_id', team_a_id, 'team_b_id', team_b_id,
    'score_a', score_a, 'score_b', score_b, 'status', status,
    'court_no', court_no, 'scheduled_at', scheduled_at, 'exact_time', exact_time
  ) from public.matches where id = '88000000-0000-4000-8000-000000000001'),
  pg_catalog.jsonb_build_object(
    'team_a_id', '85000000-0000-4000-8000-000000000001'::uuid,
    'team_b_id', '85000000-0000-4000-8000-000000000002'::uuid,
    'score_a', null, 'score_b', null, 'status', 'pending',
    'court_no', 2, 'scheduled_at', '2026-09-25T10:00:00+08:00'::timestamptz, 'exact_time', true
  ),
  'adjust_match_v1 changes only court_no, scheduled_at, and exact_time'
);
select is(
  (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
  (select revision + 1 from pg_temp.revision_witness where case_name = 'adjust-published'),
  'the published placement revision is exactly +1'
);
insert into pg_temp.revision_witness
select 'adjust-rejections', schedule_revision from public.tournaments
where id = '82000000-0000-4000-8000-000000000001';

insert into pg_temp.revision_witness
select 'adjust-unpublished', schedule_revision from public.tournaments
where id = '82000000-0000-4000-8000-000000000002';
select pg_temp.begin_request('81000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  public.adjust_match_v1(
    '82000000-0000-4000-8000-000000000002',
    '83000000-0000-4000-8000-000000000002',
    '88000000-0000-4000-8000-000000000008',
    (select revision from pg_temp.revision_witness where case_name = 'adjust-unpublished'),
    1, '2026-09-25T10:00:00+08:00', true
  ) ->> 'revision',
  ((select revision + 1 from pg_temp.revision_witness where case_name = 'adjust-unpublished'))::text,
  'unpublished adjust_match_v1 advances revision once'
);
reset role;

select pg_catalog.set_config('private.schedule_revision_markers', '', true);
select is(
  public.adjust_match_v1(
    '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '88000000-0000-4000-8000-000000000001',
    (select schedule_revision - 1 from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    1, '2026-09-25T11:00:00+08:00', true
  ) ->> 'code', 'stale_revision', 'adjust_match_v1 rejects stale revisions'
);
select is(
  public.adjust_match_v1(
    '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '88000000-0000-4000-8000-000000000001',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    9, '2026-09-25T11:00:00+08:00', true
  ) ->> 'code', 'invalid_payload', 'adjust_match_v1 rejects a court not allocated to the match division'
);
select is(
  public.adjust_match_v1(
    '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '88000000-0000-4000-8000-000000000001',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    1, '2026-09-26T10:00:00+08:00', true
  ) ->> 'code', 'invalid_payload', 'adjust_match_v1 rejects a time outside the division calendar'
);
select is(
  public.adjust_match_v1(
    '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '88000000-0000-4000-8000-000000000001',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    1, '2026-09-25T11:00:00+08:00', false
  ) ->> 'code', 'invalid_payload', 'adjust_match_v1 cannot change the trusted exact-time flag'
);
select is(
  public.adjust_match_v1(
    '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '88000000-0000-4000-8000-000000000009',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    1, '2026-09-25T11:00:00+08:00', true
  ) ->> 'code', 'not_found', 'adjust_match_v1 rejects a match belonging to another tournament'
);
select is(
  public.adjust_match_v1(
    '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '88000000-0000-4000-8000-000000000010',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    2, '2026-09-25T11:00:00+08:00', true
  ) ->> 'code', 'not_found', 'adjust_match_v1 rejects a match from another division of this tournament'
);
select pg_temp.begin_request('81000000-0000-4000-8000-000000000002');
select is(
  public.adjust_match_v1(
    '82000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '88000000-0000-4000-8000-000000000001',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    1, '2026-09-25T11:00:00+08:00', true
  ) ->> 'code', 'not_found', 'adjust_match_v1 rejects a non-owner'
);
select ok(
  (select schedule_revision = (select revision from pg_temp.revision_witness where case_name = 'adjust-rejections')
   from public.tournaments where id = '82000000-0000-4000-8000-000000000001')
  and (select court_no = 2 and scheduled_at = '2026-09-25T10:00:00+08:00'::timestamptz
       from public.matches where id = '88000000-0000-4000-8000-000000000001'),
  'adjustment validation failures leave the row and revision unchanged'
);

-- One apply_advancement_v1 transaction accepts the current target entries and
-- clears an unscored downstream slot after a feeder result; revision moves once.
select pg_temp.begin_request('81000000-0000-4000-8000-000000000001');
update public.matches
set score_a = null, score_b = null, status = 'pending'
where id = '88000000-0000-4000-8000-000000000005';
select pg_catalog.set_config('private.schedule_revision_markers', '', true);
insert into pg_temp.revision_witness
select 'advance-published', schedule_revision from public.tournaments
where id = '82000000-0000-4000-8000-000000000001';
set local role authenticated;
select is(
  public.apply_advancement_v1(
    '82000000-0000-4000-8000-000000000001',
    '84000000-0000-4000-8000-000000000002',
    (select revision from pg_temp.revision_witness where case_name = 'advance-published'),
    '[{"team_id":"85000000-0000-4000-8000-000000000001","group_no":null,"seed_in_stage":4},{"team_id":"85000000-0000-4000-8000-000000000002","group_no":null,"seed_in_stage":3},{"team_id":"85000000-0000-4000-8000-000000000003","group_no":null,"seed_in_stage":2},{"team_id":"85000000-0000-4000-8000-000000000004","group_no":null,"seed_in_stage":1}]'::jsonb,
    '[{"match_id":"88000000-0000-4000-8000-000000000004","team_a_id":null,"team_b_id":"85000000-0000-4000-8000-000000000002"}]'::jsonb
  ) ->> 'revision',
  ((select revision + 1 from pg_temp.revision_witness where case_name = 'advance-published'))::text,
  'apply_advancement_v1 atomically applies target and downstream changes with one revision'
);
reset role;
select ok(
  (select team_a_id = '85000000-0000-4000-8000-000000000001'::uuid
      and team_b_id = '85000000-0000-4000-8000-000000000004'::uuid
   from public.matches where id = '88000000-0000-4000-8000-000000000003')
  and (select team_a_id is null
      and team_b_id = '85000000-0000-4000-8000-000000000002'::uuid
   from public.matches where id = '88000000-0000-4000-8000-000000000004')
  and (select pg_catalog.count(*) = 4 from public.stage_entries
       where stage_id = '84000000-0000-4000-8000-000000000002')
  and (select seed_in_stage = 4 from public.stage_entries
       where stage_id = '84000000-0000-4000-8000-000000000002'
         and team_id = '85000000-0000-4000-8000-000000000001'),
  'published advancement replaces target entries and applies legal downstream swap/clear'
);
select is(
  (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
  (select revision + 1 from pg_temp.revision_witness where case_name = 'advance-published'),
  'advancement entries plus a downstream slot change still increment revision exactly once'
);

-- A changed target roster must update or clear every old slot that would no
-- longer belong to the submitted entries. An omitted fill keeps the old value,
-- so this change is rejected before either table or revision is touched.
update public.matches
set score_a = null, score_b = null, status = 'pending'
where id = '88000000-0000-4000-8000-000000000005';
select pg_catalog.set_config('private.schedule_revision_markers', '', true);
insert into pg_temp.revision_witness
select 'advance-omitted-fill', schedule_revision from public.tournaments
where id = '82000000-0000-4000-8000-000000000001';
set local role authenticated;
select is(
  public.apply_advancement_v1(
    '82000000-0000-4000-8000-000000000001',
    '84000000-0000-4000-8000-000000000002',
    (select revision from pg_temp.revision_witness where case_name = 'advance-omitted-fill'),
    '[{"team_id":"85000000-0000-4000-8000-000000000001","group_no":null,"seed_in_stage":3},{"team_id":"85000000-0000-4000-8000-000000000002","group_no":null,"seed_in_stage":2},{"team_id":"85000000-0000-4000-8000-000000000003","group_no":null,"seed_in_stage":1}]'::jsonb,
    '[]'::jsonb
  ) ->> 'code', 'invalid_payload', 'roster replacement rejects an omitted fill that leaves a removed team in a match'
);
reset role;
select ok(
  (select schedule_revision = (select revision from pg_temp.revision_witness where case_name = 'advance-omitted-fill')
   from public.tournaments where id = '82000000-0000-4000-8000-000000000001')
  and (select pg_catalog.count(*) = 4 from public.stage_entries
       where stage_id = '84000000-0000-4000-8000-000000000002')
  and (select team_a_id = '85000000-0000-4000-8000-000000000001'::uuid
        and team_b_id = '85000000-0000-4000-8000-000000000004'::uuid
       from public.matches where id = '88000000-0000-4000-8000-000000000003'),
  'omitted-fill rejection preserves target entries, match teams, and revision'
);
update public.matches
set score_a = 13, score_b = 5, status = 'done'
where id = '88000000-0000-4000-8000-000000000005';
select pg_catalog.set_config('private.schedule_revision_markers', '', true);

-- A roster change is also blocked if the target stage has any recorded result.
insert into pg_temp.revision_witness
select 'advance-entry-blocked', schedule_revision from public.tournaments
where id = '82000000-0000-4000-8000-000000000001';
select is(
  public.apply_advancement_v1(
    '82000000-0000-4000-8000-000000000001',
    '84000000-0000-4000-8000-000000000002',
    (select revision from pg_temp.revision_witness where case_name = 'advance-entry-blocked'),
    '[{"team_id":"85000000-0000-4000-8000-000000000001","group_no":null,"seed_in_stage":1},{"team_id":"85000000-0000-4000-8000-000000000002","group_no":null,"seed_in_stage":2},{"team_id":"85000000-0000-4000-8000-000000000003","group_no":null,"seed_in_stage":3},{"team_id":"85000000-0000-4000-8000-000000000004","group_no":null,"seed_in_stage":4}]'::jsonb,
    '[]'::jsonb
  ) ->> 'code', 'blocked_dependency', 'advancement cannot reorder target entries after a target-stage score'
);
select is(
  (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
  (select revision from pg_temp.revision_witness where case_name = 'advance-entry-blocked'),
  'a blocked target-entry replacement does not increment revision'
);

insert into pg_temp.revision_witness
select 'advance-blocked', schedule_revision from public.tournaments
where id = '82000000-0000-4000-8000-000000000001';
select is(
  public.apply_advancement_v1(
    '82000000-0000-4000-8000-000000000001',
    '84000000-0000-4000-8000-000000000002',
    (select revision from pg_temp.revision_witness where case_name = 'advance-blocked'),
    '[{"team_id":"85000000-0000-4000-8000-000000000001","group_no":null,"seed_in_stage":4},{"team_id":"85000000-0000-4000-8000-000000000002","group_no":null,"seed_in_stage":3},{"team_id":"85000000-0000-4000-8000-000000000003","group_no":null,"seed_in_stage":2},{"team_id":"85000000-0000-4000-8000-000000000004","group_no":null,"seed_in_stage":1}]'::jsonb,
    '[{"match_id":"88000000-0000-4000-8000-000000000005","team_a_id":"85000000-0000-4000-8000-000000000003","team_b_id":"85000000-0000-4000-8000-000000000002"}]'::jsonb
  ) ->> 'code',
  'blocked_dependency', 'advancement cannot change participants of a scored/done match'
);
select is(
  (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
  (select revision from pg_temp.revision_witness where case_name = 'advance-blocked'),
  'blocked scored advancement changes neither data nor revision'
);
select ok(
  (select team_a_id = '85000000-0000-4000-8000-000000000002'::uuid
      and team_b_id = '85000000-0000-4000-8000-000000000003'::uuid
   from public.matches where id = '88000000-0000-4000-8000-000000000005')
  and (select pg_catalog.count(*) = 4 from public.stage_entries
       where stage_id = '84000000-0000-4000-8000-000000000002'),
  'blocked advancement leaves match participants and target entries untouched'
);

-- The RPC also refuses a playing dependency, even if a caller skips the
-- server-side propagation planner.
select pg_temp.begin_request('81000000-0000-4000-8000-000000000001');
update public.matches set status = 'playing' where id = '88000000-0000-4000-8000-000000000004';
select pg_catalog.set_config('private.schedule_revision_markers', '', true);
insert into pg_temp.revision_witness
select 'advance-playing', schedule_revision from public.tournaments
where id = '82000000-0000-4000-8000-000000000001';
set local role authenticated;
select is(
  public.apply_advancement_v1(
    '82000000-0000-4000-8000-000000000001',
    '84000000-0000-4000-8000-000000000002',
    (select revision from pg_temp.revision_witness where case_name = 'advance-playing'),
    '[{"team_id":"85000000-0000-4000-8000-000000000001","group_no":null,"seed_in_stage":4},{"team_id":"85000000-0000-4000-8000-000000000002","group_no":null,"seed_in_stage":3},{"team_id":"85000000-0000-4000-8000-000000000003","group_no":null,"seed_in_stage":2},{"team_id":"85000000-0000-4000-8000-000000000004","group_no":null,"seed_in_stage":1}]'::jsonb,
    '[{"match_id":"88000000-0000-4000-8000-000000000004","team_a_id":"85000000-0000-4000-8000-000000000003","team_b_id":null}]'::jsonb
  ) ->> 'code', 'blocked_dependency', 'advancement cannot change participants of a playing match'
);
reset role;
select is(
  (select team_a_id is null
      and team_b_id = '85000000-0000-4000-8000-000000000002'::uuid and status = 'playing'
   from public.matches where id = '88000000-0000-4000-8000-000000000004'),
  true, 'a blocked playing dependency retains both participants and its status'
);
select is(
  (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
  (select revision from pg_temp.revision_witness where case_name = 'advance-playing'),
  'a blocked playing dependency does not increment revision'
);
update public.matches set status = 'pending' where id = '88000000-0000-4000-8000-000000000004';

update public.matches
set score_a = null, score_b = null, status = 'pending'
where id = '88000000-0000-4000-8000-000000000005';
select pg_catalog.set_config('private.schedule_revision_markers', '', true);
insert into pg_temp.revision_witness
select 'advance-scope', schedule_revision from public.tournaments
where id = '82000000-0000-4000-8000-000000000001';
select is(
  public.apply_advancement_v1(
    '82000000-0000-4000-8000-000000000001',
    '84000000-0000-4000-8000-000000000006',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    '[{"team_id":"85000000-0000-4000-8000-000000000001","group_no":null,"seed_in_stage":1},{"team_id":"85000000-0000-4000-8000-000000000003","group_no":null,"seed_in_stage":2}]'::jsonb,
    '[]'::jsonb
  ) ->> 'code', 'not_found', 'advancement rejects a target stage from another tournament'
);
select is(
  public.apply_advancement_v1(
    '82000000-0000-4000-8000-000000000001',
    '84000000-0000-4000-8000-000000000001',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    '[{"team_id":"85000000-0000-4000-8000-000000000001","group_no":null,"seed_in_stage":1},{"team_id":"85000000-0000-4000-8000-000000000002","group_no":null,"seed_in_stage":2}]'::jsonb,
    '[]'::jsonb
  ) ->> 'code', 'invalid_payload', 'advancement cannot target the first stage'
);
select is(
  public.apply_advancement_v1(
    '82000000-0000-4000-8000-000000000001',
    '84000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    '[{"team_id":"85000000-0000-4000-8000-000000000007","group_no":null,"seed_in_stage":1},{"team_id":"85000000-0000-4000-8000-000000000002","group_no":null,"seed_in_stage":2},{"team_id":"85000000-0000-4000-8000-000000000003","group_no":null,"seed_in_stage":3},{"team_id":"85000000-0000-4000-8000-000000000004","group_no":null,"seed_in_stage":4}]'::jsonb,
    '[]'::jsonb
  ) ->> 'code', 'invalid_payload', 'advancement rejects an entry team from another tournament'
);
select is(
  public.apply_advancement_v1(
    '82000000-0000-4000-8000-000000000001',
    '84000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    '[{"team_id":"85000000-0000-4000-8000-000000000001","group_no":null,"seed_in_stage":1},{"team_id":"85000000-0000-4000-8000-000000000003","group_no":null,"seed_in_stage":2}]'::jsonb,
    '[{"match_id":"88000000-0000-4000-8000-000000000009","team_a_id":"85000000-0000-4000-8000-000000000001","team_b_id":"85000000-0000-4000-8000-000000000003"}]'::jsonb
  ) ->> 'code', 'invalid_payload', 'advancement rejects a match from another tournament'
);
select is(
  public.apply_advancement_v1(
    '82000000-0000-4000-8000-000000000001',
    '84000000-0000-4000-8000-000000000007',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    '[{"team_id":"85000000-0000-4000-8000-000000000009","group_no":null,"seed_in_stage":1},{"team_id":"85000000-0000-4000-8000-000000000010","group_no":null,"seed_in_stage":2}]'::jsonb,
    '[]'::jsonb
  ) ->> 'code', 'invalid_payload', 'advancement enforces division scope within the same tournament'
);
select is(
  public.apply_advancement_v1(
    '82000000-0000-4000-8000-000000000001',
    '84000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    '[{"team_id":"85000000-0000-4000-8000-000000000009","group_no":null,"seed_in_stage":1},{"team_id":"85000000-0000-4000-8000-000000000003","group_no":null,"seed_in_stage":2}]'::jsonb,
    '[]'::jsonb
  ) ->> 'code', 'invalid_payload', 'advancement rejects a team from another division of the same tournament'
);
select is(
  public.apply_advancement_v1(
    '82000000-0000-4000-8000-000000000001',
    '84000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    '[{"team_id":"85000000-0000-4000-8000-000000000001","group_no":null,"seed_in_stage":1},{"team_id":"85000000-0000-4000-8000-000000000003","group_no":null,"seed_in_stage":2}]'::jsonb,
    '[{"match_id":"88000000-0000-4000-8000-000000000010","team_a_id":"85000000-0000-4000-8000-000000000009","team_b_id":"85000000-0000-4000-8000-000000000010"}]'::jsonb
  ) ->> 'code', 'invalid_payload', 'advancement rejects a downstream match from another division'
);
select is(
  public.apply_advancement_v1(
    '82000000-0000-4000-8000-000000000001',
    '84000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    '[{"team_id":"85000000-0000-4000-8000-000000000001","group_no":null,"seed_in_stage":1},{"team_id":"85000000-0000-4000-8000-000000000003","group_no":null,"seed_in_stage":2}]'::jsonb,
    '[{"match_id":"88000000-0000-4000-8000-000000000001","team_a_id":"85000000-0000-4000-8000-000000000003","team_b_id":"85000000-0000-4000-8000-000000000004"}]'::jsonb
  ) ->> 'code', 'invalid_payload', 'advancement cannot write an earlier-stage match'
);
select is(
  public.apply_advancement_v1(
    '82000000-0000-4000-8000-000000000001',
    '84000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    '[{"team_id":"85000000-0000-4000-8000-000000000001","group_no":null,"seed_in_stage":1},{"team_id":"85000000-0000-4000-8000-000000000002","group_no":null,"seed_in_stage":2},{"team_id":"85000000-0000-4000-8000-000000000003","group_no":null,"seed_in_stage":3},{"team_id":"85000000-0000-4000-8000-000000000004","group_no":null,"seed_in_stage":4}]'::jsonb,
    '[{"match_id":"88000000-0000-4000-8000-000000000011","team_a_id":"85000000-0000-4000-8000-000000000001","team_b_id":"85000000-0000-4000-8000-000000000002"}]'::jsonb
  ) ->> 'code', 'invalid_payload', 'advancement rejects a match from a later stage of the same division'
);
select ok(
  (select schedule_revision = (select revision from pg_temp.revision_witness where case_name = 'advance-scope')
   from public.tournaments where id = '82000000-0000-4000-8000-000000000001')
  and (select pg_catalog.count(*) = 4 from public.stage_entries where stage_id = '84000000-0000-4000-8000-000000000002')
  and (select team_a_id = '85000000-0000-4000-8000-000000000001'::uuid
        and team_b_id = '85000000-0000-4000-8000-000000000004'::uuid
       from public.matches where id = '88000000-0000-4000-8000-000000000003')
  and (select team_a_id is null and team_b_id = '85000000-0000-4000-8000-000000000002'::uuid
       from public.matches where id = '88000000-0000-4000-8000-000000000004')
  and (select team_a_id = '85000000-0000-4000-8000-000000000009'::uuid
        and team_b_id = '85000000-0000-4000-8000-000000000010'::uuid
       from public.matches where id = '88000000-0000-4000-8000-000000000010')
  and (select team_a_id = '85000000-0000-4000-8000-000000000001'::uuid
        and team_b_id = '85000000-0000-4000-8000-000000000002'::uuid
       from public.matches where id = '88000000-0000-4000-8000-000000000011'),
  'scope rejections leave all target, downstream, and revision data unchanged'
);
update public.matches
set score_a = 13, score_b = 5, status = 'done'
where id = '88000000-0000-4000-8000-000000000005';

-- Score correction is legal only once published; Swiss persistence has the
-- same publish precondition and can add the next round once published.
select pg_temp.begin_request('81000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  public.correct_match_score_v1(
    '82000000-0000-4000-8000-000000000001',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    pg_temp.score_payload('88000000-0000-4000-8000-000000000002', 13, 5, 'done')
  ) ->> 'code', 'applied', 'published score correction succeeds after direct UPDATE grants are revoked'
);
select pg_catalog.set_config('private.schedule_revision_markers', '', true);
select is(
  public.persist_swiss_round_v1(
    '82000000-0000-4000-8000-000000000001',
    '83000000-0000-4000-8000-000000000001',
    '84000000-0000-4000-8000-000000000004',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    pg_temp.swiss_rows('82000000-0000-4000-8000-000000000001','83000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000004')
  ) ->> 'inserted', '2', 'published Swiss round persistence succeeds'
);
select is(
  public.correct_match_score_v1(
    '82000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000002'),
    pg_temp.score_payload('88000000-0000-4000-8000-000000000008', 13, 5, 'done')
  ) ->> 'code', 'not_published', 'unpublished score correction returns not_published'
);
select is(
  public.persist_swiss_round_v1(
    '82000000-0000-4000-8000-000000000002',
    '83000000-0000-4000-8000-000000000002',
    '84000000-0000-4000-8000-000000000005',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000002'),
    '[]'::jsonb
  ) ->> 'code', 'not_published', 'unpublished Swiss round persistence returns not_published'
);
reset role;

-- persist_tournament_schedule is the single approved invoker->definer change.
-- Exercise owner and payload scope with no DML on every rejected request.
select pg_temp.begin_request('81000000-0000-4000-8000-000000000002');
set local role authenticated;
select is(
  public.persist_tournament_schedule(
    '82000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000002'),
    '{"version":1,"stages":[]}'::jsonb
  ) ->> 'code', 'not_owner', 'non-owner cannot persist another tournament schedule after the definer conversion'
);
reset role;
select pg_temp.begin_request('81000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  public.persist_tournament_schedule(
    '82000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000002'),
    pg_catalog.jsonb_build_object('version',1,'stages',pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('stage_id','84000000-0000-4000-8000-000000000006','matches','[]'::jsonb,'replace_entries',false,'entries','[]'::jsonb),
      pg_catalog.jsonb_build_object('stage_id','84000000-0000-4000-8000-000000000008','matches','[]'::jsonb,'replace_entries',false,'entries','[]'::jsonb)
    ))
  ) ->> 'code', 'invalid_payload', 'persist rejects a stage id belonging to another tournament'
);
select is(
  public.persist_tournament_schedule(
    '82000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000002'),
    pg_catalog.jsonb_build_object('version',1,'stages',pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'stage_id','84000000-0000-4000-8000-000000000005',
        'matches','[]'::jsonb,
        'draw_snapshot', '{"version":1,"kind":"swiss","inputTeamIds":[
          "85000000-0000-4000-8000-000000000005","85000000-0000-4000-8000-000000000006"],"order":[
          "85000000-0000-4000-8000-000000000005","85000000-0000-4000-8000-000000000006"]}'::jsonb,
        'replace_entries',true,
        'entries',pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'team_id','85000000-0000-4000-8000-000000000007','group_no',null,'seed_in_stage',1
        ))
      ),
      pg_catalog.jsonb_build_object('stage_id','84000000-0000-4000-8000-000000000008','matches','[]'::jsonb,'replace_entries',false,'entries','[]'::jsonb)
    ))
  ) ->> 'code', 'invalid_payload', 'persist rejects a team id belonging to another tournament'
);
select ok(
  (select pg_catalog.count(*) = 1 from public.matches where tournament_id = '82000000-0000-4000-8000-000000000002')
  and (select pg_catalog.count(*) = 2 from public.stage_entries where tournament_id = '82000000-0000-4000-8000-000000000002'),
  'scope rejections leave matches and stage_entries untouched'
);
select is(
  public.persist_tournament_schedule(
    '82000000-0000-4000-8000-000000000001',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000001'),
    '{"version":1,"stages":[]}'::jsonb
  ) ->> 'code', 'tournament_published', 'persist_tournament_schedule rejects a published tournament'
);
select is(
  public.persist_tournament_schedule(
    '82000000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000002'),
    pg_catalog.jsonb_build_object('version',1,'stages',pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'stage_id','84000000-0000-4000-8000-000000000005',
        'draw_snapshot', '{"version":1,"kind":"swiss","inputTeamIds":[
          "85000000-0000-4000-8000-000000000005","85000000-0000-4000-8000-000000000006"],"order":[
          "85000000-0000-4000-8000-000000000005","85000000-0000-4000-8000-000000000006"]}'::jsonb,
        'matches',pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'match_key','swiss:r1:m1','round_no',1,'group_no',null,
            'team_a_id','85000000-0000-4000-8000-000000000005',
            'team_b_id','85000000-0000-4000-8000-000000000006',
            'court_no',1,'scheduled_at','2026-09-25T09:00:00+08:00',
            'exact_time',true,'conditional',false,'match_no',1
          ),
          pg_catalog.jsonb_build_object(
            'match_key','swiss:r2:m1','round_no',2,'group_no',null,
            'team_a_id',null,'team_b_id',null,
            'court_no',1,'scheduled_at','2026-09-25T10:00:00+08:00',
            'exact_time',true,'conditional',false,'match_no',2
          ),
          pg_catalog.jsonb_build_object(
            'match_key','swiss:r3:m1','round_no',3,'group_no',null,
            'team_a_id',null,'team_b_id',null,
            'court_no',1,'scheduled_at','2026-09-25T11:00:00+08:00',
            'exact_time',true,'conditional',false,'match_no',3
          )
        ),
        'replace_entries',false,'entries','[]'::jsonb
      ),
      pg_catalog.jsonb_build_object('stage_id','84000000-0000-4000-8000-000000000008','matches','[]'::jsonb,'replace_entries',false,'entries','[]'::jsonb)
    ))
  ) ->> 'revision',
  ((select schedule_revision + 1 from public.tournaments where id = '82000000-0000-4000-8000-000000000002'))::text,
  'persist_tournament_schedule remains usable before publication and increments revision once'
);
select pg_catalog.set_config('private.schedule_revision_markers', '', true);
select is(
  public.apply_advancement_v1(
    '82000000-0000-4000-8000-000000000002',
    '84000000-0000-4000-8000-000000000008',
    (select schedule_revision from public.tournaments where id = '82000000-0000-4000-8000-000000000002'),
    '[{"team_id":"85000000-0000-4000-8000-000000000005","group_no":null,"seed_in_stage":1},{"team_id":"85000000-0000-4000-8000-000000000006","group_no":null,"seed_in_stage":2}]'::jsonb,
    '[]'::jsonb
  ) ->> 'revision',
  ((select schedule_revision + 1 from public.tournaments where id = '82000000-0000-4000-8000-000000000002'))::text,
  'apply_advancement_v1 replaces entries before publication'
);
reset role;

-- All previously existing configuration RPCs reject a published tournament;
-- the same entry points continue to reach their normal pre-publish behavior.
select pg_temp.begin_request('81000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  public.preview_stage_structure_change('82000000-0000-4000-8000-000000000001','83000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001') ->> 'code',
  'tournament_published', 'published stage-structure preview returns tournament_published'
);
select throws_ok($query$select public.replace_division_stage_plan_v1('82000000-0000-4000-8000-000000000001','83000000-0000-4000-8000-000000000001',0,'{}'::jsonb)$query$, '55000', 'tournament_published', 'published stage-plan replacement is rejected');
select throws_ok($query$select public.change_stage_structure('82000000-0000-4000-8000-000000000001','83000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001',0,'{}'::jsonb)$query$, '55000', 'tournament_published', 'published stage-structure changes are rejected');
select throws_ok($query$select public.replace_division_resources('82000000-0000-4000-8000-000000000001','83000000-0000-4000-8000-000000000001',0,'{}'::uuid[],'[]'::jsonb)$query$, '55000', 'tournament_published', 'published resource replacement is rejected');
select throws_ok($query$select public.delete_court('82000000-0000-4000-8000-000000000001','86000000-0000-4000-8000-000000000001',0)$query$, '55000', 'tournament_published', 'published court deletion RPC is rejected');
select throws_ok($query$select public.delete_division('82000000-0000-4000-8000-000000000001','83000000-0000-4000-8000-000000000001',0,'Renamed division')$query$, '55000', 'tournament_published', 'published division deletion RPC is rejected');
select throws_ok($query$select public.delete_last_event_day('82000000-0000-4000-8000-000000000001','87000000-0000-4000-8000-000000000001',0)$query$, '55000', 'tournament_published', 'published event-day deletion RPC is rejected');
select throws_ok($query$select public.edit_event_day('82000000-0000-4000-8000-000000000001','87000000-0000-4000-8000-000000000001',0,540,1440,'[]'::jsonb)$query$, '55000', 'tournament_published', 'published event-day edit RPC is rejected');
select throws_ok($query$select public.reorder_division('82000000-0000-4000-8000-000000000001','83000000-0000-4000-8000-000000000001',0,'up')$query$, '55000', 'tournament_published', 'published division reorder RPC is rejected');
reset role;

select pg_temp.begin_request('81000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  public.preview_stage_structure_change('82000000-0000-4000-8000-000000000002','83000000-0000-4000-8000-000000000002','84000000-0000-4000-8000-000000000005') ->> 'ok',
  'true', 'stage preview remains available before publication'
);
select is(
  public.replace_division_stage_plan_v1(
    '82000000-0000-4000-8000-000000000002','83000000-0000-4000-8000-000000000002',
    (select schedule_revision - 1 from public.tournaments where id = '82000000-0000-4000-8000-000000000002'), '{}'::jsonb
  ) ->> 'code', 'stale_revision', 'unpublished stage-plan RPC reaches its existing revision check'
);
select is(
  public.change_stage_structure(
    '82000000-0000-4000-8000-000000000002','83000000-0000-4000-8000-000000000002','84000000-0000-4000-8000-000000000005',
    (select schedule_revision - 1 from public.tournaments where id = '82000000-0000-4000-8000-000000000002'), '{}'::jsonb
  ) ->> 'code', 'stale_revision', 'unpublished structure-change RPC reaches its existing revision check'
);
select is(
  public.replace_division_resources(
    '82000000-0000-4000-8000-000000000002','83000000-0000-4000-8000-000000000002',
    (select schedule_revision - 1 from public.tournaments where id = '82000000-0000-4000-8000-000000000002'),
    '{}'::uuid[],'[]'::jsonb
  ) ->> 'code', 'stale_revision', 'unpublished resource RPC reaches its existing revision check'
);
select is(
  public.edit_event_day(
    '82000000-0000-4000-8000-000000000002','87000000-0000-4000-8000-000000000002',
    (select schedule_revision - 1 from public.tournaments where id = '82000000-0000-4000-8000-000000000002'),
    540,1440,'[]'::jsonb
  ) ->> 'code', 'stale_revision', 'unpublished event-day edit RPC reaches its revision check'
);
select is(
  public.delete_last_event_day(
    '82000000-0000-4000-8000-000000000002','87000000-0000-4000-8000-000000000003',
    (select schedule_revision - 1 from public.tournaments where id = '82000000-0000-4000-8000-000000000002')
  ) ->> 'code', 'stale_revision', 'unpublished event-day delete RPC reaches its revision check'
);
select is(
  public.delete_court(
    '82000000-0000-4000-8000-000000000002','86000000-0000-4000-8000-000000000003',
    (select schedule_revision - 1 from public.tournaments where id = '82000000-0000-4000-8000-000000000002')
  ) ->> 'code', 'stale_revision', 'unpublished court delete RPC reaches its revision check'
);
select is(
  public.delete_division(
    '82000000-0000-4000-8000-000000000002','83000000-0000-4000-8000-000000000002',
    (select schedule_revision - 1 from public.tournaments where id = '82000000-0000-4000-8000-000000000002'),
    'Unpublished Open'
  ) ->> 'code', 'stale_revision', 'unpublished division delete RPC reaches its revision check'
);
select is(
  public.reorder_division(
    '82000000-0000-4000-8000-000000000002','83000000-0000-4000-8000-000000000002',
    (select schedule_revision - 1 from public.tournaments where id = '82000000-0000-4000-8000-000000000002'),
    'up'
  ) ->> 'code', 'stale_revision', 'unpublished division reorder RPC reaches its revision check'
);
reset role;

select ok(
  -- S12a: the persisted Swiss stage now carries round 1 plus reserved rounds 2 and 3.
  (select pg_catalog.count(*) = 3 from public.matches where tournament_id = '82000000-0000-4000-8000-000000000002')
  and (select pg_catalog.count(*) = 4 from public.stage_entries where tournament_id = '82000000-0000-4000-8000-000000000002'),
  'unpublished cascade source rows remain available for deletion tests'
);
-- S9a: a stage can only be deleted while it has no schedule; deleting one
-- with matches is refused and leaves its matches and entries in place.
select throws_ok(
  $query$delete from public.stages where id = '84000000-0000-4000-8000-000000000005'$query$,
  '55000', 'stage_schedule_exists',
  'unpublished stage delete is refused while the stage has a schedule'
);
select is((select pg_catalog.count(*) from public.matches where id = '88000000-0000-4000-8000-000000000008'), 1::bigint, 'refused stage delete keeps its match');
select is((select pg_catalog.count(*) from public.stage_entries where stage_id = '84000000-0000-4000-8000-000000000005'), 2::bigint, 'refused stage delete keeps its entries');
select lives_ok(
  $query$delete from public.divisions where id = '83000000-0000-4000-8000-000000000002'$query$,
  'unpublished division delete still cascades its resource rows'
);
select lives_ok(
  $query$delete from public.tournaments where id = '82000000-0000-4000-8000-000000000002'$query$,
  'unpublished tournament deletion still cascades configuration rows'
);

select * from finish();
rollback;
