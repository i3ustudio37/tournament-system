begin;
create extension if not exists pgtap with schema extensions;
select plan(90);

create function pg_temp.forfeit_id(n integer) returns uuid language sql immutable as $$
  select ('f6190000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

insert into auth.users(id, email)
values (pg_temp.forfeit_id(1), 'forfeit-score@example.test');
insert into public.tournaments(id, owner_id, name, public_slug)
values (pg_temp.forfeit_id(2), pg_temp.forfeit_id(1), 'Forfeit settings', 'forfeit-settings-test');
insert into public.divisions(id, tournament_id, name, division_order)
values (pg_temp.forfeit_id(3), pg_temp.forfeit_id(2), 'Open', 1);
insert into public.teams(id, tournament_id, division_id, name, team_no)
select pg_temp.forfeit_id(10 + n), pg_temp.forfeit_id(2), pg_temp.forfeit_id(3), 'Team ' || n, n
from generate_series(1, 8) n;

create function pg_temp.forfeit_config(fmt text, settings jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('format', fmt, 'pointsToWin', 13, 'advanceCount', 2,
    'time', '{"mode":"timed","minutes":30,"bufferMinutes":5}'::jsonb) || settings;
$$;

insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
values
  (pg_temp.forfeit_id(4), pg_temp.forfeit_id(2), pg_temp.forfeit_id(3), 1, 'Group', 'round_robin',
    pg_temp.forfeit_config('round_robin', '{"groupCount":1}')),
  (pg_temp.forfeit_id(5), pg_temp.forfeit_id(2), pg_temp.forfeit_id(3), 2, 'Final', 'single_elim',
    pg_temp.forfeit_config('single_elim', '{"placementScope":2,"advanceCount":null}'));

create temporary table forfeit_cases as
select fmt, format_order, label, case_order, pg_temp.forfeit_config(fmt, settings || score) as config, valid
from (values
  ('round_robin', 1, '{"groupCount":1}'::jsonb),
  ('swiss', 2, '{"roundCount":3}'),
  ('single_elim', 3, '{"placementScope":2}'),
  ('double_elim', 4, '{"grandFinal":"reset","placementScope":2}'),
  ('group_double_elim', 5, '{"groupCount":2,"groupMethod":"seed","sameUnit":"allow","placementRule":"band","placementScope":2,"tieMode":"playoff"}')
) formats(fmt, format_order, settings)
cross join (values
  ('missing key', 1, '{}'::jsonb, true),
  ('minimum', 2, '{"forfeitWinScore":1}', true),
  ('equal to target', 3, '{"forfeitWinScore":13}', true),
  ('null', 4, '{"forfeitWinScore":null}', false),
  ('string', 5, '{"forfeitWinScore":"7"}', false),
  ('fraction', 6, '{"forfeitWinScore":7.5}', false),
  ('zero', 7, '{"forfeitWinScore":0}', false),
  ('above target', 8, '{"forfeitWinScore":14}', false),
  ('unknown key', 9, '{"forfeitWinScore":7,"unknown":true}', false)
) scores(label, case_order, score, valid);

select is(private.stage_structure_change_config_valid_v1(fmt, config, false, 8), valid,
  'structure validator: ' || fmt || ' ' || label)
from forfeit_cases order by format_order, case_order;

create function pg_temp.forfeit_replace(fmt text, config jsonb) returns text language plpgsql as $$
begin
  perform set_config('private.schedule_revision_markers', '', true);
  return public.replace_division_stage_plan_v1(
    pg_temp.forfeit_id(2), pg_temp.forfeit_id(3),
    (select schedule_revision from public.tournaments where id = pg_temp.forfeit_id(2)),
    jsonb_build_object('version', 1, 'stages', jsonb_build_array(
      jsonb_build_object('existing_stage_id', pg_temp.forfeit_id(4), 'name', 'Group', 'format', fmt, 'config', config),
      jsonb_build_object('existing_stage_id', pg_temp.forfeit_id(5), 'name', 'Final', 'format', 'single_elim',
        'config', pg_temp.forfeit_config('single_elim', '{"placementScope":2,"advanceCount":null}'))
    ))
  )->>'code';
end;
$$;

select set_config('request.jwt.claims',
  jsonb_build_object('sub', pg_temp.forfeit_id(1), 'role', 'authenticated')::text, true);
grant select on forfeit_cases to authenticated;
set local role authenticated;
select is(pg_temp.forfeit_replace(fmt, config), case when valid then 'applied' else 'invalid_payload' end,
  'replace stage plan: ' || fmt || ' ' || label)
from forfeit_cases order by format_order, case_order;
reset role;

select * from finish();
rollback;
