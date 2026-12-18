begin;
select no_plan();

create function pg_temp.payload(p_slug text default 's05-quick-create') returns jsonb
language sql as $$
  select jsonb_build_object('public_slug', p_slug) || '{
    "version": 1, "name": "快速建立測試", "venue": "運動公園", "courtCount": 2,
    "days": [
      {"date":"2028-03-01","startMinute":540,"endMinute":1440,"breaks":[]},
      {"date":"2028-02-29","startMinute":480,"endMinute":1080,
       "breaks":[{"startMinute":720,"durationMinutes":60}]}
    ],
    "divisions": [
      {"name":"公開組","templateId":"groups-round-robin-final","estimatedTeamCount":200,"dayNos":[1,2]},
      {"name":"青年組","templateId":"groups-double-elim-final","estimatedTeamCount":null,"dayNos":[1,2]},
      {"name":"壯年組","templateId":null,"estimatedTeamCount":2,"dayNos":[1,2]},
      {"name":"長青組","templateId":null,"estimatedTeamCount":null,"dayNos":[1,2]}
    ]
  }'::jsonb;
$$;

create function pg_temp.break_list(p_count integer, p_start integer default 600, p_step integer default 10)
returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('startMinute', p_start + n * p_step, 'durationMinutes', 5) order by n)
  from generate_series(0, p_count - 1) as breaks(n);
$$;

create function pg_temp.stored_breaks(p_breaks jsonb) returns jsonb language sql as $$
  select jsonb_agg(value || '{"label":"休息"}'::jsonb order by (value -> 'startMinute')::integer)
  from jsonb_array_elements(p_breaks);
$$;

create function pg_temp.all_division_days(p_day_nos jsonb) returns jsonb language sql as $$
  select jsonb_agg(jsonb_set(item.value, '{dayNos}', p_day_nos) order by item.position)
  from jsonb_array_elements(pg_temp.payload() -> 'divisions') with ordinality as item(value, position);
$$;

create function pg_temp.max_payload() returns jsonb language sql as $$
  select jsonb_build_object(
    'version', 1, 'public_slug', 's05-quick-max-' || repeat('x', 50), 'name', repeat('賽', 120),
    'venue', repeat('場', 200), 'courtCount', 64,
    'days', (select jsonb_agg(jsonb_build_object(
      'date', '2028-02-29'::date + n, 'startMinute', 480, 'endMinute', 1080, 'breaks', pg_temp.break_list(16)
    ) order by n) from generate_series(0, 13) as days(n)),
    'divisions', (select jsonb_agg(jsonb_build_object(
      'name', repeat('組', 78) || lpad(n::text, 2, '0'), 'templateId', 'groups-round-robin-final', 'estimatedTeamCount', 200,
      'dayNos', array(select generate_series(1, 14))
    ) order by n) from generate_series(1, 32) as divisions(n))
  );
$$;

create function pg_temp.world_counts() returns bigint[] language sql as $$
  select array[
    (select count(*) from public.tournaments), (select count(*) from public.event_days),
    (select count(*) from public.courts), (select count(*) from public.divisions),
    (select count(*) from public.division_courts), (select count(*) from public.division_days),
    (select count(*) from public.division_quick_setup)
  ];
$$;

create temp table before_write as select pg_temp.world_counts() as counts;
create temp table quick_result (kind text primary key, result jsonb);
grant all on quick_result to authenticated;

insert into auth.users (id) values ('c0d50000-0000-4000-8000-000000000001');
set local role authenticated;
select is(public.create_tournament_quick_v1(pg_temp.payload()),
  '{"version":1,"ok":false,"code":"not_authenticated"}'::jsonb, 'missing auth.uid is refused');
select set_config('request.jwt.claim.sub', 'c0d50000-0000-4000-8000-000000000001', true);

-- Mutate one field at a time. Include missing, unknown, and incorrectly typed keys.
select is(public.create_tournament_quick_v1(payload),
  '{"version":1,"ok":false,"code":"invalid_payload"}'::jsonb, label)
from (
  values
    ('SQL null', null::jsonb),
    ('JSON null', 'null'::jsonb),
    ('array at top level', '[]'::jsonb),
    ('extra owner_id', pg_temp.payload() || '{"owner_id":"c0d50000-0000-4000-8000-000000000002"}'),
    ('missing venue', pg_temp.payload() - 'venue'),
    ('missing day field', pg_temp.payload() #- '{days,1,breaks}'),
    ('missing break field', pg_temp.payload() #- '{days,1,breaks,0,durationMinutes}'),
    ('missing division field', pg_temp.payload() #- '{divisions,0,estimatedTeamCount}'),
    ('missing dayNos', pg_temp.payload() #- '{divisions,0,dayNos}'),
    ('only a later division is missing dayNos', pg_temp.payload() #- '{divisions,2,dayNos}'),
    ('non-empty dayNos without event days', pg_temp.payload() || '{"days":[]}'),
    ('dayNos on division 32 is invalid',
      jsonb_set(pg_temp.max_payload(), '{divisions,31,dayNos}', '[15]')),
    ('15 dayNos for 14 event days', jsonb_set(pg_temp.max_payload(), '{divisions,0,dayNos}',
      to_jsonb(array(select generate_series(1, 15))))),
    ('over 64 KiB', pg_temp.payload() || jsonb_build_object('name', repeat('台', 22000))),
    ('more than 14 days', jsonb_set(pg_temp.payload(), '{days}',
       (select jsonb_agg(pg_temp.payload() #> '{days,0}') from generate_series(1,15)))),
    ('more than 32 divisions', jsonb_set(pg_temp.payload(), '{divisions}',
       (select jsonb_agg(pg_temp.payload() #> '{divisions,0}') from generate_series(1,33)))),
    ('more than 16 breaks', jsonb_set(pg_temp.payload(), '{days,1,breaks}', pg_temp.break_list(17))),
    ('day 14 has 17 breaks', jsonb_set(pg_temp.max_payload(), '{days,13,breaks}', pg_temp.break_list(17)))
  union all
  select label, jsonb_set(pg_temp.payload(), path::text[], replacement::jsonb)
  from (values
    ('unknown version', '{version}', '2'),
    ('string version', '{version}', '"1"'),
    ('null name', '{name}', 'null'),
    ('empty name', '{name}', '""'),
    ('fullwidth blank name', '{name}', '"　　"'),
    ('name with leading nbsp', '{name}', '" 快速"'),
    ('name with trailing fullwidth space', '{name}', '"快速　"'),
    ('name with only format characters', '{name}', '"\u200b\u200d"'),
    ('venue is a number', '{venue}', '5'),
    ('slug is a number', '{public_slug}', '123456'),
    ('slug too short', '{public_slug}', '"abc12"'),
    ('slug has uppercase', '{public_slug}', '"Uppercase"'),
    ('slug has extra newline', '{public_slug}', '"slug-newline\n"'),
    ('days must be an array', '{days}', '{}'),
    ('day must be an object', '{days,0}', 'null'),
    ('extra day field', '{days,0,id}', '"extra"'),
    ('date must be a string', '{days,0,date}', '20280301'),
    ('date must have two digit month', '{days,0,date}', '"2028-3-01"'),
    ('invalid calendar date', '{days,0,date}', '"2028-02-30"'),
    ('year zero is invalid', '{days,0,date}', '"0000-03-01"'),
    ('dates cannot repeat', '{days,0,date}', '"2028-02-29"'),
    ('date span must not exceed 366 days', '{days,0,date}', '"2029-03-02"'),
    ('day start below range', '{days,0,startMinute}', '-1'),
    ('day start above range', '{days,0,startMinute}', '1440'),
    ('day end below range', '{days,0,endMinute}', '0'),
    ('day end above range', '{days,0,endMinute}', '1441'),
    ('day end equals start', '{days,0,endMinute}', '540'),
    ('day end precedes start', '{days,0,endMinute}', '539'),
    ('fractional day start', '{days,0,startMinute}', '540.5'),
    ('string day end', '{days,0,endMinute}', '"1440"'),
    ('breaks must be an array', '{days,1,breaks}', '{}'),
    ('break must be an object', '{days,1,breaks,0}', 'false'),
    ('caller cannot supply a break label', '{days,1,breaks,0,label}', '"午休"'),
    ('break start below zero', '{days,1,breaks,0,startMinute}', '-1'),
    ('break starts before day', '{days,1,breaks,0,startMinute}', '479'),
    ('break ends after day', '{days,1,breaks,0,startMinute}', '1021'),
    ('break start is boolean', '{days,1,breaks,0,startMinute}', 'true'),
    ('break duration below range', '{days,1,breaks,0,durationMinutes}', '4'),
    ('break duration above range', '{days,1,breaks,0,durationMinutes}', '241'),
    ('fractional break duration', '{days,1,breaks,0,durationMinutes}', '5.5'),
    ('court count below range', '{courtCount}', '-1'),
    ('court count above range', '{courtCount}', '65'),
    ('integer overflow in court count', '{courtCount}', '2147483648'),
    ('court count is a string', '{courtCount}', '"2"'),
    ('court count is a boolean', '{courtCount}', 'false'),
    ('divisions must be an array', '{divisions}', '{}'),
    ('division must be an object', '{divisions,0}', '[]'),
    ('extra division field', '{divisions,0,tournament_id}', '"extra"'),
    ('division name must be a string', '{divisions,0,name}', '15'),
    ('fullwidth blank division name', '{divisions,0,name}', '"　"'),
    ('division name with leading nbsp', '{divisions,0,name}', '" 公開組"'),
    ('division names cannot repeat', '{divisions,1,name}', '"公開組"'),
    ('only the two registered templates', '{divisions,0,templateId}', '"single-round-robin"'),
    ('template must be a string or null', '{divisions,0,templateId}', 'true'),
    ('estimated count below range', '{divisions,0,estimatedTeamCount}', '1'),
    ('estimated count above range', '{divisions,0,estimatedTeamCount}', '201'),
    ('fractional estimated count', '{divisions,0,estimatedTeamCount}', '2.1'),
    ('estimated count is a string', '{divisions,0,estimatedTeamCount}', '"2"')
  ) as cases(label, path, replacement)
  union all
  select label, jsonb_set(pg_temp.payload(), '{divisions,0,dayNos}', day_nos::jsonb)
  from (values
    ('dayNos is a number', '1'),
    ('dayNos is a string', '"1"'),
    ('dayNos is an object', '{"0":1}'),
    ('dayNos is a boolean', 'true'),
    ('dayNos is null', 'null'),
    ('empty dayNos with event days', '[]'),
    ('day number zero', '[0]'),
    ('day number exceeds the day count', '[3]'),
    ('negative day number', '[-1]'),
    ('fractional day number', '[1.5]'),
    ('a string in dayNos', '["1"]'),
    ('a boolean in dayNos', '[true]'),
    ('duplicate day numbers', '[1,1]'),
    ('duplicate day numbers with decimal notation', '[1,1.0]'),
    ('a nested array in dayNos', '[[1]]'),
    ('an object in dayNos', '[{}]'),
    ('null in dayNos', '[null]'),
    ('day number exceeds integer capacity', '[2147483648]'),
    ('day number in large exponential notation', '[1e20]'),
    ('first division has invalid dayNos and all following divisions are valid', '[2,0]')
  ) as cases(label, day_nos)
  union all
  select label, jsonb_set(pg_temp.payload(), '{days,1,breaks}', breaks::jsonb)
  from (values
    ('breaks partially overlap', '[{"startMinute":600,"durationMinutes":15},{"startMinute":610,"durationMinutes":5}]'),
    ('identical breaks overlap', '[{"startMinute":600,"durationMinutes":5},{"startMinute":600,"durationMinutes":5}]'),
    ('breaks with the same start and different lengths overlap', '[{"startMinute":600,"durationMinutes":5},{"startMinute":600,"durationMinutes":10}]'),
    ('breaks overlap after sorting', '[{"startMinute":620,"durationMinutes":5},{"startMinute":700,"durationMinutes":5},{"startMinute":600,"durationMinutes":25}]'),
    ('second break starts before the day', '[{"startMinute":600,"durationMinutes":5},{"startMinute":479,"durationMinutes":5}]'),
    ('second break ends after the day', '[{"startMinute":600,"durationMinutes":5},{"startMinute":1076,"durationMinutes":5}]')
  ) as cases(label, breaks)
  union all
  select label, jsonb_set(base, '{days,1,breaks,15}', replacement::jsonb)
  from (values
    ('break 16 has an extra label', '{"startMinute":750,"durationMinutes":5,"label":"午休"}'),
    ('break 16 has no duration', '{"startMinute":750}'),
    ('break 16 is not an object', 'false'),
    ('break 16 duration is a string', '{"startMinute":750,"durationMinutes":"5"}'),
    ('break 16 duration is fractional', '{"startMinute":750,"durationMinutes":5.5}'),
    ('break 16 duration is 4 minutes', '{"startMinute":750,"durationMinutes":4}'),
    ('break 16 duration is 241 minutes', '{"startMinute":750,"durationMinutes":241}')
  ) as cases(label, replacement)
  cross join (select jsonb_set(pg_temp.payload(), '{days,1,breaks}', pg_temp.break_list(16)) as base) as valid
  union all
  select label, jsonb_set(pg_temp.payload(), path::text[], to_jsonb(repeat('x', length)))
  from (values ('name too long', '{name}', 121), ('venue too long', '{venue}', 201),
    ('slug too long', '{public_slug}', 65), ('division name too long', '{divisions,0,name}', 81))
    as cases(label, path, length)
) as checks(label, payload);
reset role;

select is(pg_temp.world_counts(), (select counts from before_write), 'invalid payloads write no rows');

set local role authenticated;
insert into quick_result values ('full', public.create_tournament_quick_v1(pg_temp.payload()));
reset role;

create temp view created as
  select (result ->> 'tournament_id')::uuid as id, result from quick_result where kind = 'full';
grant select on created to authenticated;
select is((select result - array['tournament_id','division_ids'] from created),
  '{"version":1,"ok":true,"code":"created"}'::jsonb, 'success envelope');
select results_eq(
  'select owner_id, name, venue, public_slug, published_at from public.tournaments where id = (select id from created)',
  $$values ('c0d50000-0000-4000-8000-000000000001'::uuid, '快速建立測試', '運動公園', 's05-quick-create', null::timestamptz)$$,
  'tournament belongs to auth.uid and is a draft');
select results_eq(
  'select day_date, day_order, start_minute, end_minute, breaks from public.event_days where tournament_id = (select id from created) order by day_order',
  $$values ('2028-02-29'::date, 1, 480, 1080, '[{"startMinute":720,"durationMinutes":60,"label":"休息"}]'::jsonb),
           ('2028-03-01'::date, 2, 540, 1440, '[]'::jsonb)$$,
  'days follow calendar order and SQL builds the stored break');
select results_eq(
  'select court_no, name from public.courts where tournament_id = (select id from created) order by court_no',
  'values (1, null::text),(2, null::text)', 'courts are numbered and unnamed');
select results_eq(
  'select name, division_order from public.divisions where tournament_id = (select id from created) order by division_order',
  $$values ('公開組',1),('青年組',2),('壯年組',3),('長青組',4)$$,
  'division order follows payload order');
select is((select result -> 'division_ids' from created),
  (select jsonb_agg(d.id order by d.division_order)
   from public.divisions d join created t on t.id = d.tournament_id),
  'returned division IDs match the inserted rows in payload order');
select set_eq(
  'select division_id, court_id, court_no from public.division_courts where tournament_id = (select id from created)',
  'select d.id as division_id, c.id as court_id, c.court_no from public.divisions d join public.courts c using (tournament_id) where d.tournament_id = (select id from created)',
  'every division gets the actual IDs of all courts');
select set_eq(
  'select division_id, event_day_id, start_minute, end_minute, window_no from public.division_days where tournament_id = (select id from created)',
  'select d.id as division_id, e.id as event_day_id, null::integer as start_minute, null::integer as end_minute, 1::smallint as window_no from public.divisions d join public.event_days e using (tournament_id) where d.tournament_id = (select id from created)',
  'every division gets exactly one inherited window per actual event day');
select results_eq(
  'select d.name, q.template_id, q.estimated_team_count, q.applied_team_count from public.division_quick_setup q join public.divisions d on d.id = q.division_id where q.tournament_id = (select id from created) order by d.division_order',
  $$values ('公開組','groups-round-robin-final',200,null::integer),
           ('青年組','groups-double-elim-final',null,null), ('壯年組',null,2,null)$$,
  'quick setup is saved only for divisions with a template or an estimate');
select is((select count(*) from public.teams where tournament_id = (select id from created)), 0::bigint, 'no teams created');
select is((select count(*) from public.stages where tournament_id = (select id from created)), 0::bigint, 'no stages created');

insert into private.retired_slugs (slug, tournament_id)
values ('s05-quick-retired', 'c0d50000-0000-4000-8000-000000000099');
update before_write set counts = pg_temp.world_counts();

set local role authenticated;
select is(public.create_tournament_quick_v1(pg_temp.payload()),
  '{"version":1,"ok":false,"code":"slug_conflict"}'::jsonb, 'live slug collision');
select is(public.create_tournament_quick_v1(pg_temp.payload('s05-quick-retired')),
  '{"version":1,"ok":false,"code":"slug_conflict"}'::jsonb, 'retired slug collision');
reset role;
select is(pg_temp.world_counts(), (select counts from before_write), 'slug collisions write no rows');

-- Add a test-only constraint on the final write so the propagated 23505 rolls
-- back the tournament and every preceding write. Existing schema rolls back too.
alter table public.division_quick_setup add constraint s05_test_duplicate_estimate unique (estimated_team_count);
set local role authenticated;
select throws_ok(
  $$select public.create_tournament_quick_v1(pg_temp.payload('s05-quick-aborted'))$$,
  '23505', 'duplicate key value violates unique constraint "s05_test_duplicate_estimate"',
  'a child unique violation propagates with its original SQLSTATE');
reset role;
select is(pg_temp.world_counts(), (select counts from before_write), 'late child failure rolls back every insert');
select is((select count(*) from public.tournaments where public_slug = 's05-quick-aborted'),
  0::bigint, 'failed creation does not reserve the slug');
alter table public.division_quick_setup drop constraint s05_test_duplicate_estimate;

set local role authenticated;
select is((
  select public.edit_event_day(t.id, e.id, t.schedule_revision, 600, 900,
    '[{"start_minute":720,"duration_minutes":60,"label":"休息"}]'::jsonb) -> 'ok'
  from public.tournaments t join public.event_days e on e.tournament_id = t.id
  where t.id = (select id from created) and e.day_order = 1
), 'true'::jsonb, 'an event day with inherited windows can be shortened');
select lives_ok($$
  insert into public.event_days (tournament_id, day_date, day_order, start_minute, end_minute, breaks)
  values ((select id from created), '2028-03-02', 3, 540, 960, '[]')
$$, 'the existing owner insert path can append the next day');

insert into quick_result values ('skipped', public.create_tournament_quick_v1(
  '{"version":1,"name":"未設定","venue":"　 ","public_slug":"s05-quick-empty","days":[],"courtCount":0,"divisions":[]}'::jsonb
));
reset role;
select is((select result -> 'division_ids' from quick_result where kind = 'skipped'),
  '[]'::jsonb, 'all optional sections can be skipped');
select ok((select venue is null from public.tournaments where public_slug = 's05-quick-empty'),
  'blank venue is saved as null');
select results_eq(
  $$select (select count(*) from public.event_days where tournament_id = t.id),
           (select count(*) from public.courts where tournament_id = t.id),
           (select count(*) from public.divisions where tournament_id = t.id)
    from public.tournaments t where public_slug = 's05-quick-empty'$$,
  'values (0::bigint,0::bigint,0::bigint)', 'skipping all optional sections creates no child rows');

set local role authenticated;
insert into quick_result (kind, result)
select 'optional-' || mask,
  public.create_tournament_quick_v1(pg_temp.payload('s05-quick-optional-' || mask) || jsonb_build_object(
    'days', case when mask & 1 = 0 then pg_temp.payload() -> 'days' else '[]'::jsonb end,
    'courtCount', case when mask & 2 = 0 then 2 else 0 end,
    'divisions', case when mask & 4 = 0
      then pg_temp.all_division_days(case when mask & 1 = 0 then '[1,2]'::jsonb else '[]'::jsonb end)
      else '[]'::jsonb end
  ))
from generate_series(1, 6) as masks(mask);
reset role;

select results_eq(
  $$select r.result ->> 'code',
           (select count(*) from public.event_days where tournament_id = t.id),
           (select count(*) from public.courts where tournament_id = t.id),
           (select count(*) from public.divisions where tournament_id = t.id),
           (select count(*) from public.division_days where tournament_id = t.id),
           (select count(*) from public.division_courts where tournament_id = t.id)
    from quick_result r left join public.tournaments t on t.id = (r.result ->> 'tournament_id')::uuid
    where r.kind like 'optional-%' order by r.kind$$,
  $$select 'created'::text, days, courts, divisions, days * divisions, courts * divisions
    from (values (1,0::bigint,2::bigint,4::bigint), (2,2,0,4), (3,0,0,4), (4,2,2,0), (5,0,2,0), (6,2,0,0))
      as counts(mask, days, courts, divisions) order by mask$$,
  'each combination of optional sections creates exactly the matching resources and allocations');

create temp table break_success_cases as
select kind, 480 as day_start, day_end, breaks
from (values
  ('two-breaks', 1080, '[{"startMinute":600,"durationMinutes":5},{"startMinute":700,"durationMinutes":5}]'::jsonb),
  ('sixteen-breaks', 1080, pg_temp.break_list(16)),
  ('unordered-breaks', 1080, '[{"startMinute":700,"durationMinutes":5},{"startMinute":600.00,"durationMinutes":5.00},{"startMinute":650,"durationMinutes":10}]'),
  ('adjacent-breaks', 1080, pg_temp.break_list(2, 600, 5)),
  ('break-at-day-start', 1080, pg_temp.break_list(2, 480)),
  ('break-at-day-end', 1080, pg_temp.break_list(2, 1065)),
  ('breaks-fill-day', 560, pg_temp.break_list(16, 480, 5))
) as cases(kind, day_end, breaks);
grant select on break_success_cases to authenticated;

set local role authenticated;
insert into quick_result (kind, result)
select kind, public.create_tournament_quick_v1(pg_temp.payload('s05-' || kind) || jsonb_build_object(
  'days', jsonb_build_array(jsonb_build_object('date', '2028-02-29', 'startMinute', day_start, 'endMinute', day_end, 'breaks', breaks)),
  'divisions', pg_temp.all_division_days('[1]')))
from break_success_cases;
insert into quick_result values ('max', public.create_tournament_quick_v1(pg_temp.max_payload()));
reset role;

select is(r.result - array['tournament_id','division_ids'],
  '{"version":1,"ok":true,"code":"created"}'::jsonb, c.kind || ' succeeds')
from break_success_cases c left join quick_result r using (kind) order by c.kind;
select is(e.breaks, pg_temp.stored_breaks(c.breaks), c.kind || ' stores ordered, labeled breaks')
from break_success_cases c
left join quick_result r using (kind)
left join public.event_days e on e.tournament_id = (r.result ->> 'tournament_id')::uuid
order by c.kind;

select is((select result - array['tournament_id','division_ids'] from quick_result where kind = 'max'),
  '{"version":1,"ok":true,"code":"created"}'::jsonb, 'maximum legal payload succeeds');
select is((select jsonb_array_length(result -> 'division_ids') from quick_result where kind = 'max'),
  32, 'maximum payload returns all 32 division IDs');
select is((select count(*) from public.event_days e join quick_result r on e.tournament_id = (r.result ->> 'tournament_id')::uuid
  where r.kind = 'max' and e.breaks = pg_temp.stored_breaks(pg_temp.break_list(16))),
  14::bigint, 'all 14 days in the maximum payload store the 16 normalized breaks');
select ok(octet_length(pg_temp.max_payload()::text) < 65536, 'maximum payload stays below 64 KiB');
select set_eq(
  $$select division_id, event_day_id, start_minute, end_minute, window_no
    from public.division_days where tournament_id = (
      select (result ->> 'tournament_id')::uuid from quick_result where kind = 'max'
    )$$,
  $$select d.id as division_id, e.id as event_day_id, null::integer as start_minute,
      null::integer as end_minute, 1::smallint as window_no
    from public.divisions d join public.event_days e using (tournament_id)
    where d.tournament_id = (select (result ->> 'tournament_id')::uuid from quick_result where kind = 'max')$$,
  'maximum payload allocates all 14 full days to each of the 32 divisions');

create temp table edit_break_day as
select t.id as tournament_id, e.id as day_id, t.schedule_revision, e.start_minute, e.end_minute,
  (select jsonb_agg(jsonb_build_object('start_minute', value -> 'startMinute',
    'duration_minutes', value -> 'durationMinutes', 'label', value -> 'label') order by position)
   from jsonb_array_elements(e.breaks) with ordinality as item(value, position)) as breaks
from quick_result r
join public.tournaments t on t.id = (r.result ->> 'tournament_id')::uuid
join public.event_days e on e.tournament_id = t.id
where r.kind = 'sixteen-breaks';
grant select on edit_break_day to authenticated;

set local role authenticated;
select is((select public.edit_event_day(tournament_id, day_id, schedule_revision, start_minute, end_minute, breaks)
  from edit_break_day),
  (select jsonb_build_object('ok', true, 'revision', schedule_revision, 'cleared_match_count', 0) from edit_break_day),
  'edit_event_day accepts the same 16 breaks without clearing matches or bumping the revision');
reset role;
select is((select t.schedule_revision from public.tournaments t join edit_break_day e on e.tournament_id = t.id),
  (select schedule_revision from edit_break_day), 'the stored schedule revision is unchanged');

set local role authenticated;
insert into quick_result values
  ('day-selection', public.create_tournament_quick_v1(pg_temp.payload('s05-day-selection') || jsonb_build_object(
    'divisions', jsonb_build_array(
      jsonb_set(pg_temp.payload() #> '{divisions,0}', '{dayNos}', '[1]'),
      jsonb_set(pg_temp.payload() #> '{divisions,1}', '{dayNos}', '[2]'),
      jsonb_set(pg_temp.payload() #> '{divisions,2}', '{dayNos}', '[2,1]'),
      jsonb_set(pg_temp.payload() #> '{divisions,3}', '{dayNos}', '[1.0]')
    )))),
  ('no-days', public.create_tournament_quick_v1(pg_temp.payload('s05-no-days') || jsonb_build_object(
    'days', '[]'::jsonb, 'divisions', pg_temp.all_division_days('[]')))),
  ('no-days-or-divisions', public.create_tournament_quick_v1(pg_temp.payload('s05-no-days-or-divisions')
    || '{"days":[],"divisions":[]}'::jsonb));
reset role;

select is(result - array['tournament_id','division_ids'],
  '{"version":1,"ok":true,"code":"created"}'::jsonb, kind || ' succeeds')
from quick_result where kind in ('day-selection', 'no-days', 'no-days-or-divisions') order by kind;

create temp view selected_divisions as
select d.id, d.tournament_id, d.division_order
from public.divisions d
join quick_result r on d.tournament_id = (r.result ->> 'tournament_id')::uuid
where r.kind = 'day-selection';

select set_eq(
  format('select event_day_id, window_no, start_minute, end_minute
    from public.division_days where division_id = %L', d.id),
  format('select id, 1::smallint as window_no, null::integer as start_minute, null::integer as end_minute
    from public.event_days where tournament_id = (
      select (result ->> ''tournament_id'')::uuid from quick_result where kind = ''day-selection''
    ) and day_date = any(%L::date[])', c.dates),
  c.label)
from (values
  (1, array['2028-02-29'::date], 'division A selects February 29 by date order'),
  (2, array['2028-03-01'::date], 'division B selects March 1 by date order'),
  (3, array['2028-02-29'::date, '2028-03-01'::date], 'division C selects both days with unordered numbers'),
  (4, array['2028-02-29'::date], 'division D uses integral decimal 1.0 as the first day')
) as c(division_order, dates, label)
left join selected_divisions d using (division_order)
order by c.division_order;

select set_eq(
  'select a.division_id, a.court_id, a.court_no from public.division_courts a
    join selected_divisions d on d.tournament_id = a.tournament_id and d.id = a.division_id',
  'select d.id as division_id, c.id as court_id, c.court_no
    from selected_divisions d join public.courts c using (tournament_id)',
  'divisions with explicit day selections still get every court');

select is_empty(
  $$select a.* from public.division_days a
    join quick_result r on a.tournament_id = (r.result ->> 'tournament_id')::uuid
    where r.kind in ('no-days', 'no-days-or-divisions')$$,
  'tournaments without event days have no day allocations');
select is((select result -> 'division_ids' from quick_result where kind = 'no-days-or-divisions'),
  '[]'::jsonb, 'the tournament without days and divisions returns no division IDs');

create temp table resave_days as
select a.* from public.division_days a join selected_divisions d on d.id = a.division_id
where d.division_order = 2;
create temp table resave_courts as
select a.* from public.division_courts a join selected_divisions d on d.id = a.division_id
where d.division_order = 2;
create temp table resave_resources as
select d.id as division_id, d.tournament_id, t.schedule_revision,
  (select array_agg(court_id order by court_no) from resave_courts) as court_ids,
  (select jsonb_agg(jsonb_build_object('event_day_id', event_day_id,
      'start_minute', start_minute, 'end_minute', end_minute)) from resave_days) as day_windows
from selected_divisions d join public.tournaments t on t.id = d.tournament_id
where d.division_order = 2;
grant select on resave_resources to authenticated;

set local role authenticated;
insert into quick_result (kind, result)
select 'resaved', public.replace_division_resources(tournament_id, division_id, schedule_revision, court_ids, day_windows)
from resave_resources;
reset role;

select is((select result -> 'ok' from quick_result where kind = 'resaved'),
  'true'::jsonb, 'the existing resource save accepts a division with only day 2');
select is((select result -> 'cleared_match_count' from quick_result where kind = 'resaved'),
  '0'::jsonb, 'saving the selected day again clears no matches');
select set_eq(
  'select a.* from public.division_days a join resave_resources r using (division_id, tournament_id)',
  'select * from resave_days', 'saving the selected day again preserves the set of day allocations');
select set_eq(
  'select a.* from public.division_courts a join resave_resources r using (division_id, tournament_id)',
  'select * from resave_courts', 'saving the selected day again preserves the set of court allocations');

select * from finish();
rollback;
