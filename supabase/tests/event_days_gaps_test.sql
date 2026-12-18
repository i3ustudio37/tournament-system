begin;
select no_plan();

insert into auth.users (id) values ('d1572000-0000-4000-8000-000000000001');
insert into public.tournaments (id, owner_id, name, public_slug) values (
  'd1572000-0000-4000-8000-000000000011', 'd1572000-0000-4000-8000-000000000001',
  '比賽日測試', 'd1-gap-fixture'
);

select has_function('public', 'insert_event_day_v1',
  array['uuid','bigint','text','integer','integer','jsonb']);
select has_function('public', 'edit_event_day_v2',
  array['uuid','uuid','bigint','text','integer','integer','jsonb']);
select has_function('public', 'delete_event_day_v1', array['uuid','uuid','bigint']);

create function pg_temp.insert_day(day_text text) returns jsonb language plpgsql as $$
begin
  return public.insert_event_day_v1(
    'd1572000-0000-4000-8000-000000000011',
    (select schedule_revision from public.tournaments where id = 'd1572000-0000-4000-8000-000000000011'),
    day_text, 540, 1080, '[]'
  );
exception when undefined_function then
  return '{"ok":false,"code":"missing_function"}';
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'd1572000-0000-4000-8000-000000000001', true);
select is(pg_temp.insert_day('2026-12-20')->>'ok', 'true', 'inserts the first day');
select is(pg_temp.insert_day('2026-12-12')->>'ok', 'true', 'inserts before the first day');
select is(pg_temp.insert_day('2026-12-16')->>'ok', 'true', 'inserts between existing days');
select is(pg_temp.insert_day('2026-12-31')->>'ok', 'true', 'inserts after the last day');
select results_eq(
  $$select day_order, day_date::text from public.event_days
    where tournament_id = 'd1572000-0000-4000-8000-000000000011' order by day_order$$,
  $$values (1,'2026-12-12'), (2,'2026-12-16'), (3,'2026-12-20'), (4,'2026-12-31')$$,
  'order is dense in calendar order'
);
select is(pg_temp.insert_day('2026-12-16')->>'code', 'duplicate_day_date', 'duplicate dates are refused');

reset role;
select set_config('request.jwt.claim.sub', '', true);

create function pg_temp.d1_id(label text) returns uuid
language sql immutable as $$select md5('d1-tests:' || label)::uuid$$;

create function pg_temp.d1_fixture(label text, state text default '') returns void
language plpgsql as $$
declare
  event_id uuid := pg_temp.d1_id(label);
  division_id uuid := pg_temp.d1_id(label || ':division');
  stage_id uuid := pg_temp.d1_id(label || ':stage');
  team_a uuid := pg_temp.d1_id(label || ':a');
  team_b uuid := pg_temp.d1_id(label || ':b');
  owner_id uuid := 'd1572000-0000-4000-8000-000000000001';
  match_id uuid := pg_temp.d1_id(label || ':match');
begin
  insert into public.tournaments(id, owner_id, name, public_slug)
  values (event_id, owner_id, 'D1 fixture', 'd1-' || label);
  insert into public.divisions(id, tournament_id, name, division_order)
  values (division_id, event_id, 'D1 group', 1);
  insert into public.stages(id, tournament_id, division_id, name, format, stage_order, config)
  values (stage_id, event_id, division_id, 'D1 stage', 'round_robin', 1,
    '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
  insert into public.teams(id, tournament_id, division_id, name, team_no)
  values (team_a, event_id, division_id, 'D1 A', 1), (team_b, event_id, division_id, 'D1 B', 2);
  insert into public.courts(tournament_id, court_no) values (event_id, 1);
  insert into public.event_days(id, tournament_id, day_order, day_date, start_minute, end_minute)
  select pg_temp.d1_id(label || ':day' || n), event_id,
    case when state = 'unsorted' then 4 - n else n end, date '2026-12-08' + n * 4, 540, 1080
  from generate_series(1, 3) as n;
  insert into public.division_days(tournament_id, division_id, event_day_id, start_minute, end_minute)
  select event_id, division_id, id, 600, 1020 from public.event_days where tournament_id = event_id;
  insert into public.matches(id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
    team_a_id, team_b_id, match_no, court_no, scheduled_at, schedule_locked, status,
    score_a, score_b, end_scores, actual_started_at, actual_finished_at)
  values (match_id, event_id, division_id, stage_id, 'rr:g1:r1:m1', 1, 1, team_a, team_b, 1, 1,
    '2026-12-20T10:00:00+08:00', true, (case when state in ('playing','started') then 'playing'
      when state = 'done' then 'done' else 'pending' end)::public.match_status,
    case when state in ('score', 'done') then 13 end, case when state = 'done' then 7 end,
    case when state = 'ends' then '[{"a":1,"b":0}]'::jsonb end,
    case when state = 'started' then timestamptz '2026-12-20 10:00+08' end,
    case when state = 'finished' then timestamptz '2026-12-20 10:30+08' end);
  if state = 'confirmation' then
    insert into public.stage_group_confirmations(tournament_id, stage_id, group_no, legacy, confirmed_at)
    values (event_id, stage_id, 1, true, now());
  elsif state = 'ranking' then
    insert into public.stage_group_manual_rankings(tournament_id, stage_id, group_no, team_ids, basis, created_by, created_at)
    values (event_id, stage_id, 1, array[team_a,team_b], jsonb_build_array(array[team_a,team_b]), owner_id, now());
  elsif state = 'override' then
    insert into public.stage_advancement_overrides(tournament_id, stage_id, team_id, kind, replacement_team_id, created_by)
    values (event_id, stage_id, team_a, 'disqualified', team_b, owner_id);
  elsif state = 'tie' then
    insert into public.stage_tie_resolutions(tournament_id, stage_id, group_no, scope, team_ids, team_set, method, created_by)
    values (event_id, stage_id, 1, 'group', array[team_a,team_b], array[team_a,team_b], 'lot', owner_id);
  elsif state = 'published' then
    update public.tournaments set published_at = now() where id = event_id;
  elsif state = 'public' then
    update public.tournaments set is_public = true where id = event_id;
  elsif state = 'full' then
    insert into public.event_days(tournament_id, day_order, day_date, start_minute, end_minute)
    select event_id, n, date '2026-12-20' + n, 540, 1080 from generate_series(4,14) as n;
  elsif state = '' then
    insert into public.match_calls(match_id, tournament_id, division_id, court_no, batch_id, called_by)
    values (match_id, event_id, division_id, 1, pg_temp.d1_id(label || ':batch'), owner_id);
    insert into public.push_outbox(kind, tournament_id, match_id)
    values ('match_started', event_id, match_id);
  end if;
end;
$$;

select pg_temp.d1_fixture(label, state) from (values
  ('insert-case', ''), ('edit-case', ''), ('delete-case', ''), ('other-event', ''),
  ('race-rollback', ''), ('is-published', 'published'), ('is-public', 'public'), ('max-days', 'full'),
  ('wrong-order', 'unsorted'), ('did-score', 'score'), ('did-ends', 'ends'), ('is-playing', 'playing'),
  ('is-done', 'done'), ('has-start', 'started'), ('has-finish', 'finished'),
  ('has-confirmation', 'confirmation'), ('has-ranking', 'ranking'), ('has-override', 'override'), ('has-tie', 'tie')
) as fixtures(label,state);
insert into auth.users(id) values (pg_temp.d1_id('nonowner'));

create function pg_temp.d1_revision(label text) returns bigint
language sql stable security definer set search_path = '' as $$
  select schedule_revision from public.tournaments where id = pg_temp.d1_id(label)
$$;

create function pg_temp.d1_snapshot(label text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'revision', pg_temp.d1_revision(label),
    'days', (select pg_catalog.jsonb_agg(to_jsonb(d) order by id) from public.event_days d where tournament_id = pg_temp.d1_id(label)),
    'allocations', (select pg_catalog.jsonb_agg(to_jsonb(a) order by event_day_id, window_no) from public.division_days a where tournament_id = pg_temp.d1_id(label)),
    'matches', (select pg_catalog.jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id = pg_temp.d1_id(label)))
$$;

create function pg_temp.d1_call(
  op text, label text, proposed text default '2026-12-17', day_label text default null,
  breaks jsonb default '[]', revision bigint default null, starts integer default 540
)
returns jsonb language plpgsql as $$
declare
  event_id uuid := pg_temp.d1_id(label);
  day_id uuid := pg_temp.d1_id(coalesce(day_label, label || ':day2'));
  expected bigint := coalesce(revision, pg_temp.d1_revision(label));
begin
  case op
    when 'insert' then return public.insert_event_day_v1(event_id, expected, proposed, starts, 1080, breaks);
    when 'edit' then return public.edit_event_day_v2(event_id, day_id, expected, proposed, starts, 1080, breaks);
    when 'delete' then return public.delete_event_day_v1(event_id, day_id, expected);
  end case;
end;
$$;

create function pg_temp.d1_reject(
  op text, label text, code text, description text, proposed text default '2026-12-17',
  day_label text default null, breaks jsonb default '[]', revision bigint default null, starts integer default 540
)
returns setof text language plpgsql as $$
declare
  before_fixture jsonb := pg_temp.d1_snapshot(label);
  before_other jsonb := pg_temp.d1_snapshot('other-event');
  result jsonb;
begin
  result := pg_temp.d1_call(op, label, proposed, day_label, breaks, revision, starts);
  return next is(result, jsonb_build_object('ok', false, 'code', code), description || ': ' || op || ' refusal');
  return next is(pg_temp.d1_snapshot(label), before_fixture, description || ': own rows + revision unchanged');
  return next is(pg_temp.d1_snapshot('other-event'), before_other, description || ': other rows + revision unchanged');
end;
$$;

set local role anon;
select throws_ok(
  format('select pg_temp.d1_call(%L,%L)', op, 'insert-case'),
  '42501', format('permission denied for function %s', fn), 'anon cannot call ' || fn)
from (values ('insert','insert_event_day_v1'), ('edit','edit_event_day_v2'), ('delete','delete_event_day_v1')) as f(op,fn);
reset role;
set local role service_role;
select throws_ok(
  format('select pg_temp.d1_call(%L,%L)', op, 'insert-case'),
  '42501', format('permission denied for function %s', fn), 'service role cannot call ' || fn)
from (values ('insert','insert_event_day_v1'), ('edit','edit_event_day_v2'), ('delete','delete_event_day_v1')) as f(op,fn);
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.d1_id('nonowner')::text, true);
select check_result from unnest(array['insert','edit','delete']) as op
cross join lateral pg_temp.d1_reject(op, 'insert-case', 'not_owner', 'authenticated foreign owner') as check_result;
select set_config('request.jwt.claim.sub', 'd1572000-0000-4000-8000-000000000001', true);
select check_result from unnest(array['edit','delete']) as op
cross join lateral pg_temp.d1_reject(op, 'insert-case', 'invalid_payload', 'foreign day ID',
  day_label => 'other-event:day2') as check_result;
select check_result from unnest(array['insert','edit','delete']) as op
cross join (values ('is-published','tournament_published'), ('is-public','tournament_published'),
  ('wrong-order','day_order_mismatch')) as f(label,code)
cross join lateral pg_temp.d1_reject(op, label, code, label) as check_result;
select check_result from unnest(array['insert','edit','delete']) as op
cross join lateral pg_temp.d1_reject(op, 'insert-case', 'stale_revision', 'stale revision', revision => -1) as check_result;
select * from pg_temp.d1_reject('edit', 'edit-case', 'duplicate_day_date', 'same neighbor date', '2026-12-20');
select * from pg_temp.d1_reject('edit', 'edit-case', 'day_date_out_of_order', 'crosses earlier neighbor', '2026-12-10');
select * from pg_temp.d1_reject('edit', 'edit-case', 'day_date_out_of_order', 'crosses later neighbor', '2026-12-21');
select * from pg_temp.d1_reject('edit', 'edit-case', 'division_window_conflict', 'assigned hours outside venue', starts => 601);
select * from pg_temp.d1_reject('insert', 'max-days', 'too_many_days', '15th event day');
select check_result from unnest(array['insert','edit']) as op
cross join unnest(array['infinity','-infinity','epoch','today','0001-01-01 BC','10000-01-01',
  '2026-02-30','2026-2-1','1999-12-31','2101-01-01','2025-12-11']) as candidate
cross join lateral pg_temp.d1_reject(op, 'insert-case', 'invalid_payload',
  'invalid calendar date ' || candidate, candidate, day_label => 'insert-case:day1') as check_result;
select check_result from unnest(array['insert','edit']) as op
cross join (values
  ('expected list', '{}'::jsonb),
  ('17 breaks', (select jsonb_agg(jsonb_build_object('start_minute',540+n*5,'duration_minutes',5,'label','')) from generate_series(0,16) n)),
  ('label 41 characters', jsonb_build_array(jsonb_build_object('start_minute',700,'duration_minutes',5,'label',repeat('a',41)))),
  ('64 KiB', jsonb_build_array(jsonb_build_object('start_minute',700,'duration_minutes',5,'label',repeat('a',65537)))),
  ('short rest', '[{"start_minute":700,"duration_minutes":4,"label":""}]'),
  ('long rest', '[{"start_minute":700,"duration_minutes":241,"label":""}]'),
  ('fractional rest', '[{"start_minute":700,"duration_minutes":5.5,"label":""}]'),
  ('before opening', '[{"start_minute":539,"duration_minutes":10,"label":""}]'),
  ('after closing', '[{"start_minute":1078,"duration_minutes":5,"label":""}]'),
  ('overlapping', '[{"start_minute":700,"duration_minutes":10,"label":""},{"start_minute":705,"duration_minutes":10,"label":""}]')
) as candidate(label,breaks)
cross join lateral pg_temp.d1_reject(op, 'insert-case', 'invalid_payload',
  candidate.label, breaks => candidate.breaks) as check_result;

select check_result from unnest(array['edit','delete']) as op
cross join (values
  ('did-score','scored_schedule_exists'), ('did-ends','scored_schedule_exists'),
  ('is-done','scored_schedule_exists'), ('has-finish','scored_schedule_exists'),
  ('is-playing','playing_matches'), ('has-start','playing_matches'),
  ('has-confirmation','event_started'), ('has-ranking','event_started'),
  ('has-override','event_started'), ('has-tie','event_started')
) as f(label,code)
cross join lateral pg_temp.d1_reject(op, label, code, label) as check_result;

select throws_ok(
  format('insert into public.event_days(tournament_id,day_order,day_date,start_minute,end_minute) values (%L,4,%L,540,1080)',
    pg_temp.d1_id('insert-case'), candidate),
  '23514', null, 'owner direct insert rejects ' || candidate)
from unnest(array['infinity','-infinity','1999-12-31','2101-01-01']) as candidate;
reset role;

create temp table d1_before as
select label, pg_temp.d1_snapshot(label) as snapshot
from unnest(array['edit-case','insert-case','delete-case','other-event','race-rollback']) as label;
grant select on d1_before to authenticated;

set local role authenticated;
select set_config('private.schedule_revision_markers', '', true);
select is(pg_temp.d1_call('edit','edit-case','2026-12-16'),
  jsonb_build_object('ok',true,'revision',pg_temp.d1_revision('edit-case'),'cleared_match_count',0),
  'same date and hours are a no-op');
select is(pg_temp.d1_snapshot('edit-case'), snapshot, 'no-op keeps revision, matches and allocations')
from d1_before where label = 'edit-case';
select is(pg_temp.d1_call('insert','insert-case','2026-12-14'),
  jsonb_build_object('ok',true,'revision',(snapshot->>'revision')::bigint+1), 'insert middle consumes one revision')
from d1_before where label = 'insert-case';
select is(pg_temp.d1_snapshot('insert-case')->'matches', snapshot->'matches', 'insert preserves existing matches')
from d1_before where label = 'insert-case';
select is(pg_temp.d1_snapshot('insert-case')->'allocations', snapshot->'allocations', 'insert preserves allocations and day IDs')
from d1_before where label = 'insert-case';
select is(pg_temp.d1_call('edit','edit-case','2026-12-17'),
  jsonb_build_object('ok',true,'revision',(snapshot->>'revision')::bigint+1,'cleared_match_count',1),
  'edit clears existing locked match and consumes one revision')
from d1_before where label = 'edit-case';
select is(pg_temp.d1_snapshot('edit-case')->'allocations', snapshot->'allocations', 'edit preserves day IDs and allocations')
from d1_before where label = 'edit-case';
select is(count(*),0::bigint,'clear removes the edited event match calls')
from public.match_calls where tournament_id = pg_temp.d1_id('edit-case');
select is(count(*),1::bigint,'another event match call survives')
from public.match_calls where tournament_id = pg_temp.d1_id('other-event');
select is(pg_temp.d1_call('delete','delete-case'),
  jsonb_build_object('ok',true,'revision',(snapshot->>'revision')::bigint+1,'cleared_match_count',1,'deleted_day_order',2),
  'delete middle clears existing locked match, cascades and consumes one revision')
from d1_before where label = 'delete-case';
select is(array(select day_order from public.event_days where tournament_id = pg_temp.d1_id('delete-case') order by day_date),
  array[1,2], 'deletion densifies order');
select is(array(select event_day_id from public.division_days where tournament_id = pg_temp.d1_id('delete-case') order by event_day_id),
  array(select id from public.event_days where tournament_id = pg_temp.d1_id('delete-case') order by id),
  'only the deleted day allocation cascades');
select set_config('private.schedule_revision_markers','',true);
select is(pg_temp.d1_call('delete','delete-case',day_label=>'delete-case:day3')->>'ok','true','delete last of two');
select set_config('private.schedule_revision_markers','',true);
select is(pg_temp.d1_call('delete','delete-case',day_label=>'delete-case:day1')->>'ok','true','delete only remaining day');
select is(count(*),0::bigint,'event can return to zero days') from public.event_days
where tournament_id=pg_temp.d1_id('delete-case');
reset role;
select is(count(*),0::bigint,'match outbox rows cascade on edit')
from public.push_outbox where tournament_id=pg_temp.d1_id('edit-case');
select is(count(*),1::bigint,'other event outbox survives')
from public.push_outbox where tournament_id=pg_temp.d1_id('other-event');
select is(pg_temp.d1_snapshot('other-event'),snapshot,'other event unchanged after all successful writes')
from d1_before where label='other-event';

create function pg_temp.d1_inject_failure() returns trigger language plpgsql as $$
begin
  if new.tournament_id = pg_temp.d1_id('race-rollback') then
    raise exception using errcode = '23514', message = 'test injected failure after clear';
  end if;
  return new;
end;
$$;
create trigger d1_injected_failure before update on public.event_days
for each row execute function pg_temp.d1_inject_failure();
set local role authenticated;
select throws_ok($$select pg_temp.d1_call('edit','race-rollback')$$,
  '23514','test injected failure after clear','failure after DML propagates into transaction rollback');
select is(pg_temp.d1_snapshot('race-rollback'),snapshot,'exception rolls cleared matches and revision back')
from d1_before where label='race-rollback';
reset role;

-- Quick creation sorts the days independently from their order in the JSON array.
set local role authenticated;
select is(public.create_tournament_quick_v1('{
  "version":1,"name":"D1 quick fixture","venue":null,"public_slug":"d1-quick-fixture","courtCount":1,
  "days":[{"date":"2028-03-08","startMinute":540,"endMinute":1080,"breaks":[]},
          {"date":"2028-02-29","startMinute":480,"endMinute":1080,"breaks":[{"startMinute":720,"durationMinutes":60}]}],
  "divisions":[{"name":"Early","templateId":null,"estimatedTeamCount":null,"dayNos":[1]},
               {"name":"Later","templateId":null,"estimatedTeamCount":null,"dayNos":[2]}]}'
)->>'ok','true','quick create accepts unordered dates with a gap');
select results_eq(
  $$select d.name,e.day_date::text,e.breaks
    from public.division_days a join public.divisions d on d.id=a.division_id
    join public.event_days e on e.id=a.event_day_id join public.tournaments t on t.id=e.tournament_id
    where t.public_slug='d1-quick-fixture' order by d.division_order$$,
  $$values ('Early','2028-02-29','[{"label":"休息","startMinute":720,"durationMinutes":60}]'::jsonb),
           ('Later','2028-03-08','[]'::jsonb)$$,
  'allocation follows each sorted date and retains the attached break');
reset role;

select * from finish();
rollback;
