begin;
select no_plan();

-- S05 A4. Use the rollback runner against a disposable local database.
create function pg_temp.id(kind integer, number integer)
returns uuid language sql immutable as $$
  select ('c0d5040' || kind || '-0000-4000-8000-' || lpad(number::text, 12, '0'))::uuid
$$;

create function pg_temp.set_request(actor integer, marker text default '')
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(pg_temp.id(1, actor)::text, ''), true);
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('private.schedule_revision_markers', marker, true);
end;
$$;

create function pg_temp.revision(event integer)
returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.id(2, event)
$$;

create function pg_temp.pending(event integer, division integer, template text, actor integer default 1)
returns jsonb language plpgsql as $$
declare result jsonb;
begin
  perform pg_temp.set_request(actor);
  set local role authenticated;
  result := public.set_division_pending_template_v1(pg_temp.id(2, event), pg_temp.id(3, division), template);
  reset role;
  return result;
end;
$$;

create function pg_temp.clear_plan(event integer, division integer, expected bigint,
                                   actor integer default 1, marker text default '')
returns jsonb language plpgsql as $$
declare result jsonb;
begin
  perform pg_temp.set_request(actor, marker);
  set local role authenticated;
  result := public.clear_division_stage_plan_v1(pg_temp.id(2, event), pg_temp.id(3, division), expected);
  reset role;
  return result;
end;
$$;

create function pg_temp.refusal(code text)
returns jsonb language sql immutable as $$
  select jsonb_build_object('version', 1, 'ok', false, 'code', code)
$$;

create function pg_temp.saved(template text)
returns jsonb language sql immutable as $$
  select jsonb_build_object('version', 1, 'ok', true, 'code', 'saved', 'template_id', template)
$$;

create function pg_temp.metadata(division integer)
returns jsonb language sql stable as $$
  select jsonb_build_array(template_id, estimated_team_count, applied_team_count)
  from public.division_quick_setup where division_id = pg_temp.id(3, division)
$$;

create function pg_temp.division_state(division integer)
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'stages', (select jsonb_agg(to_jsonb(s) order by s.id)
              from public.stages s where s.division_id = pg_temp.id(3, division)),
    'entries', (select jsonb_agg(to_jsonb(e) order by e.id)
                from public.stage_entries e where e.division_id = pg_temp.id(3, division)),
    'matches', (select jsonb_agg(to_jsonb(m) order by m.id)
                from public.matches m where m.division_id = pg_temp.id(3, division)),
    'draws', (select jsonb_agg(to_jsonb(d) order by d.stage_id, d.version)
              from public.stage_draws d where d.division_id = pg_temp.id(3, division)),
    'metadata', pg_temp.metadata(division)
  )
$$;

create function pg_temp.event_state(event integer)
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'revision', pg_temp.revision(event),
    'divisions', (select jsonb_agg(pg_temp.division_state(right(id::text, 12)::integer) order by id)
                  from public.divisions where tournament_id = pg_temp.id(2, event)),
    'audits', (select jsonb_agg(to_jsonb(a) order by a.id)
               from public.stage_draw_audits a where a.tournament_id = pg_temp.id(2, event))
  )
$$;

create function pg_temp.draw_snapshot(division integer)
returns jsonb language sql immutable as $$
  select jsonb_build_object('version', 1, 'kind', 'groups', 'method', 'random', 'sameUnit', 'separate',
    'groupCount', 1,
    'inputTeamIds', jsonb_build_array(pg_temp.id(5, division * 2), pg_temp.id(5, division * 2 + 1)),
    'groups', jsonb_build_array(jsonb_build_array(pg_temp.id(5, division * 2), pg_temp.id(5, division * 2 + 1))))
$$;

-- 1: clear paths and same-event bystander; 2: another event of the same owner;
-- 3: another owner; 4/5: each publication flag; 6: another division has started;
-- 7: one result-table guard per division; 8: exhausted revision.
insert into auth.users (id) values (pg_temp.id(1, 1)), (pg_temp.id(1, 2));
insert into public.tournaments (id, owner_id, name, public_slug)
select pg_temp.id(2, event), pg_temp.id(1, case when event = 3 then 2 else 1 end),
       'S05 template flow ' || event, 's05-template-flow-' || event
from generate_series(1, 8) event;

create temporary table fixture_division (division integer primary key, event integer, has_stage boolean);
insert into fixture_division values
  (11, 1, true), (12, 1, true), (13, 1, true), (14, 1, true), (15, 1, false), (16, 1, false),
  (17, 1, false), (21, 2, true), (31, 3, true), (41, 4, false), (51, 5, false),
  (61, 6, true), (62, 6, true), (63, 6, false),
  (71, 7, true), (72, 7, true), (73, 7, true), (74, 7, true), (81, 8, false);

insert into public.divisions (id, tournament_id, name, division_order)
select pg_temp.id(3, division), pg_temp.id(2, event), '組別 ' || division, division % 10
from fixture_division;
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.id(4, division), pg_temp.id(2, event), pg_temp.id(3, division), 1, '階段 ' || division, 'round_robin',
       '{"format":"round_robin","groupCount":1,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'
from fixture_division where has_stage;
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.id(4, 111), tournament_id, division_id, 2, '階段 111', format, config
from public.stages where id = pg_temp.id(4, 11);
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.id(5, division * 2 + offset_number), pg_temp.id(2, event), pg_temp.id(3, division),
       '隊伍 ' || offset_number, offset_number + 1
from fixture_division cross join generate_series(0, 1) offset_number where has_stage;
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no)
select t.tournament_id, t.division_id, s.id, t.id, 1
from public.teams t join public.stages s using (tournament_id, division_id)
where s.id in (pg_temp.id(4, 11), pg_temp.id(4, 111), pg_temp.id(4, 12), pg_temp.id(4, 21), pg_temp.id(4, 31));
insert into public.matches (tournament_id, division_id, stage_id, match_key, round_no, group_no,
                            team_a_id, team_b_id, scheduled_at, match_no, status)
select pg_temp.id(2, event), pg_temp.id(3, division), pg_temp.id(4, division), 'rr:g1:r1:m1', 1, 1,
       pg_temp.id(5, division * 2), pg_temp.id(5, division * 2 + 1), '2026-12-12 09:00+08',
       division, (case when division = 62 then 'playing' else 'pending' end)::public.match_status
from fixture_division where division in (11, 12, 21, 31, 61, 62);

insert into public.stage_draws (tournament_id, division_id, stage_id, version, is_current, snapshot, created_by)
select pg_temp.id(2, event), pg_temp.id(3, division), pg_temp.id(4, division), version, current_draw,
       pg_temp.draw_snapshot(division), pg_temp.id(1, case when event = 3 then 2 else 1 end)
from (values (11, 1, false), (11, 2, true), (12, 1, true), (13, 1, true), (21, 1, true), (31, 1, true))
  as draws(division, version, current_draw)
join fixture_division using (division);
insert into public.stage_draws (tournament_id, division_id, stage_id, version, is_current, snapshot, created_by)
values (pg_temp.id(2, 1), pg_temp.id(3, 11), pg_temp.id(4, 111), 1, true, pg_temp.draw_snapshot(11), pg_temp.id(1, 1));

insert into public.stage_group_confirmations (tournament_id, stage_id, group_no, ranking, legacy, confirmed_by, confirmed_at)
values (pg_temp.id(2, 7), pg_temp.id(4, 71), 1, null, true, null, now());
insert into public.stage_group_manual_rankings (tournament_id, stage_id, group_no, team_ids, basis, created_by, created_at)
values (pg_temp.id(2, 7), pg_temp.id(4, 72), 1, array[pg_temp.id(5, 144), pg_temp.id(5, 145)],
        jsonb_build_array(jsonb_build_array(pg_temp.id(5, 144), pg_temp.id(5, 145))), pg_temp.id(1, 1), now());
insert into public.stage_advancement_overrides (tournament_id, stage_id, team_id, kind, replacement_team_id, created_by)
values (pg_temp.id(2, 7), pg_temp.id(4, 73), pg_temp.id(5, 146), 'withdrawn', pg_temp.id(5, 147), pg_temp.id(1, 1));
insert into public.stage_tie_resolutions (tournament_id, stage_id, group_no, scope, team_ids, team_set, method, created_by)
values (pg_temp.id(2, 7), pg_temp.id(4, 74), 1, 'group', array[pg_temp.id(5, 149), pg_temp.id(5, 148)],
        array[pg_temp.id(5, 148), pg_temp.id(5, 149)], 'lot', pg_temp.id(1, 1));

insert into public.division_quick_setup (division_id, tournament_id, template_id, estimated_team_count, applied_team_count)
select pg_temp.id(3, division), pg_temp.id(2, event), 'groups-round-robin-final',
       case when division in (11, 12, 16, 21, 31) then 12 end,
       case when division not in (15, 63) then 2 end
from fixture_division where division in (11, 12, 13, 14, 15, 16, 21, 31, 63);

update public.tournaments set is_public = true where id = pg_temp.id(2, 4);
update public.tournaments set published_at = now() where id = pg_temp.id(2, 5);
update public.tournaments set schedule_revision = 9007199254740991 where id = pg_temp.id(2, 8);

create temporary table events_before as
select event, pg_temp.event_state(event) as state from generate_series(1, 8) event;

-- Function attributes, grants and privilege enforcement.
select ok(p.prosecdef and p.provolatile = 'v' and pg_get_userbyid(p.proowner) = 'postgres'
    and p.proconfig = array['search_path=""'], p.proname || ': definer, volatile, postgres, empty search_path')
from pg_proc p where p.oid in ('public.set_division_pending_template_v1(uuid,uuid,text)'::regprocedure,
                             'public.clear_division_stage_plan_v1(uuid,uuid,bigint)'::regprocedure)
order by p.proname;
select ok(has_function_privilege(r.role, p.fn, 'EXECUTE') = r.allowed, p.fn::text || ': EXECUTE for ' || r.role)
from (values ('anon', false), ('service_role', false), ('public', false), ('authenticated', true)) r(role, allowed)
cross join (values ('public.set_division_pending_template_v1(uuid,uuid,text)'::regprocedure),
                   ('public.clear_division_stage_plan_v1(uuid,uuid,bigint)'::regprocedure)) p(fn)
order by p.fn::text, r.role;

select pg_temp.set_request(1);
set local role anon;
select throws_ok($$select public.set_division_pending_template_v1(pg_temp.id(2, 1), pg_temp.id(3, 15), null)$$,
  '42501', null, 'anon cannot set pending metadata even with an owner claim');
select throws_ok($$select public.clear_division_stage_plan_v1(pg_temp.id(2, 1), pg_temp.id(3, 11), 0)$$,
  '42501', null, 'anon cannot clear a plan even with an owner claim');
reset role;
set local role service_role;
select throws_ok($$select public.set_division_pending_template_v1(pg_temp.id(2, 1), pg_temp.id(3, 15), null)$$,
  '42501', null, 'service_role cannot set pending metadata');
select throws_ok($$select public.clear_division_stage_plan_v1(pg_temp.id(2, 1), pg_temp.id(3, 11), 0)$$,
  '42501', null, 'service_role cannot clear a plan');
reset role;

create temporary table missing_targets (event integer, division integer, actor integer, scenario text);
insert into missing_targets values (1, 15, null, 'signed out'), (1, 15, 2, 'non-owner'),
             (1, 31, 1, 'own event and foreign division'), (3, 15, 1, 'foreign event and own division'),
             (1, 21, 1, 'another event of the same owner'), (1, 99, 1, 'missing division'),
             (99, 15, 1, 'missing tournament');
select is(pg_temp.pending(event, division, 'groups-round-robin-final', actor)::text,
          pg_temp.refusal('not_found')::text, 'pending: identical not_found for ' || scenario)
from missing_targets;
select is(pg_temp.clear_plan(event, division, coalesce(pg_temp.revision(event), 0), actor)::text,
          pg_temp.refusal('not_found')::text, 'clear: identical not_found for ' || scenario)
from missing_targets;

select is(pg_temp.pending(null, 15, null), pg_temp.refusal('invalid_payload'), 'pending: null tournament');
select is(pg_temp.pending(1, null, 'groups-round-robin-final'), pg_temp.refusal('invalid_payload'), 'pending: null division');
select is(pg_temp.pending(1, 15, template, null), pg_temp.refusal('invalid_payload'),
          'pending: rejects this non-exact template before owner check: ' || quote_literal(template))
from (values ('round-robin'), ('Groups-round-robin-final'), (' groups-round-robin-final'),
             ('groups-double-elim-final '), (E'groups-round-robin-final\n')) v(template);
select is(pg_temp.clear_plan(null, 11, 0), pg_temp.refusal('invalid_payload'), 'clear: null tournament');
select is(pg_temp.clear_plan(1, null, 0), pg_temp.refusal('invalid_payload'), 'clear: null division');
select is(pg_temp.clear_plan(1, 11, null), pg_temp.refusal('invalid_payload'), 'clear: null expected revision');

create temporary table published_targets (event integer, division integer, flag text);
insert into published_targets values (4, 41, 'is_public alone'), (5, 51, 'published_at alone');
select is(pg_temp.pending(event, division, template), pg_temp.refusal('tournament_published'),
          'pending: ' || operation || ' blocked by ' || flag)
from published_targets cross join (values ('groups-double-elim-final', 'setting'), (null, 'clearing')) v(template, operation);
select is(pg_temp.clear_plan(event, division, pg_temp.revision(event)), pg_temp.refusal('tournament_published'),
          'clear: blocked by ' || flag)
from published_targets;

select is(pg_temp.pending(1, 11, 'groups-double-elim-final'), pg_temp.refusal('has_stages'),
          'pending: stages block setting a template');
select is(pg_temp.clear_plan(1, 11, pg_temp.revision(1) - 1), pg_temp.refusal('stale_revision'), 'clear: older revision');
select is(pg_temp.clear_plan(1, 11, pg_temp.revision(1) + 1), pg_temp.refusal('stale_revision'), 'clear: newer revision');
select is(pg_temp.clear_plan(1, 11, pg_temp.revision(1), 1, pg_temp.id(2, 2) || ',' || pg_temp.id(2, 1)),
          pg_temp.refusal('invalid_transaction_state'), 'clear: current event already marked in the transaction');
select is(pg_temp.clear_plan(8, 81, pg_temp.revision(8)), pg_temp.refusal('version_exhausted'), 'clear: revision exhausted');
select is(pg_temp.clear_plan(6, 61, pg_temp.revision(6)),
          pg_temp.refusal('event_started') || '{"startedCount":1}'::jsonb, 'clear: another division has a playing match');
select is(pg_temp.clear_plan(7, division, pg_temp.revision(7)),
          pg_temp.refusal('event_started') || '{"startedCount":0}'::jsonb, 'clear: blocked by ' || table_name)
from (values (71, 'stage_group_confirmations'), (72, 'stage_group_manual_rankings'),
             (73, 'stage_advancement_overrides'), (74, 'stage_tie_resolutions')) v(division, table_name);
select is(pg_temp.event_state(event), state, 'all refused operations leave event ' || event || ' unchanged')
from events_before order by event;

-- Pending metadata is independent of scheduling, including after the event starts.
select is(pg_temp.pending(1, 17, null), pg_temp.saved(null), 'clearing a missing row succeeds');
select is(pg_temp.metadata(17), null::jsonb, 'clearing a missing row does not create it');
select is(pg_temp.pending(1, 17, 'groups-round-robin-final'), pg_temp.saved('groups-round-robin-final'), 'insert pending metadata');
select is(pg_temp.metadata(17), '["groups-round-robin-final",null,null]'::jsonb, 'new row has no estimate or applied count');
select is(pg_temp.pending(1, 17, null), pg_temp.saved(null), 'clear pending metadata with no estimate');
select is(pg_temp.metadata(17), null::jsonb, 'metadata row with no estimate is deleted');

select is(pg_temp.pending(1, 16, 'groups-double-elim-final'), pg_temp.saved('groups-double-elim-final'), 'replace a previously applied template');
select is(pg_temp.metadata(16), '["groups-double-elim-final",12,null]'::jsonb, 'upsert keeps estimate and resets applied count');
select is(pg_temp.pending(1, 16, 'groups-round-robin-final'), pg_temp.saved('groups-round-robin-final'), 'change the pending template again');
select is(pg_temp.metadata(16), '["groups-round-robin-final",12,null]'::jsonb, 'new selection replaces the pending template');
select is(pg_temp.pending(1, 16, null), pg_temp.saved(null), 'clear pending metadata with an estimate');
select is(pg_temp.metadata(16), '[null,12,null]'::jsonb, 'row survives with only the estimate');
select is(pg_temp.pending(1, 14, null), pg_temp.saved(null), 'clearing template metadata works with an existing stage');
select is(pg_temp.metadata(14), null::jsonb, 'clear with a stage removes the no-estimate row');
select is(pg_temp.pending(6, 63, 'groups-double-elim-final'), pg_temp.saved('groups-double-elim-final'),
          'pending metadata can be changed even if a match has started in another division');
select is(pg_temp.revision(1), (select (state ->> 'revision')::bigint from events_before where event = 1),
          'pending inserts, upserts and clears leave the revision unchanged');
select is(pg_temp.revision(6), (select (state ->> 'revision')::bigint from events_before where event = 6),
          'pending update in a started event leaves its revision unchanged');

-- Inject failures after matches, entries, draws and stages were processed.
-- The test trigger and its function are rolled back with this fixture.
create function pg_temp.fail_metadata_update()
returns trigger language plpgsql as $$
declare failure text := current_setting('s05a4.failure', true);
begin
  if failure = '40001' then
    update public.tournaments set schedule_revision = schedule_revision + 1 where id = new.tournament_id;
  else
    raise exception using errcode = failure, message = 'S05 A4 fixture failure';
  end if;
  return new;
end;
$$;
create trigger s05a4_fail_metadata_update before update on public.division_quick_setup
  for each row when (old.division_id = 'c0d50403-0000-4000-8000-000000000011')
  execute function pg_temp.fail_metadata_update();
create temporary table before_failure as select pg_temp.event_state(1) as state;

select set_config('s05a4.failure', '55000', true);
select throws_ok($$select pg_temp.clear_plan(1, 11, pg_temp.revision(1))$$, '55000', 'S05 A4 fixture failure',
                 'late 55000 propagates');
select is(pg_temp.event_state(1), (select state from before_failure), '55000 rolls back every change');
select set_config('s05a4.failure', '42501', true);
select throws_ok($$select pg_temp.clear_plan(1, 11, pg_temp.revision(1))$$, '42501', 'S05 A4 fixture failure',
                 'late 42501 propagates');
select is(pg_temp.event_state(1), (select state from before_failure), '42501 rolls back every change');
select set_config('s05a4.failure', '40001', true);
select throws_ok($$select pg_temp.clear_plan(1, 11, pg_temp.revision(1))$$, '40001', null,
                 'revision outside the locked revision + 1 aborts');
select is(pg_temp.event_state(1), (select state from before_failure), '40001 rolls back every change');
drop trigger s05a4_fail_metadata_update on public.division_quick_setup;

create temporary table other_division_before as select pg_temp.division_state(12) as state;
create temporary table clear_results (
  division integer primary key, before_revision bigint, after_revision bigint, result jsonb
);
create function pg_temp.record_clear(division integer)
returns void language plpgsql as $$
declare
  before_revision bigint := pg_temp.revision(1);
  result jsonb := pg_temp.clear_plan(1, division, before_revision);
begin
  insert into clear_results values (division, before_revision, pg_temp.revision(1), result);
end;
$$;

select pg_temp.record_clear(11); -- scheduled matches and current draws
select pg_temp.record_clear(13); -- only a current draw
select pg_temp.record_clear(14); -- only stages
select pg_temp.record_clear(15); -- only pending metadata

select is(r.result, jsonb_build_object('version', 1, 'ok', true, 'code', 'cleared', 'revision', r.before_revision + 1,
            'clearedMatchCount', e.matches, 'clearedDrawStageIds', e.draw_ids, 'clearedStageCount', e.stages),
          'exact clear result: ' || e.scenario)
from clear_results r join (values
  (11, 1, jsonb_build_array(pg_temp.id(4, 11), pg_temp.id(4, 111)), 2, 'scheduled matches and draws'),
  (13, 0, jsonb_build_array(pg_temp.id(4, 13)), 1, 'only a draw'),
  (14, 0, '[]'::jsonb, 1, 'only a stage'),
  (15, 0, '[]'::jsonb, 0, 'no stages')
) e(division, matches, draw_ids, stages, scenario) using (division)
order by r.division;
select is(after_revision, before_revision + 1, 'stored revision moves once for division ' || division)
from clear_results order by division;

select is(pg_temp.division_state(11),
  '{"stages":null,"entries":null,"matches":null,"draws":null,"metadata":[null,12,null]}'::jsonb,
  'clear removes stages, entries, matches and draws, resetting metadata and preserving the estimate');
select is((select count(*) from public.stage_draws where stage_id = pg_temp.id(4, 11) and version = 1 and not is_current),
  0::bigint, 'the historical draw snapshot was removed by stage cascade');
select is((select count(*) from public.stage_draws where division_id = pg_temp.id(3, 11) and is_current),
  0::bigint, 'cleared division has no current draws');
select is((select count(*) from public.stage_draw_audits where tournament_id = pg_temp.id(2, 1)
    and stage_name in ('階段 11', '階段 111', '階段 13')), 3::bigint, 'one audit per cleared current draw');
select is((select jsonb_build_object('stage_id', stage_id, 'actor', actor, 'reason', reason,
              'prev_version', prev_version, 'next_version', next_version, 'prev_groups', prev_groups)
           from public.stage_draw_audits where tournament_id = pg_temp.id(2, 1) and stage_name = '階段 11'),
          jsonb_build_object('stage_id', null, 'actor', pg_temp.id(1, 1), 'reason', '賽制變更',
              'prev_version', 2, 'next_version', null, 'prev_groups', pg_temp.draw_snapshot(11) -> 'groups'),
          'audit retains name, actor, reason, current version and groups after stage deletion');
select is(pg_temp.metadata(13), null::jsonb, 'clear deletes metadata when there is no estimate');
select is(pg_temp.metadata(15), null::jsonb, 'clear also removes pending metadata from an empty division');
select is(pg_temp.division_state(12), (select state from other_division_before), 'same-event other division remains unchanged');
select is(pg_temp.event_state(event), state, 'other event ' || event || ' remains unchanged after clear')
from events_before where event in (2, 3) order by event;

select * from finish();
rollback;
